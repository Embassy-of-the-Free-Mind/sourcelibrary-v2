#!/usr/bin/env node
/**
 * Score the #1803 pair judgments: wrong-merge and missed-merge rates for phase 11's Latin work graph.
 *
 * PRIOR ART: scripts/analysis/gap-validation-estimate.mjs and work-split-estimate.mjs (#786) score
 * cluster-level m/k verdicts, not pairs; scripts/eval/lib/agreement-stats.mjs supplies wilson() and
 * binaryAgreement(), used here.
 *
 * Reads <dir>/key.jsonl (from draw-pairs.mjs), <dir>/verdicts/*.jsonl (first reader) and, if present,
 * <dir>/verdicts2/*.jsonl (second reader). Writes <dir>/scored.jsonl and <dir>/rates.json; prints a
 * summary.
 *
 * Two readings of "same work":
 *   strict  — same = edition | translation | part. A commentary printing the text and a collection
 *             containing the work count as DIFFERENT (the unit counted is the publication's own work).
 *   lenient — every same_work relation counts as same.
 * cannot_tell is left out of each rate's denominator and reported beside it.
 *
 * Usage: node scripts/eval/ustc-work-grouping-1803/score-pairs.mjs --dir <dir>
 */
import fs from 'fs';
import path from 'path';
import { wilson, binaryAgreement } from '../lib/agreement-stats.mjs';

const argOf = (f, d) => { const i = process.argv.indexOf(f); return i === -1 ? d : process.argv[i + 1]; };
const DIR = argOf('--dir');
if (!DIR) { console.error('need --dir'); process.exit(1); }
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const readDir = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.jsonl')).sort().flatMap((f) => readJsonl(path.join(d, f))) : []);

const key = readJsonl(path.join(DIR, 'key.jsonl'));
const v1 = new Map(readDir(path.join(DIR, 'verdicts')).map((r) => [r.id, r]));
const v2 = new Map(readDir(path.join(DIR, 'verdicts2')).map((r) => [r.id, r]));
const STRICT_SAME = new Set(['edition', 'translation', 'part']);
const same = (v, reading) => (v.verdict === 'same_work' ? (reading === 'lenient' ? true : STRICT_SAME.has(v.relation)) : v.verdict === 'different_work' ? false : null);

