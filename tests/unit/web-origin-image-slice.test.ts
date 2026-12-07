/**
 * The image slice of the reader-origin Worker (#1561): `/api/image` calls whose source is our own image host, dark
 * until IMAGE_PERCENT is raised. Pins:
 *   - at IMAGE_PERCENT 0 (how it was built, and what the undo sets) every caller, staff included, gets the very
 *     Response Vercel sent, and no box, bucket, cache or shared copy is touched; wrangler.toml ships 0 and leaves
 *     the live shares as they are;
 *   - above 0, only an anonymous, key-less, unsigned, non-bot GET whose `url` is https on images.sourcelibrary.org
 *     goes to a box; every other provider stays on Vercel;
 *   - a box image is passed on byte for byte (never read as text), through the shared copy unless it is wider
 *     than reading size, and a box that fails is covered by Vercel;
 *   - wrangler.toml's route (ending in `*`, #1551), Caddy's @image block and the stop agree with the Worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAFF_COOKIE,
  IMAGE_PATH,
  IMAGE_READING_MAX_PX,
  IMAGE_SOURCE_HOST,
  DEFAULT_IMAGE_EDGE_TTL_S,
  decideImage,
  imageEdgeTtl,
  breakerOpen,
  SHARED_LABEL,
  SHARED_IMAGE_KEY,
  imageBreakerKey,
  handle,
  failOpen,
  resetBreaker,
  type AnalyticsEngine,
  type EdgeCache,
  type Env,
} from '../../workers/web-origin/src/index';
import { readToml, checkConfig } from '../../workers/web-origin/check-config.mjs';
import { assess, failedRow, pageFor } from '../../scripts/audit/web-origin-fallbacks.mjs';

const ROOT = join(__dirname, '../..');
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const BOX = 'https://box1.sourcelibrary.org';
const SHARED = 'https://box-edge.sourcelibrary.org';
const STAFF = 'staff-token-123';
const OWN = 'https://images.sourcelibrary.org/archived/674057212677591a7c897d60/2.jpg';
/** An `/api/image` path; `extra` may carry its own `w=` (the route reads the first `w`, so the default is left out then). */
const img = (source: string, extra = '') =>
  `/api/image?url=${encodeURIComponent(source)}${/(^|&)w=/.test(extra) ? '' : '&w=400'}${extra}`;

/** Bytes that are not valid UTF-8: a body read as text and written back would change them. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x80, 0x81, 0xfe, 0xff, 0xd9]);
function jpeg(status = 200, headers: Record<string, string> = {}) {
  return new Response(JPEG.slice(), { status, headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=604800, immutable', ...headers } });
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Point = { blobs: string[]; doubles: number[] };
type TestEnv = Env & { points: Point[]; BOX_WEB2: { fetch: ReturnType<typeof vi.fn> } };

function boxFetch(answer: () => Response | Promise<Response> = () => jpeg()) {
  return vi.fn(async (_input: Request | string | URL, _init?: RequestInit) => {
    const r = await answer();
    const out = new Response(r.body, r);
    if (!r.headers.has('x-test-raw')) out.headers.set('x-sl-origin', 'box');
    return out;
  });
}
function env(over: Partial<Env> = {}, box = boxFetch()): TestEnv {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  return {
    PERCENT: '100', BOT_PERCENT: '100', API_PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: STAFF,
    VERCEL_SAMPLE: '1', BOX_WEB2: { fetch: box }, METRICS, points, ...over,
  } as TestEnv;
}
function req(path: string, o: { method?: string; cookie?: string; ua?: string; headers?: Record<string, string>; host?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', 'sec-fetch-dest': 'image', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  return new Request(`https://${o.host ?? 'sourcelibrary.org'}${path}`, { method: o.method ?? 'GET', headers });
}
function memCache(): EdgeCache & { used: number } {
  const c = { used: 0, async match() { c.used++; return undefined; }, async put() { c.used++; } };
  return c;
}
/**
 * handle() with a fixed bucket and a fetch that is Vercel for the apex and the shared copy for box-edge
 * (`shared` answers it; by default the shared path is off in env, so it is never called).
 */
