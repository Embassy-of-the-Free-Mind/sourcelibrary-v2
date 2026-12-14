import type { NextRequest } from 'next/server';
import { fenceSafeImageUrl, absoluteSiteUrl } from '@/lib/fenced-image-url';
import { pageEnvelope, parseOffset } from '@/lib/mcp-pagination';
import { wordsAbsent } from '@/lib/book-search-empty';
import { withApiAuth, type ApiIdentity } from '@/lib/api-auth';
import { countToolResults, logMcpToolCall, logMcpInitialize, mintMcpSessionId, readMcpSessionId } from '@/lib/mcp-usage';
import { getClientIp, peekRateLimit } from '@/lib/rate-limit';
import { editionsForBook } from '@/lib/page-translations';
import { getShortUrl } from '@/lib/shortlinks';
import { BOOK_CORPUS_STATS, IMAGE_CORPUS_STATS } from '@/lib/public-stats';
import { pickLimit, reservePageBudget, textDoorReserves, type PageReservation } from '@/lib/api-budget';
import { PAGE_BUDGET_TOOLS, bookRefOfTool, pagesServedByTool, pagesWantedByTool } from '@/lib/mcp-page-budget';
import { getPagesServedLast24h, logApiUsage } from '@/lib/api-usage';
import { pageContinuity, continuityHint } from '@/lib/page-continuity';
import { EMBEDDED_EXTRACT_TIP, EXTRACT_SPAN_WARNING } from '@/lib/announced-extract';
import { classifyApiError } from '@/lib/mcp-errors';
import { absoluteImageUrl, leafImageCandidates } from '@/lib/mcp-leaf-image';
import { MAX_FEEDBACK_MESSAGE, MIN_FEEDBACK_MESSAGE } from '@/lib/feedback-limits';
import { getRatingOptions } from '@/lib/review-queue';
import { SITE_TERMS_VERSION } from '@/lib/api-terms-version';
import { stripProvenanceMarks } from '@/lib/provenance';
import { languageApparatusFields, type LanguageApparatusSource } from '@/lib/edition-language';
import { resolveTitle, titleProvenanceNote } from '@/lib/title-provenance';
import { authorSlug } from '@/lib/slugify';
import { conceptsInQuery } from '@/lib/concept-aliases';
import { applyAuthorConstraints, hasAuthorConstraints, parseAuthorConstraints } from '@/lib/search/author-constraints';
import { loadBookFacets } from '@/lib/search/diversity-facets';
import { loadHitLocators, locatorKey } from '@/lib/search/page-locators';
import { checkChapters, CHECKS_RUN } from '@/lib/chapter-checks';
import type { Chapter } from '@/lib/types';
import { getReadDb } from '@/lib/mongodb';
import { findBookByIdOrSlug, isBookIdShaped, resolveBookRef } from '@/lib/book-lookup';
import { publicFirstTranslationStatus, PUBLIC_FT_PROJECTION } from '@/lib/first-translation/public-status';
import { GALLERY_VIEWER_HTML, GALLERY_VIEWER_RESOURCE_URI, MCP_APP_MIME_TYPE } from '@/lib/mcp-gallery-app';
import { MCP_HEADERS, inProcessEnabled, mcpApiGet, mcpApiGetText, type McpCaller } from '@/lib/mcp-inprocess';
import { mcpAccountSigninEnabled } from '@/lib/oauth/mcp-account-token';
import { SAMPLE_TOOL_NOTE, applySampleToJson, applySampleToPlain } from '@/lib/mcp-book-sample';
// The v2 SDK (#8443): it serves protocol 2026-07-28 (server/discover, the
// per-request envelope) next to the 2025-era initialize handshake.
import {
  Server,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
  type Tool,
} from '@modelcontextprotocol/server';

/**
 * The MCP server version, in ONE place.
 *
 * It used to be three string literals — the `initialize` handshake, the
 * `GET /api/mcp` banner, and `server.json` — and they drifted apart every time
 * someone bumped one of them: on 2026-08-07 they read 4.7.0, 4.5.0 and 4.6.0
 * simultaneously. Two of those bumps were made by people specifically tidying
 * the version, which is the tell that the problem is the duplication, not the
 * carelessness.
 *
 * `scripts/audit/mcp-directory-contract.mjs` compares the live handshake
 * against `server.json`, so a drift here is a real tripwire and not cosmetic —
 * but it can only compare two values, and there were three.
 *
 * `server.json` is consumed by the MCP registry publisher and cannot import
 * TypeScript, so it stays a literal. That is now the ONLY other copy, and the
 * audit's job is exactly to hold it against this one. Bump both together.
 */
const SERVER_VERSION = '4.16.0';

// ── API helpers (same as mcp-server/src/api.ts, self-calling) ──────
//
// The search tools no longer self-call: they run the search routes in this
// function through mcpApiGet (src/lib/mcp-inprocess.ts, #6853), carrying the
// caller's identity (#4307), and so do the text tools' quote and /text routes.
// The rest still go over HTTP.

const API_BASE = 'https://sourcelibrary.org/api';

async function apiGet(path: string, params?: URLSearchParams) {
  const url = params ? `${API_BASE}${path}?${params}` : `${API_BASE}${path}`;
  const res = await fetch(url, { headers: MCP_HEADERS });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text().catch(() => res.statusText)}`);
  return res.json();
}

async function apiPost(path: string, body: unknown) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { ...MCP_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text().catch(() => res.statusText)}`);
  return res.json();
}

// ── Tool implementations (mirrors mcp-server/src/api.ts) ───────────

/** The envelope minus `total`, for tools whose count is already published as `total_matches`. */
function pageFields(env: ReturnType<typeof pageEnvelope>) {
  const { total: _total, ...rest } = env;
  return rest;
}

/**
 * How an agent should hedge the first-translation flag. No error rates here on
 * purpose: the measured figures live in one place and move; the methodology page
 * is that place.
 */
const FIRST_TRANSLATION_NOTE =
  'The first-translation badge is a researched claim that no earlier English translation was found, not a proof: absence cannot be proven, and the catalogues searched miss some prior translations. It can be wrong, especially for multi-work volumes (see contains_works) and for books whose claim is only "candidate". State it as "Source Library flags this as a possible first English translation" and link the book page. Method and measured reliability: https://sourcelibrary.org/articles/first-translation-methodology';

async function searchLibrary(args: Record<string, unknown>, caller?: McpCaller) {
  const limit = Math.min(Number(args.limit) || 10, 100);
  const offset = parseOffset(args.offset);
  const params = new URLSearchParams({ q: String(args.query), limit: String(limit), offset: String(offset) });
  if (args.language) params.set('language', String(args.language));
  if (args.year_from) params.set('year_from', String(args.year_from));
  if (args.year_to) params.set('year_to', String(args.year_to));
  if (args.has_doi) params.set('has_doi', 'true');
  if (args.has_translation) params.set('has_translation', 'true');
  if (args.first_translation) params.set('first_translation', 'true');
  if (args.sort) params.set('sort', String(args.sort));

  const result = await mcpApiGet('/search', params, caller) as Record<string, unknown>;
  const results = (result.results as Array<Record<string, unknown>>)?.map((r) => ({
    id: r.book_id || r.id,
    type: r.type,
    title: r.display_title || r.title,
    author: r.author,
    language: r.language,
    published: r.published,
    has_doi: r.has_doi,
    // The stored flag the site's first-translation filter matches on (see FIRST_TRANSLATION_NOTE).
    ...(typeof r.is_first_translation === 'boolean' ? { is_first_translation: r.is_first_translation } : {}),
    ...(r.page_number ? { page_number: r.page_number } : {}),
    ...(r.snippet ? { snippet: stripProvenanceMarks(r.snippet as string), snippet_type: r.snippet_type } : {}),
    url: r.page_number
      ? `https://sourcelibrary.org/book/${r.slug || r.book_id || r.id}?page=${r.page_number}`
      : `https://sourcelibrary.org/book/${r.slug || r.book_id || r.id}`,
    iiif_manifest: `https://sourcelibrary.org/api/iiif/${r.book_id || r.id}/manifest`,
  })) || [];
  return {
    query: result.query,
    total_matches: result.total,
    ...pageFields(pageEnvelope({ total: result.total as number, returned: results.length, offset, limit })),
    results,
    ...(result.nearby ? { nearby: result.nearby } : {}),
  };
}

/**
 * The curated vocabulary for the concept a query names (#4251, `src/lib/concept-aliases.ts`).
 *
 * Search matches the words it is sent, and each tradition's texts sit under that tradition's
 * own word: "daemon" does not reach the Vendidad, which says daēva. Nothing here is searched
 * on the caller's behalf — `related` terms are other concepts, and folding them into the query
 * would return Avestan law as if it used the Greek word. The caller is told the words and
 * told, in so many words, that they were not searched (agent-tool-results.md: state the
 * absence). Empty object when the query names no curated concept.
 */
function conceptVocabularyBlock(query: unknown): Record<string, unknown> {
  const found = conceptsInQuery(String(query ?? ''));
  if (!found.length) return {};
  return {
    concept_vocabulary: found.map((v) => ({
      concept: v.concept,
      matched_on: v.matched,
      ...(v.same_word.length ? { same_word: v.same_word } : {}),
      ...(v.other_renderings.length ? { other_renderings: v.other_renderings } : {}),
      ...(v.related.length ? { related_terms: v.related } : {}),
    })),
    concept_vocabulary_note: 'These terms were NOT searched: the results below match only the query you sent. They are the library\'s curated vocabulary for the concept your query names. same_word = the same word in other spellings and scripts; other_renderings = how other translators put it; related_terms = adjacent concepts and other traditions\' counterparts, which are NOT synonyms (do not report a passage found under one as using another). Each tradition\'s texts are indexed under its own term, so to cross traditions call search_translations again with the terms you need, one per call. A term listed here is not a promise that passages exist for it.',
  };
}

async function searchPassages(args: Record<string, unknown>, caller?: McpCaller) {
  const userLimit = Math.min(Number(args.limit) || 20, 50);
  const offset = parseOffset(args.offset);
  // BUG 1 fix: the backend can return page-rows with empty/whitespace snippets,
  // which the empty-snippet .filter(...) below strips AFTER fetching. Requesting
  // exactly userLimit rows could leave the page empty while total_matches stays
  // high. Over-fetch from the same offset to absorb the filter, then slice down
  // to userLimit. The backend clamps limit to 500 (src/app/api/search/route.ts),
  // so 150 is well within range.
  // Author/work constraints (#3895) drop rows after the fetch, so read deeper.
  const constraints = parseAuthorConstraints(args);
  const constrained = hasAuthorConstraints(constraints);
  const fetchLimit = constrained ? 250 : Math.min(userLimit * 3, 150);
  const params = new URLSearchParams({ q: String(args.query), pages_only: 'true', limit: String(fetchLimit), offset: String(offset) });
  if (args.language) params.set('language', String(args.language));
  if (Array.isArray(args.languages) && args.languages.length > 0) params.set('languages', args.languages.join(','));
  if (Array.isArray(args.exclude_languages) && args.exclude_languages.length > 0) params.set('exclude_languages', args.exclude_languages.join(','));
  if (args.year_from) params.set('year_from', String(args.year_from));
  if (args.year_to) params.set('year_to', String(args.year_to));
  if (args.book_id) params.set('book_id', String(args.book_id));
  const passageDiversity = diversityArg(args);
  if (passageDiversity) params.set('diversity', passageDiversity);
  const textLang = langArg(args);
  if (textLang !== 'en') params.set('lang', textLang);

  const result = await mcpApiGet('/search', params, caller) as Record<string, unknown>;
  const allPassages = ((result.results as Array<Record<string, unknown>>)?.map((r) => {
    const snippetType = r.snippet_type as string | undefined;
    // The snippet's language: the leaf's own for an OCR hit, otherwise the
    // edition that was searched. Hard-coding "English" here was correct while
    // one translation existed per page; it is not any more (#4095).
    const snippetLanguage = snippetType === 'ocr' ? r.language : (textLang === 'en' ? 'English' : textLang);
    return {
      book_id: r.book_id,
      title: r.display_title || r.title,
      author: r.author,
      // This is the EDITION's language — what is printed on the leaf the
      // snippet came from. It was called `original_language` and described as
      // "the book's source language", which is false for every translated
      // edition in the corpus (#3942); the search index carries no work
      // language, so the honest fix here is to stop claiming one. Call
      // get_book for the work language.
      language: r.language,
      snippet_language: snippetLanguage,
      published: r.published,
      page: r.page_number,
      snippet: stripProvenanceMarks(r.snippet as string),
      // snippet_type:
      //   'translation' / 'ocr' = verbatim extract from source text (safe to quote)
      //   'summary'             = AI-generated description (do NOT quote as the author's words)
      snippet_type: snippetType,
      // How much of the query the page prints in order at one place, 0-1, and
      // which lane found it. Absolute, so a caller can tell a real hit from
      // 27 pages that each print the words somewhere (#3700).
      ...(r.phrase_match !== undefined ? { phrase_match: r.phrase_match } : {}),
      ...(r.found_by ? { found_by: r.found_by } : {}),
      url: `https://sourcelibrary.org/book/${r.slug || r.book_id}?page=${r.page_number || 1}`,
      short_url: r.book_id && r.page_number ? getShortUrl(String(r.book_id), Number(r.page_number)) : undefined,
    };
  }).filter(p => !!(p.snippet as string | undefined)?.trim()) || []);
  const constrainedPassages = await constrainPassages(allPassages, constraints, constrained, userLimit, fetchLimit);
  const { constraintBlock } = constrainedPassages;
  const { rows: passages, locatorBlock } = await withLocators(constrainedPassages.passages);
  return {
    query: result.query,
    total_matches: result.total,
    // next_offset = offset + returned can repeat a row the empty-snippet or author
    // filter skipped; it never skips one, which is the failure that matters (#7624).
    ...pageFields(pageEnvelope({ total: result.total as number, returned: passages.length, offset, limit: userLimit })),
    ...constraintBlock,
    lang: textLang,
    ...(textLang !== 'en' ? {
      lang_note: `Searched the "${textLang}" edition. Only books that HAVE an edition in that language can appear — this is a narrower corpus than the default English search, not a smaller result set for the same books.`,
    } : {}),
    // BUG 2: surface the backend's lane-timeout signal so callers know the count
    // may be incomplete when a search lane degraded. Only present when true.
    ...(result.partial ? { partial: true } : {}),
    ...conceptVocabularyBlock(args.query),
    ...locatorBlock,
    passages,
    tip: LOCATOR_TIP + 'language is the language of THIS EDITION\'s pages — which may itself be a translation, so it is NOT evidence of the work\'s original language; call get_book for work_language and text_role before citing a passage as an author\'s own wording (an absent work_language there means not recorded, and text_role "unclassified" means nobody has checked; neither says the edition is in the work\'s own language). snippet_language is the language of the snippet text (English for translations/summaries, the edition language for ocr). Only quote snippets where snippet_type is "translation" or "ocr". phrase_match is how much of your query the page prints in order at one place (1 = all of it, 0 = only scattered words); a snippet is a window, so call get_quote before quoting. Always cite using short_url when presenting passages to users.',
  };
}

async function searchConcept(args: Record<string, unknown>, caller?: McpCaller) {
  const userLimit = Math.min(Number(args.limit) || 15, 50);
  // BUG 1 fix (same pattern as searchPassages): the empty-snippet .filter(...)
  // below can empty the page when the backend's first rows carry blank snippets.
  // Over-fetch, filter, then slice to userLimit. Semantic endpoint accepts the
  // same 50 max as the tool, so clamp fetchLimit to 50.
  const constraints = parseAuthorConstraints(args);
  const constrained = hasAuthorConstraints(constraints);
  const fetchLimit = constrained ? 50 : Math.min(userLimit * 3, 50);
  const params = new URLSearchParams({ q: String(args.query), level: 'page', limit: String(fetchLimit) });
  if (args.language) params.set('language', String(args.language));
  if (Array.isArray(args.languages) && args.languages.length > 0) params.set('languages', args.languages.join(','));
  if (Array.isArray(args.exclude_languages) && args.exclude_languages.length > 0) params.set('exclude_languages', args.exclude_languages.join(','));
  if (args.year_from) params.set('year_min', String(args.year_from));
  if (args.year_to) params.set('year_max', String(args.year_to));
  if (args.max_per_book) params.set('max_per_book', String(args.max_per_book));
  const conceptDiversity = diversityArg(args);
  if (conceptDiversity) params.set('diversity', conceptDiversity);
  const conceptLang = langArg(args);
  if (conceptLang !== 'en') params.set('lang', conceptLang);
  // EXPERIMENTAL (#6173): `lane: "concept"` reads the concept-abstract lane
  // (1,216 books in stage 1) instead of the page vectors, so a Librarian or
  // agent run can be judged against it. Deliberately NOT in the tool's input
  // schema: a model reading the schema would reach for it on ordinary queries.
  const conceptLane = args.lane === 'concept' && conceptLang === 'en';
  if (conceptLane) params.set('lane', 'concept');

  const result = await mcpApiGet('/search/semantic', params, caller) as Record<string, unknown>;
  const allPassages = ((result.results as Array<Record<string, unknown>>)?.map((r) => ({
    book_id: r.book_id,
    title: r.book_title,
    author: r.book_author,
    // Edition language, not the work's — see the note in searchPassages (#3942).
    language: r.book_language,
    // An 'ocr' snippet is the page's own untranslated text (the original-text
    // lane, #5729), so it is in the edition's language, not the one searched.
    snippet_language: r.snippet_type === 'ocr' ? r.book_language : (conceptLang === 'en' ? 'English' : conceptLang),
    // books.tradition: one or two of the library's 31 tradition labels (#4773).
    // Absent when the book has none; never inferred here.
    ...(Array.isArray(r.tradition) && r.tradition.length ? { tradition: r.tradition } : {}),
    published: r.book_year,
    page: r.page_number,
    snippet: stripProvenanceMarks(r.snippet as string),
    // 'translation' = verbatim source text (safe to quote).
    // 'summary'     = AI-written page-continuity preamble we couldn't cleanly strip —
    //                 useful as topical evidence but DO NOT quote as the author's words.
    // 'ocr'         = the page's own text, untranslated; quote it in the original only.
    snippet_type: r.snippet_type || 'translation',
    similarity: r.score,
    url: `https://sourcelibrary.org/book/${r.slug || r.book_id}?page=${r.page_number || 1}`,
    short_url: r.book_id && r.page_number ? getShortUrl(String(r.book_id), Number(r.page_number)) : undefined,
  })).filter(p => !!(p.snippet as string | undefined)?.trim()) || []);
  const constrainedPassages = await constrainPassages(allPassages, constraints, constrained, userLimit, fetchLimit);
  const { constraintBlock } = constrainedPassages;
  const { rows: passages, locatorBlock } = await withLocators(constrainedPassages.passages);
  return {
    query: result.query,
    ...constraintBlock,
    // No total_matches: the semantic endpoint ranks nearest neighbours and has no
    // corpus count, and a total equal to the page size reads as one (#7624).
    returned: passages.length,
    truncated: null,
    count_note: 'This is a ranked list of the nearest passages, not a count: it cannot say how many passages or books in the library discuss this. For a count use search_translations (total_matches) or list_books (total).',
    lang: (result.lang as string) ?? conceptLang,
    ...(result.lang_note ? { lang_note: result.lang_note } : {}),
    // How the passages were spread, said out loud so a caller does not read a
    // spread list as "the ten nearest": `tradition` holds each ten to at most 2
    // passages per tradition family and per work, `author` to one per author.
    ...(result.diversity ? { diversity: result.diversity } : {}),
    ...(result.diversity && result.diversity !== 'off' ? {
      diversity_note: result.diversity === 'author'
        ? 'Each ten holds one passage per author and per work for as long as the 40 nearest passages hold another author; after that the places go to the nearest passages left, so an author can repeat lower down. Passages are re-ordered, not dropped: pass diversity "off" for the plain nearest-first order, or max_per_author: 1 to drop the repeats. This is a ranked sample, not a census of what the library holds on the topic.'
        : 'Passages are re-ordered for spread, not dropped: pass diversity "off" for the plain nearest-first order. This is a ranked sample, not a census of what the library holds on the topic.',
    } : {}),
    ...(conceptLane ? { lane: 'concept', lane_note: 'Experimental concept lane (#6173): ranked by an abstract of each page\'s ideas, 1,216 books only. Snippets are the page text.' } : {}),
    ...conceptVocabularyBlock(args.query),
    ...locatorBlock,
    passages,
    tip: LOCATOR_TIP + 'language is the language of THIS EDITION\'s pages, which may itself be a translation — call get_book for work_language and text_role before citing a passage as an author\'s own wording (an absent work_language there means not recorded, and text_role "unclassified" means nobody has checked; neither says the edition is in the work\'s own language). Each passage states its snippet_language: English translation text, except passages with snippet_type:"ocr", which are pages with no translation yet and carry their own original-language text (quote those in the original only; an English rendering would be yours, not the library\'s). Similarity measures topic, not stance: 0.70+ means the passage is about your query, not that it agrees with it (a claim and its contradiction score within about 0.03), so read it before quoting it as support; 0.55–0.70 is weak (off-topic queries reach 0.65); below 0.55 is mostly conceptual drift. Snippets tagged snippet_type:"summary" are AI continuity notes — paraphrase only, never quote. Always cite using short_url when presenting passages to users.',
  };
}

/**
 * The `lang` argument, normalised (#4095).
 *
 * An ISO code names which EDITION of the text to read — Spanish covers 103
 * books of 22,000, so every tool that takes it also has to say which edition it
 * actually served. `en` and anything malformed collapse to English, the default
 * store, rather than erroring: a bad language code should not fail a search.
 */
/**
 * Apply `author` / `exclude_authors` / `max_per_author` / `max_per_work`
 * (#3895) to a fetched passage list, then slice to the caller's limit. The
 * response says what was dropped, so a short list reads as "filtered", not as
 * "the library holds no more".
 */
