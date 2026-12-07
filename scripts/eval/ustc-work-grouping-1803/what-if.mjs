#!/usr/bin/env node
/**
 * What-if on the #1803 judged pairs: would a rule that only SPLITS fix phase 11's wrong merges, and at
 * what cost in new missed merges? No new judging: each rule is applied to the merged-arm pairs, whose
 * judge verdicts are already known.
 *
 * PRIOR ART: none — scripts/eval/ustc-work-grouping-1803/score-pairs.mjs scores the build as is; the
 * phase-11 variants of #1659 (v/base, v/epi, v/names) were compared by gold-work counts and SL links,
 * never against judged pairs.
 *
 * Pairwise approximation: a rule that splits a pair here is assumed to split it in a rebuilt graph.
 * In the leader pass a split edition can still join the same leader through another route, so this
 * is the rule's effect on these pairs, not a rebuilt graph's rate.
 *
 * Rules (applied to a pair, either edition qualifying):
 *   eph_never      — USTC class is an ephemera class: never merged by title.
 *   eph_fulltitle  — ephemera class: merged only if two-sided IDF cover over the FULL title ≥ 0.8.
 *   ordinal        — the two titles carry different ordinals / numbers (prima vs tertia, XVII vs XXIII).
 *   anon_off       — no author: never merged (the identical-first-6-words key is dropped).
 *
 * Usage: node scripts/eval/ustc-work-grouping-1803/what-if.mjs --dir <dir> --editions <ustc-latin-editions.jsonl>
 *   (<dir> holds scored.jsonl from score-pairs.mjs and classes.json {sample: {sn: classification_1}})
 */
import fs from 'fs';
import path from 'path';
import { distinctiveTokens, normTitle } from '../../translation-layer/lib.mjs';
import { wilson } from '../lib/agreement-stats.mjs';

const argOf = (f, d) => { const i = process.argv.indexOf(f); return i === -1 ? d : process.argv[i + 1]; };
const DIR = argOf('--dir'), EDS = argOf('--editions');
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const orth = (x) => (x || '').replace(/[vV]/g, 'u').replace(/[jJ]/g, 'i');
const EPHEMERA = new Set(['University Publications', 'Funeral Orations', 'Wedding Pamphlets', 'Ordinances and Edicts', 'Commemorative Events', 'News Books']);

const rows = readJsonl(path.join(DIR, 'scored.jsonl'));
const cls = JSON.parse(fs.readFileSync(path.join(DIR, 'classes.json'), 'utf8')).sample;
const ed = new Map(); const df = new Map();
for (const e of readJsonl(EDS)) {
  if (!e.sn || ed.has(e.sn)) continue;
  ed.set(e.sn, e);
  for (const t of new Set(distinctiveTokens(orth(e.title)))) df.set(t, (df.get(t) || 0) + 1);
}
const U = ed.size, idf = (t) => Math.log((U + 1) / ((df.get(t) || 0) + 1));
const fullCover = (a, b) => {
  const A = new Set(distinctiveTokens(orth(a))), B = new Set(distinctiveTokens(orth(b)));
  const w = (S) => [...S].reduce((s, t) => s + idf(t), 0);
  const sh = [...A].filter((t) => B.has(t)).reduce((s, t) => s + idf(t), 0);
  return sh / Math.max(w(A), w(B), 1e-9);
};
const ORD = /\b(prima|primus|primum|secunda|secundus|altera|tertia|tertius|quarta|quartus|quinta|sexta|septima|octava|nona|decima|undecima|duodecima|vicesima|trigesima|centesima|[ivxlc]{2,}|\d+)\b/g;
const ords = (t) => new Set((normTitle(orth(t)).match(ORD) || []).filter((x) => !/^1[4-7]\d\d$/.test(x)));
const ordinalClash = (a, b) => { const A = ords(a), B = ords(b); return A.size > 0 && B.size > 0 && ![...A].some((x) => B.has(x)); };

const rules = {
  eph_never: (r, ea, eb) => EPHEMERA.has(cls[r.a]) || EPHEMERA.has(cls[r.b]),
  eph_fulltitle: (r, ea, eb) => (EPHEMERA.has(cls[r.a]) || EPHEMERA.has(cls[r.b])) && fullCover(ea.title, eb.title) < 0.8,
  ordinal: (r, ea, eb) => ordinalClash(ea.title, eb.title),
  anon_off: (r, ea) => !(ea.author_1 || '').trim(),
};
rules.eph_fulltitle_or_ordinal = (r, ea, eb) => rules.eph_fulltitle(r, ea, eb) || rules.ordinal(r, ea, eb);

const merged = rows.filter((r) => r.arm === 'merged' && r.same_strict !== null);
const pct = (x) => `${(100 * x).toFixed(1)}%`;
const ci = (k, n) => { const [lo, hi] = wilson(k, n); return `${k}/${n} = ${pct(k / n)} [${pct(lo)}–${pct(hi)}]`; };
const out = { base: ci(merged.filter((r) => !r.same_strict).length, merged.length), class_of_errors: {}, rules: {} };
for (const r of merged) { const c = cls[r.a] || 'null'; out.class_of_errors[c] ??= { pairs: 0, wrong: 0 }; out.class_of_errors[c].pairs++; if (!r.same_strict) out.class_of_errors[c].wrong++; }
for (const [name, f] of Object.entries(rules)) {
  const split = merged.filter((r) => f(r, ed.get(r.a), ed.get(r.b)));
  const kept = merged.filter((r) => !split.includes(r));
  out.rules[name] = {
    pairs_split: split.length,
    wrong_merges_fixed: split.filter((r) => !r.same_strict).length,
    right_merges_broken: split.filter((r) => r.same_strict).length,
    broken_ids: split.filter((r) => r.same_strict).map((r) => r.id),
    wrong_merge_rate_after: ci(kept.filter((r) => !r.same_strict).length, kept.length), // of the pairs still merged
  };
}
fs.writeFileSync(path.join(DIR, 'what-if.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
