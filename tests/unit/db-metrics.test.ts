/**
 * src/lib/db-metrics.ts — the shaping behind /platform/admin/database (v3 #833).
 *
 * What these pin: a missing reading stays a GAP (never a zero, never a joined
 * line), a counter that fell with a restart gives no rate (never a negative or
 * a spike), and the summary of the newest sample names what is wrong. A health
 * page that draws a number nobody measured is worse than no page.
 */
import { describe, it, expect } from 'vitest';
import {
  METRICS, backupAgeH, breakGaps, bucketSize, buildSeries, downsample, formatValue, memberNames, parseRange, summarize,
  type DbMetricsSample, type Point,
} from '@/lib/db-metrics';

const T0 = Date.UTC(2026, 10, 24, 10, 0, 0);
const MIN = 60_000;
const metric = (key: string) => METRICS.find((m) => m.key === key)!;

function sample(minute: number, members: DbMetricsSample['members']): DbMetricsSample {
  return { v: 1, at: new Date(T0 + minute * MIN), members };
}
const up = (member: string, mongo: object = {}, box: object = {}) => ({ member, reachable: true, ms: 1500, mongo, box });
const down = (member: string) => ({ member, reachable: false, ms: 10000 });

describe('memberNames', () => {
  it('sorts numerically and includes a member seen in only one sample', () => {
    const names = memberNames([sample(0, [up('sl-db-10'), up('sl-db-2')]), sample(5, [up('sl-db-1')])]);
    expect(names).toEqual(['sl-db-1', 'sl-db-2', 'sl-db-10']);
  });
});

describe('buildSeries, gauges', () => {
  it('plots a gauge as sampled and leaves a gap for an unreachable or absent member', () => {
    const series = buildSeries([
      sample(0, [up('sl-db-1', { conn: { current: 16 } }), up('sl-db-2', { conn: { current: 900 } })]),
      sample(5, [down('sl-db-1'), up('sl-db-2', { conn: { current: 950 } })]),
      sample(10, [up('sl-db-2', { conn: { current: 0 } })]),
    ], metric('connections'));
    expect(series.map((s) => s.member)).toEqual(['sl-db-1', 'sl-db-2']);
    expect(series[0].points.map((p) => p[1])).toEqual([16, null, null]);
    // A real zero is a reading, not a gap.
    expect(series[1].points.map((p) => p[1])).toEqual([900, 950, 0]);
  });

  it('gives a gap, not a zero, when mongod answered with an error and no numbers', () => {
    const series = buildSeries([sample(0, [up('sl-db-1', { error: 'mongod did not answer' }, { disk_pct: 52 })])], metric('connections'));
    expect(series[0].points[0][1]).toBeNull();
  });
});

describe('buildSeries, rates', () => {
  const ops = (query: number, getmore: number, cmd: number) => ({ ops: { insert: 0, update: 0, delete: 0, query, getmore, command: cmd } });

  it('turns a counter into a per-second rate between neighbouring samples', () => {
    const series = buildSeries([
      sample(0, [up('sl-db-2', ops(100, 200, 0))]),
      sample(5, [up('sl-db-2', ops(400, 500, 0))]),
    ], metric('reads'));
    // 600 more reads in 300 seconds.
    expect(series[0].points).toEqual([[T0 + 5 * MIN, 2]]);
  });

  it('gives no rate across a restart (the counter fell), then resumes', () => {
    const series = buildSeries([
      sample(0, [up('sl-db-2', ops(9000, 0, 0))]),
      sample(5, [up('sl-db-2', ops(30, 0, 0))]),
      sample(10, [up('sl-db-2', ops(330, 0, 0))]),
    ], metric('reads'));
    expect(series[0].points.map((p) => p[1])).toEqual([null, 1]);
  });

  it('gives no rate when either side of the interval has no reading', () => {
    const series = buildSeries([
      sample(0, [up('sl-db-2', ops(10, 0, 0))]),
      sample(5, [down('sl-db-2')]),
      sample(10, [up('sl-db-2', ops(70, 0, 0))]),
    ], metric('reads'));
    expect(series[0].points.map((p) => p[1])).toEqual([null, null]);
  });

  it('counts failed sign-ins per minute as tried minus ok', () => {
    const series = buildSeries([
      sample(0, [up('sl-db-2', { auth: { tried: 100, ok: 100 } })]),
      sample(5, [up('sl-db-2', { auth: { tried: 160, ok: 150 } })]),
    ], metric('auth_failed'));
    // 10 refused in 5 minutes.
    expect(series[0].points[0][1]).toBe(2);
  });
});

