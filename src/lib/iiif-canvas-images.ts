/**
 * Which image URLs a IIIF canvas names, once page-image MASTERS (archived/, books/, uploads/ on the image host)
 * are fenced (#1464): a IIIF viewer loads the painting body, the `rendering` and the thumbnail from the viewer's
 * own browser, which cannot send the fence key. So none of them may be a master; they go through the display tier
 * or the signed-in-quality /api/image proxy instead.
 *
 * PRIOR ART: src/lib/page-image-url.ts getPageImageUrl (the tier resolver this wraps) and src/lib/master-fence.ts
 * isFencedMasterUrl — this file only decides, per canvas, WHEN to swap and what dimensions the swapped body has.
 */
import { getPageImageUrl, type PageImageFields } from '@/lib/page-image-url';
import { isFencedMasterUrl } from '@/lib/master-fence';

const DISPLAY_MAX_W = 1200; // page-image-url.ts DISPLAY_WIDTH: what the display tier resolves to

const absolute = (base: string, u: string | null): string | null => (u && u.startsWith('/') ? `${base}${u}` : u);

/** A cover/book-level thumbnail: a master goes through the proxy at card width, anything else is unchanged. */
export function safeBookThumbnail(base: string, url: string): string {
  return isFencedMasterUrl(url) ? `${base}/api/image?url=${encodeURIComponent(url)}&w=400&q=75` : url;
}

export interface CanvasImages {
  /** The painting body's URL. */
  paintedUrl: string;
  /** True when the body is a resize of the master (the display tier), not the master itself. */
  bodyIsDisplayTier: boolean;
  /** The "full resolution" rendering, or null. Never a fenced master. */
  renderingUrl: string | null;
  /** The canvas thumbnail, or null. Never a fenced master. */
  thumbUrl: string | null;
}

/**
 * `markedUrl` is the page's provenance-marked `display_photo` (already a `pages/` copy). When absent, the body falls
 * back to the master, which is swapped for the display tier if it is fenced. Masters on other hosts (partner IIIF
 * servers) are never touched.
 */
export function resolveCanvasImages(
  base: string,
  page: PageImageFields & { display_photo?: string | null },
  originalUrl: string | undefined,
): CanvasImages | null {
  // image-pick-ok: moved unchanged from the manifest route (baselined there); split pages painting the whole spread is a pre-existing IIIF bug, tracked separately
  let paintedUrl = page.display_photo || originalUrl;
  if (!paintedUrl) return null;
  let bodyIsDisplayTier = Boolean(page.display_photo);
  if (!page.display_photo && isFencedMasterUrl(paintedUrl)) {
    const display = absolute(base, getPageImageUrl(page, 'display'));
    if (display && !isFencedMasterUrl(display)) {
      paintedUrl = display;
      bodyIsDisplayTier = true;
    }
  }

  let renderingUrl: string | null = null;
  if (originalUrl && originalUrl !== paintedUrl) {
    renderingUrl = originalUrl;
    if (isFencedMasterUrl(originalUrl)) {
      const hires = absolute(base, getPageImageUrl(page, 'hires'));
      renderingUrl = hires && !isFencedMasterUrl(hires) ? hires : null;
    }
  }

  let thumbUrl: string | null = page.thumbnail_blob || page.thumbnail || null;
  if (isFencedMasterUrl(thumbUrl)) {
    const t = absolute(base, getPageImageUrl(page, 'thumb'));
    thumbUrl = t && !isFencedMasterUrl(t) ? t : null;
  }
  return { paintedUrl, bodyIsDisplayTier, renderingUrl, thumbUrl };
}

export { DISPLAY_MAX_W };
