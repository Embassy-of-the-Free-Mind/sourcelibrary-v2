/**
 * R2-then-e2 read path and fence for page-image masters (v2#5989, #1637, #1464 PR 4). NOT DEPLOYED.
 *
 * PRIOR ART: workers/image-resize serves R2 objects with resize parameters but has no
 * second store and is not routed (images.sourcelibrary.org is R2's own custom domain
 * today); workers/web-origin is the pattern for "try one origin, fall back to another"
 * and for a Worker written against small local interfaces so the repo's vitest can run it.
 *
 * Routes: the MASTER prefixes on `images.sourcelibrary.org` (wrangler.toml, stage 3): `archive*` (covers
 * `archived/` too), `books*`, `uploads*`, with no slash after the prefix, because R2's domain decodes `%2F` and a
 * route ending `/*` would let `/archived%2F<id>%2F4.jpg` reach a master without this Worker (#1664 finding 4);
 * `deepzoom*` only once the reader's deep zoom goes through the proxy (#1464 PR 2).
 * `pages/*` is NOT routed (it is what readers load, and a Worker bills per request), but a `pages/…-full.<ext>`
 * key reaching this Worker is treated as a master, so routing it later needs no code change.
 *
 * Two jobs, one Worker (#1637, joined with #1464 PR 4):
 *
 * FENCE (switch FENCE, default off). With FENCE = "1" a master answers only
 *   - a request carrying header `x-sl-master-key` equal to the secret FENCE_KEY (Vercel functions,
 *     `/api/image`, which resizes and marks it for readers), or
 *   - a request from an address in the secret FENCE_ALLOW_IPS (our boxes; addresses never in this repo).
 *   Everyone else gets 403 with a pointer to the reader. FENCE_PREFIXES (a var) names which master prefixes the
 *   fence covers, so one can be left open while its readers move to the proxy. FENCE = "1" without FENCE_KEY
 *   stays OPEN and says so (`x-sl-fence: off-no-key`), so a half-configured deploy cannot lock the pipeline
 *   out; the post-deploy probe (README) expects 403 and fails loudly on it.
 *   A response that passed the fence is `Cache-Control: private`, so no shared cache keeps a master.
 *
 * READ PATH (#1664). Every request this Worker lets through goes to R2's own custom domain unchanged
 * (`fetch(request)`), and R2 answers it exactly as it does with no Worker: ranges, 416, multi-range,
 * conditionals, the bucket's CORS policy, OPTIONS, refused writes, and Cloudflare's edge cache (a Worker
 * runs BEFORE the cache, and its own subrequest reads through it, so HITs stay HITs). The Worker never
 * rebuilds those answers itself and holds no R2 binding. It acts only on what R2 answers:
 *   - anything but a 404 for a GET/HEAD: passed on as it came (plus `x-sl-store: r2`);
 *   - a 404 for a GET/HEAD of a master key: the e2 fallback below, if switched on;
 *   - every other method (OPTIONS, PUT, …): passed on as it came; R2's domain has no write path.
 *
 * FALLBACK (switch E2_FALLBACK, default "0" in wrangler.toml). Only on R2's 404 for a master key that passed the fence:
 *   1. Cloudflare's cache for this key (origin + path; the query is not part of the key, since neither store
 *      reads it), then a SigV4-signed request for the SAME key in the IDrive e2 bucket. The answer carries the
 *      Content-Type and Cache-Control stored with the object (scripts/maintenance/copy-r2-to-e2.mjs copies
 *      both from R2), and a full 200 is put in Cloudflare's cache so the next reader does not reach e2.
 *   2. Neither store has it: R2's own 404, as it came. e2's "no such key" is remembered for E2_MISS_TTL
 *      seconds (default 300) so a script asking for keys that exist nowhere costs one e2 request per key per
 *      five minutes, not one per request (#1664 finding 8).
 * E2_FALLBACK = "1" with the e2 settings missing is R2-only (R2's 404, `x-sl-e2: unconfigured`), never a 502:
 * a half-filled deploy must not turn today's 404s into errors (finding 3).
 * An e2 failure (network, timeout before headers, 5xx, bad credentials) is a 502, never a 404: "the cold store
 * is down" must not read as "this page has no image". The e2 timeout covers the headers only; once they
 * arrive the body streams for as long as it needs (finding 7).
 *
 * Every response says where it came from: `X-SL-Store: r2 | e2 | e2-cache | none | e2-error | r2-error`.
 *
 * E2_FALLBACK is the kill switch: anything but "1" makes this R2-only. Deleting the route
 * removes the Worker and R2's custom domain serves as it does today.
 *
 * Any path that is not a master key is passed to the origin untouched, so a route typed too wide
 * cannot change what other image URLs return.
 *
 * Every response says what the fence did: `X-SL-Fence: off | off-no-key | open-prefix | key | ip | denied`.
 */

