/**
 * The book page's JSON-LD names the translator the Cite menu names: Source Library
 * (#2265 point 7). An edition's model entries ("Google Gemini") stood as both author
 * and translator. And no creator called "Unknown" (point 8): the book page's
 * `article:author` is written only where `statedName` finds a name.
 */
import { describe, it, expect } from 'vitest';
import SchemaOrgMetadata from '@/components/seo/SchemaOrgMetadata';
import { statedName } from '@/lib/imprint-statement';
import type { Book, TranslationEdition } from '@/lib/types';

type Node = Record<string, unknown> & { '@type'?: string };

function translationNode(el: unknown): Node {
  const html = (el as { props: { dangerouslySetInnerHTML: { __html: string } } }).props.dangerouslySetInnerHTML.__html;
  return (JSON.parse(html)['@graph'] as Node[]).find(n => n['@type'] === 'CreativeWork')!;
}

const BOOK = { id: 'abc123', slug: 'paracelsus-1589', title: 'Erster Theil', author: 'Paracelsus', language: 'German' } as unknown as Book;
const EDITION = {
  id: 'e1', book_id: 'abc123', version: '1.1.0', status: 'published', doi: '10.5281/zenodo.23891390',
  published_at: '2026-11-02T00:00:00Z',
  contributors: [
    { name: 'Google Gemini', role: 'translator', type: 'ai', model: 'gemini-3.8-flash' },
    { name: 'Source Library', role: 'editor', type: 'ai' },
    { name: 'Embassy of the Free Mind', role: 'editor', type: 'org' },
    { name: 'Derek Lomas', role: 'editor', type: 'human', orcid: '0000-0000-0000-0000' },
  ],
} as unknown as TranslationEdition;

describe('JSON-LD translator (#2265)', () => {
  it('names Source Library, with or without an edition', () => {
    for (const currentEdition of [undefined, EDITION]) {
      const tr = translationNode(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 10, currentEdition }));
      expect(tr.translator).toEqual({ '@type': 'Organization', name: 'Source Library', url: 'https://sourcelibrary.org' });
      expect(JSON.stringify(tr)).not.toMatch(/Gemini|SoftwareApplication/);
      expect(tr.author).toBeUndefined();
    }
  });

  it('keeps the people and bodies an edition lists, as contributors', () => {
    const tr = translationNode(SchemaOrgMetadata({ book: BOOK, pageCount: 10, translatedCount: 10, currentEdition: EDITION }));
    expect(tr.contributor).toEqual([
      { '@type': 'Organization', name: 'Embassy of the Free Mind' },
      { '@type': 'Person', name: 'Derek Lomas', identifier: 'https://orcid.org/0000-0000-0000-0000' },
    ]);
  });
});

describe('no creator called Unknown (#2265)', () => {
  it('finds no name in the placeholders the catalogue keeps', () => {
    for (const v of ['Unknown', '(unknown)', 'unknown author', '', '  ']) expect(statedName(v), v).toBe('');
    expect(statedName('Paracelsus')).toBe('Paracelsus');
  });
});
