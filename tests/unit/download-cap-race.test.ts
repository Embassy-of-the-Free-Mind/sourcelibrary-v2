/**
 * Red team round 1 (v3 #1470): the free daily cap must hold under a parallel
 * burst. The old check counted distinct books, then inserted, so N parallel
 * requests for new books all read a count under the cap and all passed.
 *
 * The mock yields between every database call, so Promise.all interleaves the
 * requests the way concurrent serverless invocations do.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = { _id: number; user_id: string; book_id: string; ts: Date; capped?: boolean };
const rows: Row[] = [];
let nextId = 1;
const tick = () => new Promise((r) => setTimeout(r, 0));

function inWindow(q: { user_id: string }) {
  return rows.filter((r) => r.user_id === q.user_id && r.capped !== false);
}

vi.mock('@/lib/mongodb', () => {
  const coll = {
    findOne: async () => null, // users.download_hold lookup (#2041): no hold
    distinct: async (_f: string, q: { user_id: string }) => {
      await tick();
      return [...new Set(inWindow(q).map((r) => r.book_id))];
    },
    insertOne: async (doc: Omit<Row, '_id'>) => {
      await tick();
      const _id = nextId++;
      rows.push({ ...doc, _id });
      return { insertedId: _id };
    },
    aggregate: (pipeline: { $match: { user_id: string } }[]) => ({
      toArray: async () => {
        await tick();
        const first = new Map<string, number>();
        for (const r of inWindow(pipeline[0].$match)) {
          if (!first.has(r.book_id) || r._id < first.get(r.book_id)!) first.set(r.book_id, r._id);
        }
        return [...first.entries()].sort((a, b) => a[1] - b[1]).map(([_id, f]) => ({ _id, first: f }));
      },
    }),
    deleteOne: async (q: { _id: number }) => {
      await tick();
      const i = rows.findIndex((r) => r._id === q._id);
      if (i >= 0) rows.splice(i, 1);
    },
  };
  return { getDb: vi.fn(async () => ({ collection: () => coll })) };
});

import { checkAndRecordDownload } from '@/lib/download-cap';

describe('download cap under a parallel burst', () => {
  beforeEach(() => { rows.length = 0; nextId = 1; });

  it('lets exactly the cap through when 30 new books arrive at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => checkAndRecordDownload('u1', `b${i}`, 20)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(20);
    expect(new Set(rows.map((r) => r.book_id)).size).toBe(20);
  });

  it('one slot left and five parallel new books: exactly one passes', async () => {
    for (let i = 0; i < 19; i++) await checkAndRecordDownload('u1', `old${i}`, 20);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => checkAndRecordDownload('u1', `new${i}`, 20)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(1);
  });

  it('a book already counted still downloads at the cap', async () => {
    for (let i = 0; i < 20; i++) await checkAndRecordDownload('u1', `b${i}`, 20);
    expect((await checkAndRecordDownload('u1', 'b3', 20)).allowed).toBe(true);
    expect((await checkAndRecordDownload('u1', 'b99', 20)).allowed).toBe(false);
  });

  it('accounts do not share a cap', async () => {
    for (let i = 0; i < 20; i++) await checkAndRecordDownload('u1', `b${i}`, 20);
    expect((await checkAndRecordDownload('u2', 'b0', 20)).allowed).toBe(true);
  });
});
