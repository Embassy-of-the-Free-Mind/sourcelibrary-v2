/**
 * Which `book_highlights` evidence makes a page a highlight page (#1158): the plain-JS mirror of
 * usableEvidence() in src/lib/book-highlights.ts, for scripts/seo/build-highlight-page-list.mjs.
 *
 * PRIOR ART: src/lib/book-highlights.ts usableEvidence() is the rule, but it is TypeScript and a node
 * script cannot import it; this was an inline copy in the builder, which connects to Mongo when imported,
 * so no test could reach it. Its own module so tests/unit/highlight-pages.test.ts pins the two equal.
 */
export const HIGHLIGHT_TYPES = new Set(['search_landing', 'article', 'shortlink', 'get_quote', 'wikiquote']);

/** A known evidence type; a Wikiquote match only once a person has seen it on the image; a model pick never. */
export const usable = (e) => !!e && HIGHLIGHT_TYPES.has(e.type)
  && (e.type !== 'wikiquote' || (e.confirmed?.method === 'by eye' && !!e.confirmed.by));
