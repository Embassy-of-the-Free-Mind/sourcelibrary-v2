/**
 * storage-box-copy-plan — the pure decisions behind
 * scripts/maintenance/copy-r2-to-storage-box.mjs (#1614): which book folders go
 * to the Hetzner Storage Box `sl-masters-1` and in what order, where an R2 key
 * lands on the box, how the box's own `md5sum` / `stat` output is read, and when
 * a folder may be written to the ledger as `done`. Since #1818 the same rules
 * serve the second box `sl-masters-2`, whose folder list is a --units-file
 * (hidden books' folders past box 1, and folders that exist only in R2). No I/O here, so every rule is
 * unit-tested (tests/unit/copy-r2-to-storage-box.test.ts).
 *
 * PRIOR ART: scripts/lib/e2-copy-plan.mjs — the IDrive e2 copy's rules (#163).
 * Its ledger reader (parseUnitLedger / unitAlreadyCopied) and GROUPS are reused
 * as they are. Its group classifier (groupForKey against Mongo) is NOT re-run:
 * the Storage Box takes exactly the folders the e2 ledger marks `done`, so
 * everything on the box also has an e2 twin (#1614), and the e2 ledger already
 * carries the group.
 */
import { GROUPS } from './e2-copy-plan.mjs';

export { GROUPS };
/** The name the ledger uses for the box (its host and user never appear in the repo). Default: the first box. */
export const BOX_NAME = 'sl-masters-1';
/** Our Storage Boxes are named sl-masters-N (#1614 box 1, #1818 box 2). */
export const isBoxName = (n) => /^sl-masters-[1-9][0-9]?$/.test(String(n ?? ''));
/** Book-scoped R2 prefixes a --units-file may name. */
export const UNIT_PREFIXES = ['archive/', 'archived/', 'pages/', 'books/'];
/** R2 key K is stored on the box at `r2/K`. */
export const BOX_ROOT = 'r2';
/** The only box prefix where a control may alter or remove a file. */
export const CONTROL_ROOT = 'r2/_control';

/**
 * The e2 ledger (JSONL, one line per attempt on a folder) → the folders to copy,
 * in run order: GROUPS order (bph, visible-masters, hidden), then ledger order
 * within a group. The LAST line per unit decides; only `done` units are kept,
 * each with the fingerprint e2 verified (the box copy must match it).
 * @returns {{group: string, unit: string, fingerprint: string, objects: number, bytes: number}[]}
 */
export function unitsFromE2Ledger(text, { groups = GROUPS } = {}) {
  const last = new Map();
  let seq = 0;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e?.unit) continue;
    last.set(e.unit, { e, seq: seq++ });
  }
  const out = [];
  for (const { e, seq: s } of last.values()) {
    if (e.status !== 'done' || !e.fingerprint || !groups.includes(e.group)) continue;
    out.push({ group: e.group, unit: e.unit, fingerprint: e.fingerprint, objects: Number(e.objects) || 0, bytes: Number(e.bytes) || 0, seq: s });
  }
  out.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.seq - b.seq);
  for (const u of out) delete u.seq;
  return out;
}

/**
 * A --units-file (JSONL, #1818): one folder per line, `{group, unit, fingerprint?,
 * objects?, bytes?}`, run in FILE order. A unit with a `fingerprint` (an e2-done
 * folder) is copied only while R2's listing still has it, as with the e2 ledger;
 * a unit without one (it exists only in R2) is copied as R2 lists it at copy time.
 * Every unit must be `<prefix>/<one folder>/` under a book-scoped prefix; a bad
 * line throws (a units file is written by us, so a bad line is a bug, not data).
 * A unit named twice keeps its first line.
 */
export function unitsFromFile(text) {
  const out = [], seen = new Set();
  let n = 0;
  for (const line of String(text ?? '').split('\n')) {
    n++;
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { throw new Error(`units file line ${n}: not JSON`); }
    const unit = String(e?.unit ?? '');
    const prefix = UNIT_PREFIXES.find((p) => unit.startsWith(p));
    const rest = prefix ? unit.slice(prefix.length) : '';
    if (!prefix || !/^[^/]+\/$/.test(rest) || rest === './' || rest === '../') throw new Error(`units file line ${n}: unit must be <${UNIT_PREFIXES.join('|')}><folder>/, got ${JSON.stringify(unit)}`);
    if (!e.group || typeof e.group !== 'string') throw new Error(`units file line ${n}: no group`);
    if (seen.has(unit)) continue;
    seen.add(unit);
    out.push({ group: e.group, unit, fingerprint: e.fingerprint || null, objects: Number(e.objects) || 0, bytes: Number(e.bytes) || 0 });
  }
  return out;
}

