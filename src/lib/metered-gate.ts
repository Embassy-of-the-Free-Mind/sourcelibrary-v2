/**
 * Metered-reader enforcement for the page-content API routes (#4357 Phase 2).
 *
 * The reader's client-side page turns fetch content from /api/pages/[id],
 * /api/pages/batch and their /api/[tenant]/ twins — so this, not the ISR
 * HTML, is where the wall actually holds. The ISR reader page applies the
 * same policy to the first page it embeds (see free-preview.ts for the
 * policy and the master METERED_READER switch).
 *
 * Like anon-gate.ts (and unlike withApiAuth), same-origin browser traffic is
 * NOT exempt — metering logged-out humans in the reader is the whole point.
 * Exempt: signed-in sessions, cron/pipeline (Bearer CRON_SECRET), trusted
 * bots (search crawlers, user-initiated assistant fetches, API-key holders,
 * our MCP server — bot-gate's isTrustedBot), and any tenant-scoped request
 * (partner reading rooms; the routes pass `exempt` for those).
 */
import type { Db } from 'mongodb';
import { auth } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { getClientIp } from '@/lib/rate-limit';
import { anonymizeIp } from '@/lib/anonymize-ip';
import { classifyHeaders, verdictFields } from '@/lib/analytics-ingest';
import { hasCronAuth } from '@/lib/book-access';
import { isTrustedBot } from '@/lib/bot-gate';
import { meteredReaderEnabled, isPageFree, stripGatedPage, type GateInfo } from '@/lib/free-preview';
import { clientCountry } from '@/lib/client-ip';
import { shadowWall } from '@/lib/wall-shadow';
import { recordReaderPages } from '@/lib/reader-activity';

/**
 * One row per walled request in analytics_events (same shape as
 * anon-gate.ts's logGateHit) — the conversion signal Phase 3 pricing needs.
 * Fire-and-forget; never throws, never delays the response.
 */
function logGateHit(request: Request, pagesGated: number): void {
  try {
    const country = clientCountry(request.headers) || 'Unknown';
    const ip = anonymizeIp(getClientIp(request) || 'unknown');
    // rateCapped: false, so a wall hit is not also counted against the event cap.
    const classified = classifyHeaders(request.headers, { rateCapped: false });
    Promise.race([
      (async () => {
        const db = await getDb();
        await db.collection('analytics_events').insertOne({
          event: 'gate_hit', feature: 'metered-reader', pages_gated: pagesGated,
          country, ip,
          // Class, signals and visit key, as on every analytics row (#850).
          ...(await verdictFields(request.headers, classified)),
          timestamp: new Date(), created_at: new Date(),
        });
      })(),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]).catch(() => {});
  } catch {
    /* never throw */
  }
}

/**
 * Is this request an anonymous human the metered reader applies to?
 * False whenever metering is off, or the caller is cron, signed in, or a
 * trusted bot. Used by full-text surfaces (DTS document, /text) to extend
 * their existing bot clamp to anonymous humans with the same free-sample
 * math, without duplicating the exemption ladder.
 */
export async function isMeteredAnonRequest(request: Request): Promise<boolean> {
  if (!meteredReaderEnabled()) return false;
  return isAnonymousCaller(request);
}

/**
 * Is this caller anonymous: no signed-in session, no cron secret, not a
 * trusted bot (which covers API-key holders and our MCP server)? Unlike
 * isMeteredAnonRequest this does NOT consult the METERED_READER switch: it is
 * for doors that are closed to anonymous callers by decision, not by the
 * metering rollout (in-book search, #1470).
 */
export async function isAnonymousCaller(request: Request): Promise<boolean> {
  if (hasCronAuth(request)) return false;
  const session = await auth().catch(() => null);
  if (session?.user) return false;
  if (await isTrustedBot(request)) return false;
  return true;
}

type PageDoc = Record<string, unknown> & {
  book_id?: string;
  page_number?: number | null;
  seo_indexable?: boolean;
};

