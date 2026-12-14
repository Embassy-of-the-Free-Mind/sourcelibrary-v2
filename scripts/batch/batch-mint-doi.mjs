#!/usr/bin/env node
/**
 * Which books are ready for a DOI, and what their front matter would read like.
 *
 * It does not mint. It used to, with its own Zenodo client, file and edition record,
 * which drifted from the site's: a second, worse way to make a permanent record
 * (v3#2181). A DOI is minted by the site's own route, which builds the EPUB and text,
 * writes the record with src/lib/zenodo-metadata.ts and refuses what cannot be right.
 *
 * Nor does it write front matter. Its `--sample` mode asked a paid Gemini model for an
 * introduction and a methodology from a prompt that stated things false of many books
 * (v3#2181). Front matter is supplied to, or made by, the site's front-matter route,
 * whose methodology is built from the records.
 *
 * Usage:
 *   node scripts/batch/batch-mint-doi.mjs                      # List eligible books
 *   node scripts/batch/batch-mint-doi.mjs --book-id <id>       # Check one book
 *   node scripts/batch/batch-mint-doi.mjs --min-quality 70     # Custom quality threshold
 *
 * Environment:
 *   set -a; source .env.production.local; set +a; node scripts/batch/batch-mint-doi.mjs
 */

import { MongoClient } from 'mongodb';
import { IMPRINT_PAGES, screenBookPages, screenImprint } from '../lib/modern-intrusion.mjs';

// ── Config ──────────────────────────────────────────────────────────

const DEFAULT_LIMIT = 50;
const DEFAULT_MIN_QUALITY = 50;
const DEFAULT_MIN_TRANSLATION_PCT = 0.9;
const HOW_TO_MINT = 'To mint: create the edition and its front matter on the book, then POST /api/books/<id>/editions/mint-doi.';

// ── Parse args ──────────────────────────────────────────────────────

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const getArg = (f) => { const i = args.indexOf(f); return i >= 0 && i + 1 < args.length ? args[i + 1] : null; };

