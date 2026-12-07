import { describe, it, expect } from 'vitest';
import { bookIsIndexable, BOOK_INDEXABLE_FILTER } from '@/lib/book-indexable';

describe('bookIsIndexable', () => {
  it.each([
    [{ pages_ocr: 0, pages_translated: 0 }, false],
    [{ pages_ocr: 0, pages_translated: 5 }, false],
    [{ pages_ocr: 1, pages_translated: 0 }, false],
    [{ pages_ocr: 3, pages_translated: 0 }, false],
    [{ pages_ocr: 3, pages_translated: 1 }, true],
    [{ pages_ocr: 4, pages_translated: 0 }, true],
    [{ pages_ocr: 300 }, true],
    [{}, true],
    [{ pages_ocr: null, pages_translated: null }, true],
  ])('%j -> %s', (book, expected) => {
    expect(bookIsIndexable(book)).toBe(expected);
  });
});

// The Mongo filter must say what the function says, or the sitemap and the page drift.
function matches(filter: Record<string, unknown>, doc: Record<string, unknown>): boolean {
  const clauses = (filter as { $or: Record<string, unknown>[] }).$or;
  return clauses.some((c) => Object.entries(c).every(([field, cond]) => {
    const v = doc[field];
    if (cond === null) return v == null;
    const gt = (cond as { $gt: number }).$gt;
    return typeof v === 'number' && v > gt;
  }));
}

describe('BOOK_INDEXABLE_FILTER agrees with bookIsIndexable', () => {
  const values = [undefined, null, 0, 1, 2, 3, 4, 50];
  for (const ocr of values) {
    for (const tr of values) {
      it(`pages_ocr=${ocr} pages_translated=${tr}`, () => {
        const doc: Record<string, unknown> = {};
        if (ocr !== undefined) doc.pages_ocr = ocr;
        if (tr !== undefined) doc.pages_translated = tr;
        expect(matches(BOOK_INDEXABLE_FILTER, doc)).toBe(bookIsIndexable(doc as { pages_ocr?: number | null; pages_translated?: number | null }));
      });
    }
  }
});
