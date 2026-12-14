/**
 * Metered reader — the free-preview policy (#4357, Phase 2).
 *
 * Anonymous readers get a free sample of every book; the rest of the TEXT
 * (transcription, translation, and derived text) asks for a sign-in. Page
 * IMAGES are never gated here: the reader's nav list already ships every
 * page's image URLs in ISR HTML and the files live on public R2/IIIF origins,
 * so an image gate would be theatre — and illustrations staying browsable is
 * deliberate (they are the free front door, indexed via /gallery and /artwork).
 *
 * The free set for a book is:
 *   - the first FREE_PAGE_PERCENT% of pages, capped at FREE_PAGE_MAX_PAGES (same rule bots have —
 *     bot-gate.ts delegates its math here so the two can never drift), PLUS
 *   - every seo_indexable page. Reader pages are noindex by default (#2688);
 *     only seo_indexable pages are in Google, and keeping exactly those free
 *     means every indexed page stays fully accessible: no cloaking exposure,
 *     no paywall structured data needed, and buildPageJsonLd's
 *     `isAccessibleForFree: true` stays honest (it only emits on
 *     seo_indexable pages).
 *
 * MASTER SWITCH: the METERED_READER env var. Unset (the default) the gate is
 * inert everywhere. Flipping it on requires a deploy, and ISR reader pages
 * rendered before the flip keep serving full text until they revalidate
 * (up to 24h) — flip it before announcing, not after.
 *
 * Enforcement points (all of them check meteredReaderEnabled() first):
 *   - /api/pages/[id] + /api/pages/batch, and their /api/[tenant]/ twins —
 *     the routes the reader's client-side page turns actually fetch from
 *   - the ISR reader page itself (direct deep links to gated pages)
 * Tenant-context traffic is exempt: partner reading rooms (BPH etc.) were
 * promised as open reading surfaces and have their own agreements.
 */

export const FREE_PAGE_PERCENT = 20;

/**
 * Ceiling on the numbered free run, whatever the book's length (Derek,
 * 2026-11-30, v3 #916). A residential-proxy pool of real headless browsers
 * solves the managed challenge and reads every free page; at 20% of a
 * 400-page book that was 80 pages of text per book. Ten pages is still a
 * real taste of the opening, and seo_indexable pages (the "selected pages"
 * Google shows) stay free on top of it, so indexed pages never hit the wall.
 * Books under 50 pages keep their 20%.
 */
export const FREE_PAGE_MAX_PAGES = 10;

export function meteredReaderEnabled(): boolean {
  return process.env.METERED_READER === '1';
}

/**
 * Highest page_number in a book's free sample: 20% of the book, at least 1
 * and at most FREE_PAGE_MAX_PAGES. 0 when pages_count is unknown (deny by
 * default — same contract botMaxPage always had).
 */
export function freeMaxPage(pagesCount: number): number {
  if (!pagesCount || pagesCount <= 0) return 0;
  return Math.max(1, Math.min(FREE_PAGE_MAX_PAGES, openingRangeMaxPage(pagesCount)));
}

/**
 * Highest page_number the book's front-page passages are picked from: the
 * first FREE_PAGE_PERCENT% of the book, uncapped. This was the free sample
 * until 2026-11-30; it stays the passage range because a front-page passage
 * is a short excerpt, not the bulk text the proxy pools harvest, and 704
 * books had evidenced or model-picked passages on pages 11 to 20%. A passage
 * past freeMaxPage shows on the front page and its "read on" link asks for a
 * sign-in. 0 when pages_count is unknown.
 */
export function openingRangeMaxPage(pagesCount: number): number {
  if (!pagesCount || pagesCount <= 0) return 0;
  return Math.max(1, Math.floor(pagesCount * FREE_PAGE_PERCENT / 100));
}

/**
 * Is this page in the book's free sample?
 *
 * Pages without a real page_number (null/negative — inserts, archived
 * spreads, unnumbered front matter) count as free: they are not the asset
 * being metered and a wall on an unnumbered flyleaf is just confusing.
 */
