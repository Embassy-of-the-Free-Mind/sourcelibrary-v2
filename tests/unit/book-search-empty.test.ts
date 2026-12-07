/**
 * What a search inside a book says when it finds nothing (#990). Each note must be a stored fact
 * about the book; a book whose text is all there gets none, and an unknown state says nothing.
 */
import { describe, it, expect } from 'vitest';
import { bookTextState, emptySearchNotes, emptySearchNoteText, typedPageNumber, wordsAbsent, BOOK_TEXT_STATE_PROJECTION, MEANING_DRIFT_BELOW, type BookTextState } from '@/lib/book-search-empty';
import { computeTranslationState } from '@/lib/page-counts';
import { ENGLISH_ORIGINAL_BOOK_PROJECTION } from '@/lib/english-original-text';

/** A book document as the search route reads it, with the state the real ladder computes. */
function book(counts: { pages_count: number; pages_ocr: number; pages_translated: number; pages_blank?: number }, language = 'Latin') {
  return { pages_count: counts.pages_count, translation_state: computeTranslationState(counts, { language }) };
}
const state = (...a: Parameters<typeof book>): BookTextState => bookTextState(book(...a))!;

describe('emptySearchNotes: one note per thing we know', () => {
  it('a book with no transcription says the text cannot be searched', () => {
    const notes = emptySearchNotes('mercury', state({ pages_count: 300, pages_ocr: 0, pages_translated: 0 }));
    expect(notes).toEqual([{ kind: 'no_text' }]);
    expect(emptySearchNoteText(notes[0] as { kind: 'no_text' })).toMatch(/not been transcribed yet/);
  });

  it('a partly transcribed book gives the two counts, against pages that can carry text', () => {
    const notes = emptySearchNotes('mercury', state({ pages_count: 420, pages_ocr: 34, pages_translated: 34, pages_blank: 20 }));
    expect(notes).toEqual([{ kind: 'transcribing', ocr: 34, whole: 400 }]);
    expect(emptySearchNoteText(notes[0] as { kind: 'transcribing'; ocr: number; whole: number }))
      .toBe('34 of 400 pages are transcribed so far. The search reads only those pages.');
  });

  it('a transcribed, half-translated book gives the translation counts', () => {
    const notes = emptySearchNotes('mercury', state({ pages_count: 400, pages_ocr: 400, pages_translated: 120 }));
    expect(notes).toEqual([{ kind: 'translating', translated: 120, translatable: 400 }]);
    expect(emptySearchNoteText(notes[0] as { kind: 'translating'; translated: number; translatable: number }))
      .toMatch(/^120 of 400 pages are translated into English so far\./);
  });

  it('a transcribed book with no translation says to search in the language of the book', () => {
    const notes = emptySearchNotes('mercury', state({ pages_count: 400, pages_ocr: 400, pages_translated: 0 }));
    expect(emptySearchNoteText(notes[0] as { kind: 'translating'; translated: number; translatable: number }))
      .toMatch(/not yet translated.*language of the book/);
  });

  it('an English original that is fully transcribed gets no note: there is no translation to wait for', () => {
    expect(emptySearchNotes('mercury', state({ pages_count: 400, pages_ocr: 400, pages_translated: 0 }, 'English'))).toEqual([]);
  });

  it('a fully transcribed and translated book gets no note: the plain "no results" is the whole truth we hold', () => {
    expect(emptySearchNotes('mercury', state({ pages_count: 400, pages_ocr: 400, pages_translated: 400 }))).toEqual([]);
    // readable (over 90%) is treated as all there: the ladder's own bar, not a second threshold.
    expect(emptySearchNotes('mercury', state({ pages_count: 400, pages_ocr: 400, pages_translated: 380 }))).toEqual([]);
  });

  it('an unknown state says nothing (it must not read as "no text")', () => {
    expect(emptySearchNotes('mercury', null)).toEqual([]);
    expect(bookTextState(null)).toBeNull();
    expect(bookTextState({ pages_count: 300 })).toBeNull();
    expect(bookTextState({ pages_count: 300, translation_state: { rung: 'made-up' } })).toBeNull();
  });
});

