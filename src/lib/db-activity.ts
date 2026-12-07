/**
 * Activity charts for /platform/admin/database (v3 #1469): what kinds of operations the replica set runs, how fast,
 * how efficiently, on which collections, and where the slow ones fall in time. The Atlas console showed this on its
 * Metrics, Real-Time and Query Profiler tabs; this file shapes our own rows into the same pictures.
 *
 * Sources, all written on main:
 *   - `db_metrics` (ops/collect.mjs, every 5 min): per member, counters since mongod started — operations by type,
 *     network bytes, latency per class (`lat`), documents returned / changed and keys / documents read (`docs`),
 *     and lock time per collection from the `top` command (`top`, busiest 40).
 *   - `db_slow_ops` (ops/slow-points.mjs, hourly): single slow operations, the 200 slowest of each hour plus a
 *     random 100, with the shapes and callers they use.
 *
 * Counters become rates between two neighbouring samples, as in db-metrics.ts: a counter that fell means a restart,
 * and that interval has no value. A set total adds the members that have a reading on both sides of the interval.
 * Everything here is pure, so the page stays a thin reader and tests/unit/db-activity.test.ts can pin it.
 *
 * PRIOR ART: src/lib/db-metrics.ts — the per-member line charts (one counter or gauge per member) and the
 * thinning (downsample, breakGaps) reused here; it has no set totals, stacks, ratios or per-collection rows.
 * src/lib/db-slow-queries.ts reads the daily shape digest (no single operations, no times within the day).
 */
import type { DbMemberRow, DbMetricsSample, Point } from '@/lib/db-metrics';

const ms = (at: Date | string) => new Date(at).getTime();
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A member's counter in one sample, or null when it has none (unreachable, absent, or not yet collected). */
type Read = (m: DbMemberRow) => number | null | undefined;

function rowOf(s: DbMetricsSample, member: string): DbMemberRow | undefined {
  const r = s.members?.find((m) => m.member === member);
  return r && r.reachable ? r : undefined;
}

function deltaOf(a: DbMemberRow | undefined, b: DbMemberRow | undefined, read: Read): number | null {
  if (!a || !b) return null;
  const v0 = num(read(a));
  const v1 = num(read(b));
  return v0 == null || v1 == null || v1 < v0 ? null : v1 - v0;
}

const names = (samples: DbMetricsSample[]) => {
  const set = new Set<string>();
  for (const s of samples) for (const m of s.members ?? []) set.add(m.member);
  return [...set];
};

/**
 * The set's total rate per second for a counter: per interval, the sum over members of the counter's growth,
 * divided by the interval. Members without a reading on both sides are left out; no member with one gives null.
 * `only` limits it to one member per interval (the primary, see primaryOf).
 */
export function setRate(samples: DbMetricsSample[], read: Read, only?: (a: DbMetricsSample, b: DbMetricsSample) => string | null): Point[] {
  const all = names(samples);
  const out: Point[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const dt = (ms(b.at) - ms(a.at)) / 1000;
    const who = only ? only(a, b) : null;
    if (only && !who) { out.push([ms(b.at), null]); continue; }
    let sum = 0;
    let any = false;
    for (const member of who ? [who] : all) {
      const d = deltaOf(rowOf(a, member), rowOf(b, member), read);
      if (d != null) { sum += d; any = true; }
    }
    out.push([ms(b.at), any && dt > 0 ? sum / dt : null]);
  }
  return out;
}

/** The member that was primary in BOTH samples, or null (no primary, or it changed between them). */
export function primaryOf(a: DbMetricsSample, b: DbMetricsSample): string | null {
  const p = (s: DbMetricsSample) => s.members?.find((m) => m.reachable && m.mongo?.state === 'PRIMARY')?.member ?? null;
  const pa = p(a);
  return pa && pa === p(b) ? pa : null;
}

/**
 * A ratio of two counters' growth, summed over the set per interval (total latency ÷ operations = average latency;
 * documents read ÷ documents returned = query targeting). Null when the divisor did not grow: no operations is
 * "no reading", not zero.
 */
export function setRatio(samples: DbMetricsSample[], top: Read, bottom: Read, scale = 1, member?: string): Point[] {
  const all = member ? [member] : names(samples);
  const out: Point[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    let t = 0;
    let n = 0;
    for (const member of all) {
      const ra = rowOf(a, member);
      const rb = rowOf(b, member);
      const dt = deltaOf(ra, rb, top);
      const dn = deltaOf(ra, rb, bottom);
      if (dt != null && dn != null) { t += dt; n += dn; }
    }
    out.push([ms(b.at), n > 0 ? (t / n) * scale : null]);
  }
  return out;
}

export const OP_TYPES = ['command', 'getmore', 'query', 'update', 'insert', 'delete'] as const;
export type OpType = (typeof OP_TYPES)[number];
export const OP_LABEL: Record<OpType, string> = {
  command: 'commands', getmore: 'cursor fetches', query: 'queries', update: 'updates', insert: 'inserts', delete: 'deletes',
};

