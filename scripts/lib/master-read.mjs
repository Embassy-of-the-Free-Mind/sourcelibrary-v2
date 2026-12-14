// PRIOR ART: workers/archived-fallback (R2 then the Storage Box relay for images.sourcelibrary.org masters, NOT deployed; it serves
//   browsers and cannot reach the Storage Box or answer S3-API readers). scripts/maintenance/copy-r2-to-storage-box.mjs
//   (#1614) reaches the box over ssh to WRITE and hash, inside one script; its ssh()/run() are copied in shape here,
//   not imported, because that file is a CLI with side effects at import. scripts/lib/erara-fetch.mjs fetchMindingErara
//   is the door every box reader already uses for page images; fetchPageImage wraps it. scripts/lib/moved-masters.mjs
//   is the record of what left R2 (#1637). Looked in scripts/lib, scripts/workers, workers/, `git grep -n "e2\b" scripts/lib`.
/**
 * master-read — one way for our boxes to read a page-image master wherever it is (#1637, parent #1613).
 *
 * Order: R2 → Storage Box `sl-masters-1` → Storage Box `sl-masters-2` (#1818). A store this box has no connection
 * values for is skipped and NAMED as skipped:
 *   R2       R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME from process.env
 *   boxes    the job boxes (gex45, l7a, cloudlayer): /root/.storage-box-masters-ro.env, a READ-ONLY sub-account per
 *            box whose home is the box's `r2/` (STORAGE_BOX_RO_KEY_FILE, STORAGE_BOX_RO_1_USER/_HOST,
 *            STORAGE_BOX_RO_2_USER/_HOST; #1637, Derek 2026-12-08). It wins when present.
 *            Otherwise main's copy accounts: /root/.storage-box-masters.env and /root/.storage-box-masters-2.env
 *            (STORAGE_BOX_MASTERS_USER, _HOST; ssh port 23 with the box's key).
 *   e2       NOT a store. IDrive e2 was cancelled on 2026-12-04 (#1832); it is not loaded, asked or accepted in a
 *            marker (moved-masters.mjs STORES).
 * The box hosts and users are scrubbed from every message (this repo is mirrored publicly).
 *
 *   readMaster(key)            → { bytes, store, contentType, tried }   or throws MasterUnreadableError
 *   fetchPageImage(url, init)  → fetchMindingErara(url, init); on a 404 (or the Worker's 502 `x-sl-store: box-error`)
 *                                for a master on images.sourcelibrary.org, the Storage Boxes. A hit is a 200 Response with `x-sl-store`. A total miss is a 404
 *                                Response with `x-sl-store: none` (callers keep their 404 handling) AFTER the miss is
 *                                logged and counted.
 *
 * A MISS EVERYWHERE is an error naming the key and every store with what it answered. It is counted per box per UTC
 * day in <state dir>/days/YYYY-MM-DD.json (`node scripts/lib/master-read.mjs status`), and when the key's folder is
 * recorded as moved (moved-masters.mjs) AND R2 and the Storage Box(es) it names were each asked and each answered "absent", it
 * PAGES (ntfy, high, once per key per day): that is data loss in progress, not a broken page. A moved key that some
 * store could not answer for (not configured on this box, an error, the deadline) or whose marker could not be read
 * is counted as `unreadable_unsure` and does not page (#1665 findings 1, 2). A never-moved key absent everywhere is today's broken page;
 * scripts/audit/broken-image-reports.mjs is its alarm, and the counter here says how often a lane met one.
 * Served-from-fallback reads are counted too (`fallback.<store>`), so "how often did a box read off R2" has a number.
 *
 * MARKER FIRST (#1665 finding 3). After an R2 miss the only thing asked is the folder's moved-masters marker (one R2
 * GET per folder per process per 10 min). The Storage Boxes are asked ONLY when the marker says the folder was
 * moved; with no marker (every folder, as of 2026-12-03) a master 404 opens no Storage Box session. A marker that cannot be read asks no other store either: the read fails and says why.
 *
 * BOUNDED. Every store call has a timeout (S3 requests: connect 10 s, idle 30 s, and an abort per request; ssh:
 * ConnectTimeout 20 s and a kill at the time left), and the whole read honours a deadline: the caller's `signal`
 * (fetchPageImage passes `init.signal`) and READ_DEADLINE_MS when none is given. A caller whose signal fires gets
 * its abort reason thrown, as fetch() would; a read that runs out of its own deadline fails naming the store not asked.
 *
 * The box allows 10 connections per account and the #1614 copy job uses up to 9: a process holds AT MOST ONE box
 * connection, whatever number of boxStore instances it made (one lock per process), and an ssh failure (exit 255)
 * is retried twice while time is left. A key absent everywhere is not asked again for 10 minutes; a read in which a
 * store or the marker errored is not remembered (#1665 finding 2).
 *
 * Check on a box (no write anywhere): `node --env-file=/root/sourcelibrary/.env.production.local
 *   scripts/lib/master-read.mjs read <key> [--from r2|sl-masters-1|sl-masters-2] [--all-stores] [--box-root r2/_control] [--out <file>]`
 * (--all-stores, implied by --box-root, asks the boxes without consulting the marker: control keys have none.)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { fetchMindingErara } from './erara-fetch.mjs';
import { movedRecordForKey, unitOfKey, unitOfMarkerKey, MOVED_PREFIX } from './moved-masters.mjs';
import { readEnvFile } from './object-copy-helpers.mjs';
import { BOX_NAME, BOX_ROOT, boxPathFor, parseStatOutput, parseStatMtimeOutput } from './storage-box-copy-plan.mjs';
import { ntfyPost } from './ntfy-send.mjs';

export const BOX_ENV_FILE = '/root/.storage-box-masters.env';
export const BOX2_ENV_FILE = '/root/.storage-box-masters-2.env';
/** The read-only sub-accounts on the job boxes (#1637). Their home is the box's `r2/`. */
export const RO_ENV_FILE = '/root/.storage-box-masters-ro.env';
export const BOX2_NAME = 'sl-masters-2';
export const STORE_ORDER = ['r2', BOX_NAME, BOX2_NAME];
/** The slots asked after R2, in order, once a marker says the folder left R2. */
const OTHER_SLOTS = ['box', 'box2'];
const OTHERS = 'the Storage Boxes';
export const ABSENT_TTL_MS = 10 * 60 * 1000;
/** A whole readMaster when the caller passes no signal: R2, the marker and the boxes together. */
export const READ_DEADLINE_MS = 120_000;
/** One S3 request (R2 GET, HEAD, LIST page), on top of the client's connect and idle timeouts. */
export const S3_REQUEST_MS = 60_000;
/** The moved-masters marker GET: a few hundred bytes. */
export const MARKER_TIMEOUT_MS = 15_000;
/** ssh: a kill after this long, or at the deadline when that is sooner. */
export const BOX_TIMEOUT_MS = 120_000;
const S3_HANDLER = { connectionTimeout: 10_000, requestTimeout: 30_000 };
const MAX_MASTER_BYTES = 512 * 1024 * 1024;
/** boxStore.list: subfolder levels below a book folder before it gives up (R2 book folders are one or two deep). */
const MAX_LIST_DEPTH = 6;
const PUBLIC_HOSTS = new Set(['images.sourcelibrary.org']);
try { if (process.env.R2_PUBLIC_URL) PUBLIC_HOSTS.add(new URL(process.env.R2_PUBLIC_URL.trim()).host); } catch { /* not a URL */ }

