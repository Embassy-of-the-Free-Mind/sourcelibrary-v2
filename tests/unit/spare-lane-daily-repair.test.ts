/**
 * The daily repair (v3#627) is purpose work, not spare-quota work. It waited for "spare" that main's shared account never
 * had mid-week, and the drain skipped it, so it never ran while 171 pages in 74 books had their English withheld
 * (2026-11-27). Runs the real main() under python3 with the box stubbed out.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

function run(percent: number, hoursLeft: number, { session = 0, pending = '"30 page(s) in this round (30 contained, 0 queued)"', fixPool = 'None', census = 'None' } = {}): string {
  const code = `
import importlib.util, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
reset = (m.NOW + dt.timedelta(hours=${hoursLeft})).isoformat()
limits = {"weekly_all": {"percent": ${percent}, "resets_at": reset}, "session": {"percent": ${session}}}
m.STATE = "/nonexistent/state.json"
m.DRY = True
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.box_ready = lambda: "yes"
m.pick_from_needs = lambda tried, area: ({"number": 1, "title": "an issue"}, "needs")
m.pick_issue = lambda tried: {"number": 1, "title": "an issue"}
m.pending_digest = lambda state: None
m.fix_pending = lambda: ${fixPool}
m.route_test_pick = lambda: {"cell": None, "why": "test: no testable cell"}  # else node and Mongo (v3#1409)
m.agy_tick = lambda *a: False  # the agy judge trigger (#1490) is tested in agy-opus-judge-1490.test.ts; else node and /quota
import tempfile
m.PF_STOP = tempfile.NamedTemporaryFile(delete=False).name  # QA rounds paused, so the window goes on to the waves (v3#1409)
m.repair_pending = lambda state: ${pending}
m.census_pending = lambda state: ${census}
m.log = lambda s: print(s.split(" ")[0] + " " + s.split(" ")[1])
m.main()
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

describe('the daily repair runs when pages wait', () => {
  it('on an account that is merely on pace (mid-week, nothing spare)', () => {
    expect(run(50, 80)).toContain('spare-repair-');
  });
  it('on pace with nothing pending stays idle', () => {
    expect(run(50, 80, { pending: 'None' })).toMatch(/^idle/);
  });
  it('not on an account near its limit', () => {
    expect(run(88, 80)).toMatch(/^idle/);
    expect(run(50, 80, { session: 65 })).toMatch(/^idle/);
  });
  it('in the drain, before the repair waves', () => {
    const out = run(91, 5, { fixPool: '{"pages": 5000, "books": 1200, "stopped": None}' });
    expect(out).toContain('spare-repair-');
    expect(out).not.toContain('spare-fix-');
  });
  it('in the drain with nothing pending, the waves run', () => {
    expect(run(91, 5, { pending: 'None', fixPool: '{"pages": 5000, "books": 1200, "stopped": None}' })).toContain('spare-fix-');
  });
});

describe('v2#5055: an empty repair queue takes a census round of cut-off English', () => {
  const census = '"up to 6667 cut-off page(s) in 1080 book(s) in the census queue"';
  it('on pace, when no contained or queued page waits', () => {
    const out = run(50, 80, { pending: 'None', census });
    expect(out).toContain('spare-census-');
    expect(out).not.toContain('spare-repair-');
  });
  it('the contained pages still go first', () => {
    const out = run(50, 80, { census });
    expect(out).toContain('spare-repair-');
    expect(out).not.toContain('spare-census-');
  });
  it('in the drain, before the repair waves', () => {
    const out = run(91, 5, { pending: 'None', census, fixPool: '{"pages": 5000, "books": 1200, "stopped": None}' });
    expect(out).toContain('spare-census-');
    expect(out).not.toContain('spare-fix-');
  });
  it('not on an account near its limit', () => {
    expect(run(88, 80, { pending: 'None', census })).toMatch(/^idle/);
  });
});
