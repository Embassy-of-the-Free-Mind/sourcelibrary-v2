/**
 * The web-origin Worker's shared copy of box pages (v3 #1111): one zone-cache copy every data
 * centre reads, fetched through the boxes' public name, with the VPC bindings as the fallback.
 * The zone cache is simulated by zoneCache() below: it keeps what the Worker's cf options say
 * (cacheTtlByStatus), answers HIT from any data centre (Tiered Cache), and is emptied by a purge
 * of the URL the purge helpers name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAFF_COOKIE,
  handle,
  resetBreaker,
  sharedOrigin,
  sharedNotUsedWhy,
  sharedUrl,
  sharedCf,
  sharedCacheState,
  privateBoxPath,
  BREAKER_FAILURES,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
} from '../../workers/web-origin/src/index';
import { boxSharedTwin, BOX_SHARED_ORIGIN as PURGE_SHARED } from '../../scripts/lib/cloudflare-purge.mjs';
import { publicUrlsForPath, BOX_SHARED_ORIGIN as APP_SHARED } from '../../src/lib/cloudflare-cache';
import { checkConfig } from '../../workers/web-origin/check-config.mjs';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const STAFF = `${STAFF_COOKIE}=staff-token-123`;
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  'cdn-cache-control': 'public, max-age=86400, stale-while-revalidate=3600',
};
const doc = (s: string) => `<!DOCTYPE html><html><body>${s}</body></html>`;

type Point = { blobs: string[]; doubles: number[] };
function env(over: Partial<Env> & Record<string, unknown> = {}) {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  return {
    PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX},BOX_WEB3=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123',
    BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED, METRICS, points, ...over,
  } as Env & { points: Point[] };
}

function req(path = '/book/alchemy', o: { cookie?: string; headers?: Record<string, string>; colo?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': CHROME, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  const r = new Request(`https://sourcelibrary.org${path}`, { headers });
  Object.defineProperty(r, 'cf', { value: { colo: o.colo ?? 'AMS', country: 'NL' } });
  return r;
}

type Origin = (r: Request) => Promise<Response>;
const caddy = (res: Response) => { const out = new Response(res.body, res); out.headers.set('x-sl-origin', 'box'); return out; };
const page = (body: string, status = 200, headers: Record<string, string> = PAGE_HEADERS): Origin => async () => caddy(new Response(body, { status, headers }));

/**
 * The zone cache in front of the shared name, as Cloudflare runs it for a Worker's fetch with
 * cf options: one store for every data centre (Tiered Cache), a status kept only when
 * cacheTtlByStatus gives it a positive TTL, Set-Cookie stripped from what is kept, HIT/MISS in
 * cf-cache-status, and purge(url) removes the copy.
 */
function zoneCache(shared: Origin, box: Origin = page(doc('vpc box'))) {
  const store = new Map<string, { body: string; status: number; headers: [string, string][]; ttl: number }>();
  const calls: { to: 'shared' | 'origin' | 'box' | 'vercel'; req: Request; init?: RequestInit }[] = [];
  const ttlFor = (cf: { cacheTtlByStatus?: Record<string, number> } | undefined, status: number) => {
    for (const [k, v] of Object.entries(cf?.cacheTtlByStatus ?? {})) {
      const [a, b = a] = k.split('-').map(Number);
      if (status >= a && status <= b) return v;
    }
    return 0;
  };
  const fetchImpl = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input));
    if (r.url.startsWith(SHARED)) {
      calls.push({ to: 'shared', req: r, init });
      const hit = store.get(r.url);
      if (hit) {
        const h = new Headers(hit.headers);
        h.set('cf-cache-status', 'HIT');
        return new Response(hit.body, { status: hit.status, headers: h });
      }
      calls.push({ to: 'origin', req: r, init });
      const res = await shared(r);
      const cf = (init as { cf?: { cacheEverything?: boolean; cacheTtlByStatus?: Record<string, number> } })?.cf;
      const ttl = cf?.cacheEverything ? ttlFor(cf, res.status) : 0;
      const body = await res.text();
      const h = new Headers(res.headers);
      if (ttl > 0) {
        const kept = new Headers(h);
        kept.delete('set-cookie');
        store.set(r.url, { body, status: res.status, headers: [...kept.entries()], ttl });
        h.set('cf-cache-status', 'MISS');
      } else {
        h.set('cf-cache-status', 'DYNAMIC');
      }
      return new Response(body, { status: res.status, headers: h });
    }
    calls.push({ to: 'vercel', req: r, init });
    return new Response('vercel page', { status: 200, headers: PAGE_HEADERS });
  });
  const binding = { fetch: vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input));
    calls.push({ to: 'box', req: r, init });
    return box(r);
  }) };
  return { store, calls, fetchImpl, binding, to: () => calls.map((c) => c.to), purge: (url: string) => store.delete(url) };
}

