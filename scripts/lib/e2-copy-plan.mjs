/**
 * e2-copy-plan — the pure decisions behind scripts/maintenance/copy-r2-to-e2.mjs
 * (v2#5989): which group a book folder belongs to, which keys may never leave
 * for IDrive e2, and when the ledger or an e2 listing lets a copy be skipped.
 * No I/O here, so every rule is unit-tested (tests/unit/copy-r2-to-e2.test.ts).
 *
 * PRIOR ART: scripts/maintenance/cold-copy-r2.mjs — groups whole prefixes into
 * one tar per book for Scaleway Glacier and holds BPH books back from a non-EU
 * target inline in runGroup(); it has no hidden/visible split and its rules are
 * not importable (the script runs at import). scripts/lib/r2-key.mjs checks a
 * key is book-scoped, not where a book's objects may be stored.
 *
 * THE GROUPS, in the order they run (Derek, 2026-11-12, v2#5989; BPH added and
 * masters first, Derek 2026-11-22 on v3 #163: "I'd feel better if the masters
 * were also in idrive"; he does not recall agreeing to keep EFM material in the EU)
 *   bph              R2 `archive/` (the BPH JP2 masters), and archived/<id>/ of every
 *                    BPH book plus pages/<id>/ of a hidden one
 *   visible-masters  archived/<id>/ of visible books (their pages/ display copies
 *                    stay on R2: readers load them through Cloudflare)
 *   hidden           archived/<id>/ and pages/<id>/ of books with visible !== true
 * STAYS ON R2: pages/<id>/ of any visible book, and `bph-backups/`,
 * `bph-editor-help/` (not page images).
 */

export const GROUPS = ['bph', 'visible-masters', 'hidden'];
/** Top-level R2 prefixes this tool walks. Nothing else is ever listed or copied. */
export const PREFIXES_BY_GROUP = { bph: ['archive/', 'archived/', 'pages/'], 'visible-masters': ['archived/'], hidden: ['archived/', 'pages/'] };
/** Whole R2 prefixes that are BPH/EFM partner material (cold-copy-r2.mjs EFM_PREFIXES). */
export const BPH_PREFIXES = ['archive/', 'bph-backups/', 'bph-editor-help/'];
/** The BPH prefix that holds page masters; the other BPH prefixes are not page images and stay. */
export const BPH_MASTER_PREFIX = 'archive/';
export const E2_USD_PER_TB_MONTH = 4;

const isBph = (book) => book?.image_source?.provider === 'bph';

/**
 * One lookup for "which book owns this folder". R2 folders are named by the
 * book's `id`, but 16,343 books have a re-minted `_id` (book-deletion-and-
 * identity.md), so both are indexed. When two records claim one key, the
 * BPH reading wins (its group), then visible over hidden (a visible book's
 * display copies stay on R2).
 *
 * @param {Iterable<{_id: unknown, id?: unknown, visible?: unknown, image_source?: {provider?: string}}>} books
 * @param {Iterable<string>} [extraBphIds] ids of BPH books no longer in `books` (deleted_books)
 * @returns {Map<string, {bph: boolean, visible: boolean}>}
 */
export function buildBookIndex(books, extraBphIds = []) {
  const index = new Map();
  const put = (key, rec) => {
    if (key === undefined || key === null || key === '') return;
    const k = String(key);
    const prev = index.get(k);
    index.set(k, prev ? { bph: prev.bph || rec.bph, visible: prev.visible || rec.visible } : rec);
  };
  for (const b of books) {
    const rec = { bph: isBph(b), visible: b.visible === true };
    put(b.id, rec);
    put(b._id, rec);
  }
  for (const id of extraBphIds) put(id, { bph: true, visible: false });
  return index;
}

/** `archived/abc/12.jpg` → { prefix: 'archived/', bookId: 'abc' }; a key directly under a prefix has bookId null. */
export function parseKey(key) {
  if (typeof key !== 'string') return { prefix: null, bookId: null };
  const parts = key.split('/');
  if (parts.length < 2 || !parts[0]) return { prefix: null, bookId: null };
  const prefix = `${parts[0]}/`;
  return { prefix, bookId: parts.length >= 3 && parts[1] ? parts[1] : null };
}

