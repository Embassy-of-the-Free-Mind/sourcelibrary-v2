// armcQueueOrder (v3 #1962, Derek 2026-12-08): the euro/campaign armc frames take books in the priority queue's order,
// one scan per work AND VOLUME, and skip a book whose work already has another edition of that volume readable in English.
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain-node module
import { armcQueueOrder, byReaders } from '../../scripts/batch/cli-ocr-lane.mjs';

const readableState = { whole: 100, ocr: 100, translatable: 100, translated: 100 };
const fakeDb = (editions: object[]) => ({
  collection: () => ({ find: (q: { work_id: { $in: string[] } }) => ({ toArray: async () => editions.filter((e: any) => q.work_id.$in.includes(e.work_id)) }) }),
});
const ranks = { version: 1, generated_at: new Date().toISOString(), ids: ['req', 'b', 'a'], tier_starts: { 0: 0, 1: 1, 2: 2 } };

describe('armcQueueOrder', () => {
  it('orders by queue rank, counts reader requests, unranked books after', async () => {
    const books = [{ id: 'z' }, { id: 'a' }, { id: 'b' }, { id: 'req' }];
    const r = await armcQueueOrder(fakeDb([]), books, byReaders, { ranks });
    expect(r.books.map((b: any) => b.id)).toEqual(['req', 'b', 'a', 'z']);
    expect(r.requests).toBe(1);
  });
  it('volumes of one work are not duplicates; a second scan of the same volume is', async () => {
    const books = [
      { id: 'a', work_id: 'w', title: 'Historia de las Indias, Tomo I' },
      { id: 'b', work_id: 'w', title: 'Historia de las Indias, Tomo II' },
      { id: 'c', work_id: 'w', title: 'Historia de las Indias, tomo 2' },
    ];
    const r = await armcQueueOrder(fakeDb([]), books, byReaders, { ranks: null });
    expect(r.books.map((b: any) => b.id).sort()).toEqual(['a', 'b']);
    expect(r.dupes).toEqual(['c']);
  });
  it('drops a book when ANOTHER edition of the same volume is readable in English, never for another volume or itself', async () => {
    const editions = [
      { id: 'en', work_id: 'w', title: 'The History, Vol. 1', translation_state: { ...readableState, english_original: true } },
      { id: 'self', work_id: 'x', title: 'Itself', translation_state: readableState },
    ];
    const books = [
      { id: 'v1', work_id: 'w', title: 'Historia, Vol. 1' },
      { id: 'v2', work_id: 'w', title: 'Historia, Vol. 2' },
      { id: 'self', work_id: 'x', title: 'Itself' },
      { id: 'nowork', title: 'No work id' },
    ];
    const r = await armcQueueOrder(fakeDb(editions), books, byReaders, { ranks: null });
    expect(r.readable).toEqual(['v1']);
    expect(r.books.map((b: any) => b.id).sort()).toEqual(['nowork', 'self', 'v2']);
  });
});
