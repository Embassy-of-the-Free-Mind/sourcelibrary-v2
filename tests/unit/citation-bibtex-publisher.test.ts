/**
 * BibTeX `publisher` names the original printer, or nothing (#8570).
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
  it('omits publisher when none is recorded', () => {
    const b = bibtex(base);
    expect(b).not.toMatch(/publisher\s*=/);
    // The translation credit is still there, in its own field.
    expect(b).toContain('translator = {Source Library}');
  });

  it('keeps the recorded printer', () => {
    expect(bibtex({ ...base, publisher: 'Froben' } as Book)).toContain('publisher = {Froben}');
  });
});
