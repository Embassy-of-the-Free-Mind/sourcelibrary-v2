import { Db } from 'mongodb';
import { GLOBAL_SCOPE, matchGalleryText } from './tenant-search-scope';
import { getQueryEmbedding } from './semantic-search';
import { getNextApiKey } from './gemini-client';
import { logGeminiCall, outputTokensFrom } from './gemini-logger';
import { withMasterFence } from '@/lib/master-fence';

// Two-stage identification (issue #3193): cheap retrieval channels propose
// candidates (CLIP crop-index + gallery-description text match), then a single
// multimodal Gemini call compares the visitor's photo against the candidate
// thumbnails and either confirms one match or honestly declines. Benchmarked
// 2026-07-18: rerank over the union of both channels resolved 23-24/24
// simulated wall photos vs 14-17/24 for any single retrieval path.

export interface IdentifyCandidate {
  /** clip_embeddings id ('gallery-<pageId>-<idx>', 'artwork-<bookId>', 'cover-<bookId>') or raw gallery id */
  id: string;
  source: 'clip' | 'text';
  sourceType: 'gallery_image' | 'artwork' | 'book_cover';
  bookId: string;
  galleryId?: string; // '<pageId>-<detectionIndex>' when sourceType is gallery_image
  thumbnailUrl: string;
  similarity: number;
  title?: string;
  author?: string;
}

export interface ConfirmedMatch {
  book_id: string;
  book_slug?: string;
  book_title?: string;
  book_author?: string;
  gallery_image_id?: string;
  page_id?: string;
  page_number?: number;
  description?: string;
  /** The matched crop / gallery extract — what the visitor's photo was compared against. */
  image_url: string;
  /**
   * The whole scan page the match sits on, display size, from the canonical
   * resolver (`getPageImageUrl`) — never a caller-supplied host. Absent when
   * no page was hydrated or the page has no browser-safe image.
   */
  page_image_url?: string;
  /**
   * Page-first: `/book/<slug>/page/<page_id>` when the page was hydrated,
   * `/book/<slug>/page-number/<n>` when only the number is known, and the book
   * root only when neither is — the client labels that last case as "page not
   * located" rather than pretending the button lands on the page.
   */
  read_url: string;
  gallery_url?: string;
  source_type: string;
  /**
   * A confirmed ARTWORK record with a verified `source_book` (#4037): the book
   * the print comes from. `read_url` already points there (page when known).
   */
  source_book?: { book_id: string; book_slug?: string; book_title?: string; book_author?: string; page_id?: string; page_number?: number };
}

interface GalleryTextMatch {
  id: string;
  page_id: string;
  book_id: string;
  detection_index: number;
  similarity: number;
}

/**
 * Text-retrieval channel: embed a visual description of the photo and match it
 * against the museum descriptions in gallery_text_embeddings.
 */
export async function getGalleryCandidatesByText(queryText: string, limit = 10): Promise<IdentifyCandidate[]> {
  if (!queryText.trim()) return [];
  const embedding = await getQueryEmbedding(queryText);
  if (!embedding) return [];

  // GLOBAL_SCOPE: only /api/identify calls this, and the proxy refuses that
  // route on partner hosts (tenant-global-paths.ts).
  const { rows: data, error } = await matchGalleryText(embedding, {
    scope: GLOBAL_SCOPE, threshold: 0.2, count: limit, timeoutMs: 8000,
  });
  if (error) return [];

  return (data as GalleryTextMatch[]).map(m => ({
    id: `gallery-${m.id}`,
    source: 'text' as const,
    sourceType: 'gallery_image' as const,
    bookId: m.book_id,
    galleryId: m.id,
    thumbnailUrl: '', // filled from gallery_images by hydrateCandidates
    similarity: m.similarity,
  }));
}

/**
 * Fill thumbnails + provenance from gallery_images for gallery candidates and
 * drop candidates whose book is not publicly visible.
 */
export async function hydrateCandidates(db: Db, candidates: IdentifyCandidate[]): Promise<Map<string, {
  thumbnail_url?: string; book_id?: string; page_id?: string; page_number?: number; description?: string;
  book_title?: string; book_author?: string; book_visible?: boolean;
}>> {
  const galleryIds = [...new Set(candidates.filter(c => c.galleryId).map(c => c.galleryId as string))];
  const docs = galleryIds.length
    ? await db.collection('gallery_images')
      .find(
        { id: { $in: galleryIds } },
        { projection: { id: 1, book_id: 1, thumbnail_url: 1, extracted_url: 1, image_url: 1, page_id: 1, page_number: 1, description: 1, book_title: 1, book_author: 1, book_visible: 1 }, maxTimeMS: 5000 },
      )
      .toArray()
      .catch(() => [])
    : [];
  const map = new Map<string, { thumbnail_url?: string; book_id?: string; page_id?: string; page_number?: number; description?: string; book_title?: string; book_author?: string; book_visible?: boolean }>();
  for (const d of docs) {
    map.set(d.id as string, {
      thumbnail_url: (d.thumbnail_url || d.extracted_url || d.image_url) as string | undefined,
      // The gallery row's book is the authority; the CLIP index copied
      // book_id at embed time and 3,711 rows have drifted since (#5195).
      book_id: d.book_id as string | undefined,
      page_id: d.page_id as string | undefined,
      page_number: d.page_number as number | undefined,
      description: d.description as string | undefined,
      book_title: d.book_title as string | undefined,
      book_author: d.book_author as string | undefined,
      book_visible: d.book_visible as boolean | undefined,
    });
  }
  return map;
}

