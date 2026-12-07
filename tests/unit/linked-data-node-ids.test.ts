/**
 * Linked data only links when every surface names a thing by the SAME URI.
 * These tests pin the joins: the book page, the page reader, the author page,
 * the encyclopedia and the work page must agree on the @id of a book, a person
 * and a work (src/lib/jsonld.ts helpers).
 */
import { describe, it, expect } from 'vitest';
import SchemaOrgMetadata from '@/components/seo/SchemaOrgMetadata';
import AuthorSchema from '@/components/seo/AuthorSchema';
import { buildPageJsonLd } from '@/lib/page-json-ld';
import { buildEntityJsonLd, buildSameAsArray, bookNodeId, personNodeId, workNodeId } from '@/lib/jsonld';
import type { Book, Page } from '@/lib/types';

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
  author_id: 'heinrich-cornelius-agrippa',
  work_id: 'de-occulta-philosophia',
  language: 'Latin',
  ustc_id: '2020434',
} as unknown as Book;

describe('one URI per book, person and work', () => {
  const bookGraph = graphOf(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 0 }));
  const original = bookGraph.find(n => n['@id'] === bookNodeId('abc123'))!;

  it('book page keys the edition on books.id and keeps the slug as its url', () => {
    expect(original).toBeDefined();
    expect(original.url).toBe('https://sourcelibrary.org/book/de-occulta-philosophia-1533');
  });

  it('book page author is the author page person node', () => {
    const author = original.author as Node;
    expect(author['@id']).toBe(personNodeId('heinrich-cornelius-agrippa'));
    expect(author['@id']).toBe('https://sourcelibrary.org/author/heinrich-cornelius-agrippa#person');
  });

  it('a byline with no thesaurus link gets no @id (a byline slug can name the wrong person)', () => {
    const g = graphOf(SchemaOrgMetadata({ book: { ...BOOK, author_id: undefined } as Book, pageCount: 10, translatedCount: 0 }));
    const author = g.find(n => n['@id'] === bookNodeId('abc123'))!.author as Node;
    expect(author.name).toBe('Heinrich Cornelius Agrippa');
    expect(author['@id']).toBeUndefined();
  });

  it('book page links the work node the work page declares', () => {
    expect((original.exampleOfWork as Node)['@id']).toBe(workNodeId('de-occulta-philosophia'));
  });

  it('author page declares the same person and book nodes', () => {
    const g = graphOf(AuthorSchema({
      authorName: 'Heinrich Cornelius Agrippa',
      authorSlug: 'heinrich-cornelius-agrippa',
      workCount: 1,
      gndIds: ['118501151'],
      sampleWorks: [{ id: 'abc123', slug: 'de-occulta-philosophia-1533', title: 'De occulta philosophia' }],
    }));
    const person = g.find(n => n['@type'] === 'Person')!;
    expect(person['@id']).toBe(personNodeId('heinrich-cornelius-agrippa'));
    expect(person.sameAs).toContain('https://d-nb.info/gnd/118501151');
    expect((person.subjectOf as Node[])[0]['@id']).toBe(bookNodeId('abc123'));
  });

  it('encyclopedia lists name books by the same node', () => {
    const doc = buildEntityJsonLd({ name: 'Agrippa', type: 'person', books: [{ book_id: 'abc123' }] });
    expect((doc.subjectOf as Node[])[0]['@id']).toBe(bookNodeId('abc123'));
  });

  it('page reader points at the same book and person', () => {
    const page = { page_number: 3, seo_indexable: true, ocr: { data: 'text' } } as unknown as Page;
    const ld = buildPageJsonLd(BOOK, page, 'https://sourcelibrary.org/book/x/page/3', 'https://sourcelibrary.org/book/x')!;
    const work = (ld['@graph'] as Node[])[0];
    expect((work.isPartOf as Node)['@id']).toBe(bookNodeId('abc123'));
    expect((work.author as Node)['@id']).toBe(personNodeId('heinrich-cornelius-agrippa'));
  });
});

describe('DBpedia sameAs', () => {
  it('derives DBpedia only from English Wikipedia', () => {
    expect(buildSameAsArray({ wikipedia_url: 'https://en.wikipedia.org/wiki/Paracelsus' }))
      .toContain('https://dbpedia.org/resource/Paracelsus');
    expect(buildSameAsArray({ wikipedia_url: 'https://de.wikipedia.org/wiki/Paracelsus' }))
      .toEqual(['https://de.wikipedia.org/wiki/Paracelsus']);
  });
});
