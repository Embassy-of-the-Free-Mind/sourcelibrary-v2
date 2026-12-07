/**
 * src/lib/db-activity.ts — the activity charts on /platform/admin/database (v3 #1469).
 *
 * What these pin: a set total adds only members with a reading on both sides of an interval (a member that did not
 * answer is left out, never counted as zero); a restart (a counter that fell) gives no value, never a negative; a
 * ratio with nothing under it (no operations, no documents returned) is "no reading", not zero; the primary's line
 * breaks when the primary changed; the busiest collections rank by time over the range and skip a restarted
 * counter; and the hourly slow-operation rows merge into one scatter with consistent dictionaries.
 */
import { describe, it, expect } from 'vitest';
import {
  cacheActivity,
  docsChanged, hottestCollections, latency, mergeSlowHours, network, opsByType, primaryOf, setRate, setRatio, targeting,
  type SlowOpsHour, type TopRow,
} from '@/lib/db-activity';
import type { DbMetricsSample } from '@/lib/db-metrics';

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const MIN = 60_000;
const at = (minute: number) => new Date(T0 + minute * MIN);
const up = (member: string, mongo: object) => ({ member, reachable: true, mongo });
const down = (member: string) => ({ member, reachable: false });
const S = (minute: number, members: DbMetricsSample['members']): DbMetricsSample => ({ at: at(minute), members });

describe('setRate', () => {
  it('adds the members per second, and leaves out a member that did not answer', () => {
    const r = setRate([
      S(0, [up('a', { net: { out: 0 } }), up('b', { net: { out: 1000 } })]),
      S(5, [up('a', { net: { out: 3000 } }), up('b', { net: { out: 4000 } })]),
      S(10, [up('a', { net: { out: 6000 } }), down('b')]),
    ], (m) => m.mongo?.net?.out);
    // (3000 + 3000) / 300 s, then a alone: 3000 / 300 s
    expect(r).toEqual([[T0 + 5 * MIN, 20], [T0 + 10 * MIN, 10]]);
  });

  it('gives no value across a restart, and none when no member has a reading', () => {
    const r = setRate([
      S(0, [up('a', { net: { out: 9000 } })]),
      S(5, [up('a', { net: { out: 10 } })]),
      S(10, [down('a')]),
    ], (m) => m.mongo?.net?.out);
    expect(r.map((p) => p[1])).toEqual([null, null]);
  });
});

describe('primary', () => {
  const p = (m: string, ops: number) => up(m, { state: 'PRIMARY', ops: { insert: ops, query: 0, update: 0, delete: 0, getmore: 0, command: 0 } });
  const s = (m: string, ops: number) => up(m, { state: 'SECONDARY', ops: { insert: ops, query: 0, update: 0, delete: 0, getmore: 0, command: 0 } });

  it('is the member that was primary on both sides; a failover breaks the line', () => {
    const samples = [S(0, [p('a', 0), s('b', 0)]), S(5, [p('a', 300), s('b', 600)]), S(10, [s('a', 600), p('b', 900)])];
    expect(primaryOf(samples[0], samples[1])).toBe('a');
    expect(primaryOf(samples[1], samples[2])).toBeNull();
    const { primary, types } = opsByType(samples);
    expect(primary.map((x) => x[1])).toEqual([1, null]);
    // The set total of inserts counts both members.
    expect(types.find((t) => t.key === 'insert')!.points.map((x) => x[1])).toEqual([3, 2]);
  });

  it('documents changed are the primary\'s only', () => {
    const d = (m: string, state: string, inserted: number) => up(m, { state, docs: { inserted, updated: 0, deleted: 0 } });
    const r = docsChanged([S(0, [d('a', 'PRIMARY', 0), d('b', 'SECONDARY', 0)]), S(5, [d('a', 'PRIMARY', 600), d('b', 'SECONDARY', 600)])]);
    expect(r.find((x) => x.key === 'inserted')!.points[0][1]).toBe(2);
  });
});

