#!/usr/bin/env node
// Gap-table denominators (#2110): per subject × century, printed-book records by language (facet, one call) and
// grouped works per source language (groupRelatedEditions=true, one call per language). Also digital-record counts.
// "others" = every language in the facet except the six named, English, und, zxx and mul.
// PRIOR ART: worldcat-pooled-summary.mjs (954) counts a frame from a sample, not from facets; nothing here did this.
import fs from 'node:fs'; import path from 'node:path';
import { get } from './wc.mjs';
const subj = JSON.parse(fs.readFileSync(new URL('./subjects.json', import.meta.url)));
export const CENTURIES = ['1450-1500', '1501-1600', '1601-1700', '1701-1800'];
export const LANGS = ['lat', 'ger', 'fre', 'ita', 'dut', 'spa'];
const SKIP = new Set([...LANGS, 'eng', 'und', 'zxx', 'mul', 'enm']);
const out = process.argv[2]; const file = path.join(out, 'counts.jsonl');
const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return `${r.subject}|${r.century}`; }) : []);
for (const [k, s] of Object.entries(subj)) for (const c of CENTURIES) {
  if (done.has(`${k}|${c}`)) continue;
  const base = { q: s.q, datePublished: c, limit: 1 };
  const fac = await get('/brief-bibs', { ...base, itemSubType: 'book-printbook', facets: 'language' });
  const dig = await get('/brief-bibs', { ...base, itemSubType: 'book-digital', facets: 'language' });
  const byLang = Object.fromEntries((fac.searchFacets?.[0]?.values || []).map((v) => [v.value, v.count]));
  const digByLang = Object.fromEntries((dig.searchFacets?.[0]?.values || []).map((v) => [v.value, v.count]));
  const others = Object.keys(byLang).filter((l) => !SKIP.has(l));
  const works = {};
  for (const l of [...LANGS, 'others']) {
    const il = l === 'others' ? others.join(',') : l;
    if (!il || (l !== 'others' && !byLang[l])) { works[l] = 0; continue; }
    const r = await get('/brief-bibs', { ...base, itemSubType: 'book-printbook', inLanguage: il, groupRelatedEditions: true });
    works[l] = r.numberOfRecords ?? null;
  }
  const row = { subject: k, century: c, records_total: fac.numberOfRecords, records_by_lang: byLang, digital_total: dig.numberOfRecords, digital_by_lang: digByLang, others, works, at: new Date().toISOString() };
  fs.appendFileSync(file, JSON.stringify(row) + '\n');
  console.log(k, c, fac.numberOfRecords, JSON.stringify(works));
}
