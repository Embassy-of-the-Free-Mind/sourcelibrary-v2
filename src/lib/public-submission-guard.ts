import { NextResponse } from 'next/server';
import { checkRateLimitShared, getClientIp } from '@/lib/rate-limit';

/**
 * Rate limit for the public, unauthenticated submission inboxes (#3509).
 *
 * Three routes accept writes from anyone — `/api/feedback`,
 * `/api/share-findings`, `/api/collection-proposals`. All three already cap
 * field sizes and land in an admin-reviewed queue that never renders publicly,
 * so the exposure is not injection; it is that a stranger can fill a human
 * being's worklist. `/api/mcp` sits behind `withApiAuth` (anon 60/hr) and so
 * covers MCP-originated writes, but each route is reachable directly, and the
 * on-page feedback widget posts to `/api/feedback` with no gate at all.
 *
 * This lives in one place rather than being inlined three times because the
 * recurring defect in this codebase is a fourth writer added later that quietly
 * skips the step (see the five `entities.books[]` writers, and the six search
 * boxes of which one logged nothing for four months). A new public submission
 * route calls this or it is unlimited.
 *
 * Uses the Mongo-backed limiter, not the in-memory one: these run on Vercel
 * where each instance has its own memory, so a per-instance counter is a
 * per-instance counter times however many instances are warm.
 */

/** Shared-Mongo limiter is keyed on this name — changing it resets the window. */
export type PublicSubmissionRoute =
  | 'feedback'
  | 'feedback-upload'
  | 'share-findings'
  | 'collection-proposals'
  | 'page-corrections'
  | 'pledge'
  | 'review-submit'
  | 'wikipedia-event'
  | 'view-count';

const LIMITS: Record<PublicSubmissionRoute, number> = {
  // A reader flagging translation issues page by page is doing exactly what we
  // asked them to, so this is the loosest of the three.
  feedback: 10,
  // Image attachments for the widget: up to four per message, and a reader
  // who attaches, deletes, and re-attaches burns a few more. Each upload is
  // also bounded in bytes by the route, so this caps R2 writes per address
  // rather than reader patience.
  'feedback-upload': 40,
  // A dossier and a collection proposal are both considered submissions; more
  // than a handful an hour from one address is not a person thinking.
  'share-findings': 5,
  'collection-proposals': 5,
  // A volunteer in a review shift (#6418) proposes span corrections page by
  // page. Proposals only land in `page_corrections` for a second reader; they
  // never touch `pages`. Note: calls arriving through the MCP server reach this
  // route from the server's own address, so MCP volunteers share one window.
  'page-corrections': 30,
  // A pledge from /pledge. Each one rings a phone and asks a person to write a letter,
  // so more than a few an hour from one address is not a donor.
  pledge: 5,
  // One volunteer judgment per call (/api/review/submit). The quick yes/no
  // queues are fast on purpose: the busiest hour in the 30 days to 2026-12-11
  // was 272 ratings, and review shifts run through the MCP server arrive from
  // the server's own address and share one window. So this is a ceiling on a
  // script, set well above any person: one rating every three seconds for an hour.
  'review-submit': 1200,
  // A state change in the Wikipedia playbook (claimed, posted, merged…): a
  // handful per article per person.
  'wikipedia-event': 120,
  // One counted view of a gallery image (/api/views). Not an inbox: nobody reads
  // these, but the count is shown on the image's page and each new target is a
  // new row. A reader flipping through a lightbox sends one every few seconds;
  // ten a minute for a whole hour is above that, and far below a script. The
  // whole collection held 120,760 views on 61,652 images on 2026-12-13.
  'view-count': 600,
};

const WINDOW_SECONDS = 3600;

/**
 * True when a caller-supplied JSON value is small enough to store. The public
 * inboxes keep a free-form `detail` object beside their validated fields; this
 * is its size cap. `null`/absent passes.
 */
export function jsonFitsWithin(value: unknown, maxChars: number): boolean {
  if (value == null) return true;
  try {
    return JSON.stringify(value).length <= maxChars;
  } catch {
    return false;
  }
}

/**
 * Returns a 429 response to send back, or `null` when the caller may proceed.
 *
 * If Mongo is slow or down, `checkRateLimitShared` degrades to the in-memory
 * per-instance cap rather than refusing — a limiter outage must not swallow a
 * reader's feedback.
 *
 * Note on the key: `getClientIp` reads `cf-connecting-ip` first, which is
 * correct behind the CDN (#3491) but is caller-supplied on any hostname that
 * bypasses Cloudflare. `alias-host-scope.ts` 308s those away from the API
 * surface, so the spoofable path is closed elsewhere rather than here — worth
 * re-checking if a new alias is ever allowed to serve `/api/*`.
 */
export async function guardPublicSubmission(
  request: Request,
  route: PublicSubmissionRoute,
): Promise<NextResponse | null> {
  const result = await checkRateLimitShared(
    { name: route, limit: LIMITS[route], windowSeconds: WINDOW_SECONDS },
    getClientIp(request),
  );

  if (result.allowed) return null;

  return NextResponse.json(
    { error: 'Too many submissions. Please try again later.' },
    { status: 429, headers: { 'Retry-After': String(result.retryAfter) } },
  );
}