async function run(r: Request, e: TestEnv, bucket: number | null = 0, shared?: (r: Request, init?: RequestInit) => Response | Promise<Response>) {
  const vercelRes = jpeg(200, { 'x-vercel-cache': 'MISS' });
  const calls: { url: string; init?: RequestInit; cookie: string | null; secret: string | null }[] = [];
  const fetchImpl = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const h = input instanceof Request ? input.headers : null;
    calls.push({ url, init, cookie: h?.get('cookie') ?? null, secret: h?.get('x-sl-origin-secret') ?? null });
    if (url.startsWith(SHARED)) {
      if (!shared) throw new Error('shared copy not expected');
      return shared(input as Request, init);
    }
    return vercelRes;
  });
  const bucketOf = vi.fn(async () => bucket);
  const cache = memCache();
  const res = await handle(r, e, fetchImpl, { waitUntil: () => {} }, cache, bucketOf, () => 0);
  return { res, vercelRes, fetchImpl, calls, bucketOf, cache };
}
const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

beforeEach(() => resetBreaker());

describe('IMAGE_PERCENT 0 changes nothing a caller gets (#1561)', () => {
  const callers: [string, { cookie?: string; ua?: string; headers?: Record<string, string> }][] = [
    ['an anonymous reader', {}],
    ['staff', { cookie: `${STAFF_COOKIE}=${STAFF}` }],
    ['a key holder', { headers: { authorization: 'Bearer sl_live_x' } }],
    ['a bot', { ua: 'Googlebot/2.1' }],
    ['a script', { ua: 'python-requests/2.31', headers: { 'sec-fetch-dest': '' } }],
    ['a signed-in reader', { cookie: '__Secure-authjs.session-token=x' }],
  ];
  const paths = [img(OWN), img(OWN, '&w=2000'), img('https://archive.org/download/x/page.jpg'), img(OWN, '&itk=abc'), '/api/image', '/api/imagex'];
  for (const value of [undefined, '0', '', 'off', 'nonsense', '-5']) {
    it(`IMAGE_PERCENT=${JSON.stringify(value)}: every caller gets the very Vercel Response, with the shared copy on`, async () => {
      for (const path of paths) {
        for (const [who, o] of callers) {
          const box = boxFetch();
          const e = env({ BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED, ...(value === undefined ? {} : { IMAGE_PERCENT: value }) }, box);
          const { res, vercelRes, fetchImpl, bucketOf, cache } = await run(req(path, o), e);
          expect(res, `${path} ${who}`).toBe(vercelRes); // the same object: no header added, no body touched
          expect(fetchImpl).toHaveBeenCalledTimes(1);
          expect((fetchImpl.mock.calls[0][0] as Request).url).toBe(`https://sourcelibrary.org${path}`);
          expect(box).not.toHaveBeenCalled();
          // `/api/imagex` is caught by the route's `*` and handled as any other API path (API_PERCENT asks a bucket).
          if (path.startsWith(`${IMAGE_PATH}?`) || path === IMAGE_PATH) expect(bucketOf).not.toHaveBeenCalled();
          expect(cache.used).toBe(0);
          expect(e.points.every((p) => p.blobs[0] === 'vercel')).toBe(true);
        }
      }
    });
  }

  it('wrangler.toml ships a well-formed IMAGE_PERCENT, and with its [vars] at the undo value "0" nobody reaches a box', async () => {
    // The shipped value records what is live (10 since 2026-12-02, #1561), so it is checked for form, not pinned:
    // a typo would otherwise read as 0 and take images off the boxes at the next plain deploy without a word.
    const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
    const vars = readToml(text).tables.vars as Record<string, string>;
    expect(vars.IMAGE_PERCENT).toMatch(/^(?:staff|\d{1,2}|100)$/);
    for (const cookie of [undefined, `${STAFF_COOKIE}=${STAFF}`]) {
      const box = boxFetch();
      const e = { ...env({}, box), ...vars, IMAGE_PERCENT: '0', STAFF_TOKEN: STAFF } as TestEnv;
      const { res, vercelRes } = await run(req(img(OWN), { cookie }), e, 0);
      expect(res).toBe(vercelRes);
      expect(box).not.toHaveBeenCalled();
    }
  });
});

