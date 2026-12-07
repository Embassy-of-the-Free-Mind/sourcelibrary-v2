#!/usr/bin/env node
// v3#1395: fetch each drawn page's served image once (getPageSource, the image a reader sees), for the judges and for
// the by-eye checks. Also saves the stored OCR and English as they are now, beside the image.
// PRIOR ART: scripts/eval/capacity-1380/judge-tr.mjs packet (the same fetch, inside its packet step; split out here
//   because the OCR check before reading needs the images before any packet exists).
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/pali-cell-1395/images.mjs --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const set = JSON.parse(fs.readFileSync(path.join(OUT, 'set.json'), 'utf8'));
fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'stored'), { recursive: true });
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const pages = await c.db('bookstore').collection('pages').find({ id: { $in: set.map((s) => s.page_id) } }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'translation.data': 1, 'translation.model': 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
await c.close();
let n = 0;
for (const p of pages) {
  const f = path.join(OUT, 'img', `${p.id}.jpg`);
  if (!fs.existsSync(f)) {
    const res = await fetch(getPageSource(p));
    if (!res.ok) { console.log(`image ${res.status} ${p.id}`); continue; }
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
  }
  fs.writeFileSync(path.join(OUT, 'stored', `${p.id}.json`), JSON.stringify({ ocr: p.ocr?.data ?? '', translation: p.translation?.data ?? '', translation_model: p.translation?.model ?? null }));
  n++;
}
console.log(`${n} of ${set.length} pages: image and stored text saved`);
