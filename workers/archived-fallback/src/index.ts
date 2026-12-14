/**
 * R2-then-Storage-Box read path and fence for page-image masters (v2#5989, #1637, #1613, #1464 PR 4). Deployed with FENCE off; routes are staged in wrangler.toml.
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
 *   - a 404 for a GET/HEAD of a master key: the Storage Box fallback below, if switched on;
 *   - every other method (OPTIONS, PUT, …): passed on as it came; R2's domain has no write path.
 *
 * FALLBACK (switch COLD_FALLBACK, default "0" in wrangler.toml). Only on R2's 404 for a master key that passed the fence:
 *   1. Cloudflare's cache for this key (origin + path; the query is not part of the key, since no store reads it),
 *      then a GET (or HEAD) of `COLD_URL/<key>` carrying `x-sl-cold-key: <COLD_KEY>`. COLD_URL is the master relay
 *      (scripts/workers/master-relay.mjs) on one of our boxes, which reads the two Hetzner Storage Boxes through
 *      the read-only sub-account (#1637) and only for folders recorded as moved off R2 (moved-masters.mjs). Until
 *      2026-12-04 this leg was a SigV4 request to IDrive e2; e2 was cancelled (#1832) and is not a read path.
 *      A full 200 is put in Cloudflare's cache so the next reader does not reach the relay.
 *   2. Neither store has it: R2's own 404, as it came. The relay's "no such key" is remembered for COLD_MISS_TTL
 *      seconds (default 300) so a script asking for keys that exist nowhere costs one relay request per key per
 *      five minutes, not one per request (#1664 finding 8).
 * COLD_FALLBACK = "1" with COLD_URL or COLD_KEY missing is R2-only (R2's 404, `x-sl-cold: unconfigured`), never a
 * 502: a half-filled deploy must not turn today's 404s into errors (finding 3).
 * A relay failure (network, timeout before headers, 5xx, refused key) is a 502, never a 404: "the cold store
 * is down" must not read as "this page has no image". The timeout covers the headers only; once they
 * arrive the body streams for as long as it needs (finding 7).
 *
 * Every response says where it came from: `X-SL-Store: r2 | box | box-cache | none | box-error | r2-error`.
 *
 * COLD_FALLBACK is the kill switch: anything but "1" makes this R2-only. Deleting the route
 * removes the Worker and R2's custom domain serves as it does today.
 *
 * Any path that is not under a master prefix is passed to the origin untouched (minus our key header), so a
 * route typed too wide cannot change what other image URLs return. A path under a master prefix that is not a
 * readable key is refused when the fence is on (#1693 L1), and passed untouched when it is off.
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
  /** "1" to fall back to the Storage Box relay on an R2 miss. Anything else: R2 only. */
  COLD_FALLBACK?: string;
  /** The relay's base URL, e.g. https://relay.example.org/master — https only; no trailing slash needed. */
  COLD_URL?: string;
  /** Worker secret: the value the relay expects in `x-sl-cold-key`. */
  COLD_KEY?: string;
  /** Time allowed for the relay to send HEADERS (the body is not timed). Default 10000. */
  COLD_TIMEOUT_MS?: string;
  /** Seconds a relay "no such key" is remembered in Cloudflare's cache. Default 300; "0" remembers nothing. */
  COLD_MISS_TTL?: string;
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
export interface Deps { fetch: Fetcher; cache: CacheLike }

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
/** The header the relay checks. scripts/workers/master-relay.mjs reads the same name. */
export const COLD_KEY_HEADER = 'x-sl-cold-key';
const PASS_FROM_COLD = ['x-sl-box', 'content-type', 'cache-control', 'etag', 'last-modified', 'content-length', 'content-range', 'accept-ranges'];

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
  return verdictFor(request, env, masterPrefixOf(key));
}

/**
 * The master prefix a path sits under even when it is NOT a readable key (#1693 L1): a `%` sequence that does
 * not decode, a trailing `/`, a `..` segment, the bare prefix. Compared without case, on the decoded path when it
 * decodes, the raw path, and the path decoded byte by byte. The prefix must be followed by `/` or end the path,
 * so a sibling such as `bookshelf/` or `archives/` is not caught (it is no master prefix). `pages/` is left out:
 * it is not routed, and only its `-full` keys are masters.
 */
