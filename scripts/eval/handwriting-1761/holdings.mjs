#!/usr/bin/env node
// PRIOR ART: scripts/eval/book-class-5768.mjs — WRITES books.book_class (the image-based class this counts by); it does not
// count holdings by language and century. scripts/eval/estimator/ocr/build-ocr-table.py buckets catalogue years into
// centuries for test pages, not for holdings. The 2026-12-03 laptop count (#1761) used manuscriptReason, which flags
// Heidelberg prints (#1407). None counts live handwritten books with pages read and translated.
/**
 * Handwritten holdings by language and century (#1761). Read-only.
 *
 *   node --env-file=<main>/.env.production.local scripts/eval/handwriting-1761/holdings.mjs \
 *     --out scripts/eval/handwriting-1761/holdings.json
 *
 * Frame: live books (`visible: true && pages_count > 0`, the canonical filter of /api/books/library) whose image-based
 * class is handwritten (`book_class.class: 'handwritten'`, book-class-5768). NOT manuscriptReason (#1407).
 * Per book: pages_count, pages_ocr (pages read), pages_translated (pages translated), as stored on the book.
 * Date: the first integer of year_earliest, year, then a 3-4 digit year parsed from `published`; else "not recorded".
 * Persian, Arabic and Turkish: a catalogue year can be a Hijri year read as CE (#851; e.g. a Rumi Divan "1260", which
 * as AH is 1844). A year under 1400 for these languages counts only when `published` says CE or AD; otherwise the book
 * goes to 'AH or CE unclear'. (Every AH year of a manuscript we hold is under 1400, so a year of 1400 or later is CE.)
 */
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';

const arg = (k, d) => {
  const i = process.argv.findIndex((x) => x === `--${k}` || x.startsWith(`--${k}=`));
  if (i < 0) return d;
  const x = process.argv[i];
  return x.includes('=') ? x.slice(k.length + 3) : (process.argv[i + 1] ?? d);
};
const OUT = arg('out', null);

/** Language as stored is free text; fold the common spellings to one label. Anything else keeps its stored text. */
const FOLD = [
  [/^(la|lat|latin)\b/i, 'Latin'], [/^(de|ger|deu|german)\b/i, 'German'], [/^(en|eng|english)\b/i, 'English'],
  [/^(fr|fre|fra|french)\b/i, 'French'], [/^(it|ita|italian)\b/i, 'Italian'], [/^(es|spa|spanish)\b/i, 'Spanish'],
  [/^(nl|dut|nld|dutch)\b/i, 'Dutch'], [/^(ar|ara|arabic)\b/i, 'Arabic'], [/^(fa|per|fas|persian)\b/i, 'Persian'],
  [/^(he|heb|hebrew)\b/i, 'Hebrew'], [/^(grc|el|gre|ell|greek)/i, 'Greek'], [/^(zh|chi|zho|lzh|chinese|classical chinese)/i, 'Chinese'],
  [/^(ja|jpn|japanese)\b/i, 'Japanese'], [/^(ko|kor|korean)\b/i, 'Korean'], [/^(bo|tib|bod|tibetan)\b/i, 'Tibetan'],
  [/^(sa|san|sanskrit)\b/i, 'Sanskrit'], [/^(syr|syriac)\b/i, 'Syriac'], [/^(cop|coptic)\b/i, 'Coptic'],
  [/^(tr|tur|ota|turkish|ottoman)/i, 'Turkish'], [/^(pt|por|portuguese)\b/i, 'Portuguese'], [/^(mn|mon|mongolian)/i, 'Mongolian'],
  [/^(pi|pli|pali)\b/i, 'Pali'], [/^(gez|ge'ez|ethiopic)/i, "Ge'ez"], [/^(hy|arm|armenian)\b/i, 'Armenian'],
];
function lang(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'not recorded';
  for (const [re, l] of FOLD) if (re.test(s)) return l;
  return s;
}

function year(b) {
  for (const v of [b.year_earliest, b.year]) if (Number.isInteger(v)) return v;
  const m = String(b.published ?? '').match(/(?<!\d)(\d{3,4})(?!\d)/);
  return m ? Number(m[1]) : null;
}

/** Century label: 'before 1200', '1200s', ..., '1900s'. BCE and ancient material ('before 1200') together. */
function century(y) {
  if (y == null) return 'not recorded';
  if (y < 1200) return 'before 1200';
  if (y >= 2000) return 'not recorded';
  return `${Math.floor(y / 100) * 100}s`;
}

const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const db = c.db(process.env.MONGODB_DB || 'bookstore');
const FRAME = { 'book_class.class': 'handwritten', visible: true, pages_count: { $gt: 0 } };
const cur = db.collection('books').find(FRAME, {
  projection: { id: 1, language: 1, year: 1, year_earliest: 1, published: 1, pages_count: 1, pages_ocr: 1, pages_translated: 1 },
}).batchSize(1000);
const cells = new Map();
const totals = { books: 0, pages: 0, pages_read: 0, pages_translated: 0 };
const HIJRI_LANGS = new Set(['Persian', 'Arabic', 'Turkish']);
const hijriUnclear = { Persian: 0, Arabic: 0, Turkish: 0 };
for await (const b of cur) {
  const L = lang(b.language), y = year(b);
  const unclear = HIJRI_LANGS.has(L) && y != null && y < 1400 && !/\b(CE|AD|A\.D\.?|C\.E\.?)(?!\w)/.test(String(b.published ?? ''));
  if (unclear) hijriUnclear[L] += 1;
  const C = unclear ? 'AH or CE unclear' : century(y);
  const k = `${L}\t${C}`;
  const r = cells.get(k) ?? { language: L, century: C, books: 0, pages: 0, pages_read: 0, pages_translated: 0 };
  const p = b.pages_count || 0, o = Math.min(b.pages_ocr || 0, p), t = Math.min(b.pages_translated || 0, p);
  r.books += 1; r.pages += p; r.pages_read += o; r.pages_translated += t;
  cells.set(k, r);
  totals.books += 1; totals.pages += p; totals.pages_read += o; totals.pages_translated += t;
}
const frameAll = await db.collection('books').countDocuments({ visible: true, pages_count: { $gt: 0 } });
const unclassified = await db.collection('books').countDocuments({ visible: true, pages_count: { $gt: 0 }, 'book_class.class': { $exists: false } });
await c.close();

const out = {
  built_by: 'scripts/eval/handwriting-1761/holdings.mjs',
  at: new Date().toISOString(),
  frame: "visible: true && pages_count > 0 && book_class.class: 'handwritten'",
  live_books: frameAll,
  live_books_without_book_class: unclassified,
  totals,
  ah_or_ce_unclear: hijriUnclear,
  cells: [...cells.values()].sort((a, b) => b.books - a.books),
};
if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify({ ...out, cells: out.cells.slice(0, 25) }, null, 1));
