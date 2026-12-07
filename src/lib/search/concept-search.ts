/**
 * Page search by meaning, as the concept lanes serve it: the English vector
 * lane, the original-text lane beside it, fused, then spread across traditions
 * and works (#3514, #3895, #5729).
 *
 * PRIOR ART: `semanticPageSearchGlobal` (src/lib/semantic-search.ts) — one RPC,
 * the nearest N as they come. Its three concept callers (/api/search/semantic,
 * the /api/search semantic page lane, the Librarian's global page source) each
 * took its top rows directly, so each returned one tradition's vocabulary
 * island and none could reach an untranslated page. `rrfScores`
 * (src/lib/search/rrf.ts) is the fusion; `diversify` (diversity.ts) the
 * re-rank. This file only puts them in one order so the three callers cannot
 * drift apart.
 *
 * Order of work:
 *  1. English lane, CANDIDATES rows. `match_semantic` returns at most
 *     `hnsw.ef_search` rows whatever is asked: 100 in both branches since
 *     #5853 (2026-10-16; the no-filter branch was the session default 40).
 *     The pool stays 40 rows; the higher ef buys recall inside it.
 *  2. Original-text lane when it is switched on and deployed, started beside
 *     the English lane and given UNTRANSLATED_GRACE_MS from its own start;
 *     otherwise nothing, and `lanes.untranslated` says which (`late` = not
 *     back in time).
 *  3. Reciprocal-rank fusion. The lanes share no row (a page has a
 *     translation or it does not), so this interleaves them by rank.
 *  4. Books the reader does not serve are dropped BEFORE the caps are
 *     counted, so a hidden book cannot use up a tradition's places.
 *  5. `diversify`: per-tradition and per-work caps on each screen of ten, and
 *     at most ORIGINAL_PER_SCREEN untranslated rows.
 *  6. Rows with no English get their snippet from the page's own OCR; one
 *     with no text is dropped. That includes English-lane rows whose stored
 *     translation is empty (a page embedded from its OCR): they used to go
 *     out with a blank snippet, and the MCP tool then dropped them, which is
 *     how the four #5729 gold pages the shared index does find went unseen.
 *
 * Tenant scope is the caller's `SearchScope`, passed to both lanes; a closed
 * scope returns nothing.
 */
import { getDb } from '@/lib/mongodb';
import {
  getQueryEmbedding,
  semanticConceptSearch,
  semanticPageSearchGlobal,
  semanticPageSearchUntranslated,
  type SemanticPageResult,
  type SemanticPageSearchOptions,
  type UntranslatedLaneResult,
  type UntranslatedLaneState,
} from '@/lib/semantic-search';
import { rrfScores } from '@/lib/search/rrf';
import { diversify, traditionFamily, traditionSpread, type DiversityMode } from '@/lib/search/diversity';
import { loadBookFacets, type LoadedBookFacets } from '@/lib/search/diversity-facets';
import { pageWordsForSnippet } from '@/lib/strip-editorial-wrappers';
import { stripMarkupTags } from '@/lib/strip-markup-tags';
import { loadRepeatKeepers, foldRepeatHits, mongoFindPagesByIds, REPEAT_HIT_FIELDS, type KeeperPage } from '@/lib/search/repeat-capture-hits';

/** Rows asked of `match_semantic` (its ef_search is 100, #5853; 40 is the pool, not the ceiling). */
const CANDIDATES = 40;
const UNTRANSLATED_CANDIDATES = 20;
/**
 * How long the original-text lane may run, from its own start (the query
 * vector both lanes share is ready), before the answer goes out without it
 * (state `late`). The English answer never waits past it, and a slow English
 * answer waits for nothing. Its 7.5 GB index does not fit in shared_buffers:
 * warm it answers in ~0.1 s, cold in 1.3 s or more, and 21–28% of /api/search
 * calls waited out its 4 s abort and answered at a p50 of 4.4 s (search_queries,
 * 2026-10-13..16). A late lane's query still runs to its own abort, so it keeps
 * warming the index for the next one.
 *
 * 550 (#2049): until 2026-10-18 the grace was 500 ms counted AFTER the English
 * answer. On 60 real search_translations calls that showed the lane's rows on
 * 8 searches; the latest of them arrived 522 ms after the lane's start, and 500
 * from the start would have dropped 5 of the 40 rows. 550 from the start shows
 * all 40, the same output on all 60 searches
 * (scripts/eval/experiments/2026-10-18-untranslated-grace-2049.md).
 */
export const UNTRANSLATED_GRACE_MS = 550;
/** Untranslated rows per screen of ten: found, but not most of what a reader of English sees. */
export const ORIGINAL_PER_SCREEN = 3;
/**
 * A capped row is passed over only for a row within this cosine of it.
 * Measured 2026-10-07 (scripts/eval/experiments/2026-10-07-tradition-diversity-rerank.md):
 * at 0.02 neither known-item gold set lost a query and relevant traditions in
 * the top 10 rose 1.68 → 1.88; at 0.03 and with no margin the Librarian golden
 * set lost two. The value was chosen on the sets it is reported on.
 */
