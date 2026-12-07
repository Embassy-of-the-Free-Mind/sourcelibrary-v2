import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { squareBreakdown, squareId, testSetAnchors, DEFECT_STEP_BOUNDS, type HeatData } from '@/lib/error-zoo-heat';
import ErrorHeatGrid from '@/app/quality/ErrorHeatGrid';
import zoo from '../../scripts/eval/error-zoo/site-2026-11-11.json';
import heatCells from '../../scripts/eval/error-zoo/heat-cells-2026-11-11.json';
import testSet from '@/data/test-set-264.json';
// @ts-expect-error -- plain .mjs script, no types
import { binOf, langOf, yearOf } from '../../scripts/eval/error-zoo/heat-cells.mjs';

// #1354 stage 2: a /quality defects-map square links to the router cells of its pages. Counts only; the rate is the map's.
describe('heat-map squares -> router cells (#1354)', () => {
  const data: HeatData = {
    langs: ['Latin'], bins: ['1500–49', '1550–99'],
    cells: [
      { lang: 'Latin', bin: '1500–49', pages: 120, books: 40, value: 4.2, weekly_pages: 60, fifths_pages: 60 },
      { lang: 'Latin', bin: '1550–99', pages: 20, books: 9, value: 12, weekly_pages: 5, fifths_pages: 15 },
    ],
  };
  const cells = { 'Latin|1500–49': [{ cell: 'latin-flash3/print', pages: 38 }, { cell: 'latin-lite/print', pages: 10 }] };

  it('splits a square into placed cells, unplaced ten-page pages and weekly pages', () => {
    expect(squareBreakdown(data.cells[0], cells)).toEqual({ cells: cells['Latin|1500–49'], placed: 48, unplaced: 12, weekly: 60 });
    expect(squareBreakdown(data.cells[1], cells)).toEqual({ cells: [], placed: 0, unplaced: 15, weekly: 5 });
    // a map cell without per-check counts (the uniform map) gets no panel
    expect(squareBreakdown({ lang: 'Latin', bin: '1500–49', pages: 9, serious: 1 }, cells)).toBeNull();
  });

  it('renders each square as a link to its panel, the panel lists the cells, and the square\'s figure is unchanged', () => {
    const links = new Map([['latin-flash3/print', '/quality/test-set#cell-latin-flash3-print']]);
    const html = renderToStaticMarkup(createElement(ErrorHeatGrid, { data, unit: 'per1k', bounds: DEFECT_STEP_BOUNDS, what: 'x', squareCells: cells, cellLinks: links }));
    const id = squareId('Latin', '1500–49');
    expect(html).toContain(`href="#${id}"`);
    expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/href="\/quality\/test-set#cell-latin-flash3-print"[^>]*>latin-flash3\/print<\/a>/);
    expect(html).toMatch(/<span class="font-mono">latin-lite\/print<\/span>/); // no link target: shown, not linked
    expect(html).toMatch(/>4\.2<\/a>/); // the rate stays the map's
    expect(html).toContain('60 from the weekly check');
    // without squareCells the grid is as before: no links, no panels
    const plain = renderToStaticMarkup(createElement(ErrorHeatGrid, { data, unit: 'per1k', bounds: DEFECT_STEP_BOUNDS, what: 'x' }));
    expect(plain).not.toContain('href=');
    expect(plain).toMatch(/>4\.2<\/div>/);
  });

  it('the committed cells file matches the map it annotates', () => {
    const map = new Map(zoo.defects.heat.cells.map(c => [`${c.lang}|${c.bin}`, c]));
    const keys = Object.keys(heatCells.squares);
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) expect(map.has(k)).toBe(true); // binned the map's way, or the panel would be orphaned
    const placed = Object.values(heatCells.squares).flat().reduce((s, x) => s + x.pages, 0);
    expect(placed).toBe(heatCells.in_period);
    expect(placed).toBeLessThanOrEqual(zoo.defects.n_fifths);
  });

  it('links every listed router cell to a test-set anchor the test-set page renders', () => {
    const anchors = testSetAnchors(testSet.cells);
    expect(anchors.get('latin-lite/print')).toBe('cell-latin-lite-print');
    expect(anchors.get('arabic-lite/print')).toBe('cell-other-arabic'); // pooled groups link to the group
  });

  it('bins a book the way zoo-stats.py does', () => {
    expect(binOf(yearOf({ published: 'Venetiis, 1499' }))).toBe('1450–99');
    expect(binOf(yearOf({ year: 1500 }))).toBe('1500–49');
    expect(binOf(yearOf({}))).toBe('date unknown');
    expect(langOf('Middle High German')).toBe('German');
    expect(langOf('Latin, Greek')).toBe('Latin');
    expect(langOf('la')).toBe('Latin');
  });
});
