import { Suspense, cache } from 'react';
import { primeHuntPayloads } from '@/lib/hunt-payloads';
import { readerPageListFilter, isReaderListedPage } from '@/lib/reader-pages';
import { Metadata } from 'next';
import { bylineClaimsAuthorship } from '@/lib/corporate-bylines';
import { ObjectId } from 'mongodb';
import { getReadDb } from '@/lib/mongodb';
import { resolveReaderPages, LazyPagesNotReadyError } from '@/lib/lazy-pages';
import { notFound, permanentRedirect, redirect } from 'next/navigation';
import Link from 'next/link';
import { Book, Page, TranslationEdition, imageAccessFor } from '@/lib/types';
import { findBookByIdOrSlug } from '@/lib/book-lookup';
import { tenantCatalogReferencesBook } from '@/lib/tenant-catalog-books';
import { resolveImprintPlace } from '@/lib/imprint';
import { displayPublished, citationYear, assertableYear, historicalTimelineDate } from '@/lib/publication-date';
import { localizeDateDisplay, localizePublished, translatedAbbr } from '@/lib/book-labels';
import { bylineDynasty, sibuClass, sibuRowForWork } from '@/lib/sibu-catalogue';
import { isHiddenBook, findVisibleDuplicateKeeper, findDeletedDuplicateKeeper } from '@/lib/book-access';
import { slugBeforePastedText } from '@/lib/not-found-recovery';
import { getQualityWarnings, qualityDate } from '@/lib/book-warnings';
import { READER_UI_STRINGS } from '@/lib/reader-strings';
import { artworkRedirectSlug } from '@/lib/artwork-slug';
import { bookAssistantGuide } from '@/lib/assistant-guide';
import { deduplicateByDHash } from '@/lib/dhash';
import { getBookDetail, holderShelf, type CatalogBook } from '@/lib/books-catalog';
import { Calendar, Globe, FileText, BookMarked, Images, BookOpen, Paintbrush, Eye } from 'lucide-react';
import ArtworkInfo from '@/components/artwork/ArtworkInfo';
import TextReader from '@/components/text/TextReader';
import SearchPanel from '@/components/search/SearchPanel';
import BookPagesSection from '@/components/book/BookPagesSection';
import EarlyAccessGate from '@/components/book/EarlyAccessGate';
import BookDedication from '@/components/book/BookDedication';
import BookHistory from '@/components/book/BookHistory';
import BookTimeline, { type TimelineEvent } from '@/components/book/BookTimeline';
import PublicBookHistory from '@/components/book/PublicBookHistory';
import BookIndex from '@/components/book/BookIndex';
import ChaptersDropdown from '@/components/book/ChaptersDropdown';
import BookAnalytics from '@/components/book/BookAnalytics';
import CoverImagePicker from '@/components/book/CoverImagePicker';
import EnsureCover from '@/components/book/EnsureCover';
import { isJunkRepresentativePage, isRenderableCoverUrl, selectScoredCoverPage } from '@/lib/cover-fields';
import DownloadButton from '@/components/ui/DownloadButton';
import BibliographicInfo from '@/components/book/BibliographicInfo';
import BphCatalogueRecord from '@/components/book/BphCatalogueRecord';
import OriginalEditionNotice from '@/components/book/OriginalEditionNotice';
import TranslatedSiblingNotice from '@/components/book/TranslatedSiblingNotice';
import RelatedEditions from '@/components/book/RelatedEditions';
import VolumeSetStrip from '@/components/book/VolumeSetStrip';
import BookOpeningPassage from '@/components/book/BookOpeningPassage';
import { authorTextChapterPage, loadOpeningPassageCandidates, pickBookPassages, type OpeningPassageBook, type PassageChapter } from '@/lib/book-opening-passage';
import { loadBookHighlights, rankHighlights, rankModelPicks } from '@/lib/book-highlights';
import { loadChapterGate, selectChapterPages, type ChapterBook } from '@/lib/chapter-pages';
import IndexCatalogChip from '@/components/book/IndexCatalogChip';
import RelatedBooks from '@/components/book/RelatedBooks';
import BookArticles from '@/components/book/BookArticles';
import AuthorCrossReference from '@/components/book/AuthorCrossReference';
import PublishEditionButton from '@/components/editions/PublishEditionButton';
import EditionsPanel from '@/components/editions/EditionsPanel';
import SchemaOrgMetadata, { schemaQuotationsFromPassages } from '@/components/seo/SchemaOrgMetadata';
import { BASE_URL } from '@/components/seo/schema-utils';
import DublinCoreMeta from '@/components/seo/DublinCoreMeta';
import FeedbackWidget from '@/components/feedback/FeedbackWidget';
import ExpandableGuide from '@/components/book/ExpandableGuide';
import { AISection } from '@/components/embed/AISection';
import AuthorAuthority from '@/components/book/AuthorAuthority';
import { linkEntities, buildEntityList } from '@/lib/link-entities';
import { filterPublishedEntityTerms } from '@/lib/entity-publish';
import LikeButton from '@/components/ui/LikeButton';
import SaveToListButton from '@/components/ui/SaveToListButton';
import CiteButton from '@/components/ui/CiteButton';
import { BookShare } from '@/components/ui/ShareButton';
import { AuthCheck } from '@/components/auth/AuthCheck';
import EmbedNavigationReporter from '@/components/embed/EmbedNavigationReporter';
import SignUpCTA from '@/components/auth/SignUpCTA';
import GivingNote from '@/components/donate/GivingNote';
import { authorUrl } from '@/lib/slugify';
import FirstTranslationEvidence from '@/components/book/FirstTranslationEvidence';
import TranslationSearchNotice, { FRESH_SEARCH_METHOD, translationSearchNoticeKind, type FreshSearch } from '@/components/book/TranslationSearchNotice';
import PreviewBadge from '@/components/book/PreviewBadge';
import TranslationCardPanel, { TranslationHistoryUnresearched } from '@/components/book/TranslationCardPanel';
import { cardLabel, cardOutranksSearchNotice, loadCard, type TranslationCard } from '@/lib/first-translation/card';
import {
  classifyFirstTranslationClaim,
  type ScreenedBook,
} from '@/lib/first-translation/candidate';
import { firstTranslationClause } from '@/lib/first-translation-labels';
import { storedRung, translationCompleteness, translationVerdict, type TranslationStateSource } from '@/lib/translation-completeness';
import GalleryMasonry, { type Plate } from '@/components/GalleryMasonry';
import HeroVariants from '@/components/book/HeroVariants';
import { heroMosaicCurrent, heroMosaicRouteUrl, heroMosaicSource, type HeroMosaicFields } from '@/lib/hero-mosaic-version';
import AboutVariants from '@/components/book/AboutVariants';
import BookBiblioPanel from '@/components/book/BookBiblioPanel';
import PlusToggle from '@/components/book/PlusToggle';
import BookLibrarySection, { type LibrarySectionData } from '@/components/book/BookLibrarySection';
import { getPartnerByProvider, getProviderKeys } from '@/lib/library-partners';
import { resolveBookProvenance, provenanceSentence, type ProvenanceSource } from '@/lib/book-provenance';
import { getRelatedBooks, relatedPoolInputs, relatedPoolsKey, relatedYearOf, startRelatedPools, type RelatedPools } from '@/lib/related-books';
import { getIndexCatalogStatusOnce } from '@/lib/index-catalog-status';
import BookSlider, { type MiniBook } from '@/components/BookSlider';
import { formatAuthor, getBookThumbnailUrl } from '@/lib/utils';
import { bookIsIndexable } from '@/lib/book-indexable';
import { buildSeoTitle, buildSeoDescription } from '@/lib/book-seo';
import { getPageImageUrl } from '@/lib/page-image-url';
import { galleryFilter, galleryHref, type GalleryScope } from '@/lib/gallery-scope';
import { cleanOriginalTitle, isNonLatinScript } from '@/lib/original-title';
import { hasPublishablePriorTranslation, priorTranslationSentence, priorLinkLabel, collectPriorTranslations } from '@/lib/prior-translation';
import { displayablePriorPicks } from '@/lib/ft-prior-guard';
import type { PriorTranslationCredit, TranslationVerification } from '@/lib/types/book';
import { getEffectiveByline } from '@/lib/byline';
import AuthorName from '@/components/AuthorName';
import { localePath, PREFIXED_LOCALES, hasBookPageForEveryBook, type Locale } from '@/lib/locale-path';
import { OG_LOCALE } from '@/lib/og-locale';
import { BOOK_STRINGS, languageName } from '@/lib/book-i18n';
import { localizedAuthor, localizedTitle, originalTitleIfDifferent, hasLocalizedEdition } from '@/lib/localized';
import ReadingLanguagePreference from '@/components/ReadingLanguagePreference';
import ConditionalSiteHeader from '@/components/layout/ConditionalSiteHeader';
import CatalogueBreadcrumb from '@/components/book/CatalogueBreadcrumb';
import type { TenantContext } from '@/lib/tenant-context';
import { getEmbedUiPolicy, type EmbedUiPolicy } from '@/lib/embed-ui-policy';
import { markPageForReader } from '@/lib/provenance';
import { serveEnglishOriginalPage } from '@/lib/english-original-text';
import { resolvePageIdsByNumber, pageNumberHref } from '@/lib/page-number-resolve';
import { getBookIndexFields, type BookIndexProjectionField } from '@/lib/book-index';
import { citableUstcId } from '@/lib/ustc-citation';
import { getPrintersForBook, type PrinterLink } from '@/lib/printers';

/**
 * What this page reads off `book.index` (#5184, starvation check per #4603):
 * `bookSummary` (about section + summaryText), `entries` (BookIndex component,
 * hasContents), `people`/`places`/`concepts` (buildEntityList → linkEntities).
 * `sectionSummaries` is loaded client-side by ExpandableGuide via
 * /api/books/[id]?full=true, not from here. `vocabulary`/`keywords`/
 * `pageSummaries` (~64 KB of the ~145 KB doc) have no reader on this page.
 */
const BOOK_PAGE_INDEX_FIELDS: readonly BookIndexProjectionField[] = [
  'bookSummary', 'entries', 'people', 'places', 'concepts',
];

// ISR: serve cached HTML, revalidate in background every 24h.
// Pipeline also calls /api/admin/revalidate-book for immediate updates after OCR/translation/enrichment.
// Using 86400 instead of false so pages self-heal after deploys (which purge the cache).
export const revalidate = 86400;

// Run SSR near the database to cut cross-region latency (~200ms RTT savings)
export const preferredRegion = 'fra1';

// Allow any [id] — paths not pre-generated will use ISR on first request
export const dynamicParams = true;
export async function generateStaticParams() {
  return []; // All paths generated on demand via ISR
}

interface PageProps {
  params: Promise<{ id: string }>;
  tenantContext?: TenantContext | null;
  // Review preview: when true, render the staged summary_candidate instead of
  // the live summary. Set only by the dynamic /book/[id]/preview route — NOT
  // read from searchParams here, because this page is ISR/static (revalidate)
  // and reading request-time query params would force a render error.
  previewProposed?: boolean;
  // Allow rendering a hidden (visible:false) book. Set ONLY by the dynamic,
  // editor-gated /book/[id]/preview route. The public ISR route leaves this
  // false so hidden books 404 uniformly (cache-safe — no per-user branch).
  allowHidden?: boolean;
  // Which language this URL is. Set by the thin `/es/book/[id]` twin, which
  // re-exports this page — ONE page, two URLs, so the two can never diverge
  // (#4082). It decides the chrome dictionary, which title/summary/chapter
  // text is shown, and the prefix every internal link keeps. Defaults to the
  // English route. See .claude/docs/i18n.md.
  lang?: Locale;
}

// Cached book lookup — deduplicates between generateMetadata and BookInfo
// within a single server render.
//
// Tries Supabase first (<50ms) for the book shell, then falls back to Atlas.
// When Supabase succeeds, getBook() can start ALL Atlas queries in parallel
// (pages, gallery, collections, full book refetch) instead of waiting for the
// book lookup before starting page queries.
const getCachedBookLookup = cache(async (id: string): Promise<{
  book: Record<string, unknown>;
  matchedBySlug: boolean;
  fromCatalog: boolean;
} | null> => {
  // Try Supabase first — instant lookup from the books_catalog mirror
  try {
    const catalogResult = await getBookDetail(id);
    // A catalog row with visible:false is NOT authoritative for the reader.
    // The catalog's `visible` is the LISTING predicate (mirrored as
    // `book.visible === true`, so Mongo's unset-visible legacy books collapse
    // to false), while the reader gate (book-access.ts isHiddenBook) hides
    // only an explicit Mongo `visible === false`. Trusting the catalog here
    // 404'd ~3k readable books (issue #2959). Fall through to Atlas and let
    // the Mongo doc decide — truly hidden books still 404 via isHiddenBook.
    if (catalogResult && (catalogResult.book as { visible?: boolean | null }).visible !== false) {
      return {
        book: catalogResult.book as unknown as Record<string, unknown>,
        matchedBySlug: catalogResult.matchedBySlug,
        fromCatalog: true,
      };
    }
  } catch {
    // Supabase down — fall through to Atlas
  }

  // Fall back to Atlas (slower but has everything)
  const db = await Promise.race([
    getReadDb(),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('DB timeout')), 15000)),
  ]);
  const result = await findBookByIdOrSlug(db, id, {
    reading_sections: 0,
    pipeline: 0,
    pipeline_auto: 0,
    split_check: 0,
    'index.sectionSummaries': 0,
    'index.people': 0,
    'index.places': 0,
    'index.concepts': 0,
    'index.keyTerms': 0,
  });
  if (!result) return null;
  return { book: result.book as Record<string, unknown>, matchedBySlug: result.matchedBySlug, fromCatalog: false };
});

// The related rail's five catalogue queries, once per request per set of inputs. BookDetailPage
// starts them from the catalogue row as soon as it has it; BookInfo picks them up only when the
// full book gives the same inputs (relatedPoolsKey), so the rail is the one the full book asks
// for. Measured 2026-11-28 (#929): the queries waited 110-125 ms on getBook's Mongo reads.
const relatedPoolsOnce = cache((key: string): Promise<RelatedPools> => {
  const [author, category, collection, language, year] = JSON.parse(key);
  return startRelatedPools({ author, category, collection, language, year });
});

function relatedPoolsSeedKey(book: Record<string, unknown>): string {
  return relatedPoolsKey(relatedPoolInputs({
    author: book.author as string | null | undefined,
    categories: book.categories as string[] | null | undefined,
    collections: book.collections as string[] | null | undefined,
    language: book.language as string | null | undefined,
    year: relatedYearOf(book),
  }));
}

/** The pools for this book's inputs, started now or picked up; null when the inputs cannot be read
 *  (getRelatedBooks then asks, and fails, exactly as it did before). Never throws. */
function relatedPoolsFor(book: Record<string, unknown>): { key: string; pools: Promise<RelatedPools> } | null {
  try {
    const key = relatedPoolsSeedKey(book);
    return { key, pools: relatedPoolsOnce(key) };
  } catch {
    return null;
  }
}

// Lightweight book fetch for metadata — reuses cached lookup
async function getBookForMetadata(id: string, tenantId?: string | null, tenantSlug?: string): Promise<Book | null> {
  // Resilient lookup: retry once on transient Atlas errors. Without this,
  // a single network blip during the lookup turns into a hard notFound()
  // at the caller (because the .catch(() => null) there can't tell "book
  // doesn't exist" from "fetch failed"). 222 of 320 not_found_reports in
  // the 48h window of 2026-05-26→28 fired during a 12-13h UTC cluster
  // that correlated with deploy/revalidate events — exactly the
  // "ISR-rebuild meets Atlas hiccup" pattern. Retries here eat the blip.
  async function lookup(): Promise<typeof result | null> {
    const result = await getCachedBookLookup(id);
    return result;
  }
  let result;
  try {
    result = await lookup();
  } catch (err) {
    await new Promise(r => setTimeout(r, 200 + Math.random() * 300));
    result = await lookup();
  }
  if (!result) return null;
  if (!tenantId) return result.book as unknown as Book;

  const db = await getReadDb();
  const scoped = await findBookByIdOrSlug(db, id, {
    reading_sections: 0,
    pipeline: 0,
    pipeline_auto: 0,
    split_check: 0,
    'index.sectionSummaries': 0,
    'index.people': 0,
    'index.places': 0,
    'index.concepts': 0,
    'index.keyTerms': 0,
  }, tenantId);
  if (scoped) return scoped.book as unknown as Book;

  // A book the tenant's own catalogue links (external-scan edition of a held
  // work) renders in the reading room even without a tenantId assignment —
  // mirror of the same admission in getBook(). See src/lib/tenant-catalog-books.ts.
  if (tenantSlug && tenantSlug !== 'default') {
    const unscopedId = ((result.book as Record<string, unknown>).id
      || (result.book as { _id?: { toString(): string } })._id?.toString()) as string;
    if (await tenantCatalogReferencesBook(tenantSlug, unscopedId)) {
      return result.book as unknown as Book;
    }
  }

  // Default tenant is the global namespace. Legacy + corpus-source books
  // (ETCSL, CDLI, etc.) have no `tenantId`/`tenant_id` field at all; the
  // strict scoped lookup excludes them, which caused generateMetadata() to
  // emit "Book Not Found" + noindex even though the page body renders fine
  // via the unscoped fetch. 1.52K books were being silently delisted in GSC.
  //
  // Tenant subdomains (bph/, etc.) keep the strict filter so the lockdown
  // invariant (CLAUDE.md "Tenant Subdomain Lockdown") still holds: only
  // books explicitly assigned to that tenant are visible there.
  if (tenantSlug === 'default') {
    const book = result.book as Record<string, unknown>;
    if (!book.tenantId && !book.tenant_id) {
      return book as unknown as Book;
    }
  }
  return null;
}