describe('wordsAbsent: no page prints the words and nothing is near in meaning (#1034)', () => {
  // The production case, 25 November 2026: "zzqxvwk" in a commentary on Manu.
  const drift = [0.531, 0.528, 0.524, 0.522, 0.521, 0.52, 0.532].map((score) => ({ found_by: 'semantic', score }));

  it('seven pages found by meaning alone, all under the drift line, are not matches', () => {
    expect(wordsAbsent(drift)).toBe(true);
  });

  it('an empty result is absent too', () => {
    expect(wordsAbsent([])).toBe(true);
  });

  it('one page that prints the word is a match, whatever the rest score', () => {
    expect(wordsAbsent([...drift, { found_by: 'keyword', score: 1 }])).toBe(false);
    expect(wordsAbsent([...drift, { found_by: 'both', score: 1 }])).toBe(false);
    // A multi-word query printed only in scattered pieces scores low, and is still a printed match.
    expect(wordsAbsent([{ found_by: 'keyword', score: 0.1 }])).toBe(false);
  });

  it('a page near in meaning is kept: the line is the documented one, not a stricter one', () => {
    expect(wordsAbsent([...drift, { found_by: 'semantic', score: MEANING_DRIFT_BELOW }])).toBe(false);
    expect(wordsAbsent([{ found_by: 'semantic', score: 0.549 }])).toBe(true);
    expect(MEANING_DRIFT_BELOW).toBe(0.55);
  });

  it('a result that does not say how it was found counts as printed (never hide what we cannot classify)', () => {
    expect(wordsAbsent([{ score: 0.3 }])).toBe(false);
  });
});

describe('the projection the search route sends to Mongo', () => {
  it('never names a document and one of its fields (Mongo answers "Path collision" and the search fails)', () => {
    // The route spreads both. The first version projected the whole `translation_state` beside
    // `translation_state.english_original`; types and unit tests passed and every search was a 500.
    const keys = Object.keys({ id: 1, visible: 1, hidden: 1, pages_translated: 1, ...BOOK_TEXT_STATE_PROJECTION, ...ENGLISH_ORIGINAL_BOOK_PROJECTION });
    const collisions = keys.filter((k) => keys.some((other) => other !== k && other.startsWith(`${k}.`)));
    expect(collisions).toEqual([]);
  });

  it('covers every field bookTextState reads', () => {
    const projected = (doc: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(BOOK_TEXT_STATE_PROJECTION)) {
        const [top, sub] = key.split('.');
        if (!sub) out[top] = doc[top];
        else (out[top] ??= {}), ((out[top] as Record<string, unknown>)[sub] = (doc[top] as Record<string, unknown>)[sub]);
      }
      return out;
    };
    const full = book({ pages_count: 420, pages_ocr: 34, pages_translated: 30, pages_blank: 20 });
    expect(bookTextState(projected(full))).toEqual(bookTextState(full));
  });
});

describe('a page number typed into the search box', () => {
  it('offers the page when the number is a page of this book', () => {
    const s = state({ pages_count: 400, pages_ocr: 400, pages_translated: 400 });
    expect(emptySearchNotes('17', s)).toEqual([{ kind: 'page_number', page: 17 }]);
    expect(emptySearchNotes(' p. 17 ', s)).toEqual([{ kind: 'page_number', page: 17 }]);
    expect(emptySearchNotes('page 400', s)).toEqual([{ kind: 'page_number', page: 400 }]);
  });

  it('does not offer a page the book does not have, or a year, or a number inside words', () => {
    expect(typedPageNumber('401', 400)).toBeNull();
    expect(typedPageNumber('0', 400)).toBeNull();
    expect(typedPageNumber('1658', 400)).toBeNull();
    expect(typedPageNumber('chapter 17', 400)).toBeNull();
    expect(typedPageNumber('17 herbs', 400)).toBeNull();
  });

  it('comes after the note about the text, and also on a book with no text (the scan is still there)', () => {
    expect(emptySearchNotes('17', state({ pages_count: 300, pages_ocr: 0, pages_translated: 0 })))
      .toEqual([{ kind: 'no_text' }, { kind: 'page_number', page: 17 }]);
  });
});
