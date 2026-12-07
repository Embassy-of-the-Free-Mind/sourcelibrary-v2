import { NextRequest, NextResponse } from 'next/server';
import { NOT_REPEAT_CAPTURE } from '@/lib/page-counts';
import { serveEnglishOriginalPage } from '@/lib/english-original-text';
import { getReadDb } from '@/lib/mongodb';
import { textRoleRank } from '@/lib/text-role';
import { Book } from '@/lib/types';
import { readsAs, type TranslationStateSource } from '@/lib/translation-completeness';
import type { SearchResult, SearchResponse } from '@/lib/api-client/types/search';
import { buildPageSearchStage, NON_CONTENT_PAGE_TYPES } from '@/lib/atlas-search';
import { expandNameQuery } from '@/lib/search/name-variants';
import { CONTENT_LICENSE } from '@/lib/license-info';
import { searchBookIds } from '@/lib/books-catalog';
import { stemmedQueryRegex } from '@/lib/search/word-forms';
import { matchBookMetadata } from '@/lib/search/book-metadata-snapshot';
import { semanticBookSearch, lexicalPageSearchLang } from '@/lib/semantic-search';
import { loadRepeatKeepers, foldRepeatHits, mongoFindPagesByIds, REPEAT_HIT_FIELDS } from '@/lib/search/repeat-capture-hits';
import { conceptPageSearch } from '@/lib/search/concept-search';
import type { VectorShadowSink } from '@/lib/vector-search';
import { defaultDiversity, diversify, parseDiversityParam } from '@/lib/search/diversity';
import { loadBookFacets } from '@/lib/search/diversity-facets';
import { rrfScores } from '@/lib/search/rrf';
import { getTenantContextFromRequest } from '@/lib/tenant-context';
import { resolveSearchScope, closedScopeResponse } from '@/lib/tenant-search-scope';
import { withApiAuth } from '@/lib/api-auth';
import { expandLanguages } from '@/lib/language-utils';
import { logSearchQuery } from '@/lib/search-log';
import { pageWordsForSnippet } from '@/lib/strip-editorial-wrappers';
import { logSearchEvent } from '@/lib/search-event-log';
import { collapseByWork, type WorkGroupable } from '@/lib/search/work-grouping';
import { asksForOneVolume, sibuRowForWork } from '@/lib/sibu-catalogue';
import { fetchTranslatedEditions, readabilityTier, readableTakesRow, TIER_READABLE, type ReadabilitySource } from '@/lib/search/readable-edition';
import { fetchWorkFanouts } from '@/lib/search/work-fanout';
import { rollupTerms, countMatchingPagesByBook, bestPagePerBook, compareEvidence, ROLLUP_BUCKETS, type BookPageCount } from '@/lib/search/page-rollup';
import { keywordSearchMode, callKeywordLane, serveKeywordPages, indexOfWord, buildKeywordShadow, liveBookSet, type KeywordLaneParams, type KeywordLaneResult, type KeywordShadow } from '@/lib/keyword-search';
import { searchCanonTexts } from '@/lib/search/canon-texts';
import { phraseMatch } from '@/lib/passage-score';
import { readsOriginal, type Locale } from '@/lib/locale-path';
import { NATIVE_SHELF_LANGUAGE } from '@/lib/home-i18n';
import { NATIVE_EDITION_LANGUAGE } from '@/lib/localized';
import { foldSimplifiedHan } from '@/lib/search/han-fold';
import { locateQuery } from '@/lib/search/original-snippet';
import { wordStartHits } from '@/lib/search/match-quality';
import { FIRST_TRANSLATION_GATE } from '@/lib/first-translation/badge-gate';

export const preferredRegion = 'fra1';

const MAX_PAGE_RESULTS = 25;
/**
 * Pages the passage search (`pages_only`) reads before it orders them (#3700).
 * The wanted page of the golden "not merely a heap" query sits 21st in Atlas's
 * own order, so a pool of `limit` could never have surfaced it at limit 10.
 */
const PASSAGE_POOL = 150;
const PASSAGE_POOL_MAX = 500;
/** A passage that prints the whole query in order counts double one that only scatters its words. */
const PHRASE_BOOST = 1;
/** Below this a run is a pair of function words ("of the"); Atlas's own hit is the better place to cut the snippet. */
const PHRASE_SNIPPET_MIN = 0.1;
/** Extra page hits that print a queried person's name in another spelling (#5888). */
const NAME_VARIANT_PAGE_RESULTS = 10;
/**
 * Books the page lane may add beyond its 25 best pages, chosen by how many of
 * their pages print the query (src/lib/search/page-rollup.ts). Each costs one
 * single-document search, so this is the lane's fan-out bound.
 */
const MAX_ROLLUP_BOOKS = 30;
/**
 * The roll-up's whole budget, counted from the start of the page lane. Past it
 * the lane returns its 25 pages as they are. It must stay well under the lane's
 * own 8 s cut-off, which discards everything the lane found.
 */
const ROLLUP_BUDGET_MS = 4000;

/**
 * Carry a book's identity fields onto a result as transients, so the
 * work-grain collapse below can read them. Stripped before the response —
 * `_work_id` was already doing this; aliases and `duplicate_of` join it so
 * every lane in the app collapses on the same rule (src/lib/search/work-grouping.ts).
 */
function attachIdentity(result: SearchResult, book: Record<string, unknown>): void {
  const r = result as unknown as Record<string, unknown>;
  if (book.work_id) r._work_id = book.work_id;
  if (Array.isArray(book.work_id_aliases)) r._work_id_aliases = book.work_id_aliases;
  if (book.duplicate_of) r._duplicate_of = book.duplicate_of;
  // How readable this edition is (#5975) — decides which edition of a work
  // takes the row, see `betterRepresentative` below.
  r._readability = readabilityTier(book as ReadabilitySource);
  // What a reader will get from the book (#1777), shown on the row. Kept on
  // the response; every book projection here carries the two rung keys.
  const readerGets = readsAs(book as TranslationStateSource);
  if (readerGets) result.reads_as = readerGets;
}

/** Read the transients back as the shape `collapseByWork` expects. */
function identityOf(result: SearchResult): WorkGroupable {
  const r = result as unknown as Record<string, unknown>;
  return {
    book_id: result.book_id,
    work_id: r._work_id as string | undefined,
    work_id_aliases: r._work_id_aliases as string[] | undefined,
    duplicate_of: r._duplicate_of as string | undefined,
  };
}

/** Strip XML/HTML tags and clean up OCR artifacts for display */
function cleanText(text: string): string {
  // Wrapper blocks AND the model's own <note>/<image-desc> commentary out, page
  // marks and <term> words kept, remaining tags gone (#594: a translator's gloss
  // read as part of Kepler's sentence).
  return pageWordsForSnippet(text)
    .replace(/\*\*([^*]+)\*\*/g, '$1') // strip markdown bold
    .replace(/\s+/g, ' ')           // collapse whitespace
    .trim();
}

function extractSnippet(text: string, query: string, contextChars = 150): string {
  const cleaned = cleanText(text);
  const lowerText = cleaned.toLowerCase();
  const lowerQuery = query.toLowerCase();
  // The hit as a whole word first ("art" not inside "part"), then anywhere.
  const word = indexOfWord(cleaned, query);
  const index = word >= 0 ? word : lowerText.indexOf(lowerQuery);

  if (index === -1) {
    // If exact match not found, return start of text
    return cleaned.slice(0, contextChars * 2) + (cleaned.length > contextChars * 2 ? '...' : '');
  }

  const start = Math.max(0, index - contextChars);
  const end = Math.min(cleaned.length, index + query.length + contextChars);

  let snippet = cleaned.slice(start, end);
  if (start > 0) snippet = '...' + snippet;
  if (end < cleaned.length) snippet = snippet + '...';

  return snippet;
}

/** The snippet around a known place in already-cleaned text. */
function snippetAt(cleaned: string, start: number, end: number, contextChars = 150): string {
  const from = Math.max(0, start - contextChars);
  const to = Math.min(cleaned.length, end + contextChars);
  return (from > 0 ? '...' : '') + cleaned.slice(from, to) + (to < cleaned.length ? '...' : '');
}

/**
 * The excerpt for a row on an original-text request (#7175): the page's own
 * text, cut around the query. Latin pages are matched with u/v, i/j, ſ and
 * ae/æ folded, so `universum` finds `vniuersum`; the excerpt keeps the page's
 * spelling. No OCR → no excerpt, never the English in its place.
 */
function originalSnippet(ocr: unknown, query: string, bookLanguage: unknown, hit?: string): string {
  const cleaned = cleanText(typeof ocr === 'string' ? ocr : '');
  if (!cleaned) return '';
  const latin = typeof bookLanguage === 'string' && NATIVE_EDITION_LANGUAGE.la.test(bookLanguage);
  const span = locateQuery(cleaned, query, { latin, hit });
  if (span) return snippetAt(cleaned, span[0], span[1]);
  return cleaned.slice(0, 300) + (cleaned.length > 300 ? '...' : '');
}

interface PassagePhrase { match: number; start: number; end: number; field: 'translation' | 'ocr'; text: string }

/**
 * Passage search (#3700): Atlas scores a page on its words wherever they fall,
 * so "to educate the mind without educating the heart" returned pages that
 * print "educate", "mind" and "heart" paragraphs apart. Keep Atlas's score
 * (corpus-wide BM25) and scale it by how much of the query the page prints in
 * order at one place. Leaves `_phrase` on each page for the snippet and the
 * response. A one-word query has no order, and comes back as Atlas ranked it.
 */
function rankPassages<T extends { searchScore?: unknown; translation?: { data?: string }; ocr?: { data?: string } }>(query: string, pages: T[]): T[] {
  const texts = pages.flatMap(p => [cleanText(p.translation?.data || ''), cleanText(p.ocr?.data || '')]);
  const phrase = phraseMatch(query, texts);
  if (phrase.length === 0) return pages;
  const adjusted = new Map<T, number>();
  pages.forEach((p, i) => {
    const [tr, ocr] = [phrase[2 * i], phrase[2 * i + 1]];
    const field = tr.match >= ocr.match ? 'translation' : 'ocr';
    const best = field === 'translation' ? tr : ocr;
    (p as { _phrase?: PassagePhrase })._phrase = { ...best, field, text: texts[2 * i + (field === 'translation' ? 0 : 1)] } satisfies PassagePhrase;
    adjusted.set(p, (Number(p.searchScore) || 0) * (1 + PHRASE_BOOST * best.match));
  });
  return [...pages].sort((a, b) => adjusted.get(b)! - adjusted.get(a)!);
}