describe('ratios', () => {
  it('latency is total time over operations, summed across members, in ms', () => {
    const l = (m: string, us: number, n: number) => up(m, { lat: { r: [us, n], w: [0, 0], c: [0, 0] } });
    const r = latency([S(0, [l('a', 0, 0), l('b', 0, 0)]), S(5, [l('a', 3_000_000, 1000), l('b', 1_000_000, 1000)])]);
    // 4 s over 2,000 reads = 2 ms; no writes = no reading.
    expect(r.find((x) => x.key === 'r')!.points[0][1]).toBe(2);
    expect(r.find((x) => x.key === 'w')!.points[0][1]).toBeNull();
  });

  it('query targeting is documents read per document returned; nothing returned is no reading', () => {
    const d = (objs: number, keys: number, returned: number) => up('a', { docs: { objs, keys, returned } });
    const r = targeting([S(0, [d(0, 0, 0)]), S(5, [d(50_000, 100, 10)]), S(10, [d(60_000, 100, 10)])]);
    expect(r.find((x) => x.key === 'objs')!.points.map((p) => p[1])).toEqual([5000, null]);
    expect(r.find((x) => x.key === 'keys')!.points.map((p) => p[1])).toEqual([10, null]);
  });

  it('a ratio never comes from a counter that fell', () => {
    const d = (objs: number, returned: number) => up('a', { docs: { objs, returned } });
    expect(setRatio([S(0, [d(100, 100)]), S(5, [d(5, 200)])], (m) => m.mongo?.docs?.objs, (m) => m.mongo?.docs?.returned)[0][1]).toBeNull();
  });

  it('cache: hit ratio and disk reads are per member, per interval', () => {
    const c = (m: string, read_bytes: number, pages_read: number, pages_req: number) => up(m, { cache: { read_bytes, pages_read, pages_req } });
    const r = cacheActivity([S(0, [c('a', 0, 0, 0), c('b', 0, 0, 0)]), S(5, [c('a', 300e6, 20, 1000), c('b', 0, 0, 0)])]);
    const a = r.find((x) => x.member === 'a')!;
    const b = r.find((x) => x.member === 'b')!;
    expect(a.hit[0][1]).toBe(98);
    expect(a.readMBs[0][1]).toBe(1);
    // b asked for nothing: no reading, not 100% or 0%.
    expect(b.hit[0][1]).toBeNull();
    expect(b.readMBs[0][1]).toBe(0);
  });

  it('network is in megabytes per second', () => {
    const n = (o: number) => up('a', { net: { out: o, in: 0 } });
    expect(network([S(0, [n(0)]), S(5, [n(600e6)])]).find((x) => x.key === 'out')!.points[0][1]).toBe(2);
  });
});

describe('hottestCollections', () => {
  const t = (member: string, rows: TopRow[], reachable = true) => ({ member, reachable, mongo: { top: rows } });
  it('ranks by time over the range, all members added, with a sparkline per interval', () => {
    const r = hottestCollections([
      { at: at(0), members: [t('a', [['pages', 0, 0, 0, 0], ['books', 0, 0, 0, 0]]), t('b', [['pages', 0, 0, 0, 0]])] },
      { at: at(30), members: [t('a', [['pages', 1000, 10, 0, 0], ['books', 5000, 5, 1000, 1]]), t('b', [['pages', 3000, 30, 0, 0]])] },
      { at: at(60), members: [t('a', [['pages', 2000, 20, 0, 0], ['books', 5000, 5, 1000, 1]]), t('b', [['pages', 3000, 30, 0, 0]])] },
    ]);
    expect(r.map((x) => x.coll)).toEqual(['books', 'pages']);
    expect(r[0]).toMatchObject({ time_ms: 6000, ops: 6 });
    expect(r[0].share).toBeCloseTo(6 / 11);
    expect(r[0].write_share).toBeCloseTo(1 / 6);
    expect(r[1]).toMatchObject({ time_ms: 5000, ops: 50 });
    // pages: 4,000 ms in the first 30 min, 1,000 in the second; per second of clock.
    expect(r[1].spark.map((p) => p[1])).toEqual([4000 / 1800, 1000 / 1800]);
  });

  it('skips a member whose counters fell (a restart) and one that did not answer', () => {
    const r = hottestCollections([
      { at: at(0), members: [t('a', [['pages', 9000, 90, 0, 0]]), t('b', [['pages', 0, 0, 0, 0]])] },
      { at: at(30), members: [t('a', [['pages', 100, 1, 0, 0]]), t('b', [['pages', 50, 5, 0, 0]], false)] },
    ]);
    expect(r).toEqual([]);
  });
});

describe('mergeSlowHours', () => {
  const hour = (h: string, shapeNs: string, caller: string, member: string): SlowOpsHour => ({
    hour: h, slow: 1000,
    points: [[Date.parse(`${h}:10:00Z`), 250, 0, 0, 0, 1, 0], [Date.parse(`${h}:20:00Z`), 150, 0, 0, 0, 0, 1]],
    shapes: [{ id: `id-${shapeNs}`, ns: shapeNs, op: 'find', shape: '{filter:{x}}', plan: 'COLLSCAN' }],
    callers: [caller],
    members: [{ member, reachable: true, slow: 1000 }],
  });
  it('re-indexes each hour into one set of dictionaries, oldest point first', () => {
    const r = mergeSlowHours([hour('2026-12-01T09', 'bookstore.books', 'web', 'sl-db-3'), hour('2026-12-01T08', 'bookstore.pages', 'pipeline', 'sl-db-2')]);
    expect(r.slow).toBe(2000);
    expect(r.hours).toBe(2);
    expect(r.points).toHaveLength(4);
    expect(r.points.map((p) => p[0])).toEqual([...r.points.map((p) => p[0])].sort((a, b) => a - b));
    const first = r.points[0];
    expect(r.shapes[first[3]].ns).toBe('bookstore.pages');
    expect(r.callers[first[4]]).toBe('pipeline');
    expect(r.members[first[2]]).toBe('sl-db-2');
    expect(r.from).toBe(Date.parse('2026-12-01T08:00:00Z'));
    expect(r.to).toBe(Date.parse('2026-12-01T10:00:00Z'));
  });
  it('an empty read is an empty scatter, not an error', () => {
    expect(mergeSlowHours([])).toMatchObject({ points: [], slow: 0, hours: 0 });
  });
});
