/**
 * The page families outside /book on the web boxes (v3 #1538), built dark. What must hold:
 *   - with both family shares empty (0 for every family: how #1545 shipped, and what the undo sets),
 *     every family page is answered by Vercel untouched: the very Response object Vercel sent, no box
 *     asked, a staff cookie and a crawler included, while /book keeps its live PERCENT and BOT_PERCENT;
 *   - the shares wrangler.toml carries (the live ones, "all=10" since 2026-12-02) are in a form the
 *     Worker reads, so a typo cannot quietly send nobody;
 *   - a family's share sends that family only, readers by FAMILY_PERCENT and bots by FAMILY_BOT_PERCENT,
 *     never by PERCENT / BOT_PERCENT, and never a signed-in reader;
 *   - the pages left out (/how-it-works, /search/text, curator tools, files, cards, auth, api, …) stay on
 *     Vercel whatever the shares say;
 *   - every family path has a Worker route (wrangler.toml) and a Caddy path (@family), so a share above 0
 *     cannot send a page the box would answer 404;
 *   - a family page takes an edge copy only where next.config.ts already gives Vercel's copy a public
 *     edge rule (run here with Next's own matcher), and a purge of such a page clears its box copies.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import nextConfig from '../../next.config';
import {
  STAFF_COOKIE,
  PAGE_FAMILIES,
  PAGE_STATUS_PATHS,
  decide,
  handle,
  pageFamily,
  parseFamilyShares,
  publicCdnPath,
  requestNotStoredWhy,
  sharedNotUsedWhy,
  resetBreaker,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
  type PageFamily,
} from '../../workers/web-origin/src/index';
import { readToml } from '../../workers/web-origin/check-config.mjs';
import { pageStatusSources } from '../../src/lib/page-status';
import { publicUrlsForPath } from '../../src/lib/cloudflare-cache';
import { boxCacheTwin, boxSharedTwin } from '../../scripts/lib/cloudflare-purge.mjs';
import { assess, pageFor, QUERY } from '../../scripts/audit/web-origin-fallbacks.mjs';

const ROOT = join(__dirname, '../..');
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const STAFF = `${STAFF_COOKIE}=staff-token-123`;
const doc = (s: string) => `<!DOCTYPE html><html><body>${s}</body></html>`;

/** Real addresses of each family (from the #1538 table's address list), at least two each. */
const SAMPLES: Record<PageFamily, string[]> = {
  home: ['/', '/es', '/la', '/nl', '/zh'],
  collections: ['/collections', '/collections/alchemy', '/collections/sacred-texts/catalog', '/es/collections', '/es/collections/alchemy', '/zh/collections'],
  gallery: ['/gallery', '/gallery/collections', '/gallery/collections/emblems', '/gallery/image/abc123', '/gallery/map'],
  artwork: ['/artwork', '/artwork/atalanta-fugiens-emblem-21', '/artwork/artist/merian', '/artist/matthaeus-merian'],
  articles: ['/articles', '/articles/what-the-bath-does', '/articles/history', '/es/articles', '/es/articles/what-the-bath-does', '/es/blog', '/es/blog/x'],
  encyclopedia: ['/encyclopedia', '/encyclopedia/constantinople', '/encyclopedia/ptolemy'],
  authors: ['/author/paracelsus', '/author/Michael%20Maier'],
  library: ['/library', '/browse', '/browse/authors/m', '/browse/years/1600-1650', '/explore', '/explore/timeline', '/explore/histories/alchemy/claims'],
  works: ['/works', '/work/corpus-hermeticum', '/work/corpus-hermeticum/compare'],
  search: ['/search', '/es/search', '/la/search', '/zh/search'],
  about: [
    '/about', '/about/faq', '/about/sources', '/about/previous', '/es/about', '/la/about', '/nl/about', '/zh/about', '/zh/about/x',
    '/ai-partners', '/for-researchers', '/privacy', '/terms', '/licensing', '/dmca', '/sponsors', '/developers', '/developers/pipeline',
    '/brand', '/connect', '/identify', '/curated', '/volunteers', '/librarian', '/es/librarian', '/zh/librarian', '/support',
    '/support/business', '/es/support', '/contribute', '/contribute/wikipedia', '/quality', '/quality/methods', '/updates',
    '/updates/all', '/updates/topic/ocr', '/lists', '/lists/abc',
  ],
  give: ['/give', '/pledge'],
};
const FAMILY_PATHS = Object.entries(SAMPLES).flatMap(([f, ps]) => ps.map((p) => ({ family: f as PageFamily, path: p })));

