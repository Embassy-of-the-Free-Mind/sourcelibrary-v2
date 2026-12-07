#!/usr/bin/env node
// v3#1395: the page draw for the Pali translation cell test (Opus, the live pali-cli-opus reader, against agy 3.8 Flash
// low and Sonnet). One interior page per live Pali book, seeded, with stored source text and no human edit; #1380's
// translation pages are left out so its 10 Pali pages are not counted again as fresh evidence.
//
// PRIOR ART: scripts/eval/capacity-1380/draw-pali.mjs (the same page rule: 15-95% of the book, 800-6000 OCR chars,
//   SKIP_TRANSLATION_PAGE_TYPES, not held; it took 10 books from a hash order and stopped). This one takes every book,
//   adds the no-human-edit and same-language filters the brief asks for, and records the stored English it is judged against.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/pali-cell-1395/draw.mjs --out=DIR [--exclude=FILE] [--second-books=N]
//   -> DIR/set.json, DIR/page-ids.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { SKIP_TRANSLATION_PAGE_TYPES, sameLanguageReason } from '../../lib/translate-core.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out'), EXCLUDE = arg('exclude'), SECOND_BOOKS = Number(arg('second-books', 0));
const SEED = 'pali-cell-1395/2026-11-30';
const h = (s) => crypto.createHash('sha256').update(`${SEED}|${s}`).digest('hex');
const sha16 = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);
// A palm-leaf manuscript leaf (the 13 manuscript books): its stored OCR is mostly a description of the leaf or a
// refusal, not a transcription (opened by eye 2026-11-30: Paramatthajotikā I p.83, the OCR body is empty). The lane's
// OCR-first gate sends such pages to re-OCR before translation, so a translation test on them would measure the OCR.
// Four more leaves of those books carry fluent Sinhala prose whose OCR says <language>Sinhala: not Pali text, so not
// this cell (and on the one opened, Abhidhammâvatāra, the prose does not match the leaf's layout; reported, not judged).
const MANUSCRIPT = /<script>\s*handwritten|palm[- ]?leaf|\bola\b|<language>\s*sinhal/i;
const human = (f) => !!(f && (f.source === 'manual' || f.edited_by || f.edited_at));
const excluded = new Set(EXCLUDE ? JSON.parse(fs.readFileSync(EXCLUDE, 'utf8')) : []);
fs.mkdirSync(OUT, { recursive: true });

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const books = (await db.collection('books').find({ language: { $regex: '^\\s*pali', $options: 'i' }, visible: true, pages_count: { $gt: 0 } },
  { projection: { _id: 0, id: 1, title: 1, language: 1, pages_count: 1, facing_translation: 1 } }).toArray()).filter((b) => b.id);
books.sort((a, b) => h(a.id).localeCompare(h(b.id)));
const set = [], why = {};
const no = (b, r) => { why[r] = (why[r] ?? 0) + 1; console.log(`  - ${b.id} ${r}`); };
for (const b of books) {
  const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.95);
  const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: lo, $lte: hi }, page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES }, 'ocr.data': { $type: 'string' } },
    { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, 'translation.data': 1, 'translation.model': 1, 'translation.source': 1, 'translation.edited_by': 1, 'translation.edited_at': 1, 'translation.health_blocked': 1, held: 1 } }).toArray();
  if (!pages.length) { no(b, 'no interior page with OCR'); continue; }
  const ok = pages.filter((p) => !p.held && !excluded.has(p.id) && !human(p.ocr) && !human(p.translation) && !p.translation?.health_blocked
    && p.ocr.data.length >= 800 && p.ocr.data.length <= 6000 && !MANUSCRIPT.test(p.ocr.data) && !sameLanguageReason({ book: b, page: p }))
    .sort((x, y) => h(x.id).localeCompare(h(y.id)));
  if (!ok.length) { no(b, 'no page passes (held, human edit, size 800-6000, manuscript leaf, same-language)'); continue; }
  const p = ok[0];
  // Second pages (49 books qualified, the brief aims at 60): the first SECOND_BOOKS books in hash order give one more
  // page, at least a fifth of the book away from the first. Marked `second`, so the one-page-per-book view is kept.
  const p2 = set.filter((s) => !s.second).length < SECOND_BOOKS ? ok.find((q) => Math.abs(q.page_number - p.page_number) >= b.pages_count * 0.2) : null;
  for (const [q, second] of [[p, false], ...(p2 ? [[p2, true]] : [])]) set.push({ second, ...row(b, q) });
}
function row(b, p) {
  return { page_id: p.id, book_id: b.id, page_number: p.page_number, pages_count: b.pages_count, language: 'Pali', title: b.title,
    ocr_chars: p.ocr.data.length, ocr_model: p.ocr.model ?? null, ocr_sha: sha16(p.ocr.data),
    stored_translation_model: p.translation?.model ?? null, stored_translation_sha: p.translation?.data ? sha16(p.translation.data) : null };
}
await c.close();
fs.writeFileSync(path.join(OUT, 'set.json'), JSON.stringify(set, null, 1));
fs.writeFileSync(path.join(OUT, 'page-ids.json'), JSON.stringify(set.map((r) => r.page_id), null, 1));
fs.writeFileSync(path.join(OUT, 'draw-summary.json'), JSON.stringify({ seed: SEED, books_live: books.length, drawn: set.length, books: new Set(set.map((s) => s.book_id)).size, second_pages: set.filter((s) => s.second).length, not_drawn: why,
  stored_english: set.filter((s) => s.stored_translation_sha).length, stored_models: set.reduce((m, s) => ({ ...m, [s.stored_translation_model]: (m[s.stored_translation_model] ?? 0) + 1 }), {}) }, null, 1));
console.log(`drew ${set.length} pages from ${books.length} live Pali books`, why);
