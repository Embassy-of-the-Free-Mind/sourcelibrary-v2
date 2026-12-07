/**
 * The web-origin Worker's stored copy (v3 #1602, option A of #902): when every box failed AND Vercel
 * answered a 5xx, threw or timed out, a reader gets the last copy of the page this data centre kept.
 * Off by default (STORED_COPY), and off means every answer is what it was before.
 *
 * The Cache API is simulated by memCache() (one data centre: status, headers and body kept as put, an
 * expired entry never returned). Each test sets the values it tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAFF_COOKIE,
  OUTAGE_TEST_HEADER,
  STORED_COPY_PREFIX,
  BOX_CACHE_PREFIX,
  DEFAULT_STORED_COPY_MAX_S,
  handle,
  resetBreaker,
  storedCopyKey,
  storedCopyMode,
  storedMaxS,
  storedNotUsedWhy,
  storedAnswerNotKeptWhy,
  forcedOutage,
  decide,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
} from '../../workers/web-origin/src/index';
import { publicUrlsForPath, BOX_STORED_COPY_PREFIX } from '../../src/lib/cloudflare-cache';
import { boxStoredTwin } from '../../scripts/lib/cloudflare-purge.mjs';
import { checkConfig } from '../../workers/web-origin/check-config.mjs';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const TOKEN = 'staff-token-123';
const STAFF = `${STAFF_COOKIE}=${TOKEN}`;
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
    PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX},BOX_WEB3=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: TOKEN,
    STORED_COPY: '1', METRICS, points, ...over,
  } as Env & { points: Point[] };
}

function req(path = '/book/alchemy', o: { cookie?: string; headers?: Record<string, string>; method?: string; ua?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  const r = new Request(`https://sourcelibrary.org${path}`, { method: o.method ?? 'GET', headers });
  Object.defineProperty(r, 'cf', { value: { colo: 'AMS', country: 'NL' } });
  return r;
}

/** One data centre's Cache API: what was put, by URL; an entry past its max-age is gone, as Cloudflare documents. */
function memCache(clock: () => number = Date.now) {
  const store = new Map<string, { status: number; headers: [string, string][]; body: string; until: number }>();
  const ops: { op: 'match' | 'put'; url: string }[] = [];
  const cache: EdgeCache = {
    async match(r) {
      ops.push({ op: 'match', url: r.url });
      const v = store.get(r.url);
      if (!v || v.until <= clock()) return undefined;
      return new Response(v.body, { status: v.status, headers: v.headers });
    },
    async put(r, res) {
      ops.push({ op: 'put', url: r.url });
      const m = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '');
      store.set(r.url, { status: res.status, headers: [...res.headers.entries()], body: await res.text(), until: clock() + Number(m?.[1] ?? 0) * 1000 });
    },
  };
  return { cache, store, ops, storedOps: () => ops.filter((o) => o.url.includes(STORED_COPY_PREFIX)) };
}

/** Plant a stored copy as the Worker would have kept it, `ageS` seconds ago. */
function plant(c: ReturnType<typeof memCache>, path: string, body: string, ageS = 60, extra: Record<string, string> = {}) {
  c.store.set(storedCopyKey(`https://sourcelibrary.org${path}`), {
    status: 200,
    headers: [['content-type', 'text/html; charset=utf-8'], ['x-sl-origin', 'box'], ['cache-control', `public, max-age=${DEFAULT_STORED_COPY_MAX_S}`], ['x-sl-stored-at', String(Date.now() - ageS * 1000)], ...Object.entries(extra)],
    body,
    until: Date.now() + 10 * DEFAULT_STORED_COPY_MAX_S * 1000,
  });
}

type Origin = (r: Request, init?: RequestInit) => Promise<Response>;
const caddy = (res: Response) => { const out = new Response(res.body, res); out.headers.set('x-sl-origin', 'box'); return out; };
const boxPage = (body: string, status = 200, headers: Record<string, string> = PAGE_HEADERS): Origin => async () => caddy(new Response(body, { status, headers }));
const boxDown: Origin = async () => { throw new Error('ProxyError: destination_unavailable'); };
const vercelSays = (status: number, body = `vercel ${status}`): Origin => async () => new Response(body, { status });
const vercelThrows: Origin = async () => { throw new Error('network connection lost'); };
const vercelHangs: Origin = (_r, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));

