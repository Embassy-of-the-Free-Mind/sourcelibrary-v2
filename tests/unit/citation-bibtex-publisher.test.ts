/**
 * BibTeX never says Source Library published the original (#8570).
 *
 * A member found `publisher = {Source Library}` on a 1534 book whose title page
 * prints no printer: the empty-publisher fallback claimed we published it.
 */
import { describe, it, expect } from 'vitest';
import { generateCitations } from '@/lib/citation';
import type { Book } from '@/lib/types';

const base = {
  id: 'bk1',
  slug: 'a-book',
  title: 'A Title',
  author: 'Aristotle',
  published: '1534',
  language: 'Latin',
} as unknown as Book;

const bibtex = (book: Book) =>
  generateCitations(book, 5, 'bk1', 'pg1', 'https://sourcelibrary.org').bibtex;

describe('bibtex publisher', () => {
  // Since v3#2181 a translation's entry is for our own edition, so `publisher` is ours beside
  // OUR year or none, and the printer of the 1534 book is `origpublisher`. What was reported
  // stays forbidden: our name as publisher beside 1534.
  it('names no original printer when none is recorded, and never us beside the old year', () => {
    const b = bibtex(base);
    expect(b).not.toMatch(/origpublisher\s*=/);
    expect(b).not.toMatch(/^ {2}year = \{1534\}/m);
    expect(b).toContain('origdate = {1534}');
    expect(b).toContain('translator = {{Source Library}}');
  });

  it('a book printed in English: no publisher at all when none is recorded', () => {
    const b = bibtex({ ...base, language: 'English' } as Book);
    expect(b).not.toMatch(/publisher\s*=/);
    expect(b).toContain('year = {1534}');
  });

  it('keeps the recorded printer', () => {
    expect(bibtex({ ...base, publisher: 'Froben' } as Book)).toContain('origpublisher = {Froben}');
    expect(bibtex({ ...base, language: 'English', publisher: 'Froben' } as Book)).toContain('  publisher = {Froben}');
  });
});