// GET /api/search - Search across books and translations
export const GET = withApiAuth(async (request: NextRequest, _ctx, identity) => {
  const _searchStart = Date.now();
  try {
    const { searchParams } = new URL(request.url);
    const typedQuery = searchParams.get('q') || '';
    // Every lane below matches the corpus's traditional characters. The log keeps what was typed.
    const query = foldSimplifiedHan(typedQuery);
    let language = searchParams.get('language');
    const languagesParam = searchParams.get('languages');
    const excludeLanguagesParam = searchParams.get('exclude_languages');
    const languages = expandLanguages(languagesParam ? languagesParam.split(',').map(l => l.trim()).filter(Boolean) : []);
    const excludeLanguages = expandLanguages(excludeLanguagesParam ? excludeLanguagesParam.split(',').map(l => l.trim()).filter(Boolean) : []);
    // `lang` is the TEXT language of the answer — which edition of each page to
    // search and to quote back. It is NOT `language`, which filters by the
    // BOOK's edition language and keeps that meaning everywhere
    // (search-filters-and-lanes.md). `?lang=es&language=Latin` is coherent: the
    // Spanish rendering of Latin editions.
    //
    // Anything but `en` narrows the whole request to books that HAVE that
    // edition. That is not a nicety — result cards on a localized surface link
    // to `/es/book/…`, and an `/es` URL for a book with no Spanish pages 307s
    // straight back to English (i18n.md, "an /es URL is a promise"). A result
    // the reader cannot open in their language is worse than no result.
    const langParam = (searchParams.get('lang') || '').trim().toLowerCase();
    // An ORIGINAL-text locale (`/la`, `/zh`, `/nl`; #7175) has no translated
    // edition to search: nothing is translated into Latin or Chinese, so
    // `pages_translated_la` is 0 on every book and this request used to come
    // back empty, silently. Such a reader wants books WRITTEN in the language,
    // quoted in it. So `lang=la` means `language=Latin&text=original` here, and
    // a `language` that contradicts it is refused rather than answered empty.
    const originalLocale = readsOriginal(langParam as Locale) ? NATIVE_SHELF_LANGUAGE[langParam as 'la' | 'nl' | 'zh'] : undefined;
    if (originalLocale) {
      if (language && language !== originalLocale) {
        return NextResponse.json({
          error: `lang=${langParam} searches books written in ${originalLocale}; it cannot be combined with language=${language}`,
          results: [], total: 0,
        }, { status: 400 });
      }
      language = originalLocale;
    }
    // `text=original` (#7175): quote each page in its own language (the OCR),
    // never the English translation. A flag, not a new meaning for `lang`,
    // because `lang` names an edition and the original is not one.
    const textParam = searchParams.get('text');
    if (textParam !== null && textParam !== 'original' && textParam !== 'translation') {
      return NextResponse.json({
        error: `text must be "original" or "translation", not "${textParam}"`,
        results: [], total: 0,
      }, { status: 400 });
    }
    const originalText = !!originalLocale || textParam === 'original';
    const textLang = originalLocale ? 'en' : /^[a-z]{2,3}$/.test(langParam) ? langParam : 'en';
    const isLocalizedSearch = textLang !== 'en';
    const editionCounter = `pages_translated_${textLang}`;
    const category = searchParams.get('category'); // Category filter
    const dateFrom = searchParams.get('date_from');
    const dateTo = searchParams.get('date_to');
    const year = searchParams.get('year'); // Exact year filter
    const yearFrom = searchParams.get('year_from'); // Year range start
    const yearTo = searchParams.get('year_to'); // Year range end
    // date_from/date_to are publication-year bounds (the search UI's "Published
    // after/before"). They used to be applied as a STRING comparison on
    // `published` — a free-text field ("circa 1600", "[1620]", "n.d.") — where
    // the comparison silently misfires. Normalize to the numeric `year` field,
    // which is what every other surface filters on, and share one range between
    // the book lane, the page lane, and the semantic lanes.
    const parseYear = (v: string | null): number | undefined => {
      const n = parseInt(v || '', 10);
      return Number.isFinite(n) ? n : undefined;
    };
    const exactYear = parseYear(year);
    const yearMin = parseYear(yearFrom) ?? parseYear(dateFrom);
    const yearMax = parseYear(yearTo) ?? parseYear(dateTo);
    const hasYearRange = exactYear !== undefined || yearMin !== undefined || yearMax !== undefined;
    /** True when a book's year satisfies the requested range. Undated books drop out of a bounded range. */
    const yearInRange = (y: number | null | undefined): boolean => {
      if (!hasYearRange) return true;
      if (typeof y !== 'number') return false;
      if (exactYear !== undefined) return y === exactYear;
      if (yearMin !== undefined && y < yearMin) return false;
      if (yearMax !== undefined && y > yearMax) return false;
      return true;
    };
    /** Attach the year predicate to a MongoDB book-level filter object. */
    const applyYearFilter = (target: Record<string, unknown>) => {
      if (exactYear !== undefined) { target.year = exactYear; return; }
      const range: Record<string, number> = {};
      if (yearMin !== undefined) range.$gte = yearMin;
      if (yearMax !== undefined) range.$lte = yearMax;
      if (Object.keys(range).length > 0) target.year = range;
    };
    const hasDoi = searchParams.get('has_doi');
    const hasTranslation = searchParams.get('has_translation');
    const firstTranslation = searchParams.get('first_translation');
    const library = searchParams.get('library');
    const bookId = searchParams.get('book_id'); // Filter to specific book
    const searchContent = searchParams.get('search_content') !== 'false'; // Default true — only skip page search if explicitly disabled
    const pagesOnly = searchParams.get('pages_only') === 'true'; // Return only page-level results (for MCP passage search)
    const sortBy = searchParams.get('sort') || 'relevance'; // relevance | date_asc | date_desc | title
    // Ranking strategy for the relevance sort:
    //   'auto'  (default) — route by query shape: navigational queries (1–2
    //            words, ~84% of real traffic) keep the curated ladder, which is
    //            strong for title/author lookups and original-edition ordering;
    //            conceptual queries (3+ words, the ~16% tail) use RRF, which the
    //            eval shows wins niche-passage/concept recall there. Captures
    //            RRF's upside without risking the navigational majority.
    //   'ladder' / 'rrf' — force a single strategy (used by the compare page A/B
    //            and for debugging).
    // SEARCH_RANKING_DEFAULT can override the default without a code change.
    const rankingParam = (searchParams.get('ranking') || process.env.SEARCH_RANKING_DEFAULT || 'auto').toLowerCase();
    // Optional LLM-classified intent from /api/search/ai-expand. When present it
    // routes 'auto' better than word count: only 'navigational' (known
    // book/author/title lookup) wants the ladder; 'conceptual' and 'verbatim'
    // both do better with RRF (the eval shows semantic finds the English-quote
    // passage in a Latin original that keyword/ladder miss).
    const intentParam = (searchParams.get('intent') || '').toLowerCase();
    const llmIntent = ['navigational', 'conceptual', 'verbatim'].includes(intentParam) ? intentParam : '';
    const rrfK = Math.max(1, parseInt(searchParams.get('rrf_k') || '60') || 60);
    const limit = Math.min(parseInt(searchParams.get('limit') || '20'), 500);
    const offset = parseInt(searchParams.get('offset') || '0');

    if (!query || query.length < 2) {
      return NextResponse.json({
        error: 'Query must be at least 2 characters',
        results: [],
        total: 0
      }, { status: 400 });
    }

    // Strip surrounding quotes for matching (phrase detection handled by subsystems)
    const isPhrase = /^".*"$/.test(query.trim());
    const matchQuery = isPhrase ? query.trim().slice(1, -1) : query;

    // Result diversity (#3514, #3895): `tradition`, `author` or `off`.
    //  - The semantic page lane is spread by tradition unless the query is an
    //    exact phrase, a known item (navigational/verbatim intent, a year) or
    //    a search inside one book.
    //  - The keyword lanes answer for the words typed, so the final list is
    //    re-ordered only when a caller asks (`pages_only` passage search).
    const diversityParam = parseDiversityParam(searchParams.get('diversity'));
    const semanticDiversity = diversityParam
      ?? defaultDiversity(matchQuery, { phrase: isPhrase, intent: llmIntent, bookScoped: !!bookId });
    let untranslatedLane: string = 'off';

    // Resolve the ranking strategy for 'auto': prefer the LLM intent when the
    // client passed one (navigational → ladder, else → RRF); otherwise fall back
    // to query word count (1–2 words → ladder, 3+ → RRF) so 'auto' still works
    // with zero added latency when no intent is supplied.
    const queryWordCount = matchQuery.trim().split(/\s+/).filter(w => w.length >= 2).length;
    // A passage list is always fused by lane score. The ladder ranks BOOKS
    // (title words, edition age, quality) and, applied to passages, ordered a
    // one- or two-word passage search by its books' titles (#3700).
    const useRrf = rankingParam === 'rrf'
      ? true
      : rankingParam === 'ladder'
        ? false
        : pagesOnly
          ? true
          : llmIntent
          ? llmIntent !== 'navigational'
          : queryWordCount >= 3;
    const rankingApplied = rankingParam === 'auto'
      ? `${useRrf ? 'auto-rrf' : 'auto-ladder'}:${llmIntent || 'words'}`
      : rankingParam;

    const db = await getReadDb();
    const results: SearchResult[] = [];
    const seenBooks = new Set<string>();

    // Read tenant context resolved by proxy.ts
    const { slug: tenantSlug } = getTenantContextFromRequest(request.headers);
    // The book set the vector lanes are confined to (#4330). They used to rank
    // the whole library and rely on the Mongo materialization below to drop
    // foreign books — pure, but a tenant got whatever of its shelf happened to
    // sit in the global top-N, usually nothing.
    //
    // A slug without an id (the proxy's tenant read failed) is resolved here
    // rather than answered empty on sight (#6426); if it cannot be, the scope
    // is closed and the answer says so.
    const scope = await resolveSearchScope(request.headers);
    if (scope.kind === 'closed') {
      return closedScopeResponse(scope, { results: [], total: 0 }, 'search');
    }
    const tenantId = scope.kind === 'tenant' ? scope.tenantId : null;

    // EXPERIMENTAL (#6173): `lane=concept` returns only the concept lane — pages
    // ranked by the embedding of a model-written abstract of their ideas
    // (`page_concepts`, 1,216 books in stage 1). It exists so the lane can be
    // judged beside the page lane; no default search reads it, and none of the
    // filters above apply. Snippets are the page's own text, never the abstract.
    // Hidden and deleted books are dropped inside, as for the page lane.
    if (searchParams.get('lane') === 'concept') {
      const maxPerBook = parseInt(searchParams.get('max_per_book') || '0') || undefined;
      const diversity = parseDiversityParam(searchParams.get('diversity')) ?? 'off';
      const concept = await conceptPageSearch(query, Math.min(limit, 50), { scope, maxPerBook, diversity, abstractLane: true });
      const results = concept.rows.map((p) => ({ ...p, url: `/book/${p.slug || p.book_id}?page=${p.page_number}` }));
      return NextResponse.json({ lane: 'concept', experimental: true, query, total: results.length, diversity: concept.diversity, traditions: concept.traditions, results }, { headers: { 'Cache-Control': 'no-store' } });
    }

    // Helper: build common book-level filters (language, category, year, etc.)
    function buildBookFilters(): Record<string, unknown> {
      const filters: Record<string, unknown> = { visible: true, pages_count: { $gt: 0 } };
      if (tenantId) filters.tenantId = tenantId;
      if (languages.length > 0) filters.language = { $in: languages };
      else if (excludeLanguages.length > 0) filters.language = { $nin: excludeLanguages };
      else if (language) filters.language = language;
      if (category) filters.categories = category;
      applyYearFilter(filters);
      if (hasDoi === 'true') filters.doi = { $exists: true, $ne: null };
      if (hasTranslation === 'true') filters.pages_translated = { $gt: 0 };
      // Same rule as the book page's badge (#3687), not the frozen flag alone.
      if (firstTranslation === 'true') filters.$and = [...((filters.$and as unknown[]) ?? []), FIRST_TRANSLATION_GATE];
      if (library) filters.$or = [{ held_by: library }, { 'image_source.provider': library }];
      if (isLocalizedSearch) filters[editionCounter] = { $gt: 0 };
      return filters;
    }

    const bookProjection = { id: 1, slug: 1, title: 1, display_title: 1, author: 1, editor: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1, language: 1, published: 1, pages_count: 1, pages_translated: 1, doi: 1, categories: 1, is_first_translation: 1, quality_score: 1, summary: 1, reading_summary: 1, work_id: 1, work_id_aliases: 1, duplicate_of: 1, text_role: 1, preview: 1, pages_ocr: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1, facing_translation: 1 };

    // Helper: convert book document to search result
    function bookToResult(typedBook: Book): SearchResult {
      const summaryText = (typedBook as any).reading_summary?.overview
        || (typeof typedBook.summary === 'string' ? typedBook.summary : typedBook.summary?.data);
      const result: SearchResult = {
        id: typedBook.id,
        type: 'book',
        book_id: typedBook.id,
        slug: (typedBook as any).slug,
        title: typedBook.title,
        display_title: typedBook.display_title,
        author: typedBook.author,
        editor: (typedBook as any).editor,
        language: typedBook.language,
        published: typedBook.published,
        page_count: typedBook.pages_count,
        translated_count: typedBook.pages_translated,
        has_doi: !!typedBook.doi,
        is_first_translation: !!(typedBook as any).is_first_translation,
        doi: typedBook.doi,
        categories: typedBook.categories,
        // The summary is English prose; an original-text request gets none (#7175).
        summary: summaryText && !originalText ? extractSnippet(summaryText, matchQuery) : undefined,
        snippet_type: summaryText && !originalText ? 'summary' : undefined,
        thumbnail: (typedBook as any).thumbnail,
        thumbnail_blob: (typedBook as any).thumbnail_blob,
        quality_score: (typedBook as any).quality_score,
        preview: !!(typedBook as any).preview,
      };
      // Transient fields for work-level dedup (stripped before response)
      attachIdentity(result, typedBook as unknown as Record<string, unknown>);
      if ((typedBook as any).text_role) (result as any)._text_role = (typedBook as any).text_role;
      return result;
    }

    // Run book search and page content search in parallel
    const hasBookLevelFilters = !!(language || languages.length > 0 || excludeLanguages.length > 0 || category || dateFrom || dateTo || hasDoi === 'true' || hasTranslation === 'true' || firstTranslation === 'true' || year || yearFrom || yearTo || library);

    // Per-stage timing so we can see which lane is dragging the total wall-clock.
    // Total latency = max(stages) since they run in parallel; recording each
    // individually tells us where to optimize.
    async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
      const start = Date.now();
      const value = await fn();
      return { value, ms: Date.now() - start };
    }

    // BUG 2: `total` (below) is the size of THIS request's merged + deduped result
    // window — not a stable corpus-wide match count. Each lane (Supabase book
    // trigram, Atlas page search, semantic book, semantic page) can silently
    // degrade to [] on timeout or error, which shrinks the merged set and makes
    // `total` vary run-to-run for the same query. We can't make it a true corpus
    // count without a backend redesign (follow-up), but we CAN stop it from being
    // reported as authoritative when a lane dropped out: any lane that fails flips
    // `lanesDegraded`, surfaced as `partial: true` so callers know the count is
    // incomplete rather than silently smaller.
    const degradedLanes: string[] = [];
    // book id → pages of that book printing every query word. Filled by the
    // page lane's roll-up; read by the ladder as evidence (#5905).
    const matchPagesByBook = new Map<string, number>();

    // Canon texts (#6145): the texts inside multi-text canon volumes (Derge Tengyur), matched on their
    // catalogue entries (author, Sanskrit/Tibetan title, Tohoku number) and returned as the text's
    // opening page. Not a passage, so not on the MCP passage contract (pages_only) or one book.
    // Same book filters as the keyword lane, applied in the query. Started here so it runs beside
    // the four lanes below rather than after them.
    const canonPromise: Promise<SearchResult[]> = (!bookId && !pagesOnly && !isLocalizedSearch)
      ? searchCanonTexts(db as any, matchQuery, buildBookFilters(), 5).catch((err) => {
        console.warn('[search] Canon text lane failed:', err instanceof Error ? err.message : String(err));
        degradedLanes.push('canon');
        return [];
      })
      : Promise.resolve([]);

    // VECTOR_SEARCH_MODE=shadow (#6821): the semantic page lane fills this with the
    // page-vector service's comparison against match_semantic; logged below.
    const vectorShadow: VectorShadowSink = {};

    // KEYWORD_SEARCH_MODE (#6852): the keyword page service on Hetzner beside
    // (shadow) or in front of (serve) the Atlas page lane. Global English
    // searches, plus `bookServe` below: a `book_id` search admits a book that is
    // not visible, a tenant's lane is confined at its join, and `?lang=` is the
    // Postgres lane.
    const keywordMode = (!bookId && !tenantId && !isLocalizedSearch) ? keywordSearchMode() : 'off';
    // A `book_id` search on a LIVE book is served too (#2049): the book is the
    // allow-list, and the service holds every live book. A book that is not
    // live stays on Atlas, which is why the liveness is checked first. Serve
    // only; no shadow comparison for this lane.
    const bookServe = !!bookId && !tenantId && !isLocalizedSearch && keywordSearchMode() === 'serve';
    const keyword: {
      shadowCall?: Promise<{ ok: true; r: KeywordLaneResult; ms: number } | { ok: false; error: string; ms: number }>;
      k: number; filtered: boolean; variants: boolean;
      atlasMain: Array<{ book_id?: unknown; page_number?: unknown }>;
      atlasCounts: BookPageCount[] | null;
      lane?: 'served' | 'fallback';
    } = { k: 0, filtered: false, variants: false, atlasMain: [], atlasCounts: null };
    /** The page lane's question in the service's terms. */
    const keywordParams = (terms: string[] | null, pageLimit: number, bookIds: string | string[] | undefined, variants: string[], topicWords: string[]): KeywordLaneParams => ({
      query,
      k: pageLimit,
      bookIds: Array.isArray(bookIds) ? bookIds : undefined,
      variants,
      topicWords,
      variantK: pagesOnly ? pageLimit : NAME_VARIANT_PAGE_RESULTS,
      rollup: terms ? { terms, buckets: ROLLUP_BUCKETS, maxBooks: MAX_ROLLUP_BOOKS } : null,
    });
    /**
     * `serve`: the lane's pages from the service, in the order the Atlas path
     * returns them (main, variant pages, roll-up pages), text hydrated from
     * Mongo by page id. The service's roll-up counts cover live books inside
     * the allow-list, which is the set the Atlas path's liveness check keeps.
     * Service + hydration share KEYWORD_SERVE_BUDGET_MS (2.5 s), so the Atlas
     * fallback keeps the rest of the lane's 8 s ceiling.
     * Null on any failure, and the Atlas path runs as before.
     */
    const serveKeywordLane = async (params: KeywordLaneParams): Promise<any[] | null> => {
      try {
        const { r, docs, rollupDegraded } = await serveKeywordPages(db as any, params, { query: matchQuery, variants: params.variants });
        const srcOf = new Map([...r.main, ...r.variants, ...r.extra].map(x => [x.page_id, x.src]));
        const of = (src: string) => docs.filter(d => srcOf.get(d.id as string) === src);
        const main = of('main');
        // As the Atlas path does when its counts are missing: the total is incomplete.
        if (rollupDegraded) degradedLanes.push('page_rollup');
        for (const c of r.counts || []) matchPagesByBook.set(c.book_id, c.pages);
        return [...(pagesOnly ? rankPassages(matchQuery, main) : main), ...of('variant'), ...of('rollup')];
      } catch (err) {
        console.warn('[search] keyword service failed, using Atlas:', err instanceof Error ? err.message : String(err));
        return null;
      }
    };

    const [bookResult, pageResult, semanticResult, semanticPageResult] = await Promise.all([
      // --- Book search via Supabase trigram (fast, no cold-start penalty) ---
      timed(async () => {
        if (bookId || pagesOnly) return [];
        try {
          const matchingIds = await searchBookIds(query, { limit: limit * 2 });
          const bookFilters = buildBookFilters();

          let books: any[] = [];
          if (matchingIds.length > 0) {
            books = await db.collection('books')
              .find({ id: { $in: matchingIds }, ...bookFilters })
              .project(bookProjection)
              .limit(limit)
              .maxTimeMS(5000)
              .toArray();
          }

          // Metadata fallback: search categories/subject_keywords/language in MongoDB
          // Only fires when Supabase found nothing (avoids slow regex on common queries)
          if (books.length === 0) {
            const STOPWORDS = new Set(['a', 'an', 'and', 'at', 'by', 'de', 'der', 'des', 'di', 'du', 'el', 'en', 'et', 'for', 'from', 'in', 'la', 'le', 'les', 'of', 'on', 'or', 'the', 'to', 'und', 'von', 'with']);
            const words = matchQuery.trim().split(/\s+/).filter((w: string) => w.length >= 3 && !STOPWORDS.has(w.toLowerCase()));
            if (words.length >= 2) {
              // Each word with its related forms (#5517): "botanical gardens" reaches books keyed "botany".
              const wordRegexes = words.map((w: string) => stemmedQueryRegex(w));
              // In memory first (#2049): the Mongo query below reads every live book.
              // Unfiltered (only visible + pages_count), the first matches are the answer,
              // with slack for a book hidden since the snapshot; with filters, up to
              // 2,000 candidates go through the same `find`, which applies them.
              const unfiltered = Object.keys(bookFilters).length === 2;
              const matched = matchBookMetadata(db as any, wordRegexes, unfiltered ? limit * 2 : 2000);
              if (matched && (matched.complete || unfiltered)) {
                if (matched.ids.length === 0) return [];
                const rank = new Map(matched.ids.map((id, i) => [id, i]));
                books = (await db.collection('books')
                  .find({ id: { $in: matched.ids }, ...bookFilters })
                  .project(bookProjection)
                  .maxTimeMS(5000)
                  .toArray())
                  .sort((a: any, b: any) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
                  .slice(0, limit);
                return books;
              }
              books = await db.collection('books')
                .find({
                  $and: wordRegexes.map(rx => ({
                    $or: [
                      { categories: rx },
                      { subject_keywords: rx },
                      { language: rx },
                      { title: rx },
                      { display_title: rx },
                    ],
                  })),
                  ...bookFilters,
                })
                .project(bookProjection)
                .limit(limit)
                .maxTimeMS(3000)
                .toArray();
            }
          }
          return books;
        } catch (err) {
          // Fail-soft: a Supabase trigram timeout or MongoDB error should not 500 the whole route.
          // The other 3 lanes (Atlas Search, semantic books, semantic pages) can still produce results.
          console.warn('[search] Book lane failed:', err instanceof Error ? err.message : String(err));
          degradedLanes.push('book'); // BUG 2: lane dropped out — total is now incomplete.
          return [];
        }
      }),

      // --- Page content search (aggregation pipeline truncates text for snippets) ---
      // Wrapped in a timeout race to prevent Atlas Search from blocking the response
      timed(async () => {
        if (!searchContent && !pagesOnly) return [];

        // Localized keyword lane. The Atlas `pages_search` index maps
        // `translation.data` / `ocr.data` and nothing else, so it cannot see
        // `translations.es.data`; the Spanish text lives in Supabase for the
        // vector lane anyway, and a GIN index over it gives real Spanish
        // stemming that the Atlas index (lucene.standard everywhere) does not.
        // Shaped to look like a Mongo page doc so everything downstream — the
        // books join, the hidden-book drop, RRF, snippet extraction — is the
        // same code the English lane runs.
        if (isLocalizedSearch) {
          try {
            // Every book-level filter is resolved to an ALLOW-LIST of book ids
            // and pushed into the RPC, rather than re-expressed as RPC
            // parameters. `page_texts` denormalizes only `book_language` and
            // `book_year`, so a lane that filtered on those alone would leak
            // past category, has_doi, library, first_translation and the
            // languages/exclude_languages arrays — a filter is only as strong
            // as its weakest lane (search-filters-and-lanes.md), and a vector
            // or text lane with no metadata predicate is the one people miss.
            let allowedBookIds: string[] | undefined;
            if (bookId) {
              allowedBookIds = [bookId];
            } else if (hasBookLevelFilters || tenantId) {
              const allowed = await db.collection('books')
                .find(buildBookFilters()).project({ id: 1 }).toArray();
              // An empty allow-list must return NOTHING, never fall open to the
              // whole corpus (#2760). `[]` reaches the RPC as an empty array and
              // `book_id = ANY('{}')` matches nothing, but bail here rather than
              // depend on that.
              if (allowed.length === 0) return [];
              allowedBookIds = allowed.map(b => b.id as string);
            }
            const rows = await lexicalPageSearchLang(query, textLang, (bookId || pagesOnly) ? limit : MAX_PAGE_RESULTS, {
              yearMin, yearMax,
              bookIds: allowedBookIds,
            });
            const docs = rows.map(r => ({
              id: r.page_id,
              book_id: r.book_id,
              page_number: r.page_number,
              // The stored text is already wrapper-stripped by the embedding
              // composer; extractSnippet re-cleans it harmlessly.
              translation: { data: r.full_text || r.snippet },
              ocr: { data: '' },
            }));
            // `page_texts` rows know nothing of repeat captures (#5056): each
            // hidden one answers as the leaf the reader keeps, in this
            // edition's text, once (#594). One read by id; the keepers only
            // when a row is a repeat. A failed read leaves the lane as it was.
            try {
              const hitRows = docs.length ? await db.collection('pages')
                .find({ id: { $in: docs.map(d => d.id) } }, { projection: { _id: 0, ...REPEAT_HIT_FIELDS }, maxTimeMS: 3000 })
                .toArray() : [];
              const keepers = await loadRepeatKeepers(mongoFindPagesByIds(db, { [`translations.${textLang}.data`]: 1 }), hitRows);
              return foldRepeatHits(docs, keepers, d => d.id, d => `${d.book_id}-${d.page_number}`, (d, k) => ({
                ...d, id: k.id, page_number: k.page_number,
                translation: { data: String((k.raw.translations as Record<string, { data?: unknown }> | undefined)?.[textLang]?.data ?? '') },
              }));
            } catch (err) {
              console.warn('[search] Localized lane repeat-capture lookup failed:', err instanceof Error ? err.message : String(err));
              return docs;
            }
          } catch (err) {
            console.warn('[search] Localized page lane failed:', err instanceof Error ? err.message : String(err));
            degradedLanes.push('page');
            return [];
          }
        }

        const pageSearchPromise = (async () => {
          const pageFilter: Record<string, unknown> = {};
          if (bookId) {
            pageFilter.book_id = bookId;
          } else if (hasBookLevelFilters) {
            // The SAME filter object as the book lane (#5921). This lane used to
            // build its own from visible, tenant, language, category, year and
            // has_doi, so `library`, `has_translation` and `first_translation`
            // were read, lit up in the UI, and never applied: an impossible
            // library still returned passages.
            const filteredBooks = await db.collection('books')
              .find(buildBookFilters())
              .project({ id: 1 })
              .toArray();
            const allowedBookIds = filteredBooks.map(b => b.id);
            // If the book-level filter (e.g. a language that matches no books)
            // yields an empty set, the page search must return NOTHING — never
            // fall through to an unconstrained whole-corpus search (fail-open).
            // Short-circuit here: `$in: []` does NOT survive the trip through
            // buildPageSearchStage (it drops an empty array, reopening the
            // leak), so bail at the lane rather than rely on it. (#2760)
            if (allowedBookIds.length === 0) return [];
            pageFilter.book_id = { $in: allowedBookIds };
          }

          // The passage search reads a pool and orders it afterwards; `limit`
          // and `offset` are applied to the ordered list at the end. It used
          // to read `limit` pages whatever the offset, so later pages ran dry.
          const pageLimit = pagesOnly
            ? Math.min(Math.max(PASSAGE_POOL, offset + limit), PASSAGE_POOL_MAX)
            : bookId ? limit : MAX_PAGE_RESULTS;

          // Extract book IDs for Atlas Search filter
          let filteredBookIds: string | string[] | undefined;
          if (pageFilter.book_id) {
            if (typeof pageFilter.book_id === 'string') {
              filteredBookIds = pageFilter.book_id;
            } else if (typeof pageFilter.book_id === 'object' && '$in' in (pageFilter.book_id as Record<string, unknown>)) {
              filteredBookIds = (pageFilter.book_id as { $in: string[] }).$in;
            }
          }

          const pagePipeline = (stage: ReturnType<typeof buildPageSearchStage>, max: number) => [
            stage,
            { $match: { page_number: { $gt: 0 }, page_type: { $nin: NON_CONTENT_PAGE_TYPES }, ...NOT_REPEAT_CAPTURE } },
            { $limit: max },
            {
              $project: {
                id: 1,
                page_number: 1,
                book_id: 1,
                highlights: { $meta: 'searchHighlights' },
                searchScore: { $meta: 'searchScore' },
                'translation.data': 1,
                'ocr.data': 1,
              },
            },
          ];

          // Pages that print the person's name in ANOTHER spelling (Drebbel → Drebelius;
          // #5888), as a second query whose hits follow the main ones. Not OR'd into the main
          // stage: it reads only `pageLimit` pages, and for any well-attested name those are
          // all pages with the typed spelling, so OR'd variants would never be reached. No
          // person in the query → no second query, and the lane is exactly what it was.
          // Roll-up (#5905). The 25 best pages of a name sit in a handful of
          // books, so in parallel count matching pages per book and give the
          // best-evidenced books the lane did not reach one page each.
          // Not for `book_id` (one book) or `pages_only` (the MCP passage
          // contract: best passages, in score order). It counts the spelling
          // typed; name variants (#5888) arrive through the second query.
          const terms = (bookId || pagesOnly) ? null : rollupTerms(query);
          let nameQuery: Awaited<ReturnType<typeof expandNameQuery>> | undefined;
          const serveBook = bookServe && (await liveBookSet(db as any, [bookId!]).catch(() => new Set<string>())).has(bookId!);
          if (keywordMode === 'serve' || serveBook) {
            nameQuery = await expandNameQuery(query);
            const { variants, topicWords } = nameQuery;
            const served = await serveKeywordLane(keywordParams(terms, pageLimit, serveBook ? [bookId!] : filteredBookIds, variants, topicWords));
            keyword.lane = served ? 'served' : 'fallback';
            if (served) return served;
          }
          const rollupDeadline = Date.now() + ROLLUP_BUDGET_MS;
          /** Resolves `null` if `work` is not done by the roll-up's deadline. */
          const withinBudget = <T,>(work: Promise<T>): Promise<T | null> => Promise.race([
            work,
            new Promise<null>(resolve => setTimeout(() => resolve(null), Math.max(0, rollupDeadline - Date.now()))),
          ]);
          const countsPromise = terms
            ? withinBudget(countMatchingPagesByBook(db, terms, Array.isArray(filteredBookIds) ? filteredBookIds : undefined)).catch(() => null)
            : Promise.resolve([]);
          // The liveness check needs only the counts, so it starts as soon as
          // they land — alongside the main page search, not after it (#6092).
          // Every book-level filter applies here, as it does in the book
          // lane: a filter is only as strong as its weakest lane
          // (search-filters-and-lanes.md). Rejects on a Mongo error.
          const livePromise = countsPromise.then(counts => (counts && counts.length > 0)
            ? withinBudget(db.collection('books')
                .find({ id: { $in: counts.map(c => c.book_id) }, ...buildBookFilters(), hidden: { $ne: true } })
                .project({ id: 1 })
                .maxTimeMS(3000)
                .toArray())
            : null);
          livePromise.catch(() => {}); // handled below; never an unhandled rejection

          const { variants, topicWords } = nameQuery ?? await expandNameQuery(query);
          if (keywordMode === 'shadow') {
            // Beside Atlas, never awaited by the response; compared after it (below).
            const started = performance.now();
            Object.assign(keyword, { k: pageLimit, filtered: Array.isArray(filteredBookIds), variants: variants.length > 0 });
            keyword.shadowCall = callKeywordLane(keywordParams(terms, pageLimit, filteredBookIds, variants, topicWords)).then(
              (r) => ({ ok: true as const, r, ms: performance.now() - started }),
              (e: Error) => ({ ok: false as const, error: e.message, ms: performance.now() - started }),
            );
          }
          const [mainPages, variantPages, counts] = await Promise.all([
            db.collection('pages')
              .aggregate(pagePipeline(buildPageSearchStage(query, filteredBookIds), pageLimit), { maxTimeMS: 8000 })
              .toArray(),
            variants.length > 0
              ? db.collection('pages')
                  .aggregate(
                    pagePipeline(
                      buildPageSearchStage(query, filteredBookIds, { nameVariants: variants, requireNameVariant: true, requireWords: topicWords }),
                      (bookId || pagesOnly) ? pageLimit : NAME_VARIANT_PAGE_RESULTS,
                    ),
                    { maxTimeMS: 8000 },
                  )
                  .toArray()
                  .catch(() => [])
              : Promise.resolve([]),
            countsPromise,
          ]);
          keyword.atlasMain = mainPages;
          keyword.atlasCounts = counts;
          const seenPages = new Set(mainPages.map(p => `${p.book_id}:${p.page_number}`));
          const rankedMain = pagesOnly ? rankPassages(matchQuery, mainPages) : mainPages;
          const pages = [...rankedMain, ...variantPages.filter(p => !seenPages.has(`${p.book_id}:${p.page_number}`))];
          if (!terms) return pages;
          if (counts === null) { degradedLanes.push('page_rollup'); return pages; }
          if (counts.length === 0) return pages;

          try {
            const live = await livePromise;
            if (live === null) { degradedLanes.push('page_rollup'); return pages; }
            const liveIds = new Set(live.map(b => b.id as string));
            for (const c of counts) if (liveIds.has(c.book_id)) matchPagesByBook.set(c.book_id, c.pages);

            const reached = new Set(pages.map(p => p.book_id as string));
            const toAdd = counts
              .filter(c => liveIds.has(c.book_id) && !reached.has(c.book_id))
              .slice(0, MAX_ROLLUP_BOOKS)
              .map(c => c.book_id);
            const extra = await withinBudget(bestPagePerBook(db, terms, toAdd));
            if (extra === null) { degradedLanes.push('page_rollup'); return pages; }
            return [...pages, ...extra];
          } catch (err) {
            console.warn('[search] Page roll-up failed:', err instanceof Error ? err.message : String(err));
            degradedLanes.push('page_rollup');
            return pages;
          }
        })();

        // Hard timeout: Atlas Search $search ignores maxTimeMS, so race against a timer
        return Promise.race([
          pageSearchPromise,
          new Promise<any[]>((resolve) => setTimeout(() => {
            console.warn('[search] Page search timed out after 8s');
            degradedLanes.push('page'); // BUG 2: lane dropped out — total is now incomplete.
            resolve([]);
          }, 8000)),
        ]).catch(() => { degradedLanes.push('page'); return []; });
      }),

      // --- Semantic book search (finds conceptually related books) ---
      timed(async () => {
        if (bookId || !searchContent) return [];
        try {
          const books = await semanticBookSearch(matchQuery, MAX_PAGE_RESULTS, {
            scope,
            language: language || undefined,
          });
          return books.filter(b => yearInRange(b.year)).map(b => ({
            page_id: '',
            book_id: b.book_id,
            page_number: 0,
            snippet: (b.summary_text || '').slice(0, 300),
            score: b.similarity,
            book_title: b.title,
            book_author: b.author,
            book_language: b.language,
            book_year: b.year,
          }));
        } catch {
          degradedLanes.push('semantic_book'); // BUG 2: lane dropped out — total is now incomplete.
          return [];
        }
      }),

      // --- Semantic page search (finds specific passages across all 3.9M pages) ---
      // Catches passages buried inside large works that book-level search misses
      // (e.g. Martial's "masturbator" epigram, Diogenes's public acts in Laertius)
      timed(async () => {
        if (bookId || !searchContent) return [];
        try {
          // Spread across traditions and works, with the original-text lane
          // beside the English one when it is on (#3514, #5729).
          const concept = await conceptPageSearch(matchQuery, 15, {
            scope,
            textLang,
            diversity: semanticDiversity,
            vectorShadow,
          });
          untranslatedLane = concept.lanes.untranslated;
          const pages = concept.rows;
          if (pages.length === 0) return pages;
          // Drop semantic matches on non-content pages (cover/blank/illustration/etc.).
          // The Supabase embedding table has these — they pollute conceptual queries.
          const ids = pages.map(p => p.page_id);
          const typeDocs = await db.collection('pages')
            .find({ id: { $in: ids } }, { projection: { id: 1, page_type: 1 } })
            .toArray();
          const badIds = new Set(
            typeDocs
              .filter(d => (NON_CONTENT_PAGE_TYPES as readonly string[]).includes(d.page_type as string))
              .map(d => d.id as string),
          );
          // Year range applies to the semantic page lane too — its hits are
          // rendered as book-attributed passages, so an out-of-range book
          // arriving here reads exactly like an unfiltered result.
          return pages.filter(p => !badIds.has(p.page_id) && yearInRange(p.book_year));
        } catch {
          degradedLanes.push('semantic_page'); // BUG 2: lane dropped out — total is now incomplete.
          return [];
        }
      }),
    ]);
    const lanesDegraded = degradedLanes.length > 0;

    const bookDocs = bookResult.value;
    const pageDocs = pageResult.value;
    const semanticDocs = semanticResult.value;
    const semanticPageDocs = semanticPageResult.value;
    const stageMs = {
      book: bookResult.ms,
      page: pageResult.ms,
      semantic_book: semanticResult.ms,
      semantic_page: semanticPageResult.ms,
    };
    // Surface if the page lane hit its 8s ceiling — likely degraded results.
    const pageSearchHitTimeout = pageResult.ms >= 8000 && pageDocs.length === 0;

    // KEYWORD_SEARCH_MODE=shadow (#6852): compare the service with what Atlas
    // returned, after the response (logged as `search_queries.keyword_shadow`).
    let keywordShadow: Promise<KeywordShadow | null> | undefined;
    if (keyword.shadowCall) {
      const atlas = { main: keyword.atlasMain, lane: pageDocs, counts: keyword.atlasCounts, ms: pageResult.ms, failed: degradedLanes.includes('page') };
      keywordShadow = keyword.shadowCall.then(async (s) => {
        const ids = new Set<string>([...atlas.main, ...atlas.lane].map(p => String(p.book_id)));
        for (const c of atlas.counts || []) ids.add(c.book_id);
        return buildKeywordShadow(s, atlas, await liveBookSet(db as any, [...ids]), keyword.k, { filtered: keyword.filtered, variants: keyword.variants });
      }).catch(() => null);
    }

    // Reciprocal Rank Fusion scores, keyed by the same result.id scheme used
    // when results are built below (books → book.id, pages → `${book_id}-p${n}`).
    // Each lane contributes its own ranked order; a book/page surfaced by
    // several lanes gets summed reciprocal-rank credit. Only used when
    // ?ranking=rrf — computed unconditionally (cheap, pure) so it's available
    // to log/compare even on ladder requests.
    // The keyword page lane votes in order of how many pages of the book print
    // the query, not in page-score order: the roll-up's added books sit after
    // the 25 best pages, and at ranks 26+ a reciprocal-rank vote is worth
    // little however strong the book. Stable sort, so with no counts (roll-up
    // skipped or abstained) the order is the lane's own.
    const pagesOf = (p: { book_id?: unknown }) => matchPagesByBook.get(p.book_id as string) ?? 0;
    const rrfPageDocs = [...pageDocs].sort((a, b) => pagesOf(b) - pagesOf(a));
    const canonDocs = await canonPromise;
    const rrf = rrfScores([
      bookDocs.map(b => (b as any).id as string),                              // keyword book lane
      rrfPageDocs.map(p => `${p.book_id}-p${p.page_number}`),                     // keyword page lane
      semanticDocs.map(s => (s as any).book_id as string),                    // semantic book lane
      semanticPageDocs.map(s => `${(s as any).book_id}-p${(s as any).page_number}`), // semantic page lane
      canonDocs.map(c => c.id),                                                // canon-text lane
    ], rrfK);

    // Process book results
    for (const book of bookDocs) {
      results.push(bookToResult(book as unknown as Book));
      seenBooks.add((book as any).id);
    }

    // Process page results. This used to be skipped once the book lane filled
    // `limit` — but those rows are then collapsed to one per work (20 Khunrath
    // rows are 11 works), so the first page went out short and every passage
    // was dropped, the page after it included (#5905).
    if (pageDocs.length > 0) {
      const pageBookIds = [...new Set(pageDocs.map(p => p.book_id as string))];
      const bookMap = new Map<string, Book>();

      if (pageBookIds.length > 0) {
        const pageBooks = await db.collection('books')
          .find(
            // Filters again at the join, so every row this lane emits (main
            // pages, name-variant pages, roll-up pages) is from a book the
            // filters admit, whatever the search stage was handed (#5921).
            // A `book_id` search names its one book and keeps the old lookup.
            { id: { $in: pageBookIds }, ...(bookId ? (tenantId ? { tenantId } : {}) : buildBookFilters()) },
            { projection: { id: 1, slug: 1, title: 1, display_title: 1, author: 1, editor: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1, language: 1, published: 1, pages_count: 1, pages_translated: 1, doi: 1, categories: 1, hidden: 1, quality_score: 1, work_id: 1, work_id_aliases: 1, duplicate_of: 1, text_role: 1, pages_ocr: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1, facing_translation: 1 } }
          )
          .toArray();
        for (const b of pageBooks) {
          bookMap.set(b.id as string, b as unknown as Book);
        }
      }

      for (const rawPage of pageDocs) {
        const book = bookMap.get(rawPage.book_id as string);
        if (!book) continue;
        // English edition, English leaf: the stored English "translation" is a
        // rewording, never a snippet of the page (#7100).
        const page = serveEnglishOriginalPage(rawPage, book, { modernized: false });
        const withheld = page !== rawPage;
        if ((book as any).hidden === true) continue;
        if (!book.pages_count || book.pages_count === 0) continue;
        if (!pagesOnly && seenBooks.has(book.id)) continue;

        // Prefer Atlas Search highlights (faster, more precise) over full-text extraction
        let snippet = '';
        let snippetType: 'translation' | 'ocr' = 'ocr';
        const highlights = (page.highlights as Array<{ path: string; texts: Array<{ value: string; type: string }> }> | undefined)
          ?.filter(h => !(withheld && h.path === 'translation.data'));
        if (highlights && highlights.length > 0) {
          // Prefer translation highlights over OCR
          const translationHL = highlights.find(h => h.path === 'translation.data');
          const hl = translationHL || highlights[0];
          snippetType = hl.path === 'translation.data' ? 'translation' : 'ocr';
          // Center on the Atlas hit but extract from the FULL field, not the
          // highlight fragments. Fragments are a window around the hit, so a hit
          // inside a <meta>/<summary>/<keywords>/<vocab> block arrives WITHOUT
          // its wrapper tags and stripEditorialWrappers can't remove it — that
          // leaked the AI page-description as a quote ("mercury on page 89").
          // extractSnippet runs cleanText over the complete field (tags intact),
          // so the block is stripped; if the hit was editorial-only it falls back
          // to real body text rather than the description.
          const fullData = (snippetType === 'translation' ? page.translation?.data : page.ocr?.data) as string || '';
          const hitText = hl.texts.find(t => t.type === 'hit')?.value || matchQuery;
          snippet = extractSnippet(fullData || hl.texts.map(t => t.value).join(''), hitText);
        } else {
          // Fallback to full text extraction
          const translationText = page.translation?.data as string || '';
          const ocrText = page.ocr?.data as string || '';
          const snippetSource = translationText || ocrText;
          snippetType = translationText ? 'translation' : 'ocr';
          snippet = extractSnippet(snippetSource, matchQuery);
        }

        // Passage search: cut the snippet where the query's words stand
        // together, which is the place the page was ranked on. Same cleaned
        // text as extractSnippet reads, so no editorial wrapper can come back.
        const phrase = (page as { _phrase?: PassagePhrase })._phrase;
        if (phrase && phrase.match >= PHRASE_SNIPPET_MIN && !(withheld && phrase.field === 'translation')) {
          snippet = snippetAt(phrase.text, phrase.start, phrase.end);
          snippetType = phrase.field;
        }

        // Original-text request (#7175): the page's own text, whichever field
        // Atlas highlighted. Its OCR hit, when it has one, is where to cut.
        if (originalText) {
          const ocrHit = highlights?.find(h => h.path === 'ocr.data')?.texts.find(t => t.type === 'hit')?.value;
          snippet = originalSnippet(page.ocr?.data, matchQuery, book.language, ocrHit);
          snippetType = 'ocr';
        }

        const pageResult: SearchResult = {
          id: `${book.id}-p${page.page_number}`,
          page_id: page.id as string,
          type: 'page',
          book_id: book.id,
          slug: (book as any).slug,
          title: book.title,
          display_title: book.display_title,
          author: book.author,
          editor: (book as any).editor,
          language: book.language,
          published: book.published,
          page_count: book.pages_count,
          translated_count: book.pages_translated,
          has_doi: !!book.doi,
          doi: book.doi,
          categories: book.categories,
          page_number: page.page_number as number,
          snippet,
          snippet_type: snippetType,
          thumbnail: (book as any).thumbnail,
          thumbnail_blob: (book as any).thumbnail_blob,
        };
        attachIdentity(pageResult, book as unknown as Record<string, unknown>);
        if ((book as any).text_role) (pageResult as any)._text_role = (book as any).text_role;
        (pageResult as any)._match_pages = matchPagesByBook.get(book.id);
        if (pagesOnly) {
          pageResult.found_by = 'keyword';
          if (phrase) pageResult.phrase_match = Math.round(phrase.match * 100) / 100;
        }
        results.push(pageResult);
      }
    }

    // Merge semantic book results as BOOK-LEVEL results (not page-level).
    // Semantic search finds conceptually related books that keyword search missed.
    // These should rank alongside Supabase trigram hits, not be buried as page entries.
    // Lower floor when keyword search found nothing — semantic becomes the primary results.
    //
    // SKIP entirely in pages_only mode (the MCP passage-search contract): book-level
    // results carry no page_number/snippet, so the MCP filters them out — but they
    // still rank above page hits and inflate `total`. With a small limit they fill the
    // whole window and the caller gets 0 passages despite a high total_matches. The
    // keyword book lane already short-circuits for pagesOnly (see line ~231); mirror it
    // here so pages_only means pages only. (Saves the semBooks lookup too.)
    const hasKeywordResults = bookDocs.length > 0 || pageDocs.length > 0;
    const SEMANTIC_SIM_FLOOR = hasKeywordResults ? 0.65 : 0.55;
    if (semanticDocs.length > 0 && !pagesOnly) {
      // Collect unique book IDs from semantic results (skip books already in results)
      const semanticBookIds = [...new Set(
        semanticDocs
          .filter(s => (s.score ?? 0) >= SEMANTIC_SIM_FLOOR && !seenBooks.has(s.book_id))
          .map(s => s.book_id)
      )];

      if (semanticBookIds.length > 0) {
        const semBooks = await db.collection('books')
          .find(
            // The lane above is confined to the tenant's book set (`scope`,
            // #4330) but book_embeddings has no metadata predicate, so every
            // book-level filter is applied here, with the object the keyword
            // lanes use: tenant scope again as a second line of defence
            // (Tenant Subdomain Lockdown), the localized-edition counter,
            // language / languages / exclude_languages, and since #5921
            // category, has_doi, has_translation, first_translation, library.
            { id: { $in: semanticBookIds }, ...buildBookFilters() },
            { projection: { id: 1, slug: 1, title: 1, display_title: 1, author: 1, editor: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1, language: 1, published: 1, pages_count: 1, pages_translated: 1, doi: 1, categories: 1, quality_score: 1, work_id: 1, work_id_aliases: 1, duplicate_of: 1, summary: 1, reading_summary: 1, text_role: 1, preview: 1, pages_ocr: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1, facing_translation: 1 } }
          )
          .maxTimeMS(3000)
          .toArray();

        // Build a snippet map from semantic results
        const snippetMap = new Map(semanticDocs.map(s => [s.book_id, s.snippet]));

        for (const book of semBooks) {
          if (seenBooks.has(book.id as string)) continue;
          seenBooks.add(book.id as string);

          const summaryText = (book as any).reading_summary?.overview
            || (typeof (book as any).summary === 'string' ? (book as any).summary : (book as any).summary?.data)
            || snippetMap.get(book.id as string) || '';

          const semResult: SearchResult = {
            id: book.id as string,
            type: 'book',
            book_id: book.id as string,
            slug: book.slug as string,
            title: book.title as string,
            display_title: book.display_title as string | undefined,
            author: (book.author as string) || 'Unknown',
            editor: (book as any).editor,
            language: (book.language as string) || 'Unknown',
            published: (book.published as string) || 'Unknown',
            page_count: book.pages_count as number,
            translated_count: book.pages_translated as number,
            has_doi: !!(book as any).doi,
            doi: (book as any).doi,
            categories: book.categories as string[],
            summary: summaryText && !originalText ? extractSnippet(summaryText, matchQuery) : undefined,
            snippet_type: summaryText && !originalText ? 'summary' : undefined,
            thumbnail: book.thumbnail as string | undefined,
            thumbnail_blob: book.thumbnail_blob as string | undefined,
            quality_score: (book as any).quality_score,
            preview: !!(book as any).preview,
          };
          attachIdentity(semResult, book as unknown as Record<string, unknown>);
          if ((book as any).text_role) (semResult as any)._text_role = (book as any).text_role;
          (semResult as any)._match_pages = matchPagesByBook.get(book.id as string);
          results.push(semResult);
        }
      }
    }

    // Merge page-level semantic results (specific passages across all pages)
    if (semanticPageDocs.length > 0) {
      const seenPageKeys = new Set(
        results
          .filter(r => r.type === 'page' && r.page_number)
          .map(r => `${r.book_id}-${r.page_number}`)
      );

      // Collect book IDs needing metadata
      const pageBookIds = [...new Set(
        semanticPageDocs
          .filter(s => !seenPageKeys.has(`${s.book_id}-${s.page_number}`))
          .map(s => s.book_id)
      )];

      const pageBookMap = new Map<string, any>();
      // Original-text request (#7175): the semantic lane's snippet is the
      // English translation for any page that has one, so read the OCR.
      const ocrByPage = new Map<string, string>();
      if (originalText && pageBookIds.length > 0) {
        const pageIds = semanticPageDocs.map(s => s.page_id).filter(Boolean);
        try {
          const docs = await db.collection('pages')
            .find({ id: { $in: pageIds } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } })
            .maxTimeMS(3000)
            .toArray();
          for (const d of docs) ocrByPage.set(d.id as string, ((d.ocr as { data?: string } | undefined)?.data) || '');
        } catch {
          degradedLanes.push('semantic_page_text');
        }
      }
      if (pageBookIds.length > 0) {
        const semPageBooks = await db.collection('books')
          .find(
            // Same object as every other lane (#5921): a vector lane has no
            // metadata predicate, so what is not re-applied here leaks.
            { id: { $in: pageBookIds }, ...buildBookFilters() },
            { projection: { id: 1, slug: 1, title: 1, display_title: 1, author: 1, editor: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1, language: 1, published: 1, pages_count: 1, pages_translated: 1, doi: 1, categories: 1, quality_score: 1, work_id: 1, work_id_aliases: 1, duplicate_of: 1, text_role: 1, pages_ocr: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1, facing_translation: 1 } }
          )
          .maxTimeMS(3000)
          .toArray();
        for (const b of semPageBooks) pageBookMap.set(b.id as string, b);
      }

      // Passage search says which lane found each page; found by both the
      // words and the meaning is the strongest signal there is (#3700).
      if (pagesOnly) {
        const semanticKeys = new Set(semanticPageDocs.map(s => `${s.book_id}-${s.page_number}`));
        for (const r of results) {
          if (r.found_by === 'keyword' && semanticKeys.has(`${r.book_id}-${r.page_number}`)) r.found_by = 'both';
        }
      }

      for (const sp of semanticPageDocs) {
        const pageKey = `${sp.book_id}-${sp.page_number}`;
        if (seenPageKeys.has(pageKey)) continue;
        seenPageKeys.add(pageKey);

        const book = pageBookMap.get(sp.book_id);
        if (!book) continue;

        const spResult: SearchResult = {
          id: `${sp.book_id}-p${sp.page_number}`,
          page_id: sp.page_id,
          type: 'page',
          book_id: sp.book_id,
          slug: book.slug,
          title: book.title || sp.book_title,
          display_title: book.display_title,
          author: book.author || sp.book_author || undefined,
          editor: book.editor,
          language: book.language || sp.book_language || undefined,
          published: book.published,
          page_count: book.pages_count,
          translated_count: book.pages_translated,
          has_doi: !!book.doi,
          doi: book.doi,
          categories: book.categories,
          page_number: sp.page_number,
          snippet: originalText ? originalSnippet(ocrByPage.get(sp.page_id), matchQuery, book.language) : sp.snippet,
          // An original-text row's snippet is the page's own language (#5729).
          snippet_type: originalText || sp.snippet_type === 'ocr' ? 'ocr' as const : 'translation' as const,
          thumbnail: book.thumbnail,
          thumbnail_blob: book.thumbnail_blob,
        };
        attachIdentity(spResult, book as Record<string, unknown>);
        if ((book as any).text_role) (spResult as any)._text_role = (book as any).text_role;
        (spResult as any)._match_pages = matchPagesByBook.get(sp.book_id);
        if (pagesOnly) spResult.found_by = 'semantic';
        results.push(spResult);
      }
    }

    // Canon-text rows go in after every lane, and a lane that surfaced the same opening page as
    // ordinary text loses it to the catalogue row (which names the text and its author).
    if (canonDocs.length) {
      const canonIds = new Set(canonDocs.map(c => c.id));
      for (let i = results.length - 1; i >= 0; i--) if (canonIds.has(results[i].id)) results.splice(i, 1);
      for (const c of canonDocs) results.push({ ...c, _canon: true } as SearchResult);
    }

    // Set by the relevance sort below; the work collapse reads it (#5975).
    let betterRepresentative: ((candidate: SearchResult, primary: SearchResult) => boolean) | undefined;

    // Sort results
    if (sortBy === 'date_asc' || sortBy === 'date_desc') {
      const dir = sortBy === 'date_asc' ? 1 : -1;
      results.sort((a, b) => {
        const aYear = parseInt(a.published?.match(/\d{3,4}/)?.[0] || '0');
        const bYear = parseInt(b.published?.match(/\d{3,4}/)?.[0] || '0');
        return (aYear - bYear) * dir;
      });
    } else if (sortBy === 'title') {
      results.sort((a, b) => {
        const aTitle = (a.display_title || a.title).toLowerCase();
        const bTitle = (b.display_title || b.title).toLowerCase();
        return aTitle.localeCompare(bTitle);
      });
    } else {
      // Default: canon-weighted relevance
      // Priority: books > pages, title match, original language, older editions, quality
      const ENGLISH = 'English';
      const queryLower = matchQuery.toLowerCase();
      const queryWords = queryLower.split(/\s+/).filter(w => w.length >= 3);
      const namedAsWords = (r: SearchResult) =>
        wordStartHits(matchQuery, `${r.display_title || ''} ${r.title} ${r.author || ''}`);

      // The legacy heuristic ladder. Used directly for ranking=ladder, and as
      // the tiebreaker when ranking=rrf (so equal fused scores still get a
      // deterministic, sensible order).
      //
      // Split in two (#5975). `sourceRungs` is everything that says how well a
      // row answers the query and how close it sits to the source;
      // `ladderCompare` adds the edition tiebreaks (older first, then quality).
      // The work collapse reuses the first half on its own: two editions of one
      // work that tie on it differ only by age, and there the readable edition
      // should represent the work, not the oldest.
      const sourceRungs = (a: SearchResult, b: SearchResult): number => {
        // 1. Books before pages
        if (a.type !== b.type) return a.type === 'book' ? -1 : 1;
        // 1b. Among pages, a canon text's catalogue row (it names the text) before passages.
        const aCanon = (a as any)._canon ? 1 : 0;
        const bCanon = (b as any)._canon ? 1 : 0;
        if (aCanon !== bCanon) return bCanon - aCanon;

        // 2. Title/author match (strongest signal)
        // Check both title and display_title, and for multi-word queries
        // count how many query words appear across title+author fields
        const aAllText = `${(a.display_title || '').toLowerCase()} ${a.title.toLowerCase()} ${(a.author || '').toLowerCase()}`;
        const bAllText = `${(b.display_title || '').toLowerCase()} ${b.title.toLowerCase()} ${(b.author || '').toLowerCase()}`;

        const aWordHits = queryWords.filter(w => aAllText.includes(w)).length;
        const bWordHits = queryWords.filter(w => bAllText.includes(w)).length;
        if (aWordHits !== bWordHits) return bWordHits - aWordHits;

        // 2c. Does the query name this book's AUTHOR? A commentary ON Aristotle
        // is not Aristotle.
        //
        // Measured on "Aristotle Metaphysics": Bekker's 1831 Greek critical
        // edition ranked 7th and Taylor's translation 9th, behind commentaries
        // by Aquinas, Asclepius and Tartaretus. All of those carry both query
        // words in their titles, so rung 2 tied — and the tie fell through to
        // rung 4, "older editions rank higher", which handed the top of the page
        // to whichever commentary happened to be oldest.
        //
        // Rung 4 is right BETWEEN EDITIONS OF ONE WORK, where earlier really
        // does mean closer to the source. It says nothing ACROSS works: a 1480
        // commentary is not a better witness to the Metaphysics than an 1831
        // critical edition of it. This rung stops that comparison being reached
        // in the one case where the corpus can tell the difference.
        //
        // It sits ABOVE the exact-phrase rung deliberately. Asclepius's volume
        // is titled "…Commentary on Aristotle Metaphysics", so it contains the
        // query as a literal phrase and won that rung by coincidence. Being the
        // named author's own text is better evidence than a phrase that happens
        // to fall contiguously in a title about them. Measured across eight
        // queries, moving it up promoted Aristotle over both commentaries and
        // Newton over Descartes, and changed nothing else.
        //
        // WHAT THIS DOES NOT FIX: rung 2 counts query words across title AND
        // author together, so a commentary whose title names both the author and
        // the work ("Averroes' Paraphrase of Plato's Republic", "Proclus in
        // Politiam Platonis") scores 2 where Plato's own manuscripts score 1,
        // and is separated before this rung is reached. Searching "Plato
        // Republic" still returns Proclus at #2 and Averroes at #3. That needs
        // the work/commentary distinction represented in the data rather than
        // inferred from title strings — see the issue linked in the PR.
        const authorHits = (r: SearchResult) => {
          const author = (r.author || '').toLowerCase();
          return author ? queryWords.filter((w) => author.includes(w)).length : 0;
        };
        const aAuthorHits = authorHits(a);
        const bAuthorHits = authorHits(b);
        if (aAuthorHits !== bAuthorHits) return bAuthorHits - aAuthorHits;

        // 2c'. A row that carries the query as a word before one that holds it
        // inside a longer word (#8309). Rung 2 counts substrings, so "Getica"
        // tied *Romana et Getica* with every *exegetica* and *apologetica*, and
        // the tie fell to "older first": rank 71 of 100.
        const aNamed = namedAsWords(a);
        const bNamed = namedAsWords(b);
        if (aNamed !== bNamed) return bNamed - aNamed;

        // Exact phrase match in title is stronger than scattered word matches
        const aTitle = (a.display_title || a.title).toLowerCase();
        const bTitle = (b.display_title || b.title).toLowerCase();
        const aTitleExact = aTitle.includes(queryLower);
        const bTitleExact = bTitle.includes(queryLower);
        if (aTitleExact !== bTitleExact) return aTitleExact ? -1 : 1;

        // 2d. Evidence (#5905): the book that prints the query on more pages.
        // Only where neither row matched in title or author — two passages,
        // or two books the semantic lane proposed. Without it passages fell
        // straight to "closeness to the source" and "older first", which put
        // a 1650 book with one passing mention of Drebbel above a 51-page
        // study of him. Title/author matches are left to the source rungs.
        // With no query word of 3+ letters there is nothing to tell a title
        // match by, so the rung abstains (e.g. "Zhu Xi", CJK queries).
        if (queryWords.length > 0 && aWordHits === 0) {
          const byEvidence = compareEvidence((a as any)._match_pages, (b as any)._match_pages);
          if (byEvidence !== 0) return byEvidence;
        }

        // 3. Closeness to the source (#2395): original-language texts beat
        // period translations beat modern translations. text_role is the
        // classified signal; language is the fallback proxy for pages and
        // unclassified imports (see src/lib/text-role.ts).
        const aRank = textRoleRank((a as any)._text_role, a.language);
        const bRank = textRoleRank((b as any)._text_role, b.language);
        if (aRank !== bRank) return aRank - bRank;
        return 0;
      };

      const ladderCompare = (a: SearchResult, b: SearchResult): number => {
        const bySource = sourceRungs(a, b);
        if (bySource !== 0) return bySource;

        // 4. Older editions rank higher (earlier = closer to source)
        const aYear = parseInt(a.published?.match(/\d{3,4}/)?.[0] || '9999');
        const bYear = parseInt(b.published?.match(/\d{3,4}/)?.[0] || '9999');
        if (aYear !== bYear) return aYear - bYear;

        // 5. Quality score tie-breaker
        const aScore = (a as any).quality_score || 0;
        const bScore = (b as any).quality_score || 0;
        return bScore - aScore;
      };

      if (useRrf) {
        // Reciprocal Rank Fusion: primary sort by fused lane score (desc),
        // ladder as the deterministic tiebreaker. Unlike the ladder, this lets
        // a strongly-cross-confirmed page outrank a weakly-matched book.
        //
        // text_role demotion (#2395): the ladder tier only breaks RRF ties, so
        // a popular old translation (Evans-Wentz, Jowett) still outranked the
        // original via lane cross-confirmation. Scale the fused score down for
        // CLASSIFIED translations only — unclassified results are untouched,
        // so this is surgical (265 books + their pages), not a filter.
        const rrfAdjusted = (r: SearchResult) => {
          const s = rrf.get(r.id) ?? 0;
          // Not on a passage list. The demotion is about which EDITION of a
          // work to show first; a caller looking for a sentence wants the page
          // that prints it, and 1/1.5 here is the distance from rank 1 to rank
          // 31. It put Taylor's "not merely a heap" page 9th of 10 (#3700).
          if (pagesOnly) return s;
          const tr = (r as any)._text_role;
          if (tr === 'modern-translation') return s / 1.5;
          if (tr === 'period-translation') return s / 1.2;
          return s;
        };
        results.sort((a, b) => {
          const sa = rrfAdjusted(a);
          const sb = rrfAdjusted(b);
          if (sb !== sa) return sb - sa;
          return ladderCompare(a, b);
        });
      } else {
        results.sort(ladderCompare);
      }

      // Within one work, the edition a reader can read represents it (#5975).
      // Five translation requests on 2026-10-06 came from readers sent to an
      // untranslated copy of a work we held translated in another edition:
      // rung 4 hands the row to the OLDEST edition, readable or not.
      //
      // A sibling takes the row only when it is strictly more readable AND no
      // worse on the source rungs, so a modern translation never displaces the
      // original (#2395) and a weaker match never displaces a stronger one.
      // Books only: a passage row is the page that matched, not an edition
      // choice. English only: a localized request already narrows every lane to
      // books that have that edition, and this tier measures English.
      if (!isLocalizedSearch) {
        const tier = (r: SearchResult) => (r as any)._readability as number | undefined;
        betterRepresentative = (candidate, primary) => {
          if (candidate.type !== 'book' || primary.type !== 'book') return false;
          // The rule is shared with the unified lane (#1755): readable-edition.ts.
          return readableTakesRow(
            { tier: tier(candidate), title: candidate.title, display_title: candidate.display_title },
            { tier: tier(primary), title: primary.title, display_title: primary.display_title },
            sourceRungs(candidate, primary),
          );
        };
      }
    }

    // Collapse to one row per work (#4300). Results are already sorted by
    // relevance, so the first hit for a work wins and represents it; books with
    // no blessed work identity are always kept, because "no work_id" means
    // "not shown to be an edition of anything", not "dedupe me by title".
    // Shared with the unified and semantic lanes — one definition, so a new
    // lane can't reintroduce the copies (src/lib/search/work-grouping.ts).
    const collapsed = collapseByWork(results, { getIdentity: identityOf, betterRepresentative });
    let dedupedResults: SearchResult[] = collapsed.results;

    // A work in many volumes opens at its first (#8035). The row shows whichever volume the
    // lanes ranked highest, which for 佩文韻府 can be volume 412 of 728. Only for a work the
    // 四部 catalogue names, only when the reader did not ask for a volume, and only through the
    // same filters as every other row, so a volume this search may not show is never swapped in.
    // English search keeps a volume that has more English than the first (#5975).
    if (!pagesOnly && sortBy === 'relevance' && !asksForOneVolume(query)) {
      const groupsByPrimary = new Map([...collapsed.byKey.values()].map(g => [g.primary, g]));
      const leadBySlot = new Map<number, { group: (typeof collapsed.groups)[number] | undefined; first: string; workId: string }>();
      dedupedResults.slice(offset, offset + limit).forEach((r, i) => {
        if (r.type !== 'book') return;
        const workId = (r as any)._work_id as string | undefined;
        const first = sibuRowForWork(workId)?.first;
        if (workId && first && first !== r.slug && first !== r.id) {
          leadBySlot.set(offset + i, { group: groupsByPrimary.get(r), first, workId });
        }
      });
      if (leadBySlot.size > 0) {
        const firsts = [...leadBySlot.values()].map(s => s.first);
        const docs = await db.collection('books')
          .find({ $and: [buildBookFilters(), { $or: [{ slug: { $in: firsts } }, { id: { $in: firsts } }] }] })
          .project(bookProjection)
          .maxTimeMS(2000)
          .toArray()
          .catch(() => []);
        const docByKey = new Map<string, Book>();
        for (const d of docs as unknown as Book[]) {
          docByKey.set(d.id, d);
          const slug = (d as any).slug as string | undefined;
          if (slug) docByKey.set(slug, d);
        }
        dedupedResults = [...dedupedResults];
        for (const [slot, { group, first, workId }] of leadBySlot) {
          const doc = docByKey.get(first);
          const current = dedupedResults[slot];
          if (!doc || doc.work_id !== workId) continue;
          if (!isLocalizedSearch && (doc.pages_translated ?? 0) < (current.translated_count ?? 0)) continue;
          const lead = bookToResult(doc);
          dedupedResults[slot] = lead;
          if (group) group.primary = lead;
        }
      }
    }

    // Asked-for diversity on a passage list (MCP search_translations, #3895):
    // re-order, never drop. No score is passed: the list is fused from lanes
    // whose scores do not compare, so the caps are absolute.
    if (pagesOnly && diversityParam && diversityParam !== 'off' && sortBy === 'relevance' && dedupedResults.length > 2) {
      const lookup = await loadBookFacets(dedupedResults.map(r => r.book_id));
      if (lookup.ok) {
        dedupedResults = diversify(dedupedResults, { mode: diversityParam, bookId: r => r.book_id, facets: lookup.facets });
      }
    }

    // "N editions of this work →" for rows that replaced siblings. The number
    // is what /work/[id] renders (fetchWorkFanouts calls that page's own
    // filter), not how many rows we hid — a count shown to a reader has to
    // describe the set its link reaches. Suppressed under a tenant: an
    // edition census across the global library is not a partner reading
    // room's claim to make (tenant-lockdown.md).
    // `pages_only` is the MCP passage contract — a caller asking for passages
    // gets passages, not an edition census, and the extra count queries would
    // be latency it never asked for.
    const fanouts = collapsed.groups.length > 0 && !pagesOnly
      ? await fetchWorkFanouts(
        db,
        new Map(collapsed.groups.map(g => [g.key, g.collapsed.length])),
        { tenantScoped: !!tenantId || !!tenantSlug },
      )
      : new Map();
    const fanoutByResultId = new Map<string, unknown>();
    if (fanouts.size > 0) {
      for (const [key, group] of collapsed.byKey) {
        const fanout = fanouts.get(key);
        if (fanout) fanoutByResultId.set(group.primary.id, fanout);
      }
    }

    // "Translated edition: …" for a book row the reader cannot read, when we
    // hold a translated edition of the same work that did NOT match the query
    // (a different title on one work — the "Characteres Aegyptii" case, #5975).
    // One indexed query for the page of results. Same exclusions as the
    // fan-out above, for the same reasons, plus localized requests: the link
    // promises an English translation.
    const pageSlice = dedupedResults.slice(offset, offset + limit);
    const unreadableRows = pagesOnly || isLocalizedSearch || originalText ? [] : pageSlice
      .filter(r => r.type === 'book' && ((r as any)._readability ?? TIER_READABLE) > TIER_READABLE)
      .map(r => ({ bookId: r.book_id, workId: (r as any)._work_id as string | undefined }));
    const translatedEditions = unreadableRows.length > 0
      ? await fetchTranslatedEditions(db, unreadableRows, { tenantScoped: !!tenantId || !!tenantSlug })
      : new Map();

    // Apply offset and strip transient fields
    const paginatedResults = pageSlice
      .map(r => {
        const { _work_id, _work_id_aliases, _duplicate_of, _text_role, _match_pages, _canon, _readability, ...clean } = r as any;
        // A localized request (`lang=es`) only returns books that HAVE that
        // edition, so the English-rung line ("no English yet") would not say
        // what this reader gets (#1777): the row keeps its counts only.
        if (isLocalizedSearch) delete clean.reads_as;
        const fanout = fanoutByResultId.get(r.id);
        const translated = r.type === 'book' ? translatedEditions.get(r.book_id) : undefined;
        return {
          ...clean,
          ...(fanout ? { work_group: fanout } : {}),
          ...(translated ? { translated_edition: translated } : {}),
        } as SearchResult;
      });

    // For exact year searches, find nearby books (within 5 years)
    let nearby: SearchResult[] = [];
    if (year && !bookId) {
      const yearNum = parseInt(year);
      if (!isNaN(yearNum)) {
        // Find nearby books via Supabase + MongoDB filter for year range
        let nearbyBooks: Record<string, unknown>[];
        const matchingIds = await searchBookIds(query, { limit: 50 });
        if (matchingIds.length > 0) {
          // Every book-level filter but the year, which this list widens (#5921).
          const nearbyFilter: Record<string, unknown> = {
            ...buildBookFilters(),
            id: { $in: matchingIds.filter(id => !seenBooks.has(id)) },
            year: { $gte: yearNum - 5, $lte: yearNum + 5, $ne: yearNum },
          };

          nearbyBooks = await db.collection('books')
            .find(nearbyFilter)
            .limit(10)
            .maxTimeMS(5000)
            .toArray();
        } else {
          nearbyBooks = [];
        }

        nearby = nearbyBooks.map(book => bookToResult(book as unknown as Book));
        if (isLocalizedSearch) for (const r of nearby) delete r.reads_as;

        // Sort nearby by year distance from target
        nearby.sort((a, b) => {
          const aYear = parseInt(a.published?.match(/\d{3,4}/)?.[0] || '0');
          const bYear = parseInt(b.published?.match(/\d{3,4}/)?.[0] || '0');
          return Math.abs(aYear - yearNum) - Math.abs(bYear - yearNum);
        });
      }
    }

    // Log search query (fire-and-forget) — see src/lib/search-event-log.ts
    logSearchEvent({
      request, db, query, resultsCount: results.length, source: 'global',
      // `tenantId` is already resolved above for scoping the query itself.
      // Omitting it here (as the first pass did) left every "global" search
      // unattributable even though the value was sitting in scope — the same
      // blind spot that made the pre-existing rows unsplittable.
      tenantId,
      // `lang` is recorded so Spanish demand is measurable — without it a
      // localized search is indistinguishable from an English one in the log.
      filters: { language, category, year, bookId, library, semantic_count: semanticDocs.length, lang: originalLocale ? langParam : textLang },
    });

    logSearchQuery({
      request, identity, route: 'search', query: typedQuery,
      total: dedupedResults.length, ms: Date.now() - _searchStart, ok: true,
      stage_ms: stageMs,
      vector_shadow: vectorShadow.result,
      keyword_shadow: keywordShadow,
      page_search_timed_out: pageSearchHitTimeout || degradedLanes.includes('page'),
      filters: {
        language, category, year, year_from: yearFrom, year_to: yearTo,
        languages, exclude_languages: excludeLanguages,
        has_doi: hasDoi, has_translation: hasTranslation, first_translation: firstTranslation, library, book_id: bookId,
        pages_only: pagesOnly, sort: sortBy, ranking: rankingApplied,
        diversity: semanticDiversity, untranslated_lane: untranslatedLane,
        keyword_lane: keyword.lane,
      },
      degraded_lanes: degradedLanes,
    });
    return NextResponse.json({
      query,
      // NOTE: `total` is the size of THIS request's merged + deduped result window,
      // not a stable corpus-wide match count (see BUG 2 note above). When `partial`
      // is true a search lane timed out / errored, so this count is incomplete and
      // should not be treated as authoritative. Identical queries under normal
      // (no-timeout) conditions return the same `total`.
      total: dedupedResults.length,
      ...(lanesDegraded ? { partial: true, degraded_lanes: degradedLanes } : {}),
      offset,
      limit,
      sort: sortBy,
      ranking: rankingApplied,
      // What the semantic page lane was spread by; `diversity=off` returns its own order.
      diversity: semanticDiversity,
      license: CONTENT_LICENSE,
      results: paginatedResults,
      ...(nearby.length > 0 && { nearby, nearby_range: `${parseInt(year!) - 5}-${parseInt(year!) + 5}` }),
      ...(originalText ? { text: 'original' } : {}),
      filters: {
        language,
        category,
        date_from: dateFrom,
        date_to: dateTo,
        year,
        year_from: yearFrom,
        year_to: yearTo,
        has_doi: hasDoi,
        has_translation: hasTranslation,
        first_translation: firstTranslation,
        library,
        book_id: bookId,
      },
    }, {
      headers: {
        // A lane that timed out is a cold-cache accident, not the answer: caching it
        // served the same partial result for minutes after a deploy (#6613).
        'Cache-Control': lanesDegraded
          ? 'no-store'
          : 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
      },
    });
  } catch (error) {
    console.error('Search error:', error);
    logSearchQuery({
      request, identity, route: 'search',
      query: new URL(request.url).searchParams.get('q') || '',
      ms: Date.now() - _searchStart, ok: false,
    });
    return NextResponse.json({
      error: 'Search failed',
      message: error instanceof Error ? error.message : String(error),
    }, {
      status: 500,
      headers: {
        'Cache-Control': 'public, max-age=0, s-maxage=10, stale-while-revalidate=30',
      },
    });
  }
}, { route: 'search' });
