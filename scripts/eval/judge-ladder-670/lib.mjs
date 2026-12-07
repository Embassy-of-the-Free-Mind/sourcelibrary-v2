// PRIOR ART: scripts/eval/judge-misses-by-kind-623/lib.mjs (#623: the differences, `classOf`, the blind X/Y labels; imported,
// the confirmed misreads are ITS adjudicated differences, nothing is re-adjudicated) and scripts/eval/judge-nearglyph-624/
// (#624: FAR and NEAR plants, `nearWord`, `agreedSites`, the clean-accepted frame; imported for the typed print pages).
// scripts/eval/judge-planted-sites-578/lib.mjs `tokens`, `fold`, `putWord`, `swapWord`: imported unchanged. No helper in
// scripts/eval/INDEX.md (lib/ table: "plant", "transplant", "put back", "cluster bootstrap") puts a CONFIRMED misread back
// into a reference: 624's TRANSPLANT took the read's word wherever it differed (7 items, the human transcription unchecked),
// which is what this replaces with two-adjudicator confirmation. lib/paired-stats.mjs `makeRng`, lib/agreement-stats.mjs
// `wilson`: imported. The page-cluster bootstrap below is new: lib/paired-stats.mjs bootstrapCI resamples items, not pages.
/**
 * #670 helpers: which of #623's differences are confirmed misreads (both adjudicators: the page prints the reference's
 * word, the read wrote another, one word against one word), where that word sits in the raw reference text, the seeded
 * pick of up to 3 a page, and the statistics.
 */
import { createHash } from 'node:crypto';
import { classOf } from '../judge-misses-by-kind-623/lib.mjs';
import { tokens, fold } from '../judge-planted-sites-578/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { wilson } from '../lib/agreement-stats.mjs';

export const SEED = 670;
export const PER_PAGE = 3;
export const MIN_GAP = 6;   // words (characters for Chinese) between two sites of a page
export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const seedOf = (s) => parseInt(h(`${SEED}:${s}`).slice(0, 8), 16);
const WORD = /[\p{L}\p{M}]+/gu;
const ss = (w) => String(w).replace(/ß/g, 'ss').replace(/ẞ/g, 'SS');

/**
 * Is an asked difference of #623 a confirmed misread? Both adjudicators class it R1 or R2 AND both answer that the page
 * prints the REFERENCE's reading (not "other"); one word against one word (one character against one for Chinese).
 * Returns { cls (Opus's class), cls_flash } or { reject: reason }.
 */
export function confirmed(d, aOpus, aFlash, script) {
  if (d.control) return { reject: 'control' };
  if (!aOpus || !aFlash) return { reject: 'unanswered' };
  const co = classOf({ ...d, script }, aOpus, d.read_is), cf = classOf({ ...d, script }, aFlash, d.read_is);
  if (!['R1', 'R2'].includes(co) || !['R1', 'R2'].includes(cf)) return { reject: 'not_both_R1R2' };
  const refLab = d.read_is === 'X' ? 'Y' : 'X';
  if (aOpus.prints !== refLab || aFlash.prints !== refLab) return { reject: 'other' };
  if (!d.ref_norm || !d.read_norm || d.ref_norm.includes(' ') || d.read_norm.includes(' ')) return { reject: 'not_one_word' };
  if (script === 'han' && ([...d.ref_norm].length !== 1 || [...d.read_norm].length !== 1)) return { reject: 'not_one_char' };
  if (script !== 'han' && ((d.ref_raw.match(WORD) || []).length !== 1 || (d.read_raw.match(WORD) || []).length !== 1)) return { reject: 'not_one_word' };
  return { cls: co, cls_flash: cf };
}

/**
 * Where the reference word of a Latin-script difference sits in the raw reference text: { ti, line, offset, before,
 * after } in 578's `tokens` of the text, or { fail }. The word is found by its raw letters (ß as ss, as #623 folded it);
 * several hits are told apart by the up-to-3 words each side that #623 recorded; a tie is a failure, never a guess.
 */
export function locateLatin(text, d) {
  const want = ss(d.ref_raw.match(WORD)[0]), put = d.read_raw.match(WORD)[0];
  const T = tokens(text);
  const hits = T.map((t, i) => [t, i]).filter(([t]) => ss(t.w) === want);
  if (!hits.length) return { fail: 'not_found' };
  const ctxB = (d.before.match(WORD) || []).slice(-3).map(fold), ctxA = (d.after.match(WORD) || []).slice(0, 3).map(fold);
  const score = (i) => ctxB.filter((w, k) => T[i - ctxB.length + k]?.f === w).length + ctxA.filter((w, k) => T[i + 1 + k]?.f === w).length;
  const sc = hits.map(([t, i]) => ({ t, i, s: score(i) })).sort((a, b) => b.s - a.s);
  if (sc.length > 1 && (sc[0].s === sc[1].s || sc[0].s === 0)) return { fail: 'ambiguous' };
  const { t, i } = sc[0];
  return { ti: i, line: t.line, offset: t.offset, before: t.w, after: put };
}

/**
 * Chinese: the reference character in Kanripo leaf k, found by its 6 characters of context each side (bodyCer's runs
 * carry them, reference side) inside leaves k-1..k+1; it must fall on leaf k. { pos, before, after } or { fail }.
 */