/** The R2 key of a master URL on our public image host, or null (other hosts, resized proxies, non-master keys). */
export function masterKeyOfUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (!PUBLIC_HOSTS.has(u.host) || u.search) return null;
  let key;
  try { key = u.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent).join('/'); } catch { return null; }
  return unitOfKey(key) ? key : null;
}

export class MasterUnreadableError extends Error {
  constructor(key, tried, moved) {
    const said = tried.map((t) => `${t.store}: ${t.outcome}`).join('; ');
    const where = !moved ? '' : moved.error ? ` — whether its folder ${moved.unit} was moved off R2 is UNKNOWN (marker unreadable)`
      : ` — its folder ${moved.unit} is RECORDED AS MOVED off R2`;
    super(`master-read: no store could serve "${key}"${where} (${said}) (#1637)`);
    this.name = 'MasterUnreadableError';
    this.code = 'MASTER_UNREADABLE';
    this.key = key;
    this.tried = tried;
    this.moved = moved ?? null;
  }
}
export const isMasterUnreadable = (e) => e?.code === 'MASTER_UNREADABLE';

// ── stores ───────────────────────────────────────────────────────────────────
const httpStatus = (e) => e?.$metadata?.httpStatusCode;
const isMissing = (e) => httpStatus(e) === 404 || e?.name === 'NoSuchKey' || e?.name === 'NotFound';

async function bodyBytes(body) {
  if (body == null) return Buffer.alloc(0);
  if (typeof body.transformToByteArray === 'function') return Buffer.from(await body.transformToByteArray());
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** An S3-API store: { name, send, bucket }. GET → { bytes, contentType } | 'absent'; throws on anything else. */
/** An AbortSignal that fires at `ms`, or with `signal`, whichever is first. */
export function boundSignal(signal, ms) {
  const t = AbortSignal.timeout(Math.max(1, ms));
  return signal ? AbortSignal.any([signal, t]) : t;
}

/**
 * `promise`, or a rejection with the signal's reason when `signal` fires first. A store that ignores its signal
 * (a stuck socket, a client without abort support) still cannot hold the caller past its deadline.
 */
export function untilAborted(promise, signal) {
  if (!signal) return promise;
  let onAbort;
  const aborted = new Promise((_, rej) => {
    onAbort = () => rej(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
  });
  aborted.catch(() => {});
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

export function s3Store(name, client, bucket) {
  const sendBounded = (cmd, signal, ms = S3_REQUEST_MS) => {
    const abortSignal = boundSignal(signal, ms);
    return untilAborted(client.send(cmd, { abortSignal }), abortSignal);
  };
  return {
    name,
    bucket,
    /** Every call is bounded: `opts.abortSignal` (if any) and S3_REQUEST_MS. */
    send: (cmd, opts) => sendBounded(cmd, opts?.abortSignal),
    async get(key, { signal } = {}) {
      try {
        const r = await sendBounded(new GetObjectCommand({ Bucket: bucket, Key: key }), signal);
        return { bytes: await bodyBytes(r.Body), contentType: r.ContentType || null };
      } catch (e) {
        if (isMissing(e)) return 'absent';
        throw e;
      }
    },
    /** Every object under `prefix`: [{ key, size, etag }]. */
    async list(prefix) {
      const out = [];
      let ContinuationToken;
      do {
        const r = await sendBounded(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken }));
        for (const o of r.Contents ?? []) out.push({ key: o.Key, size: Number(o.Size), etag: o.ETag });
        ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (ContinuationToken);
      return out;
    },
    async head(key, { signal } = {}) {
      try {
        const r = await sendBounded(new HeadObjectCommand({ Bucket: bucket, Key: key }), signal);
        return { size: Number(r.ContentLength) };
      } catch (e) {
        if (isMissing(e)) return 'absent';
        throw e;
      }
    },
  };
}

function runCapture(cmd, args, { maxBytes, scrub, timeoutMs = BOX_TIMEOUT_MS, signal }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = []; let n = 0, over = false;
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    signal?.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
    p.stdout.on('data', (c) => { n += c.length; if (n > maxBytes) { over = true; p.kill('SIGKILL'); } else out.push(c); });
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', (e) => { clearTimeout(t); resolve({ code: -2, stdout: Buffer.alloc(0), stderr: scrub(e.message) }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code: over ? -1 : code, stdout: Buffer.concat(out), stderr: scrub(Buffer.concat(err).toString()).trim() }); });
  });
}

