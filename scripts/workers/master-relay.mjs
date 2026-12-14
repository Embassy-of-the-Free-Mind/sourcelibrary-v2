#!/usr/bin/env node
// PRIOR ART: scripts/lib/master-read.mjs is the one way a box reads a master off the Storage Boxes (#1637); this file
//   only puts it behind HTTP for the archived-fallback Worker, which cannot speak ssh. workers/archived-fallback held
//   the IDrive e2 leg this replaces (e2 cancelled, #1832). scripts/workers/backfill-marks-relay.sh is an unrelated
//   shell relay for page marks. Looked in scripts/workers, scripts/lib, workers/, infrastructure/caddy.
/**
 * master-relay — the Storage Box leg of the archived-fallback Worker (#1613 step 3).
 *
 * When R2 answers 404 for a master on images.sourcelibrary.org, the Worker (COLD_FALLBACK = "1") asks
 * `COLD_URL/<key>` with header `x-sl-cold-key: <COLD_KEY>`. This server answers that request from the two Hetzner
 * Storage Boxes through master-read: R2 is NOT asked again (the Worker just had its 404), then the folder's
 * moved-masters marker, then sl-masters-1, then sl-masters-2. A folder that is not recorded as moved opens no box
 * session at all (#1665 finding 3), so the relay cannot be used to read masters that never left R2.
 *
 *   200/206/304  the master, with Content-Type, Content-Length, ETag ("<md5>", what R2 sends for a single-part
 *                object), Cache-Control public 1 day, Accept-Ranges and `x-sl-box: <store>`
 *   404          no store has it, and every store that was asked answered "absent" (the Worker remembers it 5 min)
 *   503          a store or the marker errored, or the relay is busy: NOT "no image" (the Worker answers 502)
 *   403          wrong or missing `x-sl-cold-key`
 *   400          not a master key
 *
 * It holds no secret but MASTER_RELAY_KEY (compared in constant time) and reads with whatever master-read loads on
 * this box: the read-only Storage Box sub-account (/root/.storage-box-masters-ro.env, #1637) and R2 for the marker.
 * It never writes anywhere. It binds to 127.0.0.1 by default: put it behind the box's Caddy (TLS) and nothing else.
 *
 * Run:   node --env-file=<R2 env> --env-file=/root/.master-relay.env scripts/workers/master-relay.mjs
 * Env:   MASTER_RELAY_KEY (required, ≥ 32 chars), MASTER_RELAY_PORT (8787), MASTER_RELAY_BIND (127.0.0.1),
 *        MASTER_RELAY_MAX_WAITING (16: requests beyond this many in flight get 503 at once)
 * Check: curl -s -o /dev/null -w '%{http_code}\n' -H "x-sl-cold-key: $KEY" http://127.0.0.1:8787/master/<key>
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const COLD_KEY_HEADER = 'x-sl-cold-key'; // workers/archived-fallback/src/index.ts sends the same name
export const BASE_PATH = '/master/';
const MASTER_PREFIXES = ['archived/', 'archive/', 'books/', 'uploads/', 'deepzoom/'];
const PAGES_FULL = /^pages\/[^/]+\/[^/]+-full\.[a-z0-9]+$/i;
const CACHE_CONTROL = 'public, max-age=86400';

/** The same rule as the Worker's masterPrefixOf: a master key, no `.`/`..` segments, not a folder. */
export function isMasterKey(key) {
  if (!key || key.endsWith('/') || key.split('/').some((p) => p === '' || p === '.' || p === '..')) return false;
  return MASTER_PREFIXES.some((p) => key.startsWith(p) && key.length > p.length) || PAGES_FULL.test(key);
}

/** `/master/archived/a%20b/1.jpg` → `archived/a b/1.jpg`, or null. */
export function keyOfPath(pathname) {
  if (!pathname.startsWith(BASE_PATH)) return null;
  let key;
  try { key = pathname.slice(BASE_PATH.length).split('/').map(decodeURIComponent).join('/'); } catch { return null; }
  return isMasterKey(key) ? key : null;
}

function sameSecret(a, b) {
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b)) && String(a).length === String(b).length;
}

/** One `bytes=a-b` / `bytes=a-` / `bytes=-n` range over `size`, or null (absent, several ranges, or unsatisfiable → 'bad'). */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // not one simple range: answer the whole object, as HTTP allows
  let start, end;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return 'bad'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return 'bad';
  return { start, end };
}

/** A read that failed for want of an answer (an error, the deadline, an unreadable marker), not for absence. */
export function wasUnsure(err) {
  if (err?.moved?.error) return true;
  return (err?.tried ?? []).some((t) => /^(error|not asked: the read deadline)/.test(String(t.outcome)));
}

