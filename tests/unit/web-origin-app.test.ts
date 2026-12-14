/**
 * The app box route of the reader-origin Worker (#1987): sign-in, signed-in readers, admin, keyed and write API
 * calls and MCP to a separate app box, behind APP_PERCENT. Pins:
 *   - at APP_PERCENT 0 (what wrangler.toml ships, and the undo) every app request, staff included, gets the very
 *     Response Vercel sent, and no app box is asked, whatever the method, body, key or cookie;
 *   - /_app/* goes to the app box once it is configured, at any APP_PERCENT; until then it is passed on untouched;
 *   - above 0: who goes (staff, bucket), and the fallback rules: a read falls back on any failure, a write is
 *     replayed on Vercel only when the box was certainly not reached, else a 502 and no second write;
 *   - the request the box gets carries APP_SECRET, never BOX_SECRET, and the body;
 *   - wrangler.toml and check-config agree.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STAFF_COOKIE,
  appMode,
  decideApp,
  failOpen,
  handle,
  isAppRequest,
  resetBreaker,
  type AnalyticsEngine,
  type Env,
} from '../../workers/web-origin/src/index';
import { checkConfig, readToml } from '../../workers/web-origin/check-config.mjs';
import { failedRow } from '../../scripts/audit/web-origin-fallbacks.mjs';

const ROOT = join(__dirname, '../..');
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const STAFF = 'staff-token-123';
const SESSION = '__Secure-authjs.session-token=abc';

type Point = { blobs: string[]; doubles: number[] };
type Fn = ReturnType<typeof vi.fn>;
type TestEnv = Env & { points: Point[]; BOX_WEB2: { fetch: Fn }; APP_APP1: { fetch: Fn } };

function appFetch(answer: () => Response = () => new Response('from app', { status: 200 })) {
  return vi.fn(async (_input: Request | string | URL, _init?: RequestInit) => {
    const r = answer();
    const out = new Response(r.body, r);
    if (!r.headers.has('x-test-raw')) out.headers.set('x-sl-origin', 'app');
    return out;
  });
}
function env(over: Partial<Env> = {}, app = appFetch()): TestEnv {
  const points: Point[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as Point) };
  const box = vi.fn(async () => {
    const r = new Response('from reader box');
    r.headers.set('x-sl-origin', 'box');
    return r;
  });
  return {
    PERCENT: '100', BOT_PERCENT: '100', API_PERCENT: '100', IMAGE_PERCENT: '100', FAMILY_PERCENT: 'all=100',
    BOX_BINDINGS: 'BOX_WEB2=https://box1.sourcelibrary.org', BOX_SECRET: 'box-s3cret', STAFF_TOKEN: STAFF, VERCEL_SAMPLE: '1',
    APP_BINDINGS: 'APP_APP1=https://app1.sourcelibrary.org', APP_SECRET: 'app-s3cret',
    BOX_WEB2: { fetch: box }, APP_APP1: { fetch: app }, METRICS, points, ...over,
  } as TestEnv;
}
function req(path: string, o: { method?: string; cookie?: string; ua?: string; headers?: Record<string, string>; host?: string; body?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': o.ua ?? CHROME, 'cf-connecting-ip': '198.51.100.7', ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  const method = o.method ?? 'GET';
  const body = o.body ?? (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : '{"a":1}');
  if (body !== undefined && !headers['content-length']) headers['content-length'] = String(new TextEncoder().encode(body).length);
  return new Request(`https://${o.host ?? 'sourcelibrary.org'}${path}`, { method, headers, body });
}
/** Vercel's answer: a fresh object each call, so identity proves it was passed on untouched. */
function vercel() {
  const seen: Request[] = [];
  const answers: Response[] = [];
  const fn = vi.fn(async (input: Request | string | URL) => {
    seen.push(input as Request);
    const r = new Response('from vercel', { status: 200, headers: { 'x-from': 'vercel' } });
    answers.push(r);
    return r;
  });
  return { fn, seen, answers };
}
const bucket = (b: number | null) => async () => b;
const at = (n: number) => async () => n;

