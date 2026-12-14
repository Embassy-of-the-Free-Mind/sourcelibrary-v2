import { NextRequest, NextResponse } from 'next/server';
import { serveEnglishOriginalPage, servesTranscriptionInsteadOfTranslation, ENGLISH_ORIGINAL_BOOK_PROJECTION } from '@/lib/english-original-text';
import { getDb } from '@/lib/mongodb';
import { buildPageSearchStage, NON_CONTENT_PAGE_TYPES } from '@/lib/atlas-search';
import { expandPersonNames } from '@/lib/search/name-variants';
import { semanticPageSearchScoped, lexicalPageSearchLang } from '@/lib/semantic-search';
import { getTenantContextFromRequest } from '@/lib/tenant-context';
import { pageWordsForSnippet } from '@/lib/strip-editorial-wrappers';
import { isBookReadable } from '@/lib/book-access';
import { isAnonymousCaller } from '@/lib/metered-gate';
import { filterToFreeSample } from '@/lib/free-preview';
import { logSearchEvent } from '@/lib/search-event-log';
import { bookTextState, wordsAbsent, BOOK_TEXT_STATE_PROJECTION } from '@/lib/book-search-empty';
import { frontMatterVerdict } from '@/lib/front-matter';
import { scorePages, phraseMatch, tokenize } from '@/lib/passage-score';
import { semanticCoverage, type SemanticCoverage } from '@/lib/semantic-coverage';
import { keywordSearchMode, serveKeywordPages } from '@/lib/keyword-search';
import { loadRepeatKeepers, foldRepeatHits, mongoFindPagesByIds, REPEAT_HIT_FIELDS, type KeeperPage } from '@/lib/search/repeat-capture-hits';

/**
 * How many pages to pull before scoring. The cap must be applied AFTER ranking,
 * never during retrieval — see the note in the Atlas branch below.
 */
const CANDIDATE_POOL = 400;

interface SearchMatch {
  field: 'ocr' | 'translation';
  snippet: string;
  position: number;
}