/** An in-memory Cache API (per data centre), to show the shared path leaves it alone. */
function memCache(): EdgeCache & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return { store, async match(r) { const v = store.get(r.url); return v ? new Response(v) : undefined; }, async put(r, res) { store.set(r.url, await res.text()); } };
}

function run(r: Request, e: Env, z: ReturnType<typeof zoneCache>, cache: EdgeCache | null = memCache(), bucket = 0) {
  const wired = { ...e, BOX_WEB2: z.binding, BOX_WEB3: z.binding } as Env;
  return handle(r, wired, z.fetchImpl, { waitUntil: () => {} }, cache, async () => bucket, () => 0);
}
const blobs = (e: { points: Point[] }) => e.points.map((p) => p.blobs);

beforeEach(() => resetBreaker());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the shared copy (#1111)', () => {
  it('a page asked again from ANOTHER data centre is a shared hit: the box rendered it once', async () => {
    const e = env();
    const z = zoneCache(page(doc('box page')));
    const cache = memCache();
    const first = await run(req('/book/alchemy', { colo: 'AMS' }), e, z, cache);
    expect(await first.text()).toBe(doc('box page'));
    expect(first.headers.get('x-sl-edge-cache')).toBe('MISS');
    expect(first.headers.get('x-sl-edge-copy')).toBe('shared');
    const second = await run(req('/book/alchemy', { colo: 'SIN' }), e, z, cache);
    expect(await second.text()).toBe(doc('box page'));
    expect(second.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(second.headers.get('x-sl-origin')).toBe('box');
    expect(second.headers.get('cdn-cache-control')).toBeNull();
    expect(z.to()).toEqual(['shared', 'origin', 'shared']); // one render, no VPC binding asked
    // Counted distinctly: box `shared`, edge cache miss then hit, the data centre that asked.
    expect(blobs(e).map((b) => [b[0], b[3], b[4], b[9]])).toEqual([['box', 'shared', 'miss', 'AMS'], ['box', 'shared', 'hit', 'SIN']]);
    // The per-data-centre Cache API is neither read into nor written.
    expect(cache.store.size).toBe(0);
  });

  it('the shared request: its own name, the keyed path, the secret, no reader cookie or Authorization, the zone-cache options', async () => {
    const e = env();
    const z = zoneCache(page(doc('p')));
    await run(req('/book/alchemy/page/abc?lang=en&utm_source=fb', { cookie: `${STAFF}; other=1`, headers: { 'x-sl-operator-pass': 'p' } }), e, z);
    const s = z.calls.find((c) => c.to === 'origin')!;
    expect(s.req.url).toBe(`${SHARED}/book/alchemy/page/abc?lang=en`);
    expect(s.req.headers.get('x-sl-origin-secret')).toBe('s3cret');
    expect(s.req.headers.get('x-sl-client-ip')).toBe('198.51.100.7');
    expect(s.req.headers.get('cookie')).toBeNull();
    expect(s.req.headers.get('x-sl-operator-pass')).toBeNull();
    expect(s.req.redirect).toBe('manual');
    const cf = (s.init as { cf: ReturnType<typeof sharedCf> }).cf;
    expect(cf).toEqual(sharedCf(600));
    const ttl = (status: number) => z.store.size >= 0 && Object.entries(cf.cacheTtlByStatus).find(([k]) => {
      const [a, b = a] = k.split('-').map(Number); return status >= a && status <= b;
    })![1];
    for (const s of [200, 301, 308]) expect(ttl(s)).toBe(600);
    for (const s of [100, 201, 204, 206, 300, 302, 303, 304, 307, 400, 403, 404, 410, 429, 500, 502, 503, 599]) expect(ttl(s)).toBeLessThan(0);
    expect(sharedCf(Number(env({ EDGE_TTL_MAX_S: '3600' }).EDGE_TTL_MAX_S)).cacheTtlByStatus['200']).toBe(3600);
  });

  it('a purge of the page empties the shared copy: the helpers name its URL, the next reader gets a fresh render', async () => {
    const e = env();
    let n = 0;
    const z = zoneCache(async () => caddy(new Response(doc(`render ${++n}`), { headers: PAGE_HEADERS })));
    await run(req('/book/alchemy?page=3'), e, z);
    expect(await (await run(req('/book/alchemy?page=3', { colo: 'LHR' }), e, z)).text()).toBe(doc('render 1'));
    // What the app's purge (purgeCloudflareUrls) and the scripts' (purgeUrls) name for this page:
    const key = sharedUrl('https://sourcelibrary.org/book/alchemy?page=3', SHARED);
    expect(publicUrlsForPath('/book/alchemy?page=3')).toContain(key);
    expect(boxSharedTwin('https://sourcelibrary.org/book/alchemy?page=3')).toBe(key);
    expect(z.store.has(key)).toBe(true);
    z.purge(key);
    const after = await run(req('/book/alchemy?page=3', { colo: 'LHR' }), e, z);
    expect(await after.text()).toBe(doc('render 2'));
    expect(after.headers.get('x-sl-edge-cache')).toBe('MISS');
    // The helpers and the Worker agree on the name, and only apex /book URLs get a twin.
    expect(PURGE_SHARED).toBe(SHARED);
    expect(APP_SHARED).toBe(SHARED);
    expect(boxSharedTwin('https://bph.sourcelibrary.org/book/x')).toBeNull();
    expect(boxSharedTwin('https://sourcelibrary.org/give')).toBeNull();
    expect(publicUrlsForPath('/give')).toEqual(['https://sourcelibrary.org/give']);
  });

  it('shared name slow: given up at FIRST_BOX_TIMEOUT_MS, then the VPC binding serves with BOX_TIMEOUT_MS, counted as a failover', async () => {
    vi.useFakeTimers();
    const e = env();
    const z = zoneCache(() => new Promise<Response>(() => {}), () => new Promise<Response>((res) => setTimeout(() => res(caddy(new Response(doc('vpc box'), { headers: PAGE_HEADERS }))), 2_000)));
    const pending = run(req('/book/alchemy'), e, z);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(z.to()).toEqual(['shared', 'origin']);
    await vi.advanceTimersByTimeAsync(2);
    expect(z.to()).toEqual(['shared', 'origin', 'box']);
    // The box takes 2 s: past the first-try 1.5 s, inside its BOX_TIMEOUT_MS (3 s).
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;
    expect(await res.text()).toBe(doc('vpc box'));
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
    expect(res.headers.get('x-sl-edge-copy')).toBeNull();
    const [p] = blobs(e);
    expect([p[0], p[1], p[3], p[4], p[5], p[8]]).toEqual(['box', 'failover', 'web2', 'bypass', 'shared:timeout', 'shared_failed']);
  });

  it('shared name down, a 5xx, or an answer that is not the box\'s (an edge challenge): the VPC binding serves', async () => {
    for (const [origin, token] of [
      [async () => { throw new TypeError('connect ECONNREFUSED'); }, 'shared:network'],
      [page('bad gateway', 502), 'shared:status_502'],
      [async () => new Response('challenge', { status: 403 }), 'shared:unproven_403'],
    ] as [Origin, string][]) {
      resetBreaker();
      const e = env();
      const z = zoneCache(origin);
      const res = await run(req('/book/alchemy'), e, z);
      expect(await res.text()).toBe(doc('vpc box'));
      expect(blobs(e)[0][5]).toBe(token);
      expect(z.to().at(-1)).toBe('box');
    }
  });

  it('every box path failed: Vercel, with the shared error first', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env();
    const z = zoneCache(page('x', 503), page('x', 503));
    const res = await run(req('/book/alchemy'), e, z);
    expect(await res.text()).toBe('vercel page');
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(blobs(e)[0].slice(0, 2)).toEqual(['fallback', 'status_503']);
    expect(blobs(e)[0][5]).toBe('shared:status_503 web2:status_503 web3:status_503');
  });

  it('a soft error from the shared name (a hit included) goes to Vercel at once, as after a box', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env();
    const z = zoneCache(page('<html><body>cut short'));
    const res = await run(req('/book/alchemy'), e, z);
    expect(await res.text()).toBe('vercel page');
    expect(z.to()).toEqual(['shared', 'origin', 'vercel']);
    expect(blobs(e)[0].slice(0, 2)).toEqual(['fallback', 'soft_error']);
  });

  it('a 404 from the shared name is not kept, and Vercel decides (box_404)', async () => {
    const e = env();
    const z = zoneCache(page(doc('not found'), 404));
    const res = await run(req('/book/new-import'), e, z);
    expect(await res.text()).toBe('vercel page');
    expect(z.store.size).toBe(0);
    expect([blobs(e)[0][0], blobs(e)[0][1], blobs(e)[0][3]]).toEqual(['vercel', 'box_404', 'shared']);
  });

  it('a redirect off the site or a Set-Cookie from the shared name is not served from it: the VPC binding answers', async () => {
    for (const [origin, token] of [
      [page('', 301, { ...PAGE_HEADERS, location: 'https://evil.example/' }), 'shared:location'],
      [page(doc('p'), 200, { ...PAGE_HEADERS, 'set-cookie': 'a=1' }), 'shared:set_cookie'],
    ] as [Origin, string][]) {
      resetBreaker();
      const e = env();
      const z = zoneCache(origin);
      const res = await run(req('/book/alchemy'), e, z);
      expect(await res.text()).toBe(doc('vpc box'));
      expect(blobs(e)[0][5]).toBe(token);
    }
    // An on-site permanent redirect is kept and shared like a page (#1050).
    const e = env();
    const z = zoneCache(page('', 301, { ...PAGE_HEADERS, location: '/book/alchemy-slug' }));
    await run(req('/book/0123456789abcdef01234567'), e, z);
    const again = await run(req('/book/0123456789abcdef01234567', { colo: 'SIN' }), e, z);
    expect(again.status).toBe(301);
    expect(again.headers.get('x-sl-edge-cache')).toBe('HIT');
  });

  it('never with a session cookie, an RSC request, Authorization, a private route or a file extension', async () => {
    const e = env();
    expect(sharedNotUsedWhy(req('/book/x', { cookie: `${STAFF}; __Secure-authjs.session-token=abc` }), e, 'staff')).toBe('session');
    expect(sharedNotUsedWhy(req('/book/x', { headers: { rsc: '1' } }), e, 'bucket')).toBe('rsc');
    expect(sharedNotUsedWhy(req('/book/x?_rsc=1'), e, 'bucket')).toBe('rsc');
    expect(sharedNotUsedWhy(req('/book/x', { headers: { authorization: 'Bearer x' } }), e, 'bucket')).toBe('auth');
    expect(sharedNotUsedWhy(req('/book/x/preview'), e, 'bucket')).toBe('private_path');
    expect(sharedNotUsedWhy(req('/book/x/page/p1/preview'), e, 'bucket')).toBe('private_path');
    expect(sharedNotUsedWhy(req('/book/x/read'), e, 'bucket')).toBe('private_path');
    expect(sharedNotUsedWhy(req('/book/x/page/p1.json'), e, 'bucket')).toBe('extension');
    expect(sharedNotUsedWhy(req('/book/x'), e, 'bucket')).toBe('');
    expect(privateBoxPath('/book/preview-of-alchemy')).toBe(false);
    expect(privateBoxPath('/book/reading-room')).toBe(false);
    // Through handle(): a signed-in reader with the staff cookie stays on Vercel, nothing shared.
    const z = zoneCache(page(doc('p')));
    const res = await run(req('/book/x', { cookie: `${STAFF}; __Secure-authjs.session-token=abc` }), e, z);
    expect(await res.text()).toBe('vercel page');
    expect(z.to()).toEqual(['vercel']);
    expect(z.store.size).toBe(0);
    // An RSC request reaches a box over its binding, never the shared name, and is not kept.
    const z2 = zoneCache(page(doc('p')));
    await run(req('/book/x', { headers: { rsc: '1' } }), e, z2);
    expect(z2.to()).toEqual(['box']);
  });

  it('every `/book` route next.config.ts marks private or no-store is one privateBoxPath() matches (no drift)', () => {
    const src = readFileSync(join(__dirname, '../../next.config.ts'), 'utf8');
    const rules = [...src.matchAll(/source:\s*'(\/book[^']*)'[\s\S]*?headers:\s*\[([^\]]*)\]/g)];
    expect(rules.length).toBeGreaterThan(2);
    let privates = 0;
    for (const [, source, headers] of rules) {
      if (!/CDN-Cache-Control/.test(headers)) continue;
      const sample = source.replace(/:path\*/, 'some/page').replace(/:[A-Za-z]+/g, 'abc');
      const isPrivate = /private|no-store/.test(headers);
      if (isPrivate) privates++;
      expect([source, privateBoxPath(sample)]).toEqual([source, isPrivate]);
    }
    expect(privates).toBeGreaterThanOrEqual(3);
  });

  it('BOX_SHARED=staff: staff take the shared name, bucket readers keep the old path exactly', async () => {
    const e = env({ BOX_SHARED: 'staff' });
    const z = zoneCache(page(doc('shared')));
    const cache = memCache();
    const reader = await run(req('/book/x'), e, z, cache);
    expect(await reader.text()).toBe(doc('vpc box'));
    expect(z.to()).toEqual(['box']);
    expect(cache.store.size).toBe(1); // the Cache API, as before #1111
    const staff = await run(req('/book/y', { cookie: STAFF }), e, z, cache);
    expect(await staff.text()).toBe(doc('shared'));
    expect(blobs(e)[1].slice(3, 5)).toEqual(['shared', 'miss']);
    expect(blobs(e)[1][6]).toBe('staff');
  });

  it('off (BOX_SHARED unset or 0, or no valid origin): the shared name is never asked', async () => {
    for (const over of [{ BOX_SHARED: undefined }, { BOX_SHARED: '0' }, { BOX_SHARED_ORIGIN: undefined }, { BOX_SHARED_ORIGIN: 'https://sourcelibrary.org' }]) {
      const e = env(over);
      const z = zoneCache(page(doc('shared')));
      await run(req('/book/x'), e, z);
      expect(z.to()).toEqual(['box']);
    }
    expect(sharedOrigin(env())).toBe(SHARED);
    for (const bad of ['http://box-edge.sourcelibrary.org', 'https://box-edge.sourcelibrary.org:8443', 'https://box-edge.sourcelibrary.org/x',
      'https://sourcelibrary.org', 'https://box-edge.example.org', 'https://evilsourcelibrary.org', 'not a url', '']) {
      expect([bad, sharedOrigin(env({ BOX_SHARED_ORIGIN: bad }))]).toEqual([bad, null]);
    }
  });

  it(`breaker: after ${BREAKER_FAILURES} shared failures in a row the shared name is skipped; the boxes serve`, async () => {
    const e = env();
    const z = zoneCache(page('x', 502));
    for (let i = 0; i < BREAKER_FAILURES; i++) await run(req(`/book/x${i}`), e, z);
    expect(sharedNotUsedWhy(req('/book/y'), e, 'bucket')).toBe('shared_breaker');
    z.calls.length = 0;
    const res = await run(req('/book/y'), e, z);
    expect(await res.text()).toBe(doc('vpc box'));
    expect(z.to()).toEqual(['box']);
  });

  it('breaker: a shared HIT does not close it (it never touched a box); failing misses still open it', async () => {
    const e = env();
    let fail = false;
    const z = zoneCache(async () => (fail ? caddy(new Response('x', { status: 502 })) : caddy(new Response(doc('p'), { headers: PAGE_HEADERS }))));
    await run(req('/book/cached'), e, z); // stored while the boxes were well
    fail = true;
    for (let i = 0; i < BREAKER_FAILURES; i++) {
      await run(req(`/book/miss${i}`), e, z);
      // A hit between failing misses: served from the copy, and it does not reset the count.
      if (i < BREAKER_FAILURES - 1) expect((await run(req('/book/cached', { colo: 'SIN' }), e, z)).headers.get('x-sl-edge-cache')).toBe('HIT');
    }
    expect(sharedNotUsedWhy(req('/book/y'), e, 'bucket')).toBe('shared_breaker');
  });

  it('cf-cache-status → hit / miss / bypass; a bypass names why in blob9', async () => {
    const s = (v?: string) => sharedCacheState(new Response('', { headers: v ? { 'cf-cache-status': v } : {} }));
    expect(['HIT', 'STALE', 'UPDATING', 'REVALIDATED'].map((v) => s(v).state)).toEqual(['hit', 'hit', 'hit', 'hit']);
    expect(['MISS', 'EXPIRED'].map((v) => s(v).state)).toEqual(['miss', 'miss']);
    expect(s('DYNAMIC')).toEqual({ state: 'bypass', status: 'dynamic' });
    expect(s()).toEqual({ state: 'bypass', status: 'none' });
    // A 302 is passed on but never kept: counted as a shared bypass.
    const e = env();
    const z = zoneCache(page('', 302, { ...PAGE_HEADERS, location: '/book/elsewhere' }));
    const res = await run(req('/book/x'), e, z);
    expect(res.status).toBe(302);
    expect(blobs(e)[0].slice(3, 5)).toEqual(['shared', 'bypass']);
    expect(blobs(e)[0][8]).toBe('shared_dynamic');
  });

  it('check-config refuses BOX_SHARED on with an origin the Worker would ignore; the repo file passes', () => {
    const toml = readFileSync(join(__dirname, '../../workers/web-origin/wrangler.toml'), 'utf8');
    expect(checkConfig(toml)).toEqual([]);
    const bad = toml.replace(/BOX_SHARED_ORIGIN = "[^"]*"/, 'BOX_SHARED_ORIGIN = "https://sourcelibrary.org"');
    expect(checkConfig(bad).join('\n')).toMatch(/BOX_SHARED_ORIGIN/);
    const off = bad.replace(/BOX_SHARED = "[^"]*"/, 'BOX_SHARED = "0"');
    expect(checkConfig(off)).toEqual([]);
  });
});