/** Every kind of app request, each with the reason it is one. */
const APP_REQUESTS: [string, Parameters<typeof req>][] = [
  ['sign-in API', ['/api/auth/session']],
  ['sign-in callback', ['/api/auth/callback/google?code=x']],
  ['sign-in POST', ['/api/auth/signin/email', { method: 'POST' }]],
  ['login page', ['/login']],
  ['auth page', ['/auth/verify-request']],
  ['oauth', ['/oauth/authorize?client_id=x']],
  ['welcome', ['/welcome']],
  ['admin', ['/admin/books']],
  ['platform', ['/platform/admin/system-map']],
  ['account', ['/account']],
  ['favorites', ['/favorites']],
  ['reading history', ['/reading-history']],
  ['upload', ['/upload']],
  ['MCP', ['/api/mcp', { method: 'POST' }]],
  ['keyed API GET', ['/api/books/abc/text', { headers: { authorization: 'Bearer k' } }]],
  ['write API', ['/api/feedback', { method: 'POST' }]],
  ['write API PUT', ['/api/books/abc', { method: 'PUT' }]],
  ['write API DELETE', ['/api/likes', { method: 'DELETE', body: '' }]],
  ['server action', ['/book/abc', { method: 'POST', headers: { 'next-action': 'abc123' } }]],
  ['signed-in reader on a book', ['/book/abc', { cookie: SESSION }]],
  ['signed-in reader on a family page', ['/collections/alchemy', { cookie: SESSION }]],
  ['signed-in reader on a slice API', ['/api/likes?targetId=x', { cookie: 'authjs.session-token.0=abc' }]],
];

beforeEach(() => resetBreaker());

describe('isAppRequest', () => {
  for (const [name, args] of APP_REQUESTS) it(`${name} is an app request`, () => expect(isAppRequest(req(...args))).toBe(true));
  for (const p of ['/book/abc', '/api/books/abc', '/api/image?url=x', '/collections/alchemy', '/', '/administrator-notes', '/api/authors']) {
    it(`${p} anonymous GET is not`, () => expect(isAppRequest(req(p))).toBe(false));
  }
  it('an OPTIONS preflight on a reader API is not; a bot with a key is', () => {
    expect(isAppRequest(req('/api/likes', { method: 'OPTIONS' }))).toBe(false);
    expect(isAppRequest(req('/api/books/x/text', { ua: 'python-requests/2.31', headers: { authorization: 'Bearer k' } }))).toBe(true);
  });
});

describe('APP_PERCENT 0 (as shipped): identical to today', () => {
  for (const value of [undefined, '', '0', 'off', 'nonsense', '-5']) {
    it(`APP_PERCENT ${JSON.stringify(value)} is off`, () => expect(appMode(env({ APP_PERCENT: value }))).toBe('off'));
  }
  for (const [name, args] of APP_REQUESTS) {
    for (const who of ['reader', 'staff']) {
      it(`${name}, ${who}: the very Response Vercel sent; the app box never asked`, async () => {
        const e = env({ APP_PERCENT: '0' });
        const v = vercel();
        const [path, o = {}] = args;
        const cookie = [o.cookie, who === 'staff' ? `${STAFF_COOKIE}=${STAFF}` : ''].filter(Boolean).join('; ');
        const r = req(path, { ...o, cookie: cookie || undefined });
        const res = await handle(r, e, v.fn, null, null, bucket(3), () => 0.5);
        expect(e.APP_APP1.fetch).not.toHaveBeenCalled();
        // The same request to a Worker with no APP_* setting at all (main before #1987): the same origin answers.
        const before = env({ APP_PERCENT: undefined, APP_BINDINGS: undefined, APP_SECRET: undefined });
        const vb = vercel();
        const r2 = req(path, { ...o, cookie: cookie || undefined });
        await handle(r2, before, vb.fn, null, null, bucket(3), () => 0.5);
        expect(v.fn.mock.calls.length).toBe(vb.fn.mock.calls.length);
        expect(e.BOX_WEB2.fetch.mock.calls.length).toBe(before.BOX_WEB2.fetch.mock.calls.length);
        expect(e.points.map((p) => p.blobs.slice(0, 3))).toEqual(before.points.map((p) => p.blobs.slice(0, 3)));
        // A Vercel answer is the very object it sent, for the very request.
        if (v.answers.length) expect(res).toBe(v.answers[0]);
        if (v.seen.length) expect(v.seen[0]).toBe(r);
      });
    }
  }
  it('with no app box configured either, the same', async () => {
    const e = env({ APP_PERCENT: '0', APP_BINDINGS: '', APP_SECRET: undefined });
    const v = vercel();
    const r = req('/api/auth/session');
    expect(await handle(r, e, v.fn, null, null, bucket(3))).toBe(v.answers[0]);
  });
  it('a write goes to Vercel with its body intact', async () => {
    const e = env({ APP_PERCENT: '0' });
    const v = vercel();
    await handle(req('/api/feedback', { method: 'POST', body: '{"msg":"hi"}' }), e, v.fn, null, null, bucket(3));
    expect(await v.seen[0].text()).toBe('{"msg":"hi"}');
  });
});

