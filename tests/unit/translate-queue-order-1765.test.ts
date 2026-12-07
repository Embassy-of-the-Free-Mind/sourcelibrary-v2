// #1765 (Derek 2026-12-03 "prioritize renaissance latin first translations"): the first-read translation frame takes
// books in the priority queue's order; stale or missing ranks keep closest-to-done first; the finish frame is unchanged.
import { describe, it, expect } from 'vitest';
import { frameOrder } from '../../scripts/batch/cli-translate-lane.mjs';
import { QUEUE_VERSION } from '../../scripts/lib/priority-queue.mjs';

const now = Date.parse('2026-12-03T21:00:00Z');
const book = (id: string, translated: number, translatable = 100) => ({ id, translation_state: { translated, translatable, rung: 'translating' } });
// byFinishFirst on these: near (90%) > mid (50%) > lead (10%) > far (5%)
const books = [book('far', 5), book('lead', 10), book('near', 90), book('mid', 50)];
const ranks = (ids: string[], hoursOld = 1) => ({ ids, version: QUEUE_VERSION, generated_at: new Date(now - hoursOld * 3600e3).toISOString() });
const ids = (r: { books: { id: string }[] }) => r.books.map((b) => b.id);

describe('frameOrder (#1765)', () => {
  it('first-read with fresh ranks: ranked books in rank order, unranked after them closest to done first', () => {
    const r = frameOrder(books, { firstRead: true, ranks: ranks(['lead', 'far', 'not-in-frame']), now });
    expect(ids(r)).toEqual(['lead', 'far', 'near', 'mid']);
    expect(r.note).toMatch(/ranks of .* \(1\.0 h old, 3 books\); 2 of 4 books ranked/);
  });
  it('first-read with ranks over 6 h old: closest to done first, and the log says so', () => {
    const r = frameOrder(books, { firstRead: true, ranks: ranks(['lead', 'far'], 7), now });
    expect(ids(r)).toEqual(['near', 'mid', 'lead', 'far']);
    expect(r.note).toMatch(/7\.0 h old \(max 6 h\); own order \(closest to done first\)/);
  });
  it('first-read with no ranks document, or one of another version: closest to done first', () => {
    for (const doc of [null, { ...ranks(['lead']), version: QUEUE_VERSION + 1 }]) {
      const r = frameOrder(books, { firstRead: true, ranks: doc, now });
      expect(ids(r)).toEqual(['near', 'mid', 'lead', 'far']);
      expect(r.note).toMatch(/own order \(closest to done first\)/);
    }
  });
  it('the finish frame ignores ranks: closest to done first, no note', () => {
    const r = frameOrder(books, { firstRead: false, ranks: ranks(['lead', 'far']), now });
    expect(ids(r)).toEqual(['near', 'mid', 'lead', 'far']);
    expect(r.note).toBeNull();
  });
  it('order only: the same books come out, and the input is not mutated', () => {
    const input = [...books];
    const r = frameOrder(input, { firstRead: true, ranks: ranks(['mid']), now });
    expect(ids(r).sort()).toEqual(ids({ books }).sort());
    expect(input.map((b) => b.id)).toEqual(['far', 'lead', 'near', 'mid']);
  });
});
