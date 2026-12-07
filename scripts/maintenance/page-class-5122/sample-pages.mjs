#!/usr/bin/env node
// PRIOR ART: scripts/audit/spread-screen.mjs — the 9-pages-per-book convention (samplePositions, copied below because
// that file runs its screen at import time and cannot be imported), but it reads stored fields and resolves no image;
// scripts/eval/page-classifier-5122/build-manifest.mjs — resolves page images with getPageSource, but for labelled
// pilot sets, not per-book samples. This writes the per-book page sample the pre-read classifier runs over (#5122).
//
// READ ONLY. For every book with pages_count > 0 (visible AND hidden: a held or hidden book is routed too) whose pages
// exist (lazy manifest-only books, #7343, are skipped: sampling them would mean materializing them), in `id` order,
// 9 pages spread over the book (skip the first/last ~5%, then even spacing — spread-screen's samplePositions), each
// with the image the OCR reads (scripts/lib/page-image-url.mjs getPageSource). Writes chunk manifests of whole books,
// ≤ --chunk-size pages each, one JSON line per page: manifest-cNNN.jsonl. Prints the last book id, which is
// the --after cursor for the next run.
//
// Skipped pages (counted, not sampled instead): no usable image; archived spreads (page_type 'archived-spread'); hidden
// repeat captures (repeat_of); staged split leaves (staged_split); old-path crops (`crop` without cropped_photo — the
// resolvable image is the whole SPREAD, so its leaf count would describe the spread, not the page).
//
// Usage:
//   node --env-file=.env.production.local scripts/maintenance/page-class-5122/sample-pages.mjs --out <dir>
//        [--limit-books N] [--chunk-size 20000] [--after <book id>] [--start-chunk 0] [--books ids.txt] [--concurrency 4]
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { PAGES_MATERIALIZED_FILTER } from '../../lib/pages-state.mjs';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const OUT = arg('out'); if (!OUT) { console.error('--out <dir> required'); process.exit(2); }
const LIMIT = Number(arg('limit-books', 0));
const CHUNK = Number(arg('chunk-size', 20000));
const AFTER = arg('after', null);
const BOOKS_FILE = arg('books', null);
const CONC = Number(arg('concurrency', 4));
let chunkNo = Number(arg('start-chunk', 0));
const SAMPLE = 9;

/** spread-screen.mjs samplePositions(), unchanged: 9 page numbers spread over a book of n pages */
export function samplePositions(n) {
  if (n <= SAMPLE) return Array.from({ length: n }, (_, i) => i + 1);
  const lo = Math.max(1, Math.floor(n * 0.05)), hi = Math.max(lo, Math.ceil(n * 0.95));
  return Array.from({ length: SAMPLE }, (_, i) => Math.round(lo + (hi - lo) * i / (SAMPLE - 1)));
}

const PROJ = { id: 1, book_id: 1, page_number: 1, page_type: 1, repeat_of: 1, staged_split: 1, crop: 1, cropped_photo: 1,
  split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1, photo: 1 };

const client = await MongoClient.connect(process.env.MONGODB_URI);
const db = client.db('bookstore');
const BPROJ = { projection: { _id: 0, id: 1, pages_count: 1, language: 1, visible: 1 } };
let books;
if (BOOKS_FILE) {
  const ids = fs.readFileSync(BOOKS_FILE, 'utf8').split(/\s+/).filter(Boolean);
  books = await db.collection('books').find({ id: { $in: ids }, pages_count: { $gt: 0 }, ...PAGES_MATERIALIZED_FILTER }, BPROJ).toArray();
  books.sort((a, b) => (a.id < b.id ? -1 : 1));
} else {
  const q = { pages_count: { $gt: 0 }, ...PAGES_MATERIALIZED_FILTER, id: { $type: 'string', ...(AFTER ? { $gt: AFTER } : {}) } };
  let cur = db.collection('books').find(q, BPROJ).sort({ id: 1 });
  if (LIMIT) cur = cur.limit(LIMIT);
  books = await cur.toArray();
}
console.log(`books: ${books.length}${AFTER ? ` after ${AFTER}` : ''}`);
fs.mkdirSync(OUT, { recursive: true });

const skip = {};
const bump = (k) => { skip[k] = (skip[k] || 0) + 1; };
const perBook = new Array(books.length);
let next = 0;
async function worker() {
  while (next < books.length) {
    const i = next++; const b = books[i];
    const want = samplePositions(b.pages_count);
    const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $in: want } }, { projection: PROJ }).toArray();
    const rows = [];
    const seen = new Set();
    for (const p of pages.sort((x, y) => x.page_number - y.page_number)) {
      if (p.page_type === 'archived-spread') { bump('archived-spread'); continue; }
      if (p.repeat_of) { bump('repeat_of'); continue; }
      if (p.staged_split) { bump('staged_split'); continue; }
      if (p.crop && !p.cropped_photo) { bump('crop-without-cropped_photo'); continue; }
      if (seen.has(p.page_number)) { bump('duplicate-page-number'); continue; }
      const url = getPageSource(p);
      if (!url) { bump('no-image'); continue; }
      seen.add(p.page_number);
      rows.push({ uid: p.id, page_id: p.id, book_id: b.id, page_number: p.page_number, image_url: url,
        catalogue_language: b.language ?? null, visible: b.visible === true });
    }
    if (pages.length < want.length) skip['page-not-found'] = (skip['page-not-found'] || 0) + want.length - pages.length;
    perBook[i] = rows;
  }
}
await Promise.all(Array.from({ length: CONC }, worker));

let buf = [], written = [], last = null, nb = 0;
const flush = () => {
  if (!buf.length) return;
  const f = path.join(OUT, `manifest-c${String(chunkNo).padStart(3, '0')}.jsonl`);
  if (fs.existsSync(f)) { console.error(`refusing to overwrite ${f}; pass --start-chunk`); process.exit(3); }
  fs.writeFileSync(f, buf.map((r) => JSON.stringify(r)).join('\n') + '\n');
  written.push(`${f} (${buf.length} pages)`); buf = []; chunkNo++;
};
for (let i = 0; i < books.length; i++) {
  const rows = perBook[i]; last = books[i].id;
  if (!rows.length) { bump('book-with-no-sampleable-page'); continue; }
  if (buf.length + rows.length > CHUNK) flush();   // a book never straddles two chunks
  buf.push(...rows); nb++;
}
flush();
console.log(written.join('\n'));
console.log(`books sampled: ${nb}; skipped: ${JSON.stringify(skip)}`);
console.log(`cursor (--after for the next run): ${last}`);
await client.close();
