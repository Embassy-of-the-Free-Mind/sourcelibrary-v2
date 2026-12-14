/**
 * The header that lets our own server code read a full-size master once the image host's
 * master prefixes are fenced (#1637, #1464 PR 4).
 *
 * PRIOR ART: src/lib/self-call.ts selfCallHeaders — the same shape (attach a secret only when the
 * target is our own host), but for Vercel Deployment Protection on the deployment URL, not the
 * image host; src/lib/image-proxy-auth.ts signs /api/image URLs for the image budget, which is a
 * different door (the proxy), not the Worker in front of R2.
 *
 * The Worker (`workers/archived-fallback`) answers a master only to a caller sending
 * `x-sl-master-key: <FENCE_KEY>` or calling from one of our boxes, once its FENCE switch is on.
 * Vercel functions (the /api/image proxy, crop-image, exports, split checks, gallery-crop) are
 * neither, so they send this header, valued from the env var MASTER_FENCE_KEY.
 *
 * The secret is attached ONLY for `images.sourcelibrary.org`, so a helper that also fetches
 * external URLs (archive.org, IIIF servers) can call this unconditionally without ever sending it
 * off-site. Without MASTER_FENCE_KEY it returns {} and nothing changes (the fence defaults off).
 */
export const MASTER_KEY_HEADER = 'x-sl-master-key';
export const FENCED_IMAGE_HOST = 'images.sourcelibrary.org';

export function masterFenceHeaders(url: string, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const key = env.MASTER_FENCE_KEY;
  if (!key) return {};
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === FENCED_IMAGE_HOST ? { [MASTER_KEY_HEADER]: key } : {};
  } catch {
    return {};
  }
}

/**
 * The redirect mode for a fetch that may carry the key (#1664 finding 11). Node's fetch (undici) strips only
 * Authorization, Cookie and Proxy-Authorization when a redirect crosses origins, so a followed redirect would carry
 * `x-sl-master-key` to whatever host the image host pointed at. With the key attached, a redirect is not followed:
 * the caller sees the 3xx (`'manual'`) and treats it as a failure. `'error'` stays `'error'`. Without the key the
 * caller's own choice stands, so nothing changes while the fence is off or the host is not ours.
 */
export function masterFenceRedirect(
  url: string,
  requested: RequestRedirect = 'follow',
  env: Record<string, string | undefined> = process.env,
): RequestRedirect {
  if (Object.keys(masterFenceHeaders(url, env)).length === 0) return requested;
  return requested === 'error' ? 'error' : 'manual';
}

/**
 * `init` for a server-side fetch of `url` that may be a master on the image host: the key header added (only for
 * images.sourcelibrary.org, only when MASTER_FENCE_KEY is set) and redirects not followed while it is attached.
 * Any other URL gets `init` back unchanged.
 */
export function withMasterFence(
  url: string,
  init: RequestInit = {},
  env: Record<string, string | undefined> = process.env,
): RequestInit {
  const extra = masterFenceHeaders(url, env);
  if (Object.keys(extra).length === 0) return init;
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return { ...init, headers, redirect: masterFenceRedirect(url, init.redirect ?? 'follow', env) };
}

/**
 * Key prefixes on the image host that hold page-image MASTERS a browser must not load directly: the
 * Worker's MASTER_PREFIXES (workers/archived-fallback/src/index.ts) minus `deepzoom/`.
 *
 * `deepzoom/` is deliberately NOT here: the reader's deep zoom loads those tiles straight from the browser
 * and they are not routable through /api/image, so classing them as masters would break zoom the day the
 * Worker fences them. `pages/` (incl. `pages/...-full.jpg`) is also left out: it is unrouted by the Worker
 * and is what readers load. Rule of thumb: wrongly classed master costs one proxy hop; wrongly classed
 * not-master breaks a reader once fenced, so `archive/` (jp2 masters) is included.
 */
const MASTER_PREFIXES = ['archived/', 'archive/', 'books/', 'uploads/'];

/**
 * True for a URL a browser (or Vercel's /_next/image optimiser) can no longer load directly once the fence is on:
 * `https://images.sourcelibrary.org/{archived,archive,books,uploads}/...`, any query string, any `archived/` key
 * (numeric or not). http:// is accepted too (a stale stored URL is still a master). A site-relative
 * `/api/image?...` URL, other hosts, lookalike hosts and null are false. Pure string logic, safe in client
 * bundles (no env read, no server-only import).
 */
export function isFencedMasterUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url.trim());
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.hostname !== FENCED_IMAGE_HOST) return false;
    const key = u.pathname.replace(/^\/+/, '');
    return MASTER_PREFIXES.some((p) => key.startsWith(p));
  } catch {
    return false;
  }
}
