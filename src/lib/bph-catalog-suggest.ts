/**
 * "Did you mean?" for the BPH catalogue: turn a query that found nothing into
 * the closest query made of words the catalogue actually holds.
 *
 * PRIOR ART: src/lib/fuzzy.ts (`findSuggestions`) with /api/search/suggest — its
 * vocabulary is the main library's whole titles and index terms, so it does not
 * know names only the catalogue holds, and it matches a query against a whole
 * phrase, so it cannot correct one word of two. `levenshtein` is reused from it.
 *
 * This module is pure. The route feeds it rows and then confirms each candidate
 * with a real count, because a corrected query is not guaranteed to find anything,
 * least of all under the filters the reader has on.
 */

import { levenshtein } from '@/lib/fuzzy';
import { normalizeBphSearchText } from '@/lib/text-normalize';
import {
  BPH_NAME_FIELD_COLUMNS,
  bphFewerWordQueries,
  hasBphNarrowing,
  withoutBphNarrowing,
  type BphFilters,
} from '@/lib/bph-catalog-filters';

/**
 * Public columns only. `search_norm` feeds a public box and deliberately leaves
 * out staff notes, prices and workflow fields, because a match would disclose
 * them (scripts/migration/expand-bph-search-norm.sql). A suggestion discloses
 * the word itself, so this list must stay a subset of the columns named there;
 * tests/unit/bph-catalog-suggest.test.ts reads that file and checks it.
 *
 * Every name field of the Advanced form is here by construction, plus the full
 * title and the subject keywords. Free-text notes (remarks, bibliography) are
 * left out on purpose: measured on 30 days of failed searches (2026-11-25) they
 * corrected none that the name fields did not, and more words mean more wrong
 * corrections.
 */
export const BPH_VOCABULARY_COLUMNS: readonly string[] = [
  ...new Set<string>([...Object.values(BPH_NAME_FIELD_COLUMNS).flat(), 'full_title', 'keywords']),
];

/** Words shorter than this are never in the vocabulary. */
const MIN_WORD_LENGTH = 4;

/** A shorter typed word is too easily one edit away from an unrelated word. */
const MIN_CORRECTABLE_LENGTH = 6;

/** Letters, combining marks and digits in any script, so Greek and Hebrew stay whole. */
const WORD = /[\p{L}\p{M}\p{N}]+/gu;

const isNumeric = (word: string) => /^\p{N}+$/u.test(word);

export interface VocabularyWord {
  /** The spelling most often printed in the catalogue, shown to the reader. */
  display: string;
  /** How many times the word occurs across the catalogue's public fields. */
  count: number;
}

/** Normalised word → how the catalogue spells it, and how often. */
export type BphVocabulary = Map<string, VocabularyWord>;

/** Build the vocabulary from catalogue rows, reading only the public columns. */
export function buildBphVocabulary(rows: Iterable<Record<string, unknown>>): BphVocabulary {
  const spellings = new Map<string, Map<string, number>>();
  for (const row of rows) {
    for (const column of BPH_VOCABULARY_COLUMNS) {
      const value = row[column];
      if (typeof value !== 'string') continue;
      for (const word of value.match(WORD) ?? []) {
        if (isNumeric(word)) continue;
        const norm = normalizeBphSearchText(word);
        if ([...norm].length < MIN_WORD_LENGTH) continue;
        const forms = spellings.get(norm) ?? new Map<string, number>();
        forms.set(word, (forms.get(word) ?? 0) + 1);
        spellings.set(norm, forms);
      }
    }
  }

  const vocabulary: BphVocabulary = new Map();
  for (const [norm, forms] of spellings) {
    let display = '';
    let best = 0;
    let count = 0;
    for (const [form, n] of forms) {
      count += n;
      if (n > best) {
        best = n;
        display = form;
      }
    }
    vocabulary.set(norm, { display, count });
  }
  return vocabulary;
}

/**
 * The vocabulary as compact JSON for the shared data cache, which refuses items
 * over 2 MB. The normalised key is left out because it can be recomputed.
 */
export type BphVocabularyWords = Array<[display: string, count: number]>;

export function vocabularyToWords(vocabulary: BphVocabulary): BphVocabularyWords {
  return [...vocabulary.values()].map((w) => [w.display, w.count]);
}

export function vocabularyFromWords(words: BphVocabularyWords): BphVocabulary {
  return new Map(words.map(([display, count]) => [normalizeBphSearchText(display), { display, count }]));
}

/**
 * Stricter than `findSuggestions`, and set against what readers actually typed
 * into this box (2026-11-06, 300 logged zero-result searches). Its scale gave
 * "vampires" → "empires" and "grimorio" → "Gregorio", and short words gave
 * "coxe" → "code". These limits keep "artistotle", "rozacrucians", "tritemius"
 * and "hermes trimesgistro", and lose those.
 */
function maxDistanceFor(length: number): number {
  if (length <= 9) return 1;
  if (length <= 11) return 2;
  return 3;
}

