import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import sharp from 'sharp';
import { storagePut, r2Url } from '@/lib/storage';
import { assertBookScopedKey } from '@/lib/r2-key';
import { images } from '@/lib/api-client/images';
import { getPageImageUrl } from '@/lib/utils';
import { finalizeMarkedJpeg } from '@/lib/image-marks';
import { HIRES_MAX_PX, READING_MAX_PX } from '@/lib/image-gate';
import { auth } from '@/lib/auth';

/**
 * GET /api/gallery/image/[id]/hires
 *
 * Generate (and cache) a high-resolution crop for download.
 *
 * Fetches the source page at up to 4000px from IIIF (vs 1000px for standard display),
 * crops using the stored bbox, caches the result in R2, and redirects to the cached URL.
 *
 * On subsequent requests the cached R2 URL is returned immediately.
 *
 * ID format: {pageId}-{detectionIndex} (e.g., 69099f06cf28baa1b4caeb51-0)
 */

const HIRES_WIDTH = 4000; // Max width for high-res IIIF fetch
const HIRES_MAX_DIM = HIRES_MAX_PX; // Cap before cropping: memory, and the high-res policy (#1464)
const HIRES_JPEG_QUALITY = 92;
// The answer differs by who asks (reading size vs high-res): no shared cache may keep it.
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };

function upgradeIiifUrl(url: string, width: number): string {
  if (!url.includes('full/')) return url;
  // Handle /full/1000,/ and /full/pct:50/ and /full/max/ styles
  return url.replace(/\/full\/(full|max|\d+,|pct:\d+)\//, `/full/${width},/`);
}

function hiresStorageKey(bookId: string, pageId: string, detectionIndex: number): string {
  // `-marked`: before #1464 this wrote unmarked files under `-hires.jpg`; a new key makes every
  // download regenerate through the marks instead of returning an old unmarked file.
  return `gallery/${bookId}/${pageId}-${detectionIndex}-hires-marked.jpg`;
}

/** What an anonymous reader is served: a separate file, so it never replaces (or is replaced by) the signed-in one. */
function readingStorageKey(bookId: string, pageId: string, detectionIndex: number): string {
  return `gallery/${bookId}/${pageId}-${detectionIndex}-reading-marked.jpg`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // Parse compound ID
    const match = id.match(/^(.+)[:\-](\d+)$/);
    if (!match) {
      return NextResponse.json({ error: 'Invalid image ID format' }, { status: 400 });
    }

    const [, pageId, indexStr] = match;
    const detectionIndex = parseInt(indexStr, 10);

    const db = await getDb();
    const page = await db.collection('pages').findOne(
      { id: pageId },
      { projection: {
        book_id: 1, page_number: 1,
        cropped_photo: 1, archived_photo: 1, photo_original: 1, photo: 1,
        detected_images: 1,
      } }
    );

    if (!page) {
      return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    }

    const detection = page.detected_images?.[detectionIndex];
    if (!detection) {
      return NextResponse.json({ error: 'Detection not found' }, { status: 404 });
    }

    // A detection with no bbox is the whole page. A high-res whole page is a
    // signed-in reader's (#1464 policy; red team round 2, v3 #1470): anyone
    // could otherwise take every page of a book at 4000 px, marked. Checked
    // before the cache, so a file someone else generated is not handed out
    // either. Crops of an illustration stay open, like the rest of the gallery.
    // The gallery page falls back to its standard download on a refusal.
    const session = await auth().catch(() => null);
    const signedIn = !!session?.user?.id;
    if (!detection.bbox && !signedIn) {
      return NextResponse.json(
        { error: 'Sign in (free) to download a whole page in high resolution.', sign_in: 'https://sourcelibrary.org/auth/signin' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Red team round 3, finding 4 (v3 #1470): a bbox covering nearly the whole
    // page is a whole page in all but name. Whatever the box, an anonymous
    // reader gets at most reading size (#1464); larger is for signed-in readers.
    // Same cap as gallery-crop (#1486). The anonymous file has its own key and
    // is not recorded as the detection's hires_url, which is the signed-in cache.
    const outputCap = signedIn ? null : READING_MAX_PX;

    // Check if already cached in R2
    const storageKey = signedIn
      ? hiresStorageKey(page.book_id, pageId, detectionIndex)
      : readingStorageKey(page.book_id, pageId, detectionIndex);
    if (!signedIn) assertBookScopedKey(storageKey, String(page.book_id), 'gallery hires (reading size)');
    // Signed-in: the URL recorded on the detection. Anonymous: no recorded field;
    // the deterministic key is the cache, so a HEAD on its public URL decides.
    const existingUrl = signedIn ? detection.hires_url : r2Url(storageKey);

    if (existingUrl && (existingUrl.endsWith('-hires-marked.jpg') || existingUrl.endsWith('-reading-marked.jpg'))) {
      // Verify it's still accessible (quick HEAD check)
      try {
        const head = await fetch(existingUrl, { method: 'HEAD' });
        if (head.ok) {
          return NextResponse.json({ url: existingUrl, cached: true }, { headers: PRIVATE_NO_STORE });
        }
      } catch {
        // Cache miss or stale — regenerate
      }
    }

    // For high-res: prefer the highest-resolution source available.
    // IMPORTANT: For split pages (cropped_photo exists), the detection bbox is in
    // the coordinate space of the cropped half, NOT the full spread. We must use
    // cropped_photo as the source — using photo_original (the full spread) with
    // half-page bbox coordinates produces misaligned crops.
    const isSplitPage = !!page.cropped_photo;
    let hiresSourceUrl: string | null;

    if (isSplitPage) {
      // Split page: bbox is relative to the cropped half — must stay in that space.
      // cropped_photo is stored at full-res (no resize cap) on R2.
      hiresSourceUrl = getPageImageUrl(page); // Returns cropped_photo first
    } else {
      // Non-split page: prefer IIIF at high resolution, fall back to R2 archived copy
      const iiifUrl = page.photo_original || page.photo;
      const isIiif = iiifUrl && (iiifUrl.includes('/full/') || iiifUrl.includes('/iiif/'));
      hiresSourceUrl = isIiif
        ? upgradeIiifUrl(iiifUrl, HIRES_WIDTH)
        : getPageImageUrl(page);
    }

    if (!hiresSourceUrl) {
      return NextResponse.json({ error: 'No source image available' }, { status: 404 });
    }

    // Fetch high-res source
    const rawBuffer = await images.fetchBuffer(hiresSourceUrl, { timeout: 60000 });
    const rawMeta = await sharp(rawBuffer).metadata();
    const origWidth = rawMeta.width || 1;
    const origHeight = rawMeta.height || 1;

    // Safety downscale if extremely large
    let imageBuffer = rawBuffer;
    let imgWidth = origWidth;
    let imgHeight = origHeight;

    if (origWidth > HIRES_MAX_DIM || origHeight > HIRES_MAX_DIM) {
      const resized = sharp(rawBuffer)
        .resize(HIRES_MAX_DIM, HIRES_MAX_DIM, { fit: 'inside', withoutEnlargement: true });
      imageBuffer = await resized.toBuffer();
      const resizedMeta = await sharp(imageBuffer).metadata();
      imgWidth = resizedMeta.width || 1;
      imgHeight = resizedMeta.height || 1;
    }

    // Normalize bbox (same logic as gallery-image-gen.ts)
    const bbox = detection.bbox;
    if (!bbox) {
      // No bbox means the whole page is the image — just return the high-res source
      const fullPageBuffer = await finalizeMarkedJpeg(imageBuffer, { quality: HIRES_JPEG_QUALITY, progressive: true });

      const uploaded = await storagePut(storageKey, fullPageBuffer, {
        contentType: 'image/jpeg',
        allowOverwrite: true,
      });

      const hiresUrl = uploaded.url;
      await saveHiresUrl(db, pageId, detectionIndex, hiresUrl);
      return NextResponse.json({ url: hiresUrl, cached: false }, { headers: PRIVATE_NO_STORE });
    }

    const isPixels = bbox.x > 1 || bbox.y > 1 || bbox.width > 1 || bbox.height > 1;
    let normX: number, normY: number, normW: number, normH: number;
    if (isPixels) {
      const scale = Math.max(bbox.x + bbox.width, bbox.y + bbox.height, 1000);
      normX = Math.min(bbox.x / scale, 0.95);
      normY = Math.min(bbox.y / scale, 0.95);
      normW = Math.min(bbox.width / scale, 1);
      normH = Math.min(bbox.height / scale, 1);
    } else {
      normX = bbox.x;
      normY = bbox.y;
      normW = bbox.width;
      normH = bbox.height;
    }

    // Crop with padding
    const padding = 0.02;
    const padX = padding * imgWidth;
    const padY = padding * imgHeight;

    const left = Math.max(0, Math.floor(normX * imgWidth - padX));
    const top = Math.max(0, Math.floor(normY * imgHeight - padY));
    const width = Math.min(imgWidth - left, Math.ceil(normW * imgWidth + padX * 2));
    const height = Math.min(imgHeight - top, Math.ceil(normH * imgHeight + padY * 2));

    let pipeline = sharp(imageBuffer).extract({ left, top, width, height });

    if (detection.rotation) {
      pipeline = pipeline.rotate(detection.rotation);
    }

    let cropBuffer = await pipeline.toBuffer();
    if (outputCap) {
      cropBuffer = await sharp(cropBuffer)
        .resize(outputCap, outputCap, { fit: 'inside', withoutEnlargement: true })
        .toBuffer();
    }
    const hiresBuffer = await finalizeMarkedJpeg(cropBuffer, { quality: HIRES_JPEG_QUALITY, progressive: true });

    // Upload to R2
    const uploaded = await storagePut(storageKey, hiresBuffer, {
      contentType: 'image/jpeg',
      allowOverwrite: true,
    });

    const hiresUrl = uploaded.url;

    // Cache the URL on the detection for fast future lookups (signed-in file only)
    if (signedIn) await saveHiresUrl(db, pageId, detectionIndex, hiresUrl);

    return NextResponse.json({ url: hiresUrl, cached: false }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    console.error('High-res generation error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to generate high-res image' },
      { status: 500 }
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function saveHiresUrl(db: any, pageId: string, detectionIndex: number, url: string) {
  try {
    await db.collection('pages').updateOne(
      { id: pageId },
      { $set: { [`detected_images.${detectionIndex}.hires_url`]: url } }
    );
    // Also sync to gallery_images
    const galleryImageId = `${pageId}-${detectionIndex}`;
    await db.collection('gallery_images').updateOne(
      { id: galleryImageId },
      { $set: { hires_url: url, updated_at: new Date() } }
    );
  } catch {
    // Non-fatal — the URL is returned to the client regardless
  }
}
