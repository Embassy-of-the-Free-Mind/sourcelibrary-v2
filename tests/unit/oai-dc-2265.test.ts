import { describe, it, expect } from 'vitest';
import { bookToOaiDc, OAI_DC_ELEMENTS, type OaiBook } from '@/lib/oai-dc';
import { citationTags } from '@/lib/citation-tags';

/**
 * The OAI-PMH record says what the Cite menu says (#2265). Fields copied from the live
 * records compared on #2252 (comment 7620093882), trimmed to what the record reads.
 */
const mayer = {
  // Untranslated: 0 of 203 pages.
  id: '6a905340ee2696c6235687be',
  slug: 'martini-mayeri-medicinae-licentiati-physici-ordinarii-mayer',
  title: 'Martini Mayeri Medicinae Licentiati Physici Ordinarii Egrani Kurtze Beschreibung deß Egerischen Schleder-Sauerbrunnens',
  display_title: 'Martin Mayer: Brief Description of the Eger Schleder Chalybeate Spring',
  author: 'Mayer, Martin',
  language: 'German',
  published: '1667',
  pages_count: 203,
  pages_ocr: 203,
  pages_translated: 0,
  image_source: { provider_name: 'Münchener DigitalisierungsZentrum', source_url: 'https://www.digitale-sammlungen.de/view/bsb10000001' },
  dublin_core: { dc_identifier: ['urn:nbn:de:bvb:12-bsb10000001-1'] },
} as unknown as OaiBook;

const paracelsus = {
  // Translated, with a published edition.
  id: '69bd9d54aaaaaaaaaaaaaaaa',
  slug: 'paracelsus-1589',
  title: 'Der Bücher und Schrifften … Erster Theil',
  display_title: 'The Books and Writings, Part One',
  author: 'Paracelsus',
  language: 'German',
  published: '1589',
  publisher: 'Conrad Waldkirch',
  place_published: 'Basel',
  pages_count: 400,
  pages_ocr: 400,
  pages_translated: 400,
  last_translation_at: '2026-11-02T00:00:00Z',
  editions: [{ status: 'published', doi: '10.5281/zenodo.23891390', version: '1.0.0', published_at: '2026-11-02T00:00:00Z' }],
  dublin_core: { dc_publisher: 'Getruckt zu Basel : durch Conrad Waldkirch, 1589', dc_identifier: ['doi:10.3931/e-rara-1234'] },
} as unknown as OaiBook;

const weigel = {
  // A BPH record: `dc_identifier` stored as a bare string.
  id: '68679f27bbbbbbbbbbbbbbbb',
  slug: 'weigel-1618',
  title: 'Studium Universale',
  display_title: 'Universal Study',
  author: 'Weigel, Valentin',
  language: 'Latin',
  published: '1618',
  publisher: 'Johan Knuber',
  pages_count: 120,
  pages_ocr: 120,
  pages_translated: 120,
  last_translation_at: '2026-06-01T00:00:00Z',
  dublin_core: { dc_identifier: '608', dc_publisher: 'Knuber, Johann| [Krusicke, Joachim]', dc_rights: ['PDM 1.0', 'Open access'] },
} as unknown as OaiBook;

const values = (xml: string, element: string) =>
  [...xml.matchAll(new RegExp(`<dc:${element}>([^<]*)</dc:${element}>`, 'g'))].map(m => m[1]);

describe('the OAI-PMH record of a book (#2265)', () => {
  it('point 1: every record has a date, the year the Cite menu gives', () => {
    expect(values(bookToOaiDc(mayer), 'date')).toEqual(['1667']);
    expect(values(bookToOaiDc(paracelsus), 'date')).toEqual(['2026']);
    expect(values(bookToOaiDc(weigel), 'date')).toEqual(['2026']);
  });

  it('point 2: an identifier stored as a string stays one identifier', () => {
    const ids = values(bookToOaiDc(weigel), 'identifier');
    expect(ids).toContain('608');
    expect(ids.filter(i => i.length === 1)).toEqual([]);
  });

  it('point 3: the printer, never the digitiser; Source Library for our edition', () => {
    const untranslated = values(bookToOaiDc(mayer), 'publisher');
    expect(untranslated).not.toContain('Münchener DigitalisierungsZentrum');
    expect(values(bookToOaiDc(paracelsus), 'publisher')).toEqual(['Source Library']);
    expect(values(bookToOaiDc(weigel), 'publisher')).toEqual(['Source Library']);
    // The printing it was made from is the source.
    expect(values(bookToOaiDc(paracelsus), 'source')[0]).toMatch(/^Der Bücher.*Basel: Conrad Waldkirch, 1589/);
  });

  it('point 4: a translator only where we translated', () => {
    expect(values(bookToOaiDc(mayer), 'contributor')).not.toContain('Source Library (translator)');
    expect(values(bookToOaiDc(paracelsus), 'contributor')).toContain('Source Library (translator)');
  });

  it('point 5: an untranslated book leads with its printed title', () => {
    expect(values(bookToOaiDc(mayer), 'title')[0]).toBe(mayer.title);
    expect(values(bookToOaiDc(paracelsus), 'title')).toEqual([paracelsus.display_title, paracelsus.title]);
  });

  it('point 6: the kind the Cite menu gives, not DCMI Text', () => {
    expect(values(bookToOaiDc(paracelsus), 'type')).toEqual(['Book']);
  });

  it('a list of rights is written out, the translation under our licence', () => {
    const rights = values(bookToOaiDc(weigel), 'rights');
    expect(rights.some(r => r.startsWith('English translation:'))).toBe(true);
    expect(rights.some(r => r.includes('PDM 1.0; Open access'))).toBe(true);
  });

  it('agrees with the page tags on title, date, publisher and language', () => {
    for (const book of [mayer, paracelsus, weigel]) {
      const xml = bookToOaiDc(book);
      const dc = citationTags({ book, rights: null }).dublinCore;
      expect(values(xml, 'title')[0]).toBe(dc['DC.title']);
      expect(values(xml, 'date')).toEqual([dc['DC.date']]);
      expect(values(xml, 'publisher')).toEqual([dc['DC.publisher'] ?? []].flat());
      expect(values(xml, 'language')).toEqual([dc['DC.language']]);
    }
  });

  it('stays valid oai_dc: only the fifteen DC elements', () => {
    for (const book of [mayer, paracelsus, weigel]) {
      const used = [...bookToOaiDc(book).matchAll(/<dc:(\w+)>/g)].map(m => m[1]);
      for (const u of used) expect(OAI_DC_ELEMENTS as readonly string[]).toContain(u);
    }
  });
});