/**
 * Wire the boxes and Vercel. `shared` answers the shared name (BOX_SHARED on) as the zone would on a
 * MISS. Returns the calls in order, and a ctx whose waitUntil jobs settle() awaits.
 */
function world(box: Origin, vercel: Origin, shared: Origin = boxDown) {
  const calls: string[] = [];
  const binding = { fetch: vi.fn(async (input: Request | string | URL, init?: RequestInit) => { calls.push('box'); return box(input as Request, init); }) };
  const fetchImpl = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input));
    if (r.url.startsWith(SHARED)) {
      calls.push('shared');
      const res = await shared(r, init);
      const out = new Response(res.body, res);
      if (!out.headers.has('cf-cache-status')) out.headers.set('cf-cache-status', 'MISS');
      return out;
    }
    calls.push('vercel');
    return vercel(r, init);
  });
  const jobs: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void jobs.push(p) };
  return { calls, binding, fetchImpl, ctx, settle: () => Promise.all(jobs) };
}

function run(r: Request, e: Env, w: ReturnType<typeof world>, cache: EdgeCache | null) {
  const wired = { ...e, BOX_WEB2: w.binding, BOX_WEB3: w.binding } as Env;
  return handle(r, wired, w.fetchImpl, w.ctx, cache, async () => 0, () => 0);
}
const blobs = (e: { points: Point[] }) => e.points.map((p) => p.blobs);

beforeEach(() => resetBreaker());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('STORED_COPY off (the default): every answer as before (#1602)', () => {
  for (const [label, over] of [['unset', { STORED_COPY: undefined }], ['"0"', { STORED_COPY: '0' }], ['a typo ("on")', { STORED_COPY: 'on' }]] as const) {
    it(`${label}: no stored copy is kept, read or served, and Vercel's 5xx reaches the reader as before`, async () => {
      const e = env(over);
      expect(storedCopyMode(e)).toBe('off');
      const c = memCache();
      const up = world(boxPage(doc('box page')), vercelSays(200));
      const first = await run(req('/book/alchemy'), e, up, c.cache);
      await up.settle();
      expect(await first.text()).toBe(doc('box page'));
      expect([...c.store.keys()]).toEqual([`https://sourcelibrary.org${BOX_CACHE_PREFIX}/book/alchemy`]);

      // A copy planted under the stored key (as if an earlier deploy had it on) is never served while off.
      plant(c, '/book/other', doc('stale copy'));
      const down = world(boxDown, vercelSays(503, 'vercel is down'));
      const res = await run(req('/book/other'), e, down, c.cache);
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('vercel is down');
      expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
      expect(c.storedOps()).toEqual([]);
      expect(blobs(e).at(-1)!.slice(0, 3)).toEqual(['fallback', 'proxy_destination_unavailable', 'page']);
      expect(e.points.at(-1)!.doubles[1]).toBe(503);
    });
  }

  it('off: Vercel throwing after the boxes failed still throws (failOpen answers it), as before', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stale copy'));
    const w = world(boxDown, vercelThrows);
    await expect(run(req('/book/alchemy'), env({ STORED_COPY: '0' }), w, c.cache)).rejects.toThrow('network connection lost');
  });

  it('off: Vercel is asked exactly as before (the request alone, no signal) after the boxes failed', async () => {
    const w = world(boxDown, vercelSays(200));
    await run(req('/book/alchemy'), env({ STORED_COPY: '0' }), w, memCache().cache);
    expect(w.fetchImpl).toHaveBeenCalledTimes(1);
    expect(w.fetchImpl.mock.calls[0].length).toBe(1);
  });

  it('off: the staff outage header does nothing (a box answers)', async () => {
    const w = world(boxPage(doc('box page')), vercelSays(200));
    const res = await run(req('/book/alchemy', { cookie: STAFF, headers: { [OUTAGE_TEST_HEADER]: '1' } }), env({ STORED_COPY: '0' }), w, memCache().cache);
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(w.calls).toEqual(['box']);
  });
});

