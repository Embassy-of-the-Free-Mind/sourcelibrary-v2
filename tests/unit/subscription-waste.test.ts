/**
 * Unused subscription capacity at each reset (v3 #1488). Positive controls: a synthetic meter series with a known reset
 * and a known unused share must give exactly that record; a blind series must give `blind`, never 0 or 100.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs helper, no types
import { analyse, weekly, windowsOfSeries, rowsFromQuota, rowsFromAgyHistory, rowsFromClimitsLatest, markSameAccountReads, AGY_ACCOUNTS, AGY_ACCOUNT_HISTORY, agyAccountAt } from '../../scripts/lib/subscription-waste.mjs';
// @ts-expect-error — plain .mjs helper, no types
import { POOL_HOMES } from '../../scripts/lib/agy-pools.mjs';
// @ts-expect-error — plain .mjs helper, no types
import { agyDue } from '../../scripts/maintenance/subscription-meter-log.mjs';

const T0 = Date.parse('2026-11-20T00:00:00Z');
const H = 3600e3;
const at = (h: number) => new Date(T0 + h * H).toISOString();
type Row = { t: string; meter: string; account: string; bucket: string; remaining_pct: number | null; resets_at: string | null; status: string; source: string };
const claude = (h: number, remaining: number | null, reset: string | null, status = 'ok'): Row =>
  ({ t: at(h), meter: 'claude', account: 'a@x.org', bucket: 'weekly_all:all', remaining_pct: remaining, resets_at: reset, status, source: 'test' });
const agy = (h: number, remaining: number | null, reset: string | null, status = 'ok'): Row =>
  ({ t: at(h), meter: 'agy', account: 'g@x.com', bucket: 'gemini_week', remaining_pct: remaining, resets_at: reset, status, source: 'test' });

/** Hourly reads for `hours`, then every 5 min in the last 30 min, falling linearly from 100 to `endRemaining`. */
function claudeWeek(resetH: number, endRemaining: number, nextReset: string) {
  const rows: Row[] = [];
  const startH = resetH - 168;
  const reads: number[] = [];
  for (let h = startH; h < resetH - 0.5; h += 1) reads.push(h);
  for (let m = 30; m >= 5; m -= 5) reads.push(resetH - m / 60);
  for (const h of reads) rows.push(claude(h, Math.round(100 - ((100 - endRemaining) * (h - startH)) / 168), at(resetH)));
  rows.push(claude(resetH + 1 / 12, 100, nextReset)); // first read of the new window
  return rows;
}

describe('end-of-window record (positive control)', () => {
  it('a known reset with a known unused share gives exactly that record', () => {
    const rows = claudeWeek(168, 37, at(336));
    const { ends } = analyse(rows, { now: T0 + 200 * H });
    expect(ends).toHaveLength(1);
    const e = ends[0];
    expect(e.window_end).toBe(at(168));
    expect(e.window_start).toBe(at(0));
    expect(e.reset_kind).toBe('scheduled');
    expect(e.unused_pct).toBe(37);
    expect(e.unused_pm).toBe(1);
    expect(e.read_age_min).toBe(5);
    expect(e.confidence).toBe('good');
    expect(e.unused_account_weeks).toBe(0.37);
  });

  it('a blind series gives blind, not 0', () => {
    const rows = [claude(0, 100, at(168)), claude(1, 99, at(168))];
    for (let h = 2; h < 200; h += 1) rows.push(claude(h, null, null, 'blind'));
    const an = analyse(rows, { now: T0 + 200 * H });
    expect(an.ends).toHaveLength(1);
    expect(an.ends[0].confidence).toBe('blind');
    const wk = weekly(an, { from: T0 + 100 * H, to: T0 + 200 * H, fees: { claude_month_usd_per_account: 200 } });
    expect(wk.totals.claude.unused_account_weeks).toBe(0); // nothing summed ...
    expect(wk.rows[0].not_summed).toHaveLength(1); // ... and the window listed apart
    expect(wk.rows[0].blind_h).toBeGreaterThan(90);
    expect(wk.line).toMatch(/NOT summed \(1\): a@x blind/);
  });

  it('a read 3 h before the reset is stale and not summed', () => {
    const rows = [claude(0, 100, at(168)), claude(165, 40, at(168)), claude(168.1, 100, at(336))];
    const { ends } = analyse(rows, { now: T0 + 200 * H });
    expect(ends[0].confidence).toBe('stale');
    expect(ends[0].read_age_min).toBe(180);
  });

  it('a stale read that was already spent is good: what is left can only shrink', () => {
    const rows = [claude(0, 100, at(168)), claude(160, 0, at(168)), claude(168.1, 100, at(336))];
    expect(analyse(rows, { now: T0 + 200 * H }).ends[0].confidence).toBe('good');
  });
});