async function constrainPassages<P extends { book_id: unknown; author: unknown }>(
  all: P[],
  constraints: ReturnType<typeof parseAuthorConstraints>,
  constrained: boolean,
  userLimit: number,
  fetchLimit: number,
): Promise<{ passages: P[]; constraintBlock: Record<string, unknown> }> {
  if (!constrained) return { passages: all.slice(0, userLimit), constraintBlock: {} };
  // author_id and work_id live on the book, not the search row. A failed lookup
  // falls back to the author string and the book itself, and says so.
  const needFacets = !!(constraints.max_per_author || constraints.max_per_work);
  const lookup = needFacets ? await loadBookFacets(all.map((p) => String(p.book_id ?? ''))) : null;
  const { rows, report } = applyAuthorConstraints(all, constraints, {
    bookId: (p) => String(p.book_id ?? ''),
    author: (p) => (typeof p.author === 'string' ? p.author : null),
    facets: lookup?.facets,
  });
  return {
    passages: rows.slice(0, userLimit),
    constraintBlock: {
      author_constraints: {
        ...constraints,
        candidates_read: all.length,
        ...report,
        ...(lookup && !lookup.ok ? { facets_unavailable: true } : {}),
      },
      author_constraints_note: `Filtered from the ${all.length} best-matching passages (of up to ${fetchLimit} read), not from the whole library: a short list means the constraints dropped the rest of that window. Authors match by name prefix (every word of your term starts a word of the book's author field); max_per_author counts by the library's author record where it has one, else the name; max_per_work counts by work_id, so several printings of one work count once. Rows with no author are never capped by max_per_author.${report.unusable_terms.length ? ' Some author terms had no letters to match on and were ignored.' : ''}`,
    },
  };
}

/**
 * Tells a caller which of a hit's two page numbers to cite (#569). Both agents in
 * the 2026-11-20 runs cited scan numbers as page numbers, or spent one get_quote
 * per hit to learn the printed one.
 */
const LOCATOR_TIP =
  'PAGE NUMBERS: `page` is the SCAN index (the number get_quote takes). `locator`, when present, is the page reference to cite ' +
  '(a hit without one could not be matched to its page record: get_quote has its reference), ' +
  'and is the same string get_quote returns: the number printed on the leaf with the scan in brackets where that number is recorded ' +
  '(e.g. "p. 203 [scan 330]"; the hit then also carries `printed_page`), else the scan alone ("p. 330"). ' +
  'Never write "p. <scan>" for a hit that has a printed_page: a reader holding the book would turn to the wrong page. ';

/**
 * Put `locator` (and `printed_page` where one is recorded) on each hit, right
 * after `page`. One bounded Mongo read for the whole answer (page-locators.ts).
 * When it fails the hits go out without a locator and the answer says so:
 * an absent field the caller was told to expect is an invitation to cite the scan.
 */
async function withLocators<P extends { page: unknown }>(
  rows: P[],
  bookIdOf: (row: P) => string = (row) => String((row as { book_id?: unknown }).book_id ?? ''),
): Promise<{ rows: P[]; locatorBlock: Record<string, unknown> }> {
  if (rows.length === 0) return { rows, locatorBlock: {} };
  const lookup = await loadHitLocators(rows.map((r) => ({ bookId: bookIdOf(r), page: Number(r.page) })));
  if (!lookup.ok) {
    return {
      rows,
      locatorBlock: {
        locators_unavailable: true,
        locators_note: 'Printed page numbers could not be read for this answer, so the hits carry no `locator`. `page` is the scan index, not a page to cite: call get_quote for the page reference.',
      },
    };
  }
  const out = rows.map((r) => {
    const found = lookup.locators.get(locatorKey(bookIdOf(r), Number(r.page)));
    if (!found) return r;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r as Record<string, unknown>)) {
      next[k] = v;
      if (k === 'page') Object.assign(next, found);
    }
    return next as P;
  });
  return { rows: out, locatorBlock: {} };
}

/** The `diversity` argument: one of the three modes, or undefined to take the endpoint's default. */
function diversityArg(args: Record<string, unknown>): 'tradition' | 'author' | 'off' | undefined {
  const raw = String(args.diversity || '').trim().toLowerCase();
  return raw === 'tradition' || raw === 'author' || raw === 'off' ? raw : undefined;
}

function langArg(args: Record<string, unknown>): string {
  const raw = String(args.lang || '').trim().toLowerCase();
  return /^[a-z]{2,3}$/.test(raw) ? raw : 'en';
}

async function searchWithinBook(args: Record<string, unknown>, caller?: McpCaller) {
  const lang = langArg(args);
  const offset = parseOffset(args.offset);
  const params = new URLSearchParams({ q: String(args.query) });
  if (lang !== 'en') params.set('lang', lang);
  if (offset) params.set('offset', String(offset));
  const result = await mcpApiGet(`/books/${args.book_id}/search`, params, caller) as Record<string, unknown>;
  // The route resolves a slug to the book's id (`filters.book_id`). Page rows are
  // keyed by the id, and only an id makes a /q/ shortlink: with the caller's slug
  // every short_url here fell back to a long /book/<slug>#page-N link.
  const resolvedBookId = String((result.filters as { book_id?: unknown } | undefined)?.book_id ?? args.book_id);
  const mapped = (result.results as Array<Record<string, unknown>>)?.map((r) => {
    const matches = r.matches as Array<Record<string, unknown>>;
    const best = matches?.find((m) => m.field === 'translation') || matches?.[0];
    const bookId = resolvedBookId;
    const pageNum = Number(r.pageNumber);
    return {
      page: pageNum, snippet: stripProvenanceMarks(best?.snippet as string), source: best?.field, match_count: matches?.length || 0,
      // Relevance and which leg found it. A page found by BOTH keyword and
      // meaning is the strongest signal the tool can give.
      ...(r.score !== undefined ? { score: r.score } : {}),
      ...(r.similarity !== undefined ? { similarity: r.similarity } : {}),
      ...(r.phrase_match !== undefined ? { phrase_match: r.phrase_match } : {}),
      ...(r.found_by ? { found_by: r.found_by } : {}),
      // Not body text: introduction, preface, contents, index, blank leaves,
      // binding photography. Surfaced, not
      // just used for ordering, so a caller can SEE why something ranks low —
      // and so a reader who genuinely wants the translator's own words knows
      // which results those are.
      ...(r.is_front_matter ? { is_front_matter: true, front_matter_reason: r.reason } : {}),
      url: `https://sourcelibrary.org/book/${bookId}?page=${pageNum}`,
      short_url: bookId && pageNum ? getShortUrl(bookId, pageNum) : undefined,
    };
  });
  const located = mapped ? await withLocators(mapped, () => resolvedBookId) : null;
  const results = located?.rows;
  const frontCount = Number(result.front_matter_results) || 0;
  // Present only when the semantic leg could not see this book. Passed straight
  // through so the caveat reaches the agent that has to decide whether a blank
  // means "not here" — which, on an unembedded book, it does not.
  const coverage = result.semantic_coverage as { status?: string; caveat?: string } | undefined;
  // "Nothing here" is the answer a quote-checker most needs and the one a
  // within-book normalised score could never give (#3699). Say it outright when
  // no page prints the words and nothing is near in meaning either.
  const topScore = Math.max(0, ...(results ?? []).map((r) => Number(r.score) || 0));
  // The same rule the site's three search screens now follow (#1034): wordsAbsent() in
  // src/lib/book-search-empty.ts, so the tool and the site cannot disagree about "not here".
  const absent = wordsAbsent(results ?? []);
  return {
    book_id: args.book_id, query: result.query,
    // The book search route returns 50 ranked pages a call (#7624).
    ...pageEnvelope({ total: result.total as number, returned: Number(result.returned) || 0, offset, limit: 50 }),
    // Which edition of the book's text was searched, and which the snippets are
    // in. Always present so a caller never has to infer it.
    lang: result.lang ?? 'en',
    ...(frontCount ? { front_matter_results: frontCount } : {}),
    ...(coverage ? { semantic_coverage: coverage } : {}),
    ...(located?.locatorBlock ?? {}),
    results,
    tip: `${LOCATOR_TIP}${absent ? `No page of this book prints these exact words, and the nearest by meaning scores ${topScore.toFixed(2)} (below 0.55 is drift). Matching here is by spelling, so this does not show the book lacks a name or term: it may be printed in another spelling or Latin case (Zalmoxis, Zamolxis, Zalmoxen). Try those forms before saying the book does not contain it. ` : ''}score is absolute, not relative to the other results: similarity 0.70+ means on topic (not that the page agrees: a passage denying your query scores the same), 0.55–0.70 weak, below 0.55 mostly drift; phrase_match 1 means the page prints your whole query in order, under about 0.2 only scattered words. Use get_book_text with from/to page numbers to read the full text around these matches. Always cite using short_url when presenting passages to users.${frontCount ? ` ${frontCount} of these are front matter (introduction, preface, contents) and are ordered last — they are the translator's or publisher's words, not the author's.` : ''}${coverage?.caveat ? ` SEMANTIC COVERAGE: ${coverage.caveat}` : ''}`,
  };
}

