import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs module without types
import { buildWorkLedger, rereadCells, UNIT_COSTS, UNMEASURED } from '../../scripts/lib/work-ledger.mjs';

const books = [
  { id: 'a', pages_count: 100, pages_ocr: 0 },                                              // no OCR
  { id: 'b', pages_count: 100, pages_ocr: 60, pages_translated: 10, pages_blank: 5 },       // partial OCR, translating
  { id: 'c', pages_count: 50, pages_ocr: 50, pages_translated: 48, pages_blank: 2 },        // done
  { id: 'd', pages_count: 40, pages_ocr: 40, pages_translated: 0, english_original: true }, // English: nothing to translate
  { id: 'z', pages_count: 0, pages_ocr: 0 },                                                // not live
];
const board = {
  as_of: '2026-11-29', table: 't1',
  cells: [
    { cell: 'latin-lite/print', status: 'unshipped', route: 'lite>opus', pages_waiting: 300, routes: [{ id: 'lite>opus', cost: { unit: 'pts', mid: 0.004 } }] },
    { cell: 'greek-lite/print', status: 'mismatch', route: 'lite', pages_waiting: 100, routes: [] },
    { cell: 'german-tr-lite/print', status: 'unshipped', route: 'flash-lite', pages_waiting: 999 },  // translation cell
    { cell: 'french-lite/print', status: 'served', route: 'agy', pages_waiting: 5000 },                // running
    { cell: 'italian-lite/print', status: 'undecided', route: 'lite', pages_waiting: 7000 },           // no route
  ],
};

describe('work ledger (#1374)', () => {
  const ledger = buildWorkLedger({
    books,
    reads: new Map([['a', 1], ['b', 10], ['c', 100], ['d', 1000], ['z', 5]]),
    stale: new Map([['c', 7], ['z', 3]]),
    gap: new Set(['c', 'd', 'z']),
    redo: new Set(['c']),
    board,
    redoAsOf: '2026-11-29T04:15:06.777Z',
  });
  const by = Object.fromEntries(ledger.stages.map((s: { key: string }) => [s.key, s]));

  it('counts live books only', () => {
    expect(ledger.live_books).toBe(4);
    expect(by.retranslation).toMatchObject({ books: 1, pages_left: 7, reads_90d: 100 });
  });
  it('OCR first read: pages not yet read, and the books with none', () => {
    expect(by.ocr_first).toMatchObject({ books: 2, pages_left: 140, reads_90d: 11 });
    expect(by.ocr_first.note).toContain('1 of them with no page read yet');
  });
  it('translation leaves out English originals and blank pages', () => {
    expect(by.translation).toMatchObject({ books: 1, pages_left: 45, reads_90d: 10 });
  });
  it('enrichment gap counts the books that wait for re-translation', () => {
    expect(by.enrichment_gap).toMatchObject({ books: 2, pages_left: null, reads_90d: 1100 });
    expect(by.enrichment_gap.note).toMatch(/^1 of them wait/);
    expect(by.enrichment_redo.books).toBe(1);
  });
  it('re-read: only OCR cells whose decided route is not running; cost from the route or unmeasured', () => {
    const cells = rereadCells(board);
    expect(cells.map((c: { cell: string }) => c.cell)).toEqual(['latin-lite/print', 'greek-lite/print']);
    expect(cells[0].unit_cost).toMatchObject({ value: 0.004, unit: 'pts / accepted page', date: '2026-11-29' });
    expect(cells[1].unit_cost).toBe(UNMEASURED);
    expect(by.ocr_reread).toMatchObject({ books: null, pages_left: 400, unit_cost: 'per cell' });
  });
  it('every stage cost is measured with a source and date, or labelled', () => {
    for (const s of ledger.stages) {
      if (typeof s.unit_cost === 'string') expect([UNMEASURED, 'per cell']).toContain(s.unit_cost);
      else expect(s.unit_cost.source && s.unit_cost.date).toBeTruthy();
    }
    expect(by.translation.unit_cost).toBe(UNIT_COSTS.agy_translation);
  });
  it('no router board: re-read pages are null, not zero', () => {
    const l = buildWorkLedger({ books, reads: new Map(), stale: new Map(), gap: new Set(), redo: new Set() });
    expect(l.stages.find((s: { key: string }) => s.key === 'ocr_reread').pages_left).toBeNull();
  });
});