/** Paths that must stay on Vercel whatever the shares say. */
const LEFT_OUT = [
  '/how-it-works', '/search/text', '/search/visual', '/gallery/review', '/gallery/curate', '/gallery/curate/x', '/librarian/room/abc',
  '/librarian/thread/abc', '/librarian/voice', '/favicon.ico', '/robots.txt', '/sitemap.xml', '/sitemap-core', '/icon.svg',
  '/collections/alchemy/opengraph-image', '/collections/alchemy/twitter-image', '/articles/x/opengraph-image-1a2b3c', '/opengraph-image',
  '/admin', '/admin/spend', '/auth/signin', '/account', '/api/books', '/embed/bph', '/review', '/welcome', '/es/book', '/collections/',
  '/collections//x', '/give/thanks', '/es/give', '/catalog', '/libraries/x', '/languages/x', '/author', '/work', '/artist', '/zh/sibu',
];

type Point = { blobs: string[]; doubles: number[] };
/**
 * The [vars] as wrangler.toml ships them, with both family shares set back to empty (every test below
 * starts dark and names the share it tests), plus a box binding and the secrets the test needs.
 */
function shippedVars(): Record<string, string> {
  const vars = readToml(readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8')).tables.vars as Record<string, unknown>;
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)]));
}
function env(over: Record<string, unknown> = {}) {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  const box = { fetch: vi.fn(async () => { const r = new Response(doc('box page'), { headers: { 'content-type': 'text/html' } }); r.headers.set('x-sl-origin', 'box'); return r; }) };
  return {
    ...shippedVars(), FAMILY_PERCENT: '', FAMILY_BOT_PERCENT: '', BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123', BOX_WEB2: box, BOX_WEB3: box, METRICS, points, box, ...over,
  } as Env & { points: Point[]; box: typeof box };
}
function req(path: string, o: { cookie?: string; ua?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  const r = new Request(`https://sourcelibrary.org${path}`, { headers });
  Object.defineProperty(r, 'cf', { value: { colo: 'AMS', country: 'NL' } });
  return r;
}
function memCache(): EdgeCache & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return { store, async match(r) { const v = store.get(r.url); return v ? new Response(v) : undefined; }, async put(r, res) { store.set(r.url, await res.text()); } };
}

beforeEach(() => resetBreaker());
afterEach(() => vi.restoreAllMocks());

describe('which paths are a family (#1538)', () => {
  it('every sample path is in its family; every left-out path is in none', () => {
    for (const { family, path } of FAMILY_PATHS) expect(pageFamily(path), path).toBe(family);
    for (const p of LEFT_OUT) expect(pageFamily(p), p).toBeNull();
  });

  it('every family has samples, and /book stays the reader path, never a family', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...PAGE_FAMILIES].sort());
    for (const p of ['/book', '/book/x', '/book/x/page/y', '/es/book/x']) expect(pageFamily(p), p).toBeNull();
  });
});

