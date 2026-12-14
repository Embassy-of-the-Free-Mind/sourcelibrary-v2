/**
 * The reader-origin split Worker (#8384): every routing branch, the box's request shape,
 * and the fallback to Vercel when the box is down, slow, or answers 5xx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  STAFF_COOKIE,
  decide,
  handle,
  isBot,
  percentOf,
  boxRequest,
  resetBreaker,
  bucketFor,
  addressKey,
  failOpen,
  softError,
  assetAskedBy,
  DEFAULT_DEADLINE_MS,
  type AnalyticsEngine,
  type BoxBinding,
  type Env,
} from '../../workers/web-origin/src/index';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const BOX = 'https://box1.sourcelibrary.org';
/** One box, as BOX_BINDINGS: the VPC binding BOX_BOX1, addressed as box1.sourcelibrary.org (#919). */
const ONE = `BOX_BOX1=${BOX}`;

/**
 * A VPC binding not yet given a handler: H() wires it to the test's fake fetch (which tells
 * the boxes apart by the origin's host, as Caddy's site address does). Called unwired, it
 * fails the test's request loudly.
 */
type TestBinding = BoxBinding & { unwired?: true };
const unwired = (): TestBinding => ({ unwired: true, fetch: async () => { throw new Error('binding not wired by the test'); } });
type TestEnv = Env & { points: unknown[]; BOX_BOX1?: TestBinding; BOX_BOX2?: TestBinding };

function env(over: Partial<TestEnv> = {}): TestEnv {
  const points: unknown[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p) };
  return {
    PERCENT: '0', BOX_BINDINGS: ONE, BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123', METRICS, points,
    BOX_BOX1: unwired(), BOX_BOX2: unwired(), ...over,
  };
}
/** The env with every unwired binding sending to `f`; the same METRICS and points. */
function wire<E extends Env>(e: E, f?: (input: Request | string | URL, init?: RequestInit) => Promise<Response>): E {
  if (!f) return e;
  const out = { ...e } as unknown as Record<string, unknown>;
  for (const k of ['BOX_BOX1', 'BOX_BOX2']) if ((out[k] as TestBinding | undefined)?.unwired) out[k] = { fetch: f };
  return out as unknown as E;
}

function req(path = '/book/alchemy/page/abc', init: { method?: string; cookie?: string; ua?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'user-agent': init.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', ...init.headers };
  if (init.cookie) headers.cookie = init.cookie;
  return new Request(`https://sourcelibrary.org${path}`, { method: init.method ?? 'GET', headers });
}

/** A fake fetch: box URLs get `box`, anything else (the same URL, i.e. Vercel) gets `vercel`. */
function fakeFetch(box: (r: Request, init?: RequestInit) => Promise<Response>) {
  const calls: { url: string; to: 'box' | 'vercel'; req: Request }[] = [];
  const fn = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input));
    if (r.url.startsWith(BOX)) {
      calls.push({ url: r.url, to: 'box', req: r });
      return fromCaddy(await box(r, init));
    }
    calls.push({ url: r.url, to: 'vercel', req: r });
    return new Response('vercel page', { status: 200 });
  });
  return { fn, calls };
}
/**
 * A box answer as the Worker sees it through Caddy: every answer from Next carries
 * `X-SL-Origin: box` (Caddyfile header_down). `x-test-raw` marks Caddy's own answers
 * (its 403, its 404), which carry no such header.
 */
function fromCaddy(res: Response): Response {
  if (res.headers.has('x-test-raw')) return res;
  const out = new Response(res.body, res);
  out.headers.set('x-sl-origin', 'box');
  return out;
}
/** The first three blobs of every data point (outcome, reason, kind). */
const heads = (e: { points: unknown[] }) => e.points.map((p) => (p as { blobs: string[] }).blobs.slice(0, 3));
beforeEach(() => resetBreaker());

/**
 * Tests name a reader's bucket with this cookie. The Worker itself reads no bucket cookie
 * (#904 item 1): the bucket comes from the address, so the tests inject it through
 * handle()'s bucketOf and decide()'s bucket argument.
 */
const BUCKET_COOKIE = 'test_bucket';
function cookieBucket(r: Request): number | null {
  const m = /(?:^|;\s*)test_bucket=(\d{1,2})(?:;|$)/.exec(r.headers.get('cookie') ?? '');
  return m ? Number(m[1]) : null;
}
const D = (r: Request, e: Env, fallback: number | null = null) => decide(r, e, cookieBucket(r) ?? fallback);
const H = (r: Request, e: Env, f?: Parameters<typeof handle>[2], c: Parameters<typeof handle>[3] = null, cache: Parameters<typeof handle>[4] = null, rand?: () => number) =>
  handle(r, wire(e, f), f, c, cache, async (x) => cookieBucket(x) ?? 0, rand ?? (() => 0));

const okBox = () => fakeFetch(async () => new Response('box page', { status: 200 }));

