/**
 * Gallery-image search shared by the text Librarian (the `search_images` tool
 * in ./librarian.ts) and the voice Librarian (/api/embassy/voice-search).
 *
 * It lives in its own module so both surfaces run ONE implementation. The voice
 * route used to carry a copy that kept the old unindexed regex fallback after
 * this one moved to the $text index, and hung for 60 s+ on any query CLIP had
 * no gallery match for (v3#511).
 */
import { getDb } from '@/lib/mongodb';
import { ObjectId, type Document, type WithId } from 'mongodb';
import { GLOBAL_SCOPE, matchClip } from '@/lib/tenant-search-scope';
import { CLIP_URL, clipHeaders } from '@/lib/clip';
import { toGalleryCardUrl } from '@/lib/utils';

// Terms that appear in virtually every gallery row (every entry IS an
// illustration). In a $text query their posting lists cover the whole
// collection, exploding the scoring set without adding signal.
const IMAGE_QUERY_NOISE = new Set([
  'illustration', 'illustrations', 'image', 'images', 'picture', 'pictures',
  'depiction', 'depictions', 'drawing', 'drawings', 'print', 'prints',
  'plate', 'plates', 'figure', 'figures', 'engraving', 'engravings',
  'woodcut', 'woodcuts', 'diagram', 'diagrams', 'historical', 'antique',
  'showing', 'depicting', 'of', 'the', 'a', 'an', 'and', 'with', 'in',
]);