export const DIVERSITY_MARGIN = 0.02;

export interface ConceptPageRow extends SemanticPageResult {
  /** `books.tradition` of the row's book, when it has one. */
  tradition?: string[];
  /** `original` = from the untranslated lane: the snippet is the page's own language. */
  text_lane: 'translated' | 'original';
  slug?: string | null;
}

export interface ConceptSearchOptions extends SemanticPageSearchOptions {
  /** `off` returns the lanes' own order. */
  diversity: DiversityMode;
  /**
   * EXPERIMENTAL (#6173): rank by the concept-abstract lane (`page_concepts`,
   * stage 1 holds 1,216 books) instead of the page vectors. The original-text
   * lane is not read, and the language and year filters do not apply. Set only
   * by an explicit `lane=concept`; no default search passes it.
   */
  abstractLane?: boolean;
}

export interface ConceptSearchResult {
  rows: ConceptPageRow[];
  /** The mode that was applied: `off` when the facts to re-rank on could not be read. */
  diversity: DiversityMode;
  lanes: { untranslated: UntranslatedLaneState };
  /** Rows per tradition family in `rows`. */
  traditions: Record<string, number>;
}

function withinGrace(pending: Promise<UntranslatedLaneResult>, ms: number): Promise<UntranslatedLaneResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<UntranslatedLaneResult>((resolve) => {
    timer = setTimeout(() => resolve({ rows: [], state: 'late' }), ms);
  });
  return Promise.race([pending, late]).finally(() => clearTimeout(timer));
}

const key = (r: { book_id: string; page_number: number }) => `${r.book_id}-p${r.page_number}`;

/** The page's own text as a snippet: wrappers out content-and-all, then tags, then whitespace. */
export function ocrSnippet(ocr: string | null | undefined, chars = 300): string {
  return stripMarkupTags(pageWordsForSnippet(ocr || '')).replace(/\s+/g, ' ').trim().slice(0, chars);
}

async function loadOcrSnippets(rows: ConceptPageRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = rows.map((r) => r.page_id).filter(Boolean);
  if (ids.length === 0) return out;
  try {
    const db = await getDb();
    const pages = await db.collection('pages')
      .find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 }, maxTimeMS: 3000 })
      .toArray();
    for (const p of pages) {
      const snippet = ocrSnippet((p.ocr as { data?: string } | undefined)?.data);
      if (snippet) out.set(p.id as string, snippet);
    }
  } catch {
    // No text, no row: the caller drops what it cannot show.
  }
  return out;
}

export async function conceptPageSearch(
  query: string,
  limit: number,
  opts: ConceptSearchOptions,
): Promise<ConceptSearchResult> {
  const { diversity: requested, maxPerBook, abstractLane, ...laneOpts } = opts;
  if (opts.scope.kind === 'closed') {
    return { rows: [], diversity: requested, lanes: { untranslated: 'closed' }, traditions: {} };
  }
  const want = Math.max(limit, CANDIDATES);
  let english: SemanticPageResult[];
  let original: UntranslatedLaneResult;
  if (abstractLane) {
    english = await semanticConceptSearch(query, want, { scope: opts.scope });
    original = { rows: [], state: 'off' };
  } else {
    // Both lanes start together; the English answer does not wait out the
    // original-text lane's 4 s abort (#5729). The lane never throws.
    const pending = semanticPageSearchUntranslated(query, UNTRANSLATED_CANDIDATES, laneOpts);
    // The lane's start: the vector it shares with the English lane (one cached
    // request, so this costs no Gemini call of its own).
    const laneStarted = getQueryEmbedding(query).then(() => performance.now());
    english = await semanticPageSearchGlobal(query, want, laneOpts);
    const left = (await laneStarted) + UNTRANSLATED_GRACE_MS - performance.now();
    original = await withinGrace(pending, Math.max(0, left));
  }
  return fuseConceptLanes(english, original, limit, { diversity: requested, maxPerBook });
}

/**
 * Steps 3–6 above, on the two lanes' answers. Exported for the grace harness
 * (scripts/eval/search-evals-2049/untranslated-grace.ts), which replays one
 * search with and without the original-text rows.
 */
