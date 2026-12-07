/**
 * /platform/admin/database — how the self-hosted replica set is doing now,
 * and how it has been (v3 #833 item 1; the set itself is v3 #346).
 *
 * Who it is for: whoever is asked "is the database all right?" and has no
 * vendor console to open. Atlas answered that with its metrics tab; this page
 * answers it from `db_metrics`, one row every five minutes written on the main
 * box by infrastructure/mongo-selfhost/ops/collect.mjs (kept 90 days).
 *
 * The page only READS. It measures nothing itself, so opening it costs the
 * database two small indexed queries. If the newest row is old the page says
 * so at the top: a stale page that looks healthy is the failure to avoid.
 * Paging is not this page's job (alarms/check.sh on the members and
 * alarms/watch-members.sh on main do that).
 *
 * Below the database: reader speed by origin (Vercel against the web boxes) and
 * the edge-cache share, from the daily ops_reports rows of
 * scripts/workers/edge-cache-daily.mjs (v3 #1093), one more small indexed read.
 *
 * Then slow queries (v3 #833 item 2): the daily db_slow_queries rows of
 * infrastructure/mongo-selfhost/ops/slow-digest.mjs, read as one indexed find and three aggregations over at
 * most seven rows that return only the top shapes.
 *
 * Activity (v3 #1469): operations by type, latency, query targeting, network and documents changed come from the
 * same bounded db_metrics read (a few more counters projected). The busiest collections come from the `top` counters
 * in db_metrics, one sample per bucket (about 48 per range, grouped in the database so only those rows travel). The
 * slow-operation scatter reads `db_slow_ops` (ops/slow-points.mjs, one row an hour), at most 24 rows by `hour`.
 *
 * Gated by the protected layout (requireSuperAdmin).
 */
import { getDb } from '@/lib/mongodb';
import { RANGES, parseRange, type DbMetricsSample, type RangeKey } from '@/lib/db-metrics';
import DatabaseView from './DatabaseView';
import ReaderSpeed, { type EdgeCacheRow } from './ReaderSpeed';
import SlowQueries from './SlowQueries';
import { loadSlowDigest, type SlowDigest } from '@/lib/db-slow-queries';
import { mergeSlowHours, type SlowOpsHour, type SlowScatter, type TopRow } from '@/lib/db-activity';

/** Buckets for the busiest-collections sparklines; a range is cut into about this many. */
const TOP_BUCKETS = 48;
/** The scatter shows at most a day: past that the dots stop reading as dots. */
const SCATTER_HOURS = 24;

export const dynamic = 'force-dynamic';

/** The two reads, and the clock they were taken at (read here, outside the component, so a render stays pure). */
async function load(range: RangeKey) {
  const now = Date.now();
  const since = new Date(now - RANGES[range] * 3600 * 1000);
  const db = await getDb();
  const col = db.collection<DbMetricsSample>('db_metrics');
  const [latest, samples] = await Promise.all([
    col.find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(1).next(),
    col
      .find({ at: { $gte: since } }, {
        projection: {
          _id: 0, at: 1, 'members.member': 1, 'members.reachable': 1,
          'members.mongo.conn.current': 1, 'members.mongo.lag_s': 1, 'members.mongo.ops': 1, 'members.mongo.state': 1,
          'members.mongo.net': 1, 'members.mongo.lat': 1, 'members.mongo.docs': 1,
          'members.mongo.cache.used_pct': 1, 'members.mongo.cache.read_bytes': 1, 'members.mongo.cache.pages_read': 1, 'members.mongo.cache.pages_req': 1, 'members.mongo.auth': 1, 'members.box.disk_pct': 1, 'members.box.load1': 1,
        },
      })
      .sort({ at: 1 })
      .maxTimeMS(20000)
      .toArray(),
  ]);
  return { latest: latest as DbMetricsSample | null, samples: samples as DbMetricsSample[], now };
}

export interface TopSample { at: Date; members: Array<{ member: string; reachable: boolean; mongo?: { top?: TopRow[] } }> }

/**
 * The `top` counters at about TOP_BUCKETS points across the range: the first sample of each bucket. A counter's
 * growth between two bucket starts is the sum of its growth in between, so nothing is lost by skipping the rest,
 * and only ~48 rows of ~5 KB leave the database. A failed read returns null (the section says so).
 */