describe('D()', () => {
  it('PERCENT=0 (the default) sends nobody', () => {
    for (let b = 0; b < 100; b++) {
      expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=${b}` }), env()).target).toBe('vercel');
    }
  });

  it('a bucket under PERCENT goes to the box, at or over it stays on Vercel', () => {
    const e = env({ PERCENT: '5' });
    expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=4` }), e)).toMatchObject({ target: 'box', reason: 'bucket', bucket: 4 });
    expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=5` }), e)).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=99` }), env({ PERCENT: '100' })).target).toBe('box');
  });

  it('a reader with no address (no bucket) stays on Vercel; staff still reach a box', () => {
    expect(decide(req('/book/x'), env({ PERCENT: '100' }), null)).toMatchObject({ target: 'vercel', reason: 'no_address' });
    expect(decide(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123` }), env(), null).target).toBe('box');
  });

  // #904 item 1: fails on the merged code, which read the bucket from a client-written cookie.
  it('a client cannot choose the box by writing a bucket cookie', async () => {
    const e = env({ PERCENT: '1' });
    const { fn, calls } = okBox();
    // The merged Worker's own cookie name and value 0: the lowest bucket, always a box at PERCENT ≥ 1.
    for (let ip = 1; ip <= 40; ip++) {
      const r = req('/book/x', { cookie: 'sl_bucket=0', headers: { 'cf-connecting-ip': `203.0.113.${ip}` } });
      const b = await bucketFor(r, e);
      await handle(r, wire(e, fn), fn, null, null);
      // Only an address whose own bucket is under PERCENT may reach a box, cookie or not.
      if (b !== 0) expect(calls.at(-1)!.to).toBe('vercel');
    }
    expect(calls.filter((c) => c.to === 'box').length).toBeLessThan(5);
  });

  it('the bucket comes from the address: stable for one reader, spread across readers, keyed by the secret', async () => {
    const e = env();
    const at = (ip: string, ee: Env = e) => bucketFor(req('/book/x', { headers: { 'cf-connecting-ip': ip } }), ee);
    expect(await at('198.51.100.7')).toBe(await at('198.51.100.7'));
    // One IPv6 /64 is one reader (privacy addresses rotate inside it).
    expect(await at('2001:db8:1:2::abcd')).toBe(await at('2001:0db8:0001:0002:ffff:0:0:1'));
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) seen.add((await at(`10.${i >> 8}.${i & 255}.1`))!);
    expect(seen.size).toBeGreaterThan(90);
    expect([...seen].every((b) => b >= 0 && b < 100)).toBe(true);
    // Another secret, another bucket for most addresses: not predictable without BOX_SECRET.
    let differ = 0;
    for (let i = 0; i < 50; i++) if ((await at(`10.0.0.${i}`)) !== (await at(`10.0.0.${i}`, env({ BOX_SECRET: 'other' })))) differ++;
    expect(differ).toBeGreaterThan(40);
    expect(await at('')).toBeNull();
    expect(await at('not an ip')).toBeNull();
    expect(await bucketFor(req('/book/x'), env({ BOX_SECRET: '' }))).toBeNull();
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
  });

  // #904 item 1: fails on the merged code, which sent /read to a box like any /book path.
  it('/book/<id>/read never goes to a box, staff included', () => {
    const e = env({ PERCENT: '100' });
    for (const p of ['/book/abc/read', '/book/abc/read/', '/book/abc/read?part=2', '/book/abc/read/2']) {
      expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0; ${STAFF_COOKIE}=staff-token-123` }), e).reason, p).toBe('read');
    }
    expect(D(req('/book/reader/page/1', { cookie: `${BUCKET_COOKIE}=0` }), e).target).toBe('box');
    expect(D(req('/book/abc/reading-list', { cookie: `${BUCKET_COOKIE}=0` }), e).target).toBe('box');
  });

  // #1254: fails on the code before it, which sent the card to a box, where it always failed (502).
  it('a link-preview card never goes to a box, staff included', () => {
    const e = env({ PERCENT: '100' });
    const cards = [
      '/book/x/opengraph-image', '/book/x/page/3/opengraph-image', '/book/x/opengraph-image?1a2b3c4d',
      '/book/x/opengraph-image-1a2b3c', '/book/x/twitter-image', '/book/x/page/3/twitter-image/0',
    ];
    for (const p of cards) {
      expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0` }), e), p).toMatchObject({ target: 'vercel', reason: 'card' });
      expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0; ${STAFF_COOKIE}=staff-token-123` }), e).reason, p).toBe('card');
    }
    // The reader pages around a card, and slugs that only look like one, still go to a box.
    for (const p of ['/book/x', '/book/x/page/3', '/book/opengraph-image', '/book/opengraph-image/page/1', '/book/x/opengraph-image-of-hermes']) {
      expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0` }), e).target, p).toBe('box');
    }
  });

  it('PERCENT that is not a number means 0; above 100 means 100', () => {
    for (const p of [undefined, '', 'ten', '-5', 'NaN']) expect(percentOf({ PERCENT: p })).toBe(0);
    expect(percentOf({ PERCENT: '250' })).toBe(100);
    expect(percentOf({ PERCENT: '2.5' })).toBe(2.5);
  });

  it('non-GET stays on Vercel', () => {
    for (const method of ['POST', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
      expect(D(req('/book/x', { method, cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100' })).reason).toBe('method');
    }
  });

  it('any session cookie stays on Vercel, even with the staff cookie', () => {
    const e = env({ PERCENT: '100' });
    for (const name of ['__Secure-authjs.session-token', 'authjs.session-token', 'next-auth.session-token', '__Secure-authjs.session-token.0']) {
      expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=0; ${name}=jwt` }), e).reason, name).toBe('session');
      expect(D(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123; ${name}=jwt` }), e).reason).toBe('session');
    }
    // A cookie that merely mentions the words is not a session.
    expect(D(req('/book/x', { cookie: `${BUCKET_COOKIE}=0; theme=session-token-ish` }), e).target).toBe('box');
  });

  it('known bots stay on Vercel unless INCLUDE_BOTS=1', () => {
    const bots = ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'curl/8.4.0', 'python-requests/2.31', 'GPTBot/1.1', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0)', '', 'x'];
    for (const ua of bots) {
      expect(isBot(ua), ua).toBe(true);
      expect(D(req('/book/x', { ua, cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100' })).reason).toBe('bot');
      expect(D(req('/book/x', { ua, cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', INCLUDE_BOTS: '1' })).target).toBe('box');
    }
    expect(isBot(CHROME)).toBe(false);
    expect(isBot(IPHONE)).toBe(false);
  });

  it('stage 0: the staff cookie sends staff at PERCENT=0; a wrong token does not', () => {
    expect(D(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123` }), env())).toMatchObject({ target: 'box', reason: 'staff' });
    expect(D(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-12` }), env()).target).toBe('vercel');
    expect(D(req('/book/x', { cookie: `${STAFF_COOKIE}=anything` }), env({ STAFF_TOKEN: undefined })).target).toBe('vercel');
  });

  it('only /book and /book/* are eligible by PERCENT (the page families have their own share, #1538)', () => {
    const e = env({ PERCENT: '100' });
    expect(D(req('/book', { cookie: `${BUCKET_COOKIE}=0` }), e).target).toBe('box');
    for (const p of ['/books', '/bookmarks', '/api/books/x', '/how-it-works']) {
      expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0` }), e).reason, p).toBe('path');
    }
    // A family page at PERCENT=100 and no FAMILY_PERCENT: still Vercel (tests/unit/web-origin-page-families.test.ts).
    for (const p of ['/collections/alchemy', '/']) expect(D(req(p, { cookie: `${BUCKET_COOKIE}=0` }), e).reason, p).toBe('family_off');
  });

  it('without BOX_BINDINGS, its binding, or BOX_SECRET nothing goes to the box', () => {
    const staff = () => req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123` });
    expect(D(staff(), env({ BOX_SECRET: '' })).reason).toBe('unconfigured');
    expect(D(staff(), env({ BOX_BINDINGS: undefined })).reason).toBe('unconfigured');
    // Named in BOX_BINDINGS but not bound on the Worker (a deploy without its [[vpc_services]]).
    expect(D(staff(), env({ BOX_BOX1: undefined })).reason).toBe('unconfigured');
  });
});

describe('boxRequest()', () => {
  it('keeps path and query, adds the secret and the reader identity, never follows redirects', () => {
    const r = req('/book/alchemy/page/abc?lang=en&_rsc=1', {
      headers: { 'cf-ipcountry': 'NL', 'x-sl-client-ip': '6.6.6.6' },
      cookie: `${BUCKET_COOKIE}=1`,
    });
    const b = boxRequest(r, env());
    expect(b.url).toBe(`${BOX}/book/alchemy/page/abc?lang=en&_rsc=1`);
    expect(b.headers.get('x-sl-origin-secret')).toBe('s3cret');
    expect(b.headers.get('x-sl-client-ip')).toBe('198.51.100.7'); // client-sent value overwritten
    expect(b.headers.get('x-sl-client-country')).toBe('NL');
    expect(b.headers.get('cookie')).toBe(`${BUCKET_COOKIE}=1`);
    expect(b.redirect).toBe('manual');
  });

  it('does not send the operator pass on to a box: it is for the edge, and a box would log it', () => {
    const r = req('/book/alchemy', { headers: { 'x-sl-operator-pass': 'edge-only' } });
    expect(r.headers.get('x-sl-operator-pass')).toBe('edge-only');
    expect(boxRequest(r, env()).headers.get('x-sl-operator-pass')).toBeNull();
  });
});

describe('handle()', () => {
  it('Vercel path: the request is passed through untouched, the answer returned as Vercel sent it', async () => {
    const e = env({ VERCEL_SAMPLE: '1' });
    const sent = new Response('vercel page', { status: 200, headers: { 'cdn-cache-control': 'public, max-age=86400' } });
    const calls: Request[] = [];
    const fn = vi.fn(async (r: Request | string | URL) => { calls.push(r as Request); return sent; });
    const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=50` });
    const res = await H(r, e, fn);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(r);
    expect(res).toBe(sent);
    expect(heads(e)).toEqual([['vercel', 'bucket', 'page']]);
  });

  // #904 item 5: fails on the merged code (Set-Cookie sl_bucket for every new reader, and an
  // added X-SL-Origin header).
  it('PERCENT=0 changes nothing a reader can see: same Response, no cookie, no header, no box asked', async () => {
    // Both boxes bound, as deployed (#919): neither binding may be called.
    const b1 = vi.fn(async () => new Response('box page'));
    const b2 = vi.fn(async () => new Response('box page'));
    const e = env({ PERCENT: '0', BOX_BINDINGS: `BOX_BOX1=${BOX},BOX_BOX2=https://box2.sourcelibrary.org`, BOX_BOX1: { fetch: b1 }, BOX_BOX2: { fetch: b2 } });
    const browsers = [CHROME, IPHONE, 'Googlebot/2.1 (+http://www.google.com/bot.html)'];
    for (const ua of browsers) {
      for (const path of ['/book/x', '/book/x/page/3', '/book/x/read', '/book']) {
        for (const cookie of [undefined, 'theme=dark', '__Secure-authjs.session-token=jwt']) {
          const sent = new Response('vercel page', { status: 200, headers: { 'cache-control': 'private, no-store' } });
          const fn = vi.fn(async () => sent);
          const r = req(path, { ua, cookie });
          // The real bucket function, not the test cookie: what deploy would run.
          const res = await handle(r, e, fn, null, null);
          expect(fn).toHaveBeenCalledTimes(1);
          expect((fn.mock.calls[0] as unknown[])[0]).toBe(r);
          expect(res).toBe(sent);
          expect(res.headers.get('set-cookie')).toBeNull();
          expect(res.headers.get('x-sl-origin')).toBeNull();
        }
      }
    }
    expect(b1).not.toHaveBeenCalled();
    expect(b2).not.toHaveBeenCalled();
  });

  it('Vercel-path points are sampled one in VERCEL_SAMPLE and weighted', async () => {
    const e = env({ VERCEL_SAMPLE: '100' });
    const { fn } = okBox();
    let i = 0;
    const rand = () => (i++ % 100) / 100; // 0.00, 0.01, … : one in a hundred under 1/100
    for (let n = 0; n < 300; n++) await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=50` }), e, fn, null, null, rand);
    expect(e.points).toHaveLength(3);
    expect((e.points[0] as { doubles: number[] }).doubles[2]).toBe(100);
  });

  // #1254: a card for a reader in a box bucket is Vercel's untouched answer, and is counted as a Vercel
  // path (outcome `vercel`, reason `card`): not a box miss, not a fallback, no box or shared copy asked.
  it('a card for a box-bucket reader goes to Vercel untouched and is not a box miss or a fallback', async () => {
    for (const path of ['/book/x/opengraph-image', '/book/x/page/3/opengraph-image']) {
      const b1 = vi.fn(async () => new Response('box page'));
      const e = env({ PERCENT: '100', BOX_BOX1: { fetch: b1 }, BOX_SHARED: '1', BOX_SHARED_ORIGIN: 'https://box-edge.sourcelibrary.org', VERCEL_SAMPLE: '1' });
      const sent = new Response('png', { status: 200, headers: { 'content-type': 'image/png' } });
      const fn = vi.fn(async () => sent);
      const r = req(path, { cookie: `${BUCKET_COOKIE}=0` });
      const res = await H(r, e, fn);
      expect(res, path).toBe(sent);
      expect(fn).toHaveBeenCalledTimes(1);
      expect((fn.mock.calls[0] as unknown[])[0]).toBe(r);
      expect(b1).not.toHaveBeenCalled();
      expect(heads(e), path).toEqual([['vercel', 'card', 'page']]);
    }
  });

  it('box path: served by the box, no cookie set', async () => {
    const e = env({ PERCENT: '100' });
    const { fn, calls } = okBox();
    const res = await H(req('/book/x'), e, fn);
    expect(await res.text()).toBe('box page');
    expect(calls.map((c) => c.to)).toEqual(['box']);
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(heads(e)).toEqual([['box', 'bucket', 'page']]);
  });

  it('a thrown error inside the Worker is answered by Vercel and counted, never error 1101', async () => {
    const e = env({ PERCENT: '100' });
    const { fn, calls } = okBox();
    const res = await failOpen(req('/book/x'), e, fn, null, async () => { throw new Error('boom'); });
    expect(await res.text()).toBe('vercel page');
    expect(calls.map((c) => c.to)).toEqual(['vercel']);
    expect(heads(e)).toEqual([['error', 'exception', 'page']]);
  });

  // #904 N1: fails on the merged code, which proxied /_box/* to the box on any hostname.
  it('/_box/* on a hostname other than the apex (workers.dev, a preview) is a bare 404', async () => {
    const { fn, calls } = okBox();
    const r = new Request('https://sourcelibrary-web-origin.example.workers.dev/_box/_next/static/a.css', { headers: { 'user-agent': CHROME } });
    const res = await H(r, env(), fn);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('box redirects are passed to the reader, not followed', async () => {
    const { fn } = fakeFetch(async () => new Response(null, { status: 301, headers: { location: 'https://sourcelibrary.org/book/slug' } }));
    const res = await H(req('/book/0123456789abcdef01234567', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '1' }), fn);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://sourcelibrary.org/book/slug');
    expect(res.headers.get('x-sl-origin')).toBe('box');
  });

  // #904 N4: fails on the merged code, which served a box 404 as the answer.
  it('a box page 404 is checked with Vercel, which answers, counted as box_404 with its status', async () => {
    const e = env({ PERCENT: '100' });
    const { fn, calls } = fakeFetch(async () => new Response('nf', { status: 404 }));
    const res = await H(req('/book/just-imported', { cookie: `${BUCKET_COOKIE}=0` }), e, fn);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('vercel page');
    expect(calls.map((c) => c.to)).toEqual(['box', 'vercel']);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(heads(e)).toEqual([['vercel', 'box_404', 'page']]);
    expect((e.points[0] as { doubles: number[] }).doubles[1]).toBe(200);
  });

  // #904 item 2: fails on the merged code, which served any non-5xx as the page.
  it.each([
    ["Caddy's 403 (wrong or missing secret)", 403, 'unproven_403'],
    ["Caddy's 404 (unmatched path)", 404, 'unproven_404'],
    ['a Cloudflare block page', 403, 'unproven_403'],
    ['a 200 without the header', 200, 'unproven_200'],
  ])('%s, without X-SL-Origin: box, is a box failure: Vercel serves, counted', async (_name, status, why) => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const raw = page('', { 'x-test-raw': '1' }, status);
    const f = twoBoxes(raw, raw);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn);
    vi.restoreAllMocks();
    expect(await res.text()).toBe('vercel page');
    expect(f.to()).toEqual(['box1', 'box2', 'vercel']);
    expect(heads(e)).toEqual([['fallback', why, 'page']]);
  });

  it('one box with a wrong secret: the other box serves, counted as a failover', async () => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(page('', { 'x-test-raw': '1' }, 403), page(doc('two')));
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn);
    expect(await res.text()).toBe(doc('two'));
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 6)).toEqual(['box', 'failover', 'page', 'box2', 'bypass', 'box1:unproven_403']);
  });

  it('the box subrequest carries only the abort signal: no cache option, which Workers VPC does not document (#919)', async () => {
    const { fn } = okBox();
    await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100' }), fn);
    const init = (fn.mock.calls[0] as unknown[])[1] as RequestInit;
    expect(Object.keys(init)).toEqual(['signal']);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('the fallback request to Vercel is the reader\'s own, without the box secret', async () => {
    const { fn, calls } = fakeFetch(async () => { throw new TypeError('down'); });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=0` });
    await H(r, env({ PERCENT: '100' }), fn);
    vi.restoreAllMocks();
    const v = calls.find((c) => c.to === 'vercel')!;
    expect(v.req).toBe(r);
    expect(v.req.headers.get('x-sl-origin-secret')).toBeNull();
  });

  // #904 N7: fails on the merged code, which left a 5xx body unread.
  it('the body of a box 5xx is cancelled before the next try', async () => {
    let cancelled = false;
    const body = () => new ReadableStream({ pull() {}, cancel() { cancelled = true; } });
    const { fn } = fakeFetch(async () => new Response(body(), { status: 503 }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100' }), fn);
    vi.restoreAllMocks();
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelled).toBe(true);
  });

  it('box down (network error): retried on Vercel and counted', async () => {
    const e = env({ PERCENT: '100' });
    const { fn, calls } = fakeFetch(async () => {
      throw new TypeError('connect ECONNREFUSED');
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, fn);
    log.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('vercel page');
    expect(calls.map((c) => c.to)).toEqual(['box', 'vercel']);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(heads(e)).toEqual([['fallback', 'network', 'page']]);
  });

  it.each([500, 502, 503, 504])('box %i: retried on Vercel and counted', async (status) => {
    const e = env({ PERCENT: '100' });
    const { fn, calls } = fakeFetch(async () => new Response('err', { status }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, fn);
    vi.restoreAllMocks();
    expect(await res.text()).toBe('vercel page');
    expect(calls.map((c) => c.to)).toEqual(['box', 'vercel']);
    expect(heads(e)).toEqual([['fallback', `status_${status}`, 'page']]);
  });

  it('box slow (no headers within FIRST_BOX_TIMEOUT_MS): aborted, retried on Vercel, counted', async () => {
    vi.useFakeTimers();
    const e = env({ PERCENT: '100' });
    let aborted = false;
    const { fn, calls } = fakeFetch((_r, init) => new Promise<Response>((resolve) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; });
      setTimeout(() => resolve(new Response('late box page')), 10_000);
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, fn);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(calls.map((c) => c.to)).toEqual(['box']);
    await vi.advanceTimersByTimeAsync(2);
    const res = await pending;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(aborted).toBe(true);
    expect(await res.text()).toBe('vercel page');
    expect(calls.map((c) => c.to)).toEqual(['box', 'vercel']);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(heads(e)).toEqual([['fallback', 'timeout', 'page']]);
  });

  it('a box that answers just inside the deadline is served', async () => {
    vi.useFakeTimers();
    const { fn, calls } = fakeFetch(() => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response('box page')), 1_400)));
    const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100' }), fn);
    await vi.advanceTimersByTimeAsync(1_400);
    const res = await pending;
    vi.useRealTimers();
    expect(await res.text()).toBe('box page');
    expect(calls.map((c) => c.to)).toEqual(['box']);
  });

  it('FIRST_BOX_TIMEOUT_MS is honoured', async () => {
    vi.useFakeTimers();
    const { fn, calls } = fakeFetch(() => new Promise<Response>(() => {}));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', FIRST_BOX_TIMEOUT_MS: '500' }), fn);
    await vi.advanceTimersByTimeAsync(501);
    const res = await pending;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(calls.map((c) => c.to)).toEqual(['box', 'vercel']);
  });

  // #904 item 7: fails on the merged code, where a dead first box cost every reader 3 s.
  it('the first box gets the short deadline, the next box BOX_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const hang: Handler = () => new Promise<Response>(() => {});
    const f = twoBoxes(hang, hang);
    const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn);
    await vi.advanceTimersByTimeAsync(1_501);
    expect(f.to()).toEqual(['box1', 'box2']); // the first box gave up at 1.5 s
    await vi.advanceTimersByTimeAsync(2_998);
    expect(f.to()).toEqual(['box1', 'box2']); // the second still has its 3 s
    await vi.advanceTimersByTimeAsync(3);
    const res = await pending;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(f.to()).toEqual(['box1', 'box2', 'vercel']);
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
  });

  // #904 item 3: fail on the merged code, whose deadline ended at the headers and which
  // cached whatever body followed.
  describe('the body of a box page (#904 item 3)', () => {
    const HTML = { ...PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' };
    const enc = new TextEncoder();
    const run = async (h: Handler, over: Partial<Env> = {}) => {
      const e = env({ PERCENT: '100', ...over });
      const cache = memCache();
      const c = ctx();
      const f = twoBoxes(h, h);
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
      const text = await res.text();
      await c.done();
      vi.restoreAllMocks();
      return { e, cache, f, res, text };
    };

    it('a whole, clean page is served and cached', async () => {
      const { text, cache, res } = await run(page('<html><body>Folio 3</body></html>\n', HTML));
      expect(text).toBe('<html><body>Folio 3</body></html>\n');
      expect(res.headers.get('x-sl-edge-cache')).toBe('MISS');
      expect(cache.store.size).toBe(1);
    });

    it('a body that stalls after the shell: Vercel serves, nothing cached, counted body_timeout', async () => {
      vi.useFakeTimers();
      const stall: Handler = async () =>
        new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('<html><body>loading…')); } }), { status: 200, headers: HTML });
      const e = env({ PERCENT: '100' });
      const cache = memCache();
      const f = twoBoxes(stall, stall);
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, ctx(), cache);
      await vi.advanceTimersByTimeAsync(5_001);
      const res = await pending;
      vi.useRealTimers();
      vi.restoreAllMocks();
      expect(await res.text()).toBe('vercel page');
      expect(cache.store.size).toBe(0);
      expect(heads(e)).toEqual([['fallback', 'body_timeout', 'page']]);
    });

    it('a stream that errors mid-body: Vercel serves, nothing cached, counted body_error', async () => {
      const broken: Handler = async () =>
        new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('<html><body>half')); c.error(new Error('reset')); } }), { status: 200, headers: HTML });
      const { text, cache, e } = await run(broken);
      expect(text).toBe('vercel page');
      expect(cache.store.size).toBe(0);
      expect(heads(e)).toEqual([['fallback', 'body_error', 'page']]);
    });

    /** An inline RSC chunk as Next writes it: the payload is a JSON string inside the script. */
    const flight = (payload: string) => `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;

    it.each([
      ['an error boundary inside a 200 (a thrown error: Next hashes it into a digest)', '<html><body><!--$!--><template data-dgst="2841279354"></template><!--/$--></body></html>'],
      ['notFound() below loading.tsx', '<html><body><!--$!--><template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"></template><!--/$--></body></html>'],
      ['redirect() below loading.tsx', '<html><body><template data-dgst="NEXT_REDIRECT;replace;/book/y;307;"></template></body></html>'],
      ['a server component error only in the RSC payload', `<html><body>${flight('0:["$","p",null,{}]\nb:E{"digest":"2841279354"}\n')}</body></html>`],
      ['an RSC error row split across two chunks', `<html><body>${flight('0:["$","p",null,{}]\nb:')}${flight('E{"digest":"1"}\n')}</body></html>`],
      ['a page cut short', '<html><body><p>Folio 3'],
    ])('a soft-200 is not served or cached: %s', async (_name, body) => {
      const { text, cache, e } = await run(page(body, HTML));
      expect(text).toBe('vercel page');
      expect(cache.store.size).toBe(0);
      expect(heads(e)).toEqual([['fallback', 'soft_error', 'page']]);
    });

    // #904 review 914-4: fails on the merged code, whose /data-dgst=|NEXT_…|Unable to load book/
    // read the whole page and rejected 19 of 37 healthy production landing pages saved by jobs.
    it('a healthy page that React left partly to the browser is served and cached', async () => {
      const body = '<html><body><!--$!--><template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING"></template><!--/$-->' +
        '<!--$!--><template data-dgst=""></template><!--/$--><p>Folio 3</p></body></html>';
      const { text, cache } = await run(page(body, HTML));
      expect(text).toBe(body);
      expect(cache.store.size).toBe(1);
    });

    it('book text that quotes a marker is not a marker', async () => {
      const quote = 'NEXT_REDIRECT, NEXT_NOT_FOUND, data-dgst="1", Unable to load book,\n0:E{"digest":"1"}';
      const esc = quote.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      const body = `<html><body><p>${esc}</p>${flight(`0:["$","p",null,{"children":${JSON.stringify(quote)}}]\n`)}</body></html>`;
      expect(softError(body, 'text/html')).toBeNull();
      const { text } = await run(page(body, HTML));
      expect(text).toBe(body);
    });

    // The positive and negative control on real pages (#904 review 914-4, "a healthy box page
    // passes" was unproven): production /book landing pages, the same Next build a box serves,
    // saved by earlier jobs (provenance: tests/fixtures/web-origin/README.md).
    it.each([
      ['landing-bailout-digest.html.gz', null],
      ['landing-empty-digest.html.gz', null],
      ['soft-404.html.gz', 'digest'],
    ])('real page %s: softError() = %s', (file, want) => {
      const html = gunzipSync(readFileSync(join(__dirname, '../fixtures/web-origin', file))).toString('utf8');
      expect(html.length).toBeGreaterThan(20_000);
      expect(softError(html, 'text/html; charset=utf-8')).toBe(want);
    });

    it('an RSC payload (client navigation) with an error row falls back; a clean one is served', async () => {
      const rsc = { ...RSC_HEADERS };
      const bad = await run(page('0:["$","p",null,{}]\n1:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404"}\n', rsc));
      expect(bad.text).toBe('vercel page');
      expect(heads(bad.e)).toEqual([['fallback', 'soft_error', 'page']]);
      const good = await run(page('0:["$","p",null,{}]\n', rsc));
      expect(good.text).toBe('0:["$","p",null,{}]\n');
    });
  });

  // #904 review 914-1. Each fails on the merged code, where every box had its own 5 s for the
  // body (worst case about 10 s before Vercel) and a slow or broken page was rendered by both.
  describe('one deadline for every box try (BOX_DEADLINE_MS)', () => {
    const enc = new TextEncoder();
    const HTML = { ...PAGE_HEADERS };
    const hang: Handler = () => new Promise<Response>(() => {});
    const stall: Handler = async () =>
      new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('<html><body>loading…')); } }), { status: 200, headers: HTML });
    const later = (ms: number, h: Handler): Handler => (r, i) => new Promise((ok) => setTimeout(() => ok(h(r, i)), ms));
    const start = (h1: Handler, h2: Handler, over: Partial<Env> = {}) => {
      vi.useFakeTimers();
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const e = env({ PERCENT: '100', BOX_BINDINGS: TWO, ...over });
      const f = twoBoxes(h1, h2);
      const t0 = Date.now();
      const pending = H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn).then((res) => ({ res, at: Date.now() - t0 }));
      return { e, f, pending };
    };
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('first box dead, second box slow to finish: Vercel at 5 s, not 1.5 s + 5 s', async () => {
      const { f, pending, e } = start(hang, later(500, stall));
      await vi.advanceTimersByTimeAsync(DEFAULT_DEADLINE_MS + 1);
      const { res, at } = await pending;
      expect(at).toBeLessThanOrEqual(DEFAULT_DEADLINE_MS + 1);
      expect(await res.text()).toBe('vercel page');
      expect(f.to()).toEqual(['box1', 'box2', 'vercel']);
      expect((e.points[0] as { blobs: string[] }).blobs[5]).toBe('box1:timeout box2:body_timeout');
    });

    it('a page whose body overruns on the first box is not rendered again on the second', async () => {
      const { f, pending, e } = start(stall, page(doc('two')));
      await vi.advanceTimersByTimeAsync(DEFAULT_DEADLINE_MS + 1);
      const { res } = await pending;
      expect(await res.text()).toBe('vercel page');
      expect(f.to()).toEqual(['box1', 'vercel']);
      expect(heads(e)).toEqual([['fallback', 'body_timeout', 'page']]);
    });

    // #834: HKG timed out 15% of first box tries at 1.5 s on 2026-11-30 while the boxes answered fast.
    const fromColo = (colo: string, h1: Handler, h2: Handler) => {
      vi.useFakeTimers();
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
      const f = twoBoxes(h1, h2);
      const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=0` });
      Object.defineProperty(r, 'cf', { value: { colo } });
      return { e, f, pending: H(r, e, f.fn) };
    };

    it('a far colo (HKG) waits FAR_FIRST_BOX_TIMEOUT_MS for the first box; a near one fails over at 1.5 s', async () => {
      const far = fromColo('HKG', later(2_000, page(doc('one'))), page(doc('two')));
      await vi.advanceTimersByTimeAsync(2_001);
      expect(await (await far.pending).text()).toBe(doc('one'));
      expect(far.f.to()).toEqual(['box1']);
      vi.useRealTimers();
      vi.restoreAllMocks();

      const near = fromColo('AMS', later(2_000, page(doc('one'))), page(doc('two')));
      await vi.advanceTimersByTimeAsync(2_001);
      expect(await (await near.pending).text()).toBe(doc('two'));
      expect(near.f.to()).toEqual(['box1', 'box2']);
    });

    it('a soft error on the first box is not rendered again on the second', async () => {
      const { f, pending, e } = start(page('<html><body><template data-dgst="1"></template></body></html>'), page(doc('two')));
      const { res } = await pending;
      expect(await res.text()).toBe('vercel page');
      expect(f.to()).toEqual(['box1', 'vercel']);
      expect((e.points[0] as { blobs: string[] }).blobs[5]).toBe('box1:soft_error');
    });

    it('a box failure that is the box (5xx, network) still goes to the other box', async () => {
      const { f, pending } = start(page('err', {}, 503), page(doc('two')));
      const { res } = await pending;
      expect(await res.text()).toBe(doc('two'));
      expect(f.to()).toEqual(['box1', 'box2']);
    });

    it('the second box gets only what is left: headers by the deadline, not its own 3 s', async () => {
      // box1 is slow to fail outright: a 503 at 4.5 s leaves box2 0.5 s, not BOX_TIMEOUT_MS.
      const { f, pending } = start(later(4_500, page('err', {}, 503)), hang, { FIRST_BOX_TIMEOUT_MS: '4800' });
      await vi.advanceTimersByTimeAsync(DEFAULT_DEADLINE_MS + 1);
      const { res, at } = await pending;
      expect(at).toBeLessThanOrEqual(DEFAULT_DEADLINE_MS + 1);
      expect(await res.text()).toBe('vercel page');
      expect(f.to()).toEqual(['box1', 'box2', 'vercel']);
    });

    it('no box is tried once the deadline has passed, and none is listed as failed for it', async () => {
      const { f, pending, e } = start(later(5_500, page('err', {}, 503)), page(doc('two')), { FIRST_BOX_TIMEOUT_MS: '6000' });
      await vi.advanceTimersByTimeAsync(DEFAULT_DEADLINE_MS + 1);
      const { res } = await pending;
      expect(await res.text()).toBe('vercel page');
      expect(f.to()).toEqual(['box1', 'vercel']);
      expect((e.points[0] as { blobs: string[] }).blobs[5]).toBe('box1:timeout');
    });
  });

  it('a metrics failure never fails the request', async () => {
    const e = env({ PERCENT: '100', METRICS: { writeDataPoint: () => { throw new Error('ae down'); } } });
    const { fn } = okBox();
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, fn);
    expect(res.status).toBe(200);
  });

  describe('/_box/* assets', () => {
    it('always go to the box (no bucket needed), with the secret', async () => {
      const e = env();
      const { fn, calls } = fakeFetch(async () => new Response('css', { status: 200, headers: { 'content-type': 'text/css' } }));
      const res = await H(req('/_box/_next/static/chunks/a.css', { ua: 'Googlebot/2.1' }), e, fn);
      expect(await res.text()).toBe('css');
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(`${BOX}/_box/_next/static/chunks/a.css`);
      expect(calls[0].req.headers.get('x-sl-origin-secret')).toBe('s3cret');
      expect(res.headers.get('set-cookie')).toBeNull();
    });

    it('box down: a counted 502, not a Vercel page', async () => {
      const e = env();
      const { fn, calls } = fakeFetch(async () => { throw new TypeError('down'); });
      const res = await H(req('/_box/_next/static/chunks/a.js'), e, fn);
      expect(res.status).toBe(502);
      expect(calls.map((c) => c.to)).toEqual(['box']);
      expect(heads(e)).toEqual([['fallback', 'network', 'asset']]);
    });

    it('unconfigured: passed through to Vercel', async () => {
      const { fn, calls } = okBox();
      await H(req('/_box/_next/static/chunks/a.js'), env({ BOX_SECRET: undefined }), fn);
      expect(calls.map((c) => c.to)).toEqual(['vercel']);
    });
  });
});

