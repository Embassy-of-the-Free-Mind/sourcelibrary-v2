#!/usr/bin/env node
/**
 * PRIOR ART: scripts/clean-artwork-metadata.mjs and scripts/backfill-artwork-metadata.mjs rewrite artwork display
 * fields with no record of the input; scripts/maintenance/fix-artwork-dates.mjs derives ONE field (the date) from a
 * live fetch. This reruns every display field from the STORED record (stage A), by a versioned rule, with a stamp.
 *
 * artwork-derive — stage B of the artwork lane (#1362): title, artist, date, holder and accession number from the
 * provider record stored in `artwork_source_records`, by the rules in scripts/lib/artwork-derive.mjs.
 *
 * Dry run by default: writes a JSONL diff (every row where B would change a displayed value) and prints counts by
 * field and by kind, plus the first 30 changes. Nothing is written to `books` without --apply.
 *
 * --apply writes each changed value with a `field_provenance` stamp (provenanceUpdate, naming the provider, the
 * source field, the record and the rule version) and one sweep_log row per book holding every previous value.
 * --stamp-unchanged also stamps fields whose stored value already equals the derived one (no value change), so
 * every displayed field carries a stamp from the current rule version. It skips a value the record does not state
 * verbatim, a stamp a person wrote, a #1347 date-repair stamp, and its own stamp at this rule version (stampable()).
 * The dry run counts what it would stamp (stampable_unchanged).
 *
 * Licence is DERIVED AND REPORTED, NEVER WRITTEN here: licence classes were settled by #1351
 * (image_source.rights_normalized), and a licence string written without re-running that classifier would leave the
 * class stale. A class disagreement is listed in the diff for a person to read.
 *
 * Kinds of change:
 *   fill / repair / refine / cosmetic / replace — see changeKind(). --apply writes the first four by default;
 *   `replace` is reported for a person to read and written only with an explicit --kinds replace.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/maintenance/artwork-derive.mjs [--diff out.jsonl] [--limit N]
 *        [--apply --fields holder,accession_number --kinds fill,replace] [--stamp-unchanged] [--visible-only]
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { COLLECTION, ARTWORK_QUERY, sourceKeyFor, recordId } from '../lib/artwork-source-record.mjs';
import { deriveArtwork, RULE_VERSION } from '../lib/artwork-derive.mjs';
import { provenanceUpdate } from '../lib/field-provenance.mjs';
import { buildCatalogueUpdate, CATALOGUE_FIELDS } from '../lib/catalogue-fields.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';
import { classifyToken, classifyStored } from '../lib/rights-normalize.mjs';
import { yearFromPublished } from '../lib/catalogue-year.mjs';
import { commonsFileStem } from '../lib/artwork-derive.mjs';

const SCRIPT = 'scripts/maintenance/artwork-derive.mjs';
const SWEEP = 'artwork-derive-1362';

/** Derived field -> where it is stored on `books`, and the stamp name. */
export const TARGETS = {
  title: { path: 'title', stamp: 'title' },
  author: { path: 'author', stamp: 'author' },
  published: { path: 'published', stamp: 'published' },
  holder: { path: 'image_source.contributing_library', stamp: 'contributing_library' },
  accession_number: { path: 'accession_number', stamp: 'accession_number' },
};

