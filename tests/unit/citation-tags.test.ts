import { describe, it, expect } from 'vitest';
import { buildCitation, CITATION_PROJECTION, citationBook } from '@/lib/citation';
import { articlePublishedTime, citationTags } from '@/lib/citation-tags';
import type { Book } from '@/lib/types';

/**
 * The tags reference managers read and the Cite menu describe one thing (#2181).
 * Fields copied from the live record of 68679f27fc518f6dbf334eb6 (Weigel, 1618).
 */
const weigel = {
  id: '68679f27fc518f6dbf334eb6',
  slug: 'philosophia-mystica',
  title: 'Philosophia Mystica',
  display_title: 'Mystical Philosophy',
  author: 'Weigel, Valentin',
  published: '1618',
  language: 'German',
  publisher: 'Lucas Jennis',
  place_published: 'Neustadt',
  pages_translated: 200,
  last_translation_at: '2026-02-01T00:00:00Z',
} as unknown as Book;

describe('citation tags', () => {
  it('agree with the BibTeX entry of the same book', () => {
    const { scholar, dublinCore } = citationTags({ book: weigel });
    const { bibtex, title } = buildCitation({ book: weigel });
    expect(scholar.citation_title).toBe(title);
    expect(dublinCore['DC.title']).toBe(title);
    for (const [field, value] of [['author', scholar.citation_author], ['year', scholar.citation_publication_date], ['publisher', scholar.citation_publisher]]) {
      expect(value).toBeTruthy();
      expect(bibtex).toContain(`  ${field} = {${value}}`);
    }
  });

  it('say the thing is a book, the word Zotero and Wikipedia need to save one', () => {
    // Measured with Zotero's translation-server on 2026-12-11 (#2181): "Text" arrives as a
    // journal article with DC.source as the journal's name and no publisher; "Book" arrives
    // as a book with the publisher and year. Wikipedia's citation tool reads the same way.
    expect(citationTags({ book: weigel }).dublinCore['DC.type']).toBe('Book');
    expect(citationTags({ book: weigel, page: { id: 'p1', page_number: 30 } as never }).dublinCore['DC.type']).toBe('Book');
  });

  it('name an artwork or a manuscript in the word Zotero files it under', () => {
    // #2252 item 5. Zotero reads its own type names as written: "artwork" and "manuscript"
    // arrive as those kinds, "Artwork" or "Image" as a journal article (measured 2026-12-11).
    const type = (b: object) => citationTags({ book: { ...weigel, pages_translated: 0, publisher: undefined, ...b } as unknown as Book }).dublinCore['DC.type'];
    expect(type({ content_type: 'artwork', resource_type: 'painting', title: 'Triumph of the Faith' })).toBe('artwork');
    expect(type({ content_type: undefined, resource_type: 'print' })).toBe('artwork');
    expect(type({ content_type: 'artwork', resource_type: 'manuscript' })).toBe('manuscript');
    expect(type({ title: 'Taisei geka shuko : manuscript' })).toBe('manuscript');
    expect(type({ title: 'Fragments from magical manuscripts' })).toBe('manuscript');
    // Printed books about manuscripts stay books.
    expect(type({ title: 'Io. Aventini Annalium Boiorum Libri VII : Ex autenticis manuscriptis codicibus' })).toBe('Book');
    expect(type({ title: 'Les Manuscrits de Leonardo da Vinci, Vol. I (Manuscript A)', publisher: 'A. Quantin' })).toBe('Book');
    expect(type({ title: 'Catalogue of the Highly Important Collection of Byzantine Manuscripts' })).toBe('Book');
    expect(type({ title: 'Report on the search for Sanskrit manuscripts in the Bombay Presidency' })).toBe('Book');
    // Our translation of a manuscript is a book Source Library published.
    expect(type({ title: 'Magna Carta cum statutis, [manuscript], ca. 1340', pages_translated: 251 })).toBe('Book');
    expect(type({})).toBe('Book');
  });

  it("cite an artwork at its own address, with no language where the record names none", () => {
    const art = { ...weigel, pages_translated: 0, content_type: 'artwork', resource_type: 'painting', language: 'Visual' } as unknown as Book;
    const { scholar, dublinCore } = citationTags({ book: art, path: '/artwork/botticelli-triumph-of-the-faith' });
    expect(scholar.citation_fulltext_html_url).toBe('https://sourcelibrary.org/artwork/botticelli-triumph-of-the-faith');
    expect(scholar).not.toHaveProperty(['citation_language']);
    expect(dublinCore).not.toHaveProperty(['DC.language']);
    expect(citationTags({ book: { ...art, language: 'Japanese' } as Book }).scholar.citation_language).toBe('Japanese');
  });

  it('give a book we have not translated the title it was printed with', () => {
    const { scholar, dublinCore } = citationTags({ book: { ...weigel, pages_translated: 0 } as Book });
    expect(scholar.citation_title).toBe(weigel.title);
    expect(scholar.citation_language).toBe(weigel.language);
    expect(dublinCore['DC.title']).toBe(weigel.title);
    expect(dublinCore['DC.title.alternative']).toBe(weigel.display_title);
    // Once a page is translated, our edition is cited, under its English title.
    const ours = citationTags({ book: weigel as Book });
    expect(ours.scholar.citation_title).toBe(weigel.display_title);
    expect(ours.dublinCore['DC.title.alternative']).toBe(weigel.title);
  });

  it('point a tool at the DOI the Cite menu prints, and only at a DOI', () => {
    // Signposting `cite-as` (#2252 item 3): the translator and the original printing reach
    // a reference manager through the DOI record, which no page tag can carry.
    expect(citationTags({ book: weigel }).citeAs).toBeUndefined();
    const book = { ...weigel, doi: '10.5281/zenodo.1', editions: [{ status: 'published', doi: '10.5281/zenodo.2', version: '1' }] } as unknown as Book;
    const { citeAs } = citationTags({ book });
    const { doi_url } = buildCitation({ book });
    expect(citeAs).toBe('https://doi.org/10.5281/zenodo.2');
    expect(citeAs).toBe(doi_url);
    expect(citationTags({ book: { ...weigel, doi: '10.5281/zenodo.1' } as unknown as Book }).citeAs).toBe('https://doi.org/10.5281/zenodo.1');
  });

  it('claim no translation of a book printed in English', () => {
    const { scholar, dublinCore } = citationTags({ book: { ...weigel, language: 'English', display_title: undefined } as unknown as Book });
    expect(scholar.citation_publication_date).toBe('1618');
    expect(scholar.citation_publisher).toBe('Lucas Jennis');
    expect(dublinCore).not.toHaveProperty(['DC.contributor']);
  });

  it("never let the scan's public-domain mark stand for our translation", () => {
    const rights = (r?: string, b = weigel) => citationTags({ book: b, rights: r }).dublinCore['DC.rights'];
    expect(rights('PDM 1.0')).toEqual(['English translation: CC BY-NC-SA 4.0', 'Page images: PDM 1.0']);
    expect(rights()).toBe('CC BY-NC-SA 4.0');
    expect(rights('PDM 1.0', { ...weigel, pages_translated: 0 } as Book)).toBe('PDM 1.0');
  });

  it.each([
    ['Paracelsus, 1493-1541', 'Paracelsus'],
    ['Hussey, Anna Maria (1805-1853)', 'Hussey, Anna Maria'],
    ['Weigel, Valentin', 'Weigel, Valentin'],
    ['Aristoteles, v384-v322', 'Aristoteles'],
    ['Hoffmann, Gottfried &lt;Magister&gt;', 'Hoffmann, Gottfried &lt;Magister&gt;'],
    ['Purchas, Samuel, ca1577-1626', 'Purchas, Samuel'],
    ['Zhang, Jiebin, 1563-1640; 張介賓, 1563-1640', 'Zhang, Jiebin; 張介賓'],
    ['Anonymus 1500', 'Anonymus 1500'],
  ])('keep life dates out of the name: %s', (author, name) => {
    expect(citationTags({ book: { ...weigel, author } as Book }).scholar.citation_author).toBe(name);
  });

  it('name an editor as one, and only where there is no author', () => {
    const tag = (author: string) => citationTags({ book: { ...weigel, author } as Book, editor: 'Huser, Johann' }).scholar.citation_author;
    expect(tag('Unknown')).toBe('Huser, Johann (ed.)');
    expect(tag('Paracelsus')).toBe('Paracelsus');
  });

  // The two queries behind the tags ask for CITATION_PROJECTION; a field the builder reads
  // and the query forgets would make the tags differ from the menu with nothing failing.
  it('are asked for with every field the Cite menu is handed', () => {
    const full = citationBook({
      ...weigel, doi: 'd', format: 'f', ustc_id: '1', image_source: { contributing_library: 'l', shelfmark: 's' },
      field_provenance: { display_title: { by: 'x' } }, editions: [{ status: 'published', doi: 'd', version: '1', published_at: '2026-01-01' }],
    } as unknown as Book) as unknown as Record<string, unknown>;
    const paths = Object.entries(full).flatMap(([k, v]) => {
      const child = k === 'field_provenance' ? null : Array.isArray(v) ? v[0] : v;
      return k === 'field_provenance' ? ['field_provenance.display_title']
        : child && typeof child === 'object' ? Object.keys(child).map(c => `${k}.${c}`) : [k];
    });
    expect(paths.filter(p => !(p in CITATION_PROJECTION))).toEqual([]);
  });

  it("name a partner's own host only where the partner has one", () => {
    expect(citationTags({ book: weigel, room: 'bph' }).scholar.citation_fulltext_html_url)
      .toBe('https://bph.sourcelibrary.org/book/philosophia-mystica');
    // A tenant embedded by path only: no such host exists, so the canonical main address.
    for (const room of ['some-partner', 'default', null]) {
      expect(citationTags({ book: weigel, room }).scholar.citation_fulltext_html_url)
        .toBe('https://sourcelibrary.org/book/philosophia-mystica');
    }
  });
});


