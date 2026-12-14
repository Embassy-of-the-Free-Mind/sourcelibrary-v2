/**
 * The job that raises the web-origin shares after a clean day (#1554): scripts/maintenance/web-origin-raise.mjs.
 * Log lines are real lines of /var/log/sourcelibrary/web-origin-fallbacks.log on main (7 and 8 Dec 2026).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MIN_RUNS,
  badPairs,
  cleanDay,
  cpuPeaks,
  inReleaseWindow,
  judgeStopLog,
  nextStep,
  parseStopLine,
  pendingDeploy,
  structuralTomlLines,
  tomlRaise,
  varsDrift,
  tomlVars,
} from '../../scripts/maintenance/web-origin-raise.mjs';

const OK_LINE = (at: string) =>
  `${at} ok: pages: 1 of 519 box misses failed (0.2%, 2 cache hits); assets: 0 of 0 failed (0.0%); readers: pages 1/205, assets 0/0; bots (BOT_PERCENT 100): pages 0/122, assets 0/0; api: 0 of 375 failed (0.0%); images: 0 of 10 box misses failed (0.0%, 0 shared-copy hits); families: pages 0/192 (about 0/56, articles 0/7, encyclopedia 1/18); per box: web2 0/278, web3 1/219, shared 1/24, last 5 min; canary 200 (after a 301 to the book's slug), X-SL-Origin: box, operator pass sent`;
const STANDBY_OK = (at: string) =>
  `${at} standby: ok: Vercel 200 (after a 301 to the book's slug), operator pass sent, deployment dpl_4kVyETLy3iCFxhyhZ819CQ7A6fq2 on f34885cd = release`;

/** A day of runs every 5 minutes ending at `to`, with `edit` to change one. */
function day(to: number, edit: (i: number, at: string) => string[] | null = () => null) {
  const lines: string[] = [];
  for (let i = 0; i < 288; i++) {
    const at = new Date(to - (287 - i) * 300_000 - 60_000).toISOString();
    lines.push(...(edit(i, at) ?? [OK_LINE(at), STANDBY_OK(at)]));
  }
  return lines.join('\n');
}
const TO = Date.parse('2026-12-09T08:35:00Z');
const FROM = TO - 24 * 3_600_000;

const LADDER = JSON.parse(readFileSync('workers/web-origin/raise-ladder.json', 'utf8'));
const LIVE_NOW = { API_PERCENT: '50', IMAGE_PERCENT: '50', FAMILY_PERCENT: 'all=50', FAMILY_BOT_PERCENT: 'all=25,home=0,search=0,library=0', PERCENT: '100' };

describe('parseStopLine', () => {
  it('reads the announced level and the run\'s own reading', () => {
    expect(parseStopLine(OK_LINE('2026-12-08T12:22:03.769Z'))).toMatchObject({ standby: false, level: 'ok', observed: 'ok' });
    expect(parseStopLine('2026-12-07T19:12:03.995Z standby: fail (this run: ok): Vercel 200')).toMatchObject({ standby: true, level: 'fail', observed: 'ok' });
    expect(parseStopLine('2026-12-07T06:17:02.058Z canary: canary 429, X-SL-Origin: (none)')).toMatchObject({ level: 'canary' });
    expect(parseStopLine('ntfy failed: timeout')).toBeNull();
  });
});

describe('badPairs: the stop\'s own rule on every pair a line prints', () => {
  it('passes a real ok line (1 of 519, encyclopedia 1/18, web3 1/219)', () => {
    expect(badPairs(OK_LINE('2026-12-08T12:22:03.769Z'))).toEqual([]);
  });
  it('catches a bad run the announced level hides: 3 or more failed and over 2%', () => {
    expect(badPairs('ok: pages: 0 of 400 box misses failed; families: pages 4/99 (library 4/61)')).toEqual(['4/99', '4/61']);
    expect(badPairs('per box: web3 2/20')).toEqual([]); // under 3 failed
  });
  it('a status pair in a cause note is not failed/sent (real line, 7 Dec)', () => {
    expect(badPairs('per box: shared 1/1772, web2 0/252, web3 1/308 (Next down behind Caddy: Caddy answers 502/503 ×1), last 5 min')).toEqual([]);
  });
});

describe('judgeStopLog', () => {
  it('a full clean day has no problems', () => {
    const j = judgeStopLog(day(TO), FROM, TO);
    expect(j.runs).toBe(288);
    expect(j.problems).toEqual([]);
  });
  it('a canary run, a stale standby and an over-2% line each block', () => {
    const text = day(TO, (i, at) => (i === 10 ? [`${at} canary: canary 429, X-SL-Origin: (none)`, STANDBY_OK(at)]
      : i === 20 ? [OK_LINE(at), `${at} standby: fail: Vercel 200, deployment dpl_x on d2ce09fb; release has been 5a04910a for 25 min (grace 20)`]
      : i === 30 ? [`${at} ok: families: pages 5/90`, STANDBY_OK(at)] : null));
    const p = judgeStopLog(text, FROM, TO).problems.join(' | ');
    expect(p).toMatch(/stop canary/);
    expect(p).toMatch(/standby fail/);
    expect(p).toMatch(/over 2%.*5\/90/);
  });
  it('a gap in the runs blocks, and so do too few runs', () => {
    const text = day(TO, (i) => (i >= 100 && i < 110 ? [] : null));
    const p = judgeStopLog(text, FROM, TO).problems.join(' | ');
    expect(p).toMatch(/no run of the stop for 5\d min/);
    expect(judgeStopLog(day(TO, (i) => (i % 2 ? [] : null)), FROM, TO).problems.join(' ')).toMatch(new RegExp(`at least ${MIN_RUNS}`));
  });
});

