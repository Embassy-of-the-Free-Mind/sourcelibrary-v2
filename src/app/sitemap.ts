import { MetadataRoute } from 'next';
import { getReadDb } from '@/lib/mongodb';
import { posts as blogPostList, BLOG_KINDS } from '@/app/articles/posts';
import blogRevisions from '@/generated/blog-revisions.json';
import { canonWorkForWorkId } from '@/lib/canon-works';
import { languageSlug } from '@/lib/language-utils';
import { isLivePath } from '@/lib/page-status';
import { highlightPageEntries, HIGHLIGHT_LIST_DATE } from '@/lib/highlight-pages';
import { HISTORIES } from '@/app/explore/histories/histories';
import { mapThemeForConcept, sourcesHref } from '@/lib/explore-maps';
import { sibuCodes } from '@/lib/sibu-catalogue';
import { BOOKS_PER_CHUNK, PRIORITY_BOOK_CHUNK_ID, PRIORITY_BOOKS_PER_CHUNK, sitemapBookFilter } from '@/lib/sitemap-index';
import { READABLE_IN_ENGLISH_FILTER } from '@/lib/page-counts';
import { bookIsIndexable } from '@/lib/book-indexable';
import {
  CHAPTER_BOOKS_PER_CHUNK, CHAPTER_SELECT_PROJECTION, CHAPTER_SITEMAP_BOOK_FILTER, CHAPTER_SITEMAP_CHUNK_OFFSET,
  selectChapterPages, type ChapterBook,
} from '@/lib/chapter-pages';

// Next.js sitemap with generateSitemaps() for multi-file output.
// Google handles chunked sitemaps much better for large sites (10K+ URLs).
// Each chunk gets its own sitemap file: /sitemap/0.xml, /sitemap/1.xml, etc.
//
// Chunks:
//   0 = static pages + blog + categories
//   1 = collections + libraries + languages + works + authors
//   2+ = books (up to 5000 per chunk)
//   900 = priority books (#1092): readable in English, most-read first (also in 2+)
//   1000 = highlight pages (#1158): the only single pages crawlers may read
//   2000+ = gallery images (public, gallery_quality >= 0.7; with <image:loc>)
//   3000+ = artwork pages (books with resource_type; with <image:loc>)
//   4000+ = chapter pages of translated books (#1096; 250 books per chunk, <=50K URLs)

const BASE_URL = 'https://sourcelibrary.org';
// The highlight-page chunk gets a high id so it never collides with the
// dynamically-counted book chunks (2..N); 1000 is the id the reader-page chunks had
// (#2688), so an old /sitemap/1000.xml address now lists exactly the highlight pages.
// One chunk: the list is a few thousand pages, and robots.txt carries a line for
// each, which keeps it far under a sitemap's 50,000 URLs.
const PAGE_CHUNK_OFFSET = 1000;
// Gallery-image and artwork chunks (issue #4357, Phase 1). Gallery images are
// ~150K rows (30 chunks), so the artwork offset leaves the same 1000-chunk
// headroom the page offset does. All offsets must match src/lib/sitemap-index.ts.
const GALLERY_CHUNK_OFFSET = 2000;
const GALLERY_PER_CHUNK = 5000;
const ARTWORK_CHUNK_OFFSET = 3000;
const ARTWORKS_PER_CHUNK = 5000;

// The public gallery serves gallery_quality >= 0.7 (see /api/gallery
// minQuality default); the sitemap must list the same set its landing pages
// render. book_visible/book_hidden are denormalized onto gallery_images rows;
// $ne keeps rows where the field is missing (legacy rows predate it).
const GALLERY_SITEMAP_FILTER = {
  gallery_quality: { $gte: 0.7 },
  book_hidden: { $ne: true },
  book_visible: { $ne: false },
  image_url: { $exists: true, $nin: [null, ''] },
};

// Artwork landing pages (/artwork/[slug]) — books rows with a resource_type,
// excluding textual books; mirrors getArtwork() in src/app/artwork/[slug]/page.tsx.
const ARTWORK_SITEMAP_FILTER = {
  resource_type: { $exists: true, $ne: null },
  content_type: { $ne: 'book' },
  visible: true,
  slug: { $exists: true, $nin: [null, ''] },
};

