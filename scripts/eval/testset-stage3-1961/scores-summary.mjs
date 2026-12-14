#!/usr/bin/env node
// PRIOR ART: scripts/eval/test-set-264/seal.mjs (writes src/data/test-set-264.json: per-cell aggregates only, no page id, no text). This writes the
// scored half beside it, src/data/test-set-264-scores.json, from scripts/eval/dataset/test-set-264/scores/*.jsonl, so /quality/test-set shows
// which engines are scored and the n in each cell. Aggregates only.   node scripts/eval/testset-stage3-1961/scores-summary.mjs
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.mjs';
import { wilson, median } from './stats.mjs';
const D = path.join(ROOT, 'scripts/eval/dataset/test-set-264/scores');
const engines = [];
for (const f of fs.readdirSync(D).filter((f) => f.endsWith('.jsonl')).sort()) {
  const rows = fs.readFileSync(path.join(D, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const cells = {};
  for (const r of rows) {
    const c = (cells[r.frame_cell] ??= { cer_n: 0, cer_usable: 0, cers: [], judged_n: 0, judged_usable: 0 });
    if (r.cer) { c.cer_n++; c.cer_usable += r.cer.usable ? 1 : 0; c.cers.push(r.cer.value ?? 1); }
    if (r.judged && !r.judged.not_judged_no_image) { c.judged_n++; c.judged_usable += r.judged.usable ? 1 : 0; }
  }
  const out = Object.fromEntries(Object.entries(cells).sort().map(([k, c]) => [k, { cer_n: c.cer_n, cer_usable: c.cer_usable, cer_median: c.cers.length ? +median(c.cers).toFixed(3) : null, judged_n: c.judged_n, judged_usable: c.judged_usable, judged_usable_ci: c.judged_n ? wilson(c.judged_usable, c.judged_n).map((x) => +x.toFixed(3)) : null }]));
  const tot = Object.values(cells);
  engines.push({ engine: rows[0].engine, model_served: [...new Set(rows.map((r) => r.model_served).filter(Boolean))], rows: rows.length, cer_n: tot.reduce((t, c) => t + c.cer_n, 0), judged_n: tot.reduce((t, c) => t + c.judged_n, 0),
    first_read: rows.map((r) => r.read_at).filter(Boolean).sort()[0]?.slice(0, 10), last_read: rows.map((r) => r.read_at).filter(Boolean).sort().at(-1)?.slice(0, 10), judge: [...new Set(rows.map((r) => r.judged?.judge_model).filter(Boolean))], cells: out });
}
const dest = path.join(ROOT, 'src/data/test-set-264-scores.json');
fs.writeFileSync(dest, JSON.stringify({ generated_by: 'scripts/eval/testset-stage3-1961/scores-summary.mjs', issue: 1961, engines }, null, 1) + '\n');
console.log('wrote', path.relative(ROOT, dest), engines.map((e) => `${e.engine}: ${e.cer_n} CER, ${e.judged_n} judged`).join('; '));
