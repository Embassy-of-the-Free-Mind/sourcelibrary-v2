/**
 * PRIOR ART: src/app/book/[id]/page.tsx (inline `shouldIndex`) — this extracts that rule so the sitemap can share it; git grep for pages_ocr == null found no other copy.
 *
 * Is a book's front page (/book/<slug>) worth indexing?
 *
 * ONE rule, two consumers: the page's robots meta (src/app/book/[id]/page.tsx
 * generateMetadata) and the book sitemap (SITEMAP_BOOK_FILTER in
 * src/lib/sitemap-index.ts, which both the chunk query and the index count
 * use). They drifted before: the page said noindex while the sitemap still
 * offered the URL, so ~25% of a small sitemap sample was noindex pages.
 *
 * A book is NOT indexable only when we KNOW it is thin:
 *   - 0 OCR pages, or
 *   - 1-3 OCR pages and no translated page.
 * An unknown OCR count (null/undefined) stays indexable: the Supabase catalog
 * mirror lacks OCR counts for some external-source imports (ETCSL, CDLI, ...),
 * and `null ?? 0` falsely flagged them as empty shells.
 *
 * `bookIsIndexable` and `BOOK_INDEXABLE_FILTER` state the same rule for a row in
 * hand and for a Mongo query; tests/unit/book-indexable.test.ts checks they agree.
 */

export const THIN_BOOK_MAX_OCR_PAGES = 3;

export function bookIsIndexable(book: { pages_ocr?: number | null; pages_translated?: number | null }): boolean {
  const pagesOcr = book.pages_ocr;
  return pagesOcr == null
    || pagesOcr > THIN_BOOK_MAX_OCR_PAGES
    || (pagesOcr > 0 && (book.pages_translated ?? 0) > 0);
}

/** The same rule as a Mongo filter (a missing field matches `null`). */
export const BOOK_INDEXABLE_FILTER = {
  $or: [
    { pages_ocr: null },
    { pages_ocr: { $gt: THIN_BOOK_MAX_OCR_PAGES } },
    { pages_ocr: { $gt: 0 }, pages_translated: { $gt: 0 } },
  ],
};