const rows = key.map((k) => {
  const v = v1.get(k.id);
  if (!v) throw new Error(`no verdict for ${k.id}`);
  return { ...k, verdict: v.verdict, relation: v.relation ?? null, confidence: v.confidence, reason: v.reason,
    same_strict: same(v, 'strict'), same_lenient: same(v, 'lenient') };
});
fs.writeFileSync(path.join(DIR, 'scored.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const ci = (k, n) => { const [lo, hi] = wilson(k, n); return { k, n, rate: n ? k / n : null, lo, hi, text: `${k}/${n} = ${n ? pct(k / n) : '—'} [${pct(lo)}–${pct(hi)}]` }; };
const out = { dir: DIR, n_pairs: rows.length, arms: {} };

// error = the judge disagrees with phase 11: merged arm → judged different; split arms → judged same
for (const arm of ['merged', 'split_u', 'split_r']) {
  const a = rows.filter((r) => r.arm === arm);
  const res = { n: a.length, cannot_tell: a.filter((r) => r.verdict === 'cannot_tell').length, relations: {} };
  for (const r of a) res.relations[r.verdict === 'same_work' ? r.relation : r.verdict] = (res.relations[r.verdict === 'same_work' ? r.relation : r.verdict] || 0) + 1;
  for (const reading of ['strict', 'lenient']) {
    const f = `same_${reading}`;
    const dec = a.filter((r) => r[f] !== null);
    const err = dec.filter((r) => (arm === 'merged' ? r[f] === false : r[f] === true)).length;
    res[reading] = ci(err, dec.length);
  }
  if (arm === 'merged') {
    // work-uniform reading: each pair reweighted by 1/work_size (an edition-uniform draw picks a work ∝ its size)
    for (const reading of ['strict', 'lenient']) {
      const dec = a.filter((r) => r[`same_${reading}`] !== null);
      const w = dec.map((r) => 1 / r.work_size_a);
      const W = w.reduce((s, x) => s + x, 0), W2 = w.reduce((s, x) => s + x * x, 0);
      const e = dec.reduce((s, r, i) => s + (r[`same_${reading}`] === false ? w[i] : 0), 0);
      const neff = (W * W) / W2, p = e / W;
      const [lo, hi] = wilson(Math.round(p * neff), Math.round(neff));
      res[`${reading}_work_uniform`] = { rate: p, n_eff: +neff.toFixed(1), lo, hi, text: `${pct(p)} (n_eff ${neff.toFixed(0)}) [${pct(lo)}–${pct(hi)}]` };
    }
    // by work size band
    res.by_work_size = {};
    for (const [lab, lo_, hi_] of [['2-5', 2, 5], ['6-20', 6, 20], ['21-100', 21, 100], ['101+', 101, 1e9]]) {
      const b = a.filter((r) => r.work_size_a >= lo_ && r.work_size_a <= hi_ && r.same_strict !== null);
      res.by_work_size[lab] = ci(b.filter((r) => r.same_strict === false).length, b.length).text;
    }
    res.author_1_differs = { pairs: a.filter((r) => !r.same_author_1).length, judged_different_strict: a.filter((r) => !r.same_author_1 && r.same_strict === false).length };
  }
  // the old work_cluster_id on the same pairs (free comparison)
  const dec = a.filter((r) => r.same_strict !== null);
  res.old_grouping = {
    old_says_same: a.filter((r) => r.old_same).length,
    old_error_strict: ci(dec.filter((r) => r.old_same !== r.same_strict).length, dec.length).text,
    p11_error_strict: res.strict.text,
  };
  out.arms[arm] = res;
}

// controls
const cs = rows.filter((r) => r.arm === 'ctl_same'), cd = rows.filter((r) => r.arm === 'ctl_diff');
const csOk = cs.filter((r) => r.verdict === 'same_work').length, cdOk = cd.filter((r) => r.verdict === 'different_work').length;
out.controls = { same_ok: `${csOk}/${cs.length}`, diff_ok: `${cdOk}/${cd.length}`, total: `${csOk + cdOk}/${cs.length + cd.length}`,
  same_strict_ok: `${cs.filter((r) => r.same_strict === true).length}/${cs.length}`,
  misses: [...cs, ...cd].filter((r) => (r.arm === 'ctl_same' ? r.verdict !== 'same_work' : r.verdict !== 'different_work')).map((r) => ({ id: r.id, arm: r.arm, verdict: r.verdict, relation: r.relation, reason: r.reason })) };

// second reader
if (v2.size) {
  const both = rows.filter((r) => v2.has(r.id));
  const verdictAgree = both.filter((r) => v2.get(r.id).verdict === r.verdict).length;
  const bin = (reading) => binaryAgreement(both.filter((r) => r[`same_${reading}`] !== null && same(v2.get(r.id), reading) !== null).map((r) => [r[`same_${reading}`], same(v2.get(r.id), reading)]));
  out.second_reader = { n: both.length, verdict_agree: `${verdictAgree}/${both.length}`, strict: bin('strict'), lenient: bin('lenient'),
    disagreements: both.filter((r) => v2.get(r.id).verdict !== r.verdict || (r.verdict === 'same_work' && v2.get(r.id).relation !== r.relation))
      .map((r) => ({ id: r.id, arm: r.arm, first: `${r.verdict}/${r.relation}`, second: `${v2.get(r.id).verdict}/${v2.get(r.id).relation}`, r1: r.reason, r2: v2.get(r.id).reason })) };
}
fs.writeFileSync(path.join(DIR, 'rates.json'), JSON.stringify(out, null, 2));

console.log(`pairs ${rows.length}`);
for (const [arm, r] of Object.entries(out.arms)) {
  console.log(`\n${arm} (n=${r.n}, cannot_tell ${r.cannot_tell}) ${arm === 'merged' ? 'WRONG MERGES' : 'MISSED MERGES'}`);
  console.log(`  strict  ${r.strict.text}\n  lenient ${r.lenient.text}`);
  if (r.strict_work_uniform) console.log(`  work-uniform strict ${r.strict_work_uniform.text} | lenient ${r.lenient_work_uniform.text}\n  by work size (strict) ${JSON.stringify(r.by_work_size)}\n  author_1 differs ${JSON.stringify(r.author_1_differs)}`);
  console.log(`  relations ${JSON.stringify(r.relations)}\n  old grouping: ${JSON.stringify(r.old_grouping)}`);
}
console.log(`\ncontrols ${JSON.stringify(out.controls, null, 1)}`);
if (out.second_reader) console.log(`\nsecond reader ${JSON.stringify(out.second_reader, null, 1)}`);
