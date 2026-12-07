#!/usr/bin/env node
// v3#1353 step 2: draw the 60 pictures + 20 Atalanta fugiens emblems, the 2,000-row search pool, and each picture's
// context (scripts/lib/picture-context.mjs). Read-only: nothing is written to Mongo, Supabase or R2.
//
// PRIOR ART: scripts/eval/image-search-6871/build-pool.mjs builds a gallery pool for CLIP/SigLIP image search (vectors,
//   not text records, and no ocr_tag frame); scripts/eval/meaning-prototypes/ (v2#6201) drew the Atalanta emblems from
//   the vision rows of the same book. Neither draws one OCR-read picture per book per type with its page context.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/picture-meaning-1353/draw.mjs --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { makeRng } from '../lib/paired-stats.mjs';
import { loadPictureContext } from '../../lib/picture-context.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { PICTURE_PAGE_FIELDS } from '../../lib/ocr-picture-boxes.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
if (!OUT) { console.error('--out=DIR'); process.exit(2); }
fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });

export const SEED = 1353;
export const TYPES = ['woodcut', 'diagram', 'engraving', 'symbol', 'decorative', 'portrait'];
export const PER_TYPE = 10;
export const EMBLEM_BOOK = '69520c46ab34727b1f044141'; // Atalanta fugiens, Oppenheim 1618 (v2#6201's book)
export const EMBLEMS = 20;
export const POOL = 2000;
export const FRAME = { detection_source: 'ocr_tag', detected_at: { $gte: new Date('2026-11-20') }, gallery_quality: { $gte: 0.5 } };
const ROW_FIELDS = { _id: 0, id: 1, page_id: 1, book_id: 1, page_number: 1, type: 1, description: 1, book_title: 1, book_author: 1, book_year: 1, book_language: 1, extracted_url: 1, image_url: 1, bbox: 1, detection_source: 1, gallery_quality: 1, book_visible: 1 };

const rng = makeRng(SEED);
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const G = db.collection('gallery_images');

const frame = await G.find({ ...FRAME, book_visible: true }, { projection: { _id: 0, id: 1, book_id: 1, type: 1 } }).toArray();
console.log(`frame: ${frame.length} rows in visible books`);
const usedBooks = new Set();
const picked = [];
for (const type of TYPES) {
  let n = 0;
  for (const r of shuffle(frame.filter((x) => x.type === type).sort((a, b) => a.id.localeCompare(b.id)))) {
    if (n >= PER_TYPE) break;
    if (usedBooks.has(r.book_id)) continue;
    usedBooks.add(r.book_id); picked.push({ id: r.id, stratum: type }); n++;
  }
}
const emblemRows = await G.find({ book_id: EMBLEM_BOOK, gallery_quality: { $gte: 0.5 } }, { projection: { _id: 0, id: 1, page_id: 1, type: 1 } }).sort({ id: 1 }).toArray();
const byPage = new Map(); for (const r of emblemRows) if (!byPage.has(r.page_id)) byPage.set(r.page_id, r);
console.log(`emblem book: ${emblemRows.length} rows on ${byPage.size} pages; types ${JSON.stringify(Object.fromEntries([...new Set(emblemRows.map((r) => r.type))].map((t) => [t, emblemRows.filter((r) => r.type === t).length])))}`);
for (const r of shuffle([...byPage.values()].filter((r) => ['emblem', 'engraving', 'illustration'].includes(r.type))).slice(0, EMBLEMS)) picked.push({ id: r.id, stratum: 'emblem-book' });

const rows = [];
for (const p of picked) {
  const row = await G.findOne({ id: p.id }, { projection: ROW_FIELDS });
  const got = await loadPictureContext(db, row);
  if (!got) { console.log(`no page for ${p.id}`); continue; }
  const page = await db.collection('pages').findOne({ id: row.page_id }, { projection: PICTURE_PAGE_FIELDS });
  const near = {};
  for (const k of ['prev', 'next']) if (got.pages[k]) near[k] = getPageSource(await db.collection('pages').findOne({ id: got.pages[k].id }, { projection: PICTURE_PAGE_FIELDS }));
  const labelImgs = {};
  for (const lp of got.pages.labelPages) labelImgs[lp.page_number] = getPageSource(await db.collection('pages').findOne({ id: lp.page_id }, { projection: PICTURE_PAGE_FIELDS }));
  rows.push({ ...p, row, context: got.context, page_image: getPageSource(page) || row.image_url, near_images: near, label_images: labelImgs,
    page_ids: { page: got.pages.page.id, prev: got.pages.prev?.id ?? null, next: got.pages.next?.id ?? null } });
}

// The search pool: the targets and 1,920 other frame rows, drawn without regard to book.
const targetIds = new Set(rows.map((r) => r.row.id));
const others = shuffle(frame.filter((r) => !targetIds.has(r.id)).sort((a, b) => a.id.localeCompare(b.id))).slice(0, POOL - rows.length).map((r) => r.id);
const poolRows = [];
for (let i = 0; i < others.length; i += 500) poolRows.push(...await G.find({ id: { $in: others.slice(i, i + 500) } }, { projection: { _id: 0, id: 1, description: 1, type: 1, book_title: 1, book_id: 1 } }).toArray());
for (const r of rows) poolRows.push({ id: r.row.id, description: r.row.description, type: r.row.type, book_title: r.row.book_title, book_id: r.row.book_id });

// Images: the crop and the page, on disk for the writer, the query writer and the judge.
async function save(url, file) {
  if (!url || fs.existsSync(file)) return fs.existsSync(file);
  const res = await fetch(url);
  if (!res.ok) { console.log(`image ${res.status} ${url}`); return false; }
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return true;
}
for (const r of rows) {
  const k = r.row.id;
  r.files = {
    crop: await save(r.row.extracted_url, path.join(OUT, 'img', `${k}.crop.jpg`)) ? `img/${k}.crop.jpg` : null,
    page: await save(r.page_image, path.join(OUT, 'img', `${k}.page.jpg`)) ? `img/${k}.page.jpg` : null,
  };
  for (const side of ['prev', 'next']) if (r.near_images[side]) r.files[side] = await save(r.near_images[side], path.join(OUT, 'img', `${k}.${side}.jpg`)) ? `img/${k}.${side}.jpg` : null;
}

fs.writeFileSync(path.join(OUT, 'sample.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'pool.jsonl'), poolRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const tally = (f) => Object.fromEntries([...new Set(rows.map(f))].map((v) => [v, rows.filter((r) => f(r) === v).length]));
console.log(JSON.stringify({ drawn: rows.length, by_stratum: tally((r) => r.stratum), located: tally((r) => r.context.place.located),
  with_english: rows.filter((r) => r.context.page_english).length, with_labels: rows.filter((r) => r.context.figure_labels.length).length,
  label_pages: rows.reduce((s, r) => s + r.context.label_pages.length, 0), pool: poolRows.length,
  crops: rows.filter((r) => r.files.crop).length, pages: rows.filter((r) => r.files.page).length }, null, 1));
await c.close();
