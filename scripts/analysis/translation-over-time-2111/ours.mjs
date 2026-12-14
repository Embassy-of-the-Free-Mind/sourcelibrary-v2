#!/usr/bin/env node
// Step 3 of #2111 (tallies count LIVE works only: visible and pages_count > 0, the #2094 frame): Source Library's own translated works on the same axis as WorldCat — works (work_id) readable in
// English and not English originals, by source language, edition century and subject, and by year the English landed.
// PRIOR ART: the #2094 frame (scripts/eval/experiments/2026-12-10-only-english-translation-2094.md: 25,418 books,
// 20,524 works, scripts not committed) — this re-counts it with the named view READABLE_IN_ENGLISH_FILTER
// (scripts/lib/page-counts.mjs), which is the rule #2094 cites. Read-only. Usage: node --env-file=<prod env> ours.mjs > ours.json
import { MongoClient } from 'mongodb';
import { READABLE_IN_ENGLISH_FILTER } from '../../lib/page-counts.mjs';
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db(process.env.MONGODB_DB || 'bookstore');
const cur = db.collection('books').find({ ...READABLE_IN_ENGLISH_FILTER, 'translation_state.english_original': { $ne: true } },
  { projection: { id: 1, work_id: 1, language: 1, year: 1, published: 1, visible: 1, pages_count: 1, collection_primary: 1, categories: 1, last_translation_at: 1, created_at: 1 } }).batchSize(1000);
const works = new Map(); let books = 0, live = 0;
for await (const b of cur) {
  books++; const isLive = b.visible === true && (b.pages_count || 0) > 0; if (isLive) live++;
  const k = b.work_id || `book:${b.id || b._id}`;
  const y = Number(String(b.year || b.published || '').match(/\d{3,4}/)?.[0]) || null;
  const t = b.last_translation_at ? new Date(b.last_translation_at).getUTCFullYear() : null;
  const w = works.get(k) || { lang: b.language || 'unknown', year: y, subj: b.collection_primary || null, cats: b.categories || [], live: false, tyear: t };
  if (y && (!w.year || y < w.year)) w.year = y;  // imprint-write-ok: in-memory work aggregate, read-only script, not a books write
  if (t && (!w.tyear || t < w.tyear)) w.tyear = t;
  w.live = w.live || isLive; works.set(k, w);
}
// Subject from categories, first match wins; the core shelves first, then classics (an ancient author's work), then the rest.
const SUBJ = [['esoteric', /alchem|hermet|kabbal|cabal|rosicruc|magic|occult|astrolog|theosoph|demonolog|secret-societ|mystic/],
  ['science', /natural-philosophy|medicin|mathemat|astronom|botan|herbal|physic|chemi|anatom|natural-history|optic|surgery/],
  ['religion', /theolog|sacred|bible|scriptur|church|devotion|sermon|liturg|buddhis|religio/],
  ['classics', /classical|antiquity|ancient-greek|roman/]];
const subjOf = (w) => { const s = [w.subj || '', ...(w.cats || [])].join(' ').toLowerCase(); for (const [k, re] of SUBJ) if (re.test(s)) return k; return 'other'; };
const tally = (f) => { const m = {}; for (const w of works.values()) { if (!w.live) continue; const k = f(w); m[k] = (m[k] || 0) + 1; } return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1])); };
console.log(JSON.stringify({ at: new Date().toISOString(), books, live_books: live, works: works.size,
  live_works: [...works.values()].filter((w) => w.live).length,
  by_lang: tally((w) => w.lang), by_century: tally((w) => (w.year ? Math.floor(w.year / 100) * 100 : 'unknown')),
  by_subject: tally(subjOf), by_translation_year: tally((w) => w.tyear || 'unknown'),
  by_lang_pre1800: tally((w) => `${w.lang}|${w.year && w.year < 1800 ? 'pre1800' : w.year ? '1800+' : 'unknown'}`),
  by_lang_subject: tally((w) => `${w.lang}|${subjOf(w)}`) }, null, 1));
await c.close();
