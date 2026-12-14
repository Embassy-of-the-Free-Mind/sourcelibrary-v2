/**
 * PRIOR ART: scripts/lib/r2-key.mjs — checks a key's book scope at upload; it never looks at what the key
 * held before. scripts/audit/provenance-writers.mjs — a static check that display writes are marked.
 * scripts/maintenance/backfill-display-marks.mjs — "never overwrites a master" by its own branch logic,
 * for that one script. None keeps the old bytes of a master that is replaced. Looked in scripts/lib,
 * scripts/workers/lib, src/lib (storage.ts) and `git grep frozen/`.
 *
 * master-freeze — a page master is never overwritten unless its old bytes are kept (v2#4406).
 *
 * WHY. A master is the full-resolution copy of a page that we hold ourselves; when the source library
 * changes its URLs or goes down, it is the only one. Several writers replace masters on purpose (a
 * higher-resolution re-fetch, a black-image repair, a re-cut), and every one of them was a single bad
 * run away from replacing good bytes with worse ones and keeping nothing. Derek, 2026-11-21: keep the
 * replaced bytes, forever.
 *
 * THE RULE. Before any write to a master-shaped key that already holds an object, the old bytes are
 * copied to `frozen/<book_id>/<sha256>.<ext>` (content-named, so a second freeze of the same bytes is a
 * no-op), and the copy is read back. The overwrite then goes out with `If-Match: <etag we froze>`, so it
 * can only replace the exact object that was kept; a write to a key that was empty goes out with
 * `If-None-Match: *`. If the copy fails, the write is REFUSED (it throws). `frozen/` sits under a
 * permanent R2 bucket lock rule (set in the Cloudflare dashboard; `scripts/audit/frozen-lock-check.mjs`
 * proves it holds), so nothing, including us, can delete or replace what is there.
 *
 * WHERE IT IS ENFORCED. Not at each call site: there are 130 `new S3Client` in this repo. Importing this
 * module patches `S3Client.prototype.send` once per process, for clients whose endpoint is R2. It is
 * imported by scripts/lib/r2-key.mjs (which every bulk page-image writer already imports for its key
 * guard) and by src/lib/storage.ts (storagePut). scripts/audit/master-freeze-writers.mjs fails CI for a
 * file that writes a master-shaped key and imports neither.
 *
 * Commands covered: PutObject, CopyObject (destination), CreateMultipartUpload (frozen at create; the
 * complete step is not conditional). DeleteObject of a master is NOT covered: no writer deletes masters,
 * and preservation-policy.md governs deletion.
 *
 * Cost: one HEAD (Class B, $0.36/M) per master write; a GET and a PUT (Class A, $4.50/M) per real
 * overwrite, plus the frozen bytes at $0.015/GB-month. Rewriting identical bytes freezes nothing.
 *
 * MOVED MASTERS (#1637). A master folder recorded in scripts/lib/moved-masters.mjs has left R2 for a Storage Box
 * (sl-masters-1 or sl-masters-2). Every write to a master-shaped key, and to a BPH `archive/<book>/` JP2 key, first reads its folder's
 * record (one GET per folder per process, cached); a moved folder REFUSES the write (MovedMasterError). Without
 * this, an R2 404 on a moved master reads as "empty" and the write re-creates it, out of step with the copies.
 */
import { createHash } from 'node:crypto';
import {
  S3Client, PutObjectCommand, CopyObjectCommand, CreateMultipartUploadCommand,
  HeadObjectCommand, GetObjectCommand,
} from '@aws-sdk/client-s3';
import { movedRecordForKey, MovedMasterError } from './moved-masters.mjs';

export const FROZEN_PREFIX = 'frozen/';

const IMG = '(?:jpe?g|png|tiff?|jp2|webp|gif)';
// Book ids are 24-hex Mongo ids, UUIDs, or (old imports) other slugs without a slash.
const MASTER_RES = [
  // archived/<book>/<n>.jpg — the legacy archiver (77% of pages). Holds originals and some display
  // variants at the same shape (r2-storage.md), so all of it is treated as master.
  new RegExp(`^archived/([^/]+)/(?![^/]*-(?:thumb|marked)\\.)[^/]+\\.${IMG}$`, 'i'),
  // archived/<book>-NNNN.jpg — a flat legacy form.
  new RegExp(`^archived/([0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-\\d+\\.${IMG}$`, 'i'),
  // pages/<book>/NNNN-full.jpg — pagePaths().full, the canonical master.
  new RegExp(`^pages/([^/]+)/[^/]*-full\\.${IMG}$`, 'i'),
];

