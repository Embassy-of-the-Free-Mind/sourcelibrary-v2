import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { withdrawPageVectors } from '@/lib/withdraw-page-vectors';
import { resolveTenantId } from '@/lib/tenant-context';
import { findUntaggedPagesOfTenantBooks } from '@/lib/tenant-page-scope';
import { z } from 'zod';
import { logAuditEvent } from '@/lib/audit-logger';
import { withAuth } from '@/lib/auth-helpers';
import { createRevision } from '@/lib/page-revisions';
import { recordCorrectionEvent } from '@/lib/correction-events';
import { contentHash } from '@/lib/write-provenance'; // 16-hex, the repo convention (#4613)
import { serveEnglishOriginalPages } from '@/lib/english-original-text';
import { markPageForReader, stripProvenanceMarks } from '@/lib/provenance';
import { isInternalPageCaller, forCaller, storedFormRefused } from '@/lib/page-master-fields'; // #1470: no masters to outsiders
import { gatePagesForRequest } from '@/lib/metered-gate';
import { checkPagesApiBudget, recordPagesApi, pagesWithText, pagesApiOverBudgetBody } from '@/lib/pages-api-meter';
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
  { params }: { params: Promise<{ tenant: string; id: string }> }
) {
  try {
    const { tenant, id } = await params;
    const db = await getDb();
    
    // Resolve tenant slug to UUID
    const tenantId = await resolveTenantId(tenant);
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant not found' }, { status: 404 });
    }

    const { searchParams } = new URL(request.url);
    // `?full=true` is for a verified internal caller; anyone else is refused (#1470, see the global twin).
    const internal = await isInternalPageCaller(request);
    const full = searchParams.get('full') === 'true';
    if (full && !internal) return storedFormRefused();

    // Default tenant = the main library: untagged (global) pages ARE in scope,
    // alongside any explicitly tagged with the default-tenant UUID. Subdomain
    // tenants (bph / kloss / bhutan) stay strict — exact tenantId only. This
    // mirrors findTenantBookByIdOrSlug() so per-page content reads match the
    // book-level lookup; without it, reader page-turns 404 on every untagged
    // book under the default tenant (the "stuck on page N" bug, 2026-05-27/06-08).
    const tenantFilter = tenant === 'default' ? { $in: [tenantId, null] } : tenantId;

    // Default: exclude detected_images (large array unused by the reader)
    const projection = full ? undefined : PAGE_API_LAYER_PROJECTION;
    let page = await db.collection('pages').findOne(
      { id, tenantId: tenantFilter },
      projection ? { projection } : undefined
    );

    // Fallback: try _id lookup (some pages have id != _id due to split page creation)
    if (!page) {
      const { ObjectId } = await import('mongodb');
      if (ObjectId.isValid(id)) {
        page = await db.collection('pages').findOne(
          { _id: new ObjectId(id), tenantId: tenantFilter },
          projection ? { projection } : undefined
        );
      }
    }

    // A partner's book can have untagged page rows: the embed's page turns need them too.
    if (!page) {
      [page = null] = await findUntaggedPagesOfTenantBooks(db, [id], tenantId, projection);
    }

    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // A page is its book's text and scan, so it follows the book's reader gate (ops #31).
    if ((await withoutHiddenBookPages(db, [page], request)).length === 0) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Reader-page budget and usage row (pages-api-meter.ts). 'default' is the main library, so it is
    // capped like the global twin; named tenants (partner reading rooms) are logged, never capped.
    const meter = await checkPagesApiBudget(request, { exempt: tenant !== 'default' });
    if (meter?.overBudget) {
      recordPagesApi(request, meter, { status: 429, pagesServed: 0 });
      return NextResponse.json(pagesApiOverBudgetBody(meter), { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'no-store' } });
    }

    // The notes layer (#7965): read while the page still carries translation.text, which goes no further.
    // `?full=true` is untouched: the whole stored document, raw `data` included (what an editor loads).
    let layers = new Map<string, ReaderTextLayer>();
    if (!full) ({ pages: [page], layers } = await takeReaderTextLayers(db, [page]));

    // Metered reader (#4357): the 'default' tenant is the main library, so it
    // meters like the global twin; named tenants (bph/kloss/…) are partner
    // reading rooms and stay exempt, as is a valid ?cite= citation token for
    // this page (published citations must always resolve). No-op unless
    // METERED_READER=1.
    [page] = await gatePagesForRequest(db, request, [page], {
      exempt: tenant !== 'default' || verifyCitationToken(id, searchParams.get('cite')),
    });

    // English edition, English leaf: serve the transcription, never the stored
    // English-to-English rewording (#7100).
    [page] = await serveEnglishOriginalPages(db, [page]);
    recordPagesApi(request, meter, { status: 200, pagesServed: pagesWithText([page]) });

    // Reader-path provenance: translation carries the invisible imprimatur
    // (deterministic, no ref — cache-safe). Mirrors the global twin.
    return NextResponse.json(forCaller(markPageForReader(applyReaderTextLayer(page, layers)), internal, { full }), {
      headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=60' }
    });
  } catch (error) {
    console.error('Error fetching page:', error);
    return NextResponse.json({ error: 'Failed to fetch page' }, { status: 500 });
  }
}

