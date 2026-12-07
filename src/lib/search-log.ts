/**
 * Append-only query log for direct (non-MCP) search endpoints.
 *
 * The MCP path already logs to `mcp_tool_calls` (one doc per tool call, with
 * args.query). This collection fills the gap for callers that hit /api/search
 * and /api/search/semantic directly — browser users, scrapers, partner sites.
 *
 * Indexes (created lazily, idempotent):
 *   - { ts: 1 } plain (NO TTL — retention is manual per #2976 decision 2026-07-05)
 *   - { route: 1, ts: -1 }
 *   - { ip_hash: 1, ts: -1 }
 *
 * Fire-and-forget — logging failures never affect the response. Written through
 * `after()` (deferDbWrite, src/lib/mcp-usage.ts says why a bare floating promise
 * loses rows on serverless), which also lets a row wait for `vector_shadow`.
 * IPs are hashed (SHA-256, 16 hex chars) to keep the collection PII-light.
 */
import { createHash } from 'crypto';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { getClientIp } from '@/lib/rate-limit';
import type { ApiIdentity } from '@/lib/api-auth';
import { getTenantContextFromRequest } from '@/lib/tenant-context';
import { classifyHeaders, resolveHostFromHeaders, verdictFields } from '@/lib/analytics-ingest';
import { deferDbWrite } from '@/lib/mcp-usage';
import { inProcessCaller } from '@/lib/inprocess-caller';
import type { VectorShadow } from '@/lib/vector-search';
import type { KeywordShadow } from '@/lib/keyword-search';

const COLLECTION = 'search_queries';
const MAX_QUERY_LEN = 500;

let indexesEnsured = false;
async function ensureIndexes() {
  if (indexesEnsured) return;
  indexesEnsured = true;
  try {
    const db = await getDb();
    const col = db.collection(COLLECTION);
    await Promise.all([
      // Plain index — deliberately NO expireAfterSeconds (#2976, 2026-07-05).
      // Pruning is manual via scripts/maintenance/prune-telemetry.mjs.
      col.createIndex({ ts: 1 }),
      col.createIndex({ route: 1, ts: -1 }),
      col.createIndex({ ip_hash: 1, ts: -1 }),
    ]);
  } catch (e) {
    // Code 85 (IndexOptionsConflict): a legacy TTL index may still exist on
    // the same key (search_queries.ts_1 is TTL in prod until a human swaps it
    // — see #2976). Treat as ensured so we don't retry on every write.
    if ((e as { code?: number } | null)?.code !== 85) indexesEnsured = false;
  }
}

function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

export interface LogSearchQueryInput {
  request: NextRequest;
  identity?: ApiIdentity;
  /** Logical route name, e.g. 'search', 'search.semantic.book', 'search.semantic.page' */
  route: string;
  /** The user-supplied query string (will be truncated to MAX_QUERY_LEN). */
  query: string;
  /** Total result count returned to the caller, if available. */
  total?: number;
  /** Wall-clock duration in ms. */
  ms: number;
  /** False if the request errored. */
  ok: boolean;
  /** Free-form bag of filter params (language, year range, etc.). Values
   *  are coerced to primitives; arrays of strings preserved. */
  filters?: Record<string, unknown>;
  /** Per-lane latency breakdown for `/api/search` (book / page / semantic_book /
   *  semantic_page). Total wall-clock = max(lanes) since they run in parallel.
   *  Lets us correlate slow queries with which lane stalled. */
  stage_ms?: Record<string, number>;
  /** True if the page-content Atlas Search lane hit its hardcoded timeout and
   *  returned empty results. Used to size the quality-vs-latency tradeoff. */
  page_search_timed_out?: boolean;
  /** Lanes that errored or timed out and returned nothing for this request
   *  (`book`, `page`, `page_rollup`, `semantic_book`, `semantic_page`). The
   *  response already says so (`partial`, `degraded_lanes`); without it here
   *  there is no way to count how often a lane drops out (#5905). */
  degraded_lanes?: string[];
  /** VECTOR_SEARCH_MODE=shadow (#6821): the page-vector service beside match_semantic for
   *  this request's semantic page lane — ms on each side and overlap@k. One sub-document,
   *  absent when the shadow is off or the lane did not run. Awaited after the response. */
  vector_shadow?: Promise<VectorShadow | null>;
  /** KEYWORD_SEARCH_MODE=shadow (#6852): the keyword page service beside the Atlas page lane —
   *  ms on each side and recall of Atlas's pages and roll-up books. Absent when the shadow is off
   *  or the lane did not ask Atlas. Awaited after the response. */
  keyword_shadow?: Promise<KeywordShadow | null>;
}

