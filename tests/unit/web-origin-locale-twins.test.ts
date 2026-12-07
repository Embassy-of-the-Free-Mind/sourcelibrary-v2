/**
 * The web boxes serve the localized book twins too (v3 #1315): `/es|la|nl|zh/book/*`, which are
 * 83% of the translated copies on the Vercel bill (#1095). What must hold:
 *   - the Worker sends exactly the twin shapes that exist under src/app/<locale>/book/ (landing,
 *     reader page, page-number) and nothing else under a locale prefix; cards stay on Vercel;
 *   - the locale list cannot drift from PREFIXED_LOCALES, from the Worker's routes in wrangler.toml,
 *     or from Caddy's reader matcher;
 *   - every purge that clears a `/book` page's box copies clears its twins' box copies too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  STAFF_COOKIE,
  LOCALE_PREFIXES,
  BOX_CACHE_PREFIX,
  decide,
  handle,
  isLocaleBookPath,
  isReaderPath,
  pageFamily,
  boxCacheKey,
  requestNotStoredWhy,
  sharedNotUsedWhy,
  resetBreaker,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
} from '../../workers/web-origin/src/index';
import { PREFIXED_LOCALES } from '../../src/lib/locale-path';
import { publicUrlsForPath, boxBookPathForms, BOX_LOCALE_PREFIXES as APP_LOCALES } from '../../src/lib/cloudflare-cache';
import {
  boxCacheTwin,
  boxSharedTwin,
  boxBookUrlForms,
  purgeUrls,
  BOX_LOCALE_PREFIXES as SCRIPT_LOCALES,
} from '../../scripts/lib/cloudflare-purge.mjs';
import { readToml, checkConfig } from '../../workers/web-origin/check-config.mjs';

const ROOT = join(__dirname, '../..');
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
};
const doc = (s: string) => `<!DOCTYPE html><html lang="es"><body>${s}</body></html>`;

type Point = { blobs: string[] };
function env(over: Record<string, unknown> = {}) {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  return {
    PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123', BOX_LOCALE_TWINS: '1',
    BOX_WEB2: { fetch: async () => { throw new Error('binding not wired by the test'); } }, METRICS, points, ...over,
  } as Env & { points: Point[] };
}
function req(path: string, o: { cookie?: string; ua?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7' };
  if (o.cookie) headers.cookie = o.cookie;
  return new Request(`https://sourcelibrary.org${path}`, { headers });
}
function memCache(): EdgeCache & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return { store, async match(r) { const v = store.get(r.url); return v ? new Response(v) : undefined; }, async put(r, res) { store.set(r.url, await res.text()); } };
}

beforeEach(() => resetBreaker());
afterEach(() => vi.restoreAllMocks());

/** Every route folder under src/app/<loc>/book that serves a page or a route handler, as a sample path. */
function twinRoutes(loc: string): { path: string; card: boolean }[] {
  const base = join(ROOT, 'src/app', loc, 'book');
  const out: { path: string; card: boolean }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      const m = /^(page|route|opengraph-image|twitter-image)\.tsx?$/.exec(name);
      if (!m) continue;
      const segs = relative(base, dir).split(sep).filter((s) => s && !/^\(.*\)$/.test(s)); // route groups add no segment
      const path = `/${loc}/book/` + segs.map((s) => (s.startsWith('[') ? 'x1' : s)).join('/');
      const card = m[1] !== 'page' && m[1] !== 'route';
      out.push({ path: card ? `${path}/${m[1]}` : path, card });
    }
  };
  walk(base);
  return out;
}