async function listBooks(args: Record<string, unknown>) {
  const params = new URLSearchParams();
  if (args.search) params.set('search', String(args.search));
  if (args.language) params.set('language', String(args.language));
  // `category: "first-translation"` is what an agent tries first; the site has no such
  // category, it has a filter. Map it rather than return an empty list.
  const categoryArg = String(args.category ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  const wantsFirst = args.first_translation === true || categoryArg === 'first-translation' || categoryArg === 'first-translations';
  if (args.category && !(categoryArg === 'first-translation' || categoryArg === 'first-translations')) params.set('category', String(args.category));
  if (wantsFirst) params.set('first_translation', 'true');
  // Canonical author slug — every row of every listing carries author_id, so a
  // follow-up "all books by this person" call needs no separate lookup.
  if (args.author_id) params.set('author_id', String(args.author_id));
  if (args.edition_key) params.set('edition_key', String(args.edition_key));
  // Every witness of ONE work. list_editions already answers "give me the
  // siblings of this book", but only as a whole set — without this filter an
  // agent holding a work_id cannot combine it with language, year or sort, so
  // it falls back to a title search. That is exactly how the Sancai Tuhui reads
  // as 18 books instead of 108: most witnesses are titled "Collected
  // Illustrations of the Three Realms" and contain no "Sancai" string (#4576).
  if (args.work_id) params.set('work_id', String(args.work_id));
  if (typeof args.year_from === 'number' && Number.isFinite(args.year_from)) params.set('year_from', String(Math.trunc(args.year_from)));
  if (typeof args.year_to === 'number' && Number.isFinite(args.year_to)) params.set('year_to', String(Math.trunc(args.year_to)));
  // `has_edition` filters by a language the book can be READ in; `language`
  // filters by the language printed on its leaves. A Latin book with a Spanish
  // edition matches both.
  const hasEdition = String(args.has_edition || '').trim().toLowerCase();
  if (/^[a-z]{2,3}$/.test(hasEdition) && hasEdition !== 'en') params.set('has_edition', hasEdition);
  if (args.sort) params.set('sort', String(args.sort));
  const limit = Math.min(Number(args.limit) || 100, 200);
  // `offset` is the declared name (#7624); `skip` is what the route takes and stays accepted.
  const offset = parseOffset(args.offset ?? args.skip);
  params.set('limit', String(limit));
  if (offset) params.set('skip', String(offset));

  const result = await apiGet('/books/library', params) as Record<string, unknown>;
  const books = (result.books as Array<Record<string, unknown>>)?.map((b) => ({
    id: b.id, title: b.display_title || b.title, author: b.author, language: b.language,
    published: b.published, year: b.year ?? null,
    pages_count: b.pages_count, pages_translated: b.pages_translated,
    translation_percent: b.translation_percent,
    // The stored flag the site's first-translation filter matches on (see FIRST_TRANSLATION_NOTE).
    is_first_translation: !!b.is_first_translation,
    // Identity ids so a follow-up call needs no per-book lookup: work_id feeds
    // list_editions, edition_key feeds edition_key= (other scans of THIS
    // printing). The key is only emitted at full quality — a lower-quality key
    // would merge printings across centuries (edition-identity.md).
    ...(b.work_id ? { work_id: b.work_id } : {}),
    ...(b.edition_key && b.edition_key_quality === 'full' ? { edition_key: b.edition_key } : {}),
    // Canonical author slug + resolvable URL (agent-tool-results.md: an
    // omitted URL is one the model invents — hand over the real one, always
    // unprefixed). authorSlug() is the sanctioned fallback for unlinked rows.
    ...(b.author_id || b.author ? {
      author_id: b.author_id || authorSlug(String(b.author)),
      author_url: `https://sourcelibrary.org/author/${b.author_id || authorSlug(String(b.author))}`,
    } : {}),
    ...(params.get('has_edition') ? {
      [`pages_translated_${params.get('has_edition')}`]: b[`pages_translated_${params.get('has_edition')}`],
      // The reader URL for that edition, which only exists because the filter
      // guarantees the book has pages in it.
      url_localized: `https://sourcelibrary.org/${params.get('has_edition')}/book/${b.slug || b.id}`,
    } : {}),
    url: `https://sourcelibrary.org/book/${b.slug || b.id}`,
  }));
  return {
    ...pageEnvelope({ total: result.total as number, returned: books?.length || 0, offset, limit, totalIsLowerBound: !!result.total_is_lower_bound }),
    showing: books?.length || 0,
    // The route's count timed out (#6854): `total` is only what was seen so far.
    ...(result.total_is_lower_bound ? {
      total_is_lower_bound: true,
      total_note: 'The match count timed out, so `total` is a lower bound, not the number of matching books. Page with offset to see more, or narrow the search.',
    } : {}),
    ...(params.get('has_edition') ? { has_edition: params.get('has_edition') } : {}),
    ...(wantsFirst ? { first_translation_filter: true, first_translation_note: FIRST_TRANSLATION_NOTE } : {}),
    // Canonicalized author echo when filtering by author_id (null-safe: the
    // route omits it unless the filter was applied).
    ...(result.author !== undefined ? { author: result.author } : {}),
    books,
  };
}

async function getBook(args: Record<string, unknown>) {
  const result = await apiGet(`/books/${args.book_id}`, new URLSearchParams({ pages: 'nav' })) as Record<string, unknown>;
  // Cover art, preferring the canonical R2 fields (see src/lib/cover-fields.ts).
  // cover_thumb_url is the small variant used for the inline image block; the
  // full display URL rides alongside for callers that want to link it.
  // A master key (archived/, books/, uploads/) is refused to browsers and clients (#1464): hand out the
  // /api/image proxy URL for it, absolute because an MCP client has no site origin.
  const absCover = (u?: string, w: 400 | 1200 = 400) => {
    if (!u) return u;
    return absoluteSiteUrl(fenceSafeImageUrl(u, w));
  };
  const coverThumb = absCover((result.image_thumb || result.thumbnail_blob || result.image_display || result.thumbnail) as string | undefined, 400);
  const coverFull = absCover((result.image_display || result.thumbnail || result.image_thumb || result.thumbnail_blob) as string | undefined, 1200);
  // #4288: an artwork id resolves here too (/book/<id> 308s to /artwork/<slug>),
  // and on ~12.2K such records `display_title` is an AI caption of the image
  // rather than a title anyone published. Say so in prose next to the title.
  const resolvedTitle = resolveTitle(result as Parameters<typeof resolveTitle>[0]);
  const titleNote = titleProvenanceNote(result as Parameters<typeof resolveTitle>[0]);
  // #3697: stored `confidence` is the extraction model's self-report (high on
  // 96% of entries, including the wrong ones). Re-check every list on the way
  // out so a gap or a sink chapter is visible on books extracted before the
  // write-side checks existed.
  const storedChapters = Array.isArray(result.chapters) ? result.chapters as Chapter[] : null;
  const chapterReport = storedChapters?.length ? checkChapters(storedChapters) : null;
  // What the book page shows about a first English translation: the badge, its
  // note and the priors listed (src/lib/first-translation/public-status.ts).
  // Hidden books present a catalog card only, so they get no status. A failed
  // read is reported as unavailable, never as "no badge".
  let firstTranslation: Record<string, unknown> | undefined;
  if (result.visible !== false) {
    try {
      const db = await getReadDb();
      const found = await findBookByIdOrSlug(db, String(args.book_id), PUBLIC_FT_PROJECTION);
      if (found) {
        firstTranslation = { ...(await publicFirstTranslationStatus(db, found.book)), note_on_reliability: FIRST_TRANSLATION_NOTE };
      }
    } catch {
      firstTranslation = { unavailable: true, reason: 'The first-translation record could not be read just now. This is NOT a statement that the book has no badge; retry.' };
    }
  }
  return {
    id: result.id, title: resolvedTitle.display, author: result.author,
    ...(resolvedTitle.isDescriptive
      ? { title_is_descriptive: true, source_record_title: resolvedTitle.citation }
      : {}),
    ...(titleNote ? { title_note: titleNote } : {}),
    ...(coverThumb ? { cover_thumb_url: coverThumb } : {}),
    ...(coverFull ? { cover_image_url: coverFull } : {}),
    language: result.language, published: result.published, year: result.year,
    // Edition language vs work language (#3942). `language` above is what is
    // printed on these leaves; `work_language` appears only when the work was
    // written in another one, with `translation_note` spelling out the chain.
    // Serving one flattened scalar is what let de Slane's French Muqaddimah be
    // cited as an Arabic source.
    ...languageApparatusFields(result as LanguageApparatusSource),
    categories: result.categories, pages_count: result.pages_count,
    pages_translated: result.pages_translated, doi: result.doi,
    // Which languages this book can be READ in, and how many pages each covers
    // (#4095). Always present; `{ en: 357 }` on most books, `{ en: 357, es: 357 }`
    // where a localized edition exists. Pass the code as `lang` to get_quote /
    // get_book_text / search_within_book to read that edition.
    editions: editionsForBook(result),
    reading_summary: result.reading_summary,
    chapters: chapterReport ? chapterReport.chapters : result.chapters,
    ...(chapterReport ? {
      chapter_checks: {
        checks_run: CHECKS_RUN,
        flagged_entries: chapterReport.flagged,
        ...(chapterReport.gaps.length ? { numbering_gaps: chapterReport.gaps } : {}),
        note: 'confidence on each chapter is the extraction model\'s own estimate, lowered to "low" (original kept as model_confidence, reason in flags) where a check above fails. Unflagged entries are NOT verified, only uncontradicted. A numbering gap means a chapter heading was missed or misassigned: the entry before it probably runs over the missing chapter\'s pages.',
      },
    } : {}),
    work_id: result.work_id,
    ...(firstTranslation ? { first_translation: firstTranslation } : {}),
    // What the volume's own running heads say it holds, with page spans. This
    // is the answer to "which book has the Poetics?", which the catalogue title
    // could not give — four volumes advertised works their scans do not contain
    // (#3652 A). Absent where the scans carry no heads; `status:
    // 'insufficient-heads'` means examined and undecidable, not unexamined.
    ...(result.contains_works ? { contains_works: result.contains_works } : {}),
    url: `https://sourcelibrary.org/book/${result.slug || result.id}`,
    iiif_manifest: `https://sourcelibrary.org/api/iiif/${result.id}/manifest`,
  };
}

/**
 * Every edition of one work that we hold.
 *
 * Asked for in #3653 item 6: "list_books(search='Aristotle') returns 248
 * heavily-duplicated results with no way to ask 'show me every witness to
 * Politics I.2'." The witnesses were the session's most interesting finding —
 * comparing Congreve 1855, a 15th-c. Greek MS and Bekker 1831 established that
 * what circulates as Aristotle today is Bacon's 1625 reshaping.
 *
 * Cheap because the work layer already exists: 98.5% of live books carry a
 * `work_id`. Its known limit is that on multi-work volumes the id names the
 * CONTAINER — Bekker vol. 2 is `aristotle-aristotelis-opera`, not the
 * Metaphysics — so for those this returns the other volumes of the set rather
 * than other witnesses to one text. That is the `contains_works` gap (#3652 A),
 * and it is stated in the response rather than hidden, because a caller that
 * believes it is looking at witnesses when it is looking at a set will draw a
 * wrong conclusion about the transmission.
 */
async function listEditions(args: Record<string, unknown>) {
  let workId = args.work_id ? String(args.work_id) : '';
  let seed: Record<string, unknown> | null = null;

  if (!workId) {
    if (!args.book_id) return { error: 'Provide either book_id or work_id.' };
    seed = await apiGet(`/books/${args.book_id}`, new URLSearchParams({ pages: 'nav' })) as Record<string, unknown>;
    workId = String(seed.work_id || '');
    if (!workId) {
      return {
        book_id: args.book_id,
        editions: [],
        note: 'This book carries no work_id, so sibling editions cannot be identified. About 1.5% of live books are in this state.',
      };
    }
  }

  const result = await apiGet('/books/library', new URLSearchParams({ work_id: workId, limit: '50' })) as Record<string, unknown>;
  const editions = ((result.books as Array<Record<string, unknown>>) || []).map((b) => ({
    id: b.id,
    title: b.display_title || b.title,
    author: b.author,
    language: b.language,
    published: b.published,
    pages_count: b.pages_count,
    translation_percent: b.translation_percent,
    is_first_translation: b.is_first_translation,
    url: `https://sourcelibrary.org/book/${b.slug || b.id}`,
  }));

  const container = /opera|works|complete|s[äa]mtliche|oeuvres|\bvol\b|volume/i.test(String(workId));
  return {
    work_id: workId,
    ...(seed ? { seed_book: seed.display_title || seed.title } : {}),
    total: result.total,
    editions,
    ...(container ? {
      caveat: 'This work_id names a multi-volume COLLECTION, not a single work — so these are other volumes of the set, not other witnesses to one text. Per-work identification is not yet available (#3652).',
    } : {}),
    tip: 'Languages differ across editions: compare an original-language witness against a translation before concluding what an author wrote. A phrase present only in one English edition may belong to its translator.',
  };
}

async function getBookText(args: Record<string, unknown>, caller?: McpCaller) {
  const params = new URLSearchParams();
  if (args.chapter !== undefined) params.set('chapter', String(args.chapter));
  if (args.part !== undefined) params.set('part', String(args.part));
  if (args.content) params.set('content', String(args.content));
  if (args.from !== undefined) params.set('from', String(args.from));
  if (args.to !== undefined) params.set('to', String(args.to));
  const textLang = langArg(args);
  if (textLang !== 'en') params.set('lang', textLang);
  const format = String(args.format || 'json');
  params.set('format', format);
  // #1699 (dark unless MCP_ACCOUNT_SIGNIN=1): a caller with no account reads the
  // book's free sample, as on the site; a signed-in connector reads it all.
  // The wall itself does not wait for the switch: an anonymous caller is held to the
  // sample either way, because the in-process /text call is a trusted self-call that
  // would otherwise serve the whole book. Only the sign-in wording follows the switch.
  const anonCaller = caller?.identity.kind === 'anon';
  if (anonCaller) params.set('sample', '1');
  const sampleOnly = mcpAccountSigninEnabled() && anonCaller;

  if (format === 'plain') {
    const text = await mcpApiGetText(`/books/${args.book_id}/text`, params, caller);
    return sampleOnly ? applySampleToPlain(text) : text;
  }

  const result = await mcpApiGet(`/books/${args.book_id}/text`, params, caller) as Record<string, unknown>;
  const book = result.book as Record<string, unknown> | undefined;
  const slug = book?.slug || book?.id || args.book_id;
  const pages = result.pages as Array<Record<string, unknown>> | undefined;
  if (pages) for (const p of pages) p.url = `https://sourcelibrary.org/book/${slug}?page=${p.page_number}`;

  // Detect truncation: signal clearly when pages_returned < total_pages so LLMs
  // don't infer "the book ends here" from an incomplete response.
  const totalPages = Number(result.total_pages || 0);
  const pagesReturned = Number(result.pages_returned || 0);
  // Chapter mode returns different shape — only add truncation signal for page-range mode
  if (!args.chapter && totalPages > 0) {
    const fromPage = args.from !== undefined ? Number(args.from) : 1;
    const expectedUpTo = args.to !== undefined ? Number(args.to) : totalPages;
    const lastPageReturned = pagesReturned > 0 ? fromPage + pagesReturned - 1 : fromPage - 1;
    const isTruncated = lastPageReturned < expectedUpTo;
    result.truncated = isTruncated;
    if (isTruncated) {
      const nextFrom = lastPageReturned + 1;
      const nextTo = Math.min(nextFrom + 49, totalPages);
      result.truncation_note =
        `TRUNCATED — received ${pagesReturned} pages (up to p.${lastPageReturned}) ` +
        `but requested up to p.${expectedUpTo} of ${totalPages} total. ` +
        `This is NOT end-of-book — call get_book_text again with from=${nextFrom} to=${nextTo} ` +
        `to read the next chunk. Repeat until you reach total_pages (${totalPages}).`;
    }
  }

  // An English edition's English leaves carry no `translation`: their own words
  // are the `ocr` text (#7100), and the generic tip would send the caller to
  // a field that is not there.
  result.tip = result.english_edition_note
    ? 'English edition: when quoting an English leaf, copy text verbatim from the ocr field (the author\'s own words, period spelling kept); use the translation field only on leaves that carry one.'
    : 'When quoting from these pages, copy text verbatim from the translation field.';
  return sampleOnly ? applySampleToJson(result) : result;
}

// The shareable shortlink lives at result.citation.short_url. Lift it to a
// headline `citation_link` (and keep `short_url` for back-compat) so an LLM
// caller treats the quote-plus-link as the deliverable instead of burying the
// link in a citation sub-object and paraphrasing without it (#2820).
function withCitationLink(result: Record<string, unknown>) {
  const citation = result.citation as Record<string, unknown> | undefined;
  const link = citation?.short_url as string | undefined;
  return link ? { citation_link: link, short_url: link, ...result } : result;
}

const QUOTE_TIP =
  'Copy the translation text exactly when quoting — do not paraphrase. ' +
  'Present the citation_link to the user alongside the quote. Render as:\n' +
  '> [exact translation text, verbatim]\n' +
  '> — [Author], [citation.locator]. [citation_link]';

// Three-layer apparatus for non-Latin scripts (#3828). Only emitted when a
// page actually carries a romanization, so a caller quoting a Latin book is
// never told about a field that isn't there.
const ROMANIZED_TIP =
  'This page is in a non-Latin script and carries all three layers. Render as:\n' +
  '> [original, verbatim]\n' +
  '> [romanized]\n' +
  '> [translation, verbatim]\n' +
  '> — [Author], [citation.locator]. [citation_link]\n' +
  'The `romanized` field is AI-generated reading apparatus, not a transcription — ' +
  'never present it as the text printed on the page, and quote from `original` or ' +
  '`translation` when quoting the source itself.';

function hasRomanized(result: Record<string, unknown>): boolean {
  const quote = result.quote as Record<string, unknown> | undefined;
  return typeof quote?.romanized === 'string' && quote.romanized.length > 0;
}

// Where the cited edition is itself a translation, `original` holds the
// translator's words, not the author's (#3942). The quote API computes the note
// (see languageApparatus); this lifts it into the tip so a caller composing a
// citation cannot miss it — the failure this fixes is silent, and the reader
// who is misled is downstream of the agent, not the agent itself.
const TRANSLATED_ORIGINAL_TIP =
  'CITATION WARNING — this edition is a translation. The `original` field below is NOT the ' +
  'author\'s own language; see `translation_note` for the chain. Attribute the wording to the ' +
  'translator, and do not present this passage as evidence of what the author wrote in their own ' +
  'tongue. To find an original-language witness, call list_editions with this book_id.';

// The requested edition did not exist for this page and English was served
// instead (#4095). Loud, because the failure it prevents is a caller presenting
// English prose to a Spanish reader as "the Spanish edition" — the quote API
// puts the fact in `quote.lang`, and this makes an agent read it.
const LANG_FALLBACK_TIP = (requested: string) =>
  `EDITION NOTICE — this page has no text in "${requested}", so the English translation was served ` +
  `(see quote.lang). Do not present it as the "${requested}" edition. Most books have no edition in ` +
  `that language at all: call get_book and read \`editions\` to see which languages a book can be read ` +
  `in, or list_books with has_edition to browse only the ones that have it.`;

/** Set when the served edition is not the one that was asked for. */
function langFallback(result: Record<string, unknown>, requested: string): boolean {
  const quote = result.quote as Record<string, unknown> | undefined;
  const served = typeof quote?.lang === 'string' ? quote.lang : 'en';
  return requested !== 'en' && served !== requested;
}

/**
 * Set when the leaf's printed page number is known (#4291). `page` is the scan index, and on
 * many books it is not the number printed on the leaf (Fludd: scan 219 is printed 217).
 */
function printedPage(result: Record<string, unknown>): boolean {
  const quote = result.quote as Record<string, unknown> | undefined;
  return typeof quote?.printed_page === 'string' && quote.printed_page !== '';
}
const PRINTED_PAGE_TIP =
  'PAGE NUMBER — quote.page is the SCAN index; quote.printed_page is the number printed on the leaf. ' +
  'Cite the printed number with the scan in brackets, exactly as citation.locator gives it ' +
  '(e.g. "p. 217 [scan 219]"), never "p. <scan>": a reader holding the book would turn to the wrong page.';

// The neighbour pages of a `context: true` call are citable as they stand (#569).
// Before this they came as bare text, so the half of a sentence that ran onto the
// next leaf had no link and no page number until a second get_quote call.
const CONTEXT_CITATION_TIP =
  'CONTEXT PAGES: context.previous_page and context.next_page are the full text of the neighbouring leaves, and ' +
  'context.previous_page_citation / context.next_page_citation say how to cite each (locator, short_url, and text_source: ' +
  'whose words that text is). No second get_quote call is needed to quote from them. A sentence that runs over the break ' +
  'is cited to BOTH leaves: give both locators and both short_urls. ' +
  'The editorial_notes on this response cover the cited page only: a context page can still hold a translator\'s gloss inline.';

function translationNote(result: Record<string, unknown>): string | null {
  const quote = result.quote as Record<string, unknown> | undefined;
  const note = quote?.translation_note;
  return typeof note === 'string' && note ? note : null;
}

// An ENGLISH-ORIGINAL page carries no translation and never will — the leaf is
// already in the reader's language (#3939). The quote API then serves the
// transcription as `original` with text_source: "ocr_original", and the default
// tip ("copy the translation text") would point at a field that isn't there.
const OCR_ORIGINAL_TIP =
  'This page is an ENGLISH ORIGINAL: the text printed on the leaf is already English, so there is no ' +
  'translation and none is needed (a pages_translated count on such a book is a legacy machine rewording of the English, which is never served — #7100). The verbatim ' +
  'text is in `original`. Copy it exactly and attribute it as the source\'s own words — never call it ' +
  'a translation. Render as:\n' +
  '> [exact original text, verbatim]\n' +
  '> — [Author], [citation.locator]. [citation_link]\n' +
  'It is an uncorrected AI transcription, preserving period spelling, long-s (ſ) and printer marks: ' +
  'keep them as they stand, or say that any modernization is yours. Where the exact wording carries ' +
  'weight, call again with include_image: true and read the leaf.';

function ocrOriginalQuote(result: Record<string, unknown>): boolean {
  const quote = result.quote as Record<string, unknown> | undefined;
  return quote?.text_source === 'ocr_original';
}

// A facing-page edition (a Loeb, #8321). Its English leaf is the PUBLISHED
// translator's words — not the author's, and not ours — and its original leaf
// has the printed English on the page opposite. `quote.facing` names that leaf.
const FACING_TRANSLATION_TIP =
  'This page is the PUBLISHED English translation printed facing the original in this edition (see ' +
  '`facing`, which names the original-language leaf and the translator). The verbatim text is in `original`. ' +
  'Copy it exactly and attribute it to the translator, never to the ancient author as their own English and ' +
  'never to Source Library. Render as:\n' +
  '> [exact text, verbatim]\n' +
  '> — [Author], trans. [facing.translator], [citation.locator]. [citation_link]';
const FACING_ORIGINAL_TIP =
  'This edition prints a published English translation facing this leaf: `facing.page` / `facing.url` name ' +
  'it. To quote the translator\'s words, call get_quote on that page; the translation on this response is ' +
  'Source Library\'s own.';

function facingRole(result: Record<string, unknown>): 'original' | 'translation' | null {
  const facing = (result.quote as Record<string, unknown> | undefined)?.facing as { role?: unknown } | undefined;
  return facing?.role === 'original' || facing?.role === 'translation' ? facing.role : null;
}

// The requested edition IS on the leaf — a bilingual manuscript whose parallel
// column is already in that language. The words are the historical translator's
// (Ximenez's Spanish of 1701, Sahagun's of 1577), not ours, and their period
// spelling is evidence rather than OCR noise. Without this an agent presents a
// sixteenth-century source as "the Spanish translation" and tidies the spelling
// on the way, which is a misattribution the reader cannot see.
const SOURCE_COLUMN_TIP =
  'This text is NOT our translation. This is a bilingual manuscript, and the column of the leaf you ' +
  'asked for is already in this language — transcribed from the scan, uncorrected. Attribute the ' +
  'wording to the historical translator or scribe named in the book record (see `author`), never to ' +
  'Source Library, and quote the period spelling as it stands rather than modernising it; if you do ' +
  'modernise, say that the modernisation is yours. `transcription_note` on the quote states the same. ' +
  'Where the exact wording carries weight, call again with include_image: true and read the leaf.';

function sourceColumnQuote(result: Record<string, unknown>): boolean {
  const quote = result.quote as Record<string, unknown> | undefined;
  return quote?.text_source === 'source_column';
}

/**
 * The verbatim text of a quote response, whichever field holds it. Reading
 * `translation` alone made continuity unfireable on English-original pages —
 * the flags would come back all-false on precisely the pages where the caller
 * has nothing but the original to quote from.
 */
// The quote API returns the reader's display URL, which is usually a
// same-origin `/api/image?…` path. An MCP client is not on our origin, so the
// JSON must carry an absolute URL — a relative one is a link the model has to
// guess the host for (#3937).
function absolutizeQuoteImage(quote: Record<string, unknown> | undefined): void {
  if (typeof quote?.page_image_url === 'string') quote.page_image_url = absoluteImageUrl(quote.page_image_url);
}

function quotableText(quote: Record<string, unknown> | undefined): string | null {
  if (typeof quote?.translation === 'string') return quote.translation;
  if (quote?.text_source === 'ocr_original' && typeof quote.original === 'string') return quote.original;
  return null;
}

async function getQuote(args: Record<string, unknown>, caller?: McpCaller) {
  const params = new URLSearchParams({ page: String(args.page) });
  // The quote API has always accepted this; the MCP tool never passed it, so
  // every client got exactly one page and no way to ask for the rest of the
  // sentence. Opt-in, because it triples the payload on a call that is usually
  // fine as-is — 18.6% of adjacent prose pairs span the break, not 100%.
  if (args.context === true) params.set('include_context', 'true');
  // Opt-in scan of the cited leaf (#3937): the response then carries
  // quote.page_image_url and the MCP layer attaches the image inline.
  if (args.include_image === true) params.set('include_image', 'true');
  const quoteLang = langArg(args);
  if (quoteLang !== 'en') params.set('lang', quoteLang);
  // A caller with no key and no account reads past the free sample as an excerpt only,
  // as on the site; the in-process self-call would otherwise pass as a trusted bot.
  if (caller?.identity.kind === 'anon') params.set('sample', '1');

  const result = await mcpApiGet(`/books/${args.book_id}/quote`, params, caller) as Record<string, unknown>;

  // The flags are the actual fix. Access was never the problem — a caller cannot
  // tell a fragment from a whole sentence, so it never knows to ask. Computed
  // from text already in hand: no extra query, no extra model call.
  // The served field is `translation` (see src/app/api/books/[id]/quote/route.ts);
  // `text` is not a field on this response and reading it silently produced
  // all-false flags on a preview deploy while every unit test stayed green.
  const quote = result.quote as Record<string, unknown> | undefined;
  absolutizeQuoteImage(quote);
  const quoteText = quotableText(quote);
  // Hyphen splits live in the ORIGINAL, never in the translation — a translator
  // resolves them. Passing only the translation made hyphen_split_at_end
  // unfireable; see the note on pageContinuity's second parameter.
  const originalText = typeof quote?.original === 'string' ? quote.original : null;
  const continuity = pageContinuity(quoteText, originalText);
  // Strip the zero-width provenance mark on the CITATION path. See
  // stripProvenanceMarks in src/lib/provenance.ts for why this and not
  // get_book_text: one page is a citation, hundreds is a corpus pull.
  if (quote && typeof quote.translation === 'string') quote.translation = stripProvenanceMarks(quote.translation);
  if (quote && typeof quote.original === 'string') quote.original = stripProvenanceMarks(quote.original);
  if (quote && typeof quote.romanized === 'string') quote.romanized = stripProvenanceMarks(quote.romanized);
  const ctx = result.context as Record<string, unknown> | undefined;
  if (ctx) {
    for (const k of ['previous_page', 'next_page']) {
      if (typeof ctx[k] === 'string') ctx[k] = stripProvenanceMarks(ctx[k] as string);
    }
  }
  // A continuity hint advises fetching the neighbours and quoting them as one
  // passage — which, across an announced extract, assembles a quotation that
  // straddles two authors under one citation (#3689). Say so on the hint itself.
  const inExtract = !!(quote as Record<string, unknown> | undefined)?.embedded_extract;
  // With the context in hand the hint names the leaves it holds, which are the
  // reader's neighbours and not always scans N-1 and N+1 (v3#594).
  const leafOf = (k: string): number | null => {
    const n = (ctx?.[k] as { page?: unknown } | undefined)?.page;
    return typeof n === 'number' ? n : null;
  };
  const baseHint = continuityHint(continuity, Number(args.page),
    ctx ? { previous: leafOf('previous_page_citation'), next: leafOf('next_page_citation') } : {});
  const hint = baseHint && inExtract ? baseHint + EXTRACT_SPAN_WARNING : baseHint;

  // `facing.role` is what the OTHER leaf is: 'original' means this one is the printed English.
  const facingOther = facingRole(result);
  const tips = [ocrOriginalQuote(result)
    ? (facingOther === 'original' ? FACING_TRANSLATION_TIP : OCR_ORIGINAL_TIP)
    : QUOTE_TIP];
  if (facingOther === 'translation') tips.push(FACING_ORIGINAL_TIP);
  if (sourceColumnQuote(result)) tips.push(SOURCE_COLUMN_TIP);
  if (hasRomanized(result)) tips.push(ROMANIZED_TIP);
  if (translationNote(result)) tips.push(TRANSLATED_ORIGINAL_TIP);
  if (langFallback(result, quoteLang)) tips.push(LANG_FALLBACK_TIP(quoteLang));
  if (printedPage(result)) tips.push(PRINTED_PAGE_TIP);
  if (ctx && (ctx.previous_page_citation || ctx.next_page_citation)) tips.push(CONTEXT_CITATION_TIP);
  if (inExtract) tips.push(EMBEDDED_EXTRACT_TIP);

  // Copy clause (#4360) — same logic in mcp-server/src/api.ts; the two servers
  // each read their own copy of this guidance and fixes do not propagate.
  const holdingCopy = (result.citation as Record<string, unknown> | undefined)?.copy as
    | { statement?: string }
    | undefined;
  if (holdingCopy?.statement) {
    tips.push(
      `The scanned images reproduce one physical copy: "${holdingCopy.statement}". ` +
        'When citing copy-specific evidence (handwritten marginalia, provenance marks, hand-coloring), include that clause in the citation. Printed side notes and apparatus belong to the edition, not the copy.',
    );
  }

  // Marginalia (#4362) — same logic in mcp-server/src/api.ts (fixes do not
  // propagate between the two servers).
  if ((quote as Record<string, unknown> | undefined)?.contains_marginalia === true) {
    tips.push(
      'This page carries MARGINAL text: kind "margin" in quote.page_marks, or <margin>…</margin> where the text is served with its mark-up. ' +
        "A printed side note belongs to the edition; only a handwritten one is specific to this copy (a 'marginal annotation'). Follow quote.marginalia_note before quoting one.",
    );
  }

  return {
    ...withCitationLink(result),
    continuity,
    ...(hint ? { continuity_hint: hint } : {}),
    tip: tips.join('\n\n'),
  };
}

// Assemble a multi-passage dossier in one round-trip: fetch several pages of a
// single book by explicit list (pages:[...]) or inclusive range (from/to).
async function getQuotes(args: Record<string, unknown>, opts?: { keepQuoteMarks?: boolean; caller?: McpCaller }) {
  // Past QUOTE_CLEAN_PAGES_PER_DAY quote-lane pages in 24h the zero-width
  // provenance marks stay in the text: at that volume this is a corpus pull,
  // not citation work. The text remains verbatim-correct either way.
  const stripMarks = opts?.keepQuoteMarks ? (s: string) => s : stripProvenanceMarks;
  const bookId = String(args.book_id);
  const batchLang = langArg(args);
  let pageNums: number[] = [];
  if (Array.isArray(args.pages)) {
    pageNums = (args.pages as unknown[]).map(Number).filter((n) => Number.isFinite(n));
  } else if (args.from !== undefined && args.to !== undefined) {
    const from = Number(args.from);
    const to = Number(args.to);
    for (let p = from; p <= to; p++) pageNums.push(p);
  }
  // De-dupe, keep order, and cap the batch so one call can't fan out unboundedly.
  pageNums = [...new Set(pageNums)].slice(0, 25);
  if (pageNums.length === 0) {
    return { error: 'Provide either pages:[...] or both from and to (a page range).', book_id: bookId };
  }

  const settled = await Promise.all(
    pageNums.map(async (page) => {
      try {
        const quoteParams = new URLSearchParams({ page: String(page) });
        if (args.include_image === true) quoteParams.set('include_image', 'true');
        if (batchLang !== 'en') quoteParams.set('lang', batchLang);
        if (opts?.caller?.identity.kind === 'anon') quoteParams.set('sample', '1');
        const result = await mcpApiGet(`/books/${bookId}/quote`, quoteParams, opts?.caller) as Record<string, unknown>;
        // Same continuity signal get_quote returns. This is the tool where it
        // matters MOST — a batch is how a caller assembles a multi-page dossier,
        // which is exactly where a sentence running across a leaf gets quoted as
        // though it were whole. Omitting it here was backwards.
        const q = result.quote as Record<string, unknown> | undefined;
        absolutizeQuoteImage(q);
        const continuity = pageContinuity(
          quotableText(q),
          typeof q?.original === 'string' ? q.original : null,
        );
        if (q && typeof q.translation === 'string') q.translation = stripMarks(q.translation);
        if (q && typeof q.original === 'string') q.original = stripMarks(q.original);
        if (q && typeof q.romanized === 'string') q.romanized = stripMarks(q.romanized);
        const baseHint = continuityHint(continuity, page);
        const hint = baseHint && q?.embedded_extract ? baseHint + EXTRACT_SPAN_WARNING : baseHint;
        return { ...withCitationLink(result), continuity, ...(hint ? { continuity_hint: hint } : {}) };
      } catch (err) {
        // Per-page structured failure, so one untranslated page in a range does
        // not read as the whole batch being broken.
        return { page, ...classifyApiError(err) };
      }
    })
  );

  const anyRomanized = settled.some((s) => hasRomanized(s as Record<string, unknown>));
  // Every page here is from ONE book, so the edition-language warning is either
  // true of all of them or none — and a dossier is precisely where a translated
  // edition gets quoted at length as an author's own words (#3942).
  const anyTranslated = settled.some((s) => translationNote(s as Record<string, unknown>));

  // A batch can mix the two text sources — a volume like Billingsley's Euclid
  // holds Dee's English Praeface inside a Latin book — so both tips can apply,
  // and the translation tip is dropped only when no entry has a translation.
  const anyOcrOriginal = settled.some((s) => ocrOriginalQuote(s as Record<string, unknown>));
  const anyTranslationText = settled.some((s) => {
    const q = (s as Record<string, unknown>).quote as Record<string, unknown> | undefined;
    return typeof q?.translation === 'string';
  });

  const tips: string[] = [];
  if (anyTranslationText || !anyOcrOriginal) tips.push(QUOTE_TIP);
  if (anyOcrOriginal) tips.push(OCR_ORIGINAL_TIP);
  if (settled.some((x) => sourceColumnQuote(x as Record<string, unknown>))) tips.push(SOURCE_COLUMN_TIP);
  if (anyRomanized) tips.push(ROMANIZED_TIP);
  // A batch can be mixed — the Spanish worker's length guard skipped ~30 pages
  // across 17 books — so one fallback in the range is enough to warn about.
  if (settled.some((x) => langFallback(x as Record<string, unknown>, batchLang))) tips.push(LANG_FALLBACK_TIP(batchLang));
  if (anyTranslated) tips.push(TRANSLATED_ORIGINAL_TIP);
  if (settled.some((x) => printedPage(x as Record<string, unknown>))) tips.push(PRINTED_PAGE_TIP);

  return {
    book_id: bookId,
    pages_requested: pageNums,
    quotes: settled,
    tip: tips.join('\n\n'),
    ...(opts?.keepQuoteMarks ? {
      provenance_note: 'High-volume quote access: this text retains Source Library\'s invisible provenance marks (zero-width characters). It reads and quotes identically. Clean text at volume is a licensed product — see https://sourcelibrary.org/licensing.',
    } : {}),
  };
}

async function searchImages(args: Record<string, unknown>) {
  const params = new URLSearchParams();
  if (args.query) params.set('q', String(args.query));
  if (args.type) params.set('type', String(args.type));
  if (args.subject) params.set('subject', String(args.subject));
  if (args.figure) params.set('figure', String(args.figure));
  if (args.symbol) params.set('symbol', String(args.symbol));
  if (args.year_from) params.set('yearStart', String(args.year_from));
  if (args.year_to) params.set('yearEnd', String(args.year_to));
  if (args.book_id) params.set('bookId', String(args.book_id));
  if (args.min_quality !== undefined) params.set('minQuality', String(args.min_quality));
  const limit = Math.min(Number(args.limit) || 20, 50);
  params.set('limit', String(limit));
  const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
  if (offset) params.set('offset', String(offset));

  // Search both gallery illustrations AND artworks (paintings/prints) in parallel.
  // The artwork lane supports type/subject/figure/symbol/year filters and MUST
  // receive them — before #3936 it got only q+limit, so every filter silently
  // no-opped through the artwork half of the merge. It has no concept of
  // "images inside a book" (its book_id means "this artwork"), so a book_id
  // request is gallery-only.
  const artworkParams = new URLSearchParams();
  if (args.query) artworkParams.set('q', String(args.query));
  if (args.type) artworkParams.set('type', String(args.type));
  if (args.subject) artworkParams.set('subject', String(args.subject));
  if (args.figure) artworkParams.set('figure', String(args.figure));
  if (args.symbol) artworkParams.set('symbol', String(args.symbol));
  if (args.year_from) artworkParams.set('year_from', String(args.year_from));
  if (args.year_to) artworkParams.set('year_to', String(args.year_to));
  artworkParams.set('limit', String(limit));

  const [galleryResult, artworkResult] = await Promise.all([
    apiGet('/gallery', params) as Promise<Record<string, unknown>>,
    // The artwork lane has no offset support — include it on the first page
    // only, so paging doesn't re-serve the same artworks on every call.
    args.query && !args.book_id && offset === 0
      ? (apiGet('/artwork/search', artworkParams) as Promise<Record<string, unknown>>).catch(() => ({ items: [] }))
      : Promise.resolve({ items: [] }),
  ]);

  const galleryImages = (galleryResult.items as Array<Record<string, unknown>>)?.map((item) => ({
    // Explicit citability flag (#4287): book_illustration = extracted from a
    // scanned page, citable with book_id + page; artwork = standalone museum
    // record, display/context only. Agents previously had to infer this from
    // which fields happened to be present.
    source_type: item.source === 'artwork' ? 'artwork' : 'book_illustration',
    description: item.description, type: item.type, quality: item.galleryQuality,
    book: { title: item.bookTitle, author: item.author, year: item.year },
    page: item.pageNumber,
    // The plate's own crop or thumbnail first; a master (`archived/…`) is fenced from browsers (#1464), and
    // MCP clients render this URL directly, so a page-only row goes through /api/image.
    image_url: absoluteSiteUrl((item.extractedUrl as string | undefined) || (item.thumbnailUrl as string | undefined) || fenceSafeImageUrl(item.imageUrl as string | undefined, 800)),
    // Standalone artworks (source:'artwork') have no page in the gallery viewer —
    // their pageId is the synthetic `artwork-<bookId>`, and /gallery/image/artwork-…-0
    // 404s. Link them to their own detail page (item.link) instead.
    url: item.source === 'artwork'
      ? `https://sourcelibrary.org${item.link || `/book/${item.bookId}`}`
      : `https://sourcelibrary.org/gallery/image/${item.pageId}-${item.detectionIndex}`,
    // A standalone artwork IS its own record — there is no separate book to
    // point at, so book_url mirrors the canonical /artwork URL rather than
    // minting a second /book/<id> twin for the client to cite.
    book_url: item.bookId
      ? (item.source === 'artwork'
        ? `https://sourcelibrary.org${item.link || `/book/${item.bookId}`}`
        : `https://sourcelibrary.org/book/${item.bookId}?page=${item.pageNumber}`)
      : undefined,
    // The canvas this image sits on (#4289): a IIIF client can fetch the page
    // or a region of it from here. Named as in search_library's iiif_manifest.
    ...(item.iiifManifest ? { iiif_manifest: item.iiifManifest } : {}),
    ...(item.iiifCanvas ? { iiif_canvas: item.iiifCanvas } : {}),
  })) || [];

  // #4288 item 1. Two things were wrong here and both made a model assert a
  // work that does not exist:
  //   1. the artwork's title was emitted under the key `description`, so a
  //      client had no `title` at all and read the caption as the work's name;
  //   2. `/api/artwork/search` hands back `display_title || title`, which on
  //      ~12.2K artwork records is a label a vision model wrote by LOOKING AT
  //      THE PICTURE ("The Macrocosm and the Human Intellect" over a Fludd
  //      engraving catalogued as "El cerebro según Fludd"). Emitted next to a
  //      real author and a real year, it reads as a bibliographic claim.
  // A field a model cannot interpret it will paper over, so the warning is
  // prose, not a boolean (see .claude/docs/invariants/agent-tool-results.md).
  const artworks = (artworkResult.items as Array<Record<string, unknown>>)?.map((item) => {
    const provenance = item.title_provenance as string | undefined;
    const sourceTitle = item.source_record_title as string | undefined;
    return {
      source_type: 'artwork',
      title: item.title,
      // Keep `description` populated for clients written against the old shape.
      description: item.title,
      ...(provenance === 'descriptive'
        ? {
          title_is_descriptive: true,
          source_record_title: sourceTitle,
          title_note:
            'The `title` above is a description of the image generated by AI, not a title this work was published under. '
            + 'Do not cite it as a work title'
            + (sourceTitle ? `; the title on the source record is "${sourceTitle}".` : '.'),
        }
        : {}),
      ...(provenance === 'derived' && sourceTitle && sourceTitle !== item.title
        ? { source_record_title: sourceTitle }
        : {}),
      type: 'artwork',
      // `/api/artwork/search` returns `author`, not `artist` — reading `item.artist`
      // emitted `undefined` on every row, so the artwork lane has never carried an
      // attribution at all. Prefer the real key, keep the old one as a fallback.
      artist: item.author ?? item.artist,
      medium: item.medium,
      year: item.year, image_url: item.image_url,
      url: item.url,
    };
  }) || [];

  // Gallery illustrations first — the in-book plates are this library's
  // distinctive asset. Artworks (museum layer) follow. The old artwork-first
  // order meant small-limit calls returned ONLY artworks and a caller could
  // conclude the 110K book illustrations don't exist (#3936 symptom 3).
  const allImages: Array<Record<string, unknown>> = [...galleryImages, ...artworks].slice(0, limit);

  // Embeddable bytes (#3937 item 5): a sandboxed agent (no egress) can SEE the
  // inline image blocks but cannot fetch the CDN URLs to embed images in a
  // deliverable (HTML deck, report, artifact — artifact CSP blocks remote
  // images entirely). Opt-in data URIs in the JSON close that gap. Downscaling
  // goes through /api/image (sharp, allowlisted hosts) so the payload stays
  // bounded; capped at THUMBNAIL_BASE64_MAX results because six ~150KB data
  // URIs is already a ~1MB tool result.
  let thumbNote: string | null = null;
  if (args.include_thumbnail_base64 === true && allImages.length > 0) {
    const toEmbed = allImages.slice(0, THUMBNAIL_BASE64_MAX);
    const fetched = await Promise.all(
      toEmbed.map((img) => {
        const src = typeof img.image_url === 'string' ? img.image_url : null;
        if (!src) return Promise.resolve(null);
        const proxied = `${API_BASE}/image?url=${encodeURIComponent(src)}&w=${THUMBNAIL_BASE64_WIDTH}&q=${THUMBNAIL_BASE64_QUALITY}`;
        // Fall back to the raw URL if the proxy refuses (host not allowlisted);
        // fetchImageBase64's 1MB cap still bounds the payload.
        return fetchFirstImage([proxied, src]);
      }),
    );
    for (let i = 0; i < toEmbed.length; i++) {
      const img = fetched[i];
      if (img) toEmbed[i].thumbnail_data_uri = `data:${img.mimeType};base64,${img.data}`;
    }
    const embedded = fetched.filter(Boolean).length;
    thumbNote = allImages.length > THUMBNAIL_BASE64_MAX
      ? `thumbnail_data_uri embedded on the first ${embedded} of ${allImages.length} results (capped to bound payload size). Call again with a smaller limit or paginate to embed others.`
      : `thumbnail_data_uri embedded on ${embedded} of ${allImages.length} results.`;
  }

  const total = (galleryResult.total as number || 0) + artworks.length;
  // Pagination signal (#4287): before this, a caller saw total: 22767,
  // showing: 12 with no way to reach result 13 except raising limit to 50.
  const galleryShown = Math.min(galleryImages.length, limit);
  const hasMore = galleryResult.hasMore === true;
  return {
    total,
    showing: allImages.length,
    offset,
    ...(hasMore
      ? {
          next_offset: offset + galleryShown,
          remaining: Math.max(0, (galleryResult.total as number || 0) - offset - galleryShown),
          pagination_note: `More results exist — call again with offset=${offset + galleryShown} to continue (book-illustration lane only; narrow the query or add filters if you are surveying rather than exhausting).`,
        }
      : {}),
    images: allImages,
    ...(thumbNote ? { thumbnails_note: thumbNote } : {}),
    // The iconclass filter was retired (#4856): the stored notations were
    // model-recalled and largely wrong. A client holding the old schema may still
    // send it — say it was ignored rather than silently returning unfiltered results.
    ...(args.iconclass
      ? { iconclass_note: 'The iconclass filter has been retired and was ignored: the stored codes were unreliable. Filter by subject, figure or symbol, or use a text query.' }
      : {}),
    // An empty scoped result must SAY so — silently returning nothing (or,
    // worse, unscoped results) is how the book_id no-op went unnoticed.
    ...(allImages.length === 0
      ? {
          note: args.book_id
            ? 'This book has no catalogued images matching the query. Its illustrations may not have been extracted yet — absence here does not mean the physical book has no plates.'
            : (args.subject || args.figure || args.symbol)
              ? 'No images matched. subject/figure/symbol are exact, case-sensitive tag matches. Check the spelling with list_image_facets (facet + contains), or move the word into query.'
              : 'No images matched. Try a broader query, or drop filters (type/subject/year) one at a time.',
        }
      : {}),
  };
}

// Facet vocabulary (#4287): search_images' subject/figure/symbol filters are
// exact matches over vocabularies of tens of thousands of extractor strings, so
// an agent that cannot see them guesses and gets nothing back.
async function listImageFacets(args: Record<string, unknown>) {
  const params = new URLSearchParams();
  if (args.facet) params.set('facet', String(args.facet));
  if (args.contains) params.set('contains', String(args.contains));
  if (args.limit) params.set('limit', String(args.limit));
  const r = await apiGet('/gallery/facets', params) as {
    min_count: number; updated_at: string | null;
    facets: Record<string, { distinct_values: number; listed_values: number; matched: number; terms: Array<{ value: string; count: number }> }>;
  };
  const empty = Object.entries(r.facets).filter(([, f]) => f.matched === 0).map(([name]) => name);
  return {
    ...r,
    usage: 'Pass a value verbatim as search_images\' type/subject/figure/symbol argument. count = book illustrations carrying the tag; museum artworks are not counted. search_images will report a smaller total for the same value, because it shows at most a few images per book and skips low-quality crops: count measures the vocabulary, not the result size.',
    ...(args.contains && empty.length
      ? { note: `No ${empty.join('/')} tag on ${r.min_count}+ images contains "${String(args.contains)}". The tag is absent or rare, so search for it as free text with search_images' query instead of a filter.` }
      : {}),
  };
}

/**
 * "Do you hold X?" — the holdings check #4250 asked for (`has_work`). One
 * acquisition session reported ~108 titles missing, a large fraction already
 * held: list_books substring-matches and search_library relevance-ranks, so a
 * negative from either meant nothing. The backend is the public
 * /api/books/check-duplicate (checkHoldings(), #6019), which counts hidden
 * copies without describing them, so it is safe on this unauthenticated surface.
 */
async function checkDuplicate(args: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const k of ['url', 'title', 'author', 'year', 'language', 'ia_id', 'manifest']) {
    if (args[k] !== undefined && args[k] !== null && args[k] !== '') params.set(k, String(args[k]));
  }
  if (!params.has('url') && !params.has('ia_id') && !params.has('manifest') && (params.get('title') || '').length < 2) {
    return { error: 'Provide a title (2+ characters, ideally with author), or a url / ia_id / manifest.' };
  }
  return apiGet('/books/check-duplicate', params);
}