export function logSearchQuery(input: LogSearchQueryInput): void {
  deferDbWrite(() => writeEntry(input));
}

async function writeEntry(input: LogSearchQueryInput) {
  if (!input.query || input.query.trim().length < 1) return; // skip empty
  await ensureIndexes();
  const db = await getDb();
  const ip = getClientIp(input.request);

  const filters: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.filters || {})) {
    if (v == null) continue;
    if (typeof v === 'string') filters[k] = v.slice(0, 100);
    else if (typeof v === 'number' || typeof v === 'boolean') filters[k] = v;
    else if (Array.isArray(v)) filters[k] = v.slice(0, 10).map(x => String(x).slice(0, 100));
  }

  // Tenant + host are derived here rather than threaded through every caller.
  // This log had NEITHER field, which made its four months of rows structurally
  // unattributable: a partner subdomain's `/search?q=…` is rewritten by
  // proxy.ts to `/embed/<tenant>/search`, which re-exports the main SearchPage
  // and therefore lands in `/api/search` — indistinguishable from a main-site
  // search. A usage report consequently labelled the whole table "main site
  // only", which it never was. Deriving inside the writer means a new caller
  // cannot forget it (see src/lib/search-event-log.ts for the sibling rule).
  const tenant = getTenantContextFromRequest(input.request.headers);
  // Settled by now in practice (the service call is bounded at 400 ms and runs beside a ~1 s RPC).
  const vectorShadow = input.vector_shadow ? await input.vector_shadow.catch(() => null) : null;
  // A search the MCP route ran in-process carries the MCP caller (#4307); the
  // semantic route takes no identity argument of its own.
  const identity = input.identity ?? inProcessCaller(input.request);
  // Bounded too: the service call at 1.5 s, then one indexed books find for the live set.
  const keywordShadow = input.keyword_shadow ? await input.keyword_shadow.catch(() => null) : null;
  // The same verdict the pageview and event writers store (#850, #804 item 6): a class, the
  // signals behind it (our own search probe is `own_tool`), and the visit key, which is what
  // lets a search be joined to a reader who also opened a page that day. Every row is still
  // kept: a slow search by a bot is still a slow search. rateCapped: false because the
  // search_query event for this same request already asked the cap.
  const verdict = await verdictFields(
    input.request.headers,
    classifyHeaders(input.request.headers, { rateCapped: false }),
  );

  await db.collection(COLLECTION).insertOne({
    ts: new Date(),
    route: input.route,
    query: input.query.slice(0, MAX_QUERY_LEN),
    total: input.total ?? null,
    ms: input.ms,
    ok: input.ok,
    identity_kind: identity?.kind || 'anon',
    user_id: identity?.userId || null,
    api_key_id: identity?.apiKeyId || null,
    tenant_id: tenant?.id || null,
    tenant_slug: tenant?.slug || null,
    host: resolveHostFromHeaders(input.request.headers),
    ip_hash: hashIp(ip),
    user_agent: (input.request.headers.get('user-agent') || '').slice(0, 200),
    ...verdict,
    filters,
    ...(input.stage_ms ? { stage_ms: input.stage_ms } : {}),
    ...(input.page_search_timed_out ? { page_search_timed_out: true } : {}),
    ...(input.degraded_lanes && input.degraded_lanes.length > 0 ? { degraded_lanes: input.degraded_lanes.slice(0, 10) } : {}),
    ...(vectorShadow ? { vector_shadow: vectorShadow } : {}),
    ...(keywordShadow ? { keyword_shadow: keywordShadow } : {}),
  });
}
