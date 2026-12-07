/**
 * PRIOR ART: src/lib/semantic-coverage.ts — the same idea for the meaning lane ("an empty semantic
 * result is not evidence of absence"), written as a caveat for API callers and agents; it says
 * nothing about pages with no text at all. src/lib/translation-completeness.ts — percentages for
 * cards. src/lib/bph-catalog-suggest.ts (#986) — the catalogue's empty result. None tells a reader
 * of the in-book search what part of the book the search could read.
 *
 * What a search inside a book can honestly say when it finds nothing (#990).
 *
 * "No results" reads as "the word is not in this book". Measured on 30 days of in-book searches
 * (25 November 2026): 506 ended on nothing, and 265 of them were in books whose text is not all
 * there yet. For those the true answer is "we cannot tell you yet", and the book's stored
 * `translation_state` already knows it.
 *
 * Every note is a stored fact about the book. None is a guess about the word. The rungs and their
 * thresholds are read from `translation_state` (src/lib/page-counts.ts); no rule is re-typed here.
 */
import type { TranslationRung } from './page-counts';

/** The part of `books.translation_state` the search response carries when it finds nothing. */
export interface BookTextState {
  rung: TranslationRung;
  english_original: boolean;
  /** Pages with a transcription. */
  ocr: number;
  /** Pages that can carry text: all pages less the blank ones. */
  whole: number;
  translated: number;
  translatable: number;
  /** All pages of the book, the range a typed page number is checked against. */
  pages: number;
}

export type EmptySearchNote =
  /** Nothing is transcribed, so no search could find anything. */
  | { kind: 'no_text' }
  /** Under the ladder's coverage bar: part of the book has no text to search. */
  | { kind: 'transcribing'; ocr: number; whole: number }
  /** Transcribed, but the English translation is missing or partial; an English word has less to match. */
  | { kind: 'translating'; translated: number; translatable: number }
  /** The reader typed a page number into the search box. */
  | { kind: 'page_number'; page: number };

/**
 * The book fields bookTextState() reads. Sub-fields, never the whole `translation_state`: the search
 * route also projects `translation_state.english_original` (ENGLISH_ORIGINAL_BOOK_PROJECTION), and
 * Mongo refuses a projection that names a document and one of its fields ("Path collision"). The
 * first version of this did exactly that and every in-book search answered 500.
 */
export const BOOK_TEXT_STATE_PROJECTION = {
  pages_count: 1,
  'translation_state.rung': 1,
  'translation_state.english_original': 1,
  'translation_state.ocr': 1,
  'translation_state.whole': 1,
  'translation_state.translated': 1,
  'translation_state.translatable': 1,
} as const;

const RUNGS: readonly string[] = ['no_pages', 'no_text', 'transcribing', 'transcribed', 'translating', 'readable', 'complete'];
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/**
 * The state to send with an empty result, from a book document. Null when the book carries no stamped
 * `translation_state`: an unknown state says nothing, it does not read as "no text".
 */
export function bookTextState(book: Record<string, unknown> | null | undefined): BookTextState | null {
  // Reads `pages_count` and `translation_state`; typed loosely because the caller holds a Mongo document.
  const s = book?.translation_state as Record<string, unknown> | null | undefined;
  if (!s || typeof s.rung !== 'string' || !RUNGS.includes(s.rung)) return null;
  return {
    rung: s.rung as TranslationRung,
    english_original: s.english_original === true,
    ocr: count(s.ocr),
    whole: count(s.whole),
    translated: count(s.translated),
    translatable: count(s.translatable),
    pages: count(book?.pages_count),
  };
}

/**
 * Below this, a match by meaning alone is drift: the nearest page in the book, not a related one.
 * The calibration search_concept documents (0.70+ on topic, 0.55 to 0.70 weak, below 0.55 drift).
 * Measured on production, 25 November 2026: the nonsense word "zzqxvwk" returned seven pages of a
 * commentary on Manu, all found by meaning alone, at 0.52 to 0.53.
 */
export const MEANING_DRIFT_BELOW = 0.55;

/**
 * True when a search inside a book found no page that prints the words and nothing near in meaning
 * either: no results at all, or only pages found by meaning alone whose best score is drift.
 *
 * One rule for both readers of the search (#1034). The assistant tool has said "no page of this
 * book prints these exact words" since #3699; the site listed the same drift pages as "7 pages
 * match", which also kept the empty-result note (#990) from ever showing in a translated book.
 * `score` is the absolute score the search route returns, never a within-book rank.
 */
export function wordsAbsent(results: ReadonlyArray<{ found_by?: unknown; score?: unknown }>): boolean {
  // Typed loosely: the assistant route calls this on the search route's JSON.
  if (results.some((r) => r.found_by !== 'semantic')) return false;
  const top = Math.max(0, ...results.map((r) => Number(r.score) || 0));
  return top < MEANING_DRIFT_BELOW;
}

/** A query that is only a page number of this book, e.g. "17". */
export function typedPageNumber(query: string, pages: number): number | null {
  const m = /^\s*(?:p(?:age|\.)?\s*)?(\d{1,5})\s*$/i.exec(query);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= pages ? n : null;
}

/** The notes for an empty result, most important first. Empty when the book's text is all there. */
export function emptySearchNotes(query: string, state: BookTextState | null | undefined): EmptySearchNote[] {
  if (!state) return [];
  const notes: EmptySearchNote[] = [];
  if (state.rung === 'no_pages' || state.rung === 'no_text') {
    notes.push({ kind: 'no_text' });
  } else if (state.rung === 'transcribing') {
    notes.push({ kind: 'transcribing', ocr: state.ocr, whole: state.whole });
  } else if (!state.english_original && (state.rung === 'transcribed' || state.rung === 'translating')) {
    notes.push({ kind: 'translating', translated: state.translated, translatable: state.translatable });
  }
  const page = typedPageNumber(query, state.pages);
  if (page !== null) notes.push({ kind: 'page_number', page });
  return notes;
}

/** English wording, shared by the search page and the book page's search box. */
export function emptySearchNoteText(note: Exclude<EmptySearchNote, { kind: 'page_number' }>): string {
  const n = (v: number) => v.toLocaleString('en-US');
  switch (note.kind) {
    case 'no_text':
      return 'This book has not been transcribed yet, so its text cannot be searched.';
    case 'transcribing':
      return `${n(note.ocr)} of ${n(note.whole)} pages are transcribed so far. The search reads only those pages.`;
    case 'translating':
      return note.translated === 0
        ? 'This book is transcribed but not yet translated. The search reads the original text, so try a word in the language of the book.'
        : `${n(note.translated)} of ${n(note.translatable)} pages are translated into English so far. On the other pages the search reads only the original text.`;
  }
}
