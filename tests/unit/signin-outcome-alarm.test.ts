import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs script, no types
import { T, quietDoor, providerDown, stuckErrors, evaluate, step, stepUnreadable, readAgainPage, replay, applyDrop } from '../../scripts/audit/signin-outcome-alarm.mjs';

// Fixture rows only: synthetic times, keys like "k1" (no address, no browser string, no email).
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-11-24T15:00:00Z'); // a Tuesday afternoon

type Signin = { t: number; provider: string; key?: string };
type Err = { t: number; key: string; human: boolean };
type Link = { t: number; key: string };

/** One sign-in every `everyMin` minutes, alternating providers, for 8 days up to `to`, skipping UTC hours in `quietHours`. */
function steady(to = NOW, everyMin = 10, quietHours: number[] = [], providers = ['google', 'nodemailer']): Signin[] {
  const out: Signin[] = [];
  let i = 0;
  for (let t = to - 8 * DAY; t < to; t += everyMin * MIN) {
    if (quietHours.includes(new Date(t).getUTCHours())) continue;
    out.push({ t, provider: providers[i++ % providers.length] });
  }
  return out;
}
const without = (rows: Signin[], from: number, to: number, provider?: string) =>
  rows.filter((s) => !(s.t >= from && s.t < to && (!provider || s.provider === provider)));

describe('rule 1, quiet door', () => {
  it('fires when nobody got in for 90 minutes of a busy afternoon', () => {
    const r = quietDoor(without(steady(), NOW - 100 * MIN, NOW), NOW);
    expect(r).toMatchObject({ bad: true, armed: true, windowMin: 90, n: 0 });
    expect(r.baseline).toBeGreaterThanOrEqual(T.quiet.expect);
  });
  it('does not fire on a normal afternoon', () => {
    expect(quietDoor(steady(), NOW).bad).toBe(false);
  });
  it('a night with its normal zero does not fire', () => {
    // Every night 00:00-06:59 UTC has no sign-ins at all, on all 8 days: tonight's zero is the usual zero.
    const night = Date.parse('2026-11-24T05:00:00Z');
    const r = quietDoor(steady(night, 10, [0, 1, 2, 3, 4, 5, 6]), night);
    expect(r.bad).toBe(false);
    expect(r.armed).toBe(false);
  });
  it('a thinner hour is judged on a longer silence, not skipped', () => {
    // One sign-in every 30 min: 3 in 90 min, 8 only by 4 h.
    const rows = steady(NOW, 30);
    expect(quietDoor(without(rows, NOW - 100 * MIN, NOW), NOW).bad).toBe(false); // 100 min of silence is normal here
    const r = quietDoor(without(rows, NOW - 5 * HOUR, NOW), NOW);
    expect(r).toMatchObject({ bad: true, windowMin: 240 });
  });
});

describe('rule 2, one way in stopped', () => {
  it('fires when Google is silent for 3 h while email sign-ins go through', () => {
    const r = providerDown(without(steady(), NOW - 3 * HOUR - MIN, NOW, 'google'), NOW, T.provider, []);
    expect(r.bad).toBe(true);
    expect(r.down).toEqual(['google']);
  });
  it('does not fire for Google when email is silent too (rule 1 owns a total outage)', () => {
    expect(providerDown(without(steady(), NOW - 3 * HOUR - MIN, NOW), NOW, T.provider, []).down).not.toContain('google');
  });
  it('fires for email when 5 readers were sent a link in 3 h and none signed in with one', () => {
    const rows = without(steady(), NOW - 3 * HOUR - MIN, NOW, 'nodemailer');
    const links: Link[] = [1, 2, 3, 4, 5].map((i) => ({ t: NOW - (30 + i * 20) * MIN, key: `k${i}` }));
    const r = providerDown(rows, NOW, T.provider, links);
    expect(r.down).toEqual(['nodemailer']);
    expect(r.per.nodemailer.linkReaders).toBe(5);
  });
  it('an email lull with no links asked for does not fire', () => {
    const rows = without(steady(), NOW - 3 * HOUR - MIN, NOW, 'nodemailer');
    expect(providerDown(rows, NOW, T.provider, []).bad).toBe(false);
    // and one reader asking five times is one reader
    const links: Link[] = [1, 2, 3, 4, 5].map((i) => ({ t: NOW - (30 + i * 20) * MIN, key: 'k1' }));
    expect(providerDown(rows, NOW, T.provider, links).bad).toBe(false);
  });
  it('a link sent in the last 15 minutes is not yet counted as unused', () => {
    const rows = without(steady(), NOW - 3 * HOUR - MIN, NOW, 'nodemailer');
    const links: Link[] = [1, 2, 3, 4, 5].map((i) => ({ t: NOW - i * 2 * MIN, key: `k${i}` }));
    expect(providerDown(rows, NOW, T.provider, links).bad).toBe(false);
  });
});

