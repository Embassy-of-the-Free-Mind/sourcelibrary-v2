/**
 * Two spare-lane behaviours (v3#930, 2026-11-28):
 * - The QA pause: while $PF_BASE/STOP exists the lane starts no paired-fifths round (Derek: "enough QA to stop checking
 *   for now till we clean up more"). The repair waves are not paused by it.
 * - job_started: `claude-job.sh start` prints "route check: ..." above its "started job-" line, so a first-line test
 *   logged every daily repair as refused and asked for it again every 30 minutes.
 * Runs the real module under python3 with the box stubbed out.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function py(body: string): string {
  const code = `
import importlib.util, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
${body}
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

function drain(stop: string | null, fixPool: string): string {
  return py(`
reset = (m.NOW + dt.timedelta(hours=5)).isoformat()
limits = {"weekly_all": {"percent": 91, "resets_at": reset}, "session": {"percent": 0}}
m.STATE = "/nonexistent/state.json"
m.DRY = True
m.PF_STOP = ${stop ? JSON.stringify(stop) : '"/nonexistent/STOP"'}
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.box_ready = lambda: "yes"
m.pending_digest = lambda state: None
m.fix_pending = lambda: ${fixPool}
m.route_test_pick = lambda: {"cell": None, "why": "test: no testable cell"}  # else node and Mongo (v3#1409)
m.repair_pending = lambda state: None
m.census_pending = lambda state: None
m.log = lambda s: print(s)
m.main()
`);
}

function stopFile(text: string): string {
  const stop = join(mkdtempSync(join(tmpdir(), 'pf-stop-')), 'STOP');
  writeFileSync(stop, text);
  return stop;
}

describe('the QA pause', () => {
  const thin = '{"pages": 10, "books": 5, "stopped": None}';
  const full = '{"pages": 5000, "books": 1200, "stopped": None}';
  it('without the STOP file, the account-week\'s one paired-fifths round starts, whatever the pool (v3#1409)', () => {
    expect(drain(null, thin)).toContain('start spare-pf-');
    expect(drain(null, full)).toContain('start spare-pf-');
  });
  it('with the STOP file, no paired-fifths round starts, and the log says why', () => {
    const out = drain(stopFile('paused 2026-11-28 (test)'), thin);
    expect(out).not.toContain('start spare-pf-');
    expect(out).toContain('QA rounds are paused');
  });
  it('the pause does not stop the repair waves', () => {
    expect(drain(stopFile('paused'), full)).toContain('start spare-fix-');
  });
});

describe('job_started', () => {
  it('finds the started line below the route check', () => {
    expect(py(`print(m.job_started("route check: skip: not an OCR/translation write brief\\nstarted job-x (tmux) -> /log"))`)).toBe('True');
  });
  it('a refusal is not a start', () => {
    expect(py(`print(m.job_started("route check: skip\\nwarn: #627 had a job land\\nREFUSED: x"))`)).toBe('False');
    expect(py(`print(m.job_started("timed out"))`)).toBe('False');
  });
});