// ── the slices of the Workers runtime this file uses (no @cloudflare/workers-types in the repo root) ──
export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}
export interface Ctx { waitUntil(p: Promise<unknown>): void }

export interface Env {
  /** "1" to fall back to e2 on an R2 miss. Anything else: R2 only. */
  E2_FALLBACK?: string;
  /** e.g. https://x1y2.fra.idrivee2-NN.com — no trailing slash needed. */
  E2_ENDPOINT?: string;
  E2_BUCKET?: string;
  /** Only the signature uses it. Default us-east-1. */
  E2_REGION?: string;
  /** Worker secrets: a READ-ONLY e2 access key. */
  E2_ACCESS_KEY_ID?: string;
  E2_SECRET_ACCESS_KEY?: string;
  /** Time allowed for e2 to send headers (the body is not timed). Default 10000. */
  E2_TIMEOUT_MS?: string;
  /** Seconds an e2 "no such key" is remembered in Cloudflare's cache. Default 300; "0" remembers nothing. */
  E2_MISS_TTL?: string;
  /** "1" closes the master prefixes to everyone but FENCE_KEY holders and FENCE_ALLOW_IPS. Default off. */
  FENCE?: string;
  /** Worker secret: the value callers send in `x-sl-master-key`. */
  FENCE_KEY?: string;
  /** Worker secret: comma-separated client addresses or CIDR blocks that pass (our boxes). A bare IPv6 address stands for its /64. */
  FENCE_ALLOW_IPS?: string;
  /** Comma-separated master prefixes the fence covers, e.g. "archived/,archive/". Default: every master prefix.
   *  Case and a missing `/` are forgiven; an entry naming no master prefix makes the fence cover them all. */
  FENCE_PREFIXES?: string;
}

type Fetcher = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
/** `fetch` is the Workers global: called with the incoming Request, it reaches R2's own domain (the zone's origin). */
export interface Deps { fetch: Fetcher; cache: CacheLike; now: () => Date }

/** Prefixes that hold full-size masters (#1464, #1613 Q1). `pages/` holds them only as `…-full.<ext>`. */
export const MASTER_PREFIXES = ['archived/', 'archive/', 'books/', 'uploads/', 'deepzoom/'] as const;
const PAGES_FULL = /^pages\/[^/]+\/[^/]+-full\.[a-z0-9]+$/i;
/** The header a trusted caller sends. src/lib/master-fence.ts sends the same name; a test pins both. */
export const MASTER_KEY_HEADER = 'x-sl-master-key';
export const FENCE_MESSAGE =
  'Full-size master scans are not served publicly.\n' +
  'Read this book at https://sourcelibrary.org/ (high-resolution, watermarked page images are there for signed-in readers).\n' +
  'For bulk or research access, write to us: https://sourcelibrary.org/contact\n';