export function unreadableMasterPrefix(url: URL): string | null {
  const raw = url.pathname.slice(1);
  let path = raw;
  try { path = decodeURIComponent(raw); } catch { /* keep the raw form */ }
  // Byte by byte as well, so one bad sequence later in the path cannot hide an encoded prefix (`/%61rchived/x/%ZZ`).
  const bytewise = raw.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  for (const form of [path.toLowerCase(), raw.toLowerCase(), bytewise.toLowerCase()]) {
    for (const p of MASTER_PREFIXES) if (form.startsWith(p) || form === p.slice(0, -1)) return p;
  }
  return null;
}

function verdictFor(request: Request, env: Env, prefix: string | null): FenceVerdict {
  if (env.FENCE !== '1') return 'off';
  if (!env.FENCE_KEY) return 'off-no-key';
  const { covered } = fencedPrefixes(env.FENCE_PREFIXES);
  if (!prefix || !covered.includes(prefix)) return 'open-prefix';
  const sent = request.headers.get(MASTER_KEY_HEADER);
  if (sent && sameSecret(sent, env.FENCE_KEY)) return 'key';
  const ip = request.headers.get('cf-connecting-ip');
  if (ip && ipAllowed(ip, env.FENCE_ALLOW_IPS)) return 'ip';
  return 'denied';
}

const enc = new TextEncoder();

/** `COLD_URL/<key>`, each key segment encoded once. Null for a URL that is not https. */
export function coldUrl(env: Env, key: string): URL | null {
  let base: URL;
  try { base = new URL((env.COLD_URL ?? '').replace(/\/+$/, '')); } catch { return null; }
  if (base.protocol !== 'https:') return null;
  const seg = (x: string) => encodeURIComponent(x).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return new URL(`${base.href.replace(/\/+$/, '')}/${key.split('/').map(seg).join('/')}`);
}

