/**
 * The ONE composer for page-level embedding text and rows.
 *
 * ## Why this is its own module
 *
 * `scripts/lib/book-embedding-text.mjs` exists because the book-level composer
 * was copy-pasted into three places and all three carried the same two
 * field-name bugs — silently, because a wrong field name yields well-formed text
 * that says nothing. 14,237 Supabase rows ended up containing the literal line
 * `People: , , , ,`. The repo's rule since then: import the composer, never
 * re-type it.
 *
 * Page embeddings are about to gain a SECOND writer. Until 2026-08-07 the only
 * one was `scripts/workers/embed-gemini.mjs` (a cron), and when that cron sat
 * commented out behind a `#PAUSED-GEMINI` marker from June 9, nothing noticed:
 * 2,462 live books ended up with zero page vectors and 4,420 more with under
 * 90%, so semantic search was blind on roughly 45% of the corpus while
 * reporting no error at all. Putting the writer INSIDE the enrichment pipeline
 * is the fix for that, and this module is what keeps the two writers producing
 * identical rows.
 *
 * If you change what text gets embedded here, existing rows keep whatever they
 * were written with — a composer change only takes effect on re-embed. Same
 * caveat as the book-level composer.
 */

import { stripEditorialWrappers, pageWordsForSnippet } from './strip-editorial-wrappers.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { addEmbedUsage } from './embedding-usage.mjs';
import { assertStoreVector, GEMINI_TEXT_MODEL } from './vector-truth.mjs';
import { servesTranscriptionInsteadOfTranslation } from './english-original-text.mjs';

export const EMBED_MODEL = GEMINI_TEXT_MODEL;
export const EMBED_DIMS = 768;

/** Gemini embedding-2 supports 8192 tokens; 8000 chars is a safe floor. */
const MAX_CHARS = 8000;

/**
 * How much page text a `page_texts` row stores. Larger than the embedding
 * window because the stored text is also the lexical index and the snippet
 * source — see `pageTextForLang`. Matches the column's own cap.
 */
const MAX_TEXT_CHARS = 50000;

/**
 * The text of one page, as it should be embedded.
 *
 * Editorial wrappers are dropped CONTENT AND ALL, not just unwrapped. They are
 * Gemini's "what this page is about" descriptions and they routinely name
 * content from ADJACENT pages — a page-89 `<meta>` mentioning the mercury wheel
 * that is actually on page 88. Embedding them mislocates the source and
 * produces citations to words that are not on the page. (Nirmal, 2026-05-30.)
 *
 * The wrapper list is the canonical one (strip-editorial-wrappers), not a
 * private subset: the old inline 4-tag copy here kept `<image-desc>` plate
 * descriptions, `<warning>` remarks and `<scan-quality>good` as embedded and
 * quotable text — the same misquote class, one layer down (#3820). Apparatus
 * tags (running headers, signatures, catchwords, printed page numbers) are
 * page furniture, not content, and are dropped too — same policy as the ngram
 * normalizer. Everything else (note/term/margin/gloss/…) is unwrapped:
 * content kept, tag removed.
 */
