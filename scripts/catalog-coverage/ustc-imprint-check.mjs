/**
 * The imprint half of the USTC edition rule (#1796): turn a judge's reading of
 * OUR title page or colophon into `ustc_match.imprint_check`, and say whether
 * that check lets a year-matched number stand at edition scope.
 *
 * Why it exists: a year match is not an edition match. The 60-book check of
 * stored numbers (#1685) found three books with the catalogue's year and another
 * printer or place. So the judge must copy the place and printer words off the
 * page, and a reading counts only when those words are in the page text the
 * judge was given: a model asked for a quote it cannot find will write one.
 *
 * It also chooses WHICH leaves the judge reads (`pickLeaves`): a reading can
 * only be as good as the leaves shown, and a title page that is not shown is a
 * book stored unverified for no reason.
 *
 * Pure functions, no I/O: imported by ustc-edition-link.mjs and by
 * tests/unit/ustc-imprint-check.test.ts, which also pins `imprintAllowsEdition`
 * to `ustcEditionLink()` in src/lib/edition-key.ts (the rule that stamps
 * `edition_external_ids.ustc_scope`). Change the two together.
 */

import { proseOf } from '../lib/leaf-alignment.mjs';
import { sourceProse } from '../lib/block-drift.mjs';

/** How many leaves from each end of the book the linker fetches for `pickLeaves`. */
export const FRONT_LEAVES = 20;
export const BACK_LEAVES = 8;

/**
 * Choose the leaves the judge reads. `front` and `back` are page rows
 * (`{ page_number, ocr: { data } }`) in page order: the first leaves of the book
 * and its last ones (they may overlap in a short book).
 *
 * A scan opens with a binding, endpapers and shelfmark leaves, and OCR writes a
 * description of each (`<image-desc>`, `<meta>`), so "has 60 characters of OCR"
 * is true of a marbled endpaper. Counting that way, the five leaves shown were
 * the cover and the endpapers in 52 of 452 books of the #1804 gate, and the
 * title page, though OCR had tagged it, was never read (Postel, *Sacrarum
 * apodixeon*, 1543: title page on leaf 7, leaves 1 to 5 shown). So:
 *   1. a leaf OCR tagged as a title page is always shown (the first two);
 *   2. the rest are the first leaves with PRINTED words on them, markup aside;
 *   3. at the back, a leaf tagged as a colophon, then the last leaves with words.
 * Leaves come back in page order as `{ n, text }`, text being the OCR as stored.
 */
export function pickLeaves(front, back = [], { frontMax = 5, backMax = 3 } = {}) {
  const read = (p) => ({ n: p.page_number, text: String(p.ocr?.data ?? ''), ...proseOf(p.ocr?.data) });
  const words = (l) => !l.blank && l.prose.replace(/\s+/g, '').length >= 40;
  const F = front.map(read).filter((l) => l.text.trim());
  const chosen = new Map(F.filter((l) => /^title/.test(l.tag ?? '')).slice(0, 2).map((l) => [l.n, l]));
  for (const l of F) { if (chosen.size >= frontMax) break; if (words(l)) chosen.set(l.n, l); }
  const B = back.map(read).filter((l) => l.text.trim() && !chosen.has(l.n));
  const tail = new Map(B.filter((l) => l.tag === 'colophon').slice(-1).map((l) => [l.n, l]));
  for (const l of [...B].reverse()) { if (tail.size >= backMax) break; if (words(l)) tail.set(l.n, l); }
  return [...chosen.values(), ...tail.values()].sort((a, b) => a.n - b.n).map(({ n, text }) => ({ n, text }));
}

/** Early-modern spelling folds, letters of any script kept, everything else dropped. */
export function foldLetters(s) {
  return String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/ſ/g, 's').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
    .replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^\p{L}]/gu, '');
}

/**
 * Is the quoted wording in the page text? Spaces, line breaks, hyphens and
 * punctuation are ignored on both sides, so a word broken across two lines
 * still matches. Fewer than four letters is not a quote.
 */
export function quoteInText(quote, text) {
  const q = foldLetters(quote);
  return q.length >= 4 && foldLetters(text).includes(q);
}

/**
 * The same question over the leaves the judge was shown (`[{ n, text }]`): the
 * quote must stand on ONE leaf, and when the judge named the leaf, on that one.
 * A place word that only turns up somewhere else in the eight leaves (a
 * dedication, a privilege, a second work bound in) is not the imprint the judge
 * said it read. Returns the leaf number, or null.
 */