export async function generateMetadata({ params, lang = 'en' }: PageProps): Promise<Metadata> {
  const { id } = await params;
  let book: Book | null;
  try {
    // Metadata stays global/ISR-safe; tenant-scoped denial is enforced in proxy.
    book = await getBookForMetadata(id);
  } catch {
    return { title: 'Source Library', robots: { index: false, follow: false } };
  }

  if (!book) {
    // Self-referential canonical (not the inherited root '/') so Google doesn't
    // see this as a duplicate of the homepage while it's still 200/noindex.
    return {
      title: 'Book Not Found - Source Library',
      robots: { index: false, follow: false },
      alternates: { canonical: localePath(`/book/${id}`, lang) },
    };
  }

  // Hidden books (visible:false) are not public. Emit not-found/noindex metadata
  // on the public ISR route — matches the notFound() the page body returns.
  // Editors reach hidden books via /book/[id]/preview (dynamic, auth-gated).
  if (isHiddenBook(book)) {
    return {
      title: 'Book Not Found - Source Library',
      robots: { index: false, follow: false },
      alternates: { canonical: localePath(`/book/${id}`, lang) },
    };
  }

  // Byline for citations / meta tags. Falls back to editor for edited volumes,
  // magazines and anthologies where the catalogue has no single author. Keep
  // formatAuthor() in the chain to strip bibliographic brackets etc.
  const byline = getEffectiveByline(book);
  const bylineName = byline.displayName
    ? formatAuthor(byline.displayName).name || byline.displayName
    : formatAuthor(book.author).name || book.author;
  const bylineLabel = byline.isEditor ? `${bylineName} (ed.)` : bylineName;
  // `published` is FREE TEXT and ~23% of it is not a year — QuickStatements
  // tails, "Unknown", century labels. buildSeoTitle/buildSeoDescription
  // interpolate `year` raw, so sanitize before it reaches them (#3307).
  const displayYear = displayPublished(book.published);

  // SEO/AI-O title + description rules — see src/lib/book-seo.ts.
  // Lead with the English title when the book has one (book.display_title), then
  // the original-language title (book.title, the catalogue/citation standard); byline is already life-date-stripped by formatAuthor.
  const seoTitle = buildSeoTitle({ originalTitle: book.title, englishTitle: book.display_title, authorLabel: bylineLabel, year: displayYear });
  const ogTitle = seoTitle;
  // Unique description from the real per-book summary, with an HONEST translation
  // claim (never the old blanket "English translation" that mislabelled originals).
  // The cached lookup (esp. the Supabase catalog fast-path) doesn't carry the
  // summary, so the description would fall back to a template. Read the summary
  // fields directly from Atlas when they're absent so descriptions are unique.
  const bookRec = book as unknown as { id?: string; index?: { bookSummary?: { brief?: string } }; reading_summary?: { overview?: string }; summary?: { data?: string } | string };
  let summaryText: string | null = bookRec.index?.bookSummary?.brief
    || bookRec.reading_summary?.overview
    || (typeof bookRec.summary === 'string' ? bookRec.summary : bookRec.summary?.data)
    || null;
  if (!summaryText && bookRec.id) {
    try {
      const sdb = await getReadDb();
      const s = await sdb.collection('books').findOne(
        { id: bookRec.id },
        { projection: { _id: 0, 'index.bookSummary.brief': 1, 'reading_summary.overview': 1, 'summary.data': 1 } },
      ) as { index?: { bookSummary?: { brief?: string } }; reading_summary?: { overview?: string }; summary?: { data?: string } } | null;
      summaryText = s?.index?.bookSummary?.brief || s?.reading_summary?.overview || s?.summary?.data || null;
    } catch { /* keep null → factual template fallback */ }
  }
  // The claim's register for the meta description (#3459).
  //
  // ⚠️ `getCachedBookLookup` serves the Supabase `books_catalog` row in the
  // common case (it is ~50ms against Atlas's 1-5s), and that row carries
  // `is_first_translation` and `ft_disposition` but NOT
  // `first_translation.evidence_strength` or the screens. Classifying the thin
  // payload directly returns `candidate` for EVERY book — including the 627 that
  // earned the assertion — because "the field is absent" is indistinguishable
  // from "the evidence is weak". That is the invariant this area keeps breaking:
  // "we could not ask" must stay separate from "we asked and found nothing".
  //
  // So when the payload cannot answer, ASK — one projected lookup, and only for
  // the ~17% of visible books that carry the flag at all. A failure falls back
  // to `candidate`, which drops the "First" prefix rather than asserting it.
  let ftClaimForSeo = classifyFirstTranslationClaim(book as unknown as ScreenedBook).claim;
  const seoPayloadCanAnswer = (book as { first_translation?: unknown }).first_translation !== undefined;
  if (!seoPayloadCanAnswer && book.is_first_translation && bookRec.id) {
    try {
      const sdb = await getReadDb();
      const ev = await sdb.collection('books').findOne(
        { id: bookRec.id },
        {
          projection: {
            _id: 0, visible: 1, language: 1, pages_translated: 1,
            first_translation: 1, translation_verification: 1,
            source_language_screen: 1, translator_author_screen: 1,
          },
          maxTimeMS: 3000,
        },
      );
      if (ev) ftClaimForSeo = classifyFirstTranslationClaim(ev as unknown as ScreenedBook).claim;
    } catch { /* keep `candidate` — understate, never overstate */ }
  }

  const description = buildSeoDescription({
    originalTitle: book.title,
    englishTitle: book.display_title,
    authorLabel: bylineLabel,
    year: displayYear,
    language: book.language,
    summary: summaryText,
    firstTranslationClaim: ftClaimForSeo,
    pagesTranslated: book.pages_translated,
  });
  const bookUrl = `/book/${book.slug || book.id}`;

  // ---- Localized twin (`/es/book/…`) --------------------------------------
  // Same record, different indexable page. The gloss and the Spanish summary
  // live in the one language-keyed `localized` map; the Supabase catalog
  // fast-path does not carry it, so ask Atlas rather than silently emitting an
  // English title under a Spanish URL. On a miss the ORIGINAL title is shown
  // (localizedTitle's fallback), never the English gloss.
  let localizedMeta: { title?: string; summary?: string } | undefined;
  if (lang !== 'en') {
    let map = (book as unknown as { localized?: Record<string, { title?: string; summary?: string }> }).localized;
    if (!map && bookRec.id) {
      try {
        const ldb = await getReadDb();
        const doc = await ldb.collection('books').findOne(
          { id: bookRec.id },
          { projection: { _id: 0, localized: 1 }, maxTimeMS: 3000 },
        ) as { localized?: Record<string, { title?: string; summary?: string }> } | null;
        map = doc?.localized;
        if (map) (book as unknown as { localized?: unknown }).localized = map;
      } catch { /* fall back to the original title */ }
    }
    localizedMeta = map?.[lang];
  }
  const localizedTitleText = lang === 'en' ? null : localizedTitle(book, lang);

  // Get publication date for OG tags
  const currentEdition = (book.editions as TranslationEdition[] | undefined)?.find(e => e.status === 'published') || (book.editions as TranslationEdition[] | undefined)?.find(e => e.status === 'draft');
  const publishedDate = currentEdition?.published_at
    ? new Date(currentEdition.published_at).toISOString()
    : book.created_at
      ? new Date(book.created_at).toISOString()
      : undefined;
  const modifiedDate = book.updated_at
    ? new Date(book.updated_at).toISOString()
    : undefined;

  /**
   * Does the byline name someone who WROTE this book?
   *
   * A holding monastery and an issuing Bible society do not, and three
   * separate emitters below each make an authorship claim in a different
   * vocabulary — `citation_author` (Google Scholar), `og:article:author`, and
   * `DC.creator`. Fixing the schema.org JSON-LD alone left all three still
   * asserting that Thadrak Temple wrote the Tantra collection across ~470
   * books, which is the same defect in three more places (#3483).
   *
   * Where the body did not write the book we emit NOTHING in the authorship
   * slot rather than a hedged value: these fields have no way to express
   * "held by" or "issued by", and a wrong claim is worse than a missing one.
   * The name is still on the page, in the title, and in schema.org as an
   * `Organization`, so nothing becomes less findable.
   */
  const bylineIsAuthor = bylineClaimsAuthorship(book.author);

  // Google Scholar meta tags for academic discoverability
  // https://scholar.google.com/intl/en/scholar/inclusion.html#indexing
  //
  // citation_author covers both authors and editors for compilations — Google
  // Scholar doesn't have a separate citation_editor tag, but the `(ed.)`
  // suffix is the standard convention and is preserved through search results.
  // It has no tag for a holder or an issuer either, hence the omission above.
  const scholarMeta: Record<string, string | string[]> = {
    'citation_title': book.title,
    ...(bylineIsAuthor && { 'citation_author': bylineLabel }),
    'citation_fulltext_html_url': `https://sourcelibrary.org${bookUrl}`,
  };
  // Only a bare year may be asserted here. A century or range is real knowledge
  // but not a publication date, and this field cannot express the hedge —
  // emitting nothing beats fabricating a precision the source never had.
  const citeYear = citationYear(book.published);
  if (citeYear) scholarMeta['citation_publication_date'] = citeYear;
  if (book.language) scholarMeta['citation_language'] = book.language;
  if (book.publisher) scholarMeta['citation_publisher'] = book.publisher;
  if (book.doi) scholarMeta['citation_doi'] = book.doi;

  // Don't index books with no meaningful content for search engines. The rule
  // (and why an unknown OCR count stays indexable) lives in book-indexable.ts,
  // shared with the book sitemap so the two cannot drift.
  const shouldIndex = bookIsIndexable(book);

  // On the localized twin the page IS a different document: its own canonical,
  // hreflang pair, title and description. The Google Scholar `citation_*` block
  // and the DTS ld+json stay on the English page only — that is the citable
  // edition, and emitting them twice would mint a second scholarly record for
  // one book.
  const isTwin = lang !== 'en';
  const twinUrl = `/${lang}${bookUrl}`;
  // A twin with no edition in its language (#7496): Spanish chrome over English text.
  // Not the Spanish edition, so it neither claims to be (canonical → English, no
  // hreflang pair) nor asks to be indexed beside the English page.
  const twinWithoutEdition = isTwin && hasLocalizedEdition(book as unknown as Record<string, unknown>, lang) === false;
  const localizedDescription = localizedMeta?.summary?.slice(0, 200) || description;

  return {
    title: isTwin && localizedTitleText ? `${localizedTitleText} | Source Library` : seoTitle,
    description: isTwin ? localizedDescription : description,
    ...((!shouldIndex || twinWithoutEdition) && { robots: { index: false, follow: true } }),
    alternates: twinWithoutEdition
      ? { canonical: bookUrl }
      : isTwin
      ? { canonical: twinUrl, languages: { en: bookUrl, [lang]: twinUrl, 'x-default': bookUrl } }
      : {
        canonical: bookUrl,
        languages: { en: bookUrl, 'x-default': bookUrl },
        types: {
          'application/ld+json': `https://sourcelibrary.org/api/dts/collection?id=${book.id}`,
        },
      },
    ...(isTwin ? {} : { other: scholarMeta }),
    openGraph: {
      title: isTwin && localizedTitleText ? localizedTitleText : ogTitle,
      description: isTwin ? localizedDescription : description,
      type: 'article',
      siteName: 'Source Library',
      locale: isTwin ? OG_LOCALE[lang] : 'en_US',
      url: isTwin ? twinUrl : bookUrl,
      // OG image generated by opengraph-image.tsx (branded 1200x630 card)
      ...(publishedDate && { publishedTime: publishedDate }),
      ...(modifiedDate && { modifiedTime: modifiedDate }),
      // og `authors` becomes <meta property="article:author"> — an authorship
      // claim, so it is omitted for a holder or an issuer. See bylineIsAuthor.
      ...(bylineIsAuthor && { authors: [bylineLabel] }),
    },
    twitter: {
      card: 'summary_large_image',
      title: isTwin && localizedTitleText ? localizedTitleText : ogTitle,
      description: isTwin ? localizedDescription : description,
      // Twitter image generated by opengraph-image.tsx
    },
  };
}

/**
 * The illustrations of one book, as this page shows them: curated at quality
 * >= 0.7 rather than the gallery's 0.5 default. Defined once so the count, the
 * preview row and the "view all" link cannot drift apart — they did, and the
 * page offered "View all 141 illustrations" into a page of 192.
 */
const bookGalleryScope = (bookId: string): GalleryScope => ({ bookId, minQuality: 0.7 });

interface GalleryImagePreview { id: string; extracted_url?: string; thumbnail_url?: string; image_url?: string; description?: string; type?: string; page_number?: number; gallery_quality?: number; dhash?: string; book_id?: string }
interface BookCollectionPreview { slug: string; name: string; subtitle?: string; color?: string; book_count?: number; featured_images?: Array<{ extracted_url?: string; thumbnail_url?: string; image_url?: string }> }

interface AuthorEntityPreview {
  name?: string;
  canonical_name?: string;
  aliases?: string[];
  viaf_id?: string;
  wikidata_id?: string;
  lcnaf_id?: string;
  gnd_id?: string;
  wikipedia_url?: string;
  wikidata_birth_date?: string;
  wikidata_death_date?: string;
}

async function getBook(id: string, tenantId?: string, tenantSlug?: string): Promise<{ book: Book; pages: Page[]; totalBooks: number; galleryImages: GalleryImagePreview[]; galleryImageCount: number; bookCollections: BookCollectionPreview[]; matchedBySlug: boolean; authorEntity: AuthorEntityPreview | null; translationCard: TranslationCard | null; freshSearch: FreshSearch | null; pageIdByNumber: Record<number, string> } | null> {
  // Reuse the cached book lookup (shared with generateMetadata — saves a full DB round trip)
  // When Supabase serves the lookup (<50ms), we get the bookId instantly and can start
  // ALL Atlas queries in parallel — including a full book refetch for fields not in the catalog.
  const [result, db] = await Promise.all([
    getCachedBookLookup(id),
    getReadDb(),
  ]);

  if (!result) return null;
  let effectiveResult = result;
  if (tenantId) {
    const scoped = await findBookByIdOrSlug(db, id, {
      reading_sections: 0,
      pipeline: 0,
      pipeline_auto: 0,
      split_check: 0,
      'index.sectionSummaries': 0,
      'index.people': 0,
      'index.places': 0,
      'index.concepts': 0,
      'index.keyTerms': 0,
    }, tenantId);
    if (scoped) {
      effectiveResult = {
        book: scoped.book as Record<string, unknown>,
        matchedBySlug: scoped.matchedBySlug,
        fromCatalog: false,
      };
    } else {
      // Not assigned to this tenant — but the tenant's own catalogue may link
      // it as an external-scan edition of a work they hold (sl_external_book_id
      // on bph_works / library_catalog_records). The catalogue row is the
      // authorization; without it this stays a hard miss (tenant lockdown).
      const unscopedId = (result.book.id || result.book._id?.toString()) as string;
      const referenced = tenantSlug
        ? await tenantCatalogReferencesBook(tenantSlug, unscopedId)
        : false;
      if (!referenced) return null;
      // Fall through with the unscoped lookup result; the hidden-book gate
      // downstream still applies to it unchanged.
    }
  }

  const { book: quickBook, matchedBySlug, fromCatalog } = effectiveResult;

  // Use the book's id field, or fall back to _id string
  const bookId = (quickBook.id || quickBook._id?.toString()) as string;

  // When the lookup came from Supabase catalog, we need to fetch the full book from Atlas
  // for fields not in the catalog (editions, translation_verification, index, etc.).
  // This runs in parallel with pages/gallery/collections — no sequential bottleneck.
  const fullBookPromise = fromCatalog
    ? findBookByIdOrSlug(db, bookId, {
      reading_sections: 0,
      pipeline: 0,
      pipeline_auto: 0,
      split_check: 0,
      'index.sectionSummaries': 0,
      'index.people': 0,
      'index.places': 0,
      'index.concepts': 0,
      'index.keyTerms': 0,
    }, tenantId).catch(() => null)
    : Promise.resolve(null); // Already have full book from Atlas

  // The work's Translation Card, if one exists (#3881). Best-effort: a miss
  // or an error renders the legacy panel, never an error state.
  const cardPromise = loadCard(db, (quickBook as { work_id?: string }).work_id).catch(() => null);

  // Use page_number >= 0 to skip archived-spread pages (negative numbers).
  // This uses the {book_id, page_number} compound index efficiently.
  // Digitizer-inserts are still filtered in JS (rare, no index benefit).
  const loadPreviewPages = (pagesDb: typeof db) =>
    pagesDb.collection('pages')
      .find(readerPageListFilter(bookId), {
        projection: {
          _id: 0,
          id: 1,
          page_number: 1,
          photo: 1,
          photo_original: 1,
          archived_photo: 1,
          cropped_photo: 1,
          // getPageImageUrl's pre-sized variants. Without display_photo every 'display' URL
          // here (hero background, up to 40 pages) went through /api/image as the master,
          // which refuses a page over 100 MP (Codex Sinaiticus facsimile, 413; #5448).
          display_photo: 1,
          enhanced_photo: 1,
          thumbnail: 1,
          thumbnail_blob: 1,
          image_display: 1,
          image_thumb: 1,
          crop: 1,
          'ocr.updated_at': 1,
          'translation.updated_at': 1,
          'summary.updated_at': 1,
          display_brightness: 1,
          page_type: 1,
          split_from_spread: 1,
          // First 1200 chars of the OCR — the metadata envelope plus the model's
          // page description. Enough to recognise digitiser boilerplate and
          // library/owner stamps that `page_type` misses (see
          // `isJunkRepresentativePage`), without pulling whole pages of text.
          // 1200 is the cover scorer's window (`scorePageForCover`) — keep in
          // step with ensure-cover's projection.
          ocr_head: { $substrCP: [{ $ifNull: ['$ocr.data', ''] }, 0, 1200] },
        },
        maxTimeMS: 5000,
      })
      .sort({ page_number: 1 })
      .limit(110) // slight over-fetch to account for digitizer-inserts filtered below
      .toArray()
      .then(docs => docs.filter(isReaderListedPage).slice(0, 100));

  // All queries have maxTimeMS to fail fast during DB degradation
  const [fullBookResult, pagesFirstRead, totalBooks, galleryImagesRaw, galleryImageCount, bookCollectionsRaw, translationCard, freshSearchDoc] = await Promise.all([
    fullBookPromise,
    loadPreviewPages(db),
    db.collection('books').estimatedDocumentCount().catch(() => 1200),
    // Top 8 gallery images for preview row. Both this and the count below use
    // BOOK_GALLERY_SCOPE, which also builds the "view all" href — so the number
    // shown and the page it opens are the same set by construction.
    db.collection('gallery_images')
      .find(
        galleryFilter(bookGalleryScope(bookId)),
        { projection: { _id: 0, id: 1, extracted_url: 1, thumbnail_url: 1, image_url: 1, description: 1, type: 1, page_number: 1, gallery_quality: 1, dhash: 1, book_id: 1 }, maxTimeMS: 5000 },
      )
      .sort({ gallery_quality: -1 })
      .limit(30) // over-fetch to allow dhash dedup to filter duplicates
      .toArray()
      .catch(() => []),
    // Counted with the same scope the preview and the link use.
    db.collection('gallery_images')
      .countDocuments(galleryFilter(bookGalleryScope(bookId)), { maxTimeMS: 5000 })
      .catch(() => 0),
    // Collections this book belongs to
    (quickBook.collections as string[] | undefined)?.length
      ? db.collection('collections')
        .find(
          { slug: { $in: quickBook.collections as string[] }, visible: true },
          { projection: { _id: 0, slug: 1, name: 1, subtitle: 1, color: 1, book_count: 1, featured_images: 1 }, maxTimeMS: 5000 },
        )
        .sort({ order: 1 })
        .toArray()
        .catch(() => [])
      : Promise.resolve([]),
    cardPromise,
    // The newest fresh prior-translation search (#7598); its notice outranks the card.
    db.collection('first_translation_attempts')
      .findOne(
        { book_id: bookId, method: FRESH_SEARCH_METHOD },
        { sort: { date: -1 }, projection: { _id: 0, date: 1, result: 1, queries: 1 }, maxTimeMS: 3000 },
      )
      .catch(() => null),
  ]);

  // Use the full Atlas book when available (has editions, translation_verification, etc.)
  // Fall back to the catalog book (Supabase) if Atlas fetch failed
  const book = fullBookResult?.book ?? quickBook;

  // A manifest-only book (#7343 lazy pages) has its count and no (or only some)
  // page docs: create them now, through the one materializer, and re-read from
  // the primary. Only a book that is lazy — or, when the doc came from the
  // catalog without `pages_state`, may be — pays anything. A lazy book whose
  // pages cannot be created THROWS (LazyPagesNotReadyError, rethrown by
  // BookInfo) so ISR never caches an empty or partial book.
  const pagesRaw = await resolveReaderPages({
    bookId,
    book: book as { pages_count?: unknown; pages_state?: unknown },
    bookDocIsComplete: Boolean(fullBookResult?.book) || !fromCatalog,
    firstRead: pagesFirstRead,
    reread: loadPreviewPages,
  });

  // Author authority record (variants / VIAF / Wikidata) — only when the
  // book has been linked to an entity. Loaded in parallel with the index
  // doc; failures are non-fatal (the AuthorAuthority component just doesn't
  // render). See scripts/enrichment/viaf-author-linking.mjs for how the
  // link gets set.
  const authorEntityIdRaw = (book as { author_entity_id?: string }).author_entity_id;
  const authorEntityId = typeof authorEntityIdRaw === 'string' && ObjectId.isValid(authorEntityIdRaw)
    ? authorEntityIdRaw
    : null;

  const [bookIndexDoc, authorEntity] = await Promise.all([
    getBookIndexFields(db, bookId, BOOK_PAGE_INDEX_FIELDS),
    authorEntityId
      ? db.collection('entities').findOne(
        { _id: new ObjectId(authorEntityId) },
        {
          projection: {
            _id: 0,
            name: 1, canonical_name: 1, aliases: 1,
            viaf_id: 1, wikidata_id: 1, lcnaf_id: 1, gnd_id: 1,
            wikipedia_url: 1,
            wikidata_birth_date: 1, wikidata_death_date: 1,
          },
          maxTimeMS: 3000,
        }
      ).catch(() => null)
      : Promise.resolve(null),
  ]);

  // Merge index data back onto book for rendering (if found in dedicated collection)
  if (bookIndexDoc) {
    (book as any).index = { ...(book as any).index, ...bookIndexDoc };
  }

  // Serialize MongoDB objects to plain JavaScript objects
  const serializedBook = JSON.parse(JSON.stringify(book));
  const serializedPages = JSON.parse(JSON.stringify(pagesRaw)) as Page[];

  // Infer crop data for uncropped pages in spread books.
  // The crop pipeline skips covers/blanks, leaving them as full spreads.
  // Detect the book's parity convention from existing crops, then fill gaps.
  // Guards: need 6+ cropped pages AND a decisive parity majority (>75%)
  // to avoid misfiring on books with sparse or inconsistent crop data.
  const pagesWithCrop = serializedPages.filter(p => p.crop?.xStart !== undefined);
  if (pagesWithCrop.length >= 6) {
    let oddLeft = 0, oddRight = 0;
    for (const p of pagesWithCrop) {
      if (p.page_number % 2 === 1) {
        (p.crop!.xStart as number) > 400 ? oddRight++ : oddLeft++;
      }
    }
    const oddVotes = oddLeft + oddRight;
    const majorityPct = oddVotes > 0 ? Math.max(oddLeft, oddRight) / oddVotes : 0;

    if (oddVotes >= 3 && majorityPct >= 0.75) {
      const oddIsLeft = oddLeft > oddRight;
      for (const p of serializedPages) {
        if (p.crop || p.split_from_spread) continue;
        const isOdd = p.page_number % 2 === 1;
        const useLeft = oddIsLeft ? isOdd : !isOdd;
        (p as any).crop = useLeft
          ? { xStart: 0, xEnd: 510 }
          : { xStart: 490, xEnd: 1000 };
      }
    }
  }

  const galleryImagesParsed = JSON.parse(JSON.stringify(galleryImagesRaw)) as (GalleryImagePreview & { gallery_quality: number; book_id: string })[];
  const galleryImages = deduplicateByDHash(galleryImagesParsed).slice(0, 8) as GalleryImagePreview[];
  const bookCollections = JSON.parse(JSON.stringify(bookCollectionsRaw)) as BookCollectionPreview[];

  const serializedEntity = authorEntity ? JSON.parse(JSON.stringify(authorEntity)) : null;

  // One batched lookup: printed page number -> page id for every number the
  // server HTML links to (chapters + index entries), so those links can point at
  // the canonical /page/<id> instead of the robots-blocked /page-number/ redirect.
  const pageIdByNumber = await resolvePageIdsByNumber(db, bookId, [
    ...((serializedBook.chapters ?? []) as { pageNumber?: number }[]).map(c => c.pageNumber as number),
    ...(((serializedBook.index?.entries ?? []) as { pages?: number[] }[]).flatMap(e => (e.pages ?? []).length >= 2 ? (e.pages as number[]).slice(0, 8) : [])),
  ]);

  return { book: serializedBook as Book, pages: serializedPages as Page[], pageIdByNumber, totalBooks, galleryImages, galleryImageCount, bookCollections, matchedBySlug, authorEntity: serializedEntity, translationCard: translationCard ? JSON.parse(JSON.stringify(translationCard)) : null, freshSearch: freshSearchDoc ? (JSON.parse(JSON.stringify(freshSearchDoc)) as FreshSearch) : null };
}

