#!/usr/bin/env node
/**
 * wikidata-pilot-score.mjs — the numbers for the Wikidata work pilot (#1704): yield per name arm, the three controls,
 * would_merge, judged precision per tier with Wilson and exact intervals, the gate, and a projection.
 *
 * PRIOR ART: scripts/eval/work-recall/score.mjs (scores judge.mjs output for #7761: book-pair relations, no tiers, no
 * gate); scripts/eval/lib/agreement-stats.mjs `wilson` is reused; the exact (Clopper-Pearson) bound is computed here
 * because no lib in scripts/eval/lib exports one.
 *
 *   node scripts/eval/work-recall/wikidata-pilot-score.mjs <resolveDir> [judgeDir] [--population 13406] [--all 21535] [--arm en]
 *
 * Gate (fixed 2026-12-03 in #1704 before any number): HIGH may be auto-written later only if judged HIGH precision has a
 * 95% lower bound >= 95% (Wilson AND exact must both clear it) and the negative control is clean. "Clean" was fixed in
 * the same breath: at most 5 HIGH per 1,000 negative-control clusters (0.5%), applied as a rate so the
 * population census (13,406 clusters) is held to the same bar. Correct = same_work or translation
 * (the rubric clusters a translation with its original); part, volume, different and unsure are not correct.
 */
import fs from 'node:fs';
import path from 'node:path';
import { wilson } from '../lib/agreement-stats.mjs';
import { ARMS } from '../../lib/wikidata-work-match.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const [resolveDir, judgeDir] = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const POP = +opt('--population', 13406), ALL = +opt('--all', 21535), ARM = opt('--arm', 'en');
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const ci = (k, n) => { const [l, h] = wilson(k, n); return `${k}/${n} = ${pct(k / n)} [${pct(l)}–${pct(h)}]`; };

// exact two-sided 95% Clopper-Pearson lower bound, by bisection on the binomial upper tail
const lgamma = (z) => { const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z); z -= 1; let x = c[0]; for (let i = 1; i < g + 2; i++) x += c[i] / (z + i); const t = z + g + 0.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x); };
const lchoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
const upperTail = (k, n, p) => { let s = 0; for (let i = k; i <= n; i++) s += Math.exp(lchoose(n, i) + i * Math.log(p) + (n - i) * Math.log1p(-p)); return s; };
export function exactLower(k, n, alpha = 0.05) { if (k === 0) return 0; let lo = 0, hi = 1; for (let it = 0; it < 60; it++) { const m = (lo + hi) / 2; if (upperTail(k, n, m) < alpha / 2) lo = m; else hi = m; } return lo; }

const props = readJsonl(path.join(resolveDir, 'proposals.jsonl'));
const pos = readJsonl(path.join(resolveDir, 'positive-control.jsonl'));
const ents = new Map(readJsonl(path.join(resolveDir, 'wd-entities.jsonl')).map((e) => [e.qid, e]));
const ev = props.filter((r) => r.author_status !== 'fetch_failed');
const out = { frame: props.length, evaluable: ev.length, fetch_failed: props.length - ev.length, entity_gap_clusters: props.filter((r) => r.entity_gap).length };
const lines = [];
const P = (s = '') => lines.push(s);

P(`frame ${props.length}; evaluable ${ev.length}; author fetch failed ${out.fetch_failed}; clusters whose author had an item we could not fetch ${out.entity_gap_clusters}`);
const zero = ev.filter((r) => r.author_status !== 'has_works');
P(`author has ZERO works on Wikidata: ${ci(zero.length, ev.length)} of clusters (zero P50 items at all: ${ev.filter((r) => r.author_status === 'zero_items').length}; only edition-class items: ${ev.filter((r) => r.author_status === 'zero_works').length}); distinct authors ${new Set(zero.map((r) => r.author_qid)).size} of ${new Set(ev.map((r) => r.author_qid)).size}`);
out.zero_works = { clusters: zero.length, authors: new Set(zero.map((r) => r.author_qid)).size, authors_total: new Set(ev.map((r) => r.author_qid)).size };

