/**
 * The daily edge-cache share (v3 #1051). These pin what a reader of the row and the alarm relies on:
 * every Cloudflare count is a visitor's (requestSource eyeball), "from the cache" is the four statuses that
 * never asked the origin, our canary's `?_probe=` is left out, a day Cloudflare did not answer for is no
 * reading (never zero, never a drop), and the alarm line is quiet on the backfilled days and fires on a
 * seeded low day.
 */
import { describe, expect, it } from 'vitest';
import {
  ALARM,
  WORKER_ANSWERED,
  BOX_OVER_ZONE,
  HISTORY_FIELDS,
  bookReading,
  FROM_CACHE,
  VISITOR,
  alarmMessage,
  boxQuery,
  cacheShare,
  digestLine,
  judgeDay,
  PATH_EXPR,
  SLOW_MS,
  speedHourlyQuery,
  speedQuery,
  speedText,
  summariseBox,
  summariseSpeed,
  summariseZone,
  zoneQuery,
  // @ts-expect-error — plain .mjs worker, no types
} from '../../scripts/workers/edge-cache-daily.mjs';

// Book-page share from the edge cache, per full UTC day, as the backfill read it on 2026-11-25
// (scripts/workers/edge-cache-daily.mjs --backfill --dry-run). Tiered Cache was off on every one of these days.
const BACKFILL: Record<string, number> = {
  '2026-10-26': 0.0782, '2026-10-27': 0.0715, '2026-10-28': 0.0575, '2026-10-29': 0.0663, '2026-10-30': 0.0558,
  '2026-10-31': 0.0674, '2026-11-01': 0.0894, '2026-11-02': 0.0856, '2026-11-03': 0.115, '2026-11-04': 0.1153,
  '2026-11-05': 0.0903, '2026-11-06': 0.1041, '2026-11-07': 0.2305, '2026-11-08': 0.327, '2026-11-09': 0.3386,
  '2026-11-10': 0.2103, '2026-11-11': 0.1893, '2026-11-12': 0.1884, '2026-11-13': 0.1052, '2026-11-14': 0.0587,
  '2026-11-15': 0.0919, '2026-11-16': 0.0871, '2026-11-17': 0.0853, '2026-11-18': 0.1339, '2026-11-19': 0.0609,
  '2026-11-20': 0.0986, '2026-11-21': 0.1212, '2026-11-22': 0.1193, '2026-11-23': 0.1022, '2026-11-24': 0.1127,
};
const row = (day: string, share: number | null, extra: Record<string, unknown> = {}) => ({
  day, complete: true, errors: {}, book: share == null ? null : { share, logged: 100000, requests: 300000 }, ...extra,
});
const history = Object.entries(BACKFILL).map(([d, s]) => row(d, s));

describe('every Cloudflare count is a visitor', () => {
  it('puts requestSource eyeball on every alias of the day query', () => {
    const q: string = zoneQuery('2026-11-24', 'zone');
    const aliases = q.split('\n').filter((l) => l.includes('httpRequestsAdaptiveGroups'));
    expect(aliases.length).toBeGreaterThanOrEqual(6);
    for (const a of aliases) expect(a, a.slice(0, 40)).toContain(VISITOR);
    expect(VISITOR).toBe('requestSource:"eyeball"');
  });
  it('reads one full UTC day, on the main host, and leaves the canary out of the HTML shares', () => {
    const q: string = zoneQuery('2026-11-30', 'zone');
    expect(q).toContain('datetime_geq:"2026-11-30T00:00:00Z", datetime_lt:"2026-12-01T00:00:00Z"');
    for (const a of q.split('\n').filter((l) => l.includes('httpRequestsAdaptiveGroups'))) expect(a).toContain('clientRequestHTTPHost:"sourcelibrary.org"');
    for (const alias of ['html:', 'book:']) expect(q.split('\n').find((l) => l.startsWith(alias))).toContain('clientRequestQuery_notlike:"%_probe=%"');
    expect(q.split('\n').find((l) => l.startsWith('book:'))).toContain('{clientRequestPath_like:"/book/%"}');
  });
  it('asks for the sampling interval wherever a count is reported', () => {
    const q: string = zoneQuery('2026-11-24', 'zone');
    for (const alias of ['html:', 'book:', 'all:', 'tiered:', 'x5:', 'probe:']) expect(q.split('\n').find((l) => l.startsWith(alias))).toContain('avg { sampleInterval }');
  });
  it('counts box pages the way the Worker weights them, one full UTC day', () => {
    const q: string = boxQuery('2026-11-24');
    expect(q).toContain('SUM(_sample_interval * double3)');
    expect(q).toContain("blob3 = 'page' AND blob1 = 'box'");
    expect(q).toContain("timestamp < toDateTime('2026-11-25 00:00:00')");
  });
});

