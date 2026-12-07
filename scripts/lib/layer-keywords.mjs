// PRIOR ART: scripts/lib/translation-text.mjs (the notes layer's storage and reads: getPageAnnotations reads one page's
// doc for one source, src/lib/reader-text-layer.ts reads a batch for the reader). Neither gives a page's index terms, and
// the four concept-index builders (enrich-worker Phase 6, batch-generate-indexes, /api/books/[id]/index and its tenant
// twin) each read `<keywords>` out of translation.data with their own extractTerms. This module is only the fallback
// those four call when that tag is absent; their extractTerms is left as it is. Looked in: scripts/lib (git grep
// "keywords", "page_annotations"), src/lib/translation-text.ts.
/**
 * Index terms for a page translated with no inline apparatus (#1434 step 1, v2#7965, v2#7499 row 4).
 *
 * A PLAIN translation (the prompt that asks for the translation only) stores no `<summary>` and no `<keywords>`: its notes
 * arrive as a `page_annotations` doc of their own (`source: notes-step/<version>`). The concept index's keyword list
 * read `<keywords>` alone, so a PLAIN page would drop out of it. Here such a page's terms are the words its notes are
 * attached to: the anchor of every `definition` (a term the translation keeps) and every `original` (a phrase whose
 * source words a note gives). Those are the page's own words (an anchor is copied from the English and resolves in it),
 * which is what a keyword list is for: a term a reader can find on that page.
 *
 * Only the CURRENT doc counts: its `data_hash` is the hash of the stored `translation.data` (the reader's rule,
 * reader-text-layer.ts). A page whose English still carries `<keywords>` is never looked up; it keeps its own list.
 */
import { contentHash } from './write-provenance.mjs';
import { ANNOTATIONS_COLLECTION } from './translation-text.mjs';

/** Sources written by the notes step (scripts/lib/notes-step.mjs): `notes-step/v1`, `notes-step/v3`, ... */
export const NOTES_STEP_SOURCE_RE = /^notes-step\//;

const HAS_KEYWORDS = /<keywords(?:\s[^>]*)?>[\s\S]*?<\/keywords>/i;
const KEYWORD_TYPES = new Set(['definition', 'original']);
/** An anchor longer than this is a phrase, not a term. */
export const LAYER_KEYWORD_MAX_CHARS = 60;

/** Pure: a notes doc's annotations → the page's index terms (definition and original anchors), unique, in page order. */
export function layerKeywords(annotations) {
  if (!Array.isArray(annotations)) return [];
  const seen = new Set();
  const out = [];
  const sorted = [...annotations].sort((a, b) => (a?.start ?? 0) - (b?.start ?? 0));
  for (const a of sorted) {
    if (!a || !KEYWORD_TYPES.has(a.type) || a.malformed) continue;
    const term = String(a.exact ?? a.anchor?.exact ?? '').replace(/\s+/g, ' ').replace(/^[\s"'“‘(,.;:]+|[\s"'”’),.;:]+$/g, '');
    if (!term || term.length > LAYER_KEYWORD_MAX_CHARS || !/\p{L}/u.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}

/** Pure: does this page need the layer's terms? Its English exists and carries no `<keywords>` of its own. */
export function wantsLayerKeywords(page) {
  const data = page?.translation?.data;
  return typeof page?.id === 'string' && typeof data === 'string' && data.length > 0 && !HAS_KEYWORDS.test(data);
}

/**
 * The layer's terms for every page that needs them, keyed by page id. One read on the page_annotations unique index
 * (page_id first), only for pages with no `<keywords>`; newest current notes-step doc per page wins. Never throws: on a
 * read failure the map is empty and each builder keeps what it had before (no keywords for those pages).
 * @param {{ collection(name: string): any }} db
 * @param {Array<{ id?: string, translation?: { data?: string } }>} pages fetched WITH `id` and `translation.data`
 * @returns {Promise<Map<string, string[]>>}
 */
export async function loadLayerKeywords(db, pages) {
  const out = new Map();
  const want = new Map();
  for (const p of pages || []) if (wantsLayerKeywords(p)) want.set(p.id, contentHash(p.translation.data));
  if (!want.size) return out;
  let docs;
  try {
    docs = await db.collection(ANNOTATIONS_COLLECTION)
      .find({ page_id: { $in: [...want.keys()] }, source: { $regex: NOTES_STEP_SOURCE_RE.source } },
        { projection: { _id: 0, page_id: 1, data_hash: 1, annotations: 1, created_at: 1 } })
      .maxTimeMS(10000)
      .toArray(); // no server sort: no index gives created_at order here, so the newest is picked below
  } catch (e) {
    console.warn(`[layer-keywords] page_annotations read failed, no layer keywords: ${e?.message || e}`);
    return out;
  }
  const newest = new Map();
  for (const d of docs) {
    if (want.get(d.page_id) !== d.data_hash) continue;
    const had = newest.get(d.page_id);
    if (!had || new Date(d.created_at ?? 0) > new Date(had.created_at ?? 0)) newest.set(d.page_id, d);
  }
  for (const [id, d] of newest) out.set(id, layerKeywords(d.annotations));
  return out;
}