interface SearchResult {
  pageId: string;
  pageNumber: number;
  matches: SearchMatch[];
  /**
   * How well this page answers the query, 0-1 on an ABSOLUTE scale (#3699):
   * the higher of `similarity` and `phrase_match`, or 1 for a one-word query
   * the page prints. It is not stretched against the book's best hit, so a
   * query the book cannot answer scores low everywhere. Surfaced because
   * search_concept documents its 0.70/0.55 calibration and this tool did not
   * (#3653 follow-up #4, item 1c).
   */
  score?: number;
  /** Raw cosine similarity from the semantic leg — the same scale search_concept calibrates. */
  similarity?: number;
  /** 0-1: how much of a multi-word query the page prints in order at one place (passage-score.ts). */
  phrase_match?: number;
  /** Which leg found this page. Both, when they agree — a strong signal. */
  found_by?: 'keyword' | 'semantic' | 'both';
  /** Introduction / preface / contents rather than the body — see src/lib/front-matter.ts. */
  is_front_matter?: boolean;
  reason?: 'roman-pagination' | 'structural-header' | 'structural-page-type';
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip XML/HTML tags and clean up formatting artifacts */
function cleanText(text: string): string {
  // Wrapper blocks AND the model's own <note>/<image-desc> commentary out, page
  // marks and <term> words kept, remaining tags gone (#594). This also retires the
  // old `original:\s*[^;]+;?` regex, which tried to catch one note shape after its
  // tag was already gone (and could eat page text up to the next semicolon).
  return pageWordsForSnippet(text)
    .replace(/\*\*([^*]+)\*\*/g, '$1')          // strip markdown bold
    .replace(/\*([^*]+)\*/g, '$1')              // strip markdown italic
    .replace(/\s+/g, ' ')                       // collapse whitespace
    .trim();
}

function generateSnippet(text: string, query: string, contextChars: number = 80): SearchMatch[] {
  const matches: SearchMatch[] = [];
  const cleaned = cleanText(text);
  const lowerText = cleaned.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const words = lowerQuery.split(/\s+/).filter(w => w.length > 0);

  const positions: number[] = [];
  for (const word of words) {
    let pos = 0;
    while ((pos = lowerText.indexOf(word, pos)) !== -1) {
      positions.push(pos);
      pos += 1;
    }
  }

  const uniquePositions = [...new Set(positions)].sort((a, b) => a - b);
  const snippetPositions: number[] = [];
  for (const pos of uniquePositions) {
    if (snippetPositions.some(p => Math.abs(p - pos) < contextChars * 2)) continue;
    snippetPositions.push(pos);
    if (snippetPositions.length >= 3) break;
  }

  for (const pos of snippetPositions) {
    const start = Math.max(0, pos - contextChars);
    const end = Math.min(cleaned.length, pos + contextChars + query.length);
    let snippet = cleaned.slice(start, end);
    if (start > 0) snippet = '...' + snippet;
    if (end < cleaned.length) snippet = snippet + '...';
    matches.push({ field: 'ocr', snippet, position: pos });
  }

  return matches;
}

/**
 * A hit that only a hidden repeat capture of this leaf matched (#594): the
 * reader's leaf is served, cut from its OWN text, so the snippet is always
 * on the page the hit names. Where the words are not in the kept leaf's
 * wording, its opening stands in, as a meaning-lane snippet does.
 */
function keeperMatches(keeper: { translation?: string; ocr?: string }, query: string, lead: number): SearchMatch[] {
  for (const field of ['translation', 'ocr'] as const) {
    const text = keeper[field];
    if (!text) continue;
    const hits = generateSnippet(text, query).map((m) => ({ ...m, field }));
    if (hits.length) return hits;
  }
  const field = keeper.translation ? 'translation' as const : 'ocr' as const;
  const snippet = cleanText(keeper[field] || '').slice(0, lead);
  return snippet ? [{ field, snippet, position: 0 }] : [];
}

/** A keyword lane's page document, re-pointed at the leaf the reader keeps. */
function keeperDoc(p: Record<string, unknown>, k: KeeperPage): Record<string, unknown> {
  return {
    id: k.id, book_id: k.book_id, page_number: k.page_number,
    translation: { data: k.translation }, ocr: { data: k.ocr },
    searchScore: p.searchScore, highlights: p.highlights, viaRepeat: true,
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // What the caller named the book by: its id, or the slug from a book URL.
    const { id: bookRef } = await params;
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q');
    // Which EDITION of the page text to search and quote. `en` (the default)
    // is Mongo's `translation.data` + `ocr.data` via Atlas; anything else is
    // the language-keyed `page_texts` store (#4095). The reader's own search
    // bar is already Spanish under `/es` — searching English text behind a
    // Spanish input is the mismatch this closes.
    const langParam = (searchParams.get('lang') || '').trim().toLowerCase();
    const textLang = /^[a-z]{2,3}$/.test(langParam) ? langParam : 'en';
    const isLocalized = textLang !== 'en';
    const tenantContext = getTenantContextFromRequest(request.headers);

    if (tenantContext.slug && !tenantContext.id) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    if (!query || query.trim().length === 0) {
      return NextResponse.json({ error: 'Query parameter "q" is required' }, { status: 400 });
    }

    const trimmedQuery = query.trim();
    // Strip surrounding quotes for matching — buildPageSearchStage handles phrase detection internally
    const isPhrase = /^".*"$/.test(trimmedQuery);
    const matchQuery = isPhrase ? trimmedQuery.slice(1, -1) : trimmedQuery;
    const db = await getDb();

    // Hidden (visible:false) books are not public — gate before searching their
    // text. 404 unless editor session or CRON_SECRET (pipeline / Claude Code).
    // A book is only "hidden" if its books doc exists with visible:false; if no
    // doc is found we preserve prior behavior (just search pages) rather than 404.
    const gateBook = await db.collection('books').findOne(
      { $or: [{ id: bookRef }, { slug: bookRef }] },
      { projection: { id: 1, visible: 1, hidden: 1, pages_translated: 1, ...BOOK_TEXT_STATE_PROJECTION, ...ENGLISH_ORIGINAL_BOOK_PROJECTION } }
    );
    if (gateBook && !(await isBookReadable(gateBook, request))) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }
    // Every leg below filters pages by `book_id`, which holds the book's id.
    // The gate above accepts a slug, so search by the id of the book it found:
    // with the caller's string, a slug passed the gate and then matched no
    // page on the Atlas, localized and meaning legs, and the caller read an
    // empty or partial result as "the book does not say that".
    const bookId: string = (typeof gateBook?.id === 'string' && gateBook.id) || bookRef;

    // Full page text per result, kept for the scoring pass below. Held outside
    // the two branches so a page found semantically is scored the same way as a
    // page found by keyword — otherwise the merge compares two different scales.
    const scoreText = new Map<string, string>();
    /** Keyword relevance before normalisation: Atlas searchScore, or BM25 in the fallback. */
    const rawKeywordScore = new Map<string, number>();
    /** Semantic relevance — cosine similarity, already 0-1. */
    const rawSemanticScore = new Map<string, number>();

    /** Whether the keyword page service answered the keyword leg (logged with the search). */
    let keywordLane: 'served' | 'fallback' | undefined;

    // Run keyword search and semantic search in parallel
    const [keywordResults, semanticResults] = await Promise.all([
      // --- Keyword search (Atlas Search with regex fallback) ---
      (async (): Promise<SearchResult[]> => {
        // Localized keyword leg. Atlas's `pages_search` index maps
        // `translation.data` / `ocr.data` only, so it cannot see
        // `translations.es.data`; the Spanish text is already in Supabase with
        // a Spanish-stemmed GIN index, which is a better lexical match for it
        // than lucene.standard would have been anyway. Front-matter demotion
        // still reads the ENGLISH OCR — front matter is a property of the
        // physical page, not of the language it is read in.
        if (isLocalized) {
          try {
            const hits = await lexicalPageSearchLang(matchQuery, textLang, CANDIDATE_POOL, { bookIds: [bookId] });
            if (hits.length === 0) return [];
            const meta = await db.collection('pages')
              .find({ id: { $in: hits.map(h => h.page_id) } }, { projection: { ...REPEAT_HIT_FIELDS, page_type: 1, 'ocr.data': 1 } })
              .toArray();
            const ocrById = new Map(meta.map(d => [d.id as string, (d.ocr as { data?: string } | undefined)?.data]));
            // A hidden repeat capture answers as the leaf the reader keeps, in this edition's text (#594).
            const editionField = `translations.${textLang}.data`;
            const keepers = await loadRepeatKeepers(mongoFindPagesByIds(db, { [editionField]: 1 }), meta);
            const editionText = (k: KeeperPage) => {
              const t = (k.raw.translations as Record<string, { data?: unknown }> | undefined)?.[textLang]?.data;
              return typeof t === 'string' ? t : '';
            };
            const badIds = new Set(
              meta.filter(d => (NON_CONTENT_PAGE_TYPES as readonly string[]).includes(d.page_type as string))
                .map(d => d.id as string),
            );
            const out: SearchResult[] = [];
            const folded = foldRepeatHits(hits.filter(h => !badIds.has(h.page_id)), keepers, h => h.page_id, h => String(h.page_number),
              (h, k) => ({ ...h, page_id: k.id, page_number: k.page_number, full_text: editionText(k), snippet: '', viaRepeat: k }));
            for (const h of folded) {
              const keeper = (h as { viaRepeat?: KeeperPage }).viaRepeat;
              const text = h.full_text || h.snippet;
              const matches = keeper
                ? keeperMatches({ translation: text }, matchQuery, 300)
                : generateSnippet(text, matchQuery).map(m => ({ ...m, field: 'translation' as const }));
              if (matches.length === 0) continue;
              out.push({ pageId: h.page_id, pageNumber: h.page_number, matches, ...frontMatterVerdict(keeper ? keeper.ocr : ocrById.get(h.page_id)) });
              // ts_rank_cd, normalised against this leg's own best hit below —
              // the same treatment Atlas's BM25 gets, for the same reason: the
              // two scales have no common unit.
              rawKeywordScore.set(h.page_id, h.score);
              scoreText.set(h.page_id, cleanText(text));
            }
            return out;
          } catch (e) {
            // Loud, not silent: an empty result here is indistinguishable from
            // "the book says nothing about that" unless we say which happened.
            console.warn(`[book-search] localized keyword leg failed (${textLang}):`, e instanceof Error ? e.message : String(e));
            return [];
          }
        }

        let pages: Record<string, unknown>[] = [];
        let usedAtlas = false;

        try {
          // Other spellings of a person the query names (Drebbel → Drebelius); [] otherwise (#5888).
          const nameVariants = await expandPersonNames(trimmedQuery);
          // The keyword page service (#6852, #2049), when it serves /api/search:
          // the same BM25 over the same two fields, from RAM on Hetzner. A cold
          // book-filtered Atlas $search took 0.3–5.7 s (p90 4.2 s) on 30 real
          // calls, almost all of it before the first document came back; the
          // service answers in tens of ms and the pages are then read by id.
          // Only for a LIVE book: the service holds no other, and this route
          // admits a hidden one for an editor. Not on a tenant host. On any
          // error or timeout, Atlas below, as before.
          const live = !!gateBook && gateBook.visible === true && Number(gateBook.pages_count) > 0 && gateBook.hidden !== true;
          if (live && !tenantContext.id && keywordSearchMode() === 'serve') {
            try {
              const { r, docs } = await serveKeywordPages(db, {
                query: trimmedQuery,
                // A margin for the non-content pages hydration drops, which the
                // Atlas pool filters before its $limit.
                k: CANDIDATE_POOL + 50,
                bookIds: [gateBook.id as string],
                // The Atlas leg ORs the variants into its one query; the service
                // asks them as a second list (pages printing a variant), which
                // follows the main list here as it does in /api/search.
                variants: nameVariants,
                variantK: CANDIDATE_POOL,
                rollup: null,
              }, { query: matchQuery, variants: nameVariants }, undefined, { keepRepeats: true });
              const seen = new Set(r.main.map((x) => x.page_id));
              const order = new Map([...r.main, ...r.variants.filter((x) => !seen.has(x.page_id))].map((x, i) => [x.page_id, i]));
              pages = docs
                .filter((d) => order.has(d.id as string))
                .sort((a, b) => order.get(a.id as string)! - order.get(b.id as string)!)
                .slice(0, CANDIDATE_POOL);
              usedAtlas = true; // same shape: searchScore + highlights (synthesized)
              keywordLane = 'served';
            } catch (err) {
              console.warn('[book-search] keyword service failed, using Atlas:', err instanceof Error ? err.message : String(err));
              keywordLane = 'fallback';
            }
          }
          if (!usedAtlas) pages = await db.collection('pages').aggregate([
            buildPageSearchStage(trimmedQuery, bookId, { nameVariants }),
            // Repeat captures (#5056) stay in: below, each answers as the leaf
            // the reader keeps, which may not print the words itself (#594).
            { $match: { page_type: { $nin: NON_CONTENT_PAGE_TYPES } } },
            // NO { $sort: { page_number: 1 } }, { $limit: 50 }. Atlas returns in
            // score order; re-sorting by page number threw that away and then
            // cut at 50, so on a long book the cap was spent inside the front
            // matter before the body was reached. That is the exact shape the
            // reporter measured — "results 1-48: pages 8,9,10,11...57, STRICT
            // ASCENDING PAGE ORDER" — and it is why it read as a ranking
            // problem when it was a retrieval problem.
            //
            // This was fixed in the regex fallback first and MISSED here, which
            // is the branch that actually runs. Over-fetch, score, then cut.
            { $limit: CANDIDATE_POOL },
            {
              $project: {
                id: 1,
                page_number: 1,
                book_id: 1,
                repeat_of: 1,
                'ocr.data': 1,
                'translation.data': 1,
                highlights: { $meta: 'searchHighlights' },
                searchScore: { $meta: 'searchScore' },
              },
            },
          ], { maxTimeMS: 10000 }).toArray();
          usedAtlas = true;
        } catch {
          const regex = new RegExp(escapeRegex(matchQuery), 'i');
          const regexFilter: Record<string, unknown> = {
            book_id: bookId,
            page_type: { $nin: NON_CONTENT_PAGE_TYPES },
            $or: [
              { 'ocr.data': { $regex: regex } },
              { 'translation.data': { $regex: regex } }
            ]
          };
          if (tenantContext.id) regexFilter.tenantId = tenantContext.id;
          // NO .sort({ page_number: 1 }).limit(50) here. That took the first 50
          // matching pages in PAGE ORDER, so on any long book the cap was spent
          // before the body was reached — which is why front matter appeared to
          // dominate and why it looked like a ranking problem.
          //
          // Measured on the Taylor Metaphysics (536pp): 138 pages match "whole".
          // Page 264 carries the wanted passage (whole x2, parts x4, heap x2) and
          // never appeared, because page-ordered retrieval stopped at page 56.
          // Diogenes Laertius "worked" only because its front matter is short
          // enough that page order reached the body by accident.
          //
          // Over-fetch instead, then let the scoring and the front-matter demotion
          // below decide what survives — the same over-fetch pattern searchPassages
          // and searchConcept already use for their own filters.
          pages = await db.collection('pages')
            .find(regexFilter, {
              projection: { id: 1, book_id: 1, page_number: 1, repeat_of: 1, 'ocr.data': 1, 'translation.data': 1 }
            })
            .limit(CANDIDATE_POOL)
            .toArray();
        }

        // A hidden repeat capture is never a hit of its own: it answers as the
        // leaf the reader keeps, once, at the better of the two ranks (#594).
        // Nothing is read unless one of the pages carries `repeat_of`.
        try {
          const keepers = await loadRepeatKeepers(mongoFindPagesByIds(db), pages);
          pages = foldRepeatHits(pages, keepers, (p) => p.id as string, (p) => String(p.page_number), keeperDoc);
        } catch (err) {
          // The keeper could not be read: drop the repeats rather than serve them.
          console.warn('[book-search] repeat-capture keeper lookup failed:', err instanceof Error ? err.message : String(err));
          pages = pages.filter((p) => typeof p.repeat_of !== 'string');
        }

        const results: SearchResult[] = [];
        for (const rawPage of pages) {
          // English edition, English leaf: a hit that lives only in the stored
          // English-to-English rewording is not on the page and is not served
          // as a snippet (#7100).
          const page = serveEnglishOriginalPage(rawPage, gateBook, { modernized: false });
          const matches: SearchMatch[] = [];

          // A highlight was computed before the line above and can name the stored
          // English that line withholds. The keyword service's pages carry ONE
          // highlight each, the translation's whenever the word is there
          // (synthesizeHighlights), so in an English book every hit named withheld
          // text, no snippet could be cut, and the page was dropped: "atlantis" in
          // New Atlantis listed nothing while 111 pages print it (#1117). Such a
          // highlight is set aside, as /api/search does, and the page is cut from
          // the text it serves. A hit only in the rewording still finds nothing.
          const withheld = page !== rawPage;
          const allHighlights = usedAtlas && Array.isArray(page.highlights)
            ? (page.highlights as Array<{ path: string; texts: Array<{ value: string; type: string }> }>)
            : [];
          const highlights = allHighlights.filter((hl) => !(withheld && hl.path === 'translation.data'));
          // The word a set-aside highlight found. It differs from the query when
          // the page was found by another spelling of a name (Drebbel, Drebelius),
          // and the transcription may print that spelling too.
          const setAsideWord = allHighlights.length > highlights.length
            ? allHighlights.find((hl) => hl.path === 'translation.data')?.texts.find((t) => t.type === 'hit')?.value
            : undefined;

          if (highlights.length > 0) {
            // Generate the snippet from the FULL field text, not from the Atlas
            // highlight fragments. The fragments are a window around the hit, so
            // when the hit lands inside a <meta>/<summary>/<keywords>/<vocab>
            // block the fragment carries the editorial prose WITHOUT its wrapper
            // tags — stripEditorialWrappers (which needs the tags) then can't
            // remove it, and the AI page-description gets served as a quote (the
            // "mercury on page 89" leak; PRs #2232/#2233 only fixed the full-field
            // path). generateSnippet runs cleanText over the complete field, where
            // both tags are present, so the block is stripped. If the only hit was
            // inside an editorial block it's now gone, generateSnippet finds
            // nothing, and the page correctly drops out of results.
            const ocr = page.ocr as { data?: string } | undefined;
            const translation = page.translation as { data?: string } | undefined;
            for (const hl of highlights) {
              const field: 'ocr' | 'translation' = hl.path === 'translation.data' ? 'translation' : 'ocr';
              const fullData = (field === 'translation' ? translation?.data : ocr?.data) || '';
              if (!fullData) continue;
              const hitText = hl.texts.find(t => t.type === 'hit')?.value || matchQuery;
              const snips = generateSnippet(fullData, hitText);
              matches.push(...snips.map(m => ({ ...m, field })));
            }
          } else {
            const ocr = page.ocr as { data?: string } | undefined;
            const translation = page.translation as { data?: string } | undefined;
            if (ocr?.data) {
              let ocrMatches = generateSnippet(ocr.data, matchQuery);
              if (ocrMatches.length === 0 && setAsideWord) ocrMatches = generateSnippet(ocr.data, setAsideWord);
              matches.push(...ocrMatches.map(m => ({ ...m, field: 'ocr' as const })));
            }
            if (translation?.data) {
              const translationMatches = generateSnippet(translation.data, matchQuery);
              matches.push(...translationMatches.map(m => ({ ...m, field: 'translation' as const })));
            }
          }

          if (matches.length === 0 && page.viaRepeat) {
            const ocr = page.ocr as { data?: string } | undefined;
            const translation = page.translation as { data?: string } | undefined;
            matches.push(...keeperMatches({ translation: translation?.data, ocr: ocr?.data }, matchQuery, 300));
          }

          if (matches.length > 0) {
            const ocrData = (page.ocr as { data?: string } | undefined)?.data;
            const translationData = (page.translation as { data?: string } | undefined)?.data;
            results.push({
              pageId: page.id as string,
              pageNumber: page.page_number as number,
              matches,
              ...frontMatterVerdict(ocrData),
            });
            // Score against the CLEANED text of both fields — the same text the
            // reader sees. cleanText drops the editorial <meta>/<summary> blocks,
            // so an AI page-description can't win a search for its own subject.
            // Atlas's own relevance is BM25 over the whole corpus, so its IDF is
            // better than anything computable from one book's candidate pool.
            // Keep it. Where Atlas is unavailable the fallback scorer fills in
            // below.
            if (usedAtlas) rawKeywordScore.set(page.id as string, (page.searchScore as number) ?? 0);
            scoreText.set(page.id as string, cleanText(`${ocrData || ''} ${translationData || ''}`));
          }
        }
        // Regex fallback has no relevance signal of its own — every match is
        // just "the pattern appeared". Score it locally so the fallback is not
        // arbitrary. See src/lib/passage-score.ts for why the IDF is measured
        // over the pool rather than taken from a stopword list.
        if (!usedAtlas) {
          for (const s of scorePages(matchQuery, results.map((r) => ({ item: r, text: scoreText.get(r.pageId) ?? '' })))) {
            rawKeywordScore.set(s.item.pageId, s.score);
          }
        }
        return results;
      })(),

      // --- Semantic search (conceptual matches via page embeddings) ---
      (async (): Promise<SearchResult[]> => {
        try {
          const pages = await semanticPageSearchScoped(trimmedQuery, [bookId], 10, { textLang });
          const filtered = pages.filter(p => p.snippet && p.snippet.length > 20);
          if (filtered.length === 0) return [];
          // Look up page_type to drop boilerplate (title-page, blank, illustration, etc.)
          // — these have embeddings in Supabase but aren't real book content.
          const pageIds = filtered.map(p => p.page_id);
          // Also pull the OCR so the same front-matter judgement can be made
          // here. This is the path the report was actually about — "EVERY
          // semantic search on a 400+ page book returned ~45 pages of front
          // matter" — so flagging only the keyword path would fix the quieter
          // half of the complaint.
          const pageTypeDocs = await db.collection('pages')
            .find({ id: { $in: pageIds } }, { projection: { ...REPEAT_HIT_FIELDS, page_type: 1, 'ocr.data': 1 } })
            .toArray();
          const ocrById = new Map(pageTypeDocs.map((d) => [d.id as string, (d.ocr as { data?: string } | undefined)?.data]));
          const badIds = new Set(
            pageTypeDocs
              .filter(d => (NON_CONTENT_PAGE_TYPES as readonly string[]).includes(d.page_type as string))
              .map(d => d.id as string),
          );
          // The vector rows are keyed by page id and know nothing of repeat
          // captures: Kepler's scan 332, a second capture of scan 330 that the
          // reader hides, was served as a hit of its own (#594). Each answers
          // as the leaf the reader keeps, with that leaf's own text; a repeat
          // whose keeper cannot be read is dropped, never served.
          let keepers = new Map<string, KeeperPage>();
          let keeperLookupFailed = false;
          try {
            keepers = await loadRepeatKeepers(mongoFindPagesByIds(db), pageTypeDocs);
          } catch (err) {
            keeperLookupFailed = true;
            console.warn('[book-search] repeat-capture keeper lookup failed:', err instanceof Error ? err.message : String(err));
          }
          /** Kept leaves with no translation: their snippet is the transcription. */
          const ocrKeeperIds = new Set<string>();
          const isRepeat = new Set(pageTypeDocs.filter((d) => typeof d.repeat_of === 'string').map((d) => d.id as string));
          const kept = foldRepeatHits(
            filtered.filter(p => !badIds.has(p.page_id) && !(keeperLookupFailed && isRepeat.has(p.page_id))),
            keepers, (p) => p.page_id, (p) => String(p.page_number),
            (p, k) => {
              // The vector lane's snippet length, cut from the kept leaf's own words.
              const field = k.translation ? 'translation' : 'ocr';
              const text = cleanText(k[field] || '');
              ocrById.set(k.id, k.ocr);
              if (field === 'ocr') ocrKeeperIds.add(k.id);
              return { ...p, page_id: k.id, page_number: k.page_number, snippet: text.slice(0, p.snippet.length) };
            },
          ).filter((p) => p.snippet);
          for (const p of kept) {
            scoreText.set(p.page_id, cleanText(ocrById.get(p.page_id) || p.snippet));
            rawSemanticScore.set(p.page_id, p.score ?? 0);
          }
          return kept.map(p => {
            // The lane's snippet is `page_translations.translation`; on an
            // English edition's English leaf that is the stored rewording, so
            // the snippet comes from the transcription instead (#7100).
            const ocr = ocrById.get(p.page_id);
            const fromOcr = ocrKeeperIds.has(p.page_id) || servesTranscriptionInsteadOfTranslation({ ocr: { data: ocr }, translation: { data: p.snippet } }, gateBook);
            const match: SearchMatch = fromOcr
              ? { field: 'ocr', snippet: cleanText(ocr || '').slice(0, p.snippet.length), position: 0 }
              : { field: 'translation', snippet: p.snippet, position: 0 };
            return {
              pageId: p.page_id,
              pageNumber: p.page_number,
              matches: [match],
              ...frontMatterVerdict(ocr),
            };
          });
        } catch {
          return [];
        }
      })(),
    ]);

    // ---- Merge ----
    //
    // Reported (#3653 follow-up #4, item 1): "The tool description states it
    // merges them. It does not. It concatenates keyword-block-first, and the
    // keyword block is not even score-sorted — it is page-sorted. So on any long
    // book the caller reads 48 sequential pages of Book I before reaching the
    // semantic hits."
    //
    // Correct on both counts. Each leg is now normalised against its own best
    // hit, which is the only honest way to compare an Atlas BM25 score with a
    // cosine similarity — the two have no common unit. A page found by BOTH legs
    // takes the higher of the two and is marked, because agreement between an
    // exact-term match and a semantic match is the strongest evidence available.
    const byPage = new Map<number, SearchResult>();
    for (const r of [...keywordResults, ...semanticResults]) {
      const existing = byPage.get(r.pageNumber);
      if (!existing) { byPage.set(r.pageNumber, r); continue; }
      // Same page from both legs: keep the keyword entry (it carries real
      // snippets rather than an embedding window) and record the agreement.
      existing.found_by = 'both';
      for (const m of r.matches) {
        if (!existing.matches.some((e) => e.snippet === m.snippet)) existing.matches.push(m);
      }
    }
    const results = [...byPage.values()];

    // Two numbers per page, kept apart on purpose (#3699).
    //
    // `rank` orders the list: each leg normalised against its own best hit, as
    // above. It is only ever compared within this one response, and is never
    // returned.
    //
    // `score` is what the caller reads, and it must be able to say "nothing
    // here". Normalising it within the book could not: the best of a bad lot
    // was always 1.0, so "zebra pancake velocipede submarine trombone" scored
    // 1.0 on Taylor's Metaphysics exactly as the sentence on p.264 did. So it
    // is built only from absolute measures — the raw cosine, and how much of
    // the query the page prints together.
    const rank = new Map<SearchResult, number>();
    const maxKeyword = Math.max(0, ...rawKeywordScore.values());
    const maxSemantic = Math.max(0, ...rawSemanticScore.values());
    const oneWord = tokenize(matchQuery).length < 2;
    const phrase = phraseMatch(matchQuery, results.map((r) => scoreText.get(r.pageId) ?? ''));
    results.forEach((r, i) => {
      const kw = maxKeyword > 0 ? (rawKeywordScore.get(r.pageId) ?? 0) / maxKeyword : 0;
      const sem = maxSemantic > 0 ? (rawSemanticScore.get(r.pageId) ?? 0) / maxSemantic : 0;
      rank.set(r, Math.max(kw, sem));
      if (!r.found_by) r.found_by = rawSemanticScore.has(r.pageId) && !rawKeywordScore.has(r.pageId) ? 'semantic' : 'keyword';

      const lexical = r.found_by !== 'semantic';
      if (rawSemanticScore.has(r.pageId)) r.similarity = Math.round(rawSemanticScore.get(r.pageId)! * 1000) / 1000;
      // A page found by meaning alone has no claim to print the words, and
      // search_translations omits phrase_match for it too.
      if (lexical && phrase.length) r.phrase_match = Math.round(phrase[i].match * 100) / 100;
      // A one-word query has no order to match: a keyword hit prints the word
      // (the snippet is cut around it, or the page is dropped), which is the
      // whole query.
      const printed = lexical ? (oneWord ? 1 : r.phrase_match ?? 0) : 0;
      r.score = Math.round(Math.max(printed, r.similarity ?? 0) * 1000) / 1000;
    });

    // ---- Rank ----
    //
    // Front matter last. A conceptual query was returning 50 consecutive hits
    // from a translator's introduction with the wanted passage at #52 (#3653
    // item 3). DEMOTED, never dropped — a reader asking what the translator said
    // about his own method is asking a real question, and the total stays honest.
    //
    // Within each group, by relevance. Note what this does NOT do: it does not
    // re-score the pages itself. Measured on all five of the reporter's own
    // regression cases, Atlas already ranked the wanted page #1 in every one;
    // a local BM25 rescoring pass moved Taylor's p264 from #1 to #366, because
    // Taylor's 1801 wording contains none of the query's words and Atlas was
    // relying on corpus-wide evidence the single-book pool cannot see. The bug
    // was never the scorer — it was the $sort that threw the scorer's answer
    // away. Rescoring here would be re-introducing it in a subtler form.
    const byScore = (a: SearchResult, b: SearchResult) =>
      (rank.get(b) ?? 0) - (rank.get(a) ?? 0) || a.pageNumber - b.pageNumber;
    const ranked = [
      ...results.filter((r) => !r.is_front_matter).sort(byScore),
      ...results.filter((r) => r.is_front_matter).sort(byScore),
    ];
    // Anonymous callers (no session, API key or cron) search only the free
    // sample: hits on pages past it, and seo_indexable pages aside, are dropped
    // from the WHOLE ranked pool before `offset` slices it, so paging past the
    // sample returns nothing and `total` does not count what is withheld (#1470).
    // Filtered after retrieval, not in the query: the keyword, semantic and
    // localized legs each retrieve differently. Partner rooms keep full search.
    if (!tenantContext.id && (await isAnonymousCaller(request))) {
      const seoDocs = await db.collection('pages')
        .find({ book_id: bookId, seo_indexable: true }, { projection: { page_number: 1 } })
        .toArray();
      const seoPages = new Set<number>(seoDocs.map((d) => d.page_number as number));
      const free = new Set(filterToFreeSample(ranked, gateBook?.pages_count as number | undefined, seoPages));
      for (let i = ranked.length - 1; i >= 0; i--) if (!free.has(ranked[i])) ranked.splice(i, 1);
    }
    const RESULT_CAP = 50;
    const totalMatched = ranked.length;
    // `offset` pages through the ranked set (#7624). Without it a book with 382
    // matching pages showed its first 50 and no way to reach the rest.
    const offset = Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0));
    const capped = ranked.slice(offset, offset + RESULT_CAP);
    results.length = 0;
    results.push(...capped);

    // Was the semantic leg able to run at all? Only checked when it produced
    // NOTHING — that is the one case where a caller could mistake a blind index
    // for an absent passage, and checking unconditionally would put a Supabase
    // round-trip on every search that is already working. See
    // src/lib/semantic-coverage.ts for the measurement that motivated this.
    // Coverage is measured against `page_translations`, the English store, so
    // it can only speak for an English request. Reporting it for a Spanish one
    // would answer a question nobody asked — and a "full" verdict there would
    // be actively misleading about the Spanish index.
    let coverage: SemanticCoverage | undefined;
    if (semanticResults.length === 0 && !isLocalized) {
      coverage = await semanticCoverage(
        (gateBook?.id as string) || bookId,
        (gateBook?.pages_translated as number) || 0,
      );
      if (coverage.status === 'full' || coverage.status === 'unknown') coverage = undefined;
    }

    // No page prints the words and nothing is near in meaning (#1034): judged over everything that
    // matched, not the page of results being returned. True for an empty result too.
    const absent = wordsAbsent(ranked);
    const textState = absent ? bookTextState(gateBook) : null;

    let ocrPages = 0;
    let translationPages = 0;
    for (const result of results) {
      if (result.matches.some(m => m.field === 'ocr')) ocrPages++;
      if (result.matches.some(m => m.field === 'translation')) translationPages++;
    }

    // Log search query (fire-and-forget) — see src/lib/search-event-log.ts
    logSearchEvent({
      request, db, query: trimmedQuery, resultsCount: results.length, source: 'book_search',
      tenantId: tenantContext.id || null,
      // `absent` is logged so the share of searches answered "not in this book" can be counted:
      // results_count alone cannot tell seven matches from seven drift pages (#1034).
      filters: { book_id: bookId, lang: textLang, ...(keywordLane ? { keyword_lane: keywordLane } : {}), ...(absent ? { absent: true } : {}) },
    });

    return NextResponse.json({
      query: trimmedQuery,
      // Which edition answered. Never leave this to be inferred: a caller that
      // asked for `es` and silently got English text has no way to tell.
      lang: textLang,
      // total is what MATCHED, not what is being returned — a caller that sees
      // 50 and assumes that is everything will stop looking too early.
      total: totalMatched,
      returned: results.length,
      offset,
      ocrPages,
      translationPages,
      front_matter_results: results.filter((r) => r.is_front_matter).length,
      ...(coverage ? { semantic_coverage: coverage } : {}),
      // No page prints the words, and the pages below (if any) are only the nearest by meaning,
      // under the drift line (#1034). The site shows this as an empty result; the pages stay in
      // the response for callers that read their scores (the assistant tool).
      ...(absent ? { absent: true } : {}),
      // Only when absent (#990): how much of the book has text at all, from the stored
      // `translation_state`, so the caller can say "34 of 400 pages are transcribed" instead of a
      // bare "no results". Costs nothing: the book document is already read above.
      ...(textState ? { text_state: textState } : {}),
      results
    });
  } catch (error) {
    console.error('Search error:', error);
    return NextResponse.json(
      { error: 'Search failed', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}
