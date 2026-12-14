import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { withoutHiddenBookPages } from '@/lib/book-access';
import { resolveTenantId } from '@/lib/tenant-context';
import { findUntaggedPagesOfTenantBooks } from '@/lib/tenant-page-scope';
import { serveEnglishOriginalPages } from '@/lib/english-original-text';
import { markPageForReader } from '@/lib/provenance';
import { isInternalPageCaller, forCaller } from '@/lib/page-master-fields'; // #1470: no masters to outsiders
import { gatePagesForRequest } from '@/lib/metered-gate';
import { checkPagesApiBudget, recordPagesApi, pagesWithText, pagesApiOverBudgetBody } from '@/lib/pages-api-meter';
import { meteredReaderEnabled } from '@/lib/free-preview';
import { PAGE_API_LAYER_PROJECTION } from '@/lib/reader-page-projection'; // detected_images stays out
import { takeReaderTextLayers, applyReaderTextLayer } from '@/lib/reader-text-layer'; // #7965: the notes layer; text/text_from stripped here

export const preferredRegion = 'fra1';

/**
 * POST /api/[tenant]/pages/batch
 *
 * Fetch multiple pages by ID in a single request.
 * Body: { ids: string[] }
 * Returns: { pages: Page[] }
 *
 * Used by the reader to prefetch adjacent pages without
 * firing N individual requests (which triggers rate limiting).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ tenant: string }> }
) {
  try {
    const { tenant } = await params;
    const body = await request.json();
    const ids: string[] = body.ids;
    
    // Resolve tenant slug to UUID
    const tenantId = await resolveTenantId(tenant);
    if (!tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'ids array is required' }, { status: 400 });
    }

    // Cap at 20 pages per request
    const limitedIds = ids.slice(0, 20);

    // Default tenant = the main library: untagged (global) pages are in scope.
    // Subdomain tenants stay strict. Mirrors the [id] GET route and
    // findTenantBookByIdOrSlug() — keeps reader prefetch working on untagged
    // books instead of silently returning an empty batch.
    const tenantFilter = tenant === 'default' ? { $in: [tenantId, null] } : tenantId;

    const db = await getDb();
    let pages = await db.collection('pages').find(
      { id: { $in: limitedIds }, tenantId: tenantFilter },
      { projection: PAGE_API_LAYER_PROJECTION }
    ).toArray();

    // A partner's book can have untagged page rows: the embed's prefetch needs them too.
    const found = new Set(pages.map(p => p.id));
    const missing = limitedIds.filter(id => !found.has(id));
    pages = pages.concat(await findUntaggedPagesOfTenantBooks(db, missing, tenantId, PAGE_API_LAYER_PROJECTION));

    // Pages of a hidden book are left out, as if not found (ops #31).
    pages = await withoutHiddenBookPages(db, pages, request);

    // Reader-page budget and usage row (pages-api-meter.ts). 'default' is the main library, so it is
    // capped like the global twin; named tenants (partner reading rooms) are logged, never capped.
    const meter = await checkPagesApiBudget(request, { exempt: tenant !== 'default' });
    if (meter?.overBudget) {
      recordPagesApi(request, meter, { status: 429, pagesServed: 0 });
      return NextResponse.json(pagesApiOverBudgetBody(meter), { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'no-store' } });
    }

    // The notes layer (#7965): read while the pages still carry translation.text, which goes no further.
    const taken = await takeReaderTextLayers(db, pages);
    pages = taken.pages;

    // Metered reader (#4357): 'default' tenant = the main library, metered
    // like the global twin; named tenants are exempt partner reading rooms.
    // No-op unless METERED_READER=1.
    pages = await gatePagesForRequest(db, request, pages, { exempt: tenant !== 'default' });

    // English edition, English leaf: serve the transcription, never the stored
    // English-to-English rewording (#7100).
    pages = await serveEnglishOriginalPages(db, pages);
    recordPagesApi(request, meter, { status: 200, pagesServed: pagesWithText(pages) });

    // Strip MongoDB _id; weave the reader-path provenance mark into each
    // translation (deterministic, cache-safe — mirrors the global twin).
    const internal = await isInternalPageCaller(request);
    const cleaned = pages.map(({ _id, ...rest }) => forCaller(markPageForReader(applyReaderTextLayer(rest, taken.layers)), internal));

    // With metering on, the body depends on who asked — keep it out of any
    // shared cache (POSTs aren't CDN-cached today; belt and braces).
    const cacheControl = meteredReaderEnabled()
      ? 'private, no-store'
      : 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

    return NextResponse.json({ pages: cleaned }, {
      headers: { 'Cache-Control': cacheControl },
    });
  } catch (error) {
    console.error('Batch pages error:', error);
    return NextResponse.json({ error: 'Failed to fetch pages' }, { status: 500 });
  }
}
