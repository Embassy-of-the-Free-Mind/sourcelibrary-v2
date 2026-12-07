#!/usr/bin/env node
// PRIOR ART: scripts/audit/spare-paired-fifths.mjs draw — the uniform language x print/manuscript draw of served books
// (its cells, bigCells/cellOf, and eligibleBook are imported). It draws any served book; this one keeps only books whose
// ten drawn pages (the paired-fifths draw, scripts/lib/paired-fifths.mjs, unchanged) still carry gemini-3.8-flash-low's
// transcription AND English, so the retired engine's text can be judged beside Hydrogen's re-read of the same leaves.
/**
 * draw (v3 #1514 Part A): ~40 served books, by language x form cell, whose paired-fifths pages carry flash-low text
 * (a task is compared on a book when >= 6 of its 10 drawn pages are flash-low's for it; Chinese OCR is Paddle's, so
 * Chinese books come in for the English only).
 *
 *   node --env-file=… scripts/eval/hydrogen-pf-1514/draw.mjs --out=DIR [--seed=1514] [--plan=Latin/print:6,…] [--tries=400]
 *
 * Writes DIR/draw.json (books, their pairs and page ids, every cell's tries and rejections by reason) and
 * DIR/ocr-page-ids.json / DIR/tr-page-ids.json (the pages the Hydrogen arm re-reads). Reads only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { withMongo } from '../../lib/mongo.mjs';
import { mulberry32, pairedFifths } from '../../lib/paired-fifths.mjs';
import { eligibleBook } from '../../lib/quality-sample.mjs';
import { bigCells, cellOf } from '../../audit/spare-paired-fifths.mjs';
import { eligiblePage } from '../confidence-7866/lib.mjs';
import { PAGE_PROJECTION } from '../paired-fifths-8405/run.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
export const FLASH_LOW = /^gemini-3\.8-flash-low$/;
/** The default plan: the five languages the issue names, then the other big print cells. */
export const PLAN = 'Latin/print:12,German/print:12,French/print:8,Italian/print:6,Chinese/print:6,English/print:4,Latin/ms:3,Spanish/print:3,other/print:4';
/** A task is compared on a book when at least this many of its ten drawn pages carry flash-low's text for it. */
export const MIN_FLASH_PAGES = 6;

/** Which tasks a book's drawn pages can be compared on: { tasks: ['ocr'?, 'translation'?], why }. pages: the drawn pages' docs. */
export function bookTasks(pairs, pages) {
  if (pairs.length < 5) return { tasks: [], why: 'fewer than 5 pairs' };
  const ocr = pages.filter((p) => FLASH_LOW.test(p.ocr?.model ?? '')).length;
  const tr = pages.filter((p) => FLASH_LOW.test(p.translation?.model ?? '') && String(p.translation?.data ?? '').trim()).length;
  const tasks = [...(ocr >= MIN_FLASH_PAGES ? ['ocr'] : []), ...(tr >= MIN_FLASH_PAGES ? ['translation'] : [])];
  return { tasks, why: tasks.length ? null : `flash-low on ${ocr} OCR / ${tr} English of 10`, ocr, tr };
}

async function main() {
  const out = path.resolve(arg('out'));
  if (fs.existsSync(path.join(out, 'draw.json'))) { console.log('draw.json exists: kept'); return; }
  fs.mkdirSync(out, { recursive: true });
  const seed = Number(arg('seed', 1514)), tries = Number(arg('tries', 400));
  const plan = Object.fromEntries(arg('plan', PLAN).split(',').map((x) => { const [c, n] = x.split(':'); return [c, Number(n)]; }));
  const res = { seed, created_at: new Date().toISOString(), plan, cells: {}, books: [] };
  await withMongo(async (db) => {
    const served = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1, title: 1, language: 1, published: 1, year: 1, pages_ocr: 1, pages_count: 1, 'image_source.provider': 1, held: 1 } }).toArray();
    const frame = served.filter((b) => b.id && eligibleBook(b));
    const big = bigCells(frame);
    const byCell = new Map();
    for (const b of frame) { const c = cellOf(b, big); if (!byCell.has(c)) byCell.set(c, []); byCell.get(c).push(b); }
    for (const [cell, want] of Object.entries(plan)) {
      const books = (byCell.get(cell) ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
      const rng = mulberry32(seed + cell.length * 7919 + books.length);
      for (let i = books.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [books[i], books[j]] = [books[j], books[i]]; }
      const cs = (res.cells[cell] = { frame: books.length, want, tried: 0, drawn: 0, rejected: {} });
      for (const b of books) {
        if (cs.drawn >= want || cs.tried >= tries) break;
        if (b.held) continue;
        cs.tried++;
        const all = await db.collection('pages').find({ book_id: b.id }, { projection: { ...PAGE_PROJECTION, 'ocr.model': 1, 'translation.model': 1 } }).sort({ page_number: 1 }).toArray();
        const pairs = pairedFifths(all.map((p) => ({ page_number: p.page_number, eligible: eligiblePage(p) })), b.id);
        const byNum = new Map(all.map((p) => [p.page_number, p]));
        const pages = pairs.flatMap((p) => [byNum.get(p.first), byNum.get(p.second)]);
        const t = bookTasks(pairs, pages);
        if (!t.tasks.length) { const k = t.why.startsWith('flash-low') ? 'no task with >= 6 flash-low pages' : t.why; cs.rejected[k] = (cs.rejected[k] ?? 0) + 1; continue; }
        cs.drawn++;
        for (const k of t.tasks) cs[k] = (cs[k] ?? 0) + 1;
        res.books.push({ book_id: b.id, cell, language: b.language ?? null, title: String(b.title ?? '').slice(0, 80), tasks: t.tasks, pairs, page_ids: pages.map((p) => p.id),
          flash: Object.fromEntries(pages.map((p) => [p.id, { ocr: FLASH_LOW.test(p.ocr?.model ?? ''), translation: FLASH_LOW.test(p.translation?.model ?? '') && !!String(p.translation?.data ?? '').trim(), ocr_model: p.ocr?.model ?? null, tr_model: p.translation?.model ?? null }])) });
      }
      console.log(`${cell}: ${cs.drawn}/${want} (ocr ${cs.ocr ?? 0}, translation ${cs.translation ?? 0}; tried ${cs.tried} of ${cs.frame}; ${JSON.stringify(cs.rejected)})`);
    }
  }, { noTimeout: true });
  // The Hydrogen arm re-reads a task's pages only where flash-low's text is the one served for that task.
  const ocrIds = res.books.flatMap((b) => b.page_ids.filter((id) => b.flash[id].ocr));
  const trIds = res.books.flatMap((b) => b.page_ids.filter((id) => b.flash[id].translation));
  fs.writeFileSync(path.join(out, 'draw.json'), JSON.stringify(res, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'ocr-page-ids.json'), JSON.stringify(ocrIds));
  fs.writeFileSync(path.join(out, 'tr-page-ids.json'), JSON.stringify(trIds));
  console.log(`${res.books.length} books; ${ocrIds.length} OCR pages, ${trIds.length} translation pages`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main();
