// PRIOR ART: scripts/eval/judge-misses-by-kind-623/lib.mjs (#623: `latinDiffs`, `hanDiffs`, `tokenLines`, `sampleDiffs`,
// `estimateEd`, `adjudicationPrompt`, `parseAdjudication`, `classOf`, `TAU`) is imported UNCHANGED: there the two texts
// were a model read and a reference; here they are the candidate (in the read's place) and the judge's own blind read
// (in the reference's place). scripts/eval/judge-ladder-670/lib.mjs (#670: `kn`, `clusterCI`, `pairedClusterDiff`, the
// page-cluster bootstrap) is imported for the statistics. ground-truth-5935/lib.mjs `bodyCer` is called beside `hanDiffs`
// only to keep the raw position of each Han run (hanDiffs rounds it to a share). Nothing in scripts/eval/INDEX.md (lib/
// table: "blind", "align", "difference", "cluster") turns a judge's own transcription into a verdict on a candidate.
/**
 * #765: a judge that reads the page blind, lists the differences by script, and looks again only where they differ.
 * Pure helpers: page text of a model reply, the differences of a candidate against the blind read, the spot of a
 * single-word item, the asked list (sample with the spot forced in), the flag and page rule, the primary reading and
 * the power simulation.
 */
import { createHash } from 'node:crypto';
import { latinDiffs, hanDiffs, tokenLines, sampleDiffs, estimateEd, classOf, isR, TAU, foldHan, bodyText } from '../judge-misses-by-kind-623/lib.mjs';
import { bodyCer } from '../ground-truth-5935/lib.mjs';
import { kn, clusterCI, pairedClusterDiff } from '../judge-ladder-670/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

export const SEED = 765;
export const CAP_ASKED = 15;   // #623's MAX_DIFFS (it held one control slot; B has no controls, so 15 real places)
export const MARGIN = 0.15;
export { TAU, kn };
export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const seedOf = (s) => parseInt(h(`${SEED}:${s}`).slice(0, 8), 16);

/**
 * The page text of a model transcription in the live OCR format: blocks the model writes ABOUT the page (scan quality,
 * language, script, page type, meta, warning, vocab, note, image description) and the apparatus the format keeps out
 * of the body (page number, running header, signature mark) are removed; everything else, margins and glosses
 * included, stays as page text. A reference without tags passes unchanged.
 */
const NON_CONTENT = /<(scan-quality|language|script|page-type|meta|warning|vocab|note|image-desc|figure|detected-images|page-num|header|sig)\b[^>]*>[\s\S]*?<\/\1>/gi;
export const pageText = (t) => String(t || '').replace(NON_CONTENT, '\n');

/**
 * The differences of a candidate against the blind read: #623's alignment with the blind read in the reference's
 * place and the candidate in the read's place, so `read_*` is always the candidate and `ref_*` the blind read.
 * Latin script: latinDiffs with additions listed (candidate text no blind line covers), no window. Han: hanDiffs
 * with the candidate as the read and the blind read as the only leaf; each run also keeps its raw span in the
 * candidate (`q0`, `q1`, in folded characters).
 */
export function diffsOf(script, blindRaw, candRaw) {
  if (script === 'han') {
    const blind = foldHan(bodyText(blindRaw));
    const pbs = [{ text: blind }];
    const r = hanDiffs(candRaw, pbs, 0);
    const Q = foldHan(bodyText(candRaw));
    const s = bodyCer(Q, blind, { expected: blind.length, ops: true });
    s.runs.forEach((run, i) => { r.diffs[i].q0 = run.at; r.diffs[i].q1 = run.at + Math.max(1, [...run.ours].length); });
    return { diffs: r.diffs.map((d, i) => ({ ...d, i, script })), ref_letters: r.ref_letters, q_len: [...Q].length };
  }
  const r = latinDiffs(pageText(blindRaw), pageText(candRaw), script, { additions: true });
  return { diffs: r.diffs.map((d, i) => ({ ...d, i, script })), ref_letters: r.ref_letters };
}

/**
 * Where a single-word item differs from its untouched base, in the candidate's own token (Latin) or folded character
 * (Han) positions: [first, last], or null when the two are equal. Prefix and suffix scan; the item check of #670
 * guarantees one changed token.
 */
export function spotOf(script, baseRaw, candRaw) {
  const seq = (t) => (script === 'han' ? [...foldHan(bodyText(t))] : tokenLines(pageText(t), script).flat().map((x) => x.norm));
  const a = seq(baseRaw), b = seq(candRaw);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return null;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return [i, Math.max(i, b.length - 1 - j)];
}
/** The difference that covers the spot (candidate positions overlap), or null: step 2's "the blind read differs here". */
export function spotDiff(diffs, spot) {
  if (!spot) return null;
  const [s, e] = spot;
  for (const d of diffs) {
    if (d.q0 != null) { if (d.q0 <= e && d.q1 - 1 >= s) return d; continue; }
    const idx = d.read_idx || [];
    if (idx.length && Math.min(...idx) <= e && Math.max(...idx) >= s) return d;
  }
  return null;
}