describe('/_app/*', () => {
  it('goes to the app box at APP_PERCENT 0, with the app secret, never the reader secret', async () => {
    const e = env({ APP_PERCENT: '0' });
    const v = vercel();
    const res = await handle(req('/_app/healthz?t=1', { headers: { 'x-sl-operator-pass': 'p' } }), e, v.fn, null, null, bucket(3));
    expect(res.headers.get('x-sl-origin')).toBe('app');
    expect(v.fn).not.toHaveBeenCalled();
    const sent = e.APP_APP1.fetch.mock.calls[0][0] as Request;
    expect(sent.url).toBe('https://app1.sourcelibrary.org/_app/healthz?t=1');
    expect(sent.headers.get('x-sl-origin-secret')).toBe('app-s3cret');
    expect(sent.headers.get('x-sl-operator-pass')).toBeNull();
    expect(e.points.at(-1)!.blobs.slice(0, 4)).toEqual(['box', 'asset', 'app', 'app1']);
  });
  it('no app box configured: passed on untouched (Vercel 404, as before the route)', async () => {
    const e = env({ APP_BINDINGS: '' });
    const v = vercel();
    const r = req('/_app/healthz');
    expect(await handle(r, e, v.fn, null, null, bucket(3))).toBe(v.answers[0]);
  });
  it('a box that fails is a 502 app-failed, counted; another host is a 404', async () => {
    const e = env({}, vi.fn(async () => { throw new Error('ProxyError: destination_unavailable'); }));
    const res = await handle(req('/_app/healthz'), e, vercel().fn, null, null, bucket(3));
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-origin')).toBe('app-failed');
    expect(e.points.at(-1)!.blobs.slice(0, 3)).toEqual(['fallback', 'proxy_destination_unavailable', 'app']);
    expect((await handle(req('/_app/healthz', { host: 'bph.sourcelibrary.org' }), env(), vercel().fn, null, null, bucket(3))).status).toBe(404);
  });
  it('an answer without the app header (not past the secret) is refused', async () => {
    const e = env({}, appFetch(() => new Response('forbidden', { status: 403, headers: { 'x-test-raw': '1' } })));
    expect((await handle(req('/_app/healthz'), e, vercel().fn, null, null, bucket(3))).status).toBe(502);
  });
});

describe('decideApp', () => {
  const staff = { cookie: `${STAFF_COOKIE}=${STAFF}` };
  it('staff only at "staff"; readers stay on Vercel', () => {
    const e = env({ APP_PERCENT: 'staff' });
    expect(decideApp(req('/admin', staff), e, 50)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decideApp(req('/admin'), e, 0)).toMatchObject({ target: 'vercel', reason: 'app_staff_only' });
    expect(decideApp(req('/admin', { cookie: `${STAFF_COOKIE}=wrong` }), e, 0).target).toBe('vercel');
  });
  it('a share by bucket; no address stays on Vercel; no bot rule', () => {
    const e = env({ APP_PERCENT: '10' });
    expect(decideApp(req('/api/mcp', { method: 'POST', ua: 'python-requests/2.31' }), e, 9).target).toBe('box');
    expect(decideApp(req('/api/mcp', { method: 'POST' }), e, 10)).toMatchObject({ target: 'vercel', reason: 'bucket' });
    expect(decideApp(req('/api/mcp', { method: 'POST' }), e, null)).toMatchObject({ target: 'vercel', reason: 'no_address' });
  });
  it('unconfigured (no binding, no secret, a binding missing on env) and partner hosts stay on Vercel', () => {
    expect(decideApp(req('/admin', staff), env({ APP_PERCENT: '100', APP_SECRET: '' }), 0).reason).toBe('unconfigured');
    expect(decideApp(req('/admin', staff), env({ APP_PERCENT: '100', APP_BINDINGS: '' }), 0).reason).toBe('unconfigured');
    expect(decideApp(req('/admin', staff), env({ APP_PERCENT: '100', APP_BINDINGS: 'APP_APP9=https://x.sourcelibrary.org' }), 0).reason).toBe('unconfigured');
    expect(decideApp(req('/api/auth/session', { ...staff, host: 'bph.sourcelibrary.org' }), env({ APP_PERCENT: '100' }), 0).reason).toBe('host');
  });
  it('a reader box binding in APP_BINDINGS is still never sent the reader secret', async () => {
    const e = env({ APP_PERCENT: '100' });
    await handle(req('/admin'), e, vercel().fn, null, null, bucket(0));
    expect((e.APP_APP1.fetch.mock.calls[0][0] as Request).headers.get('x-sl-origin-secret')).toBe('app-s3cret');
    expect(e.BOX_WEB2.fetch).not.toHaveBeenCalled();
  });
});

