/**
 * The API slice of the reader-origin Worker (#1539): nine read-only GET routes a box may answer,
 * dark until API_PERCENT is raised. Pins:
 *   - at API_PERCENT 0 (the default, how #1544 shipped, and what the undo sets) every caller, staff
 *     included, gets the very Response Vercel sent, and no box is asked; the value wrangler.toml
 *     carries (the live one, "10" since 2026-12-02) is one the Worker reads;
 *   - above 0, only an anonymous, key-less, non-bot GET to an exact slice path goes to a box;
 *   - a box that fails is covered by Vercel, and an API answer never enters the edge cache;
 *   - wrangler.toml's routes, the Caddyfile's @api block and the stop agree with the Worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAFF_COOKIE,
  API_SLICE_PATHS,
  decideApi,
  handle,
  failOpen,
  isApiSlicePath,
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
const STAFF = 'staff-token-123';

/** One sample request path per slice route (query strings as the site's own callers send them). */
const SLICE = [
  '/api/likes?targetType=book&targetId=abc',
  '/api/presence/count',
  '/api/prompts?type=translation',
  '/api/books/6952dac677f38f6761bc683a',
  '/api/gallery/image/abc123',
  '/api/analytics/stats',
  '/api/access',
  '/api/gallery/stats',
  '/api/gallery/collections',
];

type Point = { blobs: string[]; doubles: number[] };
type TestEnv = Env & { points: Point[]; BOX_WEB2: { fetch: ReturnType<typeof vi.fn> } };

