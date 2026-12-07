#!/usr/bin/env node
// v3#1548: pages waiting today in the Latin and English print cells, by stored engine, so the draw can split Latin
// between latin-lite/print and latin-flash3/print in proportion and name the English cell with the most waiting pages.
// Read-only, on a secondary. A page counts as print when its <script> tag or pages.script_type says printed or mixed;
// "untagged" pages are reported apart (the re-read lane reads them only in books dated 1550 or later).
// PRIOR ART: scripts/eval/ocr-routing/stored-census.mjs — counts every live page by books.language and ocr.model
//   (2026-10-25), with no script split and no year split; this adds both for two languages only.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-cell-1548/census.mjs --out=FILE
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const LITE = ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'], FLASH3 = ['gemini-3-flash-preview'];
const c = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' }); await c.connect();
const db = c.db('bookstore');
const MS = /manuscript|handschrift|codex ms|\bms\.? /i;
const out = { at: new Date().toISOString(), langs: {} };
for (const [L, re] of [['Latin', '^(latin|lat|la)$'], ['English', '^English']]) {
  const books = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, language: { $regex: re, $options: 'i' }, content_type: { $ne: 'artwork' } },
    { projection: { _id: 0, id: 1, title: 1, year: 1, pages_count: 1, pipeline_auto: 1, held: 1 } }).toArray();
  const t = {};
  const add = (k, n) => { t[k] = (t[k] ?? 0) + n; };
  const byId = new Map(books.map((b) => [b.id, b]));
  const ids = books.filter((b) => !MS.test(b.title || '')).map((b) => b.id);
  for (let i = 0; i < ids.length; i += 300) {
    const rows = await db.collection('pages').aggregate([
      { $match: { book_id: { $in: ids.slice(i, i + 300) } } },
      { $project: { book_id: 1, m: '$ocr.model', st: '$script_type', len: { $strLenCP: { $cond: [{ $eq: [{ $type: '$ocr.data' }, 'string'] }, '$ocr.data', ''] } },
        tag: { $regexFind: { input: { $substrCP: [{ $ifNull: ['$ocr.data', ''] }, 0, 400] }, regex: '<script>\\s*(printed|handwritten|mixed)', options: 'i' } } } },
      { $group: { _id: { b: '$book_id', m: '$m', st: '$st', tag: { $toLower: { $arrayElemAt: ['$tag.captures', 0] } }, txt: { $gte: ['$len', 300] } }, n: { $sum: 1 } } },
    ], { allowDiskUse: true }).toArray();
    for (const r of rows) {
      const b = byId.get(r._id.b), y = Number(b?.year) || null;
      const eng = LITE.includes(r._id.m) ? 'lite' : FLASH3.includes(r._id.m) ? 'flash3' : !r._id.m ? 'none' : 'other';
      const s = r._id.tag || r._id.st || null;
      const script = !s ? 'untagged' : /print|mixed/.test(s) ? 'print' : 'manuscript';
      const era = !y ? 'year?' : y < 1800 ? 'pre1800' : '1800on';
      const held = !!(b?.held || b?.pipeline_auto?.hold || b?.pipeline_auto?.status === 'held');
      add(`${eng}|${script}|${era}|${r._id.txt ? 'text300' : 'short'}|${held ? 'held' : 'open'}`, r.n);
    }
    if (i % 3000 === 0) process.stderr.write(`${L} ${i}/${ids.length}\n`);
  }
  out.langs[L] = { books: books.length, books_not_ms: ids.length, counts: t };
}
await c.close();
fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
console.log('wrote', arg('out'));
