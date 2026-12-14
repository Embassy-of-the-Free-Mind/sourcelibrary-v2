import { NextRequest, NextResponse } from 'next/server';
import { primeHuntPayloads } from '@/lib/hunt-payloads';
import { getReadDb } from '@/lib/mongodb';
import { generateCitations, translationWrittenAt, type Citation } from '@/lib/citation';
import { Book, Page, TranslationEdition } from '@/lib/types';
import { getShortUrl, getRequestBaseUrl } from '@/lib/shortlinks';
import { readerPageUrl } from '@/lib/slugify';
import { findFacingPartner, facingTranslationNote, facingTranslationOf, hasPublishedFacingTranslation, type FacingPartner } from '@/lib/facing-translation';
import { stripEditorialWrappers, stripEditorialWrapperBlocks } from '@/lib/strip-editorial-wrappers';
import { resolveQuoteText, containsMarginalia, MARGINALIA_NOTE, EDITORIAL_NOTES_NOTE, type EditorialAnnotation, PAGE_MARKS_NOTE, type PageMark, OCR_ORIGINAL_NOTE, ORIGINAL_LANGUAGE_NOTE, SOURCE_COLUMN_NOTE, type QuoteTextSource } from '@/lib/quote-text';
import { languageCode, toBcp47 } from '@/lib/language-normalize';
import { romanizedForQuote } from '@/lib/romanization';
import { CONTENT_LICENSE, type ContentLicense } from '@/lib/license-info';
import { getPageImageUrl } from '@/lib/page-image-url';
import { capQuoteForMeter } from '@/lib/free-preview';
import { pageGateForRequest } from '@/lib/metered-gate';
import { verifyCitationToken } from '@/lib/citation-token';
import { isBot, isTrustedBot, botMaxPage } from '@/lib/bot-gate';
import { logBotRead } from '@/lib/bot-reads';
import { withApiAuth, type ApiIdentity } from '@/lib/api-auth';
import { anonFulltextCeilingReached, ANON_CEILING_MESSAGE, checkPageBudget, bulkBudgetExceededBody } from '@/lib/api-budget';
import { keyOutOfScope, keyScopeRefusalBody } from '@/lib/api-limits';
import { isBookReadable, hasCronAuth } from '@/lib/book-access';
import { isReaderListedPage, isRepeatCapture } from '@/lib/reader-pages';
import { languageApparatusFields } from '@/lib/edition-language';
import { IMPRINT_PLACE_PROJECTION } from '@/lib/imprint';
import { embeddedExtract, EMBEDDED_EXTRACT_NOTE, MAX_LOOKBACK, type EmbeddedExtract, type PageText } from '@/lib/announced-extract';
import { USTC_CITATION_PROJECTION } from '@/lib/ustc-citation';

/**
 * Projections for this route (#5184). Each is the complete field set its
 * consumers read, traced through the helper chain (#4603):
 *
 * Book — this handler: id, slug, title, display_title, author, published,
 * language, visible (isBookReadable), pages_count (botMaxPage), editions
 * (published edition → DOI/version/date); languageApparatusFields:
 * language, original_language, text_role, text_role_source, is_translation;
 * generateCitations:
 * author, doi, format, language, last_translation_at, published, publisher, slug, ustc_id +
 * citationTitle (title, display_title, content_type, resource_type,
 * field_provenance), resolveImprintPlace (IMPRINT_PLACE_FIELDS),
 * resolveHoldingCopy (contributing_library, shelfmark and their
 * image_source twins), readerPageUrl (slug, id).
 */
