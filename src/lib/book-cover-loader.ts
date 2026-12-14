/**
 * Per-image `loader` for the Next.js `<Image>` component, optimised for
 * book-cover grids.
 *
 * A custom `loader` BYPASSES the Next.js optimiser: the browser fetches the URL
 * this returns directly from R2 (or from `/api/image`). So whatever reaches here
 * must already be browser-loadable. In particular a page-image MASTER
 * (`archived/`, `books/`, `uploads/`) answers 403 to browsers once the master
 * fence is on (#1464); `getBookThumbnailUrl()` routes those through `/api/image`
 * before they get here, and this loader passes that URL through untouched.
 *
 * R2 stores three variants per cover:
 *   - `*-thumb.jpg`  ≈ 150px   (~10 KB)
 *   - `*.jpg`        ≈ 1200px  (~200 KB)   ← "display"
 *   - `*-full.jpg`   = original
 *
 * Without a loader, every `<Image fill src={image_display}>` fetches the
 * 1200px source from R2 at every breakpoint — including mobile 50vw cards
 * that only need ~187 image pixels. That's a ~95% R2 egress overhead on
 * the mobile catalogue grid (60 covers × 200 KB instead of 10 KB).
 *
 * This loader swaps to the 150px `-thumb.jpg` source for requested
 * widths ≤ 500. Combined with Next.js's `imageSizes: [150, 400, 800]` +
 * `deviceSizes: [640, 828, 1200, 1920]`, the srcSet candidates split
 * cleanly:
 *
 *   srcSet width      Loader returns           Picked by
 *   ──────────────────────────────────────────────────────────────
 *   150 / 400         thumb URL  (10 KB R2)    mobile, low-DPR small cards
 *   640+              display URL (200 KB R2)  retina/desktop
 *
 * Quality impact: mobile 2x-DPR cards display the 400w srcSet candidate;
 * the loader returns thumb so the optimiser upscales 150 → 400 (slight
 * softness on faint engravings — acceptable for thumbnails). 3x DPR
 * mobile and 2x DPR desktop both pick 640+, getting the crisp 1200 source.
 * Only 1x DPR desktops (increasingly rare) see thumb-quality grids.
 *
 * Falls through to the original `src` for any URL we don't recognise —
 * external IIIF, Wikimedia, etc. — so it's safe to use as a default
 * loader anywhere.
 */

const SOURCELIBRARY_HOST = 'images.sourcelibrary.org';
// The `-thumb.jpg` variant is 150px wide, so serving it into a 500px slot
// upscaled it 3.3x and covers rendered visibly soft (de Bary 1864 on
// /collections/slime-moulds, 2026-08-24). Cap the swap at a slot the 150px
// image can actually fill: beyond this the original is served instead.
//
// The right long-term fix is the 1200px `display` variant, which sits between
// these two — but it does not exist for every book yet (the archive-images
// worker only began writing it on 2026-08-24), so pointing mid-width slots at
// it would 404 for everything archived before that.
const THUMB_WIDTH_THRESHOLD = 200;

// Only these R2 path families actually materialize a `-thumb.jpg` sibling
// (page scans, gallery crops, cropped covers, artworks). Other single-variant
// uploads — notably PDF-import blobs at `/books/{bookId}/pages/NNNN.jpg` and
// raw `/archived/{id}/N.jpg` — have ONLY the bare `.jpg`, so rewriting them to
// `-thumb.jpg` 404s the small-viewport srcSet candidates and renders a broken
// cover (homepage smoke-test failure, 2026-07-08). Anchor each prefix to the
// host so the PDF-blob `/books/.../pages/` path is NOT matched by `/pages/`.
const THUMB_VARIANT_PREFIXES = ['/pages/', '/gallery/', '/cropped/', '/artwork/']
  .map(p => `${SOURCELIBRARY_HOST}${p}`);

export function bookCoverResponsiveLoader({
  src,
  width,
}: {
  src: string;
  width: number;
  quality?: number;
}): string {
  // A `-card.avif` src is ALREADY the right size for every card slot in the
  // app (500px covers a phone at 3× DPR exactly, and the widest desktop card
  // at 2× within 6%), so it is returned unchanged at every requested width.
  //
  // That is the whole point of the variant: it collapses the srcSet to one
  // candidate, so the browser cannot pick the 2000px archival scan for a
  // 265px slot. Measured 2026-08-26, that mispick was costing the 60-card
  // /catalog grid 43.4 MB and 6-10s on its slowest covers; the same grid on
  // card variants is 2.8 MB.
  //
  // Only reached when `getBookCardUrl()` vouched for the variant — it must be
  // both present and not stale — so this branch never guesses a URL.
  if (src.endsWith('-card.avif')) return src;

  // Already sized by the proxy (a fenced master, #1464): nothing to swap.
  if (src.startsWith('/api/image')) return src;

  if (width > THUMB_WIDTH_THRESHOLD) return src;
  if (!src.includes(SOURCELIBRARY_HOST)) return src;

  // Already-thumb URLs are kept regardless of path.
  if (src.endsWith('-thumb.jpg')) return src;

  // Only swap to the 150px thumb for paths that actually have that variant.
  if (!THUMB_VARIANT_PREFIXES.some(p => src.includes(p))) return src;

  if (src.endsWith('-full.jpg')) return src.replace(/-full\.jpg$/, '-thumb.jpg');
  if (src.endsWith('.jpg')) return src.replace(/\.jpg$/, '-thumb.jpg');

  return src;
}

/** Width of the `-card.avif` variant. */
export const CARD_VARIANT_WIDTH = 500;

/**
 * Loader for a FRAMED cover whose src is the 500px card variant (#6010). The
 * crop draws the scan 1/frame.w times larger, so for wide requests the card
 * would be upscaled and soft; above its width this serves the full display scan
 * of the same page instead (the next size up). At or below it, the card.
 */
export function framedCardLoader(displayUrl: string) {
  return ({ src, width, quality }: { src: string; width: number; quality?: number }): string =>
    width <= CARD_VARIANT_WIDTH ? src : bookCoverResponsiveLoader({ src: displayUrl, width, quality });
}
