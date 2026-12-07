#!/usr/bin/env node
/**
 * marker-over-content — pages whose translation is the pipeline's blank marker
 * "[Blank page — no translatable content]" while the OCR transcribed words (#1057).
 *
 * PRIOR ART: scripts/audit/detect-fabricated-ocr.mjs (#4149) finds the opposite
 * failure (OCR invented for a blank leaf) from the image. scripts/lib/blank-page-guard.mjs
 * `blankReadOverText` (#8632) refuses a blank OCR READ written over stored text; it guards
 * the OCR write, not a translation marker left behind after the OCR changed. Its
 * `transcriptionBody` is the body measure used here, called, not restated.
 * scripts/audit/detect-fabricated-translation.mjs treats the marker as an
 * acknowledgement and never asks whether the page was really empty.
 *
 * WHAT IT FLAGS. All three hold:
 *   1. translation.data is the marker (any dash, whitespace or case variant),
 *   2. the OCR body (transcriptionBody: metadata elements such as <warning>, <meta>,
 *      <image-desc>, <vocab> are removed with their contents, then markup tags) is non-empty,
 *   3. neither pages.page_type nor the OCR's own <page-type> says "blank".
 * Two bands, reported separately:
 *   content  body > --min-body (default 150, the #1057 definition): words the reader cannot see.
 *   note     body 1..min-body: a short inscription, shelfmark, folio count or ex-libris.
 *            The Kitab al-Bulhan pages that opened #1057 are in this band (6 and 16
 *            characters), so the 150 threshold alone would have missed both.
 *
 * Why it happens: the marker was written when the page's OCR said blank; the OCR was later
 * re-read and found text, and the page was never re-translated. Measured on the first
 * corpus run (2026-11-25): all 178 flagged pages have ocr.updated_at after the marker's
 * translation.updated_at, and every marker is translation.source 'system'.
 *
 * First run, 2026-11-25, 571,083 books with pages, 745 s: 91,987 marker pages; 73 flagged
 * content band, 105 note band (+2 Kitab al-Bulhan pages repaired before the scan reached them).
 * The note band is mostly library labels, shelfmarks and binder's tickets; the content band
 * includes real printed pages (a preface, an index) and papyrus-plate fragments. #1057.
 *
 * HOW IT READS. Never one unindexed scan of `pages` (that timed out, #1057). It lists
 * books with pages_count > 0, then queries pages in batches of book_ids through the
 * {book_id, page_number} index, filtering on the marker server-side.
 *
 * CONTROLS run first; a failed control aborts before any count is printed:
 *   - fixture positives / negatives for the predicate,
 *   - live positives: Kitab al-Bulhan (6953b56577f38f6761bd979d) p4 and p363. Once their
 *     translations are repaired, the control reads the marker from the page_revisions row
 *     the repair wrote (source 'marker-over-content-1057') against the page's current OCR.
 *   - live negatives: the same book's p360 and p362, true blank leaves carrying the marker.
 *
 * Usage:
 *   set -a; source .env.production.local; set +a
 *   node scripts/audit/marker-over-content.mjs                    # all books with pages
 *   node scripts/audit/marker-over-content.mjs --book <id> [--book <id>]
 *   node scripts/audit/marker-over-content.mjs --visible-only --out $JOB_SCRATCH/hits.jsonl
 * Options: --min-body N (150)  --batch N (300 book ids per query)  --top N (40 books listed)
 *          --controls-only
 * Read-only. Writes nothing to Mongo; --out writes one JSON line per flagged page.
 */
import { MongoClient } from 'mongodb';
import { createWriteStream } from 'fs';
import { transcriptionBody } from '../lib/blank-page-guard.mjs';

