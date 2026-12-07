import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/mongodb', () => ({ getReadDb: vi.fn() }));

import { socialNetwork, networkOfSource, pageviewSource } from '../../scripts/lib/pageview-source.mjs';
import { findBurstDays, burstEpisodes, weekWindows, weekSeries, changePct, median, type Burst } from '@/lib/social-desk';
import { tagLink, readUtm } from '@/lib/email-utm';

describe('socialNetwork: a grouping over pageviewSource, not a second source rule', () => {
  it('names Threads by its referrer and by the tag Threads puts on shared links', () => {
    expect(socialNetwork({ referrer: 'l.threads.com' })).toEqual({ network: 'Threads', via: 'referrer' });
    expect(socialNetwork({ referrer: 'direct', utm: { source: 'ig_text_post_permalink' } })).toEqual({ network: 'Threads', via: 'utm' });
  });

  it('lets the tag win, as pageviewSource does: an Instagram bio link opened via Telegram is Instagram', () => {
    expect(socialNetwork({ referrer: 'org.telegram.messenger', utm: { source: 'ig', medium: 'social' } })).toEqual({ network: 'Instagram', via: 'utm' });
  });

  it('uses the in-app browser only when the row has no source at all', () => {
    expect(socialNetwork({ referrer: 'direct', in_app: 'Instagram' })).toEqual({ network: 'Instagram', via: 'in_app' });
    // Came through Instagram's browser but from the Embassy site: the source is the Embassy, not Instagram.
    expect(socialNetwork({ referrer: 'embassyofthefreemind.com', in_app: 'Instagram' })).toBeNull();
    expect(socialNetwork({ referrer: 'direct', in_app: 'Google app' })).toBeNull();
    expect(socialNetwork({ referrer: 'direct' })).toBeNull();
  });

  it('agrees with pageviewSource on every row it names', () => {
    const rows = [
      { referrer: 'm.facebook.com' }, { referrer: 't.co' }, { referrer: 'worldastrologyreport.substack.com' },
      { referrer: 'google.com' }, { referrer: 'direct', utm: { source: 'Pinterest', medium: 'organic' } },
    ];
    for (const row of rows) {
      const hit = socialNetwork(row);
      expect(hit?.network ?? null).toBe(networkOfSource(pageviewSource(row).source));
    }
    expect(networkOfSource('worldastrologyreport.substack.com')).toBe('Substack');
    expect(networkOfSource('google.com')).toBeNull();
  });
});

describe('the burst rule', () => {
  const days = (start: string, values: number[]) =>
    new Map(values.map((v, i) => [new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), v]));

  it('flags a network that sends hundreds from nothing (the November Threads days)', () => {
    const perDay = days('2026-10-15', [...Array(28).fill(0), 2185, 967, 65, 28, 3]);
    const flagged = findBurstDays(perDay, '2026-11-12', '2026-11-17').map((b) => b.date);
    expect(flagged).toEqual(['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
  });

  it('does not flag an ordinary day of a busy network, or a small spike under the floor', () => {
    const busy = days('2026-10-15', [...Array(28).fill(20), 45]);
    expect(findBurstDays(busy, '2026-11-12', '2026-11-13')).toEqual([]);
    const tiny = days('2026-10-15', [...Array(28).fill(0), 20]);
    expect(findBurstDays(tiny, '2026-11-12', '2026-11-13')).toEqual([]);
  });

  it('uses the median, so one earlier burst does not hide the next', () => {
    const perDay = days('2026-10-15', [...Array(27).fill(5), 500, 60]);
    expect(findBurstDays(perDay, '2026-11-12', '2026-11-13').map((b) => b.usual)).toEqual([5]);
    expect(median([1, 3, 2])).toBe(2);
  });

  it('groups flagged days of one network into episodes, with at most one quiet day inside', () => {
    const b = (date: string, network: string, v: number) => ({ date, network, visitor_days: v } as Burst);
    const eps = burstEpisodes([b('2026-11-12', 'Threads', 2185), b('2026-11-13', 'Threads', 967), b('2026-11-15', 'Threads', 28), b('2026-11-19', 'Threads', 30), b('2026-11-13', 'YouTube', 72)]);
    const threads = eps.filter((e) => e.network === 'Threads');
    expect(threads.map((e) => [e.from, e.to, e.days, e.visitor_days])).toEqual([['2026-11-19', '2026-11-19', 1, 30], ['2026-11-12', '2026-11-15', 3, 3180]]);
    expect(threads[1].peak.date).toBe('2026-11-12');
  });
});

describe('weeks', () => {
  it('ends the latest week yesterday: on a Monday it is Monday to Sunday', () => {
    const w = weekWindows(new Date('2026-11-30T06:10:00Z'));
    expect(w[0]).toEqual({ from: '2026-11-23', to: '2026-11-30' });
    expect(w[4]).toEqual({ from: '2026-10-26', to: '2026-11-02' });
  });

  it('compares the latest week with the mean of the four before', () => {
    const weeks = weekWindows(new Date('2026-11-30T00:00:00Z'));
    const perDay = new Map([['2026-11-24', 70], ['2026-11-17', 10], ['2026-11-10', 10], ['2026-11-03', 10], ['2026-10-27', 10]]);
    const s = weekSeries(perDay, weeks);
    expect(s.weeks).toEqual([70, 10, 10, 10, 10]);
    expect(s.prior_avg).toBe(10);
    expect(s.by_day).toHaveLength(35);
    expect(changePct(s)).toBe(600);
    expect(changePct({ weeks: [5, 0, 0, 0, 0], prior_avg: 0 })).toBeNull();
  });
});

describe('tagLink', () => {
  it('builds a link whose tags the page tracker keeps', () => {
    const r = tagLink('https://sourcelibrary.org/book/picatrix?utm_source=old#p2', { source: 'instagram', medium: 'social', campaign: 'Agrippa Week 2' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.url).toBe('https://sourcelibrary.org/book/picatrix?utm_source=instagram&utm_medium=social&utm_campaign=agrippa-week-2#p2');
    expect(readUtm(new URL(r.url).search)).toEqual({ source: 'instagram', medium: 'social', campaign: 'agrippa-week-2' });
  });

  it('refuses /q/ short links, whose redirect drops the query string', () => {
    const r = tagLink('https://sourcelibrary.org/q/abc123', { source: 'instagram', medium: 'social', campaign: 'x' });
    expect(r.ok).toBe(false);
  });

  it('refuses other sites and missing campaign', () => {
    expect(tagLink('https://example.com/', { source: 'instagram', medium: 'social', campaign: 'x' }).ok).toBe(false);
    expect(tagLink('https://sourcelibrary.org/', { source: 'instagram', medium: 'social', campaign: '  ' }).ok).toBe(false);
    expect(tagLink('https://bph.sourcelibrary.org/', { source: 'threads', medium: 'post', campaign: 'x' }).ok).toBe(true);
  });
});