/**
 * Visual verification: one Gemini call comparing the visitor photo against
 * candidate thumbnails. Returns the confirmed candidate, or null when no
 * candidate is the same work (the model is instructed to decline rather than
 * guess — critical for museum use, where a confident wrong answer is worse
 * than none).
 */
/** Labels the rerank prompt uses for each candidate's origin (see the prompt's preference rule). */
const CANDIDATE_KIND: Record<IdentifyCandidate['sourceType'], string> = {
  gallery_image: 'book page',
  artwork: 'print record',
  book_cover: 'book cover',
};

export async function rerankByVisualComparison(
  photoBase64: string,
  photoMime: string,
  candidates: IdentifyCandidate[],
): Promise<{ picked: IdentifyCandidate | null; sure: boolean; error?: string; thumbsFetched?: number } | null> {
  if (candidates.length === 0) return { picked: null, sure: false, error: 'no_candidates' };

  // Fetch candidate thumbnails in parallel; skip any that fail.
  const thumbs = await Promise.all(candidates.map(async c => {
    if (!c.thumbnailUrl) return null;
    try {
      const res = await fetch(c.thumbnailUrl, withMasterFence(c.thumbnailUrl, { signal: AbortSignal.timeout(6000) })); // (#1664)
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 3 * 1024 * 1024) return null; // keep the rerank request small
      return { candidate: c, base64: buf.toString('base64'), mime: res.headers.get('content-type') || 'image/jpeg' };
    } catch {
      return null;
    }
  }));
  const kept = thumbs.filter((t): t is NonNullable<typeof t> => t !== null);
  if (kept.length === 0) return { picked: null, sure: false, error: 'no_thumbnails_fetched' };

  const parts: Array<{ text: string } | { inline_data: { mime_type: string; data: string } }> = [
    {
      text: `The FIRST image is a visitor's photograph of an artwork, print, or book illustration (possibly on a wall, framed, at an angle, or a page in a physical book). The following ${kept.length} numbered images are candidate matches from a library catalog. Identify which candidate shows THE SAME work — the same plate, engraving, painting, or illustration — allowing for photo distortion, framing, cropping, and differences between print states or copies. A candidate that merely depicts a similar subject is NOT the same work. Each candidate is labelled: "book page" is an illustration extracted from a scanned book in the library, "print record" is a standalone image of a print or painting, "book cover" is a cover. When MORE THAN ONE candidate shows the same work, choose the "book page" — the visitor wants the book the picture comes from, and a print record is often a reproduction of that very page. Return JSON only: {"best": <candidate number 1-${kept.length}, or null if no candidate is the same work>, "sure": true|false}`,
    },
    { inline_data: { mime_type: photoMime, data: photoBase64 } },
  ];
  kept.forEach((t, i) => {
    parts.push({ text: `Candidate ${i + 1} (${CANDIDATE_KIND[t.candidate.sourceType] || 'image'}):` }, { inline_data: { mime_type: t.mime, data: t.base64 } });
  });

  // Raw REST rather than the SDK, so the metering that rides on
  // `getGeminiClient()` cannot apply — this call site logs its own row (#4599).
  // It is also visitor-triggered, so its volume tracks traffic, not the
  // pipeline, and it is invisible to the daily dial by construction.
  const MODEL = 'gemini-3-flash-preview';
  const startedAt = Date.now();
  const meter = (usage: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | undefined,
                 status: 'success' | 'failed', errorMessage?: string) =>
    logGeminiCall({
      type: 'other',
      mode: 'realtime',
      model: MODEL,
      input_tokens: usage?.promptTokenCount || 0,
      output_tokens: outputTokensFrom(usage),
      status,
      error_message: errorMessage,
      duration_ms: Date.now() - startedAt,
      endpoint: 'identify-rerank',
    });

  try {
    const apiKey = getNextApiKey();
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // gemini-3-flash-preview thinks by default and bills it at the output rate
        // (#4581, #4599) — this call is a raw REST fetch, so the SDK chokepoint's
        // zero-budget default (src/lib/gemini-client.ts) does not reach it.
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1, thinkingConfig: { thinkingBudget: 0 } } }),
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      // A non-200 still consumed the prompt in most cases, and always consumed
      // our time — record it rather than letting a failure lane go dark.
      await meter(undefined, 'failed', `gemini_${resp.status}`);
      return { picked: null, sure: false, thumbsFetched: kept.length, error: `gemini_${resp.status}:${body.slice(0, 120)}` };
    }
    const data = await resp.json();
    await meter(data.usageMetadata, 'success');
    const text = (data.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || '').join('');
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    const parsed = JSON.parse((jsonMatch?.[1] || text).trim());
    const idx = typeof parsed.best === 'number' ? parsed.best - 1 : -1;
    const picked = idx >= 0 && idx < kept.length ? kept[idx].candidate : null;
    return { picked, sure: !!parsed.sure, thumbsFetched: kept.length };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[identify] rerank failed:', msg);
    await meter(undefined, 'failed', msg.slice(0, 200));
    return { picked: null, sure: false, thumbsFetched: kept.length, error: `rerank_call:${msg.slice(0, 120)}` };
  }
}
