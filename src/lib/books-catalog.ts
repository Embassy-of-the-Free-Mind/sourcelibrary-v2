/**
 * Supabase books_catalog query helpers.
 *
 * Shared data layer for browse/language/library pages that read from
 * the Supabase books_catalog mirror instead of MongoDB.
 *
 * The books_catalog table is synced from MongoDB every 5 minutes
 * via the Hetzner supabase-sync cron.
 */

import { unstable_cache } from 'next/cache';
import { supabase, supabaseAdmin, sanitizeFilterValue } from '@/lib/supabase';
import { isSingleRealLanguage } from '@/lib/language-canonical';
import { NON_ARTWORK_FILTERS } from '@/lib/artwork-record';
import { matchStems, hasWordForms, keywordVariants } from '@/lib/search/word-forms';
import { mayNameAPerson } from '@/lib/search/match-quality';
import { READABLE_RUNGS, ENGLISH_ORIGINAL_READABLE_RUNGS, type TranslationRung } from '@/lib/page-counts';
import { applyFirstTranslationGateSb } from '@/lib/first-translation/badge-gate';

/**
 * PostgREST `or` expression for the named view `readable_in_english`
 * (.claude/docs/translation-state.md, #5288): the book reads in English now —
 * ≥ 90% of its translatable pages translated, or an English original whose text
 * is transcribed. This is what `hasTranslation` means on every catalog query.
 * It replaced `pages_translated > 0`, which called a 25-page preview of a
 * 300-page book "translated" and an English original "untranslated".
 * Columns: `translation_rung` / `english_original`, written by
 * scripts/workers/sync-books-catalog.mjs via catalogTranslationColumns().
 */
export const READABLE_IN_ENGLISH_OR =
  `translation_rung.in.(${READABLE_RUNGS.join(',')}),` +
  `and(english_original.is.true,translation_rung.in.(${ENGLISH_ORIGINAL_READABLE_RUNGS.join(',')}))`;

/**
 * The complement of `READABLE_IN_ENGLISH_OR`: a book NOT in `readable_in_english`
 * (the /la "Nondum conversi" band, #6278). Built from the same rung lists, so
 * the two cannot drift. A book not yet stamped (`translation_rung` null, e.g. a
 * scans-only book published today) is not readable in English, so it is in.
 */
export const NOT_READABLE_IN_ENGLISH_OR =
  `translation_rung.is.null,` +
  `and(translation_rung.not.in.(${READABLE_RUNGS.join(',')}),` +
  `or(english_original.is.null,english_original.is.false,translation_rung.not.in.(${ENGLISH_ORIGINAL_READABLE_RUNGS.join(',')})))`;

/**
 * Canonical form of a category value: lowercase, trimmed, spaces → hyphens.
 * The curated category ids (LIBRARY_CATEGORIES) are all canonical, but the
 * AI-assigned `categories` array historically drifted into mixed casings/forms
 * ("Philosophy", "Natural Philosophy") — and `categories @> [x]` matching is
 * exact + case-sensitive, so those books silently dropped out of their category
 * page/search (e.g. ~813 "Freemasonry" books missing from /categories/freemasonry).
 * Apply this to both the stored values (backfill + write path) and the query
 * param so they always meet. Keep in sync with the .mjs writer canonicalizer in
 * scripts/workers/pipeline-orchestrator.mjs.
 */
export function canonicalizeCategory(cat: string): string {
  return cat.toLowerCase().trim().replace(/\s+/g, '-');
}

export interface CatalogBook {
  id: string;
  slug: string | null;
  title: string;
  display_title: string | null;
  author: string | null;
  year: number | null;
  language: string | null;
  published: string | null;
  pages_count: number;
  pages_ocr: number;
  pages_translated: number;
  /**
   * Pages carrying a Spanish edition (#4166). Mirrors `books.pages_translated_es`.
   * Read it only through `hasLocalizedEdition()` — a book WRITTEN in Spanish has
   * no translated pages and would score zero here (#4120). Without this field a
   * catalog-fed `CollectionBookCard` cannot tell a Spanish-readable book from an
   * English-only one and links every card to its English page.
   */
  pages_translated_es: number;
  pages_blank: number;
  /** The honest denominator for translationCompleteness() (#4505). Null until recounted. */
  pages_translatable: number | null;
  photo: string | null;
  thumbnail: string | null;
  thumbnail_blob: string | null;
  /** Canonical cover URL. Distinct from `thumbnail` for ~4,300 live books, which
   *  is why the card's staleness check cannot be done against `thumbnail`.
   *  Not a books_catalog column — attached from Mongo by attachCardVariants(). */
  image_display?: string | null;
  /** 500px AVIF card variant (~28 KB vs the ~490 KB scan). Only used when it
   *  names the same page as `image_display` — see getBookCardUrl. `undefined`
   *  means "not looked up yet"; `null` means "looked up, this book has none". */
  image_card?: string | null;
  /** Where the page sits inside the cover scan (#6010); see coverFrame().
   *  Attached from Mongo alongside `image_card`. */
  thumbnail_frame?: unknown;
  read_count: number;
  is_first_translation: boolean;
  quality_score: number;
  image_source_provider: string | null;
  categories: string[];
  collections: string[];
  /** 'artwork' | 'book' | 'text' | null. Paired with resource_type: both are
   *  needed to tell an artwork from a text — see isArtworkRecord(). */
  content_type: string | null;
  resource_type: string | null;
  /** True when this is a partial scan / preview of a larger work (e.g. only a
   *  few page images of a much longer manuscript). Mirrors `books.preview`;
   *  cards show a "Preview" badge when set. */
  preview: boolean;
  /** original | period-translation | modern-translation — see src/lib/text-role.ts (#2395) */
  text_role: string | null;
  place_published: string | null;
  /** Translation-state ladder rung (#5288); null only on a row not yet mirrored. */
  translation_rung: TranslationRung | null;
  /** The edition's own language is English — readable at `transcribed`. */
  english_original: boolean;
  /** ISO time the translated page count last grew (stamped by the pipeline; null if never). */
  last_translation_at?: string | null;
}

