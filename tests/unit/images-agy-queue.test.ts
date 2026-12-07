/**
 * Pins the pictures lane's order (v3#601, scripts/workers/images-agy-queue.mjs): books the priority queue ranks
 * come first in its order; the rest are reader requests (processing_priority >= 90), then the most-read book.
 * With a stale ranks document the lane keeps its own order.
 */
import { describe, it, expect } from 'vitest';
import { byRequestThenReads } from '../../scripts/workers/images-agy-queue.mjs';
import { queueRankOrder, QUEUE_VERSION } from '../../scripts/lib/priority-queue.mjs';

const b = (id: string, read_count = 0, processing_priority = 0) => ({ id, read_count, processing_priority });

describe('images-agy-queue order', () => {
  it('puts a reader request before a more-read book, then sorts by reads', () => {
    const books = [b('a', 50), b('b', 1, 95), b('c', 80)];
    expect(books.sort(byRequestThenReads).map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });

  it('takes ranked books first, in rank order', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const doc = { ids: ['z', 'a'], version: QUEUE_VERSION, generated_at: '2026-11-20T11:00:00Z' };
    const q = queueRankOrder(doc, byRequestThenReads, { now });
    const books = [b('c', 80), b('a', 1), b('d', 1, 95), b('z', 0)];
    expect(books.sort(q.order!).map((x) => x.id)).toEqual(['z', 'a', 'd', 'c']);
  });

  it('keeps its own order when the ranks document is stale', () => {
    const now = Date.parse('2026-11-20T12:00:00Z');
    const doc = { ids: ['a'], version: QUEUE_VERSION, generated_at: '2026-11-19T00:00:00Z' };
    expect(queueRankOrder(doc, byRequestThenReads, { now }).order).toBeNull();
  });
});