/**
 * Which group a key (or a book folder such as `archived/<id>/`) belongs to.
 * @returns {{ group: 'bph'|'visible-masters'|'hidden'|null, reason: string }}
 *   group null means "stays on R2"; `reason` says why, and is what the run tallies.
 */
export function groupForKey(key, index) {
  const { prefix, bookId } = parseKey(key);
  if (!prefix) return { group: null, reason: 'not-a-prefixed-key' };
  if (prefix === BPH_MASTER_PREFIX) return bookId ? { group: 'bph', reason: 'bph-master-folder' } : { group: null, reason: 'flat-key-no-book-folder' };
  if (BPH_PREFIXES.includes(prefix)) return { group: null, reason: 'bph-not-page-images' };
  if (prefix !== 'archived/' && prefix !== 'pages/') return { group: null, reason: 'prefix-not-in-scope' };
  if (!bookId) return { group: null, reason: 'flat-key-no-book-folder' };
  const book = index.get(bookId);
  if (!book) return { group: null, reason: 'no-book-record' };
  if (book.bph) {
    if (prefix === 'archived/' || !book.visible) return { group: 'bph', reason: 'bph-book' };
    return { group: null, reason: 'visible-display-stays-on-r2' };
  }
  if (!book.visible) return { group: 'hidden', reason: 'hidden-book' };
  if (prefix === 'archived/') return { group: 'visible-masters', reason: 'visible-book-master' };
  return { group: null, reason: 'visible-display-stays-on-r2' };
}

/**
 * The write-boundary guard: throws unless `key` belongs to `group` under the
 * index. Called for every object immediately before its PUT to e2, so a listing
 * bug, a hand-typed --units value or a stale plan cannot copy a key under the
 * wrong group (or a key that stays on R2).
 */
export function assertE2Eligible(key, group, index) {
  const got = groupForKey(key, index);
  if (got.group !== group) {
    throw new Error(`refusing to copy "${key}" to e2 as ${group}: it classifies as ${got.group ?? 'stay-on-R2'} (${got.reason})`);
  }
}

/** Storage cost of `bytes` on e2 at the quoted $4 per TB-month (decimal TB, as R2 bills). */
export function e2UsdPerMonth(bytes) {
  return +((bytes / 1e12) * E2_USD_PER_TB_MONTH).toFixed(2);
}

// ── ledger ───────────────────────────────────────────────────────────────────
const unitKey = (bucket, unit) => `${bucket}:${unit}`;

/**
 * The unit ledger is JSONL, one line per attempt on a book folder. Only `done`
 * lines count, the LAST one per (bucket, unit) wins, and a torn last line (the
 * job was killed mid-append) is ignored rather than fatal.
 * @returns {Map<string, {fingerprint: string}>}
 */
export function parseUnitLedger(text) {
  const done = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.status === 'done' && e.unit && e.bucket && e.fingerprint) done.set(unitKey(e.bucket, e.unit), e);
  }
  return done;
}

/**
 * A book folder is skipped only when the ledger says THIS bucket already holds
 * THIS exact listing. A folder that gained, lost or changed an object has a new
 * fingerprint and is walked again; an entry for another bucket never counts.
 */
export function unitAlreadyCopied(ledger, { bucket, unit, fingerprint }) {
  if (!fingerprint) return false;
  return ledger.get(unitKey(bucket, unit))?.fingerprint === fingerprint;
}

const bareEtag = (etag) => String(etag ?? '').replace(/"/g, '');

/**
 * Can an object already in e2 be accepted from the two listings alone, with no
 * bytes read? Only when both sizes match and both ETags are the same plain MD5.
 * A multipart ETag (it contains "-") is not a checksum of the bytes, so those
 * are always read and re-sent. `how` is recorded in the object ledger.
 * @returns {{ copy: boolean, why: string }}
 */
export function objectNeedsCopy(r2Object, e2Object) {
  if (!e2Object) return { copy: true, why: 'absent-in-e2' };
  if (e2Object.size !== r2Object.size) return { copy: true, why: 'size-differs' };
  const a = bareEtag(r2Object.etag), b = bareEtag(e2Object.etag);
  if (!a || !b) return { copy: true, why: 'no-etag' };
  if (a.includes('-') || b.includes('-')) return { copy: true, why: 'multipart-etag-not-a-checksum' };
  if (a !== b) return { copy: true, why: 'md5-differs' };
  return { copy: false, why: 'same-size-and-md5' };
}
