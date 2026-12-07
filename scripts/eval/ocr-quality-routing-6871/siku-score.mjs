#!/usr/bin/env node
// PRIOR ART: scripts/eval/paddle-self-agree-6871/score.mjs (dL against Kanripo CER) and print2-prep.mjs on branch
// eval/paddle-self-agree-print2-6871 (the bag measure, copied below so rule B is the same number). This scores the
// same two signals against Opus verdicts, by the rules in PREREG-siku.md. Files only.
/** node siku-score.mjs <DIR with pages.json, P/out, L/out> <results-dir> */
import fs from 'node:fs';
import path from 'node:path';
import { bodyText, foldHan } from '../ground-truth-5935/lib.mjs';
import { cer } from '../zh-skqs-5568-kanripo.mjs';
import { convertPaddle } from '../../lib/paddle-zh-lane.mjs';

const [, , DIR, OUT] = process.argv;
const T_D = 0.05, T_BAG = 0.08, BAR = 0.90;
const DITTO = /[｜|│┃]/g;
const han = (t) => foldHan(bodyText(t).replace(DITTO, '丨'));
const dis = (a, b) => (a == null || b == null ? null : (cer(a, b) + cer(b, a)) / 2);
const bagOf = (s) => { const m = new Map(); for (const c of s) m.set(c, (m.get(c) || 0) + 1); return m; };
const dBag = (a, b) => { if (a == null || b == null) return null; const A = bagOf(a), B = bagOf(b); let x = 0; for (const [k, v] of A) x += Math.abs(v - (B.get(k) || 0)); for (const [k, v] of B) if (!A.has(k)) x += v; return x / Math.max(1, [...a].length + [...b].length); };
const arm = (a, x) => { const f = path.join(DIR, a, 'out', x.bid, `${x.uid}.txt`); return fs.existsSync(f) ? han(convertPaddle(fs.readFileSync(f, 'utf8')).body) : null; };
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return { k, n, rate: r3(p), ci: [r3((c - h) / d), r3((c + h) / d)] }; };
const auroc = (s, y) => { const pos = s.filter((_, i) => y[i]), neg = s.filter((_, i) => !y[i]); if (!pos.length || !neg.length) return null; let w = 0; for (const p of pos) for (const q of neg) w += p > q ? 1 : p === q ? 0.5 : 0; return r3(w / (pos.length * neg.length)); };
const median = (v) => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

const rows = JSON.parse(fs.readFileSync(path.join(DIR, 'pages.json'), 'utf8')).map((x) => {
  const P = arm('P', x), L = arm('L', x), S = han(x.stored);
  const dSP = dis(S, P), dSL = dis(S, L);
  return { uid: x.uid, pid: x.pid, bid: x.bid, dice: x.dice, stratum: x.stratum, stored_layout: x.stored_layout, bad: !x.accept, wrong_text: x.wrong_text, classes: x.classes,
    han: [...S].length, dL: r3(dis(P, L)), bag: r3(dBag(P, L)), d_stored_P: r3(dSP), d_stored_L: r3(dSL), d_stored_near: dSP == null || dSL == null ? null : r3(Math.min(dSP, dSL)) };
});
const ok = rows.filter((r) => r.dL != null);
const medNear = median(ok.map((r) => r.d_stored_near));
const valid = medNear <= 0.02 ? ok : ok.filter((r) => r.d_stored_near <= 0.05);

