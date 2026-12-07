import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs worker, no types
import { selectGalleryBooks, galleryCoverageDrop } from '../../scripts/workers/gallery-coverage-snapshot.mjs';

/**
 * The twice-daily gallery coverage probe used to HEAD three gallery images of
 * every book on every run. It now probes new books, books whose gallery row
 * count changed, and a rotating slice of the rest (v3#1041).
 */

const day = (n: number) => new Date(Date.UTC(2026, 10, n));

describe('selectGalleryBooks', () => {
  it('probes new and changed books, and the oldest slice of unchanged ones', () => {
    const candidates = [
      { _id: 'a', n: 4 }, // never probed
      { _id: 'b', n: 9 }, // row count changed
      { _id: 'c', n: 3 }, { _id: 'd', n: 3 }, { _id: 'e', n: 3 }, { _id: 'f', n: 3 },
    ];
    const ledger = new Map([
      ['b', { probed_at: day(20), n: 8 }],
      ['c', { probed_at: day(12), n: 3 }],
      ['d', { probed_at: day(2), n: 3 }],
      ['e', { probed_at: day(15), n: 3 }],
      ['f', { probed_at: day(24), n: 3 }],
    ]);
    // quota = ceil(6 / (3 days × 1 run)) = 2, oldest first: d then c
    const { selected, reasons } = selectGalleryBooks(candidates, ledger, { rotationDays: 3, runsPerDay: 1 });
    expect(selected.map((c: { _id: string }) => c._id)).toEqual(['a', 'b', 'd', 'c']);
    expect(reasons).toEqual({ full: 0, new: 1, changed: 1, rotation: 2 });
  });

  it('two runs a day halve the rotation slice', () => {
    const candidates = Array.from({ length: 12 }, (_, i) => ({ _id: `b${i}`, n: 1 }));
    const ledger = new Map(candidates.map((c, i) => [c._id, { probed_at: day(i + 1), n: 1 }]));
    expect(selectGalleryBooks(candidates, ledger, { rotationDays: 3, runsPerDay: 2 }).selected).toHaveLength(2);
  });

  it('--full-probe selects every book', () => {
    const candidates = [{ _id: 'a', n: 1 }, { _id: 'b', n: 1 }];
    const ledger = new Map([['a', { probed_at: day(1), n: 1 }], ['b', { probed_at: day(1), n: 1 }]]);
    expect(selectGalleryBooks(candidates, ledger, { full: true }).selected).toHaveLength(2);
  });
});

describe('galleryCoverageDrop', () => {
  it('is quiet with no previous snapshot or a small move', () => {
    expect(galleryCoverageDrop(null, { library: { ok_pct: 90 } })).toBeNull();
    expect(galleryCoverageDrop({ library: { ok_pct: 90 } }, { library: { ok_pct: 89.2 } })).toBeNull();
  });

  it('names a fall past the threshold', () => {
    expect(galleryCoverageDrop({ library: { ok_pct: 90 } }, { library: { ok_pct: 88 } })).toContain('90% → 88%');
  });
});
