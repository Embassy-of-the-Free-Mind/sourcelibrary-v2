#!/usr/bin/env node
/**
 * PRIOR ART: `fix-643-milarepa-edition-language.mjs` (one record, conditional language fix,
 * field_provenance + sweep_log; the language half is copied from it) and
 * `fix-william-law-author-identity.mjs` (one record, wrong author identity; this script is
 * narrower: it re-points one book and mints no entity). `additive-mint-authors-3780.mjs`
 * mints authors docs in bulk from classified strings; one hand-checked doc does not need it.
 *
 * Two records found wrong by a Wikidata spot check (#794) and confirmed on the title pages.
 *
 * 1. Book 6a3d2a73af872ba37a51beaf, "Address Delivered before the Philadelphia Society for
 *    Promoting Agriculture" (1824). `author` was "Henry Charles Carey" (1793-1879, Wikidata
 *    Q957065) and `author_id` pointed at his authors doc. The title page (page 11 OCR) reads
 *    "... AT ITS MEETING ON THE TWENTIETH OF JULY, 1824. BY MATHEW CAREY, ESQ." and page 12
 *    repeats "delivered by Mathew Carey". Henry Charles was 31 in 1824; Mathew (1760-1839,
 *    publisher and economist, Henry's father) is the author. The book's own AI summary
 *    already says "by Mathew Carey".
 *    Wikidata check: the id given in the brief, Q1711593, is NOT Mathew Carey (its label is
 *    "edited volume"). Mathew Carey, American publisher and economist (1760-1839), is
 *    Q3298537 (instance of human; born 1760, died 1839; VIAF 6373149068460065730004 is
 *    its P214 value). That id is what this script writes.
 *    No authors doc for Mathew Carey existed (searched canonical_name, variants,
 *    variant_slugs, wikidata_id Q3298537; only `henry-charles-carey` and `john-carey` match
 *    "carey"), so one is minted here. An `entities` doc of type person named "Mathew Carey"
 *    already exists (6abde87de080f5f276650651, no wikidata_id) and is linked to it.
 *
 * 2. Book 69d5abb0f5e2a1273d900fd5, Albino Nagy (ed.), "Die philosophischen Abhandlungen des
 *    Ja'qub ben Ishaq al-Kindi" (Munster 1897). `language` said Arabic. Per-page `<language>`
 *    tags in pages.ocr.data, 2026-11-24, 130 pages: Latin 63, German 31, German+Latin 5, a
 *    dozen more mixed German/Arabic/Greek, English 2, French 1. The edition prints the medieval Latin
 *    translations of al-Kindi's treatises with a German introduction; Arabic appears only
 *    in quoted titles. `language` is the EDITION's language (language-fields.md), so Latin;
 *    German is a substantial second language (about a quarter of pages), so
 *    languages = [Latin, German] (ordered by page share, languages[0] === language) and
 *    language_multi = true. `original_language` was empty; it is set to Arabic, the work's
 *    language. text_role gate: it is `original`, not modern-translation or
 *    period-translation, so the "English edition of a foreign source" trap does not apply:
 *    this is not an English translation being relabelled toward its source, it is an
 *    Arabic label that no page supports.
 *
 * NOT changed (derived fields, reported for a person to decide; this script rewrites none):
 *   - book 1: `slug` ends "-carey" (still true of Mathew), `work_id`
 *     "local:a:henry-charles-carey:address-agriculture-before-delivered-philadelphia-
 *     promoting-society" embeds the wrong author, `normalized_author` ("carey charles
 *     henry") is replaced here because it is the search key of `author`, `summary` already
 *     names Mathew Carey, `author_link_provenance` is replaced with this correction.
 *     work_id is shared with no other book (1 holder).
 *   - book 1 `author_entity_id` (transitional FK to `entities`) pointed at Henry Charles
 *     Carey's entity 699943228eb174f845dad802; it is re-pointed at the Mathew Carey entity.
 *   - book 2: `summary` calls the book "a collection of writings by Al-Kindi" and does not
 *     say the texts are Latin; `work_id` local:a:al-kindi:al-philosophical-treatises and
 *     `title` (record says "...des al-Kindi", the volume's title is longer) untouched;
 *     `text_role: original` is itself arguable for a Latin edition of Arabic treatises
 *     (left for a person); `ai_metadata` is empty.
 *
 * WHAT READS THIS: `author`/`author_id` feed /author/ pages, the work graph and search;
 * sync-books-catalog.mjs carries both books to Supabase on its next run (updated_at is
 * bumped). `language` feeds filters and both model routers; this book is already OCR'd,
 * nothing re-OCRs. The new authors doc is picked up by the read path by variant slug.
 *
 * Usage: node --env-file=.env.production.local scripts/maintenance/fix-794-wikidata-spotcheck-records.mjs [--apply]
 */
