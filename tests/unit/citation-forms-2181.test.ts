/**
 * Every citation form, pinned on four real records (v3#2181).
 *
 * PRIOR ART: tests/unit/citation-fixes.test.ts, citation-rendering-credit.test.ts,
 * citation-copy-clause.test.ts — each pins one rule with a regex on an invented book. None
 * reads a whole citation, which is how all four forms could lose the original's year and
 * still pass.
 *
 * tests/fixtures/citation-records-2181.json holds records copied from production on
 * 2026-12-11. The expected strings were written out and read against a style manual, so a
 * change here means a scholar's footnote changed: read the new string before accepting it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { buildCitation, citationBook, generateCitations, newestTranslationDate, translationWrittenAt, type Citation, type CitationBook } from '@/lib/citation';
import { citationHere } from '@/lib/citable-link';
import { languageApparatus } from '@/lib/edition-language';
import { CITE_FORMATS } from '@/components/ui/CitationForms';
import type { Book, PrintedPage } from '@/lib/types';

type Page = { id: string; page_number: number; printed_page?: PrintedPage; translation?: { updated_at?: string } };
const records = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../fixtures/citation-records-2181.json'), 'utf8'),
) as Array<{ book: CitationBook; page: Page }>;
const [paracelsus, weigel, vaughan, verae] = records;

const DAY = new Date(2026, 11, 11);
const citePage = (r: { book: CitationBook; page: Page }, more = {}) =>
  buildCitation({ book: r.book, page: r.page, translatedAt: translationWrittenAt(r.page), accessed: DAY, ...more });
const citeBook = (r: { book: CitationBook }, more = {}) => buildCitation({ book: r.book, accessed: DAY, ...more });
const PROSE = ['footnote', 'bibliography', 'chicago', 'mla', 'apa'] as const;
const FORMS = [...PROSE, 'bibtex'] as const;

describe('a page of each book, form by form', () => {
  it('Paracelsus 1589, which has a DOI', () => {
    const c = citePage(paracelsus);
    // The stored shelfmark "Zürich, online" is a place and a word, not a shelfmark: not printed.
    const copy = 'Copy: Stiftung der Werke von C.G. Jung (Zürich).';
    const title = 'Books and Writings of Philippus Theophrastus Bombast von Hohenheim, Parts 1–10';
    expect(c.footnote).toBe(`Paracelsus, ${title}, trans. Source Library, version 1.1.0 (Source Library, 2026), 30, from the edition Basel: Conrad Waldkirch, 1589. ${copy} https://doi.org/10.5281/zenodo.23891390.`);
    expect(c.bibliography).toBe(`Paracelsus. ${title}. Translated by Source Library. Version 1.1.0. Source Library, 2026. From the edition Basel: Conrad Waldkirch, 1589. ${copy} https://doi.org/10.5281/zenodo.23891390.`);
    expect(c.mla).toBe(`Paracelsus. ${title}. Translated by Source Library, version 1.1.0, Source Library, 2026. From the edition Basel: Conrad Waldkirch, 1589. ${copy} https://doi.org/10.5281/zenodo.23891390.`);
    expect(c.apa).toBe(`Paracelsus. (2026). ${title} (Source Library, Trans.; Version 1.1.0, p. 30). Source Library. ${copy} https://doi.org/10.5281/zenodo.23891390 (Original work published 1589, Basel: Conrad Waldkirch)`);
    expect(c.bibtex).toContain('  doi = {10.5281/zenodo.23891390},\n  url = {https://doi.org/10.5281/zenodo.23891390},');
    expect(c.bibtex).not.toContain('urldate');
  });

  it('Weigel 1618, which has none', () => {
    const c = citePage(weigel);
    const details = 'Quarto. Copy: Bibliotheca Philosophica Hermetica, Amsterdam.';
    const link = 'https://sourcelibrary.org/q/BYRPwCZK5DqtCATZ2H0';
    expect(c.inline).toBe('(Weigel [1618] 2026, p. 18 [scan 30], trans. Source Library)');
    expect(c.footnote).toBe(`Valentin Weigel, Know Thyself: Astrology Theologized, trans. Source Library (Source Library, 2026), 18 [scan 30], from the edition Neustadt an der Weinstrasse: Johan Knuber, 1618. ${details} Accessed December 11, 2026, ${link}.`);
    expect(c.bibliography).toBe(`Weigel, Valentin. Know Thyself: Astrology Theologized. Translated by Source Library. Source Library, 2026. From the edition Neustadt an der Weinstrasse: Johan Knuber, 1618. ${details} Accessed December 11, 2026. ${link}.`);
    expect(c.chicago).toBe(`Weigel, Valentin. (1618) 2026. Know Thyself: Astrology Theologized. Translated by Source Library. Source Library. From the edition Neustadt an der Weinstrasse: Johan Knuber, 1618. ${details} Accessed December 11, 2026. ${link}.`);
    expect(c.mla).toBe(`Weigel, Valentin. Know Thyself: Astrology Theologized. Translated by Source Library, Source Library, 2026. From the edition Neustadt an der Weinstrasse: Johan Knuber, 1618. ${details} ${link}. Accessed 11 Dec. 2026.`);
    expect(c.apa).toBe(`Weigel, Valentin. (2026). Know Thyself: Astrology Theologized (Source Library, Trans.; p. 18 [scan 30]). Source Library. ${details} Retrieved December 11, 2026, from ${link} (Original work published 1618, Neustadt an der Weinstrasse: Johan Knuber)`);
    expect(c.bibtex).toBe([
      '@book{weigel1618know,',
      '  author = {Weigel, Valentin},',
      '  title = {Know Thyself: Astrology Theologized},',
      '  year = {2026},',
      '  publisher = {Source Library},',
      '  origtitle = {Ander Theil Gnothi Seauton. Nosce teipsum. Astrologia theologizata},',
      '  origdate = {1618},',
      '  origlocation = {Neustadt an der Weinstrasse},',
      '  origpublisher = {Johan Knuber},',
      '  translator = {{Source Library}},',
      '  language = {English},',
      '  origlanguage = {German},',
      '  pages = {18},',
      `  url = {${link}},`,
      '  urldate = {2026-12-11},',
      '  note = {AI-assisted translation by Source Library; from Ander Theil Gnothi Seauton. Nosce teipsum. Astrologia theologizata (Neustadt an der Weinstrasse: Johan Knuber, 1618); scan 30; quarto; Copy: Bibliotheca Philosophica Hermetica, Amsterdam}',
      '}',
    ].join('\n'));
  });

  it('Vaughan 1652, printed in English: no translation is claimed in any form', () => {
    const c = citePage(vaughan);
    const details = '8°. USTC 3067865. Copy: Getty Research Institute.';
    const link = 'https://sourcelibrary.org/q/BejVkO6KiMPIhpRsdXQ';
    expect(c.footnote).toBe(`Thomas Vaughan, Aula Lucis, or The House of Light (London: William Leake, 1652), 6 [scan 20], transcription, Source Library. ${details} Accessed December 11, 2026, ${link}.`);
    expect(c.bibliography).toBe(`Thomas Vaughan. Aula Lucis, or The House of Light. London: William Leake, 1652. Transcription, Source Library. ${details} Accessed December 11, 2026. ${link}.`);
    expect(c.apa).toBe(`Thomas Vaughan. (1652). Aula Lucis, or The House of Light (p. 6 [scan 20]). London: William Leake. Transcription, Source Library. ${details} Retrieved December 11, 2026, from ${link}`);
    for (const f of FORMS) expect(c[f], f).not.toMatch(/trans(\.|lat)/i);
  });

  it('Verae alchemiae 1561, with no author and no printer: the title leads', () => {
    const c = citePage(verae);
    const title = 'The Doctrine and Certain Method of the True Art of Alchemy and Metallurgy';
    const rest = 'USTC 602851. Copy: Bayerische Staatsbibliothek, Munich.';
    const link = 'https://sourcelibrary.org/q/BhNCIiyylRMg95u3R6s';
    expect(c.footnote).toBe(`${title}, trans. Source Library (Source Library, 2026), 10 [scan 30], from the edition Basel, 1561. ${rest} Accessed December 11, 2026, ${link}.`);
    expect(c.bibliography).toBe(`${title}. Translated by Source Library. Source Library, 2026. From the edition Basel, 1561. ${rest} Accessed December 11, 2026. ${link}.`);
    expect(c.apa).toBe(`${title} (Source Library, Trans.; p. 10 [scan 30]). (2026). Source Library. ${rest} Retrieved December 11, 2026, from ${link} (Original work published 1561, Basel)`);
    expect(c.bibtex).not.toMatch(/^ {2}(author|origpublisher) =/m);
    for (const f of FORMS) expect(c[f], f).not.toMatch(/unknown|undefined|null|s\.n\./i);
  });
});

describe('what every form of every book carries', () => {
  for (const r of records) {
    it(`${r.book.slug}: the original's year and place, and a link`, () => {
      const doi = r.book.doi && `https://doi.org/${r.book.doi}`;
      for (const [c, link] of [
        [citePage(r), doi || citePage(r).short_url],
        [citeBook(r), doi || `https://sourcelibrary.org/book/${r.book.slug}`],
      ] as Array<[Citation, string]>) {
        for (const f of FORMS) {
          expect(c[f], f).toContain(r.book.published);
          expect(c[f], f).toContain(link);
        }
        for (const f of PROSE) expect(/accessed|retrieved/i.test(c[f]), f).toBe(!doi);
      }
      expect(citeBook(r).locator).toBe('');
    });
  }

  it('a client gets the same citation from the cut-down record', () => {
    for (const r of records) expect(buildCitation({ book: citationBook(r.book), page: r.page, accessed: DAY })).toEqual(citePage(r, { translatedAt: undefined }));
  });

  it('the cut-down record keeps what the language apparatus reads, so the menu and the API agree', () => {
    // A French printing of an Arabic work, with every field `languageApparatus` looks at.
    const book = {
      ...weigel.book, language: 'French', original_language: 'Arabic',
      text_role: 'period-translation', text_role_source: 'manual', is_translation: true,
    };
    const cut = citationBook(book);
    expect(languageApparatus(cut)).toEqual(languageApparatus(book));
    expect(languageApparatus(citationBook({ ...book, original_language: null }))).toEqual(languageApparatus({ ...book, original_language: null }));
    const { id, page_number, printed_page } = weigel.page;
    const menu = buildCitation({ book: cut, page: weigel.page, accessed: DAY });
    const api = generateCitations(book as unknown as Book, page_number, book.id, id, 'https://sourcelibrary.org', undefined, undefined, printed_page, { accessed: DAY });
    expect(menu).toEqual(api);
    expect(menu.bibtex).toContain('the work was written in Arabic');
  });
});

describe('author-date and BibTeX details', () => {
  it('the form in running prose carries the years of the entry it points to', () => {
    for (const r of records) {
      const c = citePage(r);
      const [, first, second] = c.inline.match(/(?:\[(\d{4})\] )?(\d{4}|n\.d\.), /)!;
      expect(c.chicago).toContain(first ? `(${first}) ${second}. ` : `${second}. `);
    }
    const undated = buildCitation({ book: { ...weigel.book, last_translation_at: null }, page: weigel.page, accessed: DAY });
    expect(undated.inline).toBe('(Weigel [1618] n.d., p. 18 [scan 30], trans. Source Library)');
    expect(undated.chicago).toContain('Weigel, Valentin. (1618) n.d. Know Thyself');
    const noOriginalYear = buildCitation({ book: { ...weigel.book, published: '' }, page: weigel.page, accessed: DAY });
    expect(noOriginalYear.inline).toBe('(Weigel 2026, p. 18 [scan 30], trans. Source Library)');
  });
  it('two books of one author and year have different keys', () => {
    const key = (display_title: string) => citeBook({ book: { ...weigel.book, display_title } }).bibtex.match(/^@book\{(.*),/)?.[1];
    expect(key('The Golden Grasp')).toBe('weigel1618golden');
    expect(key('On the Place of the World')).toBe('weigel1618place');
    expect(key('Écrits')).toBe('weigel1618ecrits');
    expect(key('道德經')).toBe('weigel1618');
  });
  it('a scan number is never given as the page of the book', () => {
    const { printed_page: _p, ...page } = weigel.page;
    const c = citePage({ book: weigel.book, page });
    expect(c.bibtex).not.toMatch(/^ {2}pages =/m);
    expect(c.bibtex).toMatch(/note = \{.*; scan 30; /);
  });
  it('a book with no date of its own takes its newest page translation', () => {
    const pages = [{ translation: { updated_at: '2025-03-01T00:00:00Z' } }, {}, { translation: { updated_at: '2026-02-01T00:00:00Z' } }, { translation: { updated_at: 'x' } }];
    expect(newestTranslationDate(pages)).toBe('2026-02-01T00:00:00.000Z');
    expect(newestTranslationDate([{}, {}])).toBeNull();
  });
});

describe("the translation's year comes from the record, never the clock", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2031-06-15T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads the same years later; only the access date moves', () => {
    const then = citePage(weigel, { accessed: undefined });
    expect(then.footnote).toContain('trans. Source Library (Source Library, 2026)');
    expect(then.footnote).toContain('Accessed June 15, 2031');
  });

  it('edition date, then the page, then the book, then nothing', () => {
    const { editions: _e, doi: _d, ...base } = paracelsus.book;
    const book = { ...base, last_translation_at: '2023-01-05T00:00:00Z' };
    const edition = { status: 'published' as const, version: '1.0', doi: '10.1/x', published_at: '2025-03-01T00:00:00Z' };
    const page = paracelsus.page;
    const year = (c: Citation) => c.bibliography.match(/ Source Library(?:, (\d{4}))?\. From the edition/)?.[1];
    expect(year(buildCitation({ book, page, edition, translatedAt: '2024-02-01T00:00:00Z' }))).toBe('2025');
    expect(year(buildCitation({ book, page, translatedAt: '2024-02-01T00:00:00Z' }))).toBe('2024');
    expect(year(buildCitation({ book, page }))).toBe('2023');
    const undated = buildCitation({ book: { ...book, last_translation_at: null }, page, accessed: null });
    expect(undated.bibliography).toContain('Translated by Source Library. Source Library. From the edition Basel: Conrad Waldkirch, 1589.');
    for (const f of [...FORMS, 'inline'] as const) expect(undated[f], f).not.toContain('2031');
  });

  it('takes the date of the language that was served', () => {
    const page = { translation: { updated_at: '2025-01-01' }, translations: { es: { updated_at: '2026-02-02' } } };
    expect(translationWrittenAt(page, 'en')).toBe('2025-01-01');
    expect(translationWrittenAt(page, 'es')).toBe('2026-02-02');
    expect(translationWrittenAt(page, 'fr')).toBeNull();
    expect(translationWrittenAt({ translation_es: { updated_at: '2026-03-03' } }, 'es')).toBe('2026-03-03');
  });
});

describe('what is not claimed', () => {
  it('a book with no translated page has no translator', () => {
    const c = citeBook({ book: { ...weigel.book, pages_translated: 0 } });
    for (const f of FORMS) expect(c[f], f).not.toMatch(/trans(\.|lat)/i);
  });
  it('a transcription is not a translation', () => {
    const c = citePage(weigel, { transcription: true });
    for (const f of FORMS) expect(c[f], f).not.toMatch(/trans\.|translat/i);
  });
  it('placeholder names are left out; real names in any script stay', () => {
    const by = (author: string, publisher = 'Johan Knuber') => citeBook({ book: { ...weigel.book, author, publisher } }).bibliography;
    for (const blank of ['Unknown', 'Unknown author', '[s.n.]', 'N.N.', '']) expect(by(blank), blank).toMatch(/^Know Thyself/);
    expect(by('Weigel, Valentin', '[s.n.]')).toContain('From the edition Neustadt an der Weinstrasse, 1618.');
    expect(by('張玉書')).toMatch(/^張玉書\. /);
    expect(by('Anonymous')).toMatch(/^Anonymous\. /);
  });
  it('a translation made from a translation says so (#3959)', () => {
    const c = citeBook({ book: { ...weigel.book, language: 'French', original_language: 'Arabic' } });
    expect(c.bibtex).toContain('origlanguage = {French}');
    expect(c.bibtex).toContain('AI-assisted translation from French by Source Library; the work was written in Arabic; from Ander Theil Gnothi Seauton. Nosce teipsum. Astrologia theologizata (Neustadt');
    expect(citeBook(weigel).bibtex).not.toContain('the work was written in');
  });
  it('BibTeX markup in a name is escaped', () => {
    expect(citeBook({ book: { ...weigel.book, publisher: 'Wiley & Sons' } }).bibtex).toContain('origpublisher = {Wiley \\& Sons}');
  });
});

describe('our edition and its source', () => {
  const source = (more: object) => citeBook({ book: { ...weigel.book, ...more } }).bibliography.match(/From (.*?)\. (Quarto|Manuscript|Copy)/)?.[1];
  it('the source is named by what the record holds', () => {
    expect(source({})).toBe('the edition Neustadt an der Weinstrasse: Johan Knuber, 1618');
    const unplaced = { publisher: '', place_published: '', place_of_publication: '', publication_place: '' };
    expect(source(unplaced)).toBe('a source dated 1618');
    expect(source({ ...unplaced, published: '' })).toBe('an undated source');
    expect(source({ ...unplaced, published: '15th century', resource_type: 'manuscript' })).toBe('the manuscript of 15th century');
  });
  it('a version is printed only with the DOI that resolves it', () => {
    const { doi: _d, ...book } = paracelsus.book;
    const edition = { status: 'published' as const, version: '1.1.0', published_at: '2026-03-01' };
    for (const f of FORMS) expect(buildCitation({ book, edition, accessed: DAY })[f], f).not.toMatch(/version/i);
  });
  it('Source Library is never the publisher beside the original’s year (v2#8570)', () => {
    for (const r of records) for (const c of [citePage(r), citePage(r, { transcription: true }), citeBook(r)]) {
      if (c.bibtex.includes('  publisher = {Source Library}')) expect(c.bibtex).not.toContain(`  year = {${r.book.published}}`);
    }
    expect(citePage(weigel, { transcription: true }).bibtex).toContain('  year = {1618},\n  address = {Neustadt an der Weinstrasse},\n  publisher = {Johan Knuber}');
  });
  it('the title a screen sets in italics stands in every form', () => {
    for (const r of records) for (const f of FORMS) expect(citePage(r)[f], f).toContain(citePage(r).title);
  });
});

describe('links follow the host', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('the menu prints the main address on an alias, a preview or localhost, and a partner’s own in its room', () => {
    const at = (url: string) => {
      const w = { location: new URL(url) } as unknown as Window & { self: unknown; top: unknown };
      w.self = w; w.top = w;
      vi.stubGlobal('window', w);
      const book = citationHere({ book: weigel.book }).footnote;
      const page = citationHere({ book: weigel.book, page: weigel.page }).footnote;
      return [book, page].map(t => t.match(/https?:\/\/[^/]+/)?.[0]);
    };
    const main = ['https://sourcelibrary.org', 'https://sourcelibrary.org'];
    for (const host of ['https://sourcelibrary.org', 'https://www.sourcelibrary.org', 'https://sourcelibrary-v2.vercel.app', 'http://localhost:3000'])
      expect(at(`${host}/book/x`), host).toEqual(main);
    expect(at('https://bph.sourcelibrary.org/book/x')).toEqual(['https://bph.sourcelibrary.org', 'https://bph.sourcelibrary.org']);
  });
  it('a reading room keeps its own address, and a partner frame its page', () => {
    const room = citePage(weigel, { baseUrl: 'https://bph.sourcelibrary.org' });
    expect(room.footnote).toContain('https://bph.sourcelibrary.org/q/');
    const framed = citePage(weigel, { link: 'https://partner.example/library?book=x' });
    for (const f of FORMS) expect(framed[f], f).toContain('https://partner.example/library?book=x');
  });
});

describe('callers', () => {
  it('the quote API keeps the field names MCP clients read', () => {
    const c = generateCitations(weigel.book as unknown as Book, 30, weigel.book.id, weigel.page.id, 'https://sourcelibrary.org');
    expect(Object.keys(c)).toEqual(expect.arrayContaining(['inline', 'footnote', 'bibliography', 'bibtex', 'chicago', 'mla', 'apa', 'url', 'short_url', 'locator']));
  });
  it('the Cite menu offers five forms, each the builder’s own text', () => {
    const c = citePage(weigel);
    expect(CITE_FORMATS.map(f => [f.id, f.text(c)])).toEqual([
      ['chicago-note', c.footnote], ['chicago-bibliography', c.bibliography], ['mla', c.mla], ['apa', c.apa], ['bibtex', c.bibtex],
    ]);
  });
});
