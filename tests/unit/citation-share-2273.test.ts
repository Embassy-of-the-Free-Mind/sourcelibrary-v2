import { describe, it, expect } from 'vitest';
import { buildCitation, citationFacts, citedAsOurTranslation } from '@/lib/citation';
import { citationTags } from '@/lib/citation-tags';
import { bookToOaiDc, type OaiBook } from '@/lib/oai-dc';
import type { Book } from '@/lib/types';

/**
 * A book with one translated page is not cited as our translation (v3#2273). Of the
 * 34,140 live books not printed in English with any translated page, 1,253 were under a
 * tenth of their pages and 314 had exactly one (stored counters, 2026-12-12); the Cite menu, the Scholar tags and the OAI feed (one rule, `citation.ts`)
 * cited every one as "trans. Source Library", under our year and with Source Library as
 * publisher. From 10% of the pages a book is ours; below it, it is cited as its printing.
 */
const book = (pages_translated: number, over: Record<string, unknown> = {}) => ({
  id: '69b525b22f891867c1ae43ce',
  slug: 'tractatus-1618',
  title: 'Tractatus de lapide philosophorum',
  display_title: 'Treatise on the Philosophers’ Stone',
  author: 'Weigel, Valentin',
  language: 'Latin',
  published: '1618',
  publisher: 'Johan Knuber',
  place_published: 'Magdeburg',
  pages_count: 400,
  pages_ocr: 400,
  pages_translated,
  last_translation_at: '2026-06-01T00:00:00Z',
  ...over,
}) as unknown as Book;

const PAGE = { id: 'p7', page_number: 7 };
const values = (xml: string, element: string) =>
  [...xml.matchAll(new RegExp(`<dc:${element}>([^<]*)</dc:${element}>`, 'g'))].map(m => m[1]);

describe('a whole book is our translation from a tenth of its pages (v3#2273)', () => {
  it('one translated page of 400 is not ours: cited as the 1618 printing, under its own title and year', () => {
    const facts = citationFacts({ book: book(1) });
    expect(facts.ours).toBe(false);
    expect(facts.title).toBe('Tractatus de lapide philosophorum');
    expect(facts.year).toBe('1618');
    expect(facts.publisher).not.toBe('Source Library');
    const { chicago, apa, inline, footnote, bibtex } = buildCitation({ book: book(1) });
    for (const form of [chicago, apa, inline, footnote, bibtex]) expect(form).not.toMatch(/trans\.|Translated by|translator|translation/i);
    // Our address stays: the reader can still open the scans and the transcription.
    expect(chicago).toContain('https://sourcelibrary.org/book/tractatus-1618');
  });

  it('39 of 400 is not ours; 40 of 400 is', () => {
    expect(citationFacts({ book: book(39) }).ours).toBe(false);
    const facts = citationFacts({ book: book(40) });
    expect(facts.ours).toBe(true);
    expect(facts.title).toBe('Treatise on the Philosophers’ Stone');
    expect(facts.year).toBe('2026');
    expect(facts.publisher).toBe('Source Library');
    expect(buildCitation({ book: book(40) }).footnote).toContain('trans. Source Library');
  });

  it('a page with English in a book translated at 1% is ours', () => {
    const facts = citationFacts({ book: book(4), page: PAGE });
    expect(facts.ours).toBe(true);
    expect(buildCitation({ book: book(4), page: PAGE }).footnote).toContain('trans. Source Library');
  });

  it('a page cited as its transcription is not ours, whatever the book', () => {
    expect(citationFacts({ book: book(400), page: PAGE, transcription: true }).ours).toBe(false);
  });

  it('the Scholar and Dublin Core tags follow the same line', () => {
    expect(citationTags({ book: book(1) }).scholar.citation_publisher).not.toBe('Source Library');
    expect(citationTags({ book: book(40) }).scholar.citation_publisher).toBe('Source Library');
  });

  it('the OAI record of a book with one translated page credits no translator and keeps its language', () => {
    const one = bookToOaiDc(book(1) as OaiBook);
    expect(values(one, 'contributor')).not.toContain('Source Library (translator)');
    expect(values(one, 'publisher')).not.toContain('Source Library');
    expect(values(one, 'date')).toEqual(['1618']);
    expect(values(one, 'title')[0]).toBe('Tractatus de lapide philosophorum');
    const forty = bookToOaiDc(book(40) as OaiBook);
    expect(values(forty, 'contributor')).toContain('Source Library (translator)');
  });

  it('a record whose projection left out the page count keeps the old reading: any translated page', () => {
    expect(citedAsOurTranslation({ pages_translated: 1, pages_count: undefined })).toBe(true);
    expect(citedAsOurTranslation({ pages_translated: 0, pages_count: undefined })).toBe(false);
    expect(citedAsOurTranslation({ pages_translated: 1, pages_count: 400 })).toBe(false);
  });
});