import { MongoClient } from 'mongodb';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { setCatalogueFields } from '../lib/catalogue-fields.mjs';

const APPLY = process.argv.includes('--apply');
const ISSUE = 794;
const SCRIPT = 'fix-794-wikidata-spotcheck-records.mjs';
const SWEEP = 'fix-794-wikidata-spotcheck-records';
const now = new Date();

// ---- Book 1: author ----
const CAREY_BOOK = '6a3d2a73af872ba37a51beaf';
const WRONG_AUTHOR = 'Henry Charles Carey';
const WRONG_AUTHOR_ID = 'henry-charles-carey';
const MATHEW = {
  _id: 'mathew-carey',
  canonical_name: 'Mathew Carey',
  wikidata_id: 'Q3298537',
  entity_id: '6abde87de080f5f276650651',
};

// ---- Book 2: language ----
const KINDI_BOOK = '69d5abb0f5e2a1273d900fd5';

const uri = process.env.MONGODB_URI;
if (!uri) { console.error('MONGODB_URI is not set.'); process.exit(1); }
const mc = new MongoClient(uri);
await mc.connect();
const db = mc.db('bookstore');
const B = db.collection('books');
const A = db.collection('authors');

const carey = await B.findOne({ id: CAREY_BOOK });
const kindi = await B.findOne({ id: KINDI_BOOK });
if (!carey || !kindi) { console.error('A book was not found.'); await mc.close(); process.exit(1); }