describe('release windows and CPU peaks', () => {
  it('the 25 minutes after 07, 13, 19 UTC (and 10 before) are a release window', () => {
    expect(inReleaseWindow(Date.parse('2026-12-07T19:06:00Z'))).toBe(true);
    expect(inReleaseWindow(Date.parse('2026-12-08T06:52:00Z'))).toBe(true);
    expect(inReleaseWindow(Date.parse('2026-12-08T07:35:00Z'))).toBe(false);
  });
  it('a release build peak is left out; the same peak at another hour counts', () => {
    const t = (iso: string) => Date.parse(iso) / 1000;
    const values = [[t('2026-12-07T19:06:00Z'), '1578'], [t('2026-12-08T04:22:00Z'), '150'], [t('2026-12-08T10:05:00Z'), '1000']];
    expect(cpuPeaks(values, 16).map((v) => v[1])).toEqual(['1000']);
  });
});

describe('the ladder', () => {
  it('starts at API and images, live as of 8 Dec', () => {
    expect(nextStep(LADDER, LIVE_NOW)).toMatchObject({ index: 0 });
  });
  it('walks on as each step goes live, then says done', () => {
    let live: Record<string, string> = { ...LIVE_NOW };
    const names: string[] = [];
    for (;;) {
      const n = nextStep(LADDER, live);
      if (n.done) break;
      expect(n.off).toBeUndefined();
      names.push(n.step.name);
      live = { ...live, ...Object.fromEntries(Object.entries(n.step.set).map(([v, p]: [string, any]) => [v, p[1]])) };
    }
    expect(names).toHaveLength(LADDER.steps.length);
  });
  it('a value a person set off the ladder stops it', () => {
    expect(nextStep(LADDER, { ...LIVE_NOW, API_PERCENT: '75', IMAGE_PERCENT: '75', FAMILY_PERCENT: 'all=75', FAMILY_BOT_PERCENT: 'all=10' }).off).toMatch(/matches no step/);
  });
  it('pendingDeploy: main one step ahead of live, and nothing else apart', () => {
    const main = { ...LIVE_NOW, API_PERCENT: '100', IMAGE_PERCENT: '100', FAMILY_PERCENT: 'all=100' };
    expect(pendingDeploy(LADDER, LIVE_NOW, main)?.step.name).toBe('API, images and reader family pages to 100');
    expect(pendingDeploy(LADDER, LIVE_NOW, { ...main, FAMILY_BOT_PERCENT: 'all=50,home=0,search=0,library=0' })).toBeNull();
    expect(pendingDeploy(LADDER, LIVE_NOW, LIVE_NOW)).toBeNull();
  });
});

describe('wrangler.toml', () => {
  const toml = readFileSync('workers/web-origin/wrangler.toml', 'utf8');
  it('reads [vars] as main holds them and agrees with the ladder\'s first step', () => {
    const vars = tomlVars(toml);
    expect(vars.PERCENT).toBe('100');
    for (const [v, [from]] of Object.entries(LADDER.steps[0].set) as [string, string[]][]) expect(vars[v]).toBe(from);
  });
  it('raises only the step\'s lines, with a dated comment, and refuses a line not at its first value', () => {
    const out = tomlRaise(toml, LADDER.steps[0].set, { at: '2026-12-09T08:35Z', note: '#1554' });
    const before = tomlVars(toml), after = tomlVars(out);
    expect(after.API_PERCENT).toBe('100');
    expect(after.IMAGE_PERCENT).toBe('100');
    expect(after.FAMILY_PERCENT).toBe('all=100');
    for (const k of Object.keys(before)) if (!['API_PERCENT', 'IMAGE_PERCENT', 'FAMILY_PERCENT'].includes(k)) expect(after[k]).toBe(before[k]);
    expect(out).toMatch(/# "100" since 2026-12-09T08:35Z/);
    expect(() => tomlRaise(out, LADDER.steps[0].set, { at: 'x', note: 'y' })).toThrow(/expected 1/);
  });
});

describe('what main holds that live lacks', () => {
  it('a vars-only diff with comments is not structural (the shape of #1932); a route is', () => {
    const vars = '--- a/w\n+++ b/w\n@@\n-API_PERCENT = "25"\n+# 50 since 2026-12-08\n+API_PERCENT = "50"\n';
    expect(structuralTomlLines(vars)).toEqual([]);
    expect(structuralTomlLines('+  { pattern = "sourcelibrary.org/about*", zone_name = "sourcelibrary.org" },\n')).toHaveLength(1);
  });
  it('varsDrift names each var apart, leaving out the step', () => {
    expect(varsDrift({ A: '1', B: '2' }, { A: '1', B: '3' })).toEqual(['B is "2" on main, "3" live']);
    expect(varsDrift({ A: '1', B: '2' }, { A: '1', B: '3' }, ['B'])).toEqual([]);
  });
});

describe('cleanDay', () => {
  const quiet = { problems: [] as string[] };
  it('clean only with a day since the deploy and nothing found', () => {
    expect(cleanDay({ now: TO, lastDeployAt: TO - 25 * 3_600_000, stop: quiet, peaks: { 'sl-web-2': [], 'sl-web-3': [] }, undeployed: [] }).clean).toBe(true);
    const v = cleanDay({ now: TO, lastDeployAt: TO - 3_600_000, stop: quiet, peaks: { 'sl-web-2': [[TO / 1000, '1000']] }, undeployed: ['abc123 web-origin: a code change'] });
    expect(v.clean).toBe(false);
    expect(v.reasons.join(' | ')).toMatch(/deployed 1\.0 h ago.*sl-web-2 CPU.*not yet deployed/);
  });
});
