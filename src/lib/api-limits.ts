/**
 * THE limit matrix — single source of truth for every public-API number (#4366).
 *
 * Every surface that states OR enforces a limit reads this module:
 *   - enforcement: src/lib/api-auth.ts (request rates), src/lib/api-budget.ts
 *     (/text daily pages), src/lib/image-gate.ts (image daily budget),
 *     src/lib/dataset/api-keys.ts (per-key rpm)
 *   - docs: /developers limits table, and the numbers quoted in
 *     public/llms.txt + the MCP tool prose (pinned by
 *     tests/unit/api-limits-docs.test.ts — if you change a number here, that
 *     test walks you to every prose copy that must move with it)
 *
 * A limit that appears in prose but not here is a bug. Env vars still override
 * at the enforcement site (API_ANON_PAGES_PER_DAY etc. — instant rollback);
 * this module holds the DEFAULTS the docs promise.
 *
 * The ordering invariant (field research, #4366): identity is an upgrade at
 * every step — anon < session < free key < paid. A test pins it.
 */
import { DATASET_TIERS, type ApiKeyDoc } from '@/lib/dataset/types';
import type { ApiIdentity } from '@/lib/api-auth';

export const API_LIMITS = {
  /** Anonymous callers, per IP. */
  anon: {
    requestsPerHour: 60,
    pagesPerDay: 500,
    imagesPerDay: 500,
  },
  /**
   * An assistant reading for a person, proven by name AND published address
   * (src/lib/assistant-fetchers.ts). Still per IP, but one IP here is many people
   * (#8161), which is why it exceeds what one signed-in person gets. Not part of
   * the anon < session < key ordering: nobody can sign in to this tier.
   */
  assistantFetcher: {
    requestsPerHour: 1000,
    pagesPerDay: 2000,
  },
  /** Signed-in users (free account). */
  session: {
    requestsPerHour: 1000,
    pagesPerDay: 1000,
    imagesPerDay: 1000,
    /**
     * Pages with text served to one account by the reader's own page routes
     * (/api/pages/[id], /api/pages/batch): src/lib/pages-api-meter.ts. A pool of
     * its own, so reading on the site never drains the /text budget above.
     */
    readerPagesPerDay: 2000,
  },
  /** Free self-serve Explorer key — derived from the tier table. */
  explorerKey: {
    requestsPerMinute: DATASET_TIERS.explorer.requestsPerMinute,
    pagesPerDay: DATASET_TIERS.explorer.pagesPerDay,
    imagesPerDay: DATASET_TIERS.explorer.pagesPerDay,
  },
  /**
   * Paid tiers: pagesPerDay 0 = unlimited BY DESIGN (attribution, not quota).
   * One key can still be given its own daily cap (`rate_limit.pages_per_day`,
   * set through the admin route): pickLimit honours it. #828
   */
  paidKey: {
    unlimitedPages: true,
    requestsPerMinute: {
      language: DATASET_TIERS.language.requestsPerMinute,
      domain: DATASET_TIERS.domain.requestsPerMinute,
      full: DATASET_TIERS.full.requestsPerMinute,
      enterprise: DATASET_TIERS.enterprise.requestsPerMinute,
    },
  },
  /** Ungated-but-rate-limited public read routes, per IP per minute. */
  publicReads: {
    ngramsPerMinute: 60,
    dtsPerMinute: 120,
    iiifPerMinute: 300,
    datasetStatsPerMinute: 30,
    // The catalogue lookup behind the book editor's "search USTC" button. A
    // query that matches nothing scans the whole enrichments table until the
    // statement timeout, so this is far lower than the other reads.
    ustcSearchPerMinute: 20,
  },
} as const;

/**
 * Effective requests/minute for a key doc: the stored value when present
 * (admin can hand-tune a key), else the tier default. Old keys minted before a
 * tier raise keep working at least at the tier default.
 */
export function keyRequestsPerMinute(doc: {
  tier?: string;
  rate_limit?: { requests_per_minute?: number };
}): number {
  const tierDefault =
    DATASET_TIERS[(doc.tier || 'explorer') as keyof typeof DATASET_TIERS]?.requestsPerMinute ??
    DATASET_TIERS.explorer.requestsPerMinute;
  const stored = doc.rate_limit?.requests_per_minute;
  return Math.max(stored || 0, tierDefault);
}

/**
 * The identity a key doc stands for. Build it HERE, never inline: a door that
 * spells the object out by hand drops the key's own page cap and serves it at
 * the tier default (#828: the cap used to hold on the bulk door only).
 */
export function apiKeyIdentity(doc: ApiKeyDoc): ApiIdentity {
  const scope = keyCollections(doc);
  return {
    kind: 'apikey',
    apiKeyId: String(doc._id),
    userId: doc.user_id,
    apiKeyTier: doc.tier,
    // Number(): a value typed into the database by hand can be a string, and a
    // string cap read as "not a finite number", which is how no cap is spelled.
    apiKeyPagesPerDay: Number(doc.rate_limit?.pages_per_day) || 0,
    ...(scope ? { apiKeyCollections: scope } : {}),
  };
}

/**
 * The identity a connector account token stands for (#1699): the same
 * `session` identity a signed-in reader has on the site, so pickLimit gives the
 * session tier and getPagesServedLast24h counts by user id. One pool per person.
 * Marked `viaConnectorToken`, so partner-protected text stays what an anonymous
 * connector call gets (partnerTextAccess). Build it HERE, never inline at a tool.
 */
export function mcpAccountIdentity(userId: string): ApiIdentity {
  return { kind: 'session', userId, viaConnectorToken: true };
}

/**
 * The collection slugs a key is limited to, or undefined when it has no scope.
 * Read the scope HERE, never off the doc: a scope that is present but is not a
 * list (a string typed into the database by hand) is an EMPTY scope, which
 * covers nothing. Read as "no scope", a typo would be a key to the whole library.
 */
export function keyCollections(doc: { permissions?: { collections?: unknown } | null }): string[] | undefined {
  const raw = doc.permissions?.collections;
  if (raw === undefined || raw === null) return undefined;
  return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string') : [];
}

/**
 * True when a key is limited to some collections and this book is in none of
 * them. A key with no `collections` covers every book. Fails closed: a scoped
 * key and a book with no `collections` field (or a projection that left it out)
 * is out of scope, never in.
 */
export function keyOutOfScope(
  identity: Pick<ApiIdentity, 'kind' | 'apiKeyCollections'>,
  book: { collections?: unknown } | null | undefined,
): boolean {
  if (identity.kind !== 'apikey' || !Array.isArray(identity.apiKeyCollections)) return false;
  const tagged = Array.isArray(book?.collections) ? (book!.collections as unknown[]) : [];
  return !identity.apiKeyCollections.some((slug) => tagged.includes(slug));
}

/** The 403 body for a scoped key asking for a book outside its collections. */
export function keyScopeRefusalBody(identity: Pick<ApiIdentity, 'apiKeyCollections'>, readOnSite?: string) {
  return {
    error: 'out_of_scope',
    message: `This key covers the books in these collections: ${(identity.apiKeyCollections ?? []).join(', ') || '(none)'}. This book is in none of them.${readOnSite ? ` You can still read it on the site: ${readOnSite} .` : ''} If the project needs more, write to team@sourcelibrary.org.`,
    collections: identity.apiKeyCollections ?? [],
    ...(readOnSite ? { read_on_site: readOnSite } : {}),
  };
}
