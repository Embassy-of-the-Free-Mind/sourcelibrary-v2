// #444: the daily check that the ntfy alarm topic refuses anonymous posts and reads.
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs script
import { classify, verdict } from '../../scripts/audit/ntfy-topic-locked.mjs';

const NOW = new Date('2026-11-20T06:00:00Z');

describe('classify', () => {
  it('401/403 refused; 200 and 400 (past the access check) accepted; anything else unknown', () => {
    expect(classify(403)).toBe('refused');
    expect(classify(401)).toBe('refused');
    expect(classify(200)).toBe('accepted');
    expect(classify(400)).toBe('accepted');
    expect(classify(0)).toBe('unknown');
    expect(classify(429)).toBe('unknown');
    expect(classify(502)).toBe('unknown');
  });
});

describe('verdict', () => {
  it('open and never locked: NOT LOCKED, exit 0, no page', () => {
    const v = verdict({ post: 'accepted', read: 'accepted' }, {}, NOW);
    expect(v).toMatchObject({ verdict: 'NOT LOCKED', exit: 0, page: null });
  });

  it('first LOCKED records it and sends one low page; the next LOCKED is silent', () => {
    const a = verdict({ post: 'refused', read: 'refused' }, {}, NOW);
    expect(a).toMatchObject({ verdict: 'LOCKED', exit: 0 });
    expect(a.page.Priority).toBe('low');
    expect(a.state.locked_since).toBe(NOW.toISOString());
    const b = verdict({ post: 'refused', read: 'refused' }, a.state, new Date('2026-11-21T06:00:00Z'));
    expect(b.page).toBeNull();
    expect(b.state.locked_since).toBe(NOW.toISOString());
  });

  it('open after locked: OPEN AGAIN, exit 1, a high page, again only after a day', () => {
    const locked = { locked_since: '2026-11-18T06:00:00Z' };
    const a = verdict({ post: 'accepted', read: 'refused' }, locked, NOW);
    expect(a).toMatchObject({ verdict: 'OPEN AGAIN', exit: 1, what: 'post' });
    expect(a.page.Priority).toBe('high');
    const b = verdict({ post: 'accepted', read: 'refused' }, a.state, new Date('2026-11-20T18:00:00Z'));
    expect(b.page).toBeNull();
    const c = verdict({ post: 'accepted', read: 'refused' }, a.state, new Date('2026-11-21T06:00:00Z'));
    expect(c.page.Priority).toBe('high');
  });

  it('locked again after an open spell says so (low)', () => {
    const v = verdict({ post: 'refused', read: 'refused' }, { locked_since: '2026-11-18T06:00:00Z', open_paged_at: '2026-11-19T06:00:00Z' }, NOW);
    expect(v.page.Priority).toBe('low');
    expect(v.state.open_paged_at).toBeNull();
  });

  it('a failed probe is UNKNOWN and changes nothing', () => {
    const st = { locked_since: '2026-11-18T06:00:00Z' };
    const v = verdict({ post: 'unknown', read: 'refused' }, st, NOW);
    expect(v).toMatchObject({ verdict: 'UNKNOWN', exit: 2, page: null, state: st });
  });
});
