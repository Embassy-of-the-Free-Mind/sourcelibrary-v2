// PRIOR ART: scripts/eval/lib/plant-ocr-errors.mjs (bodyLines, scorePlant: imported unchanged; its variant C noun bank
// covers a dozen suffix classes, too few to put a plant on a given word, so the swap here draws from a vocabulary of the
// page's language with the same ending). scripts/eval/lib/edition-window.mjs alignSpan/alignTrimWindow align a SPAN to a
// reference window, not two whole reads token by token; scripts/eval/lib/metrics.mjs levenshtein is char-level on strings.
// Searched scripts/eval/INDEX.md (lib/ table: "align", "diff", "token") for a word-by-word aligner of two reads: none.
/**
 * #578 helpers: align two reads of one page word by word, pick a HARD site (the reads differ, 1 word against 1 word)
 * and an EASY site (the reads agree, inside an agreeing run, similar length), and plant the same kind of swap at both.
 */
import { bodyLines } from '../lib/plant-ocr-errors.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

/** Fold for comparing two engines' readings: case, long s, u/v, i/j, ligatures and accents do not count. */
export const fold = (w) => String(w).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/ſ/g, 's').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ß/g, 'ss').replace(/v/g, 'u').replace(/j/g, 'i');

const WORD = /[\p{L}\p{M}]+/gu;
/** Word tokens of a text with line index and offset. Markup lines and tags are dropped (tags never become words). */
export function tokens(text) {
  const out = [];
  String(text).split('\n').forEach((s, line) => {
    const clean = s.replace(/<[^>]*>/g, (m) => ' '.repeat(m.length));
    for (const m of clean.matchAll(WORD)) out.push({ w: m[0], f: fold(m[0]), line, offset: m.index });
  });
  return out;
}

/** LCS alignment of two token lists on the folded form. Returns ops: ['=', i, j] | ['-', i, null] | ['+', null, j]. */
export function align(a, b) {
  const n = a.length, m = b.length;
  const W = m + 1, dp = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i * W + j] = a[i].f === b[j].f ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i].f === b[j].f) { ops.push(['=', i++, j++]); }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) ops.push(['-', i++, null]);
    else ops.push(['+', null, j++]);
  }
  while (i < n) ops.push(['-', i++, null]);
  while (j < m) ops.push(['+', null, j++]);
  return ops;
}

/** Share of the accepted text's words that the second read also has (an alignment sanity check: same leaf?). */
export const agreeShare = (ops, n) => (n ? ops.filter((o) => o[0] === '=').length / n : 0);

export function editDistance(a, b) {
  const m = b.length; let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[m];
}

const ROMAN = /^[ivxlcdmj]+$/i;
const LATIN_WORD = /^[\p{Script=Latin}\p{M}]+$/u;
/** Spelling normalisation that two engines disagree on without reading different letters on the leaf: æ/ae/e, œ/oe/e,
 *  y/i, tz/z, ck/k, th/t, ie/i, doubled letters. Two words equal under it are an ORTHOGRAPHIC difference, not a site. */
export const ortho = (w) => fold(w).replace(/ae|oe/g, 'e').replace(/y/g, 'i').replace(/tz/g, 'z').replace(/ck/g, 'k').replace(/th/g, 't').replace(/ie/g, 'i').replace(/(.)\1+/g, '$1');
/** An abbreviation against its expansion: a combining mark or a medieval abbreviation sign in either raw word, or one
 *  word a prefix of the other by 2+ letters (Virg / Virgilius). */
const ABBREV_SIGN = /[\u0300-\u036f\uA730-\uA7FF\u1DC0-\u1DFF\u0303\u0304ꝑꝓꝗꝙ]/u;
/** The two readings differ only by long s against f (finentes / ſinentes): the commonest print confusion. */
export const longSOnly = (a, b) => fold(a) !== fold(b) && fold(a).replace(/f/g, 's') === fold(b).replace(/f/g, 's');
export function disagreementKind(a, b) {
  if (ortho(a) === ortho(b)) return 'orthographic';
  const na = a.normalize('NFD'), nb = b.normalize('NFD');
  if ((ABBREV_SIGN.test(na) && !/^[\p{L}]*[\u0300-\u0302\u0308]?[\p{L}]*$/u.test(na)) || (ABBREV_SIGN.test(nb) && !/^[\p{L}]*[\u0300-\u0302\u0308]?[\p{L}]*$/u.test(nb))) return 'abbreviation';
  const fa = fold(a), fb = fold(b);
  if ((fa.startsWith(fb) || fb.startsWith(fa)) && Math.abs(fa.length - fb.length) >= 2) return 'abbreviation';
  return editDistance(fa, fb) <= 2 ? 'letters' : 'word';
}
/** A token that can carry a site: 4+ letters, not a Roman numeral, not all capitals, not a line's first or last word,
 *  not touching a hyphen, digit, bracket or abbreviation stop in the raw line. */
