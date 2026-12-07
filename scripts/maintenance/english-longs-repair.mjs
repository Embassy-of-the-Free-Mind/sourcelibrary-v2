#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/longs-pass-5924.mjs, the Latin sweep through scripts/lib/longs-orthography.mjs
 * writeOrthographicOcr (#5924) — the write path is reused here, unchanged but for `to: 'ſs'`; its selection and
 * decision rule are Latin. scripts/maintenance/dehyphenate-ia-ocr.mjs and repair-number-word-joins-4784.mjs rewrite stored
 * text but stamp ocr.updated_at, which would queue every repaired English page for re-translation.
 *
 * english-longs-repair.mjs — put back the long s that English OCR read as f (#1188), on a list of pages.
 *
 *   node --env-file=.env.production.local scripts/maintenance/english-longs-repair.mjs --page-ids-file=F.json \
 *        [--limit=2000] [--apply] [--report=OUT.jsonl] [--no-revalidate]
 *
 * F.json: a JSON array of page ids, in the order to repair (most-read first). Dry run unless --apply.
 * Per page, refused (and counted) unless ALL hold:
 *   - the book is live (visible, pages_count > 0), English (`language`), printed before 1830 (english-longs.mjs);
 *   - the book is not held (pipeline_auto.hold / status held) and has no current quality warning on the page or the
 *     book (book_checks: a review finding on the page, a detector flag on it, or a review with verdict fix);
 *   - the page is not human-edited, not unreadable, and its translation is not withheld (a containment hold);
 *   - applyEnglishLongS finds at least one deterministic token (f-spelling not a word, exactly one s-reading is).
 * The write: writeOrthographicOcr(to: 'ſs') — f → ſ (or s where the page writes no ſ) and nothing else, asserted per
 * page; ocr.updated_at kept, so the translation is not stale and nothing re-translates or re-embeds; a page_revisions
 * row with source 'english-longs-1188' and this run's id (scripts/maintenance/revert-run.mjs --run-id undoes it);
 * compare-and-set on the text read. The English (the page translation) is never read and never touched.
 * Then the reader page (/book/<book>/page/<page id>) and the book's front page are revalidated.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { applyEnglishLongS, inLongsEra, isEnglishBook, ENGLISH_LONGS_SWEEP, ENGLISH_LONGS_REASON } from '../lib/english-longs.mjs';
import { writeOrthographicOcr } from '../lib/longs-orthography.mjs';
import { isHumanEditedField } from '../lib/page-text-writer.mjs';
import { revalidatePaths } from '../lib/revalidate.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const APPLY = process.argv.includes('--apply');
const LIMIT = Number(arg('limit') || 2000);
if (LIMIT > 2000) { console.error('--limit over 2,000: a larger run needs its own decision (#1188)'); process.exit(2); }
const ids = JSON.parse(fs.readFileSync(arg('page-ids-file'), 'utf8'));
const REPORT = arg('report');
const RUN_ID = `${ENGLISH_LONGS_SWEEP}-${new Date().toISOString().replace(/[:.]/g, '-')}`;

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await client.connect();
const db = client.db('bookstore');

const skips = {};
const skip = (why) => { skips[why] = (skips[why] || 0) + 1; };
const bookCache = new Map();
async function bookOf(id) {
  if (!bookCache.has(id)) {
    const b = await db.collection('books').findOne({ id }, { projection: { id: 1, slug: 1, language: 1, published: 1, year: 1, visible: 1, pages_count: 1, pipeline_auto: 1 } });
    let warn = { book: false, pages: new Set() };
    if (b) {
      const rows = await db.collection('book_checks').find({ book_id: { $in: [id] } }, { projection: { reader: 1, verdict: 1, pages_read: 1, page_findings: 1, reader_warning: 1 } }).maxTimeMS(10000).toArray();
      for (const r of rows) {
        if (r.reader_warning === false) continue;
        if (r.reader?.kind === 'detector') for (const n of r.pages_read || []) warn.pages.add(n);
        for (const f of r.page_findings || []) warn.pages.add(f.page_number);
        if (r.verdict === 'fix') warn.book = true;
      }
    }
    bookCache.set(id, b ? { ...b, warn } : null);
  }
  return bookCache.get(id);
}

const items = [], report = [];
for (let i = 0; i < ids.length && items.length < LIMIT; i += 200) {
  const chunk = ids.slice(i, i + 200);
  const pages = await db.collection('pages').find({ id: { $in: chunk } }, { projection: { id: 1, book_id: 1, page_number: 1, ocr: 1, translation_withheld: 1 } }).maxTimeMS(60000).toArray();
  const byId = new Map(pages.map((p) => [p.id, p]));
  for (const id of chunk) {
    if (items.length >= LIMIT) break;
    const p = byId.get(id);
    if (!p || typeof p.ocr?.data !== 'string') { skip('page not found / no text'); continue; }
    const b = await bookOf(p.book_id);
    if (!b || b.visible !== true || !(b.pages_count > 0)) { skip('book not live'); continue; }
    if (!isEnglishBook(b)) { skip('book not English'); continue; }
    if (!inLongsEra(b)) { skip('printed 1830 or later, or undated'); continue; }
    if (b.pipeline_auto?.hold || b.pipeline_auto?.status === 'held') { skip('book held'); continue; }
    if (b.warn.book) { skip('book has a current warning'); continue; }
    if (b.warn.pages.has(p.page_number)) { skip('page has a current warning'); continue; }
    if (isHumanEditedField(p.ocr) || p.ocr.edited_by || p.ocr.source === 'manual') { skip('human-edited'); continue; }
    if (p.ocr.unreadable || p.translation_withheld) { skip('unreadable / withheld'); continue; }
    const r = applyEnglishLongS(p.ocr.data);
    if (!r.kept) { skip('no deterministic token'); continue; }
    items.push({ page: p, next: r.text, book: b });
    report.push({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, letter: r.letter, letters: r.kept, words: r.det.map((h) => `${h.word}→${r.text.substr(h.at, h.word.length)}`), amb_left: r.amb.length });
  }
}
console.log(`${items.length} pages to repair (${report.reduce((s, x) => s + x.letters, 0)} letters) of ${ids.length} listed; skipped: ${JSON.stringify(skips)}`);
if (REPORT) fs.writeFileSync(REPORT, report.map((x) => JSON.stringify(x)).join('\n') + '\n');
if (!APPLY) { console.log('dry run: nothing written (--apply to write)'); await client.close(); process.exit(0); }

const res = await writeOrthographicOcr(db, items.map(({ page, next }) => ({ page, next })), {
  by: 'english-longs-repair (#1188)', run_id: RUN_ID, reason: ENGLISH_LONGS_REASON, revision_source: ENGLISH_LONGS_SWEEP, to: 'ſs', concurrency: 8,
});
console.log(`run ${RUN_ID}: ${JSON.stringify({ ...res, revision_ids: res.revision_ids.length })}`);

if (!process.argv.includes('--no-revalidate')) {
  const written = new Set((await db.collection('page_revisions').find({ run_id: RUN_ID }, { projection: { page_id: 1 } }).toArray()).map((r) => r.page_id));
  const byBook = new Map();
  for (const { page, book } of items) if (written.has(page.id)) { if (!byBook.has(book.id)) byBook.set(book.id, { book, pages: [] }); byBook.get(book.id).pages.push(page.id); }
  let ok = 0, failed = 0;
  for (const { book, pages } of byBook.values()) {
    const keys = [...new Set([book.id, book.slug].filter(Boolean))];
    const paths = keys.flatMap((k) => [`/book/${k}`, ...pages.map((pid) => `/book/${k}/page/${pid}`)]);
    for (let i = 0; i < paths.length; i += 50) {
      try { await revalidatePaths(paths.slice(i, i + 50), { quiet: true }); ok += Math.min(50, paths.length - i); } catch (e) { failed++; console.error(`revalidate ${book.id}: ${e.message}`); }
    }
  }
  console.log(`revalidated ${ok} paths over ${byBook.size} books${failed ? `; ${failed} batches FAILED (rerun revalidation for those books)` : ''}`);
}
await client.close();
