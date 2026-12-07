import { describe, expect, it } from 'vitest';
import { parseShelf } from '@/lib/shelf';

const edition = { url: 'https://images.sourcelibrary.org/article-epubs/x-12345678.epub', mb: 9.8 };

describe('shelf manifest', () => {
  it('keeps a book with at least one edition', () => {
    const m = parseShelf({ version: 1, updated: '2026-11-13', books: [{ slug: 'sacred-baths', title: 'Sacred Baths', colour: edition }] });
    expect(m.books).toHaveLength(1);
    expect(m.books[0].eink).toBeUndefined();
  });

  it('drops an entry with no file, a bad slug or a link that is not https', () => {
    const m = parseShelf({
      version: 1,
      updated: '',
      books: [
        { slug: 'no-file', title: 'No file' },
        { slug: '../etc', title: 'Bad slug', colour: edition },
        { slug: 'bad-link', title: 'Bad link', colour: { url: 'javascript:alert(1)', mb: 1 } },
        { slug: 'good', title: 'Good', eink: edition },
      ],
    });
    expect(m.books.map((b) => b.slug)).toEqual(['good']);
  });

  it('throws on a manifest of another shape, so a cached page is kept', () => {
    expect(() => parseShelf({ 'sacred-baths': { title: 'Sacred Baths' } })).toThrow();
    expect(() => parseShelf(null)).toThrow();
  });
});
