import { describe, it, expect } from 'vitest';
import { buildCitation } from '@/lib/citation';
import { CITE_FILES } from '@/components/ui/CitationForms';
import type { Book } from '@/lib/types';

/**
 * The files the Cite panel hands a reference manager (#2252): RIS beside BibTeX, the same
 * facts as the menu, the original printing in the note. Fields from the live record of
 * 68679f27fc518f6dbf334eb6 (Weigel, 1618).
 */
const weigel = {
  id: '68679f27fc518f6dbf334eb6',
  slug: 'know-thyself-o-man-astrology-theologized-weigel',
  title: 'Ander Theil Gnothi Seauton. Nosce teipsum. Astrologia theologizata',
  display_title: 'Know Thyself: Astrology Theologized',
  author: 'Weigel, Valentin',
  published: '1618',
  language: 'German',
  publisher: 'Johan Knuber',
  place_published: 'Neustadt an der Weinstrasse',
  pages_translated: 126,
  pages_ocr: 130,
  last_translation_at: '2026-02-01T00:00:00Z',
} as unknown as Book;
const accessed = new Date(2026, 11, 11, 12);
const lines = (ris: string) => ris.split('\r\n').filter(Boolean);

describe('RIS (#2252)', () => {
  it('our edition: a book, translated by Source Library, in English, the printing in the note', () => {
    const c = buildCitation({ book: weigel, accessed });
    expect(lines(c.ris)).toEqual([
      'TY  - BOOK',
      'AU  - Weigel, Valentin',
      'TI  - Know Thyself: Astrology Theologized',
      'A4  - Source Library',
      'PY  - 2026',
      'PB  - Source Library',
      'LA  - English',
      'UR  - https://sourcelibrary.org/book/know-thyself-o-man-astrology-theologized-weigel',
      'Y2  - 2026/12/11',
      'N1  - AI-assisted translation by Source Library; from Ander Theil Gnothi Seauton. Nosce teipsum. Astrologia theologizata (Neustadt an der Weinstrasse: Johan Knuber, 1618)',
      'ER  -',
    ]);
    expect(c.ris.endsWith('\r\n')).toBe(true);
  });

  it('untranslated: the printing itself, with place and printer, and no translator', () => {
    const c = buildCitation({ book: { ...weigel, pages_translated: 0 } as Book, accessed });
    const ris = lines(c.ris);
    expect(ris).toContain('PY  - 1618');
    expect(ris).toContain('CY  - Neustadt an der Weinstrasse');
    expect(ris).toContain('PB  - Johan Knuber');
    expect(ris).toContain('LA  - German');
    expect(c.ris).not.toMatch(/^A4 /m);
    expect(ris).not.toContain('PB  - Source Library');
  });

  it('a published edition: its version, DOI and the DOI as the link, with no access day', () => {
    const edition = { status: 'published', doi: '10.5281/zenodo.1', version: '1.1.0', published_at: '2026-03-01' } as const;
    const ris = lines(buildCitation({ book: weigel, edition, accessed }).ris);
    expect(ris).toContain('ET  - Version 1.1.0');
    expect(ris).toContain('DO  - 10.5281/zenodo.1');
    expect(ris).toContain('UR  - https://doi.org/10.5281/zenodo.1');
    expect(ris.some(l => l.startsWith('Y2'))).toBe(false);
  });

  it('one AU per name, a printed page as SP, and no line breaks inside a value', () => {
    const book = { ...weigel, author: 'Weigel, Valentin; Knuber,\nJohan' } as Book;
    const c = buildCitation({ book, page: { id: 'p1', page_number: 30, printed_page: { label: '18' } as never }, accessed });
    const ris = lines(c.ris);
    expect(ris.filter(l => l.startsWith('AU'))).toEqual(['AU  - Weigel, Valentin', 'AU  - Knuber, Johan']);
    expect(ris).toContain('SP  - 18');
    expect(ris.every(l => /^[A-Z][A-Z0-9]  -( |$)/.test(l))).toBe(true);
  });

  it('BibTeX and RIS agree on title, year, publisher and language, and the file is named by the key', () => {
    for (const book of [weigel, { ...weigel, pages_translated: 0 } as Book]) {
      const c = buildCitation({ book, accessed });
      const ris = Object.fromEntries(lines(c.ris).map(l => [l.slice(0, 2), l.slice(6)]));
      expect(c.bibtex).toContain(`title = {${ris.TI}}`);
      expect(c.bibtex).toContain(`year = {${ris.PY}}`);
      expect(c.bibtex).toContain(`publisher = {${ris.PB}}`);
      expect(c.bibtex).toContain(`language = {${ris.LA}}`);
      expect(c.bibtex.startsWith(`@book{${c.key},`)).toBe(true);
    }
    expect(CITE_FILES.map(f => f.ext)).toEqual(['bib', 'ris']);
  });
});