// book bootstrap of a rate difference or a rate
let seed = 6871; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
function bootRate(set, pred) {
  const by = new Map(); for (const r of set) (by.get(r.bid) || by.set(r.bid, []).get(r.bid)).push(r);
  const books = [...by.values()]; const v = [];
  for (let i = 0; i < 2000; i++) { let k = 0, n = 0; for (let j = 0; j < books.length; j++) for (const r of books[Math.floor(rnd() * books.length)]) { n++; if (pred(r)) k++; } if (n) v.push(k / n); }
  v.sort((a, b) => a - b); return [r3(v[Math.floor(v.length * 0.025)]), r3(v[Math.floor(v.length * 0.975)])];
}
const side = (set) => ({ ...wilson(set.filter((r) => r.bad).length, set.length), book_boot_ci: set.length ? bootRate(set, (r) => r.bad) : null, wrong_text: set.filter((r) => r.wrong_text).length });
function both(set, flag) {
  const f = set.filter(flag), u = set.filter((r) => !flag(r));
  return { n: set.length, flag_rate: r3(f.length / Math.max(1, set.length)), bad_among_flagged: side(f), bad_among_unflagged: side(u), share_of_bad_caught: [f.filter((r) => r.bad).length, set.filter((r) => r.bad).length] };
}
const low = valid.filter((r) => r.dice < BAR), high = valid.filter((r) => r.dice >= BAR);
const cleared = low.filter((r) => r.dL < T_D);
const q1 = { queue_pages: low.length, cleared: cleared.length, cleared_share: r3(cleared.length / Math.max(1, low.length)), cleared_bad: side(cleared), kept_bad: side(low.filter((r) => r.dL >= T_D)) };
q1.pass = q1.cleared_share >= 0.40 && q1.cleared_bad.rate <= 0.25;
const rankOf = (v) => { const o = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = Array(v.length); o.forEach(([, i], k) => { r[i] = k; }); return r; };
const rd = rankOf(valid.map((r) => -r.dice)), rl = rankOf(valid.map((r) => r.dL));
const cls = (set) => { const m = {}; for (const r of set) if (r.bad) for (const c of new Set(r.classes)) m[c] = (m[c] || 0) + 1; return m; };
const res = {
  prereg: 'scripts/eval/ocr-quality-routing-6871/PREREG-siku.md', pages: rows.length, scored: ok.length, books: new Set(ok.map((r) => r.bid)).size,
  validity: { median_d_stored_nearer_arm: medNear, pages_used: valid.length, rule: medNear <= 0.02 ? 'median <= 0.02: all scored pages used' : 'median > 0.02: only pages with d <= 0.05 used' },
  q1_queue_dice_lt_090: q1,
  q1_bag_rule_reported: { cleared: low.filter((r) => r.bag < T_BAG).length, cleared_bad: side(low.filter((r) => r.bag < T_BAG)), kept_bad: side(low.filter((r) => r.bag >= T_BAG)) },
  q2_misses_dice_ge_090: both(high, (r) => r.dL >= T_D),
  all_pages: { dL_ge_005: both(valid, (r) => r.dL >= T_D), bag_ge_008: both(valid, (r) => r.bag >= T_BAG), dice_lt_090: both(valid, (r) => r.dice < BAR), either: both(valid, (r) => r.dice < BAR || r.dL >= T_D), both_flags: both(valid, (r) => r.dice < BAR && r.dL >= T_D) },
  auroc: { dL: auroc(valid.map((r) => r.dL), valid.map((r) => r.bad)), bag: auroc(valid.map((r) => r.bag), valid.map((r) => r.bad)), low_dice: auroc(valid.map((r) => -r.dice), valid.map((r) => r.bad)), rank_sum: auroc(valid.map((_, i) => rd[i] + rl[i]), valid.map((r) => r.bad)),
    dL_inside_queue: auroc(low.map((r) => r.dL), low.map((r) => r.bad)), dL_wrong_text: auroc(valid.map((r) => r.dL), valid.map((r) => r.wrong_text)) },
  dL_bands_bad: [[0, 0.01], [0.01, 0.02], [0.02, 0.05], [0.05, 0.1], [0.1, 0.2], [0.2, 9]].map(([a, b]) => { const s = valid.filter((r) => r.dL >= a && r.dL < b); return { dL: [a, b], ...wilson(s.filter((r) => r.bad).length, s.length) }; }),
  defect_classes: { cleared_bad: cls(cleared), kept_bad: cls(low.filter((r) => r.dL >= T_D)) },
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'siku-flip-vs-opus.json'), JSON.stringify(res, null, 1));
fs.writeFileSync(path.join(OUT, 'siku-flip-rows.json'), '[\n' + rows.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
console.log(JSON.stringify(res, null, 1));