/**
 * Apply the metered-reader policy to page docs about to be returned to the
 * client: strip the text from pages outside their book's free sample unless
 * the caller is entitled to them. Returns the input array (same order),
 * with gated pages replaced by stripped copies.
 *
 * `exempt` short-circuits everything (tenant-scoped routes pass true).
 * With METERED_READER unset this returns `pages` untouched; the shadow log
 * (wall-shadow.ts) then records, after the response, what the wall would have done.
 */
export async function gatePagesForRequest<T extends PageDoc>(
  db: Db,
  request: Request,
  pages: T[],
  { exempt = false, asAnon = false }: { exempt?: boolean; asAnon?: boolean } = {},
): Promise<T[]> {
  if (pages.length === 0) return pages;
  // Every page-content door passes through here, so this is where a signed-in
  // account's reading is counted (v3#1467) — tenant rooms included.
  recordReaderPages(db, request, pages);
  if (exempt) return pages;
  if (!meteredReaderEnabled()) {
    shadowWall(db, request, pages);
    return pages;
  }
  // `asAnon`: the caller is a signed-out MCP client whose request reached us as
  // our own trusted self-call, so the ladder below would wave it through. Skip it.
  if (!asAnon) {
    if (hasCronAuth(request)) return pages;

    const session = await auth().catch(() => null);
    if (session?.user) return pages;
    if (await isTrustedBot(request)) return pages;
  }

  // pages_count per distinct book (usually exactly one — the reader batches
  // within a single book).
  const bookIds = [...new Set(pages.map((p) => p.book_id).filter(Boolean))] as string[];
  if (bookIds.length === 0) return pages;
  const books = await db.collection('books').find(
    { id: { $in: bookIds } },
    { projection: { _id: 0, id: 1, pages_count: 1 }, maxTimeMS: 5000 }
  ).toArray();
  const pagesCountByBook = new Map(books.map((b) => [b.id as string, (b.pages_count as number) || 0]));

  let gatedCount = 0;
  const result = pages.map((p) => {
    const pagesCount = pagesCountByBook.get(p.book_id as string);
    // A page whose book we can't resolve stays ungated: fail open — a
    // transient lookup miss must not wall content the policy says is free.
    if (pagesCount === undefined) return p;
    if (isPageFree(p, pagesCount)) return p;
    gatedCount++;
    return stripGatedPage(p, pagesCount) as unknown as T;
  });

  if (gatedCount > 0) logGateHit(request, gatedCount);
  return result;
}

/**
 * For a route that serves ONE page's text in its own shape (revisions, word
 * alignment, transliteration, an edition's text): the gate info when this
 * caller may not read this page's text, else null. A thin wrapper over
 * gatePagesForRequest, so the exemption ladder, the free-sample math and the
 * gate_hit row are the same ones every other door uses.
 *
 * The page needs `book_id`, `page_number` and `seo_indexable` (project them).
 */
export async function pageGateForRequest(
  db: Db,
  request: Request,
  page: PageDoc,
  opts: { exempt?: boolean; asAnon?: boolean } = {},
): Promise<GateInfo | null> {
  const [out] = await gatePagesForRequest(db, request, [page], opts);
  const gated = out as PageDoc & { gated?: boolean; gate?: GateInfo };
  return gated?.gated ? (gated.gate ?? null) : null;
}

/**
 * The 401 a text route returns to an anonymous caller past the free sample.
 * Same `requires_signin` key the download routes use, plus the gate info the
 * reader's sign-in pane reads. Never cached: a signed-in reader asking the
 * same URL must not be served this.
 */
export function meteredSignInResponse(gate?: GateInfo | null): Response {
  return Response.json(
    {
      error: 'Sign in to read the rest of this book. It is free.',
      requires_signin: true,
      gated: true,
      ...(gate ? { gate } : { sign_in_url: '/auth/signin' }),
    },
    { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
  );
}
