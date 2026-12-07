/**
 * PRIOR ART: scripts/lib/longs-orthography.mjs (#5924) — the Latin long-s pass and the ONE orthographic write path
 * (assertOrthographicOnly, writeOrthographicOcr, protectedMask). Reused here for the guard, the mask and the writer;
 * its decision rule is not, because it is a Latin language model and its line gate treats English as a vernacular
 * to leave alone. scripts/lib/ocr-garble-score.mjs — a corpus lexicon for garble, not for one-letter variants.
 * scripts/lib/latin-morphology.mjs foldLongS — a matching fold, cannot decide which f is a misread ſ.
 *
 * english-longs.mjs — put the long s (ſ) back into English OCR where it was read as f (#1188).
 *
 * Printers set ſ in English until about 1800; OCR reads it as f: "reafon", "compofed", "againft". The decision is a
 * lexicon rule, measured on 30 pages against the page image (scripts/eval/experiments/2026-11-26-english-longs-1188.md):
 *
 *   a lower-case token with a non-final f is a misread ſ when
 *     - the token as printed is NOT an English word (not in attested_f, and no s-word spells it), and
 *     - exactly ONE way of turning some of its non-final f into s gives a word (s_words), and
 *     - it is not capitalised at that f (there is no capital long s), not ALL CAPS, not beside a line-end hyphen,
 *       not in a protected span (tags, image descriptions, [notes]).
 *   Then those f become ſ — or s when the page's text writes no ſ anywhere: the page keeps its own convention (the
 *   house convention is long s stored as s, ocr-long-s-retry.mjs; the agy lane often writes ſ), and a page is never
 *   left half one way, half the other. The spelling is never modernised otherwise.
 *   Every other case is 'amb' (fame/same, fit/sit) and is left for a read of the image.
 *
 * The lexicon (english-longs-lexicon.json.gz) is built from English books printed 1830 or later, when every f in the
 * type is an f, so an f-misreading cannot be counted as a word. Rebuild: scripts/audit/english-longs-lexicon.mjs.
 *
 * ſ and s are one letter, so the English modernisation made from the f-text stays right: the write goes through
 * writeOrthographicOcr with `to: 'ſs'` (f → ſ or s only, ocr.updated_at kept, page_revisions row, revert-run.mjs
 * undoes it).
 *
 * Only for books printed before LONGS_BEFORE_YEAR. In a later print an f-for-s is another OCR error (round s in the
 * type), and its fix is s, a new reading that must stamp the clock; this module does not write it.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { protectedMask, assertOrthographicOnly } from './longs-orthography.mjs';
import { catalogYear } from './catalogue-year.mjs';

export const ENGLISH_LONGS_SWEEP = 'english-longs-1188';
export const ENGLISH_LONGS_REASON = 'English long-s repair (#1188): f → ſ only where the f-spelling is not a word and one ſ-reading is; orthographic, translation unaffected';
/** The long s left English type around 1800 (US a little later). After this, an f for s is not a long s. */
export const LONGS_BEFORE_YEAR = 1830;

const LEXICON_PATH = fileURLToPath(new URL('./english-longs-lexicon.json.gz', import.meta.url));
let LEX = null;
export function lexicon() {
  if (!LEX) {
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(LEXICON_PATH)).toString('utf8'));
    LEX = { sWords: new Set(raw.s_words), attestedF: new Set(raw.attested_f), words: new Set(raw.words || []), dropcapOpeners: raw.dropcap_openers || {}, built: raw.built };
  }
  return LEX;
}

const cache = new Map();
/**
 * Verdict for one lower-case token: null (no s-reading is a word), or { kind: 'det' | 'amb', to, flips } where `to` is
 * the s-spelling of the best reading, `flips` the indices of the f that become ſ, and `options` every s-reading.
 */
export function longsVerdict(lw) {
  if (cache.has(lw)) return cache.get(lw);
  const { sWords, attestedF } = lexicon();
  const idx = [];
  for (let i = 0; i < lw.length - 1; i++) if (lw[i] === 'f') idx.push(i);
  let r = null;
  if (idx.length && idx.length <= 4) {
    const options = [];
    for (let m = 1; m < (1 << idx.length); m++) {
      const a = [...lw]; const flips = [];
      idx.forEach((k, j) => { if (m & (1 << j)) { a[k] = 's'; flips.push(k); } });
      const s = a.join('');
      if (sWords.has(s)) options.push({ s, flips });
    }
    if (options.length) {
      const fWord = attestedF.has(lw) || sWords.has(lw);
      r = { kind: !fWord && options.length === 1 ? 'det' : 'amb', to: options[0].s, flips: options[0].flips, options: options.map((o) => o.s) };
    }
  }
  cache.set(lw, r);
  return r;
}

/** True when this book's print date puts it in the long-s era. Unknown date → false (the pass does not guess). */
export function inLongsEra(book) {
  const y = catalogYear(book);
  return typeof y === 'number' && y > 1400 && y < LONGS_BEFORE_YEAR;
}

/** True for a book whose own language is English (`language`, the edition's language: language-fields.md). */
export function isEnglishBook(book) {
  return /^(en|eng|english)$/i.test(String(book?.language || '').trim());
}

/**
 * Find every long-s candidate in a text. Returns { det: [{ at, word, to }], amb: [{ at, word, options }] }; `at` is the
 * UTF-16 index of the token. Same token rules as applyEnglishLongS.
 */
export function findEnglishLongS(text) {
  const src = String(text || '');
  const mask = protectedMask(src);
  const det = [], amb = [];
  for (const m of src.matchAll(/\p{L}+/gu)) {
    const w = m[0];
    if (!w.slice(0, -1).includes('f') || mask[m.index]) continue;
    if (w.length > 1 && w === w.toUpperCase()) continue; // ALL CAPS: no long s in capitals
    const before = src.slice(Math.max(0, m.index - 4), m.index), after = src.slice(m.index + w.length, m.index + w.length + 4);
    if (/[-¬⸗=]\s*\n\s*$/.test(before) || /^[-¬⸗=]\s*\n/.test(after) || /^[\p{L}\p{M}\d]/u.test(after)) continue; // half a word
    if (w.toLowerCase().length !== w.length) continue;
    const v = longsVerdict(w.toLowerCase());
    if (!v) continue;
    // a flip may only land on a lower-case f as printed: capital F is an F
    if (v.kind === 'det' && v.flips.some((k) => w[k] !== 'f')) { amb.push({ at: m.index, word: w, options: v.options }); continue; }
    if (v.kind === 'det') det.push({ at: m.index, word: w, to: v.to, flips: v.flips });
    else amb.push({ at: m.index, word: w, options: v.options });
  }
  return { det, amb };
}

/** The letter a repair writes on this page: ſ when its text already writes ſ, else s (the house convention). */
export const pageLongSLetter = (text) => (/ſ/.test(String(text || '')) ? 'ſ' : 's');

/**
 * Apply the deterministic cases: those f become ſ (or s, pageLongSLetter), nothing else changes.
 * Returns { text, kept, letter, det, amb }.
 */
export function applyEnglishLongS(text) {
  const src = String(text || '');
  const { det, amb } = findEnglishLongS(src);
  const letter = pageLongSLetter(src);
  if (!det.length) return { text: src, kept: 0, letter, det, amb };
  const out = src.split('');
  let kept = 0;
  for (const h of det) for (const k of h.flips) { out[h.at + k] = letter; kept++; }
  const next = out.join('');
  assertOrthographicOnly(src, next, { to: 'ſs' });
  return { text: next, kept, letter, det, amb };
}
