import { NextRequest, NextResponse } from 'next/server';
import { primeHuntPayloads } from '@/lib/hunt-payloads';
import { getDb } from '@/lib/mongodb';
import { withdrawPageVectors } from '@/lib/withdraw-page-vectors';
import { getTenantContextFromRequest, tenantExemptsReaderGate } from '@/lib/tenant-context';
import { findUntaggedPagesOfTenantBooks } from '@/lib/tenant-page-scope';
import { z } from 'zod';
import { logAuditEvent } from '@/lib/audit-logger';
import { withAuth, withAdminAuth } from '@/lib/auth-helpers';
import { createRevision } from '@/lib/page-revisions';
import { recordCorrectionEvent } from '@/lib/correction-events';
import { contentHash } from '@/lib/write-provenance'; // 16-hex, the repo convention (#4613)
import { serveEnglishOriginalPages } from '@/lib/english-original-text';
import { markPageForReader, stripProvenanceMarks } from '@/lib/provenance';
import { isInternalPageCaller, forCaller, storedFormRefused } from '@/lib/page-master-fields'; // #1470: no masters to outsiders
import { gatePagesForRequest } from '@/lib/metered-gate';
import { checkPagesApiBudget, recordPagesApi, pagesWithText, pagesApiOverBudgetBody } from '@/lib/pages-api-meter';
import { isScriptOnPartnerPages, SURFACE_REFUSED_RESPONSE } from '@/lib/partner-access';
import { poolRefFor } from '@/lib/suspected-pool';
import { verifyCitationToken } from '@/lib/citation-token';
import { withoutHiddenBookPages } from '@/lib/book-access';
import { CLEAR_STALE_UNSET } from '@/lib/translate-write';
import { PAGE_API_LAYER_PROJECTION } from '@/lib/reader-page-projection'; // detected_images stays out
import { takeReaderTextLayers, applyReaderTextLayer, type ReaderTextLayer } from '@/lib/reader-text-layer'; // #7965: the notes layer; text/text_from stripped here

export const preferredRegion = 'fra1';

