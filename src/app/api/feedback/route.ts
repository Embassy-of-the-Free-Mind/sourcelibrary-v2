import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getDb } from '@/lib/mongodb';
import { pageReportState } from '@/lib/page-report-status';
import { withAdminAuth } from '@/lib/auth-helpers';
import { guardPublicSubmission } from '@/lib/public-submission-guard';
import { getClientIp } from '@/lib/rate-limit';

import { MAX_FEEDBACK_MESSAGE, MIN_FEEDBACK_MESSAGE } from '@/lib/feedback-limits';
import { sanitizeFeedbackImages } from '@/lib/feedback-images';
import { parsePageReport, pageReportMessage } from '@/lib/page-report';
import { resolveTenantFromRequest } from '@/proxy';
import { resolveTenantId } from '@/lib/tenant-context';
import { sisterSite, sisterCorsHeaders } from '@/lib/sister-sites';
import { sendFeedbackAlert } from '@/lib/feedback-alert';

/**
 * One constant, shared with the `submit_feedback` tool schema that advertises it.
 * Previously two literals kept in step by a comment — the same shape as the MCP
 * server version, which was written three times and drifted to three values on
 * the same day (#3715).
 */
const MAX_MESSAGE = MAX_FEEDBACK_MESSAGE;

/**
 * Which tenant a submission came from, resolved here from the request — never
 * from the JSON body, and never from the `x-tenant-*` headers: the proxy sets
 * those when it resolves a tenant but does not strip a client-sent copy when it
 * doesn't, so on a global request they are whatever the caller said (#4977).
 *
 * The proxy's own resolver covers the subdomain (bph.sourcelibrary.org), a
 * `/bph/...` page, and the Referer of a root /api call fired from one. It does
 * not cover the partner iframe: there the Referer is `/embed/<slug>/...`, whose
 * first segment is `embed`, so that one case is read here and checked against
 * the tenants collection.
 *
 * Best-effort: this route is also the write path for the widget inside the
 * partner iframe, so a failure files the row untagged rather than losing it.
 */
async function resolveFeedbackTenant(
  request: NextRequest,
): Promise<{ tenant_slug: string | null; tenant_id: string | null; tenant_source: string }> {
  try {
    const resolved = await resolveTenantFromRequest(request);
    if (resolved) return { tenant_slug: resolved.slug, tenant_id: resolved.id, tenant_source: resolved.source };

    const referer = request.headers.get('referer');
    const embedSlug = referer ? new URL(referer).pathname.match(/^\/embed\/([a-z0-9-]+)(?:\/|$)/)?.[1] : null;
    if (embedSlug) {
      const id = await resolveTenantId(embedSlug);
      if (id) return { tenant_slug: embedSlug, tenant_id: id, tenant_source: 'embed-referer' };
    }
  } catch {
    // fall through: untagged
  }
  // `tenant_slug: null` is a positive "global" answer; rows written before this
  // field existed lack it entirely, and the triage script tells the two apart.
  return { tenant_slug: null, tenant_id: null, tenant_source: 'none' };
}

// POST /api/feedback — save feedback. A sister site's widget (src/lib/sister-sites.ts)
// posts here cross-origin, so every response, the 429 and 400s included, carries
// its CORS headers; for any other caller the headers are empty.
export async function POST(request: NextRequest) {
  const response = await saveFeedback(request);
  for (const [k, v] of Object.entries(sisterCorsHeaders(request))) response.headers.set(k, v);
  return response;
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: sisterCorsHeaders(request) });
}

