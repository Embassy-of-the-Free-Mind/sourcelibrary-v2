#!/usr/bin/env node
// PRIOR ART: scripts/workers/es-translate-worker.mjs (the writer of translations.es: it read pages.translation.data and
//   counts books.pages_translated_es); spot-check-round / shelf-overview draw whole books for an English read and do not
//   draw Spanish. none other found for the served Spanish (grep -rl "translations.es" scripts/eval).
//
// v3#1923 Part B draw, read-only. Live books (visible, pages_count > 0) found through books.pages_translated_es (an
// aggregate over pages on translations.es has no index). One page per book with translations.es from source
// 'ai-pivot-en' and model gemini-3.1-flash-lite, whose English (translation.data, the field the worker read) has NOT
// been updated since the Spanish was written, so the judge reads the Spanish against the English it was made from.
// Books are taken round-robin over source languages (seeded), so the draw spreads over them. Wrong-page controls: the
// Spanish of another page of the same book, at least 3 pages away. Page images fetched to $JOB_SCRATCH/img-b.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lite-vs-hydrogen-1923/draw-b.mjs --n=40 --controls=8 --out=FILE
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const N = Number(arg('n', 40)), NCTL = Number(arg('controls', 8)), OUT = arg('out');
const SCR = process.env.JOB_SCRATCH || '/root/jobs/lite-vs-hydrogen-tr-1923';
const h = (s) => crypto.createHash('sha256').update(`1923-b|${s}`).digest('hex');
const IMG = { archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 };

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const books = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, pages_translated_es: { $gt: 0 } }, { projection: { _id: 0, id: 1, title: 1, language: 1, pages_translated_es: 1 } }).toArray();
const byLang = new Map();
for (const b of books.sort((a, z) => h(a.id).localeCompare(h(z.id)))) { const l = String(b.language || 'unknown'); if (!byLang.has(l)) byLang.set(l, []); byLang.get(l).push(b); }
console.log(`${books.length} live books with Spanish; languages:`, Object.fromEntries([...byLang].map(([l, v]) => [l, v.length])));

const ok = (p) => p.translations?.es?.source === 'ai-pivot-en' && p.translations.es.model === 'gemini-3.1-flash-lite' && typeof p.translations.es.data === 'string' && p.translations.es.data.trim()
  && typeof p.translation?.data === 'string' && p.translation.data.trim() && (!p.translation.updated_at || new Date(p.translation.updated_at) <= new Date(p.translations.es.updated_at));
const stats = { books_tried: 0, no_eligible_page: 0, image_failed: 0 };
const items = [], controls = [];
const langs = [...byLang.keys()].sort((a, z) => h(a).localeCompare(h(z)));
const queues = new Map(langs.map((l) => [l, byLang.get(l).slice()]));
fs.mkdirSync(path.join(SCR, 'img-b'), { recursive: true });
while (items.length < N && [...queues.values()].some((q) => q.length)) {
  for (const l of langs) {
    if (items.length >= N) break;
    const b = queues.get(l).shift();
    if (!b) continue;
    stats.books_tried++;
    const cand = await db.collection('pages').aggregate([{ $match: { book_id: b.id, 'translations.es.source': 'ai-pivot-en' } }, { $sample: { size: 25 } },
      { $project: { _id: 0, id: 1, book_id: 1, page_number: 1, 'translation.data': 1, 'translation.updated_at': 1, 'translation.model': 1, 'translations.es': 1, ...IMG } }]).toArray();
    const good = cand.filter(ok).sort((a, z) => h(a.id).localeCompare(h(z.id)));
    const p = good.find((x) => x.translation.data.length >= 300) ?? good[0];
    if (!p) { stats.no_eligible_page++; continue; }
    const img = path.join(SCR, 'img-b', `${p.id}.jpg`);
    if (!fs.existsSync(img)) {
      try { const r = await fetch(getPageSource(p)); if (!r.ok) throw new Error(String(r.status)); fs.writeFileSync(img, Buffer.from(await r.arrayBuffer())); } catch (e) { stats.image_failed++; console.log(`image failed ${p.id}: ${e.message}`); continue; }
    }
    items.push({ page_id: p.id, book_id: b.id, title: String(b.title || '').slice(0, 120), lang: l, page_number: p.page_number, en_model: p.translation.model ?? null, en_updated_at: p.translation.updated_at ?? null, es_updated_at: p.translations.es.updated_at, es_prompt_version: p.translations.es.prompt_version ?? null, en: p.translation.data, es: p.translations.es.data });
    if (controls.length < NCTL) {
      const donor = good.find((x) => Math.abs(x.page_number - p.page_number) >= 3 && x.translations.es.data.length >= 300);
      if (donor) controls.push({ host_page_id: p.id, donor_page_id: donor.id, donor_page_number: donor.page_number, donor_es: donor.translations.es.data });
    }
    console.log(`${items.length}. ${l} ${b.id} p${p.page_number} en ${p.translation.data.length} es ${p.translations.es.data.length}`);
  }
}
await c.close();
const langCount = {}; for (const i of items) langCount[i.lang] = (langCount[i.lang] ?? 0) + 1;
fs.writeFileSync(OUT, JSON.stringify({ drawn_at: new Date().toISOString(), live_books_with_es: books.length, stats, by_language: langCount, items, controls }, null, 1));
console.log(`drew ${items.length} pages, ${controls.length} controls`, stats, langCount);
