/**
 * The web-origin Worker's copy of a book's front page for the search crawlers (v3 #1717).
 *
 * Readers' page URLs rarely repeat inside the copy's life; the search crawlers' front pages do, and
 * every one was a box render. With BOT_EDGE_COPY=1 a named search crawler asking for a book's front
 * page is answered from a copy this data centre kept, under its own key. What these tests hold: a
 * reader never gets a crawler's copy nor a crawler a reader's; a refusal, a redirect sent `no-store`
 * or an error is never kept; off is exactly the behaviour before; and a purge names the key.
 *
 * The Cache API is simulated by memCache() (one data centre; an expired entry is never returned).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BOX_CACHE_PREFIX,
  COPY_CRAWLERS,
  REFUSED_CRAWLERS,
  CRAWLER_COPY_PREFIX,
  STORED_COPY_PREFIX,
  LOCALE_PREFIXES,
  boxCacheKey,
  crawlerCopyKey,
  crawlerCopyNotUsedWhy,
  handle,
  isBot,
  resetBreaker,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
} from '../../workers/web-origin/src/index';
import { HTML_LIMITED_BOTS } from '../../src/lib/html-limited-bots';
import { publicUrlsForPath, boxCrawlerUrlForPath, BOX_CRAWLER_COPY_PREFIX } from '../../src/lib/cloudflare-cache';
import { boxCrawlerTwin, purgeUrls } from '../../scripts/lib/cloudflare-purge.mjs';
import { checkConfig } from '../../workers/web-origin/check-config.mjs';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const APPLEBOT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const CLAUDE_USER = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)';
const CCBOT = 'CCBot/2.0 (https://commoncrawl.org/faq/)';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  'cdn-cache-control': 'public, max-age=86400, stale-while-revalidate=3600',
};
const NO_STORE = { 'cache-control': 'no-store', 'cdn-cache-control': 'no-store', 'cloudflare-cdn-cache-control': 'no-store' };
const doc = (s: string) => `<!DOCTYPE html><html><head><title>${s}</title></head><body>${s}</body></html>`;

type Point = { blobs: string[]; doubles: number[] };
function env(over: Partial<Env> & Record<string, unknown> = {}) {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  return {
    PERCENT: '100', BOT_PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX},BOX_WEB3=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123',
    BOT_EDGE_COPY: '1', METRICS, points, ...over,
  } as Env & { points: Point[] };
}

function req(path = '/book/alchemy', o: { ua?: string; headers?: Record<string, string>; method?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? APPLEBOT, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  const r = new Request(`https://sourcelibrary.org${path}`, { method: o.method ?? 'GET', headers });
  Object.defineProperty(r, 'cf', { value: { colo: 'IAD', country: 'US' } });
  return r;
}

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
  return { cache, store, ops };
}

type Origin = (r: Request) => Promise<Response>;
const boxSays = (body: string, status = 200, headers: Record<string, string> = PAGE_HEADERS): Origin => async () => {
  const out = new Response(status === 301 || status === 308 || status === 307 ? null : body, { status, headers });
  out.headers.set('x-sl-origin', 'box');
  return out;
};

/** The boxes, the shared name (answers as the zone would on a MISS) and Vercel; `seen` is what each box request carried. */
function world(box: Origin, vercel: Origin = async () => new Response('vercel', { status: 200 })) {
  const calls: string[] = [];
  const seen: Request[] = [];
  const binding = { fetch: vi.fn(async (input: Request | string | URL) => { calls.push('box'); seen.push(input as Request); return box(input as Request); }) };
  const fetchImpl = vi.fn(async (input: Request | string | URL) => {
    const r = input instanceof Request ? input : new Request(String(input));
    if (r.url.startsWith(SHARED)) {
      calls.push('shared');
      const res = await box(r);
      const out = new Response(res.body, res);
      out.headers.set('cf-cache-status', 'MISS');
      return out;
    }
    calls.push('vercel');
    return vercel(r);
  });
  const jobs: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void jobs.push(p) };
  return { calls, seen, binding, fetchImpl, ctx, settle: () => Promise.all(jobs) };
}

