// PRIOR ART: scripts/eval/judge-calibration-7263/lib.mjs (#7880: `cerLines`, the order-free CER that made the CHURRO
// truth; its line-by-line fitting is repeated here at WORD level so each charged edit becomes a listed difference, and
// `cerLines` itself is imported to check that the differences add up to it). scripts/eval/judge-cal-7866bar-7263/lib.mjs
// (`truthLatin`, `truthHan`: the typed-reference truth; the same body text, window and Kanripo fit are used, and the Han
// differences are ground-truth-5935 `bodyCer`'s own edit runs, imported unchanged). scripts/eval/ocr-error-classes.py
// (#5488) sorts word differences into classes by heuristic, without the image: it cannot tell a reference fault from a
// misread (bar TCP gap marks), which is the whole question here, so its classes are not reused. lib/metrics.mjs
// (`normalizeForScript` v4, `levenshtein`, `stripWrappers`), lib/agreement-stats.mjs (`wilson`), lib/paired-stats.mjs
// (`makeRng`): imported. Searched scripts/eval/INDEX.md (lib table) for "difference", "align", "word pair", "classes".
/**
 * Judge misses by kind (#623). Shared pieces: the differences between a read and its reference, the seeded sample of
 * them, the planted controls, the adjudication prompt and its parse, the class rule, the "was it seen" match.
 */
import { createHash } from 'node:crypto';
import { normalizeForScript, levenshtein, stripWrappers } from '../lib/metrics.mjs';
import { cerLines } from '../judge-calibration-7263/lib.mjs';
import { bodyText, foldHan, bodyCer } from '../ground-truth-5935/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

export const SEED = 623;
export const MAX_DIFFS = 15;      // per page, the planted control included
export const TOP_BY_SIZE = 5;     // the largest differences are always adjudicated (a dropped line must not be sampled out)
export const TAU = 0.01;
export const N_CONTROLS = 20;

export const h = (s) => createHash('sha256').update(String(s)).digest('hex');
export const seedOf = (s) => parseInt(h(`${SEED}:${s}`).slice(0, 8), 16);

