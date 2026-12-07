#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/error-zoo/detector-suite.mjs measured `untracedNumbers` for O7 on the zoo's specimens against
 * the weekly audit's clean pages, the same frame its one fix round read, so it cannot say whether the check holds on
 * pages it never saw. scripts/eval/error-zoo/t9-paragraph-check.mjs is the shape reused here (label freshness, book-id
 * halves, fixed bars) but scores a different check. pair-feature-lift.py needs feats.json, which is not on this box.
 *
 * o7-number-replication.mjs — v3#46: does the "number in the English the source lacks" check hold on an independent
 * frame, the paired-fifths checks? No model, no Mongo, no writes.
 *
 *   node scripts/eval/error-zoo/o7-number-replication.mjs <labels.jsonl> <pages.jsonl> <out.json>
 *
 * FIXED BEFORE THE FIRST RUN (the commit that adds this file precedes the result):
 *   Frame      method paired-fifths-check, exposure served, stale === false, and the stored OCR and English still carry
 *              the timestamps the reader saw. Pages that also have a weekly-audit label are dropped: the check's one fix
 *              round read that frame.
 *   Positive   a serious O7 finding on the page.
 *   Clean      no serious finding of any class in any label of the page (the primary comparison, as in the suite).
 *   Other      a serious finding of another class and no serious O7 (secondary: does it find O7, or just damaged pages?).
 *   Check      untracedNumbers(ocr, en).score >= 1, the suite's threshold. Secondary: score + inNotes >= 1.
 *   Bars       predictor feature: AUC >= 0.65 and its 95% book-bootstrap lower bound above 0.50, against Clean AND within
 *              language. Guard: precision >= 0.5 at the O7 random rate of 3.2 per 100.
 *   Replicates recall inside [0.31, 0.43] and false flags inside [0.08, 0.14], the 2026-11-12 held-out intervals.
 *   Also       by the stage of the finding (OCR, translation), each half of the books by id parity, and the labels judged
 *              on or after 2026-11-13, which no earlier run of the suite can have seen.
 */
import fs from 'node:fs';
import { langKey, untracedNumbers } from '../../lib/ocr-english-checks.mjs';

const [LABELS, PAGES, OUT] = process.argv.slice(2);
if (!LABELS || !PAGES || !OUT) { console.error('usage: o7-number-replication.mjs <labels.jsonl> <pages.jsonl> <out.json>'); process.exit(2); }

const O7_RANDOM_RATE = 0.032, DRAWS = 1000, AFTER_SUITE = '2026-11-13';
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const iso = (d) => (d ? new Date(d).toISOString() : null);
const serious = (r) => (r.errors || []).filter((e) => e.severity === 'serious');
const isWeekly = (r) => /^convergent-audit-weekly/.test(r.method || '');

const labels = readJsonl(LABELS).filter((r) => r.page_id);
const live = new Map(readJsonl(PAGES).map((p) => [p.page_id, p]));
const weekly = new Set(labels.filter(isWeekly).map((r) => r.page_id));
const anySerious = new Set(labels.filter((r) => serious(r).length).map((r) => r.page_id));
const anyO7 = new Set(labels.filter((r) => serious(r).some((e) => e.class === 'O7')).map((r) => r.page_id));

const funnel = { paired_fifths_labels: 0, not_served: 0, stale: 0, no_stored_text: 0, text_changed: 0, also_weekly: 0, kept: 0 };
const rows = [];
for (const r of labels) {
  if (r.method !== 'paired-fifths-check') continue;
  funnel.paired_fifths_labels++;
  if (r.exposure !== 'served') { funnel.not_served++; continue; }
  if (r.stale !== false) { funnel.stale++; continue; }
  const p = live.get(r.page_id);
  if (!p?.ocr_text || !p?.translation) { funnel.no_stored_text++; continue; }
  if (iso(p.ocr_updated_at) !== iso(r.ocr_updated_at_check) || iso(p.tr_updated_at) !== iso(r.tr_updated_at_check)) { funnel.text_changed++; continue; }
  if (weekly.has(r.page_id)) { funnel.also_weekly++; continue; }
  funnel.kept++;
  const u = untracedNumbers(p.ocr_text, p.translation);
  const o7 = serious(r).filter((e) => e.class === 'O7');
  rows.push({
    page: r.page_id, book: r.book_id, lang: langKey(p.language) || String(p.language || '?'),
    half: parseInt(String(r.book_id).slice(-2), 16) % 2 ? 'B' : 'A', late: String(r.judged_at) >= AFTER_SUITE,
    group: o7.length ? 'pos' : anyO7.has(r.page_id) ? 'skip' : anySerious.has(r.page_id) ? 'other' : 'clean',
    stages: [...new Set(o7.map((e) => e.stage))].sort().join('+'), body: u.score, any: u.score + u.inNotes,
  });
}

