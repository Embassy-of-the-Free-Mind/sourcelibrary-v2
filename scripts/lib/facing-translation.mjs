/**
 * Scripts-side twin of `src/lib/facing-translation.ts` (#8321): which leaves of
 * a facing-page edition (a Loeb: original on the left, the published English on
 * the right) pair with each other.
 *
 * PRIOR ART: src/lib/facing-translation.ts — the request-path original; a node
 * script cannot import TS, so the pairing rule is re-stated here on top of
 * english-original-text.mjs's isEnglishOriginalPage (itself the twin of
 * src/lib/english-page-language.ts). `tests/unit/facing-translation.test.ts`
 * pins the two sides together — change both at once.
 */
import { stripEditorialWrappers } from './strip-editorial-wrappers.mjs';
import { isEnglishOriginalPage } from './english-original-text.mjs';
import { BOILERPLATE_RE } from './english-source-detect.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';

/** The rule name stored in `books.facing_translation.pairing`. */
export const FACING_PAIRING_RULE = 'next-leaf-consecutive-printed';

/** A leaf with less body text than this is a blank, a plate or a half-title. */
export const MIN_LEAF_BODY_CHARS = 200;

/** The leaf's body: the OCR with its tag envelope (and every tagged block) removed. */
function leafBody(ocrData) {
  // The quotable text: envelope and wrapper blocks gone, page marks kept (a few characters).
  return stripEditorialWrappers(String(ocrData || '')).replace(/\s+/g, ' ').trim();
}

/**
 * What a leaf of a facing-page edition is: `translation` (the printed English),
 * `original` (Greek/Latin text), or null (blank, boilerplate, too short to say).
 */
export function leafRole(ocrData) {
  const body = leafBody(ocrData);
  if (body.length < MIN_LEAF_BODY_CHARS) return null;
  if (isEnglishOriginalPage(ocrData)) return 'translation';
  if (BOILERPLATE_RE.test(body)) return null;
  return 'original';
}

/**
 * The arabic page number printed on the leaf: the fitted `printed_page.label`
 * (#4291) when present, else the OCR's own `<page-num>`. Null for roman
 * numerals, folio labels and leaves with no number.
 */
export function printedNumber(page) {
  const label = page?.printed_page?.label;
  if (typeof label === 'string' && /^\d+$/.test(label.trim())) return Number(label.trim());
  if (page?.printed_page) return null; // the fitter spoke and it is not arabic
  const m = String(page?.ocr?.data || '').match(/<page-num>\s*(\d+)\s*<\/page-num>/i);
  return m ? Number(m[1]) : null;
}

/**
 * Does `original` face `next`? The rule in FACING_PAIRING_RULE: the next leaf
 * in scan order, an English leaf, whose printed number is one more.
 */
export function isFacingPair(original, next) {
  if (!original || !next) return false;
  if (next.page_number !== original.page_number + 1) return false;
  if (leafRole(original.ocr?.data) !== 'original') return false;
  if (leafRole(next.ocr?.data) !== 'translation') return false;
  const a = printedNumber(original);
  const b = printedNumber(next);
  return a !== null && b !== null && b === a + 1;
}

/** Is this book flagged as carrying a published facing translation? */
export function hasPublishedFacingTranslation(book) {
  return book?.facing_translation?.source === 'published';
}

/** The census thresholds (#8321): see scripts/maintenance/loeb-facing-census.mjs. */
export const FACING_CENSUS = { MIN_LEAVES: 20, MIN_PAIR_SHARE: 0.6, MIN_YEAR: 1912, MAX_YEAR: 1930, SPREAD_SHARE: 0.3 };

/** The distinct arabic numbers in a transcription's `<page-num>` tags. */
function pageNumsInOcr(ocrData) {
  const nums = new Set();
  for (const m of String(ocrData || '').matchAll(/<page-num>\s*(\d+)\s*<\/page-num>/gi)) nums.add(Number(m[1]));
  return nums;
}