// ONE Storage Box connection per process (#1665 finding 3). The account allows 10 and the #1614 copy job uses up to
// 9, so the lock is module-wide: two boxStore instances (two loadStores calls) still queue behind each other.
let boxTail = Promise.resolve();
let boxHeld = 0, boxHeldMax = 0;
const abortReason = (signal) => signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' });
function withBoxConnection(fn, signal) {
  const prev = boxTail;
  let release;
  const mine = new Promise((r) => { release = r; });
  boxTail = prev.then(() => mine);
  return (async () => {
    if (signal) {
      let onAbort;
      const aborted = new Promise((_, rej) => {
        onAbort = () => rej(abortReason(signal));
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
      });
      try { await Promise.race([prev, aborted]); } catch (e) { prev.then(release); throw e; } // gave up waiting: pass the turn on
      finally { signal.removeEventListener('abort', onAbort); }
    } else await prev;
    boxHeld += 1; boxHeldMax = Math.max(boxHeldMax, boxHeld);
    try { return await fn(); } finally { boxHeld -= 1; release(); }
  })();
}
/** Test hook: the most box connections this process ever held at once (must be 1). */
export function _boxConnectionsMax({ reset = false } = {}) { const m = boxHeldMax; if (reset) boxHeldMax = 0; return m; }

/**
 * The Storage Box over ssh (restricted shell: `cat` works, no pipes). `exec(remoteCmd, { timeoutMs, signal })` is
 * injectable for tests and must resolve { code, stdout: Buffer, stderr }. One connection per process (above); each
 * call takes `{ signal }` and is killed when it fires or after BOX_TIMEOUT_MS.
 */