describe('rule 3, errors that stick', () => {
  const hourStart = NOW - 90 * MIN; // the judged hour is [now - 90 min, now - 30 min)
  const errs = (n: number, human = true, key = (i: number) => `k${i}`): Err[] =>
    Array.from({ length: n }, (_, i) => ({ t: hourStart + (i + 1) * 5 * MIN, key: key(i), human }));

  it('fires on 5 readers who hit the error page and did not get in', () => {
    expect(stuckErrors(errs(5), [], NOW)).toMatchObject({ bad: true, stuck: 5, people: 5, visits: 5 });
  });
  it('does not fire on 4', () => {
    expect(stuckErrors(errs(4), [], NOW).bad).toBe(false);
  });
  it('a reader who signed in within 30 minutes after, or in the hour before, is not stuck', () => {
    const e = errs(5);
    const signins: Signin[] = [
      { t: e[0].t + 20 * MIN, provider: 'google', key: 'k0' }, // got in after the error
      { t: e[1].t - 40 * MIN, provider: 'google', key: 'k1' }, // was already in (Back onto the callback)
      { t: e[2].t + 45 * MIN, provider: 'google', key: 'k2' }, // too late: still stuck
    ];
    expect(stuckErrors(e, signins, NOW)).toMatchObject({ bad: false, stuck: 3 });
  });
  it('a bot-only burst does not fire', () => {
    expect(stuckErrors(errs(20, false), [], NOW)).toMatchObject({ bad: false, visits: 0 });
  });
  it('one reader landing five times is one reader', () => {
    expect(stuckErrors(errs(5, true, () => 'k1'), [], NOW)).toMatchObject({ bad: false, stuck: 1, visits: 5 });
  });
  it('errors from the last 30 minutes wait for their turn', () => {
    const fresh: Err[] = Array.from({ length: 6 }, (_, i) => ({ t: NOW - (i + 1) * 4 * MIN, key: `k${i}`, human: true }));
    expect(stuckErrors(fresh, [], NOW).bad).toBe(false);
  });
});

