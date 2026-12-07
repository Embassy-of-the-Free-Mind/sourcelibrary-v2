// PRIOR ART: scripts/eval/judge-planted-sites-578/lib.mjs (fold, tokens, align, editDistance, ortho, disagreementKind,
// siteable, addVocab, longSMisread, swapWord, putWord: imported unchanged; `siteable` was only made an export). Its
// swapWord is the FAR plant. It has no plant that stays NEAR the printed word, and no table of the letter shapes engines
// confuse: searched scripts/eval/INDEX.md (lib/ table: "confusion", "glyph", "near", "plant") and
// scripts/eval/lib/plant-ocr-errors.mjs (its OCR-shaped character noise makes non-words, not real words), and
// scripts/eval/judge-calibration-7263/lib.mjs plantGraded (random OCR confusions to reach a CER band, not one real word).
/**
 * #624 helpers: the confusion table (which letter shapes model reads swap against a human transcription), the NEAR
 * plant drawn along it (a real word 1 or 2 edits from the printed one), and the TRANSPLANT site (a model's actual
 * one-word misreading of the page).
 */
import { fold, tokens, align, editDistance, ortho, disagreementKind, siteable, longSMisread } from '../judge-planted-sites-578/lib.mjs';
import { bodyLines } from '../lib/plant-ocr-errors.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const LETTERS = /^[a-zà-ÿ]*$/u;
const LATIN_WORD = /^[\p{Script=Latin}\p{M}]+$/u;
const ROMAN = /^[ivxlcdmj]+$/i;

/** The differing middle of two folded words, after the common prefix and suffix are stripped: [a, b] or null. A chunk
 *  pair is a CONFUSION when each side is at most 2 letters and not both empty ("rn"/"m", "s"/"f", "u"/"n", "e"/""). */
export function chunkOf(a, b) {
  if (a === b) return null;
  let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const x = a.slice(p, a.length - s), y = b.slice(p, b.length - s);
  if (x.length > 2 || y.length > 2 || !LETTERS.test(x) || !LETTERS.test(y)) return null;
  return [x, y];
}
/** The undirected key of a confusion (sorted so s|f and f|s are one row). */
export const pairKey = (x, y) => (x <= y ? `${x}|${y}` : `${y}|${x}`);

/** One-word-against-one-word substitutions between a reference (gold) and a read, body lines of the reference only. */
export function substitutions(ref, read) {
  const A = tokens(ref), B = tokens(String(read).replace(/<<<BEGIN>>>|<<<END>>>/g, ''));
  const body = new Set(bodyLines(ref));
  const ops = align(A, B), out = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k][0] === '=') { k++; continue; }
    let e = k; while (e < ops.length && ops[e][0] !== '=') e++;
    const del = ops.slice(k, e).filter((o) => o[0] === '-'), ins = ops.slice(k, e).filter((o) => o[0] === '+');
    if (del.length === 1 && ins.length === 1 && k > 0 && e < ops.length && body.has(A[del[0][1]].line)) out.push({ i: del[0][1], j: ins[0][2], a: A[del[0][1]], b: B[ins[0][2]] });
    k = e;
  }
  return { A, B, ops, subs: out };
}

/** Add one word pair (printed, read) to a confusion table when the two differ in letters on the leaf (not an
 *  orthographic variant, not an abbreviation against its expansion) by one chunk of up to 2 letters a side. */
export function addConfusion(table, printed, read, source) {
  if (printed.length < 3 || read.length < 3 || !LATIN_WORD.test(printed) || !LATIN_WORD.test(read)) return false;
  const kind = disagreementKind(printed, read);
  if (kind !== 'letters' && kind !== 'word') return false;
  const c = chunkOf(fold(printed), fold(read)); if (!c) return false;
  const k = pairKey(...c), row = table[k] ??= { n: 0, by: {} };
  row.n++; row.by[source] = (row.by[source] ?? 0) + 1;
  return true;
}

/** The confusions the brief names, kept in the table at weight >= 1 even if this data shows none: long s read as l or
 *  f (folded, s|l and s|f), u/n, c/e, rn/m. */
export const NAMED = ['f|s', 'l|s', 'n|u', 'c|e', 'm|rn'];
export const MIN_COUNT = 2;   // a pair seen once in the data is not a confusion; a named one stays at weight >= 1

/** The planting weights: { 'x|y': w } for pairs seen MIN_COUNT+ times, plus the named ones. */
/** Pairs that are a spelling convention, not a letter shape (Actenstück / Aktenstück): never planted. */
export const CONVENTION = ['c|k'];
export function plantWeights(table) {
  const w = {};
  for (const [k, r] of Object.entries(table)) if (r.n >= MIN_COUNT && !CONVENTION.includes(k)) w[k] = r.n;
  for (const k of NAMED) w[k] = Math.max(w[k] ?? 0, 1);
  return w;
}

