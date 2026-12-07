/**
 * FAILING (v3#1153): a cron line that crashes on every run must read red, from its own log, within a day.
 *
 * The case: main's `*\/10 runpod-pod-watchdog.mjs --apply` failed MODULE_NOT_FOUND about 144 times a day from
 * 2026-11-12 to 2026-11-26 (PR #1137) while `situation` said "0 silent past their schedule": the log was written every
 * 10 minutes, and the line's script matches no stage rule, so it was an `other` line and judged for nothing.
 *
 * Fixtures (tests/fixtures/cron-failing-1153/), all captured before the assertions were written:
 * - runpod-watchdog-4-runs.log: Node 22's own output for the RunPod line's exact command
 *   (`flock -n … node /root/paddle-zh-5600/code/scripts/maintenance/runpod-pod-watchdog.mjs --apply`), run four times
 *   on cloudlayer on 2026-11-26 with that directory absent, as it was on main. Main's log itself could not be read: the
 *   mesh refused a job there (its Claude account was at 91% of its week).
 * - paddle-fleet-sh-3-runs.log, python-import-3-runs.log: sh and python3 output for a missing script and module.
 * - spare-lane-crash-then-ok.log: cloudlayer's real spare-lane.log around 2026-11-24T05:35Z, one Mongo ECONNRESET crash
 *   followed by healthy runs (addresses redacted). It must NOT read FAILING.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { crashStreak, logFailing, judgeCronLine, FAILING_RUNS } from '../../scripts/lib/lanes.mjs';
import { pipelineLines, redSummary } from '../../scripts/maintenance/pipeline-now-push.mjs';
import { summarize, format, briefOf } from '../../scripts/maintenance/situation.mjs';

const fx = (f: string) => fs.readFileSync(path.join(__dirname, '../fixtures/cron-failing-1153', f), 'utf8');
const RUNPOD_LOG = fx('runpod-watchdog-4-runs.log');
const SH_LOG = fx('paddle-fleet-sh-3-runs.log');
const PY_LOG = fx('python-import-3-runs.log');
const SPARE_LOG = fx('spare-lane-crash-then-ok.log');

// main's line as it stood before PR #1137 (git show 5d34d814e^:scripts/workers/crontab.production, line 256).
const RUNPOD_LINE = '*/10 * * * * flock -n /tmp/sl-runpod-watchdog.lock node --env-file=/root/sourcelibrary/.env.production.local /root/paddle-zh-5600/code/scripts/maintenance/runpod-pod-watchdog.mjs --apply >> /var/log/sourcelibrary/runpod-pod-watchdog.log 2>&1';
const RUNPOD_LOG_PATH = '/var/log/sourcelibrary/runpod-pod-watchdog.log';
// One Node crash block: the fixture is four identical runs.
const ONE_CRASH = RUNPOD_LOG.slice(0, RUNPOD_LOG.indexOf('Node.js v') + RUNPOD_LOG.slice(RUNPOD_LOG.indexOf('Node.js v')).indexOf('\n') + 1);
const NOW = new Date('2026-11-20T12:00:00Z');
const FRESH = '2026-11-20T11:50:01Z';

const flags = (red: { flag: string }[] | undefined) => (red ?? []).map((r) => r.flag);

describe('crashStreak: runs in a row that ended in the same crash', () => {
  it('counts the RunPod log: every run is the same MODULE_NOT_FOUND crash', () => {
    const s = crashStreak(RUNPOD_LOG);
    expect(s.runs).toBe(4);
    // A tail read from a byte offset can start mid-crash: that cut run cannot be told from another crash, so it is not counted.
    expect(crashStreak(RUNPOD_LOG.slice(200)).runs).toBe(3);
    expect(s.error).toBe("Error: Cannot find module '/root/paddle-zh-5600/code/scripts/maintenance/runpod-pod-watchdog.mjs' (MODULE_NOT_FOUND)");
  });
  it('reads sh and Python crashes too', () => {
    expect(crashStreak(SH_LOG)).toEqual({ runs: 3, error: '/bin/sh: 1: /root/paddle-zh-5600/fleet-cron.sh: not found' });
    expect(crashStreak(PY_LOG)).toEqual({ runs: 3, error: "ModuleNotFoundError: No module named 'paddle_zh_gone'" });
  });
  it('a crash followed by healthy runs is not a streak (the real spare-lane log)', () => {
    expect(crashStreak(SPARE_LOG).runs).toBe(0);
  });
  it('a healthy run between crashes ends the count', () => {
    const tail = `${ONE_CRASH}${ONE_CRASH}2026-11-20T11:30Z watchdog: 0 pods, nothing to do\n${ONE_CRASH}${ONE_CRASH}`;
    expect(crashStreak(tail).runs).toBe(2);
    expect(crashStreak(`${tail}2026-11-20T12:00Z watchdog: 0 pods, nothing to do\n`).runs).toBe(0);
  });
  it('a different crash ends the count', () => {
    expect(crashStreak(`${ONE_CRASH}${SH_LOG}`).runs).toBe(3);
    expect(crashStreak(`${SH_LOG}${ONE_CRASH}`).runs).toBe(1);
  });
});