/** Rank AUC with ties; O(n log n), so a bootstrap stays light on a shared box. */
function auc(pos, neg) {
  if (!pos.length || !neg.length) return null;
  const all = [...pos.map((v) => [v, 1]), ...neg.map((v) => [v, 0])].sort((a, b) => a[0] - b[0]);
  let rank = 0, sum = 0;
  for (let i = 0; i < all.length;) {
    let j = i; while (j < all.length && all[j][0] === all[i][0]) j++;
    const mid = rank + (j - i + 1) / 2;
    for (let k = i; k < j; k++) if (all[k][1]) sum += mid;
    rank += j - i; i = j;
  }
  return (sum - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
}
/** Pairs compared only inside one language, weighted by that language's pairs. */
function withinLanguageAuc(pos, neg, key) {
  let w = 0, s = 0;
  for (const l of new Set(pos.map((x) => x.lang))) {
    const p = pos.filter((x) => x.lang === l).map((x) => x[key]), n = neg.filter((x) => x.lang === l).map((x) => x[key]);
    if (!p.length || !n.length) continue;
    s += auc(p, n) * p.length * n.length; w += p.length * n.length;
  }
  return w ? s / w : null;
}
function wilson(k, n) {
  if (!n) return [null, null];
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - w) / d, (c + w) / d].map((x) => +x.toFixed(3));
}
let seed = 8632; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
function bootstrap(pos, neg, key) {
  const byBook = new Map();
  for (const x of [...pos.map((v) => [v, 1]), ...neg.map((v) => [v, 0])]) (byBook.get(x[0].book) || byBook.set(x[0].book, []).get(x[0].book)).push(x);
  const books = [...byBook.values()], plain = [], within = [];
  for (let i = 0; i < DRAWS; i++) {
    const p = [], n = [];
    for (let b = 0; b < books.length; b++) for (const [x, y] of books[Math.floor(rnd() * books.length)]) (y ? p : n).push(x);
    const a = auc(p.map((x) => x[key]), n.map((x) => x[key])), w = withinLanguageAuc(p, n, key);
    if (a != null) plain.push(a); if (w != null) within.push(w);
  }
  const q = (a, f) => +[...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))].toFixed(3);
  return { auc_ci: [q(plain, 0.025), q(plain, 0.975)], within_language_auc_ci: [q(within, 0.025), q(within, 0.975)] };
}
function measure(pos, neg, key, boot = false) {
  const kp = pos.filter((x) => x[key] >= 1).length, kn = neg.filter((x) => x[key] >= 1).length;
  const rec = pos.length ? kp / pos.length : 0, ff = neg.length ? kn / neg.length : 0;
  const prec = rec * O7_RANDOM_RATE / ((rec * O7_RANDOM_RATE + ff * (1 - O7_RANDOM_RATE)) || 1);
  const a = auc(pos.map((x) => x[key]), neg.map((x) => x[key])), w = withinLanguageAuc(pos, neg, key);
  return {
    pos: pos.length, neg: neg.length, books: new Set([...pos, ...neg].map((x) => x.book)).size,
    recall: +rec.toFixed(3), recall_ci: wilson(kp, pos.length), false_flag: +ff.toFixed(3), false_flag_ci: wilson(kn, neg.length),
    precision_at_o7_rate: +prec.toFixed(3), auc: a == null ? null : +a.toFixed(3), within_language_auc: w == null ? null : +w.toFixed(3),
    ...(boot ? bootstrap(pos, neg, key) : {}),
  };
}

const of = (g, f = () => true) => rows.filter((x) => x.group === g && f(x));
const report = {
  generated_at: new Date().toISOString(), funnel,
  groups: { pos: of('pos').length, clean: of('clean').length, other: of('other').length, skipped_o7_in_another_label: of('skip').length },
  primary_body_vs_clean: measure(of('pos'), of('clean'), 'body', true),
  body_vs_other_serious: measure(of('pos'), of('other'), 'body', true),
  notes_included_vs_clean: measure(of('pos'), of('clean'), 'any', true),
  by_stage_vs_clean: Object.fromEntries(['ocr', 'translation', 'ocr+translation'].map((s) => [s, measure(of('pos', (x) => x.stages === s), of('clean'), 'body')])),
  halves_vs_clean: Object.fromEntries(['A', 'B'].map((h) => [h, measure(of('pos', (x) => x.half === h), of('clean', (x) => x.half === h), 'body')])),
  judged_after_suite_vs_clean: measure(of('pos', (x) => x.late), of('clean', (x) => x.late), 'body'),
  by_language_vs_clean: Object.fromEntries([...new Set(of('pos').map((x) => x.lang))].map((l) => [l, measure(of('pos', (x) => x.lang === l), of('clean', (x) => x.lang === l), 'body')]).filter(([, m]) => m.pos >= 15 && m.neg >= 15)),
};
const m = report.primary_body_vs_clean;
report.bars = {
  predictor_feature: m.auc >= 0.65 && m.auc_ci[0] > 0.5 && m.within_language_auc >= 0.65 && m.within_language_auc_ci[0] > 0.5,
  guard: m.precision_at_o7_rate >= 0.5,
  replicates_recall: m.recall >= 0.31 && m.recall <= 0.43,
  replicates_false_flags: m.false_flag >= 0.08 && m.false_flag <= 0.14,
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