// Validation schema for page updates
const pageUpdateSchema = z.object({
  ocr: z.object({
    data: z.string().max(500000, 'OCR data too large'),
    language: z.string().min(1).max(50),
    model: z.string().max(100).optional(),
  }).optional(),
  translation: z.object({
    data: z.string().max(500000, 'Translation data too large'),
    language: z.string().min(1).max(50),
    model: z.string().max(100).optional(),
  }).optional(),
  summary: z.object({
    data: z.string().max(10000, 'Summary too large'),
    model: z.string().max(100).optional(),
  }).optional(),
  // Source tracking for manual edits
  edited_by: z.string().max(100).optional(),
}).refine(data => data.ocr || data.translation || data.summary, {
  message: 'At least one of ocr, translation, or summary must be provided',
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = await getDb();
    const tenantCtx = getTenantContextFromRequest(request);
    const tenantId = tenantCtx.id;

    const { searchParams } = new URL(request.url);
    // `?full=true` (the whole stored document, what an editor loads) is for a verified internal caller.
    // Anyone else is refused, not answered in the default shape: an editor tab without the stored-form
    // check would save that shape over the stored translation (#1470).
    const internal = await isInternalPageCaller(request);
    const full = searchParams.get('full') === 'true';
    if (full && !internal) return storedFormRefused();

    // Default: exclude detected_images (large array unused by the reader)
    const projection = full ? undefined : PAGE_API_LAYER_PROJECTION;

    // Tenant subdomains and /[tenant]/... paths get tenantId injected by the
    // proxy and stay tenant-scoped. Calls from the global main domain (e.g.
    // sourcelibrary.org/book/... prefetching adjacent pages) arrive with no
    // tenantId — those are allowed to read globally.
    const filter: Record<string, unknown> = { id };
    if (tenantId) filter.tenantId = tenantId;

    let page = await db.collection('pages').findOne(
      filter,
      projection ? { projection } : undefined
    );

    // Fallback: try _id lookup (some pages have id != _id due to split page creation)
    if (!page) {
      const { ObjectId } = await import('mongodb');
      if (ObjectId.isValid(id)) {
        const oidFilter: Record<string, unknown> = { _id: new ObjectId(id) };
        if (tenantId) oidFilter.tenantId = tenantId;
        page = await db.collection('pages').findOne(
          oidFilter,
          projection ? { projection } : undefined
        );
      }
    }

    // A tenant's book can have untagged page rows; the reader's Referer brings the tenant here.
    if (!page && tenantId) {
      [page = null] = await findUntaggedPagesOfTenantBooks(db, [id], tenantId, projection);
    }

    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // A page is its book's text and scan, so it follows the book's reader gate (ops #31).
    if ((await withoutHiddenBookPages(db, [page], request)).length === 0) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    if (await isScriptOnPartnerPages(request, db, [page])) {
      return new NextResponse(SURFACE_REFUSED_RESPONSE, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    }

    // Reader-page budget and usage row (pages-api-meter.ts): every call is logged; a signed-in
    // account past its daily reader budget gets a 429. Tenant reading rooms are logged, never capped.
    const meter = await checkPagesApiBudget(request, { exempt: tenantExemptsReaderGate(tenantCtx) });
    if (meter?.overBudget) {
      recordPagesApi(request, meter, { status: 429, pagesServed: 0 });
      return NextResponse.json(pagesApiOverBudgetBody(meter), { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'no-store' } });
    }

    // The notes layer (#7965): read while the page still carries translation.text, which goes no further.
    // `?full=true` is untouched: the whole stored document, raw `data` included (what an editor loads).
    let layers = new Map<string, ReaderTextLayer>();
    if (!full) ({ pages: [page], layers } = await takeReaderTextLayers(db, [page]));

    // Metered reader (#4357): strip gated text for anonymous callers beyond
    // the book's free sample. Exempt: tenant-scoped requests (proxy-injected
    // tenantId = partner reading room) and a valid citation token for THIS
    // page (?cite=… from a /q/ shortlink — published citations must always
    // resolve). No-op unless METERED_READER=1.
    [page] = await gatePagesForRequest(db, request, [page], {
      exempt: tenantExemptsReaderGate(tenantCtx) || verifyCitationToken(id, searchParams.get('cite')),
    });

    // English edition, English leaf: serve the transcription, never the stored
    // English-to-English rewording (#7100).
    [page] = await serveEnglishOriginalPages(db, [page]);
    recordPagesApi(request, meter, { status: 200, pagesServed: pagesWithText([page]) });

    // Reader-path provenance: translation carries the invisible imprimatur.
    // Deterministic for readers; a flagged proxy pool also gets its extraction
    // ref (#6950), and that response is never cached.
    const ref = await poolRefFor(request);
    await primeHuntPayloads(); // #8150: riddle colophons, chosen by book
    return NextResponse.json(forCaller(markPageForReader(applyReaderTextLayer(page, layers), undefined, { ref }), internal, { full }), {
      headers: { 'Cache-Control': ref ? 'private, no-store' : 'private, max-age=30, stale-while-revalidate=60' }
    });
  } catch (error) {
    console.error('Error fetching page:', error);
    return NextResponse.json({ error: 'Failed to fetch page' }, { status: 500 });
  }
}

