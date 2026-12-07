import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
// @ts-expect-error — plain .mjs scripts, no types
import { ALARM_STREAK, streak } from '../../scripts/lib/alarm-streak.mjs';
// @ts-expect-error
import { announce, judge } from '../../scripts/audit/web-box-errors.mjs';
// @ts-expect-error
import { assess, pageFor, HARD_SHARE } from '../../scripts/audit/web-origin-fallbacks.mjs';

type S = { bad: boolean; pending: number };
const feed = (readings: boolean[], start: S = { bad: false, pending: 0 }, opts = {}) => {
  const out: boolean[] = [];
  let s = start;
  for (const r of readings) { s = streak(s, r, opts); out.push(s.bad); }
  return out;
};

describe('alarm streak (ntfy noise, 2026-11-30)', () => {
  it('pages on the 3rd bad run in a row, not before', () => {
    expect(ALARM_STREAK).toBe(3);
    expect(feed([true, true, true])).toEqual([false, false, true]);
  });
  it('a good run in between resets the count', () => {
    expect(feed([true, true, false, true, true, false])).toEqual([false, false, false, false, false, false]);
  });
  it('clears only after 3 good runs; a bad one in between keeps it bad', () => {
    const up = { bad: true, pending: 0 };
    expect(feed([false, false, true, false, false, false], up)).toEqual([true, true, true, true, true, false]);
  });
  it('a hard reading pages on the first run; it still needs the streak to clear', () => {
    expect(feed([true], undefined, { hard: true })).toEqual([true]);
    expect(feed([false, false], { bad: true, pending: 0 }, { hard: true })).toEqual([true, true]);
  });
  it('raiseRuns 1 raises at once (the search probe, whose judge already counts its bad runs)', () => {
    expect(feed([true, false, false, false], undefined, { raiseRuns: 1 })).toEqual([true, true, true, false]);
  });
});

describe('web-box-errors announce()', () => {
  const sum = (s5xx: number, errors = 0, req = 100) => ({ req, s5xx, errors, seeded: false });
  const run = (sums: ReturnType<typeof sum>[]) => {
    let was: Record<string, unknown> = {};
    return sums.map((s) => {
      const raw = judge(s, { s5xx: was.rawS5xx, errors: was.rawErrors }, true);
      const now = announce(raw, s, was);
      was = { s5xx: now.s5xx, errors: now.errors, rawS5xx: now.rawS5xx, rawErrors: now.rawErrors, p5: now.p5, pe: now.pe };
      return [now.s5xx, now.errors];
    });
  };
  it('15 5xx in one window does not announce; three windows in a row do', () => {
    expect(run([sum(15), sum(0), sum(15), sum(15), sum(15)]).map((r) => r[0])).toEqual([false, false, false, false, true]);
  });
  it('error lines: same streak', () => {
    expect(run([sum(0, 12), sum(0, 12), sum(0, 12)]).map((r) => r[1])).toEqual([false, false, true]);
  });
  it('a flood (100+ 5xx) and an error storm (50+) announce on the first run', () => {
    expect(run([sum(150, 0, 4500)])[0][0]).toBe(true);
    expect(run([sum(0, 60)])[0][1]).toBe(true);
  });
  it('clears after 3 quiet windows', () => {
    const r = run([sum(150, 0, 4500), sum(0), sum(0), sum(0)]).map((x) => x[0]);
    expect(r).toEqual([true, true, true, false]);
  });
});

describe('web-origin assess().hard', () => {
  const row = (o: Record<string, unknown>) => ({ outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', status: 200, who: '', ...o, n: String(o.n) });
  const fallback = (n: number, box = 'web3') => row({ outcome: 'fallback', reason: 'timeout', box: '', cache: '', errors: `${box}:timeout`, n });
  it('one box over the line while readers overall are fine is fail but not hard (needs the streak)', () => {
    const v = assess([row({ box: 'web2', n: 5000 }), row({ box: 'web3', n: 110 }), fallback(15)]);
    expect(v.level).toBe('fail');
    expect(v.hard).toBe(false);
  });
  it('a window over HARD_SHARE is hard', () => {
    expect(HARD_SHARE).toBe(0.1);
    const v = assess([row({ n: 100 }), fallback(30)]);
    expect(v.level).toBe('fail');
    expect(v.hard).toBe(true);
    expect(pageFor('ok', 'fail', v, null)?.title).toMatch(/failing readers/);
  });
});

// Vitest's transform accepted a duplicate `import { streak }` that plain node rejects at load, so the cron
// would have crashed every run while these tests passed (caught in review, 2026-11-30). Parse each script
// the way the box runs it.
describe('the cron scripts load under plain node', () => {
  for (const f of ['scripts/lib/alarm-streak.mjs', 'scripts/audit/web-box-errors.mjs', 'scripts/audit/web-origin-fallbacks.mjs', 'scripts/audit/search-probe.mjs']) {
    it(f, () => {
      const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  }
});