export function isPageFree(
  page: { page_number?: number | null; seo_indexable?: boolean },
  pagesCount: number | undefined,
): boolean {
  if (page.seo_indexable === true) return true;
  const n = page.page_number;
  if (n == null || n < 0) return true;
  return n <= freeMaxPage(pagesCount || 0);
}

/**
 * Keep only the search hits an anonymous caller may see: pages inside the
 * free sample, plus the book's seo_indexable pages (`seoPages`, by page
 * number). Hits without a real page number count as free, as in isPageFree.
 */
export function filterToFreeSample<T extends { pageNumber?: number | null }>(
  hits: T[],
  pagesCount: number | undefined,
  seoPages: ReadonlySet<number>,
): T[] {
  return hits.filter((h) =>
    isPageFree({ page_number: h.pageNumber, seo_indexable: h.pageNumber != null && seoPages.has(h.pageNumber) }, pagesCount),
  );
}

/** Length of the excerpt an anonymous caller gets of a page past the free sample (quote API). */
export const QUOTE_EXCERPT_CHARS = 300;

/** First `max` characters of `text`, cut back to a word boundary, with an ellipsis when cut. */
export function excerptAtWord(text: string, max: number = QUOTE_EXCERPT_CHARS): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.search(/\s\S*$/);
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Fields that carry the metered asset: page text and everything derived from it. */
const GATED_TEXT_FIELDS = [
  'ocr', 'translation', 'translation_es', 'translations', 'summary',
  'modernized', 'transliteration', 'translation_summary',
  'translation_keywords', 'word_alignment',
] as const;

export interface GateInfo {
  free_pages: number;
  pages_count: number;
  sign_in_url: string;
}

/**
 * Strip the gated text from a page document and mark it, leaving images and
 * layout metadata intact so the scan stays browsable. Returns a NEW object.
 */
export function stripGatedPage<T extends Record<string, unknown>>(
  page: T,
  pagesCount: number,
): T & { gated: true; gate: GateInfo } {
  const stripped: Record<string, unknown> = { ...page };
  for (const field of GATED_TEXT_FIELDS) delete stripped[field];
  return {
    ...(stripped as T),
    gated: true as const,
    gate: {
      free_pages: freeMaxPage(pagesCount),
      pages_count: pagesCount,
      sign_in_url: '/auth/signin',
    },
  };
}

/**
 * Reduce a quote-API response to a capped excerpt for a caller past the free
 * sample: translation (or the transcription where it IS the quotable text)
 * cut to ~300 characters; every other text-bearing field (original,
 * romanization, marks, editorial notes, embedded extract, neighbour context)
 * removed. The citation and shortlinks stay, so the page remains citable.
 * Mutates and returns `response`.
 */
export function capQuoteForMeter<T extends { quote: Record<string, unknown> } & Record<string, unknown>>(
  response: T,
  gate: GateInfo,
): T & { truncated: true; gate: GateInfo } {
  const q = response.quote;
  if (typeof q.translation === 'string') q.translation = excerptAtWord(q.translation);
  if (typeof q.original === 'string' && q.text_source === 'ocr_original') q.original = excerptAtWord(q.original);
  else delete q.original;
  for (const k of ['romanized', 'page_marks', 'page_marks_note', 'editorial_notes', 'editorial_notes_note',
    'embedded_extract', 'embedded_extract_note']) delete q[k];
  delete response.context;
  return Object.assign(response, { truncated: true as const, gate });
}

/**
 * One leaf as a render may embed it: unchanged when metering does not apply
 * to this render or the leaf is in the free sample, else stripped. Each leaf
 * is judged on its OWN page number — a facing leaf beside a free page can
 * still be past the sample (page 20 of 100 is free, page 21 is not).
 */
export function gateLeafText<T>(page: T, pagesCount: number | undefined, meteringApplies: boolean): T {
  if (!meteringApplies) return page;
  if (isPageFree(page as unknown as { page_number?: number | null; seo_indexable?: boolean }, pagesCount)) return page;
  return stripGatedPage(page as unknown as Record<string, unknown>, pagesCount || 0) as unknown as T;
}
