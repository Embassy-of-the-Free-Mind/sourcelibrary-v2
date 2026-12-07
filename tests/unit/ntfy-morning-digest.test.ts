import { describe, it, expect } from 'vitest';
import {
  classifyNtfy, recentDecisions, stuckJobs, nearCap, formatDigest, issueUrl, MAX_BODY_LINES,
  untriagedDecisions, splitBoxes,
} from '../../scripts/maintenance/ntfy-morning-digest.mjs';

/**
 * The morning digest (#6181; silent at min since #1431, the brief is the message with sound). These pin the two
 * promises that make it trustworthy: an unreadable source is SAID ("unreadable"), never silently
 * left out (an absent line reads as "all clear"), and the body never exceeds 15 lines.
 */
const msg = (title: string, time = 1000) => JSON.stringify({ event: 'message', time, title });

describe('classifyNtfy', () => {
  it('buckets job outcomes and decision pages from the topic history', () => {
    const out = classifyNtfy([
      JSON.stringify({ event: 'open', time: 1 }),
      msg('Job done + landed: a (hetzner)', 500),
      msg('Job finished but did NOT land: b (cloudlayer)'),
      msg('Job GAVE UP: c (hetzner)'),
      msg('Job done, report not found: d (gex45)'),
      msg('Job a: 2 decision(s) for Derek'),
      msg('Source Library DOWN'),
      'not json',
    ].join('\n'));
    expect(out.landed).toEqual(['a (hetzner)']);
    expect(out.notLanded).toEqual(['b (cloudlayer)', 'c (hetzner)', 'd (gex45)']);
    expect(out.decisions).toEqual([{ name: 'a', n: 2 }]);
    expect(out.total).toBe(6);
    expect(out.since).toBe(500);
  });
});

describe('helpers', () => {
  it('recentDecisions keeps rows on/after the day, newest first', () => {
    const rows = recentDecisions('2026-10-05 | old | DECISION: x\n2026-10-06 | j1 | DECISION: q1 (#5729)\n2026-10-07 | j2 | DECISION: q2', '2026-10-06');
    expect(rows.map((r) => r.job)).toEqual(['j2', 'j1']);
  });
  it('stuckJobs flags stale LIVE heartbeats and DIED, not fresh LIVE or DONE', () => {
    expect(stuckJobs('LIVE    a  hb=3m  :: x\nLIVE    b  hb=40m  :: y\nDIED    c  hb=90m  :: z\nDONE    d  2026')).toEqual(['b (LIVE, heartbeat 40m old)', 'c (DIED)']);
  });
  it('nearCap lists 90–99 % envelopes only', () => {
    expect(nearCap([
      { tag: 'a', budget_usd: 10, spent_usd: 9.5 },
      { tag: 'b', budget_usd: 10, spent_usd: 12 },
      { tag: 'c', budget_usd: 10, spent_usd: 2 },
    ])).toEqual(['a 95% ($9.50/$10.00)']);
  });
  it('untriagedDecisions counts unmarked rows from the marking start on, and the ones over 7 days old (#8551)', () => {
    const text = [
      '2026-10-10 | pre | DECISION: before marking began (#1)',
      '[TRIAGED 2026-11-11 #8551] DEREK (card on #8551) 2026-11-01 | a | DECISION: marked (#2)',
      '[DECIDED 2026-11-02 Derek: YES] 2026-11-01 | b | DECISION: decided (#3)',
      '2026-11-01 | c | DECISION: old and unmarked (#4)',
      '2026-11-10 | d | DECISION: new and unmarked (#5)',
      '2026-11-10 | d | TAKEN: not a decision',
    ].join('\n');
    expect(untriagedDecisions(text, '2026-11-11')).toEqual({ total: 2, old: 1 });
  });
  it('splitBoxes splits `box.sh others decisions` by its == headers', () => {
    const out = splitBoxes('== gex45\n2026-11-10 | a | DECISION: x\n== l7a\n');
    expect(out.gex45).toContain('DECISION: x');
    expect(out.l7a.trim()).toBe('');
  });
  it('issueUrl links a bare #N to v3 from 2026-11-12, says v2/v3 when the row does, and leaves an older bare #N unlinked (#1431)', () => {
    const v2 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/issues/';
    const v3 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/issues/';
    // The three rows of 2026-12-03, which all opened the wrong (v2) issue.
    expect(issueUrl('Buy a second 20 TiB Hetzner Storage Box? — default: not yet (#1613)', '2026-12-02')).toBe(`${v3}1613`);
    // The trailing ref is the row's own, not an issue it mentions on the way.
    expect(issueUrl('Plan lite>opus, as #380 did for arabic-lite? — default: yes (#1409)', '2026-12-02')).toBe(`${v3}1409`);
    expect(issueUrl('default: yes (#5729)', '2026-10-06')).toBeNull();
    expect(issueUrl('default: yes (#5729)')).toBeNull();
    expect(issueUrl('default: yes (v2#5729)', '2026-12-02')).toBe(`${v2}5729`);
    expect(issueUrl('default: yes (v3 #90)', '2026-10-06')).toBe(`${v3}90`);
    expect(issueUrl('no ref', '2026-12-02')).toBeNull();
  });
});