/** A stored value that says nothing: replacing it is a fill. */
const PLACEHOLDER = /^(|unknown|unknown artist|unknown date|anonymous|various|undated|n\.?d\.?|none)$/i;
/** A "holder" that is a website or an aggregator, not an institution that holds the object. */
const NOT_A_HOLDER = /^(wikimedia commons|web gallery of art|google art project|google arts (&|and) culture|wga|flickr|private collection\?)$/i;
/** A credit line stored where the holder belongs ("Gift of Theodore M. Davis, 1909", "Rogers Fund, 1923"). */
const CREDIT_LINE = /^(gift of|bequest of|purchase[d ,]|museum purchase|anonymous gift|promised gift|partial gift)|\bfund(s)?\b.*\d{4}/i;
/** Two holder strings naming the same institution: "Rijksmuseum (Amsterdam)" / "Rijksmuseum", "Museo Egizio, Turin" / "Museo Egizio". */
export function sameInstitution(a, b) {
  // The name before the first comma or parenthesis is the institution; what follows is its place.
  const core = (x) => String(x ?? '').normalize('NFKC').split(/[,(]/)[0].replace(/\s+/g, ' ').trim().toLowerCase().replace(/^the /, '');
  return !!core(a) && core(a) === core(b);
}
/** Machine leftovers of the Commons Artwork template in a stored title (the camera-date bug's sibling, #1344). */
const QS_JUNK = /(label|date|era|creator) QS:|QS:P\d/;
/** A stamp a person wrote: no rule overwrites it as a safe kind. */
const HUMAN_STAMP = /manual|human|curat|hand/i;
/** Doubt and approximation: a change that adds or drops one of these changes the meaning, so it is never cosmetic or refine. */
const DOUBT = /\?|\b(c|ca|circa|about|approx|attrib|attributed|workshop|follower|circle|school|after|manner)\b\.?/gi;
const doubts = (s) => (String(s ?? '').toLowerCase().match(DOUBT) || []).map((m) => m.replace(/\.$/, '').replace(/^(ca|circa)$/, 'c')).sort();
const doubtKey = (s) => doubts(s).join(' ');
/** Does `next` keep every doubt marker `cur` had? (It may add one: "1504" -> "c. 1504" says more, not less.) */
const keepsDoubt = (cur, next) => { const n = doubts(next); return doubts(cur).every((d) => n.includes(d)); };

export function fold(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

/**
 * How a derived value relates to the stored one: null (no change) or a kind.
 *   fill      the stored value is empty, a placeholder, or (holder) a website rather than a holder
 *   repair    (title) the stored title is Commons machine text or the file name itself
 *   refine    (published) the same year, said more fully ("1504" -> "between 1504 and 1506")
 *   cosmetic  the same text after folding case, spacing and Unicode form (punctuation must match)
 *   replace   a different value, or any change over a stamp a person wrote — reported, never applied by default
 *   refill    (published) a date the date repair (#1347) cleared on purpose — reported, never applied by default
 * cosmetic requires the same doubt markers ("?", "c.", "attributed", "workshop"...) on both sides; refine requires
 * the new date to keep every marker the old one had.
 */
export function changeKind(current, next, { field = null, year = null, fileStem = null, stamp = null } = {}) {
  const cur = typeof current === 'string' ? current.trim() : current == null ? '' : String(current);
  if (cur === next) return null;
  // Never trade a stored value for a placeholder, or for the same words plus a trailing full stop.
  if (PLACEHOLDER.test(String(next ?? '').trim())) return null;
  if (cur && String(next).trim() === `${cur}.`) return null;
  // A value a person set, or a date a repair deliberately cleared (#1347), is never overwritten as a safe kind.
  if (stamp && (HUMAN_STAMP.test(String(stamp.source ?? '')) || HUMAN_STAMP.test(String(stamp.method ?? '')))) return 'replace';
  if (field === 'published' && cur === '' && stamp?.source === 'date_repair') return 'refill';
  if (PLACEHOLDER.test(cur)) return 'fill';
  if (field === 'holder' && (NOT_A_HOLDER.test(cur) || CREDIT_LINE.test(cur))) return 'fill';
  // The same institution in other words: the stored wording stays (it is often the fuller one).
  if (field === 'holder' && sameInstitution(cur, next)) return null;
  const sameDoubt = doubtKey(cur) === doubtKey(next);
  // Cosmetic is whitespace, Unicode form and case only: folding punctuation would let "Piotti-Pirola" lose its hyphen.
  const ws = (x) => String(x ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (sameDoubt && ws(cur) === ws(next)) return 'cosmetic';
  if (field === 'title' && (QS_JUNK.test(cur) || (fileStem && fold(cur) === fold(fileStem)))) return 'repair';
  // An ISO day ("1597-12-04") over the same year is a format change readers do not need; keep the year.
  if (field === 'published' && cur && /^\d{3,4}-\d{2}(-\d{2})?$/.test(String(next).trim()) && yearFromPublished(cur) === year) return null;
  // Refine says MORE: never a range cut to one end ("1480–85" -> "1480").
  const nums = (x) => (String(x).match(/\d{2,4}/g) || []).length;
  if (field === 'published' && keepsDoubt(cur, next) && nums(next) >= nums(cur) && year != null && yearFromPublished(cur) === year) return 'refine';
  return 'replace';
}

/**
 * May --stamp-unchanged stamp this field? Only when the stored value IS the derived one (changeKind also returns null
 * for a same-institution holder in other words, a refused placeholder, or an ISO day over the same year: those keep a
 * stored value the record does not state verbatim, so a stamp would misname its source). Never over a stamp a person
 * wrote, nor over a #1347 date-repair stamp, nor again over this lane's own stamp at the same rule version.
 */
export function stampable(current, next, stamp = null) {
  const cur = typeof current === 'string' ? current.trim() : current;
  if (cur == null || cur === '' || cur !== next) return false;
  if (stamp && (HUMAN_STAMP.test(String(stamp.source ?? '')) || HUMAN_STAMP.test(String(stamp.method ?? '')))) return false;
  if (stamp?.source === 'date_repair') return false;
  if (stamp?.method === 'artwork-derive' && stamp?.rule_version === RULE_VERSION) return false;
  return true;
}

/** The kinds --apply writes unless told otherwise. */
export const DEFAULT_APPLY_KINDS = ['fill', 'repair', 'refine', 'cosmetic'];

const args = process.argv.slice(2);
const opt = (n, d = null) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const flag = (n) => args.includes(`--${n}`);

async function main() {
  const APPLY = flag('apply');
  const STAMP_SAME = flag('stamp-unchanged');
  const FIELDS = new Set((opt('fields') || Object.keys(TARGETS).join(',')).split(','));
  const KINDS = new Set((opt('kinds') || DEFAULT_APPLY_KINDS.join(',')).split(','));
  const LIMIT = Number(opt('limit', 0)) || 0;
  const DIFF = opt('diff');
  for (const f of FIELDS) if (!TARGETS[f]) throw new Error(`--fields: ${f} is not a field B writes (${Object.keys(TARGETS).join(', ')})`);

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const books = db.collection('books');
  const records = db.collection(COLLECTION);

  const q = { ...ARTWORK_QUERY, ...(flag('visible-only') ? { visible: true } : {}) };
  const proj = { id: 1, slug: 1, field_provenance: 1, visible: 1, title: 1, display_title: 1, author: 1, published: 1, year: 1, accession_number: 1, contributing_library: 1, image_source: 1, source_ids: 1, commons_url: 1, commons_title: 1, source_url: 1, met_object_id: 1 };
  const out = DIFF ? fs.createWriteStream(DIFF) : null;
  const counts = { rows: 0, with_record: 0, rows_changed: 0, visible_rows_changed: 0, by_field: {}, by_field_kind: {}, by_provider_field: {}, licence: { same_class: 0, class_change: {}, no_derived: 0 }, applied: 0, stamped_unchanged: 0, stampable_unchanged: {} };
  const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
  const first30 = [];
  let sweepRows = [];

  // Records are read 500 books at a time (one $in per batch, not one findOne per row: 27K round trips took >10 min).
  async function* withRecords() {
    let batch = [];
    const flush = async () => {
      const keyed = batch.map((b) => { const k = sourceKeyFor(b); return [b, k?.identifier ? recordId(k.provider, k.identifier) : null]; });
      const ids = [...new Set(keyed.map(([, id]) => id).filter(Boolean))];
      const recs = new Map((await records.find({ _id: { $in: ids }, status: 'ok' }).toArray()).map((r) => [r._id, r]));
      const out = keyed.map(([b, id]) => [b, id ? recs.get(id) || null : null]);
      batch = [];
      return out;
    };
    for await (const b of books.find(q, { projection: proj }).batchSize(1000)) {
      batch.push(b);
      if (batch.length >= 500) yield* await flush();
    }
    if (batch.length) yield* await flush();
  }
  for await (const [b, rec] of withRecords()) {
    if (LIMIT && counts.rows >= LIMIT) break;
    counts.rows++;
    if (!rec) continue;
    const k = { provider: rec.provider };
    counts.with_record++;
    const { fields } = deriveArtwork(rec);
    const bookId = b.id || String(b._id);

    // Licence: report the class disagreement, never write (see header).
    if (fields.license) {
      const next = classifyToken(fields.license.value)?.class || 'unknown';
      const cur = b.image_source?.rights_normalized?.class || classifyStored(b.image_source || {}).class;
      if (next === cur) counts.licence.same_class++;
      else bump(counts.licence.class_change, `${cur} -> ${next}`);
    } else counts.licence.no_derived++;

    const changes = [];
    const unchanged = [];
    for (const [f, t] of Object.entries(TARGETS)) {
      const d = fields[f];
      if (!d) continue;
      const cur = get(b, t.path);
      const kind = changeKind(cur, d.value, { field: f, stamp: b.field_provenance?.[t.stamp] ?? null, year: d.year ?? null, fileStem: rec.provider === 'commons' ? commonsFileStem(rec.identifier) : null });
      if (!kind) { if (stampable(cur, d.value, b.field_provenance?.[t.stamp] ?? null)) unchanged.push({ field: f, value: d.value, from: d.from }); continue; }
      changes.push({ field: f, kind, from: d.from, previous: cur ?? null, value: d.value, year: d.year });
    }
    for (const u of unchanged) bump(counts.stampable_unchanged, u.field);
    if (changes.length) {
      counts.rows_changed++;
      if (b.visible) counts.visible_rows_changed++;
      for (const c of changes) { bump(counts.by_field, c.field); bump(counts.by_field_kind, `${c.field}:${c.kind}`); bump(counts.by_provider_field, `${k.provider}:${c.field}:${c.kind}`); }
      const line = { book_id: bookId, slug: b.slug, visible: !!b.visible, record_id: rec._id, record_url: rec.record_url, changes };
      out?.write(JSON.stringify(line) + '\n');
      if (first30.length < 30 && b.visible) first30.push(line);
    }

    if (!APPLY) continue;
    let toWrite = changes.filter((c) => FIELDS.has(c.field) && KINDS.has(c.kind));
    // An accession number belongs to its holder: never write one beside a holder change that is not being written.
    const holderChange = changes.find((c) => c.field === 'holder');
    if (holderChange && !toWrite.includes(holderChange)) toWrite = toWrite.filter((c) => c.field !== 'accession_number');
    const toStamp = STAMP_SAME ? unchanged.filter((u) => FIELDS.has(u.field)) : [];
    if (!toWrite.length && !toStamp.length) continue;

    // Title, author and date go through the catalogue gate (buildCatalogueUpdate: one provenanceUpdate stamp per
    // field, previous_value read from the record, compare-and-set on it); holder and accession number, which the gate
    // does not cover, get the same provenanceUpdate stamp directly. One updateOne per book carries all of it.
    const stampBase = { source: rec.provider, method: 'artwork-derive', record_id: rec._id, record_url: rec.record_url, rule_version: RULE_VERSION, script: SCRIPT };
    const filter = { _id: b._id };
    const $set = {};
    const $push = {};
    const merge = (built) => {
      if (!built) return;
      Object.assign(filter, built.filter);
      Object.assign($set, built.update.$set);
      Object.assign($push, built.update.$push);
    };
    const catalogue = (field, value, extra) => merge(buildCatalogueUpdate(b, { [field]: value }, { ...stampBase, ...extra }));
    const direct = (path, name, value, previous, extra) => {
      const p = provenanceUpdate(name, { ...stampBase, ...extra, previous_value: previous, previous_provenance: b.field_provenance?.[name] ?? null });
      if (value !== undefined) $set[path] = value;
      Object.assign($set, p.$set);
      Object.assign($push, p.$push);
    };
    for (const c of toWrite) {
      const t = TARGETS[c.field];
      if (CATALOGUE_FIELDS.includes(t.path)) catalogue(t.path, c.value, { source_field: c.from });
      else direct(t.path, t.stamp, c.value, c.previous, { source_field: c.from });
      if (c.field === 'published' && c.year != null && c.year !== b.year) catalogue('year', c.year, { source_field: c.from });
      // display_title that was only a copy of the title follows it (unstamped, or stamped by this lane);
      // an AI label or a curated one stays.
      const dtStamp = b.field_provenance?.display_title;
      if (c.field === 'title' && b.display_title && b.display_title === b.title && (!dtStamp || dtStamp.method === 'artwork-derive')) {
        catalogue('display_title', c.value, { source_field: c.from });
      }
      // The top-level twin of the holder, where it repeats the old value.
      if (c.field === 'holder' && b.contributing_library === c.previous) $set.contributing_library = c.value;
    }
    // An unchanged value gets a stamp only (previous_value = the value itself: the write replaced nothing).
    for (const u of toStamp) direct(TARGETS[u.field].path, TARGETS[u.field].stamp, undefined, u.value, { source_field: u.from, unchanged: true });
    if (!Object.keys($set).length) continue;
    $set.updated_at = new Date();
    const r = await books.updateOne(filter, { $set, $push });
    if (r.modifiedCount !== 1) { counts.skipped_changed_since_read = (counts.skipped_changed_since_read || 0) + 1; continue; }
    counts.applied += toWrite.length;
    counts.stamped_unchanged += toStamp.length;
    sweepRows.push({ sweep: SWEEP, book_id: bookId, action: toWrite.length ? 'derive-fields' : 'stamp-fields', detail: { rule_version: RULE_VERSION, record_id: rec._id, changes: toWrite, stamped_unchanged: toStamp.map((u) => u.field) } });
    if (sweepRows.length >= 500) { await recordSweepActions(db, sweepRows); sweepRows = []; }
  }
  if (sweepRows.length) await recordSweepActions(db, sweepRows);
  out?.end();

  console.log('First 30 changes on visible rows:');
  for (const l of first30) for (const c of l.changes) console.log(`  ${l.slug} [${c.field}/${c.kind}] ${JSON.stringify(c.previous)} -> ${JSON.stringify(c.value)} <${c.from}>`);
  console.log(JSON.stringify({ rule_version: RULE_VERSION, apply: APPLY, ...counts }, null, 2));
  await client.close();
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
