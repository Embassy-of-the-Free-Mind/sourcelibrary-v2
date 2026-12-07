#!/usr/bin/env node
// #1030 confirm step: our stored OCR body text for up to K interior pages of each named book. READ-ONLY.
// PRIOR ART: scripts/eval/typed-refs-6012/align.mjs reads the same field with the same index hint inside
// its aligner (not reusable on its own); scripts/eval/ground-truth-5935/lib.mjs bodyText (imported).
//   node --env-file=/root/sourcelibrary/.env.production.local dump-pages.mjs IN.json OUT.json [K]
// IN.json: ["bookId", ...] (books.id or _id). OUT.json: {bookId: [{n, text, engine}]}.
import fs from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';
import { bodyText, isInterior } from '../ground-truth-5935/lib.mjs';

const [IN, OUT, K = '8'] = process.argv.slice(2);
const ids = JSON.parse(fs.readFileSync(IN, 'utf8'));
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const out = {};
for (const id of ids) {
  const or = [{ id }]; if (/^[0-9a-f]{24}$/.test(id)) or.push({ _id: new ObjectId(id) });
  const b = await db.collection('books').findOne({ $or: or }, { projection: { id: 1, pages_count: 1 } });
  if (!b) { out[id] = []; continue; }
  const bid = b.id || String(b._id);
  const rows = await db.collection('pages').find({ book_id: bid, 'ocr.data': { $exists: true } }, { projection: { page_number: 1, 'ocr.data': 1, 'ocr.model': 1 } })
    .hint({ book_id: 1, page_number: 1 }).toArray();
  const inner = rows.filter((p) => isInterior(p.page_number, b.pages_count || rows.length) && bodyText(p.ocr?.data || '').length > 300);
  const pool = inner.length >= 3 ? inner : rows.filter((p) => bodyText(p.ocr?.data || '').length > 200);
  // spread through the book, deterministic
  const pick = [];
  for (let j = 0; j < Math.min(Number(K), pool.length); j++) pick.push(pool[Math.floor(((j + 0.5) * pool.length) / Math.min(Number(K), pool.length))]);
  out[id] = pick.map((p) => ({ n: p.page_number, text: bodyText(p.ocr.data), engine: p.ocr?.model || null }));
}
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('books', ids.length, 'with pages', Object.values(out).filter((v) => v.length).length);
await c.close();