/**
 * The request handler. `readMaster(key, opts)` is master-read's; tests pass a fake.
 * `controlStores`: master-read stores rooted at the boxes' control folder (`r2/_control`), where the standing control
 * `archived/_e2-control/ctl-1637.jpg` lives; control keys are read from there, without a marker.
 * @param {{ key: string, readMaster: Function, isMasterUnreadable: Function, controlStores?: object, maxWaiting?: number, log?: Function }} o
 */
export function createRelay({ key: relayKey, readMaster, isMasterUnreadable, controlStores, maxWaiting = 16, log = () => {} }) {
  if (!relayKey || String(relayKey).length < 32) throw new Error('MASTER_RELAY_KEY must be set (at least 32 characters)');
  let inFlight = 0;
  return async function relay(req, res) {
    const t0 = Date.now();
    const done = (status, headers = {}, body = null, extra = {}) => {
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
      log({ status, method: req.method, ms: Date.now() - t0, ...extra });
    };
    const text = (status, msg, extra) => done(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' }, `${msg}\n`, extra);
    const url = new URL(req.url, 'http://relay.invalid');
    if (url.pathname === '/healthz') return text(200, 'ok');
    if (req.method !== 'GET' && req.method !== 'HEAD') return text(405, 'GET or HEAD only');
    const sent = req.headers[COLD_KEY_HEADER];
    if (typeof sent !== 'string' || !sameSecret(sent, relayKey)) return text(403, 'forbidden');
    const key = keyOfPath(url.pathname);
    if (!key) return text(400, 'not a master key');
    if (inFlight >= maxWaiting) return text(503, 'busy', { key });
    inFlight++;
    let got;
    try {
      // The Worker only asks after R2's 404, so R2 is not asked again; the marker still is (it decides whether any
      // box is asked). A control key under archived/_e2-control/ has no marker and is read from the boxes' control
      // folder directly; with no control stores it is an ordinary key (and 404s, having no marker).
      const control = !!controlStores && key.startsWith('archived/_e2-control/');
      got = await readMaster(key, { skipR2: 'absent (404 at the archived-fallback Worker)',
        ...(control ? { stores: controlStores, allStores: true } : {}) });
    } catch (e) {
      if (isMasterUnreadable(e)) {
        if (wasUnsure(e)) return text(503, 'a store could not answer', { key, why: 'unsure' });
        return text(404, 'not found', { key });
      }
      return text(503, 'read failed', { key, why: String(e?.message ?? e).slice(0, 160) });
    } finally {
      inFlight--;
    }
    const bytes = got.bytes;
    const etag = `"${crypto.createHash('md5').update(bytes).digest('hex')}"`;
    const base = {
      'content-type': got.contentType || 'application/octet-stream', 'cache-control': CACHE_CONTROL,
      etag, 'accept-ranges': 'bytes', 'x-sl-box': got.store,
    };
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').map((s) => s.trim().replace(/^W\//, '')).includes(etag)) return done(304, base, null, { key, store: got.store });
    const range = parseRange(req.headers.range, bytes.length);
    if (range === 'bad') return done(416, { ...base, 'content-range': `bytes */${bytes.length}` }, null, { key });
    if (range) {
      const part = bytes.subarray(range.start, range.end + 1);
      return done(206, { ...base, 'content-range': `bytes ${range.start}-${range.end}/${bytes.length}`, 'content-length': String(part.length) },
        part, { key, store: got.store });
    }
    return done(200, { ...base, 'content-length': String(bytes.length) }, bytes, { key, store: got.store, bytes: bytes.length });
  };
}

async function main() {
  const { readMaster, isMasterUnreadable, loadStores } = await import('../lib/master-read.mjs');
  const relay = createRelay({
    controlStores: loadStores({ boxRoot: 'r2/_control' }),
    key: process.env.MASTER_RELAY_KEY,
    readMaster,
    isMasterUnreadable,
    maxWaiting: Number(process.env.MASTER_RELAY_MAX_WAITING) || 16,
    log: (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o })),
  });
  const port = Number(process.env.MASTER_RELAY_PORT) || 8787;
  const bind = process.env.MASTER_RELAY_BIND || '127.0.0.1';
  http.createServer((req, res) => {
    relay(req, res).catch((e) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('relay error\n');
      console.error(`master-relay: ${String(e?.message ?? e).slice(0, 200)}`);
    });
  }).listen(port, bind, () => console.log(`master-relay listening on ${bind}:${port}`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