export function quoteLeaf(quote, leaves, named = null) {
  const on = leaves.filter((l) => quoteInText(quote, l.text)).map((l) => l.n);
  if (!on.length) return null;
  if (named == null || !leaves.some((l) => l.n === named)) return on[0];
  return on.includes(named) ? named : null;
}

const STATES = new Set(['agrees', 'differs', 'not_on_page']);

/**
 * A modern library cover sheet or digitisation slip (e-rara, BSB/MDZ) prints the
 * catalogue's place, year and sometimes printer. A quote read off one repeats a
 * catalogue; it is not our imprint (#1804: two of the gate's 17 place-only rows
 * quoted one). Only words a cover sheet carries and an early leaf never does:
 * NOT "Google" (the "Digitized by Google" watermark is on every leaf), NOT
 * "Staatsbibliothek" (the BSB ownership stamp is on the real title page) and NOT
 * "Early European Books" (its footer is on every leaf) — in the gate those three
 * flagged five real title pages.
 */
const COVER_SHEET = /e-rara\.ch|urn:nbn|persistent link|nutzungsbedingungen|terms of use|digitalisierungszentrum|visual library|dieses digitalisat|this digital copy/i;
export function isCoverSheet(text) {
  return COVER_SHEET.test(String(text ?? ''));
}

/**
 * `v` is the judge's parsed JSON; `shown` is what it was shown: the leaves as
 * `[{ n, text }]` (or one string, for a caller with no leaf numbers).
 *   agrees + quote found on the named leaf → agrees
 *   agrees + quote missing or not there    → unconfirmed (not evidence)
 * The quote is looked for in the leaf's PRINTED text (sourceProse: the OCR's
 * <insert>, <margin>, <note>, <meta>, <image-desc>, <vocab> blocks removed). A
 * librarian's pencil attribution under a bookplate ("[Augsburg: Johann
 * Froschauer, um 1500.]", #1804 gate) repeats a catalogue; it is not our imprint.
 *   differs                                → differs (kept even without a quote: it only ever withholds)
 *   anything else                          → not_on_page
 */
export function imprintCheck(v, shown) {
  const raw = typeof shown === 'string' ? [{ n: null, text: shown }] : shown ?? [];
  const leaves = raw.map((l) => ({ n: l.n, text: sourceProse(l.text) }));
  const named = Number.isFinite(+v?.leaf) && v?.leaf != null ? +v.leaf : null;
  const one = (state, quote) => {
    const s = STATES.has(state) ? state : 'not_on_page';
    if (s !== 'agrees') return s;
    if (!leaves.some((l) => quoteInText(quote, l.text))) return 'unconfirmed';
    if (typeof shown === 'string') return 'agrees';
    const at = quoteLeaf(quote, leaves, named);
    if (at == null) return 'unconfirmed';
    return isCoverSheet(raw.find((l) => l.n === at)?.text) ? 'unconfirmed' : 'agrees';
  };
  const str = (x) => (x == null || x === '' ? null : String(x).slice(0, 200));
  return {
    place: one(v?.place, v?.page_place),
    printer: one(v?.printer, v?.page_printer),
    place_on_page: str(v?.page_place),
    printer_on_page: str(v?.page_printer),
    year_on_page: str(v?.page_year),
    leaf: named,
  };
}

const ROMAN = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 };

/** Mirrors pageYear() in src/lib/edition-key.ts: the year a quoted date prints, or null (chronograms, Hebrew dates, out of range). */
export function pageYear(s) {
  const t = String(s ?? '');
  const ok = (y) => (y >= 1400 && y <= 1799 ? y : null);
  const digits = t.match(/\b1\s?[4-7]\s?\d\s?\d\b/);
  if (digits) return ok(parseInt(digits[0].replace(/\s/g, ''), 10));
  // Early printers' forms: CIↃ = M and IↃ = D (as Ɔ, Ↄ or ɔ, I or l), ∞ = M, lower case, j for a final i.
  const norm = t.replace(/[Ↄↄɔ]/g, 'Ɔ').replace(/[Cc][Il]Ɔ/g, 'M').replace(/[Il]Ɔ/g, 'D').replace(/∞/g, 'M').toUpperCase().replace(/J/g, 'I');
  const toks = norm.split(/\s+/).map((w) => w.replace(/[.,;:]/g, '')).filter(Boolean);
  const tail = [];
  for (let i = toks.length - 1; i >= 0 && /^[MDCLXVI]+$/.test(toks[i]); i--) tail.unshift(toks[i]);
  const r = tail.join('').replace(/^[^M]*/, ''); // a year from 1400 on starts at M ("A. C. M. D. C. XCIII")
  if (!r) return null;
  // A run of a smaller numeral before a larger one is subtracted whole: IIX = 8, XXXC = 70.
  let y = 0;
  for (let i = 0; i < r.length;) {
    let j = i; while (r[j] === r[i]) j++;
    const run = ROMAN[r[i]] * (j - i), next = ROMAN[r[j]] ?? 0;
    y += ROMAN[r[i]] < next ? -run : run; i = j;
  }
  return ok(y);
}