function run(r: Request, e: Env, w: ReturnType<typeof world>, cache: EdgeCache | null) {
  const wired = { ...e, BOX_WEB2: w.binding, BOX_WEB3: w.binding } as Env;
  return handle(r, wired, w.fetchImpl, w.ctx, cache, async () => 0, () => 0);
}
const last = (e: { points: Point[] }) => e.points[e.points.length - 1].blobs;
const CRAWLER_KEY = (p: string) => `https://sourcelibrary.org${CRAWLER_COPY_PREFIX}${p}`;

beforeEach(() => resetBreaker());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the crawlers named for a copy (#1717)', () => {
  const proxy = readFileSync(join(__dirname, '../../src/proxy.ts'), 'utf8');
  const blocked = /const BLOCKED_BOT_PATTERNS = \[([\s\S]*?)\];/.exec(proxy);

  it('reads the proxy\'s blocked list', () => {
    expect(blocked, 'BLOCKED_BOT_PATTERNS in src/proxy.ts').not.toBeNull();
    expect(blocked![1]).toMatch(/'CCBot'/);
  });

  const blockedNames = [...(blocked?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const blockedRe = new RegExp(blockedNames.join('|') || '(?!)', 'i');
  const COPY_RE = new RegExp(COPY_CRAWLERS.join('|'), 'i');

  for (const name of COPY_CRAWLERS) {
    it(`${name}: a bot to the Worker, rendered as one, and not refused by the proxy`, () => {
      const ua = `Mozilla/5.0 (compatible; ${name}/2.1; +http://example.com/bot.html)`;
      expect(isBot(ua), 'isBot').toBe(true);
      // One rendering for every crawler that shares the copy: metadata in <head> (#1319).
      expect(HTML_LIMITED_BOTS.test(ua), 'htmlLimitedBots').toBe(true);
      // The proxy answers a blocked crawler 403: such a name must never read a page from a copy.
      expect(blockedRe.test(ua), 'BLOCKED_BOT_PATTERNS').toBe(false);
    });
  }

  it('no name the proxy refuses matches the list, in either direction', () => {
    for (const b of blockedNames) expect(COPY_RE.test(`${b}/1.0 (+http://example.com)`), b).toBe(false);
  });

  it('the Worker\'s refused list is the proxy\'s, name for name', () => {
    expect([...REFUSED_CRAWLERS].sort()).toEqual([...blockedNames].sort());
  });

  it('a refused name beside a listed one never uses the copy: the proxy would answer it 403', () => {
    for (const b of blockedNames) {
      for (const ua of [`${b}/2.0 (compatible; Googlebot/2.1)`, `Mozilla/5.0 (compatible; bingbot/2.0) ${b.toLowerCase()}`]) {
        const r = new Request('https://sourcelibrary.org/book/alchemy', { headers: { 'user-agent': ua } });
        expect(crawlerCopyNotUsedWhy(r, { ...env(), BOT_EDGE_COPY: '1' } as Env, 'bot'), ua).toBe('bot');
      }
    }
  });
});

describe('who may use the crawlers\' copy (#1717)', () => {
  const e = env();
  const why = (path: string, o: Parameters<typeof req>[1] = {}, reason = 'bot', over: Partial<Env> = {}) =>
    crawlerCopyNotUsedWhy(req(path, o), { ...e, ...over }, reason);

  it('a named search crawler on a book\'s front page, or its localized twin', () => {
    expect(why('/book/alchemy')).toBe('');
    expect(why('/book/alchemy', { ua: GOOGLEBOT })).toBe('');
    for (const l of LOCALE_PREFIXES) expect(why(`/${l}/book/alchemy`), l).toBe('');
    // A tracking parameter is left out of the key, as for readers (#904 N5).
    expect(why('/book/alchemy?utm_source=x')).toBe('');
    expect(crawlerCopyKey('https://sourcelibrary.org/book/alchemy?utm_source=x')).toBe(CRAWLER_KEY('/book/alchemy'));
  });

  it('off unless BOT_EDGE_COPY is exactly "1"', () => {
    for (const v of [undefined, '', '0', 'on', 'true', 'staff']) expect(why('/book/alchemy', {}, 'bot', { BOT_EDGE_COPY: v }), String(v)).toBe('bot');
  });

  it('never a reader, staff, or a bot outside the list', () => {
    expect(why('/book/alchemy', { ua: CHROME }, 'bucket')).toBe('not_bot');
    expect(why('/book/alchemy', {}, 'staff')).toBe('not_bot');
    for (const ua of [GPTBOT, CLAUDE_USER, CCBOT, 'curl/8.4.0 libcurl', 'python-requests/2.31']) expect(why('/book/alchemy', { ua }), ua).toBe('bot');
  });

  it('never a single page, a query string, a file, an RSC request, a credential or another host', () => {
    expect(why('/book/alchemy/page/abc')).toBe('not_front');
    expect(why('/book/alchemy/read')).toBe('not_front');
    expect(why('/es/book/alchemy/page/abc')).toBe('not_front');
    expect(why('/book/alchemy?page=3')).toBe('query');
    expect(why('/book/alchemy?ns=1')).toBe('query');
    expect(why('/book/alchemy.json')).toBe('extension');
    expect(why('/book/alchemy?_rsc=abc')).toBe('rsc');
    expect(why('/book/alchemy', { headers: { rsc: '1' } })).toBe('rsc');
    expect(why('/book/alchemy', { headers: { authorization: 'Bearer x' } })).toBe('auth');
    expect(why('/book/alchemy', { headers: { cookie: 'next-auth.session-token=abc' } })).toBe('session');
    expect(why('/book/alchemy', { method: 'HEAD' })).toBe('method');
    expect(why('/collections/alchemy')).not.toBe('');
    expect(why('/book/alchemy', {}, 'bot', { BOX_EDGE_CACHE: '0' })).toBe('off');
    const tenant = new Request('https://bph.sourcelibrary.org/book/alchemy', { headers: { 'user-agent': APPLEBOT } });
    expect(crawlerCopyNotUsedWhy(tenant, e, 'bot')).toBe('path');
  });

  it('the key is apart from every reader key', () => {
    for (const other of [BOX_CACHE_PREFIX, STORED_COPY_PREFIX]) {
      expect(CRAWLER_COPY_PREFIX.startsWith(other)).toBe(false);
      expect(other.startsWith(CRAWLER_COPY_PREFIX)).toBe(false);
    }
    expect(CRAWLER_COPY_PREFIX.startsWith('/_box/')).toBe(true);
  });
});

describe('BOT_EDGE_COPY=1: a crawler\'s front page is kept and answered from its own copy (#1717)', () => {
  it('first a box render, kept under the crawler key only; then a hit that reaches no box', async () => {
    const e = env();
    const c = memCache();
    const w = world(boxSays(doc('for a crawler')));
    const first = await run(req('/book/alchemy'), e, w, c.cache);
    await w.settle();
    expect(first.status).toBe(200);
    expect(await first.text()).toBe(doc('for a crawler'));
    expect(first.headers.get('x-sl-edge-cache')).toBe('MISS');
    expect(w.calls).toEqual(['box']);
    expect([...c.store.keys()]).toEqual([CRAWLER_KEY('/book/alchemy')]);
    expect(last(e).slice(0, 5)).toEqual(['box', 'bot', 'page', 'web2', 'miss']);
    // The box was asked as a crawler is today: its own User-Agent, so the proxy's rules apply to it.
    expect(w.seen[0].headers.get('user-agent')).toBe(APPLEBOT);

    // Another named crawler, same data centre: the same copy (one rendering for all of them).
    const second = await run(req('/book/alchemy', { ua: GOOGLEBOT }), e, w, c.cache);
    expect(second.status).toBe(200);
    expect(await second.text()).toBe(doc('for a crawler'));
    expect(second.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(second.headers.get('x-sl-edge-copy')).toBe('crawler');
    expect(second.headers.get('x-sl-origin')).toBe('box');
    // The browser rule the box sent comes back; the edge rule the copy was kept by does not leak.
    expect(second.headers.get('cache-control')).toBe(PAGE_HEADERS['cache-control']);
    expect(second.headers.has('set-cookie')).toBe(false);
    expect(w.calls).toEqual(['box']);
    const b = last(e);
    expect(b.slice(0, 5)).toEqual(['box', 'bot', 'page', 'cache', 'hit']);
    expect(b[6]).toBe('bot'); // blob7: who
  });

  it('the copy runs out after EDGE_TTL_MAX_S', async () => {
    let now = 1_800_000_000_000;
    const e = env({ EDGE_TTL_MAX_S: '600' });
    const c = memCache(() => now);
    const w = world(boxSays(doc('p')));
    await run(req(), e, w, c.cache);
    await w.settle();
    now += 599_000;
    expect((await run(req(), e, w, c.cache)).headers.get('x-sl-edge-cache')).toBe('HIT');
    now += 2_000;
    expect((await run(req(), e, w, c.cache)).headers.get('x-sl-edge-cache')).toBe('MISS');
    expect(w.calls).toEqual(['box', 'box']);
  });

  it('a reader never gets the crawlers\' copy, and a crawler never a reader\'s', async () => {
    const e = env();
    const c = memCache();
    // A crawler's copy is in the data centre.
    const crawl = world(boxSays(doc('CRAWLER PAGE')));
    await run(req('/book/alchemy'), e, crawl, c.cache);
    await crawl.settle();
    // A reader asks for the same URL: a box render of its own, kept under the readers' key.
    const read = world(boxSays(doc('READER PAGE')));
    const reader = await run(req('/book/alchemy', { ua: CHROME }), e, read, c.cache);
    await read.settle();
    expect(await reader.text()).toBe(doc('READER PAGE'));
    expect(read.calls).toEqual(['box']);
    expect(c.ops.filter((o) => o.url.includes(CRAWLER_COPY_PREFIX)).map((o) => o.op)).toEqual(['match', 'put']);
    expect(new Set(c.store.keys())).toEqual(new Set([CRAWLER_KEY('/book/alchemy'), boxCacheKey('https://sourcelibrary.org/book/alchemy')]));

    // A second book has only a READER copy: a crawler renders its own and never reads the reader key.
    const c2 = memCache();
    const read2 = world(boxSays(doc('READER PAGE 2')));
    await run(req('/book/hesiod', { ua: CHROME }), e, read2, c2.cache);
    await read2.settle();
    const before = c2.ops.length;
    const crawl2 = world(boxSays(doc('CRAWLER PAGE 2')));
    const res = await run(req('/book/hesiod'), e, crawl2, c2.cache);
    await crawl2.settle();
    expect(await res.text()).toBe(doc('CRAWLER PAGE 2'));
    expect(crawl2.calls).toEqual(['box']);
    expect(c2.ops.slice(before).every((o) => o.url === CRAWLER_KEY('/book/hesiod'))).toBe(true);
  });

  it('with the shared copy on, a crawler still never takes it and a reader never reads the crawler key', async () => {
    const e = env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    const c = memCache();
    const w = world(boxSays(doc('p')));
    await run(req('/book/alchemy'), e, w, c.cache);
    await w.settle();
    expect(w.calls).toEqual(['box']); // the VPC binding, not the shared name
    const r = world(boxSays(doc('reader')));
    await run(req('/book/alchemy', { ua: CHROME }), e, r, c.cache);
    await r.settle();
    expect(r.calls[0]).toBe('shared');
    expect(c.ops.filter((o) => o.url.includes(CRAWLER_COPY_PREFIX)).map((o) => o.op)).toEqual(['match', 'put']);
  });

  it('a bot outside the list, a single page and a query string stay box renders with no cache read', async () => {
    const e = env();
    const c = memCache();
    const w = world(boxSays(doc('p')));
    for (const [path, ua, token] of [
      ['/book/alchemy', GPTBOT, 'bot'],
      ['/book/alchemy', CLAUDE_USER, 'bot'],
      ['/book/alchemy/page/abc', APPLEBOT, 'not_front'],
      ['/book/alchemy?page=3', APPLEBOT, 'query'],
    ] as const) {
      const res = await run(req(path, { ua }), e, w, c.cache);
      expect(res.headers.get('x-sl-edge-cache'), path).toBe('BYPASS');
      expect(last(e)[4], path).toBe('bypass');
      expect(last(e)[8], path).toBe(token); // blob9: why
    }
    await w.settle();
    expect(c.ops).toEqual([]);
    expect(c.store.size).toBe(0);
    expect(w.calls).toEqual(['box', 'box', 'box', 'box']);
  });

  it('a refusal, a `no-store` redirect, a temporary redirect, a cookie and an answer with no public edge rule are never kept', async () => {
    const e = env();
    for (const [label, box, token] of [
      ['a 403 pitch', boxSays('SOURCE LIBRARY pitch', 403, { 'content-type': 'text/plain', ...NO_STORE }), 'status_403'],
      ['the #1109 301, sent no-store', boxSays('', 301, { location: 'https://sourcelibrary.org/book/alchemy', ...NO_STORE }), 'cdn_cc'],
      ['a 307', boxSays('', 307, { location: '/book/other', 'cdn-cache-control': 'public, max-age=86400' }), 'status_307'],
      ['a 301 off the site', boxSays('', 301, { location: 'https://example.com/x', 'cdn-cache-control': 'public, max-age=86400' }), 'location'],
      ['a page that sets a cookie', boxSays(doc('p'), 200, { ...PAGE_HEADERS, 'set-cookie': 'a=1' }), 'set_cookie'],
      ['a page marked private', boxSays(doc('p'), 200, { 'content-type': 'text/html', 'cdn-cache-control': 'private, no-store' }), 'cdn_cc'],
      ['a 429', boxSays('slow down', 429, { 'content-type': 'text/plain', ...NO_STORE }), 'status_429'],
    ] as const) {
      const c = memCache();
      const w = world(box);
      const res = await run(req('/book/alchemy'), e, w, c.cache);
      await w.settle();
      expect(c.store.size, label).toBe(0);
      expect(c.ops.filter((o) => o.op === 'put'), label).toEqual([]);
      expect(res.headers.get('x-sl-edge-cache'), label).toBe('BYPASS');
      expect(last(e)[8], label).toBe(token);
    }
  });

  it('a box error or a box 404 is answered by Vercel and nothing is kept', async () => {
    const e = env();
    for (const box of [boxSays('boom', 500, { 'content-type': 'text/html' }), boxSays('not found', 404, { 'content-type': 'text/html' })]) {
      const c = memCache();
      const w = world(box, async () => new Response('vercel answer', { status: 200, headers: PAGE_HEADERS }));
      const res = await run(req('/book/alchemy'), e, w, c.cache);
      await w.settle();
      expect(await res.text()).toBe('vercel answer');
      expect(c.store.size).toBe(0);
    }
  });

  it('an on-site permanent redirect the box marks public is kept, as for readers (an id-form URL to its slug)', async () => {
    const e = env();
    const c = memCache();
    const w = world(boxSays('', 301, { location: '/book/alchemy', 'cdn-cache-control': 'public, max-age=86400' }));
    await run(req('/book/6a58f5121234567890abcdef'), e, w, c.cache);
    await w.settle();
    const again = await run(req('/book/6a58f5121234567890abcdef'), e, w, c.cache);
    expect(again.status).toBe(301);
    expect(again.headers.get('location')).toBe('/book/alchemy');
    expect(w.calls).toEqual(['box']);
  });

  it('a cache that throws is a miss, never an error page', async () => {
    const broken: EdgeCache = { match: async () => { throw new Error('cache down'); }, put: async () => { throw new Error('cache down'); } };
    const w = world(boxSays(doc('p')));
    const res = await run(req(), env(), w, broken);
    await w.settle();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(doc('p'));
  });
});

describe('BOT_EDGE_COPY off (the code default): every bot request as before (#1717)', () => {
  for (const [label, over] of [['unset', { BOT_EDGE_COPY: undefined }], ['"0"', { BOT_EDGE_COPY: '0' }], ['a typo ("on")', { BOT_EDGE_COPY: 'on' }]] as const) {
    it(`${label}: no copy is read, written or served, even one already in the data centre`, async () => {
      const e = env(over);
      const c = memCache();
      c.store.set(CRAWLER_KEY('/book/alchemy'), { status: 200, headers: [['content-type', 'text/html'], ['cache-control', 'public, max-age=600']], body: doc('OLD COPY'), until: Date.now() + 600_000 });
      const w = world(boxSays(doc('fresh')));
      const res = await run(req('/book/alchemy'), e, w, c.cache);
      await w.settle();
      expect(await res.text()).toBe(doc('fresh'));
      expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
      expect(c.ops).toEqual([]);
      expect(last(e).slice(0, 5)).toEqual(['box', 'bot', 'page', 'web2', 'bypass']);
      expect(last(e)[8]).toBe('bot');
    });
  }
});

describe('purge: both helpers name the crawlers\' copy of a front page and of its twins (#1717)', () => {
  it('the app helper', () => {
    expect(BOX_CRAWLER_COPY_PREFIX).toBe(CRAWLER_COPY_PREFIX);
    const urls = publicUrlsForPath('/book/hesiod');
    for (const l of ['', ...LOCALE_PREFIXES.map((x) => `/${x}`)]) expect(urls, l).toContain(crawlerCopyKey(`https://sourcelibrary.org${l}/book/hesiod`));
    expect(publicUrlsForPath('/es/book/hesiod')).toContain(CRAWLER_KEY('/es/book/hesiod'));
    // Only what the Worker can have kept: never a single page, a query string, the bare /book or a family page.
    for (const p of ['/book/hesiod/page/3', '/book/hesiod?page=3', '/book', '/collections/alchemy', '/give', '/bookmarks/x']) {
      expect(boxCrawlerUrlForPath(p), p).toBeNull();
      expect(publicUrlsForPath(p).some((u) => u.includes(CRAWLER_COPY_PREFIX)), p).toBe(false);
    }
  });

  it('the script helper, and what it sends', async () => {
    expect(boxCrawlerTwin('https://sourcelibrary.org/book/hesiod')).toBe(CRAWLER_KEY('/book/hesiod'));
    expect(boxCrawlerTwin('https://sourcelibrary.org/nl/book/hesiod')).toBe(CRAWLER_KEY('/nl/book/hesiod'));
    for (const u of ['https://sourcelibrary.org/book/hesiod/page/3', 'https://sourcelibrary.org/book/hesiod?page=3', 'https://sourcelibrary.org/book', 'https://bph.sourcelibrary.org/book/hesiod', 'https://sourcelibrary.org/collections/x']) {
      expect(boxCrawlerTwin(u), u).toBeNull();
    }
    process.env.CLOUDFLARE_ZONE_ID = 'zone';
    process.env.CLOUDFLARE_API_TOKEN = 'token';
    const sent: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) => {
      sent.push(...(JSON.parse(String((init as RequestInit).body)).files as string[]));
      return new Response(JSON.stringify({ success: true }));
    });
    await purgeUrls(['https://sourcelibrary.org/book/hesiod']);
    expect(new Set(sent)).toEqual(new Set(publicUrlsForPath('/book/hesiod')));
    expect(sent).toContain(CRAWLER_KEY('/zh/book/hesiod'));
    delete process.env.CLOUDFLARE_ZONE_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
  });

  it('every key the Worker can keep is one a purge of that page names', () => {
    for (const p of ['/book/hesiod', '/la/book/hesiod', '/book/hesiod?utm_source=x&fbclid=1']) {
      const r = req(p);
      expect(crawlerCopyNotUsedWhy(r, env(), 'bot'), p).toBe('');
      const path = new URL(r.url).pathname;
      expect(publicUrlsForPath(path), p).toContain(crawlerCopyKey(r.url));
    }
  });
});

describe('wrangler.toml and check-config (#1717)', () => {
  const toml = readFileSync(join(__dirname, '../../workers/web-origin/wrangler.toml'), 'utf8');

  it('BOT_EDGE_COPY is written out, with a value the Worker reads as meant', () => {
    const m = /^BOT_EDGE_COPY\s*=\s*"([^"]*)"/m.exec(toml);
    expect(m, 'BOT_EDGE_COPY is written out in [vars]').not.toBeNull();
    expect(['0', '1']).toContain(m![1]);
  });

  it('check-config refuses a value the Worker would read as off by mistake', () => {
    expect(checkConfig(toml)).toEqual([]);
    expect(checkConfig(toml.replace(/^BOT_EDGE_COPY\s*=.*$/m, 'BOT_EDGE_COPY = "on"')).join('\n')).toMatch(/BOT_EDGE_COPY/);
    expect(checkConfig(toml.replace(/^BOT_EDGE_COPY\s*=.*$/m, 'BOT_EDGE_COPY = "0"'))).toEqual([]);
  });
});
