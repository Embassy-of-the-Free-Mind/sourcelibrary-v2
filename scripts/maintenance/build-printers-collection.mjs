#!/usr/bin/env node
/**
 * Build the `printers` collection: who printed the books we hold (#1870).
 *
 * PRIOR ART: scripts/maintenance/build-authors-collection.mjs — builds the
 * `authors` thesaurus by clustering catalogue name strings; the wrong tool here,
 * because a printer heading needs no clustering: USTC already gives one
 * authority form per printer or firm (`ustc_editions.printer_1/printer_2`).
 * Reusing its canonicalKey would merge exactly what #1870 says to keep apart
 * (heirs vs founder, "(I)" vs "(II)"). Also looked in scripts/audit/,
 * src/lib/ (no printer entity anywhere) and `git grep printers`.
 *
 * WHAT IT READS
 *   Mongo `books`: live books (visible, pages_count > 0) whose USTC number is
 *   citable, i.e. verified as THIS edition — the same rule as
 *   src/lib/ustc-citation.ts citableUstcId(): `edition_external_ids.ustc_scope
 *   === 'edition'` and `edition_external_ids.ustc === ustc_id`. A work-level or
 *   unverified number names the printer of another printing (#1685), so those
 *   books are left out rather than shown under the wrong press.
 *   Postgres `ustc_editions` (by sn): printer_1, printer_2, place, year.
 *
 * WHAT IT WRITES (only with --apply): the `printers` collection, replaced
 * wholesale. Nothing on `books` (field-sprawl.md: a derived list is its own
 * collection, keyed back to the book by `books.id`). Undo: `db.printers.drop()`
 * and the pages 404.
 *
 * IDENTITY RULE (#1870): one printer per USTC printer form. Two raw strings are
 * the same printer only when they are the same form after trimming whitespace
 * and Unicode normalisation — i.e. when USTC itself wrote the same heading.
 * Firms ("Plantiniana"), heirs ("Heirs of …") and numbered generations
 * ("Moretus, Jan (I)" / "(II)") stay distinct because USTC spells them apart.
 * A book with printer_1 and printer_2 belongs to both pages (role recorded).
 *
 * Doc shape:
 *   { _id: <slug>, slug, name, surname, variants[], role_counts: {printer_1, printer_2},
 *     places: [{ place, n }], year_min, year_max, book_count,
 *     books: [{ id, sn, role, year, place }], source: 'ustc_editions', built_at }
 *
 * Usage (needs MONGODB_URI and SUPABASE_DB_URL):
 *   node --env-file=.env.production.local scripts/maintenance/build-printers-collection.mjs            # dry run, report only
 *   node --env-file=.env.production.local scripts/maintenance/build-printers-collection.mjs --apply
 *   ... --report <file.json>   write the full printer list for review
 */
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { newPgClient } from '../lib/pg-client.mjs';
import { printerKey, printerSlug } from '../lib/printer-heading.mjs';

const APPLY = process.argv.includes('--apply');
const FORCE = process.argv.includes('--force');
// Refuse a swap that would shrink the live collection below this share of it.
const MIN_RATIO = 0.8;
const reportIdx = process.argv.indexOf('--report');
const REPORT = reportIdx > -1 ? process.argv[reportIdx + 1] : null;

/** Headings that name no printer. */
const NOT_A_PRINTER = /^(s\.?\s*n\.?|sine nomine|\[?s\.n\.\]?|unknown|anonymous|n\/a|-+)$/i;

const mc = new MongoClient(process.env.MONGODB_URI);
await mc.connect();
const db = mc.db('bookstore');

const liveQuery = {
  visible: true,
  pages_count: { $gt: 0 },
  'edition_external_ids.ustc_scope': 'edition',
};
const raw = await db.collection('books').find(liveQuery, {
  projection: { _id: 0, id: 1, ustc_id: 1, 'edition_external_ids.ustc': 1, 'edition_external_ids.ustc_scope': 1 },
}).toArray();

// citableUstcId(): the edition-scope number must be the book's own ustc_id.
const bySn = new Map(); // sn -> [book id]
let notCitable = 0;
for (const b of raw) {
  const id = b.ustc_id == null ? '' : String(b.ustc_id).trim();
  const ext = b.edition_external_ids?.ustc == null ? '' : String(b.edition_external_ids.ustc).trim();
  if (!/^\d+$/.test(id) || id !== ext || !b.id) { notCitable++; continue; }
  if (!bySn.has(id)) bySn.set(id, []);
  bySn.get(id).push(b.id);
}
console.log(`live books with edition-scope USTC: ${raw.length}; citable: ${raw.length - notCitable}; distinct sns: ${bySn.size}`);

const pg = newPgClient();
await pg.connect();
const sns = [...bySn.keys()].map(Number);
const editions = new Map();
for (let i = 0; i < sns.length; i += 2000) {
  const { rows } = await pg.query(
    'select sn, printer_1, printer_2, place, year from ustc_editions where sn = any($1::int[])',
    [sns.slice(i, i + 2000)],
  );
  for (const r of rows) editions.set(String(r.sn), r);
}
await pg.end();
console.log(`USTC records found: ${editions.size} of ${sns.length}`);

