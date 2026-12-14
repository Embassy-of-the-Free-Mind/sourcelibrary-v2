#!/usr/bin/env node
// Positive controls for the subject queries in subjects.json (#2110). For each control (a known work, by title and
// author words) it counts printed-book records 1450–1800 with and without the subject query. A control is CAUGHT if
// any of its records carries the subject. Writes <out>/controls.json.
// PRIOR ART: none for subject queries — scripts/analysis/translation-gap-paper-954/ probes author/title only.
import fs from 'node:fs'; import path from 'node:path';
import { get } from './wc.mjs';
const subj = JSON.parse(fs.readFileSync(new URL('./subjects.json', import.meta.url)));
const out = process.argv[2]; const rows = [];
for (const [k, s] of Object.entries(subj)) for (const c of s.controls) {
  const p = { datePublished: '1450-1800', itemSubType: 'book-printbook', limit: 2 };
  const all = await get('/brief-bibs', { ...p, q: c });
  const hit = await get('/brief-bibs', { ...p, q: `(${s.q}) AND ${c}` });
  const r = { subject: k, control: c, records: all.numberOfRecords ?? 0, caught_records: hit.numberOfRecords ?? 0,
    first: (all.briefRecords || []).map((b) => `${b.title?.slice(0, 60)} (${b.date}, ${b.language})`) };
  rows.push(r); console.log(`${k}\t${r.caught_records}/${r.records}\t${c}\t${r.first[0] || ''}`);
}
fs.writeFileSync(path.join(out, 'controls.json'), JSON.stringify(rows, null, 1));