async function saveFeedback(request: NextRequest): Promise<NextResponse> {
  try {
    const limited = await guardPublicSubmission(request, 'feedback');
    if (limited) return limited;

    const body = await request.json();
    const { page, name, email, wantsToHelp, images: rawImages } = body;

    // A page report (the reader's "report a problem with this page" control) may
    // arrive with no comment at all — the class, or the bare flag, IS the message.
    // It is stored as an ordinary feedback row with a structured `page_report`
    // beside the message, so every existing triage surface reads it unchanged.
    const pageReport = parsePageReport(body.page_report);
    const comment = typeof body.message === 'string' ? body.message.trim() : '';
    const message = pageReport ? pageReportMessage(pageReport, comment) : body.message;

    if (!message || typeof message !== 'string' || message.trim().length < MIN_FEEDBACK_MESSAGE) {
      return NextResponse.json({ error: 'Message is required' }, { status: 400 });
    }

    // Say WHAT the limit is and what arrived. A bare "Message too long" gives an
    // automated caller nothing to aim at, so it has to binary-search the ceiling
    // by trial — reported by an MCP client that lost two submissions to it
    // (#3653). The other public write routes (share-findings,
    // collection-proposals) already name their maxima; this one did not.
    if (message.length > MAX_MESSAGE) {
      return NextResponse.json({
        error: `Message too long: ${message.length} characters received, maximum ${MAX_MESSAGE}`,
        max_length: MAX_MESSAGE,
        received_length: message.length,
      }, { status: 400 });
    }

    const db = await getDb();
    // cf-connecting-ip first: behind the CDN, x-forwarded-for is a Cloudflare
    // edge node, so reading it first filed every submission under ~15 shared
    // addresses (#3491). Same helper the limiter above keys on.
    // Stored as a truncated hash, not the raw address (same scheme as
    // api-usage/mcp-usage): same submitter → same hash, so abuse triage still
    // correlates, but no full IP is retained. /privacy promises this.
    const ipHash = createHash('sha256').update(getClientIp(request)).digest('hex').slice(0, 16);
    const trimmedEmail = email?.trim()?.toLowerCase() || null;
    const wantsHelp = wantsToHelp === true;

    // The MCP server proxies submit_feedback to this route server-side with its
    // own User-Agent, so the UA prefix is the one reliable origin signal we have.
    // Agent-written reports have a very different profile from human submissions
    // (long, high-volume, confidently wrong at a nontrivial rate), so the triage
    // surfaces split on this field. Backfill for pre-existing rows:
    // scripts/maintenance/backfill-feedback-channel.mjs
    const userAgent = request.headers.get('user-agent') || null;
    const channel = userAgent?.startsWith('SourceLibrary-MCP') ? 'mcp' : 'web';

    // Attachments arrive as URLs already written by /api/feedback/upload. Only
    // URLs of that route's exact shape survive; anything else is dropped rather
    // than rejected, so a stale attachment never costs the reader their message.
    const images = sanitizeFeedbackImages(rawImages);
    const tenant = await resolveFeedbackTenant(request);
    // A sister site's page is stored as a full URL, so the admin inbox link opens
    // the page the reader was on rather than the same path on this site.
    const sister = sisterSite(request);
    const pageValue = page && sister && typeof page === 'string' && page.startsWith('/') ? `${sister.origin}${page}` : page || null;

    const doc = {
      message: message.trim(),
      page: pageValue,
      name: name?.trim() || null,
      email: trimmedEmail,
      ip_hash: ipHash,
      user_agent: userAgent,
      channel,
      ...tenant,
      ...(sister ? { site: sister.site } : {}),
      created_at: new Date(),
      read: false,
      wants_to_help: wantsHelp,
      // Absent, never an empty array: rows without pictures stay shaped like
      // every row before this field existed.
      ...(images.length ? { images } : {}),
      ...(pageReport ? { page_report: pageReport } : {}),
    };

    await db.collection('feedback').insertOne(doc);
    // Tell someone a reader wrote (ntfy alarm topic), after the response is sent.
    // Outside a request scope (unit tests) after() throws; send inline then.
    try { after(() => sendFeedbackAlert(doc)); } catch { void sendFeedbackAlert(doc); }

    // Upsert a lightweight volunteer record when the user checks "I'd like to help".
    // Full survey (languages, interests) is captured in /welcome or follow-up.
    if (wantsHelp && trimmedEmail && trimmedEmail.includes('@')) {
      await db.collection('volunteers').updateOne(
        { email: trimmedEmail },
        {
          $setOnInsert: {
            email: trimmedEmail,
            name: name?.trim() || null,
            languages: [],
            interests: [],
            source: 'feedback_widget',
            ip_hash: ipHash,
            created_at: new Date(),
            contacted: false,
          },
          $push: {
            signals: {
              type: 'feedback',
              message: message.trim(),
              page: pageValue,
              at: new Date(),
            },
          },
        } as Record<string, unknown>,
        { upsert: true }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Feedback error:', error);
    return NextResponse.json({ error: 'Failed to save feedback' }, { status: 500 });
  }
}

// GET /api/feedback — list feedback (admin only — contains PII: IPs, emails)
// Query params:
//   ?status=unread|read|addressed   filter by lifecycle state
//   ?channel=mcp|web                filter by submission channel (mcp = agent via MCP tool)
//   ?unread=true                    legacy, equivalent to ?status=unread
export const GET = withAdminAuth(async (request: NextRequest) => {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 200);
    const offset = parseInt(searchParams.get('offset') || '0');
    const unreadOnly = searchParams.get('unread') === 'true';
    const status = searchParams.get('status'); // 'unread' | 'read' | 'addressed'
    const channel = searchParams.get('channel'); // 'mcp' | 'web'

    const db = await getDb();

    const query: Record<string, unknown> = {};
    if (unreadOnly || status === 'unread') {
      query.read = { $ne: true };
    } else if (status === 'read') {
      query.read = true;
      query.addressed = { $ne: true };
    } else if (status === 'addressed') {
      query.addressed = true;
    }
    // 'web' matches rows without the field so pre-backfill data still lists as human.
    const channelCond: Record<string, unknown> =
      channel === 'mcp' ? { channel: 'mcp' } :
      channel === 'web' ? { channel: { $ne: 'mcp' } } : {};
    Object.assign(query, channelCond);

    const [items, total, counts, channelCounts] = await Promise.all([
      db.collection('feedback')
        .find(query)
        .sort({ created_at: -1 })
        .skip(offset)
        .limit(limit)
        .toArray(),
      db.collection('feedback').countDocuments(query),
      // Lifecycle counts within the selected channel, so the tabs stay truthful.
      Promise.all([
        db.collection('feedback').countDocuments({ read: { $ne: true }, ...channelCond }),
        db.collection('feedback').countDocuments({ read: true, addressed: { $ne: true }, ...channelCond }),
        db.collection('feedback').countDocuments({ addressed: true, ...channelCond }),
      ]).then(([unread, read, addressed]) => ({ unread, read, addressed })),
      // Open (not-addressed) totals per channel, regardless of the active filter.
      Promise.all([
        db.collection('feedback').countDocuments({ addressed: { $ne: true }, channel: { $ne: 'mcp' } }),
        db.collection('feedback').countDocuments({ addressed: { $ne: true }, channel: 'mcp' }),
      ]).then(([web, mcp]) => ({ web, mcp })),
    ]);

    // Page reports carry what readers are told on that page (v3#2307), which depends on whether the
    // page's text changed after the report: the admin card shows the same sentence.
    const reportedPageIds = [...new Set(items.map((i) => i.page_report?.page_id).filter((x): x is string => typeof x === 'string'))];
    if (reportedPageIds.length) {
      const pages = await db.collection('pages')
        .find({ id: { $in: reportedPageIds } }, { projection: { _id: 0, id: 1, 'ocr.updated_at': 1, 'translation.updated_at': 1 } })
        .maxTimeMS(3000)
        .toArray()
        .catch(() => []);
      const revised = new Map<string, Date>();
      for (const p of pages) {
        const t = [p.ocr?.updated_at, p.translation?.updated_at].filter(Boolean).map((d) => new Date(d)).sort((x, y) => +x - +y).at(-1);
        if (t) revised.set(p.id, t);
      }
      for (const i of items) {
        const pid = i.page_report?.page_id;
        if (typeof pid === 'string') i.page_status = pageReportState(i as unknown as Parameters<typeof pageReportState>[0], revised.get(pid) ?? null);
      }
    }

    return NextResponse.json({ feedback: items, total, counts, channel_counts: channelCounts });
  } catch (error) {
    console.error('Feedback list error:', error);
    return NextResponse.json({ error: 'Failed to load feedback' }, { status: 500 });
  }
});