const printers = new Map(); // key -> agg
let noPrinter = 0;
let noRecord = 0;
for (const [sn, ids] of bySn) {
  const e = editions.get(sn);
  if (!e) { noRecord += ids.length; continue; }
  const forms = [['printer_1', e.printer_1], ['printer_2', e.printer_2]]
    .filter(([, v]) => typeof v === 'string' && v.trim() && !NOT_A_PRINTER.test(v.trim()));
  if (forms.length === 0) { noPrinter += ids.length; continue; }
  const seen = new Set();
  for (const [role, form] of forms) {
    const key = printerKey(form);
    if (seen.has(key)) continue; // same heading in both slots
    seen.add(key);
    if (!printers.has(key)) printers.set(key, { name: key, variants: new Set(), books: [] });
    const p = printers.get(key);
    p.variants.add(form);
    for (const id of ids) {
      p.books.push({ id, sn: Number(sn), role, year: Number.isFinite(e.year) ? e.year : null, place: e.place || null });
    }
  }
}

// Slugs: stable across rebuilds. A collision (two forms folding to one slug,
// e.g. "Chouët, Jacques" / "Chouet, Jacques") gives the bare slug to the form
// that sorts first by code point and a short hash of the heading to the rest,
// so a URL never moves to another printer when holdings change.
const list = [...printers.values()].map(p => {
  const years = p.books.map(b => b.year).filter(y => Number.isFinite(y) && y > 1400 && y < 1900);
  const placeCounts = new Map();
  for (const b of p.books) if (b.place) placeCounts.set(b.place, (placeCounts.get(b.place) || 0) + 1);
  const ids = new Set(p.books.map(b => b.id));
  return {
    name: p.name,
    // The heading's surname (before the first comma): only for "other printers
    // named X" on the page, never for identity.
    surname: p.name.split(',')[0].trim(),
    variants: [...p.variants].sort(),
    role_counts: {
      printer_1: p.books.filter(b => b.role === 'printer_1').length,
      printer_2: p.books.filter(b => b.role === 'printer_2').length,
    },
    places: [...placeCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([place, n]) => ({ place, n })),
    year_min: years.length ? Math.min(...years) : null,
    year_max: years.length ? Math.max(...years) : null,
    book_count: ids.size,
    books: p.books.sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.id.localeCompare(b.id)),
  };
}).sort((a, b) => b.book_count - a.book_count || a.name.localeCompare(b.name));

const byBase = new Map();
for (const p of list) {
  const base = printerSlug(p.name) || 'printer';
  if (!byBase.has(base)) byBase.set(base, []);
  byBase.get(base).push(p);
}
for (const [base, group] of byBase) {
  group.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  group.forEach((p, i) => {
    p.slug = i === 0 ? base : `${base}-${createHash('sha1').update(p.name).digest('hex').slice(0, 6)}`;
  });
}

const builtAt = new Date();
const docs = list.map(p => ({ _id: p.slug, ...p, source: 'ustc_editions', built_at: builtAt }));
const linkedBooks = new Set(docs.flatMap(d => d.books.map(b => b.id)));
console.log(`printers: ${docs.length}; books placed under a printer: ${linkedBooks.size}; no USTC record: ${noRecord}; record names no printer: ${noPrinter}`);
console.log('top 50 by holdings:');
for (const d of docs.slice(0, 50)) {
  console.log(`  ${String(d.book_count).padStart(4)}  ${d.name}  [${d.places.slice(0, 3).map(p => p.place).join(', ')}] ${d.year_min ?? '?'}–${d.year_max ?? '?'}  /printer/${d.slug}`);
}

if (REPORT) {
  writeFileSync(REPORT, JSON.stringify(docs.map(({ books, ...d }) => ({ ...d, book_ids: books.map(b => b.id) })), null, 1));
  console.log(`report: ${REPORT}`);
}

if (APPLY) {
  // Shrink guard: a partly loaded ustc_editions (or a failed books read) returns
  // fewer rows without an error, and the swap would empty every printer page.
  // Refuse to replace a collection with one much smaller than it.
  const live = await db.collection('printers').estimatedDocumentCount().catch(() => 0);
  if (live > 0 && docs.length < live * MIN_RATIO && !FORCE) {
    console.error(`REFUSED: new build has ${docs.length} printers, live has ${live} (< ${MIN_RATIO * 100}%). Nothing written. Re-run with --force if the drop is real.`);
    await mc.close();
    process.exit(2);
  }
  // Build beside, then swap: a reader never sees a half-written collection.
  const tmp = db.collection('printers_build');
  await tmp.drop().catch(() => {});
  if (docs.length) await tmp.insertMany(docs, { ordered: false });
  await tmp.createIndex({ 'books.id': 1 });
  await tmp.createIndex({ book_count: -1, name: 1 });
  await tmp.createIndex({ surname: 1 });
  await tmp.rename('printers', { dropTarget: true });
  console.log(`APPLIED: printers replaced (${docs.length} docs)`);
} else {
  console.log('dry run: nothing written (pass --apply)');
}
await mc.close();
