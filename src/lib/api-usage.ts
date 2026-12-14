/**
 * Append-only usage log for the public-API gate. One doc per gated call.
 *
 * Indexes (created lazily on first write — idempotent, MongoDB no-ops if present):
 *   - { ts: 1 } plain (NO TTL — retention is manual per #2976 decision 2026-07-05;
 *     prune with scripts/maintenance/prune-telemetry.mjs on explicit request only)
 *   - { user_id: 1, ts: -1 } for "what did this user do" views
 *   - { api_key_id: 1, ts: -1 } for "what is this key being used for"
 *   - { route: 1, ts: -1 } for hot-route analysis
 *
 * Writes are fire-and-forget; logging failures never affect the response.
 * IPs are hashed (SHA-256, 16 hex chars) so the collection isn't a PII liability
 * but we can still de-dupe by source.
 */
import { createHash } from 'crypto';
import { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { getClientIp } from '@/lib/rate-limit';
import type { ApiIdentity } from '@/lib/api-auth';
import { getBulkPagesLast24h } from '@/lib/dataset/access-logger';
import { DATASET_TIERS } from '@/lib/dataset/types';

const COLLECTION = 'api_usage';

let indexesEnsured = false;
async function ensureIndexes() {
  if (indexesEnsured) return;
  indexesEnsured = true;
  try {
    const db = await getDb();
    const col = db.collection(COLLECTION);
    await Promise.all([
      // Plain index — deliberately NO expireAfterSeconds. Automated retention
      // was removed per #2976 (decision 2026-07-05); pruning is manual via
      // scripts/maintenance/prune-telemetry.mjs. Do not re-add a TTL here.
      col.createIndex({ ts: 1 }),
      col.createIndex({ user_id: 1, ts: -1 }),
      col.createIndex({ api_key_id: 1, ts: -1 }),
      col.createIndex({ ip_hash: 1, ts: -1 }),
      col.createIndex({ route: 1, ts: -1 }),
    ]);
  } catch (e) {
    // Code 85 (IndexOptionsConflict): the legacy TTL index still exists on the
    // same key until the post-deploy swap (#2976 runbook,
    // scripts/maintenance/swap-ttl-to-plain-indexes.mjs) runs. Treat as ensured
    // so we don't re-attempt createIndex on every single write in the interim.
    if ((e as { code?: number } | null)?.code !== 85) indexesEnsured = false;
  }
}

function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

export interface LogApiUsageInput {
  request: NextRequest;
  identity: ApiIdentity;
  route: string;
  status: number;
  ms: number;
  wouldBlock: boolean;     // would the gate have blocked this call?
  blocked: boolean;        // did the gate actually block it (enforce mode)?
  reason?: string;
  /** Number of "billable" pages this call returned. Used by the bulk-page budget. */
  pagesServed?: number;
  /**
   * The book this call served, as the caller named it (id or slug), for a door
   * whose path does not name it: the MCP connector, where every row's path is
   * /api/mcp (#2223). Written as `book_ref`; absent on every other row.
   */
  bookRef?: string | null;
}

/** An unsettled reservation older than this is a dead call's, and no longer counts. Route maxDuration is 30s. */
export const RESERVATION_TTL_MS = 120_000;

/** Routes whose rows form their own budget pool and never count toward /text. */
export const SEPARATE_BUDGET_ROUTES = ['image', 'pages_api'];

/**
 * The same row as logApiUsage, as a promise, for callers that hand it to
 * next/server `after()` so the platform finishes the write after the response
 * (a floating promise can be frozen mid-insert on serverless; see mcp-usage.ts).
 */
export async function writeApiUsage(input: LogApiUsageInput): Promise<void> {
  await writeLogEntry(input);
}

export function logApiUsage(input: LogApiUsageInput): void {
  // Fire-and-forget; never await.
  void writeLogEntry(input).catch(() => {});
}

async function writeLogEntry(input: LogApiUsageInput, extra?: Record<string, unknown>) {
  await ensureIndexes();
  const db = await getDb();
  const ip = getClientIp(input.request);

  return db.collection(COLLECTION).insertOne({
    ts: new Date(),
    identity_kind: input.identity.kind,
    user_id: input.identity.userId || null,
    api_key_id: input.identity.apiKeyId || null,
    api_key_tier: input.identity.apiKeyTier || null,
    bot: input.identity.bot || null,
    route: input.route,
    method: input.request.method,
    path: input.request.nextUrl.pathname,
    // Which door the call came through (#7155). Deployment and alias hosts
    // reach Vercel without Cloudflare, so a read through one of them is
    // invisible to the edge logs; without this field it was invisible here too.
    host: (input.request.headers.get('host') || '').slice(0, 120) || null,
    status: input.status,
    ms: input.ms,
    ip_hash: hashIp(ip),
    user_agent: (input.request.headers.get('user-agent') || '').slice(0, 200),
    // Client hints, log-only (#4476) — same two fields /api/track records on
    // pageviews. API callers run none of our JavaScript, so this is the only
    // place a fake-Chrome client calling the API directly shows its hints:
    // real Chrome sends sec-ch-ua with a quoted platform; fleets have sent
    // none, or `Mac OS X` unquoted. null = header absent.
    ch_ua: input.request.headers.get('sec-ch-ua')?.slice(0, 160) ?? null,
    ch_platform: input.request.headers.get('sec-ch-ua-platform')?.slice(0, 40) ?? null,
    would_block: input.wouldBlock,
    blocked: input.blocked,
    reason: input.reason || null,
    pages_served: input.pagesServed || 0,
    ...(input.bookRef ? { book_ref: input.bookRef } : {}),
    ...extra,
  });
}

/**
 * One row of a page reservation (#855, src/lib/api-budget.ts reservePageBudget).
 * `pagesServed` may be negative (a hold given back). Every row of one
 * reservation carries the reservation's own `ts`, so they leave the budget sum
 * together after RESERVATION_TTL_MS. Insert-only: the web boxes may not update.
 */
export async function writeReservationRow(input: LogApiUsageInput, holdTs: Date): Promise<void> {
  await writeLogEntry(input, { reservation: true, ts: holdTs });
}

/**
 * Requests whose pages a reservation row already records. withApiAuth logs a
 * row per call and takes its pages from X-Pages-Served; for these it must not,
 * or the call is counted twice. Keyed by the Request object, like
 * inProcessCaller, so nothing a client sends can set it.
 */
const pagesRecordedFor = new WeakSet<Request>();
export function markPagesRecorded(request: Request): void { pagesRecordedFor.add(request); }
export function pagesRecorded(request: Request): boolean { return pagesRecordedFor.has(request); }


/**
 * Read pages-served-today for the budget gate. Sums `pages_served` over the
 * last 24h, scoped by the strongest identifier we have for the caller:
 *   apikey  → api_key_id
 *   session → user_id
 *   anon    → ip_hash (best-effort, hashed)
 *
 * Same-origin browser callers are scoped by ip_hash too. That's intentional —
 * a determined scraper can spoof Origin in server-to-server requests, but the
 * IP-scoped budget still bites.
 */
export async function getPagesServedLast24h(input: {
  identity: ApiIdentity;
  request: NextRequest;
  /**
   * Restrict the sum to one logical route (e.g. 'image'), so surfaces with
   * their own budgets don't drain each other's. Omitted = all routes (the
   * original /text behaviour — existing callers are unchanged).
   */
  route?: string;
  /** Sum only unsettled reservations: other calls of this caller in flight right now. */
  pendingOnly?: boolean;
}): Promise<number> {
  await ensureIndexes();
  const db = await getDb();
  const since = new Date(Date.now() - 24 * 3600 * 1000);

  // $ne, not $gt: a reservation gives pages back with a negative row (#855).
  const filter: Record<string, unknown> = { ts: { $gte: since }, pages_served: { $ne: 0 } };
  // A reservation (#855) that was never settled belongs to a call that died
  // (timeout, frozen instance). It stops counting after RESERVATION_TTL_MS, or a
  // reader whose call timed out would have spent the day's pages on nothing.
  filter.$or = [{ reservation: { $ne: true } }, { ts: { $gte: new Date(Date.now() - RESERVATION_TTL_MS) } }];
  if (input.pendingOnly) filter.reservation = true;
  // Image-proxy rows are a separate budget pool: an omitted route means "all
  // TEXT surfaces" (the pre-image-gate behaviour), never text + images —
  // otherwise 500 image loads would silently zero the same caller's /text
  // budget. Only an explicit route:'image' reads the image pool. The reader's
  // own page routes (route:'pages_api', src/lib/pages-api-meter.ts) are a pool
  // of their own for the same reason: reading on the site must not drain /text.
  filter.route = input.route ?? { $nin: SEPARATE_BUDGET_ROUTES };
  // A free key's allowance belongs to its holder, not to the key (#828): counted
  // per key, revoking a key and making a new one started the day again, and
  // accounts that hold several older keys had the cap once per key.
  // The pool is the holder's FREE keys, by id: a partner key under the same
  // account keeps its own count, and the holder's signed-in reading is the
  // session pool. Revoked keys stay in it, or a new key would start the day again.
  const holder = freeKeyHolder(input.identity);
  const pool = holder
    ? holderPoolKeyIds(
        input.identity.apiKeyId!,
        await db.collection('api_keys').find({ user_id: holder, key_hash: { $exists: true } }).project({ _id: 1, tier: 1 }).limit(HOLDER_POOL_MAX_KEYS).toArray(),
      )
    : null;
  if (pool) filter.api_key_id = { $in: pool };
  else if (input.identity.apiKeyId) filter.api_key_id = input.identity.apiKeyId;
  else if (input.identity.userId) filter.user_id = input.identity.userId;
  else filter.ip_hash = hashIp(getClientIp(input.request));

  const result = await db.collection(COLLECTION).aggregate([
    { $match: filter },
    { $group: { _id: null, total: { $sum: '$pages_served' } } },
  ]).toArray();

  const total = result[0]?.total || 0;

  // The bulk door (/api/dataset/v1/pages) logs to its own collection. A key's
  // text pool includes it, so one cap covers both doors, over the same rolling
  // 24 hours (#828). Only the text pool: `route` names a separate pool (images,
  // the reader). For a free key, every key in the holder's pool.
  if (input.identity.apiKeyId && input.route === undefined && !input.pendingOnly) {
    return total + await getBulkPagesLast24h(pool ?? [input.identity.apiKeyId]);
  }
  return total;
}

const ANON_TODAY_CACHE_MS = 45_000;
let anonToday: { day: string; at: number; total: number } | null = null;
let anonTodayInFlight: Promise<number> | null = null;

/** Test seam. */
export function resetAnonPagesCache(): void {
  anonToday = null;
  anonTodayInFlight = null;
}

/**
 * Pages of text served or reserved today (UTC) to callers with no account and no key, over all
 * addresses: the count behind the global anonymous ceiling (api-budget.ts). Same rows, same pool
 * and same reservation rule as getPagesServedLast24h. It scans the day's rows through the
 * { ts: 1 } index, which is too much per request, so the total is kept 45 s per instance and one
 * query at a time is in flight; being over the ceiling by a minute of traffic is accepted.
 */
export async function getAnonPagesServedToday(): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  if (anonToday && anonToday.day === day && Date.now() - anonToday.at < ANON_TODAY_CACHE_MS) return anonToday.total;
  if (anonTodayInFlight) return anonTodayInFlight;
  anonTodayInFlight = (async () => {
    try {
      await ensureIndexes();
      const db = await getDb();
      const result = await db.collection(COLLECTION).aggregate([
        { $match: {
          ts: { $gte: new Date(`${day}T00:00:00.000Z`) },
          identity_kind: 'anon',
          pages_served: { $ne: 0 },
          route: { $nin: SEPARATE_BUDGET_ROUTES },
          $or: [{ reservation: { $ne: true } }, { ts: { $gte: new Date(Date.now() - RESERVATION_TTL_MS) } }],
        } },
        { $group: { _id: null, total: { $sum: '$pages_served' } } },
      ], { maxTimeMS: 8000 }).toArray();
      const total = Math.max(0, result[0]?.total || 0);
      anonToday = { day, at: Date.now(), total };
      return total;
    } finally {
      anonTodayInFlight = null;
    }
  })();
  return anonTodayInFlight;
}