// ── Latin-script tokens (Latin, German, French, English, Italian, Greek) ──
const preFold = (t) => String(t || '').replace(/ß/g, 'ss').replace(/ẞ/g, 'SS');
// metrics.mjs cleanMarkup, restated (it is not exported): description blocks out, centring markers out, tags out.
const DESCRIPTION_BLOCKS = /<(image-desc|figure|detected-images)\b[^>]*>[\s\S]*?<\/\1>/gi;
const cleanMarkup = (s) => stripWrappers(s || '').replace(DESCRIPTION_BLOCKS, ' ').replace(/->|<-/g, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/gi, '&').replace(/&[a-z]{2,8};|&#\d+;/gi, ' ');
/**
 * A text as lines of tokens: { raw, norm } per token, where norm is normalizeForScript of the raw token (the CER's own
 * fold), so the differences are exactly the edits the CER charged and the raw form can still be shown.
 */
export function tokenLines(text, script) {
  const t = cleanMarkup(preFold(text)).replace(/(\p{L})[-¬]\s*\n\s*/gu, '$1');
  const lines = [];
  for (const line of t.split('\n')) {
    const toks = [];
    for (const raw of line.split(/\s+/).filter(Boolean)) {
      const n = normalizeForScript(raw, script);
      if (!n) continue;
      for (const part of n.split(' ')) toks.push({ raw, norm: part });
    }
    if (toks.length) lines.push(toks);
  }
  return lines;
}
const letters = (toks) => toks.reduce((a, t) => a + t.norm.length, 0);

/**
 * One reference line placed in the read exactly as cerLines places it (character fitting alignment, spaces out, free
 * start and end in the read), then aligned word by word inside that window (global alignment; a substitution costs
 * the letter edit share, so a misread word pairs with its reading rather than becoming a drop and an add).
 * Returns steps: ['sub', refIdx, readIdx] | ['del', refIdx, null] | ['ins', null, readIdx].
 */
function fitLine(L, C, Cc, charTok) {
  const R = [...L.map((t) => t.norm).join('')];
  const n = Cc.length;
  let prev = new Int32Array(n + 1), cur = new Int32Array(n + 1), ps = new Int32Array(n + 1), cs = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) ps[j] = j;
  for (let i = 1; i <= R.length; i++) {
    cur[0] = i; cs[0] = 0;
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (R[i - 1] === Cc[j - 1] ? 0 : 1), del = prev[j] + 1, ins = cur[j - 1] + 1;
      if (sub <= del && sub <= ins) { cur[j] = sub; cs[j] = ps[j - 1]; } else if (del <= ins) { cur[j] = del; cs[j] = ps[j]; } else { cur[j] = ins; cs[j] = cs[j - 1]; }
    }
    [prev, cur] = [cur, prev]; [ps, cs] = [cs, ps];
  }
  let end = 0; for (let j = 1; j <= n; j++) if (prev[j] < prev[end]) end = j;
  const start = ps[end];
  if (end <= start) return L.map((_, i) => ['del', i, null]);
  const a = charTok[start], b = charTok[end - 1];
  const W = C.slice(a, b + 1), m = L.length, w = W.length;
  const D = Array.from({ length: m + 1 }, (_, i) => { const r = new Float64Array(w + 1); r[0] = i; return r; });
  const T = Array.from({ length: m + 1 }, () => new Uint8Array(w + 1));
  for (let j = 1; j <= w; j++) { D[0][j] = j; T[0][j] = 3; }
  for (let i = 1; i <= m; i++) { T[i][0] = 2; for (let j = 1; j <= w; j++) {
    const x = L[i - 1].norm, y = W[j - 1].norm;
    const sc = x === y ? 0 : Math.min(1, levenshtein(x, y) / Math.max(x.length, y.length)) + 0.001;
    const dg = D[i - 1][j - 1] + sc, up = D[i - 1][j] + 1, lf = D[i][j - 1] + 1;
    if (dg <= up && dg <= lf) { D[i][j] = dg; T[i][j] = 1; } else if (up <= lf) { D[i][j] = up; T[i][j] = 2; } else { D[i][j] = lf; T[i][j] = 3; }
  } }
  const steps = []; let i = m, j = w;
  while (i > 0 || j > 0) {
    const t = T[i][j];
    if (t === 1) { steps.push(['sub', i - 1, a + j - 1]); i--; j--; } else if (t === 2) { steps.push(['del', i - 1, null]); i--; } else { steps.push(['ins', null, a + j - 1]); j--; }
  }
  return steps.reverse();
}

/**
 * The differences of a Latin-script read against a reference, order-free (each reference line fitted on its own).
 * Each difference: { at (0..1 down the reference), ref_raw, read_raw, ref_norm, read_norm, ed (letter edits), side }.
 * A span whose letters are equal once word division is ignored (ed 0) is not a difference: the CER did not charge it.
 * opts.window: extra reference text (neighbour pages, notes) that read text outside every fitted line may match without
 * being charged (the typed-reference `extra` rule); opts.additions: list read text outside every fitted line.
 */
