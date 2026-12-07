#!/usr/bin/env node
/**
 * #785 (brief 2026-11-23): for every sampled work linked to Source Library books, read those books'
 * first_translation_attempts rows (READ ONLY) as one more record of prior English translations, to report its overlap
 * with the web and catalogue instruments. Per work: every attempt's method, result, sources and priors.
 *
 * PRIOR ART: scripts/eval/ft-quality-harness.ts reads the same ledger to grade stored verdicts (book level, no sampled
 * works); src/lib/first-translation/attempt-log.ts is the writer. Read only here: one find() with a projection.
 *
 * Usage: node --env-file=/root/sourcelibrary/.env.production.local ft_attempts.mjs <sample-785.jsonl> <out.jsonl>
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';

const [SAMPLE, OUT] = process.argv.slice(2);
const works = fs.readFileSync(SAMPLE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((w) => w.sl_books?.length);
const ids = [...new Set(works.flatMap((w) => w.sl_books.map(String)))];
const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const db = c.db('bookstore');
const rows = await db.collection('first_translation_attempts').find({ book_id: { $in: ids } }, {
  projection: { book_id: 1, date: 1, method: 1, model: 1, result: 1, evidence_strength: 1, sources_checked: 1, priors: 1, notes: 1 } }).toArray();
const books = await db.collection('books').find({ id: { $in: ids } }, { projection: { id: 1, title: 1, author: 1, is_first_translation: 1, first_translation: 1 } }).toArray();
await c.close();
const byBook = new Map();
for (const r of rows) { const k = String(r.book_id); if (!byBook.has(k)) byBook.set(k, []); byBook.get(k).push({ ...r, _id: String(r._id), notes: String(r.notes || '').slice(0, 400) }); }
const bk = new Map(books.map((b) => [String(b.id), b]));
const out = works.map((w) => {
  const att = w.sl_books.flatMap((b) => byBook.get(String(b)) || []);
  return { key: w.key, lang: w.lang, sl_books: w.sl_books, books: w.sl_books.map((b) => ({ id: b, title: bk.get(String(b))?.title?.slice(0, 160) ?? null, is_first_translation: bk.get(String(b))?.is_first_translation ?? null })),
    n_attempts: att.length, found: att.some((a) => a.result === 'found'), methods: [...new Set(att.map((a) => a.method))],
    found_methods: [...new Set(att.filter((a) => a.result === 'found').map((a) => a.method))], attempts: att };
});
fs.writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`works with SL books ${works.length}, book ids ${ids.length}, books read ${books.length}, attempt rows ${rows.length}, works with any attempt ${out.filter((r) => r.n_attempts).length}, with a found prior ${out.filter((r) => r.found).length}`);
