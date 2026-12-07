/**
 * Cloudflare CDN cache purge helper.
 *
 * Purges specific URLs from Cloudflare's edge cache after on-demand revalidation.
 * This ensures Cloudflare serves fresh content after pipeline updates, not a
 * stale cached copy.
 *
 * Tenant-aware: when a path is tenant-scoped (e.g. `/bph/book/foo`), the
 * book is also served from the tenant subdomain (`bph.sourcelibrary.org`)
 * which has a SEPARATE Cloudflare cache entry. We must purge both forms or
 * the subdomain keeps serving stale HTML after backfills.
 *
 * Requires env vars:
 *   CLOUDFLARE_ZONE_ID   — from Cloudflare dashboard (Overview page)
 *   CLOUDFLARE_API_TOKEN  — with Zone.Cache Purge permission only
 *
 * Gracefully no-ops if env vars are missing (safe for local dev).
 */

const APEX = 'https://sourcelibrary.org';

// Tenant slug → public subdomain. Visitors reach tenant routes via the
// subdomain proxy; if we only purge the apex form (`/{tenant}/book/...`),
// the subdomain cache stays stale. Add subdomains here when new tenants
// launch.
const TENANT_SUBDOMAINS: Record<string, string> = {
  bph: 'https://bph.sourcelibrary.org',
};

/**
 * Expand a route path into every public URL that Cloudflare may have
 * cached for it. Always returns the apex form; if the path is tenant-
 * scoped, also returns the subdomain forms (with and without /embed/).
 */
/**
 * The edge-cache key under which the web-origin Worker keeps a box-rendered copy of an
 * apex `/book` page (#884, workers/web-origin/src/index.ts BOX_CACHE_PREFIX). A box copy
 * and a Vercel copy of one URL live under different keys, so a purge must name both.
 */
export const BOX_PAGE_CACHE_PREFIX = '/_box/page-cache';

/**
 * The locale prefixes whose book twins the web boxes serve (#1315; workers/web-origin
 * LOCALE_PREFIXES, which a test holds equal to PREFIXED_LOCALES in src/lib/locale-path.ts).
 */
export const BOX_LOCALE_PREFIXES = ['es', 'la', 'nl', 'zh'] as const;
const LOCALE_BOOK_PATH_RE = new RegExp(`^/(?:${BOX_LOCALE_PREFIXES.join('|')})/book/`);

/** A path whose box copies exist: `/book`, `/book/...`, `/book?...`, or a localized twin `/<loc>/book/...`. */
function isBoxBookPath(path: string): boolean {
  return path === '/book' || path.startsWith('/book/') || path.startsWith('/book?') || LOCALE_BOOK_PATH_RE.test(path);
}

/**
 * A page outside /book whose box copies may exist (#1538): the family pages next.config.ts gives a
 * public edge rule (workers/web-origin publicCdnPath(); only those take the boxes' shared copy or keep
 * a Worker copy). Query allowed. tests/unit/web-origin-page-families.test.ts holds the two equal.
 */
const BOX_FAMILY_PATH_RE =
  /^\/(?:(?:collections|author|browse|encyclopedia|gallery|explore|libraries|languages|artwork|about|articles)(?:\/[^?]*)?|library|privacy|terms|dmca|support|sponsors|developers|contribute|beta)(?:\?.*)?$/;

function isBoxFamilyPath(path: string): boolean {
  return BOX_FAMILY_PATH_RE.test(path);
}

/** A path the boxes may keep a copy of: a reader path, or a public family page (#1538). */
function isBoxCopyPath(path: string): boolean {
  return isBoxBookPath(path) || isBoxFamilyPath(path);
}

/**
 * The reader paths whose box copies a purge of `path` must clear: the path itself, and for an
 * English `/book/...` path its localized twins too (`/es/book/...`, ...), because an edit to a
 * book changes every language's page of it and the Worker keeps each under its own key (#1315).
 * The bare `/book` has no twin. Empty for a path the boxes never serve.
 */
export function boxBookPathForms(path: string): string[] {
  if (!isBoxBookPath(path)) return isBoxFamilyPath(path) ? [path] : [];
  if (!path.startsWith('/book/')) return [path];
  return [path, ...BOX_LOCALE_PREFIXES.map((l) => `/${l}${path}`)];
}

