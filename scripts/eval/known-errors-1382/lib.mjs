// PRIOR ART: scripts/eval/lib/edition-window.mjs (`alignSpan`, the fitting alignment used here unchanged) and
// scripts/eval/lib/metrics.mjs (`SCRIPT_DEFS`, the per-script folds: long s, u/v, i/j, accents, case); the X/Y
// adjudication shape is scripts/eval/judge-misses-by-kind-623/lib.mjs (`adjudicationPrompt`, `parseAdjudication`,
// `CLASS_RULES`), imported unchanged by settle.mjs. scripts/lib/severity-rubric.mjs is the severity scale. Searched
// scripts/eval/INDEX.md for "known error", "quote", "right reading", "repeated": the regression set
// (scripts/eval/regression/) keeps corrections as whole-page expectations and has no spot scorer; the hard-page census
// (hard-page-census.mjs) counts hard pages and keeps no reading; quoteVerified (src/lib) checks a quote is on a page but
// says nothing about which of two readings a new text has. None turns a judged defect into a scored item.
/**
 * known-errors-1382 — the pure parts of the known-error eval set (#1382): which judged defects become items, the right
 * reading taken from the judge's own sentence, where the quote sits in the judged text, and the mechanical score of a
 * new transcription at that spot. No I/O here; build.mjs, settle.mjs and score.mjs call these.
 *
 * An ITEM is one known transcription error: the stored wrong reading (the judge's quote), the right reading, and enough
 * folded context from the judged text to find the spot again in any other transcription of the same page.
 *
 * Folding (`fold`) is the per-script fold of metrics.mjs SCRIPT_DEFS, letters only, no spaces: case, accents, long s,
 * u/v, i/j and punctuation never decide an item. An item whose wrong and right readings fold to the same letters is a
 * convention, not an error the scorer can see, and is dropped at extraction (reason `convention-only`). Text that folds
 * to nothing in the item's script is UNJUDGEABLE, never a negative (non-latin-text-operations.md).
 */
import { SCRIPT_DEFS } from '../lib/metrics.mjs';
import { alignSpan } from '../lib/edition-window.mjs';
import { SEVERITY_V2_FIELD } from '../../lib/severity-rubric.mjs';
import { stripOcrMetadata } from '../../lib/language-content-classify.mjs';

export const SEED = 'known-errors-1382/2026-11-30';
export const CONTEXT = 24;          // folded letters of judged text kept each side of the quote
export const MAX_QUOTE = 160;       // a longer quote is a passage, not a spot
export const MAX_CORE = 60;         // a longer right reading is a lost passage (omission), not a misreading

/**
 * Above minor on the adopted rubric (#656): severity_v2 critical or major. A defect graded before the rubric and never
 * back-scored is read on the old scale, where `wrong_text` and `misleads` are the two grades above `cosmetic`
 * (severity-rubric.mjs maps wrong_text to critical; misleads is the old scale's middle grade, the rubric's major).
 */
export function aboveMinor(d) {
  if (d?.[SEVERITY_V2_FIELD] !== undefined) return { above: d[SEVERITY_V2_FIELD] === 'critical' || d[SEVERITY_V2_FIELD] === 'major', by: 'severity_v2', grade: d[SEVERITY_V2_FIELD], sure: d.severity_v2_sure ?? null };
  if (d?.severity !== undefined) return { above: d.severity === 'wrong_text' || d.severity === 'misleads', by: 'severity', grade: d.severity, sure: null };
  return { above: false, by: null, grade: null, sure: null };
}

/** A transcription defect: layer transcription, or (rows before layers) a class that is not a translation class. */
export const isTranscription = (d) => d?.layer === 'transcription' || (d?.layer === undefined && !/^T/.test(String(d?.class || '')));

const SCRIPT_RES = [
  ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu],
  ['greek', /\p{Script=Greek}/gu], ['hebrew', /\p{Script=Hebrew}/gu], ['arabic', /\p{Script=Arabic}/gu],
  ['cyrillic', /\p{Script=Cyrillic}/gu], ['devanagari', /\p{Script=Devanagari}/gu], ['tibetan', /\p{Script=Tibetan}/gu],
  ['armenian', /\p{Script=Armenian}/gu], ['latin', /\p{Script=Latin}/gu],
];
/** The script most of the letters of `s` are in, as a SCRIPT_DEFS key, or null when it has no letters. */
export function scriptOf(s) {
  let best = null, n = 0;
  for (const [k, re] of SCRIPT_RES) { const c = (String(s || '').match(re) || []).length; if (c > n) { n = c; best = k; } }
  return best;
}