describe('APP_PERCENT above 0: the app box answers, Vercel covers', () => {
  it('sends method, path, query, body, client address; passes the answer as it came, Set-Cookie included', async () => {
    const e = env({ APP_PERCENT: '100' }, appFetch(() => new Response(null, {
      status: 302, headers: { location: '/welcome', 'set-cookie': '__Secure-authjs.session-token=x; Domain=.sourcelibrary.org' },
    })));
    const v = vercel();
    const res = await handle(req('/api/auth/callback/email?token=t', { method: 'POST', body: 'a=1' }), e, v.fn, null, null, bucket(0));
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toMatch(/Domain=\.sourcelibrary\.org/);
    expect(res.headers.get('x-sl-origin')).toBe('app');
    expect(v.fn).not.toHaveBeenCalled();
    const sent = e.APP_APP1.fetch.mock.calls[0][0] as Request;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe('https://app1.sourcelibrary.org/api/auth/callback/email?token=t');
    expect(await sent.text()).toBe('a=1');
    expect(sent.headers.get('x-sl-client-ip')).toBe('198.51.100.7');
    expect(sent.redirect).toBe('manual');
    expect(e.points.at(-1)!.blobs.slice(0, 4)).toEqual(['box', 'bucket', 'app', 'app1']);
  });
  it("the app's 4xx is its answer, and the stop does not count it as a failure", async () => {
    const e = env({ APP_PERCENT: '100' }, appFetch(() => new Response('no', { status: 401 })));
    const res = await handle(req('/api/books/x/text', { headers: { authorization: 'Bearer bad' } }), e, vercel().fn, null, null, bucket(0));
    expect(res.status).toBe(401);
    const [outcome, reason, kind] = e.points.at(-1)!.blobs;
    expect(failedRow({ outcome, reason, kind, status: 401 })).toBe(false);
  });
  for (const [name, thrown] of [
    ['tunnel down', 'ProxyError: destination_unavailable'],
    ['nothing listening', 'ProxyError: connection_refused'],
    ['a connection that broke', 'network lost'],
  ] as const) {
    it(`a read, ${name}: Vercel answers, counted as a failure`, async () => {
      const e = env({ APP_PERCENT: '100' }, vi.fn(async () => { throw new Error(thrown); }));
      const v = vercel();
      const r = req('/admin/books');
      const res = await handle(r, e, v.fn, null, null, bucket(0));
      expect(res.headers.get('x-from')).toBe('vercel');
      expect(res.headers.get('x-sl-origin')).toBe('vercel-fallback');
      const [outcome, reason, kind] = e.points.at(-1)!.blobs;
      expect(outcome).toBe('fallback');
      expect(failedRow({ outcome, reason, kind, status: 200 })).toBe(true);
    });
  }
  it('a read the app answers 5xx, or without its header, falls back to Vercel', async () => {
    for (const answer of [() => new Response('x', { status: 503 }), () => new Response('x', { status: 200, headers: { 'x-test-raw': '1' } })]) {
      const e = env({ APP_PERCENT: '100' }, appFetch(answer));
      const res = await handle(req('/account'), e, vercel().fn, null, null, bucket(0));
      expect(res.headers.get('x-from')).toBe('vercel');
    }
  });
  it('a write is replayed on Vercel, body intact, only when the box was never reached', async () => {
    for (const thrown of ['ProxyError: destination_unavailable', 'ProxyError: connection_refused']) {
      const e = env({ APP_PERCENT: '100' }, vi.fn(async () => { throw new Error(thrown); }));
      const v = vercel();
      const res = await handle(req('/api/feedback', { method: 'POST', body: '{"m":1}' }), e, v.fn, null, null, bucket(0));
      expect(res.headers.get('x-from')).toBe('vercel');
      expect(v.seen[0].method).toBe('POST');
      expect(await v.seen[0].text()).toBe('{"m":1}');
    }
    // Caddy's 403 for a wrong secret: never reached Next.
    const e = env({ APP_PERCENT: '100' }, appFetch(() => new Response('', { status: 403, headers: { 'x-test-raw': '1' } })));
    const v = vercel();
    await handle(req('/api/feedback', { method: 'POST' }), e, v.fn, null, null, bucket(0));
    expect(v.fn).toHaveBeenCalledTimes(1);
  });
  it('a write that may have reached the app is never sent twice: 502 app-failed', async () => {
    const cases: [string, ReturnType<typeof vi.fn>][] = [
      ['broken connection', vi.fn(async () => { throw new Error('network lost'); })],
      ['unproven 502 (Caddy after Next took it)', appFetch(() => new Response('', { status: 502, headers: { 'x-test-raw': '1' } }))],
    ];
    for (const [name, app] of cases) {
      const e = env({ APP_PERCENT: '100' }, app);
      const v = vercel();
      const res = await handle(req('/api/feedback', { method: 'POST' }), e, v.fn, null, null, bucket(0));
      expect(v.fn, name).not.toHaveBeenCalled();
      expect(res.status, name).toBe(502);
      expect(res.headers.get('x-sl-origin'), name).toBe('app-failed');
      expect(e.points.at(-1)!.blobs[5], name).toMatch(/no_replay$/);
    }
    // The app's own 500 on a write is its answer, passed on.
    const e = env({ APP_PERCENT: '100' }, appFetch(() => new Response('boom', { status: 500 })));
    const res = await handle(req('/api/feedback', { method: 'POST' }), e, vercel().fn, null, null, bucket(0));
    expect(res.status).toBe(500);
    expect(res.headers.get('x-sl-origin')).toBe('app');
  });
  it('a timed-out write is not replayed; a timed-out read is', async () => {
    const slow = vi.fn((_r: Request, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const e = env({ APP_PERCENT: '100', APP_TIMEOUT_MS: '20' }, slow);
    const v = vercel();
    expect((await handle(req('/api/feedback', { method: 'POST' }), e, v.fn, null, null, bucket(0))).status).toBe(502);
    expect(v.fn).not.toHaveBeenCalled();
    expect((await handle(req('/admin'), e, v.fn, null, null, bucket(0))).headers.get('x-from')).toBe('vercel');
  });
  it('a body with no Content-Length, or over the cap, stays on Vercel and is never read', async () => {
    const e = env({ APP_PERCENT: '100', APP_MAX_BODY_BYTES: '4' });
    const v = vercel();
    const big = req('/api/feedback', { method: 'POST', body: '0123456789' });
    expect(await handle(big, e, v.fn, null, null, bucket(0))).toBe(v.answers[0]);
    expect(v.seen[0]).toBe(big);
    const stream = new Request('https://sourcelibrary.org/api/feedback', {
      method: 'POST', headers: { 'user-agent': CHROME, 'cf-connecting-ip': '198.51.100.7' },
      body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('x')); c.close(); } }),
      duplex: 'half',
    } as RequestInit);
    expect(await handle(stream, e, v.fn, null, null, bucket(0))).toBe(v.answers[1]);
    expect(e.APP_APP1.fetch).not.toHaveBeenCalled();
  });
  it('after three failures the breaker sends even a write straight to Vercel (the box is not tried)', async () => {
    const app = vi.fn(async () => { throw new Error('ProxyError: connection_refused'); });
    const e = env({ APP_PERCENT: '100' }, app);
    for (let i = 0; i < 3; i++) await handle(req('/admin'), e, vercel().fn, null, null, bucket(0));
    const v = vercel();
    const res = await handle(req('/api/feedback', { method: 'POST' }), e, v.fn, null, null, bucket(0));
    expect(app).toHaveBeenCalledTimes(3);
    expect(res.headers.get('x-from')).toBe('vercel');
    expect(e.points.at(-1)!.blobs[1]).toBe('breaker_open');
  });
  it('a reader kept on Vercel by bucket takes the path it takes today', async () => {
    const e = env({ APP_PERCENT: '10' });
    const v = vercel();
    const r = req('/book/abc', { cookie: SESSION });
    expect(await handle(r, e, v.fn, null, null, at(50))).toBe(v.answers[0]);
    expect(e.APP_APP1.fetch).not.toHaveBeenCalled();
    expect(e.BOX_WEB2.fetch).not.toHaveBeenCalled();
  });
  it('an exception anywhere is answered by Vercel with the body (failOpen), counted as kind app for /_app', async () => {
    const e = env({ APP_PERCENT: '100' });
    const v = vercel();
    const r = req('/api/feedback', { method: 'POST', body: '{"m":2}' });
    await failOpen(r, e, v.fn, null, async () => { await r.arrayBuffer(); throw new Error('bug'); });
    expect(await v.seen[0].text()).toBe('{"m":2}');
    await failOpen(req('/_app/healthz'), e, v.fn, null, async () => { throw new Error('bug'); });
    expect(e.points.at(-1)!.blobs.slice(0, 3)).toEqual(['error', 'exception', 'app']);
  });
});

