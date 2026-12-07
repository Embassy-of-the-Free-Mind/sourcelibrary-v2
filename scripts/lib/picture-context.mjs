// The book's own words around one gallery picture (v3#1353 step 1): no model, nothing written.
//
// PRIOR ART: scripts/lib/ocr-picture-boxes.mjs reads the <image-desc> box and writes the gallery row (row id
//   `${page_id}-${n}` where n is the n-th boxed tag on the page), but returns no text around it.
//   scripts/eval/meaning-prototypes/image-to-passage.mjs (v2#6201) ranks a book's pages against a picture vector, which
//   finds the passage for an emblem book with a known layout but returns no quote and no figure label.
//   scripts/lib/strip-editorial-wrappers.mjs pageWordsForSnippet is the page's words with the model's commentary out;
//   this file calls it and adds the bookkeeping: where the picture sits, its neighbours, its figure label's other pages.
//   scripts/eval/byline-proposals-3894.mjs quoteOnPage folds to [a-z]-ish letters only; quoteCheck here keeps every
//   script and returns null (cannot judge) for an empty fold (non-latin-text-operations.md).
//
// buildPictureContext({ row, page, prev, next, labelPages }) is pure; loadPictureContext(db, row) fetches the pages.
import { pageWordsForSnippet } from './strip-editorial-wrappers.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { getTranslationText } from './translation-text.mjs';

const TAG_RE = /<image-desc\b([^>]*)>([\s\S]*?)<\/image-desc>/gi;
const HERE = 'QQPICTUREHEREQQ';
const OTHER = 'QQOTHERPICTUREQQ';
const BEFORE_CHARS = 2500, AFTER_CHARS = 2500, NEIGHBOUR_CHARS = 3000, LABEL_SNIPPET = 500, MAX_LABEL_PAGES = 6;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const words = (s) => (squash(s).match(/[\p{L}\p{N}]+/gu) || []).length;
/** Same description test the row was written with: ocr-picture-boxes strips markup and squashes spaces. */
const descKey = (s) => squash(stripMarkupTags(String(s ?? ''), ' ')).toLowerCase();

/** The page's words with the model's commentary out, the picture marked HERE and other pictures marked OTHER. */
function wordsWithMarks(ocr, hereIndex) {
  let i = -1;
  const marked = String(ocr ?? '').replace(TAG_RE, () => { i++; return i === hereIndex ? `\n\n${HERE}\n\n` : ` ${OTHER} `; });
  return pageWordsForSnippet(marked).replace(new RegExp(OTHER, 'g'), '[another picture]');
}

/**
 * Which <image-desc> on the page this row is. The row id's suffix is the n-th BOXED tag (ocr-picture-boxes.mjs
 * galleryDocsFor), which is the n-th tag when every tag on the page carried a box, the only case it writes. The page
 * may have been read again since, so the description decides: the suffix tag if its description matches, else the
 * one tag whose description matches, else (a row from another detector) the page's only tag, else none
 * (`located: 'unlocated'`).
 */
export function locateTag(ocr, row) {
  const tags = [...String(ocr ?? '').matchAll(TAG_RE)].map((m) => ({ attrs: m[1], desc: m[2], start: m.index, end: m.index + m[0].length }));
  const suffix = Number(String(row?.id ?? '').split('-').pop());
  const want = descKey(row?.description);
  if (Number.isInteger(suffix) && tags[suffix] && (!want || descKey(tags[suffix].desc) === want)) return { index: suffix, tags, located: 'tag' };
  const same = tags.map((t, i) => (descKey(t.desc) === want ? i : -1)).filter((i) => i >= 0);
  if (want && same.length === 1) return { index: same[0], tags, located: 'description' };
  // Another detector's row (the vision extractor writes no tag) on a page whose read tagged exactly one picture.
  if (tags.length === 1 && row?.detection_source && row.detection_source !== 'ocr_tag') return { index: 0, tags, located: 'only_tag' };
  return { index: -1, tags, located: 'unlocated' };
}