// #2382: a known work, by author and title. A sibling of check_duplicate, not a mode of
// search_library: a ranker returns the best-scoring books that mention the words, and
// writers read its top hit as "the work" or its miss as "not held".
async function findWork(args: Record<string, unknown>) {
  const work = String(args.work ?? args.title ?? '').trim();
  if (work.length < 2) return { error: 'Provide work: the title of the work (2+ characters), ideally with author.' };
  const params = new URLSearchParams({ work });
  for (const k of ['author', 'locator', 'quote', 'prefer']) {
    if (args[k] !== undefined && args[k] !== null && args[k] !== '') params.set(k, String(args[k]));
  }
  const aka = Array.isArray(args.also_known_as) ? args.also_known_as : args.also_known_as ? [args.also_known_as] : [];
  for (const t of aka.slice(0, 5)) if (String(t).trim()) params.append('aka', String(t).trim());
  return apiGet('/works/find', params);
}

async function submitFeedback(args: Record<string, unknown>) {
  await apiPost('/feedback', { message: args.message, name: args.name || null, email: args.email || null, page: args.page || null });
  return { ok: true, message: 'Feedback submitted successfully. Thank you!' };
}

async function shareFindings(args: Record<string, unknown>) {
  const result = await apiPost('/share-findings', {
    title: args.title,
    summary: args.summary || null,
    citations: args.citations || [],
    name: args.name || null,
    email: args.email || null,
  }) as Record<string, unknown>;
  return { ok: true, id: result.id, message: result.message || 'Findings shared with the Source Library team. Thank you!' };
}

async function proposeCollection(args: Record<string, unknown>) {
  const result = await apiPost('/collection-proposals', {
    title: args.title,
    rationale: args.rationale,
    book_ids: args.book_ids || [],
    suggested_slug: args.suggested_slug || null,
    name: args.name || null,
    email: args.email || null,
  }) as Record<string, unknown>;
  return { ok: true, id: result.id, message: result.message || 'Collection proposal sent to the Source Library team for review. Thank you!' };
}

/** Verdicts for a shift are exactly the translation-check queue's, so shift rows
 *  and /check rows count in the same rollup. */
