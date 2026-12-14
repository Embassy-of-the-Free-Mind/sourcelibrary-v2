import { getDb } from './mongodb';
import { toUserId } from './user-id';

/**
 * Daily free-tier download cap (#3290).
 *
 * The paid tier protects bulk export (the AI-licensing rate card's asset).
 * The free tier — text formats, free with sign-in — needed a cap of its own
 * so it can't be scripted into a corpus-exfiltration path: max 20 DISTINCT
 * books per rolling 24h per account, counted only across free-tier
 * downloads. Downloading the same book twice (or in several free formats)
 * counts once. Members, per-book purchasers, and editor/admin sessions are
 * exempt — the caller (the download routes) checks those and only calls
 * this helper for accounts that aren't.
 *
 * Anonymous partner-embed downloads (#7702) use the same helper with a
 * hashed-IP key (`anon-ip:…`, partner-embed-download-server.ts) and their own
 * smaller cap, ANON_EMBED_DAILY_BOOK_CAP.
 *
 * Storage: `download_events` collection in the `bookstore` db, one doc per
 * (user_id, book_id) download event with a `ts` Date and, since #732, the
 * `format`. Downloads the cap does not apply to are logged too, with
 * `capped: false` (recordUncappedDownload). No TTL index — repo
 * policy (#2976) forbids automated retention; prune manually if the
 * collection ever needs pruning. At scale a compound index on
 * `{ user_id: 1, ts: -1 }` would speed the rolling-window query below; not
 * created here — this repo does index/schema changes as explicit ops, not
 * inline in application code.
 *
 * Two more fences for accounts (#2041, Derek 2026-12-09), after one free account
 * took 1,875 books and then settled at exactly 20 a day:
 *   - a WEEKLY cap, 60 distinct books per rolling 7 days. The daily cap has no
 *     memory: 20 a day, every day, is 7,300 books a year. Rollback or change:
 *     DOWNLOAD_WEEKLY_BOOK_CAP (a number, or the word `off`; anything else means
 *     the default), which like every env value needs a new deployment to take effect.
 *   - a HOLD on one account: `users.download_hold` ({ at, reason, by }), set and
 *     lifted by scripts/maintenance/account-download-hold.mjs. A held account
 *     downloads nothing through this helper and is told to write to us.
 * Neither applies to the anonymous embed keys (`anon-ip:…`), which keep their own
 * daily cap. Members, purchasers and staff never reach this helper, so a hold on
 * an account that later becomes a member does not hold: lift it or hold again by hand.
 * A hold stops DOWNLOADS only: the account can still read on the site and use the
 * signed-in text routes under their own page budgets.
 *
 * Known and accepted: a book already taken in the window can be fetched again
 * ("counts once") only while it ranks inside the cap. An account that holds MORE
 * books than a cap (it was over on the day the cap arrived, or the cap was lowered)
 * is refused a re-download of the books ranked past it. Letting "already there"
 * pass instead would reopen the race: two parallel requests for the same new book
 * would vouch for each other.
 */

const CAP_WINDOW_MS = 24 * 60 * 60 * 1000;
const WEEK_WINDOW_MS = 7 * CAP_WINDOW_MS;
export const DAILY_FREE_BOOK_CAP = 20;
export const WEEKLY_FREE_BOOK_CAP = 60;
const BULK_URL = 'https://sourcelibrary.org/licensing';

export type DownloadRefusal = 'daily' | 'weekly' | 'hold';

export interface DownloadCapResult {
  allowed: boolean;
  remaining: number;
  /** Why it was refused, and the sentence the routes return to the reader. */
  reason?: DownloadRefusal;
  message?: string;
}

/** The weekly cap in force, or null when switched off (only the word `off` does that; a changed env needs a new deployment). */
export function weeklyBookCap(): number | null {
  const raw = (process.env.DOWNLOAD_WEEKLY_BOOK_CAP || '').trim().toLowerCase();
  if (raw === 'off') return null;
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? Math.floor(n) : WEEKLY_FREE_BOOK_CAP;
}

/** The sentence a refused reader sees. One place, so the three download doors say the same thing. */
export function downloadRefusalMessage(reason: DownloadRefusal, cap: number = DAILY_FREE_BOOK_CAP): string {
  if (reason === 'hold') return `Downloads are paused for this account. To ask about bulk or research access, write to us: ${BULK_URL}`;
  if (reason === 'weekly') return `Weekly download limit reached (${weeklyBookCap() ?? WEEKLY_FREE_BOOK_CAP} books in 7 days). For bulk or research access, write to us: ${BULK_URL}`;
  return `Daily download limit reached (${cap} books/24h). For bulk or programmatic access, see ${BULK_URL}`;
}

function refuse(reason: DownloadRefusal, cap: number): DownloadCapResult {
  return { allowed: false, remaining: 0, reason, message: downloadRefusalMessage(reason, cap) };
}