P('\nYIELD and NEGATIVE CONTROL per name arm (cumulative):');
out.arms = {};
let prev = null;
for (const arm of ARMS) {
  const h = ev.filter((r) => r.arms[arm].tier === 'HIGH').length, m = ev.filter((r) => r.arms[arm].tier === 'MEDIUM').length;
  const amb = ev.filter((r) => r.arms[arm].ambiguous).length;
  const nh = props.filter((r) => r.negative[arm].tier === 'HIGH').length, nm = props.filter((r) => r.negative[arm].tier === 'MEDIUM').length;
  const ns = props.filter((r) => r.negative[arm].shuffled_author).length;
  const changed = prev ? ev.filter((r) => r.arms[arm].tier === 'HIGH' && (r.arms[prev].tier !== 'HIGH' || r.arms[prev].qid !== r.arms[arm].qid)).length : null;
  const lost = prev ? ev.filter((r) => r.arms[prev].tier === 'HIGH' && r.arms[arm].tier !== 'HIGH').length : null;
  out.arms[arm] = { HIGH: h, MEDIUM: m, ambiguous: amb, neg_HIGH: nh, neg_MEDIUM: nm, neg_scored: ns, new_or_changed_HIGH: changed, lost_HIGH: lost };
  P(`  ${arm.padEnd(20)} HIGH ${ci(h, ev.length)} | HIGH+MED ${ci(h + m, ev.length)} | tied ${amb} | negative HIGH ${nh}/${ns}, MED ${nm}${prev ? ` | vs previous arm: +${changed} new/changed HIGH, -${lost} lost` : ''}`);
  prev = arm;
}

P(`\nWOULD_MERGE (arm ${ARM}, HIGH+MEDIUM):`);
const hm = ev.filter((r) => ['HIGH', 'MEDIUM'].includes(r.arms[ARM].tier));
const wm = hm.filter((r) => r.arms[ARM].would_merge);
const coll = hm.filter((r) => r.arms[ARM].frame_collision);
out.would_merge = { carried: wm.length, carried_high: wm.filter((r) => r.arms[ARM].tier === 'HIGH').length, frame_collisions: coll.length, split_refused: hm.filter((r) => r.arms[ARM].split_refused).length,
  by_carrier: wm.reduce((m, r) => ({ ...m, [r.arms[ARM].would_merge]: (m[r.arms[ARM].would_merge] || 0) + 1 }), {}) };
P(`  target QID already carried by another of our clusters: ${wm.length} (HIGH ${out.would_merge.carried_high}) ${JSON.stringify(out.would_merge.by_carrier)}; two pilot clusters on one target: ${coll.length}; refused by work_id_splits: ${out.would_merge.split_refused}`);
const tgt = new Map();
for (const r of [...wm, ...coll]) { const q = r.arms[ARM].qid; const t = tgt.get(q) || { qid: q, label: ents.get(q)?.en || ents.get(q)?.la, carrier: r.arms[ARM].would_merge, clusters: [] }; t.clusters.push(`${r.work_id} [${r.arms[ARM].tier}]`); tgt.set(q, t); }
out.would_merge.top = [...tgt.values()].sort((a, b) => b.clusters.length - a.clusters.length || (a.qid < b.qid ? -1 : 1)).slice(0, 20);
for (const t of out.would_merge.top) P(`  ${t.qid.padEnd(11)} ${String(t.label).slice(0, 40).padEnd(40)} carrier=${t.carrier || 'frame-only'} ← ${t.clusters.join(', ').slice(0, 160)}`);

