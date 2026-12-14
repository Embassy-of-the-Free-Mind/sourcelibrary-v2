import { notFound, permanentRedirect, redirect } from 'next/navigation';
import { primeHuntPayloads } from '@/lib/hunt-payloads';
import { getReadDb } from '@/lib/mongodb';
import { findBookForTenant } from '@/lib/tenant-catalog-books';
import { getTenantContext } from '@/lib/tenant-context';
import type { Book, Page } from '@/lib/types';
import Reader2C from '@/components/reader-v2/Reader2C';
import EmbedNavigationReporter from '@/components/embed/EmbedNavigationReporter';
import HymnPlayer from '@/components/book/HymnPlayer';
import { isHiddenBook } from '@/lib/book-access';
import { getTranscriptionsForPage } from '@/lib/music-transcriptions';
import { jsonLdHtml } from '@/lib/json-ld';
import { buildPageJsonLd } from '@/lib/page-json-ld';
import { readerPageIndexable } from '@/lib/single-page-crawlers';
import { generateCitations, translationWrittenAt } from '@/lib/citation';
import { markPageForReader } from '@/lib/provenance';
import { serveEnglishOriginalPage } from '@/lib/english-original-text';
import { findFacingPartner } from '@/lib/facing-translation';
import { meteredReaderEnabled, gateLeafText } from '@/lib/free-preview';
import { localePath, type Locale } from '@/lib/locale-path';
import { READER_STRINGS } from '@/lib/book-i18n';
import { localizedTitle } from '@/lib/localized';
import { aldineVariables } from '@/lib/fonts/aldine';
import { isAldineFount } from '@/lib/fonts/aldine-fount';
import { READER_PAGE_PROJECTION, withoutTextLayer } from '@/lib/reader-page-projection';
import { loadReaderTextLayers, applyReaderTextLayer } from '@/lib/reader-text-layer';
import { getQualityWarnings } from '@/lib/book-warnings';
import { getScanGaps } from '@/lib/scan-gaps';
import { getPrintedNumbers } from '@/lib/printed-numbers';
import { IMPRINT_PLACE_PROJECTION } from '@/lib/imprint';
import { USTC_CITATION_PROJECTION } from '@/lib/ustc-citation';
import { ocrMeasure } from '@/lib/ocr-measure';
import { getPageReportStatuses } from '@/lib/page-report-status';
import { getRepeatKeeperId, getSplitLeafId, isArchivedSplit } from '../page-data';
import { readerPageListFilter, isReaderListedPage, resolveRepeatKeepers, mapChapterPageIds, REPEAT_KEEPER_PROJECTION } from '@/lib/reader-pages';

// ISR: 24h background revalidation. Pipeline also calls /api/admin/revalidate-book for immediate updates.
export const revalidate = 86400;

// robots and canonical come from this route's layout.tsx generateMetadata, which
// asks readerPageSeo (src/lib/single-page-crawlers.ts). Since 2026-12-03 no search
// engine keeps single pages (SEARCH_ENGINES_KEPT_ON_PAGES is empty): a highlight page
// (#1158) is `index, follow` and names itself; every other reader page is `noindex,
// follow` and names its book's front page (/book/<slug>). Reader URLs outnumber book
// URLs ~100:1 and Google crawls only ~150-250 HTML pages a day here.
// `seo_indexable` does not affect metadata (#3755, #78).

interface PageProps {
  params: Promise<{ id: string; pageId: string }>;
}

