#!/usr/bin/env node
// PRIOR ART: scripts/eval/error-zoo/pooled-defects.py — builds the /quality defects map (site-*.json `defects.heat`)
// from the zoo files on gex45; it has no router cell for a page. scripts/eval/route-evidence.mjs servedCell — credits a
// served page to the router cell and route that wrote its text, and its export writes those rows (served-rows.jsonl.gz).
// This joins the two: it does not rate anything, it says which router cells each square's pages belong to.
/**
 * The router cells behind each square of the /quality defects map (#1354 stage 2, #1359 step 7).
 *
 *   node --env-file=<env> scripts/eval/error-zoo/heat-cells.mjs <export dir>/served-rows.jsonl.gz <out.json> [--until=YYYY-MM-DD]
 *
 * Reads route-evidence.mjs export's served rows (paired-fifths-check pages served at check time, judged by Opus, each
 * with `cell` and `route`), keeps the pages whose check ran on or before --until (the map's build: its pages stop
 * there), and bins them by language and half-century exactly as zoo-stats.py + pooled-defects.py bin the map. Mongo is
 * read only (books for language and year; book_checks for the check date).
 *
 * The square's rate is NOT recomputed here: it stays the map's (pooled with the weekly audit, on the 7866 scale). Per
 * square the output holds the cells with page counts, and what the store cannot place: the map's weekly-audit pages
 * (not in the verdict store) and its ten-page-check pages with no row (no cell, not Opus, or text since replaced).
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';

// zoo-stats.py year_of / BINS / lang_of, then pooled-defects.py FOLD: the map's own binning.
const BINS = [[0, 1450, 'before 1450'], [1450, 1500, '1450–99'], [1500, 1550, '1500–49'], [1550, 1600, '1550–99'], [1600, 1650, '1600–49'],
  [1650, 1700, '1650–99'], [1700, 1750, '1700–49'], [1750, 1800, '1750–99'], [1800, 1850, '1800–49'], [1850, 3000, '1850 on']];
export const UNDATED = 'date unknown';
export function yearOf(b) {
  for (const v of [b?.year, b?.published, b?.est_year]) {
    const m = String(v ?? '').match(/1[0-9]{3}|20[0-2][0-9]/);
    if (m) return Number(m[0]);
  }
  return null;
}
export function binOf(y) {
  if (y == null) return UNDATED;
  return BINS.find(([a, b]) => a <= y && y < b)?.[2] ?? UNDATED;
}
const LANGFOLD = { 'Ancient Greek': 'Greek', 'Classical Chinese': 'Chinese', 'Literary Chinese': 'Chinese', 'Middle French': 'French', 'Early Modern German': 'German', 'Middle High German': 'German' };
const FOLD = { lat: 'Latin', la: 'Latin', de: 'German', fr: 'French', it: 'Italian', grc: 'Greek', zh: 'Chinese', nl: 'Dutch',
  'Latin-German': 'Latin', 'Greek-Latin': 'Greek', 'Middle Dutch': 'Dutch', 'Law French': 'French', 'Anglo-Saxon': 'English', 'Old English': 'English' };
export function langOf(language) {
  let L = String(language || '?').split(/[,;/(]| and /)[0].trim() || '?';
  L = LANGFOLD[L] ?? L;
  return FOLD[L] ?? L;
}

/** Squares -> cells with page counts, sorted by pages. rows: { lang, bin, cell }. */
export function squareCells(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.lang}|${r.bin}`;
    if (!by.has(k)) by.set(k, new Map());
    const m = by.get(k); m.set(r.cell, (m.get(r.cell) ?? 0) + 1);
  }
  const out = {};
  for (const [k, m] of by) out[k] = [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([cell, pages]) => ({ cell, pages }));
  return out;
}

async function main() {
  const [inFile, outFile] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const until = (process.argv.find((a) => a.startsWith('--until=')) ?? '--until=2026-11-11').slice(8);
  if (!inFile || !outFile) { console.error('usage: heat-cells.mjs <served-rows.jsonl.gz> <out.json> [--until=YYYY-MM-DD]'); process.exit(2); }
  const rows = zlib.gunzipSync(fs.readFileSync(inFile)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => r.basis === 'served-sample' && r.task === 'ocr' && /paired-fifths-check/.test(r.run));
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  try {
    const db = c.db('bookstore');
    const end = new Date(`${until}T23:59:59.999Z`);
    // the pages each check read by --until: (book, page) pairs from text_provenance
    const early = new Set();
    for (const k of await db.collection('book_checks').find({ method_id: 'paired-fifths-check', checked_at: { $lte: end } }, { projection: { book_id: 1, text_provenance: 1 } }).toArray())
      for (const t of k.text_provenance || []) if (t.page_id) early.add(`${k.book_id}|${t.page_id}`);
    const kept = rows.filter((r) => early.has(`${r.book_id}|${r.page_id}`));
    const books = new Map(), ids = [...new Set(kept.map((r) => r.book_id))];
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      // a book is looked up by id OR _id (book-deletion-and-identity.md)
      for (const b of await db.collection('books').find({ $or: [{ id: { $in: part } }, { _id: { $in: part } }] }, { projection: { id: 1, language: 1, published: 1, year: 1, est_year: 1 } }).toArray()) books.set(b.id || String(b._id), b);
    }
    const binned = kept.map((r) => { const b = books.get(r.book_id); return { lang: langOf(b?.language), bin: binOf(yearOf(b)), cell: r.cell }; });
    const res = {
      _about: 'Router cells of the pages behind each /quality defects-map square (#1354): ten-page-check (paired-fifths-check) pages served at check time and judged by Opus, credited by route-evidence.mjs servedCell to the cell whose route wrote their text. Counts only: the square\'s rate stays the map\'s. Built by scripts/eval/error-zoo/heat-cells.mjs.',
      source: inFile.replace(/^.*\/(?=[^/]+\/[^/]+$)/, ''), until, built: new Date().toISOString().slice(0, 10),
      served_rows: rows.length, in_period: kept.length,
      squares: squareCells(binned),
    };
    fs.writeFileSync(outFile, JSON.stringify(res, null, 1) + '\n');
    console.log(`served fifths rows ${rows.length}; checked by ${until}: ${kept.length}; squares ${Object.keys(res.squares).length} -> ${outFile}`);
  } finally { await c.close(); }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