/**
 * The holder a FREE key's pages are counted against, or null when the count is
 * per key: a partner key's cap is set on that key by hand, so it stays per key.
 * An unknown or absent tier is the free tier, the same floor pickLimit uses.
 */
export function freeKeyHolder(identity: Pick<ApiIdentity, 'kind' | 'apiKeyId' | 'apiKeyTier' | 'userId'>): string | null {
  if (identity.kind !== 'apikey' || !identity.apiKeyId || !identity.userId) return null;
  return isFreeTier(identity.apiKeyTier) ? identity.userId : null;
}

/** An unknown or absent tier is the free tier, the same floor pickLimit uses. */
function isFreeTier(tier: unknown): boolean {
  return !tier || tier === 'explorer' || !(typeof tier === 'string' && tier in DATASET_TIERS);
}

/**
 * Far more keys than one account makes by hand (the most any holder had on
 * 2026-11-24 was under ten). No smaller: a holder who made and revoked keys
 * until the one that took today's pages fell out of the list would start again.
 */
const HOLDER_POOL_MAX_KEYS = 2000;

/**
 * The key ids whose pages count together for a free key: itself and every other
 * FREE key its holder has or had. A partner key under the same account is left
 * out, so its pages never count against the free allowance.
 */
export function holderPoolKeyIds(selfId: string, holderKeys: Array<{ _id?: unknown; tier?: unknown }>): string[] {
  return [...new Set([selfId, ...holderKeys.filter((k) => isFreeTier(k.tier)).map((k) => String(k._id))])];
}