/** Folded letters of `s` in `script` (metrics.mjs SCRIPT_DEFS), as an array of code points. */
export function foldChars(s, script) {
  const t = String(s || '').normalize('NFC').replace(/<[^>]{1,40}>/g, ' ');   // tags (<margin>, <page-num>) are not letters
  // metrics.mjs has no fold for CJK (SCRIPT_DEFS.cjk is null: characters are compared as they are): NFKC, letters only
  if (script === 'cjk') return [...t.normalize('NFKC')].filter((ch) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(ch));
  const def = SCRIPT_DEFS[script];
  if (!def) throw new Error(`known-errors: no fold for script "${script}"`);
  return [...def.fold(t)].filter((ch) => def.letters.test(ch));
}
export const fold = (s, script) => foldChars(s, script).join('');

// ── the right reading, from the judge's own sentence ──

/** Quoted strings in a judge's sentence: '…', "…", ‘…’, “…”, «…». An apostrophe inside a word (t'saem) is not a quote. */
export function quotedStrings(what) {
  const s = String(what || ''), out = [];
  const re = /(?:^|[\s(\[:;,—–-])(['"‘“«])((?:(?!\1).){1,200}?)(['"’”»])(?=$|[\s).,;:!?\]—–-])/gu;
  let m;
  while ((m = re.exec(s))) {
    const pairOk = (m[1] === "'" && (m[3] === "'" || m[3] === '’')) || (m[1] === '"' && m[3] === '"') || (m[1] === '‘' && m[3] === '’') || (m[1] === '“' && m[3] === '”') || (m[1] === '«' && m[3] === '»');
    if (pairOk && m[2].trim()) out.push({ text: m[2], at: m.index + m[0].indexOf(m[1]) });
    re.lastIndex = m.index + m[0].length - 1;
  }
  return out;
}

const CUE = /(reads?|has|have|prints?|printed|shows?|is|are|gives?|should be|typo for|for|means|writes?|spelled|spells)\s*$/i;
const NOT = /^\s*(?:\([^)]{0,80}\)\s*)?,?\s*(?:and\s+)?not\s*$/i;

/** Levenshtein over arrays (small inputs). */
export function editDistance(a, b) {
  const n = a.length, m = b.length; if (!n) return m; if (!m) return n;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

/** The quote's tokens with offsets: words for spaced scripts, characters for CJK. */
function tokensOf(quote, script) {
  const out = []; const re = script === 'cjk' ? /\p{L}/gu : /[\p{L}\p{M}\p{N}ſ'’]+/gu; let m;
  while ((m = re.exec(quote))) out.push({ raw: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/**
 * The window of the quote that a right reading R replaces: the run of tokens whose fold is closest to R's fold
 * (window widths from R's token count −1 to +1). A window is kept only when it is a misreading of R and not some other
 * part of the line: edit distance at most half the longer fold, or one contains the other (a dropped or added word).
 */
export function replacedWindow(quote, R, script) {
  const toks = tokensOf(quote, script), fr = foldChars(R, script);
  if (!toks.length || !fr.length) return null;
  const k = Math.max(1, tokensOf(R, script).length);
  let best = null;
  for (let w = Math.max(1, k - 1); w <= k + 1; w++) for (let i = 0; i + w <= toks.length; i++) {
    const raw = quote.slice(toks[i].start, toks[i + w - 1].end), fw = foldChars(raw, script);
    if (!fw.length) continue;
    const d = editDistance(fw, fr);
    if (!best || d < best.d || (d === best.d && Math.abs(w - k) < Math.abs(best.w - k))) best = { d, w, start: toks[i].start, end: toks[i + w - 1].end, raw, fw };
  }
  if (!best) return null;
  const a = best.fw.join(''), b = fr.join('');
  const contains = (a.includes(b) || b.includes(a)) && Math.min(a.length, b.length) >= 2;
  if (best.d === 0) return { ...best, same: true };
  if (best.d > Math.max(a.length, b.length) / 2 && !contains) return null;
  return best;
}

/**
 * The item a defect gives, or why it gives none. The right reading R is a reading the judge's sentence states that the
 * quote does not already have: a quoted string after a cue ("the scan reads 'X'", "typo for 'X'", "has X, not Y"), or an
 * unquoted single CJK character in "has 日 …, not 曰". A wrong reading W is a quoted string after "not", which must be
 * in the quote. With W named, R replaces it; without, R replaces the quote's closest window (replacedWindow).
 * Returns { ok: true, wrong, right, core_wrong, core_right, how } with wrong = the quote and right = the quote with the
 * window replaced, or { ok: false, why }.
 */
export function rightReading(quote, what, script) {
  const q = String(quote || ''), s = String(what || '');
  if (!q.trim()) return { ok: false, why: 'no quote' };
  if (q.length > MAX_QUOTE) return { ok: false, why: 'quote is a passage' };
  const fq = fold(q, script);
  if (!fq) return { ok: false, why: 'quote folds to nothing (unjudgeable)' };
  const qs = quotedStrings(s);
  // CJK: the judge writes characters unquoted ("has 日 (sun), not 曰", "關 is misread as 開", "鉞 for 鐵")
  if (script === 'cjk') {
    const r = cjkPair(s);
    if (r) {
      const win = replacedWindow(q, r.R, script);
      if (win?.same) return { ok: false, why: 'convention-only' };
      if (r.W && q.includes(r.W) && [...r.W].length <= [...r.R].length && !(win && win.d === 0)) {
        const w2 = win && q.indexOf(r.W) >= win.start && q.indexOf(r.W) + r.W.length <= win.end ? win : null;
        if (w2) return finish(q, w2.start, w2.end, r.R, script, 'cjk-unquoted');
        return withNamedWrong(q, r.W, r.R, script, 'cjk-unquoted');
      }
      if (win && [...r.R].length >= 2) return finish(q, win.start, win.end, r.R, script, 'cjk-unquoted');
      return { ok: false, why: 'right reading does not match any part of the quote' };
    }
    if (!qs.length) return { ok: false, why: 'no right reading stated' };
  }
  const notQuote = q.trim();
  const named = [], wrongs = [];
  for (const x of qs) {
    const before = s.slice(0, x.at);
    const fx = fold(x.text, script);
    if (!fx) continue;
    if (NOT.test(before.slice(-40)) || /\bnot\s*$/i.test(before)) { wrongs.push(x); continue; }
    if (fq.includes(fx) && fx.length >= Math.min(fq.length, 3)) { wrongs.push(x); continue; }    // already in the quote: context or the wrong reading
    if (x.text.trim() === notQuote) continue;
    if (CUE.test(before.slice(-24)) || named.length === 0) named.push(x);
  }
  // "reads 'X' (…), not 'Y'": the first after a cue is R
  const cueNamed = named.filter((x) => CUE.test(s.slice(0, x.at).slice(-24)));
  let R = (cueNamed[0] || named[0])?.text;
  if (!R && script !== 'cjk') {
    // unquoted: "the page reads reliquiasve", "the scan has גבוה" — one word of the quote's own script after the cue
    const m = s.match(/\b(?:reads|has|prints|shows|is)\s+([\p{L}\p{M}ſ]{2,})(?=$|[\s.,;:()])/u);
    if (m && !ENGLISH.has(m[1].toLowerCase()) && scriptOf(m[1]) === script && !fq.includes(fold(m[1], script))) {
      const win = replacedWindow(q, m[1], script);
      if (win && !win.same && win.d > 0) return finish(q, win.start, win.end, m[1], script, 'unquoted');
    }
  }
  if (!R) {
    // CJK with a quoted wrong and unquoted right: rare; give up
    return { ok: false, why: qs.length ? 'no right reading stated (quoted strings are context or the wrong reading)' : 'no right reading stated' };
  }
  if (fold(R, script).length > MAX_CORE) return { ok: false, why: 'right reading is a passage (omission)' };
  const W = wrongs.map((x) => x.text).find((t) => q.includes(t) || fq.includes(fold(t, script)));
  // R often repeats some of the quote around the wrong word ("reads 'trinck Golt', not 'Gott'"): the window of the
  // quote closest to R is the replaced span, provided it covers the named wrong reading.
  const win = replacedWindow(q, R, script);
  if (win?.same) return { ok: false, why: 'convention-only' };
  const wAt = W ? q.indexOf(W) : -1;
  if (win && (!W || wAt < 0 || (win.start <= wAt && win.end >= wAt + W.length))) return finish(q, win.start, win.end, R, script, W ? 'quoted-pair' : 'window');
  if (W && W !== notQuote) {
    const a = fold(W, script), b = fold(R, script);
    if (editDistance([...a], [...b]) <= Math.max(a.length, b.length) / 2) return withNamedWrong(q, W, R, script, 'quoted-pair');
  }
  return { ok: false, why: 'right reading does not match any part of the quote' };
}

const ENGLISH = new Set('the a an no not only one two this that it its is are was were been be as at in on of to for and or but with without from by into than then there here what which who whom whose missing dropped wrong right correct correctly different another blank empty printed given read written shown clear unclear illegible'.split(' '));
const HAN = '[\\p{Script=Han}\\u3007\\u3400-\\u4dbf]';
/** A right reading (R) and maybe a wrong one (W) stated in a judge's sentence with unquoted Han characters. */
export function cjkPair(what) {
  const s = String(what || '').replace(/[「」『』“”"'‘’]/g, ' ');
  const H = `(${HAN}{1,12})`;
  const pats = [
    [new RegExp(`${H}\\s*(?:\\([^)]{0,60}\\)\\s*)?(?:is|was|has been)?\\s*(?:mis)?read\\s+as\\s+${H}`, 'u'), (m) => ({ R: m[1], W: m[2] })],
    [new RegExp(`has\\s+${H}\\s*(?:\\([^)]{0,60}\\)\\s*)?instead\\s+of\\s+${H}`, 'u'), (m) => ({ W: m[1], R: m[2] })],
    [new RegExp(`(?:reads?|has|prints?|shows?|is)\\s+${H}\\s*(?:\\([^)]{0,60}\\))?[^,;.]{0,30}?[,;]?\\s*(?:but[^,;.]{0,40}?)?\\bnot\\s+${H}`, 'u'), (m) => ({ R: m[1], W: m[2] })],
    [new RegExp(`(?:^|[\\s;,.])${H}\\s+for\\s+${H}`, 'u'), (m) => ({ W: m[1], R: m[2] })],
    [new RegExp(`(?:reads?|has|prints?|shows?|is|are)\\s+${H}`, 'u'), (m) => ({ R: m[1], W: null })],
  ];
  for (const [re, f] of pats) { const m = s.match(re); if (m) return f(m); }
  return null;
}

function withNamedWrong(q, W, R, script, how) {
  let at = q.indexOf(W);
  if (at < 0) {
    // the named wrong reading is in the quote only after folding: find its window
    const win = replacedWindow(q, W, script);
    if (!win || win.d > 0) return { ok: false, why: 'named wrong reading not in the quote' };
    return finish(q, win.start, win.end, R, script, how);
  }
  if (q.indexOf(W, at + 1) >= 0 && W.length < 3) return { ok: false, why: 'named wrong reading occurs twice in the quote' };
  return finish(q, at, at + W.length, R, script, how);
}

function finish(q, start, end, R, script, how) {
  if (/[?…]|\.\.\.|\[|\]/.test(R)) return { ok: false, why: 'right reading uncertain or elided (?, …, [ ])' };
  const right = q.slice(0, start) + R + q.slice(end);
  const fw = fold(q, script), fr = fold(right, script);
  if (fw === fr) return { ok: false, why: 'convention-only' };
  return { ok: true, wrong: q, right, core_wrong: q.slice(start, end), core_right: R, prefix: q.slice(0, start), suffix: q.slice(end), how };
}

// ── where the quote is in the judged text ──

/** Every place the quote's folded letters occur in the folded text (indices into the folded array). */
export function locate(quoteFold, textFold) {
  const q = quoteFold.join ? quoteFold.join('') : quoteFold, t = textFold.join ? textFold.join('') : textFold;
  const at = []; if (!q) return at;
  // indices in code points: work on arrays
  const T = [...t], Q = [...q];
  outer: for (let i = 0; i + Q.length <= T.length; i++) { for (let j = 0; j < Q.length; j++) if (T[i + j] !== Q[j]) continue outer; at.push(i); }
  return at;
}

/**
 * The scored form of an item on its judged text: folded context before, the folded quote prefix, the two folded cores,
 * the folded suffix, folded context after. Returns null when the quote is not found exactly once.
 */
export function itemProbe(item, judgedText, script, ctx = CONTEXT) {
  const T = foldChars(judgedText, script), Q = foldChars(item.wrong, script);
  const at = locate(Q, T);
  if (at.length !== 1) return { found: at.length };
  const pre = foldChars(item.prefix, script), cw = foldChars(item.core_wrong, script), cr = foldChars(item.core_right, script), suf = foldChars(item.suffix, script);
  const i = at[0];
  return {
    found: 1, at: i, text_letters: T.length,
    before: T.slice(Math.max(0, i - ctx), i).join('') + pre.join(''),
    core_wrong: cw.join(''), core_right: cr.join(''),
    after: suf.join('') + T.slice(i + Q.length, i + Q.length + ctx).join(''),
    position: +(i / Math.max(1, T.length)).toFixed(3),
  };
}

// ── the mechanical score ──

/**
 * What a candidate transcription has at an item's spot. Folds the candidate, finds the stretch best matching
 * before+core_right+after and before+core_wrong+after (fitting alignment), then cuts the candidate's own core out of the
 * better stretch between its matches of `before` and `after`. outcome:
 *   fixed     the candidate's core is the right reading
 *   repeated  the candidate's core is the known wrong reading
 *   other     something else is there (a third reading, or the core is lost)
 *   missing   the spot's context is not in the candidate (more than 40% of the probe's letters off): the page is broken
 *             or the passage dropped; it counts as not fixed, and is reported apart
 *   unjudgeable  the candidate or the probe folds to nothing in the item's script
 */
export function scoreItem(probe, candidateText, script, { missingAt = 0.4 } = {}) {
  const C = foldChars(candidateText, script);
  const B = [...probe.before], A = [...probe.after], CW = [...probe.core_wrong], CR = [...probe.core_right];
  if (!C.length || !(B.length + A.length)) return { outcome: 'unjudgeable' };
  const pr = alignSpan([...B, ...CR, ...A], C), pw = alignSpan([...B, ...CW, ...A], C);
  const len = B.length + A.length + Math.max(CR.length, CW.length);
  const best = pr.edits <= pw.edits ? pr : pw;
  if (best.edits > missingAt * len) return { outcome: 'missing', eR: pr.edits, eW: pw.edits, len };
  // the candidate's own core: between the end of `before` and the start of `after`, inside the best stretch
  const lo = Math.max(0, best.start - 4), hi = Math.min(C.length, best.end + 4);
  const S = C.slice(lo, hi);
  let coreStart = 0, coreEnd = S.length;
  if (B.length) { const b = alignSpan(B, S); coreStart = b.end; }
  if (A.length) { const a = alignSpan(A, S.slice(coreStart)); coreEnd = coreStart + a.start; }
  const core = S.slice(coreStart, Math.max(coreStart, coreEnd)).join('');
  const cr = CR.join(''), cw = CW.join('');
  const outcome = core === cr ? 'fixed' : core === cw ? 'repeated' : 'other';
  // `span`: where the candidate's core sits in its folded letters (the judge check maps a judge's quote onto it)
  return { outcome, core, span: [lo + coreStart, lo + Math.max(coreStart, coreEnd)], eR: pr.edits, eW: pw.edits, len, closer: outcome === 'other' ? (editDistance([...core], CR) < editDistance([...core], CW) ? 'right' : editDistance([...core], CR) > editDistance([...core], CW) ? 'wrong' : 'tie') : null };
}

/**
 * New-error proxy on a clean pair page: folded character error rate of the candidate against the page's judged-clean
 * text (the judge found nothing above minor on it). It counts the clean text's own minor slips and conventions the fold
 * does not remove against every arm alike, so it ranks arms; it is not an accuracy. broken: an empty read, or a length
 * ratio outside 0.5–1.6, or CER above 0.5.
 */
export function cleanPageScore(cleanText, candidateText, script) {
  // metadata blocks (<meta>, <warning>, <scan-quality> …) are the reader's notes, not the page: their letters would count
  const R = foldChars(stripOcrMetadata(cleanText), script), C = foldChars(stripOcrMetadata(candidateText), script);
  if (!R.length) return { unjudgeable: true };
  if (!C.length) return { cer: 1, ratio: 0, broken: true };
  const d = editDistance(C, R), cer = Math.min(1, d / R.length), ratio = C.length / R.length;
  return { cer: +cer.toFixed(4), ratio: +ratio.toFixed(3), broken: ratio < 0.5 || ratio > 1.6 || cer > 0.5 };
}