export function locateHan(pbs, k, d) {
  const lk0 = k > 0 ? pbs[k - 1].text.length : 0;   // .length in UTF-16 units: Kanripo leaves are BMP Han (checked below)
  const W = pbs.slice(Math.max(0, k - 1), k + 2).map((x) => x.text).join('');
  const probe = d.before + d.ref_norm + d.after;
  const at = []; for (let i = W.indexOf(probe); i >= 0; i = W.indexOf(probe, i + 1)) at.push(i + d.before.length);
  if (at.length !== 1) return { fail: at.length ? 'ambiguous' : 'not_found' };
  const pos = at[0] - lk0;
  if (pos < 0 || pos >= pbs[k].text.length) return { fail: 'neighbour_leaf' };
  if (pbs[k].text[pos] !== d.ref_norm) return { fail: 'surrogate' };
  return { pos, before: d.ref_norm, after: d.read_norm };
}
export const putHan = (leaf, { pos, before, after }) => {
  if (leaf[pos] !== before) throw new Error(`putHan: "${before}" not at ${pos}`);
  return leaf.slice(0, pos) + after + leaf.slice(pos + 1);
};

/**
 * Up to PER_PAGE sites a page, MIN_GAP apart, in seeded order with R1 before R2 (the brief: prefer the real word).
 * cands: [{ i (623 difference index), cls, at (site index: token or character) }].
 */
export function pickSites(cands, key) {
  const R = makeRng(seedOf(`pick:${key}`));
  const order = cands.map((c) => ({ c, u: R() })).sort((a, b) => (a.c.cls === b.c.cls ? a.u - b.u : a.c.cls === 'R1' ? -1 : 1)).map((x) => x.c);
  const took = [];
  for (const c of order) { if (took.length >= PER_PAGE) break; if (took.every((t) => Math.abs(t.at - c.at) >= MIN_GAP)) took.push(c); }
  return took;
}

// ── statistics ──
export const kn = (k, n) => ({ k, n, rate: n ? +(k / n).toFixed(3) : null, ci95: n ? wilson(k, n).map((x) => +x.toFixed(3)) : null });
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.floor(p * xs.length)))];

/**
 * Page-cluster bootstrap 95% interval of a rate over items grouped by page (a page carries up to 3 items).
 * rows: [{ page, x (0/1) }]. Returns [lo, hi] or null.
 */
export function clusterCI(rows, { iters = 10000, seed = SEED } = {}) {
  const by = groupBy(rows); const P = [...by.values()]; if (P.length < 2) return null;
  const R = makeRng(seed), out = [];
  for (let b = 0; b < iters; b++) { let k = 0, n = 0; for (let j = 0; j < P.length; j++) { const g = P[Math.floor(R() * P.length)]; for (const r of g) { k += r.x; n++; } } out.push(k / n); }
  out.sort((a, b) => a - b);
  return [+q(out, 0.025).toFixed(3), +q(out, 0.975).toFixed(3)];
}
/**
 * The difference of two rates, T (items clustered by page) minus N (another study's items, independent): T resampled by
 * page, N resampled by its own unit, 10,000 times. Returns { d, ci95 }.
 */
export function diffVsIndependent(tRows, nRows, { iters = 10000, seed = SEED } = {}) {
  const P = [...groupBy(tRows).values()], N = nRows.map((r) => r.x);
  if (!P.length || !N.length) return { d: null, ci95: null };
  const t0 = tRows.reduce((s, r) => s + r.x, 0) / tRows.length, n0 = N.reduce((s, x) => s + x, 0) / N.length;
  const R = makeRng(seed), out = [];
  for (let b = 0; b < iters; b++) {
    let k = 0, n = 0; for (let j = 0; j < P.length; j++) { const g = P[Math.floor(R() * P.length)]; for (const r of g) { k += r.x; n++; } }
    let m = 0; for (let j = 0; j < N.length; j++) m += N[Math.floor(R() * N.length)];
    out.push(k / n - m / N.length);
  }
  out.sort((a, b) => a - b);
  return { d: +(t0 - n0).toFixed(3), ci95: [+q(out, 0.025).toFixed(3), +q(out, 0.975).toFixed(3)] };
}
/** A paired difference by item, clustered by page: rows [{ page, x: a - b }]. */
export function pairedClusterDiff(rows, opts) {
  if (!rows.length) return { n: 0, d: null, ci95: null };
  const d = rows.reduce((s, r) => s + r.x, 0) / rows.length;
  return { n: rows.length, pages: groupBy(rows).size, d: +d.toFixed(3), ci95: clusterCI(rows, opts) };
}
function groupBy(rows) { const m = new Map(); for (const r of rows) { if (!m.has(r.page)) m.set(r.page, []); m.get(r.page).push(r); } return m; }

/**
 * The preregistered reading of the primary test (see the record; the brief's rule tightened before any judge call,
 * because #624 measured F = N, 62/62 and 61/61, so "near F" and "near N" are one condition).
 */
export function primaryReading({ T, tMinusN }) {
  if (T.rate == null || !tMinusN.ci95) return 'undecided (no interval)';
  const [lo, hi] = tMinusN.ci95;
  if (lo >= -0.15 && hi <= 0.15) return T.rate >= 0.90 ? 'caught like a far plant' : 'caught like a look-alike plant';
  if (tMinusN.d <= -0.15 && hi < 0) return 'caught less than a look-alike plant';
  return 'undecided';
}
