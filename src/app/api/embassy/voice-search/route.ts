import { NextRequest, NextResponse } from 'next/server';
import { hybridSearch } from '@/lib/search/librarian-search';
import { getDb } from '@/lib/mongodb';
import { executeSearchImages } from '@/lib/embassy/image-search';
import { stripAnnotationsForSnippet } from '@/lib/semantic-alignment';
import { logAiUsage } from '@/lib/log-ai-usage';
import { clientCountry } from '@/lib/client-ip';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/embassy/voice-search — search endpoint for the voice Librarian.
 *
 * Runs the SAME hybrid search (RRF over keyword + semantic, optional rerank)
 * the text Librarian uses, plus a gallery-image search, and returns:
 *   - `spoken`: a short natural-language summary for the voice agent to read
 *   - `sources`: rich passage cards (with book-cover thumbnails) for the UI
 *   - `images`: gallery illustrations (with image URLs) for the UI
 *
 * Replaces the voice client's old raw /api/search calls so voice matches the
 * text Librarian's result quality and gains pictures. See CLAUDE.md (search
 * has three surfaces — this is a new voice surface routed through hybridSearch).
 */

type GalleryImage = {
  id: string;
  imageUrl: string;
  description: string;
  bookTitle: string;
  bookAuthor: string;
  bookSlug?: string;
  pageNumber?: number;
  type?: string;
};

// Pictures are an extra on this surface: the passages are the answer the agent
// speaks. The voice client aborts a tool call at 13 s, so a slow picture search
// must never hold the passages back — past this limit the route answers
// without pictures (v3#511: it used to hang for 60 s+ and return nothing).
const IMAGE_DEADLINE_MS = 6000;

// The text Librarian's gallery search (CLIP text-to-image merged with the
// indexed $text keyword arm), reshaped for the voice UI.
async function searchImages(query: string): Promise<GalleryImage[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), IMAGE_DEADLINE_MS); });
  try {
    const found = await Promise.race([executeSearchImages(query), deadline]);
    if (!found) {
      console.warn(`[voice-search] image search passed ${IMAGE_DEADLINE_MS} ms; answering without pictures`);
      return [];
    }
    return found.images.map((img) => ({
      id: img.id,
      // This UI shows the page the picture is on, as it always has.
      imageUrl: img.pageImageUrl || img.imageUrl,
      description: img.description.slice(0, 200),
      bookTitle: img.bookTitle,
      bookAuthor: img.bookAuthor,
      bookSlug: img.bookSlug,
      pageNumber: img.pageNumber,
      type: img.type,
    }));
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q')?.trim();
  if (!q) return NextResponse.json({ error: 'missing q' }, { status: 400 });
  const limit = Math.min(Number(req.nextUrl.searchParams.get('limit')) || 6, 10);
  const wantImages = req.nextUrl.searchParams.get('images') !== 'false';

  const [hits, images] = await Promise.all([
    hybridSearch(q, { tenantId: null, limit }).catch((e) => {
      console.error('[voice-search] hybridSearch failed:', e);
      return { passages: [], books: [] };
    }),
    wantImages ? searchImages(q).catch((e) => { console.error('[voice-search] images failed:', e); return []; }) : Promise.resolve([] as GalleryImage[]),
  ]);

  // Enrich passages with book-cover thumbnails (hybridSearch omits them).
  const db = await getDb();
  const bookIds = [...new Set(hits.passages.map((p) => p.book_id))];
  const coverDocs = bookIds.length
    ? await db.collection('books').find({ id: { $in: bookIds } }).project({ id: 1, thumbnail: 1, image_thumb: 1 }).toArray()
    : [];
  const coverById = new Map(coverDocs.map((b) => [b.id as string, (b.thumbnail || b.image_thumb || null) as string | null]));

  const sources = hits.passages.slice(0, limit).map((p) => ({
    bookId: p.book_id,
    title: p.bookTitle,
    author: p.bookAuthor,
    slug: p.bookSlug,
    pageNumber: p.page_number,
    snippet: stripAnnotationsForSnippet(p.text).slice(0, 240),
    thumbnail: coverById.get(p.book_id) || null,
  }));

  // A concise, speakable summary so the agent can answer without inventing detail.
  const spoken = sources.length
    ? `Found ${sources.length} passage${sources.length === 1 ? '' : 's'} across ${bookIds.length} book${bookIds.length === 1 ? '' : 's'}. ` +
      sources.slice(0, 4).map((s) => `"${s.title}" by ${s.author}${s.pageNumber ? `, page ${s.pageNumber}` : ''}`).join('; ') + '.' +
      (images.length ? ` ${images.length} illustration${images.length === 1 ? '' : 's'} also found.` : '')
    : 'No matching passages found in the library for that query.';

  // Usage volume for the voice search surface. Its AI cost is Cohere rerank
  // (inside hybridSearch) + self-hosted CLIP, not Gemini tokens, so we record
  // occurrence rather than a token-based estimate.
  logAiUsage({
    feature: 'voice_search',
    ok: true,
    country: clientCountry(req.headers) || null,
  });

  return NextResponse.json({ spoken, found: sources.length, sources, images });
}