describe('downsample and breakGaps', () => {
  it('returns the points untouched when they already fit', () => {
    const pts: Point[] = [[1, 1], [2, 2]];
    expect(downsample(pts, 10)).toBe(pts);
  });

  it('averages runs, ignores missing readings inside a run, and keeps an all-missing run as a gap', () => {
    const pts: Point[] = [[1, 2], [2, 4], [3, null], [4, 10], [5, null], [6, null]];
    expect(downsample(pts, 3)).toEqual([[2, 3], [4, 10], [6, null]]);
  });

  it('reports how many samples a point stands for', () => {
    expect(bucketSize(288, 240)).toBe(2);
    expect(bucketSize(100, 240)).toBe(1);
  });

  it('breaks the line where samples are missing', () => {
    const pts: Point[] = [[0, 1], [5 * MIN, 1], [60 * MIN, 1]];
    expect(breakGaps(pts, 12.5 * MIN)).toEqual([[0, 1], [5 * MIN, 1], [5 * MIN + 1, null], [60 * MIN, 1]]);
  });
});

describe('summarize', () => {
  const healthy = sample(0, [
    up('sl-db-1', { state: 'SECONDARY', lag_s: 0, oplog_h: 30 }, {
      alarms_firing: [], failed_units: 0, units: { mongod: 'active', mongot: 'active' }, mongot_serving: true,
      backup: { last_backup_age_h: 7, last_fallback_age_h: 10, restore_test_age_h: 43 },
    }),
    up('sl-db-2', { state: 'PRIMARY', lag_s: 0, oplog_h: 31, version: '9.0.7', data: { gb: 219.6, objects: 115349489 } }, {
      alarms_firing: [], failed_units: 0, units: { mongod: 'active', mongot: 'active' }, mongot_serving: true,
      listener: { conns: 879, maxconn: 4000, cert_ok: 1, cert_days: 86 },
    }),
    up('sl-db-3', { state: 'SECONDARY', lag_s: 2, oplog_h: 30 }, {
      alarms_firing: [], failed_units: 0, units: { mongod: 'active', mongot: 'active' }, mongot_serving: true,
    }),
  ]);

  it('reads a healthy set', () => {
    const s = summarize(healthy, T0 + 4 * MIN);
    expect(s).toMatchObject({
      ageMin: 4, answered: 3, total: 3, primary: 'sl-db-2', maxLagS: 2, failedUnits: 0,
      searchServing: 3, searchTotal: 3, oplogH: 30, version: '9.0.7',
    });
    expect(s.alarmsFiring).toEqual([]);
    expect(s.backup?.last_backup_age_h).toBe(7);
    // the tile shows what the backup-old alarm watches: the older of the dump (10 h) and Percona's (7 h)
    expect(backupAgeH(s.backup)).toBe(10);
    expect(backupAgeH({ last_backup_age_h: 7, last_fallback_age_h: null })).toBeNull();
    expect(backupAgeH(null)).toBeNull();
    expect(s.listener?.conns).toBe(879);
    expect(s.data?.gb).toBe(219.6);
  });

  it('names what is wrong: a member down, no primary, an alarm, search not serving', () => {
    const s = summarize(sample(0, [
      up('sl-db-1', { state: 'SECONDARY', lag_s: 400 }, { alarms_firing: ['disk-75'], failed_units: 1, reboot_required: true, units: { mongot: 'failed' }, mongot_serving: false }),
      down('sl-db-2'),
      up('sl-db-3', { state: 'SECONDARY', lag_s: 0 }, { units: { mongot: 'active' }, mongot_serving: true }),
    ]), T0 + 40 * MIN);
    expect(s).toMatchObject({ ageMin: 40, answered: 2, total: 3, primary: null, maxLagS: 400, failedUnits: 1, searchServing: 1, searchTotal: 2 });
    expect(s.alarmsFiring).toEqual([{ member: 'sl-db-1', alarm: 'disk-75' }]);
    expect(s.rebootRequired).toEqual(['sl-db-1']);
    expect(s.backup).toBeNull();
  });
});

describe('small helpers', () => {
  it('formats short numbers', () => {
    expect([formatValue(1284.4), formatValue(79.94), formatValue(0.536), formatValue(0), formatValue(null)]).toEqual(['1,284', '79.9', '0.54', '0', '–']);
  });
  it('falls back to 24 hours for an unknown range', () => {
    expect([parseRange('7d'), parseRange('nonsense'), parseRange(undefined)]).toEqual(['7d', '24h', '24h']);
  });
});
