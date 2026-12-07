/**
 * The Translation Lag chart's data. On 2026-11-25 the page that holds it crossed
 * 20 MB and failed three production builds, because it carried one record per
 * book. These tests pin what replaced that: one cell per dot, and a ceiling.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildLagCells, decodeLagCells, type LagPoint } from '@/lib/translation-lag-cells';

const book = (over: Partial<LagPoint> = {}): LagPoint => ({
  title: 'Corpus Hermeticum',
  author: 'Hermes Trismegistus',
  slug: 'corpus-hermeticum',
  year: 1471,
  language: 'Latin',
  composed: 200,
  composed_display: 'c. 2nd-3rd century CE',
  is_first_translation: false,
  published_first_translation: false,
  ...over,
});

describe('buildLagCells', () => {
  it('makes one cell of the books that draw the same dot, and counts them', () => {
    const cells = decodeLagCells(buildLagCells([
      book({ title: 'First', slug: 'first' }),
      book({ title: 'Second', slug: 'second' }),
      book({ title: 'Third', slug: 'third' }),
    ]));
    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({ composed: 200, year: 1471, language: 'Latin', works: 3, title: 'First', slug: 'first' });
  });

  it('keeps a dot per language, so the language filter still has its dots', () => {
    const cells = decodeLagCells(buildLagCells([book(), book({ language: 'Greek' }), book({ year: 1472 })]));
    expect(cells.map((c) => `${c.year} ${c.language}`).sort()).toEqual(['1471 Greek', '1471 Latin', '1472 Latin']);
  });

  it('names a first translation when the cell holds one, wherever it comes in the list', () => {
    const cells = decodeLagCells(buildLagCells([
      book({ title: 'A later edition', slug: 'later' }),
      book({ title: 'The first translation', slug: 'ft', is_first_translation: true, published_first_translation: true }),
      book({ title: 'Another first', slug: 'ft-2', is_first_translation: true }),
    ]));
    expect(cells[0]).toMatchObject({
      works: 3, firstTranslations: 2, title: 'The first translation', slug: 'ft', publishedFirstTranslation: true,
    });
  });

  it('gives back the composed date as displayed, and the year itself when there is no other wording', () => {
    const cells = decodeLagCells(buildLagCells([
      book(),
      book({ composed: 1543, composed_display: '1543', year: 1566 }),
    ]));
    expect(cells.map((c) => c.composedDisplay)).toEqual(['c. 2nd-3rd century CE', '1543']);
  });

  it('cuts a very long title', () => {
    const [cell] = decodeLagCells(buildLagCells([book({ title: 'x'.repeat(400) })]));
    expect(cell.title.length).toBeLessThanOrEqual(110);
    expect(cell.title.endsWith('…')).toBe(true);
  });

  // The fault of 2026-11-25: the page grew with every book. Ten thousand books on
  // forty dots must weigh what forty dots weigh.
  it('does not grow with the number of books at a dot', () => {
    const few = Array.from({ length: 40 }, (_, i) => book({ year: 1500 + i, slug: `b-${i}` }));
    const many = Array.from({ length: 10_000 }, (_, i) => book({ year: 1500 + (i % 40), slug: `b-${i}` }));
    const size = (points: LagPoint[]) => JSON.stringify(buildLagCells(points)).length;
    expect(size(many)).toBeLessThan(size(few) * 1.1);
    expect(decodeLagCells(buildLagCells(many)).reduce((n, c) => n + c.works, 0)).toBe(10_000);
  });

  it('over the ceiling, sends every dot and its counts without the named works', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const points = Array.from({ length: 200 }, (_, i) => book({ year: 1400 + i, slug: `b-${i}`, is_first_translation: i % 2 === 0 }));
    const full = buildLagCells(points);
    const small = buildLagCells(points, 5_000);
    expect(full.detail).toBe(true);
    expect(small.detail).toBe(false);
    expect(JSON.stringify(small).length).toBeLessThan(JSON.stringify(full).length / 3);
    const cells = decodeLagCells(small);
    expect(cells).toHaveLength(200);
    expect(cells.every((c) => c.title === '' && c.slug === '' && !c.publishedFirstTranslation)).toBe(true);
    expect(cells.reduce((n, c) => n + c.firstTranslations, 0)).toBe(100);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});
