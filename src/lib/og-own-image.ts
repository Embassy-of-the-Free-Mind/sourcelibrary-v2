import { isOwnImageUrl } from '@/lib/embassy/allowed-urls';
import { withMasterFence } from '@/lib/master-fence';

/**
 * The only images a share card draws: ones we hold on our own image host.
 *
 * Why (#1254): a share card (`/book/…/opengraph-image`, the page card) used to
 * hand the renderer whatever cover or scan URL the record carried, about a
 * third of them on another library's server, and next/og fetched it itself.
 * On a web box the write guard refuses every outside fetch, the renderer could
 * not measure the image, and the card answered 502. So a card now:
 *
 *  - picks only an address on images.sourcelibrary.org (`firstOwnImageUrl`);
 *  - fetches it itself, GET, no redirects, with a timeout (`fetchOwnImage`),
 *    and hands the renderer the bytes, never the URL;
 *  - draws the plain card when there is no such image or the fetch fails.
 *
 * That makes the card's whole network footprint "GET our own image host",
 * which is the one allowance the box guard needs to draw pictures, and a card
 * that cannot reach even that still renders (plain) instead of failing.
 *
 * PRIOR ART: `loadScan` in src/lib/og-page-card.tsx — fetched any host and
 * fell back to handing the renderer the URL; it now calls this.
 * `isOwnImageUrl` (src/lib/embassy/allowed-urls.ts) is the host test, reused.
 * `isOwnInfraUrl` (src/lib/public-image-fields.ts) does not fit: it accepts
 * every *.sourcelibrary.org host and relative paths, which are site routes,
 * not stored images.
 */

/** The first candidate that is an address on our image host, or null. */
export function firstOwnImageUrl(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (typeof c === 'string' && c && isOwnImageUrl(c)) return c;
  }
  return null;
}

/**
 * GET an image from our image host. Null for any other host (nothing is
 * fetched), a redirect, a non-2xx answer, a timeout, or a refusal.
 */
export async function fetchOwnImage(
  url: string,
  timeoutMs: number,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!isOwnImageUrl(url)) return null;
  try {
    // Our own host may hand back a master: send the key past the master fence (#1664 finding 10).
    const res = await fetch(url, withMasterFence(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }));
    if (!res.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0) return null;
    const contentType = res.headers.get('content-type')?.split(';')[0].trim() || 'image/jpeg';
    return { bytes, contentType };
  } catch {
    return null;
  }
}