/** The book id a master-shaped key belongs to, or null when the key is not a master. */
export function masterBookId(key) {
  if (typeof key !== 'string') return null;
  const k = key.replace(/^\/+/, '');
  for (const re of MASTER_RES) {
    const m = re.exec(k);
    if (m && m[1] && !/^(?:undefined|null|NaN)$/.test(m[1])) return m[1];
  }
  return null;
}

export const isMasterKey = (key) => masterBookId(key) !== null;

/** BPH JPEG 2000 masters, `archive/<book>/…` (r2-storage.md). Not frozen on overwrite, but never re-created once moved. */
const ARCHIVE_JP2_RE = /^archive\/[^/]+\/[^/]+/;
export const isArchiveMasterKey = (key) => typeof key === 'string' && ARCHIVE_JP2_RE.test(key.replace(/^\/+/, ''));

/** `frozen/<book>/<sha256>.<ext>`: content-named and book-scoped (the r2-key rule holds for it too). */
export function frozenKeyFor(key, sha256) {
  const book = masterBookId(key);
  if (!book) throw new Error(`frozenKeyFor: "${key}" is not a master key`);
  if (!/^[0-9a-f]{64}$/.test(sha256 || '')) throw new Error(`frozenKeyFor: bad sha256 "${sha256}"`);
  const ext = (/\.([a-z0-9]+)$/i.exec(key)?.[1] || 'bin').toLowerCase();
  return `${FROZEN_PREFIX}${book}/${sha256}.${ext}`;
}

const status = (e) => e?.$metadata?.httpStatusCode;
const isMissing = (e) => status(e) === 404 || e?.name === 'NotFound' || e?.name === 'NoSuchKey';
const isPrecondition = (e) => status(e) === 412 || e?.name === 'PreconditionFailed';

async function bodyBytes(body) {
  if (body == null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body.transformToByteArray === 'function') return Buffer.from(await body.transformToByteArray());
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** md5 hex of a body we can read without consuming it, else null (streams). */
function md5Of(body) {
  if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return createHash('md5').update(body).digest('hex');
  }
  return null;
}

/**
 * Keep the object now at `key` under frozen/. `send` is the UNPATCHED send of an R2 client.
 * Returns { state: 'empty' } when there is nothing at the key and its folder was never moved, { state: 'moved',
 * record } when there is nothing because the folder left R2 (#1637), else { state: 'frozen'|'already-frozen'|
 * 'identical', etag, frozenKey? }. Throws when the old bytes could not be kept.
 */