// Skeleton for book info while loading
function BookInfoSkeleton() {
  return (
    <div className="bg-gradient-to-b from-stone-800 to-stone-900 text-white">
      <div className="max-w-[1500px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <div className="flex flex-col sm:flex-row gap-6 sm:gap-8">
          <div className="flex-shrink-0 flex justify-center sm:justify-start">
            <div className="w-32 sm:w-48 aspect-[3/4] rounded-lg overflow-hidden bg-stone-700">
              <div className="w-full h-full bg-gradient-to-r from-stone-700 via-stone-600 to-stone-700 bg-[length:200%_100%] animate-shimmer" />
            </div>
          </div>
          <div className="flex-1 text-center sm:text-left">
            <div className="h-8 w-64 bg-stone-700 rounded mb-2" />
            <div className="h-6 w-40 bg-stone-700 rounded" />
          </div>
        </div>
      </div>
    </div>
  );
}

// Skeleton for pages grid
function PagesGridSkeleton() {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10 gap-3 sm:gap-4">
      {Array.from({ length: 20 }).map((_, i) => (
        <div key={i}>
          <div className="aspect-[3/4] bg-white border border-stone-200 rounded-lg overflow-hidden">
            <div className="w-full h-full bg-gradient-to-r from-stone-200 via-stone-100 to-stone-200 bg-[length:200%_100%] animate-shimmer" />
          </div>
          <div className="h-3 w-6 bg-stone-100 rounded mx-auto mt-1" />
        </div>
      ))}
    </div>
  );
}

