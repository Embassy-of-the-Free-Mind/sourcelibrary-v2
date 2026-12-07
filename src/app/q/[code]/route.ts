import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { decodeShortlink } from '@/lib/shortlinks';
import { citationMintAllowed, mintCitationToken } from '@/lib/citation-token';
import { freeMaxPage, meteredReaderEnabled } from '@/lib/free-preview';
import { getClientIp } from '@/lib/rate-limit';
import { logShortlinkVisit } from '@/lib/shortlink-visit-log';
import { Page } from '@/lib/types';
import { publicUrl } from '@/lib/public-origin';

interface RouteContext {
  params: Promise<{ code: string }>;
}

/**
 * GET /q/[code] - Redirect shortlink to full page URL
 *
 * Decodes the base62 shortlink to get book ID and page number,
 * looks up the page ID, and redirects to the full URL.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { code } = await context.params;

    // Decode the shortlink
    const { bookId, pageNumber } = decodeShortlink(code);

    // Look up the page to get its ID, and the book to get its slug. The
    // shortlink encodes an ObjectId, so without the slug every shortlink we
    // publish would land on /book/<objectid>/page/<pageid> and take a second
    // redirect to reach its readable form. One projection, one hop.
    // `?lang=<iso>` sends the reader to that language's twin (#4095). The code
    // itself stays canonical — one shortlink per leaf, printable in a footnote
    // — and the language is a preference laid over it.
    const requested = (request.nextUrl.searchParams.get('lang') || '').trim().toLowerCase();
    const lang = /^[a-z]{2,3}$/.test(requested) && requested !== 'en' ? requested : null;

    const db = await getReadDb();
    const [found, redirect, book] = await Promise.all([
      // Only `page.id` is read below — the redirect target and the visit
      // log. The whole page doc (text, thumbnails, detections) was being
      // shipped for one string on every shortlink hit (#5184).
      db.collection('pages').findOne(
        { book_id: bookId, page_number: pageNumber },
        { projection: { _id: 0, id: 1 } },
      ) as unknown as Promise<Pick<Page, 'id'> | null>,
      // A code minted before its book's spreads were split into leaves (#7605) names an OLD page number, which now
      // belongs to a different leaf. split-swap.mjs writes a row for each known code: it opens the old spread's first
      // leaf instead. One indexed lookup by code, run alongside the page lookup.
      db.collection('shortlink_redirects').findOne(
        { code },
        { projection: { _id: 0, book_id: 1, page_id: 1 } },
      ) as unknown as Promise<{ book_id?: string; page_id?: string } | null>,
      db.collection('books').findOne(
        { id: bookId },
        // The counter decides whether the localized twin exists. Sending a
        // reader to `/es/book/…` for a book with no Spanish pages costs them a
        // second redirect back to English (i18n.md, "an /es URL is a promise"),
        // so check here rather than hand off a URL that will bounce.
        { projection: { _id: 0, id: 1, slug: 1, pages_count: 1, ...(lang ? { [`pages_translated_${lang}`]: 1 } : {}) } },
      ),
    ]);
    const page: Pick<Page, 'id'> | null = redirect?.page_id && redirect.book_id === bookId ? { id: redirect.page_id } : found;
    const bookPath = (book?.slug as string) || bookId;
    const prefix = lang && Number(book?.[`pages_translated_${lang}`] || 0) > 0 ? `/${lang}` : '';

    // Record the arrival (#2047). Deferred and timeout-bounded inside the
    // logger, so the 302 below never waits on it. Both branches log: a
    // shortlink whose page has vanished is still a share that was clicked, and
    // the null target_page_id is how we find those.
    logShortlinkVisit({
      request,
      code,
      bookId,
      pageNumber: pageNumber ?? null,
      targetPageId: page?.id ?? null,
    });

    if (!page) {
      // Redirect to book page if specific page not found
      return NextResponse.redirect(
        publicUrl(`${prefix}/book/${bookPath}`, request),
        { status: 302 }
      );
    }

    // Metered reader (#4357): a citation must resolve even past the free
    // sample, so the redirect carries a per-page capability token the
    // page-content API honors for exactly this page (citation-token.ts).
    // Only minted while metering is on — with the flag off the param would
    // be inert noise on every shared URL.
    // Inside the free sample the page needs no token. Past it, minting is
    // capped per address and per book (#1470): codes are stateless, so without
    // a cap a script could mint a token for every page of a book.
    let cite: string | null = null;
    if (meteredReaderEnabled()) {
      const pastSample = pageNumber > freeMaxPage(Number(book?.pages_count) || 0);
      if (!pastSample || await citationMintAllowed(getClientIp(request), bookId)) {
        cite = mintCitationToken(page.id);
      }
    }
    const citeSuffix = cite ? `?cite=${cite}` : '';

    // Redirect to the full page URL
    return NextResponse.redirect(
      publicUrl(`${prefix}/book/${bookPath}/page/${page.id}${citeSuffix}`, request),
      { status: 302 }
    );
  } catch (error) {
    console.error('Shortlink decode error:', error);
    // Invalid shortlink - redirect to home
    return NextResponse.redirect(publicUrl('/', request), { status: 302 });
  }
}
