import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { withAuth } from '@/lib/auth-helpers';
import { botAccessFromBody, recordBotAccess } from '@/lib/bot-access-log';

const COLLECTION = 'analytics_bot_access';
const UNKNOWN_COLLECTION = 'bot_unknown_agents';
const DB_TIMEOUT_MS = 3000;

// A hit is a few short fields; anything larger is not one.
const MAX_BODY_CHARS = 4000;

/**
 * POST /api/analytics/bots — fire-and-forget bot access logging.
 * The proxy on Vercel no longer calls this; it writes in process (src/lib/bot-access-log.ts,
 * #1802). A reader-origin box's proxy still posts here, and it holds no secret it could show,
 * so the route stays open and instead takes only what a real hit looks like
 * (botAccessFromBody): nothing a caller posts can be larger, or another shape, than the
 * proxy's own hits. It always answers success, so a caller learns nothing from it.
 */
export async function POST(request: NextRequest) {
  try {
    const raw = await request.text();
    const hit = raw.length <= MAX_BODY_CHARS ? botAccessFromBody(JSON.parse(raw)) : null;
    if (!hit) return NextResponse.json({ success: true });
    const timeout = new Promise<'timeout'>((resolve) =>
      setTimeout(() => resolve('timeout'), DB_TIMEOUT_MS)
    );
    await Promise.race([recordBotAccess(hit).catch(() => {}), timeout]);
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ success: true });
  }
}

/**
 * GET /api/analytics/bots — admin dashboard for bot access stats
 * Query params: days=N (default 30)
 */
export const GET = withAuth(async (request: NextRequest) => {
  try {
    const days = parseInt(request.nextUrl.searchParams.get('days') || '30', 10);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10);

    const db = await getDb();
    const col = db.collection(COLLECTION);

    const [result] = await col.aggregate([
      { $match: { date: { $gte: since } } },
      {
        $facet: {
          byBot: [
            {
              $group: {
                _id: '$bot',
                hits: { $sum: '$hits' },
                unique_ips: { $addToSet: '$ips' },
                paths: { $addToSet: '$path_prefix' },
                last_seen: { $max: '$date' },
              },
            },
            { $sort: { hits: -1 } },
          ],
          byDay: [
            {
              $group: {
                _id: '$date',
                hits: { $sum: '$hits' },
                bots: { $addToSet: '$bot' },
              },
            },
            { $sort: { _id: -1 } },
            { $limit: 30 },
          ],
          byPath: [
            {
              $group: {
                _id: '$path_prefix',
                hits: { $sum: '$hits' },
                bots: { $addToSet: '$bot' },
              },
            },
            { $sort: { hits: -1 } },
            { $limit: 20 },
          ],
          byAction: [
            { $unwind: '$actions' },
            {
              $group: {
                _id: '$actions',
                hits: { $sum: '$hits' },
              },
            },
            { $sort: { hits: -1 } },
          ],
          total: [
            {
              $group: {
                _id: null,
                hits: { $sum: '$hits' },
                unique_ips: { $addToSet: '$ips' },
              },
            },
          ],
        },
      },
    ]).toArray();

    // Flatten unique_ips (they come as arrays of arrays from $addToSet)
    const byBot = (result?.byBot || []).map((b: Record<string, unknown>) => ({
      bot: b._id,
      hits: b.hits,
      unique_ips: new Set((b.unique_ips as string[][]).flat()).size,
      paths: b.paths,
      last_seen: b.last_seen,
    }));

    const total = result?.total?.[0] || { hits: 0, unique_ips: [[]] };

    // Break down the opaque buckets by actual user-agent.
    const rawUnknown = await db.collection(UNKNOWN_COLLECTION).aggregate([
      { $match: { date: { $gte: since } } },
      {
        $group: {
          _id: '$ua',
          hits: { $sum: '$hits' },
          buckets: { $addToSet: '$bucket' },
          countries: { $addToSet: '$countries' },
          paths: { $addToSet: '$paths' },
          last_seen: { $max: '$date' },
        },
      },
      { $sort: { hits: -1 } },
      { $limit: 40 },
    ]).toArray();
    const unknown_agents = rawUnknown.map((u: Record<string, unknown>) => ({
      ua: u._id,
      hits: u.hits,
      buckets: u.buckets,
      countries: [...new Set((u.countries as string[][] || []).flat())].filter(Boolean),
      paths: [...new Set((u.paths as string[][] || []).flat())].filter(Boolean).slice(0, 8),
      last_seen: u.last_seen,
    }));

    return NextResponse.json({
      period: { since, days },
      total_hits: total.hits || 0,
      total_unique_ips: new Set((total.unique_ips as string[][] || []).flat()).size,
      by_bot: byBot,
      by_day: result?.byDay || [],
      by_path: result?.byPath || [],
      by_action: result?.byAction || [],
      unknown_agents,
    });
  } catch (error) {
    return NextResponse.json(
      { error: 'Failed to fetch bot analytics' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
