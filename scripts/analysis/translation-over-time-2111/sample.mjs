#!/usr/bin/env node
// Step 2 of #2111: per decade 1500s-2020s, count English printed books matching the translation signal, as editions
// (one record per edition) and as work clusters (groupRelatedEditions), and draw a seeded sample of each for judging
// (source language, pre-1800 original or not, subject).
// PRIOR ART: the 2026-12-10 first pass (ops research/translation-coverage-2026-12/sample3.mjs, universe-sample.json:
// kw:translated, book-digital, one record per offset, 803 rows) — this keeps its signal (chosen again on recall, step 1)
// but counts printed books, splits large decades by year so the 10,000-offset cap does not cut off late years, and
// draws both units. Output: --out <dir>: counts.json, sample-grouped.jsonl, sample-editions.jsonl. Resumable by slot.
import fs from 'node:fs';
import path from 'node:path';
import { brief, calls } from './wc.mjs';
import { makeRng } from '../../eval/lib/paired-stats.mjs';
const OUT = process.argv[process.argv.indexOf('--out') + 1]; fs.mkdirSync(OUT, { recursive: true });
export const SIGNAL = 'kw:translated';   // stemmed by WorldCat: also translation(s), translator
const BASE = { q: SIGNAL, inLanguage: 'eng', itemSubType: 'book-printbook' };
// Grouped result sets time out at offsets past a few hundred (three of ten 1500s draws, 2026-12-10; #2110 saw the same
// at 951), so works are not drawn directly: editions are, and a work's share is weighted by 1/(its English editions in
// the decade), counted in first-english.mjs. Grouped COUNTS are cheap and kept.
const G_CLUSTERS = 0, G_SIZE = 5, E_N = 50;
const cf = path.join(OUT, 'counts.json');
const counts = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : {};
const seen = (f) => new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).slot) : []);
const gf = path.join(OUT, 'sample-grouped.jsonl'), ef = path.join(OUT, 'sample-editions.jsonl');
const gDone = seen(gf), eDone = seen(ef);
const pick = (b) => ({ oclc: b.oclcNumber, date: b.date, creator: b.creator, title: b.title, language: b.language, publisher: b.publisher, place: b.publicationPlace });
const n = async (p) => (await brief({ ...BASE, limit: 1, ...p })).numberOfRecords ?? null;
const from = Number(process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : 1500);
for (let d = from; d <= 2020; d += 10) {
  const range = `${d}-${d + 9}`;
  const c = counts[d] || (counts[d] = {});
  if (c.ed == null) c.ed = await n({ datePublished: range });
  if (c.grp == null) c.grp = await n({ datePublished: range, groupRelatedEditions: true });
  // Strata: one per decade, or one per year where the decade is past the 10,000-offset cap.
  if (!c.years && (c.ed > 10000 || c.grp > 10000)) {
    c.years = {};
    for (let y = d; y <= d + 9; y++) c.years[y] = { ed: await n({ datePublished: `${y}-${y}` }), grp: await n({ datePublished: `${y}-${y}`, groupRelatedEditions: true }) };
  }
  fs.writeFileSync(cf, JSON.stringify(counts, null, 1));
  const strata = c.years ? Object.entries(c.years).map(([y, v]) => ({ range: `${y}-${y}`, ...v })) : [{ range, ed: c.ed, grp: c.grp }];
  const rnd = makeRng(2111 * 10000 + d);
  const drawStratum = (unit) => { const tot = strata.reduce((s, x) => s + (x[unit] || 0), 0); let u = rnd() * tot; for (const s of strata) { u -= s[unit] || 0; if (u <= 0) return s; } return strata.at(-1); };
  const plan = [];
  for (let i = 0; i < G_CLUSTERS; i++) { const s = drawStratum('grp'); plan.push({ unit: 'grp', slot: `${d}|g${i}`, s, off: 1 + Math.floor(rnd() * Math.max(1, Math.min(s.grp, 10000) - G_SIZE + 1)) }); }
  for (let i = 0; i < E_N; i++) { const s = drawStratum('ed'); plan.push({ unit: 'ed', slot: `${d}|e${i}`, s, off: 1 + Math.floor(rnd() * Math.min(s.ed, 10000)) }); }
  for (const p of plan) {
    const isG = p.unit === 'grp';
    if ((isG ? gDone : eDone).has(p.slot) || !p.s[p.unit]) continue;
    const r = await brief({ ...BASE, datePublished: p.s.range, offset: p.off, limit: isG ? G_SIZE : 1, ...(isG ? { groupRelatedEditions: true } : {}) });
    if (r.status !== 200) { console.error('status', r.status, p.slot); continue; }
    const recs = (r.briefRecords || []).map(pick);
    fs.appendFileSync(isG ? gf : ef, JSON.stringify({ slot: p.slot, decade: d, stratum: p.s.range, offset: p.off, records: recs }) + '\n');
  }
  console.log(d, JSON.stringify({ ed: c.ed, grp: c.grp, years: !!c.years }), 'calls', calls);
}