// Verify the Wikidata id before use, every run.
const wd = await (await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${MATHEW.wikidata_id}&props=labels|descriptions&languages=en&format=json`)).json();
const wdLabel = wd.entities?.[MATHEW.wikidata_id]?.labels?.en?.value;
const wdDesc = wd.entities?.[MATHEW.wikidata_id]?.descriptions?.en?.value;
console.log(`Wikidata ${MATHEW.wikidata_id}: ${wdLabel} | ${wdDesc}`);
if (wdLabel !== 'Mathew Carey' || !/1760.1839/.test(wdDesc || '')) { console.error('Wikidata id does not verify; stopping.'); await mc.close(); process.exit(1); }

const authorDoc = await A.findOne({ _id: MATHEW._id });
const wdDoc = await A.findOne({ wikidata_id: MATHEW.wikidata_id });
if (!authorDoc && wdDoc) { console.error(`wikidata_id already on authors doc ${wdDoc._id}; link to it instead.`); await mc.close(); process.exit(1); }
const ent = await db.collection('entities').findOne({ _id: new (await import('mongodb')).ObjectId(MATHEW.entity_id) }, { projection: { name: 1, type: 1 } });
if (!ent || ent.name !== 'Mathew Carey') { console.error('Mathew Carey entity not as expected.'); await mc.close(); process.exit(1); }

const newAuthorDoc = {
  _id: MATHEW._id,
  canonical_name: MATHEW.canonical_name,
  slug: MATHEW._id,
  variants: ['Mathew Carey', 'Carey, Mathew'],
  variant_slugs: ['mathew-carey', 'carey-mathew'],
  viaf_id: null,
  wikidata_id: MATHEW.wikidata_id,
  entity_ids: [MATHEW.entity_id],
  source: 'manual-correction-794',
  wikidata_description: wdDesc,
  built_at: now,
  provenance: { type: 'manual', source: 'title page of book 6a3d2a73af872ba37a51beaf (page 11), Wikidata Q3298537', issue: ISSUE },
};

console.log('\nBook 1', CAREY_BOOK, JSON.stringify({ author: carey.author, author_id: carey.author_id, author_entity_id: carey.author_entity_id, normalized_author: carey.normalized_author }));
const careyOk = carey.author === WRONG_AUTHOR;
console.log(careyOk ? `  author: "${WRONG_AUTHOR}" -> "Mathew Carey"; author_id: ${carey.author_id} -> mathew-carey; authors doc ${authorDoc ? 'exists' : 'will be minted'}` : `  SKIP: author is "${carey.author}", expected "${WRONG_AUTHOR}".`);

const SET_LANG = { language: 'Latin', languages: ['Latin', 'German'], language_multi: true, original_language: 'Arabic', language_review: false };
console.log('\nBook 2', KINDI_BOOK, JSON.stringify({ language: kindi.language, languages: kindi.languages, language_multi: kindi.language_multi, original_language: kindi.original_language, text_role: kindi.text_role, language_review: kindi.language_review }));
let kindiOk = kindi.language === 'Arabic';
if (!kindiOk) console.log(`  SKIP: language is "${kindi.language}", expected "Arabic".`);
if (kindiOk && kindi.text_role && /translation/.test(kindi.text_role)) { kindiOk = false; console.log(`  SKIP: text_role ${kindi.text_role} needs a person.`); }
const setOriginal = !kindi.original_language; // only if empty
if (kindiOk) for (const [k, v] of Object.entries(SET_LANG)) console.log(`  ${k}: ${JSON.stringify(kindi[k])} -> ${JSON.stringify(v)}${k === 'original_language' && !setOriginal ? ' (SKIPPED: already set)' : ''}`);

if (!APPLY) { console.log('\nDry run. Pass --apply to write.'); await mc.close(); process.exit(0); }

if (careyOk) {
  if (!authorDoc) { const r = await A.insertOne(newAuthorDoc); console.log('authors inserted', r.acknowledged); }
  // The author string goes through the one catalogue writer (stamp + history, compare-and-set).
  const w = await setCatalogueFields(db, CAREY_BOOK, { author: 'Mathew Carey' }, {
    source: 'titlepage', script: SCRIPT, issue: ISSUE, confidence: 'high',
    evidence: { page_number: 11, as_printed: 'BY MATHEW CAREY, ESQ.', also: 'page 12 "delivered by Mathew Carey"' },
  });
  console.log('book 1 author modified', w.modified);
  // The thesaurus links are not catalogue claims (author-identity.md); written beside it, only while still Henry's.
  const r = await B.updateOne({ id: CAREY_BOOK, author: 'Mathew Carey', author_id: WRONG_AUTHOR_ID }, {
    $set: {
      author_id: MATHEW._id,
      author_entity_id: MATHEW.entity_id,
      normalized_author: 'carey mathew',
      updated_at: now,
      author_link_provenance: [{ run: SWEEP, method: 'title-page-correction', matched: 'Mathew Carey', authors_slug: MATHEW._id, anchored: true, confidence: 'high', issue: ISSUE, at: now }],
    },
  });
  await recordSweepAction(db, { sweep: SWEEP, book_id: CAREY_BOOK, action: 'author-corrected-from-title-page', detail: { issue: ISSUE, before: { author: carey.author, author_id: carey.author_id, author_entity_id: carey.author_entity_id, normalized_author: carey.normalized_author, author_link_provenance: carey.author_link_provenance }, wikidata_id: MATHEW.wikidata_id } });
  console.log('book 1 modified', r.modifiedCount);
}

if (kindiOk) {
  const set = { ...SET_LANG, updated_at: now,
    'field_provenance.language': {
      source: 'manual', value: 'Latin', previous_value: kindi.language, confidence: 'high',
      chosen_from: 'ocr_page_language_declaration',
      claims: [
        { source: 'ocr_page_language_declaration', value: 'Latin', detail: '63 of 130 pages Latin, ~45 German (alone or with Latin/Arabic/Greek)' },
        { source: 'import:internet_archive', value: 'Arabic' },
        { source: 'ai_enrichment', value: 'German' },
      ],
      issue: ISSUE, script: SCRIPT, date: now.toISOString(),
      note: 'Nagy 1897 edition: medieval Latin translations of al-Kindi with a German introduction; Arabic only in quoted titles.',
    } };
  if (!setOriginal) delete set.original_language;
  const r = await B.updateOne({ id: KINDI_BOOK, language: 'Arabic' }, { $set: set });
  await recordSweepAction(db, { sweep: SWEEP, book_id: KINDI_BOOK, action: 'language-relabelled-from-page-evidence', detail: { issue: ISSUE, before: { language: kindi.language, languages: kindi.languages, language_multi: kindi.language_multi, original_language: kindi.original_language, language_review: kindi.language_review } } });
  console.log('book 2 modified', r.modifiedCount);
}

const proj = { id: 1, author: 1, author_id: 1, author_entity_id: 1, normalized_author: 1, language: 1, languages: 1, language_multi: 1, original_language: 1, language_review: 1, updated_at: 1 };
console.log('read back', JSON.stringify(await B.findOne({ id: CAREY_BOOK }, { projection: proj })));
console.log('read back', JSON.stringify(await B.findOne({ id: KINDI_BOOK }, { projection: proj })));
console.log('authors', JSON.stringify(await A.findOne({ _id: MATHEW._id }, { projection: { canonical_name: 1, wikidata_id: 1, entity_ids: 1, variant_slugs: 1 } })));
await mc.close();