export function siteable(t, lines, lineFirstLast) {
  if (t.w.length < 4 || ROMAN.test(t.w) || (t.w === t.w.toUpperCase()) || !LATIN_WORD.test(t.w)) return false;
  const fl = lineFirstLast.get(t.line); if (!fl || fl[0] === t.offset || fl[1] === t.offset) return false;
  const s = lines[t.line], before = s[t.offset - 1] ?? ' ', after = s[t.offset + t.w.length] ?? ' ';
  if (/[-¬⸗=\d[\]()&*'’]/.test(before) || /[-¬⸗=\d[\]()&*'’.]/.test(after)) return false;   // '.' after: abbreviation
  return true;
}

/**
 * The sites of one page. `text` is the accepted text, `other` the second read. HARD: an accepted-text body word in a
 * 1-against-1 substitution (the run of differences on each side is exactly one word), whose other-engine word has 3+
 * letters, and where the two readings differ in letters on the leaf: not an orthographic variant (`ortho`) and not an
 * abbreviation against its expansion (`disagreementKind`). EASY: a body word aligned '=' with both neighbours on each side '=' too, length within 1 of the hard word
 * (then 2), at least 6 words from the hard site. Seeded choice among candidates.
 */
export function pickSites(text, other, seed) {
  const lines = String(text).split('\n');
  const body = new Set(bodyLines(text));
  const A = tokens(text), B = tokens(String(other).replace(/<<<BEGIN>>>|<<<END>>>/g, ''));
  const ops = align(A, B);
  const share = agreeShare(ops, A.length);
  const lineFirstLast = new Map();
  for (const t of A) { const fl = lineFirstLast.get(t.line); if (!fl) lineFirstLast.set(t.line, [t.offset, t.offset]); else fl[1] = t.offset; }
  const ok = (i) => body.has(A[i].line) && siteable(A[i], lines, lineFirstLast);
  // runs of non-'=' ops between '=' ops
  const hard = [], eqIdx = [], skippedDiff = {};
  let k = 0;
  const opAt = new Map(); ops.forEach((o, x) => { if (o[1] != null) opAt.set(o[1], x); });
  while (k < ops.length) {
    if (ops[k][0] === '=') { eqIdx.push(k); k++; continue; }
    let e = k; while (e < ops.length && ops[e][0] !== '=') e++;
    const del = ops.slice(k, e).filter((o) => o[0] === '-'), ins = ops.slice(k, e).filter((o) => o[0] === '+');
    if (del.length === 1 && ins.length === 1 && k > 0 && e < ops.length) {
      const i = del[0][1], j = ins[0][2];
      const kind = ok(i) && B[j].w.length >= 3 && !ROMAN.test(B[j].w) && LATIN_WORD.test(B[j].w) ? disagreementKind(A[i].w, B[j].w) : null;
      if (kind === 'letters' || kind === 'word') hard.push({ i, j, word: A[i].w, rival: B[j].w, kind, line: A[i].line, offset: A[i].offset });
      else if (kind) skippedDiff[kind] = (skippedDiff[kind] ?? 0) + 1;
    }
    k = e;
  }
  const easyCand = [];
  for (let x = 2; x < ops.length - 2; x++) {
    if (![-2, -1, 0, 1, 2].every((d) => ops[x + d][0] === '=')) continue;
    const i = ops[x][1]; if (ok(i)) easyCand.push({ i, word: A[i].w, line: A[i].line, offset: A[i].offset });
  }
  const R = makeRng(seed);
  const shuffled = (a) => a.map((v) => ({ v, u: R() })).sort((p, q) => p.u - q.u).map((p) => p.v);
  const out = { share, n_words: A.length, n_hard_cands: hard.length, n_easy_cands: easyCand.length, skipped_diffs: skippedDiff, hard: null, easy: null };
  for (const h of shuffled(hard)) {
    for (const tol of [1, 2]) {
      const pool = easyCand.filter((e) => Math.abs(e.word.length - h.word.length) <= tol && Math.abs(e.i - h.i) >= 6);
      if (pool.length) { out.hard = h; out.easy = shuffled(pool)[0]; out.easy_len_tol = tol; return out; }
    }
  }
  return out;
}