describe('a capped login (v3 #1536)', () => {
  it('its floor is left on purpose: only what is left above it counts as unused', () => {
    // dereklomas@ capped at 50%: the week ends with 55% left, so 5 points went unused, not 55.
    const rows: Row[] = [];
    for (let h = 0; h < 168; h += 1) rows.push({ ...agy(h, Math.max(55, 100 - h), at(168)), floor_pct: 50 } as Row);
    for (let m = 30; m >= 5; m -= 5) rows.push({ ...agy(168 - m / 60, 55, at(168)), floor_pct: 50 } as Row);
    rows.push({ ...agy(168 + 1 / 12, 100, at(336)), floor_pct: 50 } as Row);
    const [e] = analyse(rows, { now: T0 + 200 * H }).ends;
    expect(e.unused_pct).toBe(5);
    expect(e.floor_pct).toBe(50);
    expect(e.left_pct).toBe(55);
  });
  it('the meter row carries the floor', () => {
    const q = { weekly: 0.7, weeklyReset: at(100), claude: { weekly: 0.6, weeklyReset: at(100) } };
    const rows = rowsFromQuota(q, { t: at(1), pool: '.agy-derek', floorPct: 50 });
    expect(rows.map((r: { floor_pct?: number }) => r.floor_pct)).toEqual([50, 50]);
    expect(rows[0].account).toBe('dereklomas@gmail.com');
    expect(rowsFromQuota(q, { t: at(1), pool: 'default' })[0]).not.toHaveProperty('floor_pct');
  });
});

describe('resets come from the reported reset time, not the bar', () => {
  it('agy: an early reset (before the stated time) is seen when the reset moves; a late cached read is a flap', () => {
    const rows = [
      agy(0, 99, at(168)), agy(30, 50, at(168)), agy(59.9, 24, at(168)),
      agy(60, 99.8, at(228)), // new window: reset moved by 60 h, 108 h before the stated reset
      agy(60.5, 24, at(168)), // a box's cached old read published late: flap, skipped
      agy(61, 99, at(228)),
    ];
    const w = windowsOfSeries(rows, { now: T0 + 62 * H });
    expect(w.ends).toHaveLength(1);
    expect(w.ends[0].reset_kind).toBe('early');
    expect(w.ends[0].unused_pct).toBe(24);
    expect(w.ends[0].read_age_min).toBe(6);
    expect(w.ends[0].confidence).toBe('good');
    expect(w.flaps).toBe(1);
  });

  it('agy: an early reset inside a blind gap ends when the next window opened (its reset − 7 d), not at the next read', () => {
    const rows = [
      agy(0, 99, at(168)), agy(50, 10, at(168)),
      agy(51, null, null, 'blind'), agy(60, null, null, 'blind'),
      agy(61, 98, at(55 + 168)), // first read after the gap: this window opened at h55
    ];
    const e = windowsOfSeries(rows, { now: T0 + 62 * H }).ends[0];
    expect(e.window_end).toBe(at(55));
    expect(e.read_age_min).toBe(300);
    expect(e.confidence).toBe('stale');
  });

  it('a bar that flaps with no reset move is not a reset', () => {
    const rows = [claude(0, 100, at(168)), claude(10, 60, at(168)), claude(11, 80, at(168)), claude(12, 60, at(168))];
    expect(analyse(rows, { now: T0 + 13 * H }).ends).toHaveLength(0);
  });

  it('rows with no reported reset (old Claude history) close on a bar rise, labelled as such', () => {
    const rows = [claude(0, 100, null), claude(100, 30, null), claude(100.1, 100, null)];
    const { ends } = analyse(rows, { now: T0 + 101 * H });
    expect(ends[0].reset_basis).toBe('bar-rise');
    expect(ends[0].unused_pct).toBe(30);
  });

  it('agy idle (full, reset rolling forward) is idle hours, not a 100%-unused window', () => {
    const rows: Row[] = [];
    for (let h = 0; h <= 20; h += 1) rows.push(agy(h, 100, at(h + 168))); // rolling: always now + 7 d
    for (let h = 21; h <= 30; h += 1) rows.push(agy(h, 100 - (h - 20), at(21 + 168))); // first call at 21 h
    const an = analyse(rows, { now: T0 + 30 * H });
    expect(an.ends).toHaveLength(0);
    const wk = weekly(an, { from: T0, to: T0 + 30 * H, fees: { agy_month_usd: 200 } });
    expect(wk.rows[0].idle_h).toBe(20); // between two full reads only: the 20 h → 21 h gap held the first call
    expect(wk.rows[0].idle_usd).toBeGreaterThan(0);
  });
});