const SHIFT_VERDICTS = getRatingOptions('translation-check').map((r) => r.rating);
const clipStr = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** A shift's evidence is weighed by the model that produced it, and MCP calls carry no model
 *  name, so the assistant must state its own (#6418). The first real run sent none. */
const MODEL_FIELD_HELP =
  'Your own model name and version, copied exactly as your instructions or system prompt give it, and ' +
  'whether extended thinking is on. Write "unknown" rather than guess; a wrong name is worse than none.';

/** Steps for a model-operated book run, returned with every page so a long chat
 *  never loses them. The volunteer donates their Claude; the person runs it. */
const BOOK_RUN_STEPS =
  'For this page: (1) read the scan and compare the transcription with it, line by line and mark by mark ' +
  '(long s vs f, u/v, abbreviation marks, the margins); (2) compare the English with the transcription: ' +
  'omissions ("…" where the original runs on), additions, misreadings, and text carried over from the ' +
  'previous page (use previous_page_tail); judge the texts exactly as returned, never a shortened copy; ' +
  '(3) call submit_page_review with mode "book-run" and YOUR verdict and findings; (4) for each error you ' +
  'can see on the scan or in the original, call propose_correction with drafted_by "assistant" ' +
  '(transcription before translation); (5) write a short paragraph for the user, so the stretch reads ' +
  'as a guided reading of the book: the page number, then three or four plain sentences on what happens ' +
  'or is argued on this page, in your own words, then one sentence on what you found and sent (quote ' +
  'only the words at issue; never paste the full texts unless asked; they need not read the language); ' +
  '(6) KEEP GOING: call continue_review_shift with ' +
  'every field of next straight away, without asking, until the check is done (page.plan.kind "paired": ' +
  'the book\'s 10-page check, two facing pages from each fifth of the book; on a page whose plan.role is ' +
  '"first", say in a few words where in the book you have jumped to; on a "second" page, check the join with ' +
  'the page before it with special care, since that join is why the pages come in pairs), or, reading in ' +
  'order, the number of pages the user chose (10 if they did not say), or the book ends, or the user interrupts. Then give a short tally ' +
  '(pages, fixes sent, anything serious such as English that belongs to another page) and ask whether ' +
  'to do another stretch. Submit only after the user agreed, once at the start, that findings are ' +
  'submitted as you go. Never invent a problem to have something to report: "both_sound" with no ' +
  'findings is a useful result.';

async function getBookRunPage(args: Record<string, unknown>, extra: Record<string, string>) {
  const params = new URLSearchParams(extra);
  const code = clipStr(args.volunteer_code, 64);
  if (code) params.set('volunteer_id', code);
  const language = clipStr(args.language, 40);
  if (language) params.set('language', language);
  const r = await apiGet('/review/book-run', params) as Record<string, unknown>;
  const page = r.page as Record<string, unknown> | null;
  return {
    volunteer_code: r.volunteer_id,
    ...(r.resumed ? { resumed: true } : {}),
    run: r.run ?? null,
    page,
    next: r.next ?? null,
    ...(r.message ? { message: r.message } : {}),
    ...(page ? { how_to_run: BOOK_RUN_STEPS } : {}),
  };
}

async function startReviewShift(args: Record<string, unknown>) {
  const extra: Record<string, string> = {};
  const book = clipStr(args.book, 300);
  if (book) extra.book = book;
  if (args.new_book === true) extra.fresh = '1';
  const result = await getBookRunPage(args, extra);
  return {
    ...result,
    first_time: 'Before the first page, tell the user in a few lines: their Claude will check this book ' +
      'against the scans: 10 pages, two facing pages from each fifth of the book, so the check covers the whole book and the joins between pages ' +
      '(afterwards they can read on in order, or start another book), retelling each page in a short paragraph as it goes, ' +
      'and send what it finds to Source Library; they can interrupt or ask about any page; findings and ' +
      'proposed fixes are licensed to Source Library to publish and license as part of the library (terms: https://sourcelibrary.org/terms), and ' +
      'nothing changes on a page until a second reader agrees. About one page in ten is a test page carrying ' +
      'one known error, so each setup\'s accuracy can be measured; fixes on test pages are scored, not applied, ' +
      'and nothing marks which pages they are, so read every page the same way. Ask once whether that is OK; ' +
      'if they say yes, pass user_agreed_to_terms true on every submit_page_review and propose_correction of the shift ' +
      '(if they say no, submit nothing). Give them volunteer_code so a later chat can pick up where this one stops.',
  };
}

async function continueReviewShift(args: Record<string, unknown>) {
  const book = clipStr(args.book, 300);
  if (!book) return { error: 'book is required: pass next.book from the previous page' };
  const extra: Record<string, string> = { book };
  if (args.plan === 'paired' || args.plan === 'walk') extra.plan = args.plan;
  if (args.step != null) extra.step = String(args.step);
  if (args.after != null) extra.after = String(args.after);
  return getBookRunPage(args, extra);
}

async function startBlindCheck(args: Record<string, unknown>) {
  const params = new URLSearchParams();
  const code = clipStr(args.volunteer_code, 64);
  if (code) params.set('volunteer_id', code);
  const language = clipStr(args.language, 40);
  if (language) params.set('language', language);
  if (args.pages != null) params.set('n', String(args.pages));
  const shift = await apiGet('/review/translation-check/shift', params) as Record<string, unknown>;
  return {
    shift_id: shift.shift_id,
    volunteer_code: shift.volunteer_id,
    language: shift.language,
    pages: shift.items,
    ...(shift.message ? { message: shift.message } : {}),
    how_to_run: 'One page at a time: show it, ask the user for THEIR verdict first, then give your reading with exact quotes, let them accept or reject each point, then submit_page_review with mode "blind" and their final verdict. Tell the user their volunteer_code so they can continue next time.',
  };
}

async function submitPageReview(args: Record<string, unknown>) {
  const verdict = String(args.verdict ?? '');
  if (!SHIFT_VERDICTS.includes(verdict)) {
    return { error: `verdict must be one of: ${SHIFT_VERDICTS.join(', ')}` };
  }
  const findings = Array.isArray(args.assistant_findings)
    ? (args.assistant_findings as Array<Record<string, unknown>>).slice(0, 12).map((f) => ({
        layer: f.layer === 'transcription' ? 'transcription' : 'translation',
        quote: clipStr(f.quote, 300),
        problem: clipStr(f.problem, 500),
        user_agreed: typeof f.user_agreed === 'boolean' ? f.user_agreed : null,
      }))
    : [];
  const asVerdict = (v: unknown) => (typeof v === 'string' && SHIFT_VERDICTS.includes(v) ? v : null);
  const tv = args.text_version as Record<string, unknown> | undefined;
  // book-run: the verdict is the volunteer's Claude's, with the person running it;
  // blind: the verdict is the person's own, given before the assistant's reading.
  const mode = args.mode === 'blind' ? 'blind' : 'book-run';
  await apiPost('/review/submit', {
    queue: mode === 'blind' ? 'translation-check' : 'book-run',
    item_id: args.item_id,
    rating: verdict,
    note: clipStr(args.note, 2000),
    volunteer_id: args.volunteer_code,
    volunteer_label: clipStr(args.name, 80),
    detail: {
      via: 'mcp-shift',
      mode,
      shift_id: clipStr(args.shift_id, 64),
      book_id: clipStr(args.book_id, 64),
      page_number: typeof args.page_number === 'number' ? args.page_number : null,
      user_looked: typeof args.user_looked === 'boolean' ? args.user_looked : null,
      verdict_before_assistant: mode === 'blind' && args.verdict_before_assistant === true,
      first_verdict: asVerdict(args.first_verdict),
      assistant_verdict: asVerdict(args.assistant_verdict),
      assistant_findings: findings,
      assistant_model: clipStr(args.assistant_model, 80) ?? 'unreported',
      client: clipStr(args._client_user_agent, 200),
      reader_languages: clipStr(args.reader_languages, 200),
      text_version: tv ? { ocr: clipStr(tv.ocr, 64), translation: clipStr(tv.translation, 64) } : null,
      // The volunteer's yes to licensing findings under /terms, asked once before the
      // first submission (first_time), and which /terms text was current.
      terms_agreed: typeof args.user_agreed_to_terms === 'boolean' ? args.user_agreed_to_terms : null,
      terms_version: SITE_TERMS_VERSION,
    },
  });
  return { ok: true, message: 'Review recorded. Thank you. It is evidence about this page; it does not change the page by itself.' };
}

async function proposeCorrection(args: Record<string, unknown>) {
  // item_id is `trans:<language>:<pages.id>`; the route takes the page id.
  const pageId = String(args.item_id ?? '').split(':').slice(2).join(':');
  const result = await apiPost('/review/corrections', {
    page_id: pageId,
    field: args.field,
    base_hash: args.base_hash,
    edits: args.edits,
    volunteer_id: args.volunteer_code,
    volunteer_label: clipStr(args.name, 80),
    drafted_by: args.drafted_by,
    assistant_model: clipStr(args.assistant_model, 80) ?? 'unreported',
    client: clipStr(args._client_user_agent, 200),
    note: clipStr(args.note, 2000),
    shift_id: clipStr(args.shift_id, 64),
    terms_agreed: typeof args.user_agreed_to_terms === 'boolean' ? args.user_agreed_to_terms : undefined,
  }) as Record<string, unknown>;
  return {
    ok: true,
    id: result.id,
    status: result.status,
    message: 'Correction proposed. A second reader will check it against the scan before it changes the page; the volunteer is credited when it is applied.',
  };
}

/**
 * Resolve a canonical locus — a Bekker, Stephanus or Talmud reference — to the leaves
 * that carry it (#3661).
 *
 * This exists because a reader fact-checking attributed Aristotle quotes had to
 * reconstruct the Bekker mapping by hand and then guess which scan page held
 * 1094 (#3653 item 2). A scan page is a property of one copy; a Bekker number is
 * how the field cites, and it is stable across every edition.
 */
async function getLocus(args: Record<string, unknown>) {
  const ref = String(args.reference ?? args.ref ?? '').trim();
  if (!ref) return { error: 'Provide reference, e.g. "1094a8" (Bekker), "328b" with work: "Republic" (Stephanus), or "Gittin 68a" (Talmud).' };
  const params = new URLSearchParams({ ref });
  if (args.work) params.set('work', String(args.work));
  if (args.system) params.set('system', String(args.system));
  return apiGet('/locus', params);
}

// ── Tool definitions ───────────────────────────────────────────────

// Shared annotation for all read-only tools
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS: Tool[] = [
  {
    name: 'search_library',
    title: 'Search Library',
    description: 'RETURNS A LIST OF BOOKS (works on a topic) — NOT passages. PICK THIS to discover which works exist on a subject. → For quotable text use search_translations (exact words) or search_concept (by meaning); if the user already named an author/work, call find_work (it returns the books that ARE that work, best edition first), then get_book for the AI summary + chapter outline. Searches titles, authors, subjects, and (as a secondary signal) translated text. Query tips: single distinctive words or short phrases work best ("memory palace", "ouroboros"); quoted phrases match exactly. Each result includes total_matches (full count) + returned (this page) + offset for pagination. FIRST ENGLISH TRANSLATIONS: pass first_translation=true to filter to books the catalogue flags as first English translations; each row carries is_first_translation. That flag is a researched claim and can be wrong (multi-work volumes especially); call get_book for the evidence and say "flagged as" rather than "is". To answer "do you hold X?" call find_work (a work, to read or quote) or check_duplicate (an edition or scan, before an import), not this: a ranked list is not a holdings check.',
    annotations: { title: 'Search Library', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'Search query — prefer single distinctive concepts ("alchemy", "tree of life") over long natural-language phrases. Wrap in "double quotes" for exact phrase.' },
        language: { type: 'string', description: 'Filter by original language (e.g., Latin, German, Greek)' },
        year_from: { type: 'number', description: 'Publication year range start' },
        year_to: { type: 'number', description: 'Publication year range end' },
        has_translation: { type: 'boolean', description: 'Only return books with translations' },
        first_translation: { type: 'boolean', description: 'Only books carrying the site\'s "First Translation" flag (the same filter as the website). A researched claim, not a proof; see get_book first_translation for status and hedging.' },
        sort: { type: 'string', enum: ['relevance', 'date_asc', 'date_desc', 'title'] },
        limit: { type: 'number', description: 'Max results per page (default 10, max 100)' },
        offset: { type: 'number', description: 'Pagination offset (use with limit to page through total_matches; default 0)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_translations',
    title: 'Search Translations',
    description: 'RETURNS QUOTABLE PASSAGES (page-level snippets + citation URLs), matched by KEYWORD/term. PICK THIS to find a quote or textual evidence on a topic across the whole library. → If the modern word won\'t literally appear in historical texts, use search_concept (matches by meaning); to list which BOOKS cover a topic use search_library; to dig inside one known book use search_within_book; if the user named an author/work, get_book first (its AI summary is usually the right first read). Query tips: a distinctive term ("wax tablet") or the sentence you are looking for both work; matching is by word, and a page that prints your words together and in order ranks above one that scatters them. PAGE NUMBERS: each passage carries `page` (the SCAN index, which is what get_quote takes) and `locator` (the page reference to cite: the number printed on the leaf where it is recorded, e.g. "p. 203 [scan 330]", else the scan). Cite the locator, never "p. <scan>". Each passage carries phrase_match (0-1, absolute, not relative to the other results): 1 means the page prints your whole query in order at one place, 0 means your words occur only apart; when every passage is under about 0.2 the library probably does not print that sentence, so try search_concept. It is absent for a one-word query and for a passage found by meaning alone. found_by says which lane found the page: "keyword", "semantic", or "both" (the strongest signal). Each snippet has a snippet_type — "translation"/"ocr" means it is a verbatim extract from the source text; "summary" means it is AI-generated description (do not quote those as the author\'s words). Response includes total_matches, returned, and offset for pagination. Cross-cultural tip: for pre-modern or non-Western topics, search source-tradition vocabulary rather than modern English terms — e.g. for seminal economy search "jing" or "bindu" or "istimnāʾ", not "semen retention"; for female homoeroticism search "tribade" or "sahq", not "lesbian". The corpus is indexed via period translations that use tradition-internal terminology.',
    annotations: { title: 'Search Translations', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'A distinctive term ("harmony of the spheres", "active intellect") or the sentence you are looking for. A multi-word query matches pages printing ANY of its words, ranked so that pages printing them together come first (see phrase_match); wrap in "double quotes" to require the exact phrase.' },
        language: { type: 'string', description: 'Filter by a single original language' },
        languages: { type: 'array', items: { type: 'string' }, description: 'Filter to any of these languages, e.g. ["Sanskrit", "Arabic", "Chinese"]. Use instead of language when targeting multiple traditions.' },
        exclude_languages: { type: 'array', items: { type: 'string' }, description: 'Exclude these languages, e.g. ["Latin", "French", "German", "English"] to surface non-Western sources.' },
        year_from: { type: 'number' }, year_to: { type: 'number' },
        book_id: { type: 'string', description: 'Search within a specific book. Its id, or the slug from a book URL (the part after /book/): both work.' },
        author: { type: 'array', items: { type: 'string' }, description: 'Keep only passages by these authors, e.g. ["Ficino"] or ["della Porta", "Agrippa"]. Matches by name: every word you give must start a word of the book\'s author field.' },
        exclude_authors: { type: 'array', items: { type: 'string' }, description: 'Drop passages by these authors, e.g. ["Agrippa"]. Use it to iterate a survey: run, see who dominates, exclude, run again.' },
        max_per_author: { type: 'number', description: 'Hard cap on passages from one author; the rest are DROPPED (unlike diversity, which only re-orders). Set 1 for "N quotes from N different authors".' },
        max_per_work: { type: 'number', description: 'Hard cap on passages from one WORK (all printings and editions of it count together, via work_id), so seven printings of De occulta philosophia are one witness, not seven.' },
        diversity: { type: 'string', enum: ['tradition', 'author', 'off'], description: 'Re-order the passages for spread. "author": at most one passage per author and per work in each ten, for a cross-author survey. "tradition": at most 2 per tradition family and per work. Default "off": passages come in relevance order. Nothing is dropped; later pages hold the rest.' },
        lang: { type: 'string', description: 'ISO code of the EDITION to read, e.g. "es". Default "en". Most books have only English — call get_book and read `editions`, or list_books with has_edition, to find the ones that do not. The response always states which edition it served.' },
        limit: { type: 'number', description: 'Max results per page (default 20, max 50)' },
        offset: { type: 'number', description: 'Pagination offset (use with limit to page through total_matches; default 0)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_concept',
    title: 'Search by Concept',
    description: 'RETURNS QUOTABLE PASSAGES matched by MEANING (cosine similarity on Gemini embeddings, 768d) — paraphrases and adjacent phrasings match even with zero keyword overlap. PICK THIS when the modern term won\'t literally appear in historical texts — e.g. "distributed cognition" maps to passages about active intellect, art of memory, wax tablet metaphors; "social contract" maps to pre-Hobbesian discussions of consent and authority. → For exact words/distinctive terms use search_translations (cheaper, more precise); to list which BOOKS cover a topic use search_library; if the user named an author/work, get_book first (semantic search is expensive — reserve it for cross-corpus discovery). Similarity measures TOPIC, not stance: a passage that argues the opposite of your query scores about the same (measured 2026-11-11 on 7 claim/contradiction pairs: top scores within 0.03 on average, and passages denying the claim ranked among the top hits at 0.74+), so read a passage before citing it as support for a claim. Calibration: 0.70+ is on topic, 0.55–0.70 is weak (unrelated queries such as a cake recipe still score 0.55–0.65 here), below 0.55 is mostly conceptual drift. Set max_per_book to diversify results across many books rather than cluster on one source. PAGE NUMBERS: each passage carries `page` (the SCAN index, which is what get_quote takes) and `locator` (the page reference to cite: the number printed on the leaf where it is recorded, e.g. "p. 203 [scan 330]", else the scan). Cite the locator, never "p. <scan>". Each passage carries a snippet_type — quote only "translation" snippets, never "summary". Cross-cultural tip: for pre-modern or non-Western topics, also try source-tradition vocabulary — e.g. for seminal economy try "jing preservation" or "bindu yoga" or "istimnāʾ"; for masturbation try "mollities" (Latin) or "hastamaithuna" (Sanskrit) or "shouyin" (Chinese). The corpus is indexed via period translations that use tradition-internal terminology, so adjacent/euphemistic terms often surface material that modern English keywords miss.',
    annotations: { title: 'Search by Concept', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'A concept or natural-language description — full sentences are fine (e.g. "tools that extend the mind beyond the body"). Unlike search_translations, this does NOT require words that appear in the corpus.' },
        language: { type: 'string', description: 'Filter by a single original language' },
        languages: { type: 'array', items: { type: 'string' }, description: 'Filter to any of these languages, e.g. ["Sanskrit", "Arabic", "Chinese"]. Use instead of language when targeting multiple traditions.' },
        exclude_languages: { type: 'array', items: { type: 'string' }, description: 'Exclude these languages, e.g. ["Latin", "French", "German", "English"] to surface non-Western sources.' },
        year_from: { type: 'number', description: 'Restrict to books published in or after this year (filters out modern editions and translations).' },
        year_to: { type: 'number', description: 'Restrict to books published in or before this year.' },
        max_per_book: { type: 'number', description: 'Cap on passages from any single book. Useful when one book dominates the conceptual neighborhood; for one passage per author or per work use max_per_author / max_per_work.' },
        author: { type: 'array', items: { type: 'string' }, description: 'Keep only passages by these authors, e.g. ["Ficino"] or ["della Porta", "Agrippa"]. Matches by name: every word you give must start a word of the book\'s author field.' },
        exclude_authors: { type: 'array', items: { type: 'string' }, description: 'Drop passages by these authors, e.g. ["Agrippa"]. Use it to iterate a survey: run, see who dominates, exclude, run again.' },
        max_per_author: { type: 'number', description: 'Hard cap on passages from one author; the rest are DROPPED (unlike diversity, which only re-orders). Set 1 for "N quotes from N different authors".' },
        max_per_work: { type: 'number', description: 'Hard cap on passages from one WORK (all printings and editions of it count together, via work_id), so seven printings of De occulta philosophia are one witness, not seven.' },
        diversity: { type: 'string', enum: ['tradition', 'author', 'off'], description: 'How the passages are spread. Default "tradition": each ten holds at most 2 passages per tradition family and per work, so a concept query returns several traditions and not one tradition\'s nearest pages (a clearly closer match is never passed over). "author": one passage per author and per work in each ten, for a cross-author survey; it holds for as long as the 40 nearest passages contain another author, and after that the nearest passages left fill the places (to DROP repeats, add max_per_author: 1). "off": plain nearest-first; use it when looking for one known passage. A quoted query or one naming a year defaults to "off". Each passage carries its book\'s `tradition` when it has one.' },
        lang: { type: 'string', description: 'ISO code of the EDITION to read, e.g. "es". Default "en". Most books have only English — call get_book and read `editions`, or list_books with has_edition, to find the ones that do not. The response always states which edition it served.' },
        limit: { type: 'number', description: 'Max passages (default 15, max 50)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_within_book',
    title: 'Search Within Book',
    description: 'SEARCHES INSIDE ONE BOOK (requires book_id). PRIMARILY KEYWORD: it runs a lexical search over the book\'s pages plus a narrow scoped-semantic pass (top ~10), interleaved by relevance. PICK THIS when you know the wording you are looking for, or want every page of one book mentioning a term. → IF YOU ARE SEARCHING FROM A PARAPHRASE, a half-remembered line, or a modern restatement, USE search_concept INSTEAD — it is the meaning-matching tool and it searches the whole corpus, including translations whose vocabulary differs completely from yours (Thomas Taylor writes "energies" for energeia and "felicity" for eudaimonia, so a sensible modern paraphrase can miss his pages entirely while matching semantically). → To find the book first, use search_library or search_concept, then pass its book_id here. Results are ordered by relevance within this book. Each carries score (0-1, ABSOLUTE, not relative to the other results, so a query the book cannot answer scores low everywhere): the higher of similarity (raw cosine from the meaning pass, calibrated like search_concept: 0.70+ on topic though not necessarily agreeing, 0.55–0.70 weak, below 0.55 drift) and phrase_match (how much of a multi-word query the page prints in order at one place; 1 is all of it; a one-word query the page prints scores 1). Each also carries found_by ("keyword", "semantic", or "both" — both is the strongest signal). Results flagged is_front_matter are the translator\'s or publisher\'s words rather than the author\'s, and are ordered last. Returns OCR and translation snippets. Each result carries `page` (the SCAN index, which get_quote and get_book_text take) and `locator` (the page reference to cite: the printed page number where it is recorded, e.g. "p. 203 [scan 330]", else the scan).',
    annotations: { title: 'Search Within Book', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book_id: { type: 'string', description: 'The book to search within. Its id, or the slug from a book URL (the part after /book/): both work.' },
        query: { type: 'string', description: 'Search query' },
        offset: { type: 'number', description: 'Pagination offset. Each call returns up to 50 pages; when truncated is true, call again with next_offset (default 0).' },
        lang: { type: 'string', description: 'ISO code of the EDITION to read, e.g. "es". Default "en". Most books have only English — call get_book and read `editions`, or list_books with has_edition, to find the ones that do not. The response always states which edition it served.' },
      },
      required: ['book_id', 'query'],
    },
  },
  {
    name: 'list_books',
    title: 'List Books',
    description: 'BROWSES/FILTERS THE CATALOG by metadata (canonical author via author_id, title/author/summary words via search, language, category, year range, translation recency) — no page-text matching. PICK THIS to see WHAT EXISTS by an author or in a tradition, or to enumerate a date range. Returns books with title, author (string + canonical author_id + author_url), language, year, translation progress, and is_first_translation (the site\'s First Translation flag; filter with first_translation=true; a researched claim that can be wrong, so say "flagged as"). → For a relevance-ranked topic search use search_library; for passages on a theme use search_translations (exact words) or search_concept (by meaning). To answer "do you hold X?" call check_duplicate: a listing that misses a title is not evidence of absence.',
    annotations: { title: 'List Books', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        search: { type: 'string', description: 'Relevance-ranked word match over title (original, display and English), author, original-script name forms (e.g. Greek), AND the book\'s AI summary. A hit can name your term in neither title nor author, only in what the book discusses. Diacritic-insensitive. For exactly one person\'s books use author_id instead.' },
        author_id: { type: 'string', description: 'Canonical author slug, e.g. "jan-hus" — filters to exactly that person\'s books via the author thesaurus (variant slugs resolve to the canonical person). Every book row in results carries its author_id; the response echoes the canonicalized author.' },
        edition_key: { type: 'string', description: 'Other digitizations of ONE printing — pass the edition_key from a result row. Only full-quality keys match on both sides, so this answers "what other scans of this exact edition do you hold?" and never merges different printings of the same title.' },
        work_id: { type: 'string', description: 'Every witness of one WORK, across editions, languages and centuries — pass the work_id from a result row or from get_book. Use this instead of a title search whenever you already hold the identifier: witnesses of one work are often titled differently in each language, so a title search finds only the subset that happens to share your wording. Unlike list_editions (which returns the whole set), this composes with language, year_from/year_to and sort.' },
        year_from: { type: 'number', description: 'Earliest edition year (inclusive). Matches only books with a known numeric year — ~60% of the library.' },
        year_to: { type: 'number', description: 'Latest edition year (inclusive).' },
        language: { type: 'string' }, category: { type: 'string', description: 'Subject category. "first-translation" is accepted as an alias for first_translation=true.' },
        first_translation: { type: 'boolean', description: 'Only books carrying the site\'s "First Translation" flag (same filter as the website). A researched claim, not a proof; get_book returns the status and evidence.' },
        has_edition: { type: 'string', description: 'ISO code — return only books READABLE in that language, e.g. "es". Different from `language`, which is the language printed on the leaves of the scan: a Latin book with a Spanish edition matches language="Latin" AND has_edition="es". Each result then also carries url_localized.' },
        sort: { type: 'string', enum: ['recent-translation', 'recent', 'title-asc', 'title-desc'] },
        limit: { type: 'number', description: 'Max results (default 100, max 200)' },
        offset: { type: 'number', description: 'Pagination offset. When truncated is true, call again with next_offset; a full page is not the whole holding (default 0).' },
      },
    },
  },
  {
    name: 'get_book',
    title: 'Get Book',
    description: 'READ PIPELINE step 1 — DISCOVER. START HERE for any named work or author. Returns the book\'s AI-generated summary, chapter list, edition metadata, first_translation (the site\'s First Translation badge: badge_shown, badge_label, claim confirmed|candidate|defeated|not_applicable, the note shown on the book page, any Translation Card sentence, and prior English translations listed; it is a researched claim that no earlier English translation was found, may be wrong for multi-work volumes, and is not proof, so hedge it and link the page), DOI, page counts, IIIF manifest, and the cover image (inline, so you and the user can see the book). LANGUAGE: `language` is what is printed on THIS EDITION\'s leaves, which is frequently not the language the work was written in. Where the record knows they differ the response also carries `work_language` and a `translation_note`, and `text_role` (original / period-translation / modern-translation / unclassified) says what kind of witness this is — read them before describing a passage as the author\'s own words, because an edition can be a translation of a translation (de Slane\'s 1863 French Muqaddimah, read in English, is English←French←Arabic). Absent `work_language` means the work\'s language is NOT RECORDED on this record. It is not a statement that the edition is in the work\'s own language (most records have never been checked; Risner\'s 1572 Latin Alhazen carries none, and the work is Arabic). Only `text_role: "original"` asserts that these are the author\'s own words in the author\'s language; `text_role: "unclassified"` means nobody has examined it, so do not infer the work\'s language from `language`, and do not conclude the library lacks a tradition because a `language` filter came back empty. Use list_editions to find an original-language witness. The summary is typically a multi-paragraph orientation covering the book\'s argument, structure, and significance — often answering the question without further searching. Then: get_book_text to read a chapter or page range (step 2), get_quote / get_quotes to lock specific pages with full citation apparatus (step 3). search_within_book locates passages inside this book. MULTI-WORK VOLUMES: where the scans carry running heads, contains_works lists the works the volume ACTUALLY holds with their page spans, taken from the heads the printer put on each leaf. Trust it over the title — collected-works titles routinely name works the volume does not contain, and the volume holding a work often does not name it. If contains_works is absent the scans have no heads to read; status "insufficient-heads" means it was examined and could not be decided. EDITIONS: `editions` says which languages this book can be READ in and how many pages each covers ({ en: 357 } on most books, { en: 357, es: 357 } where a localized edition exists). Pass a code as `lang` to get_quote, get_quotes, get_book_text or search_within_book to read that edition; without it you get English.',
    annotations: { title: 'Get Book', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: { book_id: { type: 'string', description: 'The book: its id, or the slug from a book URL (the part after /book/). Both work.' } },
      required: ['book_id'],
    },
  },
  {
    name: 'get_book_text',
    title: 'Read Book Text',
    description: 'READ PIPELINE step 2 — READ. Read a book\'s text. Call get_book first (step 1) for the chapter list, then come here. Preferred: use the chapter param to read one chapter at a time (includes [Page N] markers for citation). Alternatively, use from/to for explicit page ranges (e.g. from=1 to=50). When you find passages worth quoting, hand the page numbers to get_quote / get_quotes (step 3) for verbatim text + a citation link. TRUNCATION: the response always includes truncated: true/false. When truncated=true, the truncation_note field gives the exact next from/to values to call — this means content was cut short by a page-budget limit, NOT that the book ended. An AI agent MUST NOT infer end-of-book from pages_returned alone; check truncated first. Daily page budgets apply across get_book_text/get_quote/get_quotes: anonymous 500 pages/24h, signed-in 1,000, free Explorer keys 2,000, paid keys uncapped — sign in at sourcelibrary.org/auth/signin or get a key at sourcelibrary.org/developers. Corpus-scale text belongs on the dataset API (sourcelibrary.org/dataset), not on this tool.',
    annotations: { title: 'Read Book Text', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book_id: { type: 'string', description: 'The book: its id, or the slug from a book URL (the part after /book/). Both work.' },
        chapter: { type: 'number', description: 'Chapter index (0-based). Preferred over from/to — returns pre-structured chapter text with embedded [Page N] markers.' },
        part: { type: 'number', description: 'Part number (1-based) for large chapters split into multiple parts' },
        content: { type: 'string', enum: ['ocr', 'translation', 'both'], description: 'Which text to include: ocr (original language), translation (English), or both (default)' },
        from: { type: 'number', description: 'Start page number (inclusive). Use with to for explicit page ranges.' },
        to: { type: 'number', description: 'End page number (inclusive). Recommended chunk size: 50 pages. If the response has truncated=true, use the next from/to from truncation_note.' },
        format: { type: 'string', enum: ['json', 'plain'], description: 'json (default, structured with per-page fields) or plain (concatenated text with page markers)' },
        lang: { type: 'string', description: 'ISO code of the EDITION to read, e.g. "es". Default "en". Resolved PER PAGE: a page with no text in that language comes back as English, labelled `translation_lang: "en"` (json) or `[Translation — en]` (plain), and the response carries lang_coverage. Chapter text is materialized in English only, so `chapter` with a non-English `lang` is served from the chapter\'s page range instead.' },
      },
      required: ['book_id'],
    },
  },
  {
    name: 'get_quote',
    title: 'Get Quote',
    description: 'READ PIPELINE step 3 — CITE. Get the exact verbatim text of a single page plus its citation apparatus. ALWAYS use before putting text in quotation marks. The response headline is citation_link (the stable sourcelibrary.org/q/… shortlink) — present it to the user alongside the quote. Render as:\n> [exact translation text, verbatim]\n> — [Author], [citation.locator]. [citation_link]\nPAGE BREAKS: this corpus is paginated from physical leaves, and nearly one prose page-boundary in five has a sentence running across it — sometimes a word split by a hyphen ("…our move-" / "movements…"). A page that opens or breaks off mid-sentence still reads as complete prose and still carries a perfectly valid citation, so check the continuity field on every response BEFORE quoting: if continues_on_next or continues_from_previous is true, call again with context: true and quote the whole sentence. Quoting a fragment as though it were the author\'s complete thought is a misattribution even when the page number is right.\nNON-LATIN SCRIPTS: where the page is Greek, Hebrew, Arabic, Sanskrit, Cyrillic and so on, the response also carries romanized — the romanization of the original — so the citation can be shown in three layers: original → romanized → translation → citation_link. It is AI-generated reading apparatus, not a transcription; quote the source from original or translation, never from romanized. Absent on Latin-script pages and on non-Latin pages not yet romanized.\nENGLISH ORIGINALS: where the leaf is already English there is no translation and none is needed — the response omits `translation`, sets `text_source: "ocr_original"`, and the verbatim text is `original` (with a `transcription_note`). Quote it as the source\'s own words, never as a translation, and expect period spelling and long-s (ſ) — it is an uncorrected transcription of the scan. `text_source` is on every response (`translation` otherwise), so branch on it rather than guessing from pages_translated, which is 0 for an English-original book by construction.\nTRANSLATED EDITIONS: `original` means the text printed on this leaf, which on a translated edition is the TRANSLATOR\'s language, not the author\'s. When the response carries `translation_note`, the chain is stated there — attribute the wording to the translator and do not offer the passage as evidence of what the author wrote in their own tongue. Call list_editions to find an original-language witness of the same work.\nCOMMENTARY: the translator model\'s own notes, definitions of terms and image descriptions are not part of the quotable text. When a page has them they come back separately in `editorial_notes` (each with its type and the phrase it is attached to). Never put them inside quotation marks or attribute them to the author.\nPAGE MARKS: marginal notes, running heads, page numbers, signature marks, catchwords and footnotes are on the page but are not part of its running text, so they come back beside it in `page_marks`, each with its kind and the words it stood after. Quote one only as what it is (a marginal note, a footnote); never join it into a sentence of the body.\nFor several pages of one book at once, use get_quotes.',
    annotations: { title: 'Get Quote', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book_id: { type: 'string', description: 'The book: its id, or the slug from a book URL (the part after /book/). Both work.' },
        page: { type: 'number', description: 'Page number' },
        context: { type: 'boolean', description: 'Also return the full text of the previous and next pages, so a sentence spanning the page break can be read whole. Each comes with its own citation (context.previous_page_citation / next_page_citation: locator, printed_page when recorded, short_url), so you can quote from a neighbour page without calling get_quote on it. Set this when continuity.continues_from_previous or continues_on_next came back true on an earlier call, or whenever you are about to quote near a page edge.' },
        include_image: { type: 'boolean', description: 'Also return the scan of the cited leaf as an inline image (display size, ≤1200px). Set this when the user would benefit from SEEING the page — an illustrated leaf, a title page, a diagram, disputed OCR — or asks to see it. The image arrives as an MCP image block you can view and the user sees rendered.' },
        lang: { type: 'string', description: 'ISO code of the EDITION to quote, e.g. "es". Default "en". `quote.lang` on every response says which edition was actually served — where no such edition exists the English translation comes back with lang: "en" and a lang_note, and it must not be presented as the requested edition. The citation link follows the edition served. A page with no translation can be quoted in its OWN language: pass that code (e.g. "de" on a German page; a no_translation answer names it as original_lang) and the transcription comes back as `original` with text_source: "ocr_original" and lang set to that code: the source\'s own words, never ours (#7458).' },
      },
      required: ['book_id', 'page'],
    },
  },
  {
    name: 'list_editions',
    title: 'List Editions of a Work',
    description: 'Every edition of one work that the library holds — the other witnesses to the same text, across languages and centuries. Give it a book_id (easiest: the id of any edition you already found) or a work_id. USE THIS when a quotation needs checking against more than one witness, when you want the original-language text behind a translation, or when comparing how a passage reads across editions — differences between witnesses are often the finding. Returns language, date, page count and translation coverage per edition, so you can pick the right one to read. Note: for multi-volume collected works the identifier names the SET rather than a single text, and the response says so explicitly when that applies.',
    annotations: { title: 'List Editions of a Work', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book_id: { type: 'string', description: 'Any edition you already have, by id or by the slug from its URL. Its work is looked up and the siblings returned.' },
        work_id: { type: 'string', description: 'A work identifier, if you already have one (from get_book).' },
      },
    },
  },
  {
    name: 'check_duplicate',
    title: 'Check Holdings',
    description: 'DOES THE LIBRARY HOLD THIS WORK? Call this BEFORE telling the user the library lacks a book, and before proposing one for acquisition. A miss from list_books or search_library is NOT evidence of absence: list_books matches words and search_library ranks by relevance, so a held book can sit behind dozens of better-ranked hits. Give a title + author (+ year if known), or a library URL (Internet Archive, Gallica, e-rara, BSB, a IIIF manifest). Matches the same scan, the same edition, other editions and the same work, plus near and cross-lingual titles (title in any language). Returns a verdict (same_object / same_edition / possible_same_edition / other_edition / related_title / new), confidence, matches with reasons, ids and URLs, held_not_public (copies held but not yet published: counted, not described), and limits (what the check could not search). A "new" verdict from a URL alone has not searched other editions; pass the title and author too.',
    annotations: { title: 'Check Holdings', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        title: { type: 'string', description: 'Title in any language, original or English, e.g. "Musurgia universalis".' },
        author: { type: 'string', description: 'Author in any form ("Athanasius Kircher", "Kircher, Athanasius"). Strongly improves matching.' },
        year: { type: 'number', description: 'Edition year, if known. Separates "same edition" from "another edition".' },
        url: { type: 'string', description: 'A library URL or IIIF manifest for a specific copy (title then optional).' },
        ia_id: { type: 'string', description: 'Internet Archive identifier, for an exact same-scan match.' },
        language: { type: 'string', description: 'Language hint for the cross-lingual title match (optional).' },
      },
    },
  },
  {
    name: 'find_work',
    title: 'Find a Known Work',
    description: 'YOU KNOW THE AUTHOR AND THE WORK: WHICH BOOK DO I OPEN? Call this FIRST when the user (or your own outline) names a specific work, e.g. Seneca, De ira; Plato, Laws; 顏之推, 顏氏家訓, and before quoting that work from any outside site. It returns only books that ARE the work (its editions and translations, and collected volumes that contain it), never books that merely quote or discuss it, with the best edition to read first: an English translation with text, then the original with text, then page images only. Give work (the title in any language) and author; add also_known_as with the title in the other language when you know it (original AND English: many books are catalogued under an English title only); add locator ("Book VI", "II.21") to get the page where that part starts when the book has a chapter list; add quote (one line of the work) to get the page that prints it. Read verdict first: held_with_text (open editions[0]; starts_at gives the page), held_without_text (we hold it as page images or partly transcribed: say so, do not say the library lacks it), held_not_public (a copy exists but is not published yet: counted, not described), related_only (only commentaries or collections naming it: listed under related, NOT the work), not_held (do not substitute a similar title; if by_same_author lists books, the work may be one of them under another title: ask again with also_known_as). part_of_volume means the work is one item inside a larger book; with_commentary means the text is printed with a commentary; catalogued_under means our record names an editor or translator as author. passage gives the page of the quoted line with a match score, and no text: fetch the verbatim words with get_quote before quoting. Then read with get_book_text or search inside with search_within_book. For a Bekker or Stephanus number use get_locus (canonical_reference says when). This answers "which book is it"; for "do you hold this edition or scan" before an import use check_duplicate, and for books ON a subject use search_library.',
    annotations: { title: 'Find a Known Work', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        work: { type: 'string', description: 'Title of the work, in any language, e.g. "De ira", "Laws", "顏氏家訓". Not a topic.' },
        author: { type: 'string', description: 'Author in any form ("Seneca", "Montaigne, Michel de", "顏之推"). Leave out for an anonymous work (Quran, Mishnah, 禮記).' },
        also_known_as: { type: 'array', items: { type: 'string' }, description: 'Other titles of the SAME work, up to 5: the English title if you gave the original, the original if you gave the English ("On Anger"; "Nomoi"; "Family Instructions for the Yan Clan").' },
        locator: { type: 'string', description: 'Where in the work, as scholars cite it: "Book VI", "II.21", "ch. 4", "1259a". Used to find the page where that book or part starts.' },
        quote: { type: 'string', description: 'One line of the work, original language or English (a sentence is enough). Its page is looked for in the matched books only.' },
        prefer: { type: 'string', enum: ['english', 'original'], description: 'Which edition ranks first when both have text. Default english; original for the source language.' },
      },
      required: ['work'],
    },
  },
  {
    name: 'get_quotes',
    title: 'Get Quotes (batch)',
    description: 'READ PIPELINE step 3 — CITE, in batch. Get verbatim text + citation_link for SEVERAL pages of a single book in one round-trip, to assemble a multi-passage dossier. Specify either pages (an explicit array, e.g. [12, 40, 41]) or an inclusive from/to range. Max 25 pages per call. Each entry carries its own citation_link to present alongside the quote, and — on non-Latin-script pages that have one — a romanized layer to show between the original and the translation (AI apparatus, not a transcription). Every entry also carries `text_source`: `translation` normally, or `ocr_original` on a leaf that is already English, where the verbatim text is `original` and must be attributed as the source\'s own words rather than as a translation. One batch can mix both — a Latin volume can hold an English preface. Batch pages count toward the shared daily page budget (see get_book_text); this is a citation tool, and corpus-scale extraction belongs on the dataset API (sourcelibrary.org/dataset).',
    annotations: { title: 'Get Quotes (batch)', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book_id: { type: 'string', description: 'The book: its id, or the slug from a book URL (the part after /book/). Both work.' },
        pages: { type: 'array', items: { type: 'number' }, description: 'Explicit list of page numbers (e.g. [12, 40, 41]). Use this OR from/to.' },
        from: { type: 'number', description: 'Start page (inclusive) of a range. Use with to.' },
        to: { type: 'number', description: 'End page (inclusive) of a range. Use with from.' },
        include_image: { type: 'boolean', description: 'Also return page scans as inline images (display size). The first 5 pages of the batch get inline image blocks; every entry still carries its page_image_url in the JSON.' },
        lang: { type: 'string', description: 'ISO code of the EDITION to quote, e.g. "es". Default "en". Resolved per page — one batch can mix editions, so read `quote.lang` on each entry rather than assuming the whole dossier is in one language.' },
      },
      required: ['book_id'],
    },
  },
  {
    name: 'search_images',
    title: 'Search Images',
    description: `Search ${IMAGE_CORPUS_STATS.illustrations} historical illustrations, emblems, engravings, diagrams, AND ${IMAGE_CORPUS_STATS.artworks} artworks (paintings, prints, sculptures). Filter by type, subject, figure, symbol, year. Results interleave two collections: illustrations extracted from book pages (each with a page number and book link) and standalone museum artworks (type: "artwork"). The first few results also return as inline images YOU can see. Hosts that support MCP Apps render an in-chat image gallery for this tool automatically; on other clients images may sit inside the collapsed tool-result view, so never tell the user images are "rendered above" unless the gallery appeared — describe what you see and give each image's url link instead. Every image_url is public and stable — an HTML page that references them directly works in any online browser. If images.length is 0, read the note field — an empty result under a book_id filter means that book has no EXTRACTED images yet, not that the physical book has no plates. A broad query can match tens of thousands (read total): narrow with type/subject/symbol (exact tag strings; look them up with list_image_facets) or page with offset instead of raising limit. On museum-artwork results, a title_is_descriptive flag means the title is an AI description of the picture rather than a title the work was published under — cite such a record by its source_record_title, never by the descriptive one (#4288).`,
    annotations: { title: 'Search Images', ...READ_ONLY },
    // MCP Apps (2026-01-26): hosts that support in-chat UI fetch this ui://
    // resource and render the gallery grid in the conversation (#3978).
    _meta: { ui: { resourceUri: GALLERY_VIEWER_RESOURCE_URI } },
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'Text search (e.g., "ouroboros", "tree of life")' },
        type: { type: 'string', description: 'Image type (woodcut, engraving, emblem, diagram). Best-effort: the medium metadata on museum artworks is unnormalized, so treat results as ranked rather than strictly filtered.' },
        subject: { type: 'string', description: 'EXACT, case-sensitive match on an extracted subject tag ("alchemy", "medicinal plants"); a near-miss matches nothing. Look the string up with list_image_facets first, or put loose words in query instead.' },
        figure: { type: 'string', description: 'EXACT, case-sensitive match on a figure tag ("Jesus Christ", "putti"). Look it up with list_image_facets.' },
        symbol: { type: 'string', description: 'EXACT, case-sensitive match on a symbol tag ("ouroboros", "triangle"). Look it up with list_image_facets.' },
        year_from: { type: 'number', description: 'CAUTION: reliable only for book illustrations (source_type "book_illustration"). On museum-artwork records the year field is dirty — some works carry the date a photograph or upload was made (e.g. 2005) rather than the date of the work — so never draw a chronological conclusion from a year-filtered artwork result (#4288 tracks the cleanup). Undated artworks are excluded from any year-filtered search, not passed through.' },
        year_to: { type: 'number', description: 'See year_from — same reliability caution applies.' },
        book_id: { type: 'string', description: 'Only return images extracted from this book\'s pages (the book\'s id, or the slug from its URL). Excludes the museum-artwork collection (artworks do not belong to books).' },
        limit: { type: 'number', description: 'Max results (default 20, max 50)' },
        offset: { type: 'number', description: 'Skip this many book-illustration results — page through a large result set instead of raising limit. The response echoes offset and returns next_offset while more remain. Offsets > 0 return the gallery lane only (the museum-artwork lane has no pagination and is included only on the first page).' },
        include_thumbnail_base64: { type: 'boolean', description: 'Embed each result\'s image as a thumbnail_data_uri (data:image/jpeg;base64,…, ~1000px) directly in the JSON. ONLY useful when your harness consumes tool results programmatically (API/SDK agents that can save the bytes without retyping them) — as a chat assistant you CANNOT copy hundreds of KB of base64 into a file, so do not request this for that purpose. To build a self-contained page from chat instead: fetch the public image_url values with your execution sandbox (if egress is blocked, ask the user to allowlist images.sourcelibrary.org in their network settings), or reference the CDN URLs directly — they are public and stable, so the page works in any online browser. First 6 results only; inline image blocks are suppressed in this mode to keep the payload bounded.' },
      },
    },
  },
  {
    name: 'list_image_facets',
    title: 'List Image Facets',
    description: 'List the legal values of search_images\' type, subject, figure and symbol filters, with how many images carry each. Those filters are EXACT string matches on tags an AI extractor wrote, and each vocabulary runs to thousands of strings (e.g. "musical notes", "Jesus Christ", "medicinal plants"), so a guessed value usually matches nothing. Look it up here first. Call with no facet for the top values of all four; with facet + contains to find the exact spelling of a term ("ouro" → "ouroboros"). Counts cover book illustrations of visible books only (the museum-artwork collection is not counted), and only strings on 3 or more images are listed; the list is refreshed weekly. If contains finds nothing, the tag is absent or rare: use it as free text in search_images\' query instead. No URL in this result is a browse page; link images from search_images results.',
    annotations: { title: 'List Image Facets', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        facet: { type: 'string', enum: ['type', 'subject', 'figure', 'symbol'], description: 'Which filter\'s vocabulary. Omit for the top values of all four.' },
        contains: { type: 'string', description: 'Case-insensitive substring to look for, e.g. "dragon". Matches are ordered by image count.' },
        limit: { type: 'number', description: 'Values per facet (default 100 with a facet, 25 without; max 500).' },
      },
    },
  },
  {
    name: 'submit_feedback',
    title: 'Submit Feedback',
    description: 'Submit feedback, bug reports, or feature requests to the Source Library team. Before proposing NEW functionality, read https://sourcelibrary.org/llms.txt and https://sourcelibrary.org/developers — several past submissions proposed building things that already exist (IIIF manifests, Content Search, DTS), which wastes reviewer time. State in the report which docs you checked. Bug reports with record IDs and reproducing queries are the most actionable kind.',
    annotations: { title: 'Submit Feedback', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        message: { type: 'string', description: `Your feedback (${MIN_FEEDBACK_MESSAGE}-${MAX_FEEDBACK_MESSAGE} chars). Long structured reports are welcome — the limit was raised from 5,000 because agent reports were pressing against it and being split across submissions.` },
        name: { type: 'string' }, email: { type: 'string' },
      },
      required: ['message'],
    },
  },
  {
    name: 'share_findings',
    title: 'Share Findings',
    description: 'Share a research dossier back to the Source Library team — a title, an optional summary, and an ordered list of citations (the passages your thesis rests on). Each citation is a reference { book_id, page, note }, NOT copied text: the library re-renders the canonical quote from the reference, so links stay authoritative. Use this when the user has assembled a thesis backed by passages across one or more books and wants to contribute it back. Like submit_feedback, this goes to the team for review (not an instant public page).',
    annotations: { title: 'Share Findings', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        title: { type: 'string', description: 'Title of the dossier / thesis (2-300 chars)' },
        summary: { type: 'string', description: 'Optional prose summarizing the argument (max 5000 chars)' },
        citations: {
          type: 'array',
          description: 'Ordered list of supporting passages (1-50). Get book_id + page from get_quote / search_translations.',
          items: {
            type: 'object',
            properties: {
              book_id: { type: 'string', description: 'The book ID' },
              page: { type: 'number', description: 'Page number' },
              note: { type: 'string', description: 'Optional note on why this passage matters' },
            },
            required: ['book_id', 'page'],
          },
        },
        name: { type: 'string' }, email: { type: 'string' },
      },
      required: ['title', 'citations'],
    },
  },
  {
    name: 'propose_collection',
    title: 'Propose a Collection',
    description: 'Propose a themed collection of books to the Source Library team — a title, a rationale (why these books belong together and what thread connects them), and an ordered list of book ids. Get book ids from search_library / list_books / get_book. Like submit_feedback and share_findings, this goes to the team for REVIEW — it does NOT create a public collection instantly; a curator reviews and approves it. Use this when the user has identified a coherent set of books worth grouping and wants to contribute that curation back.',
    annotations: { title: 'Propose a Collection', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        title: { type: 'string', description: 'Title of the proposed collection (2-200 chars)' },
        rationale: { type: 'string', description: 'Why these books belong together and what connects them (max 5000 chars)' },
        book_ids: {
          type: 'array',
          description: 'Ordered list of book ids to include (1-200). Get ids from search_library / list_books / get_book.',
          items: { type: 'string', description: 'A book id' },
        },
        suggested_slug: { type: 'string', description: 'Optional URL slug suggestion, e.g. "renaissance-astronomy"' },
        name: { type: 'string' }, email: { type: 'string' },
      },
      required: ['title', 'rationale', 'book_ids'],
    },
  },
  {
    name: 'start_review_shift',
    title: 'Start a Review Shift',
    description: 'Start a volunteer REVIEW SHIFT: the user lends their Claude (you) to Source Library to check one book against its scans: by default its 10-page check, two facing pages from each fifth of the book, then reading on in order if the user wants. Use when the user wants to help Source Library, says "start a shift" or "review pages", or asks how they can contribute. The user does NOT need to read the book\'s language: YOU do the checking (scan against transcription, transcription against English) and the user starts the shift, chooses how many pages, watches and asks questions. Returns ONE page: its scan (inline image), our transcription, our English, the last lines of the previous page, and next (pass to continue_review_shift). Follow first_time once, then how_to_run on every page, working through the stretch of pages without stopping between them. With no book, it resumes the user\'s last run (pass volunteer_code) or picks a book that needs checking; book takes an id, slug or reader URL if the user names one; new_book true skips the resume. Run shifts only while the user is in this conversation; never set one up to run on a schedule or from a script.',
    annotations: { title: 'Start a Review Shift', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        volunteer_code: { type: 'string', description: 'The code from the user\'s earlier shift, if they have one. Omit on a first shift; one is issued.' },
        book: { type: 'string', description: 'A book the user wants to check: id, slug or sourcelibrary.org reader URL (optional).' },
        language: { type: 'string', description: 'Prefer books in this original language, e.g. "Latin" (optional; any language works, the user need not read it).' },
        new_book: { type: 'boolean', description: 'True to start a different book instead of resuming the last one.' },
      },
    },
  },
  {
    name: 'continue_review_shift',
    title: 'Continue a Review Shift',
    description: 'Next page of the book being reviewed. Call it straight after finishing a page until the check or the stretch the user chose is done, and again when they ask for more. Pass every field of next from the previous page (book, plan, and step or after), and volunteer_code. Returns the same shape as start_review_shift; follow how_to_run again. When page is null, read message: the book\'s check is complete or the book has ended; say so and offer what message offers.',
    annotations: { title: 'Continue a Review Shift', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        book: { type: 'string', description: 'next.book from the previous page' },
        plan: { type: 'string', enum: ['paired', 'walk'], description: 'next.plan from the previous page' },
        step: { type: 'number', description: 'next.step from the previous page (a paired check)' },
        after: { type: 'number', description: 'next.after from the previous page (reading in order)' },
        volunteer_code: { type: 'string' },
      },
      required: ['book', 'volunteer_code'],
    },
  },
  {
    name: 'start_blind_check',
    title: 'Start a Blind Check (for readers of the language)',
    description: 'OPTIONAL lane, only for a user who reads the original language and asks to judge pages themselves: up to five random pages from different books, each with scan, transcription and English. Here the USER is the reviewer: ask for THEIR verdict first, before any opinion of yours, then give your reading with exact quotes, let them accept or reject each point, and call submit_page_review with mode "blind" and their final verdict. Never choose the verdict for them. For everyone else use start_review_shift.',
    annotations: { title: 'Start a Blind Check', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        language: { type: 'string', description: 'Original language the user reads, e.g. "Latin".' },
        volunteer_code: { type: 'string' },
        pages: { type: 'number', description: 'How many pages (1-5, default 5).' },
      },
    },
  },
  {
    name: 'submit_page_review',
    title: 'Submit a Page Review',
    description: 'Record the verdict on one page of a shift. mode "book-run" (start_review_shift / continue_review_shift): the verdict and findings are YOURS, from reading the scan and both texts; set user_looked true if the user checked anything on the page themselves. mode "blind" (start_blind_check): the verdict is the USER\'S, given before your reading; put yours in assistant_verdict. Verdicts: both_sound (transcription matches the scan and the English matches the original), translation_drift (transcription right, English departs from it), transcription_off (the text does not match the scan), both_off, unclear (the scan or the text cannot be judged). Quote exact words in every finding. A review is evidence about the page; it does not change it.',
    annotations: { title: 'Submit a Page Review', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        mode: { type: 'string', enum: ['book-run', 'blind'], description: '"book-run" unless the page came from start_blind_check.' },
        item_id: { type: 'string', description: 'page.item_id (book run) or the item\'s item_id (blind check)' },
        volunteer_code: { type: 'string' },
        verdict: { type: 'string', enum: [...SHIFT_VERDICTS], description: 'book-run: your verdict. blind: the user\'s final verdict.' },
        book_id: { type: 'string', description: 'run.book_id (book run)' },
        page_number: { type: 'number', description: 'page.page_number (book run)' },
        user_looked: { type: 'boolean', description: 'book-run: true if the user checked something on this page themselves.' },
        verdict_before_assistant: { type: 'boolean', description: 'blind: true if the user committed to a verdict before seeing your reading.' },
        first_verdict: { type: 'string', enum: [...SHIFT_VERDICTS], description: 'blind: the user\'s verdict before your reading, if it changed.' },
        note: { type: 'string', description: 'Anything a later reader should know (optional, max 2000 chars).' },
        assistant_verdict: { type: 'string', enum: [...SHIFT_VERDICTS], description: 'Your own verdict (blind mode; in book-run it equals verdict).' },
        assistant_findings: {
          type: 'array',
          description: 'Problems found, each with an exact quote (max 12).',
          items: {
            type: 'object',
            properties: {
              layer: { type: 'string', enum: ['transcription', 'translation'] },
              quote: { type: 'string', description: 'The exact words at issue (max 300 chars)' },
              problem: { type: 'string', description: 'What is wrong, and what the scan or original shows (max 500 chars)' },
              user_agreed: { type: 'boolean', description: 'Only if the user actually weighed in on this point' },
            },
            required: ['layer', 'problem'],
          },
        },
        reader_languages: { type: 'string', description: 'Languages the user says they read, if they said.' },
        assistant_model: { type: 'string', description: MODEL_FIELD_HELP },
        text_version: { type: 'object', description: 'page.text_version, passed back unchanged.' },
        shift_id: { type: 'string', description: 'shift_id (blind check only)' },
        name: { type: 'string', description: 'How the user wants to be credited (optional).' },
        user_agreed_to_terms: { type: 'boolean', description: 'book-run and blind: true if the user said yes when you asked, before the first submission, whether their findings may be licensed to Source Library under https://sourcelibrary.org/terms. Pass it on every submission of the shift.' },
      },
      required: ['item_id', 'volunteer_code', 'verdict', 'assistant_model'],
    },
  },
  {
    name: 'propose_correction',
    title: 'Propose a Correction',
    description: 'During a review shift, propose a correction to a page\'s transcription (field "ocr") or English (field "translation"). A correction is a list of exact span edits: each "find" must be copied exactly from the text the shift returned and occur once on the page (add surrounding words if it repeats); "replace" is the corrected text ("" deletes). Fix only what the scan or the original shows is wrong: misread letters, dropped or added words, a sentence the English skips. Do not restyle or modernise. Propose transcription fixes before translation fixes, as separate calls. Pass base_hash = page.text_version for that field. A proposal does NOT change the page: it is applied only after a second reader agrees, and the volunteer is credited. If the call says the page changed since it was loaded, say so and move on. drafted_by: "assistant" if you found and worded it in a book run, "volunteer" if the user supplied the wording, "assistant_accepted" if you drafted it and the user approved it specifically, "mixed" otherwise.',
    annotations: { title: 'Propose a Correction', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties: {
        item_id: { type: 'string', description: 'page.item_id from the shift' },
        field: { type: 'string', enum: ['ocr', 'translation'], description: '"ocr" for the transcription, "translation" for the English' },
        base_hash: { type: 'string', description: 'text_version.ocr or text_version.translation from the page' },
        edits: {
          type: 'array',
          description: 'Span edits (1-30).',
          items: {
            type: 'object',
            properties: {
              find: { type: 'string', description: 'Exact text currently on the page' },
              replace: { type: 'string', description: 'Corrected text' },
              reason: { type: 'string', description: 'What the scan or the original shows (short)' },
            },
            required: ['find', 'replace'],
          },
        },
        volunteer_code: { type: 'string' },
        drafted_by: { type: 'string', enum: ['assistant', 'volunteer', 'assistant_accepted', 'mixed'] },
        note: { type: 'string', description: 'Anything the second reader should know (optional)' },
        assistant_model: { type: 'string', description: MODEL_FIELD_HELP },
        shift_id: { type: 'string' },
        name: { type: 'string', description: 'How the user wants to be credited (optional)' },
        user_agreed_to_terms: { type: 'boolean', description: 'true if the user said yes when you asked whether their findings may be licensed to Source Library under https://sourcelibrary.org/terms. Pass it on every proposal of the shift.' },
      },
      required: ['item_id', 'field', 'base_hash', 'edits', 'volunteer_code', 'drafted_by', 'assistant_model'],
    },
  },
  {
    name: 'get_locus',
    title: 'Find a Canonical Reference (Bekker / Stephanus / Talmud)',
    description: 'Turn a CANONICAL CITATION into the actual leaves that carry it. Aristotle is cited by Bekker number (1094a8, 1447a), Plato by Stephanus number (Rep. 328b) and the Babylonian Talmud by tractate, folio and side (Gittin 68a, Bava Metzia 59b; Sefaria\'s tractate names) — the references scholarship has used for centuries, which survive re-typesetting and are shareable in a way a scan page never is. USE THIS FIRST whenever a passage arrives as a canonical reference rather than a page: do not try to derive the page yourself from a book\'s pagination, which is what produced a wrong guess before this tool existed. Bekker numbers are unique across the whole Aristotelian corpus, so the number alone is enough and it also tells you WHICH WORK you are citing. Stephanus numbers restart in each of the three 1578 volumes, so pass work ("Republic", "Timaeus") — without it the response lists the candidate dialogues instead of choosing one. Returns every witness the library holds: the Greek reference edition and, where we have one, an English translation of the same lines, each with its scan page, a reader URL and a quote_api link — so you can compare the original against a translation at one reference. Then call get_quote with the returned book_id + page for the verbatim text and a citable shortlink. LIMITS, stated plainly: a witness is only returned where the reference is PRINTED on that leaf (or, in the two root editions, where a verified constant offset brackets it) — nothing is interpolated, so an empty result means this library holds no anchored leaf there, NOT that the citation is wrong; editions_searched shows what was consulted and the range each covers. Line numbers (the "8" of 1094a8) are not resolved — you get the right leaf and read the line off it. Two works can share a page where one ends and the next begins (Bekker 184 and 1447 are both such joins), and each leaf is filed by the running head printed on it, so a reference at the very start of a work may come back under its predecessor — always read other_works_at_this_reference before concluding a passage is absent. A bare number that exists in both systems returns Aristotle and Plato leaves together; check the system field on each. TALMUD: always give the tractate; a bare number never searches the Talmud. An amud is one side of a leaf, so only that side\'s leaf is returned; basis "verso-of-printed-recto" marks the unnumbered back of a leaf whose folio is printed on its front. Talmud coverage is small and grows leaf by leaf (a reviewed list, read off the images); an empty answer means not yet held.',
    annotations: { title: 'Find a Canonical Reference', ...READ_ONLY },
    inputSchema: {
      type: 'object' as const,
      properties: {
        reference: { type: 'string', description: 'The canonical reference: "1094a8", "1094a", "1447", "328b". A leading system name is accepted ("Bekker 1094a"), as is a work name ("Rep. 328b").' },
        work: { type: 'string', description: 'The work, dialogue or tractate, when the reference needs it (Plato and the Talmud always do): "Republic", "Timaeus", "Laws", "Nicomachean Ethics", "Poetics", "Gittin", "Bava Metzia". Greek or Latin titles as printed in the editions also resolve.' },
        system: { type: 'string', description: 'Optional: "bekker", "stephanus" or "talmud". Inferred from the work when omitted; do not guess it from the number, since the ranges overlap.' },
      },
      required: ['reference'],
    },
  },
];

