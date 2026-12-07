#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/ocr-garble-lexicon.mjs — builds the corpus lexicon ocr-garble-score uses, but over every
 * language and every date, so an English f-misreading of a long s ("reafon") is in it as a word, which is exactly what
 * this lexicon must not count. scripts/eval/latin-longs-pass-5924 — a Latin language model, not an English wordlist.
 *
 * english-longs-lexicon.mjs — build scripts/lib/english-longs-lexicon.json.gz (#1188), read-only on Mongo.
 *
 * Words are counted over the transcriptions of live English books printed 1830 or later: the long s had left English
 * type by then, so every f on those pages is an f and an f-misreading cannot pass as a word. A word is kept by the
 * number of BOOKS it occurs in (one book's habit or one bad read is not the language).
 *
 *   s_words       lower-case words with a non-final s, in >= 20 books         (the readings a long-s repair may write)
 *   attested_f    f-spellings of s_words that are words themselves: >= 3 books and >= 0.2% of the s-word's tokens
 *                 (fame, fit, fought, left: never repaired without the image)
 *   words         lower-case words in >= 50 books                             (the drop-cap rule: is "he" + T a word?)
 *   dropcap_openers  ALL-CAPS paragraph openers that are a word with their initial lost (HE → THE, NE → ONE), frozen
 *                 from the 2026-11-26 count (#1188: a corpus bigram test, opener + next word vs initial + opener + next
 *                 word, kept where one letter won >= 90% of >= 2 hits). Kept as measured, not rebuilt here.
 *
 *   node --env-file=.env.production.local scripts/audit/english-longs-lexicon.mjs [--books=N] [--out=FILE]
 *   node scripts/audit/english-longs-lexicon.mjs --from-tsv=FILE   (word \t books \t tokens, already counted)
 *
 * One indexed find per book (pages by book_id), maxTimeMS on each; no regex over the pages collection.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { catalogYear } from '../lib/catalogue-year.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const OUT = arg('out') || fileURLToPath(new URL('../lib/english-longs-lexicon.json.gz', import.meta.url));
const PRIOR = (() => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(OUT)).toString('utf8')); } catch { return null; } })();

/** Count words book by book. Returns Map word -> [books, tokens]. */
async function countFromMongo() {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
  const db = client.db('bookstore');
  const books = (await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, language: { $in: ['English', 'english', 'en', 'eng'] } },
    { projection: { id: 1, published: 1, year: 1 } }).maxTimeMS(60000).toArray()).filter((b) => (catalogYear(b) ?? 0) >= 1830);
  const limit = Number(arg('books')) || books.length;
  const m = new Map(); let n = 0;
  for (const b of books.slice(0, limit)) {
    const seen = new Set();
    const pages = await db.collection('pages').find({ book_id: b.id }, { projection: { 'ocr.data': 1 } }).maxTimeMS(60000).toArray();
    for (const p of pages) {
      const d = p.ocr?.data; if (typeof d !== 'string') continue;
      const body = d.replace(/<(image-desc|vocab|meta|note|warning)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, '$1$2');
      for (const t0 of body.match(/\p{L}+/gu) || []) {
        const t = t0.toLowerCase().replace(/ſ/g, 's'); if (t.length > 25) continue;
        const e = m.get(t) || [0, 0]; e[1]++; if (!seen.has(t)) { seen.add(t); e[0]++; } m.set(t, e);
      }
    }
    if (++n % 200 === 0) console.error(`${n}/${limit} books`);
  }
  await client.close();
  return { m, books: n };
}

function countFromTsv(file) {
  const m = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { const [w, b, t] = l.split('\t'); if (w) m.set(w, [+b, +t]); }
  return { m, books: null };
}

const { m, books } = arg('from-tsv') ? countFromTsv(arg('from-tsv')) : await countFromMongo();
const tok = (w) => m.get(w)?.[1] || 0;
const lower = (w) => /^\p{Ll}+$/u.test(w);
const sWords = [...m].filter(([w, [b]]) => b >= 20 && /s./u.test(w) && lower(w)).map(([w]) => w).sort();
// every f-spelling of an s-word, and the s-words it can be read as
const fForms = new Map();
for (const w of sWords) {
  const idx = []; for (let i = 0; i < w.length - 1; i++) if (w[i] === 's') idx.push(i);
  if (idx.length > 4) continue;
  for (let k = 1; k < (1 << idx.length); k++) {
    const a = [...w]; idx.forEach((p, j) => { if (k & (1 << j)) a[p] = 'f'; });
    const f = a.join(''); if (!fForms.has(f)) fForms.set(f, []); fForms.get(f).push(w);
  }
}
const attestedF = [];
for (const [f, vs] of fForms) {
  const best = vs.reduce((a, b) => (tok(a) >= tok(b) ? a : b));
  if ((m.get(f)?.[0] || 0) >= 3 && tok(f) >= 0.002 * tok(best)) attestedF.push(f);
}
attestedF.sort();
const words = [...m].filter(([w, [b]]) => b >= 50 && /^[a-z]+$/.test(w)).map(([w]) => w).sort();
const out = {
  about: 'English long-s and drop-cap lexicon (#1188), built by scripts/audit/english-longs-lexicon.mjs from live English books printed 1830 or later. See that script for each list.',
  built: new Date().toISOString().slice(0, 10),
  books_counted: books,
  s_words: sWords, attested_f: attestedF, words,
  dropcap_openers: PRIOR?.dropcap_openers ?? {},
};
fs.writeFileSync(OUT, zlib.gzipSync(JSON.stringify(out), { level: 9 }));
console.log(JSON.stringify({ out: OUT, s_words: sWords.length, attested_f: attestedF.length, words: words.length, dropcap_openers: Object.keys(out.dropcap_openers).length }));