P('\nPOSITIVE CONTROL (QID clusters we already hold, withheld QIDs excluded; book titles only):');
const pe = pos.filter((r) => r.author_status === 'has_works');
out.positive = { clusters: pos.length, scorable: pe.length, known_in_candidates: pe.filter((r) => r.known_in_candidates).length, arms: {} };
P(`  clusters ${pos.length}; author has works ${pe.length}; known QID among the author's P50 works ${out.positive.known_in_candidates}`);
for (const arm of ARMS) {
  const hi = pe.filter((r) => r.arms[arm].tier === 'HIGH'); const hc = hi.filter((r) => r.arms[arm].qid === r.work_id).length;
  const kc = pe.filter((r) => r.known_in_candidates);
  const p50 = kc.filter((r) => (r.sources || []).some((s) => /P50/.test(s))), oth = kc.filter((r) => !(r.sources || []).some((s) => /P50/.test(s)));
  const rec = (xs) => xs.filter((r) => r.arms[arm].tier === 'HIGH' && r.arms[arm].qid === r.work_id).length;
  out.positive.arms[arm] = { HIGH: hi.length, HIGH_correct: hc, recall_all: hc / pe.length, recall_findable: rec(kc) / kc.length, precision: hc / hi.length,
    recall_found_by_old_resolver: [rec(p50), p50.length], recall_other_sources: [rec(oth), oth.length] };
  P(`  ${arm.padEnd(20)} recall ${ci(hc, pe.length)} (of findable ${ci(rec(kc), kc.length)}) | precision ${ci(hc, hi.length)} | findable & first linked by the old P50 resolver ${rec(p50)}/${p50.length}, by other routes ${rec(oth)}/${oth.length}`);
}

