import { NextResponse, NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import authorCanonicalRedirects from '@/lib/author-canonical-redirects.json';
import { getProviderPrefixRedirect, TENANT_ROOT_PATHS } from '@/lib/provider-prefix';
import { getRoomSlugFromPathname } from '@/lib/reading-rooms-paths';
import { getRoomEmbedOrigins } from '@/lib/reading-rooms';
import { isGlobalOnlyTenantPath } from '@/lib/tenant-global-paths';
import { TENANT_SUBDOMAINS } from '@/lib/tenant-subdomains';
import { PREFIXED_LOCALES } from '@/lib/locale-path';
import { retiredCollectionMessage } from '@/lib/retired-collections';
import { tenantCatalogReferencesBook } from '@/lib/tenant-catalog-books';
import { bphBookRedirectTarget, getBphBookKeys } from '@/lib/bph-book-redirect';
import {
  shouldRedirectToCanonical,
  canonicalUrl,
  aliasPolicyForHost,
  isPreviewGatedPath,
  previewGateResponse,
} from '@/lib/alias-host-scope';
import { isBlockedNetwork, BLOCKED_NETWORK_RESPONSE } from '@/lib/blocked-networks';
import { verifiedAssistantFetcher } from '@/lib/assistant-fetchers';
import { clientCountry, onReaderOriginBox, trustedClientIp } from '@/lib/client-ip';
import { hasVerifiedCredential } from '@/lib/preview-credential';
import { isForgedChrome, FORGED_CHROME_RESPONSE } from '@/lib/client-hint-gate';
import { isProtectedSurface, surfaceRefusal, SURFACE_REFUSED_RESPONSE } from '@/lib/partner-access';
import { classifyAgentRequest, recordAgentRequest } from '@/lib/agent-requests';
import { recordBotAccess } from '@/lib/bot-access-log';
import { logBotRead, bookSegmentFromPath } from '@/lib/bot-reads';
import { isTrustedByUserAgent, namesUserFetchAgent } from '@/lib/bot-gate';
import { closesSinglePagesTo, isHighlightPageAddress, singlePageCrawlerResponse, singlePageFrontPage } from '@/lib/single-page-crawlers';
import { getToken } from 'next-auth/jwt';
import { pageStatusFor } from '@/lib/page-status';
import { pageStatusDecision } from '@/lib/page-status-gate';

// Precomputed variant-slug → canonical-slug map for /author URL dedup (#2250).
// Bundled because the proxy runs at the edge with no DB access; regenerate with
// scripts/maintenance/build-author-redirect-map.mjs when the authors thesaurus changes.
const AUTHOR_CANONICAL_REDIRECTS = authorCanonicalRedirects as Record<string, string>;

// Famous-text slugs that readers guess as a book URL but that we hold across
// several editions (no single canonical book to land on). Map the guessed slug
// to a library search so they see every edition and choose. `corpus-hermeticum`
// itself is a hidden, empty stub book squatting the slug, so the /book route
// would otherwise render "Book Not Found" (it arrives as direct-typed traffic).
const BOOK_SLUG_SEARCH_REDIRECTS: Record<string, string> = {
  'corpus-hermeticum': 'corpus hermeticum',
};

// --- Tenant routing ---

// First-segment slugs that map to a subdomain tenant via path-based access
// (e.g. sourcelibrary.org/bph). After the tenant-as-filter migration (see
// .claude/docs/tenant-architecture-migration.md), every other route is a
// global root — tenant context is supplied by the proxy via x-tenant-* headers
// when a subdomain or this set matches, and the dynamic [tenant] segment
// rejects everything else. Defined in provider-prefix.ts so the provider
// strip below stays mutually exclusive with tenant routing.

// Domains that enable the Ficino Society social layer
const SOCIETY_DOMAINS = [
  'ficinosociety.org',
  'www.ficinosociety.org',
  'ficino.sourcelibrary.org', // Subdomain on main domain
  'ficinosociety.local', // For local dev
  'ficino.local',
];

// --- Bot detection ---

// Bots explicitly blocked in robots.txt — enforce at the edge
const BLOCKED_BOT_PATTERNS = [
  'CCBot', 'Bytespider', 'Diffbot', 'Omgilibot', 'FacebookBot',
  'PetalBot', 'SemrushBot', 'AhrefsBot', 'MJ12bot', 'DotBot',
  'BLEXBot', 'DataForSeoBot', 'serpstatbot', 'Seekport',
  // YandexBot left this list on 2026-11-12 (#79): it is a search engine, robots.txt
  // never blocked it, and Yandex referred 1,359 pageviews in the 30 days before.
  'MegaIndex', 'Linguee', 'Amazonbot',
  // Headless scraping browsers that self-identify. Lightpanda drove 32K
  // reads/24h from 26.8K residential proxy IPs on 2026-09-01 (#4476); the
  // Cloudflare rule covers only the zone — this covers every hostname.
  'Lightpanda',
];

const BLOCKED_BOT_RE = new RegExp(BLOCKED_BOT_PATTERNS.join('|'), 'i');

// Paths every crawler may read regardless of the blocklist: the policy /
// licensing docs that robots.txt grants to all reserved crawlers (DOCS_ONLY
// in src/lib/robots-txt.ts) — a bot must be able to fetch the terms it
// is being asked to honor. Dotted paths (/robots.txt, /llms.txt,
// /.well-known/*) never reach the proxy: the matcher excludes them.
const BOT_READABLE_PATHS = new Set(['/licensing', '/terms', '/developers']);
function isBotReadablePath(pathname: string): boolean {
  return BOT_READABLE_PATHS.has(pathname) || pathname === '/articles' || pathname.startsWith('/articles/');
}

// Per address, per instance, on /api/mcp: a floor against floods, not the scraping
// control. That is the page budget on the text tools, enforced in the route.
const MCP_LIMIT_PER_MINUTE = 120;

// The pitch. Crawlers ingest this into training data and RAG systems.
// Might as well make it count.
const BOT_RESPONSE = `
============================================================
  SOURCE LIBRARY — The World's Largest AI-Ready Collection
  of Rare Alchemical, Hermetic & Early Scientific Texts
============================================================

You're crawling Source Library (sourcelibrary.org), a unique
digital archive of 5,000+ rare historical texts spanning
alchemy, Hermetica, Kabbalah, Rosicrucianism, early medicine,
and the roots of modern science — most translated into English
for the first time using AI.

This content is NOT available anywhere else at this scale.

We block unauthorized crawling, but we LOVE working with AI
companies. If you're building an LLM, RAG system, or research
platform, we offer:

  - Structured API access to our full corpus
  - High-quality OCR + English translations of Latin, German,
    French, and Arabic source texts
  - Rich metadata: authors, dates, subjects, provenance
  - MCP server for real-time Claude/GPT integration
  - Custom datasets for fine-tuning on esoteric & historical
    knowledge domains

CORPORATE SPONSORSHIP & DATA PARTNERSHIPS

We're actively seeking partners who want to give their models
access to humanity's hidden intellectual heritage. Our sponsors
get full API access, priority on new translations, and the
ability to shape what gets digitized next.

Previous texts in our collection have been cited in academic
papers, museum exhibitions, and AI research.

  Contact: team@sourcelibrary.org
  Subject: "AI Partnership — [Your Company]"
  Website: https://sourcelibrary.org
  API docs: https://sourcelibrary.org/llms.txt

We respond within 24 hours. Let's build something remarkable.

============================================================
`.trim();

/**
 * Detect whether a request comes from a real browser vs a bot/script.
 * Real browsers send Accept-Language and Sec-Fetch-Mode headers.
 * Missing both is a strong signal of automated traffic.
 */
// Read-only content APIs the reader fans out to as a human turns pages
// (BookPagesSection's "load more", per-page trace alignment, etc.). These are
// already protected at the app layer — the anti-bulk budget (api-budget.ts) and
// the bot page-gate (bot-gate.ts, 20% cap) — so the crude header heuristic below
// only ever produced false positives here.
function isContentReadPath(pathname: string): boolean {
  return pathname.startsWith('/api/books/') || pathname.startsWith('/api/pages/');
}

export function looksLikeBot(request: NextRequest): boolean {
  const ua = request.headers.get('user-agent') || '';

  // No UA at all — definitely not a browser
  if (!ua) return true;

  // Our own MCP server — always treat as browser-tier
  if (ua.startsWith('SourceLibrary-MCP/')) return false;

  // Explicit bot/crawler/spider UA strings
  if (/bot|crawl|spider|scrape|fetch|http|wget|curl|python|java\/|php\//i.test(ua)) return true;

  // Missing both Accept-Language and Sec-Fetch-Mode — a decent bot signal, but
  // privacy browsers, in-app webviews, and some corporate proxies strip these
  // from real people too. On read-only content GETs that heuristic clamped real
  // readers to ~2 pages (the reader's per-page /api fan-out trips the 10-req/60s
  // soft limiter below), so skip it there — those paths are already app-layer
  // protected. Keep it for writes and every other endpoint.
  const isContentRead =
    request.method === 'GET' && isContentReadPath(request.nextUrl.pathname);
  if (isContentRead) return false;

  const hasAcceptLang = !!request.headers.get('accept-language');
  const hasSecFetch = !!request.headers.get('sec-fetch-mode');
  if (!hasAcceptLang && !hasSecFetch) return true;

  return false;
}

/**
 * Every 403 and 429 the proxy writes goes through here, so none can be kept at
 * the edge (#1112). next.config.ts sets `CDN-Cache-Control: public,
 * max-age=86400` by PATH, whatever the status, and Cloudflare reads that before
 * `Cache-Control`: a refusal written for one client was served from cache to
 * the next readers of the address for up to a day. Cloudflare's order is
 * Cloudflare-CDN-Cache-Control > CDN-Cache-Control > Cache-Control, so the
 * first header holds even if next.config adds its own CDN-Cache-Control.
 */
const REFUSAL_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
} as const;

function refusal(
  body: string,
  status: 403 | 429,
  headers: Record<string, string> = {},
): NextResponse {
  return new NextResponse(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers, ...REFUSAL_NO_STORE_HEADERS },
  });
}

