/**
 * The edge crawl detector names a burst on book pages as ONE event (v3 #916).
 *
 * PRIOR ART: tests/unit/edge-crawl-sampling.test.ts — covers findCrawlers (one
 * client over an hourly limit); a burst is all clients together in one minute,
 * which no per-client limit sees.
 *
 * On 2026-11-24 a pool of home connections sent about 30,000 book-page requests
 * a minute for six minutes and half the answers were errors. No single address
 * or network was far over a limit, so the page listed "5 new crawlers" and the
 * outage was not linked to it for 14 hours.
 *
 * The fixtures are the real per-minute counts of that hour and of the second
 * burst on 2026-11-25 (three minutes, no errors), as Cloudflare reported them
 * to the detector's own query, and the busiest ordinary hour of the same week
 * as the control that must stay quiet.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs worker, no types
import { BURST, burstLines, burstTitle, findBurst, isNewBurst } from '../../scripts/workers/edge-crawl-alert.mjs';

type Row = { count: number; avg: { sampleInterval: number }; dimensions: { datetimeMinute: string; edgeResponseStatus: number } };
/** One minute as the two rows Cloudflare returns for it: answered, and answered with an error. */
const minute = (iso: string, ok: number, errors: number, sampled: number): Row[] => {
  const sampleInterval = (ok + errors) / sampled;
  return [
    { count: ok, avg: { sampleInterval }, dimensions: { datetimeMinute: iso, edgeResponseStatus: 200 } },
    ...(errors ? [{ count: errors, avg: { sampleInterval }, dimensions: { datetimeMinute: iso, edgeResponseStatus: 500 } }] : []),
  ];
};
/** A quiet hour around the given minutes: every other minute of the hour at `usual`, logged in full. */
const hour = (day: string, hh: string, usual: number, special: Record<string, [number, number, number]>): Row[] =>
  Array.from({ length: 60 }, (_, m) => {
    const mm = String(m).padStart(2, '0');
    const [ok, errors, sampled] = special[mm] || [usual, 0, usual];
    return minute(`${day}T${hh}:${mm}:00Z`, ok, errors, sampled);
  }).flat();

// 2026-11-24 05:00–06:00 UTC: (answered, errors, logged requests) per minute.
const OUTAGE = hour('2026-11-24', '05', 2185, {
  '30': [5285, 0, 3576],
  '31': [27666, 566, 10169],
  '32': [20210, 8360, 9418],
  '33': [18785, 11015, 9551],
  '34': [15310, 14606, 9598],
  '35': [15025, 14571, 9643],
  '36': [14317, 15572, 10101],
  '37': [6201, 3502, 4410],
});
// 2026-11-25 20:00–21:00 UTC: three minutes, and the site held.
const SHORT = hour('2026-11-25', '20', 1296, {
  '57': [41788, 0, 10172],
  '58': [48586, 0, 12772],
  '59': [20722, 0, 8072],
});
// 2026-11-23 16:00–17:00 UTC: the busiest ordinary minutes of the week (4,889 and 4,864).
const BUSY = hour('2026-11-23', '16', 2400, { '05': [4889, 0, 4099], '06': [4864, 0, 3901] });

