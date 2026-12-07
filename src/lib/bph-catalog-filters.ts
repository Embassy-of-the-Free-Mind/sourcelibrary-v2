/**
 * The BPH catalogue search predicate, in one place.
 *
 * Two surfaces run the same search: the browsing API (`/api/catalog/bph`) and
 * the CSV export (`/api/catalog/bph/export`). They MUST agree — an export that
 * quietly matches a different set than the screen it was launched from is worse
 * than no export at all, because the librarian has no way to see the drift.
 * José Bouman, 2026-08-12, asking for the feature:
 *
 *   "Is it possible to export a search selection? I would like to have all
 *    books which have JRR in one of the fields.... This is an important
 *    feature, that we often! use!"
 *
 * So the filters live here and both routes call them. Add a filter here, never
 * in a route.
 *
 * Schema-mode fallbacks (legacy 11-column schema, missing *_norm columns, …)
 * stay in the browsing route: they are about what the database can answer, not
 * about what the user asked for.
 */

import { sanitizeFilterValue } from '@/lib/supabase';
import { normalizeBphSearchText } from '@/lib/text-normalize';

/** A PostgREST filter builder. Structurally typed so both routes' query objects fit. */
export interface FilterableQuery<T> {
  or(filters: string): T;
  eq(column: string, value: unknown): T;
  is(column: string, value: unknown): T;
  not(column: string, op: string, value: unknown): T;
  gte(column: string, value: unknown): T;
  lte(column: string, value: unknown): T;
  ilike(column: string, pattern: string): T;
  textSearch(column: string, query: string, options?: { type?: 'websearch' | 'plain' | 'phrase'; config?: string }): T;
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): T;
}

export interface BphFilters {
  q: string;
  author: string;
  title: string;
  place: string;
  printer: string;
  publisher: string;
  editor: string;
  keyword: string;
  language: string;
  shelfMark: string;
  provenance: string;
  yearFrom: number | null;
  yearTo: number | null;
  digitized: string | null;
  firstTranslation: boolean;
  sort: string;
}

/** Read the filter set out of a URL. Identical parsing for both routes. */
export function readBphFilters(sp: URLSearchParams): BphFilters {
  const yearFromRaw = sp.get('yearFrom');
  const yearToRaw = sp.get('yearTo');
  return {
    q: sp.get('q')?.trim() || '',
    author: sp.get('author')?.trim() || '',
    title: sp.get('title')?.trim() || '',
    place: sp.get('place')?.trim() || '',
    printer: sp.get('printer')?.trim() || '',
    publisher: sp.get('publisher')?.trim() || '',
    editor: sp.get('editor')?.trim() || '',
    keyword: sp.get('keyword')?.trim() || '',
    language: sp.get('language')?.trim() || '',
    shelfMark: sp.get('shelf_mark')?.trim() || '',
    provenance: sp.get('provenance')?.trim() || '',
    yearFrom: yearFromRaw ? parseInt(yearFromRaw, 10) : null,
    yearTo: yearToRaw ? parseInt(yearToRaw, 10) : null,
    digitized: sp.get('digitized'),
    firstTranslation: sp.get('first_translation') === '1',
    sort: sp.get('sort') || 'title',
  };
}

/** True when no filter is set — the unfiltered catalogue view. */
export function isUnfiltered(f: BphFilters): boolean {
  return (
    !f.q && !f.author && !f.title && !f.place && !f.printer && !f.publisher && !f.editor &&
    !f.keyword && !f.language && !f.shelfMark && !f.provenance &&
    f.yearFrom === null && f.yearTo === null &&
    !f.firstTranslation
  );
}

/** True when something besides the search words narrows the result: a filter or the digitised-only view. */
export function hasBphNarrowing(f: BphFilters): boolean {
  return !isUnfiltered({ ...f, q: '' }) || !!f.digitized;
}

/** The same words and sort with every other filter taken off. */
export function withoutBphNarrowing(f: BphFilters): BphFilters {
  return { ...readBphFilters(new URLSearchParams()), q: f.q, sort: f.sort };
}

/**
 * The columns behind each field of the Advanced form that is searched by name.
 * Two readers: the per-field filter below falls back to them when the `*_norm`
 * roll-ups are missing, and "Did you mean?" builds its word list from them
 * (bph-catalog-suggest.ts). One list, so a name the form can search for is a name
 * a misspelling can be corrected to. Until 2026-11 the word list was kept by hand
 * and left out printers and publishers: José Bouman typed "houthaek" for the
 * printer Houthaeck and was offered nothing (#984).
 */
export const BPH_NAME_FIELD_COLUMNS = {
  author: ['author', 'variant_author', 'pseudonym'],
  title: ['title', 'parallel_title', 'uniform_title'],
  editor: ['editor', 'variant_editor'],
  place: ['place'],
  printer: ['printer', 'variant_printer'],
  publisher: ['publisher', 'variant_publisher'],
} as const;