describe('FAMILY_PERCENT empty changes nothing a reader gets (#1538)', () => {
  it('the shares wrangler.toml carries are ones the Worker reads, and /book runs at its live shares', () => {
    const v = shippedVars();
    // Every pair names `all` or a family and gives 0–100 (or `staff`, readers only): parseFamilyShares()
    // drops anything else without a word, which would send nobody while the file says otherwise.
    for (const [key, staffOk] of [['FAMILY_PERCENT', true], ['FAMILY_BOT_PERCENT', false]] as const) {
      for (const pair of v[key].split(/[,\s]+/).filter(Boolean)) {
        const [name, value, ...rest] = pair.split('=');
        expect(rest, `${key} ${pair}`).toEqual([]);
        expect(['all', ...PAGE_FAMILIES], `${key} ${pair}`).toContain(name);
        if (value === 'staff') expect(staffOk, `${key} ${pair}`).toBe(true);
        else {
          expect(value, `${key} ${pair}`).toMatch(/^\d+(?:\.\d+)?$/);
          expect(Number(value), `${key} ${pair}`).toBeLessThanOrEqual(100);
        }
      }
    }
    for (const [, s] of parseFamilyShares('')) expect(s).toEqual({ percent: 0, staff: false });
    expect(Number(v.PERCENT)).toBeGreaterThan(0); // so the next test proves PERCENT does not leak into the families
  });

  it('every family page, reader, crawler or staff, gets the very Response Vercel sent, and no box is asked', async () => {
    for (const { family, path } of FAMILY_PATHS) {
      for (const o of [{}, { ua: GOOGLEBOT }, { cookie: STAFF }]) {
        const e = env();
        const sent = new Response('vercel page');
        const vercel = vi.fn(async () => sent);
        const res = await handle(req(path, o), e, vercel, null, memCache(), async () => 0, () => 0);
        expect(res, `${path} ${JSON.stringify(o)}`).toBe(sent);
        expect(e.box.fetch).not.toHaveBeenCalled();
        expect(decide(req(path, o), e, 0)).toMatchObject({ target: 'vercel', reason: 'family_off', family });
      }
    }
  });

  it('the left-out paths and /book are decided exactly as before', () => {
    const e = env();
    for (const p of LEFT_OUT) expect(decide(req(p), e, 0).reason, p).toBe('path');
    expect(decide(req('/book/x'), e, 0)).toMatchObject({ target: 'box', reason: 'bucket' });
  });
});

