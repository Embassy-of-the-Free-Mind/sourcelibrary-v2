/**
 * Purge exact URLs from the Cloudflare edge cache, for scripts (#8277).
 *
 * PRIOR ART: src/lib/cloudflare-cache.ts (purgeCloudflareUrls) — same API and the same 30-URL
 * batch, but it is TypeScript for the app, prefixes bare paths with sourcelibrary.org, and
 * only warns on failure. Scripts that just rewrote a book's images need the opposite: refuse
 * to start without credentials, read every response, and report how many URLs were purged.
 * Every script that purges by URL calls purgeUrls() (#904 item 8; enforced by
 * tests/unit/purge-through-shared-helper.test.ts): only it names the web-origin Worker's
 * box copy of a /book page, so an inline loop would leave that copy cached for a day.
 *
 * Never purge_everything: that empties the whole site's cache.
 */

const BATCH = 30; // Cloudflare's per-request limit for `files`

/**
 * The locale prefixes whose book twins the web boxes serve (#1315; workers/web-origin
 * LOCALE_PREFIXES, held equal to PREFIXED_LOCALES in src/lib/locale-path.ts by a test).
 */
export const BOX_LOCALE_PREFIXES = ['es', 'la', 'nl', 'zh'];
const LOCALE_BOOK_PATH_RE = new RegExp(`^/(?:${BOX_LOCALE_PREFIXES.join('|')})/book/`);

/**
 * A page outside /book whose box copies may exist (#1538): the family pages next.config.ts gives a public
 * edge rule (workers/web-origin publicCdnPath()). src/lib/cloudflare-cache.ts holds the same list; a test
 * holds both equal to the Worker's.
 */
const BOX_FAMILY_PATH_RE =
  /^\/(?:(?:collections|author|browse|encyclopedia|gallery|explore|libraries|languages|artwork|about|articles)(?:\/.*)?|library|privacy|terms|dmca|support|sponsors|developers|contribute|beta)$/;

function isBoxBookPathname(pathname) {
  return pathname === '/book' || pathname.startsWith('/book/') || LOCALE_BOOK_PATH_RE.test(pathname);
}

/** The apex URL as a URL object when the boxes may hold a copy of it (/book, /book/..., /<loc>/book/..., a public family page), else null. */
function boxBookUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== 'https://sourcelibrary.org') return null;
  if (!isBoxBookPathname(u.pathname) && !BOX_FAMILY_PATH_RE.test(u.pathname)) return null;
  return u;
}

/**
 * The web-origin Worker keeps a box-rendered copy of each apex `/book` page under its own
 * edge-cache key (#884, workers/web-origin/src/index.ts BOX_CACHE_PREFIX), so a purge of
 * `https://sourcelibrary.org/book/...` must name that key too. Returns the URL, or null.
 */
export function boxCacheTwin(url) {
  const u = boxBookUrl(url);
  return u ? `https://sourcelibrary.org/_box/page-cache${u.pathname}${u.search}` : null;
}

/**
 * The web boxes' shared copy of the same page (#1111): the Worker fetches apex `/book` pages from
 * the boxes' public name through the zone cache, so Tiered Cache keeps that copy under the name's
 * own URL (workers/web-origin/src/index.ts sharedUrl()). Returns the URL, or null.
 */
export const BOX_SHARED_ORIGIN = 'https://box-edge.sourcelibrary.org';
export function boxSharedTwin(url) {
  const u = boxBookUrl(url);
  return u ? `${BOX_SHARED_ORIGIN}${u.pathname}${u.search}` : null;
}

/**
 * The web-origin Worker's stored copy of the same page (#1602, workers/web-origin/src/index.ts
 * STORED_COPY_PREFIX): a week-long Cache API copy served only when the boxes and Vercel both fail.
 * Returns the URL, or null.
 */
export function boxStoredTwin(url) {
  const u = boxBookUrl(url);
  return u ? `https://sourcelibrary.org/_box/stored-copy${u.pathname}${u.search}` : null;
}

/**
 * The web-origin Worker's copy of a book's front page for the search crawlers (#1717,
 * workers/web-origin/src/index.ts CRAWLER_COPY_PREFIX): only `/book/<book>` or a localized twin of it,
 * with no query string. Returns the URL, or null.
 */
const BOX_FRONT_PAGE_RE = new RegExp(`^(?:/(?:${BOX_LOCALE_PREFIXES.join('|')}))?/book/[^/]+$`);
export function boxCrawlerTwin(url) {
  const u = boxBookUrl(url);
  return u && !u.search && BOX_FRONT_PAGE_RE.test(u.pathname) ? `https://sourcelibrary.org/_box/crawler-cache${u.pathname}` : null;
}

/**
 * The apex URLs whose box copies a purge of `url` must clear: the URL itself, and for an English
 * `/book/...` URL its localized twins (`/es/book/...`, ...), since an edit to a book changes every
 * language's page of it and the boxes keep each under its own key (#1315). Empty when the boxes
 * hold no copy of it.
 */
export function boxBookUrlForms(url) {
  const u = boxBookUrl(url);
  if (!u) return [];
  if (!u.pathname.startsWith('/book/')) return [u.href]; // the bare /book, a twin, or a family page: no twins
  return [u.href, ...BOX_LOCALE_PREFIXES.map((l) => `https://sourcelibrary.org/${l}${u.pathname}${u.search}`)];
}

/** Throws unless the purge credentials are present. Call before any write. */
export function assertPurgeCredentials() {
  const missing = ['CLOUDFLARE_ZONE_ID', 'CLOUDFLARE_API_TOKEN'].filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(
      `Cloudflare purge credentials missing (${missing.join(', ')}). ` +
      'Run from a checkout whose env holds a purge-capable CLOUDFLARE_API_TOKEN (the laptop and main ' +
      '.env.production.local do; main since 2026-11-07), or pass --no-purge and purge by hand.',
    );
  }
}

/**
 * Purge each URL by exact match, plus the box copies of any apex /book URL and of its localized twins
 * (boxBookUrlForms, boxCacheTwin, boxSharedTwin, boxStoredTwin, boxCrawlerTwin). Returns { requested, purged, failed, errors }.
 * A batch counts as purged only when Cloudflare answers success: true.
 */
export async function purgeUrls(urls) {
  assertPurgeCredentials();
  const given = urls.filter(Boolean);
  const forms = given.flatMap(boxBookUrlForms);
  const list = [...new Set([...given, ...forms.map(boxCacheTwin).filter(Boolean), ...forms.map(boxSharedTwin).filter(Boolean), ...forms.map(boxStoredTwin).filter(Boolean), ...forms.map(boxCrawlerTwin).filter(Boolean)])];
  const out = { requested: list.length, purged: 0, failed: 0, errors: [] };
  for (let i = 0; i < list.length; i += BATCH) {
    const files = list.slice(i, i + BATCH);
    try {
      const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${process.env.CLOUDFLARE_ZONE_ID}/purge_cache`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      });
      const j = await r.json().catch(() => ({}));
      if (j.success === true) out.purged += files.length;
      else { out.failed += files.length; out.errors.push(`HTTP ${r.status} ${JSON.stringify(j.errors || '').slice(0, 160)}`); }
    } catch (e) {
      out.failed += files.length;
      out.errors.push(e.message);
    }
  }
  return out;
}