describe('from the cache', () => {
  it('is hit, revalidated, updating and stale, and nothing that asked the origin', () => {
    expect([...FROM_CACHE].sort()).toEqual(['hit', 'revalidated', 'stale', 'updating']);
    const g = (cacheStatus: string, count: number) => ({ count, avg: { sampleInterval: 1 }, dimensions: { cacheStatus } });
    // 2026-11-24, all HTML: the hand query on #834 read 10.6%.
    const s = cacheShare([g('miss', 460104), g('bypass', 71556), g('hit', 64469), g('dynamic', 13071), g('expired', 5073), g('updating', 841), g('revalidated', 347), g('stale', 45), g('none', 24)]);
    expect(s.share).toBeCloseTo(0.1067, 3);
    expect(s.from_cache).toBe(64469 + 841 + 347 + 45);
  });
  it('reports logged rows behind a sampled count', () => {
    const s = cacheShare([{ count: 1000, avg: { sampleInterval: 100 }, dimensions: { cacheStatus: 'hit' } }]);
    expect(s.logged).toBe(10);
  });
  it('box share is hit over everything a box answered', () => {
    const b = summariseBox([{ cache: 'hit', n: 7, points: 6 }, { cache: 'miss', n: 3074, points: 2560 }, { cache: 'bypass', n: 4232, points: 3362 }]);
    expect(b.share).toBeCloseTo(7 / 7313, 6);
    expect(b.points).toBe(5928);
  });
  it('box share counts a hit from the shared copy (#1111) as a hit, and names how many came from it', () => {
    const b = summariseBox([
      { cache: 'hit', box: 'cache', n: 2, points: 2 }, { cache: 'hit', box: 'shared', n: 30, points: 30 },
      { cache: 'miss', box: 'shared', n: 60, points: 60 }, { cache: 'bypass', box: 'web2', n: 8, points: 8 },
    ]);
    expect(b.hit).toBe(32);
    expect(b.shared_hit).toBe(30);
    expect(b.shared).toBe(90);
    expect(b.shared_points).toBe(90);
    expect(b.share).toBeCloseTo(0.32, 6);
    expect(boxQuery('2026-11-27')).toContain('GROUP BY cache, box');
  });
});

describe('a day Cloudflare did not answer for', () => {
  it('is no reading, not zero', () => {
    expect(() => summariseZone({ html: [], book: [], all: [], tiers: [], tiered: [], x5: [], probe: [] })).toThrow(/no HTML requests/);
    const v = judgeDay(row('2026-11-25', null, { errors: { zone: 'HTTP 502' } }), history);
    expect(v.state).toBe('no_reading');
    expect(v.line).toMatch(/no reading/);
    expect(v.line).toMatch(/Not a drop/);
    expect(digestLine({ day: '2026-11-25', errors: { zone: 'HTTP 502' }, book: null })).toMatch(/no reading/);
  });
  it('says no reading once, and never pages high for it', () => {
    const v = judgeDay(row('2026-11-25', null, { errors: { zone: 'HTTP 502' } }), history);
    const first = alarmMessage(v, { state: 'ok' });
    expect(first.priority).toBe('default');
    expect(alarmMessage(v, { state: 'no_reading' })).toBeNull();
  });
  it('is not judged as part of the history of a later day', () => {
    const gappy = [...history, row('2026-11-25', null, { errors: { zone: 'refused' } })];
    expect(judgeDay(row('2026-11-26', 0.12), gappy).baseline).not.toContain('2026-11-25');
  });
});

