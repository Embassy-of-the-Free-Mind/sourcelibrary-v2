/**
 * PRIOR ART: scripts/lib/e2-copy-plan.mjs and scripts/lib/storage-box-copy-plan.mjs — the copy ledgers (#163,
 * #1614) record what was COPIED, per book folder with a fingerprint, in JSONL files on main; nothing reads them
 * outside the copy jobs, and a copy is not a move. scripts/lib/master-freeze.mjs keeps the old bytes of an
 * overwritten master; it had no notion of a master that lives in another store. workers/archived-fallback answers
 * an R2 miss from e2 without any record. Looked in scripts/lib, src/lib, workers/ and `git grep -i "tombstone\|left R2"`.
 *
 * moved-masters — the one record of which page-image master folders have left R2 (#1637, parent #1613).
 *
 * THE RECORD. One small JSON object per moved folder, in R2 itself:
 *   R2 unit `archived/<book>/`  →  marker `moved-masters/archived/<book>.json`
 * The unit is the folder the Storage Box ledgers use. Its body names the fingerprint (sha256 of the sorted
 * "key size etag" lines, object-copy-helpers.mjs fingerprintOf) of the bytes that left, and the Storage Box(es)
 * verified to hold exactly those bytes: at least one of STORES (`sl-masters-1`, `sl-masters-2`). A folder leaves R2
 * with ONE checked Storage Box copy (the layout of #1832: IDrive e2 is cancelled, Glacier holds tier-0 only).
 * A folder is moved whole or not at all.
 *
 * WHY R2 AND NOT MONGO. The two places that must consult it already hold an R2 client and nothing else:
 * master-freeze patches S3Client.send in every script and inside storagePut on Vercel, and the box read helper
 * (master-read.mjs) starts from an R2 miss. A marker GET uses the client they have. No field on books/pages.
 *
 * WHO WRITES IT. Only the future R2 delete tool, through writeMovedRecord(). Its contract: write the marker
 * (If-None-Match: *), read it back, wait at least MOVE_SETTLE_MS (longer than any reader's negative cache), then
 * delete the folder's objects. Never the other order. tests/unit/moved-masters.test.ts fails if any other file
 * imports writeMovedRecord or writes under `moved-masters/`. As of 2026-12-03 the record is EMPTY.
 *
 * WHO READS IT.
 *   - master-freeze: every write to a master-shaped key (and BPH `archive/` keys) checks its folder; a moved folder
 *     refuses the write, and an R2 404 there means "moved", never "empty".
 *   - master-read.mjs (our boxes): only after an R2 miss, to tell "moved" from "never had it".
 *   - scripts/audit/moved-masters-agree.mjs: lists every marker and checks the stores agree.
 *   Site readers never read it directly: they go through images.sourcelibrary.org/archived/*, which the
 *   archived-fallback Worker answers from R2, then the Storage Box relay (scripts/workers/master-relay.mjs, #1966).
 *
 * Cost: one GET (Class B, $0.36/M) per folder per process; a hit is cached for good, a miss for NEGATIVE_TTL_MS.
 */
