import { describe, it, expect } from 'vitest';
import { bphBookRedirectTarget } from '@/lib/bph-book-redirect';

const BPH = new Set(['bph-book', 'bph-id-123', 'café-book']);
const t = (path: string, search = '') => bphBookRedirectTarget(path, search, (s) => BPH.has(s));

describe('bphBookRedirectTarget', () => {
  it('redirects slug and id forms to the BPH host', () => {
    expect(t('/book/bph-book')).toBe('https://bph.sourcelibrary.org/book/bph-book');
    expect(t('/book/bph-id-123')).toBe('https://bph.sourcelibrary.org/book/bph-id-123');
  });
  it('keeps everything under the book', () => {
    expect(t('/book/bph-book/page/abc')).toBe('https://bph.sourcelibrary.org/book/bph-book/page/abc');
    expect(t('/book/bph-book/overview')).toBe('https://bph.sourcelibrary.org/book/bph-book/overview');
    expect(t('/book/bph-book/')).toBe('https://bph.sourcelibrary.org/book/bph-book/');
  });
  it('drops the locale prefix', () => {
    for (const l of ['es', 'la', 'nl', 'zh']) {
      expect(t(`/${l}/book/bph-book/page/9`)).toBe('https://bph.sourcelibrary.org/book/bph-book/page/9');
    }
  });
  it('preserves the query, minus _rsc', () => {
    expect(t('/book/bph-book', '?page=12&lang=es')).toBe('https://bph.sourcelibrary.org/book/bph-book?page=12&lang=es');
    expect(t('/book/bph-book', '?_rsc=1abc')).toBe('https://bph.sourcelibrary.org/book/bph-book');
  });
  it('matches a percent-encoded segment by its decoded form', () => {
    expect(t('/book/caf%C3%A9-book')).toBe('https://bph.sourcelibrary.org/book/caf%C3%A9-book');
  });
  it('leaves non-BPH books and other paths alone', () => {
    expect(t('/book/other-book')).toBeNull();
    expect(t('/es/book/other-book')).toBeNull();
    expect(t('/book')).toBeNull();
    expect(t('/books/bph-book')).toBeNull();
    expect(t('/xx/book/bph-book')).toBeNull();
    expect(t('/')).toBeNull();
  });
  it('leaves /api and metadata image routes alone', () => {
    expect(t('/api/books/bph-book')).toBeNull();
    expect(t('/api/book/bph-book/quote')).toBeNull();
    expect(t('/book/bph-book/opengraph-image')).toBeNull();
    expect(t('/book/bph-book/opengraph-image-abc')).toBeNull();
    expect(t('/book/bph-book/twitter-image')).toBeNull();
  });
});
