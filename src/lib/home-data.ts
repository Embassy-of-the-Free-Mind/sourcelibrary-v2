import { ObjectId } from 'mongodb';
import { getReadDb } from '@/lib/mongodb';
import { Book } from '@/lib/types';
import { type CollectionForGrid } from '@/components/book/BookLibrary';
import { sortCollections, withTimeout, coverOverride, cardImageCandidates, isHighlightMember } from '@/lib/collections-utils';
import { readCardFraming, type CardFraming } from '@/lib/collection-card-image';
import { browseBooks, type CatalogBook } from '@/lib/books-catalog';
import { toGalleryCardUrl, toGalleryFullUrl } from '@/lib/utils';
import { type Plate } from '@/components/GalleryMasonry';
import { type HomeLang, COLLECTION_NAMES, NATIVE_SHELF_LANGUAGE, NATIVE_SHELF_LEAD_IDS, NATIVE_SHOWCASE_SLUGS, NATIVE_SUBJECT_SHELVES } from '@/lib/home-i18n';
import { getEsSpanishCollectionCard, type EsSpanishCollectionCard } from '@/lib/es-collections';
import { localizedEditionFilterIndexed, localizedCollection, hasLocalizedEdition, LOCALIZED_CARD_PROJECTION, type LocalizedCollectionMap } from '@/lib/localized';
import { readsOriginal, type Locale } from '@/lib/locale-path';
import { SITE_STATS_FALLBACK } from '@/lib/site-stats';
import { dedupeHomeSections } from '@/lib/home-dedupe';
import { OWNERSHIP_IMAGE_TYPES } from '@/lib/gallery-image-types';

// Shared data layer for the homepage. Both the English `/` route and the
// Spanish `/es` route fetch through getHomeData() so the two pages can never
// drift apart in what they show — only the surrounding copy differs.

// ---------- Book projection shared across queries ----------

const BOOK_PROJECTION = {
  _id: 0,
  id: { $ifNull: ['$id', { $toString: '$_id' }] },
  slug: 1,
  tenantId: 1,
  title: 1,
  display_title: 1,
  author: 1,
  thumbnail: 1,
  thumbnail_blob: 1,
  image_display: 1,
  image_thumb: 1,
  language: 1,
  published: 1,
  is_first_translation: 1,
  pages_count: { $ifNull: ['$pages_count', 0] },
  pages_translated: { $ifNull: ['$pages_translated', 0] },
  pages_ocr: { $ifNull: ['$pages_ocr', 0] },
  translation_percent: { $ifNull: ['$translation_percent', 0] },
  // Inputs of localizedTitle and hasLocalizedEdition, so a locale homepage can
  // show the Spanish gloss and tell which books exist in Spanish (#7496).
  // Title and byline only: the full `localized` adds every language's
  // summary and chapter list to the page payload.
  ...LOCALIZED_CARD_PROJECTION,
  pages_translated_es: 1,
};

// ---------- Data fetching ----------

async function getTenantSlugMap(db: any, tenantIds: string[]): Promise<Map<string, string>> {
  if (tenantIds.length === 0) return new Map();
  const tenants = await db.collection('tenants')
    .find({ id: { $in: tenantIds }, status: { $ne: 'deleted' } }, { projection: { _id: 0, id: 1, slug: 1 }, maxTimeMS: 5000 })
    .toArray();
  return new Map(tenants.map((tenant: any) => [tenant.id, tenant.slug]));
}

export interface FeaturedItem {
  collection: {
    slug: string;
    name: string;
    subtitle: string;
    description: string;
    book_count: number;
    artwork_count: number;
    hero_image: string | null;
    localized?: LocalizedCollectionMap | null;
  };
  books: any[];
  /** Every usable hero image, best first — dedupeHomeSections() takes the first
   *  one whose book is not already elsewhere on the page. */
  heroCandidates?: string[];
}

// A locale homepage features a collection with at least this many books
// readable in its language, when one exists (#7098).
const FEATURED_LOCALIZED_MIN = 3;

async function getFeaturedCollections(preferSlugs: string[] = [], lang: HomeLang = 'en'): Promise<FeaturedItem[]> {
  const db = await getReadDb();

  // Pick 1 random collection with enough books for the editorial spread.
  // homepage_exclude opts a collection out of this random rotation without
  // hiding its /collections page — set on sensitive collections (e.g. erotica)
  // that shouldn't front the site.
  const eligible = { book_count: { $gte: 10 }, parent: { $exists: false }, type: { $ne: 'curated' }, collection_type: { $ne: 'visual_art' }, visible: true, homepage_exclude: { $ne: true } };
  const sampleOne = (match: Record<string, unknown>) => db.collection('collections').aggregate([
    { $match: match },
    { $sample: { size: 1 } },
  ]).toArray();
  // On a locale homepage, draw from the collections that hold editions in the
  // page's language first: an /es band of eight English-only books sends every
  // click to an English page (#7098). Falls back to the whole rotation.
  let collections = preferSlugs.length > 0 ? await sampleOne({ ...eligible, slug: { $in: preferSlugs } }) : [];
  if (collections.length === 0) collections = await sampleOne(eligible);

  if (collections.length === 0) return [];

  const allSlugs = collections.map(c => c.slug);
  const bookProjection = { _id: 0, id: { $ifNull: ['$id', { $toString: '$_id' }] }, slug: 1, tenantId: 1, title: 1, display_title: 1, author: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1, collections: 1, pages_count: 1, resource_type: 1,
    // Both inputs of hasLocalizedEdition, so a locale homepage links a book with
    // no edition in its language straight to the English page (#7076).
    language: 1, pages_translated_es: 1, ...LOCALIZED_CARD_PROJECTION };

  // Collect curated book IDs from highlighted_books (tier 1 & 2 preferred)
  const highlightedIdsBySlug = new Map<string, string[]>();
  const allHighlightedIds: string[] = [];
  for (const col of collections) {
    const highlighted = (col.highlighted_books || [])
      .filter((b: { tier?: number }) => !b.tier || b.tier <= 2)
      .slice(0, 10)
      .map((b: { book_id: string }) => b.book_id);
    highlightedIdsBySlug.set(col.slug as string, highlighted);
    allHighlightedIds.push(...highlighted);
  }

  // Fetch highlighted books by ID (these are curated, high-quality picks)
  const highlightedBooks = allHighlightedIds.length > 0
    ? await db.collection('books').aggregate([
      { $match: { $or: [{ id: { $in: allHighlightedIds } }, { _id: { $in: allHighlightedIds } }], visible: true, pages_count: { $gt: 0 }, pages_translated: { $gt: 0 } } },
      { $project: bookProjection },
    ], { maxTimeMS: 8000 }).toArray()
    : [];

  // Index highlighted books by their ID for fast lookup
  const highlightedById = new Map(highlightedBooks.map(b => [b.id, b]));

  // Build book lists per collection from curated highlights
  const booksBySlug = new Map<string, typeof highlightedBooks>();
  for (const col of collections) {
    const slug = col.slug as string;
    const ids = highlightedIdsBySlug.get(slug) || [];
    // Members only (#6899): a stale highlight id must not put a non-member on the collection's card.
    const books = ids.map(id => highlightedById.get(id)).filter(b => isHighlightMember(b, slug)) as typeof highlightedBooks;
    booksBySlug.set(slug, books);
  }

  // On a locale homepage a band that can be all editions in the page's language
  // is: every other card opens an English page (#7496). The draw above prefers
  // collections holding FEATURED_LOCALIZED_MIN of them; below that floor the
  // curated mixed band stays.
  const editionBands = new Set<string>();
  if (lang !== 'en' && !readsOriginal(lang)) {
    const editionFilter = await localizedEditionFilterIndexed(db, lang);
    for (const slug of allSlugs) {
      const inLang = await db.collection('books').aggregate([
        { $match: { collections: slug, visible: true, pages_count: { $gt: 0 }, ...editionFilter } },
        { $sort: { read_count: -1 } },
        { $limit: 10 },
        { $project: bookProjection },
      ], { maxTimeMS: 8000 }).toArray();
      if (inLang.length >= FEATURED_LOCALIZED_MIN) {
        booksBySlug.set(slug, inLang);
        editionBands.add(slug);
      }
    }
  }

  // For collections with fewer than 10 highlighted books, backfill from general query
  // An edition band is never topped up with English-only books.
  const slugsNeedingMore = allSlugs.filter(s => !editionBands.has(s) && (booksBySlug.get(s)?.length || 0) < 10);
  if (slugsNeedingMore.length > 0) {
    const existingIds = new Set([...booksBySlug.values()].flat().map(b => b.id));
    const backfillBooks = await db.collection('books').aggregate([
      { $match: { collections: { $in: slugsNeedingMore }, visible: true, pages_count: { $gt: 0 }, pages_translated: { $gt: 0 }, thumbnail_blob: { $exists: true, $ne: null } } },
      { $sort: { read_count: -1 } },
      { $limit: slugsNeedingMore.length * 10 },
      { $project: bookProjection },
    ], { maxTimeMS: 8000 }).toArray();

    for (const book of backfillBooks) {
      if (existingIds.has(book.id)) continue;
      const bookCollections = Array.isArray(book.collections) ? book.collections : [];
      for (const slug of slugsNeedingMore) {
        if (bookCollections.includes(slug)) {
          const arr = booksBySlug.get(slug) || [];
          if (arr.length < 10) {
            arr.push(book);
            booksBySlug.set(slug, arr);
            existingIds.add(book.id);
          }
        }
      }
    }
  }

  // ---------- Gallery images: read pre-curated data from collection docs ----------
  // Curated by scripts/maintenance/curate-collection-gallery.mjs — no heavy joins needed.

  const tenantIds = [...new Set([
    ...collections.map((collection: any) => collection.tenantId).filter(Boolean),
    ...highlightedBooks.map((book: any) => book.tenantId).filter(Boolean),
  ])];
  const tenantSlugMap = await getTenantSlugMap(db, tenantIds);

  const results = collections.map((collection) => {
    // Prefer curated_gallery images (gallery illustrations) for full-bleed hero
    const gallery = collection.curated_gallery || [];
    const galleryHero = gallery.find((img: Record<string, unknown>) => img && img.image_url);
    let heroUrl = (galleryHero?.image_url || null) as string | null;

    // Fall back to featured_images
    if (!heroUrl) {
      const images = collection.featured_images || [];
      const hero = images.find(
        (img: unknown) => typeof img === 'string' || (img && typeof img === 'object' && ((img as Record<string, unknown>).extracted_url || (img as Record<string, unknown>).image_url || (img as Record<string, unknown>).thumbnail_url))
      );
      // Prefer thumbnail for card grids — extracted images are ~2MB vs ~38KB thumbnails
      heroUrl = typeof hero === 'string' ? hero : ((hero as Record<string, unknown>)?.thumbnail_url || (hero as Record<string, unknown>)?.extracted_url || (hero as Record<string, unknown>)?.image_url || null) as string | null;
    }

    const books = (booksBySlug.get(collection.slug as string) || []).map(({ collections: _c, ...rest }) => ({
      ...rest,
      tenant_slug: rest.tenantId ? tenantSlugMap.get(rest.tenantId) || null : null,
    }));

    // Fall back to hardcoded hero image if DB doesn't have images
    const fallbackHero = FALLBACK_COLLECTIONS.find(f => f.slug === collection.slug)?.hero_image;
    // The same preference order as heroUrl above, but every candidate, so the
    // cross-section de-dupe can skip a book already shown higher on the page.
    const heroCandidates = [...new Set([
      ...gallery.map((img: Record<string, unknown>) => img?.image_url as string | undefined),
      ...(collection.featured_images || []).map((img: unknown) => typeof img === 'string' ? img
        : ((img as Record<string, unknown>)?.thumbnail_url || (img as Record<string, unknown>)?.extracted_url || (img as Record<string, unknown>)?.image_url) as string | undefined),
      heroUrl, fallbackHero,
    ].filter((u): u is string => typeof u === 'string' && u.length > 0))];
    return {
      heroCandidates,
      collection: {
        slug: collection.slug as string,
        name: collection.name as string,
        subtitle: (collection.subtitle || '') as string,
        description: (collection.description || '') as string,
        book_count: (collection.book_count || 0) as number,
        artwork_count: (collection.artwork_count || 0) as number,
        hero_image: (heroUrl || fallbackHero || null) as string | null,
        localized: (collection.localized ?? null) as LocalizedCollectionMap | null,
      },
      books: JSON.parse(JSON.stringify(books)),
    };
  });

  // Only return collections that have translated books to show
  return results.filter(r => r.books.length > 0);
}