import { GetObjectCommand, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

export const MOVED_PREFIX = 'moved-masters/';
/**
 * Prefixes whose book folders can be recorded as moved. NOT `pages/` (#1665): its display keys stay on R2, and no
 * route serves a moved `pages/` key (the archived-fallback Worker routes archived/, archive/, books/ and uploads/,
 * never pages/; the boxes' fetchPageImage keys on this list). The writer refuses a `pages/` unit (markerKeyFor), and moved-masters-agree reports any marker
 * under `moved-masters/pages/` that is found anyway.
 */
export const MOVABLE_PREFIXES = ['archived/', 'archive/'];
/**
 * The store names a record may carry: the two Hetzner Storage Boxes (#1614, #1818). They are named, never addressed
 * (their hosts are not in this repo). IDrive e2 is not a store: it was cancelled on 2026-12-04 (#1832), and a marker
 * naming it is refused. A record names at least one of these, each verified at the record's fingerprint.
 */
export const STORES = ['sl-masters-1', 'sl-masters-2'];
/** How long a reader may believe "not moved". The delete tool waits longer than this after writing a marker. */
export const NEGATIVE_TTL_MS = 10 * 60 * 1000;
export const MOVE_SETTLE_MS = 15 * 60 * 1000;

const BAD_SEGMENT = /^(?:|undefined|null|NaN|\.|\.\.)$/;

/**
 * The book folder (ledger unit) a key belongs to, or null when the key cannot be in a moved folder.
 * `archived/<book>/7.jpg` → `archived/<book>/`. Flat keys (`archived/<book>-0007.jpg`) have no folder: the copies
 * never took them, so they are never moved.
 */
export function unitOfKey(key) {
  if (typeof key !== 'string') return null;
  const parts = key.replace(/^\/+/, '').split('/');
  if (parts.length < 3) return null;
  const prefix = `${parts[0]}/`;
  if (!MOVABLE_PREFIXES.includes(prefix) || BAD_SEGMENT.test(parts[1]) || !parts[parts.length - 1]) return null;
  return `${prefix}${parts[1]}/`;
}

/** `archived/<book>/` → `moved-masters/archived/<book>.json`. Throws on anything that is not a unit. */
export function markerKeyFor(unit) {
  if (typeof unit !== 'string' || !unit.endsWith('/') || unitOfKey(`${unit}x`) !== unit) {
    throw new Error(`moved-masters: not a book folder: ${JSON.stringify(unit)}`);
  }
  return `${MOVED_PREFIX}${unit.slice(0, -1)}.json`;
}

/** `moved-masters/archived/<book>.json` → `archived/<book>/`, or null. */
export function unitOfMarkerKey(markerKey) {
  if (typeof markerKey !== 'string' || !markerKey.startsWith(MOVED_PREFIX) || !markerKey.endsWith('.json')) return null;
  const unit = `${markerKey.slice(MOVED_PREFIX.length, -'.json'.length)}/`;
  return unitOfKey(`${unit}x`) === unit ? unit : null;
}

/**
 * The shape every marker must have. Throws with the first thing wrong. `r2Fingerprint`, when given, must equal the
 * record's (the writer passes R2's fingerprint at write time, so a marker can only name bytes R2 still held).
 */
export function validateMovedRecord(rec, { r2Fingerprint } = {}) {
  const fail = (why) => { throw new Error(`moved-masters: invalid record for ${rec?.unit ?? '?'}: ${why}`); };
  if (!rec || typeof rec !== 'object') fail('not an object');
  markerKeyFor(rec.unit);
  if (!/^[0-9a-f]{64}$/.test(rec.fingerprint ?? '')) fail('fingerprint is not a sha256');
  if (!(Number.isInteger(rec.objects) && rec.objects > 0)) fail('objects must be a positive integer');
  if (!(Number.isFinite(rec.bytes) && rec.bytes > 0)) fail('bytes must be positive');
  if (!rec.tool || typeof rec.tool !== 'string') fail('tool is required');
  if (Number.isNaN(Date.parse(rec.moved_at ?? ''))) fail('moved_at is not a date');
  if (!rec.stores || typeof rec.stores !== 'object' || Array.isArray(rec.stores)) fail('stores is missing');
  const named = Object.keys(rec.stores);
  if (!named.length) fail(`names no store: a folder leaves R2 only when a Storage Box (${STORES.join(' or ')}) holds it`);
  for (const s of named) {
    if (!STORES.includes(s)) fail(`unknown store ${s} (stores: ${STORES.join(', ')}; e2 was cancelled, #1832)`);
    const st = rec.stores[s];
    if (st?.fingerprint !== rec.fingerprint) fail(`store ${s} verified fingerprint ${st?.fingerprint}, not ${rec.fingerprint}`);
    if (Number.isNaN(Date.parse(st.verified_at ?? ''))) fail(`store ${s} has no verified_at`);
  }
  if (r2Fingerprint !== undefined && r2Fingerprint !== rec.fingerprint) fail(`R2 now lists fingerprint ${r2Fingerprint}`);
  return rec;
}

export class MovedMasterError extends Error {
  constructor(key, record, what = 'write') {
    super(`moved-masters: refusing to ${what} "${key}": its folder ${record.unit} left R2 at ${record.moved_at} and is held in ${Object.keys(record.stores).join(' and ')} (marker ${markerKeyFor(record.unit)}; #1637)`);
    this.name = 'MovedMasterError';
    this.code = 'MASTER_MOVED';
    this.key = key;
    this.record = record;
  }
}
export const isMovedMaster = (e) => e?.code === 'MASTER_MOVED';

const status = (e) => e?.$metadata?.httpStatusCode;
const isMissing = (e) => status(e) === 404 || e?.name === 'NotFound' || e?.name === 'NoSuchKey';

async function bodyText(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (typeof body.transformToString === 'function') return body.transformToString();
  if (typeof body.transformToByteArray === 'function') return Buffer.from(await body.transformToByteArray()).toString('utf8');
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

/** Per-process cache: a hit (moved) is kept for good, a miss for NEGATIVE_TTL_MS. */
export class MovedRecordCache {
  constructor({ negativeTtlMs = NEGATIVE_TTL_MS, now = () => Date.now() } = {}) {
    this.map = new Map(); this.negativeTtlMs = negativeTtlMs; this.now = now;
  }
  get(k) {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (e.record) return e.record;
    if (this.now() - e.at < this.negativeTtlMs) return null;
    this.map.delete(k);
    return undefined;
  }
  set(k, record) { this.map.set(k, { record, at: this.now() }); }
  clear() { this.map.clear(); }
}
export const movedRecordCache = new MovedRecordCache();

/**
 * The record for `unit`, or null when the folder was never moved. `send` is an (unpatched) R2 send.
 * A marker that exists but does not parse or validate THROWS: a damaged record must stop writers, not let them in.
 * Network errors are retried twice, then thrown.
 */
export async function readMovedRecord(send, bucket, unit, { cache = movedRecordCache, tries = 3 } = {}) {
  const ck = `${bucket}:${unit}`;
  const hit = cache?.get(ck);
  if (hit !== undefined) return hit;
  const Key = markerKeyFor(unit);
  let lastErr;
  for (let i = 0; i < tries; i++) {
    let got;
    try {
      got = await send(new GetObjectCommand({ Bucket: bucket, Key }));
    } catch (e) {
      if (isMissing(e)) { cache?.set(ck, null); return null; }
      lastErr = e;
      continue;
    }
    let rec;
    try { rec = JSON.parse(await bodyText(got.Body)); } catch { throw new Error(`moved-masters: marker ${Key} exists but is not JSON (#1637)`); }
    if (rec?.unit !== unit) throw new Error(`moved-masters: marker ${Key} names unit ${rec?.unit}, not ${unit} (#1637)`);
    validateMovedRecord(rec);
    cache?.set(ck, rec);
    return rec;
  }
  throw new Error(`moved-masters: could not read ${Key} after ${tries} tries (${lastErr?.name || lastErr}) (#1637)`);
}

/** The record covering `key`, or null (also null for a key that cannot be in a moved folder). */
export async function movedRecordForKey(send, bucket, key, opts) {
  const unit = unitOfKey(key);
  return unit ? readMovedRecord(send, bucket, unit, opts) : null;
}

/**
 * Write one marker. ONLY the R2 delete tool may call this (see the header; a test enforces it). The record is
 * validated against R2's fingerprint of the folder at this moment, written with If-None-Match: * (a marker is never
 * replaced), and read back. Afterwards the caller must wait MOVE_SETTLE_MS before deleting anything.
 */
export async function writeMovedRecord(send, bucket, rec, { r2Fingerprint }) {
  if (r2Fingerprint === undefined) throw new Error('moved-masters: writeMovedRecord needs R2\'s fingerprint of the folder now');
  validateMovedRecord(rec, { r2Fingerprint });
  const Key = markerKeyFor(rec.unit);
  const body = JSON.stringify(rec);
  await send(new PutObjectCommand({ Bucket: bucket, Key, Body: body, ContentType: 'application/json', IfNoneMatch: '*', CacheControl: 'no-store' }));
  const back = await send(new HeadObjectCommand({ Bucket: bucket, Key }));
  if (Number(back.ContentLength) !== Buffer.byteLength(body)) throw new Error(`moved-masters: read-back of ${Key} is ${back.ContentLength} bytes, not ${Buffer.byteLength(body)}`);
  return Key;
}