// ── #884: two boxes, the edge cache, the stop ───────────────────────────────

import {
  BOX_CACHE_PREFIX,
  BREAKER_FAILURES,
  BREAKER_OPEN_MS,
  boxCacheKey,
  boxOrder,
  boxes,
  parseBoxBindings,
  thrownToken,
  cacheableRequest,
  edgeTtl,
  answerNotStoredWhy,
  requestNotStoredWhy,
  onSiteLocation,
  coloOf,
  firstTimeoutMs,
  BOX_STATIC_PREFIX,
  boxAssetCacheKey,
  cacheableAssetRequest,
  storableAsset,
  botPercentOf,
  sharedNotUsedWhy,
  type EdgeCache,
} from '../../workers/web-origin/src/index';
import { assess, canary, causeOf, combine, pageFor, readPulse, readWindow, selfTest, slugHop } from '../../scripts/audit/web-origin-fallbacks.mjs';
import { boxCacheTwin } from '../../scripts/lib/cloudflare-purge.mjs';
import { publicUrlsForPath, BOX_PAGE_CACHE_PREFIX } from '../../src/lib/cloudflare-cache';

const BOX2 = 'https://box2.sourcelibrary.org';
const TWO = `BOX_BOX1=${BOX},BOX_BOX2=${BOX2}`;
// A box page as Next sends it: HTML, so every routing and cache test below also runs the
// soft-error check (#904 review 914-7: these headers had lost their content-type, which
// skipped it). Bodies are whole documents: doc().
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  'cdn-cache-control': 'public, max-age=86400, stale-while-revalidate=3600',
};

const RSC_HEADERS = { 'content-type': 'text/x-component', 'cache-control': 'private, no-store' };

type Handler = (r: Request, init?: RequestInit) => Promise<Response>;
/** A fake fetch for two boxes and Vercel; records who was asked, in order. */
function twoBoxes(h1: Handler, h2: Handler) {
  const calls: { to: 'box1' | 'box2' | 'vercel'; req: Request }[] = [];
  const fn = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input));
    if (r.url.startsWith(BOX)) { calls.push({ to: 'box1', req: r }); return fromCaddy(await h1(r, init)); }
    if (r.url.startsWith(BOX2)) { calls.push({ to: 'box2', req: r }); return fromCaddy(await h2(r, init)); }
    calls.push({ to: 'vercel', req: r });
    return new Response('vercel page', { status: 200, headers: PAGE_HEADERS });
  });
  return { fn, calls, to: () => calls.map((c) => c.to) };
}
/** A whole HTML document around `s`, as a healthy box page ends. */
function doc(s: string): string {
  return `<!DOCTYPE html><html><body>${s}</body></html>`;
}
const page = (body: string, headers: Record<string, string> = PAGE_HEADERS, status = 200): Handler =>
  async () => new Response(body, { status, headers });
const down: Handler = async () => { throw new TypeError('connect ECONNREFUSED'); };

/** An in-memory Cache API: stores the body text and headers, like caches.default would. */
function memCache() {
  const store = new Map<string, { body: string; status: number; headers: [string, string][] }>();
  const cache: EdgeCache & { store: typeof store; matches: string[] } = {
    store,
    matches: [],
    async match(req) {
      cache.matches.push(req.url);
      const v = store.get(req.url);
      return v ? new Response(v.body, { status: v.status, headers: v.headers }) : undefined;
    },
    async put(req, res) {
      store.set(req.url, { body: await res.text(), status: res.status, headers: [...res.headers.entries()] });
    },
  };
  return cache;
}
function ctx() {
  const waits: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => void waits.push(p), done: () => Promise.all(waits) };
}

describe('two boxes (#884)', () => {
  it('BOX_BINDINGS is a list of BINDING=origin: in order, no binding or label twice, junk dropped', () => {
    expect(parseBoxBindings(` BOX_BOX1=${BOX}/ , BOX_BOX2=${BOX2},BOX_BOX1=${BOX2}, BOX1=https://x.example, lower=${BOX}, ${BOX}, BOX_Y=not a url, BOX_Z=ftp://z.example,`))
      .toEqual([
        { binding: 'BOX_BOX1', origin: BOX, label: 'box1' },
        { binding: 'BOX_BOX2', origin: BOX2, label: 'box2' },
      ]);
    expect(parseBoxBindings('BOX_P=http://web9.sourcelibrary.org:8080')).toEqual([{ binding: 'BOX_P', origin: 'http://web9.sourcelibrary.org:8080', label: 'p' }]);
    // Both boxes' Caddy answer to one site name: the label comes from the binding (#919).
    expect(parseBoxBindings(`BOX_WEB2=${BOX},BOX_WEB3=${BOX}`).map((b) => b.label)).toEqual(['web2', 'web3']);
    expect(parseBoxBindings(undefined)).toEqual([]);
    // boxes(): only those whose binding is on env, with a fetch().
    expect(boxes(env({ BOX_BINDINGS: TWO })).map((b) => b.label)).toEqual(['box1', 'box2']);
    expect(boxes(env({ BOX_BINDINGS: TWO, BOX_BOX1: undefined })).map((b) => b.label)).toEqual(['box2']);
    expect(boxes(env({ BOX_BINDINGS: TWO, BOX_BOX2: {} as TestBinding })).map((b) => b.label)).toEqual(['box1']);
    // Only junk configured means unconfigured: nobody goes to a box.
    expect(D(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123` }), env({ BOX_BINDINGS: 'https://box1.example' })).reason).toBe('unconfigured');
  });

  it('the bucket picks the first box; the other is next', () => {
    expect(boxOrder([BOX, BOX2], 0)).toEqual([BOX, BOX2]);
    expect(boxOrder([BOX, BOX2], 49)).toEqual([BOX, BOX2]);
    expect(boxOrder([BOX, BOX2], 50)).toEqual([BOX2, BOX]);
    expect(boxOrder([BOX, BOX2], 98)).toEqual([BOX2, BOX]);
    expect(boxOrder([BOX], 7)).toEqual([BOX]);
    // A bucket at or over PERCENT (staff) still gets a box: bucket mod n.
    expect(boxOrder([BOX, BOX2], 7, 5)).toEqual([BOX2, BOX]);
  });

  // #904 N6: fails on the merged code (bucket mod n gives the first box 3 of 5 buckets at PERCENT=5).
  it('the buckets under PERCENT split evenly between the boxes', () => {
    for (const percent of [1, 2, 4, 5, 10, 33, 100]) {
      const first = Array.from({ length: Math.ceil(percent) }, (_, b) => boxOrder([BOX, BOX2], b, percent)[0]);
      const one = first.filter((o) => o === BOX).length;
      expect(Math.abs(one - (first.length - one)), `PERCENT=${percent}`).toBeLessThanOrEqual(1);
    }
  });

  it('a reader is served by their own box, and the counter names it', async () => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(page(doc('one')), page(doc('two')));
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=73` }), e, f.fn, null, null);
    expect(await res.text()).toBe(doc('two'));
    expect(f.to()).toEqual(['box2']);
    expect((e.points[0] as { blobs: string[] }).blobs).toEqual(['box', 'bucket', 'page', 'box2', 'bypass', '', 'bucket', '', 'off', '']);
  });

  // #904 review 908-2: fails on the previous commit, whose points said neither who was routed
  // (a failover's reason hides it) nor the PERCENT the Worker runs with.
  it('each point says who was routed (staff or bucket) and the PERCENT the Worker runs with', async () => {
    const e = env({ PERCENT: '7', BOX_BINDINGS: TWO });
    const f = twoBoxes(down, page(doc('two')));
    await H(req('/book/x', { cookie: `${STAFF_COOKIE}=staff-token-123` }), e, f.fn, null, null);
    await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    const pts = e.points as { blobs: string[]; doubles: number[] }[];
    expect(pts.map((p) => [p.blobs[1], p.blobs[6], p.doubles[3]])).toEqual([['failover', 'staff', 7], ['failover', 'bucket', 7]]);
  });

  it('first box down: the other box serves, counted as a failover, not a fallback', async () => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(down, page(doc('two')));
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    expect(await res.text()).toBe(doc('two'));
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(f.to()).toEqual(['box1', 'box2']);
    expect((e.points[0] as { blobs: string[] }).blobs).toEqual(['box', 'failover', 'page', 'box2', 'bypass', 'box1:network', 'bucket', '', 'off', '']);
  });

  it('first box answers 5xx: the other box serves', async () => {
    const f = twoBoxes(page('err', {}, 503), page(doc('two')));
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, null, null);
    expect(await res.text()).toBe(doc('two'));
    expect(f.to()).toEqual(['box1', 'box2']);
  });

  it('both boxes down: Vercel, counted as a fallback with both errors', async () => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(down, page('err', {}, 502));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    vi.restoreAllMocks();
    expect(await res.text()).toBe('vercel page');
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(f.to()).toEqual(['box1', 'box2', 'vercel']);
    expect((e.points[0] as { blobs: string[] }).blobs).toEqual(['fallback', 'network', 'page', '', '', 'box1:network box2:status_502', 'bucket', '', '', '']);
  });

  it('a box page 404 is not tried on the other box (same replica set): Vercel decides', async () => {
    const f = twoBoxes(page('nf', {}, 404), page(doc('two')));
    const res = await H(req('/book/nope', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, null, null);
    expect(await res.text()).toBe('vercel page');
    expect(f.to()).toEqual(['box1', 'vercel']);
  });

  // #904 item 2 (assets): fails on the merged code, which passed a box 403 on as the asset.
  it('assets: a 403 from one box (wrong secret) is tried on the other; on every box, a counted 502', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const forbidden = page('', { 'x-test-raw': '1' }, 403);
    const f = twoBoxes(forbidden, page('css'));
    const ok = await H(req('/_box/_next/static/a.css', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn);
    expect(await ok.text()).toBe('css');
    const g = twoBoxes(forbidden, forbidden);
    const bad = await H(req('/_box/_next/static/a.css'), e, g.fn);
    expect(bad.status).toBe(502);
    expect(heads(e).at(-1)).toEqual(['fallback', 'status_403', 'asset']);
  });

  // #917, #904 review 914-6: fails on the code before this change, which took any 200, 304 or
  // 404 on the asset path as the box's answer. Caddy sets X-SL-Origin: box on the whole /_box
  // branch (its 404 included), so an asset answer without it did not come from past the secret check.
  it('assets: a 200 or a 404 without X-SL-Origin: box is a box failure; the other box serves, or a counted 502', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const unproven = page('not ours', { 'x-test-raw': '1', 'content-type': 'text/css' });
    const f = twoBoxes(unproven, page('css'));
    const ok = await H(req('/_box/_next/static/a.css', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn);
    expect(await ok.text()).toBe('css');
    expect((e.points.at(-1) as { blobs: string[] }).blobs[5]).toBe('box1:unproven_200');
    const g = twoBoxes(unproven, page('nf', { 'x-test-raw': '1' }, 404));
    const bad = await H(req('/_box/_next/static/a.css'), e, g.fn);
    expect(bad.status).toBe(502);
    expect(await bad.text()).not.toContain('not ours');
    expect(heads(e).at(-1)).toEqual(['fallback', 'unproven_200', 'asset']);
  });

  it(`breaker: after ${BREAKER_FAILURES} failures in a row a box is skipped for ${BREAKER_OPEN_MS / 1000} s, then tried again`, async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(down, page(doc('two')));
    const r = () => req('/book/x', { cookie: `${BUCKET_COOKIE}=0` });
    for (let i = 0; i < BREAKER_FAILURES; i++) await H(r(), e, f.fn, null, null);
    expect(f.to()).toEqual(Array(BREAKER_FAILURES).fill(['box1', 'box2']).flat());
    f.calls.length = 0;
    await H(r(), e, f.fn, null, null);
    expect(f.to()).toEqual(['box2']); // box1 skipped: no wait for a dead box
    f.calls.length = 0;
    vi.setSystemTime(Date.now() + BREAKER_OPEN_MS + 1);
    await H(r(), e, f.fn, null, null);
    expect(f.to()).toEqual(['box1', 'box2']); // half-open: one try
    f.calls.length = 0;
    await H(r(), e, f.fn, null, null);
    expect(f.to()).toEqual(['box2']); // that try failed: open again at once
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('breaker: a success closes it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    let ok = false;
    const f = twoBoxes(async (r) => (ok ? page(doc('one'))(r) : down(r)), page(doc('two')));
    const r = () => req('/book/x', { cookie: `${BUCKET_COOKIE}=0` });
    for (let i = 0; i < BREAKER_FAILURES - 1; i++) await H(r(), e, f.fn, null, null);
    ok = true;
    await H(r(), e, f.fn, null, null);
    ok = false;
    f.calls.length = 0;
    await H(r(), e, f.fn, null, null);
    expect(f.to()).toEqual(['box1', 'box2']); // the count restarted: box1 still tried
    vi.restoreAllMocks();
  });

  it('every box open: straight to Vercel, counted as a fallback, no box asked', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(down, down);
    for (let i = 0; i < BREAKER_FAILURES; i++) await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    f.calls.length = 0;
    e.points.length = 0;
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    expect(await res.text()).toBe('vercel page');
    expect(f.to()).toEqual(['vercel']);
    expect(heads(e)).toEqual([['fallback', 'breaker_open', 'page']]);
    vi.restoreAllMocks();
  });

  it('assets: a 404 on one box is tried on the other (each box has its own build id)', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const f = twoBoxes(page('nf', {}, 404), page('manifest', { 'content-type': 'application/javascript' }));
    const res = await H(req('/_box/_next/static/BUILDID2/_buildManifest.js', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, null, null);
    expect(await res.text()).toBe('manifest');
    expect(f.to()).toEqual(['box1', 'box2']);
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 4)).toEqual(['box', 'failover', 'asset', 'box2']);
  });

  // #953: /_box is open to anyone, and a box answers a made-up path 404 like any server.
  // Fails on the code before it: the point had no eighth blob.
  it('assets: the point says who asked, a page of this site (its Referer) or nobody', async () => {
    const asked = async (headers: Record<string, string>) => {
      const e = env({ BOX_BINDINGS: TWO });
      const f = twoBoxes(page('', {}, 404), page('', {}, 404));
      const res = await H(req('/_box/_next/static/chunks/made-up.js', { cookie: `${BUCKET_COOKIE}=0`, headers }), e, f.fn, null, null);
      expect(res.status).toBe(404);
      expect(f.to()).toEqual(['box1', 'box2']);
      const p = e.points[0] as { blobs: string[]; doubles: number[] };
      expect(p.blobs.slice(0, 3)).toEqual(['box', 'asset', 'asset']);
      expect(p.doubles[1]).toBe(404);
      return p.blobs[7];
    };
    expect(await asked({})).toBe('none');
    expect(await asked({ referer: 'https://sourcelibrary.org/book/alchemy/page/abc?x=1' })).toBe('page');
    expect(await asked({ referer: 'https://sourcelibrary.org/_box/_next/static/css/a.css' })).toBe('page');
    expect(await asked({ referer: 'https://example.com/book/alchemy' })).toBe('none');
    expect(await asked({ referer: 'https://sourcelibrary.org.example.com/book/alchemy' })).toBe('none');
    expect(await asked({ referer: 'http://sourcelibrary.org/book/alchemy' })).toBe('none');
    expect(await asked({ referer: 'not a url' })).toBe('none');
    expect(assetAskedBy(req('/_box/x.js', { headers: { referer: 'https://sourcelibrary.org/' } }))).toBe('page');
  });

  it('assets: a 404 on every box is passed on as 404, not a 502', async () => {
    const f = twoBoxes(page('nf', {}, 404), page('nf2', {}, 404));
    const res = await H(req('/_box/_next/static/x.js'), env({ BOX_BINDINGS: TWO }), f.fn, null, null);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('nf');
  });

  it('assets: every box down is a counted 502', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const f = twoBoxes(down, down);
    const res = await H(req('/_box/_next/static/x.js'), e, f.fn, null, null);
    expect(res.status).toBe(502);
    expect(f.to()).toEqual(['box1', 'box2']);
    expect(heads(e)).toEqual([['fallback', 'network', 'asset']]);
  });
});

