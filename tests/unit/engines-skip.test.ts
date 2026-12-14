// #2182 step 2, item C: a lane or challenger whose engine infrastructure/engines.json marks unavailable ends before any
// model call, probe or quota read, with one log line naming the file, and exits 0.
//  - real lane entry points, run as processes with a FIXTURE engines file in which agy is flipped to unavailable
//    (SL_ENGINES_FILE) and a fake `agy` on PATH that records every call: exit 0, the skip line, zero agy calls;
//  - the shared /quota read (agy-pools readQuotaStdout): one call with agy available (positive control), none with it off;
//  - situation's view: a cron line whose log ends on the skip line is `off`, and judgeCronLine does not call it idle.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, beforeAll } from 'vitest';
import { engineOffLine, engineSkipLine, skipIfEngineUnavailable, loadEngines } from '../../scripts/lib/engines.mjs';
import { judgeCronLine, cronRowFor, CRON_ROWS } from '../../scripts/lib/lanes.mjs';

const ROOT = path.resolve(__dirname, '../..');
const real = loadEngines();
let dir = '';
let offFile = '';
let onFile = '';
const calls = () => (fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean) : []);
const agyCalls = () => calls().filter((l) => /\/agy /.test(l));

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engines-skip-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  const flip = (status: string) => {
    const t = JSON.parse(JSON.stringify(real));
    const a = t.engines.find((e: { id: string }) => e.id === 'agy');
    a.status = status;
    if (status === 'unavailable') Object.assign(a, { since: '2026-12-11', issue: 2182, review_by: '2026-12-31' });
    else delete a.review_by;
    return t;
  };
  offFile = path.join(dir, 'off.json');
  onFile = path.join(dir, 'on.json');
  fs.writeFileSync(offFile, JSON.stringify(flip('unavailable')));
  fs.writeFileSync(onFile, JSON.stringify(flip('available')));
  for (const cli of ['agy', 'claude']) {
    const f = path.join(dir, 'bin', cli);
    fs.writeFileSync(f, `#!/bin/sh\necho "$0 $*" >> ${dir}/calls.log\necho '{}'\n`);
    fs.chmodSync(f, 0o755);
  }
});

const run = (args: string[], file: string) => spawnSync(process.execPath, args, {
  cwd: ROOT, encoding: 'utf8', timeout: 60_000,
  // no MONGODB_URI, no keys: a lane that went past its skip would fail loudly, not quietly read
  env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, NODE_ENV: 'test', SL_ENGINES_FILE: file },
});

describe('a lane whose engine is flipped to unavailable', () => {
  const LANES: [string, string[]][] = [
    ['cli-ocr-lane correct', ['scripts/batch/cli-ocr-lane.mjs', 'correct']],
    ['cli-translate-lane finish', ['scripts/batch/cli-translate-lane.mjs', 'finish']],
    ['cli-translate-lane stale', ['scripts/batch/cli-translate-lane.mjs', 'stale']],
    ['siku-translate-lane run', ['scripts/batch/siku-translate-lane.mjs', 'run']],
    ['images-agy-queue', ['scripts/workers/images-agy-queue.mjs']],
    ['model-swap watch', ['scripts/maintenance/model-swap.mjs', 'watch', '--dry-run']],
    ['[CATALOGUE-AGY] catalogue-agy-lane', ['scripts/workers/catalogue-agy-lane.mjs']],
  ];
  for (const [who, args] of LANES) {
    it(`${who}: exit 0, one line naming the file, zero agy calls`, () => {
      const before = agyCalls().length;
      const r = run(args, offFile);
      expect(r.status, r.stderr).toBe(0);
      const lines = r.stdout.split('\n').filter(Boolean);
      expect(lines.at(-1)).toBe(`${who}: engine agy is unavailable since 2026-12-11 (#2182, review by 2026-12-31) in infrastructure/engines.json; nothing called, no probe, no quota read. Exit 0.`);
      expect(agyCalls().length - before).toBe(0);
      expect(engineOffLine(r.stdout)).toEqual({ engine: 'agy', line: lines.at(-1) });
    }, 70_000);
  }
});

describe('the shared /quota read (agy-pools readQuotaStdout)', () => {
  const probe = `import('./scripts/lib/agy-pools.mjs').then((m) => { m.readQuotaStdout(null); })`;
  it('reads once with agy available (positive control) and never with agy unavailable', () => {
    const c0 = agyCalls().length;
    expect(run(['-e', probe], onFile).status).toBe(0);
    const c1 = agyCalls().length;
    expect(c1 - c0).toBe(1);
    expect(agyCalls().at(-1)).toMatch(/agy -p \/quota/);
    expect(run(['-e', probe], offFile).status).toBe(0);
    expect(agyCalls().length - c1).toBe(0);
  }, 70_000);
});

