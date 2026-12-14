#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/summary.mjs / capacity.mjs paired tables (same sign test on usable). Reads DIR/cer.jsonl; prints gate A's
// tables as markdown (per frame cell, per script, each arm beside Flash-Lite on shared pages) and writes DIR/gate-a.json.
import fs from 'node:fs';
import path from 'node:path';
import { wilson, binom2, median, medianCI, f, pct } from './stats.mjs';
const DIR = path.resolve(process.argv.find((a) => a.startsWith('--dir='))?.slice(6));
const rows = fs.readFileSync(path.join(DIR, 'cer.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const ARMS = ['lite', 'haiku', 'sonnet'];
const key = (r) => r.page_id;
// A page no arm could fetch an image for (HTTP 403) is out of every arm.
const noImage = new Set(rows.filter((r) => /image HTTP/.test(r.error || '')).map(key));
const use = rows.filter((r) => !noImage.has(key(r)));
function table(groupBy, title) {
  const groups = [...new Set(use.map(groupBy))].sort();
  const out = [`**${title}**`, '', '| group | n | arm | median CER [95%] | usable k/n [Wilson] | vs Flash-Lite, shared pages: only-arm / only-lite (sign p) |', '|---|---|---|---|---|---|'];
  const data = [];
  for (const g of groups) {
    const lite = new Map(use.filter((r) => groupBy(r) === g && r.arm === 'lite').map((r) => [key(r), r]));
    for (const arm of ARMS) {
      const rs = use.filter((r) => groupBy(r) === g && r.arm === arm);
      const cers = rs.map((r) => r.cer ?? 1), k = rs.filter((r) => r.usable).length;
      let a = 0, b = 0, shared = 0;
      for (const r of rs) { const l = lite.get(key(r)); if (!l) continue; shared++; if (r.usable && !l.usable) a++; if (!r.usable && l.usable) b++; }
      const ci = medianCI(cers);
      data.push({ group: g, arm, n: rs.length, median_cer: median(cers), median_ci: ci, usable: k, usable_ci: wilson(k, rs.length), shared, only_arm: a, only_lite: b, sign_p: binom2(a, b) });
      out.push(`| ${g} | ${rs.length} | ${arm} | ${f(median(cers))} [${f(ci[0])}–${f(ci[1])}] | ${pct(k, rs.length)} | ${arm === 'lite' ? 'the bar' : `${a} / ${b} (p=${f(binom2(a, b), 2)}, ${shared} shared)`} |`);
    }
  }
  return { md: out.join('\n'), data };
}
const t1 = table((r) => r.frame_cell, 'Gate A by frame cell');
const t2 = table((r) => r.language, 'Gate A by script (catalogue language)');
const t3 = table(() => 'all', 'Gate A, all rows');
console.log(`pages excluded (no arm could fetch the image): ${noImage.size}\n`);
console.log(t3.md + '\n\n' + t2.md + '\n\n' + t1.md);
const cost = Object.fromEntries(ARMS.map((a) => [a, use.filter((r) => r.arm === a).reduce((t, r) => t + (r.usd || 0), 0)]));
console.log('\nlist $ over gate A:', JSON.stringify(cost), 'read failures (counted unusable):', JSON.stringify(Object.fromEntries(ARMS.map((a) => [a, use.filter((r) => r.arm === a && !r.read).length]))));
fs.writeFileSync(path.join(DIR, 'gate-a.json'), JSON.stringify({ excluded_no_image: [...noImage], all: t3.data, by_language: t2.data, by_cell: t1.data, cost }, null, 1));
