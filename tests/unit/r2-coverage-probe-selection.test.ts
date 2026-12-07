import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs worker, no types
import { selectBooksToProbe, coverageDrops, variantUrls } from '../../scripts/workers/r2-coverage-snapshot.mjs';

/**
 * The nightly R2 coverage probe used to HEAD every book's sampled pages every
 * night (~1.4M uncached requests to R2). It now probes only new books, books
 * whose page or R2 counts changed, and a rotating slice of the rest (v3#1041).
 * These pin the selection rule, the probe order and the drop alarm.
 */

const book = (id: string) => ({ id });
const stats = (entries: Record<string, { total: number; r2: number }>) => new Map(Object.entries(entries));
const day = (n: number) => new Date(Date.UTC(2026, 10, n));

describe('selectBooksToProbe', () => {
  it('probes new and changed books, and only the oldest slice of unchanged ones', () => {
    const eligible = ['a', 'b', 'c', 'd', 'e', 'f'].map(book);
    const s = stats({ a: { total: 10, r2: 10 }, b: { total: 10, r2: 9 }, c: { total: 5, r2: 5 }, d: { total: 5, r2: 5 }, e: { total: 5, r2: 5 }, f: { total: 5, r2: 5 } });
    const ledger = new Map([
      ['b', { probed_at: day(20), total: 10, r2: 10 }], // r2 count changed
      ['c', { probed_at: day(3), total: 5, r2: 5 }],    // oldest unchanged
      ['d', { probed_at: day(10), total: 5, r2: 5 }],
      ['e', { probed_at: day(15), total: 5, r2: 5 }],
      ['f', { probed_at: day(24), total: 5, r2: 5 }],
    ]); // 'a' never probed
    const { selected, reasons } = selectBooksToProbe(eligible, s, ledger, { rotationDays: 3 });
    // quota = ceil(6 / 3) = 2 unchanged books, oldest first: c then d
    expect(selected.map((b: { id: string }) => b.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(reasons).toEqual({ full: 0, new: 1, changed: 1, rotation: 2 });
  });

  it('--full-probe selects every eligible book', () => {
    const eligible = ['a', 'b'].map(book);
    const s = stats({ a: { total: 1, r2: 1 }, b: { total: 1, r2: 1 } });
    const ledger = new Map([['a', { probed_at: day(1), total: 1, r2: 1 }], ['b', { probed_at: day(1), total: 1, r2: 1 }]]);
    expect(selectBooksToProbe(eligible, s, ledger, { full: true }).selected).toHaveLength(2);
  });

  it('an empty ledger probes everything (the first run after deploy)', () => {
    const eligible = ['a', 'b', 'c'].map(book);
    const s = stats({ a: { total: 1, r2: 1 }, b: { total: 1, r2: 1 }, c: { total: 1, r2: 1 } });
    expect(selectBooksToProbe(eligible, s, new Map(), { rotationDays: 30 }).selected).toHaveLength(3);
  });
});

describe('variantUrls', () => {
  it('tries /archived/ before -full.jpg, the order that usually hits first', () => {
    const urls = variantUrls('bk1', 7, 'full');
    expect(urls[0]).toBe('https://images.sourcelibrary.org/archived/bk1/7.jpg');
    expect(urls[1]).toBe('https://images.sourcelibrary.org/pages/bk1/0007-full.jpg');
  });
});

describe('coverageDrops', () => {
  const snap = (r2: number, display: number, thumb: number) => ({
    library: { r2_pct: r2 },
    variant_coverage: { library: { display_pct: display, thumb_pct: thumb, full_pct: 50 } },
  });

  it('is quiet without a previous snapshot or when nothing fell past the thresholds', () => {
    expect(coverageDrops(null, snap(90, 99, 99))).toEqual([]);
    expect(coverageDrops(snap(90, 99, 99), snap(89.6, 98.2, 99.5))).toEqual([]);
  });

  it('names each figure that fell past its threshold', () => {
    const lines = coverageDrops(snap(90, 99, 99), snap(89, 97, 99));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('90% → 89%');
    expect(lines[1]).toContain('display');
  });

  it('ignores a figure missing on either side (variant probe skipped)', () => {
    expect(coverageDrops(snap(90, 99, 99), { library: { r2_pct: 90 }, variant_coverage: null })).toEqual([]);
  });
});
