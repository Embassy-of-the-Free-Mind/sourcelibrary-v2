import { getDb } from './mongodb';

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
 */

const CAP_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DAILY_FREE_BOOK_CAP = 20;

export interface DownloadCapResult {
  allowed: boolean;
  remaining: number;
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
  const db = await getDb();
  const events = db.collection('download_events');
  const since = new Date(Date.now() - CAP_WINDOW_MS);
  // Rows written by recordUncappedDownload carry `capped: false` and never
  // count toward the cap; rows from before #732 have no `capped` field.
  const window = { user_id: userId, ts: { $gte: since }, capped: { $ne: false } };

  // Fast refusal for the common case (already at the cap, new book): no write.
  // Not the guard itself; the ranking below is.
  const distinctBooks = await events.distinct('book_id', window);
  if (!distinctBooks.includes(bookId) && distinctBooks.length >= cap) {
    return { allowed: false, remaining: 0 };
  }

  const { insertedId } = await events.insertOne({
    user_id: userId, book_id: bookId, ts: new Date(), ...(format ? { format } : {}),
  });

  const ranked = await events.aggregate<{ _id: string }>([
    { $match: window },
    { $group: { _id: '$book_id', first: { $min: '$_id' } } },
    { $sort: { first: 1 } },
  ]).toArray();
  const rank = ranked.findIndex((r) => r._id === bookId);

  if (rank < 0 || rank >= cap) {
    await events.deleteOne({ _id: insertedId });
    return { allowed: false, remaining: 0 };
  }
  return { allowed: true, remaining: Math.max(0, cap - Math.min(ranked.length, cap)) };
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
