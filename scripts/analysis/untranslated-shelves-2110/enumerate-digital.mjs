#!/usr/bin/env node
// Queue frame (#2110): every WorldCat DIGITAL book record (itemSubType=book-digital) under a core subject, printed
// 1450–1800, in any language but English. Ungrouped paging (deep offsets answer; grouped ones do not past ~500).
// Output <out>/digital.jsonl, one brief record per line with its subject and century.
// PRIOR ART: counts.mjs here (facets only); nothing else enumerates subject result sets.
import fs from 'node:fs'; import path from 'node:path';
import { get, brief } from './wc.mjs';
const subj = JSON.parse(fs.readFileSync(new URL('./subjects.json', import.meta.url)));
const out = process.argv[2]; const f = path.join(out, 'digital.jsonl');
const counts = fs.readFileSync(path.join(out, 'counts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const done = new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return `${r.subject}|${r.century}`; }) : []);
const EXCL = new Set(['eng', 'enm', 'zxx']);
for (const row of counts) {
  if (subj[row.subject].tier !== 'core' || done.has(`${row.subject}|${row.century}`)) continue;
  const langs = Object.keys(row.digital_by_lang).filter((l) => !EXCL.has(l));
  if (!langs.length) continue;
  const rows = []; let total = Infinity;
  for (let off = 1; off <= Math.min(total, 9951); off += 50) {
    const r = await get('/brief-bibs', { q: subj[row.subject].q, datePublished: row.century, itemSubType: 'book-digital', inLanguage: langs.join(','), limit: 50, offset: off });
    total = r.numberOfRecords ?? 0;
    for (const b of r.briefRecords || []) rows.push({ subject: row.subject, century: row.century, ...brief(b) });
    if (!(r.briefRecords || []).length) break;
  }
  fs.appendFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  console.log(row.subject, row.century, 'total', total, 'got', rows.length);
}
