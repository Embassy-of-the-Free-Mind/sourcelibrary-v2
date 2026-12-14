/**
 * The reserve hours (v3 #1950, Derek 2026-12-12): in the last 2 hours before a login's weekly reset, the leftover lanes
 * may spend the 10% reserve only while nobody is on the login. Both sides of the gate: a person seen (positive) keeps
 * the reserve; a quiet login (negative) opens it; an unknown reading keeps it.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs, no types
import { personCheck, nextSeries, stopPct, packSeries, unpackSeries, RESERVE_H, RESERVE_STOP_PCT, RESERVE_FROM_PCT, MARGIN_PTS } from '../../scripts/lib/login-watch.mjs';
// @ts-expect-error -- plain .mjs, no types
import { leftoverGate, paceRun, slotOf, reserveWait, LEFTOVER_STOP_PCT } from '../../scripts/workers/leftover-translate.mjs';
// @ts-expect-error -- plain .mjs, no types
import { gate as ocrGate, WEEK_STOP_PCT } from '../../scripts/workers/last-hour-lane.mjs';

const NOW = Date.parse('2026-12-15T09:30:00Z');
const t = (min: number) => new Date(NOW + min * 60e3).toISOString();
/** readings every 5 min from `from` minutes ago to now, the week bar given by f(minutes ago) */
const series = (f: (ago: number) => number, from = 60) => Array.from({ length: from / 5 + 1 }, (_, i) => ({ t: t(-from + i * 5), week: f(from - i * 5) }));
const away = { state: 'away', why: 'nobody seen' }, using = { state: 'using', why: 'someone' }, unknown = { state: 'unknown', why: '?' };

