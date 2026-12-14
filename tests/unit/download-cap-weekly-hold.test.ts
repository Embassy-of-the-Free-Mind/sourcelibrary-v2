/**
 * The weekly download cap and the per-account hold (#2041).
 *
 * The shapes are the measured ones: a free account that took exactly 20 books a
 * day, every day (the daily cap has no memory), and a burst of parallel requests
 * at the boundary (red team round 1, #1470: a count-then-insert cap lets them all through).
 *
 * The mock keeps real timestamps and honours each query's time window, and it
 * yields between database calls so Promise.all interleaves like concurrent requests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ObjectId } from 'mongodb';

type Row = { _id: number; user_id: string; book_id: string; ts: Date; capped?: boolean };
type Window = { user_id: string; ts: { $gte: Date } };
const rows: Row[] = [];
const users = new Map<string, Record<string, unknown>>();
let nextId = 1;
let usersLookups = 0;
let lastUserQueryId: unknown = null;
let usersBroken = false;
const tick = () => new Promise((r) => setTimeout(r, 0));
const inWindow = (q: Window) => rows.filter((r) => r.user_id === q.user_id && r.capped !== false && r.ts >= q.ts.$gte);

vi.mock('@/lib/mongodb', () => {
  const events = {
    distinct: async (_f: string, q: Window) => { await tick(); return [...new Set(inWindow(q).map((r) => r.book_id))]; },
    insertOne: async (doc: Omit<Row, '_id'>) => { await tick(); const _id = nextId++; rows.push({ ...doc, _id }); return { insertedId: _id }; },
    aggregate: (pipeline: { $match: Window }[]) => ({
      toArray: async () => {
        await tick();
        const first = new Map<string, number>();
        for (const r of inWindow(pipeline[0].$match)) if (!first.has(r.book_id) || r._id < first.get(r.book_id)!) first.set(r.book_id, r._id);
        return [...first.entries()].sort((a, b) => a[1] - b[1]).map(([_id, f]) => ({ _id, first: f }));
      },
    }),
    deleteOne: async (q: { _id: number }) => { await tick(); const i = rows.findIndex((r) => r._id === q._id); if (i >= 0) rows.splice(i, 1); },
  };
  const usersColl = {
    findOne: async (q: { _id: unknown }) => {
      usersLookups++;
      lastUserQueryId = q._id;
      if (usersBroken) throw new Error('database unavailable');
      return users.get(String(q._id)) ?? null;
    },
  };
  return { getDb: vi.fn(async () => ({ collection: (name: string) => (name === 'users' ? usersColl : events) })) };
});

import { checkAndRecordDownload, WEEKLY_FREE_BOOK_CAP, DAILY_FREE_BOOK_CAP } from '@/lib/download-cap';

const USER = '0123456789abcdef01234567';
const DAY = 86_400_000;
/** Past downloads, written straight into the log: `n` distinct books `daysAgo` days back. */
function past(n: number, daysAgo: number, prefix: string, extra: Partial<Row> = {}) {
  for (let i = 0; i < n; i++) rows.push({ _id: nextId++, user_id: USER, book_id: `${prefix}${i}`, ts: new Date(Date.now() - daysAgo * DAY), ...extra });
}

