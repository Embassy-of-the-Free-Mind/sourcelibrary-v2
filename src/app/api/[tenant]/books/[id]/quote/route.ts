import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { generateCitations, translationWrittenAt, type Citation } from '@/lib/citation';
import { Book, Page, TranslationEdition } from '@/lib/types';
import { getRequestBaseUrl } from '@/lib/shortlinks';
import { stripEditorialWrappers } from '@/lib/strip-editorial-wrappers';
import { resolveQuoteText, containsMarginalia, MARGINALIA_NOTE, EDITORIAL_NOTES_NOTE, type EditorialAnnotation, PAGE_MARKS_NOTE, type PageMark, OCR_ORIGINAL_NOTE, SOURCE_COLUMN_NOTE, type QuoteTextSource } from '@/lib/quote-text';
import { romanizedForQuote } from '@/lib/romanization';
import { CONTENT_LICENSE, type ContentLicense } from '@/lib/license-info';
import { isBot, isTrustedBot, botMaxPage } from '@/lib/bot-gate';
import { logBotRead } from '@/lib/bot-reads';
import { resolveTenantId } from '@/lib/tenant-context';
import { isBookReadable } from '@/lib/book-access';
import { findFacingPartner, facingTranslationNote, hasPublishedFacingTranslation } from '@/lib/facing-translation';

interface RouteContext {
  params: Promise<{ tenant: string; id: string }>;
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
     * `translation` normally; `ocr_original` where the leaf is already English
     * and the transcription IS the citable text; `source_column` where a
     * bilingual leaf's own column is already in the requested language, so the
     * words belong to the historical translator and not to us.
     */
    text_source: QuoteTextSource;
    /** Set when text_source is `ocr_original` or `source_column` — see those notes. */
    transcription_note?: string;
    /** The page carries marginal text (#4362): printed or handwritten; see marginalia_note. */
    contains_marginalia?: boolean;
    marginalia_note?: string;
    /** The translator model's own commentary, taken out of the quotable text (#8567). */
    editorial_notes?: EditorialAnnotation[];
    editorial_notes_note?: string;
    /** What stands on the leaf beside the running text, taken out of the quotable text (v3#594). */
    page_marks?: PageMark[];
    page_marks_note?: string;
    /**
     * Romanization of the original for non-Latin scripts (#3828) — AI-derived
     * apparatus, never a transcription, hence `romanized` and not
     * `original_romanized`. Served only when the page carries a
     * transliteration that is still current against its OCR.
     */
    romanized?: string;
    page: number;
    book_id: string;
    book_title: string;
    display_title?: string;
    author: string;
    published: string;
    language: string;
  };
  citation: Citation;
  license: ContentLicense;
  context?: {
    previous_page?: string;
    next_page?: string;
  };
}

