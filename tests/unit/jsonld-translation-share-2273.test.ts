/**
 * The book page's JSON-LD declares an English translation of ours on the same line as the
 * Cite menu (v3#2273). After #2298 the Cite menu, the Scholar and Dublin Core tags and the
 * OAI feed cite a book as "trans. Source Library" only from a tenth of its pages
 * (`citedAsOurTranslation`); the JSON-LD still declared `workTranslation`, a translation
 * node and a translation as `mainEntity` from one page. Machines read the JSON-LD.
 */
import { describe, it, expect } from 'vitest';
import SchemaOrgMetadata from '@/components/seo/SchemaOrgMetadata';
import { citationFacts } from '@/lib/citation';
import type { Book } from '@/lib/types';

type Node = Record<string, unknown> & { '@type'?: string; '@id'?: string };

function graph(el: unknown): Node[] {
  const html = (el as { props: { dangerouslySetInnerHTML: { __html: string } } }).props.dangerouslySetInnerHTML.__html;
  return JSON.parse(html)['@graph'] as Node[];
}

const book = (pages_translated: number) => ({
  id: '69b525b22f891867c1ae43ce', slug: 'tractatus-1618', title: 'Tractatus de lapide philosophorum',
  author: 'Weigel, Valentin', language: 'Latin', published: '1618', pages_count: 400, pages_translated,
}) as unknown as Book;

function declared(pages_translated: number) {
  const b = book(pages_translated);
  const nodes = graph(SchemaOrgMetadata({ book: b, pageCount: 400, translatedCount: pages_translated }));
  const bookNode = nodes.find(n => n['@type'] === 'Book')!;
  const page = nodes.find(n => n['@type'] === 'WebPage') as Node & { mainEntity?: { '@id': string } };
  return {
    workTranslation: !!bookNode.workTranslation,
    translationNode: nodes.some(n => n['@type'] === 'CreativeWork' && 'translationOfWork' in n),
    mainEntityIsTranslation: !!page?.mainEntity?.['@id']?.includes('translation'),
    citedOurs: citationFacts({ book: b }).ours,
  };
}

describe('JSON-LD follows the Cite menu: a translation from a tenth of the pages (v3#2273)', () => {
  it('one translated page of 400: no workTranslation, no translation node, as the Cite menu cites the printing', () => {
    expect(declared(1)).toEqual({ workTranslation: false, translationNode: false, mainEntityIsTranslation: false, citedOurs: false });
  });

  it('39 of 400 (under a tenth): not declared', () => {
    expect(declared(39)).toMatchObject({ workTranslation: false, translationNode: false, citedOurs: false });
  });

  it('40 of 400 (a tenth): declared, as the Cite menu cites ours', () => {
    expect(declared(40)).toEqual({ workTranslation: true, translationNode: true, mainEntityIsTranslation: true, citedOurs: true });
  });

  it('a whole translation: declared', () => {
    expect(declared(400)).toMatchObject({ workTranslation: true, translationNode: true, citedOurs: true });
  });

  it('nothing translated: not declared', () => {
    expect(declared(0)).toMatchObject({ workTranslation: false, translationNode: false, citedOurs: false });
  });
});
