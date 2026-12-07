#!/usr/bin/env node
// v3#1380 inbox note 2026-11-29 23:35Z: a hard-language translation cell the router sends to Opus (pali -> pali-cli-opus),
// appended to the translation set before any translation stage ran, so every engine reads the same Pali pages.
// PRIOR ART: draw.mjs in this folder (same page rule and seed; it drew the other six languages and is not re-run,
//   so the drawn set stays as it was pre-registered).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { SKIP_TRANSLATION_PAGE_TYPES } from '../../lib/translate-core.mjs';
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const N = 10, SEED = 'capacity-1380/2026-11-29';
const h = (s) => crypto.createHash('sha256').update(`${SEED}|${s}`).digest('hex');
const set = JSON.parse(fs.readFileSync(path.join(OUT, 'tr-set.json'), 'utf8'));
if (set.some((r) => r.language === 'Pali')) { console.log('already appended'); process.exit(0); }
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const books = await db.collection('books').find({ language: 'Pali', visible: true, pages_count: { $gte: 20 } }, { projection: { _id: 0, id: 1, title: 1, pages_count: 1 } }).toArray();
books.sort((a, b) => h(a.id).localeCompare(h(b.id)));
let k = 0;
for (const b of books) {
  if (k >= N) break;
  if (!b.id) continue;
  const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.95);
  const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: lo, $lte: hi }, page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES }, 'ocr.data': { $type: 'string' } }, { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, held: 1 } }).toArray();
  const ok = pages.filter((p) => !p.held && p.ocr.data.length >= 800 && p.ocr.data.length <= 6000).sort((x, y) => h(x.id).localeCompare(h(y.id)));
  if (!ok.length) continue;
  const p = ok[0];
  set.push({ page_id: p.id, book_id: b.id, page_number: p.page_number, language: 'Pali', title: b.title, ocr_chars: p.ocr.data.length, ocr_model: p.ocr.model ?? null, ocr_sha: crypto.createHash('sha256').update(p.ocr.data).digest('hex').slice(0, 16), added: 'inbox 2026-11-29T23:35Z' });
  k++;
}
await c.close();
fs.writeFileSync(path.join(OUT, 'tr-set.json'), JSON.stringify(set, null, 1));
fs.writeFileSync(path.join(OUT, 'tr-page-ids.json'), JSON.stringify(set.map((r) => r.page_id), null, 1));
console.log(`pali ${k}/${N}; tr set now ${set.length}`);