/** Vocabulary of a language: surface word -> { n, books }. Body lines only (bodyLines: no headers, notes or markup),
 *  and never a token next to a hyphen or break mark (a word split across lines is not a word). */
export function addVocab(vocab, text, book) {
  const lines = String(text).split('\n');
  const body = new Set(bodyLines(text));
  for (const t of tokens(text)) {
    if (!body.has(t.line) || t.w.length < 4 || !LATIN_WORD.test(t.w) || ROMAN.test(t.w)) continue;
    const s = lines[t.line], before = s[t.offset - 1] ?? ' ', after = s[t.offset + t.w.length] ?? ' ';
    if (/[-¬⸗=]/.test(before) || /[-¬⸗=]/.test(after)) continue;
    const key = t.w.replace(/ſ/g, 's');
    const v = vocab.get(key) ?? vocab.set(key, { n: 0, books: new Set() }).get(key);
    v.n++; v.books.add(book);
  }
}

/** A long-s misread kept in the vocabulary (fuiffe for fuisse): some f read as s gives a word seen more often. */
export function longSMisread(w, vocab) {
  const n = vocab.get(w)?.n ?? 0;
  for (let i = w.indexOf('f'); i >= 0; i = w.indexOf('f', i + 1)) { const alt = vocab.get(w.slice(0, i) + 's' + w.slice(i + 1)); if (alt && alt.n > n) return true; }
  return w.includes('ff') && (vocab.get(w.replace(/ff/g, 'ss'))?.n ?? 0) > n;
}

const usesLongS = (text) => (String(text).match(/ſ/g) || []).length >= 3;
const longS = (w) => w.replace(/s(?=[\p{L}])/gu, 'ſ');
const caseShape = (w) => (w === w.toUpperCase() ? 'upper' : /^\p{Lu}/u.test(w) ? 'title' : 'lower');

/**
 * The swap (the same kind at both sites, #7611 variant C widened to any word): a real word of the page's language with
 * the same ending (last 3 letters folded; 2 for a word under 5), the same case shape and a length within 1, that is not
 * on the page, not the other engine's reading, and at least 3 edits (folded) from the original and from that reading.
 * Real = seen in 3+ books of the vocabulary at least 4 times, and not a long-s misread (`longSMisread`). Long s follows the page. When no word shares a 3-letter
 * ending, a 2-letter ending is used (the same rule at both sites; the ending used is recorded).
 */
export function swapWord(o) {
  const r = swapWordEnd(o, o.word.length >= 5 ? 3 : 2);
  return r ?? (o.word.length >= 5 ? swapWordEnd(o, 2) : null);
}
function swapWordEnd({ word, rival = null, text, other, vocab, seed }, endLen) {
  const fw = fold(word), end = fw.slice(-endLen), shape = caseShape(word);
  const onPage = new Set([...tokens(text), ...tokens(other)].map((t) => t.f));
  const fr = rival ? fold(rival) : null;
  const pool = [];
  for (const [w, v] of vocab) {
    if (v.books.size < 3 || v.n < 4 || longSMisread(w, vocab)) continue;
    const f = fold(w);
    if (!f.endsWith(end) || Math.abs(w.length - word.length) > 1 || caseShape(w) !== shape || onPage.has(f)) continue;
    if (editDistance(f, fw) < 3 || (fr && editDistance(f, fr) < 3)) continue;
    pool.push(w);
  }
  if (!pool.length) return null;
  pool.sort();
  const R = makeRng(seed);
  const w = pool[Math.floor(R() * pool.length)];
  return { after: usesLongS(text) && /ſ/.test(word + text) ? longS(w) : w, pool_size: pool.length, ending: endLen };
}

/** Replace the word at (line, offset) in text. */
export function putWord(text, { line, offset, before, after }) {
  const lines = String(text).split('\n');
  if (lines[line].slice(offset, offset + before.length) !== before) throw new Error(`putWord: "${before}" not at ${line}:${offset}`);
  lines[line] = lines[line].slice(0, offset) + after + lines[line].slice(offset + before.length);
  return lines.join('\n');
}

/** The engine family of a model id (G0 = Flash-Lite, G1 = 3 Flash, G2 = 3.8 Flash; PERO a GPU engine). */
export function engineOf(model) {
  const m = String(model || '').toLowerCase();
  if (/flash-lite/.test(m)) return 'G0';
  if (/gemini-3-flash/.test(m)) return 'G1';
  if (/3\.8-flash/.test(m)) return 'G2';
  if (/pero/.test(m)) return 'pero';
  return m || null;
}
