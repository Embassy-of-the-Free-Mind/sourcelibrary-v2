import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { withAuth } from '@/lib/auth-helpers';
import { GIVING_SEASON } from '@/lib/giving-banner-gate';
import { GIVING_FUNNEL_EVENTS, summarizeGivingFunnel, type GivingEvent } from '@/lib/giving-funnel';

/**
 * GET: the year-end banner's numbers for /admin/pledges. Superadmin only, for the same
 * reason as the pledges list (see ../route.ts). Answers counts only: the addresses the
 * counting uses never leave the server.
 *
 * The query is bounded two ways: by `analytics_events_event_ts_idx` (event + timestamp;
 * 560 documents examined for 560 returned on 2026-11-21) and by MAX_EVENTS. At the cap the
 * answer says so and covers the most recent events only.
 */

const MAX_EVENTS = 100_000;

export const GET = withAuth(async () => {
  // The season is the reader's own calendar day, so it opens up to 14 hours before UTC midnight.
  const since = new Date(Date.parse(`${GIVING_SEASON.start}T00:00:00Z`) - 14 * 3_600_000);
  const db = await getDb();
  const rows = await db
    .collection('analytics_events')
    .find(
      { event: { $in: GIVING_FUNNEL_EVENTS }, timestamp: { $gte: since } },
      { projection: { _id: 0, event: 1, source: 1, reason: 1, variant: 1, url: 1, ip: 1, traffic_class: 1, timestamp: 1 } },
    )
    .sort({ timestamp: -1 })
    .limit(MAX_EVENTS)
    .toArray();

  return NextResponse.json({
    // The season's first day, for the page to print; the query itself starts 14 hours earlier.
    since: GIVING_SEASON.start,
    asOf: new Date().toISOString(),
    truncated: rows.length === MAX_EVENTS,
    funnel: summarizeGivingFunnel(rows as unknown as GivingEvent[]),
  });
}, { minRole: 'superadmin' });