describe('edge cache for box pages (#884)', () => {
  it('one key for both boxes, never the Vercel copy\'s key', () => {
    expect(boxCacheKey('https://sourcelibrary.org/book/alchemy/page/abc?lang=en')).toBe(
      `https://sourcelibrary.org${BOX_CACHE_PREFIX}/book/alchemy/page/abc?lang=en`,
    );
    expect(boxCacheKey('https://sourcelibrary.org/book/x')).not.toBe('https://sourcelibrary.org/book/x');
    // The purge helpers name the same key (they must stay in step with the Worker).
    expect(BOX_PAGE_CACHE_PREFIX).toBe(BOX_CACHE_PREFIX);
  });

  it('miss → stored for the CDN-Cache-Control max-age; the next reader is served from the edge', async () => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const cache = memCache();
    const f = twoBoxes(page('<html>box one</html>'), page('<html>box two</html>'));
    const c = ctx();
    const first = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
    expect(await first.text()).toBe('<html>box one</html>');
    expect(first.headers.get('x-sl-edge-cache')).toBe('MISS');
    expect(first.headers.get('cdn-cache-control')).toBeNull();
    await c.done();
    const stored = cache.store.get(boxCacheKey('https://sourcelibrary.org/book/x'))!;
    expect(stored.body).toBe('<html>box one</html>');
    const sh = new Headers(stored.headers);
    expect(sh.get('cache-control')).toBe('public, max-age=600'); // EDGE_TTL_MAX_S, #904 item 3
    expect(sh.get('set-cookie')).toBeNull();
    expect(sh.get('cdn-cache-control')).toBeNull();

    // A reader whose bucket would pick box2: served from the edge, no box asked.
    f.calls.length = 0;
    const second = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=99` }), e, f.fn, c, cache);
    expect(await second.text()).toBe('<html>box one</html>');
    expect(f.to()).toEqual([]);
    expect(second.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(second.headers.get('x-sl-origin')).toBe('box');
    expect(second.headers.get('cache-control')).toBe(PAGE_HEADERS['cache-control']); // the box's own, for the browser
    expect(second.headers.get('set-cookie')).toBeNull();
    expect((e.points.at(-1) as { blobs: string[] }).blobs.slice(3, 5)).toEqual(['cache', 'hit']);
  });

  it.each([
    ['a Set-Cookie from the box', { ...PAGE_HEADERS, 'set-cookie': 'x=1; Path=/' }, 200],
    ['CDN-Cache-Control private, no-store (preview, /read)', { ...PAGE_HEADERS, 'cdn-cache-control': 'private, no-store' }, 200],
    ['no CDN-Cache-Control at all', { 'cache-control': 'private, no-store' }, 200],
    ['public without a max-age', { 'cdn-cache-control': 'public' }, 200],
    ['max-age=0', { 'cdn-cache-control': 'public, max-age=0' }, 200],
    ['a temporary redirect (302)', { ...PAGE_HEADERS, location: 'https://sourcelibrary.org/book/slug' }, 302],
    ['a temporary redirect (307)', { ...PAGE_HEADERS, location: '/book/slug' }, 307],
    ['a permanent redirect off the apex', { ...PAGE_HEADERS, location: 'https://bph.sourcelibrary.org/book/slug' }, 301],
    ['a permanent redirect to another site', { ...PAGE_HEADERS, location: '//example.com/book/slug' }, 308],
    ['a permanent redirect with no Location', PAGE_HEADERS, 301],
    ['a permanent redirect that sets a cookie', { ...PAGE_HEADERS, location: '/book/slug', 'set-cookie': 'x=1; Path=/' }, 301],
    ['a permanent redirect the edge rule calls private', { ...PAGE_HEADERS, location: '/book/slug', 'cdn-cache-control': 'private, no-store' }, 308],
  ])('not stored: %s', async (_name, headers, status) => {
    const cache = memCache();
    const c = ctx();
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(async () => new Response(status === 200 ? doc('p') : null, { status, headers }), down);
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
    await c.done();
    expect(cache.store.size).toBe(0);
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
    expect(res.status).toBe(status);
    // blob9 says why, so the next measurement (#1050) needs no guess from the status.
    expect((e.points.at(-1) as { blobs: string[] }).blobs[8]).toBe(answerNotStoredWhy(new Response(null, { status, headers })));
    expect((e.points.at(-1) as { blobs: string[] }).blobs[8]).not.toBe('');
  });

  // #1050: fails on the code before it, which stored 200s only. 45% of box answers were
  // permanent redirects (?page=N → /page/<id>, /book/<id> → /book/<slug>, /page-number/N).
  it.each([
    [301, 'https://sourcelibrary.org/book/alchemy/page/abc'],
    [308, '/book/alchemy/page/abc'],
  ])('a permanent redirect (%i) to this site is stored and served as a HIT, Location intact', async (status, location) => {
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const cache = memCache();
    const c = ctx();
    const headers = { ...PAGE_HEADERS, location };
    const f = twoBoxes(async () => new Response(null, { status, headers }), async () => new Response(null, { status, headers }));
    const first = await H(req('/book/alchemy?page=3', { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
    expect(first.status).toBe(status);
    expect(first.headers.get('location')).toBe(location);
    expect(first.headers.get('x-sl-edge-cache')).toBe('MISS');
    await c.done();
    const stored = cache.store.get(boxCacheKey('https://sourcelibrary.org/book/alchemy?page=3'))!;
    expect(stored.status).toBe(status);
    expect(new Headers(stored.headers).get('cache-control')).toBe('public, max-age=600'); // the same cap as a page
    expect((e.points.at(-1) as { blobs: string[] }).blobs[8]).toBe('');

    f.calls.length = 0;
    const second = await H(req('/book/alchemy?page=3', { cookie: `${BUCKET_COOKIE}=99` }), e, f.fn, c, cache);
    expect(f.to()).toEqual([]);
    expect(second.status).toBe(status);
    expect(second.headers.get('location')).toBe(location);
    expect(second.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(second.headers.get('set-cookie')).toBeNull();
    expect(second.headers.get('cache-control')).toBe(PAGE_HEADERS['cache-control']);
  });

  // Rule 3 of #1050, for the stored redirect: every guard a page has still holds.
  it('a stored redirect never reaches a session, a tenant host, a reading room, an RSC request or a reader outside the split', async () => {
    const cache = memCache();
    const key = boxCacheKey('https://sourcelibrary.org/book/x?page=2');
    await cache.put(new Request(key), new Response(null, { status: 301, headers: { location: '/book/x/page/a', 'cache-control': 'public, max-age=60' } }));
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    const e = env({ PERCENT: '10', BOX_BINDINGS: TWO });
    const asks = [
      req('/book/x?page=2', { cookie: `${BUCKET_COOKIE}=0; __Secure-authjs.session-token=jwt` }),
      new Request('https://bph.sourcelibrary.org/book/x?page=2', { headers: { 'user-agent': CHROME, cookie: `${STAFF_COOKIE}=staff-token-123; ${BUCKET_COOKIE}=0` } }),
      req('/book/x?page=2', { cookie: `${BUCKET_COOKIE}=50` }),
      req('/book/x?page=2', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', cookie: `${BUCKET_COOKIE}=0` }),
    ];
    for (const r of asks) {
      const res = await H(r, e, f.fn, ctx(), cache);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('vercel page');
    }
    expect(cache.matches).toEqual([]);
    // A reading room is not a reader path: it never reaches a box, nor the box cache.
    const room = req('/rooms/bph/book/x?page=2', { cookie: `${STAFF_COOKIE}=staff-token-123; ${BUCKET_COOKIE}=0` });
    expect(requestNotStoredWhy(room, env())).toBe('path');
    expect(D(room, env({ PERCENT: '100', BOX_BINDINGS: TWO })).reason).toBe('path');
    expect(await (await H(room, e, f.fn, ctx(), cache)).text()).toBe('vercel page');
    expect(cache.matches).toEqual([]);
    const rsc = req('/book/x?page=2', { cookie: `${BUCKET_COOKIE}=0`, headers: { rsc: '1' } });
    expect(requestNotStoredWhy(rsc, env())).toBe('rsc');
    const res = await H(rsc, e, f.fn, ctx(), cache);
    expect(res.status).toBe(200);
    expect(cache.matches).toEqual([]);
  });

  // Rule 4 of #1050: the purge path clears a stored redirect, because it is stored under the
  // same key a page is, and the purge helpers name that key beside the /book URL.
  it('a stored redirect is under the key the purge helpers name', () => {
    for (const path of ['/book/alchemy', '/book/5f0c1b2e3a4d5e6f7a8b9c0d', '/book/alchemy/page-number/12']) {
      const key = boxCacheKey(`https://sourcelibrary.org${path}`);
      expect(publicUrlsForPath(path)).toContain(key);
      expect(boxCacheTwin(`https://sourcelibrary.org${path}`)).toBe(key);
    }
    // A `?page=N` redirect is purged by its own URL (boxCacheTwin keeps the query); the
    // path-only purge an edit sends does not name it, so it lives out the 600 s cap.
    expect(boxCacheTwin('https://sourcelibrary.org/book/alchemy?page=3')).toBe(boxCacheKey('https://sourcelibrary.org/book/alchemy?page=3'));
  });

  it('onSiteLocation: a path or the https apex, nothing else', () => {
    expect(onSiteLocation('/book/x')).toBe(true);
    expect(onSiteLocation('https://sourcelibrary.org/book/x?a=1')).toBe(true);
    for (const bad of [null, '', '//evil.example/x', '/\\evil.example/x', 'http://sourcelibrary.org/book/x',
      'https://bph.sourcelibrary.org/book/x', 'https://sourcelibrary.org.evil.example/x', 'https://sourcelibrary.org:8443/x',
      'https://u:p@sourcelibrary.org/x', 'book/x', 'javascript:alert(1)']) {
      expect(onSiteLocation(bad), String(bad)).toBe(false);
    }
  });

  it('blob9 names why a request skipped the cache; blob10 the data centre', async () => {
    expect(requestNotStoredWhy(req('/book/x'), env({ BOX_EDGE_CACHE: '0' }))).toBe('off');
    expect(requestNotStoredWhy(req('/book/x', { method: 'POST' }), env())).toBe('method');
    expect(requestNotStoredWhy(req('/book/x?_rsc=1'), env())).toBe('rsc');
    expect(requestNotStoredWhy(req('/book/x', { headers: { authorization: 'Bearer t' } }), env())).toBe('auth');
    expect(requestNotStoredWhy(req('/book/x', { cookie: '__Secure-authjs.session-token=jwt' }), env())).toBe('session');
    expect(requestNotStoredWhy(req('/book/x'), env())).toBe('');
    expect(answerNotStoredWhy(new Response(doc('p'), { headers: PAGE_HEADERS }))).toBe('');
    expect(answerNotStoredWhy(new Response(doc('p'), { status: 203, headers: PAGE_HEADERS }))).toBe('status_203');

    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO });
    const f = twoBoxes(page('0:[]\n', RSC_HEADERS), down);
    const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=0`, headers: { rsc: '1' } });
    Object.defineProperty(r, 'cf', { value: { colo: 'AMS' } });
    expect(coloOf(r)).toBe('AMS');
    await H(r, e, f.fn, ctx(), memCache());
    expect((e.points.at(-1) as { blobs: string[] }).blobs.slice(8)).toEqual(['rsc', 'AMS']);
    expect(coloOf(req('/book/x'))).toBe('');
  });

  it('firstTimeoutMs: FAR_COLOS get FAR_FIRST_BOX_TIMEOUT_MS, others and an unknown colo FIRST_BOX_TIMEOUT_MS', () => {
    const e = env({});
    expect(firstTimeoutMs(e, 'HKG')).toBe(3000);
    expect(firstTimeoutMs(e, 'AMS')).toBe(1500);
    expect(firstTimeoutMs(e, '')).toBe(1500);
    const set = env({ FAR_COLOS: 'sin, NRT', FAR_FIRST_BOX_TIMEOUT_MS: '2500', FIRST_BOX_TIMEOUT_MS: '1000' });
    expect(firstTimeoutMs(set, 'SIN')).toBe(2500);
    expect(firstTimeoutMs(set, 'HKG')).toBe(1000);
    expect(firstTimeoutMs(env({ FAR_COLOS: '' }), 'HKG')).toBe(1500);
  });

  it('edgeTtl reads s-maxage or max-age from CDN-Cache-Control only', () => {
    const r = (h: Record<string, string>, status = 200) => new Response('x', { status, headers: h });
    const longCap = { EDGE_TTL_MAX_S: '86400' };
    expect(edgeTtl(r({ 'cdn-cache-control': 'public, max-age=86400, stale-while-revalidate=3600' }), longCap)).toBe(86400);
    expect(edgeTtl(r({ 'cdn-cache-control': 'public, s-maxage=600' }))).toBe(600);
    expect(edgeTtl(r({ 'cache-control': 'public, max-age=86400' }))).toBe(0); // the browser header is not the edge rule
    expect(edgeTtl(r({ 'cdn-cache-control': 'public, private, max-age=60' }))).toBe(0);
    expect(edgeTtl(r({ 'cdn-cache-control': 'public, no-cache, max-age=60' }))).toBe(0);
  });

  // #904 item 3: fails on the merged code, which kept a box page for the box's full day.
  it('a box page is kept at most EDGE_TTL_MAX_S (default 10 minutes)', () => {
    const r = new Response('x', { headers: { 'cdn-cache-control': 'public, max-age=86400' } });
    expect(edgeTtl(r)).toBe(600);
    expect(edgeTtl(r, { EDGE_TTL_MAX_S: '120' })).toBe(120);
    expect(edgeTtl(new Response('x', { headers: { 'cdn-cache-control': 'public, max-age=60' } }))).toBe(60);
  });

  // #904 N3: fails on the merged code, which read only CDN-Cache-Control.
  it('Cloudflare-CDN-Cache-Control wins over CDN-Cache-Control, as it does for Cloudflare', () => {
    const r = (h: Record<string, string>) => new Response('x', { headers: h });
    expect(edgeTtl(r({ 'cloudflare-cdn-cache-control': 'private, no-store', 'cdn-cache-control': 'public, max-age=86400' }))).toBe(0);
    expect(edgeTtl(r({ 'cloudflare-cdn-cache-control': 'public, max-age=30', 'cdn-cache-control': 'public, max-age=86400' }))).toBe(30);
  });

  // #904 N5: fails on the merged code, whose key held the raw query string.
  it('tracking parameters are left out of the cache key; real ones stay', () => {
    expect(boxCacheKey('https://sourcelibrary.org/book/x?utm_source=fb&fbclid=abc&gclid=1')).toBe(boxCacheKey('https://sourcelibrary.org/book/x'));
    expect(boxCacheKey('https://sourcelibrary.org/book/x?lang=en&utm_medium=email')).toBe(`https://sourcelibrary.org${BOX_CACHE_PREFIX}/book/x?lang=en`);
  });

  it.each([
    ['an RSC header', { headers: { rsc: '1' } }, '/book/x'],
    ['a _rsc query', {}, '/book/x?_rsc=abc'],
    ['a router prefetch', { headers: { 'next-router-prefetch': '1' } }, '/book/x'],
    ['a router state tree', { headers: { 'next-router-state-tree': '%5B%5D' } }, '/book/x'],
  ])('neither read nor stored: %s', async (_name, init, path) => {
    const cache = memCache();
    const c = ctx();
    const f = twoBoxes(page('0:[]\n', RSC_HEADERS), page('0:[]\n', RSC_HEADERS));
    const r = req(path, { cookie: `${BUCKET_COOKIE}=0`, ...init });
    expect(cacheableRequest(r, env())).toBe(false);
    const res = await H(r, env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, c, cache);
    await c.done();
    expect(cache.matches).toEqual([]);
    expect(cache.store.size).toBe(0);
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
  });

  it('BOX_EDGE_CACHE=0 turns it off', async () => {
    const cache = memCache();
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_EDGE_CACHE: '0' }), f.fn, ctx(), cache);
    expect(cache.matches).toEqual([]);
  });

  it('a session cookie never reads or fills the box cache (it goes to Vercel)', async () => {
    const cache = memCache();
    await cache.put(new Request(boxCacheKey('https://sourcelibrary.org/book/x')), new Response('cached box page', { headers: { 'cache-control': 'public, max-age=60' } }));
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=0; __Secure-authjs.session-token=jwt` });
    expect(cacheableRequest(r, env())).toBe(false);
    const res = await H(r, env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, ctx(), cache);
    expect(await res.text()).toBe('vercel page');
    expect(cache.matches).toEqual([]);
  });

  it('a reader outside the split, and a bot, never get the box copy', async () => {
    const cache = memCache();
    await cache.put(new Request(boxCacheKey('https://sourcelibrary.org/book/x')), new Response('cached box page', { headers: { 'cache-control': 'public, max-age=60' } }));
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    const e = env({ PERCENT: '10', BOX_BINDINGS: TWO });
    const outside = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=50` }), e, f.fn, ctx(), cache);
    expect(await outside.text()).toBe('vercel page');
    const bot = await H(req('/book/x', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, ctx(), cache);
    expect(await bot.text()).toBe('vercel page');
    expect(cache.matches).toEqual([]);
  });

  it('a tenant host never reaches a box or the box cache', async () => {
    const cache = memCache();
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    const r = new Request('https://bph.sourcelibrary.org/book/x', { headers: { 'user-agent': CHROME, cookie: `${STAFF_COOKIE}=staff-token-123; ${BUCKET_COOKIE}=0` } });
    expect(D(r, env({ PERCENT: '100', BOX_BINDINGS: TWO })).reason).toBe('host');
    const res = await H(r, env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, ctx(), cache);
    expect(await res.text()).toBe('vercel page');
    expect(f.to()).toEqual(['vercel']);
    expect(cache.matches).toEqual([]);
  });

  it('a cache that throws is a miss, never an error page', async () => {
    const f = twoBoxes(page(doc('p')), page(doc('p')));
    const broken: EdgeCache = { match: async () => { throw new Error('cache down'); }, put: async () => { throw new Error('cache down'); } };
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), env({ PERCENT: '100', BOX_BINDINGS: TWO }), f.fn, ctx(), broken);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(doc('p'));
  });

  it('the purge helpers name the box copy beside every apex /book URL, and nothing else', () => {
    // The path's own four box copies (the stored copy since #1602, the crawlers' copy of a front page since #1717), then those of each localized twin (#1315).
    const twins = ['', '/es', '/la', '/nl', '/zh'].flatMap((l) => [`https://sourcelibrary.org${BOX_CACHE_PREFIX}${l}/book/x`, `https://box-edge.sourcelibrary.org${l}/book/x`, `https://sourcelibrary.org/_box/stored-copy${l}/book/x`, `https://sourcelibrary.org/_box/crawler-cache${l}/book/x`]);
    expect(publicUrlsForPath('/book/x')).toEqual(['https://sourcelibrary.org/book/x', ...twins]);
    expect(publicUrlsForPath('/give')).toEqual(['https://sourcelibrary.org/give']); // a family page never kept at the edge (#1538)
    expect(publicUrlsForPath('/bookmarks')).toEqual(['https://sourcelibrary.org/bookmarks']);
    expect(boxCacheTwin('https://sourcelibrary.org/book/x?a=1')).toBe(boxCacheKey('https://sourcelibrary.org/book/x?a=1'));
    expect(boxCacheTwin('https://bph.sourcelibrary.org/book/x')).toBeNull();
    expect(boxCacheTwin('https://images.sourcelibrary.org/book/x.jpg')).toBeNull();
    expect(boxCacheTwin('https://sourcelibrary.org/books')).toBeNull();
  });
});

