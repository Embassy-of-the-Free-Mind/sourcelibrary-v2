#!/usr/bin/env node
/**
 * PRIOR ART: `fix-794-wikidata-spotcheck-records.mjs` (same shape: hand-checked records, compare-and-set through
 * setCatalogueFields, dry run first). Nothing else corrects a year from a title page in a small hand-checked set.
 *
 * Eleven catalogue values found wrong by `scripts/audit/catalogue-vs-wikidata.mjs` (#880): the matched Wikidata
 * edition item disagreed, the title page was read (pages.ocr.data, 2026-11-24), and it shows OUR value is wrong.
 * Each row below says what the page prints. Only the field(s) that still hold the wrong value are written, so a
 * record someone has since corrected is skipped, and every write goes through setCatalogueFields (stamp with
 * previous_value, compare-and-set).
 *
 * NOT changed, although the detector flagged them (the title page does not settle them, or Wikidata's item is the
 * work or another volume): Thunberg De plantis venenatis (1785 vs 1822), Tichenor (1924 vs 1922), Dee Monas
 * (1591 vs 1564), Ocean of Story (1924 vs 1928), Gessner Liber II (1554 vs 1587), Theophrastus Loeb language
 * (Greek vs English; the Loeb text is bilingual, left for the language_review queue), Persoon (fascicles 1803-1808),
 * and every row where our value matches the title page (those are Wikidata-side, listed on #880).
 *
 * author: book 6953a55277f38f6761bcfb62 was "Niebuhr (ed.)", the series editor of the Corpus Scriptorum Historiae
 * Byzantinae; the title page of this volume names GEORGIUS CEDRENUS. author_id moves to the existing authors doc
 * george-cedrenus, whose wikidata_id Q360883 is the P50 of the Wikidata item for this edition. author_id is a link, not
 * a catalogue claim (author-identity.md), so it is written beside the stamped `author`, only while still niebuhr.
 *
 * WHAT READS THIS: year/published feed citations, sort order and the year filters; sync-books-catalog.mjs carries
 * them to Supabase on its next run (updated_at is bumped). author/author_id feed /author/ pages and work_id keys
 * (`work_id` embeds the old author and is left for a person; its holders are not changed here).
 *
 * Usage: node --env-file=.env.production.local scripts/maintenance/fix-880-catalogue-vs-wikidata-records.mjs [--apply]
 */
import { MongoClient } from 'mongodb';
import { setCatalogueFields } from '../lib/catalogue-fields.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';

const APPLY = process.argv.includes('--apply');
const ISSUE = 880;
const SCRIPT = 'scripts/maintenance/fix-880-catalogue-vs-wikidata-records.mjs';
const SWEEP = 'fix-880-catalogue-vs-wikidata-records';

// fields: which of year/published may hold `old`; page: title page; as_printed: what it says.
const YEARS = [
  { id: '6953dd3677f38f6761be70c8', fields: ['year'], old: 1105, to: 1909, page: 7, as_printed: 'TRANSLATED FOR THE FIRST TIME INTO ENGLISH BY CLAUD FIELD, M.A. LONDON JOHN MURRAY ... 1909' },
  { id: '6955d9cd8407b7c9ae2131a5', fields: ['year', 'published'], old: 1662, to: 1669, page: 5, as_printed: 'Apud Henricum et Theod. Boom, Aº. 1669' },
  { id: '6953e55477f38f6761bf02f2', fields: ['year', 'published'], old: 1894, to: 1847, page: 5, as_printed: 'THE SYDENHAM SOCIETY ... LONDON MDCCCXLVII' },
  { id: '6953a96577f38f6761bd61d8', fields: ['year', 'published'], old: 1855, to: 1830, page: 10, as_printed: 'IMPENSIS ED. WEBERI MDCCCXXX' },
  { id: '6953a55277f38f6761bcfb62', fields: ['year', 'published'], old: 1828, to: 1839, page: 7, as_printed: 'GEORGIUS CEDRENUS. TOMUS ALTER. BONNAE IMPENSIS ED. WEBERI MDCCCXXXIX' },
  { id: '69aebff436a4ffb2dcfb6471', fields: ['year', 'published'], old: 1841, to: 1897, page: 3, as_printed: 'IOANNES ZONARAS. TOMUS III. BONNAE IMPENSIS ED. WEBERI MDCCCXCVII' },
  { id: '6a9f3ff883c3b522416e8547', fields: ['year', 'published'], old: 1875, to: 1876, page: 9, as_printed: 'MADRID IMPRENTA DE MIGUEL GINESTA ... 1876 (Tomo IV)' },
  { id: '6959109becb01322b3067bf4', fields: ['year', 'published'], old: 1820, to: 1807, page: 5, as_printed: 'VOLUMEN I. UPSALIAE, MDCCCVII' },
  { id: '69aebb8e6e076d07213e94ba', fields: ['year', 'published'], old: 1854, to: 1855, page: 6, as_printed: 'THE WORKS OF PHILO JUDAEUS ... VOL. IV. LONDON: HENRY G. BOHN ... 1855' },
  { id: '6a9f34249a132af385445e5a', fields: ['year', 'published'], old: 1870, to: 1893, page: 7, as_printed: 'طبع في مدينة ليدن المحروسة بمطبعة بريل سنة ١٨٩٣ (Leiden, Brill, 1893)' },
];
const CEDRENUS = { id: '6953a55277f38f6761bcfb62', old_author: 'Niebuhr (ed.)', old_author_id: 'niebuhr', author: 'Georgius Cedrenus', author_id: 'george-cedrenus', wikidata_id: 'Q360883', page: 7 };