describe('weekly line', () => {
  it('sums good windows into account-weeks and dollars at the fee', () => {
    const an = analyse(claudeWeek(168, 50, at(336)), { now: T0 + 200 * H });
    const wk = weekly(an, { from: T0 + 100 * H, to: T0 + 200 * H, fees: { claude_month_usd_per_account: 200 } });
    expect(wk.totals.claude.unused_account_weeks).toBe(0.5);
    expect(wk.totals.claude.unused_usd).toBeCloseTo((0.5 * 7 * (200 * 12)) / 365, 1);
    expect(wk.line).toMatch(/Claude \(weekly, all models\): 0\.5 account-weeks unused \(\$23\) — a@x 50%±1/);
  });
});

describe('row builders', () => {
  it('a failed /quota read is blind for both buckets', () => {
    const rows = rowsFromQuota(null, { t: at(0), pool: '.agy-milo', err: 'auth' });
    expect(rows.map((r: Row) => [r.account, r.bucket, r.status, r.remaining_pct])).toEqual([
      ['milolomas200921@gmail.com', 'gemini_week', 'blind', null], ['milolomas200921@gmail.com', 'claude_week', 'blind', null]]);
  });

  it('a stale climits latest.json is blind for every account', () => {
    const latest = { checked_at: at(0), accounts: [{ ok: true, email: 'a@x.org', checked_at: at(0), limits: [{ key: 'weekly_all:all', percent: 10, resets_at: at(100) }] }] };
    expect(rowsFromClimitsLatest(latest, { now: T0 + H })[0].status).toBe('blind');
    const fresh = rowsFromClimitsLatest(latest, { now: T0 + 60e3 });
    expect(fresh[0]).toMatchObject({ status: 'ok', remaining_pct: 90, resets_at: at(100) });
  });

  it('two homes with the same in-window reset are one account read twice (#1476): blind', () => {
    const q = { weekly: 0.4, weeklyReset: '2026-12-08T10:46:26Z', claude: null };
    const rows = markSameAccountReads([...rowsFromQuota(q, { t: at(0), pool: 'default' }), ...rowsFromQuota(q, { t: at(0), pool: '.agy-james' })]);
    expect(rows.filter((r: Row) => r.bucket === 'gemini_week').every((r: Row) => r.status === 'blind')).toBe(true);
  });

  it('agy is read every 10 min, and on every run in the last 30 min before a stated reset', () => {
    const now = T0;
    expect(agyDue(undefined, now)).toBe(true);
    expect(agyDue({ t: new Date(now - 5 * 60e3).toISOString(), resets: [at(5)] }, now)).toBe(false);
    expect(agyDue({ t: new Date(now - 5 * 60e3).toISOString(), resets: [at(0.25)] }, now)).toBe(true);
    expect(agyDue({ t: new Date(now - 10 * 60e3).toISOString(), resets: [] }, now)).toBe(true);
  });
});