/**
 * PATCH /api/pages/[id] — replace a page's OCR / translation / summary text.
 *
 * Gated at `editor`, matching the UI: the Read/Edit toggle in TranslationEditor
 * is wrapped in `<AuthCheck role="inner_circle">` (= effective role >= editor),
 * so this is the API gate for an affordance no reader can see. It defaulted to
 * `reader` until #3511, which meant any signed-in account could overwrite a
 * page's text by calling the route directly.
 *
 * An absent tenant means GLOBAL SCOPE, not a refusal — the same semantics this
 * route's GET has always had. This route used to answer 403 whenever no
 * `x-tenant-id` was resolved, which made page saves fail on every book that
 * carries no `tenantId` (30,132 of 34,039 visible books, measured 2026-08-04).
 * The reader lives at `/book/<slug>/page/<id>` on the apex, so the only thing
 * that ever supplied a tenant there was the proxy's referer fallback
 * (`resolveTenantForBookSegment`), which resolves the tenant FROM THE BOOK and
 * therefore returns null for a non-tenant one. Saves worked on the 11.5% of
 * books owned by a tenant and 403'd on the rest (#3542).
 *
 * Access does not widen: with no `x-tenant-id`, `withAuth` cannot read a
 * `memberships` row (`getTenantMembershipRole` returns null on a falsy tenant),
 * so `effectiveRole` collapses to the JWT role — `superadmin` or `reader` and
 * nothing else. Global page edits are therefore superadmin-only, which is the
 * intended policy for now. Whether a non-superadmin should ever hold global
 * edit rights is a separate open question — see the companion issue.
 *
 * The tenant twin `/api/[tenant]/pages/[id]` deliberately KEEPS its 403: there
 * an unresolved tenant means the explicit `[tenant]` segment failed to resolve,
 * which is a genuine misroute rather than a global call.
 */
