#!/usr/bin/env node
/**
 * Census of facing-page Loeb editions, and the writer of their book-level flag (#8321).
 *
 * PRIOR ART: scripts/maintenance/relabel-bilingual-edition.mjs — reads the
 * per-leaf language of ONE book to relabel `books.language`; it neither pairs
 * leaves nor reads printed page numbers. scripts/audit/english-served-divergence.mjs
 * — measures how far a served English text drifts from the OCR on English-original
 * books, not which books are facing-page editions. Neither enumerates Loebs.
 *
 * A Loeb prints the Greek or Latin on the left and the published English on the
 * right. We hold both as separate leaves, and on a book catalogued Greek or
 * Latin the English leaf carries a stored AI REWORDING of the Loeb's English
 * that every door served as "the translation" (#2784 comment 2026-11-07:
 * Herodotus IV.95, "a meanly-living and simple-witted folk" served as "a people
 * who lived quite simply and were somewhat naive"). A corpus-wide "English leaf
 * → serve the OCR" rule is unsafe (most English leaves of non-English books are
 * library stamps), so the serving rule keys off a book-level flag this script
 * writes: `books.facing_translation`.
 *
 * Per candidate book (title / publisher / catalogue publisher or description
 * matching /loeb|heinemann/i):
 *   - classify every leaf with leafRole (scripts/lib/facing-translation.mjs,
 *     built on isEnglishOriginalPage): original / translation / neither;
 *   - count facing pairs: an original leaf whose next leaf is English and whose
 *     printed page number is one less (FACING_PAIRING_RULE);
 *   - flag when ≥ MIN_LEAVES originals, ≥ MIN_LEAVES English leaves, and the
 *     ≥ MIN_LEAVES pairs cover ≥ MIN_PAIR_SHARE of the smaller side ("mostly alternate");
 *   - only books published MIN_YEAR..MAX_YEAR (US public domain) are eligible;
 *   - the translator credited is the one the title page names (translatorOf), never the catalogue's;
 *   - frame shape: a book whose frames are landscape (image_width > image_height)
 *     or whose transcriptions carry two printed page numbers is stored as
 *     two-leaf SPREADS, not leaves. It is never flagged or paired: it is listed
 *     as needing the split lane first (#7605), and a flag this detector wrote
 *     earlier on it is removed by --apply.
 *
 * DRY RUN BY DEFAULT: writes the per-book census to --out (jsonl) and prints
 * counts. `--apply` $sets `facing_translation` on the eligible flagged books
 * (only where it is absent or was written by this detector), logs one
 * `sweep_log` row per book, and prints the modifiedCount. Reversible: unset the
 * field. Never touches visibility, text or translations.
 *
 *   node --env-file=.env.production.local scripts/maintenance/loeb-facing-census.mjs [--out=PATH] [--book=<id>]
 *   node --env-file=.env.production.local scripts/maintenance/loeb-facing-census.mjs --apply
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { FACING_PAIRING_RULE, FACING_CENSUS, facingCensus, facingEligible, publicationYear, titlePageTranslator } from '../lib/facing-translation.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=');
const APPLY = process.argv.includes('--apply');
const ONE_BOOK = arg('book');
const OUT = arg('out') || path.join('scripts', 'maintenance', 'output', 'loeb-facing-census.jsonl');
const DETECTOR = 'loeb-facing-census/v1';
// The thresholds (MIN_LEAVES, MIN_PAIR_SHARE, the 1912–1930 years, SPREAD_SHARE) and the rule itself live in
// scripts/lib/facing-translation.mjs facingCensus / facingEligible, shared with split-swap.mjs --facing-edition (#1256).
// The series began in 1912: a catalogued year before it (Seneca's Epistulae "1512", Plato's Theaetetus "1869") is a
// wrong year, not an early Loeb, and the real one may be after 1930, so such a book is reported, never flagged.
const RE = /loeb|heinemann/i;

/**
 * The translator the flag credits (#1256 follow-up c). Never `prior_translation` or `books.translator`: they describe an
 * EARLIER translation of the work (Whiston on the Loeb Josephus II, Goodwin on Moralia 2, Rawlinson on Herodotus), not
 * the English printed here. A credit already on the flag is kept: those were checked against the title page by hand
 * (sweep loeb-translator-credit-1216) and are often fuller than the title-page line ("Earnest Cary (on the basis of
 * the version of Herbert Baldwin Foster)"). An empty one is filled from the book's own title page
 * (titlePageTranslator), or left unset. When the title page names someone whose surname the kept credit lacks, the
 * row says so (`translator_disagrees`) for a person to check; the census does not overwrite it.
 * Returns { translator, from: 'kept' | 'title-page' | null, title_page, disagrees }.
 */
function translatorOf(book, pages) {
  const read = titlePageTranslator(pages);
  const had = typeof book.facing_translation?.translator === 'string' ? book.facing_translation.translator.trim() : '';
  if (had) {
    const surname = read?.split(' ').pop().toLowerCase();
    return { translator: had, from: 'kept', title_page: read, disagrees: !!read && !had.toLowerCase().includes(surname) };
  }
  return { translator: read, from: read ? 'title-page' : null, title_page: read, disagrees: false };
}

