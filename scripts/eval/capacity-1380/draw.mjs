#!/usr/bin/env node
// v3#1380 step 2: the shared items, the same for every engine. Read-only: nothing is written to Mongo, Supabase or R2.
//
// PRIOR ART: scripts/eval/dataset/test-set-264/ (the sealed frame: its non-reserve rows with a typed reference are the
//   OCR items, scored by CER as benchmark-score.mjs scores; no engine had been scored on it); route-judge-6740/judge.mjs
//   draw (one page per book seeded by hash; its translation draws are German only and keyed to served routes);
//   picture-meaning-1353/draw.mjs (the picture set, run unchanged into its own folder, see README);
//   picture-derive-1358/results/sample.json (the 300 categorizer pictures; a seeded 60 of them here).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/capacity-1380/draw.mjs --out=DIR
// writes DIR/ocr-set.json, DIR/ocr-page-ids.json, DIR/tr-set.json, DIR/tr-page-ids.json, DIR/cat/sample.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { SKIP_TRANSLATION_PAGE_TYPES } from '../../lib/translate-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
if (!OUT) { console.error('--out=DIR'); process.exit(2); }
fs.mkdirSync(path.join(OUT, 'cat'), { recursive: true });
export const SEED = 'capacity-1380/2026-11-29';
const h = (s) => crypto.createHash('sha256').update(`${SEED}|${s}`).digest('hex');
const W = (f, v) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(v, null, 1));

// ---- 1. OCR: test-set-264 rows with a typed reference, never a reserve row, one per book ----
// Quotas set before the draw: every row outside Latin and Chinese (15), 15 Chinese, Latin to 60.
const TS = path.join(ROOT, 'scripts/eval/dataset/test-set-264');
const frame = fs.readFileSync(path.join(TS, 'frame.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const refFiles = new Set(fs.readdirSync(path.join(TS, 'refs')).filter((f) => f.endsWith('.txt') && !f.endsWith('.raw.txt')).map((f) => f.slice(0, -4)));
const refOf = (r) => {
  if (refFiles.has(r.row)) return { path: `scripts/eval/dataset/test-set-264/refs/${r.row}.txt`, kind: 'test-set-264 stage 2' };
  const slug = (r.truth_available || []).find((t) => t.slug)?.slug;
  const p = slug && path.join(ROOT, 'scripts/eval/benchmark/refs', `${slug}.txt`);
  return p && fs.existsSync(p) ? { path: path.relative(ROOT, p), kind: 'benchmark refs', slug } : null;
};
const eligible = frame.filter((r) => !r.reserve && refOf(r)).sort((a, b) => h(a.row).localeCompare(h(b.row)));
const used = new Set(), ocr = [];
const take = (pred, n) => { let k = 0; for (const r of eligible) { if (k >= n) break; if (used.has(r.book_id) || !pred(r)) continue; used.add(r.book_id); ocr.push(r); k++; } };
take((r) => !['Latin', 'Chinese'].includes(r.catalogue.language), 15);
take((r) => r.catalogue.language === 'Chinese', 15);
take((r) => r.catalogue.language === 'Latin', 60 - ocr.length);
const ocrSet = ocr.map((r) => ({ row: r.row, page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, language: r.catalogue.language, kind: r.observed?.kind ?? null, script: r.observed?.script ?? null, cell: r.router_cell, image_sha256: r.image?.sha256 ?? null, ref: refOf(r) }));
W('ocr-set.json', ocrSet);
W('ocr-page-ids.json', ocrSet.map((r) => r.page_id));
console.log(`ocr: ${ocrSet.length} pages in ${new Set(ocrSet.map((r) => r.book_id)).size} books`, Object.fromEntries([...new Set(ocrSet.map((r) => r.language))].map((l) => [l, ocrSet.filter((r) => r.language === l).length])));

// ---- 2. translation from stored text: 60 visible books, one interior page each ----
// Languages in proportion to the live table's main cells (all agy today): set before the draw.
const TR_QUOTA = { Latin: 15, German: 15, French: 10, Italian: 10, Greek: 5, Spanish: 5 };
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const tr = [];
for (const [lang, n] of Object.entries(TR_QUOTA)) {
  const books = await db.collection('books').find({ language: lang, visible: true, pages_count: { $gte: 20 } }, { projection: { _id: 0, id: 1, title: 1, pages_count: 1 } }).toArray();
  books.sort((a, b) => h(a.id).localeCompare(h(b.id)));
  let k = 0;
  for (const b of books) {
    if (k >= n) break;
    if (!b.id) continue;
    const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.95);
    const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: lo, $lte: hi }, page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES }, 'ocr.data': { $type: 'string' } }, { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, held: 1 } }).toArray();
    const ok = pages.filter((p) => !p.held && p.ocr.data.length >= 800 && p.ocr.data.length <= 6000).sort((x, y) => h(x.id).localeCompare(h(y.id)));
    if (!ok.length) continue;
    const p = ok[0];
    tr.push({ page_id: p.id, book_id: b.id, page_number: p.page_number, language: lang, title: b.title, ocr_chars: p.ocr.data.length, ocr_model: p.ocr.model ?? null, ocr_sha: crypto.createHash('sha256').update(p.ocr.data).digest('hex').slice(0, 16) });
    k++;
  }
  console.log(`tr ${lang}: ${k}/${n}`);
}
await c.close();
W('tr-set.json', tr);
W('tr-page-ids.json', tr.map((r) => r.page_id));

// ---- 3. categorizing from text: a seeded 60 of the #1358 sample of 300 ----
const s1358 = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/eval/picture-derive-1358/results/sample.json'), 'utf8'));
const cat = [...s1358.sample].sort((a, b) => h(a).localeCompare(h(b))).slice(0, 60);
fs.writeFileSync(path.join(OUT, 'cat', 'sample.json'), JSON.stringify({ ...s1358, sample: cat, regression: [], drawn_from: 'picture-derive-1358/results/sample.json', seed: SEED }, null, 1));
console.log(`cat: ${cat.length} of ${s1358.sample.length}`);