export const PATCH = withAuth(async (request, session, context) => {
  try {
    const { id } = await context.params;
    const db = await getDb();
    const { id: tenantId } = getTenantContextFromRequest(request);

    // Scope the write to the tenant only when one was resolved. Note this must
    // stay a conditional key: a literal `{ id, tenantId }` with a null tenant
    // matches missing-and-null in Mongo, so it would appear to work on global
    // books while silently never matching a tenant-owned page.
    const scope: Record<string, unknown> = { id };
    if (tenantId) scope.tenantId = tenantId;

    const rawBody = await request.json();

    // Validate request body
    const parseResult = pageUpdateSchema.safeParse(rawBody);
    if (!parseResult.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parseResult.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const body = parseResult.data;

    // Reader-served translation carries the invisible provenance imprimatur,
    // and the editor's save posts that text straight back here. Strip the
    // zero-width marks before storing so marks never enter the corpus — the
    // English translation has no legitimate zero-width characters. The OCR is
    // deliberately left alone: it is never marked, and bidi control marks can
    // be genuine content in the original-language transcription.
    if (body.translation) {
      body.translation.data = stripProvenanceMarks(body.translation.data);
    }

    const updateData: Record<string, unknown> = {
      updated_at: new Date()
    };

    const now = new Date();
    const editedBy = body.edited_by || 'Unknown';

    // Create revisions of existing content before manual overwrite.
    // The returned revision carries the before-text for the correction event below.
    const ocrRevision = body.ocr ? await createRevision(id, 'ocr') : undefined;
    const translationRevision = body.translation ? await createRevision(id, 'translation') : undefined;

    // Update OCR if provided - mark as manual edit
    if (body.ocr) {
      updateData['ocr.data'] = body.ocr.data;
      updateData['ocr.content_hash'] = contentHash(body.ocr.data);
      updateData['ocr.language'] = body.ocr.language;
      updateData['ocr.model'] = body.ocr.model || 'manual';
      updateData['ocr.updated_at'] = now;
      // Source tracking
      updateData['ocr.source'] = 'manual';
      updateData['ocr.edited_by'] = editedBy;
      updateData['ocr.edited_at'] = now;
    }

    // Update translation if provided - mark as manual edit
    if (body.translation) {
      updateData['translation.data'] = body.translation.data;
      updateData['translation.content_hash'] = contentHash(body.translation.data);
      updateData['translation.language'] = body.translation.language;
      updateData['translation.model'] = body.translation.model || 'manual';
      updateData['translation.updated_at'] = now;
      // Source tracking
      updateData['translation.source'] = 'manual';
      updateData['translation.edited_by'] = editedBy;
      updateData['translation.edited_at'] = now;
    }

    // Update summary if provided - mark as manual edit
    if (body.summary) {
      updateData['summary.data'] = body.summary.data;
      updateData['summary.model'] = body.summary.model || 'manual';
      updateData['summary.updated_at'] = now;
      // Source tracking
      updateData['summary.source'] = 'manual';
      updateData['summary.edited_by'] = editedBy;
      updateData['summary.edited_at'] = now;
    }

    // Use findOneAndUpdate to get updated document in a single query
    const updatedPage = await db.collection('pages').findOneAndUpdate(
      scope,
      // A hand-edited translation is a new translation: it clears the stale marker (#4927).
      { $set: updateData, $inc: { edit_count: 1 }, ...(body.translation ? { $unset: CLEAR_STALE_UNSET } : {}) },
      { returnDocument: 'after' }
    );

    if (!updatedPage) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Capture the correction as a labeled model error (#3241) — fire and forget
    const sessionEmail = session.user?.email;
    if (body.ocr) {
      recordCorrectionEvent({
        revision: ocrRevision, after: body.ocr.data,
        editorRole: 'editor', editedBy: editedBy, sessionEmail,
        // A global edit has no tenant to attribute; the field is optional.
        tenantId: tenantId ?? undefined,
      }).catch(() => {});
    }
    if (body.translation) {
      recordCorrectionEvent({
        revision: translationRevision, after: body.translation.data,
        editorRole: 'editor', editedBy: editedBy, sessionEmail,
        tenantId: tenantId ?? undefined,
      }).catch(() => {});
    }

    // Track edit for the book (fire and forget - don't block response)
    if (updatedPage.book_id) {
      db.collection('books').updateOne(
        { id: updatedPage.book_id },
        { $inc: { edit_count: 1 } }
      ).catch(() => {}); // Non-critical, don't fail the request

      const editedFields = [
        body.ocr && 'ocr',
        body.translation && 'translation',
        body.summary && 'summary',
      ].filter(Boolean);

      logAuditEvent({
        action: 'page_edited',
        book_id: updatedPage.book_id,
        metadata: {
          page_id: id,
          page_number: updatedPage.page_number,
          edited_fields: editedFields,
          edited_by: editedBy,
        },
      });
    }

    return NextResponse.json(updatedPage);
  } catch (error) {
    console.error('Error updating page:', error);
    return NextResponse.json({ error: 'Failed to update page' }, { status: 500 });
  }
}, { minRole: 'editor' });

export const DELETE = withAdminAuth(async (request, session, context) => {
  try {
    const { id } = await context.params;
    const db = await getDb();
    const { id: tenantId } = getTenantContextFromRequest(request);

    // Absent tenant = global scope, as on PATCH above. Still admin-gated, and
    // with no `x-tenant-id` that resolves to superadmin only.
    const scope: Record<string, unknown> = { id };
    if (tenantId) scope.tenantId = tenantId;
    const bookScope: Record<string, unknown> = {};
    if (tenantId) bookScope.tenantId = tenantId;

    // Check if page exists
    const page = await db.collection('pages').findOne(scope);
    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Delete the page
    await db.collection('pages').deleteOne(scope);
    // Its vector must stop being served by semantic search (#6270).
    await withdrawPageVectors([id], { reason: 'removed', writer: 'DELETE /api/pages/[id]' });

    // Renumber remaining pages for this book - use bulkWrite for speed
    const remainingPages = await db.collection('pages')
      .find({ book_id: page.book_id, ...bookScope })
      .sort({ page_number: 1 })
      .toArray();

    // Bulk update all page numbers in one operation
    if (remainingPages.length > 0) {
      const bulkOps = remainingPages.map((p, i) => ({
        updateOne: {
          filter: { id: p.id },
          update: { $set: { page_number: i + 1, updated_at: new Date() } }
        }
      }));
      await db.collection('pages').bulkWrite(bulkOps);
    }

    // Update book pages_count
    await db.collection('books').updateOne(
      { id: page.book_id },
      { $set: { pages_count: remainingPages.length, updated_at: new Date() } }
    );

    return NextResponse.json({ success: true, deleted: id });
  } catch (error) {
    console.error('Error deleting page:', error);
    return NextResponse.json({ error: 'Failed to delete page' }, { status: 500 });
  }
});