describe('formatDigest', () => {
  it('says "unreadable" for every source that failed, and still produces a digest', () => {
    const e = { error: 'boom' };
    const body = formatDigest({ yesterday: '2026-10-06', ntfy: e, spend: e, spendDaily: e, decisions: e, untriaged: e, stuck: e, waiters: e, holds: e });
    for (const label of ['Jobs overnight', 'Spend 2026-10-06', 'Spend check', 'Decisions', 'Untriaged decisions', 'Stuck', 'tier:hold PRs']) {
      expect(body).toContain(`${label}: unreadable (boom)`);
    }
  });
  it('never exceeds 15 body lines', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ day: '2026-10-07', job: `j${i}`, text: 'q' }));
    const body = formatDigest({
      yesterday: '2026-10-06', ntfyFrom: '18:00Z',
      ntfy: { landed: ['a'], notLanded: ['b'], decisions: [{ name: 'a', n: 1 }], since: 1, total: 3 },
      spend: { usd: 12, dial: 'dial $5/day outside envelopes' }, spendDaily: { day: '2026-10-05', line: 'spend check: PASS', nearCap: ['x 95%'] },
      decisions: { sinceDay: '2026-10-06', rows: many },
      untriaged: { boxes: { main: { total: 3, old: 1 }, l7a: { error: 'unreachable' } } }, stuck: { items: ['s'] }, waiters: ['w.sh'], holds: [{ number: 1 }],
    });
    expect(body.split('\n').length).toBeLessThanOrEqual(MAX_BODY_LINES);
    expect(body).toContain('Untriaged decisions: 3 (1 over 7 days) · main 3, l7a ?');
  });
  it('prints the edge-cache line when given, and says unreadable when its read failed (#1051)', () => {
    const base = { yesterday: '2026-11-25', ntfy: { error: 'x' }, spend: { error: 'x' }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, untriaged: { error: 'x' }, stuck: { error: 'x' }, waiters: [], holds: { error: 'x' } };
    expect(formatDigest({ ...base, edgeCache: { line: 'Edge cache 2026-11-25: book pages 14.8% from cache' } })).toContain('Edge cache 2026-11-25: book pages 14.8%');
    expect(formatDigest({ ...base, edgeCache: { error: 'no db' } })).toContain('Edge cache: unreadable (no db)');
    expect(formatDigest(base)).not.toContain('Edge cache');
  });
  it('prints the feedback line when given, and says unreadable when its read failed (#1286)', () => {
    const base = { yesterday: '2026-11-28', ntfy: { error: 'x' }, spend: { error: 'x' }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, untriaged: { error: 'x' }, stuck: { error: 'x' }, waiters: [], holds: { error: 'x' } };
    const line = 'feedback: 36 untriaged >48h · 2 replies waiting for you → https://sourcelibrary.org/admin/feedback';
    expect(formatDigest({ ...base, feedback: { line } })).toContain(line);
    expect(formatDigest({ ...base, feedback: { error: 'no db' } })).toContain('Feedback: unreadable (no db)');
    expect(formatDigest(base)).not.toContain('feedback:');
  });
});