describe('findBurst', () => {
  it('names the 2026-11-24 outage as one burst with its errors', () => {
    const r = findBurst(OUTAGE);
    expect(r.usual).toBe(2185);
    expect(r.burst).toMatchObject({ from: '2026-11-24T05:31:00Z', to: '2026-11-24T05:36:00Z', minutes: 6, requests: 176003, errors: 64690 });
    expect(r.burst.peak).toMatchObject({ minute: '2026-11-24T05:34:00Z', count: 29916, errors: 14606 });
    // Two minutes over the bar (05:31, 05:32), seen once 05:32 has ended and been reported.
    expect(r.burst.brakeOnAt).toBe('2026-11-24T05:34:00.000Z');
  });

  it('writes the page as one event, with the busiest minute, the usual minute and the errors', () => {
    const lines = burstLines(findBurst(OUTAGE));
    expect(lines[0]).toBe('Book pages: 29,916 requests in one minute at 05:34 UTC (a usual minute this hour: about 2,185); 14,606 of them answered with an error.');
    expect(lines[1]).toContain('from 05:31 to 05:36 (6 min): 176,003 requests, 64,690 errors');
    expect(lines.at(-1)).toContain('would have switched on at about 05:34, with 3 of the 6 minutes left');
  });

  it('names a three-minute burst, and says a brake would have come too late for it', () => {
    const r = findBurst(SHORT);
    expect(r.burst).toMatchObject({ from: '2026-11-25T20:57:00Z', to: '2026-11-25T20:59:00Z', minutes: 3, errors: 0 });
    expect(burstLines(r).at(-1)).toContain('with 0 of the 3 minutes left');
  });

  it('stays quiet on the busiest ordinary hour of the week', () => {
    const r = findBurst(BUSY);
    expect(r.peak.count).toBe(4889);
    expect(r.burst).toBeNull();
  });

  it('never lets the bar fall under the floor on a quiet night', () => {
    // Usual 300 a minute: five times that is 1,500, which one busy reader's hour could reach.
    const r = findBurst(hour('2026-11-21', '03', 300, { '10': [4889, 0, 4099] }));
    expect(r.bar).toBe(BURST.floor);
    expect(r.burst).toBeNull();
  });

  it('still fires on a flood that lasts the whole window and so is its own median', () => {
    const r = findBurst(hour('2026-11-24', '05', 30000, {}).map((row) => ({ ...row, avg: { sampleInterval: 3 } })));
    expect(r.bar).toBe(BURST.absolute);
    expect(r.burst.minutes).toBe(60);
  });

  it('does not call one heavily weighted logged row a burst', () => {
    // One logged request standing for 10,000, the 2026-11-19 false page (see edge-crawl-sampling.test.ts).
    const r = findBurst(hour('2026-11-19', '22', 1200, { '30': [10000, 0, 1] }));
    expect(r.burst).toBeNull();
  });

  it('reports a burst of one minute, with no brake time', () => {
    const r = findBurst(hour('2026-11-25', '20', 1296, { '58': [48586, 0, 12772] }));
    expect(r.burst.minutes).toBe(1);
    expect(r.burst.brakeOnAt).toBeNull();
    expect(burstLines(r).at(-1)).toContain('would not have switched on');
  });

  it('returns no burst and no peak for an empty window', () => {
    expect(findBurst([])).toMatchObject({ minutes: 0, peak: null, burst: null });
  });

  // 2026-11-27 18:59 UTC: 22,357 arrived in one minute, 0 errors, and the page
  // could not say whether the door check had turned them away. Back-tested on
  // the main box the same evening: 21,458 challenged or blocked, 899 let
  // through. Those totals are the real ones; how the 21,458 divide between
  // challenge and block below is made up for the test.
  describe('how much of a burst the edge stopped', () => {
    const rows = hour('2026-11-27', '18', 1237, { '59': [22357, 0, 9000] });
    const verdict = (mm: string, securityAction: string, count: number) => ({ count, dimensions: { datetimeMinute: `2026-11-27T18:${mm}:00Z`, securityAction } });
    const verdicts = [
      verdict('58', 'managed_challenge', 400), // outside the burst: not counted in it
      verdict('59', 'managed_challenge', 19458),
      verdict('59', 'block', 2000),
      verdict('59', 'skip', 357), // a verified crawler passes: not stopped
      verdict('59', 'unknown', 542),
    ];

    it('counts challenged and blocked requests as stopped, in the burst minutes only', () => {
      const r = findBurst(rows, BURST, verdicts);
      expect(r.burst).toMatchObject({ minutes: 1, requests: 22357, stopped: 21458 });
    });

    it('puts the split in the title and in the page', () => {
      const r = findBurst(rows, BURST, verdicts);
      expect(burstTitle(r.burst)).toBe('Burst on book pages: 22,357 a minute at 18:59 UTC, 899 of 22,357 let through, 0 errors');
      expect(burstLines(r)[2]).toContain('the edge challenged or blocked 21,458; 899 were let through');
    });

    it('never reports more stopped than arrived (the two reads are separate estimates)', () => {
      const r = findBurst(rows, BURST, [verdict('59', 'managed_challenge', 30000)]);
      expect(r.burst.stopped).toBe(22357);
    });

    it('says the split is unknown when it was not read, and never calls that zero', () => {
      const r = findBurst(rows);
      expect(r.burst.stopped).toBeNull();
      expect(findBurst(rows, BURST, []).burst.stopped).toBeNull();
      expect(burstTitle(r.burst)).toBe('Burst on book pages: 22,357 a minute at 18:59 UTC');
      expect(burstLines(r)[2]).toContain('was not read');
    });
  });
});

describe('isNewBurst', () => {
  const burst = findBurst(OUTAGE).burst;

  it('pages the first burst seen', () => {
    expect(isNewBurst(burst, null)).toBe(true);
    expect(isNewBurst(null, null)).toBe(false);
  });

  it('stays quiet when the same hour is read again', () => {
    expect(isNewBurst(burst, burst.to)).toBe(false);
  });

  it('stays quiet when the next run sees the rest of a burst that crossed the hour', () => {
    // The last run paged minutes up to 05:06; this window starts at 05:07 with the burst still going.
    expect(isNewBurst({ ...burst, from: '2026-11-24T05:07:00Z' }, '2026-11-24T05:06:00Z')).toBe(false);
  });

  it('pages a second burst later the same day', () => {
    expect(isNewBurst(findBurst(SHORT).burst, burst.to)).toBe(true);
  });
});