/** All folded strings one table SUBSTITUTION away from folded `f` (a letter shape read as another: both sides of the
 *  pair non-empty; an inserted or dropped letter is not planted, since our corpus vocabulary is full of truncated line
 *  fragments that such a step would hit): [{ s, w, pair, lo, hi }], lo..hi the changed range of the new string. */
function oneStep(f, weights) {
  const out = [];
  for (const [k, w] of Object.entries(weights)) {
    const [x, y] = k.split('|'); if (!x || !y) continue;
    for (const [from, to] of [[x, y], [y, x]])
      for (let i = f.indexOf(from); i >= 0; i = f.indexOf(from, i + 1)) out.push({ s: f.slice(0, i) + to + f.slice(i + from.length), w, pair: k, i, from, lo: i, hi: i + to.length });
  }
  return out;
}

/** The fold index of a vocabulary: folded form -> { surface, n, books } of its commonest surface form. 578's real-word
 *  rule (3+ books, 4+ times, not a long-s misread) by default; NEAR plants use a stricter one (NEAR_REAL). */
export const NEAR_REAL = { minBooks: 5, minN: 8 };
export function foldIndex(vocab, { minBooks = 3, minN = 4 } = {}) {
  const idx = new Map();
  for (const [w, v] of vocab) {
    if (v.books.size < minBooks || v.n < minN || longSMisread(w, vocab)) continue;
    const f = fold(w), cur = idx.get(f);
    if (!cur || v.n > cur.n) idx.set(f, { surface: w, n: v.n, books: v.books.size });
  }
  return idx;
}

const caseShape = (w) => (w === w.toUpperCase() ? 'upper' : /^\p{Lu}/u.test(w) ? 'title' : 'lower');
const toShape = (w, shape) => (shape === 'title' ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : shape === 'upper' ? w.toUpperCase() : w.toLowerCase());
const usesLongS = (text) => (String(text).match(/ſ/g) || []).length >= 3;
const longS = (w) => w.replace(/s(?=[\p{L}])/gu, 'ſ');

/**
 * The NEAR plant for `word`: a real word (in the NEAR fold index: 5+ books, 8+ times, not a long-s misread) reached by
 * one or two non-overlapping table substitutions, 1 or 2 edits (folded) from the printed word, not an orthographic variant of it (`ortho`), not on
 * the page or in the model read, same case shape. Drawn at random weighted by the confusion counts (seeded).
 * Returns { after, pairs, ed, pool_size } or null.
 */
export function nearWord({ word, text, read, idx, weights, seed }) {
  const fw = fold(word), shape = caseShape(word);
  const onPage = new Set([...tokens(text), ...tokens(read)].map((t) => t.f));
  const cands = new Map();
  const add = (s, w, pairs) => {
    if (s === fw || onPage.has(s) || !idx.has(s)) return;
    const ed = editDistance(s, fw); if (ed < 1 || ed > 2) return;
    const surf = idx.get(s).surface;
    if (ortho(surf) === ortho(word) || caseShape(surf) === 'upper' && shape !== 'upper') return;
    const c = cands.get(s) ?? cands.set(s, { s, w: 0, pairs, ed, surface: surf }).get(s);
    c.w += w;
  };
  for (const a of oneStep(fw, weights)) {
    add(a.s, a.w, [a.pair]);
    // a second confusion elsewhere in the word (never overlapping the first: two steps on one letter make a pair the
    // table does not have); two confusions weigh less
    for (const b of oneStep(a.s, weights)) if (b.i + b.from.length <= a.lo || b.i >= a.hi) add(b.s, a.w * b.w / 10, [a.pair, b.pair]);
  }
  const pool = [...cands.values()].sort((p, q) => (p.s < q.s ? -1 : 1));
  if (!pool.length) return null;
  const R = makeRng(seed), tot = pool.reduce((s, c) => s + c.w, 0);
  let u = R() * tot, pick = pool[pool.length - 1];
  for (const c of pool) { u -= c.w; if (u <= 0) { pick = c; break; } }
  let after = toShape(pick.surface, shape);
  if (usesLongS(text) && /ſ/.test(word + text)) after = longS(after);
  return { after, pairs: pick.pairs, ed: pick.ed, pool_size: pool.length };
}