describe('a family share above 0', () => {
  it('sends that family only, by its own share, and the readers under it', () => {
    const e = env({ FAMILY_PERCENT: 'collections=10' });
    expect(decide(req('/collections/alchemy'), e, 9)).toMatchObject({ target: 'box', reason: 'bucket', family: 'collections' });
    expect(decide(req('/collections/alchemy'), e, 10)).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(decide(req('/gallery'), e, 0)).toMatchObject({ target: 'vercel', reason: 'family_off' });
    // PERCENT (100 as shipped) does not reach a family, and FAMILY_PERCENT does not reach /book.
    expect(decide(req('/book/x'), env({ PERCENT: '0', FAMILY_PERCENT: 'all=100' }), 0)).toMatchObject({ target: 'vercel', reason: 'bucket' });
  });

  it('`all` sets every family a pair does not name; typos and bad values send nobody', () => {
    const s = parseFamilyShares('all=10, gallery=0 home=staff bogus=50 works=abc');
    expect(s.get('collections')).toEqual({ percent: 10, staff: false });
    expect(s.get('gallery')).toEqual({ percent: 0, staff: false });
    expect(s.get('home')).toEqual({ percent: 0, staff: true });
    expect(s.get('works')).toEqual({ percent: 10, staff: false });
    expect(parseFamilyShares('collections=250').get('collections')!.percent).toBe(100);
    expect(parseFamilyShares('collections=-5').get('collections')!.percent).toBe(0);
  });

  it('`staff` sends staff only; a signed-in reader never goes; a crawler goes by FAMILY_BOT_PERCENT only', () => {
    const staffOnly = env({ FAMILY_PERCENT: 'home=staff' });
    expect(decide(req('/', { cookie: STAFF }), staffOnly, 50)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decide(req('/'), staffOnly, 0)).toMatchObject({ target: 'vercel', reason: 'family_staff_only' });
    const on = env({ FAMILY_PERCENT: 'all=100' });
    expect(decide(req('/', { cookie: '__Secure-authjs.session-token=x' }), on, 0)).toMatchObject({ target: 'vercel', reason: 'session' });
    // BOT_PERCENT is 100 as shipped: it must not send a crawler to a family page.
    expect(decide(req('/collections', { ua: GOOGLEBOT }), on, 0)).toMatchObject({ target: 'vercel', reason: 'bot' });
    const bots = env({ FAMILY_BOT_PERCENT: 'collections=10' });
    expect(decide(req('/collections', { ua: GOOGLEBOT }), bots, 5)).toMatchObject({ target: 'box', reason: 'bot', family: 'collections' });
    expect(decide(req('/collections'), bots, 5)).toMatchObject({ target: 'vercel', reason: 'family_off' });
  });

  it('the left-out paths stay on Vercel at 100', () => {
    const e = env({ FAMILY_PERCENT: 'all=100', FAMILY_BOT_PERCENT: 'all=100' });
    for (const p of LEFT_OUT) expect(decide(req(p, { cookie: STAFF }), e, 0).target, p).toBe('vercel');
  });

  it('a box answer is counted with its family (blob11) and its why (blob9)', async () => {
    const e = env({ FAMILY_PERCENT: 'give=100', BOX_SHARED: '0' });
    const cache = memCache();
    const res = await handle(req('/give'), e, vi.fn(), null, cache, async () => 0, () => 0);
    expect(await res.text()).toBe(doc('box page'));
    expect(cache.store.size).toBe(0); // /give is never kept at the edge
    const p = e.points.at(-1)!;
    expect(p.blobs[0]).toBe('box');
    expect(p.blobs[8]).toBe('not_public');
    expect(p.blobs[10]).toBe('give');
  });

  it('the Vercel-path sample carries the family too, and /book carries none', async () => {
    const e = env({ VERCEL_SAMPLE: '1' });
    await handle(req('/collections'), e, async () => new Response('v'), null, null, async () => 0, () => 0);
    expect(e.points.at(-1)!.blobs.slice(0, 2)).toEqual(['vercel', 'family_off']);
    expect(e.points.at(-1)!.blobs[10]).toBe('collections');
  });

  // The whole request, not only decide() (#1554): until 2026-12-03 no test ran handle() with a crawler share.
  it('a crawler under FAMILY_BOT_PERCENT is rendered by a box, counted as a bot with its family, and kept nowhere', async () => {
    for (const [family, paths] of Object.entries(SAMPLES)) {
      const e = env({ FAMILY_BOT_PERCENT: 'all=100' });
      const cache = memCache();
      const vercel = vi.fn(async () => new Response('vercel page'));
      const res = await handle(req(paths[0], { ua: GOOGLEBOT }), e, vercel, null, cache, async () => 0, () => 0);
      expect(await res.text(), paths[0]).toBe(doc('box page'));
      expect(vercel, paths[0]).not.toHaveBeenCalled();
      expect(cache.store.size, paths[0]).toBe(0); // a crawler never reads or writes an edge copy
      const p = e.points.at(-1)!;
      expect([p.blobs[0], p.blobs[1], p.blobs[6], p.blobs[10]], paths[0]).toEqual(['box', 'bot', 'bot', family]);
      // The crawler share sends no reader: FAMILY_PERCENT is still empty.
      expect(decide(req(paths[0]), e, 0)).toMatchObject({ target: 'vercel', reason: 'family_off', family });
    }
  });

  it('a crawler whose boxes fail gets the page from Vercel, and the failure is counted under the family', async () => {
    for (const [family, paths] of Object.entries(SAMPLES)) {
      resetBreaker(); // three failures open the breaker, and then no box is asked: each family starts closed
      const down = { fetch: vi.fn(async () => { throw new TypeError('down'); }) };
      const e = env({ FAMILY_BOT_PERCENT: 'all=100', BOX_WEB2: down, BOX_WEB3: down });
      const vercel = vi.fn(async () => new Response('vercel page'));
      const res = await handle(req(paths[0], { ua: GOOGLEBOT }), e, vercel, null, memCache(), async () => 0, () => 0);
      expect(res.status, paths[0]).toBe(200);
      expect(await res.text(), paths[0]).toBe('vercel page');
      expect(down.fetch, paths[0]).toHaveBeenCalled();
      expect(vercel, paths[0]).toHaveBeenCalledTimes(1);
      const p = e.points.at(-1)!;
      expect([p.blobs[0], p.blobs[6], p.blobs[10]], paths[0]).toEqual(['fallback', 'bot', family]);
    }
  });

  it('a family named 0 beside `all` keeps its crawlers on Vercel while every other family takes the share', () => {
    const e = env({ FAMILY_BOT_PERCENT: 'all=10,home=0,search=0,library=0' });
    const off = new Set(['home', 'search', 'library']);
    for (const { family, path } of FAMILY_PATHS) {
      const d = decide(req(path, { ua: GOOGLEBOT }), e, 5);
      if (off.has(family)) expect(d, path).toMatchObject({ target: 'vercel', family });
      else expect(d, path).toMatchObject({ target: 'box', reason: 'bot', family });
      expect(decide(req(path, { ua: GOOGLEBOT }), e, 10).target, path).toBe('vercel'); // bucket 10 is outside 10%
    }
  });
});

