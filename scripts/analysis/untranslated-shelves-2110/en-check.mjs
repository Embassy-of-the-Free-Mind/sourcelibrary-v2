#!/usr/bin/env node
// English-translation check, stage 1 (WorldCat), for #2110. For each work: English-language records by its author
// (author tokens AND-ed, as worldcat-check.mjs learned on 2026-11-26), and, when the author has more than 50 English
// records or there is no author, English records matching two title words (+ surname). FETCH ONLY: a judging step
// decides which returned record, if any, is a translation of the work.
// PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-check.mjs — same queries in spirit; that script
// reads the census sample files (works.json/answer key), this one reads a plain works.jsonl {key,title,creator,date}.
// Usage: node en-check.mjs <works.jsonl> <out.jsonl> [i/n]   (resumable by key; with shards, set WC_DELAY_MS so that
// n / delay stays under 2 requests a second)
import fs from 'node:fs';
import { get, brief } from './wc.mjs';
const [inF, outF, shard] = process.argv.slice(2);   // shard "i/n": every n-th work from i (run n processes, n output files)
const [si, sn] = (shard || '0/1').split('/').map(Number);
const works = fs.readFileSync(inF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((_, i) => i % sn === si);
const done = new Set(fs.existsSync(outF) ? fs.readFileSync(outF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
const clean = (s) => String(s || '').normalize('NFC').replace(/["():;,.?!\[\]\/'’<>|=*&^%$#@~`{}\\+-]/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set('sive seu atque oder und vnd sowie avec pour dans della delle dello degli nella hoc quae quod quibus liber libri libro tractatus tractat traité trattato buch büchlein opera omnia nova novum novus nunc primum editio edition editum auctore authore author autore durch nouvelle nouveau oder'.split(' '));
function queries(w) {
  const name = clean(w.creator).split(' ').filter((t) => t.length > 2 && !/^[IVXLC]+$/.test(t));
  const sur = name.length ? name[name.length - 1] : null;
  const words = clean(w.title).split(' ').filter((t) => t.length > 5 && !STOP.has(t.toLowerCase())).slice(0, 2);
  const qs = [];
  if (name.length) qs.push(name.slice(-3).map((t) => `au:${t}`).join(' AND '));
  const tq = words.length ? `${words.map((t) => `ti:${t}`).join(' AND ')}${sur ? ` AND au:${sur}` : ''}` : null;
  return { qs, tq };
}
let n = 0;
for (const w of works) {
  if (done.has(w.key)) continue;
  const { qs, tq } = queries(w); const res = [];
  for (const q of qs) {
    const r = await get('/brief-bibs', { q, inLanguage: 'eng', limit: 50 });
    res.push({ q, status: r.status, total: r.numberOfRecords ?? 0, records: (r.briefRecords || []).map(brief) });
  }
  if (tq && (!qs.length || res.some((r) => r.total > 50 || r.status !== 200))) {
    const r = await get('/brief-bibs', { q: tq, inLanguage: 'eng', limit: 50 });
    res.push({ q: tq, status: r.status, total: r.numberOfRecords ?? 0, records: (r.briefRecords || []).map(brief) });
  }
  if (!res.length && tq === null) res.push({ q: null, status: 'no_query', total: 0, records: [] });
  fs.appendFileSync(outF, JSON.stringify({ key: w.key, at: new Date().toISOString(), res }) + '\n');
  if (++n % 25 === 0) console.log(n, 'works');
}
console.log('done', n);