describe('STORED_COPY=1: keeping the copy', () => {
  it('a box page the Worker stores is also kept under the stored key, for a week, with its time and no cookie', async () => {
    const c = memCache();
    const w = world(boxPage(doc('box page'), 200, { ...PAGE_HEADERS, 'set-cookie': '' }), vercelSays(200));
    // A Set-Cookie (even empty) means not stored at all: same rule as the short copy.
    await run(req('/book/alchemy'), env(), w, c.cache);
    await w.settle();
    expect(c.storedOps().filter((o) => o.op === 'put')).toEqual([]);

    const w2 = world(boxPage(doc('box page')), vercelSays(200));
    const res = await run(req('/book/alchemy?utm_source=x'), env(), w2, c.cache);
    await w2.settle();
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(res.headers.get('x-sl-stored-age')).toBeNull();
    const kept = c.store.get(storedCopyKey('https://sourcelibrary.org/book/alchemy'))!;
    expect(kept.status).toBe(200);
    expect(kept.body).toBe(doc('box page'));
    const h = new Headers(kept.headers);
    expect(h.get('cache-control')).toBe(`public, max-age=${DEFAULT_STORED_COPY_MAX_S}`);
    expect(Number(h.get('x-sl-stored-at'))).toBeGreaterThan(Date.now() - 5000);
    expect(h.has('set-cookie')).toBe(false);
    expect(h.has('cdn-cache-control')).toBe(false);
  });

  it('is written at most once per EDGE_TTL_MAX_S per page: a younger copy is left alone', async () => {
    const c = memCache();
    const e = env({ BOX_EDGE_CACHE: '1' });
    for (let i = 0; i < 2; i++) {
      // Clear the short copy so the box renders again.
      c.store.delete(`https://sourcelibrary.org${BOX_CACHE_PREFIX}/book/alchemy`);
      const w = world(boxPage(doc(`render ${i}`)), vercelSays(200));
      await run(req('/book/alchemy'), e, w, c.cache);
      await w.settle();
    }
    expect(c.storedOps().filter((o) => o.op === 'put').length).toBe(1);
    expect(c.store.get(storedCopyKey('https://sourcelibrary.org/book/alchemy'))!.body).toBe(doc('render 0'));
  });

  it('is never kept for an answer the short copy would not keep: a redirect, a 404, no public edge rule', async () => {
    for (const [status, headers] of [
      [308, { ...PAGE_HEADERS, location: '/book/alchemy-2' }],
      [200, { ...PAGE_HEADERS, 'cdn-cache-control': 'private, no-store' }],
    ] as const) {
      const c = memCache();
      const w = world(boxPage('x', status, headers as Record<string, string>), vercelSays(200));
      await run(req('/book/alchemy'), env(), w, c.cache);
      await w.settle();
      expect(c.storedOps().filter((o) => o.op === 'put'), String(status)).toEqual([]);
    }
  });

  it('is never kept for a bot, a session, an Authorization header or an RSC request', async () => {
    const cases = [
      req('/book/alchemy', { ua: GOOGLEBOT }),
      req('/book/alchemy', { cookie: '__Secure-authjs.session-token=abc' }),
      req('/book/alchemy', { headers: { authorization: 'Bearer k' } }),
      req('/book/alchemy', { headers: { rsc: '1' } }),
    ];
    for (const r of cases) {
      const c = memCache();
      const w = world(boxPage(doc('box page')), vercelSays(200));
      await run(r, env({ BOT_PERCENT: '100' }), w, c.cache);
      await w.settle();
      expect(c.storedOps().filter((o) => o.op === 'put')).toEqual([]);
    }
  });

  it('the shared path (BOX_SHARED=1) keeps one too, by its own rule: a 200 with no cookie, CDN-Cache-Control or not', async () => {
    const c = memCache();
    const shared = boxPage(doc('shared page'), 200, { 'content-type': 'text/html' });
    const w = world(boxDown, vercelSays(200), shared);
    const e = env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    const res = await run(req('/book/alchemy'), e, w, c.cache);
    await w.settle();
    expect(await res.text()).toBe(doc('shared page'));
    expect(res.headers.get('x-sl-edge-copy')).toBe('shared');
    expect(c.store.get(storedCopyKey('https://sourcelibrary.org/book/alchemy'))!.body).toBe(doc('shared page'));
    // The short Cache API copy is still not written on the shared path (#1111).
    expect(c.store.has(`https://sourcelibrary.org${BOX_CACHE_PREFIX}/book/alchemy`)).toBe(false);
  });

  it('the shared path keeps none of an answer the zone declined to keep (BYPASS, DYNAMIC, no status)', async () => {
    for (const status of ['BYPASS', 'DYNAMIC', '']) {
      const c = memCache();
      const shared: Origin = async () => caddy(new Response(doc('not shared'), { status: 200, headers: { 'content-type': 'text/html', 'cf-cache-status': status } }));
      const w = world(boxDown, vercelSays(200), shared);
      const res = await run(req('/book/alchemy'), env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }), w, c.cache);
      await w.settle();
      // The reader still gets the page; only the week-long copy is skipped.
      expect(await res.text()).toBe(doc('not shared'));
      expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
      expect(c.storedOps().filter((o) => o.op === 'put')).toEqual([]);
    }
  });

  it('the shared path counts a zone copy from its Age, not from now', async () => {
    const c = memCache();
    const shared: Origin = async () => caddy(new Response(doc('aged'), { status: 200, headers: { 'content-type': 'text/html', age: '300' } }));
    const w = world(boxDown, vercelSays(200), shared);
    await run(req('/book/alchemy'), env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }), w, c.cache);
    await w.settle();
    const at = Number(new Headers(c.store.get(storedCopyKey('https://sourcelibrary.org/book/alchemy'))!.headers).get('x-sl-stored-at'));
    expect(Date.now() - at).toBeGreaterThanOrEqual(299_000);
  });
});