if (judgeDir && fs.existsSync(path.join(judgeDir, 'judge-out.jsonl'))) {
  const key = new Map(readJsonl(path.join(judgeDir, 'judge-key.jsonl')).map((k) => [k.pid, k]));
  const jo = readJsonl(path.join(judgeDir, 'judge-out.jsonl'));
  const judged = jo.map((j) => ({ ...key.get(j.pid), rel: j.rel, why: j.why, model: j.model }));
  out.judge = { packets: key.size, judged: judged.length, models: [...new Set(judged.map((j) => j.model))], strata: {} };
  P(`\nJUDGE: ${judged.length}/${key.size} packets answered; model ${out.judge.models.join(' ')}`);
  const correct = (j) => j.rel === 'same_work' || j.rel === 'translation';
  for (const s of ['high', 'medium', 'planted_wrong', 'known_right']) {
    const xs = judged.filter((j) => j.stratum === s); if (!xs.length) continue;
    const rels = Object.fromEntries(['same_work', 'translation', 'part', 'volume', 'different', 'unsure'].map((r) => [r, xs.filter((j) => j.rel === r).length]));
    const k = xs.filter(correct).length;
    out.judge.strata[s] = { n: xs.length, correct: k, rels, wilson: wilson(k, xs.length), exact_lower: exactLower(k, xs.length) };
    P(`  ${s.padEnd(14)} n=${xs.length} same+translation ${ci(k, xs.length)} exact lower ${pct(exactLower(k, xs.length))} | ${JSON.stringify(rels)}`);
  }
  // HIGH precision for the narrower arms: the judged HIGH pairs that the narrower arm also proposed at HIGH
  out.judge.high_by_arm = {};
  for (const arm of ARMS) {
    const xs = judged.filter((j) => (j.stratum === 'high' || j.stratum === 'medium') && j.tiers?.[arm] === 'HIGH'); if (!xs.length) continue;
    const k = xs.filter(correct).length; out.judge.high_by_arm[arm] = { n: xs.length, correct: k };
    P(`    HIGH under arm ${arm.padEnd(20)} ${ci(k, xs.length)}`);
  }
  // HIGH2 (fixed before the judge ran, see wikidata-work-match.mjs): the judged HIGH pairs with >= 2 shared tokens
  const inter = new Map(props.map((r) => [r.work_id, r.arms[ARM]]));
  const h2 = judged.filter((j) => j.stratum === 'high' && (inter.get(j.work_id)?.inter || 0) >= 2);
  const k2 = h2.filter(correct).length, h1 = judged.filter((j) => j.stratum === 'high' && (inter.get(j.work_id)?.inter || 0) < 2);
  out.judge.high2 = { n: h2.length, correct: k2, wilson: wilson(k2, h2.length), exact_lower: exactLower(k2, h2.length),
    one_token: { n: h1.length, correct: h1.filter(correct).length } };
  P(`  HIGH2 (>= 2 shared tokens) ${ci(k2, h2.length)} exact lower ${pct(exactLower(k2, h2.length))}; one-token HIGH ${ci(h1.filter(correct).length, h1.length)}`);
  const h2yield = ev.filter((r) => r.arms[ARM].tier === 'HIGH' && r.arms[ARM].inter >= 2).length;
  const n2 = props.filter((r) => r.negative[ARM].tier === 'HIGH' && r.negative[ARM].inter >= 2).length;
  out.high2_yield = { HIGH2: h2yield, of: ev.length, negative_HIGH2: n2 };
  P(`  HIGH2 yield ${ci(h2yield, ev.length)}; negative control HIGH2 ${n2}`);
  const H = out.judge.strata.high, negRate = out.arms[ARM].neg_HIGH / Math.max(1, out.arms[ARM].neg_scored), negClean = negRate <= 0.005;
  const pass = H && H.wilson[0] >= 0.95 && H.exact_lower >= 0.95 && negClean;
  out.gate = { arm: ARM, high_wilson_lower: H?.wilson[0], high_exact_lower: H?.exact_lower, negative_HIGH: out.arms[ARM].neg_HIGH, negative_scored: out.arms[ARM].neg_scored, negative_rate: negRate, negative_clean: negClean, pass };
  P(`\nGATE (arm ${ARM}): HIGH precision lower bound Wilson ${pct(H.wilson[0])}, exact ${pct(H.exact_lower)} (need >= 95%); negative control HIGH ${out.arms[ARM].neg_HIGH}/${out.arms[ARM].neg_scored} = ${pct(negRate)} (clean if <= 0.5%, i.e. 5 per 1,000) → ${pass ? 'PASS: HIGH may be auto-written later' : 'FAIL: HIGH goes to review'}`);

  // projection: correct HIGH links per cluster = HIGH yield × judged HIGH precision; bounds multiply (conservative)
  const h = out.arms[ARM].HIGH, n = ev.length, [yl, yh] = wilson(h, n), [pl, ph] = H.wilson;
  const proj = (N) => ({ high: Math.round(N * h / n), high_ci: [Math.round(N * yl), Math.round(N * yh)], correct: Math.round(N * (h / n) * (H.correct / H.n)), correct_ci: [Math.round(N * yl * pl), Math.round(N * yh * ph)] });
  const hmk = out.arms[ARM].HIGH + out.arms[ARM].MEDIUM; const [hml, hmh] = wilson(hmk, n);
  out.projection = { latin_population: POP, latin: proj(POP), latin_high_or_medium: [Math.round(POP * hmk / n), Math.round(POP * hml), Math.round(POP * hmh)], all_languages: ALL, all: proj(ALL) };
  P(`\nPROJECTION: Latin frame population ${POP} clusters → HIGH ${out.projection.latin.high} [${out.projection.latin.high_ci.join('–')}], of which correct ≈ ${out.projection.latin.correct} [${out.projection.latin.correct_ci.join('–')}]; HIGH or MEDIUM ${out.projection.latin_high_or_medium[0]} [${out.projection.latin_high_or_medium.slice(1).join('–')}]`);
  P(`  all ${ALL} anchored local works, IF the Latin rates held (untested outside Latin): HIGH ${out.projection.all.high} [${out.projection.all.high_ci.join('–')}], correct ≈ ${out.projection.all.correct} [${out.projection.all.correct_ci.join('–')}]`);
}
fs.writeFileSync(path.join(judgeDir || resolveDir, 'score.json'), JSON.stringify(out, null, 1) + '\n');
console.log(lines.join('\n'));