export function boxCacheUrlForPath(path: string): string | null {
  if (!isBoxCopyPath(path)) return null;
  return `${APEX}${BOX_PAGE_CACHE_PREFIX}${path}`;
}

/**
 * The web boxes' shared copy of an apex `/book` page (#1111): the Worker fetches it from the
 * boxes' public name through the zone cache, so it lives under that name's URL
 * (workers/web-origin/src/index.ts sharedUrl()). A purge must name it as well.
 */
export const BOX_SHARED_ORIGIN = 'https://box-edge.sourcelibrary.org';

export function boxSharedUrlForPath(path: string): string | null {
  if (!isBoxCopyPath(path)) return null;
  return `${BOX_SHARED_ORIGIN}${path}`;
}

/**
 * The web-origin Worker's stored copy of a box page (#1602, workers/web-origin/src/index.ts
 * STORED_COPY_PREFIX): a week-long Cache API copy served only when the boxes and Vercel both fail.
 * A purge must clear it too, or a withdrawn page could come back in an outage.
 */
export const BOX_STORED_COPY_PREFIX = '/_box/stored-copy';

export function boxStoredUrlForPath(path: string): string | null {
  if (!isBoxCopyPath(path)) return null;
  return `${APEX}${BOX_STORED_COPY_PREFIX}${path}`;
}

/**
 * The web-origin Worker's copy of a book's front page for the search crawlers (#1717,
 * workers/web-origin/src/index.ts CRAWLER_COPY_PREFIX): kept apart from the readers' copies, and only
 * for `/book/<book>` or a localized twin of it with no query string. A purge must clear it too, or a
 * withheld book's front page would still be handed to a crawler until the copy ran out.
 */
export const BOX_CRAWLER_COPY_PREFIX = '/_box/crawler-cache';
const BOX_FRONT_PAGE_RE = new RegExp(`^(?:/(?:${BOX_LOCALE_PREFIXES.join('|')}))?/book/[^/?]+$`);

export function boxCrawlerUrlForPath(path: string): string | null {
  if (!BOX_FRONT_PAGE_RE.test(path)) return null;
  return `${APEX}${BOX_CRAWLER_COPY_PREFIX}${path}`;
}

export function publicUrlsForPath(path: string): string[] {
  const out: string[] = [`${APEX}${path}`];
  // Every box copy (the Worker's Cache API key, the shared copy, the stored copy, and for a book's
  // front page the crawlers' copy, #1717) of the path and of its localized twins (boxBookPathForms(), #1315).
  for (const form of boxBookPathForms(path)) {
    const box = boxCacheUrlForPath(form);
    if (box) out.push(box);
    const shared = boxSharedUrlForPath(form);
    if (shared) out.push(shared);
    const stored = boxStoredUrlForPath(form);
    if (stored) out.push(stored);
    const crawler = boxCrawlerUrlForPath(form);
    if (crawler) out.push(crawler);
  }

  const m = path.match(/^\/(?:embed\/)?([a-z0-9_-]+)(\/.*)?$/i);
  if (m) {
    const tenant = m[1];
    const rest = m[2] || '';
    const subdomain = TENANT_SUBDOMAINS[tenant];
    if (subdomain) {
      out.push(`${subdomain}${rest}`);
      // The subdomain proxy rewrites to /embed/{tenant}/... internally —
      // Vercel/Cloudflare may also have cached that form.
      if (!path.startsWith('/embed/')) {
        out.push(`${subdomain}/embed/${tenant}${rest}`);
      }
    }
  }
  return out;
}

export async function purgeCloudflareUrls(paths: string[]): Promise<void> {
  const zoneId = process.env.CLOUDFLARE_ZONE_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!zoneId || !token || paths.length === 0) return;

  const urlSet = new Set<string>();
  for (const p of paths) {
    for (const u of publicUrlsForPath(p)) urlSet.add(u);
  }
  const urls = Array.from(urlSet);

  // Cloudflare allows 30 URLs per purge call
  for (let i = 0; i < urls.length; i += 30) {
    const batch = urls.slice(i, i + 30);
    try {
      await fetch(
        `https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ files: batch }),
        }
      );
    } catch {
      // Non-fatal — page will expire naturally at TTL
      console.warn(`[cloudflare] Failed to purge ${batch.length} URLs`);
    }
  }
}
