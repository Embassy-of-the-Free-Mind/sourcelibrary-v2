import { NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { getBphBookKeys } from '@/lib/bph-book-redirect';
import { highlightPageIds } from '@/lib/highlight-pages';
import { CHAPTER_BOOKS_PER_CHUNK, CHAPTER_SITEMAP_BOOK_FILTER, CHAPTER_SITEMAP_CHUNK_OFFSET } from '@/lib/chapter-pages';

// Next.js 16's generateSitemaps() (in src/app/sitemap.ts) produces chunks at
// /sitemap/{id}.xml but does NOT serve a sitemap-index at /sitemap.xml — so
// robots.txt (which points to /sitemap.xml) was returning 404 and the 17K
// book URLs in the chunks were undiscoverable.
//
// Lives at /sitemap-index (not /sitemap.xml/) because Next's metadata route
// for sitemap.ts uses /sitemap/[__metadata_id__], which collides with a
// sibling /sitemap.xml/ directory and breaks `Collecting page data` at build
// time. next.config.ts rewrites /sitemap.xml → /sitemap-index so external
// crawlers see the canonical path.

const BASE_URL = 'https://sourcelibrary.org';
export const BOOKS_PER_CHUNK = 5000;
/**
 * Chunk 900 (#1092): books readable in English, most-read first, listed in both
 * indexes straight after the static pages so the ~150-250 pages Google fetches a
 * day go to books a searcher can read. Its URLs are also in the book chunks. Must
 * sit below the highlight chunk (1000) and above any book chunk (2..899).
 */
export const PRIORITY_BOOK_CHUNK_ID = 900;
export const PRIORITY_BOOKS_PER_CHUNK = 5000;

/**
 * Which books the sitemap lists. The book chunks (src/app/sitemap.ts) select
 * these and the index counts these, so the two can never disagree. They did:
 * the index counted `pages_ocr > 0` (50,184 books on 2026-11-12) while the
 * chunks selected `pages_count > 0` (71,315), so /sitemap.xml and
 * /sitemap-core.xml listed chunks 2-12 and the newest 16,315 books, served at
 * /sitemap/13-16.xml, were in no index (#78). `pages_count > 0` is the
 * canonical live filter (/api/books/library).
 */
export const SITEMAP_BOOK_FILTER = {
  visible: true,
  slug: { $exists: true, $ne: null },
  pages_count: { $gt: 0 },
  // Thin books the page marks noindex are dropped per chunk in sitemap.ts
  // (bookIsIndexable), NOT here: adding the rule's $or to this query made the
  // planner exceed the 25 s limit on later chunks (measured 2026-11-26, chunk
  // 10). Chunk boundaries therefore stay over this filter, and a chunk can hold
  // fewer than BOOKS_PER_CHUNK URLs.
};

/**
 * SITEMAP_BOOK_FILTER minus BPH's books: those URLs 308 to bph.sourcelibrary.org
 * (src/lib/bph-book-redirect.ts) and a sitemap must not list redirecting URLs.
 * The count and the chunks both go through this, so they still agree. If BPH's
 * tenant id cannot be resolved the filter is unchanged (fail open, as the redirect does).
 */
export async function sitemapBookFilter() {
  const bph = await getBphBookKeys();
  return bph ? { ...SITEMAP_BOOK_FILTER, tenantId: { $ne: bph.tenantId } } : SITEMAP_BOOK_FILTER;
}
// /sitemap/1000.xml is the highlight pages (#1158), the only single pages that name
// themselves as canonical; it is listed in both indexes. Gallery-image chunks
// (/sitemap/2000+) are still served by src/app/sitemap.ts but listed in neither:
// those URLs name their book as canonical (#3755). Artwork chunks (#4357) stay;
// offsets must match sitemap.ts.
const HIGHLIGHT_CHUNK_ID = 1000;
const ARTWORKS_PER_CHUNK = 5000;
const ARTWORK_CHUNK_OFFSET = 3000;

/**
 * The URL an index lists for chunk `id`: at the site root, rewritten onto the
 * /sitemap/{id}.xml route in next.config.ts. Not /sitemap/{id}.xml itself: a
 * sitemap may only list URLs under its own directory unless it was submitted in
 * Search Console (Google's "Build and submit a sitemap" page), and every chunk
 * lists /book/, /author/ and the like. With the chunks inside /sitemap/, Googlebot
 * read the index weekly and fetched no chunk in 30 days (#1092).
 */
export function chunkUrl(id: number): string {
  return `${BASE_URL}/sitemap-${id}.xml`;
}

// PRIOR ART: src/app/sitemap-index/route.ts — moved here unchanged so the full
// index (/sitemap.xml) and the core index (/sitemap-core.xml) share one builder.

/**
 * `core`: static + hub chunks, books and the highlight pages (a few thousand, the
 * pages readers arrive on from search). The full index adds the artwork chunks. Google spends only ~150-250 HTML fetches a day on this
 * host (Search Console crawl stats, Oct 2026), so the core list is submitted on
 * its own to be read first and reported separately (#3755).
 */
export async function sitemapIndexResponse({ core }: { core: boolean }) {
  let bookCount = 0;
  let artworkCount = 0;
  const bookFilter = await sitemapBookFilter();
  let chapterBookCount = 0;
  try {
    const db = await getReadDb();
    // Counts run in parallel; each failure only omits its own chunk range
    // (the chunk routes still serve, just undiscovered until the next ok
    // revalidation).
    [bookCount, artworkCount, chapterBookCount] = await Promise.all([
      db.collection('books').countDocuments(
        bookFilter,
        { maxTimeMS: 10000 }
      ).catch((error) => { console.error('sitemap-index: book count failed', error); return 0; }),
      // Artworks (#4357).
      db.collection('books').countDocuments(
        {
          resource_type: { $exists: true, $ne: null },
          content_type: { $ne: 'book' },
          visible: true,
          slug: { $exists: true, $nin: [null, ''] },
        },
        { maxTimeMS: 30000 }
      ).catch((error) => { console.error('sitemap-index: artwork count failed', error); return 0; }),
      // Chapter pages (#1096): full index only. The core list is what Google's small daily crawl
      // budget reads first; chapter pages must not crowd the books out of it.
      core
        ? Promise.resolve(0)
        : db.collection('books').countDocuments(CHAPTER_SITEMAP_BOOK_FILTER, { maxTimeMS: 30000 })
          .catch((error) => { console.error('sitemap-index: chapter book count failed', error); return 0; }),
    ]);
  } catch (error) {
    console.error('sitemap-index: count failed', error);
  }
  if (!bookCount) bookCount = 20000;

  const bookChunks = Math.max(1, Math.ceil(bookCount / BOOKS_PER_CHUNK));
  const artworkChunks = Math.ceil(artworkCount / ARTWORKS_PER_CHUNK);
  const chunkIds = [
    0,
    PRIORITY_BOOK_CHUNK_ID,
    1,
    ...Array.from({ length: bookChunks }, (_, i) => i + 2),
    ...(highlightPageIds().length ? [HIGHLIGHT_CHUNK_ID] : []),
    ...(core ? [] : Array.from({ length: artworkChunks }, (_, i) => ARTWORK_CHUNK_OFFSET + i)),
    ...(core ? [] : Array.from({ length: Math.ceil(chapterBookCount / CHAPTER_BOOKS_PER_CHUNK) }, (_, i) => CHAPTER_SITEMAP_CHUNK_OFFSET + i)),
  ];

  // No <lastmod> on index entries (optional in the protocol). It used to be the
  // render time, so every chunk claimed to change hourly, which teaches Google
  // to ignore our dates. Per-URL lastmod inside each chunk stays.
  const entries = chunkIds
    .map((id) => `  <sitemap><loc>${chunkUrl(id)}</loc></sitemap>`)
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</sitemapindex>
`;

  return new NextResponse(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600',
    },
  });
}