describe('STORED_COPY=1: serving the copy', () => {
  it('boxes down and Vercel 5xx: the stored copy, 200, marked stored with its age, no-store; counted as `stored`', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'), 3600, { 'set-cookie': 'x=1', 'cdn-cache-control': 'public, max-age=86400' });
    const e = env();
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy'), e, w, c.cache);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(doc('stored page'));
    expect(res.headers.get('x-sl-origin')).toBe('stored');
    expect(Number(res.headers.get('x-sl-stored-age'))).toBeGreaterThanOrEqual(3600);
    expect(Number(res.headers.get('x-sl-stored-age'))).toBeLessThan(3610);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.has('set-cookie')).toBe(false);
    expect(res.headers.has('cdn-cache-control')).toBe(false);
    expect(res.headers.has('x-sl-stored-at')).toBe(false);
    expect(w.calls).toEqual(['box', 'box', 'vercel']);
    const b = blobs(e).at(-1)!;
    expect(b.slice(0, 5)).toEqual(['stored', 'proxy_destination_unavailable', 'page', 'stored', 'hit']);
    expect(b[5]).toBe('web2:proxy_destination_unavailable web3:proxy_destination_unavailable vercel:status_503');
    expect(e.points.at(-1)!.doubles[1]).toBe(200);
  });

  it('Vercel throws: the stored copy', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const e = env();
    const res = await run(req('/book/alchemy'), e, world(boxDown, vercelThrows), c.cache);
    expect(res.headers.get('x-sl-origin')).toBe('stored');
    expect(blobs(e).at(-1)![5]).toMatch(/vercel:network$/);
  });

  it('Vercel gives no headers within STORED_COPY_VERCEL_TIMEOUT_MS: the stored copy', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const e = env({ STORED_COPY_VERCEL_TIMEOUT_MS: '30' });
    const res = await run(req('/book/alchemy'), e, world(boxDown, vercelHangs), c.cache);
    expect(res.headers.get('x-sl-origin')).toBe('stored');
    expect(blobs(e).at(-1)![5]).toMatch(/vercel:timeout$/);
  });

  for (const status of [200, 404, 410, 301, 429, 499]) {
    it(`Vercel answers ${status}: Vercel's answer, not the copy`, async () => {
      const c = memCache();
      plant(c, '/book/alchemy', doc('stored page'));
      const e = env();
      const res = await run(req('/book/alchemy'), e, world(boxDown, vercelSays(status)), c.cache);
      expect(res.status).toBe(status);
      expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
      expect(blobs(e).at(-1)![0]).toBe('fallback');
    });
  }

  it('a box answered (even a page fault after which Vercel answered): never the copy', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const res = await run(req('/book/alchemy'), env(), world(boxPage(doc('fresh box page')), vercelSays(503)), c.cache);
    expect(await res.text()).toBe(doc('fresh box page'));
  });

  it('a box 404 is checked with Vercel as before; Vercel 503 then is not an outage of the page', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const res = await run(req('/book/alchemy'), env(), world(boxPage('nf', 404), vercelSays(503)), c.cache);
    expect(res.status).toBe(503);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
  });

  it('a soft error on the shared path, then Vercel 503: the stored copy', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const broken = boxPage('<!DOCTYPE html><html><body>cut sh');
    const e = env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    const w = world(boxDown, vercelSays(502), broken);
    const res = await run(req('/book/alchemy'), e, w, c.cache);
    expect(res.headers.get('x-sl-origin')).toBe('stored');
    expect(w.calls).toEqual(['shared', 'vercel']);
    expect(blobs(e).at(-1)!.slice(0, 2)).toEqual(['stored', 'soft_error']);
  });

  it('a copy older than STORED_COPY_MAX_S is never served', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('old page'), 7200);
    const res = await run(req('/book/alchemy'), env({ STORED_COPY_MAX_S: '3600' }), world(boxDown, vercelSays(503)), c.cache);
    expect(res.status).toBe(503);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
  });

  it('a copy with no time, or from the future, is never served', async () => {
    for (const at of ['', 'x', String(Date.now() + 3_600_000)]) {
      const c = memCache();
      plant(c, '/book/alchemy', doc('odd page'), 0, { 'x-sl-stored-at': at });
      // plant() set a good time first; the extra header replaces it in the stored entry.
      const entry = c.store.get(storedCopyKey('https://sourcelibrary.org/book/alchemy'))!;
      entry.headers = entry.headers.filter(([k]) => k !== 'x-sl-stored-at').concat([['x-sl-stored-at', at]]);
      const res = await run(req('/book/alchemy'), env(), world(boxDown, vercelSays(503)), c.cache);
      expect(res.status, at).toBe(503);
    }
  });

  it('never to a session: decide() sends it to Vercel, whose 503 the reader gets untouched', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy', { cookie: '__Secure-authjs.session-token=abc' }), env(), w, c.cache);
    expect(res.status).toBe(503);
    expect(res.headers.get('x-sl-origin')).toBeNull();
    expect(c.storedOps()).toEqual([]);
  });

  it('never with an Authorization header, even on the box path', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy', { headers: { authorization: 'Bearer k' } }), env(), w, c.cache);
    expect(w.calls).toEqual(['box', 'box', 'vercel']);
    expect(res.status).toBe(503);
    expect(c.storedOps()).toEqual([]);
  });

  it('never to a bot, even one sent to a box', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy', { ua: GOOGLEBOT }), env({ BOT_PERCENT: '100' }), w, c.cache);
    expect(w.calls).toEqual(['box', 'box', 'vercel']);
    expect(res.status).toBe(503);
  });

  it('never for a private path (the editor previews)', async () => {
    const c = memCache();
    plant(c, '/book/alchemy/preview', doc('stored preview'));
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy/preview'), env(), w, c.cache);
    expect(w.calls).toEqual(['box', 'box', 'vercel']);
    expect(res.status).toBe(503);
    expect(c.storedOps()).toEqual([]);
  });

  it('never for an API call or an image, even with a copy planted at their key', async () => {
    for (const [path, over] of [
      ['/api/books/alchemy', { API_PERCENT: '100' }],
      ['/api/image?url=https%3A%2F%2Fimages.sourcelibrary.org%2Fa.jpg&w=400', { IMAGE_PERCENT: '100' }],
    ] as const) {
      const c = memCache();
      plant(c, path, 'stored json');
      const w = world(boxDown, vercelSays(503));
      const res = await run(req(path), env(over), w, c.cache);
      expect(res.status, path).toBe(503);
      expect(c.storedOps(), path).toEqual([]);
    }
  });

  it('never for a non-GET', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'));
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy', { method: 'POST' }), env(), w, c.cache);
    expect(res.status).toBe(503);
    expect(w.calls).toEqual(['vercel']);
  });

  it('STORED_COPY=staff: a reader is neither kept nor served; staff are', async () => {
    const e = env({ STORED_COPY: 'staff' });
    const c = memCache();
    const w = world(boxPage(doc('box page')), vercelSays(200));
    await run(req('/book/alchemy'), e, w, c.cache);
    await w.settle();
    expect(c.storedOps()).toEqual([]);
    c.store.clear(); // the short copy would answer first
    plant(c, '/book/alchemy', doc('stored page'));
    const reader = await run(req('/book/alchemy'), e, world(boxDown, vercelSays(503)), c.cache);
    expect(reader.status).toBe(503);
    const staff = await run(req('/book/alchemy', { cookie: STAFF }), e, world(boxDown, vercelSays(503)), c.cache);
    expect(staff.headers.get('x-sl-origin')).toBe('stored');
  });

  it('no stored copy: the fallback as before (Vercel asked once, its 503 passed on)', async () => {
    const e = env();
    const w = world(boxDown, vercelSays(503));
    const res = await run(req('/book/alchemy'), e, w, memCache().cache);
    expect(res.status).toBe(503);
    expect(w.fetchImpl.mock.calls[0].length).toBe(1);
    expect(blobs(e).at(-1)![0]).toBe('fallback');
  });
});