describe('FAILING on the RunPod line (v3#1153)', () => {
  const rows = (tail: string | null, now = NOW) =>
    pipelineLines(RUNPOD_LINE, { box: 'hetzner', now, logAtOf: () => FRESH, logTailOf: (p: string) => (p === RUNPOD_LOG_PATH ? tail : null) });

  it('goes red: an `other` line with a fresh log, which nothing else judged', () => {
    const [r] = rows(RUNPOD_LOG);
    expect(r.stage).toBe('other');
    expect(flags(r.red)).toEqual(['FAILING']);
    expect(r.red[0].why).toContain('MODULE_NOT_FOUND');
    // Negative control: the same line and fresh log without the tail is not red, which is what situation saw.
    expect(rows(null)[0].red).toEqual([]);
  });

  it('within a day: three runs of a */10 line (30 minutes) are enough, two are not', () => {
    expect(FAILING_RUNS).toBe(3);
    const ok = '2026-11-12T09:40Z watchdog: 0 pods\n';
    expect(flags(rows(`${ok}${ONE_CRASH.repeat(2)}`)[0].red)).toEqual([]);
    expect(flags(rows(`${ok}${ONE_CRASH.repeat(3)}`)[0].red)).toEqual(['FAILING']);
  });

  it('a staged line goes red the same way, beside its other verdicts', () => {
    const line = { cmd: RUNPOD_LINE.replace('runpod-pod-watchdog.mjs', 'enrich-worker.mjs'), schedule: '*/10 * * * *', stage: 'enrich', script: 'scripts/workers/enrich-worker.mjs', mode: null, disabled: false, one_shot: false };
    expect(flags(judgeCronLine('main', line, { now: NOW, logAt: FRESH, logTail: RUNPOD_LOG }))).toContain('FAILING');
    expect(flags(judgeCronLine('main', line, { now: NOW, logAt: FRESH, logTail: SPARE_LOG }))).not.toContain('FAILING');
  });

  it('is not judged on a log several lines share, a disabled line, or a line that logs only when it acts', () => {
    const line = { cmd: RUNPOD_LINE, schedule: '*/10 * * * *', disabled: false, one_shot: false };
    expect(logFailing(line, { logTail: RUNPOD_LOG })?.flag).toBe('FAILING');
    expect(logFailing(line, { logTail: RUNPOD_LOG, logSchedules: ['*/10 * * * *', '0 3 * * *'] })).toBeNull();
    expect(logFailing({ ...line, disabled: true }, { logTail: RUNPOD_LOG })).toBeNull();
    expect(logFailing({ ...line, cmd: '*/5 * * * * /root/bin/gpu-queue.sh run >> /var/log/q.log 2>&1' }, { logTail: RUNPOD_LOG })).toBeNull();
  });

  it('is a report line, not a page: the weekly red ntfy leaves FAILING out', () => {
    const [r] = rows(RUNPOD_LOG);
    expect(redSummary([{ box: 'hetzner', lines: [r] }])).toEqual([]);
  });
});

describe('situation shows it (v3#1153)', () => {
  const doc = {
    generated_at: '2026-11-20T11:55:00Z',
    lines: pipelineLines(RUNPOD_LINE, { box: 'hetzner', now: NOW, logAtOf: () => FRESH, logTailOf: () => RUNPOD_LOG })
      .map((r: Record<string, unknown>) => ({ ...r, log_at: FRESH, log_last: 'Node.js v22.23.3' })),
  };
  const s = summarize({ reports: { 'pipeline-now:hetzner': doc, 'work-board:hetzner': { generated_at: '2026-11-20T11:58:00Z', jobs: [] } }, registry: null },
    { now: NOW.getTime(), only: 'main' });

  it('the lanes line counts it and a RED line names the crash', () => {
    const text = format(s);
    expect(text).toContain('0 silent past their schedule · 1 FAILING on every recent run');
    expect(text).toMatch(/RED {3}scripts\/maintenance\/runpod-pod-watchdog\.mjs: FAILING \(the last 4 runs in its log all ended in the same crash: Error: Cannot find module/);
  });

  it('the morning brief lists it under BROKE, owned by the issue its row names', () => {
    const b = briefOf(s, {});
    const item = b.broke.find((x: { what: string }) => x.what.includes('FAILING'));
    expect(item?.what).toMatch(/^main: runpod-pod-watchdog FAILING, the last 4 runs/);
    expect(item?.owner).toBe('#5600');
  });
});
