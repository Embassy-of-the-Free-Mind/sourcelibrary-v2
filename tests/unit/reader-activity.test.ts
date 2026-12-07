import { describe, it, expect, vi, beforeEach } from 'vitest';

const authMock = vi.fn();
vi.mock('@/lib/auth', () => ({ auth: () => authMock() }));
// Outside a request scope after() throws; the recorder then runs the work inline.
vi.mock('next/server', () => ({ after: () => { throw new Error('no request scope'); } }));

import { recordReaderPages, limitsExceeded } from '@/lib/reader-activity';

function fakeDb(after: Record<string, unknown> | null = { pages: 3 }) {
  const updateOne = vi.fn().mockResolvedValue({});
  const findOneAndUpdate = vi.fn().mockResolvedValue(after);
  const collection = vi.fn(() => ({ updateOne, findOneAndUpdate }));
  return { db: { collection } as never, updateOne: findOneAndUpdate, shadowUpsert: updateOne, collection };
}
const req = (cookie?: string) => new Request('https://sourcelibrary.org/api/pages/batch', cookie ? { headers: { cookie } } : {});
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('limitsExceeded', () => {
  const limits = { pacePerMinute: 30, dailyCap: 500 };
  it('is empty at and under the limits', () => {
    expect(limitsExceeded({ pages: 500, minutePages: 30 }, limits)).toEqual([]);
  });
  it('names each limit crossed with its value', () => {
    expect(limitsExceeded({ pages: 501, minutePages: 31 }, limits)).toEqual([
      { kind: 'pace', value: 31 }, { kind: 'daily', value: 501 },
    ]);
  });
});

describe('recordReaderPages (v3#1467)', () => {
  beforeEach(() => authMock.mockReset());

  it('counts a signed-in reader: one upsert keyed by account and day', async () => {
    authMock.mockResolvedValue({ user: { id: 'u1' } });
    const { db, updateOne } = fakeDb();
    recordReaderPages(db, req('__Secure-authjs.session-token=x'), [{ book_id: 'b1' }, { book_id: 'b1' }, { book_id: 'b2' }]);
    await flush();
    expect(updateOne).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = updateOne.mock.calls[0];
    expect(filter).toEqual({ user_id: 'u1', day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(update.$inc.pages).toBe(3);
    expect(update.$inc.requests).toBe(1);
    expect(update.$addToSet.books.$each).toEqual(['b1', 'b2']);
    expect(opts).toMatchObject({ upsert: true, returnDocument: 'after' });
  });

  it('logs, never blocks, an account over a limit: one shadow upsert per kind', async () => {
    authMock.mockResolvedValue({ user: { id: 'u1' } });
    const minute = (() => { const d = new Date(); return d.getUTCHours() * 60 + d.getUTCMinutes(); })();
    const { db, shadowUpsert } = fakeDb({ pages: 9999, pm: { [String(minute)]: 80 } });
    recordReaderPages(db, req('authjs.session-token=x'), [{ book_id: 'b1' }]);
    await flush(); await flush();
    const kinds = shadowUpsert.mock.calls.map((c) => c[0].kind).sort();
    expect(kinds).toEqual(['daily', 'pace']);
  });

  it('skips the session lookup when there is no session cookie', async () => {
    const { db, updateOne } = fakeDb();
    recordReaderPages(db, req(), [{ book_id: 'b1' }]);
    await flush();
    expect(authMock).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('writes nothing for a cookie that resolves to no user', async () => {
    authMock.mockResolvedValue(null);
    const { db, updateOne } = fakeDb();
    recordReaderPages(db, req('authjs.session-token=stale'), [{ book_id: 'b1' }]);
    await flush();
    expect(updateOne).not.toHaveBeenCalled();
  });
});