describe('the alarm line', () => {
  it(`is ${ALARM.ratio} x the median of the previous ${ALARM.baselineDays} days with a reading`, () => {
    expect(ALARM).toEqual({ ratio: 0.4, baselineDays: 14, minBaseline: 7, minLogged: 20000, minPoints: 5000 });
  });
  it('would not have fired on any backfilled day, 18 to 24 November included', () => {
    for (const h of history) {
      const v = judgeDay(h, history);
      expect(['ok', 'no_baseline'], `${h.day}: ${v.line}`).toContain(v.state);
    }
    for (const d of ['2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24']) {
      expect(judgeDay(history.find((h) => h.day === d)!, history).state).toBe('ok');
    }
  });
  it('fires on a seeded low day, once, and names what to read next', () => {
    const low = row('2026-11-25', 0.03);
    const v = judgeDay(low, history);
    expect(v.state).toBe('low');
    const msg = alarmMessage(v, { state: 'ok' });
    expect(msg.priority).toBe('high');
    expect(msg.body).toMatch(/What to read next/);
    expect(alarmMessage(v, { state: 'low', paged_day: '2026-11-25' })).toBeNull();
  });
  it('clears once, low priority', () => {
    const v = judgeDay(row('2026-11-26', 0.12), history);
    expect(alarmMessage(v, { state: 'low', paged_day: '2026-11-25' }).priority).toBe('low');
    expect(alarmMessage(v, { state: 'ok' })).toBeNull();
  });
  it('judges full UTC days only, and never on a thin day', () => {
    expect(judgeDay(row('2026-11-25', 0.01, { complete: false }), history).state).toBe('part_day');
    expect(judgeDay({ ...row('2026-11-25', 0.01), book: { share: 0.01, logged: 500 } }, history).state).toBe('thin');
  });
});

// 2026-12-03 (#1051): the alarm paged "book pages 0.2% on 2026-12-02". Nothing had dropped: the Worker answered
// 94% of that day's book pages and the zone labels each of those `none`. The rows below are the days as
// `edge-cache-daily.mjs --day D --dry-run` read them on main that morning.
const zoneBook = (by: Record<string, number>, from_cache: number, logged: number) => {
  const requests = Object.values(by).reduce((a, b) => a + b, 0);
  return { requests, logged, from_cache, share: from_cache / requests, by_status: Object.fromEntries(Object.entries(by).map(([k, n]) => [k, { requests: n }])) };
};
const NOV30 = { day: '2026-11-30', complete: true, errors: {},
  book: zoneBook({ miss: 132945, none: 91592, bypass: 55937, hit: 47681, expired: 14304, dynamic: 7404, updating: 1086 }, 48767, 316637),
  box: { requests: 208283, shared: 159219, shared_hit: 20707 } };
const DEC1 = { day: '2026-12-01', complete: true, errors: {},
  book: zoneBook({ none: 195179, miss: 25187, hit: 24683, bypass: 19681, expired: 5118, dynamic: 1620, updating: 493 }, 25176, 257083),
  box: { requests: 59160, shared: 12225, shared_hit: 1466 } };
const DEC2 = { day: '2026-12-02', complete: true, errors: {},
  book: zoneBook({ none: 219548, miss: 11939, expired: 1661, bypass: 433, hit: 336, updating: 227 }, 563, 223670),
  box: { requests: 77876, shared: 21159, shared_hit: 1034, shared_points: 15811 } };
const workerDay = (day: string, share: number, extra: Record<string, unknown> = {}) => ({
  day, complete: true, errors: {}, book: DEC2.book, box: { shared: 20000, shared_hit: 20000 * share, shared_points: 15000 }, ...extra,
});
const WORKER_WEEK = ['03', '04', '05', '06', '07', '08', '09'].map((d) => workerDay(`2026-12-${d}`, 0.05));