describe('wrangler.toml and check-config', () => {
  const text = readFileSync(join(ROOT, 'workers/web-origin/wrangler.toml'), 'utf8');
  const vars = readToml(text).tables.vars as Record<string, string>;
  const routes = String((readToml(text).root.routes as { array: string }).array)
    .split('\n').map((l) => /pattern = "sourcelibrary\.org([^"]*)"/.exec(l)?.[1]).filter(Boolean) as string[];
  const routeRe = (p: string) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

  // The file as it was before the app box was connected: no APP_APP1 service, no APP_BINDINGS.
  const bare = text
    .replace(/\[\[vpc_services\]\]\nbinding = "APP_APP1"\n[^\[]*/, '')
    .replace(/^APP_BINDINGS = ".*"$/m, 'APP_BINDINGS = ""');

  it('ships dark: APP_PERCENT "0", the app box connected (#1987), and the file passes the deploy check', () => {
    expect(vars.APP_PERCENT).toBe('0');
    expect(vars.APP_BINDINGS).toBe('APP_APP1=https://app1.sourcelibrary.org');
    expect(checkConfig(text)).toEqual([]);
  });
  it('every app path the Worker knows has a route (query strings included)', () => {
    for (const p of ['/api/auth/session?x=1', '/api/mcp', '/api/feedback', '/_app/healthz', '/admin', '/admin/books?q=1', '/platform/x',
      '/account', '/login?next=/', '/auth/verify-request', '/oauth/authorize?x', '/welcome', '/favorites', '/reading-history', '/upload']) {
      expect(routes.some((r) => routeRe(r).test(p)), p).toBe(true);
    }
  });
  it('refuses a bad APP_PERCENT, an on dial with no app box, an app box with no service, a reader box as app box', () => {
    const svc = '[[vpc_services]]\nbinding = "APP_APP1"\nservice_id = "01a20f52-f9f7-7bd3-a44c-0e068e6ce1b0"\nremote = true\n\n[[analytics_engine_datasets]]';
    const set = (t: string, k: string, v: string) => t.replace(new RegExp(`^${k} = ".*"$`, 'm'), `${k} = "${v}"`);
    expect(checkConfig(set(bare, 'APP_PERCENT', 'on')).join(' ')).toMatch(/APP_PERCENT is "on"/);
    expect(checkConfig(set(bare, 'APP_PERCENT', '101')).join(' ')).toMatch(/APP_PERCENT/);
    expect(checkConfig(set(bare, 'APP_PERCENT', 'staff')).join(' ')).toMatch(/names no app box/);
    expect(checkConfig(set(bare, 'APP_BINDINGS', 'APP_APP1=https://app1.sourcelibrary.org')).join(' ')).toMatch(/APP_APP1 has no \[\[vpc_services\]\]/);
    const withSvc = set(bare.replace('[[analytics_engine_datasets]]', svc), 'APP_BINDINGS', 'APP_APP1=https://app1.sourcelibrary.org');
    expect(checkConfig(withSvc)).toEqual([]);
    expect(checkConfig(set(withSvc, 'APP_PERCENT', 'staff'))).toEqual([]);
    expect(checkConfig(bare.replace('[[analytics_engine_datasets]]', svc)).join(' ')).toMatch(/APP_APP1 is in no BOX_BINDINGS or APP_BINDINGS/);
    expect(checkConfig(set(bare, 'APP_BINDINGS', 'BOX_WEB2=https://box1.sourcelibrary.org')).join(' ')).toMatch(/both BOX_BINDINGS and APP_BINDINGS/);
  });
});