describe('paging: once when it starts, once when it clears', () => {
  const bad = evaluate({ signins: without(steady(), NOW - 100 * MIN, NOW), errors: [], links: [] }, NOW);
  const good = evaluate({ signins: steady(), errors: [], links: [] }, NOW);

  it('pages high on the first bad run, then stays quiet while bad', () => {
    const a = step({}, bad, NOW);
    expect(a.pages.map((p: { rule: string; up: boolean; priority: string }) => [p.rule, p.up, p.priority])).toEqual([['quiet', true, 'high']]);
    expect(a.pages[0].title).toMatch(/no reader has got in for 90 min/);
    const b = step(a.state, bad, NOW + 15 * MIN);
    expect(b.pages).toEqual([]);
  });
  it('clears after two good runs in a row; one good run in between keeps it up', () => {
    let s = step({}, bad, NOW).state;
    let r = step(s, good, NOW + 15 * MIN);
    expect(r.pages).toEqual([]);
    r = step(r.state, bad, NOW + 30 * MIN); // bad again: pending reset, no new page
    expect(r.pages).toEqual([]);
    r = step(r.state, good, NOW + 45 * MIN);
    expect(r.pages).toEqual([]);
    r = step(r.state, good, NOW + 60 * MIN);
    expect(r.pages.map((p: { rule: string; up: boolean }) => [p.rule, p.up])).toEqual([['quiet', false]]);
    expect(r.pages[0].body).toMatch(/Started 2026-11-24 15:00 UTC/);
    s = r.state;
    expect(s.rules.quiet.bad).toBe(false);
  });
  it('a quiet door that stops being armed (still zero sign-ins) holds instead of paging "getting in again"', () => {
    const a = step({}, bad, NOW);
    const unarmed = { ...good, quiet: { bad: false, armed: false, windowMin: 360, n: 0, baseline: 2 } };
    let r = step(a.state, unarmed, NOW + 15 * MIN);
    r = step(r.state, unarmed, NOW + 30 * MIN);
    r = step(r.state, unarmed, NOW + 45 * MIN);
    expect(r.pages).toEqual([]);
    expect(r.state.rules.quiet.bad).toBe(true);
  });
  it('a Google outage clears only on a Google sign-in, not when email drops under its floor', () => {
    const per = (g: number, e: number) => ({ google: { n: g, baseline: 20 }, nodemailer: { n: e, baseline: 10, linkReaders: 0 } });
    const down = { ...good, provider: { bad: true, down: ['google'], per: per(0, 6) } };
    const a = step({}, down, NOW);
    expect(a.pages.map((p: { rule: string }) => p.rule)).toContain('provider');
    const nightZero = { ...good, provider: { bad: false, down: [], per: per(0, 1) } };
    let r = step(a.state, nightZero, NOW + 15 * MIN);
    r = step(r.state, nightZero, NOW + 30 * MIN);
    expect(r.pages).toEqual([]);
    expect(r.state.rules.provider).toMatchObject({ bad: true, down: ['google'] });
    const back = { ...good, provider: { bad: false, down: [], per: per(2, 1) } };
    r = step(r.state, back, NOW + 45 * MIN);
    r = step(r.state, back, NOW + 60 * MIN);
    expect(r.pages.map((p: { rule: string; up: boolean }) => [p.rule, p.up])).toEqual([['provider', false]]);
  });
});

describe('could not read is loud, once', () => {
  it('pages on the third failed run in a row, not before or after, and says when it reads again', () => {
    let s: object = { rules: { quiet: { bad: true, pending: 0 } } };
    const pages: number[] = [];
    for (let i = 0; i < 5; i++) { const r = stepUnreadable(s, 'timeout', NOW + i * 15 * MIN); s = r.state; pages.push(r.pages.length); }
    expect(pages).toEqual([0, 0, 1, 0, 0]);
    expect((s as { rules: { quiet: { bad: boolean } } }).rules.quiet.bad).toBe(true); // rules keep their state
    expect(readAgainPage(s)?.title).toMatch(/reads again/);
    expect(readAgainPage({ unreadable: 1 })).toBeNull();
  });
});

describe('replay and the synthetic outage', () => {
  it('a 4 h Google outage on a busy afternoon pages within 3 h and clears after it ends', () => {
    const rows = { signins: steady(NOW + 6 * HOUR), errors: [], links: [] };
    const dropped = applyDrop(rows, 'google@2026-11-24T13:00:00Z+4h');
    const pages = replay(dropped, NOW - 4 * HOUR, NOW + 6 * HOUR);
    const up = pages.find((p: { rule: string; up: boolean }) => p.rule === 'provider' && p.up);
    expect(up).toBeTruthy();
    expect((up.at - dropped.drop.from) / MIN).toBeLessThanOrEqual(180);
    expect(pages.some((p: { rule: string; up: boolean; at: number }) => p.rule === 'provider' && !p.up && p.at > dropped.drop.to)).toBe(true);
    expect(replay(rows, NOW - 4 * HOUR, NOW + 6 * HOUR)).toEqual([]); // the same days without the drop: silent
  });
  it('refuses a malformed --drop', () => {
    expect(() => applyDrop({ signins: [] }, 'google')).toThrow(/provider@ISO\+Nh/);
  });
});