/** Is a word a usable site: body line, siteable (578), aligned equal to the read with both neighbours each side equal. */
export function agreedSites(text, read) {
  const lines = String(text).split('\n'), body = new Set(bodyLines(text));
  const A = tokens(text), B = tokens(String(read).replace(/<<<BEGIN>>>|<<<END>>>/g, ''));
  const ops = align(A, B);
  const lfl = new Map();
  for (const t of A) { const fl = lfl.get(t.line); if (!fl) lfl.set(t.line, [t.offset, t.offset]); else fl[1] = t.offset; }
  const ok = (i) => body.has(A[i].line) && siteable(A[i], lines, lfl);
  const eq = [];
  for (let x = 2; x < ops.length - 2; x++) {
    if (![-2, -1, 0, 1, 2].every((d) => ops[x + d][0] === '=')) continue;
    const i = ops[x][1]; if (ok(i)) eq.push({ i, word: A[i].w, line: A[i].line, offset: A[i].offset });
  }
  return { A, B, ops, eq, ok, lines, lfl };
}

/** A medieval abbreviation sign or a superscript/small-capital form in a raw word (cruceꝫ, deniꝙ, venditꝰ, ɔc, Mᵐᵉ,
 *  Dᴇᴜᴍ): 578's disagreementKind lets letter-class signs through, so a TRANSPLANT checks for them itself. */
const ABBR = /[\uA730-\uA7FF\u0254\u1D00-\u1DBF\u02B0-\u02FF\u0303-\u0305\u0363-\u036f\u2070-\u209F]/u;   // tilde, macron, overline and combining small letters; not acute, grave, circumflex or umlaut
/** Spelling conventions 578's ortho does not fold: French oi/ai (étoit / était), c/k (Actenstück / Aktenstück). */
export const convention = (a, b) => { const f = (w) => ortho(w).replace(/oi/g, 'ai').replace(/c/g, 'k'); return f(a) === f(b); };
/** A TRANSPLANT site may be a line's first or last word (the brief excludes the first and last printed LINE, not
 *  words); otherwise as 578's siteable: 4+ letters, not a Roman numeral, not all capitals, Latin script, not touching a
 *  hyphen, digit, bracket or abbreviation stop. */
function transplantable(t, lines) {
  if (t.w.length < 4 || ROMAN.test(t.w) || t.w === t.w.toUpperCase() || !LATIN_WORD.test(t.w)) return false;
  const s = lines[t.line], before = s[t.offset - 1] ?? ' ', after = s[t.offset + t.w.length] ?? ' ';
  return !/[-¬⸗=\d[\]()&*'’]/.test(before) && !/[-¬⸗=\d[\]()&*'’.]/.test(after);
}

/**
 * TRANSPLANT sites: a body word of the reference where the read differs by one word against one word, the reference
 * word is transplantable, the read's word is a real word (fold index) of 3+ letters with no abbreviation sign on either
 * side, and the difference is in letters on the leaf (`disagreementKind` letters or word, and not a `convention`).
 * Case-only and punctuation-only differences never show (tokens are letters, folded).
 */
export function transplantSites(text, read, idx) {
  const lines = String(text).split('\n');
  const { subs } = substitutions(text, read);
  const out = [], skipped = {};
  const skip = (k) => { skipped[k] = (skipped[k] ?? 0) + 1; };
  for (const s of subs) {
    const rw = s.b.w;
    if (ABBR.test(s.a.w.normalize('NFD')) || ABBR.test(rw.normalize('NFD'))) { skip('abbreviation'); continue; }
    if (!transplantable(s.a, lines)) { skip('not_siteable'); continue; }
    if (rw.length < 3 || ROMAN.test(rw) || !LATIN_WORD.test(rw)) { skip('read_word_shape'); continue; }
    const kind = disagreementKind(s.a.w, rw);
    if (kind !== 'letters' && kind !== 'word') { skip(kind); continue; }
    if (convention(s.a.w, rw)) { skip('orthographic'); continue; }
    if (!idx.has(fold(rw))) { skip('not_a_word'); continue; }
    out.push({ i: s.i, word: s.a.w, after: rw, line: s.a.line, offset: s.a.offset, kind, ed: editDistance(fold(s.a.w), fold(rw)) });
  }
  return { sites: out, skipped };
}

/** English function words (langOf in judge-planted-7611 knows Latin, German and French only). */
const EN = /^(the|and|of|to|that|is|in|it|with|for|was|which|not|be|this|by|his|as|but|are|have)$/;
export const englishShare = (text) => { const w = String(text).toLowerCase().match(/\p{L}+/gu) || []; return w.length ? w.filter((x) => EN.test(x)).length / w.length : 0; };