describe('edge cache for box static files (#928)', () => {
  const CSS = '/_box/_next/static/chunks/3f9a1c2e5b7d.css';
  const STATIC_HEADERS = { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' };
  const css = (headers: Record<string, string> = STATIC_HEADERS, status = 200): Handler =>
    async () => new Response('body{}', { status, headers });
  const blobs = (e: { points: unknown[] }, i = -1) => (e.points.at(i) as { blobs: string[] }).blobs;

  it('the key is the file\'s own URL, query kept; never a page key', () => {
    expect(boxAssetCacheKey(`https://sourcelibrary.org${CSS}`)).toBe(`https://sourcelibrary.org${CSS}`);
    expect(boxAssetCacheKey(`https://sourcelibrary.org${CSS}?dpl=abc`)).toBe(`https://sourcelibrary.org${CSS}?dpl=abc`);
    expect(BOX_STATIC_PREFIX.startsWith(BOX_CACHE_PREFIX)).toBe(false);
    // A request for a page key, or any other /_box path, is not an asset the edge keeps.
    expect(cacheableAssetRequest(req(`${BOX_CACHE_PREFIX}/book/x`), env())).toBe(false);
    expect(cacheableAssetRequest(req('/_box/other.txt'), env())).toBe(false);
    expect(cacheableAssetRequest(req(CSS), env())).toBe(true);
  });

  it('a 200 from a box is stored with its Content-Type and Cache-Control; the next request never reaches a box', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const cache = memCache();
    const c = ctx();
    const f = twoBoxes(css(), css());
    const first = await H(req(CSS, { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
    expect(await first.text()).toBe('body{}');
    expect(first.headers.get('x-sl-edge-cache')).toBe('MISS');
    expect(first.headers.get('x-sl-origin')).toBe('box');
    await c.done();
    expect(f.to()).toEqual(['box1']);
    expect(blobs(e).slice(0, 5)).toEqual(['box', 'asset', 'asset', 'box1', 'miss']);
    const stored = cache.store.get(`https://sourcelibrary.org${CSS}`)!;
    expect(stored.body).toBe('body{}');
    expect(new Headers(stored.headers).get('cache-control')).toBe(STATIC_HEADERS['cache-control']);

    // Another reader, whose bucket would pick box2: the edge answers, no box is asked.
    f.calls.length = 0;
    const second = await H(req(CSS, { cookie: `${BUCKET_COOKIE}=99` }), e, f.fn, c, cache);
    expect(await second.text()).toBe('body{}');
    expect(f.to()).toEqual([]);
    expect(second.status).toBe(200);
    expect(second.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(second.headers.get('x-sl-origin')).toBe('box');
    expect(second.headers.get('content-type')).toBe(STATIC_HEADERS['content-type']);
    expect(second.headers.get('cache-control')).toBe(STATIC_HEADERS['cache-control']);
    expect(second.headers.get('set-cookie')).toBeNull();
    expect(blobs(e).slice(0, 5)).toEqual(['box', 'asset', 'asset', 'cache', 'hit']);
  });

  it('a 404 on one box and a 200 on the other: the 200 is stored, the 404 never', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const cache = memCache();
    const c = ctx();
    const f = twoBoxes(page('nf', {}, 404), css());
    const res = await H(req(CSS, { cookie: `${BUCKET_COOKIE}=0` }), e, f.fn, c, cache);
    await c.done();
    expect(await res.text()).toBe('body{}');
    expect(blobs(e).slice(0, 5)).toEqual(['box', 'failover', 'asset', 'box2', 'miss']);
    expect(cache.store.get(`https://sourcelibrary.org${CSS}`)?.body).toBe('body{}');
  });

  it.each([
    ['a 404 on every box', TWO, [page('nf', {}, 404), page('nf', {}, 404)], {}, 404],
    ['a 304', ONE, [async () => new Response(null, { status: 304, headers: STATIC_HEADERS })], { 'if-none-match': '"x"' }, 304],
    ['a 200 without X-SL-Origin: box (a box that failed)', ONE, [css({ ...STATIC_HEADERS, 'x-test-raw': '1' })], {}, 502],
    ['a 200 that sets a cookie', ONE, [css({ ...STATIC_HEADERS, 'set-cookie': 'x=1; Path=/' })], {}, 200],
    ['a 200 that is not immutable', ONE, [css({ 'content-type': 'text/css', 'cache-control': 'public, max-age=60' })], {}, 200],
    ['a 200 that says no-store', ONE, [css({ 'content-type': 'text/css', 'cache-control': 'no-store, immutable, public, max-age=1' })], {}, 200],
    ['a range request', ONE, [css()], { range: 'bytes=0-1' }, 200],
  ] as [string, string, Handler[], Record<string, string>, number][])('not stored: %s', async (_name, bindings, handlers, headers, status) => {
    const e = env({ BOX_BINDINGS: bindings });
    const cache = memCache();
    const c = ctx();
    const f = twoBoxes(handlers[0], handlers[1] ?? down);
    const res = await H(req(CSS, { cookie: `${BUCKET_COOKIE}=0`, headers }), e, f.fn, c, cache);
    await c.done();
    expect(res.status).toBe(status);
    expect(cache.store.size).toBe(0);
  });

  it('a /_box file outside _next/static is never read from or stored in the cache', async () => {
    const cache = memCache();
    const f = twoBoxes(css(), down);
    const res = await H(req(`${BOX_CACHE_PREFIX}/book/x`), env(), f.fn, ctx(), cache);
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
    expect(cache.matches).toEqual([]);
    expect(cache.store.size).toBe(0);
  });

  it('BOX_EDGE_CACHE=0 turns it off for static files too', async () => {
    const cache = memCache();
    const f = twoBoxes(css(), css());
    await H(req(CSS), env({ BOX_EDGE_CACHE: '0' }), f.fn, ctx(), cache);
    expect(cache.matches).toEqual([]);
    expect(cache.store.size).toBe(0);
  });

  it('a cache that throws is a miss: the box answers', async () => {
    const broken: EdgeCache = { match: async () => { throw new Error('cache down'); }, put: async () => { throw new Error('cache down'); } };
    const f = twoBoxes(css(), css());
    const res = await H(req(CSS), env(), f.fn, ctx(), broken);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('body{}');
  });

  it('a hit never sets a cookie, whatever went in', async () => {
    const cache = memCache();
    cache.store.set(`https://sourcelibrary.org${CSS}`, { body: 'body{}', status: 200, headers: [...Object.entries(STATIC_HEADERS), ['set-cookie', 'x=1']] });
    const f = twoBoxes(css(), css());
    const res = await H(req(CSS), env(), f.fn, ctx(), cache);
    expect(res.headers.get('x-sl-edge-cache')).toBe('HIT');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(f.to()).toEqual([]);
  });

  it('every box down and nothing stored: still a counted 502', async () => {
    const e = env({ BOX_BINDINGS: TWO });
    const f = twoBoxes(down, down);
    const res = await H(req(CSS), e, f.fn, ctx(), memCache());
    expect(res.status).toBe(502);
    expect(heads(e)).toEqual([['fallback', 'network', 'asset']]);
  });

  it('storableAsset(): only a proven, cookieless, immutable 200', () => {
    const r = (h: Record<string, string>, status = 200) => new Response(status === 304 ? null : 'x', { status, headers: h });
    const ok = { 'x-sl-origin': 'box', ...STATIC_HEADERS };
    expect(storableAsset(r(ok))).toBe(true);
    expect(storableAsset(r(ok, 404))).toBe(false);
    expect(storableAsset(r(ok, 304))).toBe(false);
    expect(storableAsset(r(STATIC_HEADERS))).toBe(false);
    expect(storableAsset(r({ ...ok, 'set-cookie': 'a=1' }))).toBe(false);
    expect(storableAsset(r({ ...ok, 'cache-control': 'public, immutable' }))).toBe(false);
    expect(storableAsset(r({ ...ok, 'cache-control': 'private, max-age=31536000, immutable' }))).toBe(false);
  });
});

describe('the stop: scripts/audit/web-origin-fallbacks.mjs (#884, #904 item 4)', () => {
  type Row = { outcome: string; reason: string; kind: string; box: string; cache: string; errors: string; who?: string; asked?: string; percent?: number; status: number; n: string };
  const row = (o: Partial<Row> & { n: number | string }): Row => ({
    outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', status: 200, ...o, n: String(o.n),
  });
  // Two healthy boxes, and readers never sent to a box: these must not dilute anything.
  const healthy = (n = 500) => [
    row({ box: 'web2', n }),
    row({ box: 'web3', n }),
    row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', n: 100000 }),
  ];
  const fallbacks = (n: number) => row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', n });

  it('over 2% of box misses served by Vercel is a fail; exactly 2% or under 3 is not', () => {
    expect(assess([...healthy(50), fallbacks(5)]).level).toBe('fail');
    // One box configured: exactly 2% of its tries, and of the misses, is not over.
    const oneBox = (n: number) => row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout', n });
    expect(assess([row({ n: 980 }), oneBox(20)]).level).toBe('ok');
    expect(assess([row({ n: 970 }), oneBox(30)]).level).toBe('fail');
    expect(assess([row({ n: 10 }), fallbacks(2)]).level).toBe('ok'); // fewer than 3 never pages
  });

  // #1254: the Worker's point for a card (outcome vercel, reason card) is a reader never sent to a box.
  it('cards sent to Vercel are not box misses and do not dilute them', () => {
    const cards = row({ outcome: 'vercel', reason: 'card', box: '', cache: '', n: 500 });
    const v = assess([...healthy(50), cards]);
    expect(v.level).toBe('ok');
    expect(v.kinds.page).toMatchObject({ sent: 100, failed: 0 });
    expect(assess([...healthy(50), cards, fallbacks(5)]).kinds.page).toMatchObject({ sent: 105, failed: 5 });
  });

  // Fails on the code as merged (acd096ee8): it counted outcome=fallback only.
  it('a box that fails while the other box covers it (failover) is a fail for that box', () => {
    const v = assess([...healthy(), row({ reason: 'failover', box: 'web3', errors: 'web2:unproven_403', n: 40 })]);
    expect(v.kinds.page.failed).toBe(0); // every reader got a box page
    expect(v.boxes.web2.failed).toBe(40);
    expect(v.level).toBe('fail');
    expect(v.summary).toMatch(/failing box: web2/);
  });

  // Fails on the code as merged: hits counted in `sent`.
  it('edge-cache hits do not dilute the share: it is over the misses only', () => {
    const v = assess([row({ box: 'cache', cache: 'hit', n: 10000 }), row({ n: 50 }), fallbacks(10)]);
    expect(v.kinds.page.hits).toBe(10000);
    expect(v.kinds.page.sent).toBe(60);
    expect(v.level).toBe('fail');
  });

  // #928: asset hits are written as the box `cache`, edge cache `hit`, like page hits.
  it('asset cache hits are neither box answers nor failures: the share is over the misses only', () => {
    const assetHits = row({ kind: 'asset', reason: 'asset', box: 'cache', cache: 'hit', n: 50000 });
    const assetMiss = (o: Partial<Row> & { n: number }) => row({ kind: 'asset', reason: 'asset', cache: 'miss', ...o });
    // 5 failed of 100 misses is over 2%, however many hits sit beside them.
    const bad = assess([...healthy(), assetHits, assetMiss({ n: 95 }), row({ kind: 'asset', outcome: 'fallback', reason: 'network', box: '', cache: '', errors: 'web2:network web3:network', status: 502, n: 5 })]);
    expect(bad.kinds.asset.hits).toBe(50000);
    expect(bad.kinds.asset.sent).toBe(100);
    expect(bad.kinds.asset.failed).toBe(5);
    expect(bad.level).toBe('fail');
    // Hits never count toward a box's tries or failures, and are not a box of their own.
    expect(bad.boxes.cache).toBeUndefined();
    expect(bad.boxes.web2.tried).toBe(500 + 95 + 5);
    // Hits alone: nothing failed, nothing sent.
    const quiet = assess([...healthy(), assetHits, assetMiss({ n: 100 })]);
    expect(quiet.kinds.asset).toMatchObject({ hits: 50000, sent: 100, failed: 0, fail: false });
    expect(quiet.level).toBe('ok');
    // The point the Worker writes for an asset hit is the row these tests use.
    expect([assetHits.outcome, assetHits.reason, assetHits.kind, assetHits.box, assetHits.cache]).toEqual(['box', 'asset', 'asset', 'cache', 'hit']);
  });

  // Fails on the code as merged: an asset 404 was outcome=box, not counted.
  it('a box asset 404 (an unstyled page) is a failure', () => {
    const v = assess([...healthy(), row({ kind: 'asset', reason: 'asset', cache: '', n: 100 }), row({ kind: 'asset', reason: 'asset', cache: '', status: 404, n: 5 })]);
    expect(v.kinds.asset.failed).toBe(5);
    expect(v.level).toBe('fail');
  });

  // #953. Fails on the code before it: three 404s for made-up /_box paths paged "boxes failing".
  it('a 4xx for a /_box file no page of the site asked for is left out; one a page asked for still counts', () => {
    const real = row({ kind: 'asset', reason: 'asset', cache: 'miss', asked: 'page', n: 20 });
    const madeUp = row({ kind: 'asset', reason: 'asset', cache: 'bypass', asked: 'none', status: 404, n: 3 });
    const v = assess([...healthy(), real, madeUp]);
    expect(v.kinds.asset).toMatchObject({ sent: 20, failed: 0, stray: 3, fail: false });
    expect(v.boxes.web2.failed).toBe(0);
    expect(v.level).toBe('ok');
    expect(pageFor('ok', v.level, v, null)).toBeNull();
    expect(v.summary).toMatch(/assets: 0 of 20 failed \(0\.0%\), 3 left out/);
    // The same three, asked for by a page of the site: an unstyled page, and it pages high.
    const missing = row({ kind: 'asset', reason: 'asset', cache: 'bypass', asked: 'page', status: 404, n: 3 });
    const bad = assess([...healthy(), real, missing]);
    expect(bad.kinds.asset).toMatchObject({ sent: 23, failed: 3, stray: 0, fail: true });
    expect(bad.level).toBe('fail');
    expect(pageFor('ok', bad.level, bad, null)!.priority).toBe('high');
    expect(bad.summary).not.toMatch(/left out/);
    // A point from a Worker before #953 carries no blob8: counted as it always was.
    const old = row({ kind: 'asset', reason: 'asset', cache: 'bypass', asked: '', status: 404, n: 3 });
    expect(assess([...healthy(), real, old]).level).toBe('fail');
    // Nobody asked, but the box itself is wrong (5xx), or every box failed: still a failure.
    const broken = row({ kind: 'asset', reason: 'asset', cache: 'bypass', asked: 'none', status: 500, n: 3 });
    expect(assess([...healthy(), real, broken]).kinds.asset).toMatchObject({ failed: 3, stray: 0, fail: true });
    const allDown = row({ outcome: 'fallback', kind: 'asset', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', asked: 'none', status: 502, n: 3 });
    expect(assess([...healthy(), real, allDown]).level).toBe('fail');
    // A page is never left out, whatever the column says.
    const page404 = row({ kind: 'page', asked: 'none', status: 404, n: 30 });
    expect(assess([...healthy(), page404]).kinds.page).toMatchObject({ failed: 30, stray: 0 });
    // A box that timed out before the other answered the made-up path 404 is still that box's failure.
    const slow = row({ kind: 'asset', reason: 'failover', cache: 'bypass', box: 'web3', errors: 'web2:timeout', asked: 'none', status: 404, n: 40 });
    const s = assess([...healthy(), real, slow]);
    expect(s.kinds.asset.stray).toBe(40);
    expect(s.boxes.web2.failed).toBe(40);
  });

  // Fails on the code as merged: box_404 and error were not counted.
  it('a box 404 Vercel then answered, and a Worker exception, are failures; a 404 Vercel confirms is not', () => {
    const wrong = row({ outcome: 'vercel', reason: 'box_404', cache: '', errors: 'web2:404', status: 200, n: 30 });
    const right = row({ outcome: 'vercel', reason: 'box_404', cache: '', errors: 'web2:404', status: 404, n: 20 });
    const threw = row({ outcome: 'error', reason: 'exception', box: '', cache: '', errors: 'TypeError: x is undefined', status: 0, n: 30 });
    expect(assess([...healthy(), wrong]).level).toBe('fail');
    expect(assess([...healthy(), right]).level).toBe('ok');
    expect(assess([...healthy(), right]).boxes.web2.failed).toBe(0);
    const e = assess([...healthy(), threw]);
    expect(e.level).toBe('fail');
    expect(Object.keys(e.boxes).sort()).toEqual(['web2', 'web3']); // exception text is not a box name
  });

  // Fails on the code as merged: zero points was always 'idle'.
  it('nothing sent to a box is idle at PERCENT=0 and silent at PERCENT>0', () => {
    expect(assess([row({ outcome: 'vercel', box: '', cache: '', n: 5000 })]).level).toBe('idle');
    expect(assess([]).level).toBe('idle');
    const outside = row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', n: 1900 }); // 5% of 2000 = 100 expected
    expect(assess([outside], { expectedPercent: 5, quietRuns: 2 }).level).toBe('silent');
    expect(assess(healthy(), { expectedPercent: 1 }).level).toBe('ok');
  });

  // #904 review 908-2: fails on the previous commit, where the canary's own staff point
  // counted as traffic, so a Worker routing staff but no reader by bucket read "ok".
  it('staff requests (the canary) are not readers: a split that routes only staff is silent', () => {
    const outside = row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', who: '', percent: 5, n: 1900 });
    const canaryPoint = row({ who: 'staff', percent: 5, n: 1 });
    const v = assess([outside, canaryPoint], { quietRuns: 2 });
    expect(v.level).toBe('silent');
    expect(v.summary).toMatch(/no reader reached a box while PERCENT is 5/);
    // A reader, failover included (blob2 no longer says who), is enough.
    expect(assess([outside, canaryPoint, row({ reason: 'failover', who: 'bucket', errors: 'web2:timeout', box: 'web3', percent: 5, n: 1 })]).level).toBe('ok');
  });

  // #904 review 908-2: a low PERCENT sends a box few readers; one quiet window is not silence.
  it('silence is judged on the readers expected, summed over quiet runs', () => {
    const outside = row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', percent: 1, n: 350 }); // ~3.5 expected
    const first = assess([outside]);
    expect(first.level).toBe('ok');
    expect(first.quietExpected).toBeCloseTo(3.54, 1);
    expect(first.summary).toMatch(/no reader reached a box yet/);
    const third = assess([outside], { quietExpected: 7.1, quietRuns: 2 });
    expect(third.level).toBe('silent');
    // One reader resets the sum and the count of quiet runs.
    const reset = assess([outside, row({ who: 'bucket', percent: 1, n: 1 })], { quietExpected: 9, quietRuns: 2 });
    expect(reset.quietExpected).toBe(0);
    expect(reset.quietRuns).toBe(0);
  });

  // The false page of 2026-11-25 15:27 UTC, PERCENT=5: one window with no box reader and five
  // sampled Vercel-path points (500 readers, "26 expected"), between windows that had readers.
  // Fails on the code before this test: that window alone read 'silent' and paged high.
  it('one quiet window is never silence, however many readers the sample says to expect; three in a row is', () => {
    const outside = row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', who: '', percent: 5, n: 500 });
    const canaryPoint = row({ who: 'staff', percent: 5, n: 2 });
    const one = assess([outside, canaryPoint]);
    expect(one.level).toBe('ok');
    expect(one.quietRuns).toBe(1);
    expect(one.quietExpected).toBeCloseTo(26.3, 1);
    expect(one.summary).toMatch(/quiet run 1 of 3/);
    const two = assess([outside, canaryPoint], { quietExpected: one.quietExpected, quietRuns: one.quietRuns });
    expect(two.level).toBe('ok');
    const three = assess([outside, canaryPoint], { quietExpected: two.quietExpected, quietRuns: two.quietRuns });
    expect(three.level).toBe('silent');
    expect(three.summary).toMatch(/over 3 runs in a row \(15 min\)/);
    // Three quiet runs with too few readers expected is still not silence (a low PERCENT at night).
    expect(assess([row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', who: '', percent: 1, n: 100 })], { quietExpected: 2, quietRuns: 5 }).level).toBe('ok');
    // What happened next that afternoon: readers in the following window, so the count starts again.
    expect(assess([outside, row({ who: 'bucket', percent: 5, n: 2 })], { quietExpected: one.quietExpected, quietRuns: 1 }).quietRuns).toBe(0);
  });

  // #904 review 908-2: fails on the previous commit, which trusted WEB_ORIGIN_PERCENT from the cron line.
  it('PERCENT is read from the Worker\'s own points, not the cron line', () => {
    const outside = (percent: number) => row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', percent, n: 1900 });
    // The cron still says 0, the Worker runs at 5 and routes nobody: silent.
    expect(assess([outside(5)], { expectedPercent: 0, quietRuns: 2 }).level).toBe('silent');
    // The cron still says 5, the Worker was set to 0: idle, not silent.
    const zero = assess([outside(0)], { expectedPercent: 5 });
    expect(zero.level).toBe('idle');
    expect(zero.percent).toBe(0);
  });

  // #904 review 908-1: fails on the previous commit. The boxes deploy minutes apart; a page
  // from the box with the new release asks the other box for chunks it does not have yet.
  it('an asset one box did not have and the other served is not a failure (staggered release)', () => {
    const release = row({ kind: 'asset', reason: 'failover', cache: '', box: 'web2', errors: 'web3:not_found', status: 200, n: 60 });
    const v = assess([...healthy(), row({ kind: 'asset', reason: 'asset', cache: '', n: 200 }), release]);
    expect(v.boxes.web3.failed).toBe(0);
    expect(v.level).toBe('ok');
    // Every box without it is still an unstyled page.
    const none = row({ kind: 'asset', reason: 'asset', cache: '', box: 'web2', errors: '', status: 404, n: 10 });
    expect(assess([...healthy(), row({ kind: 'asset', reason: 'asset', cache: '', n: 200 }), none]).level).toBe('fail');
    // A box that failed otherwise before the other served is still that box's failure.
    const dead = row({ kind: 'asset', reason: 'failover', cache: '', box: 'web2', errors: 'web3:network', status: 200, n: 60 });
    expect(assess([...healthy(), dead]).boxes.web3.failed).toBe(60);
  });

  it('pages once per transition, and tells the person to set PERCENT to 0', () => {
    const v = assess([...healthy(50), fallbacks(5)]);
    const p = pageFor('ok', 'fail', v, null)!;
    expect(p.priority).toBe('high');
    expect(p.body).toMatch(/PERCENT = 0/);
    expect(pageFor('fail', 'fail', v, null)).toBeNull();
    expect(pageFor('fail', 'ok', assess(healthy()), null)?.title).toMatch(/back under/);
    expect(pageFor('ok', 'idle', assess([]), null)).toBeNull();
    expect(pageFor('ok', 'unknown', null, 'HTTP 403')?.body).toMatch(/blind/);
  });

  // Fails on the code as merged: fail -> idle paged "back under the line"; no silent level.
  it('fail to idle is not "back under the line", and going silent pages high', () => {
    const idle = pageFor('fail', 'idle', assess([]), null)!;
    expect(idle.title).not.toMatch(/back under/);
    expect(idle.title).toMatch(/idle/);
    const silent = pageFor('ok', 'silent', assess([row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', n: 1900 })], { expectedPercent: 5, quietRuns: 2 }), null)!;
    expect(silent.priority).toBe('high');
    expect(silent.title).toMatch(/silent/);
    expect(pageFor('silent', 'ok', assess(healthy()), null)?.title).toMatch(/back under/);
  });

  it('the self-test fires on every failure shape', () => {
    expect(selfTest()).toBe(true);
  });

  // #933: fails on the previous commit, which sent no operator pass, so Cloudflare's bot rules
  // challenged the canary from the main box and every run would have said "canary failed".
  describe('the operator pass and the edge challenge (#933)', () => {
    const PASS = 'ab'.repeat(32); // 64 hex: the shape, not the value
    const env = (extra: Record<string, string> = {}) => ({ WEB_ORIGIN_STAFF_TOKEN: 'tok', ...extra }) as unknown as NodeJS.ProcessEnv;
    const sent = (f: ReturnType<typeof vi.fn>) => ((f.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>);
    const boxAnswer = () => vi.fn(async () => new Response('<html></html>', { status: 200, headers: { 'X-SL-Origin': 'box' } }));
    const challenge = () => vi.fn(async () => new Response('challenge', { status: 403, headers: { 'cf-mitigated': 'challenge' } }));

    it('sends X-SL-Operator-Pass when the pass is set and well formed, and says so', async () => {
      const f = boxAnswer();
      const r = await canary({ fetchImpl: f, env: env({ SL_EDGE_OPERATOR_PASS: PASS }) });
      expect(sent(f)['x-sl-operator-pass']).toBe(PASS);
      expect(r).toMatchObject({ ran: true, ok: true, challenged: false, passSent: true });
      expect(r.detail).toBe('canary 200, X-SL-Origin: box, operator pass sent');
    });

    it('sends no pass when it is unset or malformed, or the canary URL is not our host, and says so', async () => {
      for (const [extra, why] of [
        [{}, /not set/],
        [{ SL_EDGE_OPERATOR_PASS: 'not-a-pass' }, /not 64 hex/],
        [{ SL_EDGE_OPERATOR_PASS: PASS, WEB_ORIGIN_CANARY_PATH: '@example.com/x' }, /example\.com is not our host/],
      ] as const) {
        const f = boxAnswer();
        const r = await canary({ fetchImpl: f, env: env(extra as Record<string, string>) });
        expect(sent(f)['x-sl-operator-pass']).toBeUndefined();
        expect(r.passSent).toBe(false);
        expect(r.detail).toMatch(/operator pass not sent/);
        expect(r.detail).toMatch(why);
      }
      expect((await canary({ env: {} as NodeJS.ProcessEnv })).detail).toMatch(/skipped.*operator pass not sent/);
    });

    it('a 403 with cf-mitigated is "challenged at the edge", not "the box failed"', async () => {
      const r = await canary({ fetchImpl: challenge(), env: env() });
      expect(r).toMatchObject({ ran: true, ok: false, challenged: true, passSent: false });
      expect(r.detail).toMatch(/^canary challenged at the edge \(403, cf-mitigated: challenge\), operator pass not sent/);
      // A plain 403 (no cf-mitigated) stays an ordinary canary failure.
      const plain = await canary({ fetchImpl: vi.fn(async () => new Response('no', { status: 403 })), env: env() });
      expect(plain.challenged).toBe(false);

      const fine = assess(healthy());
      const c = combine(fine, { canary: r, pulse: null, prevCanaryOk: false });
      expect(c.level).toBe('challenged');
      const p = pageFor('ok', 'challenged', { ...fine, summary: c.summary! }, null)!;
      expect(p.priority).toBe('default');
      expect(p.title).toMatch(/challenged at the edge/);
      expect(p.title).not.toMatch(/failing readers|canary failed/);
      expect(p.body).toMatch(/SL_EDGE_OPERATOR_PASS/);
      expect(pageFor('challenged', 'challenged', fine, null)).toBeNull();
      expect(pageFor('challenged', 'ok', fine, null)?.title).toMatch(/past the edge again/);
      // Readers failing too: still the boxes.
      const bad = assess([...healthy(50), row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', n: 5 })]);
      expect(combine(bad, { canary: r, pulse: null, prevCanaryOk: false }).level).toBe('fail');
    });

    it('the pass value appears in no output: details, combined summaries or pages', async () => {
      const outs: string[] = [];
      const shapes = [
        boxAnswer(),
        challenge(),
        vi.fn(async () => new Response('x', { status: 200, headers: { 'X-SL-Origin': 'vercel-fallback' } })),
        vi.fn(async () => { throw new Error(`fetch failed with header ${PASS}`); }),
      ];
      for (const f of shapes) {
        const r = await canary({ fetchImpl: f, env: env({ SL_EDGE_OPERATOR_PASS: PASS }) });
        expect(r.passSent).toBe(true);
        const v = assess(healthy());
        const c = combine(v, { canary: r, pulse: null, prevCanaryOk: false });
        const p = pageFor('ok', c.level, { ...v, summary: c.summary! }, c.error);
        outs.push(r.detail, JSON.stringify(c), JSON.stringify(p));
      }
      for (const o of outs) expect(o).not.toContain(PASS);
      expect(outs.join(' ')).toMatch(/\[operator pass\]/); // the thrown text was scrubbed
    });
  });

  // #933: fails on the previous commit. Run from the main box with the pass, the default canary
  // (a book id) came back "canary 301, X-SL-Origin: box": a box redirects an id to the slug.
  describe('a book id redirects to its slug: the canary follows once (#933)', () => {
    const env = { WEB_ORIGIN_STAFF_TOKEN: 'tok', SL_EDGE_OPERATOR_PASS: 'ab'.repeat(32) } as unknown as NodeJS.ProcessEnv;
    const redirect = (location: string, status = 301) => new Response(null, { status, headers: { location, 'X-SL-Origin': 'box' } });
    const page = (origin = 'box') => new Response('<html></html>', { status: 200, headers: { 'X-SL-Origin': origin } });
    const answers = (...r: Response[]) => vi.fn(async () => r.shift()!);
    const urls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => (c as unknown as [string])[0]);

    it('follows a 301 to the slug with the unique query put back, and passes on 200 from a box', async () => {
      const f = answers(redirect('https://sourcelibrary.org/book/a-slug'), page());
      const r = await canary({ fetchImpl: f, env, now: 42 });
      expect(urls(f)).toEqual([
        expect.stringMatching(/^https:\/\/sourcelibrary\.org\/book\/[0-9a-f]{24}\?sl_canary=42$/),
        'https://sourcelibrary.org/book/a-slug?sl_canary=42',
      ]);
      const second = (f.mock.calls[1] as unknown as [string, RequestInit])[1];
      expect((second.headers as Record<string, string>).cookie).toBe(`${STAFF_COOKIE}=tok`);
      expect(second.redirect).toBe('manual');
      expect(r).toMatchObject({ ran: true, ok: true, passSent: true });
      expect(r.detail).toBe("canary 200 (after a 301 to the book's slug), X-SL-Origin: box, operator pass sent");
      // A relative Location and a 308 work the same; a query the redirect kept is replaced.
      const g = answers(redirect('/book/a-slug?sl_canary=1&x=2', 308), page());
      expect((await canary({ fetchImpl: g, env, now: 7 })).ok).toBe(true);
      expect(urls(g)[1]).toBe('https://sourcelibrary.org/book/a-slug?sl_canary=7');
    });

    it('the page after the hop is judged like any other: a fallback or a second redirect fails', async () => {
      const fell = await canary({ fetchImpl: answers(redirect('/book/a-slug'), page('vercel-fallback')), env });
      expect(fell.ok).toBe(false);
      expect(fell.detail).toMatch(/^canary 200 \(after a 301 to the book's slug\), X-SL-Origin: vercel-fallback/);
      const loop = answers(redirect('/book/a'), redirect('/book/b'), page());
      const twice = await canary({ fetchImpl: loop, env });
      expect(twice.ok).toBe(false);
      expect(loop).toHaveBeenCalledTimes(2);
    });

    it('never follows to another host or out of /book: the cookie and the pass stay where they were sent', async () => {
      for (const loc of ['https://example.com/book/a-slug', 'http://sourcelibrary.org/book/a-slug', '/login', '//example.com/book/x', '']) {
        const f = answers(redirect(loc), page());
        const r = await canary({ fetchImpl: f, env });
        expect(f).toHaveBeenCalledTimes(1);
        expect(r.ok).toBe(false);
        expect(r.detail).toMatch(/^canary 301, X-SL-Origin: box/);
      }
      expect(slugHop('https://sourcelibrary.org/book/s', 'https://sourcelibrary.org/book/id?sl_canary=1', 9)).toBe('https://sourcelibrary.org/book/s?sl_canary=9');
      expect(slugHop(null, 'https://sourcelibrary.org/book/id', 9)).toBeNull();
    });
  });

  // Fails on the code as merged: there was no canary.
  it('the canary is a staff request the edge cache cannot answer, and passes only on X-SL-Origin: box', async () => {
    expect((await canary({ env: {} as NodeJS.ProcessEnv })).ran).toBe(false);
    const box = vi.fn(async () => new Response('<html></html>', { status: 200, headers: { 'X-SL-Origin': 'box' } }));
    const r = await canary({ fetchImpl: box, env: { WEB_ORIGIN_STAFF_TOKEN: 'tok' } as NodeJS.ProcessEnv, now: 42 });
    expect(r).toMatchObject({ ran: true, ok: true });
    const [url, init] = box.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/sourcelibrary\.org\/book\/[0-9a-f]{24}\?sl_canary=42$/);
    expect((init.headers as Record<string, string>).cookie).toBe(`${STAFF_COOKIE}=tok`);
    const fell = vi.fn(async () => new Response('x', { status: 200, headers: { 'X-SL-Origin': 'vercel-fallback' } }));
    expect((await canary({ fetchImpl: fell, env: { WEB_ORIGIN_STAFF_TOKEN: 'tok' } as NodeJS.ProcessEnv })).ok).toBe(false);
    const down = vi.fn(async () => { throw new Error('ECONNRESET'); });
    expect((await canary({ fetchImpl: down, env: { WEB_ORIGIN_STAFF_TOKEN: 'tok' } as NodeJS.ProcessEnv })).ok).toBe(false);
  });

  // Fails on the code as merged: nothing proved the Worker -> AE -> SQL pipeline.
  it('a failed canary is its own level; a passed canary with no point afterwards means the counters are broken', () => {
    const ok = assess(healthy());
    expect(combine(ok, { canary: { ran: true, ok: false, detail: 'canary 200, X-SL-Origin: vercel-fallback' }, pulse: null, prevCanaryOk: false }).level).toBe('canary');
    expect(combine(ok, { canary: { ran: true, ok: true, detail: 'c' }, pulse: 0, prevCanaryOk: true }).level).toBe('unknown');
    expect(combine(ok, { canary: { ran: true, ok: true, detail: 'c' }, pulse: 3, prevCanaryOk: true }).level).toBe('ok');
    expect(combine(ok, { canary: { ran: false, ok: null, detail: 'canary skipped' }, pulse: null, prevCanaryOk: false }).summary).toMatch(/canary skipped/);
  });

  // #904 review 908-3: fails on the previous commit, which paged "boxes failing readers, set
  // PERCENT to 0" for a canary a WAF rule refused while every reader was served.
  it('a canary refused while readers are fine pages "canary failed", not "boxes failing readers"', () => {
    const fine = assess([...healthy(), ]);
    fine.percent = 5;
    const waf = { ran: true, ok: false, detail: 'canary 403, X-SL-Origin: (none)' };
    const r = combine(fine, { canary: waf, pulse: null, prevCanaryOk: false });
    expect(r.level).toBe('canary');
    const p = pageFor('ok', 'canary', { ...fine, summary: r.summary! }, null)!;
    expect(p.title).toMatch(/canary failed/);
    expect(p.title).not.toMatch(/failing readers/);
    expect(p.body).toMatch(/WAF/);
    expect(p.body).toMatch(/canary 403/);
    expect(pageFor('canary', 'ok', fine, null)?.title).toMatch(/canary passes again/);
    // Readers failing too: the boxes, with the canary's detail.
    const bad = assess([...healthy(50), row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', n: 5 })]);
    expect(combine(bad, { canary: waf, pulse: null, prevCanaryOk: false }).level).toBe('fail');
  });

  // Fails on the code as merged: its query had no status, box, cache or errors, and no weight.
  it('reads a real-shaped Analytics Engine SQL answer (64-bit sums as strings) through the analytics token', async () => {
    // FORMAT JSON from the AE SQL API: meta + data, SUM()s quoted as strings.
    const answer = {
      meta: [{ name: 'outcome', type: 'String' }, { name: 'n', type: 'Float64' }],
      data: [...healthy(), row({ reason: 'failover', box: 'web3', errors: 'web2:timeout', n: 40 })],
      rows: 4,
      rows_before_limit_at_least: 4,
    };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    const w = await readWindow({ fetchImpl, env: { CF_ANALYTICS_TOKEN: 't', R2_ACCOUNT_ID: 'acc' } as NodeJS.ProcessEnv });
    expect(assess(w.rows).level).toBe('fail');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acc/analytics_engine/sql');
    const q = String(init.body);
    expect(q).toMatch(/FROM sl_web_origin/);
    expect(q).toMatch(/SUM\(_sample_interval \* double3\)/);
    expect(q).toMatch(/double2 AS status/);
    expect(q).toMatch(/blob6 AS errors/);
    expect(q).toMatch(/blob7 AS who/);
    expect(q).toMatch(/double4 AS percent/);
    await expect(readWindow({ fetchImpl, env: {} as NodeJS.ProcessEnv })).rejects.toThrow(/CF_ANALYTICS_TOKEN/);
    const failing = vi.fn(async () => new Response('forbidden', { status: 403 }));
    await expect(readWindow({ fetchImpl: failing, env: { CF_ANALYTICS_TOKEN: 't', R2_ACCOUNT_ID: 'a' } as NodeJS.ProcessEnv })).rejects.toThrow(/403/);
    const pulse = vi.fn(async () => new Response(JSON.stringify({ data: [{ n: '7' }] }), { status: 200 }));
    expect(await readPulse({ fetchImpl: pulse, env: { CF_ANALYTICS_TOKEN: 't', R2_ACCOUNT_ID: 'a' } as NodeJS.ProcessEnv })).toBe(7);
  });
});

// ── #919: each box through its Workers VPC binding ──────────────────────────

import { checkConfig, readToml } from '../../workers/web-origin/check-config.mjs';

/** A binding that records what it was sent and answers like Caddy (X-SL-Origin: box). */
function binding(h: Handler) {
  const got: { req: Request; init?: RequestInit }[] = [];
  const b: TestBinding & { got: typeof got } = {
    got,
    fetch: vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
      const r = input instanceof Request ? input : new Request(String(input));
      got.push({ req: r, init });
      return fromCaddy(await h(r, init));
    }),
  };
  return b;
}
/** Vercel (the Worker's own fetch): anything sent here that is not the reader's request fails the test. */
function vercelOnly() {
  const seen: Request[] = [];
  const fn = vi.fn(async (input: Request | string | URL) => {
    const r = input instanceof Request ? input : new Request(String(input));
    seen.push(r);
    return new Response('vercel page', { status: 200, headers: PAGE_HEADERS });
  });
  return { fn, seen };
}
/** Workers VPC's own errors, as the trial on #898 saw them thrown from fetch(). */
const proxyError = (code: string): Handler => async () => { throw new Error(`ProxyError: ${code}`); };

describe('tunnel bindings (#919)', () => {
  const staff = (path = '/book/x') => req(path, { cookie: `${STAFF_COOKIE}=staff-token-123` });

  it('a page goes through the box\'s binding, never through the Worker\'s own fetch', async () => {
    const b1 = binding(page(doc('from web2')));
    const v = vercelOnly();
    const e = env({ PERCENT: '100', BOX_BINDINGS: 'BOX_WEB2=https://box1.sourcelibrary.org', BOX_WEB2: b1 } as Partial<TestEnv>);
    const res = await H(req('/book/alchemy/page/abc?lang=en', { cookie: `${BUCKET_COOKIE}=0` }), e, v.fn);
    expect(await res.text()).toBe(doc('from web2'));
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(v.fn).not.toHaveBeenCalled();
    expect(b1.got).toHaveLength(1);
    const sent = b1.got[0].req;
    // The host is only Host and SNI: the box's Caddy site address. Path and query unchanged.
    expect(sent.url).toBe('https://box1.sourcelibrary.org/book/alchemy/page/abc?lang=en');
    expect(sent.headers.get('x-sl-origin-secret')).toBe('s3cret');
    expect(sent.headers.get('x-sl-client-ip')).toBe('198.51.100.7');
    expect(sent.redirect).toBe('manual');
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 4)).toEqual(['box', 'bucket', 'page', 'web2']);
  });

  it('a /_box asset goes through the binding too', async () => {
    const b1 = binding(async () => new Response('css', { status: 200, headers: { 'content-type': 'text/css' } }));
    const v = vercelOnly();
    const e = env({ BOX_BINDINGS: 'BOX_WEB2=https://box1.sourcelibrary.org', BOX_WEB2: b1 } as Partial<TestEnv>);
    const res = await H(req('/_box/_next/static/css/a.css'), e, v.fn);
    expect(await res.text()).toBe('css');
    expect(v.fn).not.toHaveBeenCalled();
    expect(b1.got[0].req.url).toBe('https://box1.sourcelibrary.org/_box/_next/static/css/a.css');
  });

  it('a thrown ProxyError on the first box goes to the second, then Vercel, each with its own token', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    // Tunnel down on box1: box2 serves, a failover.
    let e = env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_BOX1: binding(proxyError('destination_unavailable')), BOX_BOX2: binding(page(doc('two'))) });
    let v = vercelOnly();
    let res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, v.fn);
    expect(await res.text()).toBe(doc('two'));
    expect(v.fn).not.toHaveBeenCalled();
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 6)).toEqual(['box', 'failover', 'page', 'box2', 'bypass', 'box1:proxy_destination_unavailable']);
    // Tunnel down on box1, app down behind box2's tunnel: Vercel, a fallback that names both.
    resetBreaker();
    e = env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_BOX1: binding(proxyError('destination_unavailable')), BOX_BOX2: binding(proxyError('connection_refused')) });
    v = vercelOnly();
    const r = req('/book/x', { cookie: `${BUCKET_COOKIE}=0` });
    res = await H(r, e, v.fn);
    vi.restoreAllMocks();
    expect(await res.text()).toBe('vercel page');
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(v.seen).toEqual([r]); // the reader's own request, without the secret
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 6)).toEqual([
      'fallback', 'proxy_destination_unavailable', 'page', '', '', 'box1:proxy_destination_unavailable box2:proxy_connection_refused',
    ]);
  });

  it('as deployed: both boxes on one site name, told apart by binding (wrangler.toml BOX_BINDINGS)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const shipped = readFileSync(join(__dirname, '../../workers/web-origin/wrangler.toml'), 'utf8');
    const BOX_BINDINGS = readToml(shipped).tables.vars.BOX_BINDINGS as string;
    const web2 = binding(proxyError('connection_refused'));
    const web3 = binding(page(doc('from web3')));
    const e = env({ PERCENT: '100', BOX_BINDINGS, BOX_WEB2: web2, BOX_WEB3: web3 } as Partial<TestEnv>);
    const res = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, vercelOnly().fn);
    vi.restoreAllMocks();
    expect(await res.text()).toBe(doc('from web3'));
    expect(web2.got[0].req.url).toBe('https://box1.sourcelibrary.org/book/x');
    expect(web3.got[0].req.url).toBe('https://box1.sourcelibrary.org/book/x');
    expect((e.points[0] as { blobs: string[] }).blobs.slice(0, 6)).toEqual(['box', 'failover', 'page', 'web3', 'bypass', 'web2:proxy_connection_refused']);
  });

  it('a ProxyError counts toward the breaker like any box failure', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const b1 = binding(proxyError('destination_unavailable'));
    const b2 = binding(page(doc('two')));
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_BOX1: b1, BOX_BOX2: b2 });
    for (let i = 0; i < BREAKER_FAILURES + 1; i++) await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e, vercelOnly().fn);
    vi.restoreAllMocks();
    expect(b1.got).toHaveLength(BREAKER_FAILURES); // skipped once open
    expect(b2.got).toHaveLength(BREAKER_FAILURES + 1);
    expect((e.points.at(-1) as { blobs: string[] }).blobs[5]).toBe('box1:breaker_open');
  });

  it('a missing binding keeps the reader on Vercel, untouched; the other box still serves', async () => {
    // Neither box bound: staff and bucket readers alike get Vercel's own Response.
    const v = vercelOnly();
    const e = env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_BOX1: undefined, BOX_BOX2: undefined });
    const r = staff();
    const res = await H(r, e, v.fn);
    expect(v.seen).toEqual([r]);
    expect(res.headers.get('x-sl-origin')).toBeNull();
    // An asset with no box bound is Vercel's to answer (no box was ever configured), not a 502.
    const a = req('/_box/_next/static/x.js');
    await H(a, e, v.fn);
    expect(v.seen.at(-1)).toBe(a);
    // Only box2 bound: box1 is not tried by any other route (no hostname fetch).
    const b2 = binding(page(doc('two')));
    const v2 = vercelOnly();
    const e2 = env({ PERCENT: '100', BOX_BINDINGS: TWO, BOX_BOX1: undefined, BOX_BOX2: b2 });
    const res2 = await H(req('/book/x', { cookie: `${BUCKET_COOKIE}=0` }), e2, v2.fn);
    expect(await res2.text()).toBe(doc('two'));
    expect(v2.fn).not.toHaveBeenCalled();
  });

  it('thrownToken(): the ProxyError code, else network', () => {
    expect(thrownToken(new Error('ProxyError: destination_unavailable'))).toBe('proxy_destination_unavailable');
    expect(thrownToken(new Error('ProxyError: connection_refused'))).toBe('proxy_connection_refused');
    expect(thrownToken(new Error('Error: ProxyError: dns_error'))).toBe('proxy_dns_error');
    const named = new Error('tls_certificate_error');
    named.name = 'ProxyError';
    expect(thrownToken(named)).toBe('proxy_tls_certificate_error');
    expect(thrownToken('ProxyError: CONNECTION_TIMEOUT')).toBe('proxy_connection_timeout');
    const both = new Error('ProxyError: destination_unavailable');
    both.name = 'ProxyError';
    expect(thrownToken(both)).toBe('proxy_destination_unavailable');
    expect(thrownToken(new TypeError('connect ECONNREFUSED'))).toBe('network');
    expect(thrownToken(new Error('ProxyError: '))).toBe('network');
    // A token never carries a space or a colon (blob6 is split on both).
    expect(thrownToken(new Error('ProxyError: a b:c'))).toBe('proxy_a');
  });
});

