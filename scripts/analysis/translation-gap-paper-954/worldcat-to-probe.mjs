#!/usr/bin/env node
/**
 * Turn the WorldCat fetch (worldcat-check.mjs: works.json + queries.jsonl) into the directory shape that
 * scripts/analysis/translation-gap-g-831/offline-probe.mjs reads, so its `screen` (Sonnet) and `verify` (Opus with
 * web tools) stages judge the WorldCat records with the SAME prompts that judged the OpenAlex and Crossref records.
 * The two recalls (13 of 45 there) are then comparable, and no second judging rubric exists.
 *
 * PRIOR ART: offline-probe.mjs — it does the judging; this file only reshapes records for it. Nothing here calls a model
 * or the network.
 *
 * Writes <dir>/sample.jsonl (the 270 works in the blind order of works.json; no control/negative label) and
 * <dir>/search.jsonl (one row per work: the queries run and the de-duplicated records). Records from the two
 * title-anchored queries come before the author-only query, and English-coded records before others, because the
 * screen prompt reads the first 12,000 characters of the list.
 *
 * Usage: node scripts/analysis/translation-gap-paper-954/worldcat-to-probe.mjs --dir <worldcat-check output dir> [--samples <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir');
if (!DIR) { console.error('usage: --dir <worldcat-check output dir>'); process.exit(2); }
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
// --samples <dir>: where control-sample.jsonl and probe-sample.jsonl are, for a draw other than the first (#1217).
const G831 = arg('samples') ? path.resolve(arg('samples')) : path.join(REPO, 'scripts/analysis/eval-data/translation-gap-g-831');
const readj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const works = JSON.parse(fs.readFileSync(path.join(DIR, 'works.json'), 'utf8'));
const full = new Map([...readj(path.join(G831, 'control-sample.jsonl')), ...readj(path.join(G831, 'probe-sample.jsonl'))].map((r) => [r.key, r]));
const byKey = new Map();
// The last row for a work and query wins: a failed query is kept in the file and run again (worldcat-check.mjs).
const lastRow = new Map();
for (const r of readj(path.join(DIR, 'queries.jsonl'))) lastRow.set(`${r.key}|${r.q}`, r);
for (const r of lastRow.values()) { if (!byKey.has(r.key)) byKey.set(r.key, []); byKey.get(r.key).push(r); }
// A query that gave up is covered when its narrower stand-in (fallback_for) was answered; it then leaves the list.
for (const [key, rows] of byKey) {
  const covered = new Set(rows.filter((r) => r.fallback_for && r.status === 200).map((r) => r.fallback_for));
  byKey.set(key, rows.filter((r) => !(r.status !== 200 && (covered.has(r.q) || covered.has(r.fallback_for)))));
}

const missing = works.filter((w) => !byKey.has(w.key)).map((w) => w.key);
if (missing.length) { console.error(`${missing.length} works have no query rows (fetch unfinished?): ${missing.slice(0, 8).join(', ')}`); process.exit(1); }
// 'no_query' is not a failure: the work's catalogue row had nothing to search (worldcat-check.mjs). It goes to the
// judge with no records and is named here so the count reaches the write-up.
const failed = [...byKey.values()].flat().filter((r) => r.status !== 200 && r.status !== 'no_query');
if (failed.length) { console.error(`${failed.length} queries did not return HTTP 200; re-run worldcat-check.mjs before judging`); process.exit(1); }
const unsearchable = [...byKey.values()].flat().filter((r) => r.status === 'no_query').map((r) => r.key);
if (unsearchable.length) console.log(`${unsearchable.length} works had nothing to search (blank title, no author): ${unsearchable.join(', ')}`);

const sampleOut = [], searchOut = [];
let nRecords = 0, withRecords = 0;
for (const w of works) {
  const src = full.get(w.key);
  if (!src) { console.error(`no sample row for ${w.key}`); process.exit(1); }
  sampleOut.push(src);
  const rows = byKey.get(w.key);
  // author-only queries (every term an au: term) last; the title-anchored ones first
  const authorOnly = (q) => (q || '').split(' AND ').every((t) => t.trim().startsWith('au:'));
  const ordered = [...rows.filter((r) => !authorOnly(r.q)), ...rows.filter((r) => authorOnly(r.q))];
  const recs = new Map();
  for (const row of ordered) for (const b of row.records) {
    if (!b.oclc || recs.has(b.oclc)) continue;
    recs.set(b.oclc, { id: b.oclc, src: 'worldcat', title: b.title, authors: b.creator || '', year: b.date || null,
      type: `${[b.format, b.specific].filter(Boolean).join('/')} [${b.language || '?'}]`, venue: b.publisher || '',
      url: `https://search.worldcat.org/oclc/${b.oclc}`, language: b.language || null });
  }
  const list = [...recs.values()].sort((a, b) => (a.language === 'eng' ? 0 : 1) - (b.language === 'eng' ? 0 : 1));
  nRecords += list.length; if (list.length) withRecords++;
  searchOut.push({ key: w.key, lang: src.lang, queries: rows.map((r) => ({ src: 'worldcat', q: r.q, status: r.status, n: r.records.length, total: r.total })), records: list });
}
fs.writeFileSync(path.join(DIR, 'sample.jsonl'), sampleOut.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'search.jsonl'), searchOut.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`${works.length} works, ${withRecords} with at least one record, ${nRecords} records in all -> ${DIR}/sample.jsonl, search.jsonl`);