describe('which localized paths go to a box (#1315)', () => {
  it('the Worker, the app purge and the script purge name the same locales as PREFIXED_LOCALES', () => {
    expect([...LOCALE_PREFIXES].sort()).toEqual([...PREFIXED_LOCALES].sort());
    expect([...APP_LOCALES]).toEqual([...LOCALE_PREFIXES]);
    expect([...SCRIPT_LOCALES]).toEqual([...LOCALE_PREFIXES]);
  });

  it('every page and route handler under src/app/<loc>/book is a box path; every card is not', () => {
    for (const loc of LOCALE_PREFIXES) {
      const routes = twinRoutes(loc);
      expect(routes.filter((r) => !r.card).length, loc).toBeGreaterThanOrEqual(3);
      for (const r of routes) expect(isLocaleBookPath(r.path), r.path).toBe(!r.card);
    }
  });

  it('a twin shape reaches a box; anything else under a locale prefix stays on Vercel as `path`', () => {
    const e = env();
    for (const loc of LOCALE_PREFIXES) {
      for (const p of [`/${loc}/book/hesiod`, `/${loc}/book/hesiod/page/abc`, `/${loc}/book/hesiod/page-number/12`, `/${loc}/book/hesiod?lang=es`]) {
        expect(decide(req(p), e, 0), p).toMatchObject({ target: 'box', reason: 'bucket' });
      }
      for (const p of [
        `/${loc}/book`, `/${loc}/book/`, `/${loc}/book/hesiod/`, `/${loc}/book/hesiod/overview`, `/${loc}/book/hesiod/read`,
        `/${loc}/book/hesiod/opengraph-image`, `/${loc}/book/hesiod/page/abc/opengraph-image`, `/${loc}/book/hesiod/opengraph-image-1a2b3c`,
        `/${loc}/book/hesiod/page/abc/extra`, `/${loc}`, `/${loc}/collections/alchemy`, `/${loc}/search`,
      ]) {
        // A locale's homepage, collections and search are page families (#1538): their own share, 0 here.
        expect(decide(req(p), e, 0).reason, p).toBe(pageFamily(p) ? 'family_off' : 'path');
      }
    }
    // A locale that is not one of ours, and a prefix that only looks like one.
    for (const p of ['/fr/book/hesiod', '/esx/book/hesiod', '/es-book/hesiod', '/xes/book/hesiod']) expect(isReaderPath(p), p).toBe(false);
  });

  it('the twins keep every rule a /book page has: session, bot, method, tenant host, staff, PERCENT', () => {
    const p = '/es/book/hesiod';
    expect(decide(req(p, { cookie: '__Secure-authjs.session-token=jwt' }), env(), 0).reason).toBe('session');
    expect(decide(req(p, { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }), env(), 0).reason).toBe('bot');
    expect(decide(new Request(`https://sourcelibrary.org${p}`, { method: 'POST', headers: { 'user-agent': CHROME } }), env(), 0).reason).toBe('method');
    expect(decide(new Request(`https://bph.sourcelibrary.org${p}`, { headers: { 'user-agent': CHROME } }), env(), 0).reason).toBe('host');
    expect(decide(req(p), env({ PERCENT: '0' }), 0).reason).toBe('bucket');
    expect(decide(req(p, { cookie: `${STAFF_COOKIE}=staff-token-123` }), env({ PERCENT: '0' }), null).reason).toBe('staff');
  });

  it('BOX_LOCALE_TWINS: off by default, staff-only, or as /book; /book itself never depends on it', () => {
    const staff = `${STAFF_COOKIE}=staff-token-123`;
    for (const mode of [undefined, '', '0', 'no', 'true']) {
      const e = env({ BOX_LOCALE_TWINS: mode });
      expect(decide(req('/es/book/x'), e, 0).reason, String(mode)).toBe('locale_off');
      expect(decide(req('/es/book/x', { cookie: staff }), e, 0).reason, String(mode)).toBe('locale_off');
      expect(decide(req('/book/x'), e, 0).target).toBe('box');
    }
    const s = env({ BOX_LOCALE_TWINS: 'staff' });
    expect(decide(req('/zh/book/x/page/y'), s, 0).reason).toBe('locale_staff_only');
    expect(decide(req('/zh/book/x/page/y', { cookie: staff }), s, 0)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decide(req('/book/x'), s, 0)).toMatchObject({ target: 'box', reason: 'bucket' });
    // A session or a card still wins over the switch, as on /book.
    expect(decide(req('/es/book/x', { cookie: `${staff}; __Secure-authjs.session-token=jwt` }), env(), 0).reason).toBe('session');
    // Not counted as `bucket`, so the stop's silent check does not expect these readers on a box.
    expect(decide(req('/es/book/x'), env({ BOX_LOCALE_TWINS: '0' }), 0).reason).not.toBe('bucket');
    // As deployed: "1" since 2026-11-29, after the README's staff check passed (#1315). A change of this
    // value is a production change; this pin makes it a deliberate one.
    const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
    expect(/^BOX_LOCALE_TWINS = "(staff|1|0)"$/m.exec(text)?.[1]).toBe('1');
  });

  it('wrangler.toml routes every locale prefix to the Worker, on the apex', () => {
    const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
    const raw = (readToml(text).root.routes as { array: string }).array;
    const patterns = [...raw.matchAll(/pattern\s*=\s*"([^"]+)",\s*zone_name\s*=\s*"sourcelibrary\.org"/g)].map((m) => m[1]);
    // The deploy check still passes on the file as shipped (the comments inside routes included).
    expect(checkConfig(text)).toEqual([]);
    for (const loc of LOCALE_PREFIXES) expect(patterns, loc).toContain(`sourcelibrary.org/${loc}/book/*`);
    expect(patterns).toContain('sourcelibrary.org/book/*');
    expect(patterns.every((p) => p.startsWith('sourcelibrary.org/'))).toBe(true);
  });

  it("Caddy's reader matcher forwards every locale prefix to Next", () => {
    const caddy = readFileSync(join(ROOT, 'infrastructure/web-box/Caddyfile'), 'utf8');
    const line = caddy.split('\n').find((l) => /^\s*@reader path /.test(l))!;
    const paths = line.trim().split(/\s+/).slice(2);
    expect(paths).toEqual(expect.arrayContaining(['/book', '/book/*', ...LOCALE_PREFIXES.map((l) => `/${l}/book/*`)]));
  });
});

