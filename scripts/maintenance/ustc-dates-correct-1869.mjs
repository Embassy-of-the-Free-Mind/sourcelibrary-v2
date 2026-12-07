#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/correct-imprint-from-titlepage.mjs — the write shape copied here (dry run by default,
// setCatalogueFields with a stamp per field, a backup with --revert, a sweep_log row, the books_catalog mirror), but it
// corrects ONE book from CLI arguments and writes only `place_published` for a place. This one applies a reviewed list
// of corrections from the USTC pass (#1804 → #1869), and a place correction rewrites every place field that holds the
// wrong value (a book can carry 'Roma' in publication_place and 'Rome' in place_published).
/**
 * Correct book years and places that the USTC edition pass (#1804) found wrong, where a reader confirmed the
 * correction on the page IMAGE (#1869).
 *
 * WHO RUNS IT: the #1869 job, once; anyone re-running it gets "nothing differs" for rows already written.
 * WHAT IT READS: scripts/maintenance/ustc-dates-1869-writes.json — one row per (book, field), each with the leaf
 *   read, the words printed there, how many independent blind reads agreed, and the USTC record it was set against.
 *   Classes:
 *     A-page-agrees-ustc              our value differed from USTC; a blind reader (Opus, shown the page images and
 *                                     the two values unlabelled) said the page agrees with USTC.
 *     B-page-only-two-blind-reads     the page's year differed from ours and from the USTC pick; two blind reads
 *                                     (the second shown no candidate values at all) agree on the printed year.
 *     B-1829-by-eye-plus-blind-read   the four #1829 corrections confirmed by eye, then by a blind read.
 *     B-page-only-two-reads           a second field on a page already read (R44's place, R20's printer): two reads
 *                                     of the same leaf agree on what is printed.
 * WHAT IT CHANGES (on `books`, plus the matching books_catalog row):
 *   year   → `year` (int), `year_source: 'titlepage'`, and `published` when `published` holds the old year, is empty,
 *            or is the placeholder 'Unknown'. A `published` that already shows the new year is left; a rich string
 *            ('Anno M.DC.XXVIII. [erschienen] M.DC.XXIX.') is left unless PUBLISHED_OVERRIDE names it.
 *   place  → every non-empty place field (publication_place, place_of_publication, place_published, place) gets the
 *            place the page prints, in USTC's form.
 *   printer → `printer` and `publisher`, each in its own form (row.new_by_field), only where a value is stored.
 *   Each field gets a field_provenance stamp: source 'ustc-dates-1869', this script, the method, and the evidence
 *   (leaf, words as printed, reads, USTC record and its relation to our scan). setCatalogueFields keeps the previous
 *   value and provenance in the stamp and the history.
 * WHAT IT DOES NOT CHANGE: printer/publisher outside the rows that name them, title, author, edition_key (run materialize-edition-keys.ts
 *   --ids-file afterwards; a changed year moves the key), any page.
 *
 *   node --env-file=.env.production.local scripts/maintenance/ustc-dates-correct-1869.mjs            # dry run
 *   ... --apply --backup=PATH        # write; appends to PATH, never truncates it; copy PATH off the box before a re-run
 *   ... --revert --backup=PATH [--apply]                                                             # undo
 */
import { MongoClient } from 'mongodb';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { setCatalogueFields, assertCatalogueStamp } from '../lib/catalogue-fields.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = 'scripts/maintenance/ustc-dates-correct-1869.mjs';
const SOURCE = 'ustc-dates-1869';
const SWEEP = 'ustc-dates-1869';
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.includes('--revert');
const PLAN = arg('plan') ?? join(HERE, 'ustc-dates-1869-writes.json');
const BACKUP = arg('backup');
const ONLY = arg('only')?.split(',');
if ((APPLY || REVERT) && !BACKUP) { console.error('--backup=PATH is required with --apply or --revert'); process.exit(1); }

const PLACE_FIELDS = ['publication_place', 'place_of_publication', 'place_published', 'place'];
// `published` strings that describe a different edition and must move with the year (R44: our scan is Theatrum
// Chemicum vol. III, Ursel 1602, single volume; '1659-1661' is the Strasbourg six-volume set).
const PUBLISHED_OVERRIDE = { R44: '1602' };
const METHOD = {
  'A-page-agrees-ustc': 'page image read by eye, blind A/B (Opus); the printed imprint agrees with the USTC record',
  'B-page-only-two-blind-reads': 'page image read twice blind (Opus; the second read was shown no candidate values)',
  'B-1829-by-eye-plus-blind-read': 'page image read by eye (#1829), then confirmed by a blind read (Opus)',
  'B-page-only-two-reads': 'page image read by two readers who agree (a blind Opus read and a second read of the same leaf)',
};
const PRINTER_FIELDS = ['printer', 'publisher'];

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const sbHeaders = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' };
// Mirror only the columns the catalogue row has; its shape is not this script's to define.
async function supabaseMirror(id, values) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return { ok: false, reason: 'no supabase creds' };
  const cur = await fetch(`${SUPABASE_URL}/rest/v1/books_catalog?id=eq.${encodeURIComponent(id)}&select=*`, { headers: sbHeaders });
  const rows = await cur.json().catch(() => null);
  if (!cur.ok || !Array.isArray(rows)) return { ok: false, status: cur.status };
  if (!rows.length) return { ok: true, rows: 0, note: 'no books_catalog row' };
  const body = Object.fromEntries(Object.entries(values).filter(([k]) => k in rows[0]));
  if (!Object.keys(body).length) return { ok: true, rows: 0, note: 'no matching columns' };
  if (!APPLY) return { ok: true, would: body };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/books_catalog?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: { ...sbHeaders, Prefer: 'return=representation' },
    body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
  });
  const out = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, rows: Array.isArray(out) ? out.length : 0 };
}

