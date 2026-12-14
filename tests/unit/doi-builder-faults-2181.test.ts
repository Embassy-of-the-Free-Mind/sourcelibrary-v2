/**
 * What the DOI builder and the citation still got wrong after #2211 (v3#2181).
 *
 * PRIOR ART: tests/unit/zenodo-deposit-2181.test.ts and citation-forms-2181.test.ts pin
 * the deposit and the citation forms on real records; this file pins the six faults
 * found by the mint job's offline run and an independent read of #2211, each on the
 * record it was found on.
 */
import { describe, expect, it } from 'vitest';
import { buildCitation } from '@/lib/citation';
import { pageEngines } from '@/lib/deposit-facts';
import { authorStatement, referenceName } from '@/lib/deposit-people';
import { citableShelfmark, copyClause } from '@/lib/holding-library';
import { imprintStatement } from '@/lib/imprint-statement';
import { depositPlan } from '@/lib/mint-deposit';
import type { Book, Page, TranslationEdition } from '@/lib/types';
import { buildMetadata, depositAgents } from '@/lib/zenodo-metadata';

const EDITION = {
  id: 'e1', book_id: 'b1', version: '1.0.0', status: 'draft', published_at: new Date('2026-12-11T10:00:00Z'),
  page_ids: [], contributors: [{ name: 'Ancient Wisdom Trust', role: 'editor', type: 'human' }],
  license: 'CC-BY-NC-SA-4.0',
} as unknown as TranslationEdition;
const FILES = [{ filename: 'x.epub' }, { filename: 'x.txt' }];
const book = (over: Record<string, unknown>) =>
  ({ id: 'b1', slug: 'b1', title: 'Wirtschaft und Gesellschaft', language: 'German', published: '1922', ...over }) as unknown as Book;
const filed = (author: string, headings: string[] = []) =>
  authorStatement(author, { headings }).creators.map(a => a.person_or_org);

describe('a name is filed by surname only on evidence, never on its capitalisation (v3#2264)', () => {
  it('Comenius and Leibniz, whose author records hold "Family, Given" forms', () => {
    expect(filed('Jan Amos Comenius', ['John Amos Comenius', 'Jan Amos Comenius', 'Comenius, Jan Amos']))
      .toEqual([{ name: 'Comenius, Jan Amos', type: 'personal', family_name: 'Comenius', given_name: 'Jan Amos' }]);
    expect(filed('Gottfried Wilhelm Leibniz', ['Gottfried Wilhelm Leibniz', 'Leibniz, Gottfried Wilhelm'])[0])
      .toMatchObject({ family_name: 'Leibniz', given_name: 'Gottfried Wilhelm' });
    expect(filed('Weigel, Valentin')[0]).toMatchObject({ family_name: 'Weigel', given_name: 'Valentin' });
  });
  it('Weber, whose author record holds only "Max Weber", stays whole', () => {
    expect(filed('Max Weber', ['Max Weber'])).toEqual([{ name: 'Max Weber', type: 'personal', family_name: 'Max Weber' }]);
    expect(filed('Jan Amos Comenius')[0]).not.toHaveProperty('given_name');
  });
  // Live author strings #2243's guess turned round (2,778 strings on 5,935 live books, 2026-12-11):
  // family-first names, titles, bodies, and "nobody".
  it.each([
    'Zhu Xi (朱熹)', 'Li Shizhen', 'Murasaki Shikibu', 'Ihara Saikaku (井原西鶴)', 'Kim Busik (金富軾)', 'Trịnh Hoài Đức',
    'Tsongkhapa Lobzang Drakpa', 'Phurdrup Gonpa', 'Swami Vivekananda', 'Meister Eckhart', 'Madame Guyon (Jeanne-Marie Bouvier de La Motte)',
    'Prince Toneri', 'Empress Shotoku (commission)', 'Crown Princess Hyegyŏng (혜경궁 홍씨)', 'Bharata Muni', 'Pandit Devaki Nandan',
    'Kanze School', 'Joseon Royal Court', 'Katholische Kirche', 'Not Known', 'Bhikkhu Nyanatiloka',
    'Paracelsus', 'Leonardo da Vinci', 'Hildegard of Bingen', 'Albertus Magnus', 'Anonimo Fiorentino', 'Iolo Morganwg', '張介賓',
  ])('%s', name => {
    expect(filed(name)[0]).not.toHaveProperty('given_name');
    expect(referenceName(name)).toBeNull();
  });
  it('never turns round a partner or helper the edition names', () => {
    const { contributors } = depositAgents(book({ author: 'Max Weber' }), EDITION);
    expect(contributors.map(a => a.person_or_org.name)).toEqual(['Source Library', 'Ancient Wisdom Trust']);
  });
});