describe('a twin from a box: cached and purged like a /book page (#1315)', () => {
  it('the Cache API path keeps it under its own key, never the English page\'s', async () => {
    const e = env();
    const cache = memCache();
    const box = { fetch: vi.fn(async () => { const r = new Response(doc('es page'), { headers: { ...PAGE_HEADERS, 'cdn-cache-control': 'public, max-age=86400' } }); r.headers.set('x-sl-origin', 'box'); return r; }) };
    const vercel = vi.fn(async () => new Response('vercel page'));
    const wired = { ...e, BOX_WEB2: box } as Env;
    const res = await handle(req('/es/book/hesiod'), wired, vercel, { waitUntil: () => {} }, cache, async () => 0, () => 0);
    expect(await res.text()).toBe(doc('es page'));
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(vercel).not.toHaveBeenCalled();
    expect([...cache.store.keys()]).toEqual([`https://sourcelibrary.org${BOX_CACHE_PREFIX}/es/book/hesiod`]);
    expect(boxCacheKey('https://sourcelibrary.org/es/book/hesiod')).not.toBe(boxCacheKey('https://sourcelibrary.org/book/hesiod'));
    expect(requestNotStoredWhy(req('/es/book/hesiod/page/abc'), e)).toBe('');
  });

  it('the shared path takes a twin under the shared name with the locale kept in the path', async () => {
    const e = env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    expect(sharedNotUsedWhy(req('/zh/book/ricci/page/abc'), e, 'bucket')).toBe('');
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (input: Request | string | URL) => {
      const r = input instanceof Request ? input : new Request(String(input));
      seen.push(r.url);
      const out = new Response(doc('zh page'), { headers: { ...PAGE_HEADERS, 'cf-cache-status': 'MISS' } });
      out.headers.set('x-sl-origin', 'box');
      return out;
    });
    const res = await handle(req('/zh/book/ricci/page/abc'), e, fetchImpl, { waitUntil: () => {} }, memCache(), async () => 0, () => 0);
    expect(res.headers.get('x-sl-edge-copy')).toBe('shared');
    expect(seen).toEqual([`${SHARED}/zh/book/ricci/page/abc`]);
  });

  it('a 307 to the English page (no edition in the language) is passed on, never kept', async () => {
    const e = env();
    const cache = memCache();
    const box = { fetch: vi.fn(async () => new Response(null, { status: 307, headers: { location: '/book/hesiod', 'x-sl-origin': 'box', 'cdn-cache-control': 'public, max-age=86400' } })) };
    const res = await handle(req('/la/book/hesiod'), { ...e, BOX_WEB2: box } as Env, vi.fn(), { waitUntil: () => {} }, cache, async () => 0, () => 0);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('/book/hesiod');
    expect(cache.store.size).toBe(0);
  });

  it('the app purge names the box copies of a /book path AND of its twins', () => {
    const urls = publicUrlsForPath('/book/hesiod');
    expect(urls[0]).toBe('https://sourcelibrary.org/book/hesiod');
    for (const l of ['', ...LOCALE_PREFIXES.map((x) => `/${x}`)]) {
      expect(urls).toContain(boxCacheKey(`https://sourcelibrary.org${l}/book/hesiod`));
      expect(urls).toContain(`${SHARED}${l}/book/hesiod`);
      expect(urls).toContain(`https://sourcelibrary.org/_box/stored-copy${l}/book/hesiod`); // the stored copy (#1602)
      expect(urls).toContain(`https://sourcelibrary.org/_box/crawler-cache${l}/book/hesiod`); // the crawlers' copy of a front page (#1717)
    }
    expect(urls).toHaveLength(1 + 4 * (1 + LOCALE_PREFIXES.length));
    // A twin path names only its own copies; the bare /book and non-book paths get no twins.
    expect(boxBookPathForms('/es/book/hesiod')).toEqual(['/es/book/hesiod']);
    expect(boxBookPathForms('/book')).toEqual(['/book']);
    expect(boxBookPathForms('/give')).toEqual([]);
    expect(publicUrlsForPath('/es/collections/x')).toEqual(['https://sourcelibrary.org/es/collections/x']);
  });

  it('the script purge names the same, query kept, and only for the apex', async () => {
    const forms = boxBookUrlForms('https://sourcelibrary.org/book/hesiod?page=3');
    expect(forms).toEqual(['', ...LOCALE_PREFIXES.map((x) => `/${x}`)].map((l) => `https://sourcelibrary.org${l}/book/hesiod?page=3`));
    expect(boxCacheTwin('https://sourcelibrary.org/es/book/hesiod')).toBe(boxCacheKey('https://sourcelibrary.org/es/book/hesiod'));
    expect(boxSharedTwin('https://sourcelibrary.org/nl/book/x')).toBe(`${SHARED}/nl/book/x`);
    expect(boxBookUrlForms('https://bph.sourcelibrary.org/book/x')).toEqual([]);
    expect(boxBookUrlForms('https://sourcelibrary.org/es/collections/x')).toEqual([]);

    process.env.CLOUDFLARE_ZONE_ID = 'zone';
    process.env.CLOUDFLARE_API_TOKEN = 'token';
    const sent: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
      sent.push(...(JSON.parse(String((init as RequestInit).body)).files as string[]));
      return new Response(JSON.stringify({ success: true }));
    });
    const out = await purgeUrls(['https://sourcelibrary.org/book/hesiod']);
    expect(out.purged).toBe(1 + 4 * (1 + LOCALE_PREFIXES.length));
    expect(sent).toEqual(expect.arrayContaining(publicUrlsForPath('/book/hesiod')));
    expect(new Set(sent)).toEqual(new Set(publicUrlsForPath('/book/hesiod')));
    delete process.env.CLOUDFLARE_ZONE_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });
});