/** Closest vocabulary words: nearest first, the commoner word winning a tie. */
function closestWords(norm: string, vocabulary: BphVocabulary, limit: number): string[] {
  const maxDistance = maxDistanceFor([...norm].length);
  const firstLetter = [...norm][0];
  const scored: Array<{ display: string; distance: number; count: number }> = [];
  for (const [candidate, word] of vocabulary) {
    // People rarely mistype the first letter; a different one means a different word.
    if ([...candidate][0] !== firstLetter) continue;
    if (Math.abs(candidate.length - norm.length) > maxDistance) continue;
    const distance = levenshtein(norm, candidate);
    if (distance <= maxDistance) scored.push({ display: word.display, distance, count: word.count });
  }
  scored.sort((a, b) => a.distance - b.distance || b.count - a.count);
  return scored.slice(0, limit).map((s) => s.display);
}

/**
 * Corrected versions of `query`, best first. Empty when every word is already
 * known, or when an unknown word has nothing close to it. Words the catalogue
 * knows, numbers and short words are left as typed.
 */
export function suggestBphQueries(query: string, vocabulary: BphVocabulary, limit = 3): string[] {
  const replacements = new Map<string, string[]>();
  for (const word of query.match(WORD) ?? []) {
    if (isNumeric(word)) continue;
    const norm = normalizeBphSearchText(word);
    if ([...norm].length < MIN_CORRECTABLE_LENGTH || vocabulary.has(norm)) continue;
    const closest = closestWords(norm, vocabulary, limit);
    if (closest.length > 0) replacements.set(word, closest);
  }
  if (replacements.size === 0) return [];

  // The nth candidate takes each misspelt word's nth-closest correction, or its
  // last one when that word has fewer.
  const candidates = new Set<string>();
  for (let i = 0; i < limit; i++) {
    candidates.add(
      query.replace(WORD, (word) => {
        const closest = replacements.get(word);
        return closest ? closest[Math.min(i, closest.length - 1)] : word;
      }),
    );
  }
  return [...candidates];
}

/** A search that would find something where the reader's search found nothing. */
export interface BphWiderSearch {
  /** Works holding the same words once the reader's filters are off; null when no filter is on or none do. */
  unfilteredTotal: number | null;
  /** A corrected spelling that finds something, and whether only outside the reader's filters. */
  suggestion: string | null;
  suggestionOutsideFilters: boolean;
  /** How many works `suggestion` finds; 0 when there is none. */
  total: number;
  /** The search with one word left out, most specific first. */
  fewerWords: Array<{ query: string; without: string; total: number; outsideFilters: boolean }>;
}

const NOTHING_WIDER: BphWiderSearch = {
  unfilteredTotal: null,
  suggestion: null,
  suggestionOutsideFilters: false,
  total: 0,
  fewerWords: [],
};

/** At most this many one-word-fewer searches are offered. */
const MAX_FEWER_WORD_OFFERS = 2;

/**
 * What to offer after a search that found nothing. One thing is changed at a
 * time, the smallest change first, and the first that finds something is the
 * answer: the filters, then the spelling, then one word. Each offer was counted,
 * so no link leads to another empty page.
 *
 * Measured on 30 days of failed catalogue searches (1,123, 2026-11-25): in 39% the
 * catalogue held the words and a filter hid them (mostly the digitised-only view),
 * in 15% a spelling was correctable, in 18% one word was the obstacle. Before
 * #984 only the spelling case was answered.
 *
 * `count` runs the real search and returns its total. `vocabulary` is a function
 * because loading it reads the whole table and the first step does not need it.
 */
export async function widerBphSearch(
  filters: BphFilters,
  vocabulary: () => Promise<BphVocabulary>,
  count: (filters: BphFilters) => Promise<number>,
): Promise<BphWiderSearch> {
  const narrowed = hasBphNarrowing(filters);
  const open = withoutBphNarrowing(filters);

  if (narrowed) {
    const unfilteredTotal = await count(open);
    if (unfilteredTotal > 0) return { ...NOTHING_WIDER, unfilteredTotal };
  }

  // Inside the reader's filters first; outside them only if that finds nothing.
  const scopes = narrowed
    ? [{ base: filters, outsideFilters: false }, { base: open, outsideFilters: true }]
    : [{ base: filters, outsideFilters: false }];

  const candidates = suggestBphQueries(filters.q, await vocabulary());
  for (const { base, outsideFilters } of scopes) {
    for (const suggestion of candidates) {
      const total = await count({ ...base, q: suggestion });
      if (total > 0) return { ...NOTHING_WIDER, suggestion, suggestionOutsideFilters: outsideFilters, total };
    }
  }

  const fewer = bphFewerWordQueries(filters.q);
  for (const { base, outsideFilters } of scopes) {
    const counted = await Promise.all(
      fewer.map(async (c) => ({ ...c, total: await count({ ...base, q: c.query }), outsideFilters })),
    );
    const found = counted.filter((c) => c.total > 0).sort((a, b) => a.total - b.total);
    if (found.length > 0) return { ...NOTHING_WIDER, fewerWords: found.slice(0, MAX_FEWER_WORD_OFFERS) };
  }

  return NOTHING_WIDER;
}