// Book projection: only fields needed by the reader
const BOOK_NAV_PROJECTION = {
  _id: 0, id: 1, slug: 1, title: 1, display_title: 1,
  // The one language-keyed map: the reader header shows `localized.<lang>.title`
  // and the chapter dropdown `localized.<lang>.chapters`. Leaving it out of this
  // projection is why the Spanish reader showed a German title over Spanish text.
  localized: 1,
  // Gates whether this book may have a localized reader URL at all — see the
  // redirect below. Always read from Atlas here, so it can never be absent.
  pages_translated_es: 1,
  // Opens the 中文 pane on /zh for a book with a Chinese edition (#7537).
  pages_translated_zh: 1,
  author: 1, published: 1, language: 1, doi: 1, chapters: 1,
  // English edition? Then an English leaf serves its transcription, not the
  // stored English-to-English rewording (#7100).
  'translation_state.english_original': 1, facing_translation: 1,
  cdli_witnesses: 1, etcsl_id: 1, visible: 1,
  // The copy clause of the citation panel (#4360): which library's physical
  // copy the scan shows, and its shelfmark there. Sub-paths only — the full
  // image_source carries license/attribution baggage the reader doesn't use.
  // The top-level twins are legacy sprawl 3,860 live books still rely on
  // (consolidation: #4361); resolveHoldingCopy reads both.
  'image_source.contributing_library': 1, 'image_source.shelfmark': 1,
  contributing_library: 1, shelfmark: 1,
  // The rest of what src/lib/citation.ts reads: the original's imprint, the
  // published edition (DOI, version, date) and when the translation was written.
  // Not pages_translated: the reader opens its panes by it (ocrByDefault in Reader2C).
  ...IMPRINT_PLACE_PROJECTION, publisher: 1, format: 1, ustc_id: 1, ...USTC_CITATION_PROJECTION,
  content_type: 1, resource_type: 1, 'field_provenance.display_title': 1,
  last_translation_at: 1, original_language: 1,
  'editions.status': 1, 'editions.doi': 1, 'editions.version': 1, 'editions.published_at': 1,
  // Metered reader (#4357): isPageFree() needs the book's page total.
  pages_count: 1,
};

/**
 * `hrefPrefix`: the namespace an embedded reader lives under (`/embed/<tenant>`
 * or `/rooms/<slug>`). The client reader routes its own links through
 * useEmbedHref, but the server-rendered screen-reader nav below cannot, and
 * bare `/book/…` links there walked assistive-tech users out of the room
 * (found by the #5266 leak check). Empty on the global route.
 */