const QUOTE_BOOK_PROJECTION = {
  _id: 0, id: 1, slug: 1, collections: 1, title: 1, display_title: 1, author: 1, published: 1,
  language: 1, original_language: 1, text_role: 1, text_role_source: 1, is_translation: 1,
  visible: 1, pages_count: 1, doi: 1, format: 1, publisher: 1, ustc_id: 1, last_translation_at: 1,
  // generateCitations prints ustc_id only when its stored scope is `edition` (#1685).
  ...USTC_CITATION_PROJECTION,
  // resolveQuoteText's English-original test (#7100).
  'translation_state.english_original': 1, facing_translation: 1,
  content_type: 1, resource_type: 1, field_provenance: 1,
  ...IMPRINT_PLACE_PROJECTION,
  contributing_library: 1, shelfmark: 1,
  'image_source.contributing_library': 1, 'image_source.shelfmark': 1,
  // generateCitations reads doi / version / published_at off the published
  // edition; the handler picks it by status. Front matter and the rest of
  // the edition record stay behind.
  'editions.id': 1, 'editions.status': 1, 'editions.doi': 1, 'editions.version': 1, 'editions.published_at': 1,
} as const;

/**
 * Page — resolveQuoteText: translation.data, ocr.data, translations,
 * translation_es; romanizedForQuote: transliteration, ocr.data;
 * containsMarginalia: ocr.data; getPageImageUrl(page, 'display') for
 * ?include_image=true: the image-field family below; citation: id, printed_page,
 * translation.updated_at (the year the translation was written).
 */
const QUOTE_PAGE_PROJECTION = {
  _id: 0, id: 1, book_id: 1, seo_indexable: 1, page_number: 1, printed_page: 1, page_type: 1, repeat_of: 1,
  'ocr.data': 1, 'translation.data': 1, 'translation.updated_at': 1, translations: 1, translation_es: 1, transliteration: 1,
  photo: 1, photo_original: 1, archived_photo: 1, display_photo: 1, cropped_photo: 1, enhanced_photo: 1,
  thumbnail: 1, thumbnail_blob: 1, image_thumb: 1, crop: 1, split_from_spread: 1,
} as const;

/** Neighbours go through resolveQuoteText, and through the citation for id and printed_page. */
const QUOTE_CONTEXT_PAGE_PROJECTION = {
  _id: 0, id: 1, page_number: 1, printed_page: 1, seo_indexable: 1,
  'ocr.data': 1, 'translation.data': 1, 'translation.updated_at': 1, translations: 1, translation_es: 1,
} as const;

/**
 * How far either side of the cited page the context looks for the next leaf the
 * reader lists. A repeated spread is two scans; six covers three in a row.
 */