describe('the staff outage test (#902)', () => {
  const hdr = { [OUTAGE_TEST_HEADER]: '1' };

  it('staff cookie + header: the stored copy, and neither a box nor Vercel is asked', async () => {
    const c = memCache();
    plant(c, '/book/alchemy', doc('stored page'), 120);
    const e = env({ STORED_COPY: 'staff' });
    const w = world(boxPage(doc('box page')), vercelSays(200));
    const res = await run(req('/book/alchemy', { cookie: STAFF, headers: hdr }), e, w, c.cache);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-origin')).toBe('stored');
    expect(Number(res.headers.get('x-sl-stored-age'))).toBeGreaterThanOrEqual(120);
    expect(w.calls).toEqual([]);
    expect(blobs(e).at(-1)!.slice(0, 2)).toEqual(['stored', 'forced']);
    expect(blobs(e).at(-1)![6]).toBe('staff');
  });

  it('staff cookie + header and no copy: a plain 503 marked stored-none, no-store', async () => {
    const e = env();
    const w = world(boxPage(doc('box page')), vercelSays(200));
    const res = await run(req('/book/alchemy', { cookie: STAFF, headers: hdr }), e, w, memCache().cache);
    expect(res.status).toBe(503);
    expect(res.headers.get('x-sl-origin')).toBe('stored-none');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(w.calls).toEqual([]);
    expect(blobs(e).at(-1)!.slice(0, 2)).toEqual(['stored', 'forced_none']);
  });

  it('the header without the staff cookie, or with a wrong one, does nothing', async () => {
    for (const cookie of [undefined, `${STAFF_COOKIE}=staff-token-12`, `${STAFF_COOKIE}=staff-token-1234`, `${STAFF_COOKIE}=`]) {
      const c = memCache();
      plant(c, '/book/alchemy', doc('stored page'));
      const w = world(boxPage(doc('box page')), vercelSays(200));
      const res = await run(req('/book/alchemy', { cookie, headers: hdr }), env(), w, c.cache);
      expect(res.headers.get('x-sl-origin'), String(cookie)).toBe('box');
      expect(w.calls).toEqual(['box']);
    }
  });

  it('forcedOutage() needs the setting, a box decision for staff, the header "1" and the token', () => {
    const r = req('/book/alchemy', { cookie: STAFF, headers: hdr });
    const binding = { fetch: async () => new Response('') };
    const e = { ...env(), BOX_WEB2: binding, BOX_WEB3: binding } as Env;
    const staffBox = { target: 'box', reason: 'staff', bucket: 0 } as const;
    expect(decide(r, e, 0)).toMatchObject(staffBox);
    expect(forcedOutage(r, e, decide(r, e, 0))).toBe(true);
    expect(forcedOutage(r, { ...e, STORED_COPY: '0' }, staffBox)).toBe(false);
    expect(forcedOutage(r, { ...e, STAFF_TOKEN: undefined }, staffBox)).toBe(false);
    expect(forcedOutage(req('/book/alchemy', { cookie: STAFF, headers: { [OUTAGE_TEST_HEADER]: 'yes' } }), e, staffBox)).toBe(false);
    // The decision says staff, but the request's own cookie does not match: refused (checked again here).
    expect(forcedOutage(req('/book/alchemy', { cookie: `${STAFF_COOKIE}=nope`, headers: hdr }), e, staffBox)).toBe(false);
    expect(forcedOutage(r, e, { target: 'vercel', reason: 'session', bucket: 0 })).toBe(false);
    // A family page at share 0 goes to Vercel before the staff cookie is read: no test there.
    const fam = req('/collections/alchemy', { cookie: STAFF, headers: hdr });
    expect(forcedOutage(fam, e, decide(fam, e, 0))).toBe(false);
  });
});