/**
 * Mirrors the imprint clause of ustcEditionLink(): the printer agrees, neither
 * place nor printer differs (a place alone never promotes, #1804), a year the
 * page prints equals the USTC year, and a printer read without the place has the
 * year beside it (#1804 step 4: a title page printing M.DC.VIII passed as the
 * 1603 record, and a publisher's advertisement leaf passed as an imprint).
 */
export function imprintAllowsEdition(check, ustcYear = null) {
  if (!check) return false;
  if (check.twin_sn != null && check.twin_sn !== '') return false;
  if (check.place === 'differs' || check.printer !== 'agrees') return false;
  const printed = pageYear(check.year_on_page);
  if (printed != null && ustcYear != null && printed !== ustcYear) return false;
  if (check.place !== 'agrees' && printed == null) return false;
  return true;
}

const words = (s) => new Set(String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/ſ/g, 's').replace(/v/g, 'u').replace(/j/g, 'i').split(/[^\p{L}]+/u).filter((w) => w.length >= 4));

/**
 * The sn of another candidate the imprint cannot tell from the chosen one: same
 * year, same place, same printer (both folded; two empty printers count as the
 * same) and titles sharing at least 80% of their words. USTC holds duplicate
 * records and issues that differ only below the title page; when our title page
 * fits two records equally, it verifies neither pick (#1804). Null when none.
 */
export function twinOf(chosen, candidates) {
  if (!chosen) return null;
  const a = words(chosen.title);
  for (const o of candidates ?? []) {
    if (o.sn === chosen.sn || o.year !== chosen.year) continue;
    if (foldLetters(o.place) !== foldLetters(chosen.place) || foldLetters(o.printer_1) !== foldLetters(chosen.printer_1)) continue;
    const b = words(o.title); let both = 0; for (const w of a) if (b.has(w)) both++;
    const union = a.size + b.size - both;
    if (union && both / union >= 0.8) return o.sn;
  }
  return null;
}

/**
 * The scope `apply` expects the stamp to give a planned row. `bookYear` is our
 * record's year, `ustcYear` the candidate's. Edition needs the same year (±1 is
 * accepted for storing the number, not for trusting it) and the imprint check.
 */
export function expectedScope({ bookYear, ustcYear, check }) {
  return bookYear != null && bookYear === ustcYear && imprintAllowsEdition(check, ustcYear) ? 'edition' : 'unverified';
}

/**
 * What `apply --stored` does with a judged row whose book already carries a
 * number (#1804 step 4). The stored number sits among the candidates unmarked,
 * so the judge's pick is a fresh vote, never a confirmation asked for.
 *   confirm  same_edition, the stored number, year within one
 *   replace  same_edition, ANOTHER number, year within one
 *   keep     anything else: the number stays, the verdict is recorded
 * `scope` is what the stamp should then give; a kept number stays unverified.
 */
export function storedOutcome(r) {
  const c = r?.verdict === 'same_edition' ? (r.candidates ?? []).find((x) => String(x.sn) === String(r.sn)) : null;
  const yearOk = !!c && !(r.year && Math.abs(c.year - r.year) > 1);
  if (!yearOk) return { outcome: 'keep', c: null, check: null, scope: 'unverified' };
  const twin = twinOf(c, r.candidates);
  const check = r.imprint_check ? { ...r.imprint_check, ...(twin != null ? { twin_sn: twin } : {}) } : null;
  const outcome = String(r.sn) === String(r.stored_sn) ? 'confirm' : 'replace';
  return { outcome, c, check, scope: expectedScope({ bookYear: r.year ?? null, ustcYear: c.year, check }) };
}

/** A long title page puts its imprint at the foot: keep the head and the foot of a long leaf. */
export function headAndFoot(s, head = 900, foot = 700) {
  const t = String(s ?? '');
  return t.length <= head + foot + 20 ? t : `${t.slice(0, head)}\n[…]\n${t.slice(-foot)}`;
}