/** Operations per second by type for the set, and the primary's total (all types) for the overlay. */
export function opsByType(samples: DbMetricsSample[]) {
  const types = OP_TYPES.map((k) => ({ key: k, label: OP_LABEL[k], points: setRate(samples, (m) => m.mongo?.ops?.[k]) }));
  const allOps: Read = (m) => {
    const o = m.mongo?.ops;
    if (!o) return null;
    const xs = OP_TYPES.map((k) => o[k]);
    return xs.every((x) => typeof x === 'number') ? (xs as number[]).reduce((p, q) => p + q, 0) : null;
  };
  return { types, primary: setRate(samples, allOps, primaryOf) };
}

/** Average milliseconds per operation, set-wide, for reads, writes and commands (serverStatus.opLatencies). */
export function latency(samples: DbMetricsSample[]) {
  const cls = [['r', 'reads'], ['w', 'writes'], ['c', 'commands']] as const;
  return cls.map(([k, label]) => ({
    key: k, label,
    // `lat` is [total microseconds, operations]; ÷ 1000 for milliseconds.
    points: setRatio(samples, (m) => m.mongo?.lat?.[k]?.[0], (m) => m.mongo?.lat?.[k]?.[1], 1 / 1000),
  }));
}

/** Query targeting: documents and index keys read by queries per document they returned, set-wide. */
export function targeting(samples: DbMetricsSample[]) {
  const returned: Read = (m) => m.mongo?.docs?.returned;
  return [
    { key: 'objs', label: 'documents read', points: setRatio(samples, (m) => m.mongo?.docs?.objs, returned) },
    { key: 'keys', label: 'index keys read', points: setRatio(samples, (m) => m.mongo?.docs?.keys, returned) },
  ];
}

/** Documents inserted, updated and deleted per second on the primary (secondaries only copy them). */
export function docsChanged(samples: DbMetricsSample[]) {
  return (['inserted', 'updated', 'deleted'] as const).map((k) => ({
    key: k, label: k, points: setRate(samples, (m) => m.mongo?.docs?.[k], primaryOf),
  }));
}

/**
 * The storage engine's cache, per member: the share of page requests it answered without going to disk (hit ratio,
 * 1 − pages read into the cache ÷ pages requested from it, per interval) and the megabytes per second it read from
 * disk. A hit ratio near 100% can still mean heavy disk reads when scans request billions of pages.
 */
export function cacheActivity(samples: DbMetricsSample[]) {
  return names(samples).map((member) => ({
    member,
    hit: setRatio(samples, (m) => m.mongo?.cache?.pages_read, (m) => m.mongo?.cache?.pages_req, 1, member)
      .map(([t, v]) => [t, v == null ? null : Math.max(0, 100 * (1 - v))] as Point),
    readMBs: setRate(samples, (m) => m.mongo?.cache?.read_bytes, () => member)
      .map(([t, v]) => [t, v == null ? null : v / 1e6] as Point),
  }));
}

/** Network bytes per second into and out of the set, in megabytes. */
export function network(samples: DbMetricsSample[]) {
  return (['out', 'in'] as const).map((k) => ({
    key: k, label: k === 'out' ? 'sent' : 'received',
    points: setRate(samples, (m) => m.mongo?.net?.[k]).map(([t, v]) => [t, v == null ? null : v / 1e6] as Point),
  }));
}

/** One collection's activity over the range, from `top` (lock time and operation count, read and write). */
export interface CollectionActivity {
  coll: string;
  /** Milliseconds spent in operations on it, all members, over the range. */
  time_ms: number;
  ops: number;
  /** Share of all the time in the range's collections, 0–1. */
  share: number;
  write_share: number;
  /** Milliseconds per second of clock, per interval: 1,000 means one operation running on it at all times. */
  spark: Point[];
}

/** `top` rows are [collection, read ms, read count, write ms, write count]; counters since mongod started. */
export type TopRow = [string, number, number, number, number];

/**
 * The busiest collections over the samples given (oldest first; the page passes one sample per bucket, since a
 * counter's growth over a bucket is the same whichever samples lie inside it). Per interval and member, a
 * collection's growth counts only when it appears on both sides with no counter falling.
 */