/**
 * PATCH /api/[tenant]/pages/[id] — replace a page's OCR / translation / summary.
 *
 * Gated at `editor` (#3511), matching both the UI gate and the global twin at
 * /api/pages/[id].
 *
 * The 403 below is DELIBERATE and must not be relaxed to match the global twin,
 * which now treats an absent tenant as global scope (#3542). Here `tenantId`
 * comes from resolving the `[tenant]` path segment, so failing to resolve one
 * means the caller named a tenant that does not exist — a misroute, not a global
 * call. The two routes differ because their tenant inputs differ.
 *
 * Note this is NOT the only route the reader's editor reaches: `pagesApi` builds
 * its URL from `window.location.pathname`, which is `/book/...` on the apex, so
 * `getTenantSlug()` returns '' and the request interceptor collapses `/api//` to
 * `/api/` — landing on the global twin. This route serves `/[tenant]/...` and
 * `/embed/[tenant]/...` paths.
 */
export const PATCH = withAuth(async (request, session, context) => {
  try {
    const { tenant, id } = await context.params;
    const db = await getDb();

    // Resolve tenant slug to UUID
    const tenantId = await resolveTenantId(tenant);
    if (!tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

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

    // Strip reader-path provenance marks from the incoming translation before
    // storing — the editor round-trips served (marked) text. Mirrors the
    // global twin; OCR deliberately untouched (never marked, and bidi control
    // marks can be genuine content there).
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
      { id, tenantId },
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
        editorRole: 'editor', editedBy: editedBy, sessionEmail, tenantId,
      }).catch(() => {});
    }
    if (body.translation) {
      recordCorrectionEvent({
        revision: translationRevision, after: body.translation.data,
        editorRole: 'editor', editedBy: editedBy, sessionEmail, tenantId,
      }).catch(() => {});
    }

    // Track edit for the book (fire and forget - don't block response)
    if (updatedPage.book_id) {
      db.collection('books').updateOne(
        { id: updatedPage.book_id, tenantId },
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

/**
 * DELETE /api/[tenant]/pages/[id] — hard-delete a page and renumber the rest.
 *
 * Gated at `admin`, matching the global twin at /api/pages/[id] (#3511). This
 * had drifted to the `withAuth` default of `reader`: unlike the text writes
 * above it creates no revision, so a wrong call was unrecoverable.
 */
export const DELETE = withAuth(async (request, session, context) => {
  try {
    const { tenant, id } = await context.params;
    const db = await getDb();

    // Resolve tenant slug to UUID
    const tenantId = await resolveTenantId(tenant);
    if (!tenantId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // Check if page exists
    const page = await db.collection('pages').findOne({ id, tenantId });
    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    // Delete the page
    await db.collection('pages').deleteOne({ id, tenantId });
    // Its vector must stop being served by semantic search (#6270).
    await withdrawPageVectors([id], { reason: 'removed', writer: 'DELETE /api/[tenant]/pages/[id]' });

    // Renumber remaining pages for this book - use bulkWrite for speed
    const remainingPages = await db.collection('pages')
      .find({ book_id: page.book_id, tenantId })
      .sort({ page_number: 1 })
      .toArray();

    // Bulk update all page numbers in one operation
    if (remainingPages.length > 0) {
      const bulkOps = remainingPages.map((p, i) => ({
        updateOne: {
          filter: { id: p.id, tenantId },
          update: { $set: { page_number: i + 1, updated_at: new Date() } }
        }
      }));
      await db.collection('pages').bulkWrite(bulkOps);
    }

    // Update book pages_count
    await db.collection('books').updateOne(
      { id: page.book_id, tenantId },
      { $set: { pages_count: remainingPages.length, updated_at: new Date() } }
    );

    return NextResponse.json({ success: true, deleted: id });
  } catch (error) {
    console.error('Error deleting page:', error);
    return NextResponse.json({ error: 'Failed to delete page' }, { status: 500 });
  }
}, { minRole: 'admin' });
