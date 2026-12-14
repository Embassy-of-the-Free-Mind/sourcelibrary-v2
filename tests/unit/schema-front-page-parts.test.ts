/**
 * The book front page's JSON-LD carries what an answer engine needs to quote and cite the book
 * without reading the prose (#1329): the summary as `abstract`, the contents as `hasPart` Chapters,
 * and the quoted passages as `Quotation`s of the translation, each with its page and its provenance.
 */
import { describe, it, expect } from 'vitest';
import SchemaOrgMetadata, { schemaQuotationsFromPassages } from '@/components/seo/SchemaOrgMetadata';
import type { BookPassage } from '@/lib/book-opening-passage';
import type { Book } from '@/lib/types';

type Node = Record<string, unknown> & { '@id'?: string; '@type'?: string };

function graphOf(el: unknown): Node[] {
  const html = (el as { props: { dangerouslySetInnerHTML: { __html: string } } }).props.dangerouslySetInnerHTML.__html;
  return JSON.parse(html)['@graph'];
}

const BOOK = {
  id: 'abc123',
  slug: 'de-occulta-philosophia-1533',
  title: 'De occulta philosophia',
  author: 'Heinrich Cornelius Agrippa',
  language: 'Latin',
} as unknown as Book;

function passage(over: Partial<BookPassage> = {}): BookPassage {
  return {
    paragraphs: [{ en: 'Magic is the highest science.', original: 'Magia est scientia summa.' }],
    pageId: 'p42',
    pageNumber: 42,
    page: { translation: { data: 'x', model: 'gemini-3.8-flash', updated_at: '2026-10-01T00:00:00Z' } } as unknown as BookPassage['page'],
    ...over,
  };
}

describe('front-page JSON-LD parts (#1329)', () => {
  it('emits nothing new when the page has none of them (unchanged graph for old callers)', () => {
    const g = graphOf(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 5 }));
    const book = g.find((n) => n['@type'] === 'Book')!;
    const tr = g.find((n) => n['@type'] === 'CreativeWork')!;
    expect(book.abstract).toBeUndefined();
    expect(book.hasPart).toBeUndefined();
    expect(tr.hasPart).toBeUndefined();
    expect(tr.url).toBe('https://sourcelibrary.org/book/de-occulta-philosophia-1533');
  });

  it('puts the summary and the contents on the Book', () => {
    const g = graphOf(SchemaOrgMetadata({
      book: BOOK, pageCount: 10, translatedCount: 0,
      abstract: '  Three books on natural, celestial and ceremonial magic.  ',
      contents: [
        { name: 'Book One', originalName: 'Liber primus', pageNumber: 5, url: 'https://sourcelibrary.org/book/x/chapter/1-book-one' },
        { name: 'Index', pageNumber: 300 },
      ],
    }));
    const book = g.find((n) => n['@type'] === 'Book')!;
    expect(book.abstract).toBe('Three books on natural, celestial and ceremonial magic.');
    expect(book.hasPart).toEqual([
      { '@type': 'Chapter', name: 'Book One', alternateName: 'Liber primus', position: 1, pageStart: 5, url: 'https://sourcelibrary.org/book/x/chapter/1-book-one' },
      { '@type': 'Chapter', name: 'Index', position: 2, pageStart: 300 },
    ]);
  });

  it('quotes passages on the translation, with page URL, original and provenance', () => {
    const quotations = schemaQuotationsFromPassages([passage()], (p) => `/book/de-occulta-philosophia-1533/page/${p.pageId}`);
    const g = graphOf(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 5, quotations }));
    const tr = g.find((n) => n['@type'] === 'CreativeWork')!;
    const [q] = tr.hasPart as Node[];
    expect(q['@type']).toBe('Quotation');
    expect(q.text).toBe('Magic is the highest science.');
    expect(q.name).toBe('Page 42');
    expect(q.url).toBe('https://sourcelibrary.org/book/de-occulta-philosophia-1533/page/p42');
    expect(q.translator).toEqual({ '@type': 'SoftwareApplication', name: 'Source Library' });
    // No machine/AI label and no draft status (#2070).
    expect(q.creativeWorkStatus).toBeUndefined();
    expect(JSON.stringify(q)).not.toMatch(/machine|\bAI\b/i);
    expect(q.isBasedOn).toEqual({ '@type': 'Quotation', text: 'Magia est scientia summa.', inLanguage: 'la', url: q.url });
  });

  it('never calls a corpus translation machine work, and drops the original when it is not paired', () => {
    const [q] = schemaQuotationsFromPassages(
      [passage({
        paragraphs: [{ en: 'In the beginning.', original: null }],
        page: { translation: { data: 'x', model: 'etcsl-corpus', source: 'corpus' } } as unknown as BookPassage['page'],
      })],
      () => '/book/x/page/p1',
    );
    expect(q.translation.kind).toBe('corpus');
    expect(q.original).toBeNull();
    const g = graphOf(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 5, quotations: [q] }));
    const node = (g.find((n) => n['@type'] === 'CreativeWork')!.hasPart as Node[])[0];
    expect((node.translator as Node)['@type']).toBe('Organization');
    expect(node.creativeWorkStatus).toBeUndefined();
    expect(node.isBasedOn).toBeUndefined();
  });

  it('skips a passage with no English', () => {
    expect(schemaQuotationsFromPassages([passage({ paragraphs: [{ en: '', original: 'x' }] })], () => '/b')).toEqual([]);
  });
});
