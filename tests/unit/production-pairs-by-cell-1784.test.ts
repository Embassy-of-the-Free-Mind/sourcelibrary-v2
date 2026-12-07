/**
 * v3 #1784: the production pairs draw in proportion to the pages waiting. `weight.by_cell` sets one cell's own max
 * (still x q) in place of max_by_function and weight.max: Latin and German translation, at their decision n, drop to a
 * top-up rate; French, Italian and the everything row, short of it, go to weight.max. A cell's max never passes
 * weight.max, and it names only a cell some challenger is admitted to.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { validatePairsConfig, cellWeight, cellMax, planPairs } from '../../scripts/lib/production-pairs.mjs';

// The config as of #1790 (2026-12-03), frozen: these tests pin mechanics on the Haiku and Sonnet challengers they were
// written for. #1792 retired both (tests/unit/production-pairs-challengers-1792.test.ts pins the committed config).
const committed = validatePairsConfig(JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/production-pairs-1790.json'), 'utf8')));
const pages = Array.from({ length: 200 }, (_, i) => ({ id: `p${i + 1}`, page_number: i + 1 }));

describe('weight.by_cell (#1784)', () => {
  it('the committed per-cell weights', () => {
    expect(cellWeight(committed, 1, 'translation', 'latin-cli-agy4')).toBe(0.003);
    expect(cellWeight(committed, 1, 'translation', 'german-cli-agy4')).toBe(0.007);
    for (const r of ['french-cli-agy4', 'italian-cli-agy4', 'everything-cli-agy']) expect(cellWeight(committed, 1, 'translation', r)).toBe(0.05);
    // a row it does not name keeps its function's max; the judge cap and the ceiling are unchanged
    expect(cellWeight(committed, 1, 'translation', 'pali-cli-opus')).toBe(0.025);
    expect(cellWeight(committed, 1, 'translation')).toBe(0.025);
    expect(committed.judge.weekly_cap).toBe(150);
    expect(committed.weight.max).toBe(0.05);
  });
  it('is still multiplied by q', () => {
    expect(cellWeight(committed, 0.5, 'translation', 'french-cli-agy4')).toBeCloseTo(0.025);
    expect(cellWeight(committed, 0.2, 'ocr', 'french-blank/print')).toBeCloseTo(0.01);
  });
  it('a by_cell weight of 0 stops the cell, where max_by_function would not', () => {
    const cfg = { ...committed, weight: { ...committed.weight, by_cell: { 'french-cli-agy4': 0 } } };
    expect(cellMax(cfg, 'translation', 'french-cli-agy4')).toBe(0);
    expect(cellMax(cfg, 'translation', 'latin-cli-agy4')).toBe(0.025);
  });
  it('the assignment stores the cell weight, so the audit and the round see what the lane used', () => {
    const cfg = { ...committed, enabled: true };
    const a = planPairs(cfg, 'translation', { id: 'b1' }, { cell: 'german-cli-agy4', live: 'x', open: 1 }, pages);
    expect(a.weight).toBe(0.007);
  });
  it('the validator refuses a weight above weight.max, a cell nobody is admitted to, and a non-number', () => {
    const w = (by_cell: Record<string, unknown>) => ({ ...committed, weight: { ...committed.weight, by_cell } });
    expect(() => validatePairsConfig(w({ 'french-cli-agy4': 0.06 }))).toThrow(/by_cell.french-cli-agy4/);
    expect(() => validatePairsConfig(w({ 'french-cli-agy': 0.01 }))).toThrow(/no challenger is admitted/);
    expect(() => validatePairsConfig(w({ 'latin-blank/print': 0.01 }))).toThrow(/no challenger is admitted/);   // withdrawn (#1570)
    expect(() => validatePairsConfig(w({ 'french-cli-agy4': '0.01' }))).toThrow(/by_cell/);
    expect(() => validatePairsConfig(w({ _note: 'a note key is skipped' }))).not.toThrow();
  });
});