/** Anonymous embed downloads are keyed by a hashed address, not an account (partner-embed-download-server.ts). */
function isAccountKey(key: string): boolean {
  return !key.startsWith('anon-ip:');
}

/**
 * Is this account's downloading on hold? A failed lookup answers no: a database
 * hiccup must not stop every signed-in reader's download.
 */
export async function isDownloadHeld(userId: string): Promise<boolean> {
  if (!isAccountKey(userId)) return false;
  try {
    const db = await getDb();
    const user = await db.collection('users').findOne(
      { _id: toUserId(userId) as never },
      { projection: { _id: 0, 'download_hold.at': 1 } },
    );
    return !!user?.download_hold?.at;
  } catch (err) {
    console.error('download hold lookup failed:', err);
    return false;
  }
}

/**
 * Checks the caller's rolling-24h distinct-book count against the daily free
 * cap. If under the cap (or the book is already counted in the window), the
 * download is allowed and this download event is recorded. If at the cap AND
 * this is a new book, the download is rejected and nothing is kept.
 *
 * Insert, then rank (red team round 1, v3 #1470). This used to count and then
 * insert, two steps with nothing between them, so a burst of parallel requests
 * for new books all read a count under the cap and all passed. Now every
 * request that might pass writes its row first, then asks which books are the
 * account's first `cap` distinct books in the window, ordered by each book's
 * earliest row `_id`. Concurrent requests all see the same order, so exactly
 * `cap` books pass however many arrive at once; a request whose book falls
 * outside that set deletes its own row and refuses. No index or schema change.
 */
export async function checkAndRecordDownload(
  userId: string,
  bookId: string,
  cap: number = DAILY_FREE_BOOK_CAP,
  format?: string,
): Promise<DownloadCapResult> {
  if (await isDownloadHeld(userId)) return refuse('hold', cap);

  const db = await getDb();
  const events = db.collection('download_events');
  const now = Date.now();
  // Rows written by recordUncappedDownload carry `capped: false` and never
  // count toward the cap; rows from before #732 have no `capped` field.
  const windowSince = (ms: number) => ({ user_id: userId, ts: { $gte: new Date(now - ms) }, capped: { $ne: false } });
  const day = windowSince(CAP_WINDOW_MS);
  const weekCap = isAccountKey(userId) ? weeklyBookCap() : null;
  const week = weekCap === null ? null : windowSince(WEEK_WINDOW_MS);

  // Fast refusal for the common case (already at a cap, new book): no write.
  // Not the guard itself; the ranking below is.
  const dayBooks = await events.distinct('book_id', day);
  if (!dayBooks.includes(bookId) && dayBooks.length >= cap) return refuse('daily', cap);
  if (week && weekCap !== null) {
    const weekBooks = await events.distinct('book_id', week);
    if (!weekBooks.includes(bookId) && weekBooks.length >= weekCap) return refuse('weekly', cap);
  }

  const { insertedId } = await events.insertOne({
    user_id: userId, book_id: bookId, ts: new Date(now), ...(format ? { format } : {}),
  });

  // Where this book falls among the account's distinct books in a window, in
  // first-seen order, and how many there are. The same pass serves both caps.
  const rankIn = async (window: Record<string, unknown>) => {
    const ranked = await events.aggregate<{ _id: string }>([
      { $match: window },
      { $group: { _id: '$book_id', first: { $min: '$_id' } } },
      { $sort: { first: 1 } },
    ]).toArray();
    return { rank: ranked.findIndex((r) => r._id === bookId), count: ranked.length };
  };

  const daily = await rankIn(day);
  if (daily.rank < 0 || daily.rank >= cap) {
    await events.deleteOne({ _id: insertedId });
    return refuse('daily', cap);
  }
  let remaining = Math.max(0, cap - Math.min(daily.count, cap));
  if (week && weekCap !== null) {
    const weekly = await rankIn(week);
    if (weekly.rank < 0 || weekly.rank >= weekCap) {
      await events.deleteOne({ _id: insertedId });
      return refuse('weekly', cap);
    }
    remaining = Math.min(remaining, Math.max(0, weekCap - Math.min(weekly.count, weekCap)));
  }
  return { allowed: true, remaining };
}

/**
 * Logs a download that the cap does not apply to (members, purchasers,
 * editors, paid formats), so `download_events` counts EVERY download and its
 * format (#732: which formats do readers choose?). Marked `capped: false`, so
 * checkAndRecordDownload never counts it. Best-effort: a failed log never
 * fails the download.
 */
export async function recordUncappedDownload(userId: string, bookId: string, format: string): Promise<void> {
  try {
    const db = await getDb();
    await db.collection('download_events').insertOne({
      user_id: userId, book_id: bookId, ts: new Date(), format, capped: false,
    });
  } catch (err) {
    console.error('download_events log failed:', err);
  }
}
