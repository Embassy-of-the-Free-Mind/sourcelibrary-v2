#!/usr/bin/env node
// Step 1 of #2111: recall of candidate "this English book is a translation" signals, measured on an independent frame.
// PRIOR ART: universe-sample.json (ops, #2094) was DRAWN through kw:translated, so it cannot measure that query's recall;
// worldcat-check.mjs (#954) probes single works. The frame here: English-language books whose creator is a
// pre-1800 author who wrote in another language (Cicero, Confucius, Montaigne...). By construction nearly every such record
// is a translation, whatever its title says, so count(frame AND signal) / count(frame) is the signal's record-level recall.
// Counts only (numberOfRecords): no records are stored. Usage: node recall-frame.mjs --out <file.json>
import fs from 'node:fs';
import { brief, calls } from './wc.mjs';
import { GROUPS, SIGNALS, ERAS } from './frame-def.mjs';
const out = process.argv[process.argv.indexOf('--out') + 1];
const res = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
for (const [g, names] of Object.entries(GROUPS)) {
  const frame = '(' + names.map((n) => `au:${n}`).join(' OR ') + ')';
  for (const era of ERAS) {
    const k = `${g}|${era}`; if (res[k]?.done && Object.keys(SIGNALS).every((s) => res[k][s] != null)) continue;
    const row = res[k] || { group: g, era };
    for (const grouped of [false]) {
      const base = { inLanguage: 'eng', datePublished: era, limit: 1 };
      if (row.frame == null) row.frame = (await brief({ ...base, q: frame })).numberOfRecords ?? null;
      for (const [s, q] of Object.entries(SIGNALS)) if (row[s] == null) row[s] = (await brief({ ...base, q: `${frame} AND ${q}` })).numberOfRecords ?? null;
    }
    row.done = true; res[k] = row; fs.writeFileSync(out, JSON.stringify(res, null, 1));
    console.log(k, JSON.stringify(row), 'calls', calls);
  }
}