/** Extended book detail from Supabase — includes fields for the /book/[id] page shell. */
export interface CatalogBookDetail extends CatalogBook {
  contributing_library: string | null;
  summary_text: string | null;
  publisher: string | null;
  place_published: string | null;
  doi: string | null;
  work_id: string | null;
  source_url: string | null;
  provider_name: string | null;
  image_attribution: string | null;
  image_license: string | null;
  cover_image: string | null;
  dedication: string | null;
  subtitle: string | null;
  source_work_dates: Array<{ type: string; date_display: string; author?: string }> | null;
  ft_disposition: string | null;
  ft_reasoning: string | null;
  // Graded FT verdict + screens (#3726 Tier 3): raw projections of
  // books.first_translation.* and the #3524 screens, so card surfaces can
  // compute the claim register via ftRenderProps without an Atlas fetch.
  ft_verdict: string | null;
  ft_evidence_strength: string | null;
  ft_our_completeness: string | null;
  ft_source_screen: string | null;
  ft_translator_screen: string | null;
  description: string | null;
  subject_keywords: string[] | null;
  created_at: string | null;
  updated_at: string | null;
}

// Exported so tests can assert the localization counter is in it (#4166) —
// a card cannot tell a Spanish-readable book from an English-only one without
// a field the query never asked for.
// NB: `image_display` / `image_card` are deliberately NOT selected here. They
// are not columns on books_catalog (see supabase/migrations/20260828000000_…),
// and PostgREST 42703s the whole query on an unknown column — which would take
// the catalogue down rather than degrade it. They are attached from Mongo by
// `attachCardVariants()` below instead.
export const BOOK_SELECT = 'id, slug, title, display_title, author, year, language, published, pages_count, pages_ocr, pages_translated, pages_translated_es, pages_blank, pages_translatable, photo, thumbnail, thumbnail_blob, read_count, is_first_translation, quality_score, image_source_provider, categories, collections, content_type, resource_type, text_role, place_published, ft_verdict, ft_evidence_strength, ft_our_completeness, ft_source_screen, ft_translator_screen, translation_rung, english_original, last_translation_at';

// The extra columns search and the book-detail shell append after BOOK_SELECT.
// `preview` is deliberately NOT in BOOK_SELECT: it only lands when the migration
// (supabase/migrations/20261006084050_books_catalog_preview.sql) runs, and
// PostgREST 42703s the ENTIRE query on a missing column (see the note above).
// Every query goes through bookSelect() below, which appends `preview` only once
// the column is actually present — so deploying the badge code before the
// migration can never take a catalogue surface down; the badge simply stays off
// until the column + sync land.
const SEARCH_EXTRA = ', summary_text, doi, work_id';
const DETAIL_EXTRA = ', visible, contributing_library, summary_text, publisher, place_published, doi, work_id, resource_type, source_url, provider_name, image_attribution, image_license, cover_image, dedication, subtitle, source_work_dates, ft_disposition, ft_reasoning, description, subject_keywords, created_at, updated_at';

// Cached capability probe: has `books_catalog.preview` landed yet?
// Probed once per serverless instance by attempting a select of the column —
// the exact failure we are guarding against. A stale cache only delays the
// badge appearing (until the next instance), never breaks a query.
let previewColumnState: 'unknown' | 'yes' | 'no' = 'unknown';
let previewColumnProbe: Promise<'yes' | 'no'> | null = null;

async function previewColumnAvailable(): Promise<boolean> {
  if (previewColumnState !== 'unknown') return previewColumnState === 'yes';
  if (!previewColumnProbe) {
    previewColumnProbe = (async () => {
      try {
        const { error } = await supabase.from('books_catalog').select('preview').limit(1);
        return error ? 'no' : 'yes';
      } catch {
        return 'no';
      }
    })();
  }
  previewColumnState = await previewColumnProbe;
  return previewColumnState === 'yes';
}

/** BOOK_SELECT, plus `preview` once the migration column is present. */
export async function bookSelect(): Promise<string> {
  const preview = (await previewColumnAvailable()) ? ', preview' : '';
  return `${BOOK_SELECT}${preview}`;
}

/** SEARCH_SELECT — BOOK_SELECT (+preview) + the search display fields. */
async function searchSelect(): Promise<string> {
  return `${await bookSelect()}${SEARCH_EXTRA}`;
}

/** BOOK_DETAIL_SELECT — BOOK_SELECT (+preview) + the detail shell fields. */
async function bookDetailSelect(): Promise<string> {
  return `${await bookSelect()}${DETAIL_EXTRA}`;
}

export type SortOption = 'popular' | 'title' | 'author' | 'year_asc' | 'year_desc' | 'recent' | 'last_translated' | 'quality';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Every sort ends on `id` so the order is total: offset pagination over a sort
// with ties (two books sharing a sort_title, or a year and title) can otherwise
// repeat a book on one page and skip another across the boundary.
export function applySort(query: any, sort: SortOption) {
  return applySortKeys(query, sort).order('id', { ascending: true });
}

function applySortKeys(query: any, sort: SortOption) {
  switch (sort) {
    case 'title': return query.order('sort_title', { ascending: true });
    case 'year_asc': return query.order('year', { ascending: true, nullsFirst: false }).order('title', { ascending: true });
    case 'year_desc': return query.order('year', { ascending: false, nullsFirst: false }).order('title', { ascending: true });
    case 'author': return query.order('author', { ascending: true, nullsFirst: false }).order('title', { ascending: true });
    case 'recent': return query.order('created_at', { ascending: false });
    case 'last_translated': return query.order('last_translation_at', { ascending: false, nullsFirst: false }).order('title', { ascending: true });
    case 'quality': return query.order('quality_score', { ascending: false }).order('title', { ascending: true });
    case 'popular':
    // human_read_count: reading visits by people (#5048). read_count is the legacy counter, inflated by proxy
    // pools, and only breaks ties.
    default: return query.order('human_read_count', { ascending: false, nullsFirst: false }).order('read_count', { ascending: false, nullsFirst: false }).order('title', { ascending: true });
  }
}

