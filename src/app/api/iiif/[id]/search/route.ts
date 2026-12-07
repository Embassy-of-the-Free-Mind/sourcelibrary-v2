/**
 * IIIF Content Search API 2.0
 *
 * GET /api/iiif/{bookId}/search?q={query}
 *
 * Searches OCR and translation text within a book, returning results
 * as IIIF Annotations targeting canvases. Compatible with Mirador 3
 * and Universal Viewer search panels.
 *
 * Spec: https://iiif.io/api/search/2.0/
 */

import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { isBot, isTrustedBot, botMaxPage } from '@/lib/bot-gate';
import { logBotRead } from '@/lib/bot-reads';
import { stripEditorialWrappers } from '@/lib/strip-editorial-wrappers';
import { aiGenerator } from '@/lib/iiif-provenance';
import { isBookReadable } from '@/lib/book-access';
import { iiifCanvasId } from '@/lib/iiif-refs';
import { isMeteredAnonRequest } from '@/lib/metered-gate';
import { isPageFree } from '@/lib/free-preview';
import { getTenantContextFromRequest } from '@/lib/tenant-context';

const BASE = 'https://sourcelibrary.org';
const MAX_RESULTS = 200;

interface RouteContext {
  params: Promise<{ id: string }>;
}

function corsHeaders() {
  return {
    'Content-Type': 'application/ld+json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=600',
  };
}

interface TextMatch {
  prefix: string;
  exact: string;
  suffix: string;
  position: number;
}