describe('the rules, alone', () => {
  it('storedNotUsedWhy() names each refusal', () => {
    const e = env();
    expect(storedNotUsedWhy(req('/book/a'), e, 'bucket')).toBe('');
    expect(storedNotUsedWhy(req('/book/a'), env({ STORED_COPY: '0' }), 'bucket')).toBe('stored_off');
    expect(storedNotUsedWhy(req('/book/a'), env({ STORED_COPY: 'staff' }), 'bucket')).toBe('stored_staff_only');
    expect(storedNotUsedWhy(req('/book/a'), e, 'bot')).toBe('bot');
    expect(storedNotUsedWhy(req('/api/books/a'), e, 'bucket')).toBe('api');
    expect(storedNotUsedWhy(req('/api/image?url=x'), e, 'bucket')).toBe('image');
    expect(storedNotUsedWhy(req('/_box/_next/static/a.css'), e, 'bucket')).toBe('asset');
    expect(storedNotUsedWhy(req('/book/a', { method: 'POST' }), e, 'bucket')).toBe('method');
    expect(storedNotUsedWhy(req('/book/a', { headers: { authorization: 'x' } }), e, 'bucket')).toBe('auth');
    expect(storedNotUsedWhy(req('/book/a', { cookie: 'authjs.session-token=1' }), e, 'bucket')).toBe('session');
    expect(storedNotUsedWhy(req('/book/a?_rsc=1'), e, 'bucket')).toBe('rsc');
    expect(storedNotUsedWhy(req('/book/a/preview'), e, 'bucket')).toBe('private_path');
    expect(storedNotUsedWhy(req('/book/a/page/b/preview'), e, 'bucket')).toBe('private_path');
    expect(storedNotUsedWhy(req('/give'), e, 'bucket')).toBe('not_public');
    expect(storedNotUsedWhy(req('/account'), e, 'bucket')).toBe('path');
    expect(storedNotUsedWhy(req('/book/a'), env({ BOX_EDGE_CACHE: '0' }), 'bucket')).toBe('off');
  });

  it('storedAnswerNotKeptWhy(): only a 200; the Cache API path keeps its answer rules', () => {
    const ok = new Response('x', { status: 200, headers: PAGE_HEADERS });
    expect(storedAnswerNotKeptWhy(ok)).toBe('');
    expect(storedAnswerNotKeptWhy(new Response('x', { status: 301, headers: { ...PAGE_HEADERS, location: '/book/b' } }))).toBe('status_301');
    expect(storedAnswerNotKeptWhy(new Response('x', { status: 200, headers: { 'content-type': 'text/html' } }))).toBe('cdn_cc');
    expect(storedAnswerNotKeptWhy(new Response('x', { status: 200, headers: { 'content-type': 'text/html' } }), 'shared')).toBe('');
    expect(storedAnswerNotKeptWhy(new Response('x', { status: 200, headers: { 'set-cookie': 'a=1' } }), 'shared')).toBe('set_cookie');
  });

  it('the stored key is apart from the short copy and the purge helpers name it', () => {
    expect(storedCopyKey('https://sourcelibrary.org/book/a?b=1&utm_source=x')).toBe('https://sourcelibrary.org/_box/stored-copy/book/a?b=1');
    expect(BOX_STORED_COPY_PREFIX).toBe(STORED_COPY_PREFIX);
    expect(STORED_COPY_PREFIX.startsWith(BOX_CACHE_PREFIX)).toBe(false);
    expect(BOX_CACHE_PREFIX.startsWith(STORED_COPY_PREFIX)).toBe(false);
    for (const p of ['/book/hesiod', '/es/book/hesiod', '/collections/alchemy', '/book/hesiod/page/3']) {
      expect(publicUrlsForPath(p), p).toContain(storedCopyKey(`https://sourcelibrary.org${p}`));
      expect(boxStoredTwin(`https://sourcelibrary.org${p}`), p).toBe(storedCopyKey(`https://sourcelibrary.org${p}`));
    }
    expect(publicUrlsForPath('/book/hesiod')).toContain(storedCopyKey('https://sourcelibrary.org/es/book/hesiod'));
    expect(boxStoredTwin('https://bph.sourcelibrary.org/book/x')).toBeNull();
    expect(publicUrlsForPath('/give')).toEqual(['https://sourcelibrary.org/give']);
  });
});