/** One curated exhibition on the homepage showcase: the name, its one-line
 *  hook (the collection's `subtitle`), and the card image chain. */
export interface CuratedShowcaseItem {
  slug: string;
  name: string;
  subtitle: string;
  book_count: number;
  artwork_count: number;
  imageCandidates: string[];
  /** The same chain with full-resolution gallery crops first — for the lead
   *  card, whose slot is ~800px wide and would upscale the 300px thumb the
   *  `hero_image` field usually holds into a blur. */
  leadImageCandidates: string[];
  framing?: CardFraming;
}

export interface CuratedShowcase {
  items: CuratedShowcaseItem[];
  /** How many published exhibitions /curated lists — the "All N exhibitions" link. */
  total: number;
}

/**
 * The homepage's editorial showcase: four published curated exhibitions, drawn
 * from those with a one-line hook, a cover, and enough books to be worth a
 * visit. The subject index below the showcase is the stable part of the
 * section; this part rotates once a day (SHOWCASE_ROTATION_MS).
 * `homepage_exclude` opts an exhibition out without unpublishing it.
 * On an original-text site (`/la`, `/nl`, `/zh`) the draw is limited to
 * exhibitions that have a hand-written name in that language, so a card there
 * is never titled in English (#6278).
 */
async function getCuratedShowcase(lang: HomeLang): Promise<CuratedShowcase> {
  const db = await getReadDb();
  const published = { type: 'curated', published: true, visible: { $ne: false } };
  // A pinned set (NATIVE_SHOWCASE_SLUGS) is any published collection, curated or
  // not; `total` still counts the curated exhibitions behind the "all" link.
  const pinned = NATIVE_SHOWCASE_SLUGS[lang];
  const pool = pinned
    ? { slug: { $in: pinned }, published: true, visible: { $ne: false } }
    : {
        ...published,
        ...(readsOriginal(lang) ? { slug: { $in: Object.keys(COLLECTION_NAMES[lang] ?? {}) } } : {}),
        homepage_exclude: { $ne: true },
        book_count: { $gte: 15 },
        subtitle: { $type: 'string', $nin: ['', '-'] },
      };
  const [total, docs] = await Promise.all([
    db.collection('collections').countDocuments(published, { maxTimeMS: 5000 }),
    db.collection('collections').aggregate([
      {
        $match: {
          ...pool,
          $or: [
            { hero_image: { $type: 'string', $nin: [''] } },
            { 'featured_images.0': { $exists: true } },
          ],
        },
      },
      // A pinned set is a decision, so it keeps its order (the first is the large
      // lead card). The open pool (under a hundred exhibitions) is read in slug
      // order and drawn below with a seed that changes once a day.
      { $sort: { slug: 1 } },
      { $project: { _id: 0, slug: 1, name: 1, subtitle: 1, localized: 1, book_count: 1, artwork_count: 1, hero_image: 1, card_framing: 1, featured_images: { $slice: ['$featured_images', 4] } } },
    ], { maxTimeMS: 5000 }).toArray(),
  ]);
  if (pinned) docs.sort((a, b) => pinned.indexOf(a.slug as string) - pinned.indexOf(b.slug as string));
  // The open pool used `$sample` on every 60-second revalidation, so two visits
  // minutes apart showed different exhibitions for no reason a reader could
  // see (#1898). One draw per day: the same four for everyone all day.
  else docs.splice(0, docs.length, ...seededPick(docs, 4, Math.floor(Date.now() / SHOWCASE_ROTATION_MS)));

  const items: CuratedShowcaseItem[] = docs.map((doc) => {
    const imageCandidates = cardImageCandidates(doc.featured_images, coverOverride(doc.slug), doc.hero_image);
    const full = imageCandidates.map(toGalleryFullUrl).filter((u): u is string => Boolean(u));
    // On /es the card reads the collection's Spanish copy; a hook with no
    // Spanish version is dropped rather than shown in English (#7496).
    const copy = lang === 'es' ? localizedCollection(doc, lang) : null;
    return {
      slug: doc.slug as string,
      name: (copy ? copy.name : doc.name) as string,
      subtitle: (copy ? (doc.localized?.es?.subtitle || '') : (doc.subtitle || '')) as string,
      book_count: (doc.book_count || 0) as number,
      artwork_count: (doc.artwork_count || 0) as number,
      imageCandidates,
      leadImageCandidates: [...new Set([...full, ...imageCandidates])],
      framing: readCardFraming(doc.card_framing),
    };
  }).filter((item) => item.imageCandidates.length > 0);

  return { items, total };
}

