/**
 * Guards for the standard audience metrics (#820).
 *
 * Each case pins one rule quoted in .claude/docs/metric-definitions.md, so a
 * change that breaks the rule fails here rather than in a funder's report:
 * Plausible's visitor (address + browser per UTC day) and visit (30 minutes
 * idle), GA4's engaged session, COUNTER 5.1's double-click rule (the first of
 * two clicks within 30 seconds is removed), its surrogate session (address +
 * browser + date + hour) for the unique counts, and the COUNTER-Robots list.
 */
import { describe, it, expect } from 'vitest';
import {
  bookAction, createStandardTally, isCounterRobot, measureVisitorDay,
} from '../../scripts/lib/standard-metrics.mjs';

const T0 = Date.UTC(2026, 10, 20, 10, 0, 0); // 2026-11-20 10:00 UTC
const s = (sec: number) => T0 + sec * 1000;
const pv = (sec: number, path: string | null) => ({ ts: s(sec), act: path ? bookAction(path) : null });

describe('bookAction: which pages are Requests', () => {
  it('reader pages, the whole-book view and editions are Requests', () => {
    expect(bookAction('/book/ars-magna/page/6ab2')).toMatchObject({ key: 'ars-magna', request: true });
    expect(bookAction('/book/ars-magna/read')).toMatchObject({ request: true });
    expect(bookAction('/book/ars-magna/edition/e1')).toMatchObject({ request: true });
  });
  it('the front page and the guide are Investigations only', () => {
    expect(bookAction('/book/ars-magna')).toMatchObject({ key: 'ars-magna', request: false });
    expect(bookAction('/book/ars-magna/guide')).toMatchObject({ request: false });
  });
  it('strips locale, provider and embed prefixes so one book counts once', () => {
    expect(bookAction('/es/book/ars-magna/page/1')).toMatchObject({ key: 'ars-magna', url: '/book/ars-magna/page/1' });
    expect(bookAction('/gallica/book/ars-magna')).toMatchObject({ key: 'ars-magna' });
    expect(bookAction('/embed/bph/book/ars-magna/page/1')).toMatchObject({ key: 'ars-magna', request: true });
  });
  it('editor tools and other pages are not book use', () => {
    expect(bookAction('/book/ars-magna/pipeline')).toBeNull();
    expect(bookAction('/collections/alchemy')).toBeNull();
    expect(bookAction('/ia/123')).toBeNull();
  });
});

describe('visits (Plausible and GA4: 30 minutes idle ends a visit)', () => {
  it('splits on a gap over 30 minutes and counts a one-page visit as a bounce', () => {
    const m = measureVisitorDay({ pv: [pv(0, '/'), pv(60, '/book/a'), pv(60 + 31 * 60, '/')], ev: [] });
    expect(m.visits).toBe(2);
    expect(m.bounces).toBe(1);
    expect(m.engaged).toBe(1); // 2 page views
    expect(m.durationSec).toBe(60); // the bounce counts as 0 s, as Plausible counts it
  });
  it('a key event makes a one-page visit engaged and not a bounce', () => {
    const m = measureVisitorDay({ pv: [pv(0, '/book/a')], ev: [{ ts: s(5), act: null }] });
    expect(m.visits).toBe(1);
    expect(m.bounces).toBe(0);
    expect(m.engaged).toBe(1);
  });
});

describe('COUNTER 5.1 double-click and unique counts', () => {
  it('the same URL twice within 30 s is one action; at 35 s it is two', () => {
    const near = measureVisitorDay({ pv: [pv(0, '/book/a/page/1'), pv(29, '/book/a/page/1')], ev: [] });
    expect(near.tir).toBe(1);
    expect(near.dropped).toBe(1);
    const far = measureVisitorDay({ pv: [pv(0, '/book/a/page/1'), pv(35, '/book/a/page/1')], ev: [] });
    expect(far.tir).toBe(2);
  });
  it('three pages of one book in one hour: 3 Total, 1 Unique Item Request', () => {
    const m = measureVisitorDay({ pv: [pv(0, '/book/a'), pv(40, '/book/a/page/1'), pv(80, '/book/a/page/2'), pv(120, '/book/a/page/3')], ev: [] });
    expect(m.tii).toBe(4);
    expect(m.tir).toBe(3);
    expect(m.uii.size).toBe(1);
    expect(m.uir.size).toBe(1);
  });
  it('the session is the hour: the same book in the next hour is a second unique request', () => {
    const m = measureVisitorDay({ pv: [pv(0, '/book/a/page/1'), pv(3600, '/book/a/page/2')], ev: [] });
    expect(m.uir.size).toBe(2);
  });
  it('a front-page view alone is an Investigation, not a Request', () => {
    const m = measureVisitorDay({ pv: [pv(0, '/book/a')], ev: [] });
    expect(m.uii.size).toBe(1);
    expect(m.uir.size).toBe(0);
  });
  it('a book reached by slug and by id counts once after resolution', () => {
    const m = measureVisitorDay(
      { pv: [pv(0, '/book/ars-magna/page/1'), pv(60, '/book/6ab2000000000000000000aa/page/2')], ev: [] },
      (k) => (k === 'ars-magna' ? '6ab2000000000000000000aa' : k),
    );
    expect(m.uir.size).toBe(1);
  });
});

describe('COUNTER-Robots list', () => {
  it('matches crawlers case-insensitively and passes a stock browser', () => {
    expect(isCounterRobot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    expect(isCounterRobot('python-requests/2.31')).toBe(true);
    expect(isCounterRobot('')).toBe(true); // `^.?$`: an empty agent is a robot
    expect(isCounterRobot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36')).toBe(false);
  });
});

describe('createStandardTally', () => {
  it('a visitor is address + browser per UTC day, and the likely tier needs a signal', async () => {
    const from = new Date(Date.UTC(2026, 10, 20)), to = new Date(Date.UTC(2026, 10, 22));
    const t = createStandardTally({ from, to });
    const desk = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
    const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    // Desktop, direct, one page on each of two days: two visitors, neither likely human.
    t.add({ timestamp: new Date(s(0)), ip: '1.2.3.0', userAgent: desk, referrer: 'direct', path: '/' });
    t.add({ timestamp: new Date(s(86400)), ip: '1.2.3.0', userAgent: desk, referrer: 'direct', path: '/' });
    // A phone reading a book: likely human.
    t.add({ timestamp: new Date(s(0)), ip: '5.6.7.0', userAgent: phone, referrer: 'direct', path: '/book/a/page/1' });
    // Outside the window: ignored. A preview host: skipped.
    t.add({ timestamp: new Date(Date.UTC(2026, 10, 22, 1)), ip: '9.9.9.0', userAgent: phone, path: '/' });
    t.add({ timestamp: new Date(s(10)), ip: '9.9.9.0', userAgent: phone, path: '/', host: 'x-dereklomas-projects.vercel.app' });
    const r = await t.result();
    expect(r.tiers.stored.visitors).toBe(3);
    expect(r.tiers.stored.visitorsPerDayMedian).toBe(2); // days of 2 and 1 visitors: median 1.5, rounded
    expect(r.tiers.likely.visitors).toBe(1);
    expect(r.tiers.likely.counter.uniqueTitleRequests).toBe(1);
    expect(r.skippedNonPublicRows).toBe(1);
  });
});
