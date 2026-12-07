/**
 * Printer pages (#1870): the book page's printer link, the slug and letter
 * rules the build and the pages share, and the tenant refusal.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import BookBiblioPanel from '@/components/book/BookBiblioPanel';
import type { Book } from '@/lib/types/book';
import { printerLetter, printerUrl, printerYears } from '@/lib/printers';
import { isGlobalOnlyTenantPath } from '@/lib/tenant-global-paths';
// @ts-expect-error — plain .mjs helper, no type declarations
import { printerKey, printerSlug } from '../../scripts/lib/printer-heading.mjs';

const book = { id: 'b1', title: 'Voor-loper', language: 'Dutch', published: '1655' } as unknown as Book;

describe('BookBiblioPanel printer row', () => {
  it('links each USTC printer heading to its page, printer_1 first', () => {
    const html = renderToStaticMarkup(
      <BookBiblioPanel
        book={book}
        pagesCount={1}
        printers={[
          { slug: 'moretus-jan-i', name: 'Moretus, Jan (I)' },
          { slug: 'plantiniana', name: 'Plantiniana' },
        ]}
      />,
    );
    expect(html).toContain('>Printer<');
    expect(html).toContain('href="/printer/moretus-jan-i"');
    expect(html).toContain('href="/printer/plantiniana"');
    expect(html.indexOf('Moretus')).toBeLessThan(html.indexOf('Plantiniana'));
  });

  it('shows no printer row without a verified edition link', () => {
    const html = renderToStaticMarkup(<BookBiblioPanel book={book} pagesCount={1} />);
    expect(html).not.toContain('>Printer<');
    expect(html).not.toContain('/printer/');
  });
});

describe('printer slug and letter rules', () => {
  it('folds letters NFD cannot decompose, so Weißenhorn keeps its ss', () => {
    expect(printerSlug('Weißenhorn, Alexander (II)')).toBe('weissenhorn-alexander-ii');
    expect(printerSlug('Manuzio, Aldo (I) (heirs of)')).toBe('manuzio-aldo-i-heirs-of');
  });

  it('keeps generations and heirs apart: the key is the heading itself', () => {
    expect(printerKey('  Albertsz,\u00a0 Jan ')).toBe('Albertsz, Jan');
    expect(printerKey('Manuzio, Aldo (I)')).not.toBe(printerKey('Manuzio, Aldo (I) (heirs of)'));
    expect(printerKey('Moretus, Jan (I)')).not.toBe(printerKey('Moretus, Jan (II)'));
  });

  it('files accented headings under their base letter', () => {
    expect(printerLetter('Ángel, Juan')).toBe('A');
    expect(printerLetter('Čapek, Jan')).toBe('C');
    expect(printerLetter('[s.n.]')).toBe('#');
  });

  it('formats the years of our holdings', () => {
    expect(printerYears({ year_min: 1515, year_max: 1555 })).toBe('1515–1555');
    expect(printerYears({ year_min: 1639, year_max: 1639 })).toBe('1639');
    expect(printerYears({ year_min: null, year_max: null })).toBeNull();
    expect(printerUrl('plantiniana')).toBe('/printer/plantiniana');
  });
});

describe('printer pages on partner hosts', () => {
  it('are refused: they list the whole library', () => {
    expect(isGlobalOnlyTenantPath('/printer')).toBe(true);
    expect(isGlobalOnlyTenantPath('/printer/manuzio-aldo-i')).toBe(true);
    expect(isGlobalOnlyTenantPath('/printer/letter/B')).toBe(true);
    expect(isGlobalOnlyTenantPath('/printers-guild')).toBe(false);
  });
});
