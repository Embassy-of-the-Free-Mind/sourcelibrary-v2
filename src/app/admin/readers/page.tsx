import type { Metadata } from 'next';
import Link from 'next/link';
import { getDb } from '@/lib/mongodb';
import { requireAdmin } from '@/lib/auth-helpers';
import { toUserId } from '@/lib/user-id';
import { READER_ACTIVITY_COLLECTION, READER_LIMIT_SHADOW_COLLECTION, readerLimits } from '@/lib/reader-activity';

/**
 * /admin/readers — the reader leaderboard (v3#1467). Signed-in accounts ranked
 * by pages fetched over a window, with the patterns a person does not make
 * flagged beside them. Admin only: it names accounts and what they read.
 * Data: `reader_activity`, one row per account per UTC day (src/lib/reader-activity.ts).
 */
export const metadata: Metadata = { title: 'Readers', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const WINDOWS = [1, 7, 30, 365] as const;

/** Thresholds for the "looks automated" flags. A flag sends a human to look;
 *  it blocks nothing. */
const FLAG = {
  hoursInADay: 20, // active in 20+ distinct UTC hours of one day
  pagesPerMinute: 12, // sustained pages per active minute over the window
  booksInADay: 100, // distinct books in one day
};

interface Row {
  _id: string;
  pages: number;
  requests: number;
  days: number;
  minutes: number;
  books: number;
  max_hours: number;
  max_books_day: number;
  last_at: Date;
}

function flagsFor(r: Row): string[] {
  const out: string[] = [];
  if (r.max_hours >= FLAG.hoursInADay) out.push(`${r.max_hours} h in a day`);
  const pace = r.minutes ? r.pages / r.minutes : 0;
  if (r.minutes >= 10 && pace >= FLAG.pagesPerMinute) out.push(`${pace.toFixed(0)} pages/min`);
  if (r.max_books_day >= FLAG.booksInADay) out.push(`${r.max_books_day} books in a day`);
  return out;
}

export default async function ReadersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireAdmin();
  const sp = await searchParams;
  const days = WINDOWS.includes(Number(sp.days) as (typeof WINDOWS)[number]) ? Number(sp.days) : 7;
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

  const db = await getDb();
  const rows = await db.collection(READER_ACTIVITY_COLLECTION).aggregate<Row>([
    { $match: { day: { $gte: since } } },
    {
      $group: {
        _id: '$user_id',
        pages: { $sum: '$pages' },
        requests: { $sum: '$requests' },
        days: { $sum: 1 },
        minutes: { $sum: { $size: { $ifNull: ['$minutes', []] } } },
        book_sets: { $push: { $ifNull: ['$books', []] } },
        max_hours: { $max: { $size: { $objectToArray: { $ifNull: ['$hours', {}] } } } },
        max_books_day: { $max: { $size: { $ifNull: ['$books', []] } } },
        last_at: { $max: '$last_at' },
      },
    },
    { $sort: { pages: -1 } },
    { $limit: 200 },
    {
      $project: {
        pages: 1, requests: 1, days: 1, minutes: 1, max_hours: 1, max_books_day: 1, last_at: 1,
        books: { $size: { $reduce: { input: '$book_sets', initialValue: [], in: { $setUnion: ['$$value', '$$this'] } } } },
      },
    },
  ], { maxTimeMS: 20_000 }).toArray();

  const users = rows.length
    ? await db.collection('users').find(
        { _id: { $in: rows.map((r) => toUserId(r._id)) as never[] } },
        { projection: { name: 1, email: 1, createdAt: 1, role: 1 } },
      ).toArray()
    : [];
  const userById = new Map(users.map((u) => [String(u._id), u]));

  // Shadow limits: days each account WOULD have been slowed or capped. Nothing
  // is enforced yet; these numbers are for choosing the real limits.
  const limits = readerLimits();
  const shadow = await db.collection(READER_LIMIT_SHADOW_COLLECTION).aggregate<{ _id: { u: string; k: string }; days: number; peak: number }>([
    { $match: { day: { $gte: since } } },
    { $group: { _id: { u: '$user_id', k: '$kind' }, days: { $sum: 1 }, peak: { $max: '$peak' } } },
  ], { maxTimeMS: 10_000 }).toArray();
  const shadowBy = new Map<string, string[]>();
  for (const s of shadow) {
    const label = s._id.k === 'pace' ? `${s.peak}/min` : `${s.peak.toLocaleString('en-US')}/day`;
    shadowBy.set(s._id.u, [...(shadowBy.get(s._id.u) ?? []), `${label} on ${s.days} d`]);
  }
  const wouldLimit = new Set(shadow.map((s) => s._id.u)).size;
  const flagged = rows.filter((r) => flagsFor(r).length > 0).length;
  const totalPages = rows.reduce((n, r) => n + r.pages, 0);

  return (
    <main style={{ padding: '24px 32px', maxWidth: 1200, color: '#c9d1d9' }}>
      <h1 style={{ fontSize: 22, fontWeight: 600, marginBottom: 8, color: '#f0f6fc' }}>Readers</h1>
      <p style={{ color: '#8b949e', marginBottom: 16, fontSize: 14, maxWidth: 760 }}>
        Signed-in accounts ranked by pages fetched. Counting began 2026-12-01; earlier reading was never recorded per account.
        Pages are fetches, so prefetching puts a person somewhat above what they looked at. A flag means &ldquo;look at this
        account&rdquo;, nothing more: active {FLAG.hoursInADay}+ hours of one day, {FLAG.pagesPerMinute}+ pages per active minute,
        or {FLAG.booksInADay}+ books in a day.
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: 16, fontSize: 14 }}>
        {WINDOWS.map((w) => (
          <Link key={w} href={`/admin/readers?days=${w}`}
            style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid #30363d', color: w === days ? '#f0f6fc' : '#8b949e', background: w === days ? '#21262d' : 'transparent' }}>
            {w === 1 ? 'Today' : w === 365 ? 'Year' : `${w} days`}
          </Link>
        ))}
      </div>

      <p style={{ fontSize: 14, marginBottom: 16 }}>
        {rows.length} readers · {totalPages.toLocaleString('en-US')} pages · {flagged} flagged · {wouldLimit} would be limited
      </p>
      <p style={{ color: '#8b949e', marginBottom: 16, fontSize: 13, maxWidth: 760 }}>
        Limits are in log-only mode: nobody is slowed or stopped. &ldquo;Would limit&rdquo; shows when an account went over
        {' '}{limits.pacePerMinute} pages in one minute or {limits.dailyCap.toLocaleString('en-US')} pages in a day, so the real limits can be set from this data.
      </p>

      {rows.length === 0 ? (
        <p style={{ color: '#8b949e', fontSize: 14 }}>No signed-in reading recorded in this window yet.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
                {['#', 'Reader', 'Pages', 'Books', 'Days', 'Pages/min', 'Last read', 'Flags', 'Would limit'].map((h) => (
                  <th key={h} style={{ padding: '6px 8px', fontWeight: 500 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const u = userById.get(r._id);
                const flags = flagsFor(r);
                return (
                  <tr key={r._id} style={{ borderBottom: '1px solid #21262d', background: flags.length ? 'rgba(248,81,73,0.08)' : undefined }}>
                    <td style={{ padding: '6px 8px', color: '#8b949e' }}>{i + 1}</td>
                    <td style={{ padding: '6px 8px' }}>
                      <div style={{ color: '#f0f6fc' }}>{(u?.name as string) || (u?.email as string) || r._id}</div>
                      {u?.name && u?.email ? <div style={{ color: '#8b949e', fontSize: 12 }}>{u.email as string}</div> : null}
                    </td>
                    <td style={{ padding: '6px 8px' }}>{r.pages.toLocaleString('en-US')}</td>
                    <td style={{ padding: '6px 8px' }}>{r.books.toLocaleString('en-US')}</td>
                    <td style={{ padding: '6px 8px' }}>{r.days}</td>
                    <td style={{ padding: '6px 8px' }}>{r.minutes ? (r.pages / r.minutes).toFixed(1) : '–'}</td>
                    <td style={{ padding: '6px 8px', color: '#8b949e' }}>{new Date(r.last_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</td>
                    <td style={{ padding: '6px 8px', color: '#f85149' }}>{flags.join(' · ')}</td>
                    <td style={{ padding: '6px 8px', color: '#d29922' }}>{(shadowBy.get(r._id) ?? []).join(' · ')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
