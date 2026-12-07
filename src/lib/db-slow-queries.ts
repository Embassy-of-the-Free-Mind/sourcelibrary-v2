/**
 * Reads `db_slow_queries` for /platform/admin/database (v3 #833 item 2).
 *
 * One row per UTC day, written once a day on main by infrastructure/mongo-selfhost/ops/slow-digest.mjs from each
 * member's slow-operation log (mongod logs every operation over 100 ms). A row holds the day's query SHAPES (field
 * names and operators, never values), each with its total time, its plans and its callers, plus the indexes that
 * no member has used since its restart. Kept 90 days by a TTL index on `at`; `day` is unique.
 *
 * The page asks for little: the newest row's header and unused indexes, and two aggregations over at most seven
 * rows (selected by the `day` index) that return only the top shapes. A row can hold several hundred shapes, so
 * whole rows are never sent to the page.
 *
 * PRIOR ART: src/lib/db-metrics.ts reads db_metrics (the 5-minute numbers) for the same page; different
 * collection, cadence and shape.
 */
import type { Db } from 'mongodb';

export const SLOW_COLLECTION = 'db_slow_queries';

export interface SlowCaller { caller: string; n: number }
export interface SlowShape {
  id: string;
  ns: string;
  op: string;
  shape: string;
  count: number;
  total_ms: number;
  p50_ms?: number | null;
  max_ms: number;
  collscan: number;
  examined_per_returned?: number | null;
  plans?: { plan: string; n: number }[];
  callers: SlowCaller[];
  expected?: boolean;
  days?: number;
  since_restart?: { exec: number; ms: number } | null;
}
export interface SlowMember {
  member: string;
  reachable: boolean;
  files?: string[];
  slow_lines?: number | null;
  joined?: number | null;
  restarted_at?: string | null;
  error?: string | null;
}
export interface UnusedIndex { coll: string; name: string; mb?: number; ttl?: boolean; unique?: boolean; hidden?: boolean; note?: string | null }
export interface SlowDigest {
  day: string;
  at: string;
  members: SlowMember[];
  totals: { slow: number; joined: number; total_ms: number; shapes: number; collscan_shapes: number };
  unused_indexes: UnusedIndex[];
  index_since?: Record<string, string>;
  privacy_faults?: number;
  /** The newest day's top shapes by total time. */
  top_day: SlowShape[];
  /** The same over the newest seven rows, a shape's numbers added across days. */
  top_week: SlowShape[];
  /** Every shape with a collection scan in the seven rows. */
  collscans: SlowShape[];
  week_days: string[];
}

const TOP = 25;

/** Shapes over the given days, added up per shape id, then sorted by total time. */
function weekPipeline(days: string[], match: Record<string, unknown>, limit: number) {
  return [
    { $match: { day: { $in: days } } },
    { $project: { _id: 0, day: 1, shapes: 1 } },
    { $unwind: '$shapes' },
    { $replaceWith: { $mergeObjects: ['$shapes', { day: '$day' }] } },
    ...(Object.keys(match).length ? [{ $match: match }] : []),
    { $sort: { day: -1 } },
    {
      $group: {
        _id: '$id', ns: { $first: '$ns' }, op: { $first: '$op' }, shape: { $first: '$shape' },
        count: { $sum: '$count' }, total_ms: { $sum: '$total_ms' }, max_ms: { $max: '$max_ms' }, collscan: { $sum: '$collscan' },
        p50_ms: { $first: '$p50_ms' }, examined_per_returned: { $first: '$examined_per_returned' },
        plans: { $first: '$plans' }, callers: { $push: '$callers' }, expected: { $first: '$expected' }, days: { $sum: 1 },
      },
    },
    { $sort: { total_ms: -1 } },
    { $limit: limit },
    { $set: { id: '$_id' } },
    { $project: { _id: 0 } },
  ];
}

/** Callers come back as one list per day; add them up per caller, largest first. */
function sumCallers<T extends { callers?: unknown }>(rows: T[]): SlowShape[] {
  return rows.map((r) => {
    const by = new Map<string, number>();
    for (const day of (r.callers as SlowCaller[][] | undefined) ?? []) for (const c of day ?? []) by.set(c.caller, (by.get(c.caller) ?? 0) + c.n);
    return { ...r, callers: [...by].map(([caller, n]) => ({ caller, n })).sort((a, b) => b.n - a.n) } as unknown as SlowShape;
  });
}

/** The digest for the page, or null when there is no row yet. Throws when the read fails (the caller says so). */
export async function loadSlowDigest(db: Db): Promise<SlowDigest | null> {
  const col = db.collection(SLOW_COLLECTION);
  const heads = await col
    .find({}, { projection: { _id: 0, day: 1, at: 1 } })
    .sort({ day: -1 })
    .limit(7)
    .maxTimeMS(10000)
    .toArray();
  if (!heads.length) return null;
  const newest = heads[0].day as string;
  const days = heads.map((h) => h.day as string);
  const [head, topDay, topWeek, collscans] = await Promise.all([
    col.findOne({ day: newest }, { projection: { _id: 0, shapes: 0 }, maxTimeMS: 10000 }),
    col.aggregate(weekPipeline([newest], {}, TOP), { maxTimeMS: 15000 }).toArray(),
    col.aggregate(weekPipeline(days, {}, TOP), { maxTimeMS: 15000 }).toArray(),
    col.aggregate(weekPipeline(days, { collscan: { $gt: 0 } }, 200), { maxTimeMS: 15000 }).toArray(),
  ]);
  const h = (head ?? {}) as Partial<Omit<SlowDigest, 'at'>> & { at?: Date | string };
  return {
    day: newest,
    at: h.at instanceof Date ? h.at.toISOString() : String(h.at ?? ''),
    members: h.members ?? [],
    totals: h.totals ?? { slow: 0, joined: 0, total_ms: 0, shapes: 0, collscan_shapes: 0 },
    unused_indexes: h.unused_indexes ?? [],
    index_since: h.index_since,
    privacy_faults: h.privacy_faults,
    top_day: sumCallers(topDay),
    top_week: sumCallers(topWeek),
    collscans: sumCallers(collscans),
    week_days: days,
  };
}

/** "84.2 s", "1.4 h", "640 ms". */
export function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return '–';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 120_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 7_200_000) return `${(ms / 60_000).toFixed(1)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

/** Callers as one short line: "pipeline 312, web 4". */
export function callersText(c: SlowCaller[] | undefined): string {
  if (!c?.length) return 'unknown';
  return c.map((x) => `${x.caller} ${x.n.toLocaleString('en-US')}`).join(', ');
}
