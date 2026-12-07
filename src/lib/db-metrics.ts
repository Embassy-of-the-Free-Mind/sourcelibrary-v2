/**
 * Shapes `db_metrics` rows for /platform/admin/database (v3 #833 item 1).
 *
 * One row is one sample of the self-hosted replica set, written every five
 * minutes by infrastructure/mongo-selfhost/ops/collect.mjs on the main box
 * (kept 90 days by a TTL index on `at`). A row lists every member; a member
 * that did not answer is `{ reachable: false }` and carries no `box` or
 * `mongo` part. Everything here is pure, so the page stays a thin reader.
 *
 * Gauges (connections, lag, cache, disk, load) are plotted as sampled.
 * Counters (operations, sign-ins) only ever grow until mongod restarts, so
 * they are plotted as a RATE between two neighbouring samples; a counter that
 * went down means a restart and that interval has no value (a gap, never a
 * negative or a spike).
 *
 * PRIOR ART: src/lib/pipeline-line.ts — reads stage_coverage_snapshots (one
 * nightly doc of pipeline stages); a different collection, shape and cadence.
 */

export interface DbMemberBox {
  uptime_s?: number;
  disk_pct?: number;
  disk_avail_gb?: number;
  load1?: number;
  mem_avail_mb?: number;
  reboot_required?: boolean;
  failed_units?: number;
  alarm_run_age_s?: number | null;
  alarms_firing?: string[];
  units?: Record<string, string>;
  mongot_serving?: boolean;
  listener?: { conns?: number; addresses?: number; largest?: number; maxconn?: number; cert_ok?: number | boolean; cert_days?: number };
  backup?: { last_backup_age_h?: number | null; last_fallback_age_h?: number | null; restore_test_age_h?: number | null };
}

export interface DbMemberMongo {
  error?: string;
  state?: string;
  has_primary?: boolean;
  lag_s?: number | null;
  healthy?: number;
  members?: number;
  version?: string;
  uptime_s?: number;
  conn?: { current?: number; available?: number; active?: number; rejected?: number; created?: number };
  cache?: { max_gib?: number; used_pct?: number; dirty_pct?: number; read_bytes?: number; pages_read?: number; pages_req?: number };
  ops?: { insert?: number; query?: number; update?: number; delete?: number; getmore?: number; command?: number };
  net?: { in?: number; out?: number };
  cum?: { scan_and_order?: number; write_conflicts?: number; cursors_timed_out?: number; user_asserts?: number };
  auth?: { tried?: number; ok?: number };
  /** Latency per class since start, [total microseconds, operations] (v3 #1469; src/lib/db-activity.ts). */
  lat?: { r?: [number, number]; w?: [number, number]; c?: [number, number] };
  /** Documents returned / changed, and index keys and documents read by queries, since start (v3 #1469). */
  docs?: { returned?: number; inserted?: number; updated?: number; deleted?: number; keys?: number; objs?: number };
  /** Busiest 40 bookstore collections from `top`: [name, read ms, read count, write ms, write count] (v3 #1469). */
  top?: Array<[string, number, number, number, number]>;
  top_error?: string;
  oplog_h?: number | null;
  data?: { gb?: number; storage_gb?: number; index_gb?: number; objects?: number; collections?: number };
}

export interface DbMemberRow {
  member: string;
  reachable: boolean;
  ms?: number;
  box?: DbMemberBox;
  mongo?: DbMemberMongo;
}

export interface DbMetricsSample {
  v?: number;
  at: Date | string;
  members: DbMemberRow[];
}

/** One plotted point: [time in ms, value or null for "no reading"]. */
export type Point = [number, number | null];

export interface MetricSeries {
  member: string;
  points: Point[];
}

export interface MetricDef {
  key: string;
  title: string;
  /** Printed after a value in the tooltip and the legend ("%", " s", "/s"). */
  unit: string;
  /** What the reader should know to read the chart, in one line. */
  note: string;
  kind: 'gauge' | 'rate';
  /** Rates are per second unless this says per minute. */
  perMinute?: boolean;
  read: (m: DbMemberRow) => number | null | undefined;
}