// Book info component (streams in via Suspense)
async function BookInfo({ id, tenantId, tenantSlug, embedPolicy, isEmbedded = false, embedPathPrefix = '', partnerV2 = false, previewProposed = false, allowHidden = false, lang = 'en' }: { id: string; tenantId?: string; tenantSlug: string; embedPolicy: EmbedUiPolicy; isEmbedded?: boolean; embedPathPrefix?: string; partnerV2?: boolean; previewProposed?: boolean; allowHidden?: boolean; lang?: Locale }) {
  // Chrome words for this URL's language, and the link prefix that keeps a
  // reader on it. `lp` is registry-guarded (src/lib/i18n.ts): a path with no
  // Spanish twin comes back unprefixed rather than pointing at a 404.
  const t = BOOK_STRINGS[lang];
  const lp = (href: string) => localePath(href, lang);
  // No edition in this URL's language (#7496): the reader would only 307 to the
  // English page, so the Read buttons link there directly and say so.
  const readLinks = (b: unknown) => {
    // `book` here is getBook's FULL record (an exclusion projection), so an absent
    // counter is a zero, not an unknown: books never translated into Spanish have
    // no `pages_translated_es` field at all, and the helper reads absence as null.
    const rec = { pages_translated_es: 0, ...(b as Record<string, unknown>) };
    const englishOnly = lang !== 'en' && hasLocalizedEdition(rec, lang) === false;
    return {
      readLabel: englishOnly ? t.readThisBookInEnglish : t.readThisBook,
      lpRead: (href: string) => (englishOnly ? `${href}?lang=${lang}` : lp(href)),
    };
  };
  let data;
  try {
    data = await getBook(id, tenantId, tenantSlug);
  } catch (err) {
    // Never render (and cache for 24 h) a fallback for a book whose pages are being created.
    if (err instanceof LazyPagesNotReadyError) throw err;
    console.error('[Book page] getBook failed:', err instanceof Error ? err.message : err);
    // Return a friendly message instead of crashing the Suspense boundary
    return (
      <div className="flex items-center justify-center py-20">
        <div className="text-center max-w-md px-6">
          <h2 className="text-2xl font-serif text-primary mb-3">{t.temporarilyUnavailable}</h2>
          <p className="text-secondary mb-6">{t.temporarilyUnavailableBody}</p>
          <Link href={lp(`/${tenantSlug || ''}`)} className="text-accent-rust hover:underline">{t.returnToLibrary}</Link>
        </div>
      </div>
    );
  }

  if (!data) {
    notFound();
  }

  const { book, pages, pageIdByNumber, totalBooks, galleryImages, galleryImageCount, bookCollections, authorEntity, translationCard, freshSearch } = data;
  // A first-modern card (#7797) is the reviewed answer over an old translation
  // the fresh search credited as a modern one; it outranks that notice.
  const searchNotice = cardOutranksSearchNotice(translationCard, book as { pages_translated?: number | null })
    ? null
    : translationSearchNoticeKind(book, freshSearch);
  // `ocr_head` (1,200 characters of each page's OCR) is for the cover and
  // representative-page choice made on the server below; no client component
  // reads it. Strip it before the page list is serialised to the browser, so
  // the payload doesn't carry 100 pages of text, including text flagged
  // `ocr.unreadable` (#4523) because we know it is wrong.
  const clientPages = (pages as Array<Page & { ocr_head?: unknown }>).map(({ ocr_head: _ocrHead, ...rest }) => rest as Page);

  // What we can honestly SAY about this book's first-translation status (#3459).
  // The flag decides whether a claim appears at all; this decides its register —
  // `confirmed` asserts, anything weaker reports the search we ran instead.
  // Computed once so the publication timeline, the stat line and the evidence
  // panel cannot drift apart.
  const ftClaim = classifyFirstTranslationClaim(book as unknown as ScreenedBook).claim;
  const ftClause = firstTranslationClause(ftClaim);

  // Hidden books (visible:false) are not public — defense in depth alongside
  // the early gate in BookDetailPage. allowHidden is set only by the dynamic,
  // editor-gated /book/[id]/preview route.
  if (isHiddenBook(book as any) && !allowHidden) {
    notFound();
  }

  // Enforce tenant isolation: book must belong to the tenant in the URL.
  // Books are stored with EITHER `tenantId` (UUID) or `tenant_id` (slug) — sometimes both.
  // Match against whichever form is present so legacy artwork docs (slug-only) don't 404.
  // After the Phase 3 globalization, /book/[id] is reachable without a tenant
  // context (sourcelibrary.org/book/X). Only enforce isolation when this
  // request actually carries a tenant (subdomain or path-resolved); otherwise
  // every book stays visible globally — that's the whole point of the
  // tenant-as-filter overlay model.
  const bookTenantUuid = (book as any).tenantId as string | undefined;
  const bookTenantSlug = (book as any).tenant_id as string | undefined;
  const hasTenantField = !!(bookTenantUuid || bookTenantSlug);
  const hasTenantContext = !!(tenantId || tenantSlug);
  const matchesTenant =
    (bookTenantUuid && tenantId && bookTenantUuid === tenantId) ||
    (bookTenantSlug && tenantSlug && bookTenantSlug === tenantSlug);
  if (hasTenantContext && hasTenantField && !matchesTenant) {
    notFound();
  }

  // Text-only works (e.g. romanized Javanese from Wikisource): no page scans,
  // so render a dedicated text layout instead of the image+OCR reader. Must come
  // before isVisualArt (a 'text' resource_type would otherwise route to artwork).
  if ((book as { content_type?: string }).content_type === 'text') {
    const textDb = await getReadDb();
    const textPages = await textDb.collection('pages')
      .find(readerPageListFilter(book.id), {
        projection: { _id: 0, page_number: 1, part_title: 1, 'transliteration.data': 1, 'translation.data': 1, 'ocr.data': 1 },
        maxTimeMS: 5000,
      })
      .sort({ page_number: 1 }).limit(1000).toArray();
    // Text-only works serve their whole translation in one server render, so
    // each page carries the reader-path provenance mark (deterministic,
    // ISR-safe; runs once per revalidation, not per request).
    await primeHuntPayloads(); // #8150: riddle colophons, chosen by book
    const markedTextPages = (JSON.parse(JSON.stringify(textPages)) as Record<string, unknown>[])
      // English edition, English leaf: the transcription is the text (#7100).
      .map((p) => markPageForReader(serveEnglishOriginalPage(p, book, { modernized: false }) as Record<string, unknown>, book.id));
    return <TextReader book={book as any} pages={markedTextPages as any} collections={bookCollections} />;
  }

  // Empty shell books (0 pages from failed imports) should 404
  // But visual art (paintings, prints, etc.) legitimately has no page documents
  const isVisualArt = book.resource_type && book.resource_type !== 'printed_book' && book.resource_type !== 'manuscript';
  if (!isVisualArt && (!book.pages_count || book.pages_count === 0)) {
    notFound();
  }

  // Visual art gets a dedicated layout — no OCR, no pages grid, no translation stats
  if (isVisualArt) {
    // Find related books by this artist (when source_book isn't already set)
    let relatedBooksByAuthor: Array<{ id: string; slug: string; title: string; thumbnail?: string; thumbnail_blob?: string }> = [];
    const hasSourceBook = !!(book as any).source_book;
    const authorName = book.author?.trim();
    const isKnownAuthor = authorName && !/^unknown/i.test(authorName) && !/^unidentified/i.test(authorName) && !/^anonymous/i.test(authorName);
    if (!hasSourceBook && isKnownAuthor) {
      const artDb = await getReadDb();
      relatedBooksByAuthor = await artDb.collection('books')
        .find(
          { author: authorName, content_type: { $ne: 'artwork' }, pages_count: { $gt: 0 } },
          { projection: { id: 1, slug: 1, title: 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1 }, maxTimeMS: 3000 },
        )
        .limit(6)
        .toArray()
        .then(docs => JSON.parse(JSON.stringify(docs)))
        .catch(() => []);
    }

    return (
      <ArtworkInfo
        book={book}
        collections={bookCollections}
        relatedBooks={relatedBooksByAuthor}
        isEmbedded={!embedPolicy.showAuthorCrossReference}
      />
    );
  }

  // Content gating handled client-side by useBetaGate hook in BookPagesSection
  // Featured books bypass the gate; others show email modal on page click

  // Note: ObjectId→slug redirect is handled by proxy.ts → /api/redirect/book-slug

  // Use book-level cached counts (not page array, which is truncated to first 100 pages)
  const ocrCount = book.pages_ocr ?? pages.filter(p => p.ocr).length;
  const translatedCount = book.pages_translated ?? pages.filter(p => p.translation).length;
  const humanReads = Number((book as unknown as { human_read_count?: number }).human_read_count) || 0;
  const totalPages = book.pages_count || pages.length;
  /**
   * Does this book have page IMAGES at all, or only text?
   *
   * 373 ETCSL works are transcription editions: Oxford keyed the Sumerian and
   * translated it from published editions, so there is no page image because
   * there was never a page. The page announced "1 scans" anyway, tooltipped
   * "Scanned images, including covers and blanks", over "Every page scanned
   * from the original, digitized by University of Oxford (ETCSL)" — three
   * claims, none of them true, on a library whose whole proposition is that
   * you can go and check the source. Measured 2026-08-23: 5,421 pages across
   * the 336 CDLI compositions alone, zero of them with any image.
   *
   * Derived from the pages already fetched rather than from a counter, because
   * no counter distinguishes "not archived yet" from "there is nothing to
   * archive" — pages_archived is 0 for both. `pages` is capped at the first
   * 100, which is the right sample: a book whose first hundred pages carry no
   * image has no scans.
   */
  const hasScans = pages.some(p => {
    const q = p as unknown as Record<string, unknown>;
    return !!(q.photo || q.photo_original || q.archived_photo || q.cropped_photo
      || q.image_display || q.image_thumb || q.thumbnail || q.thumbnail_blob);
  });
  const pagesBlank = (book as unknown as { pages_blank?: number }).pages_blank ?? 0;
  const ocrPct = totalPages > 0 ? Math.min(100, Math.round((ocrCount / totalPages) * 100)) : 0;
  // One denominator for "how translated" (#4505/#5287): translatable pages of the
  // WHOLE book, never OCR'd pages — dividing by `pages_ocr − pages_blank` let a
  // 25-page preview read as 100% translated (#5063).
  const translatedPct = translationCompleteness({
    pages_count: totalPages,
    pages_translated: translatedCount,
    pages_translatable: (book as unknown as { pages_translatable?: number | null }).pages_translatable,
    pages_blank: pagesBlank,
  }).percent;
  // The stamped rung (`books.translation_state`) decides the verdict; null =
  // unstamped, and the counters above stand in for it.
  const translationState = (book as unknown as TranslationStateSource).translation_state;
  const verdict = translationVerdict({ translation_state: translationState });
  const translationRung = storedRung({ translation_state: translationState });
  // English editions: no English translation is served (an English leaf's
  // stored "translation" is withheld at every door, #7100), and a first English
  // translation can't be true (#3524). Main site only; embed/tenant views are
  // unchanged until BPH approves.
  const englishOriginalHere = !isEmbedded && !tenantSlug && !!translationState?.english_original;
  const imageCount = galleryImageCount || galleryImages.length;
  const currentEdition = (book.editions as TranslationEdition[] | undefined)?.find(e => e.status === 'published') || (book.editions as TranslationEdition[] | undefined)?.find(e => e.status === 'draft');

  // Progression: OCR → Translation → Summary → Ask AI / Publish
  const hasOcr = ocrCount > 0;
  // Translation is a primary view at rung `readable`/`complete` (#5287).
  // Unstamped fallback: the pre-ladder >50% bar.
  const hasTranslations = verdict !== null
    ? verdict === 'complete' || verdict === 'translated'
    : translatedCount > totalPages / 2;
  // Image-download access: the same rule as classifyImageAccess in lib/purchases.ts
  // (`imageAccessFor`, which reads `year`, never `year_published` — #4131).
  //  - 'open': PD / CC-BY / BPH / pre-1930 → flows through the normal member/pay gate
  //  - 'nc-free': the library restricts reuse → free for any signed-in user, never charged
  //  - 'blocked': modern + unknown license + non-BPH → withheld entirely
  // DC.date is a bibliographic claim, so it must not carry a year the record's
  // own provenance marks as an import placeholder (#3307). The image-access
  // rule below keeps the raw `year`: it is a rights heuristic, not a claim.
  const dcYear = assertableYear(book as unknown as Parameters<typeof assertableYear>[0]);
  const imageAccess = imageAccessFor(book as unknown as Parameters<typeof imageAccessFor>[0]);
  const imageRestricted = imageAccess === 'blocked';
  const candidate = (book as unknown as { summary_candidate?: { brief?: string; abstract?: string; detailed?: string } }).summary_candidate;
  const bookSummaryObj = previewProposed && candidate?.brief
    ? { brief: candidate.brief, abstract: candidate.abstract, detailed: candidate.detailed }
    : (book as unknown as { index?: { bookSummary?: { brief?: string; detailed?: string; abstract?: string } } }).index?.bookSummary;
  const indexBrief = bookSummaryObj?.brief;
  const readingSummary = previewProposed && candidate?.abstract
    ? candidate.abstract
    : (book as unknown as { reading_summary?: { overview?: string } }).reading_summary?.overview;
  const rawSummaryText = indexBrief || readingSummary || (typeof book.summary === 'string' ? book.summary : book.summary?.data);
  // The generated summary usually opens by restating the book's title
  // ("<Title> is a scholarly commentary by …"). Drop that leading restatement
  // so the About text starts with the actual description. Only triggers when
  // the text genuinely starts with the book's title, and never over-strips.
  const summaryText = (() => {
    const text = rawSummaryText;
    if (!text) return text;
    const titles = [book.title, book.display_title].filter((t): t is string => !!t && t.length >= 8);
    const startsWithTitle = titles.some(t => text.toLowerCase().startsWith(t.toLowerCase().slice(0, Math.min(t.length, 40))));
    if (!startsWithTitle) return text;
    // Look for the verb outside brackets and quotes: a translated title in the
    // gloss ("(Method by which all detected lichens are described)") has verbs
    // of its own, and cutting at those left "Described) is a ..." as the text.
    // Masking keeps every index the same, so the cut lands in `text`.
    const head = text.slice(0, 320).replace(/\([^)]*\)|"[^"]*"|\u201c[^\u201d]*\u201d/g, (g) => ' '.repeat(g.length));
    const m = head.match(/\b(?:is|was|are|were|remains|represents|provides|serves|contains|documents|comprises|constitutes)\b\s+/i);
    if (!m || m.index === undefined) return text;
    const rest = text.slice(m.index + m[0].length).replace(/^["'“(\s]+/, '');
    if (rest.length < 24) return text;
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  })();
  const hasSummary = !!summaryText;
  const showProposedBanner = previewProposed && !!candidate?.brief;
  const isComplete = ocrCount >= totalPages && translatedCount >= totalPages && hasSummary;
  // Prose links go only to published-tier entity pages (#4321) — linking every
  // index term is how one-book vocabulary like "Axis" earned sitewide links.
  // On lookup failure, degrade to unlinked prose rather than linking unvetted.
  // Started here, awaited with the other independent lookups below (render-profile, #7057).
  const summaryEntitiesP = (async () => {
    const all = buildEntityList((book as unknown as { index?: { people?: Array<{ term: string }>; places?: Array<{ term: string }>; concepts?: Array<{ term: string }> } }).index);
    if (all.length === 0) return all;
    try {
      const entityDb = await getReadDb();
      const published = await filterPublishedEntityTerms(entityDb, all.map(e => e.term));
      return all.filter(e => published.has(e.term));
    } catch {
      return [];
    }
  })();

  // ============================================================================
  // Book page v2 layout. Partner embeds (/embed/<tenant>/…, and the tenant
  // subdomains the proxy rewrites onto them) get it too since 2026-10-29:
  // BPH/EFM asked, via Derek, for the same book page as sourcelibrary.org. The
  // embedPolicy switches still hide every cross-library rail, and `lpv` below
  // keeps every link this layout builds inside /embed/<tenant>. Self-serve
  // reading rooms (no tenant, so no partnerV2) keep the layout below.
  // ============================================================================
  const shownPublished = displayPublished(book.published) ?? undefined;

  if (!isEmbedded || partnerV2) {
    // The v2 link builder: the locale prefix, then the embed namespace when
    // embedded. Every in-book link below goes through it; a target with no
    // embed route (gallery, checks, author, admin) is not linked when embedded.
    const lpv = (href: string) => {
      const localized = lp(href);
      // Root-relative only: an editor-set About link (about_visual.href) may be absolute.
      return localized.startsWith('/') ? embedPathPrefix + localized : localized;
    };
    // What a stored quality check found in this book (#6199). One indexed read; never throws.
    // Promise only; awaited together with the related-books / shelf / entity lookups below (#7057).
    const bookWarningP = getReadDb().then(wdb => getQualityWarnings(wdb, [book.id]));
    // Passages of the book's own words (#103, #96): candidate pages from the free sample. English
    // page of the main site only; an English edition quotes its own transcription. Two indexed page
    // reads, awaited with the lookups below. A failed read shows no passage and is retried at the next
    // revalidation (this page has a numeric `revalidate`), the same contract as the warning above.
    const showOpeningPassage = lang === 'en' && !isEmbedded && !tenantSlug && !previewProposed;
    const openingPassageBook = book as unknown as OpeningPassageBook;
    const passageChapterPages = ((book.chapters as { pageNumber?: number }[] | undefined) ?? [])
      .map(c => c?.pageNumber)
      .filter((n): n is number => typeof n === 'number');
    const passageChapters = ((book.chapters as PassageChapter[] | undefined) ?? []);
    // Pages readers look for or that are quoted come first (#1187): one indexed read of
    // book_highlights, then their pages are loaded with the others. A failed read of the evidence
    // shows the positional passages alone. The same read gives a model's picks (#1196), which come
    // after the evidenced passages and before position, and are never labelled as evidence.
    const highlightDocsP = showOpeningPassage
      ? getReadDb()
        .then(hdb => loadBookHighlights(hdb, book.id))
        .catch((err) => { console.error(`[opening-passage] could not read highlights for ${book.id}:`, (err as Error).message); return []; })
      : Promise.resolve([]);
    const highlightsP = highlightDocsP.then(rankHighlights);
    const picksP = highlightDocsP.then(rankModelPicks);
    const openingCandidatesP: Promise<Page[]> = showOpeningPassage
      ? Promise.all([getReadDb(), highlightsP, picksP])
        .then(([pdb, highlights, picks]) => loadOpeningPassageCandidates(pdb, openingPassageBook, passageChapterPages, {
          startChapterPage: authorTextChapterPage(openingPassageBook, passageChapters),
          highlightPages: highlights.map(h => h.pageNumber),
          pickPages: picks.map(k => k.pageNumber),
        }))
        .catch((err) => { console.error(`[opening-passage] could not read pages for ${book.id}:`, (err as Error).message); return []; })
      : Promise.resolve([]);
    // The "Banned by the Index" chip renders inside the content that waits for the batch below, so
    // its catalogue request used to start only after it (60-100 ms, #929). Start it now; the chip
    // picks up the same request (getIndexCatalogStatusOnce is once per request per book).
    if (embedPolicy.showIndexCatalogStatus) {
      void getIndexCatalogStatusOnce(
        [(book as unknown as { _id?: string })._id, book.id],
        (book as unknown as { author_entity_id?: string }).author_entity_id ?? null,
      ).catch(() => null);
    }
    // Chapter pages (#1096): the contents list links each chapter that has its own page. English page
    // of the main site only (chapter pages are not localized, and a partner room keeps its own links).
    // The gate read supplies the hold and tenant fields the catalogue-mirror document may lack;
    // it never throws and fails closed (no links).
    const chapterGateP = lang === 'en' && !isEmbedded && !tenantSlug && Array.isArray(book.chapters) && book.chapters.length
      ? getReadDb().then(gdb => loadChapterGate(gdb, book.id)).catch(() => null)
      : Promise.resolve(null);
    // Printer link (#1870): the USTC printer heading(s) for a book whose USTC number is verified as
    // this edition. One indexed read of `printers`; never throws (no link). Not in a partner room:
    // /printer is a corpus-wide surface refused on tenant hosts.
    const printersP: Promise<PrinterLink[]> = !isEmbedded && !tenantSlug && embedPolicy.showRelatedEditions && citableUstcId(book)
      ? getReadDb().then(pdb => getPrintersForBook(pdb, book.id)).catch(() => [])
      : Promise.resolve([]);
    const qualityStrings = READER_UI_STRINGS[lang].info;
    const heroByline = getEffectiveByline(book);
    const bookSlug = book.slug || book.id;
    // What this URL's language SHOWS. Title: the gloss for `lang`, falling back
    // to the original (never the English gloss under Spanish chrome — rule 4).
    // Summary and chapter titles come from the same one language-keyed map;
    // where a book has none, the English text is shown and LABELLED rather than
    // machine-translated at render time.
    const shownTitle = localizedTitle(book, lang);
    const titleBeneath = originalTitleIfDifferent(book, lang);
    const localizedBook = lang === 'en' ? undefined : (book as unknown as { localized?: Record<string, { summary?: string; chapters?: string[] }> }).localized?.[lang];
    const localizedChapters = localizedBook?.chapters;
    const localizedSummary = localizedBook?.summary;
    // Hero cover: prefer the stored cover only when it's on a host the CSP allows
    // (rehosted R2 / blob / Wikimedia). Freshly-imported books keep a raw
    // source URL (archive.org, …) that the browser blocks — in that case fall
    // back to the first non-blank page scan (the title page), which is rehosted
    // and shows the actual scan at its true dimensions.
    const storedCover = getBookThumbnailUrl(book as Parameters<typeof getBookThumbnailUrl>[0], 'display') ?? undefined;
    const coverRenderable = isRenderableCoverUrl(storedCover);
    // Best cover-scan candidate: OCR-scored (same scorer as pipeline Phase
    // 8.9 — decorated title pages and frontispieces win, blanks / stamps /
    // scanner's-hand shots are rejected), falling back to the type-priority
    // rule when nothing scores confidently. `selectScoredCoverPage` is shared
    // with /api/books/[id]/ensure-cover so the page we SHOW here is the page
    // that gets SAVED as the cover.
    const coverPage = selectScoredCoverPage(pages, book.title, book.author)?.page;
    const coverDisplay = coverRenderable ? storedCover : (coverPage ? (getPageImageUrl(coverPage as Parameters<typeof getPageImageUrl>[0], 'display') ?? undefined) : undefined) || storedCover;
    // Printed table-of-contents page (design's "Original printed contents" card).
    const tocPage = pages.find(p => p.page_type === 'toc');
    // Page types we never want to surface as a "representative" page: blanks,
    // digitizer inserts, and — importantly — the scanner calibration / colour-
    // card / cradle shots that cluster in the front matter of many scans.
    const KNOWN_JUNK_PAGE_TYPES = new Set(['blank', 'digitizer-insert', 'archived-spread', 'scanner_metadata', 'scanner-metadata', 'color-card', 'colorcard', 'color_card', 'target', 'endpaper', 'cover', 'spine', 'frontcover', 'backcover']);
    const ptype = (p: { page_type?: string }) => (p.page_type || '').toLowerCase();
    // Pick a representative *interior content* page, robust to books whose pages
    // aren't type-classified. Order: deep body text → a classified illustration
    // → a position-based mid-book page (skips the front-matter/calibration
    // cluster). Never the cover, never a known-junk type.
    // `isJunkRepresentativePage` additionally reads the page's own OCR, so a
    // digitiser plate mistyped as `frontispiece` (the Internet Archive "funding
    // from Microsoft" leaf) is excluded here rather than being promoted by the
    // illustration branch below.
    //
    // If that leaves NOTHING, fall back to the type-filtered list rather than
    // rendering no image: a single-leaf broadside whose one page carries a
    // marginal shelfmark is still the work itself, and an empty column is worse
    // than an imperfect page. (Measured: 1 book in 800 takes this branch.)
    const interiorCandidatesByType = pages.filter(p => p.id !== coverPage?.id && !KNOWN_JUNK_PAGE_TYPES.has(ptype(p)));
    const interiorCandidatesClean = interiorCandidatesByType.filter(
      p => !isJunkRepresentativePage(p as { page_type?: string | null; ocr_head?: string | null }),
    );
    const interiorCandidates = interiorCandidatesClean.length ? interiorCandidatesClean : interiorCandidatesByType;
    const midOf = <T,>(arr: T[]): T | undefined => (arr.length ? arr[Math.floor(arr.length / 2)] : undefined);
    // The text fallback must show a page of the WORK, not its apparatus. Blanks
    // are already gone with KNOWN_JUNK_PAGE_TYPES; these are the front-matter
    // types that survive it and read as "this book has nothing to show".
    const APPARATUS_PAGE_TYPES = new Set(['title-page', 'toc', 'contents', 'table-of-contents']);
    const textCandidates = interiorCandidates.filter(p => !APPARATUS_PAGE_TYPES.has(ptype(p)));
    const interiorTextPage = (() => {
      const deep = textCandidates.filter(p => ptype(p) === 'text' && (p.page_number ?? 0) >= 10);
      if (deep.length) return midOf(deep);
      const anyText = textCandidates.filter(p => ptype(p) === 'text');
      if (anyText.length) return midOf(anyText);
      // No usable classification — take a page from the middle of the book,
      // skipping the first several scans where calibration/blank pages live.
      const start = Math.min(8, Math.floor(textCandidates.length / 4));
      const pool = textCandidates.slice(start);
      return midOf(pool.length ? pool : textCandidates);
    })();
    const interiorIllusPage = interiorCandidates.find(p => ['frontispiece', 'plate', 'illustration'].includes(ptype(p)));
    // Single page scans used as the hero background fallback when the tiled
    // mosaic can't be built. 'display' (not 'thumb') so a single page blown up
    // full-bleed stays crisp.
    const heroPageThumbs = pages
      .filter(p => p.page_type !== 'blank')
      .slice(0, 40)
      .map(p => getPageImageUrl(p as Parameters<typeof getPageImageUrl>[0], 'display'))
      .filter((u): u is string => !!u);
    const galleryPlates: Plate[] = galleryImages.map((img): Plate | null => {
      const src = img.thumbnail_url || img.extracted_url || img.image_url;
      if (!src) return null;
      const pageId = img.id.match(/^(.+)[:\-]\d+$/)?.[1];
      const href = pageId ? lpv(`/book/${bookSlug}/page/${pageId}`) : isEmbedded ? undefined : `/gallery/image/${img.id}`;
      return { src, fallback: img.extracted_url || img.image_url, href, label: img.description };
    }).filter((p): p is Plate => p !== null);
    const { readLabel, lpRead: lpReadBare } = readLinks(book);
    const lpRead = (href: string) => embedPathPrefix + lpReadBare(href);
    const readHref = (() => {
      if (pages.length === 0) return null;
      const firstChapterPageNumber = book.chapters?.length
        ? (book.chapters as { pageNumber?: number }[])[0]?.pageNumber
        : null;
      if (typeof firstChapterPageNumber === 'number') return lpRead(pageNumberHref(bookSlug, firstChapterPageNumber, pageIdByNumber));
      const skipTo = totalPages >= 20 ? 4 : totalPages >= 10 ? 2 : 0;
      const readPage = pages[skipTo] || pages[0];
      return readPage ? lpRead(`/book/${bookSlug}/page/${readPage.id}`) : null;
    })();
    const hasContents = !!(book.chapters?.length || (book as unknown as { index?: { entries?: unknown[] } }).index?.entries?.length || hasSummary);
    // The related rail only shows books with a CSP-renderable cover (rehosted to
    // R2 / blob / Wikimedia); archive.org covers are blocked and render broken.
    const renderableCover = (u?: string | null) => /(images\.sourcelibrary\.org|public\.blob\.vercel-storage\.com|upload\.wikimedia\.org)/.test(String(u || ''));
    // Related books: a weighted, multi-signal recommender — author + subject +
    // location × time-period lead, a shared collection is only a minor nudge
    // (it used to dominate). See src/lib/related-books.ts.
    const relatedYear = relatedYearOf(book as unknown as { published?: unknown; year?: unknown });
    const tagRelatedP: Promise<CatalogBook[]> = embedPolicy.showBookRelatedBooks
      ? getRelatedBooks({
          id: book.id,
          author: book.author,
          categories: book.categories,
          collections: (book as unknown as { collections?: string[] }).collections,
          language: book.language,
          year: relatedYear,
          place: resolveImprintPlace(book)?.display, // family resolver, #4043
        }, renderableCover, 12, relatedPoolsFor(book as unknown as Record<string, unknown>)).catch(() => [] as CatalogBook[])
      : Promise.resolve([] as CatalogBook[]);

    // Provenance section: who holds the original, who digitised it, what Source
    // Library did, and where the scans came from (src/lib/book-provenance.ts).
    // Keyed on the HOLDER, never the platform: "From the collection of
    // Internet Archive" credited the wrong party (#6503). With no holder on
    // record it says where the scans are from instead. Skipped in embed/tenant views.
    const librarySectionP: Promise<LibrarySectionData | null> = (async () => {
      if (!embedPolicy.showBookRelatedBooks) return null;
      const src = (book as unknown as { image_source?: ProvenanceSource }).image_source;
      const prov = resolveBookProvenance(src);
      if (!prov.holder && !prov.host) return null;
      const stamped = translationState as (typeof translationState & { translated?: number; translatable?: number }) | null | undefined;
      const sentence = provenanceSentence(prov, {
        kind: src?.provider === 'museumsofindia' ? 'object' : src?.provider === 'wikimedia_commons' ? 'item' : 'book',
        hasScans,
        provider: src?.provider,
        work: {
          rung: translationRung,
          englishOriginal: !!translationState?.english_original,
          translated: stamped?.translated ?? translatedCount,
          translatable: stamped?.translatable ?? totalPages,
          transcribed: ocrCount,
          pages: totalPages,
        },
      });
      // The shelf: books that share this holder (or, with no holder, this
      // platform). The Explore button only appears where a page lists exactly
      // those books, i.e. a partner library page keyed on the same provider.
      const shelfPartner = prov.holdingPartner || (!prov.holder ? prov.hostPartner : undefined);
      const shelfQuery = shelfPartner
        ? { provider: getProviderKeys(shelfPartner) }
        : prov.holderKey ? { holder: prov.holderKey } : null;
      // Timeout-guarded: a slow catalogue query degrades the shelf, never the section.
      // The query itself is cached a day per holder (holderShelf, #929); the guard stays
      // out here so an empty fallback is never the cached answer.
      const guard = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
        Promise.race([p, new Promise<T>((res) => setTimeout(() => res(fallback), 3500))]).catch(() => fallback);
      const shelf = shelfQuery && hasScans
        ? await guard(holderShelf(shelfQuery), { books: [] as CatalogBook[], total: 0 })
        : { books: [] as CatalogBook[], total: 0 };
      // First cover we host ourselves: the card variant, archived blob or thumbnail
      // (e-rara books keep an e-rara thumbnail but have an archived card).
      const hostedCover = (bk: CatalogBook) => [bk.image_card, bk.thumbnail_blob, bk.thumbnail].find(u => renderableCover(u)) || undefined;
      const covers = shelf.books
        .filter(bk => bk.id !== book.id && hostedCover(bk))
        .slice(0, 14)
        .map(bk => ({ slug: (bk.slug || bk.id) as string, title: bk.display_title || bk.title, thumbnail: hostedCover(bk) }));
      const label = prov.holder || prov.host || '';
      const explore = shelfPartner && shelf.total > 1 && covers.length >= 4
        ? { href: `/libraries/${shelfPartner.slug}`, label: `Explore ${shelf.total.toLocaleString('en')} items from ${prov.holder ? label : `${label} scans`}` }
        : undefined;
      // One link to the original record. Left out when the heading already
      // names the platform ("From the scans on Internet Archive" + button).
      const via = !prov.sourceUrl ? undefined
        : !hasScans ? { label: 'Text from', host: prov.host || prov.holder || '', href: prov.sourceUrl }
        : prov.host && prov.holder ? { label: 'Scans from', host: prov.host, href: prov.sourceUrl }
        : undefined;
      const ownCover = (book as unknown as { thumbnail?: string }).thumbnail;
      return {
        heading: prov.holder || (hasScans ? `From the scans on ${prov.host}` : prov.host || ''),
        description: prov.description,
        sentence,
        covers,
        explore,
        via,
        ownImage: hasScans && renderableCover(ownCover) ? ownCover : undefined,
      };
    })();

    // The four lookups above are independent (entity terms, quality warning,
    // related books, holder shelf): run them concurrently instead of one after
    // another. Only synchronous code sits between their creation and this await.
    const [summaryEntities, qualityWarnings, tagRelated, librarySection, openingCandidates, chapterGate, passageHighlights, passagePicks, printers] = await Promise.all([
      summaryEntitiesP, bookWarningP, tagRelatedP, librarySectionP, openingCandidatesP, chapterGateP, highlightsP, picksP, printersP,
    ]);
    const chapterHrefs: Record<number, string> = {};
    if (chapterGate) {
      const gated = { ...(book as unknown as ChapterBook), tenantId: chapterGate.tenantId, pipeline_auto: chapterGate.held ? { hold: true } : null };
      for (const e of selectChapterPages(gated)) chapterHrefs[e.n - 1] = e.path;
    }
    const { book: bookWarning, checked: bookChecked } = qualityWarnings;
    // No passage from a book a stored check found serious errors in, nor from a page with a warning.
    const bookPassages = showOpeningPassage
      ? pickBookPassages(openingCandidates, openingPassageBook, {
        bookWarned: !!bookWarning, warnedPages: qualityWarnings.pages, chapterPages: passageChapterPages,
        chapters: passageChapters, highlights: passageHighlights, picks: passagePicks,
      })
      : [];
    const hasRelated = tagRelated.length > 0;

    // Publisher / place only — the DATE is surfaced separately as a labelled
    // chip (heroDate) so it's clear, not buried at the end of the impressum.
    const impressum = (() => {
      const place = resolveImprintPlace(book)?.display; // family resolver, #4043
      const publisher = book.publisher?.trim();
      return [place, publisher].filter(Boolean).join(': ');
    })();
    // Book author as a plain string (for de-duping the composition line below).
    const bookAuthorName = (() => {
      const a = book.author as unknown;
      if (typeof a === 'string') return a.trim();
      if (a && typeof a === 'object' && 'name' in a) return String((a as { name?: string }).name || '').trim();
      return '';
    })();
    // The clearest single date for the hero, shown as its own labelled chip:
    // the print/publication year when we have a real one, otherwise the
    // composition ("written") date. Non-informative values ("Unknown", n.d.)
    // are dropped rather than shown.
    const compDateDisplay = book.source_work_dates?.find(l => l.type === 'composition')?.date_display?.trim();
    const heroDate = (() => {
      if (shownPublished) return { label: t.published, value: localizePublished(shownPublished, lang) };
      if (compDateDisplay) return { label: t.written, value: localizeDateDisplay(compDateDisplay, lang) };
      return null;
    })();
    // Where the catalogue tradition files this work, and the author's dynasty (#8035). From the
    // Kanripo-keyed 四部 snapshot, so only for a work that has a row: nothing is guessed.
    const catalogueRow = sibuRowForWork(book.work_id);
    const catalogueClass = catalogueRow?.cls ? sibuClass(catalogueRow.cls) : null;
    // Meta line: publisher/place, plus the source-work line ONLY when its author
    // differs from the byline (e.g. a translation crediting the original author
    // + date). For same-author originals the date already lives in the chip.
    const heroMetaLine = (() => {
      const parts: string[] = [];
      if (impressum) parts.push(impressum);
      const comp = book.source_work_dates?.find(l => l.type === 'composition');
      const trans = book.source_work_dates?.find(l => l.type === 'translation');
      if (comp) {
        const sameAuthor = !!comp.author && !!bookAuthorName && comp.author.trim() === bookAuthorName;
        // comp.author can be a romanised 宮夢仁 beside a Han byline, so `sameAuthor` misses it
        // and the date ran twice: here, and in the chip below.
        const alreadyInChip = !comp.author && heroDate?.value === localizeDateDisplay(comp.date_display, lang);
        // With no author to say whose date it is, the bare date sat beside the printer and read as the printing
        // date ("Jena: … Bielckens · c. 1620–1700" over "Published 1706"); it says "written" instead.
        if (!sameAuthor && !alreadyInChip) parts.push(`${comp.author?.trim() || t.written.toLocaleLowerCase()} ${localizeDateDisplay(comp.date_display, lang)}`.trim());
      } else if (trans) {
        parts.push(`${trans.author || ''} ${translatedAbbr(lang)} ${localizeDateDisplay(trans.date_display, lang)}`.trim());
      }
      return parts.filter(Boolean).join(' · ');
    })();
    // Subject tags — moved out of the hero, shown below the About text.
    const subjectTags = (book as unknown as { subject_keywords?: string[] }).subject_keywords?.filter(Boolean) ?? [];
    // A single *representative* visual for the About section. We want an image
    // that speaks to the BOOK's content — a plate, diagram, or frontispiece —
    // not provenance marks (a previous owner's bookplate / ex-libris), library
    // stamps, blanks, or scanner calibration targets. Selection order:
    //   1. Best curated gallery plate (quality ≥0.7) that isn't a provenance
    //      mark — gallery images are already sorted best-first.
    //   2. A classified illustration page from the book interior.
    //   3. A mid-book content page (skips front-matter calibration/blanks).
    // The cover is always excluded (handled by interiorCandidates / coverPage).
    const PROVENANCE_RE = /\b(book\s?plate|ex[\s-]?libris|from the library of|library of|armorial|ownership|owner'?s|stamp|inscription|donor|gift of|presented by|bequest|shelf\s?mark|call\s?number|barcode|catalog(?:ue)? card|colou?r\s?(?:card|chart|target|checker)|calibration)\b/i;
    // Decorative page ornaments — a tailpiece / headpiece / vignette / printer's
    // device is never a good "About" feature (it's a page-edge ornament, not a
    // content illustration). Excluding them also dodges a known pre-#2707
    // hallucination class: the captioner reading organic shapes (e.g. a
    // Sphaerocarpos liverwort plate) as an "allegorical tailpiece with putti".
    const DECORATIVE_RE = /\b(tail-?piece|head-?piece|vignette|cul-de-lampe|scrollwork|acanthus scroll|grotesque mask|printer'?s (?:device|mark|ornament)|decorative (?:border|initial|element|motif|device|ornament)|ornamental (?:border|initial|device)|fleuron|colophon device)\b/i;
    const isRepresentativePlate = (desc?: string) => !desc || (!PROVENANCE_RE.test(desc) && !DECORATIVE_RE.test(desc));
    // The side plate must never be the same image as the hero cover.
    const coverSrcKey = (coverDisplay || '').split('?')[0];
    const notCover = (src?: string | null) => !!src && src.split('?')[0] !== coverSrcKey;
    // An editor-chosen About visual (BookAboutPicker) overrides the auto-pick.
    const aboutOverride = (book as unknown as { about_visual?: { src?: string; href?: string; caption?: string } | null }).about_visual;
    const sideVisual = (aboutOverride && aboutOverride.src)
      ? { src: aboutOverride.src, href: lpv(aboutOverride.href || `/book/${bookSlug}`), caption: aboutOverride.caption }
      : (() => {
      // Only use a gallery plate if a non-provenance one exists; otherwise fall
      // through to a real interior page rather than showing a bookplate.
      const plate = galleryImages.find(g => isRepresentativePlate(g.description) && notCover(g.thumbnail_url || g.extracted_url || g.image_url));
      if (plate) {
        // Hi-res first: the extracted crop / full image, not the small thumbnail.
        const src = plate.extracted_url || plate.image_url || plate.thumbnail_url;
        if (src) {
          const pageId = plate.id.match(/^(.+)[:\-]\d+$/)?.[1];
          return { src, href: pageId ? lpv(`/book/${bookSlug}/page/${pageId}`) : isEmbedded ? undefined : `/gallery/image/${plate.id}`, caption: plate.description };
        }
      }
      // Show a picture if the book has one WORTH showing, else a page of the
      // text. An illustration only reaches this point after clearing
      // `isJunkRepresentativePage`, which reads the page's own OCR and removes
      // the class that made illustrations untrustworthy here: digitiser plates
      // (the Internet Archive "funding from Microsoft" leaf, classified
      // `frontispiece`), library bookplates, and photographs of the binding.
      // With those gone a real frontispiece or plate is the better visual, and
      // it is the only visual available to the ~6.2K books stalled in the
      // paused pipeline, which have no extracted gallery images at all.
      for (const pg of [interiorIllusPage, interiorTextPage]) {
        if (!pg) continue;
        const src = getPageImageUrl(pg as Parameters<typeof getPageImageUrl>[0], 'display');
        if (src && notCover(src)) return { src, href: lpv(`/book/${bookSlug}/page/${pg.id}`), caption: pg.page_number ? t.pageAbbrev(pg.page_number) : undefined };
      }
      return null;
    })();

    // Reading guide / Contents / Bibliographic info / Book history dropdowns —
    // rendered below the About text (inside the About left column) so they sit
    // right under the text + tags, not in a separate row.
    const readingGuideText = bookSummaryObj?.detailed || readingSummary || '';
    const hasReadingGuide = !!readingGuideText.trim();

    // ---- Book history timeline: the meaningful dates we actually hold. ----
    const fmtMonthYear = (d: string | Date) => {
      const dt = new Date(d);
      return isNaN(dt.getTime()) ? '' : dt.toLocaleDateString('en-US', { year: 'numeric', month: 'long' });
    };
    const rawTimeline: Array<TimelineEvent & { ts: number }> = [];
    // Original (historical) composition / publication — always first. Prefer the
    // composition date_display (e.g. "c. 6th century CE") over the printed
    // `published` field, and skip non-informative values ("Unknown", n.d., …).
    // The label follows the date actually shown: 成书/Written for a composition
    // date, 出版/Published only for a printing (#8184).
    const compDate = book.source_work_dates?.find((l) => l.type === 'composition')?.date_display;
    const hist = historicalTimelineDate(compDate && localizeDateDisplay(compDate, lang), shownPublished);
    if (hist) {
      const isPrinting = hist.kind === 'publication';
      // Publisher/place only make sense for a printed impressum, not an ancient
      // composition date.
      const detail = isPrinting ? ([resolveImprintPlace(book)?.display, book.publisher].filter(Boolean).join(' · ') || undefined) : undefined;
      rawTimeline.push({ ts: Number.NEGATIVE_INFINITY, key: 'published', dateText: hist.text, label: isPrinting ? t.published : t.written, detail });
    }
    // An earlier English translation published elsewhere (credit the scholar).
    // A verified `prior_translation` credit carries the richest info; otherwise
    // fall back to the best piece of translation-verification evidence so the
    // entry still gets a year + translator when we have them.
    const yearTs = (y?: string | number | null) => {
      const s = String(y ?? '').trim();
      const m = s.match(/(\d{3,4})/);
      return m ? Date.UTC(Number(m[1]), 0, 1) : -0.5;
    };
    // EVERY earlier English translation we hold evidence for, each on its own year.
    //
    // This used to render exactly one: `prior_translation`, else `picks[0]` of the
    // verification array. Two things were wrong with that. It hid 2,212 recorded
    // translations across 1,339 books (measured 2026-09-04). Worse, the array is
    // unordered, so `[0]` is not the earliest — in 35% of books with two or more
    // dated picks it is a LATER one, and the entry then sits on a date axis under a
    // heading that says "Earlier". Pico's Opera Omnia credited Copenhaver (2022)
    // while hiding Sir Thomas More (1510); the Hypnerotomachia credited Godwin
    // (1999) over Dallington (1592). On a timeline, showing an arbitrary member of
    // a set is not merely incomplete — it is chronologically false.
    const timelinePrior = hasPublishablePriorTranslation(book as unknown as { prior_translation?: PriorTranslationCredit })
      ? (book as unknown as { prior_translation: PriorTranslationCredit }).prior_translation
      : null;
    const timelineVerification = (book as unknown as { translation_verification?: TranslationVerification }).translation_verification;
    // A study that quotes the work (#4639), or an audit substitute with nothing to
    // check it against (#4634), is not shown as an earlier translation.
    const verificationPicks = timelineVerification?.disposition === 'translation_found'
      ? displayablePriorPicks(book, timelineVerification.validated_translations ?? timelineVerification.translations_found ?? timelineVerification.translations ?? [])
      : [];

    collectPriorTranslations(timelinePrior, verificationPicks).forEach((row, i) => {
      let detail: React.ReactNode;
      if (row.credit) {
        detail = (
          <>
            {priorTranslationSentence(row.credit)}
            {embedPolicy.showExternalLinks && (
              <>{' '}<a href={row.credit.url} target="_blank" rel="noopener noreferrer" className="hover:underline whitespace-nowrap" style={{ color: '#a5503d' }}>{priorLinkLabel(row.credit)} →</a></>
            )}
          </>
        );
      } else {
        const ev = row.pick!;
        const bits = [ev.translator ? `trans. ${ev.translator}` : null, ev.publisher || null].filter(Boolean).join(', ');
        const summary = ev.english_title
          ? `${ev.english_title}${bits ? ` (${bits})` : ''}`
          : (bits || t.tlEarlierTranslationExists);
        detail = (
          <>
            {summary}
            {ev.url && embedPolicy.showExternalLinks && (
              <>{' '}<a href={ev.url} target="_blank" rel="noopener noreferrer" className="hover:underline whitespace-nowrap" style={{ color: '#a5503d' }}>{t.view}</a></>
            )}
          </>
        );
      }
      rawTimeline.push({
        // Undated priors carry +Infinity from the collector; the timeline sorts on
        // a finite axis, so map that back to the "unknown year" sentinel here.
        ts: Number.isFinite(row.ts) ? row.ts : -0.5,
        key: `prior-translation-${i}`,
        dateText: row.year ?? t.tlEarlier,
        label: t.tlEarlierEnglishTranslation,
        detail,
      });
    });
    // English editions / translations published on Source Library.
    const publishedEditions = ((book.editions as TranslationEdition[] | undefined) || [])
      .filter((e) => e.status === 'published' && e.published_at)
      .sort((a, b) => +new Date(a.published_at!) - +new Date(b.published_at!));
    publishedEditions.forEach((e, i) => {
      const my = fmtMonthYear(e.published_at!);
      if (!my) return;
      const doiHref = e.doi ? (e.doi_url || `https://doi.org/${e.doi}`) : null;
      rawTimeline.push({
        ts: +new Date(e.published_at!),
        key: `edition-${i}`,
        dateText: my,
        label: i === 0
          ? (ftClaim === 'confirmed'
            ? t.tlFirstEnglishPublished
            : t.tlEnglishEditionPublished)
          : t.tlNewEditionPublished,
        detail: (
          <>
            {t.tlAiTranslationBy}{' '}
            <span style={{ color: '#2b2620', fontWeight: 500 }}>Source Library</span>.
            {(e.version || doiHref) && (
              <span className="block mt-1" style={{ color: '#948d80' }}>
                {e.version ? t.tlVersion(e.version) : null}
                {doiHref ? (
                  <>{e.version ? ' · ' : ''}<a href={doiHref} target="_blank" rel="noopener noreferrer" className="hover:underline whitespace-nowrap" style={{ color: '#a5503d' }}>DOI ↗</a></>
                ) : null}
              </span>
            )}
          </>
        ),
      });
    });
    // Digitized by the source library (Internet Archive, a partner, …) — its own
    // entry with the original scan/publication date when we captured it. This
    // predates our own "Added to Source Library" moment.
    // A PLATFORM is not a digitizer. `provider_name` was the last fallback, so a
    // book with no holding-library credit announced "digitized by Internet
    // Archive" — which IA did not do. Checked 2026-09-05: those items are patron
    // uploads (individual uploaders, `patron-library-collection`) with no
    // contributor or sponsor in IA's own metadata, so there is no library to
    // name. 966 of 41,848 live books fell through this way, 483 of them to IA.
    // Say less rather than credit the wrong institution: with no digitizer the
    // subtitle drops the clause entirely.
    const rawDigitizer = book.image_source?.digitized_by || book.image_source?.contributing_library;
    const providerPartner = book.image_source?.provider ? getPartnerByProvider(book.image_source.provider) : undefined;
    const digitizer = rawDigitizer
      || (providerPartner?.kind === 'platform' ? undefined : book.image_source?.provider_name);
    const catalogMeta = (book as unknown as { catalog_metadata?: { scan_date?: string; public_date?: string } }).catalog_metadata;
    const digitizedRaw = catalogMeta?.scan_date || catalogMeta?.public_date;
    if (digitizedRaw) {
      const dd = new Date(digitizedRaw);
      const my = isNaN(dd.getTime()) ? '' : fmtMonthYear(dd);
      if (my) {
        rawTimeline.push({
          ts: +dd,
          key: 'digitized',
          dateText: my,
          label: digitizer ? t.tlDigitizedBy(digitizer) : t.tlDigitized,
        });
      }
    }
    // Joined Source Library. The trimmed public processing log sits here for
    // everyone; the full cost/model-bearing log + editions tooling stay nested
    // and staff-only.
    if (book.created_at) {
      const my = fmtMonthYear(book.created_at);
      if (my) rawTimeline.push({
        ts: +new Date(book.created_at),
        key: 'added',
        dateText: my,
        label: t.tlAddedToSourceLibrary,
        // No digitizer sub-line here — without a digitization DATE it reads as if
        // the item was digitized on the "added" date, which is wrong. The
        // digitizer is credited in the Bibliographic panel + Pages subtitle.
        detail: undefined,
        extra: (
          <div className="space-y-3">
            <PublicBookHistory bookId={book.id} />
            <AuthCheck role="inner_circle">
              <div className="space-y-3">
                {!!book.editions?.length && <EditionsPanel bookId={book.id} editions={book.editions as TranslationEdition[]} />}
                <BookHistory bookId={book.id} />
              </div>
            </AuthCheck>
          </div>
        ),
      });
    }
    const timelineEvents: TimelineEvent[] = rawTimeline
      .sort((a, b) => a.ts - b.ts)
      .map(({ ts: _ts, ...e }) => e);

    const readingDropdowns = (
      <>
        {/* Volumes in this set (#7527) — first, because "which volume am I on,
            and where is the next" is a navigation question. Renders nothing
            unless the book is surely one volume of a set; tenant-gated like
            RelatedEditions, which leaves these volumes out of its own list. */}
        {embedPolicy.showRelatedEditions && (book as unknown as { work_id?: string }).work_id && (
          <Suspense fallback={null}><VolumeSetStrip
            bookId={book.id}
            workId={(book as unknown as { work_id?: string }).work_id!}
            locale={lang}
          /></Suspense>
        )}
        {bookPassages.length > 0 && (
          <BookOpeningPassage
            passages={bookPassages}
            hrefFor={(p) => `/book/${bookSlug}/page/${p.pageId}`}
            originalLanguage={typeof book.language === 'string' ? book.language : null}
            originalLanguageName={typeof book.language === 'string' && book.language ? languageName(book.language, lang) : undefined}
          />
        )}
        {hasReadingGuide && (
          <AISection kind="reading-guide" className="card reveal-in">
            <details className="group sl-collapse">
              <summary className="p-4 md:p-6 cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-3 md:gap-4">
                <h3 className="font-serif font-medium text-[17px] md:text-[22px]" style={{ color: '#2b2620' }}>{t.readingGuide}</h3>
                <PlusToggle />
              </summary>
              <div className="px-4 pb-4 md:px-6 md:pb-6">
                {lang !== 'en' && <p className="mb-3 text-sm" style={{ color: '#948d80' }}>{t.englishText}</p>}
                <ExpandableGuide bookId={book.id} detailedSummary={readingGuideText} defaultExpanded hideIllustrations />
              </div>
            </details>
          </AISection>
        )}
        {/* Book's own contents — only when there's a TOC scan or chapters */}
        {(!!book.chapters?.length || !!tocPage) && (
        <details id="contents" className="card group scroll-mt-24 sl-collapse reveal-in">
          <summary className="p-4 md:p-6 cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-3 md:gap-4">
            <h3 className="font-serif font-medium text-[17px] md:text-[22px]" style={{ color: '#2b2620' }}>{t.contents}</h3>
            <PlusToggle />
          </summary>
          <div className="px-4 pb-4 md:px-6 md:pb-6">
            {/* Contents — as printed (top of the section) */}
            {tocPage && (() => {
              const tocThumb = getPageImageUrl(tocPage as Parameters<typeof getPageImageUrl>[0], 'thumb');
              return (
                <Link href={lpv(`/book/${bookSlug}/page/${tocPage.id}`)} className="flex items-center gap-4 border px-4 py-3 mb-5 transition-colors" style={{ borderColor: '#e6e0d3', background: '#fdfbf6' }}>
                  <div className="w-[38px] h-[48px] flex-shrink-0 overflow-hidden border" style={{ borderColor: '#d8d0bf', background: '#fff' }}>
                    {tocThumb && (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img src={tocThumb} alt="" className="w-full h-full object-cover" loading="lazy" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13.5px] font-semibold" style={{ color: '#2b2620' }}>{t.contentsAsPrinted}</div>
                    <div className="text-[12.5px]" style={{ color: '#948d80' }}>{t.pageAbbrev(tocPage.page_number)}</div>
                  </div>
                  <span className="text-[13px] font-medium whitespace-nowrap" style={{ color: '#a5503d' }}>{t.viewScan}</span>
                </Link>
              );
            })()}

            {book.chapters?.length ? (
              // Every row links once or twice; opening Contents used to prefetch them all, one box
              // render each, almost none clicked (#1258). prefetch={false}: a click still navigates.
              <div className="border-t" style={{ borderColor: '#e6e0d3' }}>
                {(book.chapters as Array<{ title: string; titleEn?: string; pageNumber?: number; level?: number }>).map((ch, i) => chapterHrefs[i] && typeof ch.pageNumber === 'number' ? (
                  // A chapter with its own page (#1096): the title opens it, the page number opens the reader.
                  <div
                    key={i}
                    className="flex items-baseline justify-between gap-4 py-2 border-b transition-colors hover:bg-[#f4efe6]"
                    style={{ borderColor: '#ece6da', paddingLeft: `${(ch.level || 0) * 14}px` }}
                  >
                    <Link href={chapterHrefs[i]} prefetch={false} className="font-body text-[14.5px] leading-snug hover:underline" style={{ color: '#4a443b' }}>{ch.titleEn || ch.title}</Link>
                    <Link href={lpv(pageNumberHref(bookSlug, ch.pageNumber, pageIdByNumber))} prefetch={false} className="font-mono text-[12px] whitespace-nowrap hover:underline" style={{ color: '#a09884' }}>{t.pageAbbrev(ch.pageNumber)}</Link>
                  </div>
                ) : (
                  <Link
                    key={i}
                    prefetch={false}
                    href={lpv(typeof ch.pageNumber === 'number' ? pageNumberHref(bookSlug, ch.pageNumber, pageIdByNumber) : `/book/${bookSlug}`)}
                    className="flex items-baseline justify-between gap-4 py-2 border-b transition-colors hover:bg-[#f4efe6]"
                    style={{ borderColor: '#ece6da', paddingLeft: `${(ch.level || 0) * 14}px` }}
                  >
                    <span className="font-body text-[14.5px] leading-snug" style={{ color: '#4a443b' }}>{localizedChapters?.[i] || ch.titleEn || ch.title}</span>
                    {typeof ch.pageNumber === 'number' ? <span className="font-mono text-[12px] whitespace-nowrap" style={{ color: '#a09884' }}>{t.pageAbbrev(ch.pageNumber)}</span> : null}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
        </details>
        )}

        {/* Index — below Contents, same dropdown treatment as the others */}
        {(() => {
          const allEntries = (book as unknown as { index?: { entries?: Array<{ term: string; pages: number[]; type: 'vocab' | 'term' | 'keyword' }> } }).index?.entries;
          if (!allEntries || allEntries.length === 0) return null;
          const entries = allEntries.filter(e => e.pages.length >= 2);
          if (entries.length === 0) return null;
          return <BookIndex entries={entries} pageIdByNumber={pageIdByNumber} bookSlug={bookSlug} totalPages={totalPages} isEmbedded={!embedPolicy.enableBookIndexNavigation} />;
        })()}

        {/* Bibliographic information — the source's own record only. */}
        <details className="card group sl-collapse reveal-in">
          <summary className="p-4 md:p-6 cursor-pointer list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-3 md:gap-4">
            <h3 className="font-serif font-medium text-[17px] md:text-[22px]" style={{ color: '#2b2620' }}>{t.bibliographicInformation}</h3>
            <PlusToggle />
          </summary>
          <div className="px-4 pb-4 md:px-6 md:pb-6">
            {searchNotice && freshSearch ? (
              <TranslationSearchNotice
                book={book}
                search={freshSearch}
                showExternalLinks={embedPolicy.showExternalLinks}
              />
            ) : translationCard && cardLabel(translationCard, book as { pages_translated?: number | null }) ? (
              <TranslationCardPanel
                card={translationCard}
                book={book as { pages_translated?: number | null }}
                showExternalLinks={embedPolicy.showExternalLinks}
              />
            ) : (
              // A catalog states its own coverage: a translated, non-English
              // book with neither a card nor a book-grain verdict has simply
              // not been researched — say so, or silence reads as "checked,
              // nothing found" (#3881).
              !translationCard
              && !(book as { first_translation?: { verdict?: string } }).first_translation?.verdict
              && !book.is_first_translation
              && (book.pages_translated ?? 0) > 0
              && book.language
              && !['English', 'english', 'en', 'eng'].includes(book.language)
              && <TranslationHistoryUnresearched />
            )}
            <BookBiblioPanel book={book} pagesCount={totalPages} showExternalLinks={embedPolicy.showExternalLinks} lang={lang} printers={printers} />
            {embedPolicy.showRelatedEditions && (book as unknown as { work_id?: string }).work_id && (
              <Suspense fallback={null}><RelatedEditions
                bookId={book.id}
                workId={(book as unknown as { work_id?: string }).work_id!}
                language={(book as unknown as { language?: string }).language}
                editionKey={(book as unknown as { edition_key?: string }).edition_key}
                editionKeyQuality={(book as unknown as { edition_key_quality?: string }).edition_key_quality}
                locale={lang}
                excludeSetVolumes
              /></Suspense>
            )}
            {embedPolicy.showIndexCatalogStatus && (
              <Suspense fallback={null}><IndexCatalogChip bookIds={[(book as unknown as { _id?: string })._id, book.id]} authorEntityId={(book as unknown as { author_entity_id?: string }).author_entity_id ?? null} /></Suspense>
            )}
          </div>
        </details>

        {/* Book history — a single public timeline of the book's meaningful
            dates. It now subsumes the old "Editions & translations" block
            (editions + prior translations appear as timeline entries) and nests
            the staff processing log + editions tooling under "Added to Source
            Library". */}
        <div className="reveal-in"><BookTimeline events={timelineEvents} title={t.bookHistory} /></div>

        {/* Search this book — styled like a dropdown card but always open; the
            card grows to show results (max-height + scroll) as you type. */}
        <div className="card p-4 md:p-6 reveal-in">
          <h3 className="font-serif font-medium text-[17px] md:text-[22px] mb-4" style={{ color: '#2b2620' }}>{t.searchThisBook}</h3>
          <SearchPanel bookId={book.id} inline theme="light" placeholder={t.searchPlaceholder} />
        </div>
      </>
    );

    return (
      <>
        <EmbedNavigationReporter book={book.slug || book.id} />
        <SchemaOrgMetadata
          book={book}
          pageCount={totalPages}
          translatedCount={translatedCount}
          currentEdition={currentEdition}
          // What a crawler needs to quote and cite the book without reading the prose (#1329): the
          // summary, the contents with their addresses, and the quoted passages with their pages.
          // English addresses: the JSON-LD names the English page whatever the locale.
          abstract={summaryText}
          contents={((book.chapters as Array<{ title?: string; titleEn?: string; pageNumber?: number }> | undefined) ?? [])
            // Index before filtering: chapterHrefs is keyed by the row's place in book.chapters.
            .map((ch, i) => ({
              name: (ch?.titleEn || ch?.title || '') as string,
              originalName: ch?.title,
              pageNumber: typeof ch?.pageNumber === 'number' ? ch.pageNumber : undefined,
              url: chapterHrefs[i]
                ? `${BASE_URL}${chapterHrefs[i]}`
                : typeof ch?.pageNumber === 'number'
                  ? `${BASE_URL}${pageNumberHref(bookSlug, ch.pageNumber, pageIdByNumber)}`
                  : undefined,
            }))
            .filter((c) => !!c.name)}
          quotations={schemaQuotationsFromPassages(bookPassages, (p) => `/book/${bookSlug}/page/${p.pageId}`)}
        />
        <DublinCoreMeta
          title={book.title}
          displayTitle={book.display_title}
          author={book.author}
          language={book.language}
          year={dcYear}
          description={book.ai_metadata?.description as string | undefined}
          categories={book.categories}
          keywords={(book as unknown as { subject_keywords?: string[] }).subject_keywords}
          publisher={book.dublin_core?.dc_publisher || book.image_source?.provider_name}
          rights={book.dublin_core?.dc_rights}
          identifier={`https://sourcelibrary.org/book/${book.slug || book.id}`}
          source={book.image_source?.source_url}
          pageCount={totalPages}
          doi={book.doi}
          ustcSn={(book as unknown as { ustc_sn?: string }).ustc_sn}
        />

        {/* This book is showing a page-scan in place of a stored cover. Persist
            that pick once, so the catalogue / sliders / search stop rendering a
            blank placeholder for it. The route re-derives and verifies the URL
            server-side, so it is safe to fire whenever we fell back. */}
        {!coverRenderable && coverPage && <EnsureCover bookId={book.id} />}

        {/* ===================== HERO ===================== */}
        <HeroVariants
          pageThumbs={heroPageThumbs}
          /* The giving note, in the empty right of the panel when the title leaves room.
             English copy only; it renders nothing until the browser has checked its rules. */
          aside={lang === 'en' ? <GivingNote placement="hero" /> : undefined}
          /* Warmed books point straight at the cached R2 URL (fast CDN hit).
             Only un-warmed books go through the API route, which lazily
             composites + caches on first view. This skips a Vercel-function +
             Mongo + 302 hop on every load of a popular book. */
          mosaicUrl={
            (book as unknown as HeroMosaicFields).hero_mosaic_url && heroMosaicCurrent(book as unknown as HeroMosaicFields)
              ? (book as unknown as HeroMosaicFields).hero_mosaic_url as string
              : heroMosaicRouteUrl(book.id, heroMosaicSource(book as unknown as HeroMosaicFields))
          }
          actions={(
            /* Mobile-only: pinned to the foot of the hero (desktop keeps these
               inline in the meta below). Read sits under the text; the icon bar
               is pushed into the last 1/3 so it lines up under the cover. */
            <div className="flex items-center">
              {embedPolicy.showBookReadCta && readHref && (
                <Link href={readHref} data-track-event="read_book_click" data-track-source="hero_phone" data-track-book={book.id} className="inline-flex items-center gap-2 px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:brightness-110" style={{ background: '#a5503d' }}>
                  <BookOpen className="w-4 h-4" />{readLabel}
                </Link>
              )}
              {/* SaveToListButton renders nothing in an embed (no account inside a partner frame), so the bar drops its cell. */}
              <div className={`w-1/3 flex-shrink-0 ml-auto grid ${isEmbedded ? 'grid-cols-3' : 'grid-cols-4'} rounded overflow-hidden divide-x [&_svg]:!w-[15px] [&_svg]:!h-[15px] [&_button]:!p-0 [&_button]:!w-full [&_button]:!h-full [&_button]:!justify-center [&_button]:!rounded-none`} style={{ border: '1px solid rgba(245,240,232,0.2)', borderColor: 'rgba(245,240,232,0.2)' }}>
                {[
                  <CiteButton key="cite" bookId={book.slug || book.id} title={book.title} displayTitle={book.display_title} author={book.author} year={shownPublished} publisher={book.publisher} placePublished={resolveImprintPlace(book)?.display} format={book.format} ustcId={citableUstcId(book) ?? undefined} language={book.language} doi={book.doi} holdingLibrary={book.image_source?.contributing_library} shelfmark={book.image_source?.shelfmark} editionVersion={currentEdition?.version} tenantSlug={tenantSlug || undefined} className="!text-stone-100" iconOnly />,
                  <DownloadButton key="dl" bookId={book.id} bookTitle={book.display_title || book.title} hasTranslations={hasTranslations} hasOcr={hasOcr} hasImages={pages.length > 0} imageRestricted={imageRestricted} imageAccess={imageAccess} bookTenantId={book.tenantId} variant="header" iconOnly />,
                  ...(isEmbedded ? [] : [<SaveToListButton key="save" targetType="book" targetId={book.id} size="sm" className="!text-stone-100" />]),
                  <LikeButton key="like" targetType="book" targetId={book.id} size="sm" showCount={false} className="!text-stone-100" />,
                ].map((el, i) => (
                  <div key={i} className="h-10 flex items-center justify-center" style={{ background: 'rgba(12,9,6,0.55)', borderColor: 'rgba(245,240,232,0.2)' }}>{el}</div>
                ))}
              </div>
            </div>
          )}
          cover={(
            /* Editors (inner_circle) get a "Change cover" affordance over the
               hero cover — opens the page picker + writes via buildCoverUpdate.
               Everyone else just sees the cover. */
            <CoverImagePicker
              bookId={book.id}
              currentThumbnail={getBookThumbnailUrl(book as Parameters<typeof getBookThumbnailUrl>[0], 'display') ?? undefined}
              currentThumbnailBlob={getBookThumbnailUrl(book as Parameters<typeof getBookThumbnailUrl>[0], 'thumb') ?? undefined}
              bookTitle={book.display_title || book.title}
              bookAuthor={book.author}
              bookYear={shownPublished}
              pages={clientPages}
              trigger={
                <div className="flex flex-col items-center md:items-start">
                  {coverDisplay ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={coverDisplay}
                      alt={book.display_title || book.title}
                      className="block w-full h-auto max-h-[420px] md:w-auto md:h-[500px] md:max-h-none md:max-w-[min(46vw,560px)] object-contain object-left"
                      style={{ filter: 'drop-shadow(0 34px 48px rgba(0,0,0,0.62))' }}
                    />
                  ) : (
                    <div className="w-full md:w-[300px] aspect-[3/4] flex items-center justify-center text-center text-sm px-4" style={{ background: '#f6f3ea', border: '1px solid #d3ccbc', color: '#7a7365' }}>
                      {book.display_title || book.title}
                    </div>
                  )}
                </div>
              }
            />
          )}
          meta={(
            <div className="min-w-0" style={{ color: '#f7f2ea' }}>
              {(heroByline.role === 'author' || heroByline.role === 'editor') && (
                <div className="uppercase text-[10.5px] md:text-[13px] tracking-[0.1em] font-medium mb-1.5 md:mb-2" style={{ color: '#d98a72' }}>
                  {lang === 'zh' && heroByline.role === 'author' && bylineDynasty(catalogueRow, book.author) && <span>【{bylineDynasty(catalogueRow, book.author)}】</span>}
                  {embedPolicy.enableBookCollectionNavigation && authorUrl(book.author, book.author_id) ? (
                    <Link href={authorUrl(book.author, book.author_id)!} className="hover:opacity-80 transition-opacity">
                      {heroByline.role === 'editor' ? <>{t.editedBy} <AuthorName author={heroByline.editor} lang={lang} /></> : <AuthorName author={localizedAuthor(book, lang)} lang={lang} />}
                    </Link>
                  ) : (heroByline.role === 'editor' ? <>{t.editedBy} <AuthorName author={heroByline.editor} lang={lang} /></> : <AuthorName author={localizedAuthor(book, lang)} lang={lang} />)}
                  {/* The name stays clickable and searchable — a byline is how a
                      reader REACHES a book, and for the Bhutanese manuscript
                      volumes the monastery is the only handle they have. What
                      changes is that the page no longer implies it WROTE the
                      book. See src/lib/corporate-bylines.ts. */}
                  {heroByline.institutional && heroByline.institutional.qualifier && (
                    <span className="normal-case tracking-normal font-normal opacity-70"> · {heroByline.institutional.qualifier}</span>
                  )}
                </div>
              )}
              <h1 className="font-serif font-medium text-lg sm:text-2xl md:text-[52px] leading-[1.14] md:leading-[1.04] tracking-[-0.01em] mb-3 md:mb-4 break-words" style={{ color: '#f7f2ea' }}>
                {shownTitle}
              </h1>
              {titleBeneath && (() => {
                const original = cleanOriginalTitle(titleBeneath);
                if (!original) return null;
                const latin = !isNonLatinScript(original);
                return (
                  <div className={`text-[12px] md:text-[15px] mb-1 md:mb-1 leading-snug ${latin ? 'italic' : ''}`} style={{ color: 'rgba(248,244,238,0.85)' }}>{original}</div>
                );
              })()}
              {heroMetaLine && <div className="text-[11.5px] md:text-[15px]" style={{ color: 'rgba(245,240,232,0.82)' }}>{heroMetaLine}</div>}
              {catalogueClass && embedPolicy.enableBookCollectionNavigation && (
                <div className="text-[11.5px] md:text-[15px] mt-1" style={{ color: 'rgba(245,240,232,0.82)' }}>
                  <Link href={lp(`/sibu/${catalogueClass.code}`)} className="hover:opacity-80 transition-opacity underline underline-offset-2 decoration-1">
                    {lang === 'zh'
                      ? `${catalogueClass.part.zh} · ${catalogueClass.zh}`
                      : `${catalogueClass.part.en} · ${catalogueClass.en}`}
                  </Link>
                </div>
              )}

              {/* Chips — borderless / padless inline items */}
              {(() => {
                const chip = "inline-flex items-center gap-1.5 text-[10.5px] md:text-[13.5px]";
                const chipIcon = "inline-block w-3.5 h-3.5 md:w-4 md:h-4 opacity-70";
                return (
                  <div className="flex flex-wrap gap-x-3 md:gap-x-4 gap-y-1 md:gap-y-1.5 mt-3 md:mt-4">
                    {heroDate && (
                      <span className={chip} style={{ color: 'rgba(245,240,232,0.92)' }} title={`${heroDate.label} ${heroDate.value}`}>
                        <Calendar className={chipIcon} /><span style={{ opacity: 0.72 }}>{heroDate.label}</span>&nbsp;{heroDate.value}
                      </span>
                    )}
                    {book.language && (
                      <span className={chip} style={{ color: 'rgba(245,240,232,0.88)' }}>
                        <Globe className={chipIcon} />{languageName(book.language, lang)}
                      </span>
                    )}
                    <span className={chip} style={{ color: 'rgba(245,240,232,0.88)' }} title={hasScans ? t.scansTooltip : t.textEditionTooltip}>
                      <FileText className={chipIcon} />{hasScans ? t.scans(totalPages) : t.pagesOfText(totalPages)}
                    </span>
                    {/* human_read_count (#5048): reading visits by people, rebuilt nightly.
                        #7210 added it only to the stats line of the second layout further
                        down, so the hero most books render never showed it. Hidden at
                        zero rather than reading "0 reads". */}
                    {humanReads > 0 && (
                      <span className={chip} style={{ color: 'rgba(245,240,232,0.88)' }} title={t.readsTooltip}>
                        <Eye className={chipIcon} />{t.reads(humanReads)}
                      </span>
                    )}
                    {/* The gallery has no embed route: a plain count inside a partner frame. */}
                    {imageCount > 0 && (isEmbedded ? (
                      <span className={chip} style={{ color: 'rgba(245,240,232,0.88)' }}>
                        <Images className={chipIcon} />{t.images(imageCount)}
                      </span>
                    ) : (
                      <Link href={`/gallery?bookId=${book.id}`} className={`${chip} transition-colors hover:opacity-80`} style={{ color: 'rgba(245,240,232,0.88)' }}>
                        <Images className={chipIcon} />{t.images(imageCount)}
                      </Link>
                    ))}
                  </div>
                );
              })()}
              {/* OCR / Translated status — coloured, with the tick/percentage to
                  the left of the label. "First translation" reads as plain text
                  to the right of Translated (full history lives in Editions &
                  translations). */}
              {/* Untranscribed books say so. This row used to render only when
                  ocrPct > 0, so the 704 visible books with NO OCR showed no
                  status at all — and a missing badge reads as "nothing wrong",
                  not "no text here". The reader then clicked "Read this book"
                  into a pane that had nothing to show. */}
              {ocrPct === 0 && (
                <div className="flex flex-wrap items-center gap-x-3 md:gap-x-4 gap-y-1 mt-3 md:mt-4 text-[10.5px] md:text-[13.5px] font-medium">
                  <span title={t.notTranscribedTooltip(totalPages)} style={{ color: 'rgba(245,240,232,0.55)' }}>
                    {t.notTranscribed}
                  </span>
                </div>
              )}
              {ocrPct > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 md:gap-x-4 gap-y-1 mt-3 md:mt-4 text-[10.5px] md:text-[13.5px] font-medium">
                  <span title={t.ocrTooltip(ocrCount, totalPages)} style={{ color: '#8fbfe6' }}>
                    {ocrPct >= 100 ? '✓' : `${ocrPct}%`} {t.ocr}
                  </span>
                  {/* English originals carry their OCR as the "translation", so a
                      Translated chip would count copies, not translations. */}
                  {translatedPct > 0 && !englishOriginalHere && (
                    <span title={t.translatedTooltip(translatedCount)} style={{ color: '#86c98f' }}>
                      {verdict === 'complete'
                        ? `✓ ${t.translationComplete}`
                        : verdict === 'translated' || (verdict === null && translatedPct >= 100)
                          ? `✓ ${t.translated}`
                          : `${translatedPct}% ${t.translated}`}
                    </span>
                  )}
                  {!!book.is_first_translation && translatedCount > 0 && ftClause && !englishOriginalHere && (
                    <span
                      title={
                        ftClaim === 'confirmed'
                          ? t.firstTranslationTooltip
                          : t.noPriorTranslationTooltip
                      }
                      style={{ color: ftClaim === 'confirmed' ? '#e0b46a' : '#948d80' }}
                    >
                      {ftClaim === 'confirmed' ? t.firstTranslation : t.noPriorTranslation}
                    </span>
                  )}
                </div>
              )}

              {/* Quality warning (#6199): what a stored check found, with its n and
                  date, linked to the record. Shown instead of hiding the book. Only a check
                  whose own verdict is `fix` warns here (#1259). */}
              {bookWarning && bookWarning.verdict === 'fix' && (
                <p role="note" data-quality-warning="book" className="mt-3 max-w-xl text-[12px] md:text-[13.5px] leading-snug" style={{ color: '#e0b46a' }}>
                  {qualityStrings.qualityBook({
                    ai: bookWarning.reader !== 'human', image: bookWarning.imageOpened, read: bookWarning.pagesRead,
                    serious: bookWarning.pagesSerious, date: qualityDate(bookWarning.date, lang),
                  })}
                  {/* The checks record has no embed route: the warning stands on its own inside a partner frame. */}
                  {!isEmbedded && <>{' '}<Link href={`/book/${book.slug || book.id}/checks#${bookWarning.anchor}`} className="underline underline-offset-2">{qualityStrings.qualitySeeReview}</Link></>}
                </p>
              )}

              {/* A check with findings whose verdict is not `fix` (#1259): the review is named and linked, in
                  the calm style of the line below. The reader still notes each flagged page beside its text. */}
              {bookWarning && bookWarning.verdict !== 'fix' && (
                <p role="note" data-quality-check="reviewed" className="mt-3 max-w-xl text-[12px] md:text-[13.5px] leading-snug" style={{ color: 'rgba(245,240,232,0.6)' }}>
                  {qualityStrings.qualityReviewed({ ai: bookWarning.reader !== 'human', image: bookWarning.imageOpened, read: bookWarning.pagesRead, date: qualityDate(bookWarning.date, lang) })}
                  {!isEmbedded && <>{' '}<Link href={`/book/${book.slug || book.id}/checks#${bookWarning.anchor}`} className="underline underline-offset-2">{qualityStrings.qualitySeeReview}</Link></>}
                </p>
              )}

              {/* A completed check with no serious finding (#7896). A book with no check says nothing here:
                  the notice beside the text in the reader already says it is an unreviewed AI translation. */}
              {!bookWarning && hasOcr && bookChecked && (
                <p role="note" data-quality-check="checked" className="mt-3 max-w-xl text-[12px] md:text-[13.5px] leading-snug" style={{ color: 'rgba(245,240,232,0.6)' }}>
                  {qualityStrings.qualityChecked({ ai: bookChecked.reader !== 'human', image: bookChecked.imageOpened, read: bookChecked.pagesRead, date: qualityDate(bookChecked.date, lang) })}
                  {!isEmbedded && <>{' '}<Link href={`/book/${book.slug || book.id}/checks#${bookChecked.anchor}`} className="underline underline-offset-2">{qualityStrings.qualitySeeReview}</Link></>}
                </p>
              )}

              {/* Preview badge — a partial scan of a larger work (e.g. only a
                  few page images of a longer manuscript). A calm note, not an
                  alert: the book is genuine and public, just incomplete. */}
              {book.preview && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-3 text-[10.5px] md:text-[13.5px] font-medium">
                  <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1" style={{ color: '#f7f2ea', background: 'rgba(245,240,232,0.10)', border: '1px solid rgba(245,240,232,0.22)' }}>
                    <PreviewBadge lang={lang} />
                  </span>
                </div>
              )}

              {/* Actions — desktop only (mobile shows them pinned to the hero
                  foot via the `actions` prop). */}
              <div className="hidden md:flex flex-wrap items-center gap-2.5 mt-6">
                {embedPolicy.showBookReadCta && readHref && (
                  <Link href={readHref} data-track-event="read_book_click" data-track-source="hero" data-track-book={book.id} className="inline-flex items-center gap-2.5 px-6 py-3 text-[15px] font-semibold text-white transition-colors hover:brightness-110" style={{ background: '#a5503d' }}>
                    <BookOpen className="w-[18px] h-[18px]" />{readLabel}
                  </Link>
                )}
                <div className="hidden md:flex flex-wrap items-center gap-1 px-1.5 py-1" style={{ background: 'rgba(12,9,6,0.82)', border: '1px solid rgba(245,240,232,0.16)' }}>
                  <AuthCheck role="admin">
                    {isComplete ? (
                      <PublishEditionButton bookId={book.id} bookTitle={book.display_title || book.title} translatedCount={translatedCount} totalPages={pages.length} currentEdition={currentEdition} />
                    ) : (
                      <span className="flex items-center gap-1.5 px-3 py-1.5 cursor-not-allowed text-[13px]" style={{ color: 'rgba(245,240,232,0.4)' }} title="Complete OCR, translation & summary first"><BookMarked className="w-4 h-4" />Publish</span>
                    )}
                  </AuthCheck>
                  <CiteButton bookId={book.slug || book.id} title={book.title} displayTitle={book.display_title} author={book.author} year={shownPublished} publisher={book.publisher} placePublished={resolveImprintPlace(book)?.display} format={book.format} ustcId={citableUstcId(book) ?? undefined} language={book.language} doi={book.doi} holdingLibrary={book.image_source?.contributing_library} shelfmark={book.image_source?.shelfmark} editionVersion={currentEdition?.version} tenantSlug={tenantSlug || undefined} className="!text-stone-100 hover:!text-white hover:!bg-white/15" />
                  <DownloadButton bookId={book.id} bookTitle={book.display_title || book.title} hasTranslations={hasTranslations} hasOcr={hasOcr} hasImages={pages.length > 0} imageRestricted={imageRestricted} imageAccess={imageAccess} bookTenantId={book.tenantId} variant="header" />
                  {/* Cover maker (concepts, admin only): sourcelibrary.org only, never on a partner embed or tenant room. */}
                  {!isEmbedded && !tenantSlug && pages.length > 0 && (
                    <AuthCheck role="admin">
                      <Link href={`/admin/covers/${book.id}`} className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] text-stone-100 hover:text-white hover:bg-white/15 transition-colors" title="Admin: make a concept cover from this book's binding, title page and plates">
                        <Paintbrush className="w-4 h-4" />Make a cover
                      </Link>
                    </AuthCheck>
                  )}
                  <BookShare bookId={book.slug || book.id} title={book.display_title || book.title} author={book.author || ''} year={shownPublished} doi={book.doi} tenantSlug={tenantSlug || undefined} className="!text-stone-100 hover:!text-white hover:!bg-white/15" />
                  <span className="w-px h-5 mx-1" style={{ background: 'rgba(245,240,232,0.18)' }} />
                  <div className="flex items-center gap-2.5 px-2 py-1.5">
                    <BookAnalytics bookId={book.id} className="!text-stone-200" />
                    <SaveToListButton targetType="book" targetId={book.id} size="sm" className="!text-stone-200" />
                    <LikeButton targetType="book" targetId={book.id} size="sm" showCount={true} className="!text-stone-200" />
                  </div>
                </div>
              </div>

              {/* NOTE: the old staff-only "✎ Edit" link here pointed at
                  /book/[id]/edit, which doesn't exist (dead 404), and popping in
                  after the auth check re-centered the vertically-centred hero —
                  the cover/title "jump". Removed. Editing is via the "Edit"
                  button in the Bibliographic information panel (BookEditModal). */}
            </div>
          )}
        />

        {/* ===================== ABOUT · READING GUIDE · CONTENTS ===================== */}
        {/* Always render the two-column About section: prose (when present) + the
            dropdowns on the left, an interesting non-cover plate on the right. */}
        <div className="reveal-in">
          <AboutVariants
            heading={t.summary}
            content={
              localizedSummary
                // A translated summary is prose in the reader's language; entity
                // links are built from the ENGLISH index terms and would not
                // match it, so it renders plain.
                ? localizedSummary
                : hasSummary
                  ? (
                    <>
                      {linkEntities(summaryText!, embedPolicy.showEncyclopediaLinks ? summaryEntities : [])}
                      {lang !== 'en' && <span className="block mt-3 text-sm" style={{ color: '#948d80' }}>{t.summaryIsEnglish}</span>}
                    </>
                  )
                  : null
            }
            visual={sideVisual}
            tags={hasSummary || !!localizedSummary ? subjectTags : []}
            belowContent={readingDropdowns}
            bookId={book.id}
            bookSlug={bookSlug}
            pages={clientPages}
            plates={galleryImages.map(p => ({ id: p.id, thumbnail_url: p.thumbnail_url, extracted_url: p.extracted_url, image_url: p.image_url, description: p.description }))}
          />
        </div>

        {/* Giving note, where the hero had no room for it (every phone, a long title).
            English copy only. */}
        {lang === 'en' && <GivingNote placement="page" />}

        {/* ===================== PAGES ===================== */}
        <section id="pages" style={{ background: 'linear-gradient(180deg, #fdfcf9 0%, #f8f2ea 100%)' }} className="pt-14 pb-16 scroll-mt-4">
          <main className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12 reveal-in">
            {(() => {
              // A PLATFORM is not a digitizer. `provider_name` was the last fallback, so a
    // book with no holding-library credit announced "digitized by Internet
    // Archive" — which IA did not do. Checked 2026-09-05: those items are patron
    // uploads (individual uploaders, `patron-library-collection`) with no
    // contributor or sponsor in IA's own metadata, so there is no library to
    // name. 966 of 41,848 live books fell through this way, 483 of them to IA.
    // Say less rather than credit the wrong institution: with no digitizer the
    // subtitle drops the clause entirely.
    const rawDigitizer = book.image_source?.digitized_by || book.image_source?.contributing_library;
    const providerPartner = book.image_source?.provider ? getPartnerByProvider(book.image_source.provider) : undefined;
    const digitizer = rawDigitizer
      || (providerPartner?.kind === 'platform' ? undefined : book.image_source?.provider_name);
              // Corpus editions (#4350): the page cards have no images of
              // their own, so CDLI witness-tablet photos stand in — cycled
              // across the grid, and named for what they are in the subtitle.
              const witnessFallbacks = !hasScans
                ? (book.cdli_witnesses || [])
                  .filter(w => w.has_photo && (w.thumbnail_url || w.photo_url))
                  .map(w => ({ src: (w.thumbnail_url || w.photo_url) as string, alt: `Tablet ${w.designation}` }))
                : [];
              const pagesSubtitle = !hasScans
                ? (witnessFallbacks.length > 0
                  ? t.textEditionWitnesses(witnessFallbacks.length)
                  : digitizer ? t.textEditionBy(digitizer) : t.textEdition)
                : digitizer
                  ? t.pagesDigitizedBy(digitizer)
                  : t.pagesInReadingOrder;
              const pagesEl = <BookPagesSection bookId={book.id} bookTitle={book.display_title || book.title} pages={clientPages} totalPageCount={totalPages} displayBrightness={(book as unknown as { display_brightness?: number }).display_brightness} overviewHref={embedPolicy.showBookOverviewLink ? `/book/${bookSlug}/overview` : undefined} readHref={embedPolicy.showBookOverviewLink ? `/book/${bookSlug}/read` : undefined} subtitle={pagesSubtitle} fallbackImages={witnessFallbacks.length > 0 ? witnessFallbacks : undefined} />;
              const membersOnlyUntil = (book as unknown as { members_only_until?: string }).members_only_until;
              if (membersOnlyUntil && new Date(membersOnlyUntil) > new Date()) {
                return <EarlyAccessGate membersOnlyUntil={membersOnlyUntil}>{pagesEl}</EarlyAccessGate>;
              }
              return pagesEl;
            })()}
          </main>
        </section>

        {/* ===================== ILLUSTRATIONS (masonry) ===================== */}
        {galleryPlates.length > 0 && (
          <section id="illustrations" style={{ background: 'linear-gradient(180deg, #fdfcf9 0%, #f8f2ea 100%)' }} className="border-t border-[#e6e0d3] py-14 scroll-mt-4">
            <div className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12 reveal-in">
              <h2 className="font-serif font-medium text-2xl md:text-[28px] mb-1" style={{ color: '#2b2620' }}>{t.illustrations}</h2>
              <p className="text-sm md:text-[15px] mb-6" style={{ color: '#8a8170' }}>{t.illustrationsNote}</p>
              <GalleryMasonry plates={galleryPlates} />
              {imageCount > galleryPlates.length && !isEmbedded && (
                <div className="mt-8 text-center">
                  {/* imageCount is counted at quality >= 0.7, the bar this section curates
                      to, but /gallery defaults to 0.5 — so "view all 141" opened a
                      page of 192. Carry the threshold so the destination matches the
                      promise. */}
                  <Link href={galleryHref(bookGalleryScope(book.id))} className="inline-flex items-center gap-2 px-6 py-2.5 bg-stone-900 text-white rounded-lg hover:bg-stone-800 transition-colors text-sm font-medium">
                    <Images className="w-4 h-4" />
                    {t.viewAllIllustrations(imageCount)}
                  </Link>
                </div>
              )}
            </div>
          </section>
        )}


        {/* ===================== PART OF THE COLLECTION (library/source) ===================== */}
        {librarySection && <div className="reveal-in"><BookLibrarySection data={librarySection} /></div>}

        {/* ===================== RELATED BOOKS ===================== */}
        {hasRelated && (
          <section id="related" style={{ background: 'linear-gradient(180deg, #fdfcf9 0%, #f8f2ea 100%)' }} className="py-14 border-t border-[#e6e0d3] scroll-mt-4">
            <div className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12 reveal-in">
              <h2 className="font-serif font-medium text-2xl md:text-[28px] mb-1" style={{ color: '#2b2620' }}>{t.relatedBooks}</h2>
              <p className="text-sm md:text-[15px] mb-5" style={{ color: '#8a8170' }}>{t.relatedBooksNote}</p>
              <BookSlider books={tagRelated as unknown as MiniBook[]} lang={lang} />
            </div>
          </section>
        )}

        {/* ===================== ARTICLES THAT QUOTE THIS BOOK ===================== */}
        {/* /articles is a global surface, refused on tenant hosts (tenant-global-paths.ts): same gate as the encyclopedia links */}
        {embedPolicy.showEncyclopediaLinks && !isEmbedded && <BookArticles refs={[book.id, book.slug, ...(((book as unknown as { slug_aliases?: string[] }).slug_aliases) || [])]} />}
      </>
    );
  }

  const summaryEntities = await summaryEntitiesP;

  return (
    <>
      <EmbedNavigationReporter book={book.slug || book.id} />
      {/* Schema.org JSON-LD for Google Scholar */}
      <SchemaOrgMetadata
        book={book}
        pageCount={totalPages}
        translatedCount={translatedCount}
        currentEdition={currentEdition}
      />
      {/* Dublin Core meta tags for library crawlers */}
      <DublinCoreMeta
        title={book.title}
        displayTitle={book.display_title}
        author={book.author}
        language={book.language}
        year={dcYear}
        description={book.ai_metadata?.description as string | undefined}
        categories={book.categories}
        keywords={(book as unknown as { subject_keywords?: string[] }).subject_keywords}
        publisher={book.dublin_core?.dc_publisher || book.image_source?.provider_name}
        rights={book.dublin_core?.dc_rights}
        identifier={`https://sourcelibrary.org/book/${book.slug || book.id}`}
        source={book.image_source?.source_url}
        pageCount={totalPages}
        doi={book.doi}
        ustcSn={(book as unknown as { ustc_sn?: string }).ustc_sn}
      />

      {/* Cross-book citation_reference meta tags + related books stream in separately */}

      {/* Book Info */}
      <div className="bg-gradient-to-b from-stone-800 to-stone-900 text-white">
        <div className="max-w-[1500px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
          <div className="flex flex-col sm:flex-row sm:items-start gap-6 sm:gap-8">
            {/* Thumbnail - clickable to change */}
            <div className="flex-shrink-0 flex justify-center sm:justify-start">
              <CoverImagePicker
                bookId={book.id}
                currentThumbnail={getBookThumbnailUrl(book as Parameters<typeof getBookThumbnailUrl>[0], 'display') ?? undefined}
                currentThumbnailBlob={getBookThumbnailUrl(book as Parameters<typeof getBookThumbnailUrl>[0], 'thumb') ?? undefined}
                bookTitle={book.display_title || book.title}
                bookAuthor={book.author}
                bookYear={shownPublished}
                pages={clientPages}
              />
            </div>

            {/* Details */}
            <div className="flex-1 text-center sm:text-left">
              {/* Bibliographic citation order (Paul Dijstelberge, BPH feedback):
                  author leads, then title, then impressum. The h1 stays on
                  title for SEO and visual hierarchy; author renders as the
                  eyebrow above it. See src/lib/byline.ts for "Unknown" rules. */}
              {(() => {
                const heroByline = getEffectiveByline(book);
                return (
                  <p className="text-base sm:text-lg text-stone-300 mb-1">
                    {heroByline.role === 'author' ? (
                      embedPolicy.enableBookCollectionNavigation && authorUrl(book.author, book.author_id) ? (
                        <Link href={authorUrl(book.author, book.author_id)!} className="hover:text-white transition-colors">
                          <AuthorName author={localizedAuthor(book, lang)} lang={lang} />
                        </Link>
                      ) : <AuthorName author={localizedAuthor(book, lang)} lang={lang} />
                    ) : heroByline.role === 'editor' ? (
                      <span>edited by <AuthorName author={heroByline.editor} lang={lang} /></span>
                    ) : <AuthorName author={localizedAuthor(book, lang)} lang={lang} />}
                    {heroByline.role === 'author' && heroByline.editor && (
                      <span className="text-stone-400 text-sm"> · edited by <AuthorName author={heroByline.editor} lang={lang} /></span>
                    )}
                  </p>
                );
              })()}
              {authorEntity && (
                <AuthorAuthority entity={authorEntity} />
              )}
              <h1 className="text-2xl sm:text-3xl font-serif font-bold break-words">{book.display_title || book.title}</h1>
              {book.display_title && book.title !== book.display_title && (
                <p className="text-stone-400 mt-1 italic text-sm sm:text-base">{book.title}</p>
              )}
              {/* Preview badge — a partial scan of a larger work. */}
              {book.preview && (
                <div className="mt-3">
                  <PreviewBadge
                    lang={lang}
                    className="px-3 py-1 bg-white/10 text-stone-200 rounded-full text-xs"
                  />
                </div>
              )}
              {/* Impressum: "Place: Publisher, Year" — same library-card
                  format as BphCatalogBrowser.formatImpressum so the book page
                  and catalogue rows line up. */}
              {(() => {
                const place = resolveImprintPlace(book)?.display; // family resolver, #4043
                const publisher = book.publisher?.trim();
                const year = shownPublished ?? '';
                const placePub = [place, publisher].filter(Boolean).join(': ');
                const impressum = [placePub, year].filter(Boolean).join(', ');
                if (!impressum) return null;
                return (
                  <p className="text-stone-300 mt-2 text-sm sm:text-base">{impressum}</p>
                );
              })()}

              {/* DOI badge */}
              {book.doi && (
                <a
                  href={`https://doi.org/${book.doi}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 mt-3 px-3 py-1 bg-white/10 hover:bg-white/20 text-stone-200 rounded-full text-xs font-mono transition-colors"
                >
                  DOI: {book.doi}
                </a>
              )}

              {/* Book metadata */}
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 sm:gap-6 mt-4 sm:mt-6 text-sm text-stone-400">
                {book.language && (
                  <div className="flex items-center gap-2" data-testid="language-metadata">
                    <Globe className="w-4 h-4" />
                    {book.language}
                  </div>
                )}
                {(book as unknown as { subject_keywords?: string[] }).subject_keywords && (book as unknown as { subject_keywords?: string[] }).subject_keywords!.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {(book as unknown as { subject_keywords?: string[] }).subject_keywords!.slice(0, 5).map((tag: string) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 text-xs bg-stone-700/50 text-stone-300 rounded-full"
                        title={tag}
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                {/* Calendar chip carries composition / translation dates that
                    enrich the plain print year shown in the impressum line above.
                    Skip the chip when there's no source_work_dates to add — the
                    print year alone is already in the impressum. */}
                {book.source_work_dates?.length ? (
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4" />
                    <span>
                      {book.source_work_dates.find(l => l.type === 'composition')
                        ? `${book.source_work_dates.find(l => l.type === 'composition')!.author || ''} ${localizeDateDisplay(book.source_work_dates.find(l => l.type === 'composition')!.date_display, lang)}`.trim()
                        : ''}
                      {book.source_work_dates.find(l => l.type === 'composition') && shownPublished
                        ? <span className="text-stone-500"> · {t.published.toLocaleLowerCase()} {localizePublished(shownPublished ?? '', lang)}</span>
                        : ''}
                      {!book.source_work_dates.find(l => l.type === 'composition') && book.source_work_dates.find(l => l.type === 'translation')
                        ? `${book.source_work_dates.find(l => l.type === 'translation')!.author || ''} ${translatedAbbr(lang)} ${localizeDateDisplay(book.source_work_dates.find(l => l.type === 'translation')!.date_display, lang)}`.trim()
                        : ''}
                    </span>
                  </div>
                ) : null}
                {/* "scans" rather than "pages": the count is of scanned
                    images (IIIF canvases — covers, blanks, endpapers
                    included). Bibliographic pagination ("[8] 240 [12] pp.")
                    will live in a separate field once curators capture it
                    per book. Paul Dijstelberge (BPH) flagged this — none
                    of the displayed page counts matched the real book. */}
                <div
                  className="flex items-center gap-2"
                  title={hasScans
                    ? 'Scanned images, including covers and blanks. Bibliographic pagination may differ.'
                    : t.textEditionTooltip}
                >
                  <FileText className="w-4 h-4" />
                  {hasScans ? `${totalPages} scans` : t.pagesOfText(totalPages)}
                </div>
                {/* human_read_count (#5048): reading visits by people, with pooled
                    proxies and crawlers removed, rebuilt nightly. NOT read_count,
                    the legacy counter inflated by proxy pools. Counting began
                    2026-07-29, so the figure is "since then" and undercounts
                    earlier reading; hidden at zero rather than showing "0 reads". */}
                {humanReads > 0 && (
                  <div
                    className="flex items-center gap-2"
                    title="Reading visits by people since 29 July 2026; crawlers and proxy traffic excluded."
                  >
                    <Eye className="w-4 h-4" />
                    {humanReads.toLocaleString('en-US')} {humanReads === 1 ? 'read' : 'reads'}
                  </div>
                )}
                {imageCount > 0 && (isEmbedded ? (
                  <div className="flex items-center gap-2">
                    <Images className="w-4 h-4" />
                    {imageCount} images
                  </div>
                ) : (
                  <Link
                    href={`/gallery?bookId=${book.id}`}
                    className="flex items-center gap-2 text-accent-gold hover:text-accent-gold transition-colors"
                    title="View identified images in gallery"
                  >
                    <Images className="w-4 h-4" />
                    {imageCount} images
                  </Link>
                ))}
              </div>

              {/* The Translation Card (#3881): when this book's work has a
                  clean, reviewed card, the card IS the first-translation
                  surface — one sentence + cited entries. One decision point:
                  card renders → legacy panel does not (no side-by-side
                  contradiction). No card / unclean card → exactly the legacy
                  render this page had before. */}
              {searchNotice && freshSearch ? (
                <TranslationSearchNotice
                  book={book}
                  search={freshSearch}
                  showExternalLinks={embedPolicy.showExternalLinks}
                />
              ) : translationCard && cardLabel(translationCard, book as { pages_translated?: number | null }) ? (
                <TranslationCardPanel
                  card={translationCard}
                  book={book as { pages_translated?: number | null }}
                  showExternalLinks={embedPolicy.showExternalLinks}
                />
              ) : (
                /* #2564/#2639: graded verdict + grounded evidence, with legacy fallback.
                    Renders the "First Translation" or "Existing translations" badge,
                    or null when neither applies. */
                <FirstTranslationEvidence
                  book={book as never}
                  showExternalLinks={embedPolicy.showExternalLinks}
                />
              )}

              {/* Dedication */}
              <div className="mt-3">
                <BookDedication bookId={book.id} dedication={(book as any).dedication || null} />
              </div>

              {/* Historical-translation notice — never let an old English
                  translation silently present as the source (#2395). Cross-link
                  to the held original is tenant-gated like RelatedEditions. */}
              {['modern-translation', 'period-translation'].includes((book as any).text_role) && (
                <Suspense fallback={null}>
                  <OriginalEditionNotice
                    textRole={(book as any).text_role}
                    originalEditionId={(book as any).original_edition_id ?? null}
                    originalInScan={(book as any).original_in_scan ?? false}
                    originalLanguage={(book as any).original_language ?? null}
                    language={(book as any).language ?? null}
                    year={Number((book as any).year || book.published) || null}
                    showCrossLink={embedPolicy.showRelatedEditions}
                  />
                </Suspense>
              )}

              {/* Sibling-edition routing (#3033) — an effectively-untranslated
                  edition of a work we hold translated should point the reader
                  at the translated sibling, not read as a dead end. Skipped for
                  books that are themselves English translations (they're
                  already readable). Tenant-gated like RelatedEditions. */}
              {embedPolicy.showRelatedEditions &&
                (book as any).work_id &&
                totalPages > 0 &&
                // Effectively untranslated: stamped below `translating` and not
                // an English original, or (unstamped) under 5% of pages.
                (verdict !== null
                  ? verdict === 'none' && translationRung !== 'translating'
                  : translatedCount / totalPages < 0.05) &&
                !['modern-translation', 'period-translation'].includes((book as any).text_role) && (
                  <Suspense fallback={null}>
                    <TranslatedSiblingNotice
                      bookId={book.id}
                      workId={(book as any).work_id}
                      showCrossLink={embedPolicy.showRelatedEditions}
                    />
                  </Suspense>
                )}

              {/* Read This Book — first chapter > endpaper-skip fallback */}
              {embedPolicy.showBookReadCta && (() => {
                if (pages.length === 0) return null;
                const bookSlug = book.slug || book.id;
                const { readLabel, lpRead } = readLinks(book);
                // Prefer the first chapter's starting page. Route through the
                // resilient page-number redirect (/page-number/<n>) rather than a
                // stored pageId: ~716 books have a stale chapters[0].pageId (pages
                // were re-imported/re-IDed) and a stale pageId 404s. The
                // page-number route resolves to the nearest current page
                // (see src/lib/page-number-resolve.ts), so the CTA always lands.
                const firstChapterPageNumber = book.chapters?.length
                  ? (book.chapters as { pageNumber?: number }[])[0]?.pageNumber
                  : null;
                if (typeof firstChapterPageNumber === 'number') {
                  return (
                    <div className="mt-5">
                      <Link
                        href={lpRead(pageNumberHref(bookSlug, firstChapterPageNumber, pageIdByNumber))}
                        data-track-event="read_book_click" data-track-source="front_text" data-track-book={book.id}
                        className="inline-flex items-center gap-2.5 px-6 py-3 bg-accent-rust hover:bg-accent-rust/90 text-white font-medium rounded-lg transition-colors text-base"
                      >
                        <BookOpen className="w-5 h-5" />
                        {readLabel}
                      </Link>
                    </div>
                  );
                }
                // No chapters: skip endpapers (2-4 blank pages before title page).
                const skipTo = totalPages >= 20 ? 4 : totalPages >= 10 ? 2 : 0;
                const readPage = pages[skipTo] || pages[0];
                return (
                  <div className="mt-5">
                    <Link
                      href={lpRead(`/book/${bookSlug}/page/${readPage.id}`)}
                      data-track-event="read_book_click" data-track-source="front_text" data-track-book={book.id}
                      className="inline-flex items-center gap-2.5 px-6 py-3 bg-accent-rust hover:bg-accent-rust/90 text-white font-medium rounded-lg transition-colors text-base"
                    >
                      <BookOpen className="w-5 h-5" />
                      {readLabel}
                    </Link>
                  </div>
                );
              })()}

              {/* Actions */}
              <div className="flex flex-col items-center sm:items-start gap-3 mt-5 text-sm">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3">
                  {/* Publish — admin only */}
                  <AuthCheck role="admin">
                    {isComplete ? (
                      <PublishEditionButton
                        bookId={book.id}
                        bookTitle={book.display_title || book.title}
                        translatedCount={translatedCount}
                        totalPages={pages.length}
                        currentEdition={currentEdition}
                      />
                    ) : (
                      <span className="flex items-center gap-1.5 px-3 py-1.5 text-stone-500 cursor-not-allowed" title="Complete OCR, translation & summary first">
                        <BookMarked className="w-4 h-4" />
                        <span className="opacity-60">Publish</span>
                      </span>
                    )}
                  </AuthCheck>

                  {/* Utility actions */}
                  <div className="flex items-center gap-1 rounded-lg bg-white/5 px-1 py-0.5">
                    <CiteButton
                      bookId={book.slug || book.id}
                      title={book.title}
                      displayTitle={book.display_title}
                      author={book.author}
                      year={shownPublished}
                      publisher={book.publisher}
                      placePublished={resolveImprintPlace(book)?.display}
                      format={book.format}
                      ustcId={citableUstcId(book) ?? undefined}
                      language={book.language}
                      doi={book.doi}
                      holdingLibrary={book.image_source?.contributing_library}
                      shelfmark={book.image_source?.shelfmark}
                      editionVersion={currentEdition?.version}
                      tenantSlug={tenantSlug || undefined}
                      className="text-stone-300 hover:text-white hover:bg-white/10"
                    />
                    <DownloadButton
                      bookId={book.id}
                      bookTitle={book.display_title || book.title}
                      hasTranslations={hasTranslations}
                      hasOcr={hasOcr}
                      hasImages={pages.length > 0}
                      imageRestricted={imageRestricted}
                      imageAccess={imageAccess}
                      bookTenantId={book.tenantId}
                      variant="header"
                    />
                    <BookShare
                      bookId={book.slug || book.id}
                      title={book.display_title || book.title}
                      author={book.author || ''}
                      year={shownPublished}
                      doi={book.doi}
                      tenantSlug={tenantSlug || undefined}
                      className="text-stone-300 hover:text-white hover:bg-white/10"
                    />
                    <span className="hidden sm:block w-px h-5 bg-white/10 mx-1" />
                    <div className="flex items-center gap-2.5 px-2 py-1.5">
                      <BookAnalytics bookId={book.id} className="text-stone-300" />
                      <LikeButton
                        targetType="book"
                        targetId={book.id}
                        size="sm"
                        showCount={true}
                        className="text-stone-300"
                      />
                    </div>
                  </div>
                </div>

                {/* Search — separate line */}
                <SearchPanel bookId={book.id} />
              </div>

              {/* Bibliographic Info (includes related editions, attribution) */}
              <BibliographicInfo
                book={book}
                pagesCount={totalPages}
                hasTranslations={translatedCount > 0}
                showTranslationMethodologyLink={embedPolicy.showTranslationMethodologyLink}
                showExternalLinks={embedPolicy.showExternalLinks}
              >
                {embedPolicy.showRelatedEditions && (book as unknown as { work_id?: string }).work_id && (
                  <Suspense fallback={null}>
                    <RelatedEditions
                      bookId={book.id}
                      workId={(book as unknown as { work_id?: string }).work_id!}
                      language={(book as unknown as { language?: string }).language}
                      editionKey={(book as unknown as { edition_key?: string }).edition_key}
                      editionKeyQuality={(book as unknown as { edition_key_quality?: string }).edition_key_quality}
                    />
                  </Suspense>
                )}
                {embedPolicy.showIndexCatalogStatus && (
                  <Suspense fallback={null}>
                    <IndexCatalogChip
                      bookIds={[(book as unknown as { _id?: string })._id, book.id]}
                      authorEntityId={(book as unknown as { author_entity_id?: string }).author_entity_id ?? null}
                    />
                  </Suspense>
                )}
              </BibliographicInfo>

              {/* BPH catalogue record — side-loaded from Supabase bph_works when
                  this book has a catalogue key. Two key formats:
                  - Printed books: numeric UBN in dublin_core.dc_identifier
                  - Allard Pierson IIIF manuscripts: PH-shelfmark in
                    image_source.shelfmark (e.g. "PH441") — backfilled into
                    bph_works.ubn by scripts/backfill-bph-allard-pierson.mjs */}
              {(() => {
                const dc = (book as { dublin_core?: { dc_identifier?: unknown } }).dublin_core?.dc_identifier;
                const numericUbn = typeof dc === 'string' && /^\d+$/.test(dc)
                  ? dc
                  : Array.isArray(dc) ? dc.find((v): v is string => typeof v === 'string' && /^\d+$/.test(v)) : null;
                const apShelfmark = (book as { image_source?: { shelfmark?: unknown } }).image_source?.shelfmark;
                const apKey = typeof apShelfmark === 'string' && /^PH/.test(apShelfmark.trim()) ? apShelfmark.trim() : null;
                const ubn = numericUbn || apKey;
                if (!ubn) return null;
                return (
                  <Suspense fallback={null}>
                    <BphCatalogueRecord ubn={ubn} />
                  </Suspense>
                );
              })()}

              {/* Cross-reference: artworks by this author (pre-computed).
                  Hidden in embed mode — the pre-computed data is not tenant-filtered,
                  so it can include artworks/books from other tenants. */}
              {embedPolicy.showAuthorCrossReference && (book as any).author_cross_ref && (
                <AuthorCrossReference
                  author={book.author}
                  authorId={book.author_id}
                  crossRef={(book as any).author_cross_ref}
                  context="book"
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Clean break between dark header and light content */}
      <div className="h-px bg-stone-200" />

      {/* Book Summary */}
      {(() => {
        return (
          <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
            {/* The whole "About This Book" card is hidden when the visitor
                has scholar mode on (see EmbedUserMenu). Categories are
                AI-assigned, the prose is generated, and the empty states
                are meta-commentary about the AI pipeline — none of it
                belongs on a stripped-down bibliographic page. */}
            <AISection className="card p-6">
              <h2 className="text-lg font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>About This Book</h2>
              {showProposedBanner && (
                <div className="mb-4 text-xs font-medium rounded px-3 py-2" style={{ background: 'rgba(63,185,80,0.12)', color: '#3fb950', border: '1px solid rgba(63,185,80,0.35)' }}>
                  Previewing the proposed summary (not yet live). Remove <code>?summary=proposed</code> from the URL to see the current version.
                </div>
              )}

              {hasSummary ? (
                <>
                  <div className="prose-content max-w-none">
                    {summaryText!.split('\n\n').map((paragraph: string, i: number) => (
                      <p key={i} className="mb-4 last:mb-0">
                        {linkEntities(paragraph, embedPolicy.showEncyclopediaLinks ? summaryEntities : [])}
                      </p>
                    ))}
                  </div>
                  {hasTranslations && (
                    <AISection kind="reading-guide">
                      <ExpandableGuide bookId={book.id} detailedSummary={bookSummaryObj?.detailed || bookSummaryObj?.abstract} />
                    </AISection>
                  )}
                </>
              ) : hasTranslations || translatedCount > 0 ? (
                // A book part-way up the ladder is not "No translation yet" —
                // that branch is for a book with no translated page at all.
                <p className="text-stone-500 text-sm">
                  No summary yet.{' '}
                  <FeedbackWidget
                    className="text-accent-rust hover:text-accent-gold-dark transition-colors underline underline-offset-2"
                    label="Request one"
                    initialMessage={`I'd like a summary generated for: ${book.display_title || book.title}`}
                  />
                </p>
              ) : (
                <p className="text-stone-500 text-sm">
                  No translation yet.{' '}
                  <FeedbackWidget
                    className="text-accent-rust hover:text-accent-gold-dark transition-colors underline underline-offset-2"
                    label="Request one"
                    initialMessage={`I'd like this book translated: ${book.display_title || book.title}`}
                  />
                </p>
              )}
            </AISection>

            {/* Chapters & Sections */}
            {book.chapters?.length ? (
              <ChaptersDropdown
                chapters={book.chapters as { title: string; titleEn?: string; pageNumber: number; level: number }[]}
                bookSlug={book.slug || book.id}
              />
            ) : null}

            {/* Editions Panel */}
            {book.editions?.length ? (
              <EditionsPanel
                bookId={book.id}
                editions={book.editions as TranslationEdition[]}
              />
            ) : null}

            {/* Index — tiered with filter */}
            {(() => {
              const allEntries = (book as unknown as { index?: { entries?: Array<{ term: string; pages: number[]; type: 'vocab' | 'term' | 'keyword' }> } }).index?.entries;
              if (!allEntries || allEntries.length === 0) return null;

              // Drop hapax (single-mention) entries server-side to keep serialization small
              const entries = allEntries.filter(e => e.pages.length >= 2);
              if (entries.length === 0) return null;

              return (
                <BookIndex
                  entries={entries}
                  pageIdByNumber={pageIdByNumber}
                  bookSlug={book.slug || book.id}
                  totalPages={pages.length}
                  isEmbedded={!embedPolicy.enableBookIndexNavigation}
                />
              );
            })()}

            {/* Gallery Images Preview — per-book strip is safe in embed mode
                (every row is filtered by book_id, so tenant books only surface
                their own images). The cross-book tenant-home gallery on
                SharedLibraryView still respects showGalleryImages. */}
            {galleryImages.length > 0 && (
              <div className="card p-6 mt-6">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Illustrations
                    <span className="text-sm font-normal text-stone-400 ml-2">{imageCount}</span>
                  </h2>
                  {/* The gallery has no embed route: from a partner frame it would open sourcelibrary.org. */}
                  {!isEmbedded && (
                    <Link
                      href={`/gallery?bookId=${book.id}`}
                      className="text-sm text-accent-rust hover:text-accent-gold-dark transition-colors"
                    >
                      View All &rarr;
                    </Link>
                  )}
                </div>
                <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 scrollbar-thin">
                  {galleryImages.map((img) => {
                    const src = img.extracted_url || img.thumbnail_url || img.image_url;
                    if (!src) return null;
                    const pageId = img.id.match(/^(.+)[:\-]\d+$/)?.[1];
                    const href = pageId
                      ? `${embedPathPrefix}/book/${book.slug || book.id}/page/${pageId}`
                      : isEmbedded ? null : `/gallery/image/${img.id}`;
                    if (!href) return null;
                    return (
                      <Link
                        key={img.id}
                        href={href}
                        className="flex-shrink-0 group"
                      >
                        <div className="w-28 h-28 sm:w-36 sm:h-36 rounded-lg overflow-hidden bg-stone-100 border border-stone-200 group-hover:border-accent-rust/40 transition-colors">
                          <img
                            src={src}
                            alt={img.description || 'Illustration'}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            loading="lazy"
                          />
                        </div>
                        {img.type && (
                          <p className="text-[10px] text-stone-400 mt-1 text-center truncate w-28 sm:w-36">{img.type}</p>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Collections — removed pending redesign; see #1910 */}

            {/* Related Books — pre-computed, zero extra queries */}
            {embedPolicy.showBookRelatedBooks && book.related_books && (book.related_books.direct?.length > 0 || book.related_books.shared?.length > 0) && (
              <RelatedBooks relatedBooks={book.related_books} />
            )}
          </div>
        );
      })()}

      {/* Stats + Pages Grid */}
      <main className="max-w-[1500px] mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-6">
        {/* Overview link — Pages heading is rendered by PagesGrid.
            Hidden in embed mode: it points at the tenant-agnostic
            /book/<slug>/overview route, which has no /embed/<tenant>/...
            counterpart. Following it from a partner iframe would navigate
            the frame to the global site and hit X-Frame-Options: DENY. */}
        {pages.length > 0 && embedPolicy.showBookOverviewLink && (
          <div className="flex items-center justify-end">
            <Link
              href={`/book/${book.slug || book.id}/overview`}
              className="text-sm text-stone-400 hover:text-accent-gold transition-colors flex items-center gap-1.5"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="opacity-70">
                <rect x="1" y="1" width="5" height="5" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
                <rect x="8" y="1" width="5" height="5" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
                <rect x="1" y="8" width="5" height="5" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
                <rect x="8" y="8" width="5" height="5" rx="0.5" stroke="currentColor" strokeWidth="1.2" />
              </svg>
              Overview
            </Link>
          </div>
        )}
        {(() => {
          const membersOnlyUntil = (book as unknown as { members_only_until?: string }).members_only_until;
          if (membersOnlyUntil && new Date(membersOnlyUntil) > new Date()) {
            return (
              <EarlyAccessGate membersOnlyUntil={membersOnlyUntil}>
                <BookPagesSection bookId={book.id} bookPath={book.slug || book.id} bookTitle={book.display_title || book.title} pages={clientPages} totalPageCount={book.pages_count || pages.length} displayBrightness={(book as unknown as { display_brightness?: number }).display_brightness} />
              </EarlyAccessGate>
            );
          }
          return <BookPagesSection bookId={book.id} bookPath={book.slug || book.id} bookTitle={book.display_title || book.title} pages={clientPages} totalPageCount={book.pages_count || pages.length} displayBrightness={(book as unknown as { display_brightness?: number }).display_brightness} />;
        })()}
        <AuthCheck role="inner_circle">
          <BookHistory bookId={book.id} />
        </AuthCheck>
      </main>
    </>
  );
}

export default async function BookDetailPage({ params, tenantContext, previewProposed = false, allowHidden = false, lang = 'en' }: PageProps) {
  const { id } = await params;
  const ctx = tenantContext ?? null;
  const embedPolicy = getEmbedUiPolicy(ctx);
  const isEmbedded = ctx?.isEmbedded ?? false;
  const tenantId = ctx?.id ?? undefined;
  const tenantSlug = ctx?.slug ?? '';
  // On /embed/<tenant>/… the URL bar shows the embed namespace, and a server-built
  // link that drops it leaves the partner's frame for the global reader (EFM,
  // 2026-10-29: illustration links opened Reader2C inside the Embassy iframe).
  // On a tenant subdomain the proxy hides the prefix, so it stays empty there.
  const embedPathPrefix = isEmbedded && ctx?.source === 'embed-path' && tenantSlug ? `/embed/${tenantSlug}` : '';
  // A partner's frame gets the v2 book page whether it arrives as /embed/<tenant>/… or on the
  // partner's subdomain (bph.sourcelibrary.org), which the proxy rewrites without the prefix.
  const partnerV2 = isEmbedded && !!tenantSlug && (ctx?.source === 'embed-path' || ctx?.source === 'subdomain');

  // Existence + tenant-match check BEFORE streaming. notFound() called from
  // inside the Suspense boundary below renders the not-found UI but leaves the
  // response status at 200 because headers were already flushed. Doing the
  // check up here lets Next.js return a real 404 status. Both calls go through
  // getCachedBookLookup so this is "free" — the streaming child reuses the
  // cached result.
  //
  // Distinguish "book doesn't exist" (null → notFound()) from "fetch failed"
  // (throw → bubble to error.tsx, status 500, friendly retry UI). The earlier
  // .catch(() => null) lumped both into 404, which logged transient Atlas
  // blips as permanent not_found_reports. getBookForMetadata already retries
  // once internally on transient errors.
  const earlyBook = await getBookForMetadata(id, tenantId, tenantSlug);
  if (!earlyBook) {
    // Two dead links whose target is certain (#102). Main site only: a partner
    // frame or host keeps its 404 (the keeper lookup is not tenant-scoped). Both
    // run only on this already-missing branch.
    if (!isEmbedded && !tenantId && !previewProposed) {
      const localePrefix = lang !== 'en' ? `/${lang}` : '';
      // (1) A slug or id with pasted text after it (`…al-majriti.`, `…kircher)의`):
      // the book it names, only when the front is exactly a live book's slug, id
      // or alias.
      const front = slugBeforePastedText(id);
      if (front) {
        const named = await getBookForMetadata(front, tenantId, tenantSlug);
        const namedSlug = (named as { slug?: string } | null)?.slug;
        if (named && namedSlug && !isHiddenBook(named)) {
          permanentRedirect(`${localePrefix}/book/${namedSlug}`);
        }
      }
      // (2) A duplicate that dedup DELETED (#2209 moved 1,483 twins to
      // deleted_books): the copy it kept, named in the deletion record.
      const kept = await findDeletedDuplicateKeeper(await getReadDb(), [id]).catch(() => null);
      if (kept) {
        permanentRedirect(kept.artworkSlug ? `/artwork/${kept.artworkSlug}` : `${localePrefix}/book/${kept.slug}`);
      }
    }
    notFound();
  }

  // Hidden books (visible:false) 404 on the public route. allowHidden is set
  // only by the dynamic, editor-gated /book/[id]/preview route. Gating here
  // (not on a session check) keeps the public route statically cacheable.
  if (isHiddenBook(earlyBook) && !allowHidden) {
    // A hidden DUPLICATE sends readers to the copy dedup kept (#5029) instead of
    // dead-ending. The lookup runs only on this already-hidden branch, so the
    // canonical path pays nothing.
    if (!previewProposed) {
      const hiddenId = (earlyBook as { id?: string }).id ?? id;
      const keeper = await findVisibleDuplicateKeeper(await getReadDb(), hiddenId, ctx);
      if (keeper && !isEmbedded) {
        permanentRedirect(
          keeper.artworkSlug ? `/artwork/${keeper.artworkSlug}`
            : lang !== 'en' ? `/${lang}/book/${keeper.slug}`
            : `/book/${keeper.slug}`,
        );
      }
      // Embedded, the target stays inside the partner's frame (EFM's Atalanta
      // Fugiens 404'd on the Embassy site, #7702). The keeper already passed the
      // tenant's admission rule; there is no embed /artwork route, so an artwork
      // keeper keeps the 404. A 307, not a 308: a partner may yet restore its own
      // copy, and a browser would cache a permanent redirect away from it.
      if (keeper && isEmbedded && !keeper.artworkSlug) {
        redirect(`${embedPathPrefix}/book/${keeper.slug}`);
      }
    }
    notFound();
  }

  // Artworks have their own canonical route. /book/<slug> renders them too
  // (BookInfo branches to <ArtworkInfo> on resource_type), so every artwork had
  // TWO fully-rendering URLs, each emitting a self-referential canonical — the
  // duplicate-content shape Google penalises. Send the /book form to /artwork.
  //
  // Deliberately NOT applied when embedded: `/embed/[tenant]/book/[slug]` re-exports
  // this component, and there is no `/embed/[tenant]/artwork` route — redirecting a
  // partner subdomain's reader out of its embed shell breaks the tenant lockdown.
  // Editor preview routes (previewProposed/allowHidden) are excluded for the same
  // reason: /artwork has no preview twin, so a redirect would 404 the editor.
  // A localized URL is a PROMISE that the page is in that language. A book with
  // no Spanish edition has no Spanish page — send the reader to the English one
  // rather than dressing an English record in a Spanish address and declaring it
  // to Google as the Spanish version (which is what ~37.7K of these URLs did).
  //
  // Enforced HERE, at the route, so no card, slider or hand-written link can
  // mint one by forgetting. Link sites still point straight at /book/… for
  // these books, to save the hop — but they are an optimization, not the rule.
  //
  // 307, not 308: the condition is temporary by construction. The day the book
  // is translated its /es URL must start working, and a 308 would sit poisoned
  // in browser caches. The ISR entry self-heals within its revalidate window.
  //
  // `hasLocalizedEdition` returns null when the payload cannot answer. Since
  // #4166 the Supabase catalog fast-path carries both inputs, so this rarely
  // fires — keep it anyway, for payloads that predate the column or come from
  // a narrower select. Ask Atlas then, and on a failed lookup do NOTHING:
  // reading absence as "no
  // Spanish edition" would redirect a genuinely Spanish book away.
  if (lang !== 'en') {
    const canonicalSlug = (earlyBook as { slug?: string }).slug;
    let hasEdition = hasLocalizedEdition(earlyBook as unknown as Record<string, unknown>, lang);
    if (hasEdition === null) {
      const bookId = (earlyBook as { id?: string }).id ?? id;
      const doc = await getReadDb()
        .then((db) => db.collection('books').findOne(
          { id: bookId },
          // BOTH inputs, always: a book can be in Spanish by translation
          // (the counter) or by having been written in it (`language`).
          // Projecting only the counter reads every Spanish original as
          // "no Spanish edition" and 307s it away.
          { projection: { _id: 0, pages_translated_es: 1, language: 1 }, maxTimeMS: 3000 },
        ))
        .catch(() => null);
      // A doc we READ with the counter explicitly projected is authoritative:
      // the field being absent there means the book has no Spanish pages, not
      // that we could not tell. Only a failed lookup (doc === null) stays
      // unknown. Getting this backwards makes the gate silently never fire.
      hasEdition = doc ? (hasLocalizedEdition(doc as unknown as Record<string, unknown>, lang) ?? false) : null;
    }
    // `?lang=` keeps the header in the reader's language on the English page (#6938).
    // Locales with a book page for every book (/es, /zh since #7496) keep the twin:
    // title, summary, contents and buttons in the language, the text labelled as
    // English, and the metadata names the English page as canonical with no hreflang
    // pair, so Google is never told it is that language's edition (the ~37.7K-URL
    // problem above). /la and /nl still send a book not written in them away.
    if (hasEdition === false && !hasBookPageForEveryBook(lang)) redirect(`/book/${canonicalSlug || id}?lang=${lang}`);

    // The proxy canonicalises /book/<id> → /book/<slug>, but its matcher is
    // English-only (`^/book/([^/]+)$`), so the localized twin does it here. Safe
    // on a streamed page only because nothing has rendered yet — redirect() is a
    // no-op after the first flush (#4036).
    if (canonicalSlug && id !== canonicalSlug) permanentRedirect(`/${lang}/book/${canonicalSlug}`);
  }

  if (!isEmbedded && !previewProposed && !allowHidden) {
    const artSlug = artworkRedirectSlug(earlyBook as unknown as { content_type?: string; resource_type?: string; slug?: string });
    // 308, not 307: this is a canonicalization, so search engines must transfer
    // authority to /artwork rather than keep indexing both. redirect() defaults to
    // a temporary 307, which consolidates nothing — the whole point of the change.
    if (artSlug) permanentRedirect(`/artwork/${artSlug}`);

    // A slug that was RENAMED keeps working through `slug_aliases`
    // (findBookByIdOrSlug resolves them on its miss path), but until now it kept
    // working at the OLD address: the proxy only sends a /book/<segment> to the
    // book-slug resolver when `looksLikeBookId(segment)` is true, and that is
    // false for every slug-shaped segment — which is every alias a slug repair
    // creates. So the ~276 books renamed by earlier sweeps, and the 112 renamed
    // by #4389, each had two live URLs emitting self-referential canonicals.
    // Confirmed against production before the change: /book/1-10, a real alias
    // on a real book, returned 200 rather than a redirect.
    // The redirect belongs here rather than in the proxy because deciding it
    // needs the resolved book, and the proxy would have to pay a DB lookup on
    // every book page view to learn what one string compare answers here.
    //
    // 308, for the same reason as the artwork case above: this is a permanent
    // canonicalisation and search engines must move authority to the new URL.
    // Costs one string comparison on the canonical path, where it is false.
    // Localized twins are handled by their own branch above (307/308 there).
    //
    // The shape guard is a loop guard: a slug carrying a character that the
    // router re-encodes would never compare equal to the incoming segment, so
    // the redirect would fire again on its own target. Only redirect TO a
    // segment that survives a round trip unchanged.
    if (lang === 'en') {
      const canonicalSlug = (earlyBook as { slug?: string }).slug;
      if (canonicalSlug && id !== canonicalSlug && /^[a-z0-9][a-z0-9._~-]*$/i.test(canonicalSlug)) {
        permanentRedirect(`/book/${canonicalSlug}`);
      }
    }
  }

  // Start the related rail's catalogue queries now, from the catalogue row, instead of after
  // BookInfo's Mongo reads (#929). Only where BookInfo renders the rail: printed books and
  // manuscripts with pages, with the rail on (text editions and artworks return before it).
  // BookInfo keeps them only if the full book gives the same inputs.
  {
    const b = earlyBook as unknown as { content_type?: string; resource_type?: string; pages_count?: number };
    const visualArt = b.resource_type && b.resource_type !== 'printed_book' && b.resource_type !== 'manuscript';
    if (embedPolicy.showBookRelatedBooks && b.content_type !== 'text' && !visualArt && (b.pages_count ?? 0) > 0) {
      relatedPoolsFor(earlyBook as unknown as Record<string, unknown>);
    }
  }

  // Main site in English only: a reading room must not link to the whole library.
  const assistantGuide = !ctx && lang === 'en'
    ? bookAssistantGuide(
        earlyBook as unknown as { id?: string; slug?: string; pages_count?: number },
        (earlyBook as { _id?: { toString(): string } })._id?.toString() ?? id,
      )
    : null;

  return (
    <div className={isEmbedded ? "" : "min-h-screen bg-cream"} lang={lang === 'en' ? undefined : lang}>
      {assistantGuide && <p className="sr-only">{assistantGuide}</p>}
      {/* Sends a carried `?lang=xx` on to the `/xx` edition when this book has
          one, and sweeps the retired reading-language localStorage key. The
          language of a page is in its URL; nothing is recorded. See
          src/lib/reading-language.ts. */}
      {lang === 'en' && (
        <ReadingLanguagePreference
          editions={PREFIXED_LOCALES.filter((l) => hasLocalizedEdition(earlyBook as unknown as Record<string, unknown>, l) === true)}
        />
      )}
      {!isEmbedded && <ConditionalSiteHeader variant="dark" />}

      {/* Tenant reading rooms (EFM/BPH iframe + subdomains) get a breadcrumb
          back to the full catalogue. Rendered outside the Suspense boundary so
          it appears immediately and on every book layout — printed, artwork,
          and text reader alike. */}
      {isEmbedded && <CatalogueBreadcrumb />}

      {/* Book content streams in */}
      <Suspense fallback={
        <>
          <BookInfoSkeleton />
          <main className="max-w-[1500px] mx-auto px-4 sm:px-6 lg:px-8 py-12">
            <h2 className="text-xl font-semibold text-stone-900 mb-6">{BOOK_STRINGS[lang].pagesHeading}</h2>
            <PagesGridSkeleton />
          </main>
        </>
      }>
        <BookInfo id={id} tenantId={tenantId} tenantSlug={tenantSlug} embedPolicy={embedPolicy} isEmbedded={isEmbedded} embedPathPrefix={embedPathPrefix} partnerV2={partnerV2} previewProposed={previewProposed} allowHidden={allowHidden} lang={lang} />
      </Suspense>
      {!isEmbedded && (
        <SignUpCTA
          bgImageUrl="https://images.sourcelibrary.org/artwork/woman-of-the-apocalypse-hortus-deliciarum.jpg"
          bgAttribution={{ text: 'Woman of the Apocalypse, Hortus Deliciarum (12th c.)', href: '/collections/visions-ecstasies' }}
          lang={lang}
        />
      )}
    </div>
  );
}