export const MARKER_RE = /^\s*\[\s*blank page\s*[—–-]+\s*no translatable content\s*\]\s*$/i;
const MARKER_QUERY = /^\s*\[\s*blank page/i; // server-side prefilter (left-anchored); MARKER_RE decides
export const REPAIR_SOURCE = 'marker-over-content-1057';

const ocrSaysBlank = (ocr) => /<page-type>\s*blank\s*<\/page-type>/i.test(ocr || '');

/** null when the page is not flagged, else { band, body_chars, body }. */
export function classify({ translation, ocr, pageType }, minBody = 150) {
  if (!MARKER_RE.test(translation || '')) return null;
  if (String(pageType || '').toLowerCase() === 'blank' || ocrSaysBlank(ocr)) return null;
  const body = transcriptionBody(ocr || '');
  if (!body) return null;
  return { band: body.length > minBody ? 'content' : 'note', body_chars: body.length, body };
}

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const args = process.argv.slice(2);
const MIN_BODY = Number(arg('--min-body', 150));
const BATCH = Number(arg('--batch', 300));
const TOP = Number(arg('--top', 40));
const OUT = arg('--out', null);
const VISIBLE_ONLY = args.includes('--visible-only');
const CONTROLS_ONLY = args.includes('--controls-only');
const BOOKS = args.flatMap((a, i) => (a === '--book' ? [args[i + 1]] : []));

const BULHAN = '6953b56577f38f6761bd979d';

function fixtureControls() {
  const M = '[Blank page — no translatable content]';
  const long = 'Lorem ipsum dolor sit amet, '.repeat(8);
  const cases = [
    ['content band', { translation: M, ocr: `<page-type>text</page-type>\n${long}`, pageType: 'text' }, 'content'],
    ['en-dash variant', { translation: ' [Blank page – no translatable content] ', ocr: long, pageType: 'text' }, 'content'],
    ['short note', { translation: M, ocr: '<warning>pencil</warning>\nii + 180 folios.', pageType: 'text' }, 'note'],
    ['blank page_type', { translation: M, ocr: long, pageType: 'blank' }, null],
    ['OCR says blank', { translation: M, ocr: `<page-type>blank</page-type><meta>${long}</meta>`, pageType: undefined }, null],
    ['metadata only', { translation: M, ocr: `<page-type>text</page-type><image-desc>${long}</image-desc>`, pageType: 'text' }, null],
    ['real translation', { translation: 'In the name of God.', ocr: long, pageType: 'text' }, null],
  ];
  let ok = true;
  for (const [name, input, want] of cases) {
    const got = classify(input, MIN_BODY)?.band ?? null;
    const pass = got === want;
    if (!pass) ok = false;
    console.log(`FIXTURE ${name}: ${pass ? 'ok' : `FAILED (want ${want}, got ${got})`}`);
  }
  return ok;
}

async function liveControls(db) {
  let ok = true;
  const pages = db.collection('pages');
  for (const p of [4, 363]) {
    const pg = await pages.findOne({ book_id: BULHAN, page_number: p }, { projection: { id: 1, page_type: 1, 'ocr.data': 1, 'translation.data': 1 } });
    let translation = pg?.translation?.data;
    let via = 'live page';
    if (!MARKER_RE.test(translation || '')) {
      const rev = await db.collection('page_revisions').findOne(
        { page_id: pg?.id, field: 'translation', source: REPAIR_SOURCE, aborted: { $exists: false } },
        { sort: { created_at: 1 } });
      translation = rev?.data;
      via = `page_revisions ${rev?.id ?? '(none)'}`;
    }
    const hit = pg && classify({ translation, ocr: pg.ocr?.data, pageType: pg.page_type }, MIN_BODY);
    console.log(`POSITIVE Kitab al-Bulhan p${p} (${via}): ${hit ? `fires ✓ band=${hit.band} body=${hit.body_chars}` : 'MISSES ✗'}`);
    if (!hit) ok = false;
  }
  for (const p of [360, 362]) {
    const pg = await pages.findOne({ book_id: BULHAN, page_number: p }, { projection: { page_type: 1, 'ocr.data': 1, 'translation.data': 1 } });
    const hit = pg && classify({ translation: pg.translation?.data, ocr: pg.ocr?.data, pageType: pg.page_type }, MIN_BODY);
    const present = MARKER_RE.test(pg?.translation?.data || '');
    console.log(`NEGATIVE Kitab al-Bulhan p${p} (blank leaf${present ? '' : ', marker no longer present'}): ${hit ? 'FALSE POSITIVE ✗' : 'silent ✓'}`);
    if (hit) ok = false;
  }
  return ok;
}

async function main() {
  const fixturesOk = fixtureControls();
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  try {
    const liveOk = await liveControls(db);
    if (!fixturesOk || !liveOk) {
      console.error('\nCONTROLS FAILED — aborting before any count.');
      process.exitCode = 1;
      return;
    }
    if (CONTROLS_ONLY) return;

    const bookFilter = BOOKS.length ? { id: { $in: BOOKS } } : { pages_count: { $gt: 0 }, ...(VISIBLE_ONLY ? { visible: true } : {}) };
    const books = await db.collection('books')
      .find(bookFilter, { projection: { id: 1, title: 1, visible: 1, language: 1, pages_count: 1 } }).toArray();
    const byId = new Map(books.map((b) => [b.id, b]));
    console.log(`\nScanning ${books.length} books in batches of ${BATCH} (min body ${MIN_BODY})…`);

    const out = OUT ? createWriteStream(OUT) : null;
    const perBook = new Map();
    const tally = { marker_pages: 0, blank_ok: 0, metadata_only: 0, content: 0, note: 0 };
    const t0 = Date.now();
    for (let i = 0; i < books.length; i += BATCH) {
      const ids = books.slice(i, i + BATCH).map((b) => b.id);
      const cur = db.collection('pages').find(
        { book_id: { $in: ids }, 'translation.data': { $regex: MARKER_QUERY } },
        { projection: { id: 1, book_id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'translation.data': 1, 'translation.source': 1, 'translation.updated_at': 1, 'ocr.updated_at': 1 } }).batchSize(1000);
      for await (const pg of cur) {
        if (!MARKER_RE.test(pg.translation?.data || '')) continue;
        tally.marker_pages++;
        const ocr = pg.ocr?.data || '';
        const hit = classify({ translation: pg.translation.data, ocr, pageType: pg.page_type }, MIN_BODY);
        if (!hit) {
          if (String(pg.page_type || '').toLowerCase() === 'blank' || ocrSaysBlank(ocr)) tally.blank_ok++;
          else tally.metadata_only++;
          continue;
        }
        tally[hit.band]++;
        const b = byId.get(pg.book_id);
        const row = perBook.get(pg.book_id) || { book_id: pg.book_id, title: b?.title, visible: !!b?.visible, language: b?.language, content: 0, note: 0, pages: [] };
        row[hit.band]++;
        row.pages.push(pg.page_number);
        perBook.set(pg.book_id, row);
        out?.write(JSON.stringify({
          page_id: pg.id, book_id: pg.book_id, page_number: pg.page_number, visible: !!b?.visible,
          band: hit.band, body_chars: hit.body_chars, body_head: hit.body.slice(0, 160),
          page_type: pg.page_type ?? null, ocr_updated_at: pg.ocr?.updated_at ?? null,
          translation_updated_at: pg.translation?.updated_at ?? null, translation_source: pg.translation?.source ?? null,
        }) + '\n');
      }
      if ((i / BATCH) % 100 === 0) process.stderr.write(`  ${Math.min(i + BATCH, books.length)}/${books.length} books, ${tally.content + tally.note} flagged, ${Math.round((Date.now() - t0) / 1000)}s\n`);
    }
    out?.end();

    const rows = [...perBook.values()];
    const sum = (f) => rows.filter(f).reduce((a, r) => ({ books: a.books + 1, content: a.content + r.content, note: a.note + r.note }), { books: 0, content: 0, note: 0 });
    const vis = sum((r) => r.visible), hid = sum((r) => !r.visible);
    console.log(`\nMarker pages read: ${tally.marker_pages} (blank by page_type/OCR: ${tally.blank_ok}; OCR body empty after metadata strip: ${tally.metadata_only})`);
    console.log(`FLAGGED content band (> ${MIN_BODY} chars): ${tally.content} pages`);
    console.log(`FLAGGED note band (1–${MIN_BODY} chars):   ${tally.note} pages`);
    console.log(`  visible books: ${vis.books} books, ${vis.content} content + ${vis.note} note pages`);
    console.log(`  hidden books:  ${hid.books} books, ${hid.content} content + ${hid.note} note pages`);
    rows.sort((a, b) => (b.visible - a.visible) || (b.content - a.content) || (b.note - a.note));
    console.log(`\nTop ${Math.min(TOP, rows.length)} books (visible first, then by content-band pages):`);
    console.log('content\tnote\tvisible\tbook_id\ttitle');
    for (const r of rows.slice(0, TOP)) console.log(`${r.content}\t${r.note}\t${r.visible ? 'yes' : 'no'}\t${r.book_id}\t${(r.title || '').slice(0, 70)}`);
    console.log(`\n${Math.round((Date.now() - t0) / 1000)}s${OUT ? `; per-page rows in ${OUT}` : ''}`);
  } finally {
    await client.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
