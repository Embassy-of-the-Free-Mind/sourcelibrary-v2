import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { getReadDb } from '@/lib/mongodb';
import { getPageImageUrl } from '@/lib/page-image-url';
import { withMasterFence } from '@/lib/master-fence';
import { isHiddenBook } from '@/lib/book-access';

// Returns ONLY the extracted illustration of a gallery image (pageId-idx),
// cropped from the full page via the detection bbox — so a plate can be used as
// a clean background without the surrounding page text. Cached as one webp.
//
// Access (red team round 1, v3 #1470): this route reads the unmarked master
// server-side, so it must never hand back a whole page. An index with no
// detected bbox is a 404, not the full page, and every crop is capped at
// reading size. Gallery crops are open on purpose (#1464); whole masters are
// not, for anyone.
export const runtime = 'nodejs';
export const revalidate = 86400;

/** Reading size: the most any anonymous route serves of a page image (#1464). */
const GALLERY_CROP_MAX_PX = 1600;

const PROJ = { book_id: 1, detected_images: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1 };

type Bbox = { x: number; y: number; width: number; height: number };

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const m = id.match(/^(.+)-(\d+)$/);
  if (!m) return new Response('bad id', { status: 400 });
  const pageId = m[1];
  const idx = parseInt(m[2], 10);
  try {
    const db = await getReadDb();
    const page = await db.collection('pages').findOne({ id: pageId }, { projection: PROJ });
    if (!page) return new Response('not found', { status: 404 });

    // No detected illustration at this index: nothing to crop. Checked before
    // the fetch so a guessed index costs no master read.
    const bbox = (page.detected_images as { bbox?: Bbox }[] | undefined)?.[idx]?.bbox;
    if (!bbox) return new Response('not found', { status: 404 });

    // A hidden book's plates are not served, to anyone: this answer is cached
    // for everyone under the bare URL, so there is no editor exception (ops #31).
    if (typeof page.book_id === 'string' && page.book_id) {
      const book = await db.collection('books').findOne({ id: page.book_id }, { projection: { _id: 0, visible: 1 }, maxTimeMS: 3000 });
      if (isHiddenBook(book)) return new Response('not found', { status: 404 });
    }

    let src = getPageImageUrl(page as unknown as Parameters<typeof getPageImageUrl>[0], 'original')
      || getPageImageUrl(page as unknown as Parameters<typeof getPageImageUrl>[0], 'display');
    // getPageImageUrl may return the Next image-proxy wrapper (/api/image?url=…),
    // a relative URL fetch() can't parse — unwrap it to the absolute source.
    if (src && src.startsWith('/')) {
      try { src = new URL(src, 'https://sourcelibrary.org').searchParams.get('url') || src; } catch { /* keep */ }
    }
    if (!src || !/^https?:\/\//.test(src)) return new Response('no absolute image', { status: 404 });
    const res = await fetch(src, withMasterFence(src)); // past the master fence, no redirect with the key (#1637, #1664)
    if (!res.ok) return new Response('fetch failed', { status: 502 });
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    const W = meta.width || 0, H = meta.height || 0;
    if (!W || !H) return new Response('unreadable image', { status: 502 });

    const left = Math.max(0, Math.min(W - 1, Math.round(bbox.x * W)));
    const top = Math.max(0, Math.min(H - 1, Math.round(bbox.y * H)));
    const width = Math.max(1, Math.min(W - left, Math.round(bbox.width * W)));
    const height = Math.max(1, Math.min(H - top, Math.round(bbox.height * H)));
    const out = await sharp(buf)
      .extract({ left, top, width, height })
      .resize({ width: GALLERY_CROP_MAX_PX, height: GALLERY_CROP_MAX_PX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    return new Response(new Uint8Array(out), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' } });
  } catch (e) {
    console.error('gallery-crop failed', id, e);
    return new Response('error', { status: 500 });
  }
}