describe('is a person on the login', () => {
  it('a quiet login reads away (negative control)', () => {
    expect(personCheck({ series: series(() => 88), now: NOW }).state).toBe('away');
  });
  it('a rise nothing on the boxes explains reads using (positive control)', () => {
    // 3 points in the last 30 min, no lane logged a page
    const c = personCheck({ series: series((ago) => (ago > 30 ? 86 : 89)), now: NOW });
    expect(c.state).toBe('using');
    expect(c.rise).toBeGreaterThanOrEqual(MARGIN_PTS);
  });
  it('the lanes own pages explain their own points', () => {
    const s = series((ago) => 88 + Math.floor((60 - ago) / 15));  // 4 points an hour
    const ev = [10, 20, 30, 40, 50].map((ago) => ({ at: t(-ago), pages: 30, ppp: 35 }));  // 150 pages ~ 4.3 points
    // explained, but a lane ran in the window, so light use cannot be seen: unknown, never away (reserve kept)
    expect(personCheck({ series: s, events: ev, now: NOW }).state).toBe('unknown');
    // the same rise with the lane's pages missing: a person
    expect(personCheck({ series: s, now: NOW }).state).toBe('using');
    // the lane's pages AND a person adding 3 points: a person
    const s2 = series((ago) => 88 + Math.floor((60 - ago) / 15) + (ago < 30 ? 3 : 0));
    expect(personCheck({ series: s2, events: ev, now: NOW }).state).toBe('using');
  });
  it('real readings of 2026-12-12 (claude-limits:latest, 5-min poll): a working session moved 1 point in 40 min', () => {
    const at = (hm: string) => `2026-12-12T${hm}:00Z`, now = Date.parse(at('22:16'));
    const rows = (w: number[]) => ['21:35', '21:40', '21:45', '21:50', '21:55', '22:00', '22:05', '22:10', '22:15'].map((hm, i) => ({ t: at(hm), week: w[i] }));
    // positive control: dereklomas@gmail, this job's own session (30 Opus reads, 86 judge calls) and no lane on it
    const pos = personCheck({ series: rows([26, 26, 26, 26, 27, 27, 27, 27, 27]), now });
    expect(pos.state).toBe('using');
    expect(pos.margin).toBe(1);
    // negative control: milolomas200921@gmail, nothing on it
    expect(personCheck({ series: rows([8, 8, 8, 8, 8, 8, 8, 8, 8]), now }).state).toBe('away');
    // the same 1-point rise with a lane's 40 pages logged inside the window: light use cannot be seen -> unknown (reserve kept)
    const lane = personCheck({ series: rows([26, 26, 26, 26, 27, 27, 27, 27, 27]), events: [{ at: at('21:52'), pages: 40, ppp: 35 }], now });
    expect(lane.state).toBe('unknown');
    expect(lane.lane_ran).toBe(true);
    // one real-size chunk (CHUNK_PAGES 24 -> 0.49 points explained) still counts as a lane run: unknown, never away
    const one = personCheck({ series: rows([26, 26, 26, 26, 27, 27, 27, 27, 27]), events: [{ at: at('21:52'), pages: 24 }], now });
    expect(one.state).toBe('unknown');
    expect(one.lane_ran).toBe(true);
    // a chunk logged after the newest reading (22:15) counts too
    expect(personCheck({ series: rows([8, 8, 8, 8, 8, 8, 8, 8, 8]), events: [{ at: '2026-12-12T22:15:30Z', pages: 24 }], now }).state).toBe('unknown');
    // a partial chunk of 3 pages too
    expect(personCheck({ series: rows([8, 8, 8, 8, 8, 8, 8, 8, 8]), events: [{ at: at('21:52'), pages: 3 }], now }).state).toBe('unknown');
  });
  it('unknown when the readings cannot say', () => {
    expect(personCheck({ series: [], now: NOW }).state).toBe('unknown');
    expect(personCheck({ series: series(() => 88, 30), now: NOW }).state).toBe('unknown');  // not watched 40 min
    expect(personCheck({ series: series(() => 88).map((r) => ({ ...r, t: t(-60 + (+new Date(r.t) - NOW) / 60e3) })), now: NOW }).state).toBe('unknown');  // stale
    expect(personCheck({ series: series((ago) => (ago > 20 ? 95 : 1)), now: NOW }).state).toBe('unknown');  // reset inside
  });
  it('the shared series keeps 3 hours, one row per reading', () => {
    const acc = (p: number, at: string) => [{ email: 'A@x', ok: true, checked_at: at, limits: [{ key: 'weekly_all:all', percent: p }] }];
    let s = nextSeries({}, acc(10, t(-200)), NOW);
    s = nextSeries(s, acc(11, t(-10)), NOW);
    s = nextSeries(s, acc(11, t(-10)), NOW);
    expect(s['a@x'].map((r: { week: number }) => r.week)).toEqual([11]);
    expect(unpackSeries(packSeries(s))).toEqual(s);
  });
});

