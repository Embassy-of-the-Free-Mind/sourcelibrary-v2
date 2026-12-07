/**
 * Per-account reading activity (v3#1467): who among signed-in readers reads the
 * most, and which accounts read like a machine.
 *
 * Signed-in sessions skip the metered reader, so a scraper with an account
 * looks like a keen reader. Analytics rows carry an anonymized IP and a visit
 * key but no account (analytics-ingest.ts), so without this the question
 * "which account fetched 40,000 pages yesterday?" has no answer.
 *
 * Shape: ONE row per account per UTC day in `reader_activity`, updated with a
 * single upsert per page-content request. Kept indefinitely (Derek,
 * 2026-12-01); internal only, read by /admin/readers.
 *
 *   pages          pages served (a request for 5 pages counts 5)
 *   requests       page-content requests
 *   books          distinct book ids read that day
 *   minutes        distinct minute-of-day values (0–1439) with any request;
 *                  pages ÷ minutes is the reading pace, and a person rarely
 *                  holds more than a few pages a minute for long
 *   hours.HH       requests per UTC hour; 20+ active hours is not a person
 *   pm.<minute>    pages in that minute of the day (for the pace limit)
 *   first_at / last_at
 *
 * SHADOW LIMITS (v3#1467, Derek 2026-12-01): after each update the day's
 * totals are checked against a pace limit (pages in one minute) and a daily
 * cap. Nothing is blocked: an account over either writes one row per account,
 * day and kind to `reader_limit_shadow` (hits, peak, first/last time), which
 * /admin/readers shows, so the real numbers can be chosen from a week of data
 * before any reader is ever slowed. Thresholds: READER_PACE_PER_MIN (30) and
 * READER_DAILY_CAP (500).
 *
 * Counts are FETCHES, not proven reading: the reader prefetches ahead, so a
 * person's pages run somewhat above what they looked at. The comparison that
 * matters is between accounts, which all use the same reader.
 *
 * PRIOR ART: src/lib/wall-shadow.ts — logs what the metered wall would do per
 * request, keyed by anonymized IP and visit, never by account; src/lib/analytics-ingest.ts
 * — per-event rows without a user id; src/app/admin/bots — crawler user agents,
 * not accounts. None records a signed-in account's volume.
 */
import type { Db } from 'mongodb';
import { after } from 'next/server';
import { auth } from '@/lib/auth';

export const READER_ACTIVITY_COLLECTION = 'reader_activity';
export const READER_LIMIT_SHADOW_COLLECTION = 'reader_limit_shadow';

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
/** Read per call so a changed env takes effect without a code change. */
export function readerLimits() {
  return {
    pacePerMinute: envInt('READER_PACE_PER_MIN', 30),
    dailyCap: envInt('READER_DAILY_CAP', 500),
  };
}

export type LimitKind = 'pace' | 'daily';

/** Which limits a day's running totals are over. Pure, for tests. */
export function limitsExceeded(
  totals: { pages: number; minutePages: number },
  limits = readerLimits(),
): Array<{ kind: LimitKind; value: number }> {
  const out: Array<{ kind: LimitKind; value: number }> = [];
  if (totals.minutePages > limits.pacePerMinute) out.push({ kind: 'pace', value: totals.minutePages });
  if (totals.pages > limits.dailyCap) out.push({ kind: 'daily', value: totals.pages });
  return out;
}

/** The NextAuth session cookie (auth.ts cookies.sessionToken), with and
 *  without the __Secure- prefix used off https in dev. */
function hasSessionCookie(request: Request): boolean {
  const cookie = request.headers.get('cookie') || '';
  return cookie.includes('authjs.session-token');
}

/**
 * Record that the signed-in caller (if any) was served these pages.
 * Runs in next/server `after()`: never throws, never delays the response,
 * and skips the session lookup entirely for a request with no session cookie.
 */
export function recordReaderPages(
  db: Db,
  request: Request,
  pages: Array<{ book_id?: string | null }>,
): void {
  if (pages.length === 0 || !hasSessionCookie(request)) return;
  // Copy the book ids now: the caller may replace these objects before after() runs.
  const bookIds = [...new Set(pages.map((p) => p.book_id).filter((b): b is string => !!b))];
  const count = pages.length;
  const work = async () => {
    const session = await auth().catch(() => null);
    const userId = session?.user?.id;
    if (!userId) return;
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const hour = String(now.getUTCHours()).padStart(2, '0');
    const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
    const row = await db.collection(READER_ACTIVITY_COLLECTION).findOneAndUpdate(
      { user_id: userId, day },
      {
        $inc: { pages: count, requests: 1, [`hours.${hour}`]: 1, [`pm.${minute}`]: count },
        $addToSet: {
          books: { $each: bookIds },
          minutes: minute,
        },
        $setOnInsert: { first_at: now },
        $max: { last_at: now },
      },
      { upsert: true, returnDocument: 'after', projection: { _id: 0, pages: 1, [`pm.${minute}`]: 1 } },
    );
    if (!row) return;
    const over = limitsExceeded({
      pages: Number(row.pages) || 0,
      minutePages: Number((row.pm as Record<string, number> | undefined)?.[String(minute)]) || 0,
    });
    for (const { kind, value } of over) {
      await db.collection(READER_LIMIT_SHADOW_COLLECTION).updateOne(
        { user_id: userId, day, kind },
        { $inc: { hits: 1 }, $max: { peak: value, last_at: now }, $setOnInsert: { first_at: now } },
        { upsert: true },
      );
    }
  };
  const run = () => work().catch(() => {});
  try {
    after(run);
  } catch {
    void run(); // outside a request scope (tests, scripts)
  }
}