// ── responses ────────────────────────────────────────────────────────────────
function plain(status: number, text: string, store: string): Response {
  return new Response(text, { status, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store', 'x-sl-store': store } });
}

/**
 * The cache entry for a Storage Box copy: a path of its own, never the reader's URL, and no query, so
 * `?n=<counter>` cannot mint a new entry per request. NOT the reader's URL (stage-1 canary, 2026-12-08): the
 * Worker's own fetch(request) to R2's domain goes through the zone cache under that URL, so R2's 404 (cached for
 * a week) sat at the same key and was served as a "box-cache" copy, hiding the relay's real one.
 */
export function coldCacheUrl(request: Request): string {
  const u = new URL(request.url);
  return `${u.origin}/.sl-cold-copy${u.pathname}`;
}
/** Set on every copy this Worker stores from the relay; a cached answer without it is not ours. */
const COPY_MARK = 'x-sl-cold-copy';
/** Where a relay "no such key" is remembered: a path no reader can request (the leading `/.` never reaches a key). */
export function coldMissUrl(request: Request): string {
  const u = new URL(request.url);
  return `${u.origin}/.sl-cold-miss${u.pathname}`;
}
const MISS_MARK = 'x-sl-cold-miss';

/** `notFound` is R2's own 404, answered as it came when the Storage Box has no copy either. */
async function fromCold(request: Request, env: Env, ctx: Ctx, deps: Deps, url: URL, notFound: Response): Promise<Response> {
  const ask: Record<string, string> = { [COLD_KEY_HEADER]: env.COLD_KEY! };
  const range = request.headers.get('range');
  if (range) ask.range = range;
  const inm = request.headers.get('if-none-match');
  if (inm) ask['if-none-match'] = inm;
  let upstream: Response;
  // The timer guards the wait for HEADERS only. An AbortSignal stays tied to the body stream, so a signal that
  // fired later would cut a large master off mid-body after its 200 and Content-Length had gone out.
  const abort = new AbortController();
  const timeout = Number(env.COLD_TIMEOUT_MS) > 0 ? Number(env.COLD_TIMEOUT_MS) : 10_000;
  const timer = setTimeout(() => abort.abort(), timeout);
  try {
    upstream = await deps.fetch(url, { method: request.method, headers: ask, signal: abort.signal, redirect: 'manual' });
  } catch {
    return plain(502, 'cold store unreachable', 'box-error');
  } finally {
    clearTimeout(timer);
  }
  if (upstream.status === 404) {
    const ttl = env.COLD_MISS_TTL === undefined || env.COLD_MISS_TTL === '' ? 300 : Number(env.COLD_MISS_TTL);
    if (ttl > 0) {
      const mark = new Response(null, { status: 404, headers: { 'cache-control': `max-age=${Math.floor(ttl)}`, [MISS_MARK]: '1' } });
      ctx.waitUntil(deps.cache.put(new Request(coldMissUrl(request)), mark).catch(() => {}));
    }
    return labelled(notFound, 'none');
  }
  if (![200, 206, 304].includes(upstream.status)) {
    // 403 (wrong key), 3xx, 5xx, anything unexpected. Never pass the relay's error body on.
    return plain(502, `cold store answered ${upstream.status}`, 'box-error');
  }
  const headers = new Headers();
  for (const name of PASS_FROM_COLD) {
    const v = upstream.headers.get(name);
    if (v) headers.set(name, v);
  }
  if (!headers.has('cache-control')) headers.set('cache-control', DEFAULT_CACHE_CONTROL);
  if (!headers.has('accept-ranges')) headers.set('accept-ranges', 'bytes');
  headers.set('x-sl-store', 'box');
  const response = new Response(request.method === 'HEAD' || upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers });
  // Only a complete body can be stored; Cloudflare then answers ranges from it.
  if (request.method === 'GET' && upstream.status === 200) {
    const copy = response.clone();
    const stored = new Response(copy.body, copy);
    stored.headers.set(COPY_MARK, '1');
    ctx.waitUntil(deps.cache.put(new Request(coldCacheUrl(request)), stored).catch(() => {}));
  }
  return response;
}

export async function handle(request: Request, env: Env, ctx: Ctx, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const key = keyFor(url);
  const reads = request.method === 'GET' || request.method === 'HEAD';
  if (!key) {
    // Under a master prefix but not a key the Worker can read (#1693 L1). No such form returns bytes from R2
    // today (it answers 404), but the fence must not rest on that: with the fence on, refuse it unasked.
    const prefix = reads ? unreadableMasterPrefix(url) : null;
    if (prefix && verdictFor(request, env, prefix) === 'denied') return denied();
    return deps.fetch(toOrigin(request)); // not ours: let the origin answer as it does today
  }
  // Only GET and HEAD read an object. OPTIONS (the bucket's CORS preflight) and writes go to R2's domain as
  // they always have: it answers preflights from its CORS policy and refuses writes (401).
  if (!reads) return deps.fetch(toOrigin(request));
  const fence = fenceVerdict(request, env, key);
  // A FENCE_PREFIXES entry the Worker did not understand is said on every master answer, so the probe sees it.
  const bad = env.FENCE === '1' ? fencedPrefixes(env.FENCE_PREFIXES).bad : [];
  let out: Response;
  if (fence === 'denied') {
    out = denied();
  } else {
    out = withFence(await serveMaster(request, env, ctx, deps, key), fence);
  }
  if (bad.length) out.headers.set('x-sl-fence-config', `unknown-prefix ${bad.join(',')}; covering all`);
  return out;
}

function denied(): Response {
  return new Response(FENCE_MESSAGE, {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-sl-store': 'none', 'x-sl-fence': 'denied' },
  });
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

/** Every request the Worker forwards, on any path and any method, minus our fence key (#1693 L2): R2 ignores
 *  it, and a secret should travel no further than the Worker that checks it. */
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
  if (env.COLD_FALLBACK !== '1') return labelled(fromR2, 'none');
  const url = env.COLD_KEY ? coldUrl(env, key) : null;
  if (!url) {
    const out = labelled(fromR2, 'none'); // switched on but not filled in: R2-only, as if the switch were off
    out.headers.set('x-sl-cold', 'unconfigured');
    return out;
  }

  if (request.method === 'GET') {
    // The reader's Range travels with the lookup: Cloudflare's cache answers a range from a stored full body.
    const range = request.headers.get('range');
    const lookup = new Request(coldCacheUrl(request), range ? { headers: { range } } : undefined);
    const cached = await deps.cache.match(lookup).catch(() => undefined);
    if (cached && (cached.status === 200 || cached.status === 206) && cached.headers.get(COPY_MARK) === '1') {
      const r = new Response(cached.body, cached);
      r.headers.set('x-sl-store', 'box-cache');
      r.headers.delete(COPY_MARK);
      return r;
    }
  }
  const miss = await deps.cache.match(new Request(coldMissUrl(request))).catch(() => undefined);
  if (miss && miss.headers.get(MISS_MARK) === '1') {
    const out = labelled(fromR2, 'none');
    out.headers.set('x-sl-cold', 'miss-cached');
    return out;
  }
  return fromCold(request, env, ctx, deps, url, fromR2);
}

export default {
  fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const cache = (caches as unknown as { default: CacheLike }).default;
    return handle(request, env, ctx, { fetch: (i, init) => fetch(i as Request, init), cache });
  },
};