const CONTEXT_NEIGHBOUR_SPAN = 6;

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface QuoteResponse {
  quote: {
    /**
     * Our English translation of the leaf. ABSENT on an English-original page,
     * where there is no translation because none is needed — read `text_source`
     * and quote from `original` there (#3939).
     */
    translation?: string;
    original?: string;
    /**
     * Which field holds the quotable text, and whose words they are:
     * `translation` normally; `ocr_original` where the leaf is already English and
     * the transcription IS the citable text; `source_column` where a bilingual
     * leaf's own column is already in the requested language, so the words belong
     * to the historical translator and not to us. Always present, so a caller can
     * branch instead of inferring from which fields came back.
     */
    text_source: QuoteTextSource;
    /** Set when text_source is `ocr_original` or `source_column` — see those notes. */
    transcription_note?: string;
    /**
     * A facing-page edition (a Loeb, #8321): the leaf this one faces. On the
     * original-language leaf, `facing` is the published English printed opposite
     * it; on the English leaf, the original it translates. Absent on any other book.
     */
    facing?: {
      role: 'original' | 'translation';
      page: number;
      printed_page?: string;
      url: string;
      translator?: string;
      year?: number;
      note: string;
    };
    /**
     * The page carries marginal text (#4362): printed side notes or apparatus
     * of the edition, or a handwritten note of this copy (the tag does not
     * say which). Set together with `marginalia_note`, which says how to tell
     * them apart and how to cite each.
     */
    contains_marginalia?: boolean;
    marginalia_note?: string;
    /** The translator model's own commentary, taken out of the quotable text (#8567). */
    editorial_notes?: EditorialAnnotation[];
    editorial_notes_note?: string;
    /** What stands on the leaf beside the running text, taken out of the quotable text (v3#594). */
    page_marks?: PageMark[];
    page_marks_note?: string;
    /**
     * ISO code of the language the quoted text is IN — always present, so a
     * caller branches on it rather than assuming English (#4095).
     */
    lang: string;
    /** Set only when `lang` differs from the `lang` parameter that was asked for. */
    lang_note?: string;
    /**
     * Romanization of the original for non-Latin scripts (#3828) — AI-derived
     * apparatus, never a transcription, hence `romanized` and not
     * `original_romanized`. Served only when the page carries a
     * transliteration that is still current against its OCR.
     */
    romanized?: string;
    /** The scan index: the N in ?page=N and in the reader URL. */
    page: number;
    /**
     * The page number printed on the leaf, where the book's own pagination vouches for it
     * (#4291): "217" on Fludd's scan 219. Cite it, not `page`: the citation formats already
     * do ("p. 217 [scan 219]"). Absent where no printed number was fitted.
     */
    printed_page?: string;
    book_id: string;
    book_title: string;
    display_title?: string;
    author: string;
    published: string;
    /**
     * Language of the leaves in THIS scan. On a translated edition it is the
     * translator's language, not the author's — which is why the three
     * apparatus fields below ride alongside it (#3942). Kept as `language`
     * rather than renamed, so existing clients keep reading a true value.
     */
    language: string;
    /** Language of the work, when it differs from `language`. */
    work_language?: string;
    /** original | period-translation | modern-translation | unclassified (#4441). */
    text_role?: string;
    /**
     * Set only where `original` below is a translator's text rather than the
     * author's. A quote is a claim about who wrote the words; where the chain
     * runs English←French←Arabic the citation has to say so.
     */
    translation_note?: string;
    /** Display-sized scan of the cited leaf (≤1200px, browser-safe). Only when ?include_image=true. */
    page_image_url?: string;
    /**
     * The book says it is quoting another source at length on this page, or an
     * earlier page said so and the quotation is still open (#3689). Absent when
     * there is no such evidence — which is not a claim that every word here is
     * the author's. Set together with `embedded_extract_note`.
     */
    embedded_extract?: EmbeddedExtract;
    embedded_extract_note?: string;
  };
  citation: Citation;
  license: ContentLicense;
  context?: {
    previous_page?: string;
    next_page?: string;
    previous_page_citation?: ContextPageCitation;
    next_page_citation?: ContextPageCitation;
  };
}

/**
 * How to cite a neighbour page served as context (#569). Without it a sentence
 * that runs over the page break could be read whole but only half cited: the
 * second half had no link and no page number until another quote call.
 * The strings are the ones a quote call on that page would return.
 */
interface ContextPageCitation {
  /** Scan index: the number a quote call takes. */
  page: number;
  printed_page?: string;
  locator: string;
  inline: string;
  short_url: string;
  url: string;
  /** Whose words the neighbour's text is, as on a quote: `translation`, `ocr_original` or `source_column`. */
  text_source: string;
}