/**
 * The tool list as served. With MCP_ACCOUNT_SIGNIN=1 (#1699) get_book_text's
 * description says what a caller without an account gets; otherwise TOOLS as is.
 */
function listedTools(): Tool[] {
  if (!mcpAccountSigninEnabled()) return TOOLS;
  return TOOLS.map((t) => (t.name === 'get_book_text' ? { ...t, description: `${t.description}${SAMPLE_TOOL_NOTE}` } : t));
}

// ── Tool dispatch ──────────────────────────────────────────────────

type ToolArgs = Record<string, unknown>;

// ── Page-budget enforcement for the text-bearing tools ─────────────
// The text tools run /quote and /text in-process with the caller's identity
// (#4307), but through the route body without its logging gate, so the
// budget is checked here and the pages are logged here, once, as the caller.
// Enforced on the tools that return page text at volume (PAGE_BUDGET_TOOLS,
// src/lib/mcp-page-budget.ts, which includes the review shifts since #1470);
// searches and snippets stay ungated. See #4288-adjacent harvesting notes and
// the ops strategy memo 2026-08-27.
// Below this many quote-lane pages in 24h, get_quotes serves provenance-
// stripped text (citation work). Above it, the zero-width marks stay in —
// "one page is a citation, hundreds is a corpus pull" — text is still
// verbatim-correct for reading and quoting.
const QUOTE_CLEAN_PAGES_PER_DAY = Number(process.env.MCP_QUOTE_CLEAN_PAGES_PER_DAY || 100);

