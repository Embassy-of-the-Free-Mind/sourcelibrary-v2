/**
 * The master read path Worker (v2#5989, #1637, #1664): every request it lets through goes to R2's own
 * domain unchanged and comes back as R2 answered it; the Storage Box relay is asked only on R2's 404, with the
 * relay key; and a relay failure is a 502 and never a 404. (Until #1613 the cold store was IDrive e2, cancelled.)
 *
 * The test table at the end serves R2's domain's RECORDED answers (tests/fixtures/archived-fallback/,
 * measured 2026-12-03) and requires the Worker's answer to equal each one, status and headers.
 */
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CACHE_CONTROL,
  FENCE_MESSAGE,
  MASTER_KEY_HEADER,
  fenceVerdict,
  fencedPrefixes,
  ipAllowed,
  parseIp,
  masterPrefixOf,
  COLD_KEY_HEADER,
  coldCacheUrl,
  coldMissUrl,
  coldUrl,
  handle,
  keyFor,
  type CacheLike,
  type Deps,
  type Env,
} from '../../workers/archived-fallback/src/index';

const HOST = 'https://images.sourcelibrary.org';
const COLD = 'https://relay.example.test/master';
const bytes = (s: string) => new TextEncoder().encode(s);

/** What R2's own domain answers for an object it holds (headers as recorded on 2026-12-03). */
function r2Hit(body: string, req: Request): Response {
  return new Response(req.method === 'HEAD' ? null : bytes(body), {
    status: 200,
    headers: {
      'content-type': 'image/jpeg', 'content-length': String(body.length), etag: '"r2etag"',
      'last-modified': 'Sat, 10 Oct 2026 16:36:15 GMT', 'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=604800', 'cf-cache-status': 'HIT',
    },
  });
}
/** R2's domain for a key it does not hold (as recorded: an HTML 404 that the zone caches for a week). */
const r2Miss = () => new Response(bytes('<html>404</html>'), {
  status: 404, headers: { 'content-type': 'text/html', 'cache-control': 'max-age=604800', 'cf-cache-status': 'MISS' },
});

function setup(opts: {
  /** Objects R2 holds, by key: R2's domain answers 200 for them and 404 for anything else. */
  r2?: Record<string, string>;
  /** Or answer as R2's domain any way the test likes. */
  origin?: (r: Request) => Response | Promise<Response>;
  cold?: (r: { url: string; method: string; headers: Headers; signal?: AbortSignal | null }) => Response | Promise<Response>;
  env?: Partial<Env>;
} = {}) {
  const store = new Map<string, Response>();
  const cache: CacheLike = {
    match: async (r) => store.get(r.url)?.clone(),
    put: async (r, res) => void store.set(r.url, res),
  };
  const calls: { url: string; method: string; headers: Headers }[] = [];
  const originRequests: Request[] = [];
  const fetchFn = vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const call = { url, method: init?.method ?? (input instanceof Request ? input.method : 'GET'), headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)), signal: init?.signal };
    calls.push(call);
    if (url.startsWith(COLD)) return opts.cold ? opts.cold(call) : new Response('absent', { status: 404 });
    // Anything else is R2's own domain (the zone's origin): the Worker passes the reader's Request itself.
    expect(input).toBeInstanceOf(Request);
    const req = input as Request;
    originRequests.push(req);
    if (opts.origin) return opts.origin(req);
    const key = decodeURIComponent(new URL(req.url).pathname.slice(1));
    return opts.r2 && key in opts.r2 ? r2Hit(opts.r2[key], req) : r2Miss();
  });
  const env: Env = {
    COLD_FALLBACK: '1', COLD_URL: COLD, COLD_KEY: 'RELAYKEY',
    ...opts.env,
  };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
  const deps: Deps = { fetch: fetchFn, cache };
  const run = async (path: string, init: RequestInit = {}) => {
    const res = await handle(new Request(`${HOST}${path}`, init), env, ctx, deps);
    await Promise.all(pending);
    return res;
  };
  return { run, calls, store, originRequests, coldCalls: () => calls.filter((c) => c.url.startsWith(COLD)) };
}

describe('keyFor', () => {
  it('answers only object keys under archived/', () => {
    expect(keyFor(new URL(`${HOST}/archived/abc/12.jpg`))).toBe('archived/abc/12.jpg');
    expect(keyFor(new URL(`${HOST}/archived/a%20b/1.jpg`))).toBe('archived/a b/1.jpg');
    expect(keyFor(new URL(`${HOST}/pages/abc/0012.jpg`))).toBeNull();
    expect(keyFor(new URL(`${HOST}/archive/abc/0012.jp2`))).toBe('archive/abc/0012.jp2'); // BPH JP2 masters (#1637)
    expect(keyFor(new URL(`${HOST}/books/k1/pages/0001.jpg`))).toBe('books/k1/pages/0001.jpg');
    expect(keyFor(new URL(`${HOST}/pages/abc/0012-full.jpg`))).toBe('pages/abc/0012-full.jpg');
    expect(keyFor(new URL(`${HOST}/pages/abc/0012-thumb.jpg`))).toBeNull();
    expect(keyFor(new URL(`${HOST}/gallery/abc/x-full.jpg`))).toBeNull();
    expect(masterPrefixOf("archived/a/../b.jpg")).toBeNull(); // URL() collapses .. before us; the guard is for raw keys
    expect(keyFor(new URL(`${HOST}/archived/`))).toBeNull();
    expect(keyFor(new URL(`${HOST}/archived/abc/`))).toBeNull();
    expect(keyFor(new URL(`${HOST}/archived/%E0%A4%A`))).toBeNull(); // malformed escape
  });
});