function boxFetch(answer: () => Response = () => json({ from: 'box' })) {
  return vi.fn(async (_input: Request | string | URL) => {
    const r = answer();
    const out = new Response(r.body, r);
    if (!r.headers.has('x-test-raw')) out.headers.set('x-sl-origin', 'box');
    return out;
  });
}
function env(over: Partial<Env> = {}, box = boxFetch()): TestEnv {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  return {
    PERCENT: '100', BOT_PERCENT: '100', BOX_BINDINGS: `BOX_WEB2=${BOX}`, BOX_SECRET: 's3cret', STAFF_TOKEN: STAFF,
    VERCEL_SAMPLE: '1', BOX_WEB2: { fetch: box }, METRICS, points, ...over,
  } as TestEnv;
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function req(path: string, o: { method?: string; cookie?: string; ua?: string; headers?: Record<string, string>; host?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  return new Request(`https://${o.host ?? 'sourcelibrary.org'}${path}`, { method: o.method ?? 'GET', headers, body: o.method === 'POST' ? '{}' : undefined });
}
function memCache(): EdgeCache & { store: Map<string, string>; used: number } {
  const store = new Map<string, string>();
  const c = {
    store,
    used: 0,
    async match(r: Request) { c.used++; const v = store.get(r.url); return v ? new Response(v) : undefined; },
    async put(r: Request, res: Response) { c.used++; store.set(r.url, await res.text()); },
  };
  return c;
}
/** handle() with a fixed bucket, a Vercel that answers one known Response object, and a cache that counts use. */
async function run(r: Request, e: TestEnv, bucket: number | null = 0) {
  const vercelRes = json({ from: 'vercel' });
  const vercel = vi.fn(async () => vercelRes);
  const bucketOf = vi.fn(async () => bucket);
  const cache = memCache();
  const res = await handle(r, e, vercel, { waitUntil: () => {} }, cache, bucketOf, () => 0);
  return { res, vercelRes, vercel, bucketOf, cache };
}

beforeEach(() => resetBreaker());

describe('which API paths are in the slice (#1539)', () => {
  it('exactly the nine routes, and no sub-path of a book', () => {
    for (const p of SLICE) expect(isApiSlicePath(new URL(p, 'https://x').pathname), p).toBe(true);
    for (const p of [
      '/api/books/abc/text', '/api/books/abc/pages', '/api/books', '/api/books/', '/api/likes/mine', '/api/likes/popular',
      '/api/prompts/xyz', '/api/gallery', '/api/gallery/image/abc/hires', '/api/gallery/collections/slug', '/api/image',
      '/api/search', '/api/auth/session', '/api/mcp', '/api/presence', '/api/analytics/track', '/book/abc',
    ]) expect(isApiSlicePath(p), p).toBe(false);
  });

  it('every slice route exists in the app, with a GET handler', () => {
    const files = [...API_SLICE_PATHS.map((p) => `src/app${p}/route.ts`), 'src/app/api/books/[id]/route.ts', 'src/app/api/gallery/image/[id]/route.ts'];
    for (const f of files) expect(readFileSync(join(ROOT, f), 'utf8'), f).toMatch(/export (?:async )?function GET\b|export const GET\b/);
  });
});

describe('API_PERCENT 0 changes nothing a caller gets (#1539)', () => {
  const callers: [string, { cookie?: string; ua?: string; headers?: Record<string, string>; method?: string }][] = [
    ['an anonymous reader', {}],
    ['staff', { cookie: `${STAFF_COOKIE}=${STAFF}` }],
    ['a key holder', { headers: { authorization: 'Bearer sl_live_x' } }],
    ['a bot', { ua: 'Googlebot/2.1' }],
    ['a signed-in reader', { cookie: '__Secure-authjs.session-token=x' }],
  ];
  for (const value of [undefined, '0', '', 'off', 'nonsense', '-5']) {
    it(`API_PERCENT=${JSON.stringify(value)}: every caller on every slice path gets the very Vercel Response`, async () => {
      for (const path of [...SLICE, '/api/books/abc/text', '/api/search?q=x']) {
        for (const [who, o] of callers) {
          const box = boxFetch();
          const e = env(value === undefined ? {} : { API_PERCENT: value }, box);
          const { res, vercelRes, vercel, bucketOf, cache } = await run(req(path, o), e);
          expect(res, `${path} ${who}`).toBe(vercelRes); // the same object: no header added, no body touched
          expect(vercel).toHaveBeenCalledTimes(1);
          expect(box).not.toHaveBeenCalled();
          expect(bucketOf).not.toHaveBeenCalled();
          expect(cache.used).toBe(0);
          expect(e.points.every((p) => p.blobs[0] === 'vercel' && p.blobs[2] === 'api')).toBe(true);
        }
      }
    });
  }

  it('a POST to a slice route is forwarded with its body, at any API_PERCENT', async () => {
    for (const value of ['0', '100']) {
      const box = boxFetch();
      const e = env({ API_PERCENT: value }, box);
      let body = '';
      const vercel = vi.fn(async (r: Request | string | URL) => { body = await (r as Request).text(); return json({}); });
      const r = new Request('https://sourcelibrary.org/api/likes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
      await failOpen(r, e, vercel, { waitUntil: () => {} }, () => handle(r, e, vercel, null, null, async () => 0, () => 0));
      expect(body).toBe('{"a":1}');
      expect(box).not.toHaveBeenCalled();
    }
  });

  it('wrangler.toml carries a readable API_PERCENT, and with its live [vars] at API_PERCENT 0 nobody reaches a box', async () => {
    const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
    const shipped = readToml(text).tables.vars as Record<string, string>;
    // `staff` or a whole number 0–100: anything else reads as 0 and would send nobody while the file says otherwise.
    expect(shipped.API_PERCENT).toMatch(/^(?:staff|\d{1,2}|100)$/);
    const vars = { ...shipped, API_PERCENT: '0' };
    // The live page shares are 100: the API slice must not borrow them.
    expect(vars.PERCENT).toBe('100');
    for (const path of SLICE) {
      for (const cookie of [undefined, `${STAFF_COOKIE}=${STAFF}`]) {
        const box = boxFetch();
        const e = { ...env({}, box), ...vars, STAFF_TOKEN: STAFF } as TestEnv;
        const { res, vercelRes } = await run(req(path, { cookie }), e, 0);
        expect(res).toBe(vercelRes);
        expect(box).not.toHaveBeenCalled();
      }
    }
  });
});

describe('who goes to a box once API_PERCENT is raised (#1539)', () => {
  const e = env({ API_PERCENT: '10' });
  const D = (r: Request, bucket: number | null = 5) => decideApi(r, e, bucket);

  it('an anonymous browser GET under the share, on every slice path', () => {
    for (const p of SLICE) expect(D(req(p)), p).toMatchObject({ target: 'box', reason: 'bucket' });
  });
  it('the bucket decides, and no address stays on Vercel', () => {
    expect(D(req('/api/likes'), 9).target).toBe('box');
    expect(D(req('/api/likes'), 10)).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(D(req('/api/likes'), null)).toMatchObject({ target: 'vercel', reason: 'no_address' });
  });
  it('a key, a session, a bot, a POST, another host and any other path stay on Vercel', () => {
    expect(D(req('/api/books/abc', { headers: { authorization: 'Bearer sl_live_x' } })).reason).toBe('key');
    expect(D(req('/api/books/abc', { headers: { authorization: 'anything' } })).reason).toBe('key');
    expect(D(req('/api/likes', { cookie: '__Secure-authjs.session-token=x' })).reason).toBe('session');
    expect(D(req('/api/likes', { cookie: 'next-auth.session-token.0=x' })).reason).toBe('session');
    // BOT_PERCENT is 100 here: the API slice still sends no bot.
    expect(D(req('/api/likes', { ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)' })).reason).toBe('bot');
    expect(D(req('/api/likes', { ua: 'python-requests/2.31' })).reason).toBe('bot');
    expect(D(req('/api/likes', { method: 'POST' })).reason).toBe('method');
    expect(D(req('/api/likes', { host: 'bph.sourcelibrary.org' })).reason).toBe('host');
    expect(D(req('/api/books/abc/text')).reason).toBe('path');
    expect(D(req('/api/search?q=x')).reason).toBe('path');
  });
  it('staff go to a box at `staff`, and nobody else does', () => {
    const s = env({ API_PERCENT: 'staff' });
    expect(decideApi(req('/api/likes', { cookie: `${STAFF_COOKIE}=${STAFF}` }), s, 99)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decideApi(req('/api/likes'), s, 0)).toMatchObject({ target: 'vercel', reason: 'api_staff_only' });
    expect(decideApi(req('/api/likes', { cookie: `${STAFF_COOKIE}=wrong` }), s, 0).target).toBe('vercel');
    // A staff key holder still keeps the key on Vercel.
    expect(decideApi(req('/api/books/a', { cookie: `${STAFF_COOKIE}=${STAFF}`, headers: { authorization: 'Bearer k' } }), s, 0).reason).toBe('key');
  });
  it('no box configured, or no secret: Vercel', () => {
    expect(decideApi(req('/api/likes'), env({ API_PERCENT: '100', BOX_SECRET: '' }), 0).reason).toBe('unconfigured');
    expect(decideApi(req('/api/likes'), env({ API_PERCENT: '100', BOX_BINDINGS: '' }), 0).reason).toBe('unconfigured');
  });
});

describe('a box answering an API call (#1539)', () => {
  it('answers with X-SL-Origin box, the box got the secret and the caller, and the edge cache is never used', async () => {
    const box = boxFetch(() => json({ count: 7 }));
    const e = env({ API_PERCENT: '100' }, box);
    const { res, vercel, cache } = await run(req('/api/presence/count'), e, 3);
    expect(await res.json()).toEqual({ count: 7 });
    expect(res.headers.get('x-sl-origin')).toBe('box');
    expect(res.headers.get('x-sl-edge-cache')).toBe('BYPASS');
    expect(vercel).not.toHaveBeenCalled();
    expect(cache.used).toBe(0);
    const sent = box.mock.calls[0][0] as Request;
    expect(sent.url).toBe(`${BOX}/api/presence/count`);
    expect(sent.headers.get('x-sl-origin-secret')).toBe('s3cret');
    expect(sent.headers.get('x-sl-client-ip')).toBe('198.51.100.7');
    expect(e.points.map((p) => p.blobs.slice(0, 4))).toEqual([['box', 'bucket', 'api', 'web2']]);
  });

  it('keeps the query string', async () => {
    const box = boxFetch();
    await run(req('/api/likes?targetType=book&targetId=abc'), env({ API_PERCENT: '100' }, box), 0);
    expect((box.mock.calls[0][0] as Request).url).toBe(`${BOX}/api/likes?targetType=book&targetId=abc`);
  });

  it('a box 5xx, a timeout-shaped throw or an answer that did not pass Caddy: Vercel answers, counted as a fallback', async () => {
    const answers: (() => Response)[] = [
      () => json({ error: 'x' }, 500),
      () => { throw new Error('network'); },
      () => new Response('', { status: 404, headers: { 'x-test-raw': '1' } }), // Caddy's own 404: no @api block yet
    ];
    for (const a of answers) {
      resetBreaker();
      const e = env({ API_PERCENT: '100' }, boxFetch(a));
      const { res, vercel } = await run(req('/api/access'), e, 0);
      expect(await res.json()).toEqual({ from: 'vercel' });
      expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
      expect(vercel).toHaveBeenCalledTimes(1);
      expect(e.points.map((p) => [p.blobs[0], p.blobs[2]])).toEqual([['fallback', 'api']]);
    }
  });

  it('a box 404 is checked with Vercel (replica lag), as for a page', async () => {
    const e = env({ API_PERCENT: '100' }, boxFetch(() => json({ error: 'Book not found' }, 404)));
    const { res, vercel } = await run(req('/api/books/new-import'), e, 0);
    expect(vercel).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ from: 'vercel' });
    expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual([['vercel', 'box_404', 'api']]);
  });

  it('a box 4xx other than 404 is the route\'s own answer, passed on', async () => {
    const e = env({ API_PERCENT: '100' }, boxFetch(() => json({ error: 'targetId required' }, 400)));
    const { res, vercel } = await run(req('/api/likes'), e, 0);
    expect(res.status).toBe(400);
    expect(vercel).not.toHaveBeenCalled();
  });

  it('an exception is answered by Vercel and counted as kind api', async () => {
    const e = env({ API_PERCENT: '100' });
    const vercelRes = json({ from: 'vercel' });
    const res = await failOpen(req('/api/likes'), e, async () => vercelRes, null, async () => { throw new Error('boom'); });
    expect(res).toBe(vercelRes);
    expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual([['error', 'exception', 'api']]);
  });

  it('a page request is not touched by API_PERCENT', async () => {
    const box = boxFetch(() => new Response('<!DOCTYPE html><html><body>p</body></html>', { headers: { 'content-type': 'text/html' } }));
    const e = env({ PERCENT: '0', BOT_PERCENT: '0', API_PERCENT: '100' }, box);
    const { res } = await run(req('/book/abc'), e, 0);
    expect(box).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ from: 'vercel' });
  });
});

describe('config agrees with the Worker (#1539)', () => {
  const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
  const raw = (readToml(text).root.routes as { array: string }).array;
  const patterns = [...raw.matchAll(/pattern\s*=\s*"([^"]+)",\s*zone_name\s*=\s*"sourcelibrary\.org"/g)].map((m) => m[1]);

  it('wrangler.toml routes every slice path to the Worker on the apex, and the deploy check passes', () => {
    expect(checkConfig(text)).toEqual([]);
    // Each ends in `*`: Cloudflare matches a route against the URL with its query string, and a pattern
    // cannot hold one, so the bare path would never fire on `/api/likes?book_id=…` (#1551).
    for (const p of API_SLICE_PATHS) expect(patterns, p).toContain(`sourcelibrary.org${p}*`);
    expect(patterns).toContain('sourcelibrary.org/api/books/*');
    expect(patterns).toContain('sourcelibrary.org/api/gallery/image/*');
    // No wider API route than the slice needs, but one: the app box's `/api/*` (#1987), which at APP_PERCENT 0
    // passes every call the slice does not take to Vercel untouched (tests/unit/web-origin-app.test.ts).
    // Never an auth or MCP route of the slice's own. The image slice's one route (#1561) has its own test.
    const api = patterns.filter((p) => p.startsWith('sourcelibrary.org/api') && p !== 'sourcelibrary.org/api/image*' && p !== 'sourcelibrary.org/api/*');
    expect(api.length).toBe(API_SLICE_PATHS.length + 2);
    expect(api.some((p) => /\/api\/\*$|\/api\/auth|\/api\/mcp/.test(p))).toBe(false);
    for (const p of API_SLICE_PATHS) expect(isApiSlicePath(p) && !p.startsWith('/api/auth') && !p.startsWith('/api/mcp')).toBe(true);
  });

  const caddy = readFileSync(join(ROOT, 'infrastructure/web-box/Caddyfile'), 'utf8');
  /** The non-comment lines of the `handle @name { … }` block. */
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

  it("Caddy's @api matcher lets every slice path through to Next", () => {
    const line = caddy.split('\n').find((l) => /^\s*@api path /.test(l))!;
    const paths = line.trim().split(/\s+/).slice(2);
    expect(paths).toEqual(expect.arrayContaining([...API_SLICE_PATHS, '/api/books/*', '/api/gallery/image/*']));
    expect(paths.length).toBe(API_SLICE_PATHS.length + 2);
  });

  it("Caddy's @api proxy block is the reader block, line for line (client identity, pinned Host, secret dropped)", () => {
    expect(block('api')).toEqual(block('reader'));
    expect(block('api')).toContain('header_up -X-SL-Origin-Secret');
    expect(block('api')).toContain('header_up Host sourcelibrary.org');
  });
});

describe('the stop judges API calls on their own (#1539)', () => {
  const page = { outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', who: 'bucket', status: 200, percent: 100, n: 1000 };
  const api = { ...page, kind: 'api', cache: 'bypass' };

  it('API fallbacks page "set API_PERCENT to 0", not the pages', () => {
    const v = assess([page, { ...api, n: 100 }, { outcome: 'fallback', reason: 'timeout', kind: 'api', box: '', cache: '', errors: 'web2:timeout', who: 'bucket', status: 200, n: 20 }]);
    expect(v.level).toBe('fail');
    expect(v.apiOnly).toBe(true);
    expect(v.kinds.page.fail).toBe(false);
    expect(Object.keys(v.boxes)).toEqual(['web2']);
    expect(v.boxes.web2.failed).toBe(0); // API rows stay out of the per-box lines
    expect(pageFor('ok', 'fail', v, null)?.title).toMatch(/API_PERCENT to 0/);
  });

  it('an API 4xx from a box is not a box failure; a 404 Vercel then served is', () => {
    expect(failedRow({ ...api, status: 400 })).toBe(false);
    expect(failedRow({ ...api, status: 429 })).toBe(false);
    expect(failedRow({ outcome: 'vercel', reason: 'box_404', kind: 'api', status: 200 })).toBe(true);
    expect(failedRow({ ...page, status: 400 })).toBe(true);
  });

  it('Vercel-path API points count nowhere, and never feed the silent check', () => {
    const v = assess([page, { outcome: 'vercel', reason: 'bucket', kind: 'api', box: '', cache: '', errors: '', who: '', status: 200, percent: 5, n: 100000 }]);
    expect(v.level).toBe('ok');
    expect(v.kinds.api.sent).toBe(0);
    const quiet = assess([{ outcome: 'vercel', reason: 'bucket', kind: 'api', box: '', cache: '', errors: '', who: '', status: 200, percent: 5, n: 100000 }], { quietRuns: 5 });
    expect(quiet.quietExpected).toBe(0);
  });

  it('pages failing still page as pages when the API is healthy', () => {
    const v = assess([page, api, { outcome: 'fallback', reason: 'timeout', kind: 'page', box: '', cache: '', errors: 'web2:timeout', who: 'bucket', status: 200, n: 50 }]);
    expect(v.level).toBe('fail');
    expect(v.apiOnly).toBe(false);
  });
});