export function hottestCollections(samples: Array<{ at: Date | string; members: Array<{ member: string; reachable: boolean; mongo?: { top?: TopRow[] } }> }>, limit = 8): CollectionActivity[] {
  const byColl = new Map<string, { time: number; ops: number; write: number; spark: Map<number, number> }>();
  const ends: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const t1 = ms(b.at);
    const dt = (t1 - ms(a.at)) / 1000;
    if (dt <= 0) continue;
    ends.push(t1);
    for (const mb of b.members ?? []) {
      const ma = a.members?.find((m) => m.member === mb.member);
      if (!mb.reachable || !ma?.reachable || !mb.mongo?.top || !ma.mongo?.top) continue;
      const before = new Map(ma.mongo.top.map((r) => [r[0], r]));
      for (const r of mb.mongo.top) {
        const p = before.get(r[0]);
        if (!p) continue;
        const d = [1, 2, 3, 4].map((k) => (r[k] as number) - (p[k] as number));
        if (d.some((x) => !(x >= 0))) continue;
        const e = byColl.get(r[0]) ?? { time: 0, ops: 0, write: 0, spark: new Map() };
        e.time += d[0] + d[2];
        e.ops += d[1] + d[3];
        e.write += d[2];
        e.spark.set(t1, (e.spark.get(t1) ?? 0) + (d[0] + d[2]) / dt);
        byColl.set(r[0], e);
      }
    }
  }
  const all = [...byColl.values()].reduce((s, e) => s + e.time, 0);
  return [...byColl.entries()]
    .filter(([, e]) => e.time > 0)
    .sort((x, y) => y[1].time - x[1].time)
    .slice(0, limit)
    .map(([coll, e]) => ({
      coll, time_ms: e.time, ops: e.ops, share: all ? e.time / all : 0, write_share: e.time ? e.write / e.time : 0,
      spark: ends.map((t) => [t, e.spark.get(t) ?? 0] as Point),
    }));
}

/** One hour row of `db_slow_ops`, as ops/slow-points.mjs stores it. */
export interface SlowOpsHour {
  hour: string;
  slow: number;
  /** [epoch ms, duration ms, member index, shape index, caller index, collection scan 0/1, sampled 0/1] */
  points: Array<[number, number, number, number, number, number, number]>;
  shapes: Array<{ id: string; ns: string; op: string; shape: string; plan: string | null }>;
  callers: string[];
  members: Array<{ member: string; reachable: boolean; slow: number | null }>;
}

/** The scatter's data: points referring to one dictionary of shapes, callers and members across the hours. */
export interface SlowScatter {
  /** [epoch ms, duration ms, member, shape, caller, collection scan 0/1, sampled 0/1] — indexes into the lists below. */
  points: Array<[number, number, number, number, number, number, number]>;
  shapes: Array<{ ns: string; op: string; shape: string; plan: string | null }>;
  callers: string[];
  members: string[];
  /** Collections ranked by dots, the busiest first; the page colours the first few and greys the rest. */
  collections: string[];
  /** Slow operations in the hours read (every one over 100 ms, not only the dots). */
  slow: number;
  hours: number;
  from: number;
  to: number;
}

/** Merge hourly rows into one scatter, re-indexing each hour's dictionaries. Hours oldest first or not; any order. */
export function mergeSlowHours(rows: SlowOpsHour[]): SlowScatter {
  const shapeIdx = new Map<string, number>();
  const callerIdx = new Map<string, number>();
  const memberIdx = new Map<string, number>();
  const out: SlowScatter = { points: [], shapes: [], callers: [], members: [], collections: [], slow: 0, hours: rows.length, from: Infinity, to: -Infinity };
  const idx = <T>(map: Map<string, number>, list: T[], key: string, value: T) => {
    let i = map.get(key);
    if (i == null) { i = list.length; map.set(key, i); list.push(value); }
    return i;
  };
  for (const r of rows) {
    out.slow += r.slow ?? 0;
    const t = Date.parse(`${r.hour}:00:00Z`);
    if (Number.isFinite(t)) { out.from = Math.min(out.from, t); out.to = Math.max(out.to, t + 3600e3); }
    const sMap = (r.shapes ?? []).map((s) => idx(shapeIdx, out.shapes, s.id, { ns: s.ns, op: s.op, shape: s.shape, plan: s.plan }));
    const cMap = (r.callers ?? []).map((c) => idx(callerIdx, out.callers, c, c));
    const mMap = (r.members ?? []).map((m) => idx(memberIdx, out.members, m.member, m.member));
    for (const p of r.points ?? []) {
      const [pt, d, m, s, c, x, smp] = p;
      if (sMap[s] == null || cMap[c] == null || mMap[m] == null) continue;
      out.points.push([pt, d, mMap[m], sMap[s], cMap[c], x ? 1 : 0, smp ? 1 : 0]);
    }
  }
  out.points.sort((a, b) => a[0] - b[0]);
  const byColl = new Map<string, number>();
  for (const p of out.points) { const ns = out.shapes[p[3]].ns; byColl.set(ns, (byColl.get(ns) ?? 0) + 1); }
  out.collections = [...byColl.entries()].sort((a, b) => b[1] - a[1]).map(([ns]) => ns);
  if (!Number.isFinite(out.from)) { out.from = 0; out.to = 0; }
  return out;
}