export default async function PageEditorPage({ params, allowHidden = false, lang = 'en', hrefPrefix = '' }: PageProps & { allowHidden?: boolean; lang?: Locale; hrefPrefix?: string }) {
  const { id, pageId } = await params;
  const ctx = await getTenantContext();
  const db = await getReadDb();

  // Step 1: Get current page (fast indexed lookup by id, gives us book_id for nav).
  // Inclusion list, not `{ detected_images: 0 }` — see reader-page-projection.ts.
  const fetchedPage = await db.collection('pages').findOne(
    { id: pageId },
    { projection: READER_PAGE_PROJECTION }
  );
  const currentPage = withoutTextLayer(fetchedPage); // #5942: the stored text layer never reaches the payload

  if (!currentPage) {
    notFound();
  }

  // Step 2: Book lookup + nav pages + music transcriptions in parallel
  // The notes layer (#7965): read here, beside the book, while `fetchedPage` still carries translation.text;
  // applied last, below, after the English-original swap and the metered gate.
  const [bookResult, navPages, musicTranscriptions, textLayers] = await Promise.all([
    findBookForTenant(db, id, BOOK_NAV_PROJECTION, ctx),
    db.collection('pages')
      .find(readerPageListFilter(currentPage.book_id as string))
      // Image fields are part of the nav list because the reader's filmstrip
      // draws a thumbnail per page. Without them getPageThumbUrl has nothing
      // to resolve and every slot renders empty — books with no pre-sized
      // image_thumb (only an archived original) fail hardest, since their
      // thumb has to be derived from the source.
      .project({
        _id: 0, id: 1, page_number: 1, split_from: 1, page_type: 1,
        image_thumb: 1, thumbnail_blob: 1, display_photo: 1, archived_photo: 1, photo: 1,
        // Strip thumbnails are shown cropped to the page (#6010).
        page_frame: 1,
      })
      .sort({ page_number: 1 })
      .maxTimeMS(15000)
      .toArray()
      .then(pages => pages.filter(isReaderListedPage))
      .catch((err) => {
        console.error(`[page-nav] Failed to load page list for book ${currentPage.book_id}:`, err.message);
        return [{ id: pageId, page_number: currentPage.page_number }];
      }),
    getTranscriptionsForPage(db, pageId),
    loadReaderTextLayers(db, [fetchedPage]),
  ]);

  if (!bookResult) {
    notFound();
  }

  const book = bookResult.book as unknown as Book;

  // Hidden (visible:false) books are not public. This per-page route is ISR
  // (highest-volume URL set — must stay statically cacheable), so it gates
  // uniformly: hidden → 404 for everyone. Editors read hidden books in-browser
  // via the dynamic /book/[id]/page/[pageId]/preview route (allowHidden).
  if (isHiddenBook(book as any) && !allowHidden) {
    notFound();
  }

  const scopedBookId = (book.id || (book as any)._id?.toString()) as string;
  if ((currentPage.book_id as string) !== scopedBookId) {
    notFound();
  }

  // An archived split parent goes to its first leaf (#5842). The public route
  // already 308'd in (reader)/layout.tsx; this catches the embed and room
  // wrappers, which render this component with no layout or loading.tsx
  // above it, so the redirect is still a real one there. /preview (allowHidden)
  // stays put: an editor asked for that page.
  if (!allowHidden && isArchivedSplit(currentPage)) {
    const leafId = await getSplitLeafId(scopedBookId, currentPage.split_into[0]);
    if (leafId) permanentRedirect(hrefPrefix + localePath(`/book/${book.slug || scopedBookId}/page/${leafId}`, lang));
  }

  // A hidden repeat capture goes to its kept capture (#5056), for the same
  // embed/room reason. 307: the hide is reversible. /preview stays put.
  if (!allowHidden && typeof currentPage.repeat_of === 'string') {
    const keptId = await getRepeatKeeperId(scopedBookId, currentPage.repeat_of);
    if (keptId) redirect(hrefPrefix + localePath(`/book/${book.slug || scopedBookId}/page/${keptId}`, lang));
  }

  // Warnings from stored quality checks (#6199): one indexed read of book_checks, for the whole book, so a client
  // page turn needs no second request. Never throws; most books have no rows. Partner rooms get them too: the
  // embed reads the same reader, warnings included (2026-10-29).
  // Printed pages missing between two scans (#6675): one indexed read of scan_gaps, same shape and reason.
  // The numbers printed on the leaves, where confirmed on the images (#8041): same shape again; no rows reads as today.
  // A chapter whose stored pageId is a hidden repeat capture (#5056) opens the
  // kept capture instead: one batched lookup per book, stored chapters untouched.
  // The reader's contents panel turns pages client-side, so no redirect would
  // catch it.
  const chapters = (book.chapters ?? []) as { pageId?: string; pageNumber?: number }[];
  const [qualityWarnings, scanGaps, printedNumbers, chapterKeepers, pageReports] = await Promise.all([
    getQualityWarnings(db, [scopedBookId]),
    getScanGaps(db, scopedBookId),
    getPrintedNumbers(db, scopedBookId),
    resolveRepeatKeepers(
      (ids) => db.collection('pages').find({ book_id: scopedBookId, id: { $in: ids } }, { projection: REPEAT_KEEPER_PROJECTION, maxTimeMS: 3000 }).toArray(),
      chapters.map((ch) => ch.pageId).filter((id): id is string => typeof id === 'string'),
    ).catch(() => new Map<string, string>()),
    // What became of reader reports on these pages (v3#2307).
    getPageReportStatuses(db, scopedBookId),
  ]);
  const readerChapters = mapChapterPageIds(chapters, chapterKeepers, (id) => {
    const n = (navPages as { id?: string; page_number?: unknown }[]).find((p) => p.id === id)?.page_number;
    return typeof n === 'number' ? n : undefined;
  });
  const readerBook = readerChapters === chapters ? book : ({ ...book, chapters: readerChapters } as Book);

  // Serialize MongoDB objects (ObjectId, Date) to plain JS for client components
  // On an English edition the leaf's own words are the text: a stored
  // "translation" of an English leaf is withheld here, once, so the reader,
  // the JSON-LD excerpt and the flight payload all carry the transcription
  // (#7100). A light spelling edit rides along as `modernized_spelling`.
  const serializedPage = serveEnglishOriginalPage(JSON.parse(JSON.stringify(currentPage)) as Page, book);
  const serializedNavPages = JSON.parse(JSON.stringify(navPages)) as Page[];

  const bookPath = book.slug || scopedBookId;
  // JSON-LD is built from the UNMARKED page: the SEO excerpt stays free of
  // zero-width characters so search snippet matching is untouched.
  const jsonLd = buildPageJsonLd(
    book,
    serializedPage,
    `https://sourcelibrary.org${localePath(`/book/${bookPath}/page/${pageId}`, lang)}`,
    `https://sourcelibrary.org${localePath(`/book/${bookPath}`, lang)}`,
    // Same answer as the layout's robots (#1158): no JSON-LD on a page search engines may not index.
    readerPageIndexable({ lang, tenant: !!ctx, pageId: (serializedPage as unknown as { id?: string }).id }),
  );

  // Metered reader (#4357): beyond the free sample, the ISR HTML carries the
  // page WITHOUT its text — for everyone, which is what keeps it statically
  // cacheable (an ISR render can't see who's asking). Signed-in readers get
  // the full text refetched client-side (useReaderV2's gated-page effect);
  // anonymous readers see the scan with a sign-in pane. seo_indexable pages
  // are always free, so every Google-indexed reader URL keeps its full text
  // and its `isAccessibleForFree: true` JSON-LD stays honest. Editor preview
  // (allowHidden) and tenant/embed reading rooms are exempt. No-op unless
  // METERED_READER=1.
  // `meteringApplies` is who is metered (this render, not this page); each page
  // embedded below is then judged against the free sample on its OWN number.
  const meteringApplies = meteredReaderEnabled()
    && !allowHidden
    && !(ctx?.id || ctx?.isEmbedded);
  const bookPagesCount = (book as unknown as { pages_count?: number }).pages_count;
  const servedPage = gateLeafText(serializedPage, bookPagesCount, meteringApplies);

  // The flight payload the reader (and anything scraping this URL) receives
  // carries the invisible provenance imprimatur in the translation. It is
  // deterministic — content-keyed, no per-request input — so this page stays
  // safely ISR/CDN-cacheable. The editor save path strips it before storing.
  //
  // The notes layer (#7965) goes in first: a page with a current translation.text and a page_annotations doc
  // for it is read from the layer; any other page is served exactly as before.
  await primeHuntPayloads(); // #8150: riddle colophons, chosen by book
  const markedPage = markPageForReader(applyReaderTextLayer(servedPage, textLayers), scopedBookId);

  // A facing-page edition (a Loeb, #8321): the leaf opposite this one, so the
  // first paint already shows the printed English beside the Greek. One indexed
  // read, on a flagged book only; client page turns find it in the prefetch.
  const facing = await findFacingPartner<Page>(db, book, currentPage as unknown as Page, READER_PAGE_PROJECTION);
  const facingSeed = facing
    ? (() => {
        const p = serveEnglishOriginalPage(JSON.parse(JSON.stringify(withoutTextLayer(facing.page))) as Page, book);
        // The facing leaf is gated on its own page number, not this one's: page 20
        // of 100 is free, its facing page 21 is not (and the reverse at the edge).
        const gated = gateLeafText(p, bookPagesCount, meteringApplies);
        return markPageForReader(gated, scopedBookId);
      })()
    : null;

  return (
    <>
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }}
        />
      )}
      <EmbedNavigationReporter book={book.slug || book.id} page={pageId} />
      {/* One reader everywhere. Partner reading rooms (BPH, EFM, every
          /embed/** iframe and tenant subdomain) stayed on the old reader
          (PageEditorClient) until BPH had seen the redesign, because its Cite
          and Share build URLs against sourcelibrary.org rather than the host
          page. BPH/EFM approved the switch on 2026-10-29, via Derek: the
          sourcelibrary.org permalink is the citation (persistent, DOI-backed,
          the same everywhere), and the reader inside the Embassy frame should
          be the one sourcelibrary.org shows. Reader2C hides the site menu and
          WebMCP when embedded and routes its links through useEmbedHref.
          
          Books we hold a facsimile fount for are read in their own type
          (#4083); `display: contents` so this wrapper carries the font
          variables without adding a box to either reader's flex layout. Both
          readers get it — the fount is a reading feature, not a chrome one. */}
      <div
        className={isAldineFount(book.id) ? `aldine-fount ${aldineVariables}` : undefined}
        style={isAldineFount(book.id) ? { display: 'contents' } : undefined}
      >
        <Reader2C
          initialBook={readerBook}
          initialPage={markedPage}
          initialPageList={serializedNavPages}
          initialFacingPage={facingSeed}
          qualityWarnings={qualityWarnings}
          scanGaps={scanGaps}
          printedNumbers={printedNumbers}
          ocrMeasure={lang === 'la' && book.language === 'Latin' ? ocrMeasure('latin') : null}
          pageReports={pageReports}
        />
      </div>
      {musicTranscriptions.length > 0 && (
        <HymnPlayer transcriptions={musicTranscriptions} />
      )}
      {/* Server-rendered nav links so crawlers can walk book → pages even
          when client-component SSR changes (#2266).
          
          Screen-reader-only, NOT merely below the fold. The reader owns one
          viewport, so on a phone this block appeared under it as a stray row
          of links — a stale page number and an "All N pages" beside the real
          pager, shoving the toolbar up the screen. It stays in the DOM and in
          the accessibility tree, which is all #2266 needed; sighted readers
          have the pager, the filmstrip and Contents for the same job. */}
      {!(ctx?.isEmbedded) && (() => {
        const rs = READER_STRINGS[lang];
        const idx = serializedNavPages.findIndex(p => p.id === pageId);
        const prev = idx > 0 ? serializedNavPages[idx - 1] : null;
        const next = idx >= 0 && idx < serializedNavPages.length - 1 ? serializedNavPages[idx + 1] : null;
        // Screen-reader-only, NOT merely below the fold. The redesigned reader
        // owns one viewport, so on a phone this block appeared under it as a
        // stray row of links — a stale page number and an "All N pages" beside
        // the real pager, shoving the toolbar up the screen. It stays in the
        // DOM and in the accessibility tree, which is all #2266 needed; sighted
        // readers have the pager, the filmstrip and Contents for the same job.
        // The citation an assistant repeats (#8161). Text fetchers usually drop
        // <head>, so the meta tags alone do not reach it, and the Cite button is
        // client-side. Same builder as the quote API, same sr-only reasoning as
        // the nav below. Not in a partner's room: its links are its own.
        const citation = ctx?.id ? null : generateCitations(
          book, serializedPage.page_number, scopedBookId, pageId, 'https://sourcelibrary.org',
          undefined, undefined, serializedPage.printed_page,
          // No access date: this HTML is cached, and the day it was rendered is nobody's visit.
          { transcription: !serializedPage.translation?.data, translatedAt: translationWrittenAt(serializedPage), accessed: null },
        );
        return (
          <>
          {citation && (
            <p className="sr-only">
              Cite this page: {citation.footnote} <a href={citation.short_url}>{citation.short_url}</a>
            </p>
          )}
          <nav aria-label={rs.pageNavigation} className="sr-only">
            {prev &&<a href={hrefPrefix + localePath(`/book/${bookPath}/page/${prev.id}`, lang)}>{rs.prevPageLink(prev.page_number)}</a>}
            <a href={hrefPrefix + localePath(`/book/${bookPath}`, lang)}>{localizedTitle(book, lang)}</a>
            {/* No /overview twin exists under an embed or room prefix (embedPolicy.showBookOverviewLink). */}
            {!hrefPrefix && <a href={`/book/${bookPath}/overview`}>{rs.allPagesLink(serializedNavPages.length)}</a>}
            {next && <a href={hrefPrefix + localePath(`/book/${bookPath}/page/${next.id}`, lang)}>{rs.nextPageLink(next.page_number)}</a>}
          </nav>
          </>
        );
      })()}
    </>
  );
}