// Helper: run a DB query with independent error handling
async function safeQuery<T>(
  label: string,
  fn: (db: Awaited<ReturnType<typeof getReadDb>>) => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    const dbPromise = getReadDb();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label}: DB connection timeout`)), 20000)
    );
    const db = await Promise.race([dbPromise, timeoutPromise]);
    return await fn(db);
  } catch (error) {
    console.error(`Sitemap ${label} failed:`, error);
    return fallback;
  }
}

// The build calls generateSitemaps() once per prerendered chunk, not once per
// build: one build log on 2026-10-01 shows 61 book-count runs, each fetching
// ~58K book docs (~9 s, so most hit maxTimeMS and fell back to 10,000 books,
// silently dropping every book chunk past the second). Memoise per process;
// the TTL keeps a warm runtime instance from serving stale counts (#5545).
const SITEMAP_IDS_TTL_MS = 60 * 60 * 1000;
let sitemapIdsCache: { at: number; ids: Promise<{ id: number }[]> } | null = null;

export function generateSitemaps() {
  if (!sitemapIdsCache || Date.now() - sitemapIdsCache.at > SITEMAP_IDS_TTL_MS) {
    const ids = computeSitemapIds();
    sitemapIdsCache = { at: Date.now(), ids };
    // A rejected promise must not be served for an hour.
    ids.catch(() => { sitemapIdsCache = null; });
  }
  return sitemapIdsCache.ids;
}

async function computeSitemapIds() {
  // Count books to determine how many chunks we need
  const bookFilter = await sitemapBookFilter();
  const bookCount = await safeQuery('book-count', async (db) => {
    return db.collection('books').countDocuments(
      bookFilter,
      { maxTimeMS: 30000 }
    );
  }, 10000);

  const bookChunks = Math.ceil(bookCount / BOOKS_PER_CHUNK);

  // Highlight pages (#1158): one chunk from the build-time list, no query.
  const pageChunks = highlightPageEntries().length ? 1 : 0;

  const galleryCount = await safeQuery('gallery-image-count', async (db) => {
    return db.collection('gallery_images').countDocuments(
      GALLERY_SITEMAP_FILTER,
      { maxTimeMS: 30000 }
    );
  }, 0);
  const galleryChunks = Math.ceil(galleryCount / GALLERY_PER_CHUNK);

  const artworkCount = await safeQuery('artwork-count', async (db) => {
    return db.collection('books').countDocuments(
      ARTWORK_SITEMAP_FILTER,
      { maxTimeMS: 30000 }
    );
  }, 0);
  const artworkChunks = Math.ceil(artworkCount / ARTWORKS_PER_CHUNK);

  const chapterBookCount = await safeQuery('chapter-book-count', async (db) => {
    return db.collection('books').countDocuments(CHAPTER_SITEMAP_BOOK_FILTER, { maxTimeMS: 30000 });
  }, 0);
  const chapterChunks = Math.ceil(chapterBookCount / CHAPTER_BOOKS_PER_CHUNK);

  // Chunk 0 = static, 1 = dynamic non-books, 2+ = books, 1000+ = reader pages,
  // 2000+ = gallery images, 3000+ = artworks
  const ids = [{ id: 0 }, { id: PRIORITY_BOOK_CHUNK_ID }, { id: 1 }];
  for (let i = 0; i < bookChunks; i++) {
    ids.push({ id: 2 + i });
  }
  for (let i = 0; i < pageChunks; i++) {
    ids.push({ id: PAGE_CHUNK_OFFSET + i });
  }
  for (let i = 0; i < galleryChunks; i++) {
    ids.push({ id: GALLERY_CHUNK_OFFSET + i });
  }
  for (let i = 0; i < artworkChunks; i++) {
    ids.push({ id: ARTWORK_CHUNK_OFFSET + i });
  }
  for (let i = 0; i < chapterChunks; i++) {
    ids.push({ id: CHAPTER_SITEMAP_CHUNK_OFFSET + i });
  }

  return ids;
}

export default async function sitemap({
  id,
}: {
  id: Promise<number | string> | number | string;
}): Promise<MetadataRoute.Sitemap> {
  // Next.js 16 made dynamic route params async: `id` arrives as a
  // `Promise<number | string>` and must be awaited before use. The
  // original code wrote `if (id === 0)` and `getBooks(id - 2)`, both of
  // which silently saw a pending Promise object and fell through to
  // `getBooks(NaN)`. Mongo's negative-skip clamp then meant every
  // /sitemap/{n}.xml URL returned the same first 5000 books regardless
  // of which chunk Google asked for.
  //
  // The same fix covers the legacy direct-number case used at build
  // time (`generateSitemaps()` returns plain `{ id: number }`).
  const rawId = await Promise.resolve(id);
  const chunkId = typeof rawId === 'string' ? parseInt(rawId, 10) : rawId;

  if (chunkId === 0) {
    return livePagesOnly([
      ...staticPages(),
      ...blogPosts(),
      ...categoryPages(),
      ...historyPages(),
      ...sibuPages(),
    ]);
  }

  if (chunkId === 1) {
    const [collectionPages, libraryPages, languagePages, workPages, authorPages] = await Promise.all([
      getCollections(),
      getLibraries(),
      getLanguages(),
      getWorks(),
      getAuthors(),
    ]);
    return livePagesOnly([...collectionPages, ...libraryPages, ...languagePages, ...workPages, ...authorPages]);
  }

  // Offset ranges — highest first, since each test is only a lower bound.
  if (Number.isFinite(chunkId) && chunkId >= CHAPTER_SITEMAP_CHUNK_OFFSET) {
    return getChapterPages(chunkId - CHAPTER_SITEMAP_CHUNK_OFFSET);
  }

  if (Number.isFinite(chunkId) && chunkId >= ARTWORK_CHUNK_OFFSET) {
    return getArtworks(chunkId - ARTWORK_CHUNK_OFFSET);
  }

  if (Number.isFinite(chunkId) && chunkId >= GALLERY_CHUNK_OFFSET) {
    return getGalleryImages(chunkId - GALLERY_CHUNK_OFFSET);
  }

  // Chunk 1000: the highlight pages. 1001+ (the old reader-page chunks) are empty.
  if (Number.isFinite(chunkId) && chunkId >= PAGE_CHUNK_OFFSET) {
    return chunkId === PAGE_CHUNK_OFFSET ? getHighlightPages() : [];
  }

  // Chunk 900: the priority books (#1092). 901-999 are empty; book chunks are 2..899.
  if (chunkId === PRIORITY_BOOK_CHUNK_ID) return getPriorityBooks();
  if (Number.isFinite(chunkId) && chunkId > PRIORITY_BOOK_CHUNK_ID) return [];

  // Chunk 2+: Books (paginated)
  const bookChunkIndex = (chunkId ?? -1) - 2;
  if (!Number.isFinite(bookChunkIndex) || bookChunkIndex < 0) return [];
  return getBooks(bookChunkIndex);
}

// Internal, draft and archived pages (src/lib/page-status.ts) never go in the
// sitemap. Applied to the hand-written and named-page chunks; the book, page,
// gallery and artwork chunks are per-record and are not listed there.
function livePagesOnly(entries: MetadataRoute.Sitemap): MetadataRoute.Sitemap {
  return entries.filter((e) => isLivePath(new URL(e.url).pathname));
}

// --- Static content ---

function staticPages(): MetadataRoute.Sitemap {
  return [
    { url: BASE_URL, lastModified: new Date(), changeFrequency: 'daily', priority: 1 },
    { url: `${BASE_URL}/search`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.8 },
    { url: `${BASE_URL}/browse`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/categories`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/encyclopedia`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/vision`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/ai-partners`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/census`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/about/progress`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/progress`, lastModified: new Date('2026-12-11'), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE_URL}/developers`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/connect`, lastModified: new Date('2026-09-29'), changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/gallery`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.7 },
    { url: `${BASE_URL}/collections`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/libraries`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/new-in-english`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.7 },
    { url: `${BASE_URL}/explore`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/explore/map`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/explore/timeline`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/gallery/collections`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.6 },
    { url: `${BASE_URL}/articles`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.8 },
    { url: `${BASE_URL}/curated`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/support`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/support/business`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/es/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE_URL}/la/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE_URL}/nl/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE_URL}/zh/about`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.7 },
    { url: `${BASE_URL}/es/support/business`, lastModified: new Date(), changeFrequency: 'monthly', priority: 0.5 },
  ];
}

// Read the same `posts` array the blog index renders — single source of truth,
// so the sitemap never drifts from the published posts (the old hardcoded list
// was missing ~half of them, including every recent post).
// lastModified is the post's last revision (src/generated/blog-revisions.json),
// falling back to its published date, so crawlers see which posts changed;
// new Date() claimed every post changed on every build.
function blogPosts(): MetadataRoute.Sitemap {
  const revisions = blogRevisions as Record<string, { revised?: string }>;
  const posts: MetadataRoute.Sitemap = blogPostList.map((post) => {
    const revised = revisions[post.slug]?.revised;
    // Date.parse reads "6 October 2026" as local midnight; pin it to UTC.
    const d = new Date(Date.parse(post.date));
    const dated = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    return {
      url: `${BASE_URL}/articles/${post.slug}`,
      lastModified: revised ? new Date(revised) : Number.isNaN(dated.getTime()) ? new Date() : dated,
      changeFrequency: 'monthly' as const,
      priority: 0.8,
    };
  });
  // The category pages (/articles/tours etc.), one per kind in posts.ts.
  const kinds: MetadataRoute.Sitemap = BLOG_KINDS.map((kind) => ({
    url: `${BASE_URL}/articles/${kind}`,
    lastModified: new Date(),
    changeFrequency: 'weekly' as const,
    priority: 0.7,
  }));
  return [...posts, ...kinds];
}

// The 四部 catalogue (#8035), in both languages: empty classes included, since the page says plainly what we lack.
function sibuPages(): MetadataRoute.Sitemap {
  const at = (path: string, priority: number) => ({ url: `${BASE_URL}${path}`, lastModified: new Date(), changeFrequency: 'monthly' as const, priority });
  return [
    at('/sibu', 0.6),
    at('/zh/sibu', 0.7),
    at('/zh/collections', 0.7),
    ...sibuCodes().flatMap((code) => [at(`/sibu/${code}`, 0.5), at(`/zh/sibu/${code}`, 0.6)]),
  ];
}

// The conceptual histories (#7623): index, each concept, its essays, its
// claims index, its sources view (#7646) and one claims page per domain. Listed here (chunk 0) so embed-site-pages.mjs indexes them into
// site_pages; it crawls the static routes plus this chunk, and these are dynamic.
function historyPages(): MetadataRoute.Sitemap {
  const lastModified = new Date(`${HISTORIES.generated}T00:00:00Z`);
  const at = (path: string, priority: number) => ({ url: `${BASE_URL}${path}`, lastModified, changeFrequency: 'monthly' as const, priority });
  return [
    at('/explore/histories', 0.7),
    ...HISTORIES.concepts.flatMap((c) => [
      at(`/explore/histories/${c.slug}`, 0.7),
      ...c.essays.map((e) => at(`/explore/histories/${c.slug}/${e.slug}`, 0.6)),
      at(`/explore/histories/${c.slug}/claims`, 0.5),
      // the sources view, where the concept has a map (#7646); its old /explore/maps/<c> address redirects here and is not listed
      ...(() => { const t = mapThemeForConcept(c.slug); const href = t && sourcesHref(t); return href ? [at(href, 0.6)] : []; })(),
      ...c.domains.map((d) => at(`/explore/histories/${c.slug}/claims/${d}`, 0.5)),
    ]),
  ];
}

function categoryPages(): MetadataRoute.Sitemap {
  return [
    'alchemy', 'hermeticism', 'jewish-kabbalah', 'christian-cabala',
    'neoplatonism', 'rosicrucianism', 'freemasonry', 'natural-philosophy',
    'astrology', 'natural-magic', 'ritual-magic', 'theurgy', 'mysticism',
    'theology', 'medicine', 'gnosticism', 'theosophy', 'pythagoreanism',
    'divination', 'ars-notoria', 'paracelsian', 'spiritual-alchemy',
    'christian-mysticism', 'prisca-theologia', 'florentine-platonism',
    'renaissance', 'reformation', 'enlightenment', '19th-century-revival',
  ].map((slug) => ({
    url: `${BASE_URL}/categories/${slug}`,
    lastModified: new Date(),
    changeFrequency: 'weekly' as const,
    priority: 0.7,
  }));
}

// --- Dynamic DB-driven content ---

// Chapter pages (#1096). A chunk is a fixed run of books, not of URLs, so the index can size it
// from a book count; at most MAX_CHAPTER_PAGES_PER_BOOK each keeps a chunk within 50,000 URLs.
// The same selector the route uses decides which chapters are listed.
async function getChapterPages(chunkIndex: number): Promise<MetadataRoute.Sitemap> {
  return safeQuery('chapter-pages', async (db) => {
    const books = await db.collection('books').find(CHAPTER_SITEMAP_BOOK_FILTER, {
      projection: { ...CHAPTER_SELECT_PROJECTION, updated_at: 1 },
      sort: { _id: 1 },
      skip: chunkIndex * CHAPTER_BOOKS_PER_CHUNK,
      limit: CHAPTER_BOOKS_PER_CHUNK,
      maxTimeMS: 25000,
    }).toArray();
    const out: MetadataRoute.Sitemap = [];
    for (const book of books) {
      const updated = book.updated_at ? new Date(book.updated_at) : null;
      const lastModified = updated && !isNaN(updated.getTime()) ? updated : undefined;
      for (const entry of selectChapterPages(book as unknown as ChapterBook)) {
        out.push({ url: `${BASE_URL}${entry.path}`, ...(lastModified ? { lastModified } : {}), changeFrequency: 'monthly', priority: 0.6 });
      }
    }
    return out;
  }, []);
}

// The URL entry for one book front page, shared by the book chunks and the priority chunk.
type SitemapBook = {
  slug?: string; updated_at?: unknown; pages_ocr?: number | null; pages_translated?: number | null;
  is_first_translation?: boolean; human_read_count?: number;
};
const BOOK_SITEMAP_PROJECTION = { slug: 1, updated_at: 1, pages_ocr: 1, pages_translated: 1, is_first_translation: 1, human_read_count: 1 };

function bookEntries(books: SitemapBook[]): MetadataRoute.Sitemap {
  return books
    // Same rule as the book page's robots meta (src/lib/book-indexable.ts): a
    // noindex page in a sitemap is a contradiction Search Console reports.
    .filter((book) => book.slug && bookIsIndexable(book))
    .map((book) => {
      let lastModified: Date;
      try {
        lastModified = book.updated_at ? new Date(book.updated_at as string | Date) : new Date();
        if (isNaN(lastModified.getTime())) lastModified = new Date();
      } catch {
        lastModified = new Date();
      }

      const translated = (book.pages_translated ?? 0) > 0;
      let priority = 0.5;
      if (translated) priority = 0.7;
      if (book.is_first_translation) priority = 0.85;
      // Reading visits by people (#5048); read_count is inflated by proxy pools. 5 visits ≈ 990 live books.
      if ((book.human_read_count ?? 0) >= 5) priority = Math.max(priority, 0.85);
      if (book.is_first_translation && translated) priority = 0.9;

      return {
        url: `${BASE_URL}/book/${book.slug}`,
        lastModified,
        changeFrequency: 'weekly' as const,
        priority,
      };
    });
}

async function getBooks(chunkIndex: number): Promise<MetadataRoute.Sitemap> {
  const bookFilter = await sitemapBookFilter();
  return safeQuery('books', async (db) => {
    const books = await db.collection('books').find(
      // Shared with the index count (#78): slugged, live books, including
      // untranslated and short ones, minus BPH's (they redirect to the BPH host).
      bookFilter,
      {
        projection: BOOK_SITEMAP_PROJECTION,
        sort: { _id: 1 },
        skip: chunkIndex * BOOKS_PER_CHUNK,
        limit: BOOKS_PER_CHUNK,
        maxTimeMS: 25000,
      }
    ).toArray();
    return bookEntries(books as SitemapBook[]);
  }, [] as MetadataRoute.Sitemap);
}

// Priority chunk (#1092): the books a searcher can actually read, most-read first.
// Google fetches only ~150-250 of our HTML pages a day and we list ~114K URLs, so
// both indexes name this chunk right after the static pages. Its URLs are also in
// the book chunks; a URL may appear in two sitemaps. Measured 2026-12-08: 29,725
// live books are readable in English; the top 5,000 by human reads all have at
// least one read, and the query takes ~5 s.
async function getPriorityBooks(): Promise<MetadataRoute.Sitemap> {
  const bookFilter = await sitemapBookFilter();
  return safeQuery('priority-books', async (db) => {
    const books = await db.collection('books').find(
      { ...bookFilter, ...READABLE_IN_ENGLISH_FILTER },
      {
        projection: BOOK_SITEMAP_PROJECTION,
        sort: { human_read_count: -1, _id: 1 },
        limit: PRIORITY_BOOKS_PER_CHUNK,
        maxTimeMS: 25000,
      }
    ).toArray();
    return bookEntries(books as SitemapBook[]);
  }, [] as MetadataRoute.Sitemap);
}

// Highlight pages (#1158): the single pages of books every search crawler may read, from
// src/generated/highlight-pages.json, the list the proxy, robots.txt and the page's
// canonical also read. Every other reader page names its book's front page as
// canonical (and is noindex, SEARCH_ENGINES_KEPT_ON_PAGES being empty), so a
// sitemap must not offer it. The builder (scripts/seo/build-highlight-page-list.mjs)
// already kept only visible, unheld, non-BPH books and live, kept pages.
function getHighlightPages(): MetadataRoute.Sitemap {
  const lastModified = new Date(HIGHLIGHT_LIST_DATE);
  return highlightPageEntries().map(([pageId, slug]) => ({
    url: `${BASE_URL}/book/${slug}/page/${pageId}`,
    ...(isNaN(lastModified.getTime()) ? {} : { lastModified }),
    changeFrequency: 'monthly' as const,
    // Below every book front page (0.5–0.9): the front page, with its contents and
    // summary, is the place we want a crawler to rank first.
    priority: 0.4,
  }));
}

// Gallery-image landing pages with their plate as an <image:loc> entry, so
// Google Images can index the ~150K public illustrations (issue #4357 Phase 1).
// The image files live on images.sourcelibrary.org (crawlable: no robots.txt,
// Googlebot-Image fetches return 200) — cross-host image URLs are permitted by
// the sitemap protocol.
async function getGalleryImages(chunkIndex: number): Promise<MetadataRoute.Sitemap> {
  return safeQuery('gallery-images', async (db) => {
    const images = await db.collection('gallery_images').find(
      GALLERY_SITEMAP_FILTER,
      {
        projection: { _id: 0, id: 1, image_url: 1, extracted_url: 1, updated_at: 1 },
        sort: { _id: 1 },
        skip: chunkIndex * GALLERY_PER_CHUNK,
        limit: GALLERY_PER_CHUNK,
        maxTimeMS: 60000,
      }
    ).toArray();

    return images
      .filter((img) => typeof img.id === 'string' && img.id !== '')
      .map((img) => {
        let lastModified: Date;
        try {
          lastModified = img.updated_at ? new Date(img.updated_at) : new Date();
          if (isNaN(lastModified.getTime())) lastModified = new Date();
        } catch {
          lastModified = new Date();
        }
        return {
          url: `${BASE_URL}/gallery/image/${encodeURIComponent(img.id)}`,
          lastModified,
          changeFrequency: 'monthly' as const,
          priority: 0.6,
          // The plate's own crop, not the page it sits on (image_url is the
          // whole page scan); same preference as the landing page's og:image.
          images: [(img.extracted_url || img.image_url) as string],
        };
      });
  }, [] as MetadataRoute.Sitemap);
}

// Artwork landing pages (/artwork/[slug]) with their primary image (#4357).
async function getArtworks(chunkIndex: number): Promise<MetadataRoute.Sitemap> {
  return safeQuery('artworks', async (db) => {
    const artworks = await db.collection('books').find(
      ARTWORK_SITEMAP_FILTER,
      {
        projection: { _id: 0, slug: 1, archived_full_url: 1, thumbnail_blob: 1, thumbnail: 1, updated_at: 1 },
        sort: { _id: 1 },
        skip: chunkIndex * ARTWORKS_PER_CHUNK,
        limit: ARTWORKS_PER_CHUNK,
        maxTimeMS: 60000,
      }
    ).toArray();

    return artworks
      .filter((art) => typeof art.slug === 'string' && art.slug !== '')
      .map((art) => {
        let lastModified: Date;
        try {
          lastModified = art.updated_at ? new Date(art.updated_at) : new Date();
          if (isNaN(lastModified.getTime())) lastModified = new Date();
        } catch {
          lastModified = new Date();
        }
        // Our full-size copy, as the page's ImageObject contentUrl uses: in a sample of 200,
        // 169 thumbnails were under 300 px on the long side, too small to rank in image search.
        const image = art.archived_full_url || art.thumbnail_blob || art.thumbnail;
        return {
          url: `${BASE_URL}/artwork/${encodeURIComponent(art.slug)}`,
          lastModified,
          changeFrequency: 'monthly' as const,
          priority: 0.6,
          ...(typeof image === 'string' && image ? { images: [image] } : {}),
        };
      });
  }, [] as MetadataRoute.Sitemap);
}

async function getCollections(): Promise<MetadataRoute.Sitemap> {
  return safeQuery('collections', async (db) => {
    const collections = await db.collection('collections').find(
      { visible: true },
      { projection: { slug: 1, updated_at: 1 }, maxTimeMS: 5000 }
    ).toArray();

    return collections.map((col) => ({
      url: `${BASE_URL}/collections/${col.slug}`,
      lastModified: col.updated_at ? new Date(col.updated_at) : new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    }));
  }, [] as MetadataRoute.Sitemap);
}

async function getLibraries(): Promise<MetadataRoute.Sitemap> {
  return safeQuery('libraries', async (db) => {
    const libraries = await db.collection('libraries').find(
      {},
      { projection: { slug: 1, updated_at: 1 }, maxTimeMS: 5000 }
    ).toArray();

    return libraries.map((lib) => ({
      url: `${BASE_URL}/libraries/${lib.slug}`,
      lastModified: lib.updated_at ? new Date(lib.updated_at) : new Date(),
      changeFrequency: 'monthly' as const,
      priority: 0.5,
    }));
  }, [] as MetadataRoute.Sitemap);
}

async function getLanguages(): Promise<MetadataRoute.Sitemap> {
  return safeQuery('languages', async (db) => {
    const languages = await db.collection('books').aggregate([
      { $match: { visible: true, pages_count: { $gt: 0 }, language: { $exists: true, $ne: null } } },
      { $group: { _id: '$language', count: { $sum: 1 } } },
      { $match: { count: { $gte: 5 } } },
    ], { maxTimeMS: 10000 }).toArray();

    return languages.map((lang) => ({
      url: `${BASE_URL}/languages/${languageSlug(lang._id as string)}`,
      lastModified: new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.5,
    }));
  }, [] as MetadataRoute.Sitemap);
}

// List each work once, at the URL its page declares as <link rel=canonical>
// (generateMetadata in src/app/work/[id]/page.tsx). Raw work_id forms such as
// `kr:KR6q0012` redirect to a canon slug or canonicalise to the editions'
// work_slug; listing them put ~2.8K redirecting URLs in the sitemap (#2266).
async function getWorks(): Promise<MetadataRoute.Sitemap> {
  return safeQuery('works', async (db) => {
    const works = await db.collection('books').aggregate([
      { $match: { work_id: { $exists: true, $ne: null }, visible: true } },
      // $min skips null/missing: a work_slug if any edition carries one.
      { $group: { _id: '$work_id', count: { $sum: 1 }, work_slug: { $min: '$work_slug' } } },
      { $match: { count: { $gte: 2 } } },
    ], { maxTimeMS: 10000 }).toArray();

    const paths = new Set<string>();
    for (const w of works) {
      const workId = String(w._id);
      const canon = canonWorkForWorkId(workId);
      const slug = canon ? canon.slug : (typeof w.work_slug === 'string' && w.work_slug ? w.work_slug : workId);
      paths.add(`/work/${encodeURIComponent(slug)}`);
    }

    return [...paths].sort().map((path) => ({
      url: `${BASE_URL}${path}`,
      lastModified: new Date(),
      changeFrequency: 'monthly' as const,
      priority: 0.5,
    }));
  }, [] as MetadataRoute.Sitemap);
}

// Author pages (#2266). Author pages are strong hubs (each links every book by
// that person) but were reachable only through book pages. List exactly the
// URLs book pages already link to — authorUrl() prefers books.author_id, the
// canonical authors._id — for authors with at least one live book. Merged
// tombstones are skipped (they redirect to their primary, which is listed in
// its own right), as are ids with no authors doc.
async function getAuthors(): Promise<MetadataRoute.Sitemap> {
  return safeQuery('authors', async (db) => {
    const ids = await db.collection('books').distinct(
      'author_id',
      { visible: true, pages_count: { $gt: 0 }, author_id: { $type: 'string', $ne: '' } },
      { maxTimeMS: 20000 }
    );
    const authors = await db.collection<{ _id: string; updated_at?: Date }>('authors').find(
      { _id: { $in: ids }, merged_into: { $exists: false } },
      { projection: { _id: 1, updated_at: 1 }, maxTimeMS: 20000 }
    ).toArray();

    return authors.map((a) => ({
      url: `${BASE_URL}/author/${encodeURIComponent(a._id)}`,
      lastModified: a.updated_at ? new Date(a.updated_at) : new Date(),
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    }));
  }, [] as MetadataRoute.Sitemap);
}
