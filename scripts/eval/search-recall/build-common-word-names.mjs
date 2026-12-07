#!/usr/bin/env node
/**
 * Words that are both a word of an author's name AND an ordinary English word
 * (#1755): "law", "church", "grace", "white". The unified lane ranks the books
 * of the author a query names above titles that contain it; for these words
 * that turned "law" into William Law's sermons and "church" into Catholic
 * Church service books (read on PR #1758's topical panel), so a query made
 * only of them keeps the title-first order.
 *
 * The test is the corpus's own English: our book summaries write a common word
 * in lowercase ("the law of nations") and a name capitalised ("Alberti",
 * "Bacon"). A name word is COMMON when its lowercase uses are at least
 * MIN_LOWER and at least MIN_SHARE of all its uses. Measured 2026-12-03 on
 * 28,437 summaries: law 2677/3005, church 482/1513, grace 144/176; names 0
 * (alberti 0/48, aristotle 0/289, bacon 0/111, luther 0/126); Latin words
 * quoted in summaries stay names by the share (porta 3/54, magnus 5/166).
 *
 * PRIOR ART: src/lib/books-catalog.ts SEARCH_STOPWORDS — function words only,
 * hand-kept. scripts/eval/search-recall/surname.mjs — measures the surname
 * case; it builds no list. No English dictionary ships with the repo or the box.
 *
 *   node --env-file=.env.production.local scripts/eval/search-recall/build-common-word-names.mjs
 *     → src/lib/search/common-word-names.json (commit it). Read-only.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newPgClient } from '../../lib/pg-client.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../../src/lib/search/common-word-names.json');
const MIN_LOWER = 3;
const MIN_SHARE = 0.1;
const WORD = /(?<![\p{L}'’])(\p{L}[\p{Ll}]+)(?![\p{L}'’])/gu;
/** Folded as match-quality.ts tokenize() folds a query, so a listed word can match one: "böhme" → "bohme". */
const fold = (w) => w.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

const client = newPgClient();
await client.connect();

const lower = new Map();
const capital = new Map();
const nameWords = new Set();
let last = '';
let summaries = 0;
for (;;) {
  const { rows } = await client.query(
    'SELECT id, summary_text, author FROM books_catalog WHERE visible AND pages_count > 0 AND id > $1 ORDER BY id LIMIT 5000',
    [last],
  );
  if (rows.length === 0) break;
  for (const row of rows) {
    for (const w of fold(String(row.author || '')).match(/\p{L}{3,}/gu) || []) nameWords.add(w);
    if (!row.summary_text) continue;
    summaries++;
    for (const m of row.summary_text.matchAll(WORD)) {
      const word = m[1];
      const key = fold(word);
      const map = word === word.toLowerCase() ? lower : capital;
      map.set(key, (map.get(key) || 0) + 1);
    }
  }
  last = rows[rows.length - 1].id;
}
await client.end();

const common = [...nameWords].filter((w) => {
  const lo = lower.get(w) || 0;
  const all = lo + (capital.get(w) || 0);
  return lo >= MIN_LOWER && lo / all >= MIN_SHARE;
}).sort();

writeFileSync(OUT, JSON.stringify({
  built: new Date().toISOString().slice(0, 10),
  issue: 1755,
  rule: `author-name words used lowercase >= ${MIN_LOWER} times and in >= ${MIN_SHARE * 100}% of uses in the summaries of live catalogue rows`,
  summaries_read: summaries,
  words: common,
}) + '\n');
console.log(`${common.length} common words among ${nameWords.size} author-name words (${summaries} summaries) → ${OUT}`);