const ALLOW_ANON = hasFlag('--allow-anon');
const LIMIT = parseInt(getArg('--limit') || String(DEFAULT_LIMIT));
const BOOK_ID = getArg('--book-id');
const MIN_QUALITY = parseInt(getArg('--min-quality') || String(DEFAULT_MIN_QUALITY));
const MIN_TRANSLATION_PCT = parseFloat(getArg('--min-pct') || String(DEFAULT_MIN_TRANSLATION_PCT));

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  if (hasFlag('--mint') || hasFlag('--sample')) {
    console.error(`This script only lists. ${HOW_TO_MINT}`);
    process.exit(1);
  }
  console.log(`\n=== Books ready for a DOI ===`);
  console.log(`Limit: ${LIMIT} | Min quality: ${MIN_QUALITY} | Min translation: ${(MIN_TRANSLATION_PCT * 100).toFixed(0)}%\n`);

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');

  try {
    // Build query
    const matchQuery = {
      hidden: { $ne: true },
      pages_ocr: { $gt: 0 },
      quality_score: { $gte: MIN_QUALITY },
      // --allow-anon admits authorless works (minted with creator "Anonymous")
      ...(ALLOW_ANON ? {} : { author: { $nin: [null, '', 'Unknown', 'Anonymous'] } }),
      language: { $nin: [null, '', 'Unknown'] },
      $or: [
        { 'reading_summary.overview': { $exists: true } },
        { 'index.generatedAt': { $exists: true } },
      ],
      // A book minted by the route carries its DOI on the edition too; either means minted.
      doi: { $exists: false },
      'editions.doi': { $exists: false },
    };

    if (BOOK_ID) {
      matchQuery.id = BOOK_ID;
      delete matchQuery.doi; // Allow re-checking specific books
      delete matchQuery['editions.doi'];
    }

    const eligible = await db.collection('books').aggregate([
      { $match: matchQuery },
      // The HONEST denominator (#4442): blank leaves carry no translation because
      // they have nothing to translate, so counting them against the book is the
      // numerator-excludes-what-the-denominator-does-not error that `page-counts.mjs`
      // exists to prevent. Measured 2026-09-20: Antoninus of Florence's
      // *Confessionale* read 84.9% and was withheld from a DOI while being 100%
      // translated — all 54 of its "missing" pages are `page_type: blank`. 20,447
      // of 41,920 readable books carry blank leaves, so this understated half the
      // corpus.
      { $addFields: {
        _translatable: { $max: [{ $subtract: ['$pages_ocr', { $ifNull: ['$pages_blank', 0] }] }, 0] },
      } },
      { $addFields: { _pct: { $cond: [{ $gt: ['$_translatable', 0] }, { $divide: ['$pages_translated', '$_translatable'] }, 0] } } },
      { $match: { _pct: { $gte: MIN_TRANSLATION_PCT } } },
      { $sort: { quality_score: -1, pages_translated: -1 } },
      { $limit: BOOK_ID ? 1 : LIMIT },
      { $project: { id: 1, title: 1, display_title: 1, author: 1, language: 1, published: 1, place_published: 1, publisher: 1, ustc_id: 1, quality_score: 1, pages_count: 1, pages_ocr: 1, pages_translated: 1, _pct: 1, slug: 1, ia_identifier: 1, ia_id: 1, categories: 1, chapters: 1, is_first_translation: 1, reading_summary: 1, index: 1 } }
    ]).toArray();

    // quality_score is not a fabrication screen (#4960): Kircher's Iter extaticum II scored 100 with
    // a 2011 nephrology journal's contents as the English of p.170. A book with any page that cannot
    // belong to its date is held out of every mode here until a person reads the page.
    const screened = [];
    for (const b of eligible) {
      const pages = await db.collection('pages')
        .find({ book_id: b.id, 'translation.data': { $exists: true, $ne: '' } }, { projection: { page_number: 1, 'translation.data': 1 } })
        .toArray();
      const frontMatter = await db.collection('pages')
        .find({ book_id: b.id, page_number: { $lte: IMPRINT_PAGES } }, { projection: { page_number: 1, 'ocr.data': 1 } })
        .toArray();
      const imprints = screenImprint(frontMatter);
      if (imprints.length) {
        console.log(`HOLD ${b.id} ${(b.display_title || b.title || '').slice(0, 60)} — modern imprint on p.${imprints.map(i => i.page_number).join(', p.')} (${[...new Set(imprints.flatMap(i => i.hits.map(h => h.marker)))].join(', ')}). Read the colophon.`);
        continue;
      }
      const flagged = screenBookPages(b, pages);
      if (!flagged.length) { screened.push(b); continue; }
      console.log(`HOLD ${b.id} ${(b.display_title || b.title || '').slice(0, 60)} — modern intrusion on p.${flagged.map(f => f.page_number).join(', p.')} (${[...new Set(flagged.flatMap(f => f.hits.map(h => h.marker)))].join(', ')}). Read it: node scripts/audit/detect-modern-intrusion.mjs --book-id ${b.id}`);
    }
    if (screened.length < eligible.length) console.log('');
    eligible.splice(0, eligible.length, ...screened);

    console.log(`Found ${eligible.length} eligible book(s)\n`);

    if (eligible.length === 0) {
      console.log('No books match the criteria.');
      await client.close();
      return;
    }

    console.log('Top candidates:\n');
    console.log('  # | Score | Trans% | Pages | Author / Title');
    console.log('----+-------+--------+-------+' + '-'.repeat(60));
    eligible.forEach((b, i) => {
      const pct = ((b._pct || 0) * 100).toFixed(0);
      const title = (b.display_title || b.title || '').substring(0, 50);
      const author = (b.author || '').substring(0, 20);
      console.log(`${String(i + 1).padStart(3)} | ${String(b.quality_score).padStart(5)} | ${pct.padStart(5)}% | ${String(b.pages_translated).padStart(5)} | ${author} / ${title}`);
    });
    console.log(`\n${HOW_TO_MINT}`);
  } finally {
    await client.close();
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