// GET /api/books/[id]/quote?page=N - Get a quote from a specific page
export const GET = withApiAuth(async (request: NextRequest, context: RouteContext, identity: ApiIdentity) => {
  try {
    // A quote serves one page of text, so it spends the same 24h page budget
    // as /text — the MCP docs always claimed this; the route never did it
    // until #4366. The success response sets X-Pages-Served so the wrapper
    // logs the page into the pool.
    const budget = await checkPageBudget({ identity, request });
    const { id: bookId } = await context.params;
    if (!budget.allowed) {
      // /book/<id>/page/<n> redirects to the reader page for that printed page.
      const asked = parseInt(new URL(request.url).searchParams.get('page') || '1');
      const readOnSite = `https://sourcelibrary.org/book/${encodeURIComponent(bookId)}/page/${Number.isFinite(asked) && asked > 0 ? asked : 1}`;
      return NextResponse.json(bulkBudgetExceededBody(budget, readOnSite), {
        status: 429,
        headers: { 'Retry-After': '3600' },
      });
    }

    const { searchParams } = new URL(request.url);
    const pageNumber = parseInt(searchParams.get('page') || '1');
    const includeOriginal = searchParams.get('include_original') !== 'false';
    const includeContext = searchParams.get('include_context') === 'true';
    // `sample=1`: the MCP route asks for the anonymous free-sample wall on behalf of a
    // caller with no key and no account (same flag get_book_text sends to /text). Its
    // self-call is a trusted bot, so without this the page gate waves it through.
    // Over the wire the flag can only make a request stricter.
    const sampleOnly = searchParams.get('sample') === '1';
    const includeImage = searchParams.get('include_image') === 'true';
    // Which EDITION of the page to quote (#4095). Falls back to English when
    // the book has no such edition — and SAYS so, in `quote.lang`. A quote is a
    // claim about words; a silent substitution makes the caller assert
    // something it never checked.
    const langParam = (searchParams.get('lang') || '').trim().toLowerCase();
    const requestedLang = /^[a-z]{2,3}$/.test(langParam) ? langParam : 'en';

    if (isNaN(pageNumber) || pageNumber < 1) {
      return NextResponse.json({ error: 'Invalid page number' }, { status: 400 });
    }

    const db = await getReadDb();

    // Get book by id, slug, or _id
    const bookOpts = { projection: QUOTE_BOOK_PROJECTION };
    let book = await db.collection('books').findOne({ id: bookId }, bookOpts) as unknown as Book | null;
    if (!book) {
      book = await db.collection('books').findOne({ slug: bookId }, bookOpts) as unknown as Book | null;
    }
    if (!book && /^[a-f0-9]{24}$/i.test(bookId)) {
      const { ObjectId } = await import('mongodb');
      book = await db.collection('books').findOne({ _id: new ObjectId(bookId) }, bookOpts) as unknown as Book | null;
    }
    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Hidden (visible:false) books are not public — 404 unless the caller is an
    // editor session or carries CRON_SECRET (pipeline / Claude Code).
    if (!(await isBookReadable(book, request))) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // A key limited to some collections quotes only their books (#828).
    if (keyOutOfScope(identity, book as { collections?: unknown })) {
      return NextResponse.json(
        keyScopeRefusalBody(identity, `https://sourcelibrary.org/book/${encodeURIComponent(book.slug || book.id)}`),
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    // Bot page gating: only allow quotes from the free sample (freeMaxPage: 20%, at most 10 pages)
    const resolvedBookId = book.id;
    // The last page an untrusted crawler may be served as CONTEXT: one past its quote limit, as before #569.
    let botContextLimit: number | undefined;
    if (isBot(request)) {
      const trusted = await isTrustedBot(request);
      const maxPage = trusted ? undefined : botMaxPage(book.pages_count || 0);
      if (maxPage !== undefined) botContextLimit = maxPage + 1;
      const clamped = maxPage !== undefined && pageNumber > maxPage;
      logBotRead(request, { route: 'quote', book: resolvedBookId, trusted, pageFrom: pageNumber, maxPage, clamped });
      if (clamped) {
        return NextResponse.json({
          error: `Page ${pageNumber} is beyond the bot-accessible range (pages 1–${maxPage}). Install the MCP server for full access: claude mcp add source-library -- npx -y @source-library/mcp-server`,
          accessible_pages: maxPage,
          partnership: 'https://sourcelibrary.org/llms.txt',
        }, { status: 403 });
      }
    }

    // The day's shared anonymous allowance is spent (api-budget.ts): a page past the free
    // sample is withheld from a caller with no account, one page at a time as much as in a
    // range. The sample's own pages are still quoted. get_quote and get_quotes come through here.
    if (!hasCronAuth(request) && pageNumber > botMaxPage(book.pages_count || 0) && await anonFulltextCeilingReached(identity)) {
      return NextResponse.json({
        error: ANON_CEILING_MESSAGE,
        accessible_pages: botMaxPage(book.pages_count || 0),
        sign_in: 'https://sourcelibrary.org/auth/signin',
        read_on_site: `https://sourcelibrary.org/book/${encodeURIComponent(book.slug || book.id)}/page/${pageNumber}`,
      }, { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'private, no-store' } });
    }

    const page = await db.collection('pages').findOne(
      { book_id: resolvedBookId, page_number: pageNumber },
      { projection: QUOTE_PAGE_PROJECTION },
    ) as unknown as Page | null;

    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Translation when we have one; the OCR transcription when the leaf is
    // already English and therefore is itself the citable text (#3939).
    await primeHuntPayloads(); // #8150: riddle colophons, chosen by book
    const quotable = resolveQuoteText(page, book.id, requestedLang, { book });
    // The leaf facing this one, on a flagged facing-page edition only (#8321).
    const facing = await findFacingPartner<Page>(db, book, { ...page, book_id: resolvedBookId });

    // A caller that explicitly said include_original=false wants English we
    // produced, so an English-original page has nothing to give it either.
    if (!quotable || (quotable.source === 'ocr_original' && !includeOriginal)) {
      const hasOriginal = !!page.ocr?.data;
      // The way back in for a transcribed foreign page (#7458): ask for it in its
      // own language. Named here because the caller cannot guess the code.
      const originalLang = hasOriginal ? toBcp47(languageCode(book.language)) : null;
      // A blank leaf is a third fact (#8235): one key asked Philo vol. 2 for a quote
      // 532 times with no page, landed on blank page 1, and was told "No translation
      // available". Say it is blank, say when page 1 was a default, and name the next
      // page that has text so the caller can move on.
      const blank = page.page_type === 'blank';
      const pageDefaulted = !searchParams.get('page');
      const nextText = blank || pageDefaulted
        ? await db.collection('pages').findOne(
          { book_id: resolvedBookId, page_number: { $gt: pageNumber }, page_type: { $nin: ['blank', 'cover', 'flyleaf'] }, 'ocr.data': { $exists: true, $ne: '' } },
          { projection: { _id: 0, page_number: 1 }, sort: { page_number: 1 }, maxTimeMS: 3000 },
        ).catch(() => null)
        : null;
      return NextResponse.json({
        // Two different facts, and they need different sentences: an
        // untranscribed leaf holds no text at all, while "no translation" now
        // implies a foreign source (an English one is served as a quote —
        // #3939). Conflating them told callers an un-OCR'd page was foreign.
        error: blank
          ? 'This page is blank: the leaf carries no text to quote'
          : hasOriginal
          ? 'No translation available for this page'
          : 'No text available for this page: the scan has not been transcribed',
        page_number: pageNumber,
        ...(pageDefaulted ? { page_defaulted: true, note: 'No page was given, so page 1 was used. Pass ?page=N.' } : {}),
        ...(nextText ? { next_text_page: nextText.page_number } : {}),
        // Lets the caller fall back to the original language instead of reading
        // this as "the page is missing" (see src/lib/mcp-errors.ts).
        has_original: hasOriginal,
        ...(originalLang && originalLang !== 'en' && includeOriginal
          ? {
              original_lang: originalLang,
              hint: `Retry with lang=${originalLang} to quote this page's transcription in its own language.`,
            }
          : {}),
      }, { status: 404 });
    }

    // Get current edition for DOI
    const editions = (book.editions || []) as TranslationEdition[];
    const currentEdition = editions.find(e => e.status === 'published');

    // The citation links follow the edition actually served, never the one
    // asked for — a `/es` URL for a book we fell back on would 307 straight
    // back to English.
    // A transcription served in its own language is read in the ordinary reader,
    // not under a `/de` locale (which does not exist and 307s), and carries no
    // "trans. Source Library" credit: the words are the leaf's (#7458).
    const servesTranscription = quotable.source === 'ocr_original';
    const citation = generateCitations(book, pageNumber, resolvedBookId, page.id, getRequestBaseUrl(request.headers), currentEdition, servesTranscription ? undefined : quotable.lang, page.printed_page, { transcription: servesTranscription, translatedAt: translationWrittenAt(page, quotable.lang) });

    // Build response
    const response: QuoteResponse = {
      quote: {
        // Editorial annotation blocks (<meta>/<summary>/… and the OCR page
        // envelope) describe the page — they are never verbatim source text
        // and must not be served as quotable content (PR #2232). Stripped in
        // resolveQuoteText, for both text sources.
        // `source_column` rides in `translation` too — a Spanish reader asked for
        // Spanish and got Spanish — but `text_source` and the note below say who
        // wrote it, because the field alone cannot tell Ximenez's 1701 Spanish
        // from a machine pivot of our English.
        ...(quotable.source === 'translation' || quotable.source === 'source_column'
          ? { translation: quotable.text }
          : {}),
        text_source: quotable.source,
        lang: quotable.lang,
        ...(requestedLang !== quotable.lang
          ? { lang_note: `This page has no text in "${requestedLang}", so the English translation was served (lang: "${quotable.lang}"). Do not present it as the "${requestedLang}" edition.` }
          : {}),
        ...(quotable.source === 'ocr_original'
          ? {
              // The printed English of a Loeb is the translator's, not the author's (#8321).
              // Keyed on the flag, not on a found pair: an unpaired English leaf
              // of a Loeb is still not the author's own words.
              transcription_note: facing?.role === 'translation'
                ? facingTranslationNote(book)
                : quotable.lang === 'en' && hasPublishedFacingTranslation(book)
                  ? facingTranslationNote(book, { paired: false })
                  : quotable.lang === 'en' ? OCR_ORIGINAL_NOTE : ORIGINAL_LANGUAGE_NOTE,
            }
          : {}),
        ...(quotable.source === 'source_column' ? { transcription_note: SOURCE_COLUMN_NOTE } : {}),
        // Checked on the served text AND the OCR original: a translation often
        // renders the note without the mark-up, so the transcription is the
        // authority on whether the leaf carries one (#4362).
        ...(quotable.pageMarks?.some((m) => m.kind === 'margin') || containsMarginalia(quotable.text) || containsMarginalia(page.ocr?.data || '')
          ? { contains_marginalia: true, marginalia_note: MARGINALIA_NOTE }
          : {}),
        // The translator model's commentary, moved out of the quotable text (#8567).
        ...(quotable.editorial?.length
          ? { editorial_notes: quotable.editorial, editorial_notes_note: EDITORIAL_NOTES_NOTE }
          : {}),
        // Marginal notes, running heads, page numbers and the like, listed beside the text (v3#594).
        ...(quotable.pageMarks?.length
          ? { page_marks: quotable.pageMarks, page_marks_note: PAGE_MARKS_NOTE }
          : {}),
        page: pageNumber,
        ...(citation.printed_page ? { printed_page: citation.printed_page } : {}),
        book_id: book.id,
        book_title: book.title,
        display_title: book.display_title,
        author: book.author,
        published: book.published,
        language: book.language,
        ...languageApparatusFields(book),
        ...(facing ? { facing: facingQuoteField(facing, book, getRequestBaseUrl(request.headers)) } : {}),
      },
      citation,
      license: CONTENT_LICENSE,
    };

    // Include the scan image of the cited leaf if requested. Display size only
    // (≤1200px via the canonical resolver) — the quote path is a citation
    // apparatus, not a download channel.
    if (includeImage) {
      const imageUrl = getPageImageUrl(page, 'display');
      if (imageUrl) response.quote.page_image_url = imageUrl;
    }

    // Include original text if requested
    if (includeOriginal && page.ocr?.data) {
      // Where the transcription IS the quotable text it is served as running words, like a
      // translation, with its marks in page_marks. Beside a translation it keeps its mark-up.
      response.quote.original = quotable.source === 'ocr_original'
        ? quotable.text
        : stripEditorialWrappers(page.ocr.data).trim();
      // …and, for non-Latin scripts, its romanization — the third layer of the
      // citation (#3828). Rides the same flag as `original`: it is a reading of
      // the original, so a caller that asked for translation only should not
      // get the source text back in Latin letters.
      const romanized = romanizedForQuote(page);
      if (romanized) response.quote.romanized = romanized;
    }

    // Is this leaf inside an extract from another author (#3689)? One bounded
    // read by the (book_id, page_number) index. The transcription is the
    // authority — it carries the printer's quotation marks — and the served
    // text is the fallback, which is what reaches a translated book. Never
    // fatal: a quote without this flag is what every quote was before it.
    try {
      const earlier = pageNumber > 1
        ? await db.collection('pages').find(
            { book_id: resolvedBookId, page_number: { $gte: pageNumber - MAX_LOOKBACK, $lt: pageNumber } },
            { projection: QUOTE_CONTEXT_PAGE_PROJECTION },
          ).sort({ page_number: 1 }).toArray() as unknown as Page[]
        : [];
      const run = [...earlier, page];
      const layer = (text: (p: Page) => string | null | undefined): PageText[] =>
        run.map((p) => ({ page: p.page_number, text: text(p) }));
      const extract =
        embeddedExtract(layer((p) => (p.ocr?.data ? stripEditorialWrapperBlocks(p.ocr.data) : null)))
        ?? embeddedExtract(layer((p) => resolveQuoteText(p, resolvedBookId, quotable.lang, { mark: false, book })?.text));
      if (extract) {
        response.quote.embedded_extract = extract;
        response.quote.embedded_extract_note = EMBEDDED_EXTRACT_NOTE;
      }
    } catch (err) {
      console.error('embedded-extract check failed:', err);
    }

    // Include context (adjacent pages) if requested
    if (includeContext) {
      // The neighbours are the leaves a READER turns to, not scan N-1 and N+1.
      // A book can hold a second capture of a spread (`repeat_of`, #5056) or a
      // digitizer's insert between two leaves, and the reader's list leaves
      // those out. On Kepler's Harmonices mundi scans 331-332 are a second
      // capture of 329-330, so "the next page" of scan 330 (printed 203) was
      // served as a repeat of printed 202, and a sentence joined across that
      // break was not Kepler's (#569). A cited page that is itself a repeat
      // keeps its neighbours in the capture order.
      let prevNumber: number | undefined = pageNumber - 1;
      let nextNumber: number | undefined = pageNumber + 1;
      if (!isRepeatCapture(page)) {
        try {
          const around = await db.collection('pages')
            .find(
              { book_id: resolvedBookId, page_number: { $gte: pageNumber - CONTEXT_NEIGHBOUR_SPAN, $lte: pageNumber + CONTEXT_NEIGHBOUR_SPAN } },
              { projection: { _id: 0, page_number: 1, page_type: 1, repeat_of: 1 }, maxTimeMS: 3000 },
            )
            .toArray();
          const listed = around.filter(isReaderListedPage).map((p) => p.page_number as number).sort((a, b) => a - b);
          // Undefined when no listed leaf lies inside the span: no context on that side.
          prevNumber = listed.filter((n) => n < pageNumber).pop();
          nextNumber = listed.find((n) => n > pageNumber);
        } catch (err) {
          // The quote itself is in hand: a slow lookup costs the skip, not the answer.
          // Scan N-1 and N+1 stand, and each context page's citation says which page it is.
          console.error('quote context neighbour lookup failed:', err);
        }
      }
      // Skipping repeats must not carry a crawler further into the book than it could already read.
      if (botContextLimit !== undefined && nextNumber !== undefined && nextNumber > botContextLimit) nextNumber = undefined;
      const contextPage = (n: number | undefined) => (n === undefined
        ? null
        : db.collection('pages').findOne({ book_id: resolvedBookId, page_number: n }, { projection: QUOTE_CONTEXT_PAGE_PROJECTION }));
      const [prevPage, nextPage] = await Promise.all([contextPage(prevNumber), contextPage(nextNumber)]);
      // Metered reader (#4357): the last free page must not hand over the first gated one as its
      // "next page". A neighbour the caller could not read on its own is left out. The cited page's
      // own gate is applied below; this covers the case where the cited page is free.
      const gateNeighbour = async (p: unknown) => {
        const pg = p as Page | null;
        if (!pg) return null;
        const gated = await pageGateForRequest(db, request, {
          book_id: resolvedBookId, page_number: pg.page_number, seo_indexable: (pg as { seo_indexable?: boolean }).seo_indexable,
        }, { asAnon: sampleOnly });
        return gated ? null : pg;
      };
      const [prevOpen, nextOpen] = await Promise.all([gateNeighbour(prevPage), gateNeighbour(nextPage)]);

      // Same resolution as the cited page: on an English-original book the
      // neighbours have no translation either, and context exists precisely so a
      // sentence running across the leaf break can be quoted whole — serving it
      // only for translated pages would leave that unreachable exactly where the
      // fallback matters (#3939).
      // Context exists so a sentence running across a leaf break can be quoted
      // whole — it must therefore be in the SAME language as the quote, or the
      // two halves cannot be joined.
      const baseUrl = getRequestBaseUrl(request.headers);
      const neighbour = (p: unknown): { text?: string; citation?: ContextPageCitation } => {
        const pg = p as Page | null;
        const resolved = pg ? resolveQuoteText(pg, resolvedBookId, quotable.lang, { book }) : null;
        if (!pg || !resolved?.text) return {};
        // Same arguments as the cited page's own citation above, for this page.
        const transcription = resolved.source === 'ocr_original';
        const c = generateCitations(book, pg.page_number, resolvedBookId, pg.id, baseUrl, currentEdition, transcription ? undefined : resolved.lang, pg.printed_page, { transcription, translatedAt: translationWrittenAt(pg, resolved.lang) });
        return {
          text: resolved.text,
          citation: {
            page: pg.page_number,
            ...(c.printed_page ? { printed_page: c.printed_page } : {}),
            locator: c.locator,
            inline: c.inline,
            short_url: c.short_url,
            url: c.url,
            text_source: resolved.source,
          },
        };
      };
      const prev = neighbour(prevOpen);
      const next = neighbour(nextOpen);
      response.context = {
        previous_page: prev.text,
        next_page: next.text,
        ...(prev.citation ? { previous_page_citation: prev.citation } : {}),
        ...(next.citation ? { next_page_citation: next.citation } : {}),
      };
    }

    // Metered reader (#4357): a signed-out, non-proven-assistant caller past the free
    // sample gets a capped excerpt plus the citation, never the page. Exempt: a valid
    // ?cite= token for THIS page (from a /q/ shortlink), sessions, cron, trusted bots
    // (pageGateForRequest's ladder). Tenant reading rooms use the /api/[tenant]/ twin.
    // No-op unless METERED_READER=1. Search snippets stay open elsewhere (discovery).
    const gate = await pageGateForRequest(
      db, request,
      { book_id: resolvedBookId, page_number: pageNumber, seo_indexable: page.seo_indexable },
      { exempt: verifyCitationToken(page.id, searchParams.get('cite')), asAnon: sampleOnly },
    );
    if (gate) {
      return NextResponse.json(
        capQuoteForMeter(response as unknown as { quote: Record<string, unknown> } & Record<string, unknown>, gate),
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }

    return NextResponse.json(response, { headers: { 'X-Pages-Served': '1' } });
  } catch (error) {
    console.error('Error getting quote:', error);
    return NextResponse.json({ error: 'Failed to get quote' }, { status: 500 });
  }
}, { route: 'books.quote' });

/**
 * The `facing` field of a quote on a facing-page edition (#8321): which leaf
 * this one faces, with its printed number and a link, and whose words it holds.
 */
function facingQuoteField(
  facing: FacingPartner<Page>,
  book: { id: string; slug?: string | null },
  baseUrl: string,
): NonNullable<QuoteResponse['quote']['facing']> {
  const f = facingTranslationOf(book);
  const other = facing.page;
  const printed = other.printed_page?.label;
  const where = `p. ${printed ?? other.page_number} [scan ${other.page_number}]`;
  const by = f?.translator ? ` (${f.translator}${f.year ? `, ${f.year}` : ''})` : '';
  return {
    // What the OTHER leaf is.
    role: facing.role === 'original' ? 'translation' : 'original',
    page: other.page_number,
    ...(printed ? { printed_page: printed } : {}),
    url: `${baseUrl}${readerPageUrl({ slug: book.slug, id: book.id }, other.id)}`,
    ...(f?.translator ? { translator: f.translator } : {}),
    ...(f?.year ? { year: f.year } : {}),
    note: facing.role === 'original'
      ? `The published English translation${by} of this leaf is printed facing it, on ${where}. Quote that page for the translator's words; the translation served here is Source Library's own.`
      : `This leaf is the published English translation${by} of the original printed facing it, on ${where}.`,
  };
}