describe('a borrowed name says so', () => {
  it('"Aristotle (pseudo)" is Pseudo-Aristotle, in the creators and the byline', () => {
    const s = authorStatement('Aristotle (pseudo)');
    expect(s.creators.map(a => a.person_or_org.name)).toEqual(['Pseudo-Aristotle']);
    expect(s.byline).toBe(' by Pseudo-Aristotle');
    expect(authorStatement('Aristotle, pseudo').byline).toBe(' by Pseudo-Aristotle');
  });
  it.each(['Lull, Ramon (pseudo)', 'Lull, Ramon, pseudo', 'Lull, Ramon, 1232-1315 (pseudo)', 'Ramon Lull (pseudo)'])(
    '"%s" is Pseudo-Ramon Lull, one name, never "Pseudo-Lull, Ramon" (v3#2273)', raw => {
      const s = authorStatement(raw);
      expect(s.creators.map(a => a.person_or_org)).toEqual([{ name: 'Pseudo-Ramon Lull', type: 'personal', family_name: 'Pseudo-Ramon Lull' }]);
      expect(s.byline).toBe(' by Pseudo-Ramon Lull');
    });
  it('keeps a gloss that says the name is borrowed', () => {
    expect(authorStatement('Anonymous (pseudo-Solomonic)').byline).toBe(' by Anonymous (pseudo-Solomonic)');
  });
  it('reads "spurious" and "dubious" as doubt', () => {
    expect(authorStatement('Aristotle (spurious)').byline).toBe(', attributed to Aristotle');
    expect(authorStatement('Albertus Magnus (dubious)').byline).toBe(', attributed to Albertus Magnus');
  });
});

describe('each related identifier once', () => {
  it('archive.org named by ia_identifier and image_source.source_url', () => {
    const b = book({ ia_identifier: 'wirtschaftundges00webeuoft', image_source: { source_url: 'http://archive.org/details/wirtschaftundges00webeuoft/' } });
    const { related_identifiers } = buildMetadata(b, EDITION, { files: FILES, models: ['m'] });
    expect(related_identifiers.map(r => r.identifier)).toEqual([
      'https://archive.org/details/wirtschaftundges00webeuoft',
      'https://sourcelibrary.org/book/b1',
    ]);
  });
});

describe('several printers read as a list', () => {
  it('Comenius 1639: "M. F. | L. Fawne | S. Gellibrand"', () => {
    const s = imprintStatement({ publisher: 'M. F. | L. Fawne | S. Gellibrand', place_published: 'London', published: '1639' });
    expect(s.publisher).toBe('M. F., L. Fawne and S. Gellibrand');
    expect(s.imprint).toBe('London: M. F., L. Fawne and S. Gellibrand, 1639');
  });
  it('sets inverted names off with semicolons', () => {
    expect(imprintStatement({ publisher: 'Arentsz, Pieter|Vreeswyk, Goossen van|Bry, Johann Theodor de' }).publisher)
      .toBe('Arentsz, Pieter; Vreeswyk, Goossen van and Bry, Johann Theodor de');
  });
});