/**
 * Should this run skip the folder before listing it?
 *  'ledger'    — this box's ledger already has it done (same fingerprint; a unit with no
 *                fixed fingerprint counts as done at whatever listing was checked).
 *  'elsewhere' — another box's ledger has it done (`elsewhere`: Map unit → done entry, see
 *                doneByUnit), with the same fingerprint when the unit carries one. This is
 *                how box 2 splits the e2-done hidden set with box 1 with no double (#1818).
 * @returns {'ledger'|'elsewhere'|null}
 */
export function skipReason(u, { boxDone, boxName = BOX_NAME, elsewhere = new Map() }) {
  const mine = boxDone.get(`${boxName}:${u.unit}`);
  if (mine && (!u.fingerprint || mine.fingerprint === u.fingerprint)) return 'ledger';
  const e = elsewhere.get(u.unit);
  if (e && e.bucket !== boxName && (!u.fingerprint || e.fingerprint === u.fingerprint)) return 'elsewhere';
  return null;
}

/** parseUnitLedger's Map (bucket:unit → entry) re-keyed by unit, leaving out `boxName`'s own lines. */
export function doneByUnit(ledgerDone, boxName) {
  const m = new Map();
  for (const e of ledgerDone.values()) if (e.bucket !== boxName) m.set(e.unit, e);
  return m;
}

/** Destination names in a ledger's lines other than `boxName` (a ledger is never shared between boxes). */
export function foreignBuckets(text, boxName) {
  const out = new Set();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e?.bucket && e.bucket !== boxName) out.add(e.bucket); } catch { /* torn line */ }
  }
  return [...out];
}

/**
 * Box path for an R2 key: `<root>/<key>`. Refuses anything that could escape the
 * root or that is not a plain relative key, so a bad key can never address a file
 * outside `r2/` on the box.
 */
export function boxPathFor(key, root = BOX_ROOT) {
  if (typeof key !== 'string' || !key || key.startsWith('/') || key.includes('\\') || /[\n\r\0]/.test(key)) {
    throw new Error(`not a plain R2 key: ${JSON.stringify(key)}`);
  }
  if (key.split('/').some((p) => p === '..' || p === '.')) throw new Error(`key has a . or .. segment: ${key}`);
  if (root !== BOX_ROOT && !(root === CONTROL_ROOT || root.startsWith(`${CONTROL_ROOT}/`))) {
    throw new Error(`box root must be ${BOX_ROOT} or under ${CONTROL_ROOT}, got ${root}`);
  }
  return `${root}/${key}`;
}

/** The directories (relative to the bucket) that hold `keys`, so one `md5sum dir/*` covers each. */
export function dirsOf(keys) {
  const dirs = new Set();
  for (const k of keys) dirs.add(k.slice(0, k.lastIndexOf('/') + 1));
  return [...dirs].sort();
}

/**
 * A directory with more files than this is not checked with one `dir/*` glob: the
 * box's shell refuses it ("Argument list too long", measured at 14,374 files on
 * 2026-12-08, #1613). Seven folders of 14K to 84K masters failed six passes on both
 * boxes that way, every object reported "not on the box" while all were there.
 */
export const GLOB_MAX_FILES = 2000;
const SAFE_PATH = /^[A-Za-z0-9._\-/]+$/;

/**
 * The argument lists for the `stat` / `md5sum` calls that cover one box directory.
 * `dirPath` ends in `/`; `names` are the file names in it (no slash). A small folder
 * of safe names is one glob; anything else is the quoted paths, `chunkSize` per call.
 * A name that cannot be quoted safely is left out, so that object fails as missing.
 */
export function boxCheckTargets(dirPath, names, { chunkSize = 500, globMax = GLOB_MAX_FILES } = {}) {
  const globbable = SAFE_PATH.test(dirPath) && names.length <= globMax && names.every((f) => SAFE_PATH.test(f) && !f.startsWith('.'));
  if (globbable) return [[`${dirPath}*`]];
  const quoted = names.map((f) => `${dirPath}${f}`).filter((p) => !p.includes("'")).map((p) => `'${p}'`);
  const out = [];
  for (let i = 0; i < quoted.length; i += chunkSize) out.push(quoted.slice(i, i + chunkSize));
  return out;
}

/**
 * `md5sum` / `sha256sum` output → Map(path → lowercase hex). A line GNU coreutils
 * escapes (it starts with a backslash: the name holds a backslash or newline) is
 * not trusted and left out, so that object reads as missing and fails loudly.
 */
export function parseHashOutput(stdout) {
  const m = new Map();
  for (const line of String(stdout ?? '').split('\n')) {
    const r = line.match(/^([0-9a-f]{32}|[0-9a-f]{64}) [ *](.+)$/);
    if (r) m.set(r[2], r[1]);
  }
  return m;
}

