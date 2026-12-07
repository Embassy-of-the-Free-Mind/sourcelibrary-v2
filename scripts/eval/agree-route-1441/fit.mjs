#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score (wilson, the wrong-text and per-1,000-word counts, reused
// rule for rule) and scripts/eval/experiments/2026-11-17-paddle-self-agree-print-6871.md (a FIXED threshold). Neither
// fits: #1441 fits a threshold on one half of the pages against the judge and tests it, fixed, on the other.
/**
 * Fit and test the agreement gate (#1441 pre-registration §5–§6). Pure over files.
 *   node scripts/eval/agree-route-1441/fit.mjs --scores=scores.json --run=RESULTS_DIR --out=fit.json
 * Uses the stored read's (route 3flash, kind item) Opus verdicts only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (n) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3);
const RUN = arg('run');
const scores = JSON.parse(fs.readFileSync(arg('scores'), 'utf8'));
const key = JSON.parse(fs.readFileSync(path.join(RUN, 'key.json'), 'utf8'));
const packet = new Map(JSON.parse(fs.readFileSync(path.join(RUN, 'packet.json'), 'utf8')).items.map((i) => [i.id, i]));
const V = new Map(); for (const l of fs.readFileSync(path.join(RUN, 'verdicts-opus.jsonl'), 'utf8').trim().split('\n')) { const r = JSON.parse(l); if (r.verdict) V.set(r.id, r.verdict); }
const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
const BAR = { wt_per_1k: 0.61, accept: 0.885 };
const INVENTED = new Set(['O1', 'O2', 'O3', 'O4']);

const page = new Map();
for (const k of key.filter((x) => x.kind === 'item' && x.route === '3flash')) {
  const v = V.get(k.judged_as); if (!v) continue;
  const ds = v.defects || [];
  page.set(k.page_id, { accept: !!v.accept, words: words(packet.get(k.judged_as).text), wt: ds.filter((d) => d.severity === 'wrong_text').length,
    ml: ds.filter((d) => d.severity === 'misleads').length, invented: ds.filter((d) => d.severity === 'wrong_text' && INVENTED.has(String(d.class).toUpperCase())).map((d) => ({ class: d.class, quote: d.quote, what: d.what })) });
}
const rows = scores.filter((s) => page.has(s.page_id)).map((s) => ({ ...s, v: page.get(s.page_id) }));
const unjudged = scores.length - rows.length;

function wilson(k, n, z = 1.96) { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [+(c - w).toFixed(3), +(c + w).toFixed(3)]; }
const rnd = makeRng(1441);   // the shared PRNG (#5373: a double-arithmetic LCG loses its low bits)
function boot(set, f, B = 2000) { if (set.length < 2) return null; const xs = []; for (let i = 0; i < B; i++) { const s = Array.from(set, () => set[Math.floor(rnd() * set.length)]); xs.push(f(s)); } xs.sort((a, b) => a - b); return [+xs[Math.floor(B * 0.025)].toFixed(2), +xs[Math.floor(B * 0.975)].toFixed(2)]; }
const per1k = (set, key) => { const w = set.reduce((a, r) => a + r.v.words, 0); return w ? (1000 * set.reduce((a, r) => a + r.v[key], 0)) / w : 0; };
function stats(set) {
  const n = set.length, acc = set.filter((r) => r.v.accept).length, wtp = set.filter((r) => r.v.wt > 0).length;
  return { n, accept: `${acc}/${n}`, accept_rate: n ? +(acc / n).toFixed(3) : null, accept_wilson: wilson(acc, n), wrong_text_pages: `${wtp}/${n}`, wrong_text_pages_wilson: wilson(wtp, n),
    wt_per_1k: +per1k(set, 'wt').toFixed(2), wt_per_1k_boot: boot(set, (s) => per1k(s, 'wt')), misleads_per_1k: +per1k(set, 'ml').toFixed(2), misleads_per_1k_boot: boot(set, (s) => per1k(s, 'ml')),
    invented_pages: set.filter((r) => r.v.invented.length).length, invented: set.filter((r) => r.v.invented.length).map((r) => ({ page_id: r.page_id, defects: r.v.invented })) };
}
const meets = (s) => s.n > 0 && s.wt_per_1k <= BAR.wt_per_1k && s.accept_rate >= BAR.accept && s.invented_pages === 0;
const cost = (s) => s.misleads_per_1k + 3 * s.wt_per_1k;

const fit = rows.filter((r) => r.half === 'FIT'), test = rows.filter((r) => r.half === 'TEST');
const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))]; };
const grid = [];
for (const S of ['S1', 'S2', 'S3', 'S4']) for (const flag of [0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40]) {
  // threshold t: agree when score < t; t is the (1 − flag) quantile of FIT scores, so ~flag of FIT pages are flagged
  const t = quantile(fit.map((r) => r[S]), 1 - flag);
  const agree = fit.filter((r) => r[S] < t), st = stats(agree);
  grid.push({ S, target_flag: flag, t, flag_rate: +(1 - agree.length / fit.length).toFixed(3), meets: meets(st), cost: +cost(st).toFixed(3), agree: st });
}
const order = { S1: 0, S2: 1, S3: 2, S4: 3 };
const ok = grid.filter((g) => g.meets).sort((a, b) => a.flag_rate - b.flag_rate || a.cost - b.cost || order[a.S] - order[b.S]);
let pick = ok[0], pickRule = 'lowest flag rate meeting the bar on FIT';
if (!pick) { pick = grid.filter((g) => g.target_flag === 0.40).sort((a, b) => a.cost - b.cost || order[a.S] - order[b.S])[0]; pickRule = 'no (S, t) met the bar on FIT: the 40% threshold of the lowest-cost S (§5)'; }
const apply = (set) => { const ag = set.filter((r) => r[pick.S] < pick.t), dis = set.filter((r) => !(r[pick.S] < pick.t));
  return { n: set.length, flag_rate: +(dis.length / set.length).toFixed(3), flagged: `${dis.length}/${set.length}`, flag_wilson: wilson(dis.length, set.length), agreeing: stats(ag), disagreeing: stats(dis), meets_bar: meets(stats(ag)) }; };
const strata = (set) => Object.fromEntries(['pre-1600', '1600+'].map((s) => [s, apply(set.filter((r) => r.stratum === s))]));
const T = apply(test);
const verdict = T.flag_rate <= 0.40 && T.meets_bar ? 'PASS' : 'FAIL';
// Spearman: each score against the page's wrong-text count (all pages), descriptive
const rank = (xs) => { const s = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = Array(xs.length); for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][0] === s[i][0]) j++; for (let k = i; k <= j; k++) r[s[k][1]] = (i + j) / 2; i = j + 1; } return r; };
const spearman = (a, b) => { const ra = rank(a), rb = rank(b), ma = ra.reduce((x, y) => x + y) / ra.length, mb = rb.reduce((x, y) => x + y) / rb.length; let n = 0, da = 0, db = 0; for (let i = 0; i < ra.length; i++) { n += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; } return +(n / Math.sqrt(da * db)).toFixed(3); };
const out = { generated_by: 'scripts/eval/agree-route-1441/fit.mjs', bar: BAR, unjudged, all_pages: stats(rows), pick: { S: pick.S, t: pick.t, target_flag: pick.target_flag, fit_flag_rate: pick.flag_rate, rule: pickRule },
  verdict, test: T, test_by_stratum: strata(test), fit_in_sample: apply(fit), fit_by_stratum: strata(fit),
  spearman_vs_wrong_text: Object.fromEntries(['S1', 'S2', 'S3', 'S4'].map((S) => [S, spearman(rows.map((r) => r[S]), rows.map((r) => r.v.wt))])),
  spearman_vs_accept: Object.fromEntries(['S1', 'S2', 'S3', 'S4'].map((S) => [S, spearman(rows.map((r) => r[S]), rows.map((r) => (r.v.accept ? 0 : 1)))])),
  grid: grid.map(({ agree, ...g }) => ({ ...g, agree_n: agree.n, agree_accept: agree.accept, agree_wt_per_1k: agree.wt_per_1k, agree_invented_pages: agree.invented_pages })) };
fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ verdict, pick: out.pick, test: { flagged: T.flagged, agree: T.agreeing.accept, agree_wt: T.agreeing.wt_per_1k, agree_inv: T.agreeing.invented_pages, dis: T.disagreeing.accept, dis_wt: T.disagreeing.wt_per_1k }, all: { accept: out.all_pages.accept, wt: out.all_pages.wt_per_1k, inv: out.all_pages.invented_pages } }, null, 1));