export function boxStore({ user, host, root = BOX_ROOT, home = '', keyFile, name = BOX_NAME, exec, retries = 2, backoffMs = 2000 } = {}) {
  // `home`: the box directory the account starts in. '' for the box's main account; 'r2' for a read-only
  // sub-account whose home is r2/ (#1637). Paths sent to the box drop it; keys read back put it back.
  if (home && home !== BOX_ROOT) throw new Error(`box home must be '' or ${BOX_ROOT}, got ${home}`);
  const onBox = (p) => (home ? p.slice(home.length + 1) : p);
  const fromBox = (p) => (home ? `${home}/${p}` : p);
  const scrub = (s) => {
    let t = String(s ?? '');
    if (host) t = t.split(host).join(name);
    if (user) t = t.split(user).join('<box-user>');
    return t;
  };
  const idArgs = keyFile ? ['-i', keyFile, '-o', 'IdentitiesOnly=yes'] : [];
  const run = exec ?? ((remote, o) => runCapture('ssh', ['-p', '23', ...idArgs, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', `${user}@${host}`, remote], { maxBytes: MAX_MASTER_BYTES, scrub, ...o }));
  // One ssh call, bounded by `signal`; retried on exit 255 (ssh itself failed) while the signal has not fired.
  const call = (remote, signal, accept) => withBoxConnection(async () => {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortReason(signal);
      const r = await run(remote, { timeoutMs: BOX_TIMEOUT_MS, signal });
      if (signal?.aborted) throw abortReason(signal);
      const done = accept(r);
      if (done !== undefined) return done;
      if (r.code === 255 && attempt < retries) { await new Promise((res) => setTimeout(res, backoffMs * 2 ** attempt)); continue; }
      throw new Error(`ssh exit ${r.code}: ${scrub(r.stderr).slice(0, 160)}`);
    }
  }, signal);
  const onlyMissing = (stderr) => {
    const lines = String(stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.length > 0 && lines.every((l) => /No such file or directory/.test(l));
  };
  const quoted = (p, what) => { if (p.includes("'")) throw new Error(`${what} cannot be quoted for the box shell`); return p; };
  return {
    name,
    scrub,
    get: (key, { signal } = {}) => {
      const p = quoted(onBox(boxPathFor(key, root)), `key ${key}`);
      return call(`cat '${p}'`, signal, (r) => {
        if (r.code === 0) {
          if (!r.stdout?.length) throw new Error('box returned 0 bytes');
          return { bytes: r.stdout, contentType: null };
        }
        if (/No such file|not found/i.test(r.stderr || '')) return 'absent';
        return undefined; // 255 retried, other codes are cat's own and thrown
      });
    },
    /**
     * Every file under the folder `unit` (`archived/<book>/`), at any depth, as R2's and e2's prefix LISTs are:
     * [{ key, size }]. An absent folder is []. (#1665 finding 5: one level deep, a subfolder read as one "object" the
     * size of a directory entry and the files inside it were missed.) One `stat` per directory, globs only (the
     * restricted shell has no find, pipes or redirects): the glob `<dir>` + `*` names everything in it, the same glob
     * with a trailing slash names only its subdirectories (printed with that slash), which are then listed in turn.
     * Deeper than MAX_LIST_DEPTH throws.
     */
    list: async (unit, { signal } = {}) => {
      const top = quoted(onBox(boxPathFor(`${unit}x`, root)).slice(0, -1), `folder ${unit}`);
      const out = [];
      const walk = async (dir, depth) => {
        if (depth > MAX_LIST_DEPTH) throw new Error(`box folder ${unit} is nested deeper than ${MAX_LIST_DEPTH} levels`);
        // Exit status ignored on purpose: an empty glob makes stat exit 1. What counts is the parsed output.
        const seen = await call(`stat -c '%s|%n' '${dir}'* '${dir}'*/`, signal, (r) => (r.code === 255 ? undefined
          : parseStatOutput(r.stdout?.toString())));
        const subdirs = [...seen.keys()].filter((p) => p.endsWith('/'));
        const isDir = new Set(subdirs.map((p) => p.slice(0, -1)));
        for (const [p, size] of seen) {
          if (!p.endsWith('/') && !isDir.has(p) && p.startsWith(`${dir}`)) out.push({ key: fromBox(p).slice(root.length + 1), size });
        }
        for (const d of subdirs.sort()) await walk(quoted(d, `folder ${d}`), depth + 1);
      };
      await walk(top, 0);
      return out;
    },
    /**
     * list() for many folders at once, with each file's modification time (#2282): one `stat -c '%s|%Y|%n'` call
     * covers a group of folders (`'<dir>'* '<dir>'*\/` per folder, the same globs list() sends), so a daily audit of
     * ~20,000 folders makes hundreds of calls, not tens of thousands. Groups are cut at `maxFiles` expected files
     * (`expect`: Map unit → count; the box's shell refuses an argument list near 14,000 names, GLOB_MAX_FILES) and
     * `maxFolders` folders. Returns Map(unit → [{ key, size, mtime }]) (mtime in seconds); an absent folder is [].
     * One connection, as every call here. An ssh failure throws (the audit reads that as "could not run").
     */
    listMany: async (units, { expect = new Map(), maxFiles = 5000, maxFolders = 40, signal } = {}) => {
      const out = new Map(units.map((u) => [u, []]));
      const tops = units.map((u) => ({ unit: u, dir: quoted(onBox(boxPathFor(`${u}x`, root)).slice(0, -1), `folder ${u}`) }));
      const groups = [];
      let g = [], n = 0;
      for (const t of tops) {
        const k = Math.max(1, Number(expect.get(t.unit)) || 1);
        if (g.length && (n + k > maxFiles || g.length >= maxFolders)) { groups.push(g); g = []; n = 0; }
        g.push(t); n += k;
      }
      if (g.length) groups.push(g);
      // Every path the box prints starts with one of the folders asked for; index them by their unit's top folder
      // (`<root>/<prefix>/<id>/`) so a 20,000-folder run is not a scan per file.
      const byTop = new Map(tops.map((t) => [t.dir, t]));
      const depths = [...new Set(tops.map((t) => t.dir.split('/').length - 1))];
      const unitOfDir = (p) => {
        const parts = p.split('/');
        for (const k of depths) { const t = parts.length > k && byTop.get(`${parts.slice(0, k).join('/')}/`); if (t) return t; }
        return undefined;
      };
      let level = groups;
      for (let depth = 0; level.length; depth++) {
        if (depth > MAX_LIST_DEPTH) throw new Error(`a box folder is nested deeper than ${MAX_LIST_DEPTH} levels`);
        const next = [];
        for (const grp of level) {
          const globs = grp.map((t) => `'${t.dir}'* '${t.dir}'*/`).join(' ');
          // A glob that matched nothing leaves a "No such file" line and exit 1: that folder is empty or absent. A call
          // killed at the timeout or the size cap (code null / -1) is not an answer, whatever its stderr says. Any
          // other complaint (a refused or over-long argument list, a permission error) is not an answer, so it throws,
          // and the audit reads it as could-not-run, never as N folders gone empty (#2282 review).
          const seen = await call(`stat -c '%s|%Y|%n' ${globs}`, signal, (r) => (r.code === 0 || (r.code === 1 && onlyMissing(r.stderr))
            ? parseStatMtimeOutput(r.stdout?.toString()) : undefined));
          const subdirs = [...seen.keys()].filter((p) => p.endsWith('/'));
          const isDir = new Set(subdirs.map((p) => p.slice(0, -1)));
          for (const [p, { size, mtime }] of seen) {
            if (p.endsWith('/') || isDir.has(p)) continue;
            const t = unitOfDir(p);
            if (t) out.get(t.unit).push({ key: fromBox(p).slice(root.length + 1), size, mtime });
          }
          for (const d of subdirs.sort()) {
            const t = unitOfDir(d);
            if (t) next.push({ unit: t.unit, dir: quoted(d, `folder ${d}`) });
          }
        }
        level = [];
        for (let i = 0; i < next.length; i += maxFolders) level.push(next.slice(i, i + maxFolders));
      }
      return out;
    },
    head: (key, { signal } = {}) => {
      const p = quoted(onBox(boxPathFor(key, root)), `key ${key}`);
      return call(`stat -c %s '${p}'`, signal, (r) => {
        const size = Number(String(r.stdout ?? '').trim());
        if (r.code === 0 && Number.isFinite(size) && size > 0) return { size };
        if (r.code === 0) throw new Error('box stat gave no size');
        if (/No such file|not found/i.test(r.stderr || '')) return 'absent';
        return undefined;
      });
    },
  };
}

/**
 * Which stores this box can reach. Never throws for a missing file: the store is then { name, skip: why }.
 * Files are read here and nowhere else; their values never reach a message.
 */
export function loadStores({ env = process.env, boxEnvFile = BOX_ENV_FILE, box2EnvFile = BOX2_ENV_FILE, roEnvFile = RO_ENV_FILE, boxRoot = BOX_ROOT } = {}) {
  boxPathFor('x', boxRoot); // r2, or a control root under it: a throw before any connection

  const out = {};
  if (env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET_NAME) {
    out.r2 = s3Store('r2', new S3Client({
      region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
      requestHandler: S3_HANDLER,
    }), env.R2_BUCKET_NAME);
  } else out.r2 = { name: 'r2', skip: 'not configured on this box (R2_* not in env)' };

  // The read-only sub-accounts (job boxes) win; main falls back to its copy accounts' files.
  const ro = fs.existsSync(roEnvFile) ? readEnvFile(roEnvFile) : null;
  const boxFrom = (slot, n, name, file) => {
    if (ro) {
      const user = ro[`STORAGE_BOX_RO_${n}_USER`], host = ro[`STORAGE_BOX_RO_${n}_HOST`], keyFile = ro.STORAGE_BOX_RO_KEY_FILE;
      if (user && host && keyFile) return boxStore({ name, user, host, keyFile, home: BOX_ROOT, root: boxRoot });
      return { name, skip: `not configured on this box (${roEnvFile} lacks STORAGE_BOX_RO_${n}_USER/_HOST or STORAGE_BOX_RO_KEY_FILE)` };
    }
    const b = fs.existsSync(file) ? readEnvFile(file) : null;
    if (b?.STORAGE_BOX_MASTERS_USER && b?.STORAGE_BOX_MASTERS_HOST) {
      return boxStore({ name, user: b.STORAGE_BOX_MASTERS_USER, host: b.STORAGE_BOX_MASTERS_HOST, root: boxRoot });
    }
    return { name, skip: `not configured on this box (${b ? `${file} lacks USER/HOST` : `no ${file} (and no ${roEnvFile})`})` };
  };
  out.box = boxFrom('box', 1, BOX_NAME, boxEnvFile);
  out.box2 = boxFrom('box2', 2, BOX2_NAME, box2EnvFile);
  return out;
}

let defaultStores = null;
const stores0 = () => (defaultStores ??= loadStores());

// ── the counter ──────────────────────────────────────────────────────────────
export function masterReadStateDir(env = process.env) {
  if (env.MASTER_READ_DIR) return env.MASTER_READ_DIR;
  for (const d of ['/var/lib/sourcelibrary/master-read', path.join(os.homedir(), '.sourcelibrary', 'master-read')]) {
    try { fs.mkdirSync(path.join(d, 'days'), { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch { /* next */ }
  }
  return path.join(os.tmpdir(), 'master-read');
}
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const emptyDay = (date) => ({ date, fallback: {}, unreadable: 0, unreadable_moved: 0, unreadable_unsure: 0, keys: [], paged: [] });

/** Read-modify-write today's count file. Best effort: a count failure never fails a read. Returns the new day. */
export function bumpMasterDay(edit, { dir = masterReadStateDir(), now = Date.now() } = {}) {
  try {
    const f = path.join(dir, 'days', `${dayKey(now)}.json`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    let day;
    try { day = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { day = emptyDay(dayKey(now)); }
    edit(day);
    const t = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(t, JSON.stringify(day, null, 1));
    fs.renameSync(t, f);
    return day;
  } catch { return null; }
}
export function masterDay(date = dayKey(Date.now()), { dir = masterReadStateDir() } = {}) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'days', `${date}.json`), 'utf8')); } catch { return emptyDay(date); }
}

const callerOf = () => (process.argv[1] ? path.basename(process.argv[1]) : 'node');

async function recordUnreadable(err, { dir, now, notify }) {
  let firstToday = false;
  bumpMasterDay((d) => {
    d.unreadable += 1;
    if (err.moved) d.unreadable_moved += 1;
    if (err.moved && err.unsure) d.unreadable_unsure = (d.unreadable_unsure ?? 0) + 1;
    if (d.keys.length < 100 && !d.keys.some((k) => k.key === err.key)) d.keys.push({ key: err.key, moved: !!err.moved, unsure: !!err.unsure, caller: callerOf(), tried: err.tried });
    // Pages only a SURE loss: moved, and every store answered absent (#1665 finding 1).
    if (err.moved && !err.unsure && !d.paged.includes(err.key)) { d.paged.push(err.key); firstToday = true; }
  }, { dir, now });
  if (!firstToday) return;
  const body = `${err.message}. Caller ${callerOf()} on ${os.hostname()}. A master recorded as moved off R2 that no store serves is data loss in progress: check scripts/audit/moved-masters-agree.mjs and the Storage Box before anything else is deleted.`;
  try {
    await (notify ?? ((b) => ntfyPost(null, { method: 'POST', headers: { Title: 'moved master unreadable from every store', Priority: 'high', Tags: 'rotating_light' }, body: b, signal: AbortSignal.timeout(15_000) })))(body, err);
  } catch { /* the count is kept; a failed page must not turn into a failed read */ }
}

// ── reads ────────────────────────────────────────────────────────────────────
const absentUntil = new Map();

/**
 * Read `key` from the first store that has it: R2; then, only when its folder's marker says it was moved off R2, the
 * Storage Boxes (#1665 finding 3).
 * @param {string} key  an R2 key (validated as a plain key; any prefix may be read, only master folders can be moved)
 * @param {{ stores?: object, skipR2?: string, from?: string, allStores?: boolean, signal?: AbortSignal,
 *           deadlineMs?: number, now?: number, dir?: string, notify?: Function }} [opts]
 *   skipR2: why R2 was not asked (the caller just had its 404); from: ask only this store (checks); allStores: ask the
 *   boxes without the marker (live checks with control keys, which have none); signal: the caller's deadline;
 *   its abort reason is thrown, as fetch() does. deadlineMs: this read's own deadline (READ_DEADLINE_MS).
 */
export async function readMaster(key, opts = {}) {
  boxPathFor(key); // a plain key or a throw, before any store is asked
  const stores = opts.stores ?? stores0();
  const now = opts.now ?? Date.now();
  const tried = [];
  // What each store answered: 'absent', 'error' (an error or the deadline) or 'skipped' (not configured, not asked).
  // A page needs every store to have answered 'absent'; the absence cache needs no 'error' (#1665 findings 1, 2).
  const heard = {};
  const cached = absentUntil.get(key);
  if (!opts.from && cached && cached.until > now) throw cached.err;

  const deadline = boundSignal(opts.signal, opts.deadlineMs ?? READ_DEADLINE_MS);
  const callerAborted = () => opts.signal?.aborted;
  const ask = async (slot) => {
    const s = stores[slot];
    const name = s?.name ?? slot;
    if (!s || s.skip) { heard[slot] = 'skipped'; tried.push({ store: name, outcome: s?.skip ?? 'not configured' }); return null; }
    if (deadline.aborted) { heard[slot] = 'error'; tried.push({ store: name, outcome: 'not asked: the read deadline passed' }); return null; }
    let got;
    try { got = await untilAborted(s.get(key, { signal: deadline }), deadline); } catch (e) {
      if (callerAborted()) throw abortReason(opts.signal);
      const why = deadline.aborted ? 'the read deadline passed' : (e?.name && e.name !== 'Error' ? `${e.name} ${e.message}` : e?.message ?? e);
      heard[slot] = 'error';
      tried.push({ store: name, outcome: `error: ${(s.scrub ?? String)(why).slice(0, 200)}` });
      return null;
    }
    if (got === 'absent') { heard[slot] = 'absent'; tried.push({ store: name, outcome: 'absent' }); return null; }
    if (slot !== 'r2') bumpMasterDay((d) => { d.fallback[name] = (d.fallback[name] ?? 0) + 1; }, { dir: opts.dir, now });
    return { key, bytes: got.bytes, store: name, contentType: got.contentType || contentTypeOf(key), tried };
  };
  const want = (slot) => !opts.from || opts.from === slot || opts.from === (stores[slot]?.name ?? slot);

  if (want('r2')) {
    if (opts.skipR2) {
      // The caller's own R2 answer: a 404 ("absent (404)") counts as absent, anything else as not asked.
      heard.r2 = /^absent\b/.test(String(opts.skipR2)) ? 'absent' : 'skipped';
      tried.push({ store: stores.r2?.name ?? 'r2', outcome: opts.skipR2 });
    }
    else { const got = await ask('r2'); if (got) return got; }
  }

  // The marker decides whether the boxes are asked at all. --from and allStores (named checks) skip it.
  let moved = null;
  let others = !!(opts.from || opts.allStores);
  if (!others) {
    const r2 = stores.r2;
    if (!unitOfKey(key)) {
      tried.push({ store: 'moved-masters', outcome: `not a movable folder: ${OTHERS} not asked` });
    } else if (!r2 || r2.skip || !r2.send) {
      tried.push({ store: 'moved-masters', outcome: `unknown (no R2 connection): ${OTHERS} not asked` });
    } else if (deadline.aborted) {
      heard.marker = 'error';
      tried.push({ store: 'moved-masters', outcome: `not asked: the read deadline passed; ${OTHERS} not asked` });
    } else {
      const markerSignal = boundSignal(deadline, MARKER_TIMEOUT_MS);
      try {
        moved = await untilAborted(movedRecordForKey((c) => r2.send(c, { abortSignal: markerSignal }), r2.bucket, key), markerSignal);
      } catch (e) {
        if (callerAborted()) throw abortReason(opts.signal);
        // A damaged marker or no answer: moved is UNKNOWN. Counted (unreadable_unsure), never paged and never cached
        // (#1665 finding 2): an R2 outage is not data loss. No other store is asked: only a marker that SAYS moved
        // opens a Storage Box connection.
        heard.marker = 'error';
        moved = { unit: unitOfKey(key) ?? key, moved_at: 'unknown', stores: {}, error: e.message };
        tried.push({ store: 'moved-masters', outcome: `error: ${String(e.message).slice(0, 160)}; ${OTHERS} not asked` });
      }
      if (moved && !moved.error) others = true;
      else if (!moved) tried.push({ store: 'moved-masters', outcome: `folder not recorded as moved: ${OTHERS} not asked` });
    }
  }
  if (others) {
    for (const slot of OTHER_SLOTS) {
      // A slot the stores object does not have is not a store here.
      if (!stores[slot]) continue;
      if (!want(slot)) continue;
      const got = await ask(slot);
      if (got) return got;
    }
  }

  const err = new MasterUnreadableError(key, tried, moved);
  // Sure only when R2 and every store the marker names as holding the folder were each asked and each answered
  // absent (#1665 finding 1; a folder leaves R2 with ONE checked Storage Box copy, #1832). A moved master that such a
  // store could not be asked for (not configured on this box, an error, the deadline) is counted, not paged.
  err.unsure = !!moved && !sureAbsent(moved, heard, stores);
  if (!opts.from) {
    // Remembered only when nothing errored: a transient R2 or marker error is asked again next time (#1665 finding 2).
    if (!Object.values(heard).includes('error')) absentUntil.set(key, { until: now + ABSENT_TTL_MS, err });
    await recordUnreadable(err, { dir: opts.dir, now, notify: opts.notify });
  }
  throw err;
}

/** R2 and every store the marker names (by store name) answered 'absent'. A marker naming no store is never sure. */
function sureAbsent(moved, heard, stores) {
  if (heard.r2 !== 'absent') return false;
  const named = Object.keys(moved?.stores ?? {});
  if (!named.length) return false;
  const slotOf = (n) => OTHER_SLOTS.find((s) => (stores[s]?.name ?? s) === n || s === n);
  return named.every((n) => { const slot = slotOf(n); return !!slot && heard[slot] === 'absent'; });
}

export function contentTypeOf(key) {
  const ext = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff', jp2: 'image/jp2', gif: 'image/gif' }[ext] ?? 'application/octet-stream';
}

/**
 * fetch() for a page image, as fetchMindingErara does, plus: a 404 for a master on our public image host is asked
 * of the Storage Boxes. Every other answer, host or method is returned untouched.
 */
export async function fetchPageImage(url, init = {}, opts = {}) {
  const res = await fetchMindingErara(url, init, opts);
  // A 404, or the archived-fallback Worker's 502 `x-sl-store: box-error` (R2 missed and the Worker could not ask its
  // Storage Box relay: slow, down, or refused; `e2-error` is the label of the Worker before #1613 step 3). Both mean R2
  // does not hold the master, so the box's own route to the Storage Boxes is asked (#1665). Other 5xx: untouched.
  const workerE2Error = res.status === 502 && ['box-error', 'e2-error'].includes(res.headers.get('x-sl-store'));
  if (res.status !== 404 && !workerE2Error) return res;
  const method = (init.method ?? 'GET').toUpperCase();
  const key = method === 'GET' ? masterKeyOfUrl(url) : null;
  if (!key) return res;
  try {
    // The caller's deadline (init.signal) bounds the fallback too (#1665 finding 3).
    const got = await readMaster(key, { ...opts, signal: init.signal ?? opts.signal,
      skipR2: workerE2Error ? `absent (502 ${res.headers.get('x-sl-store')} from the public host: R2 missed)` : 'absent (404 from the public host)' });
    res.body?.cancel().catch(() => {});
    return new Response(got.bytes, { status: 200, headers: { 'content-type': got.contentType, 'content-length': String(got.bytes.length), 'x-sl-store': got.store } });
  } catch (e) {
    if (!isMasterUnreadable(e)) throw e;
    console.error(e.message);
    // The Worker's 502 goes back as it came (callers treat it as a transient failure, as before); a 404 stays a 404.
    if (workerE2Error) return res;
    return new Response(null, { status: 404, statusText: 'Not Found', headers: { 'x-sl-store': 'none', 'x-sl-master-unreadable': '1' } });
  }
}

// ── for audits and alarms ────────────────────────────────────────────────────
/**
 * Every marker under `moved-masters/` in R2, from one LIST (at most one page per 1,000 folders):
 * { units: Set of folders, unmapped: [marker keys that name no movable folder] }, or null when this box has no R2
 * connection (the caller must then say "unknown", not 0). An unmapped marker (`moved-masters/pages/…` since `pages/`
 * left MOVABLE_PREFIXES, #1665) is not dropped: moved-masters-agree reports each one.
 */
export async function listMovedMarkers({ stores = stores0() } = {}) {
  const r2 = stores.r2;
  if (!r2 || r2.skip || !r2.send) return null;
  const units = new Set(), unmapped = [], etags = new Map();
  let ContinuationToken;
  do {
    const r = await r2.send(new ListObjectsV2Command({ Bucket: r2.bucket, Prefix: MOVED_PREFIX, ContinuationToken }));
    for (const o of r.Contents ?? []) {
      const u = unitOfMarkerKey(o.Key);
      if (u) { units.add(u); if (o.ETag) etags.set(u, o.ETag); } else unmapped.push(o.Key);
    }
    ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return { units, unmapped, etags };
}

/** The folders recorded as moved: a Set, or null without R2 (see listMovedMarkers). */
export async function listMovedUnits(opts = {}) {
  return (await listMovedMarkers(opts))?.units ?? null;
}

/**
 * For an audit that met a miss on `key`: null when its folder is not in `movedUnits` (an ordinary miss, judged as
 * before); otherwise { store, size, tried } naming the other store that HOLDS it (HEAD/stat, no bytes), or
 * { store: null, tried } when none does — moved and absent, which the caller must page on.
 *
 * One exception, with proof (#2371): { store: null, neverHeld: { store, objects } } when every store answered
 * absent AND the box the marker names holds the folder whole (the marker's object count and bytes). The name was
 * then never one of the folder's objects: an audit built it from a page number (a split book has more pages than
 * scans). That is the ordinary miss it was before the move, and callers must not page on it.
 */
export async function movedVerdict(key, { movedUnits, stores = stores0() } = {}) {
  const unit = unitOfKey(key);
  if (!unit || !movedUnits?.has(unit)) return null;
  const tried = [];
  for (const slot of OTHER_SLOTS) {
    if (!stores[slot]) continue;
    const s = stores[slot];
    const name = s?.name ?? slot;
    if (!s || s.skip || !s.head) { tried.push({ store: name, outcome: s?.skip ?? 'not configured' }); continue; }
    try {
      const h = await s.head(key);
      if (h !== 'absent') return { store: name, size: h.size, tried };
      tried.push({ store: name, outcome: 'absent' });
    } catch (e) { tried.push({ store: name, outcome: `error: ${(s.scrub ?? String)(e?.message ?? e).slice(0, 160)}` }); }
  }
  // unsure: a store errored or could not be asked from this box, rather than answering "absent". Still a page (a
  // moved master nobody can confirm is a moved master nobody can serve), but its text must say so.
  const unsure = tried.some((t) => t.outcome !== 'absent');
  if (!unsure) {
    const neverHeld = await folderWholeWithout(unit, key, stores);
    if (neverHeld) return { store: null, tried, unsure: false, neverHeld };
  }
  return { store: null, tried, unsure };
}

/**
 * Proof that `key` was never one of the objects of the moved folder `unit` (#2371): { store, objects } when a box
 * the marker names lists exactly the marker's object count and bytes and `key` is not among them; otherwise null.
 * Null is the safe answer and every doubt gives it: no R2 here, a marker that is missing or does not validate, a box
 * that errors, a folder that is short or long by one object or one byte. The caller then pages as before.
 */
async function folderWholeWithout(unit, key, stores) {
  const r2 = stores.r2;
  if (!r2 || r2.skip || !r2.send) return null;
  let rec;
  try { rec = await movedRecordForKey(r2.send, r2.bucket, key); } catch { return null; }
  if (!rec) return null;
  for (const name of Object.keys(rec.stores ?? {})) {
    const s = OTHER_SLOTS.map((slot) => stores[slot]).find((x) => x && !x.skip && x.list && x.name === name);
    if (!s) continue;
    try {
      const held = await s.list(unit);
      const bytes = held.reduce((n, o) => n + o.size, 0);
      if (held.length === rec.objects && bytes === rec.bytes && !held.some((o) => o.key === key)) return { store: name, objects: held.length };
    } catch { /* a box that cannot be listed proves nothing */ }
  }
  return null;
}

/**
 * An audit's label for a master whose PUBLIC URL did not answer 200 (#1665 finding 4). Held in the Storage Box or e2
 * is NOT present for a reader: readers reach a moved master only through a route that answers 200 (the Worker's
 * `x-sl-store: e2`), and this one did not. So it stays failing, as `moved-held-not-served`. In no store is
 * `moved-absent` (sure: every store asked answered absent; pages) or `moved-absent-unsure` (a store errored or was
 * not configured; counted, never paged). `moved-never-held` (`neverHeld` set): the box holds the folder whole and
 * this name was never in it, so it is no loss (#2371). null: the folder is not recorded as moved, an ordinary miss.
 */
export async function movedMissLabel(key, { movedUnits, stores } = {}) {
  const v = await movedVerdict(key, { movedUnits, stores });
  if (!v) return null;
  if (v.store) return { label: 'moved-held-not-served', store: v.store, size: v.size, tried: v.tried, sure: true };
  // The folder is whole on its box and never held this name (#2371): reported, never a loss.
  if (v.neverHeld) return { label: 'moved-never-held', store: null, tried: v.tried, sure: true, neverHeld: v.neverHeld };
  return { label: v.unsure ? 'moved-absent-unsure' : 'moved-absent', store: null, tried: v.tried, sure: !v.unsure };
}

/** Test hook: forget cached stores and absences. */
export function _resetMasterRead({ stores = null } = {}) { defaultStores = stores; absentUntil.clear(); }

// ── CLI ──────────────────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, key] = process.argv.slice(2);
  const opt = (k) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : undefined; };
  // --box-root r2/_control[/…]: read the box from a control folder (live checks with control keys, #1637).
  if (opt('--box-root')) defaultStores = loadStores({ boxRoot: opt('--box-root') });
  if (cmd === 'status') {
    console.log(JSON.stringify(masterDay(opt('--date')), null, 1));
  } else if (cmd === 'stores') {
    for (const s of Object.values(stores0())) console.log(`${s.name}: ${s.skip ?? 'configured'}`);
  } else if (cmd === 'read' && key) {
    try {
      // --box-root (a control folder, never marked) and --all-stores ask the boxes without the marker.
      const got = await readMaster(key, { from: opt('--from'), allStores: !!opt('--box-root') || process.argv.includes('--all-stores') });
      const { createHash } = await import('node:crypto');
      console.log(`${got.store} ${got.bytes.length} bytes md5 ${createHash('md5').update(got.bytes).digest('hex')} (${got.tried.map((t) => `${t.store}: ${t.outcome}`).join('; ') || 'first store'})`);
      if (opt('--out')) fs.writeFileSync(opt('--out'), got.bytes);
    } catch (e) { console.error(e.message); process.exit(1); }
  } else {
    console.error('usage: master-read.mjs status [--date YYYY-MM-DD] | stores | read <key> [--from r2|sl-masters-1|sl-masters-2] [--all-stores] [--box-root r2/_control[/…]] [--out file]');
    process.exit(2);
  }
}
