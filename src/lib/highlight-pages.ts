/**
 * The single pages of books that crawlers may read (#1158): each book's highlight pages, and no other.
 *
 * PRIOR ART: src/lib/book-highlights.ts holds the evidence and reads the Mongo store per book, which the
 * proxy may not do (no database read on a crawler's request: #1116 review, #1158 constraints). This module
 * reads the list built from that store at release time, src/generated/highlight-pages.json, written by
 * scripts/seo/build-highlight-page-list.mjs. It decides nothing about who may READ a page signed out: that
 * stays `seo_indexable` and the free sample (src/lib/free-preview.ts, #1681 decision 1).
 *
 * One list, four readers, so they agree (.claude/docs/invariants/crawler-access-gate.md):
 *   - the proxy (src/lib/single-page-crawlers.ts): a crawler asking for a highlight page gets it, any
 *     other single page 301s to the book's front page;
 *   - robots.txt (src/lib/robots-txt.ts): one Allow line per highlight page;
 *   - the sitemap (src/app/sitemap.ts, chunk 1000): book front pages and these pages;
 *   - the page's metadata (readerPageSeo in src/lib/single-page-crawlers.ts): a highlight page is
 *     indexable and its own canonical; every other page names its book's front page.
 * Googlebot and bingbot are inside the list's reach since 2026-12-03 (SEARCH_ENGINES_KEPT_ON_PAGES is
 * empty; Derek's word, #1681 decision 1): these pages and book front pages are all they may index.
 */
import list from '@/generated/highlight-pages.json';

// [page id, book slug] pairs (an array, not an object: see the builder on gitleaks).
const PAGES: [string, string][] = (list as { pages: unknown }).pages as [string, string][];
const IDS: ReadonlySet<string> = new Set(PAGES.map(([id]) => id));

/** Is this page id one of the highlight pages crawlers may read? */
export function isHighlightPage(pageId: string | null | undefined): boolean {
  return !!pageId && IDS.has(pageId);
}

/** Every highlight page as [page id, book slug], in a stable order. */
export function highlightPageEntries(): [string, string][] {
  return PAGES.map(([id, slug]) => [id, slug]);
}

/** The highlight page ids, in a stable order. */
export function highlightPageIds(): string[] {
  return PAGES.map(([id]) => id);
}

/** When the list was built (YYYY-MM-DD), for the sitemap's lastmod. */
export const HIGHLIGHT_LIST_DATE: string = (list as { generated_at: string }).generated_at;