function findMatches(text: string, query: string, maxMatches = 10): TextMatch[] {
  const matches: TextMatch[] = [];
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  let pos = 0;
  while ((pos = lowerText.indexOf(lowerQuery, pos)) !== -1 && matches.length < maxMatches) {
    const prefixStart = Math.max(0, pos - 40);
    const suffixEnd = Math.min(text.length, pos + query.length + 40);
    matches.push({
      prefix: text.slice(prefixStart, pos),
      exact: text.slice(pos, pos + query.length),
      suffix: text.slice(pos + query.length, suffixEnd),
      position: pos,
    });
    pos += query.length;
  }
  return matches;
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');
    const motivation = searchParams.get('motivation');

    // Build ignored params list (spec requires reporting unimplemented params)
    const ignored: string[] = [];
    if (searchParams.has('date')) ignored.push('date');
    if (searchParams.has('user')) ignored.push('user');

    const requestUrl = `${BASE}/api/iiif/${id}/search${query ? `?q=${encodeURIComponent(query)}` : ''}`;

    // No query → empty result
    if (!query) {
      return NextResponse.json(
        {
          '@context': 'http://iiif.io/api/search/2/context.json',
          id: requestUrl,
          type: 'AnnotationPage',
          items: [],
          ...(ignored.length ? { ignored } : {}),
        },
        { headers: corsHeaders() }
      );
    }

    const db = await getReadDb();

    const book = await db.collection('books').findOne(
      { $or: [{ id }, { slug: id }] },
      { projection: { id: 1, pages_count: 1, pages_ocr: 1, visible: 1 } }
    );

    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Hidden (visible:false) books are not public — 404 unless editor session
    // or CRON_SECRET (pipeline / Claude Code).
    if (!(await isBookReadable(book, request))) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    const bookId = book.id as string;
    const pagesCount = (book.pages_count as number) || 0;

    // Bot gating. NB: isTrustedBot is async — must be awaited, or the Promise
    // is always truthy and no bot is ever gated (search crawlers are exempted
    // inside isTrustedBot; training/bulk crawlers stay gated).
    const bot = isBot(request);
    const trusted = bot && (await isTrustedBot(request));
    const maxPage = bot && !trusted ? botMaxPage(pagesCount) : pagesCount;
    // A search spans the whole book; the gated span is pages 1..maxPage.
    if (bot) {
      logBotRead(request, {
        route: 'iiif-search', book: bookId, trusted, pageFrom: 1, pageTo: pagesCount,
        maxPage: trusted ? undefined : maxPage, clamped: !trusted && pagesCount > maxPage,
      });
    }

    // Metered reader (#1470): every hit returns up to 500 characters of the
    // page plus context around each match, so for an anonymous human this is
    // a text door like the canvas route. Hits outside the free sample are
    // dropped for them (same isPageFree math and exemptions as the canvas
    // route: signed-in, cron, trusted bots and tenant surfaces see all hits).
    const meteredAnon = !getTenantContextFromRequest(request).id && (await isMeteredAnonRequest(request));

    // Use MongoDB $regex to filter pages server-side (scoped to one book, safe)
    const regexFilter = { $regex: query, $options: 'i' };
    const textFilter: Record<string, unknown>[] = [];

    if (!motivation || motivation.includes('supplementing')) {
      textFilter.push({ 'ocr.data': regexFilter });
      textFilter.push({ 'translation.data': regexFilter });
    }

    if (textFilter.length === 0) {
      textFilter.push({ 'ocr.data': regexFilter });
    }

    const pageFilter: Record<string, unknown> = {
      book_id: bookId,
      $or: textFilter,
    };

    // Apply bot gating
    if (bot && !trusted) {
      pageFilter.page_number = { $lte: maxPage };
    }

    const pages = await db
      .collection('pages')
      .find(pageFilter, {
        projection: {
          page_number: 1,
          seo_indexable: 1,
          'ocr.data': 1,
          'ocr.language': 1,
          'ocr.model': 1,
          'translation.data': 1,
          'translation.model': 1,
        },
        sort: { page_number: 1 },
        limit: 100, // Cap pages scanned
      })
      .maxTimeMS(10000)
      .toArray();

    // Build annotations
    const items: Record<string, unknown>[] = [];
    const highlights: Record<string, unknown>[] = [];
    let totalMatches = 0;

    for (const page of pages) {
      if (totalMatches >= MAX_RESULTS) break;
      if (meteredAnon && !isPageFree(page as { page_number?: number | null; seo_indexable?: boolean }, pagesCount)) continue;
      const pageNum = page.page_number;
      const canvasId = iiifCanvasId(bookId, pageNum);

      // Check OCR text. Strip AI editorial wrappers first so the search never
      // matches or returns <meta>/<summary> prose that isn't on the page (PR #2232).
      const ocrRaw = page.ocr?.data as string | undefined;
      const ocrText = ocrRaw ? stripEditorialWrappers(ocrRaw).trim() : undefined;
      if (ocrText) {
        const ocrMatches = findMatches(ocrText, query);
        if (ocrMatches.length > 0) {
          const annoId = `${BASE}/api/iiif/${bookId}/search/anno/p${pageNum}-ocr`;
          items.push({
            id: annoId,
            type: 'Annotation',
            motivation: 'supplementing',
            body: {
              type: 'TextualBody',
              value: ocrText.slice(0, 500),
              format: 'text/plain',
              language: page.ocr?.language || 'none',
            },
            generator: aiGenerator('ocr', page.ocr?.model),
            target: canvasId,
          });

          for (let i = 0; i < ocrMatches.length && totalMatches < MAX_RESULTS; i++) {
            const m = ocrMatches[i];
            highlights.push({
              id: `${BASE}/api/iiif/${bookId}/search/match/p${pageNum}-ocr-${i}`,
              type: 'Annotation',
              motivation: 'highlighting',
              target: {
                type: 'SpecificResource',
                source: annoId,
                selector: [{
                  type: 'TextQuoteSelector',
                  prefix: m.prefix,
                  exact: m.exact,
                  suffix: m.suffix,
                }],
              },
            });
            totalMatches++;
          }
        }
      }

      // Check translation text (same wrapper strip as OCR).
      const transRaw = page.translation?.data as string | undefined;
      const transText = transRaw ? stripEditorialWrappers(transRaw).trim() : undefined;
      if (transText) {
        const transMatches = findMatches(transText, query);
        if (transMatches.length > 0) {
          const annoId = `${BASE}/api/iiif/${bookId}/search/anno/p${pageNum}-trans`;
          items.push({
            id: annoId,
            type: 'Annotation',
            motivation: 'supplementing',
            body: {
              type: 'TextualBody',
              value: transText.slice(0, 500),
              format: 'text/plain',
              language: 'en',
            },
            generator: aiGenerator('translation', page.translation?.model),
            target: canvasId,
          });

          for (let i = 0; i < transMatches.length && totalMatches < MAX_RESULTS; i++) {
            const m = transMatches[i];
            highlights.push({
              id: `${BASE}/api/iiif/${bookId}/search/match/p${pageNum}-trans-${i}`,
              type: 'Annotation',
              motivation: 'highlighting',
              target: {
                type: 'SpecificResource',
                source: annoId,
                selector: [{
                  type: 'TextQuoteSelector',
                  prefix: m.prefix,
                  exact: m.exact,
                  suffix: m.suffix,
                }],
              },
            });
            totalMatches++;
          }
        }
      }
    }

    const response: Record<string, unknown> = {
      '@context': 'http://iiif.io/api/search/2/context.json',
      id: requestUrl,
      type: 'AnnotationPage',
      items,
    };

    if (highlights.length > 0) {
      response.annotations = [{
        type: 'AnnotationPage',
        items: highlights,
      }];
    }

    if (ignored.length > 0) {
      response.ignored = ignored;
    }

    return NextResponse.json(response, { headers: corsHeaders() });
  } catch (error) {
    console.error('IIIF search error:', error);
    return NextResponse.json({ error: 'Search failed' }, { status: 500 });
  }
}