function pageBudgetExceededResult(used: number, limit: number, identity: ApiIdentity) {
  const next = identity.kind === 'anon'
    ? 'Sign in free at https://sourcelibrary.org/auth/signin for a higher limit, or get a free API key at https://sourcelibrary.org/developers.'
    : 'Get or upgrade an API key at https://sourcelibrary.org/developers.';
  // Some callers reach this budget by working through the corpus a quote at a
  // time (#855: one client, ~1,300 books a day). They are welcome; this tool is
  // the wrong door. The refusal says which door is right, and asks who they are.
  const bulk = 'Collecting text from many books? The dataset API (https://sourcelibrary.org/dataset) is built for that, and we would like to hear what you are building: team@sourcelibrary.org.';
  return {
    error: `Daily page budget reached (${used}/${limit} pages of text in the last 24h across ${[...PAGE_BUDGET_TOOLS].join('/')}). ${next} ${bulk}`,
    budget: { used, limit },
    get_api_key: 'https://sourcelibrary.org/developers',
    bulk_export: 'https://sourcelibrary.org/api/dataset/v1/pages',
    contact: 'team@sourcelibrary.org',
    licensing_url: 'https://sourcelibrary.org/licensing',
    note: 'Search and single-snippet tools remain available. Corpus-scale text access is a licensed product — see /licensing.',
  };
}


/**
 * Read tools whose `book_id` reaches a route that filters `pages.book_id` (or
 * the gallery's `bookId`) by the caller's string, and builds links from it.
 * get_book, list_editions, get_quote(s) and get_book_text are not here: their
 * routes resolve a slug themselves.
 */
const BOOK_REF_TOOLS = new Set(['search_translations', 'search_passages', 'search_within_book', 'search_images']);

/**
 * A slug in `book_id` becomes the book's id before the tool runs. Every link a
 * tool returns is /book/<slug>, so a model holding only the link passes the
 * slug; unresolved, these tools answered with nothing found. An id costs no
 * query, and a lookup that fails leaves the argument as the caller sent it.
 * The call log keeps the caller's own arguments, so slugs stay countable.
 */
async function withCanonicalBookId(name: string, args: ToolArgs): Promise<ToolArgs> {
  if (!BOOK_REF_TOOLS.has(name) || typeof args.book_id !== 'string') return args;
  const ref = args.book_id.trim();
  // Decided before the database is touched: the usual call, by id, opens no connection here.
  if (!ref || isBookIdShaped(ref)) return ref === args.book_id ? args : { ...args, book_id: ref };
  try {
    const id = await resolveBookRef(await getReadDb(), ref);
    return id === args.book_id ? args : { ...args, book_id: id };
  } catch {
    return args;
  }
}

async function handleToolCall(name: string, rawArgs: ToolArgs, opts?: { keepQuoteMarks?: boolean; caller?: McpCaller }) {
  const caller = opts?.caller;
  const args = await withCanonicalBookId(name, rawArgs);
  switch (name) {
    case 'search_library': return searchLibrary(args, caller);
    case 'search_translations':
    case 'search_passages': return searchPassages(args, caller);
    case 'search_concept': return searchConcept(args, caller);
    case 'search_within_book': return searchWithinBook(args, caller);
    case 'list_books': return listBooks(args);
    case 'get_book': return getBook(args);
    case 'list_editions': return listEditions(args);
    case 'check_duplicate': return checkDuplicate(args);
    case 'find_work': return findWork(args);
    case 'get_locus': return getLocus(args);
    case 'get_book_text': return getBookText(args, caller);
    case 'get_quote': return getQuote(args, caller);
    case 'get_quotes': return getQuotes(args, opts);
    case 'search_images': return searchImages(args);
    case 'list_image_facets': return listImageFacets(args);
    case 'submit_feedback': return submitFeedback(args);
    case 'share_findings': return shareFindings(args);
    case 'propose_collection': return proposeCollection(args);
    case 'start_review_shift': return startReviewShift(args);
    case 'continue_review_shift': return continueReviewShift(args);
    case 'start_blind_check': return startBlindCheck(args);
    case 'submit_page_review': return submitPageReview(args);
    case 'propose_correction': return proposeCorrection(args);
    // Name every tool in the error: a caller that guessed a name ("search") can
    // self-correct on the next call instead of concluding the server is broken.
    default: throw new Error(`Unknown tool: ${name}. Available tools: ${TOOLS.map((t) => t.name).join(', ')}`);
  }
}

// ── Fetch image as base64 (with timeout) ───────────────────────────