/** A term of only digits, and the shape that may be a publication year. */
const isNumber = (term: string) => /^\p{N}+$/u.test(term);
const isYearShaped = (term: string) => /^\d{3,4}$/.test(term);
/** One letter or digit, with or without an initial's full stop: "m", "2", "j.". */
const isLone = (term: string) => /^[\p{L}\p{N}]\.?$/u.test(term);

/**
 * Split a search into terms that must all appear in a record, in any order, so
 * "bruno giordano" finds what "giordano bruno" finds and a reader need not guess
 * how the record words it. Terms are normalised like `search_norm`.
 *
 * Double quotes keep an exact phrase, as in a library catalogue.
 *
 * Two shapes stay together as a phrase, because apart they match nearly every
 * record and bury the one the librarian asked for:
 *   - a lone letter or digit, with its neighbour: "M 309", "PH 2", "Myst Alg S";
 *   - a number after a short word: "PH 144", "BPH 131", "Ms 12".
 *
 * Initials keep their full stops, because records print them that way: "c.g. jung"
 * must look for "c.g.", and "j. dee" stays the phrase it always was.
 */
export function parseBphSearchTerms(q: string): string[] {
  const terms: Array<{ text: string; quoted: boolean }> = [];
  for (const match of q.matchAll(/"([^"]+)"|(?:\p{L}\.)+|[\p{L}\p{M}\p{N}]+/gu)) {
    const quoted = match[1] !== undefined;
    // Inside a phrase the characters a PostgREST filter reserves become wildcards,
    // so "Fludd, Robert" still reaches the comma in the record.
    const text = normalizeBphSearchText(match[1] ?? match[0]).replace(/[,()"]/g, '%').trim();
    if (text) terms.push({ text, quoted });
  }

  const merged: Array<{ text: string; quoted: boolean }> = [];
  for (const term of terms) {
    const previous = merged[merged.length - 1];
    const staysWithPrevious = previous && !previous.quoted && !term.quoted && (
      isLone(term.text) ||
      isLone(previous.text) ||
      (isNumber(term.text) && !isNumber(previous.text) && [...previous.text].length <= 4)
    );
    if (staysWithPrevious) previous.text = `${previous.text} ${term.text}`;
    else merged.push({ ...term });
  }
  return merged.map((term) => term.text);
}

/** A search may be retried with one word left out only when it has this many words. */
const FEWER_WORDS_MIN = 2;
const FEWER_WORDS_MAX = 6;
/** What is left must hold a word at least this long, or it matches half the catalogue. */
const FEWER_WORDS_ANCHOR_LENGTH = 4;

/**
 * The search with one word left out, once for each word. A search needs every
 * word in one record, so a single word the record spells differently ("Gog and
 * Magog" for the Dutch "Gog en Magog") empties the result. The caller counts
 * each and offers those that find something.
 *
 * Empty for a search with a quoted phrase, or one whose words `parseBphSearchTerms`
 * keeps together ("M 309", "PH 144"): taking a word out of a phrase makes a
 * different question, not a wider one.
 */
export function bphFewerWordQueries(q: string): Array<{ query: string; without: string }> {
  if (q.includes('"')) return [];
  const words = [...q.matchAll(/(?:\p{L}\.)+|[\p{L}\p{M}\p{N}]+/gu)].map((m) => m[0]);
  if (words.length < FEWER_WORDS_MIN || words.length > FEWER_WORDS_MAX) return [];
  if (parseBphSearchTerms(q).length !== words.length) return [];

  const queries: Array<{ query: string; without: string }> = [];
  words.forEach((without, i) => {
    const rest = words.filter((_, j) => j !== i);
    const anchored = rest.some((w) => [...normalizeBphSearchText(w)].length >= FEWER_WORDS_ANCHOR_LENGTH);
    const query = rest.join(' ');
    if (anchored && !queries.some((c) => c.query === query)) queries.push({ query, without });
  });
  return queries;
}

/**
 * One term as a PostgREST filter. A year-shaped term also matches the year
 * column, which the text columns do not carry, so "hermes 1650" works.
 */
function termFilter(term: string): string {
  return isYearShaped(term)
    ? `or(search_norm.ilike.%${term}%,year.eq.${term})`
    : `search_norm.ilike.%${term}%`;
}

/** What the current schema can answer. Detected and cached by the browsing route. */
export interface SchemaCaps {
  mode: 'new' | 'legacy';
  hasNormalizedColumns: boolean;
  hasFirstTranslationColumn: boolean;
}

/**
 * Apply every user-facing filter. Returns the narrowed query.
 *
 * Ordering is applied too, so a paged export walks the same sequence the screen
 * shows — otherwise "export the first 500" and "look at the first 500" differ.
 */
export function applyBphFilters<T extends FilterableQuery<T>>(query: T, f: BphFilters, caps: SchemaCaps): T {
  const { mode } = caps;
  const useNormCols = mode === 'new' && caps.hasNormalizedColumns;

  // Soft-deleted records (#6800) never appear in search or export. Applied
  // here so the browse route and the CSV export cannot disagree about it.
  if (mode === 'new') query = query.is('deleted_at', null);

  // Simple search across the whole record.
  if (f.q.length >= 2) {
    // A bare 3–4 digit query is almost always a publication year; the text
    // columns and the tsvector don't carry it, so "1545" otherwise found
    // nothing. Digits-only, so it is safe to inline into an .or() string.
    const yearQ = /^\d{3,4}$/.test(f.q) ? f.q : null;
    // UBN gets its own lane rather than living in `search_norm`, which is
    // matched with ILIKE '%q%'. UBNs are 1–5 digit numbers, so folding them in
    // would make every year search also match the UBNs containing those digits
    // (1545 would drag in 15450–15459, 11545, 21545, 31545…). Exact match for
    // an all-digit query is what "search by UBN" means; non-numeric UBNs
    // ("BPH 131", "PH144", "PH 2") still need a substring match. Reported by
    // José Bouman — searching a UBN returned nothing.
    const ubnLane = /^\d+$/.test(f.q) ? `ubn.eq.${f.q}` : `ubn.ilike.%${sanitizeFilterValue(f.q)}%`;
    if (useNormCols) {
      if (yearQ) {
        query = query.or(`search_norm.ilike.%${yearQ}%,year.eq.${yearQ},${ubnLane}`);
      } else {
        const terms = parseBphSearchTerms(f.q);
        if (terms.length === 0) {
          query = query.or(ubnLane);
        } else {
          const words = terms.map(termFilter);
          query = query.or(`${words.length === 1 ? words[0] : `and(${words.join(',')})`},${ubnLane}`);
        }
      }
    } else if (mode === 'new') {
      if (yearQ) {
        // A tsvector match can't be OR'd with a column filter in one .or();
        // for a pure year, match the year column directly.
        query = query.eq('year', Number(yearQ));
      } else {
        query = query.textSearch('search_tsv', sanitizeFilterValue(f.q), { type: 'websearch', config: 'simple' });
      }
    } else {
      const safe = sanitizeFilterValue(f.q);
      query = yearQ
        ? query.or(`title.ilike.%${yearQ}%,author.ilike.%${yearQ}%,shelf_mark.ilike.%${yearQ}%,year.eq.${yearQ}`)
        : query.or(`title.ilike.%${safe}%,author.ilike.%${safe}%,shelf_mark.ilike.%${safe}%`);
    }
  }

  // Per-field advanced search. The `*_norm` columns roll a standard field up
  // with its variants (author_norm covers author + variant_author + pseudonym),
  // so one ilike replaces the .or() chain when they exist.
  const ilikeFilter = (col: string, val: string) => {
    if (!val) return;
    const safe = sanitizeFilterValue(val);
    // Not sanitised: `.ilike()` is a single filter rather than an `.or()` string, so
    // a comma is safe here, and the catalogue files every author as "Surname, Name".
    const normVal = normalizeBphSearchText(val);
    if (mode === 'new') {
      if (useNormCols && normVal.length > 0) {
        query = query.ilike(col === 'shelf_mark' ? 'shelf_mark_norm' : `${col}_norm`, `%${normVal}%`);
        return;
      }
      const columns: readonly string[] = col === 'shelf_mark'
        ? ['shelf_mark', 'state_shelf_mark']
        : BPH_NAME_FIELD_COLUMNS[col as keyof typeof BPH_NAME_FIELD_COLUMNS] ?? [col];
      query = columns.length > 1
        ? query.or(columns.map((c) => `${c}.ilike.%${safe}%`).join(','))
        : query.ilike(columns[0], `%${safe}%`);
    } else if (['author', 'title', 'place', 'printer', 'publisher', 'shelf_mark'].includes(col)) {
      // Legacy schema has only these; editor / language / provenance are
      // silently dropped rather than erroring.
      query = query.ilike(col, `%${safe}%`);
    }
  };
  ilikeFilter('author', f.author);
  ilikeFilter('title', f.title);
  ilikeFilter('editor', f.editor);
  ilikeFilter('place', f.place);
  ilikeFilter('printer', f.printer);
  ilikeFilter('publisher', f.publisher);
  ilikeFilter('shelf_mark', f.shelfMark);

  if (f.keyword) query = query.eq('keywords', f.keyword);
  if (mode === 'new') {
    if (f.language) query = query.eq('language', f.language);
    if (f.provenance) query = query.eq('provenance', f.provenance);
  }

  if (f.yearFrom !== null && !Number.isNaN(f.yearFrom)) query = query.gte('year', f.yearFrom);
  if (f.yearTo !== null && !Number.isNaN(f.yearTo)) query = query.lte('year', f.yearTo);

  if (f.digitized === 'true') {
    query = mode === 'new'
      ? query.or('sl_book_id.not.is.null,ia_identifier.not.is.null')
      : query.not('ia_identifier', 'is', null);
  } else if (f.digitized === 'sl' && mode === 'new') {
    query = query.not('sl_book_id', 'is', null);
  } else if (f.digitized === 'held' && mode === 'new') {
    // Catalogue entries with a non-null `present_location` are books physically
    // in the building (Leeszaal, Depot, …). Catalogue-only references and works
    // held elsewhere have null present_location. Requested by Paul Dijstelberge
    // — visitors wanted a way to see just the volumes they could ask to consult.
    query = query.not('present_location', 'is', null);
  } else if (f.digitized === 'false') {
    query = mode === 'new'
      ? query.is('sl_book_id', null).is('ia_identifier', null)
      : query.is('ia_identifier', null);
  }

  if (f.firstTranslation) {
    if (mode === 'new' && caps.hasFirstTranslationColumn) {
      query = query.eq('is_first_translation', true);
    } else {
      // No column → return nothing. PostgREST has no clean "always false"
      // predicate; use a sentinel that cannot appear in sl_book_id.
      query = query.eq('sl_book_id', '__no_first_translations__');
    }
  }

  return applyBphSort(query, f.sort, mode);
}

/** Result ordering. nullsFirst:false everywhere so null titles never lead. */
export function applyBphSort<T extends FilterableQuery<T>>(query: T, sort: string, mode: 'new' | 'legacy' = 'new'): T {
  // Filing order: `author_sort` and `title_sort` ignore leading brackets and
  // quotes, so "[Fludd, Robert]" files under F as on a card catalogue
  // (scripts/migration/add-bph-filing-sort-columns.sql). The legacy schema lacks them.
  const author = mode === 'new' ? 'author_sort' : 'author';
  const title = mode === 'new' ? 'title_sort' : 'title';
  const ordered = applySortColumns(query, sort, author, title);
  // A final unique key, so records that tie (copies of one edition share author
  // and title) keep one order across pages and a paged walk neither repeats nor
  // skips a record. The legacy schema has no uuid.
  return mode === 'new' ? ordered.order('uuid', { ascending: true }) : ordered;
}

function applySortColumns<T extends FilterableQuery<T>>(query: T, sort: string, author: string, title: string): T {
  switch (sort) {
    case 'year_asc':
      return query.order('year', { ascending: true, nullsFirst: false }).order(title, { ascending: true });
    case 'year_desc':
      return query.order('year', { ascending: false, nullsFirst: false }).order(title, { ascending: true });
    // Best match orders each of its tiers by author (see bphBestMatchTiers).
    case 'relevance':
    case 'author':
      return query.order(author, { ascending: true, nullsFirst: false }).order(title, { ascending: true });
    case 'author_desc':
      return query.order(author, { ascending: false, nullsFirst: false }).order(title, { ascending: true });
    case 'title_desc':
      return query.order(title, { ascending: false, nullsFirst: false });
    case 'shelfmark':
      return query.order('shelf_mark', { ascending: true, nullsFirst: false }).order(title, { ascending: true });
    default:
      return query.order(title, { ascending: true });
  }
}

/**
 * Best match, as a catalogue files it: works BY the name, then works whose
 * title holds the words (often works ABOUT the name), then works that mention
 * the words only elsewhere (notes, imprint, bibliography). "Every search word"
 * in each case. Each tier is in author order. No score: the rule is one sentence
 * a librarian can check against any result.
 *
 * Returns the three tiers, each as the `.or()` filters that select it, or null
 * when Best match does not apply (another sort, no words, or a schema without the
 * *_norm columns), in which case the caller runs one query as usual. author_norm
 * and title_norm are non-null on every row, so the tiers partition the result
 * exactly: their counts add up to the plain search's.
 */
export function bphBestMatchTiers(f: BphFilters, caps: SchemaCaps): string[][] | null {
  if (f.sort !== 'relevance' || caps.mode !== 'new' || !caps.hasNormalizedColumns || f.q.length < 2) return null;
  const terms = parseBphSearchTerms(f.q);
  if (terms.length === 0) return null;
  const byAuthor = `and(${terms.map((t) => `author_norm.ilike.%${t}%`).join(',')})`;
  const inTitle = `and(${terms.map((t) => `title_norm.ilike.%${t}%`).join(',')})`;
  return [
    [byAuthor],
    [inTitle, `not.${byAuthor}`],
    [`not.${byAuthor}`, `not.${inTitle}`],
  ];
}