describe('a day the Worker answered most book pages (#1051, 2026-12-03)', () => {
  it('reads the zone until the Worker answers half the book pages, then the Worker\'s own shared path', () => {
    expect(WORKER_ANSWERED).toBe(0.5);
    expect(bookReading(NOV30)).toMatchObject({ source: 'zone', share: NOV30.book.share });
    expect(bookReading(NOV30).worker_answered).toBeCloseTo(0.261, 3);
    expect(bookReading(DEC1).source).toBe('worker');
    const r = bookReading(DEC2);
    expect(r.source).toBe('worker');
    expect(r.worker_answered).toBeCloseTo(0.938, 3);
    expect(r.share).toBeCloseTo(1034 / 21159, 6);
    expect(r.evidence).toBe(15811);
    expect(bookReading(row('2026-11-24', 0.11)).source).toBe('zone');
  });
  it('does not page 2 December as a drop: the zone\'s 0.2% is a blank label, and one earlier day is no baseline', () => {
    expect(DEC2.book.share).toBeLessThan(0.003);
    const v = judgeDay(DEC2, [...history, NOV30, DEC1, DEC2]);
    expect(v.state).toBe('no_baseline');
    expect(v.source).toBe('worker');
    expect(v.share).toBeCloseTo(0.0489, 4);
    expect(v.line).toMatch(/Worker's shared copy/);
    expect(v.line).toMatch(/1 earlier day\(s\) read that way, 7 needed/);
    expect(alarmMessage(v, { state: 'low', paged_day: '2026-12-02' })).toBeNull();
  });
  it('compares a Worker day with Worker days only, never with the zone\'s November shares', () => {
    const v = judgeDay(workerDay('2026-12-10', 0.05), [...history, NOV30, ...WORKER_WEEK]);
    expect(v.state).toBe('ok');
    expect(v.usual).toBeCloseTo(0.05, 6);
    expect(v.baseline).toEqual(WORKER_WEEK.map((d) => d.day).reverse());
  });
  it('still fires: a Worker day well under its own usual pages high, once', () => {
    const v = judgeDay(workerDay('2026-12-10', 0.01), [...history, ...WORKER_WEEK]);
    expect(v.state).toBe('low');
    expect(v.bar).toBeCloseTo(0.02, 6);
    expect(alarmMessage(v, { state: 'ok' }).priority).toBe('high');
    expect(alarmMessage(v, { state: 'low', paged_day: '2026-12-10' })).toBeNull();
  });
  it('is no reading, never a drop, when the Worker answered and its counters are missing', () => {
    const v = judgeDay({ ...DEC2, box: null, errors: { box: 'HTTP 500' } }, [...history, ...WORKER_WEEK]);
    expect(v.state).toBe('no_reading');
    expect(v.line).toMatch(/HTTP 500/);
    expect(alarmMessage(v, { state: 'ok' }).priority).toBe('default');
  });
  it('reads stored days with their box counters, and skips a stored Worker day that has none', () => {
    expect(HISTORY_FIELDS).toMatchObject({ day: 1, complete: 1, book: 1, box: 1, errors: 1 });
    const gap = [...WORKER_WEEK, { ...workerDay('2026-12-10', 0.05), box: null }];
    const v = judgeDay(workerDay('2026-12-11', 0.05), gap);
    expect(v.baseline).not.toContain('2026-12-10');
    expect(v.baseline).toHaveLength(7);
  });
  it('points the no-reading line at the Worker\'s counters, not the zone token', () => {
    const v = judgeDay({ ...DEC2, box: { shared: 0, shared_hit: 0 } }, WORKER_WEEK);
    expect(v.state).toBe('no_reading');
    expect(alarmMessage(v, { state: 'ok' }).body).toMatch(/CF_ANALYTICS_TOKEN.*boxQuery.*BOX_SHARED/);
    const zone = judgeDay(row('2026-11-25', null, { errors: { zone: 'HTTP 502' } }), history);
    expect(alarmMessage(zone, { state: 'ok' }).body).toMatch(/CLOUDFLARE_API_TOKEN_READ.*zoneQuery/);
  });
  it('does not judge a Worker day with thin evidence, and keeps the zone\'s own thin rule', () => {
    expect(judgeDay(workerDay('2026-12-10', 0.01, { box: { shared: 900, shared_hit: 9, shared_points: 700 } }), WORKER_WEEK).state).toBe('thin');
    expect(judgeDay({ ...row('2026-11-25', 0.01), book: { share: 0.01, logged: 500 } }, history).state).toBe('thin');
  });
  it('says on the digest line which reading it is', () => {
    const line = digestLine({ ...DEC2, html: { share: 0.084 }, x5: { requests: 0, logged: 0 } });
    expect(line).toMatch(/book pages 4\.9% from the Worker's shared copy \(it answered 93\.8%; zone 0\.2%\)/);
    const zone = digestLine({ ...NOV30, html: { share: 0.168 }, x5: { requests: 0, logged: 0 } });
    expect(zone).toMatch(/book pages 13\.9% from cache/);
  });
});

describe('reader speed by origin (v3 #1093)', () => {
  it('weights every quantile and count the way the Worker samples, book pages only, one full UTC day', () => {
    for (const q of [speedQuery('2026-11-25'), speedHourlyQuery('2026-11-25')] as string[]) {
      expect(q).toContain('SUM(_sample_interval * double3) AS n');
      expect(q).toContain('quantileExactWeighted(0.5)(double1, toUInt32(_sample_interval * double3))');
      expect(q).toContain("blob3 = 'page'");
      expect(q).toContain("timestamp >= toDateTime('2026-11-25 00:00:00') AND timestamp < toDateTime('2026-11-26 00:00:00')");
      expect(q).toContain(`double1 > ${SLOW_MS}`);
    }
    expect(SLOW_MS).toBe(1500);
  });
  it('compares bucket readers with bucket readers: staff and edge hits are their own paths', () => {
    // Order matters in the nested if(): staff first, then an edge hit, then any other box answer.
    const order = ['box_staff', 'box_edge_hit', 'box_reader', 'vercel_reader', 'vercel_other'].map((p) => (PATH_EXPR as string).indexOf(`'${p}'`));
    expect(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1]))).toBe(true);
    expect(PATH_EXPR).toContain("blob1 = 'vercel' AND blob2 = 'bucket', 'vercel_reader'");
    expect(PATH_EXPR).not.toMatch(/multiIf/i); // Analytics Engine has no multiIf (HTTP 422)
    // #1314: a crawler on a box is its own path, decided before `box_reader`.
    expect((PATH_EXPR as string).indexOf("'box_bot'")).toBeGreaterThan(0);
    expect((PATH_EXPR as string).indexOf("'box_bot'")).toBeLessThan((PATH_EXPR as string).indexOf("'box_reader'"));
    expect(boxQuery('2026-11-29')).toContain("blob7 != 'bot'");
  });
  it('summarises paths and the two reader paths per hour', () => {
    // 2026-11-25, as the dry run read it on main.
    const s = summariseSpeed(
      [
        { path: 'vercel_reader', n: 164200, points: '1629', p50: 297, p95: 5689, p99: 8241, slow: 32600 },
        { path: 'box_reader', n: 6879, points: '5482', p50: 477, p95: 1301, p99: 2413, slow: 261 },
        { path: 'error', n: 1, points: '1', p50: 0, p95: 0, p99: 0, slow: 0 },
      ],
      [
        { path: 'box_reader', hour: '2026-11-25 11:00:00', n: 153, points: '103', p50: 786, p95: 1599, p99: 3340, slow: 9 },
        { path: 'vercel_reader', hour: '2026-11-25 11:00:00', n: 2900, points: '29', p50: 275, p95: 2172, p99: 2666, slow: 600 },
        { path: 'vercel_other', hour: '2026-11-25 11:00:00', n: 9, points: '9', p50: 1, p95: 1, p99: 1, slow: 0 },
        { path: 'vercel_reader', hour: '2026-11-25 10:00:00', n: 2100, points: '21', p50: 256, p95: 2390, p99: 2939, slow: 200 },
      ],
    );
    expect(Object.keys(s.paths).sort()).toEqual(['box_reader', 'vercel_reader']);
    expect(s.paths.box_reader.points).toBe(5482);
    expect(s.paths.box_reader.slow_share).toBeCloseTo(261 / 6879, 6);
    expect(s.hours.map((h: { hour: string }) => h.hour)).toEqual(['10', '11']);
    expect(s.hours[1].vercel_other).toBeUndefined();
    expect(speedText(s.paths.vercel_reader)).toBe('297/5689 ms');
    expect(speedText(s.hours[1].vercel_reader)).toBe('275/2172 ms (~29 pts)');
    expect(speedText(undefined)).toBeNull();
  });
  it('puts speed on the digest line, and leaves it off a row without it', () => {
    const base = { day: '2026-11-25', complete: true, errors: {}, html: { share: 0.13 }, book: { share: 0.135, logged: 5000, requests: 1, miss_ttfb_ms: null }, x5: { requests: 1085, logged: 900 }, box: null, tier: null };
    expect(digestLine(base)).not.toMatch(/reader speed/);
    const withSpeed = { ...base, speed: summariseSpeed([{ path: 'vercel_reader', n: 10, points: 100, p50: 300, p95: 5000, p99: 1, slow: 1 }]) };
    expect(digestLine(withSpeed)).toMatch(/reader speed p50\/p95: Vercel 300\/5000 ms, box none/);
  });
});