async function loadTop(range: RangeKey, now: number): Promise<TopSample[] | null> {
  const hours = RANGES[range];
  const binMin = Math.max(5, Math.round((hours * 60) / TOP_BUCKETS));
  try {
    const db = await getDb();
    return (await db.collection('db_metrics').aggregate([
      { $match: { at: { $gte: new Date(now - hours * 3600e3) } } },
      { $project: { _id: 0, at: 1, 'members.member': 1, 'members.reachable': 1, 'members.mongo.top': 1 } },
      { $sort: { at: 1 } },
      { $group: { _id: { $dateTrunc: { date: '$at', unit: 'minute', binSize: binMin } }, at: { $first: '$at' }, members: { $first: '$members' } } },
      { $sort: { at: 1 } },
      { $project: { _id: 0 } },
    ], { maxTimeMS: 20000 }).toArray()) as TopSample[];
  } catch (e) {
    console.error('[admin/database] top rows unreadable:', (e as Error).message);
    return null;
  }
}

/** The slow-operation scatter: the newest hours of `db_slow_ops`, at most a day. Null when the read failed. */
async function loadScatter(range: RangeKey, now: number): Promise<SlowScatter | null> {
  const hours = Math.min(RANGES[range], SCATTER_HOURS);
  const from = new Date(now - hours * 3600e3).toISOString().slice(0, 13);
  try {
    const db = await getDb();
    const rows = (await db.collection('db_slow_ops')
      .find({ hour: { $gte: from } }, { projection: { _id: 0, hour: 1, slow: 1, points: 1, shapes: 1, callers: 1, members: 1 } })
      .sort({ hour: -1 })
      .limit(hours + 1)
      .maxTimeMS(10000)
      .toArray()) as unknown as SlowOpsHour[];
    return mergeSlowHours(rows);
  } catch (e) {
    console.error('[admin/database] slow operations unreadable:', (e as Error).message);
    return null;
  }
}

/** The two activity reads at one clock (read here, outside the component, so a render stays pure). */
async function loadActivity(range: RangeKey) {
  const now = Date.now();
  const [top, scatter] = await Promise.all([loadTop(range, now), loadScatter(range, now)]);
  return { top, scatter };
}

/**
 * The last 14 daily edge-cache rows, newest first, for the reader-speed section (v3 #1093). A failed read
 * returns null so the database half of the page still renders; the section then says it could not read.
 * ops_reports has no index on `type` (1,072 docs, 35 ms scan on 2026-11-26).
 */
async function loadReaderSpeed(): Promise<EdgeCacheRow[] | null> {
  try {
    const db = await getDb();
    return (await db
      .collection('ops_reports')
      .find({ type: 'edge_cache_daily' }, { projection: { _id: 0, day: 1, complete: 1, book: 1, box: 1, 'speed.slow_ms': 1, 'speed.paths': 1, errors: 1 } })
      .sort({ day: -1 })
      .limit(14)
      .maxTimeMS(10000)
      .toArray()) as unknown as EdgeCacheRow[];
  } catch (e) {
    console.error('[admin/database] reader speed rows unreadable:', (e as Error).message);
    return null;
  }
}

/** The slow-query digest; a failed read is reported as such, never as "no slow queries". */
async function loadSlow(): Promise<{ digest: SlowDigest | null; failed: boolean }> {
  try {
    return { digest: await loadSlowDigest(await getDb()), failed: false };
  } catch (e) {
    console.error('[admin/database] slow-query digest unreadable:', (e as Error).message);
    return { digest: null, failed: true };
  }
}

export default async function DatabasePage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const range = parseRange((await searchParams).range);
  const [{ latest, samples, now }, speedRows, slow, { top, scatter }] = await Promise.all([
    load(range), loadReaderSpeed(), loadSlow(), loadActivity(range),
  ]);
  return (
    <>
      <DatabaseView latest={latest} samples={samples} range={range} now={now} top={top} scatter={scatter} />
      <ReaderSpeed rows={speedRows} />
      <SlowQueries digest={slow.digest} failed={slow.failed} now={now} />
    </>
  );
}