describe('R2 first: the reader\'s request goes to R2\'s own domain unchanged (#1664)', () => {
  it('serves an R2 object as R2 answered it and never asks the relay', async () => {
    const t = setup({ r2: { 'archived/b1/4.jpg': 'JPEGBYTES' } });
    const res = await t.run('/archived/b1/4.jpg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('JPEGBYTES');
    expect(res.headers.get('x-sl-store')).toBe('r2');
    expect(res.headers.get('cache-control')).toBe('public, max-age=604800');
    expect(res.headers.get('cf-cache-status')).toBe('HIT'); // finding 1: the edge cache still answers
    expect(t.coldCalls()).toHaveLength(0);
  });

  it('passes the request on as it came: method, URL with its query, range and conditional headers', async () => {
    const t = setup({ r2: { 'archived/b1/4.jpg': 'JPEGBYTES' } });
    const headers = { range: 'bytes=0-1,5-6', 'if-none-match': '"x"', 'if-match': '"nope"', origin: 'https://sourcelibrary.org' };
    await t.run('/archived/b1/4.jpg?x=1', { method: 'HEAD', headers });
    const [sent] = t.originRequests;
    expect(sent.url).toBe(`${HOST}/archived/b1/4.jpg?x=1`);
    expect(sent.method).toBe('HEAD');
    for (const [k, v] of Object.entries(headers)) expect(sent.headers.get(k)).toBe(v);
  });

  it('does not send the fence key on to R2', async () => {
    const t = setup({ r2: { 'archived/b1/4.jpg': 'JPEGBYTES' } });
    await t.run('/archived/b1/4.jpg', { headers: { [MASTER_KEY_HEADER]: 'k-secret', range: 'bytes=0-1' } });
    expect(t.originRequests[0].headers.get(MASTER_KEY_HEADER)).toBeNull();
    expect(t.originRequests[0].headers.get('range')).toBe('bytes=0-1');
  });

  it('an R2 error answer is passed on as it came (finding 2), and an unreachable origin is a labelled 502, not a 1101', async () => {
    const t = setup({ origin: () => new Response('busy', { status: 503 }) });
    const res = await t.run('/archived/b1/4.jpg');
    expect(res.status).toBe(503);
    expect(res.headers.get('x-sl-store')).toBe('r2');
    expect(t.coldCalls()).toHaveLength(0);
    const t2 = setup({ origin: () => { throw new TypeError('network'); } });
    const res2 = await t2.run('/archived/b1/4.jpg');
    expect(res2.status).toBe(502);
    expect(res2.headers.get('x-sl-store')).toBe('r2-error');
    expect(res2.headers.get('cache-control')).toBe('no-store');
  });

  it('OPTIONS and writes on a master key go to R2\'s domain, which answers them as today (finding 5)', async () => {
    const seen: string[] = [];
    const t = setup({ origin: (r) => { seen.push(r.method); return new Response(null, { status: r.method === 'OPTIONS' ? 204 : 401 }); } });
    expect((await t.run('/archived/b1/4.jpg', { method: 'OPTIONS', headers: { origin: 'https://sourcelibrary.org' } })).status).toBe(204);
    for (const method of ['PUT', 'POST', 'DELETE']) expect((await t.run('/archived/b1/4.jpg', { method, body: method === 'DELETE' ? undefined : 'x' })).status).toBe(401);
    expect(seen).toEqual(['OPTIONS', 'PUT', 'POST', 'DELETE']);
    expect(t.coldCalls()).toHaveLength(0);
  });
});

describe('the Storage Box relay on an R2 miss', () => {
  const boxHit = () => new Response(bytes('COLDBYTES'), {
    status: 200,
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400', etag: '"boxetag"', 'content-length': '9', 'x-sl-box': 'sl-masters-2', 'x-relay-debug': 'abc', server: 'relay' },
  });

  it('positive control: a key only on a Storage Box serves 200 with the right bytes and headers', async () => {
    const t = setup({ cold: boxHit });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('COLDBYTES');
    expect(res.headers.get('x-sl-store')).toBe('box');
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('etag')).toBe('"boxetag"');
    expect(res.headers.get('x-sl-box')).toBe('sl-masters-2'); // which box answered
    expect(res.headers.get('x-relay-debug')).toBeNull(); // the relay's other headers are not passed on
    expect(res.headers.get('server')).toBeNull();
  });

  it('asks the relay for the same key with the relay key, and sends the reader nothing of it', async () => {
    const t = setup({ cold: boxHit });
    const res = await t.run('/archived/b2/7.jpg');
    const [call] = t.coldCalls();
    expect(call.url).toBe(`${COLD}/archived/b2/7.jpg`);
    expect(call.method).toBe('GET');
    expect(call.headers.get(COLD_KEY_HEADER)).toBe('RELAYKEY');
    expect([...res.headers.values()].join(' ')).not.toContain('RELAYKEY');
  });

  it('caches a full 200 and serves the next request without reaching the relay', async () => {
    const t = setup({ cold: boxHit });
    await t.run('/archived/b2/7.jpg');
    const again = await t.run('/archived/b2/7.jpg');
    expect(again.status).toBe(200);
    expect(await again.text()).toBe('COLDBYTES');
    expect(again.headers.get('x-sl-store')).toBe('box-cache');
    expect(t.coldCalls()).toHaveLength(1);
  });

  it('an object that appears in R2 wins over a cached Storage Box copy', async () => {
    const r2: Record<string, string> = {};
    const t = setup({ r2, cold: boxHit });
    await t.run('/archived/b2/7.jpg');
    r2['archived/b2/7.jpg'] = 'WARMBYTES';
    const res = await t.run('/archived/b2/7.jpg');
    expect(await res.text()).toBe('WARMBYTES');
    expect(res.headers.get('x-sl-store')).toBe('r2');
  });

  it('forwards Range, passes 206 through, and does not cache a partial body', async () => {
    const t = setup({
      cold: () => new Response(bytes('COLD'), { status: 206, headers: { 'content-type': 'image/jpeg', 'content-range': 'bytes 0-3/9', 'content-length': '4' } }),
    });
    const res = await t.run('/archived/b2/7.jpg', { headers: { range: 'bytes=0-3' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-3/9');
    const [call] = t.coldCalls();
    expect(call.headers.get('range')).toBe('bytes=0-3');
    expect(t.store.size).toBe(0);
  });

  it('gives a default Cache-Control when the relay sends none', async () => {
    const t = setup({ cold: () => new Response(bytes('X'), { status: 200, headers: { 'content-type': 'image/jpeg' } }) });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.headers.get('cache-control')).toBe(DEFAULT_CACHE_CONTROL);
  });

  it('missing in both stores: R2\'s own 404 as it came, and nothing stored', async () => {
    const t = setup();
    const res = await t.run('/archived/nope/1.jpg');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-sl-store')).toBe('none');
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(res.headers.get('cache-control')).toBe('max-age=604800'); // what R2's domain sends today
    expect(t.store.has(`${HOST}/archived/nope/1.jpg`)).toBe(false); // no object entry; only the miss mark (finding 8)
  });

  it.each([403, 500, 503])('the relay answering %i is a 502, never a 404, and its body is not passed on', async (status) => {
    const t = setup({ cold: () => new Response('relay says: wrong key Signature', { status }) });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-store')).toBe('box-error');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).not.toContain('Signature');
    expect(t.store.size).toBe(0);
  });

  it('the relay unreachable is a 502', async () => {
    const t = setup({ cold: () => { throw new TypeError('network'); } });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-store')).toBe('box-error');
  });

  // Finding 3: switched on but not filled in must answer what R2's domain answers today, a 404, not a 502:
  // boxes fall back to the Storage Box themselves only on a 404. A plain-http relay URL counts as not filled in.
  it.each([{ COLD_URL: '' }, { COLD_KEY: '' }, { COLD_URL: 'http://relay.example.test/master' }, { COLD_URL: 'not a url' }])(
    'COLD_FALLBACK on with %o is R2-only: R2\'s own 404, labelled unconfigured, the relay never asked (finding 3)', async (env) => {
      const t = setup({ cold: () => new Response('COLD', { status: 200 }), env });
      const res = await t.run('/archived/b2/7.jpg');
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toBe('text/html');
      expect(res.headers.get('cache-control')).toBe('max-age=604800');
      expect(res.headers.get('x-sl-store')).toBe('none');
      expect(res.headers.get('x-sl-cold')).toBe('unconfigured');
      expect(t.coldCalls()).toHaveLength(0);
    });

  it('kill switch: COLD_FALLBACK other than "1" never asks the relay', async () => {
    for (const COLD_FALLBACK of ['0', undefined, 'true']) {
      const t = setup({ cold: boxHit, env: { COLD_FALLBACK } });
      const res = await t.run('/archived/b2/7.jpg');
      expect(res.status).toBe(404);
      expect(t.coldCalls()).toHaveLength(0);
    }
  });

  it('HEAD falls back with a HEAD and caches nothing', async () => {
    const t = setup({ cold: () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '9' } }) });
    const res = await t.run('/archived/b2/7.jpg', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(t.coldCalls()[0].method).toBe('HEAD');
    expect(t.store.size).toBe(0);
  });
});