describe('weekly download cap and account hold (#2041)', () => {
  beforeEach(() => { rows.length = 0; users.clear(); nextId = 1; usersLookups = 0; usersBroken = false; });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('stops the account that takes 20 a day, every day: the 61st book of the week is refused', async () => {
    past(20, 3, 'mon-'); past(20, 2, 'tue-'); past(20, 1.5, 'wed-');
    expect(WEEKLY_FREE_BOOK_CAP).toBe(60);
    const r = await checkAndRecordDownload(USER, 'new-book');
    expect(r).toMatchObject({ allowed: false, reason: 'weekly' });
    expect(r.message).toContain('60 books in 7 days');
    expect(rows.some((x) => x.book_id === 'new-book')).toBe(false);
  });

  it('a book already taken this week can be fetched again at the weekly cap', async () => {
    past(20, 3, 'mon-'); past(20, 2, 'tue-'); past(20, 1.5, 'wed-');
    expect((await checkAndRecordDownload(USER, 'mon-4')).allowed).toBe(true);
    expect((await checkAndRecordDownload(USER, 'wed-19')).allowed).toBe(true); // the 60th book of the week
  });

  it('an account already over the cap is refused even a re-download of the books past it (accepted, see download-cap.ts)', async () => {
    past(20, 4, 'a-'); past(20, 3, 'b-'); past(20, 2, 'c-'); past(20, 1.5, 'd-'); // 80 this week
    expect((await checkAndRecordDownload(USER, 'a-3')).allowed).toBe(true);
    expect(await checkAndRecordDownload(USER, 'd-3')).toMatchObject({ allowed: false, reason: 'weekly' });
    expect(rows.filter((r) => r.book_id === 'd-3')).toHaveLength(1); // its own extra row was removed
  });

  it('books older than 7 days no longer count', async () => {
    past(20, 9, 'old-a-'); past(20, 8, 'old-b-'); past(20, 7.5, 'old-c-'); past(5, 2, 'recent-');
    expect((await checkAndRecordDownload(USER, 'new-book')).allowed).toBe(true);
  });

  it('an ordinary week (the heaviest measured non-bulk account took 36 books in a month) is untouched', async () => {
    past(12, 5, 'a-'); past(12, 3, 'b-'); past(12, 1.5, 'c-');
    const r = await checkAndRecordDownload(USER, 'new-book');
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(DAILY_FREE_BOOK_CAP - 1);
  });

  it('the daily cap still holds, and says so', async () => {
    past(20, 0.2, 'today-');
    expect(await checkAndRecordDownload(USER, 'new-book')).toMatchObject({ allowed: false, reason: 'daily' });
  });

  it('lets exactly the remainder through when a burst arrives at the weekly boundary', async () => {
    past(20, 3, 'mon-'); past(20, 2, 'tue-'); past(17, 1.5, 'wed-'); // 57 this week
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => checkAndRecordDownload(USER, `burst-${i}`)));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    expect(results.filter((r) => !r.allowed).every((r) => r.reason === 'weekly')).toBe(true);
    expect(new Set(rows.filter((r) => r.book_id.startsWith('burst-')).map((r) => r.book_id)).size).toBe(3);
  });

  it('downloads the cap does not apply to never count toward the week', async () => {
    past(80, 2, 'member-era-', { capped: false });
    expect((await checkAndRecordDownload(USER, 'new-book')).allowed).toBe(true);
  });

  it('a held account downloads nothing, is told to write, and no row is written', async () => {
    users.set(USER, { download_hold: { at: new Date(), reason: 'bulk downloading (#2041)' } });
    const r = await checkAndRecordDownload(USER, 'new-book');
    expect(r).toMatchObject({ allowed: false, reason: 'hold' });
    expect(r.message).toMatch(/paused for this account.*write to us/);
    expect(rows).toHaveLength(0);
    // users._id is an ObjectId: a lookup by the session's string id matches nothing, silently (src/lib/user-id.ts).
    expect(lastUserQueryId).toBeInstanceOf(ObjectId);
  });

  it('an account with no hold, or with a lifted one, downloads as before', async () => {
    users.set(USER, { download_hold_history: [{ at: new Date(), lifted_at: new Date() }] });
    expect((await checkAndRecordDownload(USER, 'new-book')).allowed).toBe(true);
  });

  it('a failed hold lookup does not stop a reader', async () => {
    usersBroken = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await checkAndRecordDownload(USER, 'new-book')).allowed).toBe(true);
  });

  it('anonymous embed keys keep their own daily cap: no weekly cap and no account lookup', async () => {
    const key = 'anon-ip:0123456789abcdef0123456789abcdef';
    for (let d = 1; d <= 6; d++) for (let i = 0; i < 15; i++) rows.push({ _id: nextId++, user_id: key, book_id: `d${d}-${i}`, ts: new Date(Date.now() - (d + 0.5) * DAY) });
    expect((await checkAndRecordDownload(key, 'new-book', 5)).allowed).toBe(true);
    expect(usersLookups).toBe(0);
  });

  it('DOWNLOAD_WEEKLY_BOOK_CAP changes the cap or switches it off', async () => {
    past(20, 3, 'mon-'); past(20, 2, 'tue-'); past(20, 1.5, 'wed-');
    vi.stubEnv('DOWNLOAD_WEEKLY_BOOK_CAP', 'off');
    expect((await checkAndRecordDownload(USER, 'one')).allowed).toBe(true);
    vi.stubEnv('DOWNLOAD_WEEKLY_BOOK_CAP', '30');
    expect(await checkAndRecordDownload(USER, 'two')).toMatchObject({ allowed: false, reason: 'weekly' });
  });
});