describe('wrangler.toml and check-config (#1602)', () => {
  const toml = readFileSync(join(__dirname, '../../workers/web-origin/wrangler.toml'), 'utf8');

  // Shipped OFF until 2026-12-03 08:52 UTC; on since, on Derek's yes, after the staff outage test passed from two
  // data centres (README, "The stored copy", State).
  it('ships the stored copy ON, with a life of at most a day', () => {
    const m = /^STORED_COPY\s*=\s*"([^"]*)"/m.exec(toml);
    expect(m, 'STORED_COPY is written out in [vars]').not.toBeNull();
    expect(storedCopyMode({ STORED_COPY: m![1] })).toBe('on');
    // A day, not the default week: a page withheld by a script that does not purge keeps its copy until the
    // life runs out. Raising this needs the withhold and containment scripts shown to purge first (#1602).
    const life = /^STORED_COPY_MAX_S\s*=\s*"([^"]*)"/m.exec(toml);
    expect(life, 'STORED_COPY_MAX_S is written out in [vars]').not.toBeNull();
    expect(storedMaxS({ STORED_COPY_MAX_S: life![1] })).toBeLessThanOrEqual(86400);
  });

  it('check-config refuses a STORED_COPY value the Worker would read as off by mistake', () => {
    expect(checkConfig(toml)).toEqual([]);
    expect(checkConfig(toml.replace(/^STORED_COPY\s*=.*$/m, 'STORED_COPY = "on"')).join('\n')).toMatch(/STORED_COPY/);
    expect(checkConfig(toml.replace(/^STORED_COPY\s*=.*$/m, 'STORED_COPY = "staff"'))).toEqual([]);
    expect(checkConfig(toml.replace(/^STORED_COPY\s*=.*$/m, 'STORED_COPY = "1"'))).toEqual([]);
  });
});
