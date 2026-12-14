#!/usr/bin/env node
// Step 1 of #2111, record level: draw records from the author frame (recall-frame.mjs GROUPS: English-language books
// whose creator is a pre-1800 author who wrote in another language), 4 per language group per era at random offsets,
// then test each drawn record against each candidate signal with "no:<ocn> AND <signal>". A judge (separate step)
// decides which drawn records are really English translations; recall = signal hits among those.
// PRIOR ART: recall-frame.mjs (count ratios: the frame leaks Latin and pseudo-Aristotle records, so ratios alone mislead).
// Output: --out <jsonl>, one row per drawn record (brief fields + hits). Seed 2111.
import fs from 'node:fs';
import { brief, calls } from './wc.mjs';
import { GROUPS, ERAS } from './frame-def.mjs';
import { makeRng } from '../../eval/lib/paired-stats.mjs';
const out = process.argv[process.argv.indexOf('--out') + 1];
const PER = 4;
export const TESTS = {
  S1_translat: 'kw:translated',               // stemmed: also matches translation, translations, translator
  S2_su: 'su:"Translations into English"',
  X_into_english: '(kw:"into English" OR kw:"done into" OR kw:"out of the")',
  X_other_markers: '(kw:rendered OR kw:version OR kw:interpreted OR kw:paraphrase)',
};
const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).slot) : []);
const rnd = makeRng(2111);
for (const [g, names] of Object.entries(GROUPS)) {
  const frame = '(' + names.map((n) => `au:${n}`).join(' OR ') + ')';
  for (const era of ERAS) {
    const offs = Array.from({ length: PER }, () => rnd());   // drawn before any skip so the seed stream is stable
    const slotBase = `${g}|${era}`;
    if ([...Array(PER).keys()].every((i) => done.has(`${slotBase}|${i}`))) continue;
    const base = { inLanguage: 'eng', datePublished: era };
    const total = (await brief({ ...base, q: frame, limit: 1 })).numberOfRecords ?? 0;
    for (let i = 0; i < PER; i++) {
      const slot = `${slotBase}|${i}`; if (done.has(slot) || !total) continue;
      const off = 1 + Math.floor(offs[i] * Math.min(total, 10000));
      const r = await brief({ ...base, q: frame, limit: 1, offset: off });
      const b = r.briefRecords?.[0]; if (!b) continue;
      const row = { slot, group: g, era, frame_total: total, offset: off, oclc: b.oclcNumber, date: b.date, creator: b.creator, title: b.title, language: b.language, specific: b.specificFormat, hits: {} };
      for (const [s, q] of Object.entries(TESTS)) row.hits[s] = ((await brief({ q: `no:${b.oclcNumber} AND ${q}`, limit: 1 })).numberOfRecords ?? null) > 0;
      fs.appendFileSync(out, JSON.stringify(row) + '\n');
    }
    console.log(slotBase, 'calls', calls);
  }
}
