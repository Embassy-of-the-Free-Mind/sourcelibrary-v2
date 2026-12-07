/**
 * The edge crawl detector must not page on Cloudflare's sampling.
 *
 * Cloudflare's request counts are estimates: each logged row stands for
 * `sampleInterval` requests, and one answer mixes rows at 1, 10, 100, 1,000 and
 * 10,000. On 2026-11-19 the detector paged "10,000 book pages in 1h" twice, for
 * five home connections. Each was one logged request weighted 10,000; re-asked
 * at full resolution the next morning they had made 1 to 5 requests in six hours.
 *
 * The fixtures are those rows, and the same morning's real crawl (a search
 * crawler at about 3,000 pages an hour) as the control that must still fire.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs worker, no types
import { MIN_SAMPLED_REQUESTS, alertChange, findCrawlers } from '../../scripts/workers/edge-crawl-alert.mjs';

type Row = { count: number; avg?: { sampleInterval: number }; dimensions: Record<string, string> };
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const row = (clientIP: string, clientAsn: string, count: number, sampleInterval: number | null, userAgent = MAC_CHROME, securityAction = 'skip'): Row => ({
  count,
  ...(sampleInterval === null ? {} : { avg: { sampleInterval } }),
  dimensions: { clientIP, clientAsn, clientASNDescription: `net-${clientAsn}`, clientCountryName: 'XX', userAgent, securityAction },
});

// 2026-11-19 22:07–23:07 UTC, as the detector received them: one logged request each.
// The networks are the real ones; the addresses are documentation addresses,
// because these were readers and this repo is mirrored publicly.
const ARTIFACTS = [
  row('192.0.2.1', '8881', 10000, 10000),
  row('192.0.2.2', '48101', 10000, 10000, MAC_CHROME, 'unknown'),
  row('192.0.2.3', '12322', 10000, 10000),
  row('192.0.2.4', '36925', 10000, 10000),
];
// The crawl running the same night: ~3,000 pages an hour, sampled 1 in 10.
const REAL = row('203.0.113.9', '18779', 3035, 10.7, 'Mozilla/5.0 (compatible; SomeSearchBot/1.0)');

describe('findCrawlers and Cloudflare sampling', () => {
  it('marks an estimate that rests on one logged request as thin', () => {
    const found = findCrawlers({ byAddress: ARTIFACTS, byAgent: ARTIFACTS });
    // Both groupings see each of the four: none may be reported as a crawler.
    expect(found).toHaveLength(8);
    expect(found.every((a: { thin: boolean; sampled: number }) => a.thin && a.sampled === 1)).toBe(true);
  });

  it('still reports a real crawl in the same answer', () => {
    const found = findCrawlers({ byAddress: [...ARTIFACTS, REAL], byAgent: [REAL] });
    const firm = found.filter((a: { thin: boolean }) => !a.thin);
    expect(firm.map((a: { kind: string; key: string }) => `${a.kind}:${a.key}`)).toEqual(['address:203.0.113.9', 'agent:AS18779|Mozilla/5.0 (compatible; SomeSearchBot/1.0)']);
    expect(firm[0].sampled).toBe(284);
  });

  it('adds up the logged requests of one client across rows', () => {
    // Two coarse rows are 2 logged requests, still thin; five reach the bar.
    const two = [row('198.51.100.7', '64500', 1000, 1000), row('198.51.100.7', '64500', 1000, 1000, MAC_CHROME, 'unknown')];
    expect(findCrawlers({ byAddress: two, byAgent: [] })).toMatchObject([{ count: 2000, sampled: 2, thin: true }]);
    const five = Array.from({ length: MIN_SAMPLED_REQUESTS }, () => row('198.51.100.7', '64500', 1000, 1000));
    expect(findCrawlers({ byAddress: five, byAgent: [] })).toMatchObject([{ count: 5000, sampled: 5, thin: false }]);
  });

  it('takes a row with no sample interval as one row per request', () => {
    // Why this is right: an unsampled answer is exact, so the count is the evidence.
    expect(findCrawlers({ byAddress: [row('198.51.100.8', '64500', 1600, null)], byAgent: [] })).toMatchObject([{ count: 1600, sampled: 1600, thin: false }]);
  });

  it('pages a firm client once, and never a thin one', () => {
    const found = findCrawlers({ byAddress: [...ARTIFACTS, REAL], byAgent: [] });
    const first = alertChange(found, []);
    expect(first.fresh.map((a: { key: string }) => a.key)).toEqual(['203.0.113.9']);
    expect(first.keys).toEqual(['203.0.113.9']);
    expect(alertChange(found, first.keys).fresh).toEqual([]);
  });

  it('keeps a known crawler through an hour when it is only seen coarsely', () => {
    // The same crawl, one hour sampled 1 in 1,000: 3 logged requests, so thin.
    const coarse = findCrawlers({ byAddress: [row('203.0.113.9', '18779', 3000, 1000)], byAgent: [] });
    expect(coarse).toMatchObject([{ thin: true }]);
    const during = alertChange(coarse, ['203.0.113.9']);
    expect(during).toEqual({ fresh: [], keys: ['203.0.113.9'] });
    // Next hour it is seen finely again: remembered, so no second page.
    const after = alertChange(findCrawlers({ byAddress: [REAL], byAgent: [] }), during.keys);
    expect(after.fresh).toEqual([]);
    // A thin client nobody had flagged is not remembered at all.
    expect(alertChange(coarse, []).keys).toEqual([]);
  });

  it('asks Cloudflare for the sample interval in every grouping', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../scripts/workers/edge-crawl-alert.mjs', import.meta.url), 'utf8');
    // By address, by agent, and per minute (the burst measure, edge-crawl-burst.test.ts).
    expect(src.match(/count avg \{ sampleInterval \} dimensions/g)).toHaveLength(3);
  });
});