const sum = (...xs: Array<number | undefined>): number | null =>
  xs.some((x) => typeof x !== 'number') ? null : (xs as number[]).reduce((a, b) => a + b, 0);

export const METRICS: MetricDef[] = [
  {
    key: 'connections', title: 'Connections', unit: '', kind: 'gauge',
    note: 'Open connections to each member. The primary carries the application.',
    read: (m) => m.mongo?.conn?.current,
  },
  {
    key: 'lag', title: 'Replication lag', unit: ' s', kind: 'gauge',
    note: 'Seconds each member is behind the primary. Zero is normal.',
    read: (m) => m.mongo?.lag_s,
  },
  {
    key: 'reads', title: 'Reads per second', unit: '/s', kind: 'rate',
    note: 'Queries and cursor fetches each member served, averaged between two samples. Writes all go to the primary: see the operations and documents-changed charts above.',
    read: (m) => sum(m.mongo?.ops?.query, m.mongo?.ops?.getmore),
  },
  {
    key: 'cache', title: 'Cache used', unit: '%', kind: 'gauge',
    note: "Share of the storage engine's cache in use. About 80% is where WiredTiger starts evicting: its target, not a goal to reach. 95% stalls writes. How often reads find their page there is the hit-ratio chart above.",
    read: (m) => m.mongo?.cache?.used_pct,
  },
  {
    key: 'disk', title: 'Disk used', unit: '%', kind: 'gauge',
    note: 'Share of the data disk in use. The alarm fires above 75%.',
    read: (m) => m.box?.disk_pct,
  },
  {
    key: 'load', title: 'Load (1 minute)', unit: '', kind: 'gauge',
    note: 'Processes running or waiting for a core, averaged over one minute.',
    read: (m) => m.box?.load1,
  },
  {
    key: 'auth_failed', title: 'Failed sign-ins per minute', unit: '/min', kind: 'rate', perMinute: true,
    note: 'Password sign-ins that were refused. Anything above zero for long is worth a look.',
    read: (m) => {
      const a = m.mongo?.auth;
      return typeof a?.tried === 'number' && typeof a?.ok === 'number' ? a.tried - a.ok : null;
    },
  },
];

const ms = (at: Date | string) => new Date(at).getTime();
const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Member names in a stable order (sl-db-1, sl-db-2, …), from every sample given. */
export function memberNames(samples: DbMetricsSample[]): string[] {
  const names = new Set<string>();
  for (const s of samples) for (const m of s.members ?? []) names.add(m.member);
  return [...names].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/**
 * One series per member for a metric. `samples` must be oldest first.
 * A member missing from a sample, or unreachable in it, gets a null point,
 * so the line breaks where the reading is missing.
 */
export function buildSeries(samples: DbMetricsSample[], metric: MetricDef): MetricSeries[] {
  return memberNames(samples).map((member) => {
    const raw: Point[] = samples.map((s) => {
      const row = s.members?.find((m) => m.member === member);
      return [ms(s.at), row && row.reachable ? num(metric.read(row)) : null];
    });
    if (metric.kind === 'gauge') return { member, points: raw };

    const scale = metric.perMinute ? 60 : 1;
    const points: Point[] = [];
    for (let i = 1; i < raw.length; i++) {
      const [t0, v0] = raw[i - 1];
      const [t1, v1] = raw[i];
      const dt = (t1 - t0) / 1000;
      // A counter that fell is a restarted mongod: that interval has no rate.
      const rate = v0 == null || v1 == null || dt <= 0 || v1 < v0 ? null : ((v1 - v0) / dt) * scale;
      points.push([t1, rate]);
    }
    return { member, points };
  });
}

/**
 * At most `max` points, by averaging equal-sized runs of neighbours. A run with
 * no reading at all stays null, so a real gap survives the thinning.
 */
export function downsample(points: Point[], max: number): Point[] {
  if (max < 1 || points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out: Point[] = [];
  for (let i = 0; i < points.length; i += size) {
    const run = points.slice(i, i + size);
    const vals = run.map((p) => p[1]).filter((v): v is number => v != null);
    out.push([run[run.length - 1][0], vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null]);
  }
  return out;
}

/** Inserts a null point wherever two neighbours are further apart than `gapMs`, so a line breaks there. */
export function breakGaps(points: Point[], gapMs: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && points[i][0] - points[i - 1][0] > gapMs) out.push([points[i - 1][0] + 1, null]);
    out.push(points[i]);
  }
  return out;
}