function matchedOn(book) {
  const fields = {
    title: book.title, publisher: book.publisher,
    'catalog_metadata.publisher': book.catalog_metadata?.publisher,
    'catalog_metadata.description': book.catalog_metadata?.description,
    'dublin_core.dc_publisher': book.dublin_core?.dc_publisher,
  };
  return Object.entries(fields).filter(([, v]) => RE.test(String(v ?? ''))).map(([k]) => k);
}

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'bookstore');

const filter = ONE_BOOK ? { id: ONE_BOOK } : {
  $or: [
    { title: RE }, { publisher: RE }, { series: RE },
    { 'catalog_metadata.publisher': RE }, { 'catalog_metadata.description': RE },
    { 'dublin_core.dc_publisher': RE },
  ],
};
const books = await db.collection('books').find(filter, {
  projection: {
    _id: 1, id: 1, title: 1, author: 1, year: 1, published: 1, publisher: 1, language: 1,
    visible: 1, pages_count: 1, translator: 1, 'prior_translation.translators': 1,
    'translation_state.english_original': 1, 'catalog_metadata.publisher': 1,
    'catalog_metadata.description': 1, 'dublin_core.dc_publisher': 1, facing_translation: 1,
  },
}).toArray();
console.error(`${books.length} candidate books`);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const out = fs.createWriteStream(OUT);
const rows = [];
let n = 0;
for (const book of books) {
  n++;
  const pages = await db.collection('pages').find(
    { book_id: book.id, page_number: { $gte: 0 } },
    { projection: { page_number: 1, 'ocr.data': 1, printed_page: 1, image_width: 1, image_height: 1 } },
  ).sort({ page_number: 1 }).toArray();
  const census = facingCensus(pages);
  const year = publicationYear(book);
  const credit = translatorOf(book, pages);
  const row = {
    book_id: book.id, title: book.title, author: book.author ?? null, language: book.language ?? null,
    year, visible: book.visible === true, pages: pages.length,
    english_original: book.translation_state?.english_original ?? null,
    translator: credit.translator, translator_from: credit.from, translator_title_page: credit.title_page,
    translator_disagrees: credit.disagrees,
    matched_on: matchedOn(book),
    ...census, eligible: facingEligible(census, year),
    already_flagged: !!book.facing_translation,
  };
  rows.push(row);
  out.write(JSON.stringify(row) + '\n');
  if (n % 25 === 0) console.error(`  ${n}/${books.length}`);
}
await new Promise((r) => out.end(r));

const count = (f) => rows.filter(f).length;
console.log(JSON.stringify({
  candidates: rows.length,
  facing: count((r) => r.facing),
  facing_le_1930: count((r) => r.eligible),
  facing_le_1930_visible: count((r) => r.eligible && r.visible),
  facing_no_year: count((r) => r.facing && r.year === null),
  facing_year_before_series: count((r) => r.facing && r.year !== null && r.year < FACING_CENSUS.MIN_YEAR),
  facing_after_1930: count((r) => r.facing && r.year !== null && r.year > FACING_CENSUS.MAX_YEAR),
  spreads_need_split: count((r) => r.spreads),
  translator_from_title_page: count((r) => r.eligible && r.translator_from === 'title-page'),
  translator_disagrees: rows.filter((r) => r.eligible && r.translator_disagrees).map((r) => `${r.book_id} ${r.translator} | title page: ${r.translator_title_page}`),
  out: OUT,
}, null, 1));

if (APPLY) {
  const now = new Date();
  const eligible = rows.filter((r) => r.eligible);
  let modified = 0;
  const logged = [];
  for (const r of eligible) {
    const value = {
      source: 'published', series: 'loeb',
      ...(r.translator ? { translator: r.translator, translator_from: r.translator_from } : {}),
      year: r.year, pairing: FACING_PAIRING_RULE, detected_at: now, detector: DETECTOR,
      pairs: r.pairs,
    };
    // Only where absent or our own: a hand-set flag is never overwritten.
    const res = await db.collection('books').updateOne(
      { id: r.book_id, $or: [{ facing_translation: { $exists: false } }, { 'facing_translation.detector': DETECTOR }] },
      { $set: { facing_translation: value } },
    );
    modified += res.modifiedCount;
    if (res.modifiedCount) {
      logged.push({ sweep: 'loeb-facing-census-8321', book_id: r.book_id, action: 'set-facing-translation', detail: value });
    }
  }
  // A book this detector flagged that is no longer eligible (e.g. now seen to be spreads) loses the flag.
  const dropped = rows.filter((r) => !r.eligible && r.already_flagged);
  let unset = 0;
  for (const r of dropped) {
    const res = await db.collection('books').updateOne(
      { id: r.book_id, 'facing_translation.detector': DETECTOR },
      { $unset: { facing_translation: '' } },
    );
    unset += res.modifiedCount;
    if (res.modifiedCount) {
      logged.push({ sweep: 'loeb-facing-census-8321', book_id: r.book_id, action: 'unset-facing-translation',
        detail: { spreads: r.spreads, landscape_share: r.landscape_share, two_number_share: r.two_number_share } });
    }
  }
  if (logged.length) await recordSweepActions(db, logged);
  console.log(JSON.stringify({ eligible: eligible.length, modifiedCount: modified, unsetCount: unset, sweep_log_rows: logged.length }));
}
await client.close();
