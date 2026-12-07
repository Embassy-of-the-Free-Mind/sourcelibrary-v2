// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// Copied-runs summary for #1032: per read, 8-word runs shared with its example(s), and runs >= 12 words absent from the Opus read.
import fs from 'node:fs'; import { shared } from './runs.mjs';
const J = process.env.JOB_SCRATCH; const out = [];
const rd = (p) => fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
const s1pages = JSON.parse(fs.readFileSync(`${J}/s1/arm-pages.json`)).map((p) => p.id || p.page_id || p);
const ex1 = rd(`${J}/s1/p5.stored.txt`);
for (const arm of ['F', 'F2', 'G']) for (const id of s1pages) { const r = rd(`${J}/s1/arm-${arm}/${id}.txt`); const o = rd(`/data/scratch/sl/jobs/speculum-reread-1004/arm-opus/${id}.txt`);
  const a = shared(r, ex1, 8), b = shared(o, ex1, 8), c = shared(r, ex1, 12, o); out.push({ stage: 1, arm, id, runs8: a.runs, opus_runs8: b.runs, runs12_not_in_opus: c.spans.filter((s) => s.len >= 12).length }); }
const ids2 = JSON.parse(fs.readFileSync(`${J}/s2/test-ids.json`)); const exs = fs.readdirSync(`${J}/s2/checked`).filter((f) => f.endsWith('.txt') && !f.endsWith('.raw.txt')).map((f) => rd(`${J}/s2/checked/${f}`));
for (const id of ids2.map((p) => p.id || p)) { const r = rd(`${J}/s2/arm-agyx/${id}.txt`), o = rd(`${J}/s2/arm-opus/${id}.txt`); let r8 = 0, o8 = 0, r12 = 0;
  for (const e of exs) { r8 += shared(r, e, 8).runs; o8 += shared(o, e, 8).runs; r12 += shared(r, e, 12, o).spans.filter((s) => s.len >= 12).length; }
  out.push({ stage: 2, arm: 'X', id, runs8: r8, opus_runs8: o8, runs12_not_in_opus: r12 }); }
console.log(JSON.stringify({ examples_stage2: exs.length, rows: out.length, sum: out.reduce((s, x) => ({ runs8: s.runs8 + x.runs8, opus: s.opus + x.opus_runs8, r12: s.r12 + x.runs12_not_in_opus }), { runs8: 0, opus: 0, r12: 0 }) }));
fs.writeFileSync(`${J}/copied-runs.jsonl`, out.map((x) => JSON.stringify(x)).join('\n') + '\n');