/**
 * The census of one book's leaves, in page order ({ page_number, ocr, printed_page?, image_width?, image_height? }):
 * the counts, whether the book is stored as two-page SPREADS (landscape frames or two printed numbers on a frame), and
 * `facing` (a facing-page edition: ≥ MIN_LEAVES originals, English leaves and pairs, the pairs covering
 * ≥ MIN_PAIR_SHARE of the smaller side, and not spreads). The one rule loeb-facing-census.mjs flags by and
 * split-swap.mjs --facing-edition swaps by (#1256), so a book the swap lets in without English is one the census flags.
 */
export function facingCensus(pages) {
  const { MIN_LEAVES, MIN_PAIR_SHARE, SPREAD_SHARE } = FACING_CENSUS;
  let original = 0, translation = 0, pairs = 0, pairsOnVerso = 0, reversePairs = 0;
  let measured = 0, landscape = 0, twoNumbered = 0, numbered = 0;
  for (const p of pages) {
    const w = Number(p.image_width), h = Number(p.image_height);
    if (w > 0 && h > 0) { measured++; if (w > h) landscape++; }
    const nums = pageNumsInOcr(p.ocr?.data);
    if (nums.size) numbered++;
    if (nums.size >= 2) twoNumbered++;
  }
  const landscapeShare = measured ? landscape / measured : 0;
  const twoNumberShare = numbered ? twoNumbered / numbered : 0;
  const spreads = landscapeShare >= SPREAD_SHARE || twoNumberShare >= SPREAD_SHARE;
  const roles = pages.map((p) => leafRole(p.ocr?.data));
  for (let i = 0; i < pages.length; i++) {
    if (roles[i] === 'original') original++;
    if (roles[i] === 'translation') translation++;
    if (i + 1 < pages.length) {
      if (isFacingPair(pages[i], pages[i + 1])) {
        pairs++;
        if (printedNumber(pages[i]) % 2 === 0) pairsOnVerso++;
      }
      // English-first editions would pair the other way; measured, never flagged.
      else if (roles[i] === 'translation' && roles[i + 1] === 'original'
        && pages[i + 1].page_number === pages[i].page_number + 1) {
        const a = printedNumber(pages[i]); const b = printedNumber(pages[i + 1]);
        if (a !== null && b === a + 1) reversePairs++;
      }
    }
  }
  const pairShare = Math.min(original, translation) ? pairs / Math.min(original, translation) : 0;
  const facing = !spreads && original >= MIN_LEAVES && translation >= MIN_LEAVES && pairs >= MIN_LEAVES
    && pairShare >= MIN_PAIR_SHARE;
  return {
    original_leaves: original, english_leaves: translation, pairs, pairs_on_verso: pairsOnVerso, reverse_pairs: reversePairs,
    pair_share: Math.round(pairShare * 100) / 100,
    frames_measured: measured, landscape_share: Math.round(landscapeShare * 100) / 100,
    two_number_share: Math.round(twoNumberShare * 100) / 100, spreads, facing,
  };
}

/** A facing edition the census flags: `facing`, and published MIN_YEAR..MAX_YEAR (US public domain). */
export function facingEligible(census, year) {
  return !!census?.facing && year !== null && year >= FACING_CENSUS.MIN_YEAR && year <= FACING_CENSUS.MAX_YEAR;
}

/** The year the edition was published: `year`, else the first 4-digit run in `published`. */
export function publicationYear(book) {
  const y = Number(book?.year);
  if (Number.isInteger(y) && y > 1400 && y < 2100) return y;
  const m = String(book?.published ?? '').match(/\b(1[5-9]\d\d|20\d\d)\b/);
  return m ? Number(m[1]) : null;
}