export function cleanPageText(text, { maxChars = MAX_CHARS } = {}) {
  if (!text || typeof text !== 'string') return '';
  return stripMarkupTags(stripEditorialWrappers(text)
    .replace(APPARATUS_PAIR, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

const APPARATUS_PAIR = /<(header|catchword|sig|page-num)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;

/**
 * The text of one page as the SNIPPET column stores it (#594): `cleanPageText`,
 * plus the model's own commentary — `<note>`, `<image-desc>`, a definition inside
 * a `<term>` — dropped content-and-all by the reader's notes-off rule
 * (`pageWordsForSnippet`). The column is served as a quotable snippet by the
 * semantic lanes; with the note's words kept, Kepler's "even the aphelion <note>the
 * point in an orbit furthest from the sun</note> of Mars" was stored and served as
 * one sentence of Kepler's.
 *
 * The VECTOR input stays `cleanPageText`, deliberately: changing it would make new
 * vectors differ from the 1M+ stored ones for no measured gain. So for a page with
 * notes the two differ, and that is the point — the vector may match on the
 * gloss, the snippet never quotes it.
 */
export function cleanSnippetText(text, { maxChars = MAX_CHARS } = {}) {
  if (!text || typeof text !== 'string') return '';
  return stripMarkupTags(pageWordsForSnippet(text.replace(APPARATUS_PAIR, ' ')))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/**
 * Which text represents this page, and is it a translation?
 *
 * `opts.book` (language + `translation_state.english_original`) lets an
 * English edition's English leaf embed its transcription rather than a stored
 * rewording (#7100).
 *
 * Falls back to OCR when there is no translation, so an untranslated original
 * still gets a work-specific vector — with an EMPTY translation column, so the
 * original-language text never leaks into a surface that promises English.
 */
export function pageEmbeddingInput(page, { book } = {}) {
  // An English edition's English leaf (#7100): the stored `translation` is a
  // model's rewording of the author's words, and the row's `translation`
  // column is the snippet search serves as a quote. Embed the OCR, with an
  // empty translation column, exactly as for an English page never translated.
  // Without `book` the page cannot be judged and is composed as before — every
  // writer passes it.
  if (book && servesTranscriptionInsteadOfTranslation(page, book)) {
    const ocr = cleanPageText(page?.ocr?.data);
    return ocr ? { text: ocr, hasTranslation: false } : null;
  }
  const translation = cleanPageText(page?.translation?.data);
  if (translation) return { text: translation, hasTranslation: true };
  const ocr = cleanPageText(page?.ocr?.data);
  if (ocr) return { text: ocr, hasTranslation: false };
  return null;
}

/**
 * The text the embed worker (`scripts/workers/embed-gemini.mjs`) writes for a page, or null when the
 * page has none worth embedding. `pageEmbeddingInput` plus the worker's 20-character floor: a stub
 * translation falls back to the OCR (with an EMPTY translation column), and a page whose OCR is a
 * stub too gets no row at all. Anything that predicts what the worker would write for a page — the
 * #6221 enumerator, a "should this row exist?" audit — asks this, never `translation.data` non-empty:
 * 9.4K rows were listed for a re-embed the worker then declined (#6221, 2026-10-11).
 */
export const MIN_EMBED_CHARS = 20;
export function workerEmbeddingInput(page, opts = {}) {
  const input = pageEmbeddingInput(page, opts);
  if (input && input.text.length >= MIN_EMBED_CHARS) return input;
  const ocr = cleanPageText(page?.ocr?.data);
  return ocr.length >= MIN_EMBED_CHARS ? { text: ocr, hasTranslation: false } : null;
}

/**
 * Build the `page_translations` row. Every column the table has, in one place,
 * so the two writers cannot disagree about the shape.
 *
 * `model` is REQUIRED and is the model the writer actually called — normally
 * `vectors.model` from `embedTexts`. The row's `embedding_model` is that value,
 * never a default, and `assertStoreVector` refuses a vector whose shape or
 * e5 signature says another model made it (#6175: 2026-04 e5-base vectors
 * labelled Gemini by a column DEFAULT, unreachable by search).
 */
/**
 * The source timestamp a page_translations row records as `mongo_updated_at`. A stored row whose
 * value is at least this one already embeds the page's current text (embed-gemini skips it).
 */
export function pageEmbeddingRowTs(page) {
  return page?.translation?.updated_at || page?.ocr?.updated_at || page?.updated_at || null;
}

/** The snippet column for a translated page: its notes-free translation, or `text` when the page object carries none. */
function snippetColumn(page, text) {
  const data = page?.translation?.data;
  return typeof data === 'string' && data ? cleanSnippetText(data) : text;
}

/**
 * The `translation` column value of a `page_translations` row, given the composed input
 * (`pageEmbeddingInput` / `workerEmbeddingInput`). The ONE rule: `buildPageEmbeddingRow` writes
 * exactly this, and `backfill-clean-snippets.mjs` rewrites stored rows with exactly this (#594),
 * so the two cannot drift. Only a real translation goes in the column, without the model's notes.
 */
export function pageSnippetColumn({ page, text, hasTranslation }) {
  return (hasTranslation ? snippetColumn(page, text) : '').slice(0, MAX_TEXT_CHARS);
}

/**
 * What the embed worker would store in the `translation` column for this page today, or null
 * when it would write no row at all (`workerEmbeddingInput` returns null). `book` must carry
 * `language`, `translation_state.english_original` and `facing_translation.source` (#7100).
 */
export function storedSnippetForPage(page, { book } = {}) {
  const input = workerEmbeddingInput(page, { book });
  if (!input) return null;
  return pageSnippetColumn({ page, text: input.text, hasTranslation: input.hasTranslation });
}

export function buildPageEmbeddingRow({ page, book, text, hasTranslation, embedding, model }) {
  assertStoreVector(embedding, { model });
  const mongoTs = pageEmbeddingRowTs(page);
  return {
    page_id: page.id,
    book_id: page.book_id,
    page_number: page.page_number,
    // Only a real translation goes in this column — see pageEmbeddingInput — and
    // without the model's notes (#594, cleanSnippetText). `text` stays the vector
    // input; it is the column only when the caller handed no page text.
    translation: pageSnippetColumn({ page, text, hasTranslation }),
    embedding: JSON.stringify(embedding),
    book_title: book?.title ?? null,
    book_author: book?.author ?? null,
    book_language: book?.language ?? null,
    book_year: book?.year ?? null,
    updated_at: mongoTs || new Date(),
    embedding_model: model,
    // Freshness watermark of the Mongo source at embed time. `--restale`
    // compares it against current Mongo updated_at to catch drift — a re-OCR or
    // re-translation in Mongo that never got re-embedded.
    mongo_updated_at: mongoTs || null,
  };
}

/** Columns of `page_translations`, in the order the upsert statement uses. */
export const PAGE_EMBEDDING_COLUMNS = [
  'page_id', 'book_id', 'page_number', 'translation', 'embedding',
  'book_title', 'book_author', 'book_language', 'book_year',
  'updated_at', 'embedding_model', 'mongo_updated_at',
];

// ── The language-keyed store: page_texts (#4095) ─────────────────────
//
// `page_translations` above holds ONE translation per page — English, on the
// `translation` column. Every other language lives in `page_texts`, keyed
// `(page_id, lang)`, mirroring Mongo's `pages.translations.<iso>`. The row
// shape lives HERE, next to the English one, for the reason this whole module
// exists: two writers that each re-type the shape will drift, silently.

/**
 * The text of one page in ONE language, cleaned, or null if that language has
 * no translation for the page.
 *
 * There is NO blanket OCR fallback, unlike `pageEmbeddingInput`. The English
 * store falls back to the original text so an untranslated page still gets a
 * vector; a language-keyed store must not, because a row in `lang = 'es'` is a
 * promise that the text IS Spanish. Falling back would put German or Latin into
 * the Spanish lane, where it would be retrieved for Spanish queries and quoted
 * as the Spanish edition. Absence is the honest answer.
 *
 * `opts.nativeEdition` is the ONE case that reasoning permits (#4146). When the
 * book was WRITTEN in `lang`, its OCR text already is that language, so reading
 * it keeps the promise rather than breaking it — and such a book has no
 * `translations.<lang>` and never will, because nobody pivots Spanish into
 * Spanish. Without this, 68 live books and 19,464 pages of Spanish sat visible
 * on /es and unfindable by Spanish search, which is the shape where an
 * unembedded book and a book with no matches return the same empty list.
 *
 * Callers must derive the flag from the BOOK's language via
 * `NATIVE_EDITION_LANGUAGE` (src/lib/localized.ts) — never guess it per page,
 * and never set it for a BILINGUAL edition, where only part of the page is the
 * language and the promise would be half-kept. A bilingual edition reaches this
 * store by the ordinary route instead: `extract-source-columns.mjs` writes its
 * Spanish COLUMN to `pages.translations.es` (`source: 'source-column'`), which
 * the first branch above picks up with no flag at all. That is why the rule here
 * did not need widening when bilingual editions were finally served — the unit
 * that is wholly Spanish is the column, and by the time it reaches this function
 * it is already a stored translation.
 *
 * The legacy `pages.translation_es` field is folded in for `es`, matching
 * `src/lib/page-translations.ts` — the map wins when both are present.
 */
export function pageTextForLang(page, lang, { nativeEdition = false } = {}) {
  const src = page?.translations?.[lang]?.data
    ?? (lang === 'es' ? page?.translation_es?.data : null)
    ?? (nativeEdition ? page?.ocr?.data : null);
  // TWO lengths, because the row does two jobs. `embedText` is capped at the
  // embedding model's input window; `text` is what the LEXICAL index and the
  // SNIPPET are built from, and truncating it there would make the tail of a
  // long page unsearchable and unquotable. Measured on the first Spanish
  // backfill: 1,193 of 37,286 pages (3.2%) hit the 8,000-char embedding cap, so
  // this is a real gap rather than a theoretical one. The English store does not
  // have the problem because its keyword lane is Atlas, over the full Mongo
  // field — this store IS its own keyword index.
  const text = cleanPageText(src, { maxChars: MAX_TEXT_CHARS });
  return text ? { text, embedText: text.slice(0, MAX_CHARS) } : null;
}

/**
 * Build the `page_texts` row. Every column the table has, in one place.
 * `model` is required for the same reason as in `buildPageEmbeddingRow`.
 */
export function buildPageTextRow({ page, book, lang, text, embedding, model }) {
  assertStoreVector(embedding, { model });
  const t = page?.translations?.[lang] ?? (lang === 'es' ? page?.translation_es : null);
  // For a native edition the text came from OCR, so the staleness watermark has
  // to track the OCR's timestamp — keying on a translation that will never
  // exist would freeze the row and a re-OCR would never re-embed it.
  const mongoTs = t?.updated_at || page.ocr?.updated_at || page.updated_at;
  return {
    page_id: page.id,
    lang,
    book_id: page.book_id,
    page_number: page.page_number,
    text: text.slice(0, MAX_TEXT_CHARS),
    embedding: JSON.stringify(embedding),
    book_title: book?.title ?? null,
    book_author: book?.author ?? null,
    book_language: book?.language ?? null,
    book_year: book?.year ?? null,
    updated_at: mongoTs || new Date(),
    embedding_model: model,
    mongo_updated_at: mongoTs || null,
  };
}

/** Columns of `page_texts`, in the order the upsert statement uses. */
export const PAGE_TEXT_COLUMNS = [
  'page_id', 'lang', 'book_id', 'page_number', 'text', 'embedding',
  'book_title', 'book_author', 'book_language', 'book_year',
  'updated_at', 'embedding_model', 'mongo_updated_at',
];

/** The one upsert statement for `page_texts`. Positional args follow PAGE_TEXT_COLUMNS. */
export const PAGE_TEXT_UPSERT_SQL = `
  INSERT INTO page_texts (${PAGE_TEXT_COLUMNS.join(', ')})
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
  ON CONFLICT (page_id, lang) DO UPDATE SET
    book_id = EXCLUDED.book_id,
    page_number = EXCLUDED.page_number,
    text = EXCLUDED.text,
    embedding = EXCLUDED.embedding,
    book_title = EXCLUDED.book_title,
    book_author = EXCLUDED.book_author,
    book_language = EXCLUDED.book_language,
    book_year = EXCLUDED.book_year,
    updated_at = EXCLUDED.updated_at,
    embedding_model = EXCLUDED.embedding_model,
    mongo_updated_at = EXCLUDED.mongo_updated_at`;

/** The values array for PAGE_TEXT_UPSERT_SQL, from a row built above. */
export function pageTextUpsertValues(row) {
  return PAGE_TEXT_COLUMNS.map((c) => row[c]);
}

/**
 * Embed a batch of texts. Retries on 429 with a growing backoff, because the
 * caller is usually a long-running loop that should slow down rather than die.
 * The returned array carries `.model` — the model that produced it — which the
 * row builders above require, so a vector from anywhere else has no label to
 * borrow.
 */
export async function embedTexts(texts, apiKey, { signal, usage } = {}) {
  if (!texts.length) return [];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:batchEmbedContents?key=${apiKey}`;
  const body = JSON.stringify({
    requests: texts.map((t) => ({
      model: `models/${EMBED_MODEL}`,
      content: { parts: [{ text: t }] },
      outputDimensionality: EMBED_DIMS,
    })),
  });

  let backoff = 0;
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: signal ?? AbortSignal.timeout(30000),
    });
    if (res.status === 429) {
      backoff = Math.min(backoff + 5, 60);
      await new Promise((r) => setTimeout(r, backoff * 1000));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const data = await res.json();
    if (!data.embeddings || data.embeddings.length !== texts.length) {
      throw new Error(`Expected ${texts.length} embeddings, got ${data.embeddings?.length || 0}`);
    }
    // Counted only on SUCCESS. A 429 that retried was not billed for a result,
    // and a throw above never produced one.
    addEmbedUsage(usage, texts);
    const vectors = data.embeddings.map((e) => e.values);
    vectors.model = EMBED_MODEL;
    return vectors;
  }
  throw new Error('Gemini rate limit did not clear after 6 attempts');
}