describe('the reserve hours, both runners', () => {
  const lim = (week: number, h: number) => ({ week, session: null, resets_at: t(h * 60) });
  it('the reserve bar holds what Derek said: 2 hours, 99%, from 88%', () => {
    expect([RESERVE_H, RESERVE_STOP_PCT, RESERVE_FROM_PCT]).toEqual([2, 99, LEFTOVER_STOP_PCT]);
    expect(WEEK_STOP_PCT).toBe(RESERVE_STOP_PCT);
    expect(stopPct({ hoursLeft: 1.5, check: away })).toBe(99);
    expect([using, unknown, null].map((c) => stopPct({ hoursLeft: 1.5, check: c }))).toEqual([88, 88, 88]);
    expect(stopPct({ hoursLeft: 3, check: away })).toBe(88);
  });
  it('translation: past 88% in its last 2 hours only while nobody is on the login', () => {
    const g = (week: number, h: number, check: unknown) => leftoverGate(lim(week, h), { now: NOW, check }).ok;
    expect(g(92, 1.5, away)).toBe(true);
    expect(g(92, 1.5, using)).toBe(false);
    expect(g(92, 1.5, unknown)).toBe(false);
    expect(g(92, 1.5, null)).toBe(false);
    expect(g(92, 5, away)).toBe(false);      // not the reserve hours
    expect(g(99, 1.5, away)).toBe(false);
    expect(g(92, 0.5, away)).toBe(false);    // the final hour stays the OCR runner's
    expect(g(80, 1.5, using)).toBe(true);    // under 88% nothing changes
  });
  it('translation: a reserve run is paced to 99% and has its own slot', () => {
    expect(paceRun({ week: 90, hoursLeft: 1.5, ppp: 35, stop: 99 }).pages).toBeGreaterThan(0);
    expect(paceRun({ week: 90, hoursLeft: 1.5, ppp: 35 }).pages).toBe(0);
    expect(slotOf(NOW, t(90))).toBe('reserve-2026-12-15T11');
    expect(slotOf(NOW, t(300))).toBe('2026-12-15T09');
  });
  it('a run waits for a lane-free window only in the reserve hours, between 88% and 99%', () => {
    const lim = (week: number, h: number) => ({ week, session: null, resets_at: t(h * 60) });
    const lane = { state: 'unknown', lane_ran: true }, noLane = { state: 'unknown', lane_ran: false };
    expect(reserveWait(lim(90, 1.5), lane, NOW)).toBe(true);
    expect(reserveWait(lim(90, 30), lane, NOW)).toBe(false);   // days before the reset: the run ends at 88%
    expect(reserveWait(lim(85, 1.5), lane, NOW)).toBe(false);  // under 88%: not the reserve
    expect(reserveWait(lim(99, 1.5), lane, NOW)).toBe(false);
    expect(reserveWait(lim(90, 1.5), noLane, NOW)).toBe(false); // unknown for another reason: no point waiting
    expect(reserveWait(lim(90, 1.5), { state: 'using', lane_ran: true }, NOW)).toBe(false);
  });
  it('the final-hour OCR runner: past 88% only while nobody is on the login (it had no check before)', () => {
    const g = (week: number, check: unknown) => ocrGate(lim(week, 0.5), { now: NOW, check }).ok;
    expect(g(92, away)).toBe(true);
    expect(g(92, using)).toBe(false);
    expect(g(92, unknown)).toBe(false);
    expect(g(92, null)).toBe(false);
    expect(g(60, null)).toBe(true);
    expect(g(99, away)).toBe(false);
  });
  it('the scheduler offers a reserve start every tick up to 99%, the runner decides', () => {
    const code = `
import importlib.util, json, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.NOW = dt.datetime(2026, 12, 15, 9, 10, tzinfo=dt.timezone.utc)
rows = [("a@x", 92, 1.8), ("b@x", 99, 1.8), ("c@x", 92, 3)]
poll = {"accounts": [{"email": e, "ok": True, "limits": [{"key": "weekly_all:all", "percent": p, "resets_at": (m.NOW + dt.timedelta(hours=h)).isoformat()}]} for e, p, h in rows]}
due = m.leftover_due([("/r/" + e, e) for e, p, h in rows], poll, {"a@x|2026-12-15T09": {}})
again = m.leftover_due([("/r/" + e, e) for e, p, h in rows], poll, {due[0]["key"]: {}})
print(json.dumps({"act": {d["email"]: d["act"] for d in due}, "again": again[0]["act"], "key": due[0]["key"], "bars": [m.LEFTOVER_RESERVE_S / 3600, m.LEFTOVER_RESERVE_STOP_PCT]}))`;
    const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(o.bars).toEqual([RESERVE_H, RESERVE_STOP_PCT]);
    expect(o.act).toEqual({ 'a@x': 'schedule', 'b@x': 'wait', 'c@x': 'wait' });
    expect(o.key).toBe('a@x|reserve-2026-12-15T11-090');
    // a normal run earlier in the same 3-hour slot does not block the reserve start; the reserve key itself does
    expect(o.again).toBe('done');
  });
});