async function getRemainingCollections(): Promise<CollectionForGrid[]> {
  const db = await getReadDb();
  const docs = await db.collection('collections').find({ parent: { $exists: false }, type: { $ne: 'curated' }, visible: true, 'highlighted_books.0': { $exists: true } }).toArray();

  const tenantIds = [...new Set(docs.map((doc: any) => doc.tenantId).filter(Boolean))];
  const tenantSlugMap = await getTenantSlugMap(db, tenantIds);

  const result = docs.map(({ _id, ...rest }) => {
    const images = rest.featured_images || [];
    const hero = images.find(
      (img: unknown) => typeof img === 'string' || (img && typeof img === 'object' && ((img as Record<string, unknown>).thumbnail_url || (img as Record<string, unknown>).extracted_url || (img as Record<string, unknown>).image_url))
    );
    // Prefer thumbnail for card grids — extracted images are ~2MB vs ~38KB thumbnails
    const featuredUrl = typeof hero === 'string' ? hero : ((hero as Record<string, unknown>)?.thumbnail_url || (hero as Record<string, unknown>)?.extracted_url || (hero as Record<string, unknown>)?.image_url || null) as string | null;
    // Honour the curated cover with the SAME precedence as the /collections card
    // helper (cardImageCandidates): coverOverride → hero_image → featured_images.
    // Without this the homepage grid ignored `hero_image` and showed a different
    // image than /collections for every collection with a curated cover.
    const heroUrl = coverOverride(rest.slug) || (rest.hero_image as string | undefined) || featuredUrl;
    const languageValues = Array.isArray(rest.languages)
      ? rest.languages
      : [];
    const languages = languageValues
      .map((language: unknown) => {
        if (typeof language === 'string') return language;
        if (language && typeof language === 'object' && typeof (language as { lang?: unknown }).lang === 'string') {
          return (language as { lang: string }).lang;
        }
        return null;
      })
      .filter((language: unknown): language is string => Boolean(language))
      .slice(0, 3);
    return {
      slug: rest.slug,
      tenant_slug: rest.tenantId ? tenantSlugMap.get(rest.tenantId) || null : null,
      name: rest.name,
      subtitle: rest.subtitle || '',
      description: rest.description || '',
      book_count: rest.book_count || 0,
      total_book_count: rest.total_book_count,
      artwork_count: rest.artwork_count || 0,
      hero_image: heroUrl as string | null,
      languages,
    };
  }) as CollectionForGrid[];

  // Fill in missing hero images from book thumbnails — batch query instead of N+1
  const missingHero = result.filter(c => !c.hero_image);
  if (missingHero.length > 0) {
    try {
      const missingSlugs = missingHero.map(c => c.slug);
      const heroBooks = await db.collection('books').aggregate([
        {
          $match: {
            collections: { $in: missingSlugs },
            visible: true,
            $or: [
              { thumbnail_blob: { $exists: true, $nin: [null, ''] } },
              { thumbnail: { $exists: true, $nin: [null, ''] } },
            ],
          },
        },
        { $project: { collections: 1, thumbnail_blob: 1, thumbnail: 1, image_display: 1, image_thumb: 1 } },
        { $limit: 50 },
      ], { maxTimeMS: 5000 }).toArray();

      for (const col of missingHero) {
        const book = heroBooks.find(b => Array.isArray(b.collections) && b.collections.includes(col.slug));
        if (book) {
          col.hero_image = (book.thumbnail_blob || book.thumbnail) as string;
        }
      }
    } catch {
      // Skip — gradient fallback will show
    }
  }

  // Fill in missing hero images from hardcoded fallback (DB may return collections
  // without featured_images during degraded performance or sparse data)
  const fallbackBySlug = new Map(FALLBACK_COLLECTIONS.map(c => [c.slug, c.hero_image]));
  for (const col of result) {
    if (!col.hero_image && fallbackBySlug.has(col.slug)) {
      col.hero_image = fallbackBySlug.get(col.slug) || null;
    }
  }

  return sortCollections(result);
}

async function getDiscoverBooks(): Promise<Book[]> {
  const db = await getReadDb();

  // $sample FIRST so MongoDB uses fast random cursor (O(1) when size < 5% of collection).
  // $match after $sample filters the random sample down.
  // Over-sample to account for hidden/untranslated books being filtered out.
  // `pages_translated >= 10` already excludes artworks today (they carry
  // pages_translated: 0), but the explicit content_type guard makes the
  // intent obvious and prevents a regression if the pages filter changes.
  const books = await db.collection('books').aggregate([
    { $sample: { size: 200 } },
    { $match: { visible: true, pages_translated: { $gte: 10 }, content_type: { $ne: 'artwork' } } },
    { $limit: 10 },
    { $project: BOOK_PROJECTION },
  ], { maxTimeMS: 8000 }).toArray();

  const tenantIds = [...new Set(books.map((book: any) => book.tenantId).filter(Boolean))];
  const tenantSlugMap = await getTenantSlugMap(db, tenantIds);
  const booksWithTenantSlug = books.map((book: any) => ({
    ...book,
    tenant_slug: book.tenantId ? tenantSlugMap.get(book.tenantId) || null : null,
  }));

  return JSON.parse(JSON.stringify(booksWithTenantSlug)) as Book[];
}

const RECENTLY_TRANSLATED_COUNT = 15;

// A book renders a real cover only when its thumbnail is a rehosted R2 URL
// (images.sourcelibrary.org) or a whitelisted Wikimedia Commons URL — those are
// the hosts the site CSP `img-src` allows. Freshly-imported books still point at
// the raw source (archive.org, …), which the browser blocks → the card falls
// back to a placeholder. We only want real covers in this slider, so filter to
// renderable ones. Mirrors the resolution order in getBookThumbnailUrl().
function hasRenderableCover(b: CatalogBook): boolean {
  const t = b.thumbnail || '';
  return t.includes('images.sourcelibrary.org/') || t.includes('upload.wikimedia.org/wikipedia/commons/');
}