describe('the edge copy of a family page (#1538 step 2)', () => {
  /** next.config.ts's own headers(), run with Next's matcher: the CDN-Cache-Control Vercel's copy of this URL gets. */
  async function nextCdnRule(url: string): Promise<string> {
    const u = new URL(url, 'https://sourcelibrary.org');
    let value = '';
    for (const rule of await nextConfig.headers!()) {
      const params = getPathMatch(rule.source, { strict: true, removeUnnamedParams: true })(u.pathname);
      if (!params) continue;
      const cond = (c: { type: string; key?: string }) => (c.type === 'query' ? u.searchParams.has(c.key!) : c.type === 'header' ? false : null);
      if ((rule.has ?? []).some((c) => cond(c as { type: string; key?: string }) !== true)) continue;
      if ((rule.missing ?? []).some((c) => cond(c as { type: string; key?: string }) !== false)) continue;
      for (const h of rule.headers) if (h.key.toLowerCase() === 'cdn-cache-control') value = h.value; // the later rule wins
    }
    return value;
  }

  it('a family page may take an edge copy exactly where next.config.ts gives Vercel a public edge rule', async () => {
    const urls = [...FAMILY_PATHS.map((f) => f.path), '/gallery?q=moon', '/gallery/collections?q=x', '/collections?page=2'];
    let pub = 0;
    for (const url of urls) {
      const isPublic = (await nextCdnRule(url)).split(',').map((s) => s.trim()).includes('public');
      expect(publicCdnPath(`https://sourcelibrary.org${url}`), url).toBe(isPublic);
      if (isPublic) pub++;
    }
    expect(pub).toBeGreaterThan(20);
    expect(await nextCdnRule('/give')).toBe('');
  });

  it("the Worker's private pages are src/lib/page-status.ts's", () => {
    expect([...PAGE_STATUS_PATHS].sort()).toEqual(pageStatusSources().sort());
  });

  it('a page with no public rule never takes the shared copy or the Cache API (`not_public`)', () => {
    const e = env({ FAMILY_PERCENT: 'all=100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    for (const p of ['/', '/give', '/pledge', '/search', '/works', '/es/collections', '/artist/x', '/gallery?q=moon', '/about/previous']) {
      expect(requestNotStoredWhy(req(p), e), p).toBe('not_public');
      expect(sharedNotUsedWhy(req(p), e, 'bucket'), p).toBe('not_public');
    }
    expect(sharedNotUsedWhy(req('/collections/alchemy'), e, 'bucket')).toBe('');
    expect(sharedNotUsedWhy(req('/collections/alchemy', { ua: GOOGLEBOT }), e, 'bot')).toBe('bot');
  });

  it('a public family page goes through the shared name, without the reader cookies', async () => {
    const e = env({ FAMILY_PERCENT: 'collections=100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    const seen: Request[] = [];
    const fetchImpl = vi.fn(async (r: Request | string | URL) => {
      const rq = r as Request;
      seen.push(rq);
      const res = new Response(doc('shared copy'), { headers: { 'content-type': 'text/html', 'cf-cache-status': 'MISS' } });
      res.headers.set('x-sl-origin', 'box');
      return res;
    });
    const res = await handle(req('/collections/alchemy?utm_source=x', { cookie: 'theme=dark' }), e, fetchImpl, null, memCache(), async () => 0, () => 0);
    expect(await res.text()).toBe(doc('shared copy'));
    expect(seen[0].url).toBe(`${SHARED}/collections/alchemy`);
    expect(seen[0].headers.get('cookie')).toBeNull();
    expect(e.points.at(-1)!.blobs[10]).toBe('collections');
  });

  it("a purge of a public family page names its box copies; a page that is never kept names none", () => {
    for (const { path } of FAMILY_PATHS) {
      const pub = publicCdnPath(`https://sourcelibrary.org${path}`);
      const app = publicUrlsForPath(path);
      if (pub) {
        expect(app, path).toContain(`https://sourcelibrary.org/_box/page-cache${path}`);
        expect(app, path).toContain(`${SHARED}${path}`);
        expect(boxCacheTwin(`https://sourcelibrary.org${path}`), path).toBe(`https://sourcelibrary.org/_box/page-cache${path}`);
        expect(boxSharedTwin(`https://sourcelibrary.org${path}`), path).toBe(`${SHARED}${path}`);
      }
    }
    for (const p of ['/', '/give', '/search', '/works', '/es/collections']) {
      expect(publicUrlsForPath(p).filter((u) => u.includes('/_box/') || u.startsWith(SHARED)), p).toEqual([]);
      expect(boxCacheTwin(`https://sourcelibrary.org${p}`), p).toBeNull();
    }
  });
});

describe('every family path can reach Next on a box (routes and Caddy)', () => {
  /** Cloudflare route pattern (path part): `*` matches any run of characters. */
  const routeRe = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const routes = (): string[] => {
    const raw = (readToml(readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8')).root.routes as { array: string }).array;
    return [...raw.matchAll(/pattern\s*=\s*"sourcelibrary\.org([^"]*)"/g)].map((m) => m[1]);
  };
  /** Caddy's path matcher: exact, or a prefix when the value ends in `*`. */
  const caddyFamilyPaths = (): string[] => {
    const caddy = readFileSync(join(ROOT, 'infrastructure/web-box/Caddyfile'), 'utf8');
    const block = /@family \{([\s\S]*?)\n\t\}/.exec(caddy)![1];
    return block.split('\n').filter((l) => /^\s*path /.test(l)).flatMap((l) => l.trim().split(/\s+/).slice(1));
  };
  const caddyMatches = (paths: string[], p: string) => paths.some((c) => (c.endsWith('*') ? p.startsWith(c.slice(0, -1)) : p === c));

  it('every family path has a Worker route', () => {
    const rs = routes().map(routeRe);
    for (const { path } of FAMILY_PATHS) expect(rs.some((r) => r.test(path)), path).toBe(true);
  });

  it('a family page asked with a query string still has a route, the five homepages excepted (#1551)', () => {
    // Cloudflare matches a route against the whole URL, query string included, and a pattern cannot hold
    // one: only a route ending in `*` fires on `/library?sort=title`. Found live in the staff check.
    const rs = routes().map(routeRe);
    for (const { family, path } of FAMILY_PATHS) {
      const fires = rs.some((r) => r.test(`${path}?utm_source=x`));
      expect(fires, path).toBe(family !== 'home');
    }
  });

  it('every family route matches some family path (no route for nothing)', () => {
    // The app box routes (#1987) are not family routes: tests/unit/web-origin-app.test.ts holds them.
    const familyRoutes = routes().filter((p) => !/^\/(?:(?:es|la|nl|zh)\/)?book\b|^\/_box\/|^\/api\/|^\/_app\/|^\/(?:admin|platform|account|login|auth|oauth|welcome|favorites|reading-history|upload)\b/.test(p));
    for (const pat of familyRoutes) expect(FAMILY_PATHS.some(({ path }) => routeRe(pat).test(path)), pat).toBe(true);
  });

  /** The non-comment lines of the `handle @name { … }` block (as tests/unit/web-origin-api-slice.test.ts reads them). */
  const block = (name: string) => {
    const lines = readFileSync(join(ROOT, 'infrastructure/web-box/Caddyfile'), 'utf8').split('\n');
    const start = lines.findIndex((l) => l.trim() === `handle @${name} {`);
    expect(start, name).toBeGreaterThan(0);
    const out: string[] = [];
    let depth = 0;
    for (const l of lines.slice(start)) {
      depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
      if (!l.trim().startsWith('#')) out.push(l.trim());
      if (depth === 0) break;
    }
    return out.slice(1);
  };

  it("every family path is in Caddy's @family matcher, and nothing the Worker leaves out is", () => {
    const paths = caddyFamilyPaths();
    for (const { path } of FAMILY_PATHS) expect(caddyMatches(paths, path), path).toBe(true);
    for (const p of ['/how-it-works', '/admin', '/auth/signin', '/account', '/api/books', '/embed/bph', '/favicon.ico']) {
      expect(caddyMatches(paths, p), p).toBe(false);
    }
  });

  it("Caddy's @family proxy block is the reader block, line for line (client identity, pinned Host, secret dropped)", () => {
    expect(block('family')).toEqual(block('reader'));
    expect(block('family')).toContain('header_up -X-SL-Origin-Secret');
    expect(block('family')).toContain('header_up Host sourcelibrary.org');
  });
});

describe('the stop judges the page families apart (#1538)', () => {
  const row = (o: Record<string, unknown>) => ({
    outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', status: 200, who: 'bucket', family: '', percent: 100, ...o, n: String(o.n),
  });
  const books = [row({ n: 5000 }), row({ box: 'web3', n: 5000 })];
  const famFail = (family: string, n: number) =>
    row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', family, n });

  it('reads blob11 as the family', () => {
    expect(QUERY).toContain('blob11 AS family');
    expect(QUERY).toMatch(/GROUP BY .*\bfamily\b/);
  });

  it('a failing family pages "empty FAMILY_PERCENT", not PERCENT, even when book pages dilute it', () => {
    const v = assess([...books, row({ family: 'collections', n: 100 }), famFail('collections', 10), row({ family: 'gallery', n: 50 })]);
    expect(v.level).toBe('fail');
    expect(v.familiesOnly).toBe(true);
    expect(v.botsOnly).toBe(false);
    expect(v.summary).toContain('families: pages 10/160 (collections 10/110, gallery 0/50)');
    const page = pageFor('ok', 'fail', v, null)!;
    expect(page.title).toContain('FAMILY_PERCENT');
    expect(page.body).toContain('PERCENT and BOT_PERCENT can stay');
  });

  it('healthy families leave the verdict as it was; family Vercel points do not feed the silent estimate', () => {
    const v = assess([...books, row({ family: 'home', n: 300 })]);
    expect(v.level).toBe('ok');
    const quiet = assess([row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', family: 'home', percent: 50, n: 100000 })]);
    expect(quiet.quietExpected).toBe(0);
  });

  it('a /book failure is still a /book failure, with families on', () => {
    const v = assess([...books, row({ family: 'home', n: 300 }), row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout', n: 500 })]);
    expect(v.level).toBe('fail');
    expect(v.familiesOnly).toBe(false);
    expect(pageFor('ok', 'fail', v, null)!.title).toContain('set PERCENT to 0');
  });
});
