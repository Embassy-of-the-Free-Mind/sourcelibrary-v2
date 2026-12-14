/**
 * Looking forward (v3 #1488, 2026-12-12): per Claude account, the forecast unused at reset past Derek's reserve, and
 * the 72 h / 24 h alert. Positive controls: a series with a known pace must give exactly that forecast; an account the
 * recorder has no reading for must come out NOT MEASURED, never be left out.
 */
import { describe, it, expect } from 'vitest';
import {
  forecastOf, forwardLines, forwardBlock, alertStageOf, alertsDue, alertMessage, replayAlerts, causeOf, doingOf,
  CLAUDE_ACCOUNTS, RESERVE_PCT,
// @ts-expect-error — plain .mjs helper, no types
} from '../../scripts/lib/subscription-waste.mjs';
// @ts-expect-error — plain .mjs helper, no types
import { laptopRows } from '../../scripts/maintenance/subscription-waste-report.mjs';

const H = 3600e3;
const NOW = Date.parse('2026-12-12T21:00:00Z');
const at = (h: number) => new Date(NOW + h * H).toISOString();
const row = (account: string, h: number, remaining: number, resetH: number, status = 'ok') =>
  ({ t: at(h), meter: 'claude', account, bucket: 'weekly_all:all', remaining_pct: remaining, resets_at: at(resetH), status, source: 'test' });

/** Reads every hour from `fromH` to 0, remaining falling `perDay` a day from `startLeft`, reset at `resetH`. */
function series(account: string, { fromH = -48, startLeft = 79, perDay = 1.5, resetH = 62 } = {}) {
  const out = [];
  for (let h = fromH; h <= 0; h++) out.push(row(account, h, Math.round((startLeft - (perDay * (h - fromH)) / 24) * 100) / 100, resetH));
  return out;
}

describe('forecastOf', () => {
  it('a known pace gives exactly that forecast', () => {
    // 76 left, 3/day over 48 h, 62 h to reset: 76 − 3 × 62/24 = 68.25 left, 58.25 past the reserve
    const f = forecastOf(series('a@x.org', { startLeft: 82, perDay: 3 }), { now: NOW });
    expect(f.status).toBe('ok');
    expect(f.left_pct).toBe(76);
    expect(f.pace_pct_per_day).toBe(3);
    expect(f.hours_left).toBe(62);
    expect(f.forecast_left_pct).toBeCloseTo(68.3, 1);
    expect(f.forecast_lost_pct).toBeCloseTo(68.3 - RESERVE_PCT, 1);
  });
  it('a pace that spends it all forecasts no loss', () => {
    const f = forecastOf(series('a@x.org', { startLeft: 40, perDay: 15, resetH: 60 }), { now: NOW });
    expect(f.forecast_left_pct).toBe(0);
    expect(f.forecast_lost_pct).toBe(0);
  });
  it('under 6 h of reading: pace unknown, never guessed', () => {
    const f = forecastOf(series('a@x.org', { fromH: -3 }), { now: NOW });
    expect(f.pace_pct_per_day).toBeNull();
    expect(alertStageOf(f)).toBeNull();
  });
  it('the pace is measured inside this window only, not across the reset', () => {
    const old = [row('a@x.org', -40, 5, -30), row('a@x.org', -31, 3, -30)];
    const cur = [row('a@x.org', -29, 100, 138), row('a@x.org', -20, 99, 138), row('a@x.org', 0, 97, 138)];
    const f = forecastOf([...old, ...cur], { now: NOW });
    expect(f.pace_span_h).toBe(29);
    expect(f.pace_pct_per_day).toBeCloseTo(2.5, 1);
  });
  it('a stale read is said and not alerted on', () => {
    const f = forecastOf(series('a@x.org', { fromH: -60 }).filter((r) => Date.parse(r.t) <= NOW - 5 * H), { now: NOW });
    expect(f.status).toBe('stale');
    expect(alertStageOf({ ...f, hours_left: 20 })).toBeNull();
  });
  it('blind rows are not readings', () => {
    expect(forecastOf([row('a@x.org', 0, 50, 10, 'blind')], { now: NOW }).status).toBe('not-measured');
  });
});

describe('forwardLines', () => {
  it('every known account has a line; one the recorder lacks is NOT MEASURED', () => {
    const rows = series('team@sourcelibrary.org');
    const lines = forwardLines(rows, { now: NOW, known: ['other@x.org'], ctx: { translate_pages: 100 } });
    const by = Object.fromEntries(lines.map((l: { account: string }) => [l.account, l]));
    for (const a of CLAUDE_ACCOUNTS) expect(by[a.account]).toBeTruthy();
    expect(by['other@x.org'].status).toBe('not-measured');
    expect(by['security@sourcelibrary.org'].status).toBe('not-measured');
    expect(by['security@sourcelibrary.org'].text).toMatch(/NOT MEASURED.*no box holds/);
    expect(by['team@sourcelibrary.org'].status).toBe('ok');
    const block = forwardBlock(lines, { translate_pages: 100 });
    expect(block).toMatch(/NOT MEASURED: .*SEC/);
    // labels only: no address goes to a topic
    expect(block).not.toMatch(/@/);
  });
  it('a Max 5x account weighs a quarter of a 20x one', () => {
    const lines = forwardLines(series('security@sourcelibrary.org', { startLeft: 82, perDay: 3, resetH: 30 }), { now: NOW });
    const sec = lines.find((l: { account: string }) => l.account === 'security@sourcelibrary.org');
    expect(sec.weight).toBe(0.25);
    expect(sec.lost_20x_pts).toBeCloseTo(sec.forecast_lost_pct / 4, 1);
    // ~62 pts of a 5x week is ~15.5 of a 20x: just over the line
    expect(sec.alert_stage).toBe(72);
  });
});