describe('the shared agy caller (agy-cli agyCall / agyQuota): the backstop for every caller no lane gate covers', () => {
  // AGY_QUOTA_CACHE points at an empty dir so agyQuota has no cached reply and would read; AGY_LEDGER_* unset is fine.
  const probe = `import('./scripts/lib/agy-cli.mjs').then(async (m) => { const q = m.agyQuota(''); const r = await m.agyCall(['-p', 'hi', '--model', m.AGY_QUOTA_MODEL], process.cwd(), { agyHome: '' }); console.log(r.err); console.log(JSON.stringify({ q, cls: r.cls, off: !!r.engine_unavailable, not_called: !!r.not_called })); })`;
  const go = (file: string) => spawnSync(process.execPath, ['-e', probe], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, NODE_ENV: 'test', SL_ENGINES_FILE: file, AGY_QUOTA_CACHE: path.join(dir, 'qcache') } });
  it('with agy unavailable: no CLI start at all, a quota result (as agy-guard gives a flagged login), /quota unread', () => {
    const c0 = agyCalls().length;
    const r = go(offFile);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1)!)).toEqual({ q: null, cls: 'quota', off: true, not_called: true });
    expect(agyCalls().length - c0).toBe(0);
    // its reason is not a lane skip line: a caller that stopped on it is not read as `off` by situation
    expect(engineOffLine(r.stdout.trim().split('\n').slice(0, -1).join('\n'))).toBeNull();
  }, 70_000);
  it('with agy available (positive control): the CLI is started for the /quota read and the call', () => {
    const c0 = agyCalls().length;
    const r = go(onFile);
    expect(r.status, r.stderr).toBe(0);
    expect(agyCalls().length - c0).toBe(2);
  }, 70_000);
});

describe('skipIfEngineUnavailable', () => {
  it('exits 0 with the line when the engine is off, goes on when it is on or the file is unreadable', () => {
    const logs: string[] = [];
    const exits: number[] = [];
    const opts = (table: unknown) => ({ table, log: (s: string) => logs.push(s), exit: (c: number) => exits.push(c) });
    expect(skipIfEngineUnavailable('agy', 'x', opts(loadEngines(offFile)))).toBe(true);
    expect(exits).toEqual([0]);
    expect(skipIfEngineUnavailable('agy', 'x', opts(loadEngines(onFile)))).toBe(false);
    expect(skipIfEngineUnavailable('claude-opus-5-5', 'x', opts(loadEngines(offFile)))).toBe(false);
    expect(skipIfEngineUnavailable('agy', 'x', opts(null))).toBe(false);
    expect(exits).toEqual([0]);
    expect(logs.at(-1)).toMatch(/could not be read.*box flags still apply/);
    expect(engineSkipLine(null, 'agy', 'x')).toBeNull();
  });
});

describe('situation: an off line is not red', () => {
  const today = new Date().toISOString().slice(0, 10);
  const row = CRON_ROWS.find((r) => r.status === 'current' && r.writes && r.match?.script && !(r.review_by && today > r.review_by));
  it('IDLE 7 DAYS is not raised for a line whose log ends on the skip line, and is raised otherwise', () => {
    expect(row).toBeTruthy();
    const line = { cmd: `node scripts/x/${row!.match.script}${row!.match.mode ? ` ${row!.match.mode}` : ''} ${(row!.match.has ?? []).join(' ')} >> /var/log/x.log 2>&1`, schedule: '*/10 * * * *', stage: 'ocr', script: `scripts/x/${row!.match.script}`, mode: row!.match.mode ?? null, disabled: false, one_shot: false };
    expect(cronRowFor(row!.box, line)?.id).toBe(row!.id);
    const now = new Date();
    const laneTotals = { [row!.writes]: 0 };
    const skip = `run started\n${engineSkipLine(loadEngines(offFile), 'agy', 'lane')}\n`;
    const flags = (tail: string) => judgeCronLine(row!.box, line, { now, laneTotals, logAt: now.toISOString(), logTail: tail }).map((r: { flag: string }) => r.flag);
    expect(flags('wrote 0 pages\n')).toContain('IDLE 7 DAYS');
    expect(flags(skip)).not.toContain('IDLE 7 DAYS');
    expect(engineOffLine('a\nb\n')).toBeNull();
  });
});
