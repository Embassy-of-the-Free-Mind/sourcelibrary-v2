#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `correction()` (reads one route's output from a router-test DIR);
// typed-gt-845 bin/new_arms.py (its arm table). Neither joins two frames' arms (the #8632 packet and a new correct DIR)
// with the page's period into one table for a Greek CER scorer; this does only that.
/**
 * arms.mjs — every route's text for each Greek print page in the #1026 frames, one JSON line a page.
 *
 *   node --env-file=.env.production.local scripts/eval/greek-cer-1026/arms.mjs --run=DIR --out=FILE
 *
 * Frame 8632: the 40 greek-flash3-print pages of v2#8632 (results/flash3-cell-tests-8632-2026-11-13: key.json +
 * packet.json.gz): 3flash (the stored draft as judged), 3flash>agy-flash-low, agy-flash-low@4, 3flash>opus-correct (30).
 * Frame 4925: the 146 #4925 pages with a reference window (scripts/eval/benchmark/refs/<slug>.txt), read by this job
 * (DIR/sample.json, judge.mjs correct): agy-flash-low@4 (the page in its block of 4, read 4 a call), agy-flash-low (one
 * a call); plus the stored text as route 3flash where the page's stored read is gemini-3-flash-preview. Read-only.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { MongoClient } from 'mongodb';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const RUN = arg('run'), OUT = arg('out');
const R8632 = 'scripts/eval/route-judge-6740/results/flash3-cell-tests-8632-2026-11-13/';
const yearOf = (b) => parseInt(String(b?.published ?? b?.year ?? '').match(/\d{4}/)?.[0] ?? 'NaN', 10);
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const rows = new Map();

const key = JSON.parse(fs.readFileSync(R8632 + 'key.json', 'utf8'));
const items = new Map(JSON.parse(zlib.gunzipSync(fs.readFileSync(R8632 + 'packet.json.gz'))).items.map((x) => [x.id, x]));
for (const r of key) {
  if (r.cell !== 'greek-flash3-print' || r.kind !== 'item') continue;
  const row = rows.get(r.page_id) ?? { page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, frame: '8632', arms: {} };
  row.arms[r.route] = items.get(r.judged_as).text;
  rows.set(r.page_id, row);
}
if (RUN) {
  const s = JSON.parse(fs.readFileSync(path.join(RUN, 'sample.json'), 'utf8')).cells['greek-print-1026'];
  for (const p of s.pages) {
    const row = { page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, frame: '4925', slug: p.slug, arms: {} };
    for (const [route, d] of [['agy-flash-low@4', 'agy_flash_low_4'], ['agy-flash-low', 'agy_flash_low']]) {
      const f = path.join(RUN, 'corr', 'greek-print-1026', d, `${p.page_id}.txt`), m = f.replace(/\.txt$/, '.meta.json');
      if (!fs.existsSync(f)) continue;
      const meta = fs.existsSync(m) ? JSON.parse(fs.readFileSync(m, 'utf8')) : {};
      if (meta.exit && meta.exit !== 0) { row.refused ??= {}; row.refused[route] = meta.error_class ?? `exit ${meta.exit}`; continue; }
      row.arms[route] = fs.readFileSync(f, 'utf8');
    }
    const pg = await db.collection('pages').findOne({ id: p.page_id }, { projection: { 'ocr.model': 1, 'ocr.data': 1 } });
    if (pg?.ocr?.model === 'gemini-3-flash-preview' && pg.ocr.data) row.arms['3flash'] = pg.ocr.data;
    rows.set(p.page_id, row);
  }
}
const books = await db.collection('books').find({ id: { $in: [...new Set([...rows.values()].map((r) => r.book_id))] } },
  { projection: { id: 1, title: 1, author: 1, published: 1, year: 1, language: 1 } }).toArray();
const B = new Map(books.map((b) => [b.id, b]));
await c.close();
const out = [...rows.values()].map((r) => { const b = B.get(r.book_id); const y = yearOf(b); return { ...r, year: y, period: y < 1600 ? 'pre1600' : '1600on', title: b?.title, author: b?.author, language: b?.language }; });
fs.writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`${out.length} pages; arms per page:`, Object.entries(out.reduce((a, r) => { const k = Object.keys(r.arms).sort().join('+'); a[k] = (a[k] || 0) + 1; return a; }, {})));