describe('who goes to a box once IMAGE_PERCENT is raised (#1561)', () => {
  const e = env({ IMAGE_PERCENT: '10' });
  const D = (r: Request, bucket: number | null = 5) => decideImage(r, e, bucket);

  it('an anonymous browser GET under the share, for our own image host', () => {
    expect(D(req(img(OWN)))).toMatchObject({ target: 'box', reason: 'bucket' });
    expect(D(req(img(OWN, '&w=2000')))).toMatchObject({ target: 'box', reason: 'bucket' });
    expect(D(req(img(OWN, '&cx=0&cw=500&q=80')))).toMatchObject({ target: 'box', reason: 'bucket' });
    // A script that is not a known bot: the box budgets it per address in api_usage, as Vercel does.
    expect(D(req(img(OWN), { headers: { 'sec-fetch-dest': '' } }))).toMatchObject({ target: 'box' });
  });
  it('the bucket decides, and no address stays on Vercel', () => {
    expect(D(req(img(OWN)), 9).target).toBe('box');
    expect(D(req(img(OWN)), 10)).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(D(req(img(OWN)), null)).toMatchObject({ target: 'vercel', reason: 'no_address' });
  });
  it('any source but https on images.sourcelibrary.org exactly stays on Vercel', () => {
    for (const src of [
      'https://archive.org/download/x/page.jpg', 'https://ia800.us.archive.org/x.jpg', 'https://pub-1.r2.dev/x.jpg',
      'http://images.sourcelibrary.org/x.jpg', 'https://images.sourcelibrary.org:8443/x.jpg', 'https://u:p@images.sourcelibrary.org/x.jpg',
      'https://images.sourcelibrary.org.evil.example/x.jpg', 'https://ximages.sourcelibrary.org/x.jpg', 'https://10.0.0.5/x.jpg',
      '/images/local.png', 'not a url', '',
    ]) expect(D(req(img(src))), src).toMatchObject({ target: 'vercel', reason: 'source' });
    expect(D(req('/api/image?w=400'))).toMatchObject({ target: 'vercel', reason: 'source' });
  });
  it('a key, a session, a signed internal call, clean, a bot, a HEAD or POST, another host and another path stay on Vercel', () => {
    expect(D(req(img(OWN), { headers: { authorization: 'Bearer sl_live_x' } })).reason).toBe('key');
    expect(D(req(img(OWN), { cookie: '__Secure-authjs.session-token=x' })).reason).toBe('session');
    expect(D(req(img(OWN, '&itk=abc'))).reason).toBe('signed');
    expect(D(req(img(OWN, '&clean=1'))).reason).toBe('clean');
    expect(D(req(img(OWN), { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' })).reason).toBe('bot');
    expect(D(req(img(OWN), { ua: 'facebookexternalhit/1.1' })).reason).toBe('bot');
    expect(D(req(img(OWN), { method: 'HEAD' })).reason).toBe('method');
    expect(D(req(img(OWN), { method: 'POST' })).reason).toBe('method');
    expect(D(req(img(OWN), { host: 'bph.sourcelibrary.org' })).reason).toBe('host');
    expect(D(req(`/api/crop-image?url=${encodeURIComponent(OWN)}`)).reason).toBe('path');
  });
  it('staff go to a box at `staff`, and nobody else does; a staff key holder or other source still stays', () => {
    const s = env({ IMAGE_PERCENT: 'staff' });
    const staff = `${STAFF_COOKIE}=${STAFF}`;
    expect(decideImage(req(img(OWN), { cookie: staff }), s, 99)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decideImage(req(img(OWN)), s, 0)).toMatchObject({ target: 'vercel', reason: 'image_staff_only' });
    expect(decideImage(req(img(OWN), { cookie: `${STAFF_COOKIE}=wrong` }), s, 0).target).toBe('vercel');
    expect(decideImage(req(img(OWN), { cookie: staff, headers: { authorization: 'Bearer k' } }), s, 0).reason).toBe('key');
    expect(decideImage(req(img('https://archive.org/x.jpg'), { cookie: staff }), s, 0).reason).toBe('source');
  });
  it('API_PERCENT does not send images, and IMAGE_PERCENT does not send the API slice', async () => {
    const box = boxFetch();
    await run(req(img(OWN)), env({ API_PERCENT: '100', IMAGE_PERCENT: '0' }, box), 0);
    expect(box).not.toHaveBeenCalled();
    const box2 = boxFetch(() => json({ n: 1 }));
    await run(req('/api/presence/count'), env({ API_PERCENT: '0', IMAGE_PERCENT: '100' }, box2), 0);
    expect(box2).not.toHaveBeenCalled();
  });
  it('no box configured, or no secret: Vercel', () => {
    expect(decideImage(req(img(OWN)), env({ IMAGE_PERCENT: '100', BOX_SECRET: '' }), 0).reason).toBe('unconfigured');
    expect(decideImage(req(img(OWN)), env({ IMAGE_PERCENT: '100', BOX_BINDINGS: '' }), 0).reason).toBe('unconfigured');
  });
  it("the Worker's reading size is the route's", () => {
    const gate = readFileSync(join(ROOT, 'src/lib/image-gate.ts'), 'utf8');
    expect(Number(/export const READING_MAX_PX = (\d+);/.exec(gate)?.[1])).toBe(IMAGE_READING_MAX_PX);
    expect(IMAGE_SOURCE_HOST).toBe('images.sourcelibrary.org');
    expect(readFileSync(join(ROOT, 'src/lib/image-proxy-hosts.ts'), 'utf8')).toContain(`'${IMAGE_SOURCE_HOST}'`);
  });
});

describe('a box answering an image call (#1561)', () => {
  it('over the binding (shared copy off): the bytes are passed on unchanged, with the secret and the caller sent', async () => {
    const box = boxFetch();
    const e = env({ IMAGE_PERCENT: '100' }, box);
    const { res, fetchImpl } = await run(req(img(OWN)), e, 3);
    expect(await bytes(res)).toEqual(JPEG);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
    expect(fetchImpl).not.toHaveBeenCalled();
    const sent = box.mock.calls[0][0] as Request;
    expect(sent.url).toBe(`${BOX}${img(OWN)}`);
    expect(sent.headers.get('x-sl-origin-secret')).toBe('s3cret');
    expect(sent.headers.get('x-sl-client-ip')).toBe('198.51.100.7');
    expect(e.points.map((p) => p.blobs.slice(0, 4))).toEqual([['box', 'bucket', 'image', 'web2']]);
    expect(e.points[0].blobs[8]).toBe('shared_off');
  });

  it('through the shared copy: box-edge, no cookie, kept a day for a 200 and never for an error; a hit is counted as one', async () => {
    const box = boxFetch();
    const e = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }, box);
    for (const status of ['MISS', 'HIT']) {
      e.points.length = 0;
      const { res, calls } = await run(req(img(OWN), { cookie: 'theme=dark' }), e, 0, () => {
        const r = jpeg(200, { 'x-sl-origin': 'box', 'cf-cache-status': status });
        return r;
      });
      expect(await bytes(res)).toEqual(JPEG);
      expect(res.headers.get('x-sl-edge-copy')).toBe('shared');
      expect(res.headers.get('x-sl-edge-cache')).toBe(status);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(`${SHARED}${img(OWN)}`);
      const cf = (calls[0].init as { cf: { cacheEverything: boolean; cacheTtlByStatus: Record<string, number> } }).cf;
      expect(cf.cacheEverything).toBe(true);
      expect(cf.cacheTtlByStatus['200']).toBe(DEFAULT_IMAGE_EDGE_TTL_S);
      expect(cf.cacheTtlByStatus['309-599']).toBe(-1);
      // The copy serves every reader: no reader's cookie travels, and the box's secret does.
      expect(calls[0].cookie).toBeNull();
      expect(calls[0].secret).toBe('s3cret');
      expect(box).not.toHaveBeenCalled();
      expect(e.points.map((p) => [p.blobs[0], p.blobs[2], p.blobs[3], p.blobs[4]])).toEqual([['box', 'image', 'shared', status === 'HIT' ? 'hit' : 'miss']]);
    }
    expect(imageEdgeTtl(env({ IMAGE_EDGE_TTL_S: '3600' }))).toBe(3600);
    expect(imageEdgeTtl(env({ IMAGE_EDGE_TTL_S: 'x' }))).toBe(DEFAULT_IMAGE_EDGE_TTL_S);
  });

  it('a width above reading size skips the shared copy and goes over the binding', async () => {
    const box = boxFetch(() => jpeg(200, { 'cache-control': 'private, no-store' }));
    const e = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }, box);
    const { res, calls } = await run(req(img(OWN, '&w=2400')), e, 0);
    expect(calls).toHaveLength(0);
    expect(box).toHaveBeenCalledTimes(1);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(e.points[0].blobs[8]).toBe('wide');
  });

  it('the shared copy failing falls to the binding; the binding failing falls to Vercel', async () => {
    const box = boxFetch();
    const e = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }, box);
    const { res } = await run(req(img(OWN)), e, 0, () => new Response('', { status: 502 }));
    expect(await bytes(res)).toEqual(JPEG);
    expect(box).toHaveBeenCalledTimes(1);
    expect(e.points.map((p) => [p.blobs[0], p.blobs[1], p.blobs[3], p.blobs[5]])).toEqual([['box', 'failover', 'web2', 'shared:status_502']]);

    resetBreaker();
    const dead = boxFetch(() => { throw new Error('network'); });
    const e2 = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED }, dead);
    const r2 = await run(req(img(OWN)), e2, 0, () => new Response('', { status: 502 }));
    expect(r2.res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(e2.points.map((p) => [p.blobs[0], p.blobs[2]])).toEqual([['fallback', 'image']]);
  });

  it('a box 5xx, a throw, or an answer that did not pass Caddy: Vercel answers, counted as a fallback', async () => {
    const answers: (() => Response)[] = [
      () => json({ error: 'Image processing failed' }, 500),
      () => json({ error: 'Failed to fetch image' }, 502),
      () => { throw new Error('network'); },
      () => new Response('', { status: 404, headers: { 'x-test-raw': '1' } }), // Caddy's own 404: no @image block yet
    ];
    for (const a of answers) {
      resetBreaker();
      const e = env({ IMAGE_PERCENT: '100' }, boxFetch(a));
      const { res, fetchImpl } = await run(req(img(OWN)), e, 0);
      expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
      expect(await bytes(res)).toEqual(JPEG);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(e.points.map((p) => [p.blobs[0], p.blobs[2]])).toEqual([['fallback', 'image']]);
    }
  });

  it('a box 404 is checked with Vercel; a 400, 413 or 429 is the route\'s own answer, passed on', async () => {
    const e = env({ IMAGE_PERCENT: '100' }, boxFetch(() => json({ error: 'not found' }, 404)));
    const { fetchImpl } = await run(req(img(OWN)), e, 0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual([['vercel', 'box_404', 'image']]);
    for (const status of [400, 413, 429]) {
      resetBreaker();
      const e2 = env({ IMAGE_PERCENT: '100' }, boxFetch(() => json({ error: 'x' }, status)));
      const r = await run(req(img(OWN)), e2, 0);
      expect(r.res.status).toBe(status);
      expect(r.fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('a box gets IMAGE_BOX_TIMEOUT_MS for its headers, not the page first-try time', async () => {
    const slow = boxFetch(() => new Promise<Response>((ok) => setTimeout(() => ok(jpeg()), 120)));
    const e = env({ IMAGE_PERCENT: '100', FIRST_BOX_TIMEOUT_MS: '40', BOX_TIMEOUT_MS: '40' }, slow);
    const { res, fetchImpl } = await run(req(img(OWN)), e, 0);
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(fetchImpl).not.toHaveBeenCalled();

    resetBreaker();
    const e2 = env({ IMAGE_PERCENT: '100', IMAGE_BOX_TIMEOUT_MS: '40' }, boxFetch(() => new Promise<Response>((ok) => setTimeout(() => ok(jpeg()), 120))));
    const r2 = await run(req(img(OWN)), e2, 0);
    expect(r2.res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(e2.points[0].blobs.slice(0, 3)).toEqual(['fallback', 'timeout', 'image']);
  });

  it('missing scans (the route\'s 502) mark a box failing for nothing', async () => {
    const e = env({ IMAGE_PERCENT: '100' }, boxFetch(() => json({ error: 'Failed to fetch image' }, 502)));
    for (let i = 0; i < 5; i++) await run(req(img(OWN)), e, 0);
    expect(breakerOpen('BOX_WEB2')).toBe(false);
    expect(breakerOpen(imageBreakerKey('BOX_WEB2'))).toBe(false);
  });

  it('a box failing images closes it for images only; its page readers keep it', async () => {
    const dead = env({ IMAGE_PERCENT: '100' }, boxFetch(() => { throw new Error('network'); }));
    for (let i = 0; i < 3; i++) await run(req(img(OWN)), dead, 0);
    expect(breakerOpen(imageBreakerKey('BOX_WEB2'))).toBe(true);
    expect(breakerOpen('BOX_WEB2')).toBe(false);
  });

  it('an image that succeeds does not clear the failures a box\'s pages have run up', async () => {
    const box = boxFetch(() => jpeg());
    box.mockImplementation(async (input: Request | string | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes(IMAGE_PATH)) throw new Error('network');
      const out = jpeg();
      out.headers.set('x-sl-origin', 'box');
      return out;
    });
    const e = env({ IMAGE_PERCENT: '100' }, box);
    const page = () => req('/book/abc', { headers: { 'sec-fetch-dest': 'document' } });
    await run(page(), e, 0);
    await run(page(), e, 0);
    await run(req(img(OWN)), e, 0);
    expect(breakerOpen('BOX_WEB2')).toBe(false);
    await run(page(), e, 0);
    expect(breakerOpen('BOX_WEB2')).toBe(true);
  });

  it('a shared-path timeout goes to Vercel: a slow image is not resized on a second box', async () => {
    const box = boxFetch();
    const e = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED, IMAGE_BOX_TIMEOUT_MS: '40' }, box);
    const { res } = await run(req(img(OWN)), e, 0, () => new Promise<Response>((ok) => setTimeout(() => ok(jpeg(200, { 'x-sl-origin': 'box' })), 150)));
    expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
    expect(box).not.toHaveBeenCalled();
    expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual([['fallback', 'timeout', 'image']]);
  });

  it('a failing image path through the shared name opens its own breaker, never the pages\' one', async () => {
    const e = env({ IMAGE_PERCENT: '100', BOX_SHARED: '1', BOX_SHARED_ORIGIN: SHARED });
    // A box whose Caddy has no @image block yet: its own 404, without X-SL-Origin.
    for (let i = 0; i < 3; i++) await run(req(img(OWN)), e, 0, () => new Response('', { status: 404 }));
    expect(breakerOpen(SHARED_IMAGE_KEY)).toBe(true);
    expect(breakerOpen(SHARED_LABEL)).toBe(false);
  });

  it('an exception is answered by Vercel and counted as kind image', async () => {
    const e = env({ IMAGE_PERCENT: '100' });
    const vercelRes = jpeg();
    const res = await failOpen(req(img(OWN)), e, async () => vercelRes, null, async () => { throw new Error('boom'); });
    expect(res).toBe(vercelRes);
    expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual([['error', 'exception', 'image']]);
  });
});

describe('config agrees with the Worker (#1561)', () => {
  const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
  const raw = (readToml(text).root.routes as { array: string }).array;
  const patterns = [...raw.matchAll(/pattern\s*=\s*"([^"]+)",\s*zone_name\s*=\s*"sourcelibrary\.org"/g)].map((m) => m[1]);

  it('wrangler.toml routes /api/image to the Worker with a trailing `*`, so `?url=…` reaches it (#1551)', () => {
    expect(checkConfig(text)).toEqual([]);
    expect(patterns).toContain(`sourcelibrary.org${IMAGE_PATH}*`);
    expect(patterns).not.toContain(`sourcelibrary.org${IMAGE_PATH}`);
    // Cloudflare matches a route against the URL with its query string: the pattern must reach every real call.
    const reaches = (p: string, url: string) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(url);
    expect(reaches(`sourcelibrary.org${IMAGE_PATH}*`, `sourcelibrary.org${img(OWN)}`)).toBe(true);
    expect(reaches(`sourcelibrary.org${IMAGE_PATH}`, `sourcelibrary.org${img(OWN)}`)).toBe(false);
    // No other image route: /api/crop-image and /api/iiif stay off the Worker.
    expect(patterns.some((p) => /crop-image|iiif|_next\/image/.test(p))).toBe(false);
  });

  const caddy = readFileSync(join(ROOT, 'infrastructure/web-box/Caddyfile'), 'utf8');
  const block = (name: string) => {
    const lines = caddy.split('\n');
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

  it("Caddy's @image matcher is exactly /api/image, and its proxy block is the reader block, line for line", () => {
    const line = caddy.split('\n').find((l) => /^\s*@image path /.test(l))!;
    expect(line.trim().split(/\s+/).slice(2)).toEqual([IMAGE_PATH]);
    expect(block('image')).toEqual(block('reader'));
    expect(block('image')).toContain('header_up -X-SL-Origin-Secret');
    expect(block('image')).toContain('header_down X-SL-Origin box');
  });
});

describe('the stop judges image calls on their own (#1561)', () => {
  const page = { outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', who: 'bucket', status: 200, percent: 100, n: 1000 };
  const image = { ...page, kind: 'image', cache: 'bypass' };

  it('image fallbacks page "set IMAGE_PERCENT to 0", not the pages or the API slice', () => {
    const v = assess([page, { ...image, n: 100 }, { outcome: 'fallback', reason: 'timeout', kind: 'image', box: '', cache: '', errors: 'web2:timeout', who: 'bucket', status: 200, n: 20 }]);
    expect(v.level).toBe('fail');
    expect(v.imageOnly).toBe(true);
    expect(v.apiOnly).toBe(false);
    expect(v.kinds.page.fail).toBe(false);
    expect(v.boxes.web2.failed).toBe(0); // image rows stay out of the per-box lines
    expect(v.summary).toMatch(/images: 20 of 120 box misses failed/);
    expect(pageFor('ok', 'fail', v, null)?.title).toMatch(/IMAGE_PERCENT to 0/);
  });

  it('an image 4xx from a box is not a box failure; a 404 Vercel then served is; a shared-copy hit is left out', () => {
    for (const status of [400, 413, 429]) expect(failedRow({ ...image, status })).toBe(false);
    expect(failedRow({ outcome: 'vercel', reason: 'box_404', kind: 'image', status: 200 })).toBe(true);
    const v = assess([page, { ...image, box: 'shared', cache: 'hit', n: 5000 }, { ...image, n: 10 }]);
    expect(v.kinds.image).toMatchObject({ hits: 5000, sent: 10, failed: 0 });
  });

  it('a box 5xx that Vercel answered 5xx too is the source, not the box; one Vercel then served is a failure', () => {
    const fb = { outcome: 'fallback', kind: 'image', box: '', cache: '', errors: 'web2:status_502', who: 'bucket' };
    expect(failedRow({ ...fb, reason: 'status_502', status: 502 })).toBe(false);
    expect(failedRow({ ...fb, reason: 'status_502', status: 200 })).toBe(true);
    expect(failedRow({ ...fb, reason: 'timeout', status: 504 })).toBe(true);
    // Pages keep their rule.
    expect(failedRow({ ...fb, kind: 'page', reason: 'status_502', status: 502 })).toBe(true);
  });

  it('Vercel-path image points count nowhere, and never feed the silent check', () => {
    const vp = { outcome: 'vercel', reason: 'bucket', kind: 'image', box: '', cache: '', errors: '', who: '', status: 200, percent: 5, n: 100000 };
    expect(assess([page, vp]).kinds.image.sent).toBe(0);
    expect(assess([vp], { quietRuns: 5 }).quietExpected).toBe(0);
  });

  it('the API and image slices failing together page both dials, never PERCENT', () => {
    const fb = (kind: string) => ({ outcome: 'fallback', reason: 'timeout', kind, box: '', cache: '', errors: 'web2:timeout', who: 'bucket', status: 200, n: 20 });
    const v = assess([page, { ...image, n: 100 }, { ...image, kind: 'api', n: 100 }, fb('image'), fb('api')]);
    expect(v.slicesOnly).toBe(true);
    expect(pageFor('ok', 'fail', v, null)?.title).toMatch(/API_PERCENT and IMAGE_PERCENT to 0/);
  });

  it('pages failing still page as pages when images are healthy', () => {
    const v = assess([page, image, { outcome: 'fallback', reason: 'timeout', kind: 'page', box: '', cache: '', errors: 'web2:timeout', who: 'bucket', status: 200, n: 50 }]);
    expect(v.level).toBe('fail');
    expect(v.imageOnly).toBe(false);
  });
});