// Collapse multi-volume sets / series to one entry so a single work (e.g. the
// 20-volume "Herculaneum Volumes") can't fill the whole slider. Key on the title
// with volume/part/collection markers, parentheticals, and digits stripped, plus
// the author.
export function workKey(b: CatalogBook): string {
  const title = (b.display_title || b.title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    // A Chinese volume suffix: 御製律呂正義後編·卷一百六~卷一百七 → 御製律呂正義後編.
    .replace(/[·・].*$/, '')
    .replace(/卷[一二三四五六七八九十百千首上中下0-9]+/g, '')
    .replace(/\b(vol|volume|part|book|tome|band|no|first collection|second collection)\.?\s*[ivxlcdm0-9]*\b/g, '')
    .replace(/[0-9]+/g, '')
    // Letters of every script: a-z alone erased CJK, Greek and Arabic titles, so every
    // such book by the same (or no) author collapsed into one card.
    .replace(/[^\p{L}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  return `${title}|${(b.author || '').toLowerCase().trim().slice(0, 18)}`;
}

// The 15 most recently translated *distinct* works that have a real cover.
// Reads the Supabase `books_catalog` mirror (indexed on `last_translation_at`)
// rather than Mongo — the equivalent Mongo sort is a 15s full scan because that
// field is unindexed, whereas this returns in well under a second. `hasTranslation`
// filters to books with a translated page (which also excludes artworks,
// pages_translated: 0) and browseBooks already constrains to `visible: true`.
// We over-fetch because the newest translations are batch imports whose covers
// aren't rehosted yet, and big multi-volume sets dedupe down (15 distinct
// cover-complete works currently sit within the first ~140 rows).
// With `language`, only books written in it (a native-first homepage).
async function getRecentlyTranslated(language?: string): Promise<CatalogBook[]> {
  const { books } = await browseBooks({
    hasTranslation: true,
    sort: 'last_translated',
    limit: 400,
    skipCount: true,
    ...(language ? { language } : {}),
  });

  const seen = new Set<string>();
  const out: CatalogBook[] = [];
  for (const b of books) {
    if (!hasRenderableCover(b)) continue;
    const key = workKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
    if (out.length >= RECENTLY_TRANSLATED_COUNT) break;
  }
  return out;
}

/**
 * The most-read works with an edition in `lang` (translated into it, or written
 * in it), with a real cover. Fills the "recently translated" slot on /es: the
 * English list there sent every card to an English page (#7496). Mongo, not the
 * catalog mirror, because the edition test is `localizedEditionFilterIndexed`.
 */
async function getEditionShelf(lang: Exclude<Locale, 'en'>): Promise<CatalogBook[]> {
  const db = await getReadDb();
  const editionFilter = await localizedEditionFilterIndexed(db, lang);
  const books = await db.collection('books').aggregate([
    { $match: { visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' }, ...editionFilter } },
    { $sort: { read_count: -1 } },
    { $limit: 120 },
    { $project: BOOK_PROJECTION },
  ], { maxTimeMS: 8000 }).toArray() as unknown as CatalogBook[];

  const seen = new Set<string>();
  const out: CatalogBook[] = [];
  for (const b of books) {
    if (!hasRenderableCover(b)) continue;
    const key = workKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
    if (out.length >= RECENTLY_TRANSLATED_COUNT) break;
  }
  return JSON.parse(JSON.stringify(out)) as CatalogBook[];
}

// ---------- The native shelf (the band under the /la, /nl, /zh hero, #6254, #6382) ----------

const NATIVE_SHELF_COUNT = 15;


/**
 * The most-read books WRITTEN in the page's language, for the band under the
 * hero: the one section of that page whose books are in the visitor's
 * language. Scans-only books count: a reader of Latin or Chinese reads the
 * page image, and serving those readers is why these sites exist (Derek,
 * 2026-10-22; #7176 published ~16K such books). Real covers, one card per work.
 * `leadIds` open the shelf in the order given (NATIVE_SHELF_LEAD_IDS); one that
 * has since been hidden simply drops out.
 */
async function getNativeShelf(language: string, leadIds: string[] = []): Promise<CatalogBook[]> {
  const [{ books }, leadRows] = await Promise.all([
    browseBooks({ language, sort: 'popular', limit: 200, skipCount: true }),
    leadIds.length
      ? getReadDb().then((db) => db.collection('books')
          .find({
            // By `id` OR `_id`: a re-minted `_id` hides a book from an `_id`-only lookup (book-deletion-and-identity.md).
            $or: [{ id: { $in: leadIds } }, { _id: { $in: leadIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id)) } }],
            visible: true,
            pages_count: { $gt: 0 },
          }, { projection: BOOK_PROJECTION, maxTimeMS: 8000 })
          .toArray()) as unknown as Promise<CatalogBook[]>
      : Promise.resolve([] as CatalogBook[]),
  ]);
  const lead = JSON.parse(JSON.stringify(
    leadIds.flatMap((id) => leadRows.filter((b) => b.id === id)),
  )) as CatalogBook[];
  const seen = new Set<string>();
  const out: CatalogBook[] = [];
  for (const b of [...lead, ...books]) {
    if (!hasRenderableCover(b)) continue;
    const key = workKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
    if (out.length >= NATIVE_SHELF_COUNT) break;
  }
  return out;
}

// The shelf's subtitle quotes how many books there are in the language (#7537).
// Its own query and timeout, so a slow count drops the number, never the shelf.
async function getNativeShelfTotal(language: string): Promise<number> {
  const { total } = await browseBooks({ language, limit: 1, exactCount: true });
  return total;
}

// ---------- Subject shelves (native-first homepages) ----------

const SUBJECT_SHELF_COUNT = 15;
// Below this many readable works a shelf reads as a stub; drop it.
const SUBJECT_SHELF_MIN = 6;

/**
 * One collection's most-read books WRITTEN in the page's language, for the
 * "分类书架" band on `/zh` (NATIVE_SUBJECT_SHELVES in home-i18n.ts). Same rules as
 * the native shelf: scans-only books count, real cover, one card per work.
 */
async function getSubjectShelf(slug: string, language: string): Promise<CatalogBook[]> {
  const { books } = await browseBooks({ collection: slug, language, sort: 'popular', limit: 200, skipCount: true });
  const seen = new Set<string>();
  const out: CatalogBook[] = [];
  for (const b of books) {
    if (!hasRenderableCover(b)) continue;
    const key = workKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
    if (out.length >= SUBJECT_SHELF_COUNT) break;
  }
  return out;
}

// ---------- The beginner's shelf (the /la "Tironibus" band, #6278) ----------

/**
 * Readable Latin, hand-picked, easiest first: what a teacher assigns and what a
 * learner can finish. One edition per work, each chosen against the other
 * editions we hold and checked against its page scans on 2026-10-08:
 * catalogued `Latin` (so `/la/book/…` exists), fully transcribed, legible.
 * Several are schoolbooks with a vernacular beside the Latin (the Orbis pictus
 * is Latin and German, the Janua Latin and Dutch, the Vestibulum Latin, German
 * and Polish, the Nepos has English notes); that is how they were printed.
 */
const BEGINNER_SHELF_IDS = [
  '69cfb6fe709cb88a028365a4', // Comenius, Orbis sensualium pictus (Nuremberg 1698)
  '694e7c5146953358dafc3867', // Comenius, Vestibulum (1644)
  '69c818926c6f3cc53c84911e', // Comenius, Janua linguarum reserata (1666)
  '69b65af418b87551bfd060ad', // Erasmus, De civilitate morum puerilium (1580)
  '69b21c6c429e087c6f8646f6', // Erasmus, Colloquia (1636)
  '69e7006a91015041e8f2131d', // Phaedrus, Fabulae Aesopiae (1701)
  '69af22d8b5227118e60e4a09', // Eutropius, Breviarium (1883)
  '69af22d9f98f6eff774cd5d3', // Cornelius Nepos, Vitae (1858)
  '69b2f450f9f1ad2b3b152c44', // Caesar, Commentarii (Estienne 1544)
  '69b2ff0ea1a4246ddb45adbb', // More, Utopia (Froben 1518)
];

// Looked up by `id` OR `_id` (book-deletion-and-identity.md), behind the same
// live filter as every public list. A book that is hidden, loses its cover or
// is recatalogued out of `Latin` drops off the shelf rather than rendering a
// card that 307s to the English page.
async function getBeginnerShelf(): Promise<CatalogBook[]> {
  const db = await getReadDb();
  const oids = BEGINNER_SHELF_IDS.map((id) => new ObjectId(id));
  const books = await db.collection('books').aggregate([
    { $match: { $or: [{ id: { $in: BEGINNER_SHELF_IDS } }, { _id: { $in: oids } }], visible: true, pages_count: { $gt: 0 }, language: 'Latin' } },
    { $project: { ...BOOK_PROJECTION, _oid: { $toString: '$_id' }, rawId: '$id' } },
  ], { maxTimeMS: 5000 }).toArray();
  const byId = new Map<string, any>();
  for (const b of books) {
    if (b.rawId) byId.set(String(b.rawId), b);
    byId.set(b._oid, b);
  }
  const out: CatalogBook[] = [];
  for (const id of BEGINNER_SHELF_IDS) {
    const b = byId.get(id);
    if (!b || !hasRenderableCover(b as CatalogBook)) continue;
    const { _oid, rawId, ...rest } = b;
    out.push(rest as CatalogBook);
  }
  return JSON.parse(JSON.stringify(out)) as CatalogBook[];
}

// ---------- Nondum conversi (the /la band of Latin books with no English, #6278) ----------

const UNTRANSLATED_SHELF_COUNT = 15;

export interface UntranslatedShelf {
  books: CatalogBook[];
  /** Every live book in the language outside `readable_in_english`, counted at render. */
  total: number;
}

/**
 * Live books WRITTEN in the page's language that are not `readable_in_english`
 * (.claude/docs/translation-state.md; `NOT_READABLE_IN_ENGLISH_OR` is the
 * complement of the view's own expression), most read first. For a
 * neo-Latinist this is the list of work not yet done here. Unlike the native
 * shelf it does not require a transcription: a Latin reader can read a book
 * from its scans (Derek, 2026-10-22), and scans-only books are about to be
 * published in bulk (#7176). Returns candidates past the shelf length so the
 * caller can drop works another band already shows and still fill it.
 */
async function getUntranslatedShelf(language: string): Promise<UntranslatedShelf> {
  const { books, total } = await browseBooks({ language, notReadableInEnglish: true, sort: 'popular', limit: 200, exactCount: true });
  const seen = new Set<string>();
  const out: CatalogBook[] = [];
  for (const b of books) {
    if (!hasRenderableCover(b)) continue;
    const key = workKey(b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
    if (out.length >= UNTRANSLATED_SHELF_COUNT * 3) break;
  }
  return { books: out, total };
}

// ---------- Most liked ----------

const MOST_LIKED_COUNT = 15;
// A like count shown on a card has to read as a crowd, not a lonely vote: a
// book needs at least this many hearts to make the shelf.
const MOST_LIKED_MIN = 3;

export type LikedBook = Book & { like_count: number };

// The books readers have hearted most, all time. Likes are anonymous visitor
// votes (`likes`, target_type 'book'); a page like cascades to its book, so
// this counts both. Counted site-wide (no tenant scope), matching the number
// the book page's own LikeButton shows. A like's target_id is the book's `id`,
// but 16K books carry a re-minted `_id`, so look up by either
// (.claude/docs/invariants/book-deletion-and-identity.md). Same live filter as
// every public list, real covers only, one card per work.
async function getMostLiked(): Promise<LikedBook[]> {
  const db = await getReadDb();
  const top = await db.collection('likes').aggregate<{ _id: string; n: number }>([
    { $match: { target_type: 'book' } },
    { $group: { _id: '$target_id', n: { $sum: 1 } } },
    { $match: { n: { $gte: MOST_LIKED_MIN } } },
    { $sort: { n: -1 } },
    { $limit: 80 },
  ], { maxTimeMS: 5000 }).toArray();
  if (top.length === 0) return [];

  const ids = top.map((t) => String(t._id));
  const oids = ids.filter((id) => /^[0-9a-f]{24}$/i.test(id)).map((id) => new ObjectId(id));
  const books = await db.collection('books').aggregate([
    { $match: { $or: [{ id: { $in: ids } }, { _id: { $in: oids } }], visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' } } },
    { $project: { ...BOOK_PROJECTION, _oid: { $toString: '$_id' }, rawId: '$id' } },
  ], { maxTimeMS: 5000 }).toArray();
  const byId = new Map<string, any>();
  for (const b of books) {
    if (b.rawId) byId.set(String(b.rawId), b);
    byId.set(b._oid, b);
  }

  const seen = new Set<string>();
  const out: LikedBook[] = [];
  for (const { _id, n } of top) {
    const b = byId.get(String(_id));
    if (!b || seen.has(b.id) || !hasRenderableCover(b as CatalogBook)) continue;
    const key = workKey(b as CatalogBook);
    if (seen.has(key)) continue;
    seen.add(key);
    seen.add(b.id);
    const { _oid, rawId, ...rest } = b;
    out.push({ ...rest, like_count: n } as LikedBook);
    if (out.length >= MOST_LIKED_COUNT) break;
  }
  return JSON.parse(JSON.stringify(out)) as LikedBook[];
}

// How often the gallery selection rotates. It stays identical to everyone within
// a window (so it does NOT reshuffle on every refresh) and picks a fresh 48 each
// window. Tune this one number to change the cadence.
const GALLERY_ROTATION_HOURS = 12;

// Tiny deterministic PRNG (mulberry32) — same seed → same sequence, so the
// shuffle is reproducible for a given time window across all renders/visitors.
function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 1 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The homepage showcase's exhibitions change once a day, not on every revalidation.
const SHOWCASE_ROTATION_MS = 24 * 3600 * 1000;

/** `n` items of `items`, shuffled with a fixed seed: same seed and input → same pick. */
function seededPick<T>(items: T[], n: number, seed: number): T[] {
  const rand = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.slice(0, n);
}

// Gallery masonry — high-quality illustrations from across the library,
// mirroring the Mycology gallery. A deterministic, indexed sort (on the
// `{gallery_quality:-1, book_year, book_id, page_number}` index — far cheaper
// than the old `$sample` over 3000 docs) builds a stable POOL of the best plates;
// we then pick 48 via a shuffle seeded by the current time window, so the display
// stays fixed within a `GALLERY_ROTATION_HOURS` window and rotates between windows
// (dynamic, but not per-refresh). `extracted_width/height` come back so the
// masonry reserves each cell's aspect ratio and loads without layout shift.
// With `language` (a native-first homepage), only plates from books written in
// it. No plate from a Chinese book carries `extracted_width/height` (measured
// 2026-10-20: 0 of 1,518), so that filter is dropped there and the masonry
// sizes those cells as they load. Multi-volume works (Sancai Tuhui's ~100
// volumes) are capped per WORK as well as per book, or one encyclopedia fills
// the wall.
const PLATES_PER_WORK = 3;
// Marks of ownership and heraldry: a library's bookplate, a binding's stamped
// arms. Many are typed engraving or emblem at 0.85+, so the type filter misses
// them; 24 of the 416 plates in the pool were described this way on 2026-12-07,
// and the live wall opened on the Bavarian Electoral Library's bookplate (#1898).
// "heraldic" alone is not enough: alchemical emblems use heraldic imagery
// (Pandora's two-headed bird) and belong on the wall. They stay in /gallery;
// the homepage wall shows the books' own pictures.
const NOT_FOR_THE_HOME_WALL = /\b(book[- ]?plates?|ex[- ]?libris|supralibros|coats? of arms|armorial|heraldic (?:shield|achievement|emblem|crest)|book cover|gold-tooled)\b/i;
const plateWorkKey = (title: unknown) => {
  let t = String(title ?? '');
  for (let i = 0; i < 3; i++) t = t.replace(/\s*[(（][^()（）]*[)）]\s*$/, '').replace(/,?\s*Vol\.?\s*\d+\s*$/i, '');
  return t.trim().toLowerCase();
};

async function getHomeGalleryPlates(language?: string): Promise<Plate[]> {
  const db = await getReadDb();
  const raw = await db.collection('gallery_images').find(
    {
      book_hidden: { $ne: true },
      // Same two conditions every other gallery surface applies (galleryFilter,
      // gallery-scope.ts): a live book, and no owner's bookplate (#5200).
      book_visible: true,
      type: { $nin: [...OWNERSHIP_IMAGE_TYPES] },
      gallery_quality: { $gte: 0.85 },
      ...(language
        ? { book_language: language }
        : { extracted_width: { $gt: 0 }, extracted_height: { $gt: 0 } }),
      $or: [
        { thumbnail_url: { $type: 'string', $gt: '' } },
        { extracted_url: { $type: 'string', $gt: '' } },
      ],
    },
    {
      projection: { _id: 0, book_id: 1, page_id: 1, detection_index: 1, thumbnail_url: 1, extracted_url: 1, image_url: 1, extracted_width: 1, extracted_height: 1, museum_description: 1, description: 1, book_title: 1 },
      maxTimeMS: 8000,
    },
  ).sort({ gallery_quality: -1, book_year: 1, book_id: 1, page_number: 1 }).limit(500).toArray();

  // Build the candidate pool (max 2 plates per book for variety), in the stable
  // quality-sorted order.
  const perBook = new Map<string, number>();
  const perWork = new Map<string, number>();
  const pool: Plate[] = [];
  for (const g of raw as Array<Record<string, unknown>>) {
    if (NOT_FOR_THE_HOME_WALL.test(`${g.description ?? ''} ${g.museum_description ?? ''}`)) continue;
    const bookId = String(g.book_id ?? '');
    const n = perBook.get(bookId) ?? 0;
    if (n >= 2) continue;
    const work = plateWorkKey(g.book_title);
    if (work && (perWork.get(work) ?? 0) >= PLATES_PER_WORK) continue;
    const thumb = g.thumbnail_url as string | undefined;
    const full = (g.extracted_url as string) || (g.image_url as string) || undefined;
    const card = thumb ? toGalleryCardUrl(thumb) : null;
    const src = card || thumb || full;
    if (!src) continue;
    // Many plates have no -card.jpg yet; step down to the thumb before the original.
    const fallback = [card ? thumb : null, full].filter((u): u is string => !!u && u !== src);
    const id = g.page_id != null && g.detection_index != null ? `${g.page_id}-${g.detection_index}` : undefined;
    perBook.set(bookId, n + 1);
    if (work) perWork.set(work, (perWork.get(work) ?? 0) + 1);
    pool.push({
      src,
      fallback,
      href: id ? `/gallery/image/${id}` : undefined,
      label: (g.museum_description as string) || (g.book_title as string) || 'Illustration',
      w: g.extracted_width as number | undefined,
      h: g.extracted_height as number | undefined,
    });
  }

  // Shuffle the pool with a per-window seed. Same window → same order.
  // Returns a few spares beyond the 48 shown, so getHomeData can drop plates
  // from books other sections already show and still fill the wall.
  const windowSeed = Math.floor(Date.now() / (GALLERY_ROTATION_HOURS * 3600 * 1000));
  const rand = mulberry32(windowSeed);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, HOME_GALLERY_COUNT + 16);
}

const HOME_GALLERY_COUNT = 48;


export interface HomeCounts {
  totalBooks: number;
  /** Named view `readable_in_english` (translation-state.md); cached by prewarm-browse.mjs. */
  readableInEnglish: number;
  firstTranslationCount: number;
  authorCount: number;
  languageCount: number;
  artworkCount: number;
  illustrationCount: number;
}

// The shared, dated fallback (site-stats.ts) — only used if Mongo is unreachable.
const FALLBACK_COUNTS: HomeCounts = SITE_STATS_FALLBACK;

async function getBookCounts(): Promise<HomeCounts> {
  // MongoDB system_config cache (refreshed daily by scripts/maintenance/prewarm-browse.mjs;
  // also writable on demand via scripts/maintenance/update-homepage-stats.mjs).
  // It counts the `readable_in_english` view (books.translation_state).
  try {
    const db = await getReadDb();
    const cached = await db.collection('system_config').findOne(
      { _id: 'homepage_stats' } as any,
      { maxTimeMS: 2000 }
    );
    if (cached?.totalBooks) {
      return {
        totalBooks: cached.totalBooks,
        // `translatedToEnglish` is the pre-#5286 key, kept as an alias for one release.
        readableInEnglish: cached.readableInEnglish ?? cached.translatedToEnglish ?? FALLBACK_COUNTS.readableInEnglish,
        firstTranslationCount: cached.firstTranslationCount,
        authorCount: cached.authorCount ?? FALLBACK_COUNTS.authorCount,
        languageCount: cached.languageCount ?? FALLBACK_COUNTS.languageCount,
        artworkCount: cached.artworkCount ?? FALLBACK_COUNTS.artworkCount,
        illustrationCount: cached.illustrationCount ?? FALLBACK_COUNTS.illustrationCount,
      };
    }
  } catch { /* DB unreachable — use the dated fallback */ }

  // No Supabase fallback: books_catalog has no translation rung yet (#5288), and
  // the old one counted `pages_translated > 0` books as both the library total
  // and the readable count — a third definition of "readable" (#5501).
  return { ...FALLBACK_COUNTS };
}

// ---------- Hardcoded fallback data (DB resilience) ----------
// Used when MongoDB is unreachable. Same pattern as getBookCounts().
// Last updated: 2026-05-01 from production DB.

const FALLBACK_COLLECTIONS: CollectionForGrid[] = [
  { slug: 'natural-philosophy', name: 'Natural Philosophy & Science', subtitle: 'From Aristotle to Newton', description: '', book_count: 1720, hero_image: 'https://images.sourcelibrary.org/pages/6952d0fa77f38f6761bc5aef/0024.jpg', languages: ['Latin', 'Chinese', 'English'] },
  { slug: 'theology', name: 'Theology & Religious Thought', subtitle: 'Scholasticism, Reformation & Apologetics', description: '', book_count: 1633, hero_image: 'https://images.sourcelibrary.org/gallery/e48a21de-4db2-4c94-a71a-e952b9fa5393/69500507f426a210d109c2be-0.jpg', languages: ['Latin', 'English', 'German'] },
  { slug: 'classical-philosophy', name: 'Classical Philosophy', subtitle: 'Ancient Greek & Roman Thought', description: '', book_count: 1485, hero_image: 'https://images.sourcelibrary.org/gallery/69568900be7c607c5f03c2d7/69569e3b1479a63c11092796-0.jpg', languages: ['Greek', 'Latin', 'English'] },
  { slug: 'alchemy', name: 'Alchemy', subtitle: 'The Art of Transmutation', description: '', book_count: 1209, hero_image: 'https://images.sourcelibrary.org/gallery/69520c46ab34727b1f044141/69520c46ab34727b1f044158-0.jpg', languages: ['Latin', 'German', 'English'] },
  { slug: 'indic-traditions', name: 'Indic Traditions', subtitle: 'Vedas, Yoga, Tantra & Buddhist Texts', description: '', book_count: 864, hero_image: 'https://images.sourcelibrary.org/gallery/6991d8978c1030b12444c035/6991d8978c1030b12444c04c-1.jpg', languages: ['Sanskrit', 'English', 'Tamil'] },
  { slug: 'chinese-classics', name: 'Chinese Classics', subtitle: 'Confucian, Daoist & Buddhist Texts', description: '', book_count: 585, hero_image: 'https://images.sourcelibrary.org/gallery/6992cacfd4d545ae73feeb33/dunhuang-hero.jpg', languages: ['Chinese', 'English', 'French'] },
  { slug: 'magic', name: 'Magic & Occult Arts', subtitle: 'Grimoires, Natural Magic & Ceremonial Practice', description: '', book_count: 679, hero_image: 'https://images.sourcelibrary.org/gallery/a5d0c381-d4ea-42cd-8864-44457e7fda33/69500509f426a210d109c5bd-0.jpg', languages: ['Latin', 'English', 'French'] },
  { slug: 'medicine', name: 'Medicine & Natural History', subtitle: 'From Hippocrates to Paracelsus', description: '', book_count: 1191, hero_image: 'https://images.sourcelibrary.org/gallery/6ff1a28b-f7cd-4fcd-8d08-77d2f7818be1/695004d8f426a210d1099e4b-0.jpg', languages: ['Latin', 'Chinese', 'English'] },
  { slug: 'art-illustrated', name: 'Art & Illustrated Books', subtitle: 'Illustrated Books, Emblems & Visual Knowledge', description: '', book_count: 1404, hero_image: 'https://images.sourcelibrary.org/gallery/e532b010-6d2e-40ca-9f95-c67e74c5ee61/695004b4f426a210d10975f4-0.jpg', languages: ['Chinese', 'Latin', 'Italian'] },
  { slug: 'secret-societies', name: 'Secret Societies', subtitle: 'Freemasonry, Rosicrucians & Fraternal Orders', description: '', book_count: 670, hero_image: 'https://images.sourcelibrary.org/gallery/6952587bab34727b1f045546/6959068695a91542b28bd761-0.jpg', languages: ['German', 'Latin', 'French'] },
  { slug: 'leonardo-da-vinci', name: 'Leonardo da Vinci', subtitle: 'Manuscripts, codices, treatises, and anatomical drawings', description: '', book_count: 48, hero_image: 'https://images.sourcelibrary.org/pages/6991e93135ed50020acc1458/0008.jpg', languages: ['Italian', 'French', 'English'] },
  { slug: 'hermetica', name: 'Hermetica', subtitle: 'Hermetic Philosophy & Prisca Theologia', description: '', book_count: 1191, hero_image: 'https://images.sourcelibrary.org/gallery/69520176ab34727b1f04136b/69520177ab34727b1f041503-0.jpg', languages: ['Latin', 'German', 'English'] },
  { slug: 'kabbalah', name: 'Kabbalah', subtitle: 'Jewish Mysticism & Christian Cabala', description: '', book_count: 471, hero_image: 'https://images.sourcelibrary.org/gallery/4d4089b9-9227-4cc5-b0a2-9b06ee731061/6950050cf426a210d109ca95-0.jpg', languages: ['Latin', 'Hebrew', 'German'] },
  { slug: 'astrology', name: 'Astrology & Divination', subtitle: 'Celestial Science & the Mantic Arts', description: '', book_count: 1484, hero_image: 'https://images.sourcelibrary.org/gallery/6990688d249ce014347d6e76/6990688d249ce014347d6eb2-0.jpg', languages: ['Sanskrit', 'Latin', 'Chinese'] },
  { slug: 'mysticism', name: 'Mysticism', subtitle: 'Direct Experience of the Divine', description: '', book_count: 1200, hero_image: 'https://images.sourcelibrary.org/gallery/6991d89d8c1030b12444c140/6991d89e8c1030b12444c146-0.jpg', languages: ['German', 'English', 'Latin'] },
  { slug: 'sacred-texts', name: 'Sacred Texts', subtitle: 'Foundational Scriptures of the World\'s Traditions', description: '', book_count: 1513, hero_image: 'https://images.sourcelibrary.org/gallery/69528b19ab34727b1f04f2fe/69528b19ab34727b1f04f306-0.jpg', languages: ['English', 'Latin', 'Greek'] },
  { slug: 'renaissance-philosophy', name: 'Renaissance Philosophy', subtitle: 'Humanism, Neoplatonism & the Dignity of Man', description: '', book_count: 1099, hero_image: 'https://images.sourcelibrary.org/gallery/f20894c1-495f-4afe-815b-e8bf3c8938a5/695004b9f426a210d1097a97-0.jpg', languages: ['Latin', 'English', 'Italian'] },
  { slug: 'demonology', name: 'Demonology & Witchcraft', subtitle: 'Witch Trials, Possession & the Demonic', description: '', book_count: 298, hero_image: 'https://images.sourcelibrary.org/gallery/6952db2477f38f6761bc70c4/6952db2477f38f6761bc70cc-0.jpg', languages: ['English', 'Latin', 'German'] },
  { slug: 'literature', name: 'Literature & Poetry', subtitle: 'From Gilgamesh to the Divine Comedy', description: '', book_count: 1588, hero_image: 'https://images.sourcelibrary.org/gallery/a0461b95-c56a-463a-beed-a6a2fb11cec2/695004c2f426a210d1097f09-0.jpg', languages: ['Greek', 'English', 'Latin'] },
  { slug: 'herbalism', name: 'Herbalism & Botany', subtitle: 'Herbals, Materia Medica & the Science of Plants', description: '', book_count: 388, hero_image: 'https://images.sourcelibrary.org/pages/6958dec2cf7070242ed42151/0100.jpg', languages: ['Italian', 'Chinese', 'Latin'] },
  { slug: 'music-sound', name: 'Music & Sound', subtitle: 'Pythagorean Harmonics to Baroque Music Theory', description: '', book_count: 320, hero_image: 'https://images.sourcelibrary.org/pages/e48a21de-4db2-4c94-a71a-e952b9fa5393/0007.jpg', languages: ['Latin', 'Chinese', 'Greek'] },
];

// Hardcoded discover books — shown when getDiscoverBooks() times out during DB stress.
// Curated selection of translated books across diverse subjects/languages.
// Last updated: 2026-03-10 from production DB.
const FALLBACK_DISCOVER_BOOKS = [
  { id: '6991e7a99d63c80e615599b5', slug: 'codex-atlanticus-partial-vinci', title: 'Codex Atlanticus (partial)', display_title: 'The Atlantic Codex', author: 'Leonardo da Vinci', language: 'Italian', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/pages/6991e7a99d63c80e615599b5/0005.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6991e7a99d63c80e615599b5/5.jpg', is_first_translation: true, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '695937303b43cb6630c91e62', slug: 'the-sword-of-moses-trans', title: 'The Sword of Moses (Harba de-Mosheh)', display_title: 'The Sword of Moses', author: 'Moses (attr.) / Moses Gaster (trans.)', language: 'Syriac', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/gallery/695937303b43cb6630c91e62/695937303b43cb6630c91e63-0.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/695937303b43cb6630c91e62/1.jpg', is_first_translation: false, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '6953aeb177f38f6761bd85d1', slug: 'hekate-selene-artemis-in-greek-magical-papyri-hopfner', title: 'Hekate-Selene-Artemis in Greek Magical Papyri', display_title: 'Hekate-Selene-Artemis and Related Deities in the Greek Magical Papyri', author: 'Theodor Hopfner', language: 'German', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/pages/6953aeb177f38f6761bd85d1/0004.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6953aeb177f38f6761bd85d1/1.jpg', is_first_translation: true, pages_count: 11, pages_translated: 11, pages_ocr: 11, translation_percent: 100 },
  { id: '695931d4b91a6184ea9433a8', slug: 'amulet-composed-by-al-buni-al-buni', title: 'Amulette composée par Al-Buni', display_title: 'The Amulet of Al-Buni', author: 'Ahmad al-Buni', language: 'Arabic', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/pages/695931d4b91a6184ea9433a8/0004.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/695931d4b91a6184ea9433a8/1.jpg', is_first_translation: true, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '6991d89d8c1030b12444c140', slug: 'chakra-and-nadi-in-the-shaiva-tradition', title: 'Chakra and Nadi in the Shaiva Tradition', display_title: 'Energy Centers and Channels in the Shiva Tradition', author: 'Unknown', language: 'Hindi', published: 'undated', thumbnail: 'https://images.sourcelibrary.org/pages/6991d89d8c1030b12444c140/0006.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6991d89d8c1030b12444c140/6.jpg', is_first_translation: true, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '6953c83377f38f6761bdbf5a', slug: 'gheranda-samhita-the-collection-of-gheranda-gheranda', title: 'Gheranda Samhita', display_title: 'The Collection of Gheranda', author: 'Gheranda', language: 'Sanskrit', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/pages/6953c83377f38f6761bdbf5a/0001.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6953c83377f38f6761bdbf5a/1.jpg', is_first_translation: false, pages_count: 11, pages_translated: 11, pages_ocr: 11, translation_percent: 100 },
  { id: '6991d8a38c1030b12444c221', slug: 'vajramrtatantra-ms-or-158-1', title: 'Vajramratatantra', display_title: 'Treatise on the Nectar of the Thunderbolt', author: 'Unknown', language: 'Sanskrit', published: 'undated', thumbnail: 'https://images.sourcelibrary.org/pages/6991d8a38c1030b12444c221/0004.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6991d8a38c1030b12444c221/1.jpg', is_first_translation: true, pages_count: 12, pages_translated: 12, pages_ocr: 12, translation_percent: 100 },
  { id: '69907cf65f855ec553e784e3', slug: 'shani-chakram', title: 'Shani Chakram (Saturn)', display_title: 'The Wheel of Saturn', author: 'Unknown', language: 'Sanskrit', published: '1800', thumbnail: 'https://images.sourcelibrary.org/pages/69907cf65f855ec553e784e3/0003.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/69907cf65f855ec553e784e3/3.jpg', is_first_translation: true, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '6992ca1cd4d545ae73fed82b', slug: 'dunhuang-illustrated-scroll', title: 'Pelliot chinois 4518 (Dunhuang Illustrated Scroll)', display_title: 'Dunhuang Monastic Ledger and Rhyme Dictionary Prefaces', author: 'Unknown', language: 'Chinese', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/thumbnails/6992ca1cd4d545ae73fed82b/1.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/6992ca1cd4d545ae73fed82b/1.jpg', is_first_translation: true, pages_count: 10, pages_translated: 10, pages_ocr: 10, translation_percent: 100 },
  { id: '69906828249ce014347d5b4d', slug: 'the-great-journey-of-yoga-brhadyogayatra-varahamihira', title: 'Brhadyogayatra of Varahamihira', display_title: 'The Great Journey of Yoga (Brhadyogayatra)', author: 'Varahamihira', language: 'Sanskrit', published: 'Unknown', thumbnail: 'https://images.sourcelibrary.org/pages/69906828249ce014347d5b4d/0004.jpg', thumbnail_blob: 'https://images.sourcelibrary.org/thumbnails/69906828249ce014347d5b4d/1.jpg', is_first_translation: false, pages_count: 11, pages_translated: 11, pages_ocr: 11, translation_percent: 100 },
] as unknown as Book[];

const SORTED_FALLBACK_COLLECTIONS = sortCollections([...FALLBACK_COLLECTIONS]);

// ---------- Blog posts (curated subset for homepage) ----------
// `tagKey` resolves to a localized label in <HomeView>; the article titles stay
// in their published language (the posts themselves are English).

export type BlogTagKey = 'deepDive' | 'collection';

export interface HomeBlogPost {
  slug: string;
  title: string;
  subtitle: string;
  date: string;
  readTime: string;
  tagKey: BlogTagKey;
  tagColor: string;
  image: string;
}

const BLOG_POSTS: HomeBlogPost[] = [
  {
    slug: 'reading-classical-chinese',
    title: 'Can AI Read Classical Chinese? An OCR and Translation Benchmark',
    subtitle: 'Measured against ctext.org, our OCR reads canonical Chinese at ~98.5%; measured against James Legge, the translations match or beat the standard editions.',
    date: '25 June 2026',
    readTime: '13 min read',
    tagKey: 'deepDive',
    tagColor: 'bg-accent-rust/10 text-accent-rust',
    image: 'https://images.sourcelibrary.org/pages/6992c88d4f3a879124230200/0346.jpg',
  },
  {
    slug: 'hidden-engineers',
    title: 'The Hidden Engineers: Steam Engines in Spell Books, Automata in Alchemy',
    subtitle: 'Before engineering was a discipline, its knowledge lived inside alchemy, natural magic, and mystical philosophy.',
    date: '27 February 2026',
    readTime: '22 min read',
    tagKey: 'deepDive',
    tagColor: 'bg-accent-rust/10 text-accent-rust',
    image: 'https://images.sourcelibrary.org/pages/695230c6ab34727b1f044784/0093.jpg',
  },
  {
    slug: 'philosophers-stone',
    title: "What Is the Philosopher's Stone? Eight Answers from the Primary Sources",
    subtitle: 'An allegorical emblem sequence, a universal salt, a red powder found in a bishop\'s tomb: eight primary sources, eight different answers.',
    date: '27 February 2026',
    readTime: '20 min read',
    tagKey: 'deepDive',
    tagColor: 'bg-accent-rust/10 text-accent-rust',
    image: 'https://sourcelibrary.org/api/image?url=https%3A%2F%2Fimages.sourcelibrary.org%2Fuploads%2F69804b952c52aad359879321%2F69804ceaefc8a337f6e2717b.jpg&w=1200&q=85',
  },
  {
    slug: 'rithmomachia',
    title: 'Rithmomachia: The Forgotten Game That Taught Europe to Think Like Pythagoras',
    subtitle: 'Five treatises in five languages document a mathematical board game played across Europe for six centuries.',
    date: '2 March 2026',
    readTime: '18 min read',
    tagKey: 'collection',
    tagColor: 'bg-accent-violet/10 text-accent-violet',
    image: 'https://images.sourcelibrary.org/pages/699fcd499ff0f1d2c4518062/0498.jpg',
  },
  {
    slug: 'first-translations',
    title: 'Over 500 First English Translations',
    subtitle: 'Alchemical lab manuals, radical theology, women alchemists, Sanskrit astrology manuscripts, all previously inaccessible in English.',
    date: '20 February 2026',
    readTime: '14 min read',
    tagKey: 'collection',
    tagColor: 'bg-accent-violet/10 text-accent-violet',
    image: 'https://images.sourcelibrary.org/pages/4d4089b9-9227-4cc5-b0a2-9b06ee731061/0002.jpg',
  },
];

// ---------- The Spanish collection card (the /es "Leer en español" band) ----------
// One card linking to /es/collections/en-espanol, the same block /es/collections
// leads with. The band used to be a 15-cover slider plus counts; a single
// door into the full list was the call (#4158 → #4161 → here).

/**
 * How many books in each collection can be read in `lang` — the "· 57 en
 * español" half of the homepage grid's count line.
 *
 * Same selection rule as `/es/collections` (`localizedEditionFilter`): a book
 * counts if it was TRANSLATED into the language or WRITTEN in it. Sharing the
 * filter is what stops the homepage card and the collections card from
 * disagreeing about the same collection. Indexed off the small set of books
 * that have an edition, never by scanning collections × books.
 */
async function getLocalizedCollectionCounts(lang: Exclude<Locale, 'en'>): Promise<Record<string, number>> {
  const db = await getReadDb();
  // Corpus-wide, so the INDEXED form of the filter (the regex form FETCHes all
  // ~57K visible books — #5073/#5074), and a catch: the homepage is ISR, and a
  // missing "· N en español" line for an hour beats a 500.
  const rows = await db.collection('books').aggregate<{ _id: string; count: number }>([
    { $match: { ...(await localizedEditionFilterIndexed(db, lang)), visible: true, pages_count: { $gt: 0 } } },
    { $unwind: '$collections' },
    { $group: { _id: '$collections', count: { $sum: 1 } } },
  ], { maxTimeMS: 8000 }).toArray().catch(() => [] as { _id: string; count: number }[]);
  const out: Record<string, number> = {};
  for (const r of rows) if (typeof r._id === 'string') out[r._id] = r.count;
  return out;
}

// ---------- Aggregate ----------

export interface HomeData {
  featuredItems: FeaturedItem[];
  discoverBooks: Book[];
  recentlyTranslated: CatalogBook[];
  /** Most-hearted books, each carrying its like count for the card badge. */
  mostLiked: LikedBook[];
  galleryPlates: Plate[];
  counts: HomeCounts;
  collections: CollectionForGrid[];
  /** The four curated exhibitions the Collections section leads with. */
  curatedShowcase: CuratedShowcase;
  blogPosts: HomeBlogPost[];
  /** Popular books written in Latin, for the `/la` shelf (#6254). Empty on every other homepage. */
  nativeShelf: CatalogBook[];
  /** Every public book in the page's language (0 when the count did not load). */
  nativeShelfTotal: number;
  /** Hand-picked readable Latin for the `/la` "Tironibus" shelf (#6278). Empty elsewhere. */
  beginnerShelf: CatalogBook[];
  /** Latin books not readable in English, with their count, for the `/la` "Nondum conversi" band (#6278). Null elsewhere. */
  untranslatedShelf: UntranslatedShelf | null;
  /** The `en-espanol` collection card. Null on the English homepage. */
  spanishCollection: EsSpanishCollectionCard | null;
  /**
   * Books readable in the page's language, per collection slug — what the grid
   * card's "· N en español" line reads. Empty on the English homepage, where
   * every book is already in the page's language and the line would be noise.
   */
  localizedCollectionCounts: Record<string, number>;
  /** Native-first homepages only (`/zh`): one shelf per subject, books in the page's language. */
  subjectShelves: { slug: string; heading: string; books: CatalogBook[] }[];
}

/**
 * Homepages whose book sections are filled with books WRITTEN in the page's
 * language, not the site-wide picks. The point of `/zh` is the books printed in
 * Chinese; the site-wide "recently translated", favourites and featured band
 * are almost all European, so on `/zh` they buried the shelf the page exists
 * for (Derek, 2026-10-20). Here: recently translated and the gallery are
 * filtered to the language; the favourites (no Chinese book has three likes
 * yet) and the English-only featured band give way to subject shelves.
 * `/la` and `/nl` can join by adding themselves and their shelves.
 */
const NATIVE_FIRST_LANGS = new Set<HomeLang>(['zh']);

// `lang` selects the Spanish-edition band, the localized counts and, on a
// native-first homepage, which books fill the book sections; the structure of
// the page is the same everywhere (see the note at the top of this file).
export async function getHomeData(lang: HomeLang = 'en'): Promise<HomeData> {
  const emptyShowcase: CuratedShowcase = { items: [], total: 0 };
  const nativeFirst = NATIVE_FIRST_LANGS.has(lang) ? NATIVE_SHELF_LANGUAGE[lang] : undefined;
  const subjectConfig = nativeFirst ? NATIVE_SUBJECT_SHELVES[lang]?.shelves ?? [] : [];
  // Shared: the grid's "N in <language>" lines, and the featured band's draw.
  const localizedCountsPromise = lang === 'en'
    ? Promise.resolve({} as Record<string, number>)
    : withTimeout(getLocalizedCollectionCounts(lang), 8000, {} as Record<string, number>);
  const [featuredItems, discoverBooks, recentlyTranslated, mostLiked, galleryPlates, counts, collections, curatedShowcase, spanishCollection, localizedCollectionCounts, nativeShelf, beginnerShelf, subjectShelfBooks, untranslatedShelf, nativeShelfTotal] = await Promise.all([
    nativeFirst
      ? Promise.resolve([] as FeaturedItem[])
      : withTimeout(localizedCountsPromise.then((c) => getFeaturedCollections(
          Object.keys(c).filter((slug) => c[slug] >= FEATURED_LOCALIZED_MIN), lang)), 20000, [] as FeaturedItem[]),
    withTimeout(getDiscoverBooks(), 20000, FALLBACK_DISCOVER_BOOKS),
    lang === 'es'
      ? withTimeout(getEditionShelf('es'), 20000, [] as CatalogBook[])
      : withTimeout(getRecentlyTranslated(nativeFirst), 20000, [] as CatalogBook[]),
    nativeFirst ? Promise.resolve([] as LikedBook[]) : withTimeout(getMostLiked(), 8000, [] as LikedBook[])
      // On /es only the favourites a Spanish reader can read in Spanish (#7496).
      .then((liked) => lang === 'es' ? liked.filter((b) => hasLocalizedEdition(b as unknown as Record<string, unknown>, 'es') === true) : liked),
    withTimeout(getHomeGalleryPlates(nativeFirst), 20000, [] as Plate[]),
    getBookCounts(),
    withTimeout(getRemainingCollections(), 20000, SORTED_FALLBACK_COLLECTIONS),
    withTimeout(getCuratedShowcase(lang), 8000, emptyShowcase),
    lang === 'es' ? withTimeout(getEsSpanishCollectionCard(), 8000, null) : Promise.resolve(null),
    localizedCountsPromise,
    NATIVE_SHELF_LANGUAGE[lang] ? withTimeout(getNativeShelf(NATIVE_SHELF_LANGUAGE[lang]!, NATIVE_SHELF_LEAD_IDS[lang]), 20000, [] as CatalogBook[]) : Promise.resolve([] as CatalogBook[]),
    lang === 'la' ? withTimeout(getBeginnerShelf(), 8000, [] as CatalogBook[]) : Promise.resolve([] as CatalogBook[]),
    Promise.all(subjectConfig.map((s) => withTimeout(getSubjectShelf(s.slug, nativeFirst!), 20000, [] as CatalogBook[]))),
    lang === 'la' ? withTimeout<UntranslatedShelf | null>(getUntranslatedShelf('Latin'), 20000, null) : Promise.resolve(null),
    NATIVE_SHELF_LANGUAGE[lang] ? withTimeout(getNativeShelfTotal(NATIVE_SHELF_LANGUAGE[lang]!), 8000, 0) : Promise.resolve(0),
  ]);

  // One work, one appearance across the book shelves of a native-first page:
  // the shelf under the hero claims first, then recently translated, then the
  // subject shelves in order. (dedupeHomeSections below covers the rest.)
  const claimed = new Set<string>(nativeFirst ? nativeShelf.map(workKey) : []);
  const claim = (books: CatalogBook[]) => books.filter((b) => {
    const key = workKey(b);
    if (claimed.has(key)) return false;
    claimed.add(key);
    return true;
  });
  const shelfRecentlyTranslated = nativeFirst ? claim(recentlyTranslated) : recentlyTranslated;
  const subjectShelves = subjectConfig
    .map((s, i) => ({ ...s, books: claim(subjectShelfBooks[i] ?? []) }))
    .filter((s) => s.books.length >= SUBJECT_SHELF_MIN);

  // One book, one appearance: see src/lib/home-dedupe.ts.
  const deduped = dedupeHomeSections({
    recentlyTranslated: shelfRecentlyTranslated,
    mostLiked,
    showcaseItems: curatedShowcase.items,
    featuredItems,
    galleryPlates,
  }, {
    pinnedShowcaseSlugs: new Set(curatedShowcase.items.filter((i) => coverOverride(i.slug)).map((i) => i.slug)),
  });

  return {
    featuredItems: deduped.featuredItems,
    discoverBooks,
    recentlyTranslated: shelfRecentlyTranslated,
    mostLiked: deduped.mostLiked,
    galleryPlates: deduped.galleryPlates.slice(0, HOME_GALLERY_COUNT),
    counts,
    collections,
    curatedShowcase: { ...curatedShowcase, items: deduped.showcaseItems },
    blogPosts: BLOG_POSTS,
    spanishCollection,
    localizedCollectionCounts,
    // One book, one appearance: the beginner's shelf is the hand-picked one, so it keeps the card.
    nativeShelf: nativeShelf.filter((b) => !beginnerShelf.some((p) => p.id === b.id)),
    nativeShelfTotal,
    beginnerShelf,
    subjectShelves,
    // One work, one appearance: the two Latin shelves above it keep theirs.
    untranslatedShelf: untranslatedShelf && untranslatedShelf.total > 0 ? {
      total: untranslatedShelf.total,
      books: untranslatedShelf.books.filter((b) => {
        const key = workKey(b);
        return !nativeShelf.some((n) => workKey(n) === key) && !beginnerShelf.some((p) => workKey(p) === key);
      }).slice(0, UNTRANSLATED_SHELF_COUNT),
    } : null,
  };
}
