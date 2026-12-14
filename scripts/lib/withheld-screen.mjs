/**
 * The mint's withheld-for-cause screen, and the pure readers it needs (v3#2181, plan item 11).
 *
 * This module imports nothing. The DOI mint routes import it, and a route that imports a module
 * which reaches a page-text writer at any depth counts as a door into page text
 * (tests/unit/page-text-doors.test.ts). `stale-translation.mjs` imports the guard chain that
 * writes, so these readers moved here and it re-exports them unchanged.
 *
 * PRIOR ART: scripts/lib/stale-translation.mjs — the rule's home, but it imports ocr-loop-guard,
 * which reaches blank-page-guard's writer, so a route importing it becomes a text door.
 */

/** Must equal WITHHOLD_REASONS.STALE_AFTER_REOCR in stale-translation.mjs (a test pins it). */
export const STALE_AFTER_REOCR = 'stale_after_reocr';

/** Must equal STALE_MARGIN_MS in stale-translation.mjs (a test pins it). */
export const STALE_MARGIN_MS = 60_000;

/**
 * A single bracketed line is a placeholder, never a translation:
 * `[Blank page]`, `[This page could not be translated due to content recitation
 * restrictions.]`, `[Illustration page — no translatable content]`, …
 * Sweeping placeholders into a paid re-translate loop is how this gets expensive.
 */
export const PLACEHOLDER_RE = /^\s*\[[^\]]{0,200}\]\s*$/;
export const PLACEHOLDER_SOURCES = Object.freeze(['skip', 'system']);

export function isPlaceholderTranslation(tr) {
  if (typeof tr === 'string') return PLACEHOLDER_RE.test(tr);
  if (!tr || typeof tr !== 'object') return false;
  if (PLACEHOLDER_SOURCES.includes(tr.source)) return true;
  return typeof tr.data === 'string' && PLACEHOLDER_RE.test(tr.data);
}

/**
 * The translation text a page is actually serving, or ''.
 *
 * Two shapes, both live in the collection: the modern `TranslationData` object
 * and a bare string on legacy pages (`withdraw-fabricated-translation-4584.mjs`
 * handles the same pair). A third shape — an object with no `data` — exists on
 * ~2,000 pages of this cohort alone and serves NOTHING; counting it as text
 * would withhold a field that has no text in it and inflate every number in the
 * report by about 3%.
 */
export function translationText(tr) {
  if (typeof tr === 'string') return tr;
  return typeof tr?.data === 'string' ? tr.data : '';
}

/** Milliseconds since epoch, or null for a missing or unparseable date. */
export function toTime(v) {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * Why a page's English is out of service for cause, or null (v3#2181, plan item 11). A
 * deposit is permanent, and the edition and EPUB builders read `translation` only, so a
 * withheld page would go out silently missing, or with English readers are not shown.
 * Every reason counts except a leftover `stale_after_reocr` marker on a page that has
 * since been translated again FROM THE TRANSCRIPTION IT HOLDS NOW: the English must be
 * newer than the withdrawal and not older than `ocr.updated_at` (the clock rule of
 * stale-translation.mjs, same margin). Newer than the withdrawal alone is not enough
 * (v3#2264 C): on 2026-12-11, 16,339 of 128,033 marked pages with English had been
 * re-read again after it was written. An undated OCR or English keeps the marker a cause.
 */
export function withheldForCause(page) {
  const withheld = page?.translation_withheld;
  if (!withheld || typeof withheld !== 'object') return null;
  if (withheld.reason === STALE_AFTER_REOCR) {
    const tr = page.translation;
    const translatedAt = toTime(typeof tr === 'object' ? (tr?.updated_at ?? tr?.edited_at) : null);
    const withheldAt = toTime(withheld.withheld_at);
    const readAt = toTime(page.ocr?.updated_at);
    const againSince = translationText(tr) && !isPlaceholderTranslation(tr)
      && translatedAt !== null && withheldAt !== null && translatedAt > withheldAt
      && readAt !== null && readAt - translatedAt <= STALE_MARGIN_MS;
    if (againSince) return null;
  }
  return withheld.reason || 'unknown';
}

/** Mongo filter and projection for the pages `withheldForCause` reads (index `pages_translation_withheld_partial`). */
export const WITHHELD_SCREEN_FILTER = Object.freeze({ 'translation_withheld.reason': { $exists: true } });
export const WITHHELD_SCREEN_PROJECTION = Object.freeze({
  _id: 0, page_number: 1, translation_withheld: 1,
  'translation.data': 1, 'translation.source': 1, 'translation.updated_at': 1, 'translation.edited_at': 1,
  'ocr.updated_at': 1,
});

/** Same shape as `screenBookPages`: [{ page_number, reason }] for each page withheld for cause. */
export function screenWithheldPages(pages) {
  const out = [];
  for (const p of pages || []) {
    const reason = withheldForCause(p);
    if (reason) out.push({ page_number: p.page_number, reason });
  }
  return out.sort((a, b) => a.page_number - b.page_number);
}

/**
 * Pages with a transcription and no English and no withholding marker (v3#2264 C). The edition's
 * page list is built from translated pages only, so such a page drops out of a permanent deposit
 * without a word. A placeholder transcription (`[Blank page]`) has nothing to translate and a
 * placeholder translation is the page's answer, so neither counts.
 */
export function untranslatedPages(pages) {
  const out = [];
  for (const p of pages || []) {
    const ocr = p?.ocr?.data;
    if (typeof ocr !== 'string' || !ocr.trim() || PLACEHOLDER_RE.test(ocr)) continue;
    if (p.translation_withheld) continue;
    if (translationText(p.translation) || isPlaceholderTranslation(p.translation)) continue;
    out.push(p.page_number);
  }
  return out.sort((a, b) => a - b);
}

/** Mongo filter and projection for `untranslatedPages`; the function makes the final call. */
export const UNTRANSLATED_SCREEN_FILTER = Object.freeze({
  'ocr.data': { $type: 'string', $ne: '' },
  translation_withheld: { $exists: false },
  'translation.data': { $in: [null, ''] },
});
export const UNTRANSLATED_SCREEN_PROJECTION = Object.freeze({
  _id: 0, page_number: 1, 'ocr.data': 1, translation: 1, translation_withheld: 1,
});