describe('check-config.mjs: a deploy with a placeholder id fails (#919)', () => {
  const shipped = readFileSync(join(__dirname, '../../workers/web-origin/wrangler.toml'), 'utf8');
  // The file with its two service ids set to known values, and with placeholders.
  const ID2 = '0b6a3c1e-1111-4a2b-9c3d-000000000002';
  const ID3 = '0b6a3c1e-1111-4a2b-9c3d-000000000003';
  const withIds = (a: string, b: string) => {
    let i = 0;
    // Only the two reader boxes' ids; the app box's service (a third entry) keeps its real id.
    return shipped.replace(/^service_id = "[^"]*"$/gm, (m) => (i++ >= 2 ? m : `service_id = "${i === 1 ? a : b}"`));
  };
  const filled = withIds(ID2, ID3);
  const placeholders = withIds('PLACEHOLDER-web2-vpc-service-id', 'PLACEHOLDER-web3-vpc-service-id');

  it('wrangler.toml runs the check as its build, so `wrangler deploy` stops on it', () => {
    const t = readToml(shipped);
    expect(t.tables.build.command).toBe('node ./check-config.mjs');
  });

  it('the shipped file passes; the same file with a placeholder id is refused', () => {
    expect(checkConfig(shipped)).toEqual([]);
    expect(checkConfig(filled)).toEqual([]);
    const refused = checkConfig(placeholders);
    expect(refused).toHaveLength(2);
    for (const p of refused) expect(p).toMatch(/placeholder, not a VPC service id/);
    expect(checkConfig(withIds(ID2, '')).join('\n')).toMatch(/BOX_WEB3: service_id "" is a placeholder/);
  });

  it('every box the Worker reads is a bound service, and every service a box', () => {
    const t = readToml(shipped);
    // The app box (APP_BINDINGS) is a third service, checked in web-origin-app.test.ts.
    expect(t.arrays.vpc_services.map((s: { binding: string }) => s.binding)).toEqual([
      ...parseBoxBindings(t.tables.vars.BOX_BINDINGS).map((b) => b.binding),
      'APP_APP1',
    ]);
    expect(t.arrays.vpc_services.every((s: { remote: boolean }) => s.remote === true)).toBe(true);
    expect(parseBoxBindings(t.tables.vars.BOX_BINDINGS).map((b) => b.label)).toEqual(['web2', 'web3']);
    expect(t.root.routes).toBeDefined();
    expect(t.tables.vars.BOX_ORIGIN).toBeUndefined();
  });

  it('refuses: two boxes on one service, a box with no service, a service in no box, no box at all', () => {
    expect(checkConfig(filled.replace(ID3, ID2)).join('\n')).toMatch(/share service_id/);
    expect(checkConfig(filled.replace('binding = "BOX_WEB3"', 'binding = "BOX_WEB4"')).join('\n')).toMatch(/web3 \(BOX_WEB3\) has no \[\[vpc_services\]\]/);
    expect(checkConfig(filled.replace(',BOX_WEB3=https://box1.sourcelibrary.org', '')).join('\n')).toMatch(/BOX_WEB3 is in no BOX_BINDINGS/);
    expect(checkConfig(filled.replace(/^BOX_BINDINGS = .*$/m, 'BOX_BINDINGS = ""')).join('\n')).toMatch(/names no box/);
  });

  // Fails on main before #919: `routes` sat below [observability] and so belonged to it.
  it('refuses routes that a table header has swallowed', () => {
    const swallowed = filled.replace(/^routes = \[/m, '[observability]\nenabled = true\nroutes = [');
    expect(checkConfig(swallowed).join('\n')).toMatch(/routes is under \[observability\]/);
  });

  it('a file it cannot read is refused, not passed', () => {
    expect(checkConfig('name = sourcelibrary-web-origin')[0]).toMatch(/cannot read/);
    expect(checkConfig('routes = [\n { pattern = "x" },\n')[0]).toMatch(/never closed/);
  });
});

describe('the stop tells a tunnel down from an app down (#919)', () => {
  const row = (o: Record<string, unknown>) => ({
    outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', status: 200, who: 'bucket', percent: 5, ...o, n: String(o.n),
  });
  const healthy = [row({ box: 'web2', n: 500 }), row({ box: 'web3', n: 500 })];

  it('causeOf(): each ProxyError token to what broke; any other token is not a VPC cause', () => {
    expect(causeOf('proxy_destination_unavailable')).toBe('tunnel');
    expect(causeOf('proxy_destination_not_found')).toBe('tunnel');
    expect(causeOf('proxy_connection_refused')).toBe('caddy');
    expect(causeOf('proxy_connection_timeout')).toBe('caddy');
    // Caddy up, Next down: Caddy's own 502/503 (measured on sl-web-2/3, 2026-11-24).
    expect(causeOf('status_502')).toBe('next');
    expect(causeOf('status_503')).toBe('next');
    expect(causeOf('proxy_tls_certificate_error')).toBe('tls');
    expect(causeOf('proxy_internal_error')).toBe('vpc');
    for (const t of ['timeout', 'network', 'status_500', 'unproven_403', 'soft_error', 'breaker_open', '', undefined]) expect(causeOf(t)).toBeNull();
  });

  it('the Worker\'s own tokens are the ones the stop reads', () => {
    expect(causeOf(thrownToken(new Error('ProxyError: destination_unavailable')))).toBe('tunnel');
    expect(causeOf(thrownToken(new Error('ProxyError: connection_refused')))).toBe('caddy');
  });

  it('a box whose tunnel is down is a failing box, and its line says tunnel', () => {
    const v = assess([...healthy, row({ reason: 'failover', box: 'web3', errors: 'web2:proxy_destination_unavailable', n: 40 })]);
    expect(v.level).toBe('fail');
    expect(v.boxes.web2.causes).toEqual({ tunnel: 40 });
    expect(v.summary).toMatch(/web2 40\/540 \(tunnel down/);
    expect(v.summary).toMatch(/failing box: web2/);
    expect(pageFor('ok', 'fail', v, null)!.body).toMatch(/tunnel down: cloudflared on the box is not connected/);
  });

  it('Caddy down behind a live tunnel says caddy, not tunnel; both boxes counted apart', () => {
    const v = assess([
      ...healthy,
      row({ outcome: 'fallback', reason: 'proxy_connection_refused', box: '', cache: '', errors: 'web2:proxy_connection_refused web3:proxy_destination_unavailable', n: 30 }),
    ]);
    expect(v.level).toBe('fail');
    expect(v.kinds.page.failed).toBe(30);
    expect(v.boxes.web2.causes).toEqual({ caddy: 30 });
    expect(v.boxes.web3.causes).toEqual({ tunnel: 30 });
    expect(v.summary).toMatch(/web2 30\/530 \(Caddy down behind a live tunnel/);
  });

  it('Next down behind Caddy says next; a box that answered badly otherwise names no cause', () => {
    const v = assess([...healthy, row({ reason: 'failover', box: 'web3', errors: 'web2:status_502', n: 40 })]);
    expect(v.boxes.web2.causes).toEqual({ next: 40 });
    expect(v.summary).toMatch(/web2 40\/540 \(Next down behind Caddy/);
    const w = assess([...healthy, row({ reason: 'failover', box: 'web3', errors: 'web2:unproven_403', n: 40 })]);
    expect(w.boxes.web2.causes).toEqual({});
    expect(w.summary).toMatch(/web2 40\/540,/);
  });

  it('the shared name (#1111): its hits are left out like any edge hit; its failures are its own, with the remedy named', () => {
    const v = assess([
      ...healthy,
      row({ box: 'shared', cache: 'hit', n: 400 }),
      row({ box: 'shared', cache: 'miss', n: 100 }),
      row({ reason: 'failover', box: 'web2', cache: 'bypass', errors: 'shared:unproven_403', n: 60 }),
    ]);
    expect(v.kinds.page.hits).toBe(400);
    expect(v.kinds.page.failed).toBe(0); // every reader was served, by a box over its binding
    expect(v.boxes.shared).toMatchObject({ tried: 160, failed: 60 });
    expect(v.boxes.web2.failed).toBe(0);
    expect(v.level).toBe('fail');
    expect(v.summary).toMatch(/failing box: shared \(shared: the box-edge name; turn it off with BOX_SHARED=0/);
  });

  it('the shared name (#1111): a redirect off the site that it passed to a binding is not a failure', () => {
    const v = assess([
      ...healthy,
      row({ box: 'shared', cache: 'miss', n: 100 }),
      // A tenant book: the box answers 308 to bph.sourcelibrary.org, the Worker does not keep it.
      row({ box: 'web2', cache: 'bypass', errors: 'shared:location', status: 308, n: 7 }),
    ]);
    expect(v.boxes.shared).toMatchObject({ tried: 107, failed: 0 });
    expect(v.level).toBe('ok');
    // Any other token on the shared name still counts against it.
    const w = assess([
      ...healthy,
      row({ box: 'shared', cache: 'miss', n: 100 }),
      row({ reason: 'failover', box: 'web2', cache: 'bypass', errors: 'shared:set_cookie', n: 7 }),
    ]);
    expect(w.boxes.shared).toMatchObject({ tried: 107, failed: 7 });
    expect(w.level).toBe('fail');
  });

  it('the self-test covers both tunnel shapes', () => {
    expect(selfTest()).toBe(true);
  });
});

// ── Crawlers on their own share (#1314) ────────────────────────────────────

describe('BOT_PERCENT: crawlers on their own share (#1314)', () => {
  const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
  const bot = (bucket: number, path = '/book/x') => req(path, { ua: GOOGLEBOT, cookie: `${BUCKET_COOKIE}=${bucket}` });
  const reader = (bucket: number, path = '/book/x') => req(path, { cookie: `${BUCKET_COOKIE}=${bucket}` });

  it('a bot under BOT_PERCENT goes to a box as `bot`; PERCENT never sends a bot, BOT_PERCENT never a reader', () => {
    const e = env({ PERCENT: '100', BOT_PERCENT: '10' });
    expect(D(bot(9), e)).toMatchObject({ target: 'box', reason: 'bot', bucket: 9 });
    expect(D(bot(10), e)).toMatchObject({ target: 'vercel', reason: 'bot' });
    expect(D(bot(0), env({ PERCENT: '100' }))).toMatchObject({ target: 'vercel', reason: 'bot' }); // default 0
    expect(D(reader(50), env({ PERCENT: '0', BOT_PERCENT: '100' }))).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(D(bot(50), env({ PERCENT: '0', BOT_PERCENT: '100' }))).toMatchObject({ target: 'box', reason: 'bot' });
    // No address: Vercel, still named a bot.
    expect(D(req('/book/x', { ua: GOOGLEBOT }), env({ BOT_PERCENT: '100' }), null)).toMatchObject({ target: 'vercel', reason: 'bot' });
    // Staff wins over the bot check (how the parity check gets a box page for Googlebot's name).
    expect(D(req('/book/x', { ua: GOOGLEBOT, cookie: `${STAFF_COOKIE}=staff-token-123` }), env())).toMatchObject({ target: 'box', reason: 'staff' });
    // The routes a bot never takes to a box, whatever its share.
    for (const p of ['/book/x/read', '/book/x/opengraph-image']) expect(D(bot(0, p), env({ BOT_PERCENT: '100' })).target, p).toBe('vercel');
  });

  it('BOT_PERCENT parses like PERCENT; INCLUDE_BOTS=1 still means bots at the readers\' share', () => {
    expect(botPercentOf(env())).toBe(0);
    for (const v of ['', 'abc', '-5', '0']) expect(botPercentOf(env({ BOT_PERCENT: v })), v).toBe(0);
    expect(botPercentOf(env({ BOT_PERCENT: '10' }))).toBe(10);
    expect(botPercentOf(env({ BOT_PERCENT: '250' }))).toBe(100);
    expect(botPercentOf(env({ PERCENT: '50', INCLUDE_BOTS: '1' }))).toBe(50);
    expect(botPercentOf(env({ PERCENT: '50', BOT_PERCENT: '75', INCLUDE_BOTS: '1' }))).toBe(75);
    expect(D(bot(30), env({ PERCENT: '50', INCLUDE_BOTS: '1' }))).toMatchObject({ target: 'box', reason: 'bot' });
  });

  it('a bot on a box is counted as a bot, with the BOT_PERCENT the Worker runs with', async () => {
    const e = env({ PERCENT: '50', BOT_PERCENT: '10', BOX_BINDINGS: TWO });
    const f = twoBoxes(page(doc('one')), page(doc('two')));
    await H(bot(3), e, f.fn, null, null);
    await H(reader(3), e, f.fn, null, null);
    const pts = e.points as { blobs: string[]; doubles: number[] }[];
    expect(pts.map((p) => [p.blobs[0], p.blobs[1], p.blobs[6], p.doubles[3], p.doubles[4]])).toEqual([
      ['box', 'bot', 'bot', 50, 10],
      ['box', 'bucket', 'bucket', 50, 10],
    ]);
    // A bot every box failed is a fallback whose who is `bot`, so the stop can count it apart.
    const e2 = env({ BOT_PERCENT: '10', BOX_BINDINGS: TWO });
    await H(bot(3), e2, twoBoxes(down, down).fn, null, null);
    expect((e2.points[0] as { blobs: string[] }).blobs.slice(0, 1).concat((e2.points[0] as { blobs: string[] }).blobs[6])).toEqual(['fallback', 'bot']);
  });

  it('bots split evenly over the boxes by BOT_PERCENT, not PERCENT', async () => {
    const e = env({ PERCENT: '100', BOT_PERCENT: '10', BOX_BINDINGS: TWO });
    const first: string[] = [];
    for (let b = 0; b < 10; b++) {
      const f = twoBoxes(page(doc('one')), page(doc('two')));
      await H(bot(b), e, f.fn, null, null);
      first.push(f.to()[0]);
    }
    expect(first.filter((t) => t === 'box1').length).toBe(5);
    expect(first.filter((t) => t === 'box2').length).toBe(5);
  });

  // The proxy answers a crawler's single page with a 301 to the front page, `no-store` (#1109); the
  // shared copy's status TTL would keep it for every reader, and a reader's stored page would undo it.
  it('a bot never takes the shared copy, and never reads or writes the edge cache', async () => {
    const SHARED = 'https://box-edge.sourcelibrary.org';
    const e = env({ PERCENT: '100', BOT_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    expect(sharedNotUsedWhy(bot(0), e, 'bot')).toBe('bot');
    expect(sharedNotUsedWhy(reader(0), e, 'bucket')).toBe('');
    const cache = memCache();
    // A reader's copy of the page is already stored: the bot must not be answered from it.
    await cache.put(new Request(boxCacheKey('https://sourcelibrary.org/book/x/page/p1')), new Response(doc('reader copy'), { headers: { 'cache-control': 'public, max-age=600' } }));
    const crawler301 = page('', { location: '/book/x', 'cache-control': 'private, no-store', 'cdn-cache-control': 'no-store', 'cloudflare-cdn-cache-control': 'no-store' }, 301);
    const f = fakeFetch(crawler301);
    const res = await H(bot(0, '/book/x/page/p1'), e, f.fn, null, cache);
    expect(res.status).toBe(301);
    expect(f.calls.map((c) => c.to)).toEqual(['box']); // the binding, not the shared name, not Vercel
    expect(f.calls.some((c) => c.url.startsWith(SHARED))).toBe(false);
    expect(cache.matches).toEqual([]);
    expect(await (await cache.match(new Request(boxCacheKey('https://sourcelibrary.org/book/x/page/p1'))))!.text()).toBe(doc('reader copy'));
    const p = e.points[0] as { blobs: string[] };
    expect([p.blobs[1], p.blobs[4], p.blobs[6], p.blobs[8]]).toEqual(['bot', 'bypass', 'bot', 'bot']);
  });

  it('a /_box file a crawler asks for is counted as a bot\'s', async () => {
    const e = env({ BOX_BINDINGS: ONE });
    const f = fakeFetch(async () => new Response('css', { status: 200, headers: { 'content-type': 'text/css' } }));
    await H(req('/_box/_next/static/chunks/a.css', { ua: GOOGLEBOT }), e, f.fn, null, null);
    await H(req('/_box/_next/static/chunks/a.css'), e, f.fn, null, null);
    expect((e.points as { blobs: string[] }[]).map((p) => p.blobs[6])).toEqual(['bot', '']);
  });

  describe('the stop counts bots and readers apart', () => {
    type Row = { outcome: string; reason: string; kind: string; box: string; cache: string; errors: string; who?: string; percent?: number; bot_percent?: number; status: number; n: string };
    const row = (o: Partial<Row> & { n: number }): Row => ({
      outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', who: 'bucket', status: 200, percent: 100, bot_percent: 10, ...o, n: String(o.n),
    });
    const fallback = (who: string, n: number) => row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: 'web2:timeout web3:timeout', who, n });

    it('a reader failure is not diluted by a crowd of healthy crawlers', () => {
      const rows = [row({ n: 200 }), row({ who: 'bot', reason: 'bot', n: 20000 }), fallback('bucket', 10)];
      const v = assess(rows);
      expect(v.kinds.page.share).toBeLessThan(0.02); // the total alone would have passed
      expect(v.kinds.page.groups.readers).toMatchObject({ sent: 210, failed: 10, fail: true });
      expect(v.level).toBe('fail');
      expect(v.botsOnly).toBe(false);
      expect(pageFor('ok', 'fail', v, null)!.title).toMatch(/set PERCENT to 0/);
      expect(pageFor('ok', 'fail', v, null)!.body).toMatch(/BOT_PERCENT:0/);
    });

    it('a crawler-only failure pages BOT_PERCENT, not PERCENT', () => {
      const v = assess([row({ n: 2000 }), row({ who: 'bot', reason: 'bot', n: 100 }), fallback('bot', 10)]);
      expect(v.level).toBe('fail');
      expect(v.botsOnly).toBe(true);
      expect(v.botPercent).toBe(10);
      expect(v.summary).toMatch(/readers: pages 0\/2000, assets 0\/0; bots \(BOT_PERCENT 10\): pages 10\/110, assets 0\/0 \(only the bots fail\)/);
      const pg = pageFor('ok', 'fail', v, null)!;
      expect(pg.title).toBe('web-origin: boxes failing crawlers — set BOT_PERCENT to 0');
      expect(pg.body).toMatch(/--var BOT_PERCENT:0/);
      expect(pg.body).not.toMatch(/--var PERCENT:0/);
    });

    it('bot assets are judged apart too; readers-only windows read as before', () => {
      const asset = (who: string, status: number, n: number) => row({ kind: 'asset', reason: 'asset', who, status, n });
      const v = assess([row({ n: 500 }), asset('', 200, 500), asset('bot', 200, 100), asset('bot', 502, 5)]);
      expect(v.kinds.asset.groups.bots).toMatchObject({ sent: 105, failed: 5, fail: true });
      expect(v.botsOnly).toBe(true);
      // No crawler sent to a box: the summary is the one the log has always had.
      expect(assess([row({ n: 500 })]).summary).not.toMatch(/bots/);
    });

    it('crawlers reaching a box do not hide readers going silent', () => {
      const outside = row({ outcome: 'vercel', reason: 'bucket', box: '', cache: '', who: '', percent: 5, n: 1900 });
      const bots = row({ who: 'bot', reason: 'bot', percent: 5, n: 300 });
      expect(assess([outside, bots], { quietExpected: 100, quietRuns: 2 }).level).toBe('silent');
    });

    it('the self-test fires on both new shapes', () => {
      expect(selfTest()).toBe(true);
    });
  });
});
