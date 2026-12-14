import { describe, it, expect } from 'vitest';
import { buildCitation, citationFacts } from '@/lib/citation';
import { citationTags } from '@/lib/citation-tags';
import type { Book } from '@/lib/types';

/**
 * A book we have not translated is cited as its own printing, under the title it was
 * printed with; the English title names our edition and stands only where the English
 * is ours (#2252). The Cite menu and the page tags say the same.
 * Fields copied from the live record of 6a905340ee2696c6235687be (Mayer, 1667).
 */
const mayer = {
  id: '6a905340ee2696c6235687be',
  slug: 'martini-mayeri-medicinae-licentiati-physici-ordinarii-mayer',
  title: 'Martini Mayeri Medicinae Licentiati Physici Ordinarii Egrani Kurtze Beschreibung deß Egerischen Schleder-Sauerbrunnens',
  display_title: 'Martin Mayer: Brief Description of the Eger Schleder Chalybeate Spring',
  author: 'Mayer, Martin',
  language: 'German',
  published: '1667',
  pages_ocr: 203,
  pages_translated: 0,
} as unknown as Book;

const FORMS = ['footnote', 'bibliography', 'chicago', 'mla', 'apa', 'bibtex'] as const;
const accessed = new Date('2026-12-11T12:00:00Z');

describe('the title a citation gives a book (#2252)', () => {
  it('untranslated: every form carries the printed title, none the English one', () => {
    const c = buildCitation({ book: mayer, accessed });
    expect(c.title).toBe(mayer.title);
    for (const f of FORMS) {
      expect(c[f], f).toContain('Kurtze Beschreibung');
      expect(c[f], f).not.toContain('Brief Description');
    }
  });

  it('translated: our English title, the printed one as the original title', () => {
    const c = buildCitation({ book: { ...mayer, pages_translated: 150, last_translation_at: '2026-05-01' } as Book, accessed });
    expect(c.title).toBe(mayer.display_title);
    expect(c.bibtex).toContain(`origtitle = {${mayer.title}}`);
  });

  it('a page cited for its transcription takes the printed title too', () => {
    const page = { id: 'p1', page_number: 5 };
    const book = { ...mayer, pages_translated: 150 } as Book;
    expect(buildCitation({ book, page, transcription: true, accessed }).title).toBe(mayer.title);
    expect(buildCitation({ book, page, accessed }).title).toBe(mayer.display_title);
  });

  it('a book printed in English keeps the title it shows', () => {
    const vaughan = { ...mayer, language: 'English', title: 'Aula Lucis', display_title: 'Aula Lucis, or The House of Light' } as Book;
    expect(buildCitation({ book: vaughan, accessed }).title).toBe('Aula Lucis, or The House of Light');
  });

  it('the page tags carry the menu\'s title, and the other one as the alternative', () => {
    for (const book of [mayer, { ...mayer, pages_translated: 150 } as Book]) {
      const { title } = buildCitation({ book, accessed });
      const { scholar, dublinCore } = citationTags({ book });
      expect(scholar.citation_title).toBe(title);
      expect(dublinCore['DC.title']).toBe(title);
      expect(dublinCore['DC.title.alternative']).toBe(title === mayer.title ? mayer.display_title : mayer.title);
    }
  });

  it('no alternative when the two titles are the same words', () => {
    const same = { ...mayer, display_title: `${mayer.title}.` } as Book;
    expect(citationFacts({ book: same }).alternativeTitle).toBe('');
  });
});

describe('a title stored HTML-escaped (#2252)', () => {
  it('is cited as printed: "&amp;" reads "&", and BibTeX escapes it its own way', () => {
    const erasmus = { ...mayer, title: 'Ecclesiastae libri quatuor, cum indice accuratiore &amp; copiosiore', display_title: 'Ecclesiastes' } as Book;
    const c = buildCitation({ book: erasmus, accessed });
    expect(c.title).toBe('Ecclesiastae libri quatuor, cum indice accuratiore & copiosiore');
    expect(c.bibtex).toContain('accuratiore \\& copiosiore');
    expect(buildCitation({ book: { ...erasmus, title: 'A &#233;t&#xE9; &bogus; B' } as Book, accessed }).title).toBe('A été &bogus; B');
  });
});