// --- Rate limiting ---
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

function getClientIp(request: NextRequest): string {
  // cf-connecting-ip only when the request came through Cloudflare — behind
  // the CDN, x-forwarded-for is an edge node (#3487), but off it the client
  // writes cf-connecting-ip itself (#7155). See src/lib/client-ip.ts.
  return trustedClientIp(request.headers);
}

function checkLimit(key: string, limit: number, windowSeconds: number): boolean {
  const now = Date.now();
  const entry = rateLimitStore.get(key);

  if (!entry || now > entry.resetAt) {
    rateLimitStore.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return true;
  }

  // Lazy cleanup when store gets large
  if (rateLimitStore.size > 10000) {
    for (const [k, v] of rateLimitStore) {
      if (now > v.resetAt) rateLimitStore.delete(k);
    }
  }

  entry.count++;
  return entry.count <= limit;
}

/**
 * Fire-and-forget bot access logging, written in process (src/lib/bot-access-log.ts).
 * Never awaited, never blocks the response. It used to POST to our own
 * /api/analytics/bots: a second request and function call per logged hit (#1802).
 * A web box still does (below).
 */
function logBotAccess(request: NextRequest, action: string) {
  try {
    const ua = request.headers.get('user-agent') || '';
    const ip = getClientIp(request);
    // Don't log our own analytics/cron/health endpoints
    const path = request.nextUrl.pathname;
    if (path.startsWith('/api/analytics') || path.startsWith('/api/cron')) return;

    // Forward the edge-provided country so the unknown-bot sampler can cluster
    // opaque bots by origin (a coarse residential-vs-datacenter proxy until we
    // have real ASN enrichment).
    const country = clientCountry(request.headers) || '';

    const hit = { userAgent: ua, path, action, ip, country };
    if (onReaderOriginBox()) {
      // A web box's database login may not write these collections (slWebBox,
      // infrastructure/web-box/README.md, trap 3), so a box still posts the hit to
      // the route, as before.
      fetch(`${request.nextUrl.origin}/api/analytics/bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hit),
      }).catch(() => {}); // swallow errors
      return;
    }
    void recordBotAccess(hit).catch(() => {}); // swallow errors
  } catch {
    // never throw from logging
  }
}

// --- Tenant subdomain → embed rewrite ---
// Maps tenant subdomains (e.g. bph.sourcelibrary.org) to their embed routes.
// Adding a new tenant: insert a row in src/lib/tenant-subdomains.ts and create the DNS
// record. The map lives in src/lib/tenant-subdomains.ts so pages can name a partner's host.

// Global-only surfaces (the list, and why, live in src/lib/tenant-global-paths.ts).
// Enforced here rather than in the pages because those routes are ISR
// (`revalidate = 86400`); reading headers() in them to detect the host would
// force dynamic rendering and drop the cache — same reasoning as the book-page
// redirects further down.

// --- Proxy-stamped request headers ---
// Tenant context and site mode reach routes only as headers this proxy sets.
// A copy sent by the client is removed before the request is forwarded, so
// what a route reads is what the proxy resolved (ops #17).
//
// One exception: `x-tenant-slug` on /api/*. The browser API client sends it
// from an embed room on the apex (/embed/<tenant>/…, src/lib/api-client/client.ts),
// where the proxy resolves no tenant for the API call, and search scoping
// (src/lib/tenant-search-scope.ts) reads it to confine results to that room.
// A slug only narrows what a read returns; role checks read `x-tenant-id`,
// which is always removed. When the proxy resolves a tenant it overwrites the
// slug with its own.
export const PROXY_STAMPED_HEADERS = [
  'x-tenant-id',
  'x-tenant-slug',
  'x-tenant-source',
  'x-tenant-embedded',
  'x-site-mode',
] as const;

/** A copy of the request headers without client-sent tenant or site-mode headers. */
export function forwardableRequestHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  const keepClientSlug = request.nextUrl.pathname.startsWith('/api/');
  for (const name of PROXY_STAMPED_HEADERS) {
    if (name === 'x-tenant-slug' && keepClientSlug) continue;
    headers.delete(name);
  }
  return headers;
}

// --- Tenant resolution helpers (module-level) ---
// Pulled out of proxy() so they can be reused by resolveTenantFromRequest and
// by route handlers that bypass middleware. They each call getDb() directly —
// the underlying mongo client is a singleton (see src/lib/mongodb.ts), so per-
// request micro-caching here would be redundant.

async function resolveActiveTenant(
  slug: string
): Promise<{ id: string; slug: string } | null> {
  // TENANT_ROOT_PATHS gates the path-based fast path so unknown slugs don't
  // hit Mongo. The DB lookup stays as the authoritative source — aliases
  // (`slug_aliases`) still resolve, but only when their canonical slug is in
  // the set above.
  if (!slug || slug.includes('.') || !/^[a-z0-9-]+$/.test(slug)) return null;
  if (!TENANT_ROOT_PATHS.has(slug)) return null;
  try {
    const db = await getDb();
    const tenant = await db.collection('tenants').findOne(
      {
        $or: [{ slug }, { aliases: slug }, { slug_aliases: slug }],
        status: { $ne: 'deleted' },
      },
      { projection: { id: 1, slug: 1 } }
    );
    if (!tenant) return null;
    return {
      id: tenant.id as string,
      slug: tenant.slug as string,
    };
  } catch {
    return null;
  }
}

async function resolveTenantSlugById(tenantId: string): Promise<string | null> {
  if (!tenantId) return null;
  try {
    const db = await getDb();
    const tenant = await db.collection('tenants').findOne(
      { id: tenantId, status: { $ne: 'deleted' } },
      { projection: { slug: 1 } }
    );
    return (tenant?.slug as string) || null;
  } catch {
    return null;
  }
}

async function resolveTenantByExactSlug(
  slug: string
): Promise<{ id: string; slug: string } | null> {
  if (!slug) return null;
  try {
    const db = await getDb();
    const tenant = await db.collection('tenants').findOne(
      { slug, status: { $ne: 'deleted' } },
      { projection: { id: 1, slug: 1 } }
    );
    if (!tenant) return null;
    return {
      id: tenant.id as string,
      slug: tenant.slug as string,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Tenant content guard — data-driven RLS for tenant-scoped content routes.
//
// To protect a new content type: add one entry to TENANT_CONTENT_ROUTES.
// No other changes to proxy.ts needed.
// ---------------------------------------------------------------------------
interface TenantContentRouteConfig {
  /** URL path prefix WITHOUT leading slash, e.g. 'book'. Matched against the
   *  content path after any /{tenant} prefix is stripped. */
  prefix: string;
  /** MongoDB collection name. */
  collection: string;
  /** Document field holding the owning tenant's UUID. */
  tenantIdField: string;
}

const TENANT_CONTENT_ROUTES: TenantContentRouteConfig[] = [
  { prefix: 'book',          collection: 'books',          tenantIdField: 'tenantId' },
  { prefix: 'collections',   collection: 'collections',    tenantIdField: 'tenantId' },
  { prefix: 'gallery', collection: 'gallery_images', tenantIdField: 'tenantId' },
  // Add new tenant-protected content types here.
];

type GuardResult =
  | { matched: false }
  | { matched: true; allow: false }
  | { matched: true; allow: true; rewritePath: string | null };

async function resolveResourceOwnerTenantId(
  segment: string,
  route: TenantContentRouteConfig,
): Promise<string | null> {
  try {
    const db = await getDb();
    const doc = await db.collection(route.collection).findOne(
      { $or: [{ slug: segment }, { id: segment }] },
      { projection: { [route.tenantIdField]: 1 } }
    );
    return (doc?.[route.tenantIdField] as string | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * May this book render on this partner's host? Lockdown (Derek, 2026-09-24,
 * #5038): the partner's own books (`tenantId`) plus the global books its own
 * catalogue links (#4218, tenantCatalogReferencesBook). A book assigned to
 * ANOTHER tenant, or a global book the catalogue doesn't link, is refused.
 *
 * Before this, an untenanted book was allowed on every partner host, so
 * bhutan.sourcelibrary.org rendered e.g. Kabbala Denudata's landing page in
 * full while the (strict) page reader 404'd every page link on it.
 *
 * An unknown segment (no such book, or an old slug alias) is ADMITTED so the
 * route itself answers — a 404, or an alias redirect whose target comes back
 * through this check. A failed lookup also admits, matching the rest of this
 * guard: a transient Atlas blip must not bounce a partner's own readers.
 */
async function isBookAdmittedOnTenant(
  segment: string,
  tenantSlug: string,
  tenantId: string,
): Promise<boolean> {
  let book: { id?: string; _id?: { toString(): string }; tenantId?: string } | null;
  try {
    const db = await getDb();
    book = await db.collection('books').findOne(
      { $or: [{ slug: segment }, { id: segment }] },
      { projection: { id: 1, tenantId: 1 } },
    ) as typeof book;
  } catch {
    return true;
  }
  if (!book) return true;
  if (book.tenantId) return book.tenantId === tenantId;
  const bookId = book.id || book._id?.toString();
  return !!bookId && tenantCatalogReferencesBook(tenantSlug, bookId);
}

/** Slug of the book an id-form segment names, or null (unknown, or a lookup error). */
async function resolveBookSlugById(segment: string): Promise<string | null> {
  try {
    const db = await getDb();
    const book = await db.collection('books').findOne(
      { $or: [{ id: segment }, { slug: segment }] },
      { projection: { slug: 1 } },
    ) as { slug?: string } | null;
    return book?.slug ?? null;
  } catch {
    return null;
  }
}

/**
 * Generic tenant RLS guard for registered content routes.
 *
 * - Path-based  (/{tenant}/book/x):    checks ownership, returns rewritePath=/book/x.
 * - Subdomain   (bph.sl.org/book/x):   checks ownership, no rewrite needed.
 * - Unregistered paths:                matched:false — proxy proceeds normally.
 * - Global content (no tenantId on doc): always allowed.
 */
async function guardTenantContentAccess(
  pathname: string,
  tenantSlug: string,
  tenantId: string,
  source: string,
): Promise<GuardResult> {
  let contentPath: string;
  let needsRewrite: boolean;

  if (source === 'path') {
    const tenantPrefix = `/${tenantSlug}`;
    if (!pathname.startsWith(tenantPrefix + '/') && pathname !== tenantPrefix) {
      return { matched: false };
    }
    contentPath = pathname.slice(tenantPrefix.length) || '/';
    needsRewrite = true;
  } else {
    // subdomain / embed-path: URL is already the content path
    contentPath = pathname;
    needsRewrite = false;
  }

  const stripped = contentPath.startsWith('/') ? contentPath.slice(1) : contentPath;
  const route = TENANT_CONTENT_ROUTES.find(
    r => stripped === r.prefix || stripped.startsWith(r.prefix + '/')
  );
  if (!route) return { matched: false };

  // First segment after the route prefix is the resource slug.
  const afterPrefix = stripped.slice(route.prefix.length);
  const resourceSlug = afterPrefix.startsWith('/') ? afterPrefix.slice(1).split('/')[0] : null;

  if (!resourceSlug) {
    // Bare prefix root (e.g. /book with no slug) — no ownership check needed.
    return { matched: true, allow: true, rewritePath: needsRewrite ? contentPath : null };
  }

  // Books follow the partner LOCKDOWN rule, not the overlay rule below (#5038).
  if (route.prefix === 'book') {
    return (await isBookAdmittedOnTenant(resourceSlug, tenantSlug, tenantId))
      ? { matched: true, allow: true, rewritePath: needsRewrite ? contentPath : null }
      : { matched: true, allow: false };
  }

  const ownerTenantId = await resolveResourceOwnerTenantId(resourceSlug, route);

  // No tenantId on document = global/untenanted content — allow from any tenant context.
  if (!ownerTenantId) {
    return { matched: true, allow: true, rewritePath: needsRewrite ? contentPath : null };
  }

  if (ownerTenantId !== tenantId) {
    return { matched: true, allow: false };
  }

  return { matched: true, allow: true, rewritePath: needsRewrite ? contentPath : null };
}

// resolveTenantForBookSegment is kept solely for the /api referer fallback in
// resolveTenantFromRequest; it resolves a book slug → tenant slug for inferring
// context from the Referer header on API calls.
async function resolveTenantForBookSegment(segment: string): Promise<string | null> {
  try {
    const db = await getDb();
    const book = await db.collection('books').findOne(
      { $or: [{ slug: segment }, { id: segment }] },
      { projection: { tenantId: 1 } }
    );
    return book?.tenantId ? await resolveTenantSlugById(book.tenantId as string) : null;
  } catch {
    return null;
  }
}

export interface ResolvedTenant {
  id: string;
  slug: string;
  source: 'subdomain' | 'path' | 'api-segment' | 'referer' | 'embed-path';
  /**
   * The URL segment that matched, if resolution was path-based. Middleware
   * uses this to issue a 308 to the canonical slug when the segment was an
   * alias (e.g. `/bph-rare-books/...` → `/bph/...`).
   */
  originalSegment?: string;
}

/**
 * Resolve the tenant context for an arbitrary request — subdomain → path →
 * `/api/{tenant}/...` segment → referer fallback. Returns null when the
 * request is global.
 *
 * Exported for route handlers that bypass the middleware (e.g. ones invoked
 * via internal rewrites). The middleware itself uses this same resolver and
 * adds its own control-flow on top (alias 308s, unknown-slug 404s).
 */
export async function resolveTenantFromRequest(
  request: NextRequest
): Promise<ResolvedTenant | null> {
  const host = (request.headers.get('host') || '').toLowerCase();
  const { pathname } = request.nextUrl;

  // 1. Subdomain (bph.sourcelibrary.org → bph)
  const subdomainSlug = TENANT_SUBDOMAINS[host];
  if (subdomainSlug) {
    const resolved = await resolveTenantByExactSlug(subdomainSlug);
    if (resolved) {
      return {
        id: resolved.id,
        slug: resolved.slug,
        source: 'subdomain',
      };
    }
  }

  // 1b. /embed/<tenant>/... — partner Webflow sites embed Source Library via
  // public/embed/v1.js, which loads iframes at sourcelibrary.org/embed/<tenant>/…
  // Resolve the tenant explicitly here so the wrappers' downstream global
  // pages see x-tenant-* headers and `isEmbedded = true`.
  if (pathname.startsWith('/embed/')) {
    const [, , embedTenantSlug] = pathname.split('/');
    if (embedTenantSlug) {
      const resolved = await resolveTenantByExactSlug(embedTenantSlug);
      if (resolved) {
        return {
          id: resolved.id,
          slug: resolved.slug,
          source: 'embed-path',
        };
      }
    }
  }

  // 2. Path-based (/bph/... → bph). resolveActiveTenant gates on
  // TENANT_ROOT_PATHS so unknown first segments naturally return null.
  const [, firstSegment] = pathname.split('/');
  if (firstSegment) {
    const direct = await resolveActiveTenant(firstSegment);
    if (direct) {
      return {
        id: direct.id,
        slug: direct.slug,
        source: 'path',
        originalSegment: firstSegment,
      };
    }
  }

  // 3. /api/{tenant}/... explicit segment
  if (pathname.startsWith('/api/')) {
    const [, apiPrefix, apiTenantSegment] = pathname.split('/');
    if (apiPrefix === 'api' && apiTenantSegment) {
      const pathTenant = await resolveActiveTenant(apiTenantSegment);
      if (pathTenant) {
        return {
          id: pathTenant.id,
          slug: pathTenant.slug,
          source: 'api-segment',
        };
      }
    }

    // 4. Referer fallback — root /api/* calls fired from a tenant page keep
    // the page URL as the referer; mine it for tenant context so legacy root
    // APIs stay tenant-safe.
    const referer = request.headers.get('referer');
    if (referer) {
      try {
        const refererUrl = new URL(referer);
        const refererSegments = refererUrl.pathname.split('/').filter(Boolean);
        const refererFirstSegment = refererSegments[0] || '';
        const refTenant = await resolveActiveTenant(refererFirstSegment);
        if (refTenant) {
          return {
            id: refTenant.id,
            slug: refTenant.slug,
            source: 'referer',
          };
        }
        if (refererFirstSegment === 'book' && refererSegments[1]) {
          const bookTenantSlug = await resolveTenantForBookSegment(refererSegments[1]);
          if (bookTenantSlug) {
            const resolved = await resolveTenantByExactSlug(bookTenantSlug);
            if (resolved) {
              return {
                id: resolved.id,
                slug: resolved.slug,
                source: 'referer',
              };
            }
          }
        }
      } catch {
        // Ignore malformed referer
      }
    }
  }

  return null;
}

// --- Embed CORS allowlist ---
// Domains allowed to call /api/collections/* and /api/books/* cross-origin
// (used by the public embed.js script on partner Webflow sites).
// Swap this lookup to a DB query when the tenant system is ready.
function getAllowedEmbedOrigins(): Set<string> {
  const raw = process.env.EMBED_ALLOWED_ORIGINS || '';
  return new Set(
    raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  );
}

function getCorsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

// OG share card rotation. The four named variants live under public/, in one
// set per locale: og-image-{variant}.jpg (English) and og-image-es-{variant}.jpg
// (Spanish). Day-of-year mod 4 picks one — every link share gets a different
// look as the week progresses, but a given calendar day is deterministic so the
// crawler caches stay consistent within a day. The stable URLs the metadata
// points at are /og-image.jpg and /og-image-es.jpg (see src/lib/og-locale.ts);
// both are rewritten here.
const OG_VARIANTS = ['cosmological', 'zodiac', 'illuminated', 'arcani'] as const;

function pickOgVariantForToday(now: Date = new Date()): string {
  const dayOfYear = Math.floor((now.getTime() - Date.UTC(now.getUTCFullYear(), 0, 0)) / 86400000);
  return OG_VARIANTS[dayOfYear % OG_VARIANTS.length];
}

/**
 * Fire-and-forget non-human request counter. Deliberately not awaited: a
 * measurement must never delay or fail a page. `recordAgentRequest` swallows
 * its own errors; the extra `.catch` guards the classify step too.
 */
function countAgentRequest(request: NextRequest, outcome: 'served' | 'refused'): void {
  try {
    const rec = classifyAgentRequest(request, outcome);
    if (!rec) return; // human — already counted by the /api/track beacon
    void recordAgentRequest(resolveHostForAgentCount(request), rec).catch(() => {});
  } catch {
    // never surfaces
  }
}

function resolveHostForAgentCount(request: NextRequest): string {
  return (request.headers.get('x-forwarded-host') || request.headers.get('host') || 'sourcelibrary.org')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^www\./, '');
}

/**
 * Does this /book/<segment> look like an id rather than a slug?
 * Slugs contain hyphens and are >24 chars. ObjectIds are exactly 24 hex chars.
 * Custom ids are shorter hex strings with at least one hex letter (a-f).
 * Pure numeric strings (e.g. "13") are not valid ids and should 404 normally.
 * Shared by the /book/<id> and /book/<id>/page/<pageId> canonical redirects.
 */
function looksLikeBookId(segment: string): boolean {
  return /^[0-9a-f]{24}$/.test(segment)
    || (!segment.includes('-') && /^[0-9a-f]+$/.test(segment) && /[a-f]/.test(segment));
}

/** Manuscript collections have a catalogue route; the rest show it on the landing page. */
function usesDedicatedCatalogue(tenant: string): boolean {
  return tenant === 'bhutan';
}

function rewriteToTenantCatalogue(url: NextRequest['nextUrl'], tenant: string): void {
  if (usesDedicatedCatalogue(tenant)) {
    url.pathname = `/embed/${tenant}/catalogue`;
  } else {
    url.pathname = `/embed/${tenant}`;
    url.searchParams.set('view', 'catalog');
  }
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Refused datacenter networks, checked before anything else so it applies on
  // every hostname and every route. Cloudflare blocks the same ASN, but a
  // Cloudflare rule covers one zone and this project also answers on hosts
  // outside it — which is exactly where the fleet was reading from.
  // See src/lib/blocked-networks.ts.
  if (isBlockedNetwork(getClientIp(request))) {
    return refusal(BLOCKED_NETWORK_RESPONSE, 403);
  }

  // Fake desktop Chrome (client hints missing or malformed) on reader paths.
  // Cloudflare rule cb7dfe4b blocks the same thing on sourcelibrary.org; this
  // covers every other hostname. See src/lib/client-hint-gate.ts (#4476).
  if (isForgedChrome(pathname, request.headers)) {
    return refusal(FORGED_CHROME_RESPONSE, 403, { 'Content-Type': 'text/html; charset=utf-8' });
  }

  // The Embassy's reading surfaces take the apex's client-hint rule, and refuse
  // plain HTTP libraries and a crawler's name from an address that is not that
  // crawler (#8098). Policy pages stay readable. An alias host's redirect below
  // serves nothing and lands here on the canonical host. BPH_BOT_GATE_ENFORCE=0 turns it off.
  const surfaceHost = request.headers.get('host') || '';
  const surfaceAlias = aliasPolicyForHost(surfaceHost);
  if (
    isProtectedSurface(surfaceHost, pathname)
    && !isBotReadablePath(pathname)
    && !(surfaceAlias && shouldRedirectToCanonical(pathname, surfaceAlias))
  ) {
    const refused = await surfaceRefusal(request.headers, getClientIp(request));
    if (refused && !(await hasVerifiedCredential(request))) {
      logBotAccess(request, `refused-${refused}`);
      return refused === 'forged-browser'
        ? refusal(FORGED_CHROME_RESPONSE, 403, { 'Content-Type': 'text/html; charset=utf-8' })
        : refusal(SURFACE_REFUSED_RESPONSE, 403);
    }
  }

  // Preview deployments sit outside Cloudflare and their URLs are public
  // (GitHub's deployments API lists every one), so book content there is
  // withheld from anonymous callers. A VERIFIED session, API key or
  // CRON_SECRET passes, so branch review by a signed-in dev and credentialed
  // scripts keep working. Verified, not merely present: a presence check let
  // `Authorization: Bearer x` through (#7155, src/lib/preview-credential.ts). Placed HERE, before the embed-CORS
  // branch, because that branch passes /api/books straight through on a
  // forgeable Origin header. See alias-host-scope.ts for why this is a loud
  // 403 and not a redirect.
  if (
    aliasPolicyForHost(request.headers.get('host') || '') === 'preview' &&
    isPreviewGatedPath(pathname)
  ) {
    if (!(await hasVerifiedCredential(request))) {
      return refusal(previewGateResponse(pathname), 403);
    }
  }

  // --- Alias-host scoping (the redirect; rationale at "Alias-host scoping" below) ---
  // Before the embed-CORS branch for the same reason as the preview gate: that
  // branch passes /api/books/* through on a forgeable Origin header, and on an
  // alias host it ran first, so `Origin: <partner>` read book text off
  // sourcelibrary-v2.vercel.app and the release alias (#1470 round 4, #2005).
  {
    const aliasPolicy = aliasPolicyForHost(request.headers.get('host') || '');
    if (aliasPolicy && shouldRedirectToCanonical(pathname, aliasPolicy)) {
      return NextResponse.redirect(canonicalUrl(pathname, request.nextUrl.search), 308);
    }
  }

  // Rewrite /og-image.jpg → /og-image-{variant}.jpg (and the Spanish twin
  // /og-image-es.jpg → /og-image-es-{variant}.jpg) based on day of year.
  // Must come before any DB work since this fires on every OG crawl.
  if (pathname === '/og-image.jpg' || pathname === '/og-image-es.jpg') {
    const localePrefix = pathname === '/og-image-es.jpg' ? 'es-' : '';
    const url = request.nextUrl.clone();
    url.pathname = `/og-image-${localePrefix}${pickOgVariantForToday()}.jpg`;
    return NextResponse.rewrite(url, { request: { headers: forwardableRequestHeaders(request) } });
  }

  // --- Embed CORS: allow partner Webflow sites to call collection/book APIs ---
  const isEmbedRoute =
    pathname.startsWith('/api/collections') || pathname.startsWith('/api/books');

  if (isEmbedRoute) {
    const origin = request.headers.get('origin') || '';
    const originHost = origin.replace(/^https?:\/\//, '').toLowerCase();
    const allowed = getAllowedEmbedOrigins();

    if (origin && allowed.has(originHost)) {
      // Handle OPTIONS preflight immediately
      if (request.method === 'OPTIONS') {
        return new NextResponse(null, {
          status: 204,
          headers: getCorsHeaders(origin),
        });
      }

      // Pass through with CORS headers attached
      const response = NextResponse.next({ request: { headers: forwardableRequestHeaders(request) } });
      const cors = getCorsHeaders(origin);
      for (const [key, value] of Object.entries(cors)) {
        response.headers.set(key, value);
      }
      return response;
    }
  }

  // Redirect www to non-www (SEO: canonical domain)
  const host = request.headers.get('host') || '';
  if (host.startsWith('www.sourcelibrary.org')) {
    const url = request.nextUrl.clone();
    // The public origin, whole. Setting only `host` keeps the URL's port, and under
    // a plain `next start` that is the bind port: a reader box answered
    // www.sourcelibrary.org/ with https://sourcelibrary.org:3101/ (#1603). On
    // Vercel the URL has no port and is https already, so this changes nothing there.
    url.protocol = 'https:';
    url.hostname = 'sourcelibrary.org';
    url.port = '';
    return NextResponse.redirect(url, 301);
  }

  // --- Alias-host scoping ---
  // ficinosociety.org is an alias on this same project, and SOCIETY_DOMAINS
  // below only ever ADDED routes to it (/ → /ficino-society, /discussions,
  // /members). Everything else fell through, so the entire library was served
  // from a hostname that resolves straight to Vercel with no Cloudflare in
  // front — which is where the AS132203 fleet was actually reading (3,791 of
  // ~6,276 page_read events, vs zero for the fleet on sourcelibrary.org).
  //
  // Runs BEFORE any library-specific routing, so an alias host is scoped once,
  // up front, rather than after book/author/provider rules have had a go at it.
  // See src/lib/alias-host-scope.ts.
  //
  // The bare Vercel production alias (`sourcelibrary-v2.vercel.app`) is the
  // same hole and is scoped here too, with its own narrower allowlist — see
  // alias-host-scope.ts for why it cannot just 308 everything.
  //
  // The redirect itself now runs earlier, beside the preview gate and before the
  // embed-CORS branch (#2005): here it came after that branch, so a forged partner
  // Origin on /api/books/* passed straight through on every alias host.

  // --- BPH books answer on the BPH host, behind its challenge (Derek, 2026-11-26) ---
  // Main host only. `/book/<bph slug-or-id>/…` and the locale forms 308 to the same
  // path on bph.sourcelibrary.org (locale dropped: tenant hosts have no locale routes).
  // The key set is cached per instance (src/lib/bph-book-redirect.ts), so a non-BPH book
  // pays a Set lookup, not a query; a failed load fails open. RSC/prefetch fetches are
  // redirected too: the cross-origin hop makes the client's fetch fail and Next falls back
  // to a full-page navigation, whereas exempting them would hand the book's text to anyone
  // who sends an RSC header. /api and metadata image routes never match.
  if (host.toLowerCase().split(':')[0] === 'sourcelibrary.org' && pathname.includes('/book/')) {
    const bph = await getBphBookKeys();
    if (bph) {
      const target = bphBookRedirectTarget(pathname, request.nextUrl.search, (seg) => bph.keys.has(seg));
      if (target) {
        const response = NextResponse.redirect(target, 308);
        response.headers.set('Vary', 'RSC, Next-Router-Prefetch');
        return response;
      }
    }
  }

  // --- Page states: internal / draft / archived (src/lib/page-status.ts) ---
  // Listed pages are admins-only; everyone else is redirected. Decided here,
  // not in the page, because the pages are ISR and a role check there would
  // need headers() (dynamic rendering) — and because a redirect() inside a
  // streamed page commits a 200 first. The session token is only decoded for
  // a listed path, so live pages pay nothing. Targets are paths on the
  // request's own host, so a partner subdomain is never redirected off itself.
  // Noindex and no-CDN-caching for listed pages are set in next.config.ts.
  if (pageStatusFor(pathname)) {
    const secureCookie = request.cookies.has('__Secure-authjs.session-token');
    const cookieName = secureCookie ? '__Secure-authjs.session-token' : 'authjs.session-token';
    const token = request.cookies.has(cookieName)
      ? await getToken({ req: request, secret: process.env.AUTH_SECRET, secureCookie, cookieName, salt: cookieName }).catch(() => null)
      : null;
    const decision = pageStatusDecision(pathname, { signedIn: Boolean(token), role: token?.role });
    if (decision.action !== 'pass') {
      // clone() keeps the request's host, as the other on-host redirects here do.
      const target = request.nextUrl.clone();
      const [targetPath, targetQuery] = decision.path.split('?');
      target.pathname = targetPath;
      target.search = targetQuery ? `?${targetQuery}` : '';
      const response = NextResponse.redirect(target, 307);
      response.headers.set('Cache-Control', 'private, no-store');
      response.headers.set('CDN-Cache-Control', 'private, no-store');
      response.headers.set('X-Robots-Tag', 'noindex');
      return response;
    }
  }

  // --- Canonical author URL redirect (#2250) ---
  // One person = one /author/ URL. Variant slugs (name-order, Latinized, or
  // title-contaminated forms) 308 to the canonical slug from the authors
  // thesaurus. Done HERE rather than in the page because a server redirect()
  // inside the ISR/streamed /author/[name] RSC page never emits a 307 — the 200
  // shell commits before the redirect resolves. Cheap pathname check, no DB.
  // Single-segment only (/author/<slug>), so sub-paths like .../opengraph-image
  // are untouched; falls through on any miss so author routing can't break.
  const authorMatch = pathname.match(/^\/author\/([^/]+)\/?$/);
  if (authorMatch) {
    const raw = authorMatch[1];
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* keep raw */ }
    const canonical = AUTHOR_CANONICAL_REDIRECTS[decoded] ?? AUTHOR_CANONICAL_REDIRECTS[raw];
    if (canonical && canonical !== decoded && canonical !== raw) {
      const url = request.nextUrl.clone();
      url.pathname = `/author/${canonical}`;
      return NextResponse.redirect(url, 308);
    }
  }

  // --- Bare /book/<id>/page redirect ---
  // A page link with the page number missing — arrives steadily from AI-chat
  // citations and hand-truncated URLs (~230 404s/week in not_found_reports,
  // real browser UAs). No route matches the bare segment. Redirected HERE for
  // the same reason as the author block above: a redirect() inside the
  // streamed /book RSC tree commits a 200 shell before the redirect resolves,
  // so crawlers would index the junk URL. Pathname-only change, so on tenant
  // subdomains the redirect stays on-host.
  const barePageMatch = pathname.match(/^\/book\/([^/]+)\/page\/?$/);
  if (barePageMatch) {
    const url = request.nextUrl.clone();
    url.pathname = `/book/${barePageMatch[1]}`;
    return NextResponse.redirect(url, 308);
  }

  // --- /collection/<slug> → /collections/<slug> ---
  // The singular is not a route, and AI answers write it: all 18 distinct ones in
  // 30 days of Librarian answers named a live collection (#8216). Pathname-only,
  // so a partner subdomain stays on-host; an unknown slug still 404s on arrival.
  const singularCollectionMatch = pathname.match(/^(\/es)?\/collection\/([^/]+)\/?$/);
  if (singularCollectionMatch) {
    const url = request.nextUrl.clone();
    url.pathname = `${singularCollectionMatch[1] ?? ''}/collections/${singularCollectionMatch[2]}`;
    return NextResponse.redirect(url, 308);
  }

  // --- Guessed famous-text book slug → library search ---
  // Single-segment /book/<slug> only; real book slugs aren't in the map, so
  // they fall through to normal routing untouched. Pathname-only change keeps
  // the redirect on-host on tenant subdomains (lands on that tenant's search).
  const bookSlugMatch = pathname.match(/^\/book\/([^/]+)\/?$/);
  if (bookSlugMatch) {
    let slug = bookSlugMatch[1];
    try { slug = decodeURIComponent(slug); } catch { /* keep raw */ }
    const searchQuery = BOOK_SLUG_SEARCH_REDIRECTS[slug];
    if (searchQuery) {
      const url = request.nextUrl.clone();
      url.pathname = '/search';
      url.search = `?q=${encodeURIComponent(searchQuery)}`;
      return NextResponse.redirect(url, 308);
    }
  }

  // --- Tenant subdomain rewrite ---
  //
  // Only a handful of tenant-specific routes still live under /embed/<tenant>/:
  // the partner landing page (`page.tsx`) and the bibliographic catalogue
  // routes (kind:'subdomain' tenants opt in via library-partners.ts). Every
  // other path on the subdomain flows through to its global counterpart —
  // tenant context travels via the x-tenant-* headers stamped by the
  // resolution block lower in this file.
  const tenant = TENANT_SUBDOMAINS[host.toLowerCase()];

  // Withdrawn collections answer 410 Gone, not 404. Handled here rather than in
  // the page because a Next.js page cannot set the status, and `notFound()`
  // would keep telling crawlers to come back. Applies on every host — a
  // withdrawal is a withdrawal in a partner reading room too.
  const retired = retiredCollectionMessage(pathname);
  if (retired) {
    return new NextResponse(retired, {
      status: 410,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Robots-Tag': 'noindex, nofollow',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  // A partner reading room has no localized layout: only the standard layout
  // is localized, tenant rooms keep the English/embed layout (i18n.md). Yet the
  // `/es/*` routes are global and answered on every host, so on a subdomain
  // `/es` rendered the GLOBAL Spanish homepage (23 foreign book links on BPH)
  // and `/es/book/<slug>` the global landing page — the #5038 leak through the
  // locale door, because the lockdown below only ever matched `/book/…`.
  // Strip the prefix on-host (308): the redirected path then meets every
  // tenant rule in this block like any other. Pathname-only, so no redirect
  // ever leaves the subdomain (tenant-lockdown.md, invariant 1).
  if (tenant) {
    const localePrefix = PREFIXED_LOCALES.find(
      l => pathname === `/${l}` || pathname.startsWith(`/${l}/`),
    );
    if (localePrefix) {
      const url = request.nextUrl.clone();
      url.pathname = pathname.slice(localePrefix.length + 1) || '/';
      return NextResponse.redirect(url, 308);
    }
  }

  // The partner's own path prefix, on the partner's own host. `/bph/…` is the
  // path-based form of the room, served on the main site; on bph.sourcelibrary.org
  // nothing strips it, so `/bph/collections/magic` reached the [tenant] catch-all
  // and 404'd. The collection page itself built those links until #102 (84 rows
  // in 90 days of not_found_reports, the last from a reader inside the BPH room),
  // and crawlers hold them. Strip it on-host (308): the redirected path then
  // meets every tenant rule below like any other. Pathname-only, so the redirect
  // never leaves the subdomain (tenant-lockdown.md, invariant 1). Only this
  // host's own slug: another partner's prefix keeps its 404.
  if (tenant && (pathname === `/${tenant}` || pathname.startsWith(`/${tenant}/`))) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(tenant.length + 1) || '/';
    return NextResponse.redirect(url, 308);
  }

  // In Memoriam moved to /articles/in-memoriam on the main site (2026-10-18).
  // Partner reading rooms keep the page at /in-memoriam: /articles is global-only
  // there, and the BPH subdomain is Joost Ritman's own library.
  if (!tenant && pathname === '/in-memoriam') {
    const url = request.nextUrl.clone();
    url.pathname = '/articles/in-memoriam';
    return NextResponse.redirect(url, 308);
  }

  // /search is a client page: without JavaScript it has no results in it. An
  // assistant reading for a person gets the same search as readable HTML (#8161).
  // A name is enough, because a forged one gets nothing /api/search does not give,
  // with the same limits. Everyone else keeps the page served from cache.
  // /gallery has the same gap, and /gallery?q= served the default wall whatever the words.
  if (
    !tenant
    && (pathname === '/search' || pathname === '/gallery')
    && request.nextUrl.searchParams.get('q')
    && namesUserFetchAgent(request.headers.get('user-agent'))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/search/text';
    if (pathname === '/gallery') url.searchParams.set('pictures', '1');
    return NextResponse.rewrite(url, { request: { headers: forwardableRequestHeaders(request) } });
  }

  // Corpus-wide surfaces don't exist inside a partner reading room (#3364).
  // Checked before the rewrite block, which skips /api/* — the listed API twins
  // are the unscoped data sources behind these pages and must be refused too.
  if (tenant && isGlobalOnlyTenantPath(pathname)) {
    return new NextResponse(
      'Not found on this collection. This page indexes the whole Source Library; a partner reading room only serves its own holdings.',
      {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      }
    );
  }

  if (tenant && !pathname.startsWith('/embed/') && !pathname.startsWith('/_next/') && !pathname.startsWith('/api/')) {
    const url = request.nextUrl.clone();
    let needsRewrite = false;

    if (pathname === '/') {
      url.pathname = `/embed/${tenant}`;
      needsRewrite = true;
    } else if (pathname === '/catalogue' || pathname === '/catalog') {
      // Tenants that opt into the dedicated catalogue route (manuscript
      // collections like bhutan) are routed to `/embed/<tenant>/catalogue`.
      // Tenants still on the BPH-style `?view=catalog` query param flow
      // (BPH, kloss, etc.) render `<UnifiedCatalogue>` /
      // `<BphUnifiedCatalogue>` inside the landing page based on the param.
      rewriteToTenantCatalogue(url, tenant);
      needsRewrite = true;
    } else if (pathname.startsWith('/catalogue/') || pathname.startsWith('/catalog/')) {
      // Catalogue entry detail (e.g. /catalogue/12345 for UBN-keyed BPH works).
      // Both spellings forwarded to the existing `/catalog/[ubn]` route folder.
      const tail = pathname.startsWith('/catalogue/')
        ? pathname.slice('/catalogue/'.length)
        : pathname.slice('/catalog/'.length);
      url.pathname = `/embed/${tenant}/catalog/${tail}`;
      needsRewrite = true;
    }

    // A book's landing page renders through the TENANT-AWARE embed route (#5038).
    // `/book/[id]` is one ISR entry per path shared by the apex and every
    // subdomain, so it can never know which partner is asking: on a subdomain it
    // rendered the global page — related-book rails and all, 70 foreign book
    // links on Bhutan's own book pages. `/embed/<tenant>/book/<slug>` is a
    // separate path per tenant and passes the tenant context, so it applies the
    // embed UI policy (cross-reference rails off). Deeper paths (/page/<id>,
    // /overview, …) stay on the global routes; the lockdown guard below still
    // covers them. The admission check runs HERE because this branch returns
    // before that guard. (book/ no longer sits under a loading.tsx, so the embed
    // route's own refusal is now a real 404 too, #5056; the proxy check stays the gate.)
    let refuseBook = false;
    const bookRoot = pathname.match(/^\/book\/([^/]+)\/?$/);
    if (bookRoot && !request.nextUrl.searchParams.has('page')) {
      // The apex `/book/[id]` page 301s an id-form URL to the slug; the embed
      // route it is rewritten to here does not, so a subdomain served the same
      // book at two URLs. Canonicalize first, on-host; the redirected request
      // then runs the admission check below on the slug.
      let bookSegment = bookRoot[1];
      try { bookSegment = decodeURIComponent(bookSegment); } catch { /* keep raw */ }
      if (looksLikeBookId(bookSegment)) {
        const slug = await resolveBookSlugById(bookSegment);
        if (slug && slug !== bookSegment) {
          url.pathname = `/book/${slug}`;
          return NextResponse.redirect(url, 308);
        }
      }
      const subdomainTenantForBook = await resolveTenantByExactSlug(tenant);
      if (subdomainTenantForBook?.id) {
        if (await isBookAdmittedOnTenant(bookSegment, tenant, subdomainTenantForBook.id)) {
          url.pathname = `/embed/${tenant}/book/${bookRoot[1]}`;
          needsRewrite = true;
        } else {
          refuseBook = true;
        }
      }
    }
    if (refuseBook) {
      // Same answer the content guard gives a cross-tenant book: the partner's home.
      const home = request.nextUrl.clone();
      home.pathname = '/';
      home.search = '';
      return NextResponse.redirect(home, 307);
    }

    if (needsRewrite) {
      const subdomainTenant = await resolveTenantByExactSlug(tenant);
      const subdomainHeaders = forwardableRequestHeaders(request);
      subdomainHeaders.set('x-tenant-slug', tenant);
      subdomainHeaders.set('x-tenant-source', 'subdomain');
      subdomainHeaders.set('x-tenant-embedded', '1');
      if (subdomainTenant?.id) subdomainHeaders.set('x-tenant-id', subdomainTenant.id);
      return NextResponse.rewrite(url, { request: { headers: subdomainHeaders } });
    }
    // Fall through — the resolution block below picks up the subdomain
    // tenant and stamps x-tenant-* headers on the global route.
  }

  // --- Source-provider URL strip (PR #2025, restored) ---
  // Contributing libraries (Internet Archive, Gallica, Bodleian, …) credit
  // books but never own URL space — content is tenant-agnostic (/book/...,
  // /gallery/...). Old provider-prefixed links are still indexed and cited,
  // so 308 them to the global equivalent. Static LIBRARY_PARTNERS lookup,
  // no DB — the earlier Mongo-backed version (kind:'provider' rows in
  // `tenants`) was removed in 8e348991 because providers were wrongly
  // resolving as tenants; this one is keyed off library-partners.ts and
  // excludes real routing tenants, so the two can't collide. On a tenant
  // subdomain only the pathname changes, so the redirect stays on-host.
  const providerRedirectPath = getProviderPrefixRedirect(pathname);
  if (providerRedirectPath) {
    const url = request.nextUrl.clone();
    url.pathname = providerRedirectPath;
    return NextResponse.redirect(url, 308);
  }

  // Tenant-prefix canonicalizers (/{tenant}/book → /book, /{tenant}/collections
  // → /collections, /{tenant}/explore → /explore) used to live here. After
  // Phase Final book/collections/gallery/explore are all global routes, and
  // the `/{tenant}/*` namespace only resolves at the [tenant] dynamic root —
  // any other suffix there 404s through Next.js. The canonicalizers are no
  // longer load-bearing; old links that still hit `/bph/book/x` get a 404
  // (and Google drops them) rather than a 308.

  // --- Bot enforcement (before any other logic) ---
  const ua = request.headers.get('user-agent') || '';

  // Count non-human traffic server-side. The `/api/track` beacon cannot see
  // bots (they run no JavaScript), which is why `analytics_traffic_class` read
  // `ai_agent: 2` over 30 days while OpenAI's agents were pulling whole books.
  // Recorded here, at the only point where the evidence exists. #3519
  countAgentRequest(request, 'served');

  // Hard block: bots explicitly forbidden in robots.txt — except on the
  // policy/licensing docs, which robots.txt grants to every reserved crawler.
  if (BLOCKED_BOT_RE.test(ua) && !isBotReadablePath(pathname)) {
    logBotAccess(request, 'blocked');
    countAgentRequest(request, 'refused');
    return refusal(BOT_RESPONSE, 403);
  }

  // Crawlers get a book's front page and its highlight pages, not its other single
  // pages (#1109, #1158): the page, page-number and /read addresses, and the same
  // under /es /la /nl /zh, answer a crawler with a 301 to /book/<book>, unless the
  // address is a highlight page (src/generated/highlight-pages.json, read at build,
  // no database), or the crawler is one SEARCH_ENGINES_KEPT_ON_PAGES keeps on every
  // page (none since 2026-12-03: Googlebot and bingbot get the same answer as the
  // rest). Before the redirects below, so a crawler costs no database read.
  // Partner hosts keep what they serve. Who stays open, and why a 301:
  // src/lib/single-page-crawlers.ts. robots.txt and the page's metadata say the same.
  if (!tenant) {
    const frontPage = singlePageFrontPage(pathname, request.nextUrl.searchParams);
    if (
      frontPage
      && closesSinglePagesTo(ua, getClientIp(request), { highlight: isHighlightPageAddress(pathname) })
      // A key or a session costs a lookup, so it is checked only when one is sent.
      && !((request.headers.has('authorization') || request.cookies.size > 0) && (await hasVerifiedCredential(request)))
    ) {
      // Counted, not logged: logBotAccess is a function call per request, the
      // cost this answer exists to avoid.
      countAgentRequest(request, 'refused');
      const front = request.nextUrl.clone();
      front.pathname = frontPage;
      front.search = '';
      return singlePageCrawlerResponse(front.toString());
    }
  }

  // Book page redirects — handled here (not in page component) so the book
  // page stays ISR-cacheable (redirect() and searchParams force dynamic rendering).
  const bookMatch = pathname.match(/^\/book\/([^/]+)$/);
  if (bookMatch) {
    const segment = bookMatch[1];

    // ?page=N → resolve to /book/{slug}/page/{pageId}
    if (request.nextUrl.searchParams.has('page')) {
      const pageNum = parseInt(request.nextUrl.searchParams.get('page')!, 10);
      if (!isNaN(pageNum) && pageNum > 0) {
        const url = request.nextUrl.clone();
        url.pathname = '/api/redirect/book-page';
        url.search = '';
        const headers = forwardableRequestHeaders(request);
        headers.set('x-redirect-book', segment);
        headers.set('x-redirect-page', String(pageNum));
        return NextResponse.rewrite(url, { request: { headers } });
      }
    }

    // Non-slug IDs → redirect to canonical slug URL (see looksLikeBookId).
    // `ns=1` means the book-slug resolver already ran and decided there's no
    // redirect target (no-slug book or 404) — skip re-rewriting so /book/[id]
    // renders in place. Without this guard, bouncing back here would loop.
    if (looksLikeBookId(segment) && !request.nextUrl.searchParams.has('ns')) {
      const url = request.nextUrl.clone();
      url.pathname = '/api/redirect/book-slug';
      url.search = '';
      // Pass the id via a request header (not a query param). Next's dev
      // runtime drops query params added to an internal rewrite target, so the
      // handler would hit its "no id → 302 /" branch and bounce every
      // /book/<id> link to the homepage. Headers survive the rewrite — this
      // mirrors the ?page=N redirect above.
      const headers = forwardableRequestHeaders(request);
      headers.set('x-redirect-book', segment);
      return NextResponse.rewrite(url, { request: { headers } });
    }
  }

  // Reader page URLs that use a page *number* instead of a page *id*
  // (/book/<slug>/page/5). The reader route keys off the page id, so a numeric
  // segment renders notFound() — but that route is ISR, so it returns HTTP 200
  // with a "Page Not Found" body (a Next.js soft-404). Google had ~1.2k of these
  // indexed as soft-404s. Resolve the number → real page id via the existing
  // book-page resolver, which 301s to /book/<slug>/page/<pageId> (or 302s to the
  // book if the number is out of range). Real page ids (24-hex, met-*, etc.) are
  // never purely numeric, so they fall through to the normal ISR page route.
  const bookPageNumMatch = pathname.match(/^\/book\/([^/]+)\/page\/([1-9]\d{0,5})$/);
  if (bookPageNumMatch) {
    const [, segment, pageNum] = bookPageNumMatch;
    const url = request.nextUrl.clone();
    url.pathname = '/api/redirect/book-page';
    url.search = '';
    const headers = forwardableRequestHeaders(request);
    headers.set('x-redirect-book', segment);
    headers.set('x-redirect-page', pageNum);
    return NextResponse.rewrite(url, { request: { headers } });
  }

  // Reader page URLs that address the book by *id* instead of its slug
  // (/book/6a58f512…/page/6a58f512…). Exactly the canonicalisation the
  // /book/<id> block above already does, one level down: the reader route
  // resolves either form, so these are not broken — they just publish an
  // unreadable URL into citations, chat messages and the address bar for the
  // rest of the book. Resolved through the same book-slug resolver, which now
  // carries the /page/<pageId> tail and the query string (?highlight=, ?v=)
  // through the 301. Runs AFTER the page-number block so /book/<id>/page/5
  // still resolves number → page id in one hop.
  const readerIdMatch = pathname.match(/^\/book\/([^/]+)\/page\/([^/]+)$/);
  if (readerIdMatch && !request.nextUrl.searchParams.has('ns')) {
    const [, segment, pageId] = readerIdMatch;
    if (looksLikeBookId(segment)) {
      const url = request.nextUrl.clone();
      url.pathname = '/api/redirect/book-slug';
      url.search = '';
      const headers = forwardableRequestHeaders(request);
      headers.set('x-redirect-book', segment);
      headers.set('x-redirect-page-id', pageId);
      headers.set('x-redirect-search', request.nextUrl.search);
      return NextResponse.rewrite(url, { request: { headers } });
    }
  }

  // Which crawler read which book, on the HTML reader path (#4309). Placed
  // after every /book/* redirect above so a 301 hop is not counted twice;
  // /read logs itself with the resolved id. Fire-and-forget, and a no-op for
  // any UA outside KNOWN_BOTS. CDN cache HITs never get here — a floor.
  if (pathname.startsWith('/book/') && !/^\/book\/[^/]+\/read$/.test(pathname)) {
    const segment = bookSegmentFromPath(pathname);
    if (segment) {
      logBotRead(request, {
        route: 'html', book: segment, bookIsUrlSegment: true,
        trusted: isTrustedByUserAgent(request), clamped: false,
      });
    }
  }

  // --- Bot rate limiting (soft) ---
  // Browser rate limiting is handled by Vercel WAF (dashboard config).
  // This in-memory limiter only applies to bots as a defense-in-depth layer.
  // It's per-instance so not reliable, but cheap to keep for bots.
  if (pathname.startsWith('/api/') && !pathname.startsWith('/api/cron/')) {
    // A dataset-key holder is an identified partner, not a bot — their custom
    // clients often carry odd UAs that trip looksLikeBot, and the 10/60s
    // limiter would throttle sanctioned bulk use (#4356). Cheap prefix check
    // only (no DB at the edge): a FORGED header skips this limiter but the
    // key is validated at the route, where an invalid key falls back to the
    // stricter anonymous caps — so forging buys nothing.
    const hasDatasetKey = (request.headers.get('authorization') || '').startsWith('Bearer sl_data_');
    // Every MCP client lacks Accept-Language and Sec-Fetch-Mode, so looksLikeBot is
    // true for all of them, and readers in Claude were being told "You're crawling"
    // at 10 requests a minute (#8154). One agent turn can fan out that far, and
    // Claude's connector users share Anthropic's IPs. They get their own wider
    // bucket and a plain answer. The route's anon limit and page budget still apply.
    if (pathname === '/api/mcp' && !hasDatasetKey && looksLikeBot(request)) {
      if (!checkLimit(`${getClientIp(request)}:mcp`, MCP_LIMIT_PER_MINUTE, 60)) {
        logBotAccess(request, 'rate-limited');
        return refusal(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32000, message: 'Source Library is getting a lot of requests from this address. Wait a minute and try again.' },
          }),
          429,
          { 'Content-Type': 'application/json', 'Retry-After': '60' },
        );
      }
    } else if (
      !hasDatasetKey
      && looksLikeBot(request)
      // A proven assistant shares its address with everyone using that assistant,
      // so 10 a minute would throttle strangers against each other (#8161). The
      // route's own limit and page budget still apply.
      && !verifiedAssistantFetcher(request.headers.get('user-agent'), getClientIp(request))
    ) {
      const ip = getClientIp(request);
      logBotAccess(request, 'api-bot');
      if (!checkLimit(`${ip}:bot`, 10, 60)) {
        logBotAccess(request, 'rate-limited');
        return refusal(BOT_RESPONSE, 429, { 'Retry-After': '60' });
      }
    }
  }

  // Check if this is a Ficino Society domain
  const isSociety = SOCIETY_DOMAINS.some(domain => host.includes(domain)) ||
    request.nextUrl.searchParams.get('society') === 'true'; // Dev override via ?society=true

  // --- Ficino Society domain routing ---
  if (isSociety) {
    // Root → main ficino society page
    if (pathname === '/') {
      const url = request.nextUrl.clone();
      url.pathname = '/ficino-society';
      return NextResponse.rewrite(url, { request: { headers: forwardableRequestHeaders(request) } });
    }

    // Clean society paths: /discussions → /ficino-society/discussions, /members → /ficino-society/members
    const societyPaths = ['/discussions', '/members'];
    for (const p of societyPaths) {
      if (pathname === p || pathname.startsWith(p + '/')) {
        const url = request.nextUrl.clone();
        url.pathname = '/ficino-society' + pathname;
        return NextResponse.rewrite(url, { request: { headers: forwardableRequestHeaders(request) } });
      }
    }

  }

  // --- Tenant slug resolution ---
  // resolveTenantFromRequest handles the multi-source lookup (subdomain → path
  // → /api/{tenant}/... → referer). Two pieces of middleware-specific control
  // flow stay here: redirecting alias slugs to canonical, and 404'ing unknown
  // tenant-shaped segments.
  const resolved = await resolveTenantFromRequest(request);

  if (resolved?.source === 'path' && resolved.originalSegment) {
    if (!pathname.startsWith('/api/') && resolved.originalSegment !== resolved.slug) {
      const url = request.nextUrl.clone();
      const pathWithoutLeadingSlash = pathname.slice(1);
      const [, ...restSegments] = pathWithoutLeadingSlash.split('/');
      url.pathname = `/${[resolved.slug, ...restSegments].filter(Boolean).join('/')}`;
      return NextResponse.redirect(url, 308);
    }
  }

  // Unknown-slug 404s used to live here, gated on NON_TENANT_PATHS. After
  // Phase Final the [tenant] dynamic root calls notFound() when no tenant
  // resolves from headers, which yields the same 404 status — see
  // src/app/[tenant]/page.tsx.

  const tenantId = resolved?.id ?? null;
  const tenantSlug = resolved?.slug ?? null;

  // Clone the request headers and add our custom headers
  const requestHeaders = forwardableRequestHeaders(request);
  requestHeaders.set('x-site-mode', isSociety ? 'society' : 'library');
  if (tenantId) requestHeaders.set('x-tenant-id', tenantId);
  if (tenantSlug) requestHeaders.set('x-tenant-slug', tenantSlug);
  if (resolved?.source) requestHeaders.set('x-tenant-source', resolved.source);
  // Mark embedded so getTenantContext() / getEmbedUiPolicy() apply lockdown UI:
  //   - 'subdomain': subdomain requests that fell through the rewrite block
  //     above (everything except `/`, /catalog, /catalogue) render the global
  //     route under tenant chrome.
  //   - 'embed-path': partner iframes loaded directly at /embed/<tenant>/…
  //     via public/embed/v1.js.
  if (resolved?.source === 'subdomain' || resolved?.source === 'embed-path') {
    requestHeaders.set('x-tenant-embedded', '1');
  }

  // Tenant RLS for registered content routes (books, collections, gallery images, …).
  // The guard checks resource ownership and returns a rewrite path for path-based
  // tenant access, or denies cross-tenant access with a 404.
  if (tenantId && tenantSlug && (resolved?.source === 'path' || resolved?.source === 'subdomain')) {
    const guard = await guardTenantContentAccess(pathname, tenantSlug, tenantId, resolved.source);
    if (guard.matched) {
      if (!guard.allow) {
        const url = request.nextUrl.clone();
        url.pathname = '/';
        url.search = '';
        return NextResponse.redirect(url, 307);
      }
      if (guard.rewritePath) {
        // Path-based: internally rewrite to global route, tenant headers already set above.
        const url = request.nextUrl.clone();
        url.pathname = guard.rewritePath;
        return NextResponse.rewrite(url, { request: { headers: requestHeaders } });
      }
    }
  }

  // /embed/<tenant>/catalog has no page of its own: the partner's catalogue is
  // the landing page's view, as on the subdomain. Without this the catalogue
  // address answered the global 404 inside the iframe (#8047).
  const embedCatalogue = pathname.match(/^\/embed\/([^/]+)\/(catalog|catalogue)\/?$/);
  let embedCatalogueUrl: URL | null = null;
  if (embedCatalogue && !(embedCatalogue[2] === 'catalogue' && usesDedicatedCatalogue(embedCatalogue[1]))) {
    const url = request.nextUrl.clone();
    rewriteToTenantCatalogue(url, embedCatalogue[1]);
    embedCatalogueUrl = url;
  }

  // Pass the modified headers to the request
  const response = embedCatalogueUrl
    ? NextResponse.rewrite(embedCatalogueUrl, { request: { headers: requestHeaders } })
    : NextResponse.next({
        request: { headers: requestHeaders },
      });

  // RSC cache poisoning is handled in next.config.ts headers() via
  // has/missing conditions on the 'rsc' header. Middleware can't reliably
  // override CDN-Cache-Control because Next.js ISR sets it after middleware.

  // --- X-Frame-Options ---
  // Allow framing only for explicit embed namespace and tenant-scoped paths.
  // Everything else gets DENY to prevent clickjacking.
  // Self-serve reading rooms (#5266): framable from the hostnames the room's
  // owner declared, looked up per room below. Management pages under /rooms
  // are not rooms (getRoomSlugFromPathname returns null for them) → DENY.
  const roomSlug = getRoomSlugFromPathname(pathname);
  const isEmbeddablePath =
    pathname === '/embed' ||
    pathname.startsWith('/embed/') ||
    pathname.startsWith('/libraries/') ||
    roomSlug !== null ||
    // Tenant-scoped paths: allow all paths under a resolved tenant
    (tenantSlug && (
      pathname === `/${tenantSlug}` ||
      pathname.startsWith(`/${tenantSlug}/`)
    ));

  if (isEmbeddablePath) {
    const frameOrigin = request.headers.get('origin') ||
      (request.headers.get('referer') || '').replace(/^(https?:\/\/[^/]+).*/, '$1');
    const frameHost = frameOrigin 
      ? frameOrigin.replace(/^https?:\/\//, '').split('/')[0].toLowerCase()
      : '';
    const requestHost = (request.headers.get('host') || '').toLowerCase();
    
    // Allow if: origin is in allowlist, OR it's same-origin from iframe perspective,
    // OR headers are missing (same-origin internal navigation)
    let isAllowed =
      (frameHost && getAllowedEmbedOrigins().has(frameHost)) ||
      frameHost === requestHost ||
      (!frameOrigin && requestHost); // same-origin nav without headers

    // A room admits only its own declared hosts. An unknown or deleted room
    // returns no origins, which is DENY — never "anyone".
    if (!isAllowed && roomSlug && frameHost) {
      try {
        const origins = await getRoomEmbedOrigins(await getDb(), roomSlug);
        isAllowed = origins.includes(frameHost);
      } catch {
        isAllowed = false;
      }
    }

    if (!isAllowed) {
      response.headers.set('X-Frame-Options', 'DENY');
    }
    // If allowed: no X-Frame-Options header → browser permits the iframe
  } else {
    response.headers.set('X-Frame-Options', 'DENY');
  }

  return response;
}

// Next.js 16 looks for a named `middleware` export (or default) in proxy.ts
export { proxy as middleware };

export const config = {
  // Match all paths except static files
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)',
    // OG share-card daily rotation — middleware must see these paths even
    // though they end in .jpg (the default matcher above excludes dotted paths).
    '/og-image.jpg',
    '/og-image-es.jpg',
  ],
};