const mc = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await mc.connect();
const db = mc.db('bookstore');
const books = db.collection('books');

if (REVERT) {
  if (!existsSync(BACKUP)) { console.error(`no backup at ${BACKUP}`); process.exit(1); }
  const entries = JSON.parse(readFileSync(BACKUP, 'utf8')).entries;
  // Newest first, and only where the book still holds exactly what this script wrote: a row the guard refused, or one
  // another writer has changed since, is left alone.
  for (const e of [...entries].reverse()) {
    const cur = await books.findOne({ id: e.book_id }, { projection: Object.fromEntries(Object.keys(e.after).map((f) => [f, 1])) });
    const intact = cur && Object.entries(e.after).every(([f, v]) => JSON.stringify(cur[f] ?? null) === JSON.stringify(v));
    if (!intact) { console.log(`skip ${e.code} ${e.book_id}: not as written (written=${e.written})`); continue; }
    console.log(`${APPLY ? 'REVERT' : 'would revert'} ${e.code} ${e.book_id}: ${JSON.stringify(e.before)}`);
    if (!APPLY) continue;
    const set = {}, unset = {};
    for (const f of Object.keys(e.after)) {
      if (e.before[f] === undefined || e.before[f] === null) unset[f] = ''; else set[f] = e.before[f];
      if (f === 'year_source') continue;
      if (e.before_provenance?.[f] == null) unset[`field_provenance.${f}`] = ''; else set[`field_provenance.${f}`] = e.before_provenance[f];
    }
    const guard = { id: e.book_id, ...Object.fromEntries(Object.entries(e.after)) };
    const r = await books.updateOne(guard, { $set: { ...set, updated_at: new Date() }, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    console.log('  modified', r.modifiedCount, '| supabase', JSON.stringify(await supabaseMirror(e.book_id, e.before)));
    await recordSweepAction(db, { sweep: SWEEP, book_id: e.book_id, action: 'ustc-correction-reverted', detail: { restored: e.before } });
  }
  await mc.close(); process.exit(0);
}

const plan = JSON.parse(readFileSync(PLAN, 'utf8')).filter((w) => !ONLY || ONLY.includes(w.code));
// One write per book: group the year and place rows of the same book.
const byBook = new Map();
for (const w of plan) byBook.set(w.book_id, [...(byBook.get(w.book_id) ?? []), w]);

const proj = { id: 1, title: 1, field_provenance: 1, year: 1, published: 1, year_source: 1, ...Object.fromEntries([...PLACE_FIELDS, ...PRINTER_FIELDS].map((f) => [f, 1])) };
const now = new Date().toISOString();
// Append to an existing backup, never start it over: a re-run after a crash must not lose the first run's before-values.
const backup = existsSync(BACKUP ?? '') ? JSON.parse(readFileSync(BACKUP, 'utf8')) : { script: SCRIPT, entries: [] };
const tally = { books: 0, written: 0, year: 0, place: 0, printer: 0, published: 0, skipped: [] };
const changedIds = [];

for (const [bookId, rows] of byBook) {
  const b = await books.findOne({ $or: [{ id: bookId }, { _id: bookId }] }, { projection: proj });
  if (!b) { tally.skipped.push(`${rows[0].code} ${bookId}: not found`); continue; }
  tally.books++;
  const fields = {};
  const evidence = {};
  const notes = [];
  for (const w of rows) {
    const ev = { code: w.code, class: w.class, page_number: w.leaf, leaf_kind: w.leaf_kind ?? null, as_printed: w.as_printed, independent_reads: w.reads,
      ustc_sn: w.ustc_sn ?? null, ustc_relation: w.ustc_relation ?? null, issue: '#1869' };
    if (w.field === 'year') {
      if (b.year === w.new) { notes.push(`${w.code}: year already ${w.new}`); continue; }
      if (b.year !== w.old) { tally.skipped.push(`${w.code} year: stored ${JSON.stringify(b.year)} is no longer ${w.old}`); continue; }
      fields.year = w.new; fields.year_source = 'titlepage'; evidence.year = ev; // imprint-write-ok: builds the object passed to setCatalogueFields
      const pub = b.published;
      if (PUBLISHED_OVERRIDE[w.code]) { fields.published = PUBLISHED_OVERRIDE[w.code]; evidence.published = ev; } // imprint-write-ok: input to setCatalogueFields
      else if (pub == null || pub === '' || pub === 'Unknown' || String(pub) === String(w.old)) { fields.published = String(w.new); evidence.published = ev; } // imprint-write-ok: input to setCatalogueFields
      else if (String(pub) !== String(w.new)) notes.push(`${w.code}: published left as ${JSON.stringify(pub)}`);
    } else if (w.field === 'place') {
      const held = PLACE_FIELDS.filter((f) => typeof b[f] === 'string' && b[f].trim() !== '');
      if (!held.length) { tally.skipped.push(`${w.code} place: no place stored any more`); continue; }
      for (const f of held) { fields[f] = w.new; evidence[f] = ev; }
    } else if (w.field === 'printer') {
      for (const [f, v] of Object.entries(w.new_by_field)) {
        if (!PRINTER_FIELDS.includes(f)) throw new Error(`${w.code}: ${f} is not a printer field`);
        if (typeof b[f] === 'string' && b[f].trim() !== '') { fields[f] = v; evidence[f] = ev; }
      }
    }
  }
  const diff = Object.fromEntries(Object.entries(fields).filter(([f, v]) => JSON.stringify(b[f] ?? null) !== JSON.stringify(v)));
  console.log(`${rows.map((r) => r.code).join('+')}  ${b.id}  ${String(b.title).slice(0, 60)}`);
  for (const [f, v] of Object.entries(diff)) console.log(`   ${f.padEnd(22)} ${JSON.stringify(b[f] ?? null)} -> ${JSON.stringify(v)}`);
  for (const n of notes) console.log(`   note: ${n}`);
  if (!Object.keys(diff).some((f) => f !== 'year_source')) { console.log('   nothing differs'); continue; }

  // One stamp per call; evidence per field differs only between year and place rows, so write each group apart.
  const groups = [];
  const yearKeys = ['year', 'year_source', 'published'].filter((f) => f in diff);
  const placeKeys = PLACE_FIELDS.filter((f) => f in diff);
  if (yearKeys.some((f) => f !== 'year_source')) groups.push([yearKeys, evidence.year ?? evidence.published]);
  if (placeKeys.length) groups.push([placeKeys, evidence[placeKeys[0]]]);
  const printerKeys = PRINTER_FIELDS.filter((f) => f in diff);
  if (printerKeys.length) groups.push([printerKeys, evidence[printerKeys[0]]]);

  for (const [keys, ev] of groups) {
    const vals = Object.fromEntries(keys.map((f) => [f, diff[f]]));
    const stamp = { source: SOURCE, script: SCRIPT, date: now, method: METHOD[ev.class], evidence: ev };
    assertCatalogueStamp(stamp);
    if (!APPLY) { console.log('   supabase', JSON.stringify(await supabaseMirror(b.id, vals))); continue; }
    const before = Object.fromEntries(keys.map((f) => [f, b[f] ?? null]));
    const beforeProv = Object.fromEntries(keys.map((f) => [f, b.field_provenance?.[f] ?? null]));
    const entry = { book_id: b.id, code: ev.code, at: now, before, before_provenance: beforeProv, after: vals, written: false };
    backup.entries.push(entry);
    writeFileSync(BACKUP, JSON.stringify(backup, null, 1));
    const r = await setCatalogueFields(db, b.id, vals, stamp).catch((e) => ({ error: e }));
    if (r.error) { tally.skipped.push(`${ev.code}: ${r.error.message}`); console.log(`   !! ${r.error.message}`); continue; }
    entry.written = r.modified === 1;
    writeFileSync(BACKUP, JSON.stringify(backup, null, 1));
    tally.written += r.modified;
    if ('year' in vals) tally.year++;
    if ('published' in vals) tally.published++;
    if (placeKeys.some((f) => f in vals)) tally.place++;
    if (printerKeys.some((f) => f in vals)) tally.printer++;
    console.log(`   written ${r.modified} | supabase ${JSON.stringify(await supabaseMirror(b.id, vals))}`);
    await recordSweepAction(db, { sweep: SWEEP, book_id: b.id, action: 'imprint-corrected-ustc-pass', detail: { from: before, to: vals, evidence: ev, method: stamp.method } });
    if (!changedIds.includes(b.id)) changedIds.push(b.id);
  }
}
console.log(`\n${APPLY ? 'APPLIED' : 'DRY RUN'}: ${tally.books} books; year ${tally.year}, place ${tally.place}, printer ${tally.printer}, published ${tally.published}; ${tally.written} updates`);
for (const s of tally.skipped) console.log('  skipped:', s);
if (APPLY && changedIds.length) {
  writeFileSync(`${BACKUP}.ids`, changedIds.join('\n') + '\n');
  console.log(`\nids of changed books: ${BACKUP}.ids — next: npx tsx scripts/maintenance/materialize-edition-keys.ts --ids-file=${BACKUP}.ids`);
}
await mc.close();