/**
 * The asked list: #623's sample (the 5 largest always, a seeded draw of the rest up to 15), with the spot's difference
 * moved into the certainty stratum when the draw left it out (it is never sampled out). Labels X / Y seeded per place;
 * `read_is` is the candidate's label. Mutates `diffs` (stratum), returns the asked places in text order.
 */
export function askList(diffs, id, spot = null) {
  const { top, drawn } = sampleDiffs(diffs, id, CAP_ASKED);
  for (const d of diffs) d.stratum = top.has(d.i) ? 'top' : drawn.has(d.i) ? 'drawn' : 'rest';
  if (spot && spot.stratum === 'rest') spot.stratum = 'top';
  const asked = diffs.filter((d) => d.stratum !== 'rest');
  asked.forEach((d, j) => { d.n = j + 1; d.read_is = seedOf(`lab:${id}:${j}`) % 2 ? 'X' : 'Y'; d.X = d.read_is === 'X' ? d.read_raw : d.ref_raw; d.Y = d.read_is === 'X' ? d.ref_raw : d.read_raw; });
  return asked;
}

/** B flags a place when the page does not print the candidate's reading: #623's class is R (R1 to R4). */
export const flagOf = (d, a) => isR(classOf(d, a, d.read_is));
/**
 * The page rule: the flagged letter edits, estimated as #623 does (certainty stratum as is, the drawn rest scaled to
 * the rest's total), over the blind read's letters; reject above TAU (1%).
 */
export function pageRule(diffs, answers, refLetters) {
  const byN = new Map((answers || []).map((a) => [a.n, a]));
  for (const d of diffs) d.flag = d.stratum !== 'rest' && d.n != null && byN.has(d.n) ? flagOf(d, byN.get(d.n)) : false;
  const ed = estimateEd(diffs, (d) => d.flag);
  const r = ed / Math.max(1, refLetters || 0);
  return { flagged_ed: +ed.toFixed(2), rate: +r.toFixed(4), reject: r > TAU, flags: diffs.filter((d) => d.flag).length };
}

/** The preregistered reading of the primary test: B's catch rate minus A's, paired by item. */
export function readingB({ d, ci95 }) {
  if (d == null || !ci95) return 'undecided (no interval)';
  const [lo, hi] = ci95;
  if (d >= MARGIN && lo > 0) return 'catches more';
  if (lo >= -MARGIN && hi <= MARGIN) return 'no gain';
  if (d <= -MARGIN && hi < 0) return 'catches fewer';
  return 'undecided';
}
export const pairedB = (rows, opts = {}) => pairedClusterDiff(rows, { iters: 10000, seed: SEED, ...opts });
export const rate = (rows, f) => ({ ...kn(rows.filter(f).length, rows.length), cluster95: clusterCI(rows.map((r) => ({ page: r.page, x: +!!f(r) })), { iters: 10000, seed: SEED }) });

/**
 * What the test can tell at this n, before any call. A's outcome per item is fixed as observed; B's is drawn per item
 * with probability pB, either independently of A, or nested (B catches every item A caught, and the rest at the rate
 * that gives pB overall). Each simulated set is scored with the preregistered rule (2,000 resamples a set, for speed).
 */
export function simulate(aRows, { pBs, sims = 400, iters = 2000, mode = 'independent' } = {}) {
  const R = makeRng(SEED), out = [];
  const nA = aRows.filter((r) => r.a).length, n = aRows.length;
  for (const pB of pBs) {
    const tally = { 'catches more': 0, 'no gain': 0, 'catches fewer': 0, undecided: 0 };
    const pRest = mode === 'nested' ? Math.max(0, Math.min(1, (pB * n - nA) / Math.max(1, n - nA))) : pB;
    if (mode === 'nested' && pB * n < nA) { out.push({ pB, mode, possible: false }); continue; }
    for (let s = 0; s < sims; s++) {
      const rows = aRows.map((r) => { const b = mode === 'nested' ? (r.a ? 1 : +(R() < pRest)) : +(R() < pB); return { page: r.page, x: b - r.a }; });
      const p = pairedClusterDiff(rows, { iters, seed: SEED + s });
      tally[readingB(p).replace(/ \(.*/, '')]++;
    }
    out.push({ pB, mode, diff: +(pB - nA / n).toFixed(3), ...Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, +(v / sims).toFixed(3)])) });
  }
  return out;
}