export const DEFAULT_CACHE_CONTROL = 'public, max-age=86400'; // what R2 objects under archived/ carry today
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const PASS_FROM_E2 = ['content-type', 'cache-control', 'etag', 'last-modified', 'content-length', 'content-range', 'accept-ranges'];

/** The master prefix `key` sits under (`pages/` for a `-full` key), or null. */
export function masterPrefixOf(key: string): string | null {
  if (key.endsWith('/') || key.split('/').some((p) => p === '..' || p === '.')) return null;
  for (const p of MASTER_PREFIXES) if (key.startsWith(p) && key.length > p.length) return p;
  return PAGES_FULL.test(key) ? 'pages/' : null;
}

/** `/archived/abc/12.jpg` → `archived/abc/12.jpg`; null for anything this Worker must not answer. */
export function keyFor(url: URL): string | null {
  let key: string;
  try { key = decodeURIComponent(url.pathname.slice(1)); } catch { return null; }
  return masterPrefixOf(key) ? key : null;
}

/** Compare two secrets without stopping at the first differing character. */
function sameSecret(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export type FenceVerdict = 'off' | 'off-no-key' | 'open-prefix' | 'key' | 'ip' | 'denied';

const ALL_FENCEABLE: readonly string[] = [...MASTER_PREFIXES, 'pages/'];

/**
 * The prefixes the fence covers (#1664 finding 13). Entries are normalised (` Archived` → `archived/`), and the
 * list fails CLOSED: an entry that names no master prefix, or a list that is empty after trimming, covers every
 * prefix, because a typo in a hand-edited var must not leave masters public while the fence reads as on.
 * `bad` names the entries that were not understood, for the `x-sl-fence-config` header.
 */
export function fencedPrefixes(raw: string | undefined): { covered: readonly string[]; bad: string[] } {
  if (raw === undefined) return { covered: ALL_FENCEABLE, bad: [] };
  const entries = raw.split(',').map((p) => p.trim().toLowerCase().replace(/^\/+/, '')).filter(Boolean)
    .map((p) => (p.endsWith('/') ? p : `${p}/`));
  const bad = entries.filter((p) => !ALL_FENCEABLE.includes(p));
  if (bad.length || entries.length === 0) return { covered: ALL_FENCEABLE, bad: entries.length ? bad : ['(empty)'] };
  return { covered: entries, bad: [] };
}

// ── addresses (#1664 finding 9) ──────────────────────────────────────────────
/** An address as a bigint plus its width (32 or 128), or null. `::ffff:1.2.3.4` is read as the IPv4 address. */
export function parseIp(s: string): { bits: bigint; width: 32 | 128 } | null {
  s = s.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = (t: string): bigint | null => {
    const parts = t.split('.');
    if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
    return parts.reduce((acc, p) => (acc << 8n) | BigInt(Number(p)), 0n);
  };
  if (!s.includes(':')) { const b = v4(s); return b === null ? null : { bits: b, width: 32 }; }
  if (s.includes('%')) s = s.slice(0, s.indexOf('%')); // zone id
  let tail: bigint | null = null;
  const lastColon = s.lastIndexOf(':');
  if (s.slice(lastColon + 1).includes('.')) { // dotted IPv4 tail
    tail = v4(s.slice(lastColon + 1));
    if (tail === null) return null;
    s = `${s.slice(0, lastColon + 1)}${(tail >> 16n).toString(16)}:${(tail & 0xffffn).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8) || (halves.length === 2 && fill < 1)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const bits = groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
  if (bits >> 32n === 0xffffn) return { bits: bits & 0xffffffffn, width: 32 }; // IPv4-mapped
  return { bits, width: 128 };
}

/**
 * Does `ip` fall under one FENCE_ALLOW_IPS entry? An entry is an address or a CIDR block (`a.b.c.d/24`,
 * `2a01:4f8:x:y::/64`). A bare IPv6 entry stands for its /64: a server's IPv6 is a /64 of its own, and the
 * address it sends from need not be the one written down. A bare IPv4 entry is that address only.
 */
export function ipAllowed(ip: string, entries: string | undefined): boolean {
  const client = parseIp(ip);
  if (!client) return false;
  for (const raw of (entries ?? '').split(',').map((e) => e.trim()).filter(Boolean)) {
    const [addr, len, ...more] = raw.split('/');
    // A length must be written out in digits: `Number('')` is 0, so `1.2.3.4/` would stand for every address
    // (#1664 second read, M2). `/0` is refused too: no entry is meant to allow the whole internet.
    if (more.length || (len !== undefined && !/^\d{1,3}$/.test(len))) continue;
    const net = parseIp(addr);
    if (!net || net.width !== client.width) continue;
    const prefix = len === undefined ? (net.width === 128 ? 64 : 32) : Number(len);
    if (!Number.isInteger(prefix) || prefix < 1 || prefix > net.width) continue;
    const shift = BigInt(net.width - prefix);
    if (client.bits >> shift === net.bits >> shift) return true;
  }
  return false;
}

/** May this request read the master `key`? Pure: the switch, the prefix list, the header, the address. */
export function fenceVerdict(request: Request, env: Env, key: string): FenceVerdict {
  if (env.FENCE !== '1') return 'off';
  if (!env.FENCE_KEY) return 'off-no-key';
  const prefix = masterPrefixOf(key);
  const { covered } = fencedPrefixes(env.FENCE_PREFIXES);
  if (!prefix || !covered.includes(prefix)) return 'open-prefix';
  const sent = request.headers.get(MASTER_KEY_HEADER);
  if (sent && sameSecret(sent, env.FENCE_KEY)) return 'key';
  const ip = request.headers.get('cf-connecting-ip');
  if (ip && ipAllowed(ip, env.FENCE_ALLOW_IPS)) return 'ip';
  return 'denied';
}

// ── SigV4 (header auth) with WebCrypto ───────────────────────────────────────
const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}
/** RFC 3986 encoding of one path segment, as S3 canonical URIs require. */
export const encodeSegment = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: URL;
  /** Extra headers to send AND sign (lower-case names), e.g. { range: 'bytes=0-9' }. */
  headers?: Record<string, string>;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  now: Date;
}

/** Headers for a body-less S3 request signed with AWS Signature Version 4. */
export async function signS3(input: SignInput): Promise<Record<string, string>> {
  const amzDate = input.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const all: Record<string, string> = {
    ...(input.headers ?? {}),
    host: input.url.host,
    'x-amz-content-sha256': EMPTY_SHA256,
    'x-amz-date': amzDate,
  };
  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...input.url.searchParams.entries()]
    .map(([k, v]) => `${encodeSegment(k)}=${encodeSegment(v)}`).sort().join('&');
  const canonicalRequest = [input.method, input.url.pathname, query, canonicalHeaders, signedHeaders, EMPTY_SHA256].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(await crypto.subtle.digest('SHA-256', enc.encode(canonicalRequest)))].join('\n');
  let k = await hmac(enc.encode(`AWS4${input.secretAccessKey}`), day);
  for (const part of [input.region, 's3', 'aws4_request']) k = await hmac(k, part);
  const signature = hex(await hmac(k, toSign));
  const { host: _host, ...sent } = all; // fetch sets Host itself
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

/** Path-style URL of `key` in the e2 bucket, each segment encoded once. */
export function e2Url(env: Env, key: string): URL {
  const base = (env.E2_ENDPOINT ?? '').replace(/\/+$/, '');
  return new URL(`${base}/${encodeSegment(env.E2_BUCKET ?? '')}/${key.split('/').map(encodeSegment).join('/')}`);
}

// ── responses ────────────────────────────────────────────────────────────────
function plain(status: number, text: string, store: string): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', 'x-sl-store': store } });
}

/** The cache entry for an e2 copy: origin + path only, so `?n=<counter>` cannot mint a new entry per request. */
export function e2CacheUrl(request: Request): string {
  const u = new URL(request.url);
  return `${u.origin}${u.pathname}`;
}
/** Where an e2 "no such key" is remembered: a path no reader can request (the leading `/.` never reaches a key). */
export function e2MissUrl(request: Request): string {
  const u = new URL(request.url);
  return `${u.origin}/.sl-e2-miss${u.pathname}`;
}
const MISS_MARK = 'x-sl-e2-miss';

/** `notFound` is R2's own 404, answered as it came when e2 has no copy either. */
async function fromE2(request: Request, env: Env, ctx: Ctx, deps: Deps, key: string, notFound: Response): Promise<Response> {
  const extra: Record<string, string> = {};
  const range = request.headers.get('range');
  if (range) extra.range = range;
  const inm = request.headers.get('if-none-match');
  if (inm) extra['if-none-match'] = inm;
  const url = e2Url(env, key);
  let upstream: Response;
  // The timer guards the wait for HEADERS only. An AbortSignal stays tied to the body stream, so a signal that
  // fired later would cut a large master off mid-body after its 200 and Content-Length had gone out.
  const abort = new AbortController();
  const timeout = Number(env.E2_TIMEOUT_MS) > 0 ? Number(env.E2_TIMEOUT_MS) : 10_000;
  const timer = setTimeout(() => abort.abort(), timeout);
  try {
    const headers = await signS3({
      method: request.method, url, headers: extra, now: deps.now(), region: env.E2_REGION || 'us-east-1',
      accessKeyId: env.E2_ACCESS_KEY_ID!, secretAccessKey: env.E2_SECRET_ACCESS_KEY!,
    });
    upstream = await deps.fetch(url, { method: request.method, headers, signal: abort.signal });
  } catch {
    return plain(502, 'cold store unreachable', 'e2-error');
  } finally {
    clearTimeout(timer);
  }
  if (upstream.status === 404) {
    const ttl = env.E2_MISS_TTL === undefined || env.E2_MISS_TTL === '' ? 300 : Number(env.E2_MISS_TTL);
    if (ttl > 0) {
      const mark = new Response(null, { status: 404, headers: { 'cache-control': `max-age=${Math.floor(ttl)}`, [MISS_MARK]: '1' } });
      ctx.waitUntil(deps.cache.put(new Request(e2MissUrl(request)), mark).catch(() => {}));
    }
    return labelled(notFound, 'none');
  }
  if (![200, 206, 304].includes(upstream.status)) {
    // 403 (bad key, clock skew), 5xx, anything unexpected. Never pass e2's XML error body on.
    return plain(502, `cold store answered ${upstream.status}`, 'e2-error');
  }
  const headers = new Headers();
  for (const name of PASS_FROM_E2) {
    const v = upstream.headers.get(name);
    if (v) headers.set(name, v);
  }
  if (!headers.has('cache-control')) headers.set('cache-control', DEFAULT_CACHE_CONTROL);
  if (!headers.has('accept-ranges')) headers.set('accept-ranges', 'bytes');
  headers.set('x-sl-store', 'e2');
  const response = new Response(request.method === 'HEAD' || upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers });
  // Only a complete body can be stored; Cloudflare then answers ranges from it.
  if (request.method === 'GET' && upstream.status === 200) {
    ctx.waitUntil(deps.cache.put(new Request(e2CacheUrl(request)), response.clone()).catch(() => {}));
  }
  return response;
}

export async function handle(request: Request, env: Env, ctx: Ctx, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const key = keyFor(url);
  if (!key) return deps.fetch(request); // not ours: let the origin answer as it does today
  // Only GET and HEAD read an object. OPTIONS (the bucket's CORS preflight) and writes go to R2's domain as
  // they always have: it answers preflights from its CORS policy and refuses writes (401).
  if (request.method !== 'GET' && request.method !== 'HEAD') return deps.fetch(request);
  const fence = fenceVerdict(request, env, key);
  // A FENCE_PREFIXES entry the Worker did not understand is said on every master answer, so the probe sees it.
  const bad = env.FENCE === '1' ? fencedPrefixes(env.FENCE_PREFIXES).bad : [];
  let out: Response;
  if (fence === 'denied') {
    out = new Response(FENCE_MESSAGE, {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-sl-store': 'none', 'x-sl-fence': 'denied' },
    });
  } else {
    out = withFence(await serveMaster(request, env, ctx, deps, key), fence);
  }
  if (bad.length) out.headers.set('x-sl-fence-config', `unknown-prefix ${bad.join(',')}; covering all`);
  return out;
}

/** Label the answer, and keep a fenced master out of shared caches. */
function withFence(res: Response, fence: FenceVerdict): Response {
  const out = new Response(res.body, res);
  out.headers.set('x-sl-fence', fence);
  if ((fence === 'key' || fence === 'ip') && out.headers.has('cache-control')) {
    out.headers.set('cache-control', out.headers.get('cache-control')!.replace(/\bpublic\b/, 'private'));
    if (!/\bprivate\b/.test(out.headers.get('cache-control')!)) out.headers.set('cache-control', `private, ${out.headers.get('cache-control')}`);
  }
  return out;
}

/** The request R2's domain sees: the reader's own, minus our fence key (R2 ignores it; it need not travel). */
function toOrigin(request: Request): Request {
  if (!request.headers.has(MASTER_KEY_HEADER)) return request;
  const r = new Request(request);
  r.headers.delete(MASTER_KEY_HEADER);
  return r;
}

function labelled(res: Response, store: string): Response {
  const out = new Response(res.body, res); // a fetched Response has immutable headers
  out.headers.set('x-sl-store', store);
  return out;
}

async function serveMaster(request: Request, env: Env, ctx: Ctx, deps: Deps, key: string): Promise<Response> {
  let fromR2: Response;
  try {
    fromR2 = await deps.fetch(toOrigin(request));
  } catch {
    // The origin could not be reached at all. A labelled 502 instead of Cloudflare's 1101 page, so a caller
    // can tell "R2's domain did not answer" from "the Worker is broken" and from "no such image".
    return plain(502, 'image store unreachable', 'r2-error');
  }
  if (fromR2.status !== 404) return labelled(fromR2, 'r2');
  if (env.E2_FALLBACK !== '1') return labelled(fromR2, 'none');
  if (!env.E2_ENDPOINT || !env.E2_BUCKET || !env.E2_ACCESS_KEY_ID || !env.E2_SECRET_ACCESS_KEY) {
    const out = labelled(fromR2, 'none'); // switched on but not filled in: R2-only, as if the switch were off
    out.headers.set('x-sl-e2', 'unconfigured');
    return out;
  }

  if (request.method === 'GET') {
    // The reader's Range travels with the lookup: Cloudflare's cache answers a range from a stored full body.
    const range = request.headers.get('range');
    const lookup = new Request(e2CacheUrl(request), range ? { headers: { range } } : undefined);
    const cached = await deps.cache.match(lookup).catch(() => undefined);
    if (cached) {
      const r = new Response(cached.body, cached);
      r.headers.set('x-sl-store', 'e2-cache');
      return r;
    }
  }
  const miss = await deps.cache.match(new Request(e2MissUrl(request))).catch(() => undefined);
  if (miss && miss.headers.get(MISS_MARK) === '1') {
    const out = labelled(fromR2, 'none');
    out.headers.set('x-sl-e2', 'miss-cached');
    return out;
  }
  return fromE2(request, env, ctx, deps, key, fromR2);
}

export default {
  fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const cache = (caches as unknown as { default: CacheLike }).default;
    return handle(request, env, ctx, { fetch: (i, init) => fetch(i as Request, init), cache, now: () => new Date() });
  },
};