/** How many samples one plotted point stands for when `count` samples are thinned to at most `max`. */
export const bucketSize = (count: number, max: number) => (max < 1 || count <= max ? 1 : Math.ceil(count / max));

/** Short numbers for tiles, legends and axes: 1,284 · 79.9 · 0.54. */
export function formatValue(v: number | null | undefined): string {
  if (v == null) return '–';
  const a = Math.abs(v);
  if (a >= 100) return Math.round(v).toLocaleString('en-US');
  if (a >= 10) return (Math.round(v * 10) / 10).toLocaleString('en-US');
  return (Math.round(v * 100) / 100).toLocaleString('en-US');
}

export interface SetSummary {
  at: number;
  ageMin: number;
  answered: number;
  total: number;
  primary: string | null;
  maxLagS: number | null;
  alarmsFiring: Array<{ member: string; alarm: string }>;
  failedUnits: number;
  rebootRequired: string[];
  backup: DbMemberBox['backup'] | null;
  listener: DbMemberBox['listener'] | null;
  searchServing: number;
  searchTotal: number;
  data: DbMemberMongo['data'] | null;
  oplogH: number | null;
  version: string | null;
}

/** The headline facts of the newest sample. `now` is passed in so the age is testable. */
/**
 * The age the `backup-old` alarm watches: the OLDER of the two backups (the nightly full dump, which the restore
 * test restores, and Percona's backup with its oplog slices). Null when either has never been recorded, which
 * the alarm also treats as too old. alarms/check.sh is the rule this mirrors.
 */
export function backupAgeH(backup: DbMemberBox['backup'] | null | undefined): number | null {
  const dump = backup?.last_fallback_age_h;
  const pbm = backup?.last_backup_age_h;
  return dump == null || pbm == null ? null : Math.max(dump, pbm);
}

export function summarize(sample: DbMetricsSample, now: number): SetSummary {
  const rows = sample.members ?? [];
  const up = rows.filter((m) => m.reachable);
  const primaryRow = up.find((m) => m.mongo?.state === 'PRIMARY');
  const lags = up.map((m) => num(m.mongo?.lag_s)).filter((v): v is number => v != null);
  const withSearch = up.filter((m) => m.box?.units?.mongot !== undefined);
  const dataRow = primaryRow ?? up.find((m) => m.mongo?.data);
  const oplogs = up.map((m) => num(m.mongo?.oplog_h)).filter((v): v is number => v != null);
  return {
    at: ms(sample.at),
    ageMin: Math.max(0, Math.round((now - ms(sample.at)) / 60000)),
    answered: up.length,
    total: rows.length,
    primary: primaryRow?.member ?? null,
    maxLagS: lags.length ? Math.max(...lags) : null,
    alarmsFiring: up.flatMap((m) => (m.box?.alarms_firing ?? []).map((alarm) => ({ member: m.member, alarm }))),
    failedUnits: up.reduce((n, m) => n + (m.box?.failed_units ?? 0), 0),
    rebootRequired: up.filter((m) => m.box?.reboot_required).map((m) => m.member),
    backup: up.find((m) => m.box?.backup)?.box?.backup ?? null,
    listener: up.find((m) => m.box?.listener)?.box?.listener ?? null,
    searchServing: withSearch.filter((m) => m.box?.mongot_serving).length,
    searchTotal: withSearch.length,
    data: dataRow?.mongo?.data ?? null,
    oplogH: oplogs.length ? Math.min(...oplogs) : null,
    version: dataRow?.mongo?.version ?? null,
  };
}

export const RANGES = { '6h': 6, '24h': 24, '7d': 168, '30d': 720 } as const;
export type RangeKey = keyof typeof RANGES;
export const parseRange = (v: string | undefined): RangeKey => (v && v in RANGES ? (v as RangeKey) : '24h');
