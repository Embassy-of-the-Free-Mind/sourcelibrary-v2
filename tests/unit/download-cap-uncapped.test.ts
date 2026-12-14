/**
 * #732: every download is logged with its format, and downloads the cap does
 * not apply to (`capped: false`) never count toward the free daily cap.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = { user_id: string; book_id: string; ts: Date; format?: string; capped?: boolean };
const rows: Row[] = [];

vi.mock('@/lib/mongodb', () => {
  const coll = {
    findOne: async () => null, // users.download_hold lookup (#2041): no hold
    distinct: async (_f: string, q: { user_id: string; capped?: { $ne: boolean } }) => [
      ...new Set(
        rows
          .filter(r => r.user_id === q.user_id)
          .filter(r => !q.capped || r.capped !== q.capped.$ne)
          .map(r => r.book_id),
      ),
    ],
    insertOne: async (doc: Row) => { rows.push(doc); return { insertedId: rows.length }; },
    // Ranking pass (#1470): distinct books in first-seen order, uncapped rows excluded.
    aggregate: (pipeline: { $match: { user_id: string } }[]) => ({
      toArray: async () => [
        ...new Set(rows.filter(r => r.user_id === pipeline[0].$match.user_id && r.capped !== false).map(r => r.book_id)),
      ].map(_id => ({ _id })),
    }),
    deleteOne: async () => {},
  };
  return { getDb: vi.fn(async () => ({ collection: () => coll })) };
});

import { checkAndRecordDownload, recordUncappedDownload } from '@/lib/download-cap';

describe('download_events format log', () => {
  beforeEach(() => { rows.length = 0; });

  it('records the format on a capped download', async () => {
    await checkAndRecordDownload('u1', 'b1', 20, 'epub-translation');
    expect(rows[0]).toMatchObject({ user_id: 'u1', book_id: 'b1', format: 'epub-translation' });
    expect(rows[0].capped).toBeUndefined();
  });

  it('an uncapped download is logged but does not use up the cap', async () => {
    await recordUncappedDownload('u1', 'paid-book', 'pdf-facsimile');
    expect(rows[0]).toMatchObject({ format: 'pdf-facsimile', capped: false });
    const res = await checkAndRecordDownload('u1', 'b2', 1, 'ocr');
    expect(res.allowed).toBe(true);
  });
});