export async function fuseConceptLanes(
  english: SemanticPageResult[],
  original: UntranslatedLaneResult,
  limit: number,
  opts: { diversity: DiversityMode; maxPerBook?: number },
): Promise<ConceptSearchResult> {
  const { diversity: requested, maxPerBook } = opts;
  // An English-lane row with no stored translation is a page embedded from
  // its own text: same handling as the original-text lane's rows.
  const fromEnglish = (r: SemanticPageResult): ConceptPageRow => (r.snippet
    ? { ...r, text_lane: 'translated' }
    : { ...r, text_lane: 'original', snippet_type: 'ocr' });
  // Only rows the original-text lane ADDED count against its share of a screen.
  const laneOnly = new Set<string>();
  let fused: ConceptPageRow[];
  if (original.rows.length === 0) {
    fused = english.map(fromEnglish);
  } else {
    const byKey = new Map<string, ConceptPageRow>();
    for (const r of english) byKey.set(key(r), fromEnglish(r));
    for (const r of original.rows) {
      if (byKey.has(key(r))) continue;
      byKey.set(key(r), { ...r, text_lane: 'original' });
      laneOnly.add(key(r));
    }
    const scores = rrfScores([english.map(key), original.rows.map(key)]);
    // Equal fused score (the same rank in each lane): the nearer vector first.
    fused = [...byKey.entries()]
      .sort((a, b) => (scores.get(b[0]) ?? 0) - (scores.get(a[0]) ?? 0) || b[1].score - a[1].score)
      .map(([, r]) => r);
  }

  const lookup = await loadBookFacets(fused.map((r) => r.book_id));
  const facets: Map<string, LoadedBookFacets> = lookup.facets;
  if (lookup.ok) fused = fused.filter((r) => facets.get(r.book_id)?.live === true);
  if ((maxPerBook ?? 0) > 0) {
    const perBook = new Map<string, number>();
    fused = fused.filter((r) => {
      const n = (perBook.get(r.book_id) ?? 0) + 1;
      perBook.set(r.book_id, n);
      return n <= maxPerBook!;
    });
  }

  // Without the facts there is nothing to count by; the lanes' order stands.
  const applied: DiversityMode = lookup.ok ? requested : 'off';
  // The margin guards the DEFAULT spread, which a caller did not ask for: a
  // clearly nearer page is not traded for variety. `author` is only ever asked
  // for by name, and with the margin it did not hold: six of ten rows were one
  // book when that book's pages scored 0.0203 above the rest (#569). So the
  // author cap is absolute; the best remaining row fills a place only when no
  // other author is left among the candidates.
  const ordered = diversify(fused, {
    mode: applied,
    bookId: (r) => r.book_id,
    facets,
    score: (r) => r.score,
    margin: applied === 'author' ? undefined : DIVERSITY_MARGIN,
    extra: [{ key: (r) => (laneOnly.has(key(r)) ? 'original' : null), cap: ORIGINAL_PER_SCREEN }],
  });

  // Over-read by the rows that may turn out to have no text to show.
  const head = await keptLeaves(ordered.slice(0, limit + ORIGINAL_PER_SCREEN + 2));
  const snippets = await loadOcrSnippets(head.filter((r) => r.text_lane === 'original'));
  const rows = head
    .map((r) => {
      const f = facets.get(r.book_id);
      const row: ConceptPageRow = { ...r, slug: f?.slug ?? null };
      if (f?.tradition?.length) row.tradition = f.tradition;
      if (r.text_lane === 'original') row.snippet = snippets.get(r.page_id) ?? '';
      return row;
    })
    .filter((r) => r.text_lane === 'translated' || r.snippet !== '')
    .slice(0, limit);

  return {
    rows,
    diversity: applied,
    lanes: { untranslated: original.state },
    traditions: traditionSpread(rows, (r) => r.book_id, facets),
  };
}

/**
 * The rows with each hidden repeat capture answered as the leaf the reader
 * keeps (#594). The vector rows are keyed by page id and carry a second
 * capture of a leaf (Kepler's scan 332 of scan 330) as a page of its own,
 * which no reader turns to. One `id: {$in}` read over the screen's rows;
 * the keepers are read only when one of them is a repeat. A failed read
 * leaves the rows as the lanes gave them, as the facet lookup does.
 */
async function keptLeaves(rows: ConceptPageRow[]): Promise<ConceptPageRow[]> {
  const ids = rows.map((r) => r.page_id).filter(Boolean);
  if (ids.length === 0) return rows;
  let keepers: Map<string, KeeperPage>;
  try {
    const db = await getDb();
    const hitRows = await db.collection('pages')
      .find({ id: { $in: ids } }, { projection: { _id: 0, ...REPEAT_HIT_FIELDS }, maxTimeMS: 3000 })
      .toArray();
    keepers = await loadRepeatKeepers(mongoFindPagesByIds(db), hitRows);
  } catch {
    return rows;
  }
  return foldRepeatHits(rows, keepers, (r) => r.page_id, key, (r, k) => {
    const moved = { ...r, page_id: k.id, page_number: k.page_number };
    // The kept leaf's own English, else its transcription (filled by loadOcrSnippets).
    const english = r.text_lane === 'translated' ? ocrSnippet(k.translation) : '';
    return english
      ? { ...moved, snippet: english, snippet_type: 'translation' }
      : { ...moved, snippet: '', snippet_type: 'ocr', text_lane: 'original' };
  });
}

export { traditionFamily };