describe('reference lists turn a name round only on evidence; without it, as written', () => {
  it('referenceName with an author record that shows the surname', () => {
    expect(referenceName('Jan Amos Comenius', { headings: ['Comenius, Jan Amos'] })).toEqual({ inverted: 'Comenius, Jan Amos', family: 'Comenius' });
  });
  it('the Cite panel, which has no author records, prints Comenius as written (as main does)', () => {
    const comenius = book({ author: 'Jan Amos Comenius', language: 'Latin', published: '1639', pages_translated: 300, title: 'Reverendi et clarissimi viri' });
    const c = buildCitation({ book: comenius, accessed: new Date(2026, 11, 11) });
    expect(c.bibliography.startsWith('Jan Amos Comenius. ')).toBe(true);
    expect(c.bibtex).toContain('author = {Jan Amos Comenius}');
    expect(c.bibtex).toMatch(/@\w+\{janamoscomenius1639/);
  });
  it.each(['Paracelsus', 'Leonardo da Vinci', 'Moses de León (attributed)', 'Heinrich Kramer & Jacob Sprenger'])('%s as written', author => {
    expect(referenceName(author)).toBeNull();
    const cited = buildCitation({ book: book({ author }), accessed: null });
    expect(cited.bibliography.startsWith(`${author}. `)).toBe(true);
  });
});

describe('a shelfmark is printed only where it finds one object', () => {
  it.each(['PH441', 'Clm 4570', 'Cotton MS Vitellius A XII', '2 Inc.c.a. 3437', 'Res/Phys.m. 94'])('%s is printed', mark => {
    expect(citableShelfmark(mark)).toBe(mark);
  });
  it.each(['H', 'M', 'Rv', 'H folio', 'RozM S', 'A|geplaatst onder Ars', 'Zürich, online', 'Online', 'bsb00025305', 'non coté', 'Boeren 1975 = P.C. Boeren, Codices Vossiani Chymici. Leiden 1975,'])('%s is not', mark => {
    expect(citableShelfmark(mark)).toBeUndefined();
    expect(copyClause('Bibliotheca Philosophica Hermetica', mark)?.statement).toBe('Copy: Bibliotheca Philosophica Hermetica, Amsterdam');
  });
  it('and the deposit prints none', () => {
    const b = book({ image_source: { contributing_library: 'Bibliotheca Philosophica Hermetica', shelfmark: 'H' } });
    const { description } = buildMetadata(b, EDITION, { files: FILES, models: ['m'] });
    expect(description).toContain('Copy scanned: Bibliotheca Philosophica Hermetica, Amsterdam.');
    expect(description).not.toContain('shelfmark');
  });
});

describe('pages whose record names no model are said, not dropped', () => {
  const page = (data: string, model?: string, source?: string) => ({ translation: { data, model, source }, ocr: { data: 'x', model: 'o' } }) as unknown as Page;
  it('a blank leaf is neither a model nor a gap', () => {
    const pages = [page('Text.', 'gemini-3.1-flash-lite'), page('[Blank page — no translatable content]', undefined, 'system'), page('More text.')];
    expect(pageEngines({ language: 'German' }, pages)).toEqual({ models: ['gemini-3.1-flash-lite'], unrecorded: 1, byPerson: 0 });
  });
  it('the description says how many, and never prints an empty list', () => {
    const some = buildMetadata(book({}), EDITION, { files: FILES, models: ['gemini-3.1-flash-lite'], unrecorded: 2 }).description;
    expect(some).toContain('(for the English text: gemini-3.1-flash-lite). 2 pages carry no record of the model that made their text.');
    const none = buildMetadata(book({}), EDITION, { files: FILES, models: [] }).description;
    expect(none).toContain('translated the text into English, page by page. Our records do not name the models.');
    expect(none).not.toContain('with language models');
    expect(none).not.toContain('()');
  });
});

describe('"with language models" only where a model is named; a person\'s pages are said (v3#2264)', () => {
  const page = (ocr: string, tr: string) => ({ translation: { data: 'Text.', model: tr }, ocr: { data: 'x', model: ocr } }) as unknown as Page;
  it('pageEngines counts pages a person typed or translated', () => {
    expect(pageEngines({ language: 'Latin' }, [page('human', 'gemini-3.1-flash-lite'), page('o', 'manual'), page('o', 'm')]).byPerson).toBe(2);
  });
  it('the description says how many', () => {
    const d = buildMetadata(book({}), EDITION, { files: FILES, models: ['m'], byPerson: 2 }).description;
    expect(d).toContain('2 pages were transcribed or translated by a person, or taken from a published text.');
  });

  // The mint and its dry run both build the record through depositPlan(); a count it dropped
  // would be said in the tests above and missing from every real deposit.
  it('the mint path carries both counts into the record', () => {
    const d = depositPlan(book({}), EDITION, 'Text.', { epubBuffer: Buffer.from('epub'), models: ['m'], unrecorded: 2, byPerson: 3 }).metadata.description;
    expect(d).toContain('3 pages were transcribed or translated by a person, or taken from a published text.');
    expect(d).toContain('2 pages carry no record of the model that made their text.');
  });
});