/**
 * Wikipedia's Cite tool dates a citation by `article:published_time`. Comenius
 * (e3662257-8cfb-4a4a-a4aa-5293e0d10ea0) was saved as "2025-12-27", the day its record was
 * added, while the Cite menu said 2026 (#2181).
 */
describe('article:published_time on a book page', () => {
  it('is left off when no edition is published, so the day the record was added is never the date', () => {
    expect(articlePublishedTime(undefined)).toBeUndefined();
    expect(articlePublishedTime([])).toBeUndefined();
    expect(articlePublishedTime([{ status: 'draft', published_at: '2026-03-01T00:00:00Z' }])).toBeUndefined();
    expect(articlePublishedTime([{ status: 'published' }])).toBeUndefined();
  });

  it('is the day the published edition came out, the same year the Cite menu prints', () => {
    const editions = [
      { status: 'draft' },
      { status: 'published', published_at: '2025-07-23T10:00:00Z', version: '1.0.0', doi: '10.5281/zenodo.1' },
    ];
    expect(articlePublishedTime(editions)).toBe('2025-07-23T10:00:00.000Z');
    const { scholar } = citationTags({ book: { ...weigel, editions } as unknown as Book });
    expect(scholar.citation_publication_date).toBe('2025');
  });

  it('is left off for a date that cannot be read', () => {
    expect(articlePublishedTime([{ status: 'published', published_at: 'soon' }])).toBeUndefined();
  });
});