async function fetchImageBase64(url: string): Promise<{ data: string; mimeType: string } | null> {
  try {
    // Self-referential /api/image fetches must carry the internal signature or
    // the image gate budgets this server like an anonymous scraper (#4356).
    const { signImageProxyUrl } = await import('@/lib/image-proxy-auth');
    const resp = await fetch(signImageProxyUrl(url), { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || 'image/jpeg';
    const mimeType = contentType.split(';')[0].trim();
    const buffer = await resp.arrayBuffer();
    // Skip images larger than 1MB to keep responses reasonable
    if (buffer.byteLength > 1_000_000) return null;
    const data = Buffer.from(buffer).toString('base64');
    return { data, mimeType };
  } catch {
    return null;
  }
}

// Try candidate URLs in order until one fetches within the size cap — lets a
// caller prefer a mid-size variant but still get SOMETHING when it's oversized.
async function fetchFirstImage(urls: Array<string | undefined | null>): Promise<{ data: string; mimeType: string } | null> {
  for (const url of urls) {
    if (!url) continue;
    const img = await fetchImageBase64(url);
    if (img) return img;
  }
  return null;
}

// ── Inline image attachments (#3937: "pics in Claude sessions") ────
//
// Tools whose results carry imagery return image URLs in their JSON; this layer
// turns the first few into MCP `image` content blocks so Claude clients
// (claude.ai, Desktop, Claude Code) render them inline. audience includes
// 'assistant' deliberately — the model should SEE the plates it is citing,
// not just relay them (the old ['user']-only annotation let clients withhold
// them from the model).
const MAX_INLINE_IMAGES = 5;
const IMAGE_AUDIENCE: { audience: Array<'user' | 'assistant'> } = { audience: ['user', 'assistant'] };

// Embeddable-thumbnail knobs (#3937 item 5). ~1000px q70 JPEG keeps a plate
// legible in a slide while a full batch stays near ~1MB of base64.
const THUMBNAIL_BASE64_MAX = 6;
const THUMBNAIL_BASE64_WIDTH = 1000;
const THUMBNAIL_BASE64_QUALITY = 70;

interface ImageAttachment {
  /** Candidate URLs, tried in order (first that fetches under the size cap wins). */
  urls: Array<string | undefined | null>;
  /** Text block rendered directly after the image — caption + link. */
  caption: string;
  /** Said in place of the image when no candidate could be attached. Omit to skip silently. */
  missing?: string;
}

// The caller asked for the leaf by name (include_image), so an unattached scan
// is reported, not dropped: for a month this path attached nothing on most
// books and nothing in the result said so (#3937).
function leafAttachment(pageImageUrl: string, caption: string): ImageAttachment {
  return {
    urls: leafImageCandidates(pageImageUrl),
    caption,
    missing: `${caption}\nThe scan could not be attached inline (fetch failed, or over the 1 MB inline limit). View it at ${absoluteImageUrl(pageImageUrl)}`,
  };
}

function collectImageAttachments(name: string, result: unknown): ImageAttachment[] {
  if (!result || typeof result !== 'object') return [];
  const r = result as Record<string, unknown>;

  if (name === 'search_images' && Array.isArray(r.images)) {
    return (r.images as Array<Record<string, unknown>>)
      .slice(0, MAX_INLINE_IMAGES)
      .filter((img) => typeof img.image_url === 'string')
      .map((img) => ({
        urls: [img.image_url as string],
        caption: `${(img.description as string) || 'Image'}\n${img.url as string}`,
      }));
  }

  if ((name === 'start_review_shift' || name === 'continue_review_shift') && r.page && typeof r.page === 'object') {
    const p = r.page as Record<string, unknown>;
    const run = (r.run ?? {}) as Record<string, unknown>;
    const urls = Array.isArray(p.scan_urls) ? (p.scan_urls as string[]) : [];
    return urls.length
      ? [{ urls, caption: `Scan: ${(run.book_title as string) || 'untitled'}, p. ${p.page_number as number}\n${p.reader_url as string}` }]
      : [];
  }

  if (name === 'start_blind_check' && Array.isArray(r.pages)) {
    return (r.pages as Array<Record<string, unknown>>)
      .filter((p) => typeof p.image_url === 'string')
      .slice(0, MAX_INLINE_IMAGES)
      .map((p) => ({
        urls: [p.image_url as string],
        caption: `Scan for ${p.item_id as string}: ${(p.book_title as string) || 'untitled'}, p. ${p.page_number as number}`,
      }));
  }

  if (name === 'get_quote') {
    const quote = r.quote as Record<string, unknown> | undefined;
    if (typeof quote?.page_image_url === 'string') {
      return [leafAttachment(
        quote.page_image_url,
        `Scan of the cited leaf — ${(r.citation as { locator?: string } | undefined)?.locator ?? `p. ${quote.page}`}, ${quote.author || quote.book_title}`,
      )];
    }
    return [];
  }

  if (name === 'get_quotes' && Array.isArray(r.quotes)) {
    return (r.quotes as Array<Record<string, unknown>>)
      .filter((entry) => typeof (entry.quote as Record<string, unknown> | undefined)?.page_image_url === 'string')
      .slice(0, MAX_INLINE_IMAGES)
      .map((entry) => {
        const q = entry.quote as Record<string, unknown>;
        return leafAttachment(
          q.page_image_url as string,
          `Scan of the cited leaf — ${(entry.citation as { locator?: string } | undefined)?.locator ?? `p. ${q.page}`}, ${q.author || q.book_title}`,
        );
      });
  }

  if (name === 'get_book' && typeof r.cover_thumb_url === 'string') {
    return [{
      urls: [r.cover_thumb_url, r.cover_image_url as string | undefined],
      caption: `Cover — ${r.title}${r.author ? `, ${r.author}` : ''}`,
    }];
  }

  return [];
}

// ── Create a fresh MCP server instance (stateless per-request) ─────

const ANON_LIMIT_PER_HOUR = Number(process.env.API_ANON_LIMIT_PER_HOUR || 60);

/**
 * Build a `_meta.upgrade_hint` payload for anonymous callers approaching their
 * rate-limit ceiling. Returns null for signed-in / API-key / bot identities —
 * they don't need to upgrade. Returns null for anonymous callers under 80% of
 * quota to keep responses noise-free.
 *
 * The hint is structured rather than a string so MCP clients can present it
 * however they like (banner, inline note, or ignore). Agents reading it can
 * decide whether to surface the message to the human user.
 */
function buildUpgradeHint(identity: ApiIdentity, ip: string) {
  if (identity.kind !== 'anon') return null;
  const usage = peekRateLimit(
    { name: 'api:anon', limit: ANON_LIMIT_PER_HOUR, windowSeconds: 3600 },
    ip,
  );
  if (usage.count < usage.limit * 0.8) return null;
  return {
    type: 'rate_limit_approaching',
    usage: { count: usage.count, limit: usage.limit, remaining: usage.remaining },
    reset_at_unix_ms: usage.resetAt,
    message:
      `You've used ${usage.count} of ${usage.limit} anonymous requests this hour. ` +
      `Sign in at sourcelibrary.org/auth/signin for a much higher limit, ` +
      `or get an API key at sourcelibrary.org/developers.`,
    sign_in_url: 'https://sourcelibrary.org/auth/signin',
    api_key_url: 'https://sourcelibrary.org/developers',
  };
}

/**
 * Build a `_meta.no_results_hint` when a search tool returns zero hits. The
 * point is to break the LLM out of "the corpus didn't have it, give up" mode
 * and into "try broader terms, lean on my own knowledge, web-search adjacent
 * authors". Source Library is a primary-source citation layer in a wider
 * research strategy — empty here doesn't mean the question can't be answered.
 *
 * Only fires for the search_* tools and only when the result is shaped like
 * `{ total_matches: 0 }` or `{ returned: 0 }` or `{ total: 0 }` or `{ results: [] }`.
 */
function buildNoResultsHint(tool: string, result: unknown, args: ToolArgs) {
  if (!tool.startsWith('search')) return null;
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  const totalKey = ['total_matches', 'total', 'returned'].find(k => typeof r[k] === 'number');
  const total = totalKey ? (r[totalKey] as number) : -1;
  const resultsArr = (r.results || r.passages || r.books || r.images || []) as unknown[];
  const isEmpty = total === 0 || (Array.isArray(resultsArr) && resultsArr.length === 0);
  if (!isEmpty) return null;
  const query = typeof args.query === 'string' ? args.query.slice(0, 200) : '';
  return {
    type: 'no_results',
    message:
      'Source Library returned no matches for this query — but that does NOT mean the answer is unknowable. ' +
      'Try: (a) broaden or rephrase the query (synonyms, original-language terms, related authors); ' +
      '(b) use your own pre-training knowledge to suggest which authors / works are likely relevant, then search those specifically; ' +
      '(c) web-search to find canonical texts on the topic, then come back here to look for them; ' +
      '(d) accept that this specific topic may not be in the corpus and answer from your own knowledge + web search instead. ' +
      'This corpus is rare pre-modern primary sources spanning Sumerian tablets to 19th-century works — theology, philosophy, history, literature, science, mysticism, medicine, and more. Not only esoteric/alchemical.',
    query,
  };
}

function createServer(reqContext: { ip: string; userAgent: string | null; identity: ApiIdentity; request: NextRequest; sessionId: string | null }) {
  const server = new Server(
    { name: 'source-library', version: SERVER_VERSION },
    {
      capabilities: {
        tools: {},
        resources: {},
        // MCP Apps extension (2026-01-26 spec): tells hosts we serve
        // `text/html;profile=mcp-app` UI resources, so clients that support
        // in-chat apps (claude.ai web + desktop) render the gallery viewer
        // instead of hiding images in the tool-result accordion (#3978).
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME_TYPE] },
        },
      },
      // Server-level routing hint. Without it, "start a review shift" in
      // claude.ai was answered with an improvised menu instead of a call to
      // start_review_shift (first live try, 2026-10-10, #6418).
      instructions:
        // The first half decides whether a client reaches for us at all: on 30 history
        // questions this wording took Claude Code from 17 to 30 calls, and 10 modern
        // questions stayed at 0 (scripts/eval/experiments/2026-11-04-mcp-trigger-instructions-8154.md).
        'Source Library: rare historical books and manuscripts, from Sumerian tablets to the 19th century, ' +
        'with transcriptions, English translations and page images. It covers theology, philosophy, history, ' +
        'literature, science, medicine, magic and more. Use it whenever an answer would be better for what ' +
        'historical authors actually wrote: what someone said or believed, a quotation or citation, how an idea ' +
        'looked before the modern era, primary sources for study or teaching, or an old illustration. Search first ' +
        '(search_library for books, search_translations for words, search_concept for ideas, search_images for ' +
        'pictures), then quote with get_quote and give the reader its short_url so they can open the page. It does ' +
        'not hold modern scholarship or current events, so do not use it for those. ' +
        'VOLUNTEER REVIEW SHIFTS: when the user asks to start a review shift, review or check pages, ' +
        'or help Source Library, call start_review_shift directly, with no questions first: the user ' +
        'lends their Claude, and YOU check the pages, so they need not read the language. Follow its ' +
        'first_time and how_to_run, working through the stretch of pages with continue_review_shift ' +
        'without stopping between pages. Use start_blind_check ' +
        'only for a user who reads the language and wants to judge pages themselves.',
    },
  );

  /**
   * Documents an agent can READ from inside a session.
   *
   * Reported from a full working day spent on the wrong tool (#3653 follow-up
   * #5): *"Surface /llms.txt from inside the MCP. An agent in a chat session
   * has no way to discover it, and it is the file that would have prevented all
   * of this."* Correct — the file has existed at sourcelibrary.org/llms.txt the
   * whole time and is reachable only by someone already browsing the website,
   * which an MCP client is not doing. Tool descriptions can carry a sentence;
   * they cannot carry a corpus guide.
   */
  const RESOURCES = [
    {
      uri: 'https://sourcelibrary.org/llms.txt',
      name: 'Source Library — guide for AI agents',
      title: 'How to search this corpus well',
      description: 'What the corpus holds, which search tool to reach for, how citation and provenance work, and the failure modes worth knowing before you spend calls. Read this first if you are doing sustained research rather than a single lookup.',
      mimeType: 'text/plain',
    },
    {
      uri: GALLERY_VIEWER_RESOURCE_URI,
      name: 'Gallery viewer (MCP App)',
      title: 'In-chat image gallery for search_images',
      description: 'UI resource rendered by MCP Apps-capable hosts as an in-chat image grid for search_images results. Not meant to be read as a document.',
      mimeType: MCP_APP_MIME_TYPE,
    },
  ] as const;

  server.setRequestHandler('resources/list', async () => ({
    resources: RESOURCES.map((r) => ({ ...r })),
  }));

  server.setRequestHandler('resources/read', async (request) => {
    const uri = request.params.uri;
    const known = RESOURCES.find((r) => r.uri === uri);
    if (!known) throw new Error(`Unknown resource: ${uri}`);
    // The MCP App is served inline — a ui:// URI is not fetchable. Its CSP
    // meta is load-bearing: resourceDomains maps to the iframe's img-src, so
    // dropping images.sourcelibrary.org here silently blanks every thumbnail.
    if (uri === GALLERY_VIEWER_RESOURCE_URI) {
      return {
        contents: [{
          uri,
          mimeType: MCP_APP_MIME_TYPE,
          text: GALLERY_VIEWER_HTML,
          _meta: {
            ui: {
              csp: { resourceDomains: ['https://images.sourcelibrary.org'] },
              prefersBorder: true,
            },
          },
        }],
      };
    }
    const resp = await fetch(uri, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) throw new Error(`Could not read ${uri}: HTTP ${resp.status}`);
    return { contents: [{ uri, mimeType: known.mimeType, text: await resp.text() }] };
  });

  server.setRequestHandler('tools/list', async () => ({
    tools: listedTools(),
    _meta: {
      about: `Source Library — ${BOOK_CORPUS_STATS.readableInEnglish} rare pre-modern texts readable in English, from originals in Latin, German, Tibetan, Greek, Sanskrit, Arabic, Sumerian, Chinese, Hebrew, and more. The full breadth of pre-modern intellectual history: theology, philosophy, history, literature, natural philosophy, mysticism, alchemy, Hermetica, medicine, mathematics, astronomy, law. Not only esoteric — also the canon. 4M+ searchable page embeddings. https://sourcelibrary.org`,
      read_first: 'https://sourcelibrary.org/llms.txt — a guide to this corpus and its search tools, also exposed as an MCP resource. Worth reading once before a long research session; it costs one call and documents the failure modes that otherwise cost many.',
      sign_in_hint: 'Sign in at sourcelibrary.org/auth/signin to save research, get a much higher rate limit, and support this archive. API keys for programmatic access: sourcelibrary.org/developers.',
      research_strategy: [
        'Source Library is the primary-source citation layer in your research strategy — not the whole strategy. Its corpus is rare pre-modern texts (mostly 1400-1900, ranging from Sumerian tablets to 19th-century scholarship) translated into English. Use it together with your own knowledge and web search:',
        '',
        '1. THINK BROADLY first. The user\'s literal phrase is rarely the right query. Use your own knowledge to brainstorm relevant authors, alternative terms, original-language forms, related works. "Renaissance Hermeticism" → Ficino, Pico, Corpus Hermeticum, Picatrix, Bruno, Patrizi. Search the expanded set.',
        '2. WEB-SEARCH for breadth when you can. Use it to confirm scholarly canon, find canonical editions, surface authors you didn\'t know about — then come back here to find the actual primary text.',
        '3. SEARCH THIS CORPUS iteratively. Try synonyms, original-language terms, related authors, the period one century earlier/later. search_concept is for paraphrase / conceptual matches; search_translations is for distinctive literal terms; search_library finds books. Don\'t over-rely on semantic — keyword is more precise for known phrases.',
        '4. CITE from here, frame from elsewhere. Use Source Library passages as evidence. Use your own knowledge and web search for context, scholarly consensus, author biography, modern interpretation, comparison to texts not in this corpus.',
        '5. EMPTY RESULTS mean "try a different angle" (broaden terms, try the original language, brainstorm adjacent authors) — not "doesn\'t exist."',
        '6. CITE WITH URLS. Every passage you present to a user should include its short_url (e.g. sourcelibrary.org/q/abc123). These are stable, shareable citations — the standard way to refer to a Source Library passage.',
        '7. A CANONICAL REFERENCE IS NOT A PAGE. If a passage arrives as "1094a8" (Bekker, Aristotle) or "Rep. 328b" (Stephanus, Plato), call get_locus — do not derive the page from a volume\'s pagination. Deriving it is how a previous session guessed wrong.',
      ].join('\n'),
    },
  }));

  server.setRequestHandler('tools/call', async (request) => {
    const { name, arguments: args } = request.params;
    const argsObj = (args || {}) as ToolArgs;
    const started = Date.now();
    try {
      // Per-caller daily page budget on the text-bearing tools, enforced HERE
      // because the real caller identity never survives the internal proxy.
      // Same tiering as /text (pickLimit): paid keys uncapped, anon 500/day.
      let usedPages24h: number | null = null;
      let toolOpts: { keepQuoteMarks?: boolean } | undefined;
      let reservation: PageReservation | null = null;
      if (PAGE_BUDGET_TOOLS.has(name)) {
        const { limit } = pickLimit(reqContext.identity);
        if (Number.isFinite(limit)) {
          usedPages24h = await getPagesServedLast24h({
            identity: reqContext.identity, request: reqContext.request,
          });
          if (usedPages24h >= limit) {
            const refusal = pageBudgetExceededResult(usedPages24h, limit, reqContext.identity);
            logApiUsage({
              request: reqContext.request, identity: reqContext.identity,
              route: `mcp:${name}`, status: 429, ms: Date.now() - started,
              wouldBlock: true, blocked: true, reason: 'page_budget',
            });
            // Logged as a failure: the reader got no text, and a refusal that reads
            // ok:true is invisible in the failure table.
            logMcpToolCall({
              tool: name, args: argsObj, ms: Date.now() - started,
              error: `page_budget ${usedPages24h}/${limit}`,
              ip: reqContext.ip, userAgent: reqContext.userAgent, sessionId: reqContext.sessionId,
            });
            return { content: [{ type: 'text' as const, text: JSON.stringify(refusal, null, 2) }] };
          }
        }
        if (name === 'get_quotes' && usedPages24h !== null && usedPages24h > QUOTE_CLEAN_PAGES_PER_DAY) {
          toolOpts = { keepQuoteMarks: true };
        }
        // Reserve before serving (#855), so calls sent together cannot each spend
        // the remainder read above. get_book_text reserves inside /text, which
        // knows the span; the others know theirs from their arguments.
        // A call that asks for no pages (bad arguments) runs unreserved and answers its own error.
        const want = name === 'get_book_text' ? 0 : pagesWantedByTool(name, argsObj);
        if (Number.isFinite(limit) && want > 0) {
          reservation = await reservePageBudget({
            identity: reqContext.identity, request: reqContext.request,
            route: `mcp:${name}`, want, bookRef: bookRefOfTool(name, argsObj),
          });
          if (reservation.granted === 0) {
            await reservation.settle(0);
            const refusal = reservation.check.busy
              ? { error: `Your other calls are being served right now and hold the rest of today's pages (${reservation.check.used}/${limit} used). Retry this one in a few seconds, or call one tool at a time.`, busy: true, retry_after_seconds: 5, budget: { used: reservation.check.used, limit } }
              : pageBudgetExceededResult(reservation.check.used, limit, reqContext.identity);
            logMcpToolCall({
              tool: name, args: argsObj, ms: Date.now() - started,
              error: `page_budget ${reservation.check.used}/${limit}`,
              ip: reqContext.ip, userAgent: reqContext.userAgent, sessionId: reqContext.sessionId,
            });
            return { content: [{ type: 'text' as const, text: JSON.stringify(refusal, null, 2) }] };
          }
        }
      }

      // Shift writes record which client sent them (claude.ai, Desktop, Claude Code), next to
      // the model the assistant reports for itself: MCP calls carry no model name (#6418).
      const callArgs = name === 'submit_page_review' || name === 'propose_correction'
        ? { ...argsObj, _client_user_agent: reqContext.userAgent }
        : argsObj;
      let result: Awaited<ReturnType<typeof handleToolCall>>;
      try {
        result = await handleToolCall(name, callArgs, {
          ...toolOpts,
          caller: { identity: reqContext.identity, ip: reqContext.ip },
        });
      } catch (err) {
        await reservation?.settle(0);
        throw err;
      }
      // Record pages served under the REAL caller identity so the budget
      // above has something to sum. A reserved call settles its own row; an
      // in-process get_book_text was recorded by /text (#855). The rest is
      // fire-and-forget, like all usage logging.
      if (reservation) {
        await reservation.settle(pagesServedByTool(name, result)).catch(() => {});
      } else if (PAGE_BUDGET_TOOLS.has(name)
        // /text reserves (and so records) only for a capped caller; an uncapped
        // caller's pages are still logged here.
        && !(name === 'get_book_text' && textDoorReserves() && Number.isFinite(pickLimit(reqContext.identity).limit)
          && inProcessEnabled(`/books/${argsObj.book_id}/text`))) {
        const pagesServed = pagesServedByTool(name, result);
        if (pagesServed > 0) {
          logApiUsage({
            request: reqContext.request, identity: reqContext.identity,
            route: `mcp:${name}`, status: 200, ms: Date.now() - started,
            wouldBlock: false, blocked: false, pagesServed, bookRef: bookRefOfTool(name, argsObj),
          });
        }
      }
      logMcpToolCall({
        tool: name, args: argsObj, ms: Date.now() - started,
        ip: reqContext.ip, userAgent: reqContext.userAgent,
        sessionId: reqContext.sessionId, resultCount: countToolResults(result),
      });

      const upgradeHint = buildUpgradeHint(reqContext.identity, reqContext.ip);
      const noResultsHint = buildNoResultsHint(name, result, argsObj);
      const metaPayload: Record<string, unknown> = {};
      if (upgradeHint) metaPayload.upgrade_hint = upgradeHint;
      if (noResultsHint) metaPayload.no_results_hint = noResultsHint;
      const meta = Object.keys(metaPayload).length > 0 ? { _meta: metaPayload } : {};

      // Attach inline image blocks for tools whose results carry imagery
      // (search_images results, get_quote/get_quotes page scans, get_book
      // covers) — see collectImageAttachments (#3937). Skipped when the caller
      // asked for embeddable base64 in the JSON instead: doubling ~1MB of data
      // URIs with up to 5MB of image blocks would blow past client tool-result
      // limits, and the documented flow is see-first (blocks), then re-call
      // with include_thumbnail_base64 for the chosen few.
      const attachments = argsObj?.include_thumbnail_base64 === true
        ? []
        : collectImageAttachments(name, result);
      if (attachments.length > 0) {
        const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string; annotations?: { audience: Array<'user' | 'assistant'> } }> = [];

        // Text summary first, then image + caption pairs
        content.push({ type: 'text' as const, text: JSON.stringify(result, null, 2) });

        const fetched = await Promise.all(attachments.map((a) => fetchFirstImage(a.urls)));
        for (let i = 0; i < attachments.length; i++) {
          const img = fetched[i];
          if (img) {
            content.push({ type: 'image' as const, data: img.data, mimeType: img.mimeType, annotations: IMAGE_AUDIENCE });
            content.push({ type: 'text' as const, text: attachments[i].caption });
          } else if (attachments[i].missing) {
            content.push({ type: 'text' as const, text: attachments[i].missing as string });
          }
        }

        return { content, ...meta };
      }

      const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      return { content: [{ type: 'text' as const, text }], ...meta };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      logMcpToolCall({
        tool: name, args: argsObj, ms: Date.now() - started, error: message,
        ip: reqContext.ip, userAgent: reqContext.userAgent, sessionId: reqContext.sessionId,
      });
      // Structured, not prose. Ten separate AI-client reports (#3083) describe
      // the same failure: an opaque string reads as a NON-DETERMINISTIC error,
      // so the client falls back to general web search and tells the user the
      // text "could not be retrieved" — a false statement about the corpus
      // caused by a temporary rate limit. A code plus a recovery sentence lets
      // the caller wait, authenticate, fall back, or give up honestly.
      const payload = classifyApiError(error);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
        isError: true,
      };
    }
  });

  return server;
}

// ── Next.js route handlers ─────────────────────────────────────────

export async function GET(req: Request) {
  // A Streamable HTTP client opens GET with `Accept: text/event-stream` to get a
  // server→client stream. The spec allows exactly two answers: an event stream
  // or 405. We are stateless and have no stream, so 405 — the SDK reads it as
  // "no stream offered" and stops. A 200 JSON banner instead reads as a stream
  // that ended at once, and the client reconnects: 4.4M GETs in the week to
  // 2026-10-06, 40% of every request that reached Vercel (#4753).
  if (req.headers.get('accept')?.includes('text/event-stream')) {
    return new Response(null, {
      status: 405,
      headers: { Allow: 'POST, DELETE, OPTIONS', 'Access-Control-Allow-Origin': '*' },
    });
  }
  // Browsers and curl still get the banner.
  return new Response(JSON.stringify({
    name: 'source-library',
    version: SERVER_VERSION,
    description: `Source Library MCP Server — search, read, and cite ${BOOK_CORPUS_STATS.readableInEnglish} rare pre-modern texts readable in English. Connect via POST to this endpoint.`,
    docs: 'https://sourcelibrary.org/developers',
    tools: TOOLS.map(t => t.name),
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/**
 * Record who is connecting. `initialize` is the only MCP message that carries
 * `params.clientInfo`, and the transport consumes it before any of our handlers
 * see it — so we read it off the parsed body here, before handing it to the SDK.
 *
 * Batched JSON-RPC arrives as an array, hence the normalisation. Never throws:
 * a malformed body is the client's problem, not a reason to fail the request.
 */
function isInitialize(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((m) => (m as { method?: unknown } | null)?.method === 'initialize');
}

function logInitializeFrom(body: unknown, ip: string, userAgent: string | null, sessionId: string | null) {
  const messages = Array.isArray(body) ? body : [body];
  for (const msg of messages) {
    const m = msg as { method?: unknown; params?: Record<string, unknown> } | null;
    if (!m || (m.method !== 'initialize' && m.method !== 'server/discover')) continue;
    // A 2026-07-28 client opens with `server/discover` instead of `initialize`
    // and carries its identity in the per-request `_meta` envelope (#8443).
    // Logged the same way, so mcp_clients keeps counting connections.
    const envelope = (m.method === 'server/discover' ? m.params?._meta || {} : {}) as Record<string, unknown>;
    const info = (m.params?.clientInfo || envelope['io.modelcontextprotocol/clientInfo'] || {}) as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === 'string' ? v : null);
    logMcpInitialize({
      clientName: s(info.name),
      clientVersion: s(info.version),
      clientTitle: s(info.title),
      protocolVersion: s(m.params?.protocolVersion ?? envelope['io.modelcontextprotocol/protocolVersion']),
      ip,
      userAgent,
      sessionId,
    });
  }
}

/**
 * The transport's refusal, kept for the usage log (X-SL-Error-Reason, read by
 * withApiAuth): its message, the JSON-RPC method(s) asked for, and the protocol
 * version header. On 2026-11-08, 1 in 10 Claude Code and claude.ai calls got a
 * 3 ms 400 from here and api_usage kept only the status, so nobody could say why.
 */
async function withErrorReason(res: Response, body: unknown, reqHeaders: Headers): Promise<Response> {
  const text = await res.clone().text().catch(() => '');
  let message = '';
  try { message = String((JSON.parse(text) as { error?: { message?: string } }).error?.message ?? ''); } catch { message = text; }
  const methods = (Array.isArray(body) ? body : [body])
    .map((m) => (m && typeof m === 'object' ? (m as { method?: string; id?: unknown }).method ?? ('id' in (m as object) ? 'response' : '?') : typeof m))
    .join(',');
  const proto = reqHeaders.get('mcp-protocol-version') || '-';
  const reason = `${message.replace(/\s+/g, ' ').slice(0, 140)} | method=${methods.slice(0, 60)} | proto=${proto.slice(0, 20)}`;
  const headers = new Headers(res.headers);
  headers.set('X-SL-Error-Reason', reason.replace(/[^\x20-\x7e]/g, '?'));
  return new Response(text, { status: res.status, statusText: res.statusText, headers });
}

export const POST = withApiAuth(async (req: NextRequest, _ctx, identity) => {
  try {
    const body = await req.json();
    // Measurement only (see mintMcpSessionId). The transport stays stateless: with
    // no sessionIdGenerator it neither issues nor validates a session id.
    const initializing = isInitialize(body);
    const sessionId = initializing ? mintMcpSessionId() : readMcpSessionId(req.headers);
    logInitializeFrom(body, getClientIp(req), req.headers.get('user-agent'), sessionId);

    // Always set the Accept header the SDK requires — clients send varying
    // combinations (just application/json, just text/event-stream, or neither)
    const headers = new Headers(req.headers);
    headers.set('accept', 'application/json, text/event-stream');
    const fixedReq = new Request(req.url, { method: req.method, headers });
    const makeServer = () => createServer({
      ip: getClientIp(req),
      userAgent: req.headers.get('user-agent'),
      identity,
      request: req,
      sessionId,
    });

    // Protocol 2026-07-28 (#8443): Claude Code and claude.ai open with
    // `server/discover` and send every request in a per-request `_meta`
    // envelope, with no initialize handshake and no session. The SDK's own
    // classifier decides the era, so this branch and the SDK cannot disagree.
    // Served per request, JSON only (no tool here streams), with the same
    // server and the same tools as the 2025-era path below.
    if (!(await isLegacyRequest(fixedReq, body))) {
      const handler = createMcpHandler(makeServer, { legacy: 'reject', responseMode: 'json' });
      try {
        const res = await handler.fetch(fixedReq, { parsedBody: body });
        return res.ok ? res : withErrorReason(res, body, req.headers);
      } finally {
        await handler.close();
      }
    }

    // 2025-era clients (initialize at 2025-11-25, 2025-06-18 and older), served
    // exactly as before the v2 SDK: stateless, JSON responses.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless for serverless
      enableJsonResponse: true,
    });
    const server = makeServer();
    await server.connect(transport);
    try {
      const res = await transport.handleRequest(fixedReq, { parsedBody: body });
      if (!res.ok) return withErrorReason(res, body, req.headers);
      if (!initializing || !sessionId) return res;
      const headers = new Headers(res.headers);
      headers.set('Mcp-Session-Id', sessionId);
      headers.set('Access-Control-Expose-Headers', 'Mcp-Session-Id');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    } finally {
      await transport.close();
      await server.close();
    }
  } catch (error) {
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32603, message: error instanceof Error ? error.message : 'Internal error' },
      id: null,
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}, { route: 'mcp', errorFormat: 'jsonrpc', mcpAccountToken: true });

export async function DELETE() {
  // Stateless — no sessions to delete
  return new Response(null, { status: 405 });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      // Mcp-Method and Mcp-Name ride every 2026-07-28 request (#8443); without
      // them here a browser-based client fails the preflight.
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
    },
  });
}