if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set.'); process.exit(1); }
const mc = new MongoClient(process.env.MONGODB_URI);
await mc.connect();
const db = mc.db('bookstore');
const B = db.collection('books');
const proj = { id: 1, title: 1, year: 1, published: 1, author: 1, author_id: 1, year_source: 1 };
let written = 0;

for (const r of YEARS) {
  const b = await B.findOne({ id: r.id }, { projection: proj });
  if (!b) { console.log(`MISSING ${r.id}`); continue; }
  const set = {};
  for (const f of r.fields) if (b[f] != null && String(b[f]) === String(r.old)) set[f] = typeof b[f] === 'number' ? r.to : String(r.to);
  console.log(`${r.id} ${String(b.title).slice(0, 48)} | year=${b.year} published=${b.published} -> ${JSON.stringify(set)}`);
  if (!Object.keys(set).length) { console.log('  SKIP: no field still holds', r.old); continue; }
  if ('year' in set) set.year_source = 'titlepage';
  if (!APPLY) continue;
  const w = await setCatalogueFields(db, r.id, set, {
    source: 'titlepage', script: SCRIPT, issue: ISSUE, confidence: 'high',
    evidence: { page_number: r.page, as_printed: r.as_printed, found_by: 'catalogue-vs-wikidata.mjs' },
  });
  await recordSweepAction(db, { sweep: SWEEP, book_id: r.id, action: 'year-corrected-from-title-page', detail: { issue: ISSUE, before: w.before, after: w.changed } });
  written += w.modified;
}

const c = await B.findOne({ id: CEDRENUS.id }, { projection: proj });
const adoc = await db.collection('authors').findOne({ _id: CEDRENUS.author_id }, { projection: { wikidata_id: 1, canonical_name: 1 } });
console.log(`\nCedrenus author: "${c.author}" / ${c.author_id} -> "${CEDRENUS.author}" / ${CEDRENUS.author_id}; authors doc ${JSON.stringify(adoc)}`);
const cedOk = c.author === CEDRENUS.old_author && adoc?.wikidata_id === CEDRENUS.wikidata_id;
if (!cedOk) console.log('  SKIP: author or authors doc is not as expected.');
if (APPLY && cedOk) {
  const w = await setCatalogueFields(db, CEDRENUS.id, { author: CEDRENUS.author }, {
    source: 'titlepage', script: SCRIPT, issue: ISSUE, confidence: 'high',
    evidence: { page_number: CEDRENUS.page, as_printed: 'GEORGIUS CEDRENUS. TOMUS ALTER.', replaced: 'series editor Niebuhr' },
  });
  const u = await B.updateOne({ id: CEDRENUS.id, author: CEDRENUS.author, author_id: CEDRENUS.old_author_id }, {
    $set: { author_id: CEDRENUS.author_id, normalized_author: 'cedrenus georgius', updated_at: new Date(),
      author_link_provenance: [{ run: SWEEP, method: 'title-page-correction', matched: CEDRENUS.author, authors_slug: CEDRENUS.author_id, anchored: true, confidence: 'high', issue: ISSUE, at: new Date() }] },
  });
  await recordSweepAction(db, { sweep: SWEEP, book_id: CEDRENUS.id, action: 'author-corrected-from-title-page', detail: { issue: ISSUE, before: { author: CEDRENUS.old_author, author_id: CEDRENUS.old_author_id } } });
  console.log('cedrenus author modified', w.modified, 'link modified', u.modifiedCount);
  written += w.modified;
}

if (!APPLY) console.log('\nDry run. Pass --apply to write.');
else {
  console.log(`\nwrote ${written} setCatalogueFields updates; read back:`);
  for (const id of [...YEARS.map((r) => r.id)]) console.log(JSON.stringify(await B.findOne({ id }, { projection: { ...proj, 'field_provenance.year.source': 1, 'field_provenance.published.source': 1 } })));
}
await mc.close();