/** `stat -c '%s|%n'` output → Map(path → size). */
export function parseStatOutput(stdout) {
  const m = new Map();
  for (const line of String(stdout ?? '').split('\n')) {
    const r = line.match(/^(\d+)\|(.+)$/);
    if (r) m.set(r[2], Number(r[1]));
  }
  return m;
}

/** `stat -c '%s|%Y|%n'` output → Map(path → { size, mtime }) (mtime in epoch seconds; #2282). */
export function parseStatMtimeOutput(stdout) {
  const m = new Map();
  for (const line of String(stdout ?? '').split('\n')) {
    const r = line.match(/^(\d+)\|(\d+)\|(.+)$/);
    if (r) m.set(r[3], { size: Number(r[1]), mtime: Number(r[2]) });
  }
  return m;
}

const bare = (etag) => String(etag ?? '').replace(/"/g, '').toLowerCase();
/** R2's ETag is the plain MD5 only for a single-part upload; a multipart ETag ("…-N") is not a checksum. */
export const isPlainMd5Etag = (etag) => /^[0-9a-f]{32}$/.test(bare(etag));

/**
 * The per-object check, and the only thing that decides `done`.
 * Every object of R2's listing must be on the box with R2's size, and the MD5 the
 * BOX computed over its own copy must equal R2's plain ETag, or (multipart ETag)
 * the MD5 of the bytes read from R2 (`r2ByteMd5`). Anything missing, unparsed or
 * different is a failure; there is no "skip".
 *
 * @param {{key: string, size: number, etag: string}[]} objects R2's listing of the folder
 * @param {{sizes: Map<string, number>, md5s: Map<string, string>, r2ByteMd5?: Map<string, string>, root?: string}} box
 * @returns {{ ok: boolean, passed: object[], failed: {key: string, why: string}[] }}
 */
export function checkUnit(objects, { sizes, md5s, r2ByteMd5 = new Map(), root = BOX_ROOT }) {
  const passed = [], failed = [];
  if (!objects.length) return { ok: false, passed, failed: [{ key: '(folder)', why: 'R2 lists no objects' }] };
  for (const o of objects) {
    const p = boxPathFor(o.key, root);
    const want = isPlainMd5Etag(o.etag) ? bare(o.etag) : r2ByteMd5.get(o.key);
    const size = sizes.get(p), md5 = md5s.get(p);
    let why = null;
    if (!want) why = `no reference MD5 (multipart ETag ${bare(o.etag)} and R2 bytes not hashed)`;
    else if (size === undefined) why = 'not on the box';
    else if (size !== o.size) why = `box size ${size} != R2 ${o.size}`;
    else if (!md5) why = 'box gave no MD5';
    else if (md5 !== want) why = `box MD5 ${md5} != R2 ${want}`;
    if (why) failed.push({ key: o.key, why });
    else passed.push({ key: o.key, size: o.size, md5, r2_etag: bare(o.etag), ref: isPlainMd5Etag(o.etag) ? 'etag' : 'r2-bytes' });
  }
  return { ok: failed.length === 0, passed, failed };
}

/**
 * The ledger line for a checked folder. `done` only when checkUnit passed every
 * object AND the R2 listing still has the fingerprint e2 verified; otherwise
 * `failed` (or `changed-since-e2`), which a later run walks again.
 * `e2Fingerprint: null` marks a folder with no e2 twin (an R2-only unit from a
 * --units-file, #1818): there is no earlier listing to hold it to, and the
 * fingerprint recorded is the listing the box copy was checked against.
 */
export function unitLedgerEntry({ group, unit, e2Fingerprint, fingerprint, check, objects, bytes, boxName = BOX_NAME }) {
  // `bucket` is the destination's name, so e2-copy-plan's parseUnitLedger reads this ledger as it is.
  const base = { bucket: boxName, group, unit, objects, bytes, fingerprint };
  if (!fingerprint) return { ...base, status: 'failed', failed: objects, error: 'no fingerprint for the R2 listing' };
  if (e2Fingerprint !== null && fingerprint !== e2Fingerprint) return { ...base, status: 'changed-since-e2', e2_fingerprint: e2Fingerprint };
  if (!check?.ok || check.failed.length || check.passed.length !== objects) {
    return { ...base, status: 'failed', failed: check?.failed?.length ?? objects, error: check?.failed?.[0] ? `${check.failed[0].key}: ${check.failed[0].why}` : 'not checked' };
  }
  return { ...base, status: 'done' };
}

/** Bytes the box holds as far as the ledger knows (done folders for this box). */
export function heldBytes(ledgerDone, boxName = BOX_NAME) {
  let b = 0;
  for (const e of ledgerDone.values()) if (e.bucket === boxName) b += Number(e.bytes) || 0;
  return b;
}