export async function freezeExisting(send, bucket, key, { newBodyMd5 = null, now = new Date() } = {}) {
  let head;
  try {
    head = await send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (e) {
    if (isMissing(e)) {
      const record = await movedRecordForKey(send, bucket, key);
      return record ? { state: 'moved', record } : { state: 'empty' };
    }
    throw e;
  }
  const etag = head.ETag;
  // A single-part R2 ETag is the md5 of the bytes: the same bytes again replace nothing.
  if (newBodyMd5 && etag && etag.replace(/"/g, '') === newBodyMd5) return { state: 'identical', etag };
  const got = await send(new GetObjectCommand({ Bucket: bucket, Key: key, IfMatch: etag }));
  const bytes = await bodyBytes(got.Body);
  if (head.ContentLength != null && bytes.length !== Number(head.ContentLength)) {
    throw new Error(`read ${bytes.length} of ${head.ContentLength} bytes`);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const frozenKey = frozenKeyFor(key, sha256);
  try {
    const fh = await send(new HeadObjectCommand({ Bucket: bucket, Key: frozenKey }));
    if (Number(fh.ContentLength) === bytes.length) return { state: 'already-frozen', etag, frozenKey, sha256 };
    throw new Error(`${frozenKey} exists with ${fh.ContentLength} bytes, not ${bytes.length}`);
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  try {
    await send(new PutObjectCommand({
      Bucket: bucket, Key: frozenKey, Body: bytes, IfNoneMatch: '*',
      ContentType: head.ContentType || 'application/octet-stream',
      ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
      Metadata: { 'original-key': key, 'original-etag': String(etag || '').replace(/"/g, ''), 'frozen-at': now.toISOString(), sha256 },
    }));
  } catch (e) {
    if (!isPrecondition(e)) throw e; // 412: the same bytes were frozen by a concurrent writer
  }
  const back = await send(new HeadObjectCommand({ Bucket: bucket, Key: frozenKey }));
  if (Number(back.ContentLength) !== bytes.length) {
    throw new Error(`read-back of ${frozenKey} is ${back.ContentLength} bytes, not ${bytes.length}`);
  }
  return { state: 'frozen', etag, frozenKey, sha256 };
}

/** Log line sink; tests and quiet callers can replace it. */
export const freezeLog = { write: (line) => console.error(line) };

const MAX_TRIES = 3;

/**
 * Send `command` (a write to master `key`) so that it can only replace an object whose bytes are
 * kept. `send` is the unpatched send.
 */
export async function guardedMasterWrite(send, command, key) {
  const input = command.input;
  const bucket = input.Bucket;
  await refuseIfMoved(send, bucket, key);
  if (command instanceof PutObjectCommand && input.IfNoneMatch === '*') return send(command); // cannot overwrite
  const conditional = command instanceof PutObjectCommand;
  const md5 = conditional ? md5Of(input.Body) : null;
  let lastErr;
  for (let i = 0; i < MAX_TRIES; i++) {
    let f;
    try {
      f = await freezeExisting(send, bucket, key, { newBodyMd5: md5 });
    } catch (e) {
      if (isPrecondition(e)) { lastErr = e; continue; } // the object changed while we read it
      throw new Error(`master-freeze: refusing to overwrite master "${key}": its old bytes could not be kept in ${FROZEN_PREFIX} (${e?.message || e}) (v2#4406)`);
    }
    if (f.state === 'moved') throw new MovedMasterError(key, f.record);
    if (f.state === 'frozen') freezeLog.write(`master-freeze: kept ${key} → ${f.frozenKey}`);
    if (!conditional) return send(command);
    if (f.state === 'empty') input.IfNoneMatch = '*';
    else { delete input.IfNoneMatch; input.IfMatch = f.etag; }
    try {
      return await send(command);
    } catch (e) {
      if (!isPrecondition(e)) throw e;
      // A stream body was read by the refused send; sending it again would write nothing, so refuse instead.
      if (md5 === null) throw new Error(`master-freeze: "${key}" changed between freeze and write, and its new body is a stream that cannot be sent twice; retry the write (v2#4406)`);
      lastErr = e; // someone wrote between our freeze and our write: freeze what is there now
      delete input.IfMatch; delete input.IfNoneMatch;
    }
  }
  throw new Error(`master-freeze: refusing to overwrite master "${key}": it kept changing under ${MAX_TRIES} attempts (${lastErr?.name || lastErr}) (v2#4406)`);
}

/** Throws MovedMasterError when `key`'s folder is recorded as moved out of R2 (#1637). */
export async function refuseIfMoved(send, bucket, key) {
  const record = await movedRecordForKey(send, bucket, key);
  if (record) throw new MovedMasterError(key, record);
}

/** A BPH `archive/` key a command writes, or null: guarded against moved folders only, never frozen. */
export function archiveKeyOf(command) {
  if (command instanceof PutObjectCommand || command instanceof CopyObjectCommand || command instanceof CreateMultipartUploadCommand) {
    const k = command.input?.Key;
    return isArchiveMasterKey(k) ? k : null;
  }
  return null;
}

/** The master key a command writes, or null. */
export function masterKeyOf(command) {
  if (command instanceof PutObjectCommand || command instanceof CopyObjectCommand || command instanceof CreateMultipartUploadCommand) {
    const k = command.input?.Key;
    return isMasterKey(k) ? k : null;
  }
  return null;
}

async function isR2(client) {
  try {
    const ep = typeof client.config?.endpoint === 'function' ? await client.config.endpoint() : client.config?.endpoint;
    const host = ep?.hostname || (typeof ep === 'string' ? ep : '') || '';
    return /\.r2\.cloudflarestorage\.com$/i.test(String(host)) || /r2\.cloudflarestorage\.com/i.test(String(ep?.href || ''));
  } catch { return false; }
}

const INSTALLED = Symbol.for('sourcelibrary.master-freeze.installed');

/**
 * Patch S3Client.prototype.send so every R2 write to a master key goes through guardedMasterWrite.
 * Idempotent. `Client` is injectable for tests.
 */
export function installMasterGuard(Client = S3Client) {
  const proto = Client.prototype;
  if (proto[INSTALLED]) return false;
  const original = proto.send;
  proto.send = async function guardedSend(command, ...rest) {
    const key = masterKeyOf(command);
    const archiveKey = key ? null : archiveKeyOf(command);
    if ((!key && !archiveKey) || !(await isR2(this))) return original.call(this, command, ...rest);
    const send = (c) => original.call(this, c);
    if (archiveKey) {
      await refuseIfMoved(send, command.input.Bucket, archiveKey);
      return original.call(this, command, ...rest);
    }
    return guardedMasterWrite(send, command, key);
  };
  proto[INSTALLED] = true;
  return true;
}

installMasterGuard();