describe('which account a login dir holds (#1540)', () => {
  it('every agy login dir the lanes read has a named account', () => {
    for (const home of POOL_HOMES as string[]) expect(AGY_ACCOUNTS[home.split('/').pop() as string], home).toMatch(/@gmail\.com$/);
    expect(AGY_ACCOUNTS.default).toMatch(/@gmail\.com$/);
    // One account per dir today: two dirs naming one account would merge two meters into one series.
    expect(new Set(Object.values(AGY_ACCOUNTS)).size).toBe(Object.keys(AGY_ACCOUNT_HISTORY).length);
  });

  it('the default login changed hands on 2026-12-01 23:51Z: a read is filed under the holder at its own time', () => {
    expect(agyAccountAt('default', '2026-12-01T23:43:01Z')).toBe('dereklomas@gmail.com');
    expect(agyAccountAt('default', '2026-12-01T23:53:01Z')).toBe('dereklomasme@gmail.com');
    expect(agyAccountAt('.agy-derek', '2026-12-02T00:18:01Z')).toBe('dereklomas@gmail.com');
    expect(agyAccountAt('.agy-unknown', '2026-12-02T00:18:01Z')).toBeNull();
    const q = (weekly: number, weeklyReset: string) => ({ weekly, weeklyReset, claude: null });
    expect(rowsFromQuota(q(0.71, '2026-12-08T08:51:54Z'), { t: '2026-12-01T23:43:01Z', pool: 'default' })[0].account).toBe('dereklomas@gmail.com');
    expect(rowsFromQuota(q(0.998, '2026-12-08T23:50:20Z'), { t: '2026-12-01T23:53:01Z', pool: 'default' })[0].account).toBe('dereklomasme@gmail.com');
    // An old snapshot row (climits agy-history, account cut to "dereklomas@") keeps its holder when it is read again later.
    const old = rowsFromAgyHistory({ t: '2026-11-25T00:46:44Z', pools: [{ pool: 'default', account: 'dereklomas@', weekly: 0.874, weekly_reset: '2026-11-30T20:03:01Z' }] }, { source: 'test' });
    expect(old[0].account).toBe('dereklomas@gmail.com');
  });

  it('the login change is not a week that ended unused (the #1540 record)', () => {
    // What main recorded across the change: dereklomas@ at 71% (reset 12-08 08:51Z), then the new account at 99.8%
    // (reset 12-08 23:50Z) on the same dir, then dereklomas@ again from .agy-derek. Filed by holder, neither series ends.
    const reads: Array<[string, string, number, string]> = [
      ['2026-12-01T23:33:01Z', 'default', 0.713, '2026-12-08T08:51:54Z'],
      ['2026-12-01T23:43:01Z', 'default', 0.71, '2026-12-08T08:51:54Z'],
      ['2026-12-01T23:53:01Z', 'default', 0.998, '2026-12-08T23:50:20Z'],
      ['2026-12-02T00:13:01Z', 'default', 0.983, '2026-12-08T23:50:20Z'],
      ['2026-12-02T00:18:01Z', '.agy-derek', 0.705, '2026-12-08T08:51:54Z'],
    ];
    const rows = reads.flatMap(([t, pool, weekly, weeklyReset]) => rowsFromQuota({ weekly, weeklyReset, claude: null }, { t, pool }));
    const { ends } = analyse(rows, { now: Date.parse('2026-12-02T01:00:00Z') });
    expect(ends.filter((e: { bucket: string }) => e.bucket === 'gemini_week')).toHaveLength(0);
    // Negative control: the same reads under one name do produce the false record, so this test can fail.
    const one = rows.map((r: Row) => ({ ...r, account: 'dereklomas@gmail.com' })).filter((r: Row & { pool?: string }) => r.pool === 'default');
    expect(analyse(one, { now: Date.parse('2026-12-02T01:00:00Z') }).ends.filter((e: { bucket: string }) => e.bucket === 'gemini_week')).toHaveLength(1);
  });
});
