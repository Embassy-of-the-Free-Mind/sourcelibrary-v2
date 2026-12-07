/**
 * book-check-priority's risk (v2#8632, 2026-11-25): a book's risk is its language x form cell's paired-fifths rate,
 * falling to other/<form> for a cell not in the table. Pure parts only; nothing here reads Mongo.
 */
import { describe, expect, it } from 'vitest';
import { CELL_RATES, priorityOrder, riskOf } from '../../scripts/maintenance/book-check-priority.mjs';

describe('riskOf', () => {
  it('uses the cell rate of a language x form cell in the table', () => {
    expect(riskOf({ language: 'Japanese', published: '1850' })).toEqual({ risk: CELL_RATES['Japanese/print'], risk_basis: 'Japanese/print' });
    expect(riskOf({ language: 'Latin', published: '1320' }).risk_basis).toBe('Latin/ms');
  });
  it('falls to other/<form> for a cell not in the table, and for a book with no language', () => {
    expect(riskOf({ language: 'Welsh', published: '1700' })).toEqual({ risk: CELL_RATES['other/print'], risk_basis: 'other/print' });
    expect(riskOf({ published: '1200' }).risk_basis).toBe('other/ms');
  });
  it('ranks the cells the audit finds worst above English print', () => {
    expect(riskOf({ language: 'Chinese', published: '1800' }).risk).toBeGreaterThan(riskOf({ language: 'English', published: '1800' }).risk);
    for (const v of Object.values(CELL_RATES)) expect(v).toBeGreaterThan(0), expect(v).toBeLessThan(1);
  });
});

describe('priorityOrder (Derek 2026-11-27: translated books first)', () => {
  it('never-checked before stale; inside a tier, translated before untranslated whatever the score; then score', () => {
    const rows = [
      { id: 'stale-tr', tier: 1, translated: true, score: 9 },
      { id: 'new-untr-high', tier: 0, translated: false, score: 5 },
      { id: 'new-tr-low', tier: 0, translated: true, score: 1 },
      { id: 'new-tr-high', tier: 0, translated: true, score: 3 },
    ];
    expect(rows.slice().sort(priorityOrder).map((r) => r.id)).toEqual(['new-tr-high', 'new-tr-low', 'new-untr-high', 'stale-tr']);
  });
});