describe('the relay timeout covers the headers only (finding 7)', () => {
  /** A relay that sends headers at once and the body after `delay` ms; aborting its signal breaks the body, as fetch does. */
  const slowBody = (delay: number) => (r: { signal?: AbortSignal | null }) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const t = setTimeout(() => { c.enqueue(bytes('COLDBYTES')); c.close(); }, delay);
        r.signal?.addEventListener('abort', () => { clearTimeout(t); c.error(new DOMException('aborted', 'AbortError')); });
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '9' } });
  };

  it('a body that takes longer than COLD_TIMEOUT_MS arrives whole, and is cached', async () => {
    const t = setup({ cold: slowBody(120), env: { COLD_TIMEOUT_MS: '30' } });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('COLDBYTES');
    expect(t.store.has(`${HOST}/.sl-cold-copy/archived/b2/7.jpg`)).toBe(true);
  });

  it('headers that do not arrive within COLD_TIMEOUT_MS are a 502', async () => {
    const t = setup({
      cold: (r) => new Promise<Response>((_, reject) => r.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
      env: { COLD_TIMEOUT_MS: '20' },
    });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-store')).toBe('box-error');
  });
});

describe('the relay cannot be driven without limit from outside (finding 8)', () => {
  const boxHit = () => new Response(bytes('COLDBYTES'), { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': '9' } });

  it('the cache key is origin + path: a new query string does not reach the relay again', async () => {
    const t = setup({ cold: boxHit });
    await t.run('/archived/b2/7.jpg?n=1');
    for (const n of [2, 3, 4]) {
      const res = await t.run(`/archived/b2/7.jpg?n=${n}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-sl-store')).toBe('box-cache');
    }
    expect(t.coldCalls()).toHaveLength(1);
    expect([...t.store.keys()]).toEqual([`${HOST}/.sl-cold-copy/archived/b2/7.jpg`]);
    expect(coldCacheUrl(new Request(`${HOST}/archived/b2/7.jpg?n=9#x`))).toBe(`${HOST}/.sl-cold-copy/archived/b2/7.jpg`);
  });

  it('R2\'s 404, cached by the zone under the reader\'s URL, is never served as a Storage Box copy (stage-1 canary, 2026-12-08)', async () => {
    // On Cloudflare the Worker's fetch(request) to R2's domain stores R2's 404 in the same cache the Worker reads,
    // under the reader's URL. The canary served that 404 as `box-cache` and never asked the relay.
    const t = setup({ cold: boxHit });
    t.store.set(`${HOST}/archived/_e2-control/ctl-1637.jpg`, r2Miss());
    t.store.set(`${HOST}/.sl-cold-copy/archived/_e2-control/x.jpg`, r2Miss()); // and nothing unmarked at our own key either
    const res = await t.run('/archived/_e2-control/ctl-1637.jpg');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-store')).toBe('box');
    expect(t.coldCalls()).toHaveLength(1);
    const unmarked = await t.run('/archived/_e2-control/x.jpg');
    expect(unmarked.headers.get('x-sl-store')).toBe('box');
    const again = await t.run('/archived/_e2-control/ctl-1637.jpg');
    expect(again.headers.get('x-sl-store')).toBe('box-cache');
    expect(again.headers.get('x-sl-cold-copy')).toBeNull();
  });

  it('the cache lookup carries the reader\'s Range, so Cloudflare can answer it from the stored body', async () => {
    // setup()'s cache ignores headers, so watch the lookup itself.
    const seen: (string | null)[] = [];
    const match = vi.fn(async (r: Request) => { seen.push(r.headers.get('range')); return new Response('CO', { status: 206, headers: { 'x-sl-cold-copy': '1' } }); });
    const h = await handle(new Request(`${HOST}/archived/b2/7.jpg?z=1`, { headers: { range: 'bytes=0-1' } }),
      { COLD_FALLBACK: '1', COLD_URL: COLD, COLD_KEY: 'k' },
      { waitUntil: () => {} },
      { fetch: async () => new Response('', { status: 404 }), cache: { match, put: async () => {} } });
    expect(h.status).toBe(206);
    expect(h.headers.get('x-sl-store')).toBe('box-cache');
    expect(seen).toEqual(['bytes=0-1']);
    expect(match.mock.calls[0][0].url).toBe(`${HOST}/.sl-cold-copy/archived/b2/7.jpg`);
  });

  it('a relay "no such key" is remembered: the next request for that key does not reach the relay, and still gets R2\'s own 404', async () => {
    const t = setup();
    const first = await t.run('/archived/nope/1.jpg');
    const second = await t.run('/archived/nope/1.jpg?n=2');
    expect(t.coldCalls()).toHaveLength(1);
    for (const res of [first, second]) {
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toBe('text/html');
      expect(res.headers.get('x-sl-store')).toBe('none');
    }
    expect(first.headers.get('x-sl-cold')).toBeNull();
    expect(second.headers.get('x-sl-cold')).toBe('miss-cached');
    const mark = t.store.get(coldMissUrl(new Request(`${HOST}/archived/nope/1.jpg`)))!;
    expect(mark.headers.get('cache-control')).toBe('max-age=300');
    expect(keyFor(new URL(coldMissUrl(new Request(`${HOST}/archived/nope/1.jpg`))))).toBeNull(); // no reader key can name it
  });

  it('a miss is remembered for COLD_MISS_TTL seconds; "0" remembers nothing', async () => {
    const t = setup({ env: { COLD_MISS_TTL: '60' } });
    await t.run('/archived/nope/1.jpg');
    expect([...t.store.values()][0].headers.get('cache-control')).toBe('max-age=60');
    const off = setup({ env: { COLD_MISS_TTL: '0' } });
    await off.run('/archived/nope/1.jpg');
    await off.run('/archived/nope/1.jpg');
    expect(off.coldCalls()).toHaveLength(2);
    expect(off.store.size).toBe(0);
  });

  it('a relay error is not remembered as a miss', async () => {
    const t = setup({ cold: () => new Response('', { status: 503 }) });
    await t.run('/archived/b2/7.jpg');
    await t.run('/archived/b2/7.jpg');
    expect(t.coldCalls()).toHaveLength(2);
    expect(t.store.size).toBe(0);
  });

  it('a relay redirect is not followed and is a 502', async () => {
    const t = setup({ cold: () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }) });
    const res = await t.run('/archived/b2/7.jpg');
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-store')).toBe('box-error');
  });
});

describe('everything else', () => {
  it('a path that is not a master goes to the origin untouched', async () => {
    const t = setup({ origin: () => new Response('origin', { status: 200, headers: { 'x-from': 'origin' } }), cold: () => new Response('no') });
    const res = await t.run('/pages/b1/0004.jpg');
    expect(res.headers.get('x-from')).toBe('origin');
    expect(res.headers.get('x-sl-store')).toBeNull();
    expect(t.originRequests).toHaveLength(1);
    expect(t.coldCalls()).toHaveLength(0);
  });
});

describe('coldUrl', () => {
  it('encodes key segments once, RFC 3986 style, under the relay base', () => {
    expect(coldUrl({ COLD_URL: `${COLD}/` }, "archived/a b/1+2(x)'.jpg")!.toString()).toBe(`${COLD}/archived/a%20b/1%2B2%28x%29%27.jpg`);
  });
  it('refuses anything but https', () => {
    expect(coldUrl({ COLD_URL: 'http://relay.example.test' }, 'archived/a/1.jpg')).toBeNull();
    expect(coldUrl({ COLD_URL: '' }, 'archived/a/1.jpg')).toBeNull();
  });
});

describe('fence (#1637, #1464 PR 4)', () => {
  const r2 = () => ({ 'archived/b1/4.jpg': 'MASTER', 'pages/b1/0004-full.jpg': 'FULL', 'pages/b1/0004.jpg': 'DISPLAY' });
  const on = { FENCE: '1', FENCE_KEY: 'k-secret', FENCE_ALLOW_IPS: '192.0.2.10, 192.0.2.11' };

  it('on: a path under a master prefix that is not a readable key is refused without asking R2 (#1693 L1)', async () => {
    const forms = ['/archived/b1/%E0%A4%A', '/archived/b1/', '/archived/b1/../b2/4.jpg', '/archived', '/ARCHIVED/b1/4.jpg',
      '/%61rchived/b1/%ZZ', '/deepzoom/b1/', '/books/x/..', '/uploads%2F'];
    for (const path of forms) {
      const t = setup({ r2: r2(), env: on });
      const res = await t.run(path, { headers: { 'cf-connecting-ip': '203.0.113.5' } });
      expect(res.status, path).toBe(403);
      expect(res.headers.get('x-sl-fence'), path).toBe('denied');
      expect(t.originRequests, path).toHaveLength(0);
    }
    // A key holder, an allowed box, and fence-off all still reach R2 (which answers 404 for these forms).
    for (const [env, headers] of [[on, { [MASTER_KEY_HEADER]: 'k-secret' }], [on, { 'cf-connecting-ip': '192.0.2.10' }], [{}, {}]] as const) {
      const t = setup({ r2: r2(), env });
      expect((await t.run('/archived/b1/', { headers })).status).toBe(404);
      expect(t.originRequests).toHaveLength(1);
    }
    // A prefix left open by FENCE_PREFIXES stays open for these forms too; a non-master path is untouched.
    const open = setup({ r2: r2(), env: { ...on, FENCE_PREFIXES: 'archived/' } });
    expect((await open.run('/uploads/x/')).status).toBe(404);
    expect((await open.run('/pages/b1/')).status).toBe(404);
    expect(open.originRequests).toHaveLength(2);
    // Siblings of a master prefix are not master prefixes: a route like `books*` delivers them, the fence lets them be.
    const sib = setup({ r2: r2(), env: on });
    for (const path of ['/bookshelf/x/', '/archives/x/', '/uploads-public/', '/deepzoomed']) expect((await sib.run(path)).status, path).toBe(404);
    expect(sib.originRequests).toHaveLength(4);
  });

  it('the fence key is stripped from every forwarded request: other paths, OPTIONS, writes (#1693 L2)', async () => {
    const t = setup({ origin: () => new Response(null, { status: 204 }) });
    const headers = { [MASTER_KEY_HEADER]: 'k-secret' };
    await t.run('/pages/b1/0004.jpg', { headers });
    await t.run('/archived/b1/', { headers });
    await t.run('/archived/b1/4.jpg', { method: 'OPTIONS', headers });
    await t.run('/archived/b1/4.jpg', { method: 'PUT', headers, body: 'x' });
    expect(t.originRequests).toHaveLength(4);
    for (const r of t.originRequests) expect(r.headers.get(MASTER_KEY_HEADER)).toBeNull();
  });

  it('is off by default: an outside caller gets the master exactly as before, labelled off', async () => {
    const t = setup({ r2: r2() });
    const res = await t.run('/archived/b1/4.jpg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('MASTER');
    expect(res.headers.get('x-sl-fence')).toBe('off');
    expect(res.headers.get('cache-control')).toBe('public, max-age=604800');
  });

  it('on: an outside caller gets 403 with a pointer to the reader, and no store is asked', async () => {
    const t = setup({ r2: r2(), env: on });
    const res = await t.run('/archived/b1/4.jpg', { headers: { 'cf-connecting-ip': '203.0.113.5' } });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(FENCE_MESSAGE);
    expect(res.headers.get('x-sl-fence')).toBe('denied');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(t.originRequests).toHaveLength(0);
    expect(t.coldCalls()).toHaveLength(0);
  });

  it('on: a wrong key is denied; the right key and an allowed address pass, privately cached', async () => {
    const t = setup({ r2: r2(), env: on });
    expect((await t.run('/archived/b1/4.jpg', { headers: { [MASTER_KEY_HEADER]: 'k-secreT' } })).status).toBe(403);
    const byKey = await t.run('/archived/b1/4.jpg', { headers: { [MASTER_KEY_HEADER]: 'k-secret' } });
    expect(byKey.status).toBe(200);
    expect(byKey.headers.get('x-sl-fence')).toBe('key');
    expect(byKey.headers.get('cache-control')).toBe('private, max-age=604800');
    const t2 = setup({ r2: r2(), env: on });
    const byIp = await t2.run('/archived/b1/4.jpg', { headers: { 'cf-connecting-ip': '192.0.2.11' } });
    expect(byIp.status).toBe(200);
    expect(byIp.headers.get('x-sl-fence')).toBe('ip');
  });

  it('on: a key holder still gets the Storage Box fallback for a master that left R2', async () => {
    const t = setup({ env: on, cold: () => new Response('COLD', { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' } }) });
    const res = await t.run('/archived/b1/9.jpg', { headers: { [MASTER_KEY_HEADER]: 'k-secret' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('COLD');
    expect(res.headers.get('x-sl-store')).toBe('box');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    // ...and the copy Cloudflare kept is not handed to an outsider afterwards
    const outsider = await t.run('/archived/b1/9.jpg');
    expect(outsider.status).toBe(403);
  });

  it('on but no FENCE_KEY: stays open and says so, so a half-configured deploy cannot lock the pipeline out', async () => {
    const t = setup({ r2: r2(), env: { FENCE: '1' } });
    const res = await t.run('/archived/b1/4.jpg');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-fence')).toBe('off-no-key');
  });

  it('FENCE_PREFIXES leaves an uncovered master prefix open (e.g. while its readers move to the proxy)', async () => {
    const t = setup({ r2: r2(), env: { ...on, FENCE_PREFIXES: 'archive/,books/' } });
    const res = await t.run('/archived/b1/4.jpg');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-fence')).toBe('open-prefix');
    expect(fenceVerdict(new Request(`${HOST}/archive/x/1.jp2`), { ...on, FENCE_PREFIXES: 'archive/,books/' } as Env, 'archive/x/1.jp2')).toBe('denied');
  });

  it('a pages/…-full key is a master (fenced when on); a display key never reaches the fence', async () => {
    const t = setup({ r2: r2(), env: on });
    expect((await t.run('/pages/b1/0004-full.jpg')).status).toBe(403);
    const display = await t.run('/pages/b1/0004.jpg');
    expect(display.status).toBe(200);
    expect(display.headers.get('x-sl-fence')).toBeNull();
  });
  // Finding 4: R2's domain decodes %2F (measured 2026-12-03: /archived%2F<id>%2F4.jpg is 200), so the Worker must see
  // the encoded forms and judge the DECODED key.
  it.each([
    '/archived%2Fb1%2F4.jpg', '/archived%2fb1%2f4.jpg', '/archived/b1%2F4.jpg', '/%61rchived/b1/4.jpg',
  ])('on: the encoded form %s is fenced like the plain key (finding 4)', async (path) => {
    const t = setup({ r2: r2(), env: on });
    const res = await t.run(path, { headers: { 'cf-connecting-ip': '203.0.113.5' } });
    expect(res.status).toBe(403);
    expect(res.headers.get('x-sl-fence')).toBe('denied');
    expect(t.originRequests).toHaveLength(0);
    const ok = await t.run(path, { headers: { [MASTER_KEY_HEADER]: 'k-secret' } });
    expect(ok.status).toBe(200); // a key holder reads it through the same decoding R2 does
    expect(await ok.text()).toBe('MASTER');
  });

  describe('FENCE_PREFIXES is normalised and fails closed (finding 13)', () => {
    it.each(['archive/,books/', ' Archive , BOOKS', '/archive/,books', 'archive,books/,'])('%j covers exactly archive/ and books/', (raw) => {
      expect(fencedPrefixes(raw)).toEqual({ covered: ['archive/', 'books/'], bad: [] });
    });

    it.each([
      ['archivd/', ['archivd/']], ['archive/,pagez', ['pagez/']], [' , ', ['(empty)']], ['', ['(empty)']],
    ] as const)('%j covers every prefix and names what it did not understand', (raw, bad) => {
      const r = fencedPrefixes(raw);
      expect(r.covered).toEqual(expect.arrayContaining(['archived/', 'archive/', 'books/', 'uploads/', 'deepzoom/', 'pages/']));
      expect(r.bad).toEqual(bad);
    });

    it('a typo keeps the masters fenced, says so in a header, and still lets the key and the boxes through', async () => {
      const env = { ...on, FENCE_PREFIXES: 'archive/,arcived/' };
      const t = setup({ r2: r2(), env });
      const res = await t.run('/archived/b1/4.jpg', { headers: { 'cf-connecting-ip': '203.0.113.5' } });
      expect(res.status).toBe(403);
      expect(res.headers.get('x-sl-fence-config')).toBe('unknown-prefix arcived/; covering all');
      const byKey = await t.run('/archived/b1/4.jpg', { headers: { [MASTER_KEY_HEADER]: 'k-secret' } });
      expect(byKey.status).toBe(200);
      expect(byKey.headers.get('x-sl-fence-config')).toContain('arcived/');
      expect((await t.run('/archived/b1/4.jpg', { headers: { 'cf-connecting-ip': '192.0.2.10' } })).status).toBe(200);
    });

    it('a well-formed list sends no config header, and a case slip still covers the prefix', async () => {
      const t = setup({ r2: r2(), env: { ...on, FENCE_PREFIXES: 'Archived' } });
      const res = await t.run('/archived/b1/4.jpg');
      expect(res.status).toBe(403);
      expect(res.headers.get('x-sl-fence-config')).toBeNull();
    });
  });

  describe('FENCE_ALLOW_IPS reads addresses, not strings (finding 9)', () => {
    it.each([
      ['2a01:4f8:0:0::2', '2a01:4f8::2'],
      ['2A01:4F8::2', '2a01:4f8:0:0:0:0:0:2'],
      ['2a01:4f8:10:20::1', '2a01:4f8:10:20:abcd:1234:5678:9'], // a bare IPv6 entry stands for its /64
      ['2a01:4f8:10:20::/64', '2a01:4f8:10:20:ffff::1'],
      ['192.0.2.0/24', '192.0.2.77'],
      ['192.0.2.10', '::ffff:192.0.2.10'], // IPv4-mapped
      ['10.0.0.1, 2a01:4f8::2', '2a01:4f8::2'],
    ])('entry %s lets %s through', (entry, ip) => {
      expect(ipAllowed(ip, entry)).toBe(true);
    });

    it.each([
      ['2a01:4f8:10:20::1', '2a01:4f8:10:21::1'], // the next /64 is someone else's
      ['2a01:4f8:10:20::/96', '2a01:4f8:10:20:1::1'],
      ['192.0.2.10', '192.0.2.11'], // a bare IPv4 entry is that address only
      ['192.0.2.0/24', '192.0.3.1'],
      ['192.0.2.10', '240.0.0.1'], // a Pseudo-IPv4 overwrite is not one of ours
      ['not-an-ip, 192.0.2.10/33, ::/x', '192.0.2.10'],
      ['', '192.0.2.10'],
      ['0.0.0.0/0', 'garbage'],
      // a stray slash is not "/0" (#1664 second read, M2): Number('') is 0, which once allowed every address
      ['192.0.2.10/', '203.0.113.5'],
      ['2a01:4f8::2/', '2001:db8::1'],
      ['192.0.2.10/ ', '203.0.113.5'],
      ['192.0.2.10/24/1', '192.0.2.11'],
      ['192.0.2.10/1e1', '192.0.2.11'],
      ['0.0.0.0/0', '203.0.113.5'], // no entry allows the whole internet
      ['::/0', '2001:db8::1'],
    ])('entry %s does not let %s through', (entry, ip) => {
      expect(ipAllowed(ip, entry)).toBe(false);
    });

    it('parses what Cloudflare puts in cf-connecting-ip, and refuses malformed addresses', () => {
      expect(parseIp('2a01:4f8::2')).toEqual({ bits: (0x2a01n << 112n) | (0x4f8n << 96n) | 2n, width: 128 });
      expect(parseIp('::')).toEqual({ bits: 0n, width: 128 });
      expect(parseIp('203.0.113.5')?.width).toBe(32);
      for (const bad of ['1.2.3', '1.2.3.256', '1::2::3', '12345::', 'g::1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7']) expect(parseIp(bad), bad).toBeNull();
    });

    it('a box sending from another address in its /64 passes the fence end to end', async () => {
      const t = setup({ r2: r2(), env: { ...on, FENCE_ALLOW_IPS: '2A01:4F8:10:20:0:0:0:2' } });
      const res = await t.run('/archived/b1/4.jpg', { headers: { 'cf-connecting-ip': '2a01:4f8:10:20::abcd' } });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-sl-fence')).toBe('ip');
    });
  });
});

describe('test table: open mode answers exactly as R2\'s own domain did on 2026-12-03 (#1664)', () => {
  // Every answer below was MEASURED (the fixture says by whom and when). The origin serves the recorded
  // answer for the request that produced it, picked by method, path and the headers that matter, so a
  // Worker that changed the request on its way to R2 finds no answer and fails here too.
  type Recorded = { status: number; headers: [string, string][] };
  const recorded = new Map<string, Recorded>();
  const fixture = fs.readFileSync('tests/fixtures/archived-fallback/r2-domain-2026-12-03.txt', 'utf8');
  for (const block of fixture.split(/^### /m).slice(1)) {
    const [name, ...lines] = block.split('\n');
    const statusLine = lines.find((l) => /^HTTP\//.test(l));
    if (!statusLine) continue; // the "body" block: an md5, not an answer
    const headers: [string, string][] = [];
    for (const l of lines.slice(lines.indexOf(statusLine) + 1)) {
      if (!l.trim() || l.startsWith('#')) break;
      const i = l.indexOf(':');
      headers.push([l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]);
    }
    recorded.set(name.trim(), { status: Number(statusLine.split(' ')[1]), headers });
  }

  const M = '/archived/69dc272039623978967d8df4/4.jpg';
  const ETAG = '"65d3479f909e7149d6cbcb25bf05a292"';
  const PROBES: { name: string; path?: string; init?: RequestInit }[] = [
    { name: 'GET' },
    { name: 'HEAD', init: { method: 'HEAD' } },
    { name: 'range 0-99', init: { headers: { range: 'bytes=0-99' } } },
    { name: 'range -500', init: { headers: { range: 'bytes=-500' } } },
    { name: 'range 100000-', init: { headers: { range: 'bytes=100000-' } } },
    { name: 'range 0-', init: { headers: { range: 'bytes=0-' } } },
    { name: 'range 0-99999999', init: { headers: { range: 'bytes=0-99999999' } } },
    { name: 'range -999999', init: { headers: { range: 'bytes=-999999' } } },
    { name: 'range 200000- (past end)', init: { headers: { range: 'bytes=200000-' } } },
    { name: 'range at end (148455-)', init: { headers: { range: 'bytes=148455-' } } },
    { name: 'range malformed', init: { headers: { range: 'bytes=abc' } } },
    { name: 'range multi', init: { headers: { range: 'bytes=0-1,5-6' } } },
    { name: 'if-none-match GET', init: { headers: { 'if-none-match': ETAG } } },
    { name: 'if-none-match HEAD', init: { method: 'HEAD', headers: { 'if-none-match': ETAG } } },
    { name: 'if-modified-since 2100', init: { headers: { 'if-modified-since': 'Fri, 01 Jan 2100 00:00:00 GMT' } } },
    { name: 'if-match nope', init: { headers: { 'if-match': '"nope"' } } },
    { name: 'query ?x=1', path: `${M}?x=1` },
    { name: 'origin', init: { headers: { origin: 'https://sourcelibrary.org' } } },
    { name: 'origin not allowed', init: { headers: { origin: 'https://evil.example' } } },
    { name: 'options preflight', init: { method: 'OPTIONS', headers: { origin: 'https://sourcelibrary.org', 'access-control-request-method': 'GET', 'access-control-request-headers': 'range' } } },
    { name: 'options no origin', init: { method: 'OPTIONS' } },
    { name: 'absent key', path: '/archived/_e2-control/absent-1764752462.jpg' },
    { name: 'e2-only control (absent from R2)', path: '/archived/_e2-control/ctl-1637.jpg' },
    { name: 'PUT', init: { method: 'PUT', body: 'x' } },
    { name: 'POST', init: { method: 'POST', body: 'x' } },
    { name: 'DELETE', init: { method: 'DELETE' } },
    { name: 'cache 1st', init: { method: 'HEAD' } },
    { name: 'encoded slash', path: '/archived%2F69dc272039623978967d8df4%2F4.jpg' },
    { name: 'encoded a (%61rchived)', path: '/%61rchived/69dc272039623978967d8df4/4.jpg' },
    { name: 'encoded dot segment (%2E, curl --path-as-is)', path: '/archived/69dc272039623978967d8df4/%2E/4.jpg' },
    { name: 'double slash', path: `/${M}` },
    { name: 'pages display key (not routed)', path: '/pages/69dc272039623978967d8df4/0004.jpg' },
  ];
  const SIGNIFICANT = ['range', 'if-none-match', 'if-modified-since', 'if-match', 'origin', 'access-control-request-method', 'access-control-request-headers'];
  const signature = (method: string, url: string, headers: Headers) =>
    [method, new URL(url).pathname + new URL(url).search, ...SIGNIFICANT.map((h) => `${h}=${headers.get(h) ?? ''}`)].join('|');
  const byRequest = new Map(PROBES.map((p) => [signature(p.init?.method ?? 'GET', `${HOST}${p.path ?? M}`, new Headers(p.init?.headers)), p.name]));
  // `cache 1st` is the same request as `HEAD`: either recorded answer will do, they agree on every header.
  const answerFor = (r: Request): Response => {
    const name = byRequest.get(signature(r.method, r.url, r.headers));
    if (!name) throw new Error(`the Worker sent R2 a request no probe made: ${signature(r.method, r.url, r.headers)}`);
    const rec = recorded.get(name)!;
    const len = Number(rec.headers.find(([k]) => k === 'content-length')?.[1] ?? 0);
    const empty = r.method === 'HEAD' || [204, 304].includes(rec.status) || len === 0;
    return new Response(empty ? null : new Uint8Array(len), { status: rec.status, headers: rec.headers });
  };

  it('every probe has a recorded answer, and every recorded answer a probe', () => {
    for (const p of PROBES) expect(recorded.has(p.name), p.name).toBe(true);
    const unprobed = [...recorded.keys()].filter((n) => !PROBES.some((p) => p.name === n));
    expect(unprobed).toEqual(['cache 2nd']); // the same request as `cache 1st`, sent again
  });

  for (const p of PROBES) {
    it(p.name, async () => {
      const t = setup({ origin: answerFor }); // COLD_FALLBACK on and configured: still no difference
      const res = await t.run(p.path ?? M, p.init);
      const rec = recorded.get(p.name)!;
      expect(res.status).toBe(rec.status);
      for (const [k, v] of rec.headers) expect(res.headers.get(k), k).toBe(v);
      const added = [...res.headers.keys()].filter((k) => !rec.headers.some(([h]) => h === k) && !k.startsWith('x-sl-'));
      expect(added).toEqual([]);
      if (rec.status === 404 && p.path?.startsWith('/archived/')) expect(t.coldCalls()).toHaveLength(1); // only a 404 reaches the relay
      else expect(t.coldCalls()).toHaveLength(0);
    });
  }
});

describe('wrangler.toml (#1664)', () => {
  const toml = fs.readFileSync('workers/archived-fallback/wrangler.toml', 'utf8');
  const code = toml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'); // comments describe later stages
  const routes = [...code.matchAll(/pattern\s*=\s*"([^"]+)"/g)].map((m) => m[1]);

  it('holds no R2 binding: the Worker passes requests to R2\'s domain and never reads an object itself', () => {
    expect(code).not.toMatch(/r2_buckets/);
  });

  it('ships with the Storage Box fallback off until its settings are filled in (finding 3)', () => {
    const vars = Object.fromEntries([...code.matchAll(/^(\w+)\s*=\s*"([^"]*)"/gm)].map((m) => [m[1], m[2]]));
    if (!vars.COLD_URL) expect(vars.COLD_FALLBACK).toBe('0');
    expect(Number(vars.COLD_MISS_TTL)).toBeGreaterThan(0);
  });

  // Finding 4: Cloudflare matches routes against the raw path, and R2's domain decodes %2F. The stage-3 routes (still
  // comments) must catch every form a master can be asked for, or the fence has a door beside it.
  it('the stage-3 routes catch the encoded forms of every master prefix, and still not pages/ (finding 4)', () => {
    const stage3 = toml.slice(toml.indexOf('# stage 3'), toml.indexOf(']', toml.indexOf('# stage 3')));
    const patterns = [...stage3.matchAll(/^\s*#\s*\{\s*pattern\s*=\s*"([^"]+)"/gm)].map((m) => m[1])
      .filter((p) => !p.includes('deepzoom')); // deepzoom waits on #1464 PR 2
    expect(patterns.length).toBeGreaterThan(0);
    const glob = (p: string) => new RegExp(`^${p.split('*').map((x) => x.replace(/[.?+^$()[\]{}|\\/]/g, '\\$&')).join('.*')}$`);
    const routed = (path: string) => patterns.some((p) => glob(p).test(`images.sourcelibrary.org${path}`));
    for (const prefix of ['archived', 'archive', 'books', 'uploads']) {
      for (const path of [`/${prefix}/b1/1.jpg`, `/${prefix}%2Fb1%2F1.jpg`, `/${prefix}%2fb1%2f1.jpg`, `/${prefix}/b1%2F1.jpg`]) {
        expect(routed(path), path).toBe(true);
        expect(keyFor(new URL(`${HOST}${path}`)), path).toBe(`${prefix}/b1/1.jpg`); // and the Worker sees the master
      }
    }
    expect(routed('/pages/b1/0001.jpg')).toBe(false);
    expect(routed('/pages%2Fb1%2F0001.jpg')).toBe(false);
  });

  it('routes only the canary, the probe book or master prefixes, never pages/ (what readers load)', () => {
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) {
      expect(r.startsWith('images.sourcelibrary.org/'), r).toBe(true);
      expect(r).not.toMatch(/^images\.sourcelibrary\.org\/(pages|\*)/);
    }
  });
});
