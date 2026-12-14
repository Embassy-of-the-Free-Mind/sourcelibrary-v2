#!/usr/bin/env node
// Seeded uniform sample of grouped works per main cell (#2110). WorldCat refuses grouped result sets deeper than
// ~500 (offset 951 timed out three times; 401 answered in 1 s, 2026-12-10), so a century with more works is split
// into decades and a decade into years, and a pick is fetched at its offset inside the slice holding it.
// A work whose editions fall in two slices can be drawn from either: works with long print runs are slightly
// over-drawn. Output <out>/sample.jsonl, one row per pick (resumable).
// PRIOR ART: worldcat-zh-sample.mjs (954) samples from a local catalogue, not from WorldCat result sets.
import fs from 'node:fs'; import path from 'node:path';
import { get, brief } from './wc.mjs';
import { makeRng } from '../../eval/lib/paired-stats.mjs';
import { CELLS, langList } from './cells.mjs';
const subj = JSON.parse(fs.readFileSync(new URL('./subjects.json', import.meta.url)));
const out = process.argv[2]; const N = Number(process.argv[3] || 30); const SEED = 2110;
const counts = fs.readFileSync(path.join(out, 'counts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sfile = path.join(out, 'sample.jsonl'); const cfile = path.join(out, 'slice-counts.json');
const sliceCounts = fs.existsSync(cfile) ? JSON.parse(fs.readFileSync(cfile, 'utf8')) : {};
const done = new Set(fs.existsSync(sfile) ? fs.readFileSync(sfile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).cell) : []);
const MAX = 450;
async function count(q, dates, langs) {
  const key = `${q}|${dates}|${langs}`;
  if (sliceCounts[key] === undefined) {
    const r = await get('/brief-bibs', { q, datePublished: dates, itemSubType: 'book-printbook', inLanguage: langs, groupRelatedEditions: true, limit: 1 });
    sliceCounts[key] = r.numberOfRecords ?? 0; fs.writeFileSync(cfile, JSON.stringify(sliceCounts));
  }
  return sliceCounts[key];
}
// Slices for a range: itself if small, else 10 sub-ranges (century→decades→years).
async function slices(q, a, b, langs) {
  const n = await count(q, `${a}-${b}`, langs);
  if (n <= MAX || a === b) return [{ dates: `${a}-${b}`, n }];
  const step = Math.max(1, Math.ceil((b - a + 1) / 10)); const outS = [];
  for (let s = a; s <= b; s += step) outS.push(...await slices(q, s, Math.min(b, s + step - 1), langs));
  return outS;
}
for (const [subject, sets] of Object.entries(CELLS)) for (const [setName, set] of Object.entries(sets)) {
  const cell = `${subject}/${setName}`; if (done.has(cell)) continue;
  const q = subj[subject].q; const rng = makeRng(SEED + [...cell].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7));
  // Century totals for this language set, grouped.
  const cents = [];
  for (const row of counts.filter((r) => r.subject === subject)) {
    const langs = langList(set, row).join(','); if (!langs) continue;
    const [a, b] = row.century.split('-').map(Number);
    cents.push({ a, b, langs, n: await count(q, row.century, langs) });
  }
  const total = cents.reduce((s, c) => s + c.n, 0);
  const picks = new Set(); const want = Math.min(N, total);
  while (picks.size < want) picks.add(Math.floor(rng() * total));
  const rows = [];
  for (const idx of [...picks].sort((x, y) => x - y)) {
    let i = idx, c = cents.find((c) => (i < c.n ? true : ((i -= c.n), false)));
    const sl = await slices(q, c.a, c.b, c.langs);
    let j = i; const s = sl.find((s) => (j < s.n ? true : ((j -= s.n), false))) || sl[sl.length - 1];
    const r = await get('/brief-bibs', { q, datePublished: s.dates, itemSubType: 'book-printbook', inLanguage: c.langs, groupRelatedEditions: true, limit: 1, offset: Math.min(j, s.n - 1) + 1 });
    const b = r.briefRecords?.[0];
    rows.push({ cell, subject, set: setName, cell_total: total, idx, slice: s.dates, langs: c.langs, status: r.status, rec: b ? brief(b) : null });
  }
  fs.appendFileSync(sfile, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(cell, 'total', total, 'drawn', rows.length, 'ok', rows.filter((r) => r.rec).length);
}