/**
 * Browse books with filters, sorting, and pagination.
 * Returns { books, total }.
 */
export async function browseBooks(opts: {
  language?: string;
  collection?: string;
  category?: string;
  /** One provider key, or several that belong to the same partner
   *  (see getProviderKeys in library-partners.ts). */
  provider?: string | string[];
  library?: string;
  /** Exact `contributing_library` value: the institution holding the books. */
  holder?: string;
  firstTranslation?: boolean;
  hasTranslation?: boolean;
  /** Only books whose translated page count last grew at or after this ISO time. */
  translatedSince?: string;
  /** Only books NOT readable in English (`NOT_READABLE_IN_ENGLISH_OR`). */
  notReadableInEnglish?: boolean;
  hasPages?: boolean;
  /** Only return items with resource_type set (artworks) */
  hasResourceType?: boolean;
  yearMin?: number;
  yearMax?: number;
  titlePrefix?: string;
  /** Titles that start with no Latin letter (CJK, Greek, Arabic, digits,
   *  brackets) — the bucket the A–Z title index otherwise has no home for. */
  titleNonLatin?: boolean;
  authorPrefix?: string;
  /** Any of these author prefixes, each kept whole: "Kepler, Johannes" keeps its comma (authorPrefix strips it,
   *  and "Kepler Johannes%" matches no one). The related rail asks with both name orders (#1911). */
  authorAnyPrefix?: string[];
  /** Also select work_id, so a caller can show one copy per work. */
  withWorkId?: boolean;
  search?: string;
  sort?: SortOption;
  offset?: number;
  limit?: number;
  /** Skip count: use 'planned' instead of 'exact' to avoid expensive seq scans.
   *  Default changed to 'planned' because 'exact' causes Supabase statement timeouts
   *  on 17K+ rows with filter conditions on unindexed columns. */
  skipCount?: boolean;
  /** Request exact count — only use for client-side paginated requests where accuracy matters. */
  exactCount?: boolean;
}): Promise<{ books: CatalogBook[]; total: number }> {
  const limit = opts.limit || 60;
  const offset = opts.offset || 0;
  // PostgREST silently caps every response at 1,000 rows, so a larger limit is
  // not a request for more rows — it is a truncation nobody sees (the /browse
  // letter pages asked for 2,000 and listed 1,000 for months). Page instead.
  if (limit > 1000) {
    throw new Error(`browseBooks: limit ${limit} exceeds the 1,000-row response cap — paginate with offset`);
  }

  // Default to 'planned' (fast estimate) to avoid Supabase statement timeouts.
  // Only use 'exact' when explicitly requested (e.g. client-side pagination).
  const countMode = opts.exactCount ? 'exact' : (opts.skipCount ? 'planned' : 'estimated');

  let query = supabase
    .from('books_catalog')
    .select(`${await bookSelect()}${opts.withWorkId ? ', work_id' : ''}`, { count: countMode })
    .eq('visible', true);

  if (opts.hasPages !== false) query = query.gt('pages_count', 0);
  if (opts.hasTranslation) query = query.or(READABLE_IN_ENGLISH_OR);
  else if (opts.notReadableInEnglish) query = query.or(NOT_READABLE_IN_ENGLISH_OR);
  if (opts.translatedSince) query = query.gte('last_translation_at', opts.translatedSince);
  if (opts.hasResourceType) query = query.not('resource_type', 'is', null);
  if (opts.language) query = query.eq('language', opts.language);
  if (opts.collection) query = query.contains('collections', [opts.collection]);
  if (opts.category) query = query.contains('categories', [canonicalizeCategory(opts.category)]);
  if (opts.provider) {
    query = Array.isArray(opts.provider)
      ? query.in('image_source_provider', opts.provider)
      : query.eq('image_source_provider', opts.provider);
  }
  if (opts.library === 'bhutan') query = query.ilike('source_url', '%eap.bl.uk%');
  if (opts.holder) query = query.eq('contributing_library', opts.holder);
  if (opts.firstTranslation) query = applyFirstTranslationGateSb(query); // the badge's rule (#3687)
  if (opts.yearMin != null) query = query.gte('year', opts.yearMin);
  if (opts.yearMax != null) query = query.lte('year', opts.yearMax);
  if (opts.titlePrefix) { const s = sanitizeFilterValue(opts.titlePrefix); query = query.or(`display_title.ilike.${s}%,title.ilike.${s}%`); }
  if (opts.titleNonLatin) {
    query = query
      .or('display_title.is.null,display_title.not.imatch.^[a-z]')
      .not('title', 'imatch', '^[a-z]');
  }
  if (opts.authorPrefix) query = query.ilike('author', `${sanitizeFilterValue(opts.authorPrefix)}%`);
  if (opts.authorAnyPrefix?.length) {
    // Double quotes let a value inside or() carry a comma; quotes and backslashes inside are dropped.
    const forms = opts.authorAnyPrefix.map((f) => f.replace(/["\\]/g, '').trim()).filter(Boolean);
    if (forms.length) query = query.or(forms.map((f) => `author.ilike."${f}%"`).join(','));
  }
  if (opts.search) { const s = sanitizeFilterValue(opts.search); query = query.or(`title.ilike.%${s}%,display_title.ilike.%${s}%,author.ilike.%${s}%`); }

  query = applySort(query, opts.sort || 'popular');
  query = query.range(offset, offset + limit - 1);

  const { data, count, error } = await query;
  if (error) {
    // PostgREST returns 416 "Requested range not satisfiable" (PGRST103) when the
    // requested offset is past the end of the result set — e.g. a bot or a stale
    // pagination link hitting /libraries/[slug]?offset=60 on a provider with <60
    // visible books. That's an empty page, not a server error, so don't throw
    // (it was 500-ing library pages). The 416 response still carries the total in
    // the Content-Range header, which supabase-js surfaces as `count`.
    if (error.code === 'PGRST103' || /range not satisfiable/i.test(error.message)) {
      return { books: [], total: count || 0 };
    }
    throw new Error(`books_catalog query failed: ${error.message}`);
  }

  return { books: await attachCardVariants((data || []) as unknown as CatalogBook[]), total: count || 0 };
}

/** One holder (`contributing_library`) or one library's provider keys: what a shelf is keyed on. */
export type HolderShelfQuery = { provider: string | string[] } | { holder: string };

/** Cache key of a shelf: the same for every book of one holder, whatever order the provider keys come in. */
export function holderShelfKey(q: HolderShelfQuery): string {
  return 'provider' in q
    ? `provider:${[...new Set(Array.isArray(q.provider) ? q.provider : [q.provider])].sort().join(',')}`
    : `holder:${q.holder}`;
}

/**
 * The shelf on a book landing page: the 24 most-read books of the book's holder or
 * provider, with the exact total for the "Explore N items" link.
 *
 * Cached a day per holder (#929). The answer is the same for every book of a holder,
 * and until 2026-11-26 each landing page asked for it again: 56,114 exact-count
 * catalogue queries in 23.6 hours (one in eight of all catalogue requests), 1,527 of
 * them cut off by the database's time limit (measured for the load rehearsal, v3 #916).
 * A day is the landing page's own `revalidate`; a shorter time here would shorten the page's.
 *
 * Only a complete answer is stored. A failed query throws, and a throw is not stored:
 * the next page asks again. Callers keep their own time guard and empty-shelf fallback
 * OUTSIDE this call, so a fallback is never what gets cached. And when the cover lookup
 * in attachCardVariants() failed (it is non-fatal there: heavier covers for one render),
 * this render gets those rows but they are not kept for a day.
 */
export async function holderShelf(q: HolderShelfQuery): Promise<HolderShelf> {
  try {
    return await unstable_cache(
      async () => {
        const shelf = await browseBooks({ ...q, sort: 'popular', limit: 24, exactCount: true });
        // No row got a card field at all: the Mongo lookup failed. (A row or two without one is a
        // book missing from Mongo, and would otherwise keep its holder's shelf from ever being stored.)
        if (shelf.books.length > 0 && shelf.books.every((b) => b.image_card === undefined)) throw new ShelfNotStored(shelf);
        return shelf;
      },
      ['holder-shelf-v1', holderShelfKey(q)],
      { revalidate: 86400, tags: ['holder-shelf'] },
    )();
  } catch (err) {
    if (err instanceof ShelfNotStored) return err.shelf;
    throw err;
  }
}

type HolderShelf = { books: CatalogBook[]; total: number };

/** Carries a usable but incomplete shelf out of the cached call, so it is served once and not stored. */
class ShelfNotStored extends Error {
  constructor(readonly shelf: HolderShelf) { super('holder shelf served without card covers; not stored'); }
}

/**
 * Attach `image_card` + `image_display` to catalogue rows, from Mongo.
 *
 * The catalogue renders from the Supabase mirror, which carries `thumbnail` but
 * not the canonical cover fields — so without this every catalogue card falls
 * back to the 2000px archival scan (~746 KB) and the 500px AVIF card variant
 * (~28 KB) never reaches the surface it was built for. Measured 2026-08-26: the
 * 60-card /catalog grid ships 43.4 MB and its slowest covers take 6–10s.
 *
 * Doing it here rather than in the mirror is a deliberate trade. The tidier fix
 * is two columns on books_catalog (migration written:
 * supabase/migrations/20260828000000_books_catalog_cover_card.sql), but that
 * needs Supabase DDL access, and this needs none. One indexed `$in` over the
 * page's ~60 ids costs a few ms against a page that is ISR-cached for a day.
 * When the columns do land, `BOOK_SELECT` picks them up and rows arriving with
 * `image_card` already set skip the lookup — so this becomes a no-op rather
 * than something to unpick.
 *
 * Both fields are required together: getBookCardUrl() only trusts `image_card`
 * when it names the same page as `image_display`, which is how a cover changed
 * since the backfill falls back instead of rendering the previous cover.
 *
 * Failure is non-fatal by design. A Mongo hiccup here means heavier covers for
 * one render, never a broken or empty grid — the catalogue's own data has
 * already been fetched and is returned unchanged.
 */
export async function attachCardVariants(rows: CatalogBook[]): Promise<CatalogBook[]> {
  const needing = rows.filter(r => r.id && r.image_card === undefined);
  if (needing.length === 0) return rows;
  try {
    const { getReadDb } = await import('@/lib/mongodb');
    const db = await getReadDb();
    const docs = await db.collection('books')
      .find({ id: { $in: needing.map(r => r.id) } }, { projection: { _id: 0, id: 1, image_card: 1, image_display: 1, thumbnail_frame: 1 } })
      .maxTimeMS(2000)
      .toArray();
    const byId = new Map(docs.map(d => [d.id as string, d]));
    for (const row of needing) {
      const doc = byId.get(row.id);
      if (!doc) continue;
      // ONLY the card. `image_display` is deliberately not attached: this table
      // has never carried it, so the catalogue renders `thumbnail`, and the two
      // disagree for 4,309 live books. Attaching it would make
      // getBookThumbnailUrl prefer it and silently change which PICTURE 3,635
      // books show — a cover migration smuggled inside a performance fix.
      // getBookCardUrl then validates the card against `thumbnail` here (and
      // against `image_display` on surfaces that do project it), so the picture
      // never changes and only its weight does. The ~2,000 books whose card was
      // cut from a different page than `thumbnail` simply keep the full-size
      // cover until the two fields are reconciled — a separate fix.
      row.image_card = (doc.image_card as string | null) ?? null;
      // Safe to attach whichever cover this row draws: the frame names the
      // image it was measured on and coverFrame() refuses any other (#6010).
      if (doc.thumbnail_frame) row.thumbnail_frame = doc.thumbnail_frame;
    }
  } catch (err) {
    console.error('[books-catalog] card-variant lookup failed, serving full-size covers:', (err as Error)?.message);
  }
  return rows;
}

/**
 * Count books matching a filter.
 */
export async function countBooks(filter: {
  language?: string;
  provider?: string | string[];
  collection?: string;
  firstTranslation?: boolean;
  hasPages?: boolean;
  hasTranslation?: boolean;
  /** Same fuzzy title/author match browseBooks applies for its `search` opt —
   *  pass the identical value so a count matches its grid. */
  search?: string;
}): Promise<number> {
  let query = supabase
    .from('books_catalog')
    .select('id', { count: 'exact', head: true })
    .eq('visible', true);

  if (filter.hasPages !== false) query = query.gt('pages_count', 0);
  if (filter.hasTranslation) query = query.or(READABLE_IN_ENGLISH_OR);
  if (filter.language) query = query.eq('language', filter.language);
  if (filter.provider) {
    query = Array.isArray(filter.provider)
      ? query.in('image_source_provider', filter.provider)
      : query.eq('image_source_provider', filter.provider);
  }
  if (filter.collection) query = query.contains('collections', [filter.collection]);
  if (filter.firstTranslation) query = applyFirstTranslationGateSb(query); // the badge's rule (#3687)
  if (filter.search) { const s = sanitizeFilterValue(filter.search); query = query.or(`title.ilike.%${s}%,display_title.ilike.%${s}%,author.ilike.%${s}%`); }

  const { count } = await query;
  return count || 0;
}

/**
 * Get distinct language counts for a provider or collection.
 */
/**
 * Fetch ALL visible, processed books_catalog rows for the given columns,
 * paginating past PostgREST's hard 1000-row response cap.
 *
 * CRITICAL: `.limit(20000)` does NOT raise this cap — PostgREST clamps every
 * response to its server-side `db-max-rows` (1000 here), so any code that pulls
 * rows to aggregate in JS must page with `.range()`. Counting from a single
 * 1000-row page silently undercounts everything (e.g. Chinese once read 49 of
 * its real 683). `apply` adds per-call filters (provider, collection, …).
 */
export async function fetchAllVisibleCatalogRows<T = Record<string, unknown>>(
  columns: string,
  apply?: (q: any) => any,
): Promise<T[]> {
  const PAGE = 1000;
  const all: T[] = [];
  let offset = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    let query = supabase
      .from('books_catalog')
      .select(columns)
      .eq('visible', true)
      .gt('pages_count', 0)
      .range(offset, offset + PAGE - 1);
    if (apply) query = apply(query);

    const { data, error } = await query;
    if (error) throw new Error(`books_catalog page query failed: ${error.message}`);
    if (!data || data.length === 0) break;
    all.push(...(data as T[]));
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return all;
}

export async function getLanguageCounts(filter: {
  provider?: string | string[];
  collection?: string;
}): Promise<{ lang: string; count: number }[]> {
  const rows = await fetchAllVisibleCatalogRows<{ language: string | null }>('language', (q) => {
    let query = q;
    if (filter.provider) {
      query = Array.isArray(filter.provider)
        ? query.in('image_source_provider', filter.provider)
        : query.eq('image_source_provider', filter.provider);
    }
    if (filter.collection) query = query.contains('collections', [filter.collection]);
    return query;
  });

  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.language) counts.set(row.language, (counts.get(row.language) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([lang, count]) => ({ lang, count }))
    // Drop junk labels ("e") and multi-language "collab" labels ("Greek/Latin",
    // "German-English"): keep only single real languages, whose raw label still
    // matches the exact `eq('language', value)` filter in browseBooks. See
    // src/lib/language-canonical.ts.
    .filter(({ lang }) => isSingleRealLanguage(lang))
    .sort((a, b) => b.count - a.count);
}

/**
 * Browse authors by letter prefix.
 * Returns alphabetically sorted list of { name, count } for authors
 * whose names start with the given letter and have translations.
 */
export async function browseAuthors(letter: string): Promise<{ name: string; count: number }[]> {
  // Supabase PostgREST caps responses at 1000 rows. Letter A has ~1100 books,
  // so we paginate to get all results.
  const allRows: { author: string | null }[] = [];
  const PAGE = 1000;
  let offset = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { data, error } = await supabase
      .from('books_catalog')
      .select('author')
      .eq('visible', true)
      .gt('pages_count', 0)
      .gt('pages_translated', 0)
      .ilike('author', `${letter}%`)
      .range(offset, offset + PAGE - 1);

    if (error) throw new Error(`browseAuthors query failed: ${error.message}`);
    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  // Group by author and count
  const counts = new Map<string, number>();
  for (const row of allRows) {
    if (row.author) counts.set(row.author, (counts.get(row.author) || 0) + 1);
  }

  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Visual resource types that identify an artist (vs text author) */
export const VISUAL_RESOURCE_TYPES = ['painting', 'drawing', 'print', 'fresco', 'engraving', 'woodcut'];

/**
 * Browse artists by letter prefix.
 * Artists are authors of visual works (paintings, prints, drawings, etc.).
 *
 * Groups by authorSlug to merge name variants ("Hendrick Goltzius",
 * "Goltzius, Hendrick", etc.) into a single entry. Uses the most common
 * variant as the display name. Filters by letter on the display name.
 */
export async function browseArtists(letter: string): Promise<{ name: string; count: number }[]> {
  // Fetch ALL visible visual works (no letter filter — we filter after grouping)
  const allRows: { author: string | null }[] = [];
  const PAGE = 1000;
  let offset = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { data, error } = await supabase
      .from('books_catalog')
      .select('author')
      .eq('visible', true)
      .in('resource_type', VISUAL_RESOURCE_TYPES)
      .range(offset, offset + PAGE - 1);

    if (error) throw new Error(`browseArtists query failed: ${error.message}`);
    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  // Group by slug to merge name variants
  const { authorSlug } = await import('@/lib/slugify');
  const slugGroups = new Map<string, Map<string, number>>();
  for (const row of allRows) {
    if (!row.author || row.author === 'Unknown' || row.author === 'Anonymous') continue;
    const slug = authorSlug(row.author);
    if (!slugGroups.has(slug)) slugGroups.set(slug, new Map());
    const variants = slugGroups.get(slug)!;
    variants.set(row.author, (variants.get(row.author) || 0) + 1);
  }

  // Pick the most common variant as display name, sum all counts
  const results: { name: string; count: number }[] = [];
  for (const [, variants] of slugGroups) {
    let bestName = '';
    let bestCount = 0;
    let total = 0;
    for (const [name, count] of variants) {
      total += count;
      if (count > bestCount) { bestName = name; bestCount = count; }
    }
    // Filter by letter on display name
    if (bestName.toUpperCase().startsWith(letter.toUpperCase())) {
      results.push({ name: bestName, count: total });
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Author alias groups. Each group lists name variants that should be treated as
 * equivalent at search time — querying any member surfaces records whose author
 * field matches any other member.
 *
 * Why: the books_catalog `author` column stores a single display form (e.g.
 * "C.G. Jung" on one record, "Carl Gustav Jung" on another). Without aliasing,
 * a search for "carl jung" misses the "C.G. Jung" record entirely.
 */
const AUTHOR_ALIAS_GROUPS: string[][] = [
  ['carl jung', 'carl gustav jung', 'c.g. jung'],
];

const SEARCH_STOPWORDS = new Set(['a', 'an', 'and', 'at', 'by', 'de', 'der', 'des', 'di', 'du', 'el', 'en', 'et', 'for', 'from', 'in', 'la', 'le', 'les', 'of', 'on', 'or', 'the', 'to', 'und', 'von', 'with']);

/**
 * The PostgREST `or` filter of the catalogue book lane, shared by
 * `searchBooksCatalog` and `searchBookIds`.
 *
 * `fold: false` matches the query as typed. `fold: true` widens each word to
 * its related forms (#5517, src/lib/search/word-forms.ts): titles are searched
 * for words that START with one of the word's stems (`imatch` + `\m`, served
 * by the same trigram index as ILIKE) and `subject_keywords` for its likely
 * surface forms. Anchored because a bare `%optic%` also finds every "Coptic"
 * title. Author matching is never folded, because names should not fold, and a
 * word with no related forms (a name, Latin, any non-Latin script) is matched
 * exactly as typed, so the two filters are then identical.
 *
 * `authors` adds the author-only ANDs and the alias groups (the display lane).
 */
export function catalogOrFilter(searchText: string, opts: { isPhrase: boolean; fold: boolean; authors: boolean }): string {
  const safe = sanitizeFilterValue(searchText);
  const words = safe.trim().split(/\s+/).filter(w => w.length >= 2);
  const contentWords = words.filter(w => w.length >= 3 && !SEARCH_STOPWORDS.has(w.toLowerCase()));
  // Only ilike on indexed/short fields — summary_text and description cause
  // full-table scans and Supabase statement timeouts (no trigram indexes)
  let orFilter = `title.ilike.%${safe}%,display_title.ilike.%${safe}%,author.ilike.%${safe}%`;
  // Quoted phrase ("venus humanitas"): exact phrase only, no word splitting.
  if (opts.isPhrase) return orFilter;

  /** One column against one word: its stems (each `[a-z]+`) when folding, else the word. */
  const col = (column: string, w: string) => {
    if (!opts.fold || !hasWordForms(w)) return `${column}.ilike.%${w}%`;
    const stems = matchStems(w).map(st => `${column}.imatch.\\m${st}`);
    return stems.length === 1 ? stems[0] : `or(${stems.join(',')})`;
  };

  if (words.length >= 2) {
    // Word-level AND: title contains ALL words (handles spelling variants —
    // "mathematical magick" finds "Mathematicall Magick").
    orFilter += `,and(${words.map(w => col('title', w)).join(',')}),and(${words.map(w => col('display_title', w)).join(',')})`;

    if (opts.authors) {
      orFilter += `,and(${words.map(w => `author.ilike.%${w}%`).join(',')})`;
      // Author alias expansion: if the query matches a known alias group, also
      // search authors using each alternate variant in the group.
      const lowerSafe = safe.toLowerCase();
      const aliasGroup = AUTHOR_ALIAS_GROUPS.find(group => group.some(a => lowerSafe.includes(a)));
      if (aliasGroup) {
        for (const variant of aliasGroup) {
          if (lowerSafe.includes(variant)) continue;
          const variantWords = variant.split(/\s+/).filter(w => w.length >= 2);
          if (variantWords.length < 2) continue;
          orFilter += `,and(${variantWords.map(w => `author.ilike.%${w}%`).join(',')})`;
        }
      }
    }

    // Cross-field AND: some words in title + some in author. Catches "newton
    // principia". Only for 2-3 content words (more would be too loose).
    if (contentWords.length >= 2 && contentWords.length <= 3) {
      for (const w of contentWords) {
        const others = contentWords.filter(o => o !== w);
        orFilter += `,and(author.ilike.%${w}%,${others.map(o => col('title', o)).join(',')})`;
        orFilter += `,and(author.ilike.%${w}%,${others.map(o => col('display_title', o)).join(',')})`;
      }
    }
    return orFilter;
  }

  // Single word: also match language (e.g. "Sanskrit") and subject_keywords
  // ("panchatantra", "alchemy"). The keyword array holds both casings.
  const word = safe.trim();
  orFilter += `,language.ilike.%${safe}%`;
  if (opts.fold && hasWordForms(word)) {
    for (const stem of matchStems(word)) orFilter += `,title.imatch.\\m${stem},display_title.imatch.\\m${stem}`;
  }
  const lower = word.toLowerCase();
  const keywords = opts.fold ? keywordVariants(word) : [...new Set([lower, lower.charAt(0).toUpperCase() + lower.slice(1)])];
  orFilter += `,subject_keywords.ov.{${keywords.map(v => `"${v}"`).join(',')}}`;
  return orFilter;
}

/**
 * Run the catalogue lane for the query as typed and, when folding changes the
 * filter, for its related word forms too (in parallel). Rows matching the typed
 * form come FIRST and related forms fill what is left of `limit`.
 *
 * Why not one widened query: the lane reads an unordered `limit`-row sample.
 * "magical" has 35 title matches and "magic" 176; one widened query would hand
 * back 40 of the 176 at random and could drop every book the reader named.
 * If the related-forms query fails, the typed result stands.
 */
async function typedThenRelated<T extends { id: string }>(
  searchText: string,
  filterOpts: { isPhrase: boolean; authors: boolean },
  limit: number,
  run: (orFilter: string) => Promise<T[]>,
): Promise<T[]> {
  const typed = catalogOrFilter(searchText, { ...filterOpts, fold: false });
  const folded = catalogOrFilter(searchText, { ...filterOpts, fold: true });
  if (folded === typed) return run(typed);
  const [own, related] = await Promise.all([
    run(typed),
    run(folded).catch((err: unknown) => {
      console.warn('[books-catalog] related word forms query failed:', err instanceof Error ? err.message : String(err));
      return [] as T[];
    }),
  ]);
  const seen = new Set(own.map(r => r.id));
  return [...own, ...related.filter(r => !seen.has(r.id))].slice(0, limit);
}

/**
 * Search books by title/author text — returns full metadata for search display.
 *
 * Single Supabase query replaces the old two-hop pattern:
 *   searchBookIds → MongoDB $in lookup (~1s)
 * Now: trigram search + filters + metadata in one query (~200ms).
 */
/** The filters every book lane of `/api/search/unified` honours (search-filters-and-lanes.md). */
export interface CatalogSearchFilters {
  language?: string;
  category?: string;
  firstTranslation?: boolean;
  hasTranslation?: boolean;
  library?: string;
  yearMin?: number;
  yearMax?: number;
}

/**
 * The lane's filters on one `books_catalog` query, in one place, so a second
 * query in the same lane (#1755) cannot honour fewer of them than the first.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyCatalogSearchFilters(query: any, opts?: CatalogSearchFilters) {
  // Artworks share this table with texts, and a book card linking to /book/ is
  // the wrong promise for a Met stela — the reader clicks expecting a readable
  // scan. Search surfaces artworks in their own Images lane instead (see the
  // artwork lanes in /api/search/unified). Measured 2026-08-30: this drops 96
  // of 31,731 live rows, e.g. "stela" 27 results → 8, all of them books.
  // NOT `.not('resource_type','is',null)` — that would also drop the one live
  // record carrying content_type:'text' + resource_type:'text', a real Javanese
  // chronicle. See isArtworkRecord().
  for (const f of NON_ARTWORK_FILTERS) query = query.or(f);

  if (opts?.language) query = query.eq('language', opts.language);
  if (opts?.category) query = query.contains('categories', [canonicalizeCategory(opts.category)]);
  if (opts?.firstTranslation) query = applyFirstTranslationGateSb(query); // the badge's rule (#3687)
  if (opts?.hasTranslation) query = query.or(READABLE_IN_ENGLISH_OR);
  // Publication-year range. Rows with a null year drop out of a bounded range,
  // same as listBooksCatalog — an undated edition can't satisfy "after 1600".
  if (opts?.yearMin != null) query = query.gte('year', opts.yearMin);
  if (opts?.yearMax != null) query = query.lte('year', opts.yearMax);
  if (opts?.library === 'bhutan') query = query.ilike('source_url', '%eap.bl.uk%');
  else if (opts?.library) query = query.eq('image_source_provider', opts.library);
  return query;
}

export async function searchBooksCatalog(
  text: string,
  opts?: CatalogSearchFilters & { limit?: number },
): Promise<CatalogBookDetail[]> {
  const limit = opts?.limit || 20;

  // Detect quoted phrase: "venus humanitas" → exact phrase only, no word splitting
  const isPhrase = /^".*"$/.test(text.trim());
  const searchText = isPhrase ? text.trim().slice(1, -1) : text;

  return typedThenRelated(searchText, { isPhrase, authors: true }, limit, async (orFilter) => {
    const query = applyCatalogSearchFilters(
      supabase
        .from('books_catalog')
        .select(await searchSelect())
        .eq('visible', true)
        .gt('pages_count', 0)
        .or(orFilter)
        .limit(limit),
      opts,
    );
    const { data, error } = await query;
    if (error) throw new Error(`searchBooksCatalog failed: ${error.message}`);
    return (data || []) as unknown as CatalogBookDetail[];
  });
}

/** Query words for an author-name match: letters only (they go into a regex), and a query that may name a person (`mayNameAPerson`). */
export function authorNameWords(text: string): string[] {
  const t = text.trim();
  if (/^".*"$/.test(t)) return [];
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 4) return [];
  if (!words.every(w => /^[\p{L}\p{M}]{2,}$/u.test(w))) return [];
  // The same gate as the unified lane's author rung: a particle alone, or only
  // ordinary English words ("law", "church"), is not read as a name.
  if (!mayNameAPerson(t)) return [];
  return words;
}

/**
 * The books a reader can read in English whose AUTHOR bears every query word as
 * a whole word (#1755): "alberti" finds Leon Battista Alberti, never
 * "Godofredi Alberti…" in a title or "Barc-hus-en" in a name.
 *
 * Why a second query: `searchBooksCatalog` asks PostgREST for `limit` rows of
 * an unordered OR over title, display title and author, so for a name borne
 * by a hundred titles the rows that come back are whichever the plan reached
 * first, and the named author's readable books are often not among them
 * (measured on the 200 most-held authors: 63 searches showed none of the
 * author's readable books). Most read first, so the cap keeps the ones readers
 * open. Same filters as the main query; readability is the stored rung
 * (`READABLE_IN_ENGLISH_OR`, translation-state.md).
 */
export async function searchReadableBooksByAuthorName(
  text: string,
  opts?: CatalogSearchFilters & { limit?: number },
): Promise<CatalogBookDetail[]> {
  const words = authorNameWords(text);
  if (words.length === 0) return [];
  let query = supabase
    .from('books_catalog')
    .select(await searchSelect())
    .eq('visible', true)
    .gt('pages_count', 0)
    .or(READABLE_IN_ENGLISH_OR);
  // Postgres ARE: \m and \M are the start and end of a word; the words are letters only.
  for (const w of words) query = query.filter('author', 'imatch', `\\m${w}\\M`);
  query = applyCatalogSearchFilters(query, opts)
    .order('read_count', { ascending: false, nullsFirst: false })
    .order('id', { ascending: true })
    .limit(opts?.limit || 12);
  const { data, error } = await query;
  if (error) throw new Error(`searchReadableBooksByAuthorName failed: ${error.message}`);
  return (data || []) as unknown as CatalogBookDetail[];
}

/**
 * Search books by title/author text — returns matching book IDs.
 *
 * Use this instead of MongoDB regex queries on books.title/author.
 * Supabase has trigram GIN indexes on these columns, making ILIKE
 * queries ~100x faster than MongoDB collection scans.
 *
 * Pattern for scripts that need full book data from MongoDB:
 *   const ids = await searchBookIds('iamblichus');
 *   const books = await db.collection('books').find({ id: { $in: ids } }).toArray();
 */
export async function searchBookIds(
  text: string,
  opts?: { includeHidden?: boolean; limit?: number }
): Promise<string[]> {
  const limit = opts?.limit || 500;

  // Detect quoted phrase: "venus humanitas" → exact phrase only
  const isPhrase = /^".*"$/.test(text.trim());
  const searchText = isPhrase ? text.trim().slice(1, -1) : text;

  const rows = await typedThenRelated(searchText, { isPhrase, authors: false }, limit, async (orFilter) => {
    let query = supabase
      .from('books_catalog')
      .select('id')
      .gt('pages_count', 0)
      .or(orFilter)
      .limit(limit);

    if (!opts?.includeHidden) query = query.eq('visible', true);

    const { data, error } = await query;
    if (error) throw new Error(`searchBookIds failed: ${error.message}`);
    return (data || []) as Array<{ id: string }>;
  });
  return rows.map(row => row.id);
}

/**
 * Get category counts from books_catalog.
 * Unnests the categories array and counts occurrences.
 */
export async function getCategoryCounts(): Promise<Map<string, number>> {
  // Paginate — a bare select is capped at 1000 rows by Supabase, which
  // undercounted every category (philosophy showed 193 of 3,743) and dropped
  // whole categories whose books all sat past row 1000. Counts are keyed by
  // canonical form so casing variants fold into one bucket.
  const counts = new Map<string, number>();
  const PAGE = 1000;
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from('books_catalog')
      .select('categories')
      .eq('visible', true)
      .gt('pages_count', 0)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`getCategoryCounts failed: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const row of data) {
      if (Array.isArray(row.categories)) {
        for (const cat of row.categories) {
          const key = canonicalizeCategory(cat);
          counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
    }
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return counts;
}

// All fields needed for the book detail page shell — see bookDetailSelect()
// (BOOK_SELECT + preview-when-available + the shell fields).

/**
 * Fetch a single book by slug or id from Supabase books_catalog.
 *
 * Used by /book/[id] for fast cold renders (<50ms vs 1-5s from Atlas).
 * Returns null if not found. Falls through to Atlas in the caller.
 *
 * Lookup order matches findBookByIdOrSlug: slug first, then id.
 */
export async function getBookDetail(idOrSlug: string): Promise<{ book: CatalogBookDetail; matchedBySlug: boolean } | null> {
  // Try slug first (the common case for SEO URLs)
  const { data: bySlug } = await supabase
    .from('books_catalog')
    .select(await bookDetailSelect())
    .eq('slug', idOrSlug)
    .limit(1)
    .maybeSingle();

  if (bySlug) {
    return { book: bySlug as unknown as CatalogBookDetail, matchedBySlug: true };
  }

  // Fall back to id
  const { data: byId } = await supabase
    .from('books_catalog')
    .select(await bookDetailSelect())
    .eq('id', idOrSlug)
    .limit(1)
    .maybeSingle();

  if (byId) {
    return { book: byId as unknown as CatalogBookDetail, matchedBySlug: false };
  }

  return null;
}

/**
 * Mirror a subset of changed book fields to Supabase books_catalog immediately.
 * Used by /api/books/[id] PATCH so cover/title/author edits surface in <1s
 * instead of waiting up to 5 min for the Hetzner sync cron.
 *
 * Only mirrors fields that exist in books_catalog. Silently no-ops if no
 * mirrored fields changed, or if supabaseAdmin is unavailable (e.g., local
 * dev without service-role key).
 */
const CATALOG_MIRROR_FIELDS = [
  'title', 'display_title', 'author', 'thumbnail', 'thumbnail_blob',
  'language', 'published', 'categories', 'publisher', 'place_published', 'doi',
] as const;

export async function mirrorBookToCatalog(
  bookId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  if (!supabaseAdmin) return;

  const mirrored: Record<string, unknown> = {};
  for (const field of CATALOG_MIRROR_FIELDS) {
    if (field in updates) mirrored[field] = updates[field];
  }
  if (Object.keys(mirrored).length === 0) return;

  mirrored.updated_at = new Date().toISOString();

  const { error } = await supabaseAdmin
    .from('books_catalog')
    .update(mirrored)
    .eq('id', bookId);

  if (error) {
    // Non-fatal — the next cron sync will pick up the change.
    console.warn(`[books-catalog mirror] failed for ${bookId}:`, error.message);
  }
}
