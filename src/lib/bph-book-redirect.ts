// PRIOR ART: src/proxy.ts isBookAdmittedOnTenant (per-request Mongo lookup, partner-host side) —
// does not fit the main host: it runs on every /book request there and must not query per request.
//
// BPH books live behind the Cloudflare managed challenge on bph.sourcelibrary.org
// (Derek, 2026-11-26). The same books were also served, unchallenged, at
// sourcelibrary.org/book/<slug>. The main host now 308s them to the BPH host, so
// every BPH book is reached through the challenge.
//
// "BPH book" = books.tenantId equals the `bph` tenant's id, resolved from the
// `tenants` collection (never a hardcoded uuid). Every such book is admitted on
// the BPH host by isBookAdmittedOnTenant (tenantId === tenant id), so the redirect
// cannot loop back to a 307 home.
//
// The key set (slugs + ids) is loaded once per instance with a TTL. A failed load
// fails OPEN (no redirect): a Mongo blip must not take the main host's book pages down.

import { getDb } from '@/lib/mongodb';

export const BPH_ORIGIN = 'https://bph.sourcelibrary.org';
const BPH_TENANT_SLUG = 'bph';
const TTL_MS = 10 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 60 * 1000;

export interface BphBookKeys {
  tenantId: string;
  /** Every slug and id of a BPH book (hidden ones included). */
  keys: Set<string>;
}

let cache: { value: BphBookKeys | null; expires: number } | null = null;
let inflight: Promise<BphBookKeys | null> | null = null;

async function load(): Promise<BphBookKeys | null> {
  const db = await getDb();
  const tenant = await db.collection('tenants').findOne(
    { slug: BPH_TENANT_SLUG, status: { $ne: 'deleted' } },
    { projection: { id: 1 } },
  );
  const tenantId = tenant?.id as string | undefined;
  if (!tenantId) return null;
  const rows = await db.collection('books')
    .find({ tenantId }, { projection: { id: 1, slug: 1 }, maxTimeMS: 20000 })
    .toArray();
  const keys = new Set<string>();
  for (const r of rows) {
    if (r.slug) keys.add(String(r.slug));
    if (r.id) keys.add(String(r.id));
  }
  // An empty set means the lookup is wrong, not that BPH has no books: fail open.
  return keys.size ? { tenantId, keys } : null;
}

/** BPH's tenant id and book keys, cached per instance. null = unknown (fail open). */
export async function getBphBookKeys(): Promise<BphBookKeys | null> {
  const now = Date.now();
  if (cache && cache.expires > now) return cache.value;
  if (!inflight) {
    inflight = load()
      .then((value) => {
        cache = { value, expires: Date.now() + (value ? TTL_MS : RETRY_AFTER_FAILURE_MS) };
        return value;
      })
      .catch((err) => {
        console.error('bph-book-redirect: key load failed, failing open', err);
        // Keep serving a stale set if we had one; otherwise retry soon.
        cache = { value: cache?.value ?? null, expires: Date.now() + RETRY_AFTER_FAILURE_MS };
        return cache.value;
      })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

// `/book/<seg>[/rest]`, optionally behind a locale prefix (tenant hosts have no locale routes).
const BOOK_PATH = /^(?:\/(?:es|la|nl|zh))?\/book\/([^/]+)(\/.*)?$/;
// Metadata image routes belong to the page's own host and carry no book text.
const IMAGE_ROUTE = /^\/(?:opengraph-image|twitter-image|icon|apple-icon)(?:[-./]|$)/;

/**
 * Pure matcher: where does this main-host request go, or null to leave it alone.
 * `isBphBook` receives the decoded first segment (slug or id). Query is preserved,
 * except the `_rsc` cache-buster Next adds to client-navigation fetches.
 */
export function bphBookRedirectTarget(
  pathname: string,
  search: string,
  isBphBook: (segment: string) => boolean,
): string | null {
  const m = BOOK_PATH.exec(pathname);
  if (!m) return null;
  const rest = m[2] ?? '';
  if (IMAGE_ROUTE.test(rest)) return null;
  let segment = m[1];
  try { segment = decodeURIComponent(segment); } catch { /* keep raw */ }
  if (!isBphBook(segment)) return null;
  const params = new URLSearchParams(search);
  params.delete('_rsc');
  const qs = params.toString();
  return `${BPH_ORIGIN}/book/${m[1]}${rest}${qs ? `?${qs}` : ''}`;
}