/**
 * The translator of a Loeb, read from its own title page (#1256 follow-up c): "WITH AN ENGLISH TRANSLATION BY" and
 * the name on that line or the next, from the OCR of the first TITLE_PAGE_SCAN leaves. Returns the name in title case
 * without its degrees ("HERBERT WEIR SMYTH, Ph.D." → "Herbert Weir Smyth"), or null when no title page says it.
 * Never `prior_translation`: that record is an EARLIER translation of the work (Whiston on the Loeb Josephus II,
 * Goodwin on Moralia 2, Rawlinson on Herodotus), and a facing flag credits the English printed beside the original.
 */
export const TITLE_PAGE_SCAN = 30;
// Upper case only: a title page sets it in capitals, and an introduction's "translated by Letta-Visconti-Arese" must
// not be read as the Loeb's credit.
const TRANSLATED_BY = /\b(?:ENGLISH\s+TRANSLATION|TRANSLATED)\s+BY\b[\s:]*/;
// A half-title or cover sets "Translated by" alone on its line, with the name on the next.
const TRANSLATED_BY_LINE = /^translated by:?$/i;
const DEGREE = /^(?:ph\.?\s*d|m\.?\s*a|b\.?\s*a|a\.?\s*m|ll\.?\s*d|d\.?\s*lit+|litt?\.?\s*d|m\.?\s*d|f\.?\s*b\.?\s*a|f\.?\s*r\.?\s*s|d\.?\s*d|d\.?\s*phil|hon|sc\.?\s*d|bart|k\.?\s*c\.?\s*b)\.?$/i;
// "SMYTH" → "Smyth", "DR." → "Dr.", "ST." → "St."; an initial ("A.") stays.
const titleCase = (w) => (/^[A-Z][A-Z'’.-]+$/.test(w) && !/^[A-Z]\.$/.test(w) ? w[0] + w.slice(1).toLowerCase().replace(/([-'’])(\p{L})/gu, (_, s, c) => s + c.toUpperCase()) : w);

export function titlePageTranslator(pages) {
  const leaves = (pages || []).filter((p) => typeof p?.page_number === 'number' && p.page_number >= 0 && p.page_number <= TITLE_PAGE_SCAN)
    .sort((a, b) => a.page_number - b.page_number);
  for (const p of leaves) {
    const lines = stripMarkupTags(String(p.ocr?.data || '').replace(/<\/?(?:small|sup|sub|i|b|em|strong)>/g, '')).replace(/[#*_]+/g, ' ')
      .split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(TRANSLATED_BY) || (TRANSLATED_BY_LINE.test(lines[i]) ? { index: 0, 0: lines[i] } : null);
      if (!m) continue;
      let rest = lines[i].slice(m.index + m[0].length).trim();
      for (let j = i + 1; !rest && j < Math.min(lines.length, i + 4); j++) rest = lines[j];
      const name = cleanName(rest);
      if (name) return name;
    }
  }
  return null;
}

function cleanName(raw) {
  const parts = String(raw || '').split(/\s*,\s*/);
  const keep = [];
  // The name ends at the first part that opens with a degree ("Ph.D.", "Bart."); an OCR insert after it is dropped too.
  for (const part of parts) { if (!part || DEGREE.test(part.split(' ')[0])) break; keep.push(part); }
  const words = keep.join(', ').replace(/[.,;:]+$/, '').split(' ').filter(Boolean);
  // "DR. E. T. WITHINGTON": the title, not the name
  if (/^(?:Dr|Prof|Rev)\.?$/i.test(words[0] || '')) words.shift();
  const name = words.map(titleCase).join(' ').replace(/,?\s+(?:Ph|Litt?|Ll|M|B|D)\.?\s*[A-Z]?\.?$/i, '');
  // A name: 2–6 words, letters, initials and the particles of a name; nothing that reads as a line of the page.
  if (words.length < 2 || words.length > 6 || /\d/.test(name) || !/^[\p{L}][\p{L}.'’ -]*$/u.test(name)) return null;
  if (/\b(?:volumes?|introduction|notes?|london|cambridge|press|heinemann|putnam)\b/i.test(name)) return null;
  return name;
}