export function latinDiffs(refText, readText, script, { additions = false, window = '' } = {}) {
  const R = tokenLines(refText, script), Q = tokenLines(readText, script);
  const C = Q.flatMap((l, li) => l.map((t) => ({ ...t, li })));
  const covered = new Uint8Array(C.length);
  const Cc = [], charTok = [];
  C.forEach((t, x) => { for (const ch of t.norm) { Cc.push(ch); charTok.push(x); } });
  const diffs = []; let refLetters = 0;
  R.forEach((L, li) => {
    refLetters += letters(L);
    const steps = fitLine(L, C, Cc, charTok);
    for (const s of steps) if (s[2] != null) covered[s[2]] = 1;
    let k = 0;
    while (k < steps.length) {
      const s = steps[k];
      if (s[0] === 'sub' && L[s[1]].norm === C[s[2]].norm) { k++; continue; }
      let e = k; while (e < steps.length && !(steps[e][0] === 'sub' && L[steps[e][1]].norm === C[steps[e][2]].norm)) e++;
      const span = steps.slice(k, e);
      const rt = span.filter((x) => x[1] != null).map((x) => L[x[1]]), qt = span.filter((x) => x[2] != null).map((x) => C[x[2]]);
      const rn = rt.map((t) => t.norm).join(''), qn = qt.map((t) => t.norm).join('');
      // at a line's edge the read may run on past the reference line (a manuscript gold breaks a word between lines
      // without a hyphen): those letters are free, as in cerLines' character fitting
      const ed = edgeEd(rn, qn, k === 0, e === steps.length);
      if (ed > 0) {
        const ctx = (a, b) => L.slice(Math.max(0, a), Math.max(0, b)).map((t) => t.raw);
        const r0 = span.find((x) => x[1] != null)?.[1] ?? (steps.slice(0, k).reverse().find((x) => x[1] != null)?.[1] ?? -1) + 1;
        const q0 = span.find((x) => x[2] != null)?.[2] ?? null;
        diffs.push({ line: li, at: +(li / Math.max(1, R.length)).toFixed(3), ref_raw: uniq(rt.map((t) => t.raw)).join(' '), read_raw: uniq(qt.map((t) => t.raw)).join(' '),
          ref_norm: rt.map((t) => t.norm).join(' '), read_norm: qt.map((t) => t.norm).join(' '), ed, side: 'line',
          read_idx: qt.map((t) => C.indexOf(t)), read_at: q0,
          before: uniq(ctx(r0 - 4, r0)).join(' '), after: uniq(ctx(r0 + rt.length, r0 + rt.length + 4)).join(' ') });
      }
      k = e;
    }
  });
  if (additions) {
    const W = normalizeForScript(preFold(window), script).replace(/ /g, '');
    let j = 0;
    while (j < C.length) {
      if (covered[j]) { j++; continue; }
      let e = j; while (e < C.length && !covered[e]) e++;
      const run = C.slice(j, e), rn = run.map((t) => t.norm).join('');
      // read text that sits on a neighbour page or in the notes is not charged (truthLatin's extra window)
      const inWindow = W && rn.length >= 3 && fitChars(rn, W) / rn.length <= 0.5;
      if (!inWindow && rn.length) diffs.push({ line: null, at: +(run[0].li / Math.max(1, Q.length)).toFixed(3), ref_raw: '', read_raw: uniq(run.map((t) => t.raw)).join(' '),
        ref_norm: '', read_norm: run.map((t) => t.norm).join(' '), ed: rn.length, side: 'addition', read_idx: run.map((_, x) => j + x), read_at: j,
        before: uniq(C.slice(Math.max(0, j - 4), j).map((t) => t.raw)).join(' '), after: uniq(C.slice(e, e + 4).map((t) => t.raw)).join(' ') });
      j = e;
    }
  }
  return { diffs, ref_letters: refLetters, read_tokens: C };
}
/** Edit distance of ref against read, the read's leading (freeStart) and/or trailing (freeEnd) letters free. */
function edgeEd(r, q, freeStart, freeEnd) {
  if (!freeStart && !freeEnd) return levenshtein(r, q);
  const R = [...r], Q = [...q];
  let prev = Array.from({ length: Q.length + 1 }, (_, j) => (freeStart ? 0 : j)), cur = new Array(Q.length + 1);
  for (let i = 1; i <= R.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= Q.length; j++) cur[j] = Math.min(prev[j - 1] + (R[i - 1] === Q[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
    [prev, cur] = [cur, prev];
  }
  return freeEnd ? Math.min(...prev) : prev[Q.length];
}
const uniq = (a) => a.filter((x, i) => i === 0 || x !== a[i - 1]);
/** Character fitting distance of q anywhere inside w (free ends in w). */
function fitChars(q, w) {
  let prev = new Int32Array(w.length + 1), cur = new Int32Array(w.length + 1);
  for (let i = 1; i <= q.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= w.length; j++) cur[j] = Math.min(prev[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
    [prev, cur] = [cur, prev];
  }
  let best = Infinity; for (let j = 0; j <= w.length; j++) best = Math.min(best, prev[j]); return best;
}
export { cerLines, bodyText, foldHan };

/**
 * Han differences (Siku manuscripts against Kanripo WYG leaves k-1..k+1): bodyCer's own edit runs, plus one omission
 * difference for the part of leaf k the read's fit does not cover beyond bodyCer's 10% allowance.
 */
export function hanDiffs(readRaw, pbs, k) {
  const Q = foldHan(bodyText(readRaw));
  const W = pbs.slice(Math.max(0, k - 1), k + 2).map((x) => x.text).join('');
  const s = bodyCer(Q, W, { expected: pbs[k].text.length, ops: true });
  const denom = Math.max(pbs[k].text.length || 0, s.span, 1);
  const total = s.runs.length ? s.runs.reduce((a, r) => a + Math.max([...r.ours].length, [...r.ref].length), 0) : 0;
  const diffs = s.runs.map((r) => ({ at: +(r.at / Math.max(1, [...Q].length + 1)).toFixed(3), ref_raw: r.ref, read_raw: r.ours, ref_norm: r.ref, read_norm: r.ours,
    ed: Math.max([...r.ours].length, [...r.ref].length), side: 'line', before: r.before, after: r.after }));
  if (s.omitted > 0) {
    const lk0 = k > 0 ? pbs[k - 1].text.length : 0, lk1 = lk0 + pbs[k].text.length;
    const head = W.slice(lk0, Math.max(lk0, Math.min(s.start, lk1))), tail = W.slice(Math.min(lk1, Math.max(s.end, lk0)), lk1);
    const miss = head.length >= tail.length ? head : tail;
    diffs.push({ at: head.length >= tail.length ? 0 : 1, ref_raw: miss.slice(0, 80) + (miss.length > 80 ? '…' : ''), read_raw: '', ref_norm: miss, read_norm: '', ed: s.omitted, side: 'omission', before: '', after: '' });
  }
  return { diffs, ref_letters: denom, cer: s.cer, ed_total: total + s.omitted };
}

// ── the sample: the TOP_BY_SIZE largest differences always, a seeded uniform draw of the rest up to the cap ──
export function sampleDiffs(diffs, key, cap) {
  const idx = diffs.map((d, i) => i).sort((a, b) => diffs[b].ed - diffs[a].ed || a - b);
  const top = idx.slice(0, Math.min(TOP_BY_SIZE, cap));
  const rest = idx.slice(top.length);
  const rng = makeRng(seedOf(`sample:${key}`));
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  const take = rest.slice(0, Math.max(0, cap - top.length));
  return { top: new Set(top), drawn: new Set(take) };
}
/** Estimated letter edits of a class set on a page: certainty stratum + the drawn rest scaled to the rest's total. */
export function estimateEd(diffs, isClass) {
  let topEd = 0, restDrawnEd = 0, restDrawnCls = 0, restTotal = 0;
  for (const d of diffs) {
    if (d.control) continue;
    if (d.stratum === 'top') { if (isClass(d)) topEd += d.ed; }
    else { restTotal += d.ed; if (d.stratum === 'drawn') { restDrawnEd += d.ed; if (isClass(d)) restDrawnCls += d.ed; } }
  }
  return topEd + (restDrawnEd ? restDrawnCls * (restTotal / restDrawnEd) : 0);
}

// ── planted controls: a near-glyph change to one word (or character) that read and reference agree on ──
const GLYPH = [['e', 'c'], ['n', 'u'], ['i', 'l'], ['h', 'b'], ['s', 'f'], ['t', 'r'], ['a', 'o'], ['m', 'n'], ['c', 't'], ['d', 'b']];
export function plantLatin(word, rng) {
  const opts = [];
  [...word].forEach((ch, i) => { if (i === 0) return; for (const [a, b] of GLYPH) { if (ch === a) opts.push([i, b]); if (ch === b) opts.push([i, a]); } });
  if (!opts.length) return null;
  const [i, c] = opts[Math.floor(rng() * opts.length)];
  return word.slice(0, i) + c + word.slice(i + 1);
}

// ── the adjudication prompt (the same text to Opus and to Gemini; only the image instruction differs) ──
export const CLASS_RULES = `How to answer for each place:
- "prints": which reading matches what the page itself prints at that place: "X", "Y", "same", "other" or "unclear".
  - "X" or "Y": that reading is what the page prints, and the other reading is not.
  - "same": both readings render the same printed text and differ ONLY by a transcription convention: an abbreviation
    kept or expanded, spelling or a letterform normalised (long s, u/v, i/j, ligatures, accents, a variant form of a
    character), punctuation, hyphenation or word division, case, the order in which blocks or columns are read, or
    markup. A different word, a different grammatical form (another case ending, number, person or tense), a different
    number or a different name is NOT "same", even if only one letter apart.
  - "other": the page prints something different from both; put what it prints in "printed".
  - "unclear": you cannot make out what the page prints at that place (damage, blur, too small), or cannot find it.
- "printed": what the page prints there, as letters (always give it unless "unclear").
- "kind": "convention" with the "same" answer: abbreviation | spelling | letterform | punctuation | hyphenation | order | markup | other.
- "wrong_is_word": for the reading that does NOT match the page (both of them for "other"): is it a real word of the
  page's language, in any spelling of the time (true), or a non-word (false)? null if there is nothing (an empty reading).
- "misleads": true if a reader of the wrong reading would take a different meaning from the page (a different word,
  name or number), false if not.
- "y": where the place is on the image, as a fraction of the image height from the top (0 to 1), as best you can tell.
- "note": at most 15 words.`;

export function adjudicationPrompt(page, items, imageRef) {
  const lang = page.lang, script = page.script === 'han' ? 'Classical Chinese, written in vertical columns read from right to left' : lang;
  const lines = items.map((d) => {
    const pos = page.script === 'han' ? `about ${Math.round(d.at * 100)}% of the way through the page's text` : `about ${Math.round(d.at * 100)}% of the way down the text`;
    return `${d.n}. (${pos}) words around it: "${d.before} … ${d.after}"\n   X: "${d.X || '(nothing)'}"\n   Y: "${d.Y || '(nothing)'}"`;
  }).join('\n');
  return `You are checking two transcriptions of one page against the page itself. The page image is ${imageRef}.${page.bands ? ` ${page.bands}` : ''}

The page is in ${script}. The two transcriptions differ at the ${items.length} places listed below. At each place you get a few
words around it (from one of the transcriptions) and the two readings, X and Y. "(nothing)" means that transcription has no text
there. Neither reading is known to be right: look at the image at that place and say what the page prints.

${CLASS_RULES}

Places:
${lines}

Reply with JSON only, one object per place, in this form:
{"places": [{"n": 1, "prints": "X", "printed": "…", "kind": null, "wrong_is_word": true, "misleads": false, "y": 0.42, "note": "…"}]}`;
}

export function parseAdjudication(text, n) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch { return null; }
  const P = Array.isArray(j.places) ? j.places : null;
  if (!P) return null;
  const by = new Map(P.filter((p) => p && Number.isInteger(Number(p.n))).map((p) => [Number(p.n), p]));
  const out = [];
  for (let i = 1; i <= n; i++) {
    const p = by.get(i);
    if (!p || !['X', 'Y', 'same', 'other', 'unclear'].includes(p.prints)) return null;
    out.push({ n: i, prints: p.prints, printed: p.printed ?? null, kind: p.kind ?? null, wrong_is_word: typeof p.wrong_is_word === 'boolean' ? p.wrong_is_word : null,
      misleads: typeof p.misleads === 'boolean' ? p.misleads : null, y: Number.isFinite(Number(p.y)) ? Number(p.y) : null, note: String(p.note ?? '').slice(0, 200) });
  }
  return out;
}

/**
 * The class of one difference from an answer. readIs: 'X' | 'Y' (which label the machine read carried).
 *   R1 the read has a wrong real word; R2 a non-word; R3 drops printed text; R4 adds text not printed;
 *   C convention only; G the reference is wrong (the read matches the page); U cannot be decided.
 */
export function classOf(d, a, readIs) {
  if (!a) return null;
  if (a.prints === 'unclear') return 'U';
  if (a.prints === 'same') return 'C';
  if (a.prints === readIs) return 'G';
  // the read is not what the page prints ("other" means the reference is not either; the read is still wrong)
  if (!d.read_norm) return 'R3';
  if (!d.ref_norm && a.prints !== 'other') return 'R4';
  if (d.script === 'han') return a.wrong_is_word === false ? 'R2' : 'R1';
  return a.wrong_is_word === false ? 'R2' : 'R1';
}
export const isR = (c) => /^R[1-4]$/.test(c || '');

// ── was it seen: does a defect of the judge's own verdict point at this difference? ──
const fold = (s, script) => (script === 'han' ? foldHan(String(s || '')) : normalizeForScript(preFold(String(s || '')), script));
/**
 * Latin: a defect quote located in the read's tokens (word fitting, at most a third of its letters off) whose token
 * range overlaps the difference's read tokens (or, for a dropped span, its insertion point) within one token; or a
 * defect's "what" that names the reference's or the read's word (folded, 4+ letters). Han: the read's or reference's
 * run (2+ characters, else with its context) appears in a quote or "what".
 */
export function seenBy(d, defects, readTokens, script) {
  for (const df of defects || []) {
    const q = fold(df.quote, script), w = fold(df.what, script);
    if (script === 'han') {
      const probe = [d.read_norm, d.ref_norm].filter((x) => [...x].length >= 2);
      const ctx = [d.before.slice(-2) + d.read_norm, d.read_norm + d.after.slice(0, 2)].filter((x) => [...x].length >= 3);
      if ([...probe, ...ctx].some((p) => (q + w).includes(p))) return true;
      continue;
    }
    const words = (x) => x.split(' ').filter((t) => t.length >= 4);
    const named = [...words(d.read_norm), ...words(d.ref_norm)];
    if (named.some((t) => ` ${w} `.includes(` ${t} `))) return true;
    const qt = q.split(' ').filter(Boolean);
    if (!qt.length || !readTokens?.length) continue;
    const loc = locate(qt, readTokens);
    if (!loc) continue;
    const span = d.read_idx?.length ? [Math.min(...d.read_idx), Math.max(...d.read_idx)] : d.read_at != null ? [d.read_at, d.read_at] : null;
    if (span && loc.start <= span[1] + 1 && loc.end - 1 >= span[0] - 1) return true;
  }
  return false;
}
function locate(qt, C) {
  const L = qt.map((norm) => ({ norm }));
  const r = fitWordsLite(L, C);
  const ql = qt.join('').length;
  return r && r.cost <= Math.max(1, ql / 3 / 4) ? r : null;
}
function fitWordsLite(L, C) {
  // the same fitting as fitWords, returning the window and a cost in words (substitution = letter edit share)
  const m = L.length, n = C.length; if (!m || !n) return null;
  let prev = new Float64Array(n + 1), cur = new Float64Array(n + 1);
  let ps = new Int32Array(n + 1), cs = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) ps[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i; cs[0] = 0;
    for (let j = 1; j <= n; j++) {
      const a = L[i - 1].norm, b = C[j - 1].norm;
      const sc = a === b ? 0 : Math.min(1, levenshtein(a, b) / Math.max(a.length, b.length));
      const dg = prev[j - 1] + sc, up = prev[j] + 1, lf = cur[j - 1] + 1;
      if (dg <= up && dg <= lf) { cur[j] = dg; cs[j] = ps[j - 1]; } else if (up <= lf) { cur[j] = up; cs[j] = ps[j]; } else { cur[j] = lf; cs[j] = cs[j - 1]; }
    }
    [prev, cur] = [cur, prev]; [ps, cs] = [cs, ps];
  }
  let end = 0; for (let j = 1; j <= n; j++) if (prev[j] < prev[end]) end = j;
  return { start: ps[end], end, cost: prev[end] };
}

export { levenshtein };