describe('alerts', () => {
  const line = (hours_left: number, lost: number, extra = {}) => ({ account: 'a@x.org', label: 'A', plan: 'max20', status: 'ok', pace_pct_per_day: 2, hours_left, forecast_lost_pct: lost, resets_at: '2026-12-15T14:00:00.000Z', ...extra });
  it('silent on course, at 72 h and at 24 h when the loss is over 15', () => {
    expect(alertStageOf(line(80, 40))).toBeNull();
    expect(alertStageOf(line(70, 15))).toBeNull();
    expect(alertStageOf(line(70, 16))).toBe(72);
    expect(alertStageOf(line(20, 16))).toBe(24);
  });
  it('at most two per account per week, the 24 h one covering a missed 72 h', () => {
    let sent = {};
    const send = (l: object) => { const d = alertsDue([{ ...l, alert_stage: alertStageOf(l) }], sent, { now: NOW }); sent = d.sent; return d.send.map((x: { stage: number }) => x.stage); };
    expect(send(line(70, 30))).toEqual([72]);
    expect(send(line(60, 30))).toEqual([]);
    expect(send(line(23, 30))).toEqual([24]);
    expect(send(line(5, 30))).toEqual([]);
    // the reported reset drifting across an hour boundary is the same week
    expect(send(line(4, 30, { resets_at: '2026-12-15T13:59:59.300Z' }))).toEqual([]);
    sent = {};
    expect(send(line(20, 30))).toEqual([24]);
    expect(send(line(10, 30))).toEqual([]);
  });
  it('the message names the account by label, the loss, the cause and what is being done', () => {
    const l: Record<string, unknown> = { ...line(50, 31), left_pct: 55, forecast_left_pct: 41, pace_span_h: 48, weight: 1, box: 'l7a', used_pct: 45 };
    l.cause = causeOf(l, { translate_pages: 0 });
    l.doing = doingOf(l, { translate_pages: 0 });
    const m = alertMessage({ stage: 72, line: l }, { test: true });
    expect(m.title).toMatch(/^TEST Claude A: ~31 pts/);
    expect(m.body).toMatch(/Cause: no translation work lined up/);
    expect(m.body).toMatch(/Being done: /);
    expect(`${m.title}${m.body}`).not.toMatch(/@/);
  });
});

describe('replay', () => {
  it('fires before a window that ends with a big loss, and not before one that is spent', () => {
    const rows = [];
    // idle account: 80 left, 1/day, resets in 100 h → loses ~66 past the reserve
    for (let h = -100; h <= 100; h++) rows.push(row('idle@x.org', h, 80 - (h + 100) / 24, 100));
    rows.push(row('idle@x.org', 100.1, 100, 268));
    // busy account: spends 10/day, ends near 0
    for (let h = -100; h <= 100; h++) rows.push(row('busy@x.org', h, Math.max(0, 85 - (10 * (h + 100)) / 24), 100));
    rows.push(row('busy@x.org', 100.1, 100, 268));
    const r = replayAlerts(rows, { from: NOW - 100 * H, to: NOW + 101 * H });
    expect(r.fired.filter((f: { account: string }) => f.account === 'idle@x.org').map((f: { stage: number }) => f.stage)).toEqual([72, 24]);
    expect(r.fired.filter((f: { account: string }) => f.account === 'busy@x.org')).toEqual([]);
    const idle = r.windows.find((w: { account: string }) => w.account === 'idle@x.org');
    expect(idle.alerts.length).toBe(2);
  });
});

describe('laptop share', () => {
  const laptop = { checked_at: '2026-12-12T20:00:00Z', accounts: [
    { email: 'security@sourcelibrary.org', ok: true, checked_at: '2026-12-12T19:50:00Z', limits: [{ key: 'weekly_all:all', percent: 40, resets_at: '2026-12-15T09:00:00Z' }] },
    { email: 'team@sourcelibrary.org', ok: true, checked_at: '2026-12-12T19:50:00Z', limits: [{ key: 'weekly_all:all', percent: 45, resets_at: '2026-12-15T14:00:00Z' }] },
  ] };
  const limits = { accounts: [{ email: 'team@sourcelibrary.org', ok: true }] };
  it('files only accounts main does not read, at their own read time, once', () => {
    const a = laptopRows(laptop, limits, {});
    expect(a.rows.map((r: { account: string }) => r.account)).toEqual(['security@sourcelibrary.org']);
    expect(a.rows[0].t).toBe('2026-12-12T19:50:00Z');
    expect(a.rows[0].source).toBe('laptop-share');
    expect(laptopRows(laptop, limits, a.state).rows).toEqual([]);
  });
});