export async function executeSearchImages(query: string, bookId?: string): Promise<{
  images: Array<{ id: string; imageUrl: string; pageImageUrl?: string; description: string; bookId?: string; bookTitle: string; bookAuthor: string; bookSlug?: string; pageNumber: number; type?: string }>;
  clipUnavailable: boolean;
}> {
  // Use CLIP visual search via the gallery API for text-to-image matching
  const db = await getDb();

  // Try CLIP text-to-image search first. Distinguish "CLIP searched and found
  // nothing" (reachable, fall back to keyword search) from "CLIP is down"
  // (unreachable — we must NOT let the model imply no illustrations exist).
  const clipIds = new Map<string, number>();
  let clipUnavailable = false;
  try {
    const resp = await fetch(`${CLIP_URL}/embed-text`, {
      method: 'POST',
      headers: clipHeaders(),
      body: JSON.stringify({ text: query }),
      signal: AbortSignal.timeout(5000),
    });
    if (resp.ok) {
      const { embedding } = await resp.json();
      if (embedding) {
        // GLOBAL_SCOPE: the Librarian is main-site only (tenantVisibilityFilter
        // above); a per-tenant Librarian would pass that tenant's scope here.
        const { rows: data } = await matchClip(embedding, { scope: GLOBAL_SCOPE, threshold: 0.20, count: 8 });
        if (data.length > 0) {
          for (const match of data) {
            if (match.source_type === 'gallery_image' && match.id) {
              clipIds.set(match.id, match.similarity);
            }
          }
        }
      } else {
        clipUnavailable = true; // responded without an embedding
      }
    } else {
      clipUnavailable = true; // non-2xx from the CLIP service
    }
  } catch {
    clipUnavailable = true; // network error / timeout — CLIP is down
  }
  if (clipUnavailable) {
    console.warn(`[Librarian] CLIP visual search unavailable (${CLIP_URL}); falling back to keyword image search`);
  }

  // Hybrid retrieval: run the keyword search ALONGSIDE CLIP and merge.
  // CLIP used to be winner-takes-all — a single plant-shaped folio scraping
  // past the 0.20 threshold suppressed gallery plates whose curated
  // descriptions literally name the subject (asking for cannabis surfaced
  // Voynich look-alikes while the Fuchs "Cannabis sativa" woodcut sat unshown
  // in the gallery). An exact keyword hit on the curated description is
  // stronger evidence than borderline visual similarity, so the merged order
  // is: corroborated by both → keyword-only → CLIP-only.
  const projection = { id: 1, page_id: 1, detection_index: 1, image_url: 1, thumbnail_url: 1, description: 1, museum_description: 1, book_id: 1, book_title: 1, book_author: 1, book_slug: 1, page_number: 1, type: 1 };

  // The keyword arm uses the weighted $text index (gallery_images_text_idx:
  // description ×5, museum_description ×3, subjects/figures/symbols ×2), NOT a
  // regex. The previous multi-token lookahead regex was an unindexed full scan
  // over 200K docs that ran 30s+ — as the old CLIP-empty fallback it was a
  // latent landmine (the June "timeout_warning" pattern on image-heavy
  // queries), and running it on every call froze the whole agent turn.
  //
  // Two guards keep $text fast: strip gallery-noise terms whose posting lists
  // span nearly every row (every doc IS an illustration/woodcut/print, so
  // those words only inflate the scoring set — "…botanical illustration"
  // pushed the query past 8s), and cap at 4 terms. maxTimeMS degrades the arm
  // to CLIP-only instead of hanging the turn.
  const textFilter: Record<string, unknown> = { gallery_quality: { $gte: 0.7 } };
  if (bookId) textFilter.book_id = bookId;
  const searchTerms = query.split(/\s+/)
    .filter(w => !IMAGE_QUERY_NOISE.has(w.toLowerCase()))
    .slice(0, 4)
    .join(' ');
  const textPromise = searchTerms
    ? db.collection('gallery_images')
        .find(
          { ...textFilter, $text: { $search: searchTerms } },
          { projection: { ...projection, score: { $meta: 'textScore' } } },
        )
        .sort({ score: { $meta: 'textScore' } })
        .limit(6)
        .maxTimeMS(8000)
        .toArray()
        .catch((err: unknown) => {
          console.warn('[Librarian] gallery text search failed:', err instanceof Error ? err.message : err);
          return [] as WithId<Document>[];
        })
    : Promise.resolve([] as WithId<Document>[]);

  // CLIP IDs may be ObjectId hex strings or other formats — filter to valid
  // ones. Book-scoped searches constrain the CLIP hits too (the old code let
  // CLIP return images from any book even when the model asked about one).
  const validClipIds = [...clipIds.keys()].filter(id => /^[a-f0-9]{24}$/.test(id));
  const clipPromise = validClipIds.length > 0
    ? db.collection('gallery_images')
        .find({ _id: { $in: validClipIds.map(id => new ObjectId(id)) }, ...(bookId ? { book_id: bookId } : {}) })
        .project(projection)
        .toArray()
    : Promise.resolve([] as Awaited<typeof textPromise>);

  const [textMatches, clipMatches] = await Promise.all([textPromise, clipPromise]);
  const clipHitIds = new Set(clipMatches.map(m => m._id.toString()));
  const seen = new Set<string>();
  const images: Document[] = [];
  for (const list of [textMatches.filter(m => clipHitIds.has(m._id.toString())), textMatches, clipMatches]) {
    for (const img of list) {
      const key = img._id.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      images.push(img);
    }
  }

  // The gallery row's book_slug is often empty or stale; the caption needs the
  // book's live slug so the model can link the picture to its OWN book (#5904:
  // handed only a title, it linked another edition in 21 of 33 captions).
  const shown = images.slice(0, 6);
  const liveSlugs = new Map<string, string>();
  const ids = [...new Set(shown.map(img => img.book_id).filter((x): x is string => typeof x === 'string'))];
  if (ids.length > 0) {
    const rows = await db.collection('books').find({ id: { $in: ids } }).project({ id: 1, slug: 1 }).maxTimeMS(3000).toArray().catch(() => [] as Document[]);
    for (const r of rows) if (r.slug) liveSlugs.set(r.id, r.slug);
  }

  return {
    images: shown.map(img => ({
      // Viewer id is the compound `<pageId>-<detectionIndex>` (gallery_images.id),
      // NOT the Mongo ObjectId — /gallery/image/<objectIdHex> can't be parsed
      // by the viewer route and soft-404s.
      id: img.id || `${img.page_id}-${img.detection_index}`,
      // The figure's own gallery crop, not the page master: `image_url` is the
      // ~2000 px archived scan (850 KB), shown in an answer at 400 px (v3#250).
      // The 300 px `-thumb.jpg` exists for every crop; the answer renderer
      // upgrades it to the 600 px `-card.jpg` where that exists
      // (MarkdownImage in librarian/_components/MessageBody.tsx). Rows with no gallery crop
      // keep the page image.
      imageUrl: toGalleryCardUrl(img.thumbnail_url) ? img.thumbnail_url : img.image_url,
      // The whole page scan, for a surface that shows the page rather than the crop (voice).
      pageImageUrl: img.image_url || undefined,
      description: (img.museum_description || img.description || '').slice(0, 300),
      bookId: img.book_id,
      bookTitle: img.book_title || 'Unknown',
      bookAuthor: img.book_author || 'Unknown',
      bookSlug: liveSlugs.get(img.book_id) || img.book_slug || undefined,
      pageNumber: img.page_number,
      type: img.type,
    })),
    clipUnavailable,
  };
}