// GET /api/books/[id]/quote?page=N - Get a quote from a specific page
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { tenant, id: bookId } = await context.params;
    const { searchParams } = new URL(request.url);
    const pageNumber = parseInt(searchParams.get('page') || '1');
    const includeOriginal = searchParams.get('include_original') !== 'false';
    const includeContext = searchParams.get('include_context') === 'true';

    if (isNaN(pageNumber) || pageNumber < 1) {
      return NextResponse.json({ error: 'Invalid page number' }, { status: 400 });
    }

    const db = await getReadDb();
    const tenantId = await resolveTenantId(tenant);

    if (!tenantId) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Get book by id, slug, or _id
    let book = await db.collection('books').findOne({ id: bookId, tenantId }) as unknown as Book | null;
    if (!book) {
      book = await db.collection('books').findOne({ slug: bookId, tenantId }) as unknown as Book | null;
    }
    if (!book && /^[a-f0-9]{24}$/i.test(bookId)) {
      const { ObjectId } = await import('mongodb');
      book = await db.collection('books').findOne({ _id: new ObjectId(bookId), tenantId }) as unknown as Book | null;
    }
    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Hidden (visible:false) books are not public — 404 unless editor session
    // or CRON_SECRET (pipeline / Claude Code).
    if (!(await isBookReadable(book, request))) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Bot page gating: only allow quotes from the free sample (freeMaxPage: 20%, at most 10 pages)
    const resolvedBookId = book.id;
    if (isBot(request)) {
      const trusted = await isTrustedBot(request);
      const maxPage = trusted ? undefined : botMaxPage(book.pages_count || 0);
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

    const page = await db.collection('pages').findOne({
      book_id: resolvedBookId,
      tenantId,
      page_number: pageNumber,
    }) as unknown as Page | null;

    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Translation when we have one; the OCR transcription when the leaf is
    // already English and therefore is itself the citable text (#3939).
    const quotable = resolveQuoteText(page, book.id, 'en', { book });

    // A caller that explicitly said include_original=false wants English we
    // produced, so an English-original page has nothing to give it either.
    if (!quotable || (quotable.source === 'ocr_original' && !includeOriginal)) {
      const hasOriginal = !!page.ocr?.data;
      return NextResponse.json({
        // See the main route: an untranscribed leaf is not a foreign leaf, and
        // since #3939 the "no translation" wording implies foreignness.
        error: hasOriginal
          ? 'No translation available for this page'
          : 'No text available for this page: the scan has not been transcribed',
        page_number: pageNumber,
        has_original: hasOriginal,
      }, { status: 404 });
    }

    // Get current edition for DOI
    const editions = (book.editions || []) as TranslationEdition[];
    const currentEdition = editions.find(e => e.status === 'published');

    // A transcription carries no "trans. Source Library" credit (#7458), and on a
    // facing-page edition (a Loeb, #8321) an English leaf is the translator's
    // words: say so, whether or not an original leaf faces it.
    const servesTranscription = quotable.source === 'ocr_original';
    const facing = servesTranscription && hasPublishedFacingTranslation(book)
      ? await findFacingPartner<Page>(db, book, { ...page, book_id: resolvedBookId })
      : null;
    const transcriptionNote = !servesTranscription ? undefined
      : hasPublishedFacingTranslation(book)
        ? facingTranslationNote(book, { paired: facing?.role === 'translation' })
        : OCR_ORIGINAL_NOTE;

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
        ...(transcriptionNote ? { transcription_note: transcriptionNote } : {}),
        ...(quotable.source === 'source_column' ? { transcription_note: SOURCE_COLUMN_NOTE } : {}),
        // Served text AND the OCR original — the transcription is the
        // authority on whether the leaf carries a marginal note (#4362).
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
        book_id: book.id,
        book_title: book.title,
        display_title: book.display_title,
        author: book.author,
        published: book.published,
        language: book.language,
      },
      citation: generateCitations(book, pageNumber, resolvedBookId, page.id, getRequestBaseUrl(request.headers), currentEdition, undefined, undefined, { transcription: servesTranscription, translatedAt: translationWrittenAt(page, quotable.lang) }),
      license: CONTENT_LICENSE,
    };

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

    // Include context (adjacent pages) if requested
    if (includeContext) {
      const [prevPage, nextPage] = await Promise.all([
        db.collection('pages').findOne({
          book_id: resolvedBookId,
          tenantId,
          page_number: pageNumber - 1,
        }),
        db.collection('pages').findOne({
          book_id: resolvedBookId,
          tenantId,
          page_number: pageNumber + 1,
        }),
      ]);

      // Same resolution as the cited page — on an English-original book the
      // neighbours have no translation either, and context is what lets a
      // sentence spanning the leaf break be quoted whole (#3939).
      const neighbour = (p: unknown) => {
        const pg = p as Page | null;
        return pg ? resolveQuoteText(pg, resolvedBookId, 'en', { book })?.text : undefined;
      };
      response.context = {
        previous_page: neighbour(prevPage),
        next_page: neighbour(nextPage),
      };
    }

    return NextResponse.json(response);
  } catch (error) {
    console.error('Error getting quote:', error);
    return NextResponse.json({ error: 'Failed to get quote' }, { status: 500 });
  }
}