// Figure labels: a family word and a number. A label matches another page only inside its own family.
const FAMILIES = {
  fig: 'fig(?:ura|ure|\\.)?|abb(?:ildung|\\.)|afb(?:eelding|\\.)',
  plate: 'tab(?:ula|\\.|\\b)|taf(?:el|\\.)|plate|pl\\.|planche|tav(?:ola|\\.)|l[aá]mina|kupfer(?:tafel|stich)?',
  emblem: 'emblema|emblem|embl\\.',
};
const NUM = '(\\d{1,3}|[IVXLC]{1,7})';
const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100 };
export function romanToInt(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) { const v = ROMAN[s[i]], w = ROMAN[s[i + 1]] ?? 0; n += v < w ? -v : v; }
  return n;
}
const intToRoman = (n) => [[100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']].reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
const numValue = (s) => (/^\d+$/.test(s) ? Number(s) : romanToInt(s.toUpperCase()));

/** Figure labels named in a stretch of text: [{ family, n, text }], one per family+number. */
export function findFigureLabels(text) {
  const out = new Map();
  for (const [family, words] of Object.entries(FAMILIES)) {
    const re = new RegExp(`(?<![\\p{L}])(?:${words})\\s*(?:n(?:o|um)?\\.?\\s*)?${NUM}(?![\\p{L}\\p{N}])`, 'giu');
    for (const m of String(text ?? '').matchAll(re)) {
      const raw = m[1];
      // A lone roman "I"/"C"/"L" after "Tab" is usually a word ("Tab. C" is a key letter): keep digits and romans of 2+.
      if (!/^\d+$/.test(raw) && (raw.length < 2 || raw !== raw.toUpperCase())) continue;
      const n = numValue(raw);
      if (!n || n > 400) continue;
      const k = `${family}:${n}`;
      if (!out.has(k)) out.set(k, { family, n, text: squash(m[0]) });
    }
  }
  return [...out.values()];
}

/** A regex source matching this label's family and number (arabic or roman) in raw page text. */
export function labelRegexSource({ family, n }) {
  return `(?<![\\p{L}])(?:${FAMILIES[family]})\\s*(?:n(?:o|um)?\\.?\\s*)?(?:0*${n}|${intToRoman(n)})(?![\\p{L}\\p{N}])`;
}
/** The same label as a pre-filter for Mongo's $regex (no \p classes there): over-matches, labelRegexSource decides. */
export function labelMongoSource({ family, n }) {
  return `(?:${FAMILIES[family]})\\s*(?:n(?:o|um)?\\.?\\s*)?(?:0*${n}|${intToRoman(n)})(?![0-9A-Za-z])`;
}

/** Quoted strings inside the model's description: the read's own transcription of a motto or inscription. */
export function quotedInDescription(desc) {
  return [...String(desc ?? '').matchAll(/["“„«‘]([^"”“»’]{2,200})["”»’]/g)].map((m) => squash(m[1])).filter(Boolean);
}

/**
 * The context for one picture. Every text field is the book's words (pageWordsForSnippet: no <meta>, <note>,
 * <image-desc> prose); the model's description of the picture is given apart, as `description`, never as page text.
 */
export function buildPictureContext({ row, page, prev = null, next = null, labelPages = [] }) {
  const ocr = String(page?.ocr?.data ?? '');
  const loc = locateTag(ocr, row);
  const text = wordsWithMarks(ocr, loc.index);
  const at = text.indexOf(HERE);
  const before = at >= 0 ? text.slice(0, at) : '';
  const after = at >= 0 ? text.slice(at + HERE.length) : '';
  const wb = words(before), wa = words(after);
  const position = at < 0 ? null : wb + wa === 0 ? 'alone' : wb / (wb + wa) < 0.25 ? 'top' : wb / (wb + wa) > 0.75 ? 'bottom' : 'middle';
  // The nearest heading line above the tag, from the raw read (pageWordsForSnippet flattens markdown).
  const rawBefore = loc.index >= 0 ? ocr.slice(0, loc.tags[loc.index].start) : '';
  const heading = [...rawBefore.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => squash(stripMarkupTags(m[1], ' '))).pop() ?? null;
  const tag = loc.index >= 0 ? loc.tags[loc.index] : null;
  const caption = squash(`${before.slice(-300)} ${after.slice(0, 300)}`);
  const labels = findFigureLabels(`${caption} ${row?.description ?? ''}`);
  const pageEnglish = getTranslationText(page) ? pageWordsForSnippet(getTranslationText(page)) : null;
  const side = (p) => (p ? {
    page_number: p.page_number,
    text: pageWordsForSnippet(String(p.ocr?.data ?? '')).slice(0, NEIGHBOUR_CHARS),
    english: getTranslationText(p) ? pageWordsForSnippet(getTranslationText(p)).slice(0, NEIGHBOUR_CHARS) : null,
    pictures: (String(p.ocr?.data ?? '').match(/<image-desc\b/gi) || []).length,
  } : null);
  return {
    gallery_id: row?.id ?? null,
    page_id: page?.id ?? row?.page_id ?? null,
    page_number: page?.page_number ?? row?.page_number ?? null,
    description: squash(row?.description),
    type: row?.type ?? null,
    place: {
      located: loc.located,
      tag_index: loc.index >= 0 ? loc.index : null,
      tags_on_page: loc.tags.length,
      position,
      words_before: at >= 0 ? wb : null,
      words_after: at >= 0 ? wa : null,
      heading_above: heading,
      tag_attrs: tag ? squash(tag.attrs) : null,
    },
    text_in_picture: quotedInDescription(tag ? tag.desc : row?.description),
    page_before: at >= 0 ? before.trim().slice(-BEFORE_CHARS) : null,
    page_after: at >= 0 ? after.trim().slice(0, AFTER_CHARS) : null,
    // When the tag is not on the page (another detector's row, or the page read again), the whole page.
    page_text: at < 0 ? text.trim().slice(0, BEFORE_CHARS + AFTER_CHARS) : null,
    page_english: pageEnglish ? pageEnglish.slice(0, BEFORE_CHARS + AFTER_CHARS) : null,
    prev: side(prev),
    next: side(next),
    figure_labels: labels,
    label_pages: labelPages.map((lp) => ({ page_number: lp.page_number, label: lp.label, snippet: lp.snippet })),
  };
}

/** Text around the first match of `re` in the page's words, for a label page. */
export function snippetAround(text, re, chars = LABEL_SNIPPET) {
  const m = re.exec(text);
  if (!m) return null;
  const s = Math.max(0, m.index - chars / 2), e = Math.min(text.length, m.index + m[0].length + chars / 2);
  return `${s > 0 ? '… ' : ''}${text.slice(s, e).trim()}${e < text.length ? ' …' : ''}`;
}

export const PICTURE_CONTEXT_PAGE_FIELDS = Object.freeze({ id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, translation: 1 });

/** Fetch the page, its two neighbours (by page_number) and every page of the book that names the picture's label. */
export async function loadPictureContext(db, row) {
  const pages = db.collection('pages');
  const page = await pages.findOne({ id: row.page_id }, { projection: PICTURE_CONTEXT_PAGE_FIELDS });
  if (!page) return null;
  const [prev] = await pages.find({ book_id: page.book_id, page_number: { $lt: page.page_number } }, { projection: PICTURE_CONTEXT_PAGE_FIELDS }).sort({ page_number: -1 }).limit(1).toArray();
  const [next] = await pages.find({ book_id: page.book_id, page_number: { $gt: page.page_number } }, { projection: PICTURE_CONTEXT_PAGE_FIELDS }).sort({ page_number: 1 }).limit(1).toArray();
  const first = buildPictureContext({ row, page, prev, next });
  const labelPages = [];
  for (const label of first.figure_labels) {
    const src = labelRegexSource(label);
    const hits = await pages.find(
      { book_id: page.book_id, id: { $ne: page.id }, 'ocr.data': { $regex: labelMongoSource(label), $options: 'i' } },
      { projection: PICTURE_CONTEXT_PAGE_FIELDS },
    ).sort({ page_number: 1 }).limit(MAX_LABEL_PAGES * 2).toArray();
    const re = new RegExp(src, 'iu');
    for (const h of hits) {
      if (labelPages.length >= MAX_LABEL_PAGES * first.figure_labels.length) break;
      const snippet = snippetAround(pageWordsForSnippet(String(h.ocr?.data ?? '')), re);
      if (snippet && labelPages.filter((l) => l.label === label.text).length < MAX_LABEL_PAGES) labelPages.push({ page_number: h.page_number, page_id: h.id, label: label.text, snippet });
    }
  }
  return { context: buildPictureContext({ row, page, prev, next, labelPages }), pages: { page, prev: prev ?? null, next: next ?? null, labelPages } };
}

// ---- the mechanical quote check (step 3) ----

/** Fold for matching only: NFKC, marks off, long s, ligatures, line-end hyphens joined, the builder's own
 * "[another picture]" marker out, every script's letters and digits, one space. */
export function foldForQuote(s) {
  return String(s ?? '')
    .normalize('NFKC').normalize('NFD').replace(/\p{M}+/gu, '')
    .toLowerCase().replace(/ſ/g, 's').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ß/g, 'ss')
    .replace(/\[another picture\]/g, ' ')
    // A word broken at a line end, as stored ("Mer-\ncuriū") or flattened to a space ("Mer- curiū").
    .replace(/(\p{L})[-\u00ad\u2010]\s+(?=\p{L})/gu, '$1').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Is `quote` on `pageText`? true / false, or null when the quote folds to nothing (cannot judge). `short` marks a
 * found quote under 8 folded characters: it passes, but proves little.
 */
export function quoteCheck(quote, pageText) {
  const q = foldForQuote(quote);
  if (!q) return { found: null, short: false };
  const hay = foldForQuote(pageText);
  if (!hay) return { found: null, short: false };
  // A quote cut with an ellipsis is checked part by part, each part in order.
  const parts = String(quote).split(/\s*(?:\.\.\.|…|\[\.\.\.\])\s*/).map(foldForQuote).filter(Boolean);
  let from = 0, ok = true;
  for (const p of parts) { const i = hay.indexOf(p, from); if (i < 0) { ok = false; break; } from = i + p.length; }
  return { found: ok, short: ok && q.replace(/ /g, '').length < 8 };
}
