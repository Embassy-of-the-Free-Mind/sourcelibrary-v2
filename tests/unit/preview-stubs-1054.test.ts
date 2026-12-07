// #1054: which preview stubs are held for the first-read lanes, and when the standing census fails.
import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped .mjs
import { stubSkip, SPREAD_SKIP, byReadersFirst, HOLD } from '../../scripts/maintenance/hold-preview-stubs-1054.mjs';
// @ts-expect-error untyped .mjs
import { verdict, CENSUS } from '../../scripts/audit/preview-stub-census.mjs';
// @ts-expect-error untyped .mjs
import { FIRST_READ_HOLDS } from '../../scripts/lib/hold-reasons.mjs';

const latinPrint = {
  id: 'b1', title: 'Physica', language: 'Latin', published: '1610', visible: true, pages_count: 200, pages_ocr: 25,
  image_source: { provider: 'mdz' }, pipeline_auto: { status: 'complete', split_checked: true },
};
const real = { total: 200, with_ocr: 25, blank: 0, cropped: false };

describe('hold-preview-stubs-1054 stubSkip', () => {
  it('holds a split-checked Latin print stub with unread pages', () => {
    expect(stubSkip(latinPrint, real)).toBeNull();
  });
  it('leaves a book whose real count has caught up (stale stored counter)', () => {
    expect(stubSkip(latinPrint, { ...real, with_ocr: 200 })).toMatch(/stale/);
  });
  it('leaves a book the first-read lane refuses (manuscript)', () => {
    expect(stubSkip({ ...latinPrint, image_source: { provider: 'vatican' } }, real)).toMatch(/manuscript/);
  });
  it('leaves a book no scheduled lane reads, even when the lane itself would', () => {
    expect(stubSkip({ ...latinPrint, language: 'Dutch' }, real)).toMatch(/no scheduled first-read lane|first-read lane refuses/);
  });
  it('leaves an unscreened book with no crop data (possible spreads)', () => {
    expect(stubSkip({ ...latinPrint, pipeline_auto: { status: 'complete' } }, real)).toBe(SPREAD_SKIP);
    expect(stubSkip({ ...latinPrint, pipeline_auto: { status: 'complete' } }, { ...real, cropped: true })).toBeNull();
  });
  it('orders most-read first', () => {
    const xs = [{ id: 'a', human_read_count: 1 }, { id: 'b', human_read_count: 9 }, { id: 'c' }].sort(byReadersFirst);
    expect(xs.map((x) => x.id)).toEqual(['b', 'a', 'c']);
  });
  it('holds under a reason the first-read lane serves, with a testable release', () => {
    expect(FIRST_READ_HOLDS).toContain(HOLD.reason);
    expect(HOLD.release_when.kind).toBe('issue');
  });
});

describe('preview-stub-census', () => {
  it('fails only when the total rises', () => {
    expect(verdict(10, 9)).toBe(1);
    expect(verdict(9, 9)).toBe(0);
    expect(verdict(8, 9)).toBe(0);
    expect(verdict(8, null)).toBe(0);
  });
  it('counts archive_complete only once something was read', () => {
    const ac = CENSUS.$or.find((x: Record<string, unknown>) => x['pipeline_auto.status'] === 'archive_complete');
    expect(ac.pages_ocr).toEqual({ $gte: 1 });
  });
});
