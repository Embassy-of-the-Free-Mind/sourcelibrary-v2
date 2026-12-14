/**
 * Never hand a BROWSER a page-image master (#1464).
 *
 * PRIOR ART: src/lib/master-fence.ts (the server-side key header for fetching a master) and
 * src/lib/page-image-url.ts (`getPageImageUrl`, the resolver for a page document). Neither fits a
 * bare URL string: `gallery_images.image_url` is a stored master URL with no page document beside it
 * (211,761 rows under `archived/`), and the stored data is not rewritten, so it is resolved at serve time.
 *
 * Masters under `archived/`, `archive/`, `books/` and `uploads/` (the classifier is `isFencedMasterUrl` in master-fence.ts, the single definition) on images.sourcelibrary.org answer 403 to a browser once
 * the fence is on. `/api/image` carries the fence key server-side, so a master URL is turned into an
 * `/api/image?url=…&w=…` URL (signed-in readers get high-res there, anonymous readers reading size —
 * #1466/#1470). Anything that is not a master (gallery crops, thumbnails, other hosts) passes through
 * unchanged. Pure and client-safe: no env read, no server-only import.
 *
 * Do NOT pass the result to /api/crop-image as its `url`: crops and bboxes are fractions of the page source,
 * and crop-image fetches the master itself with the key, so give it the raw URL.
 */
import { isFencedMasterUrl } from '@/lib/master-fence';

/** A URL a browser may load: a master becomes an /api/image proxy URL at width `w`; anything else is returned as is. */
export function fenceSafeImageUrl(url: string, w?: number): string;
export function fenceSafeImageUrl(url: string | null | undefined, w?: number): string | undefined;
export function fenceSafeImageUrl(url: string | null | undefined, w = 1200): string | undefined {
  if (!url) return undefined;
  if (!isFencedMasterUrl(url)) return url;
  return `/api/image?url=${encodeURIComponent(url)}&w=${w}&q=85`;
}

/** Make a site-relative URL absolute for consumers outside the page (MCP clients, OG tags). */
export function absoluteSiteUrl(url: string | null | undefined, origin = 'https://sourcelibrary.org'): string | undefined {
  if (!url) return undefined;
  return url.startsWith('/') ? `${origin}${url}` : url;
}