// 2026-12-08 (#1051): the alarm paged "book pages 1.0% on 2026-12-07 against a usual 12.0%". From 5 December the zone
// stopped labelling Worker answers `none`, so the `none` rule read the zone again. Row as stored on main (ops_reports).
const DEC7 = { day: '2026-12-07', complete: true, errors: {},
  book: zoneBook({ miss: 160925, none: 52655, expired: 9078, bypass: 3264, hit: 1973, updating: 325 }, 2298, 200000),
  box: { requests: 316573, shared: 243916, shared_hit: 1860, shared_points: 203846 } };
const DEC4 = { day: '2026-12-04', complete: true, errors: {},
  book: zoneBook({ none: 211419, hit: 31014, miss: 27099, expired: 1171, bypass: 300, updating: 221, dynamic: 114 }, 32406, 200000),
  box: { requests: 116539, shared: 55216, shared_hit: 1202, shared_points: 45192 } };

describe('a day the zone no longer labels the Worker\'s answers (#1051, 2026-12-08)', () => {
  it('reads the Worker when its box pages outnumber the zone\'s book pages, even with `none` under half', () => {
    expect(BOX_OVER_ZONE).toBe(1);
    const r = bookReading(DEC7);
    expect(r.worker_answered).toBeLessThan(WORKER_ANSWERED);
    expect(r.source).toBe('worker');
    expect(r.share).toBeCloseTo(1860 / 243916, 6);
    expect(r.box_over_zone).toBeGreaterThan(1.3);
  });
  it('keeps the zone on a day the box pages were under the zone\'s count and `none` was under half (30 Nov)', () => {
    expect(bookReading(NOV30).source).toBe('zone');
    expect(bookReading(DEC4).source).toBe('worker');
  });
  it('does not page 7 December against the Vercel-era zone median', () => {
    const v = judgeDay(DEC7, [...history, NOV30, DEC1, DEC2, DEC4, DEC7]);
    expect(v.source).toBe('worker');
    expect(v.state).not.toBe('low');
    expect(v.line).toMatch(/sent 1\.\d\dx the zone's book pages to a box/);
  });
});
