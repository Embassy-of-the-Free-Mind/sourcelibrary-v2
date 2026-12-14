/**
 * The spare lane's final stage: in an account's last 6 hours, quota left would expire unused, so the lane
 * runs on up to 99%. Accounts used to expire at 91-94%, because the lane stopped at 92% whatever the time.
 * Runs the real decide() under python3.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

function decide(percent: number, hoursLeft: number, session = 0): string {
  const code = `
import importlib.util, json, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
reset = (m.NOW + dt.timedelta(hours=${hoursLeft})).isoformat()
print(m.decide({"weekly_all": {"percent": ${percent}, "resets_at": reset}, "session": {"percent": ${session}}})[0])
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

/** Runs the real main() with the box stubbed out, and reports which kind of work it chose. */
function chooses(percent: number, hoursLeft: number, digest: string | null = null, pool = 'None', qaPaused = false): string {
  const code = `
import importlib.util, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
reset = (m.NOW + dt.timedelta(hours=${hoursLeft})).isoformat()
limits = {"weekly_all": {"percent": ${percent}, "resets_at": reset}, "session": {"percent": 0}}
m.STATE = "/nonexistent/state.json"
m.PF_STOP = ${qaPaused ? '__import__("tempfile").NamedTemporaryFile(delete=False).name' : '"/nonexistent/STOP"'}  # the boxes hold a real spare-pf/STOP pause (#1274)
m.route_test_pick = lambda: {"cell": None, "why": "test: no testable cell"}  # else node and Mongo (v3#1409)
m.DRY = True
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.last_hour_tick = lambda state: None  # v3 #1950: else it reads the real logins and poll, and may schedule a runner
m.box_ready = lambda: "yes"  # the lane asks claude-job.sh where, which a CI runner or a laptop does not have
m.pick_from_needs = lambda tried, area: ({"number": 1, "title": "an issue"}, "needs")
m.pick_issue = lambda tried: {"number": 1, "title": "an issue"}
m.pending_digest = lambda state: ${digest ? JSON.stringify(digest) : 'None'}
m.fix_pending = lambda: ${pool}  # the v3#930 flag pool; None = unreadable
m.repair_pending = lambda state: None  # else it runs node in the box's checkout; only gex45/cloudlayer skip it by host (#1121)
m.census_pending = lambda state: None  # same: the v2#5055 census asks node in /root/sourcelibrary, with the production env
m.log = lambda s: s.startswith("start ") and print(s.split(" ")[0] + " " + s.split(" ")[1])
m.main()
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

describe('what the drain runs', () => {
  it('is the account-week\'s paired-fifths round first, though an issue is eligible (v3#1409)', () => {
    expect(chooses(91, 5)).toContain('spare-pf-');
  });
  it('is a repair wave when flagged pages wait and QA is paused or done (v3#930, v3#1409)', () => {
    expect(chooses(91, 5, null, '{"pages": 5000, "books": 900, "stopped": None}', true)).toContain('spare-fix-');
  });
  it('is still an issue before then', () => {
    expect(chooses(85, 7)).toBe('start spare-1');
  });
});

describe('the weekly reflection (#8632)', () => {
  const d = '/mnt/x/loop/2099-01-05/digest.md';
  it('runs once a new digest is waiting, in the last 48 hours, before an eligible issue', () => {
    expect(chooses(60, 30, d)).toMatch(/^start spare-reflect-\d{8}$/);
  });
  it('waits outside the last 48 hours and inside the last 12, and gives way to the drain', () => {
    expect(chooses(30, 72, d)).toBe('start spare-1');
    expect(chooses(80, 10, d)).toBe('start spare-1');
    expect(chooses(91, 5, d)).toContain('spare-pf-');
  });
  it('is not started when no digest is waiting', () => {
    expect(chooses(60, 30)).toBe('start spare-1');
  });
});

describe('pending_digest', () => {
  it('names the newest week once, none after it is recorded or for an older week re-finished; never on gex45 or a guest', () => {
    const code = `
import importlib.util, os, tempfile, time
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
root = tempfile.mkdtemp()
for i, day in enumerate(["2099-01-05", "2099-01-12"]):
    os.makedirs(os.path.join(root, day)); p = os.path.join(root, day, "digest.md"); open(p, "w").write("x")
    os.utime(p, (time.time() + i, time.time() + i))
m.LOOP_DIR, m.GUEST, m.GEX45 = root, False, False
newest = m.pending_digest({})
print(newest.endswith("2099-01-12/digest.md"), m.pending_digest({"reflect": {"last_digest": newest}}))
# an older week finished again (fresh mtime) is not a new digest
os.utime(os.path.join(root, "2099-01-05", "digest.md"), (time.time() + 99, time.time() + 99))
print(m.pending_digest({"reflect": {"last_digest": newest}}))
m.GEX45 = True
print(m.pending_digest({}))
`;
    const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n')).toEqual(['True None', 'None', 'None']);
  });
});

describe('spare lane decide()', () => {
  it('starts at 91% with 5 hours left, where it used to sit idle', () => {
    expect(decide(91, 5)).toBe('start');
    expect(decide(95, 5)).toBe('start');
  });
  it('stops at 99%, and on a full session window', () => {
    expect(decide(99, 5)).toBe('stop');
    expect(decide(50, 5, 85)).toBe('stop');
  });
  it('starts nothing in the final hour, when a job would spill into the new week', () => {
    expect(decide(91, 0.5)).toBe('idle');
  });
  it('holds off while the session window is nearly full', () => {
    expect(decide(91, 5, 75)).toBe('idle');
  });
  it('keeps the old limits before the last 6 hours', () => {
    expect(decide(91, 7)).toBe('idle');
    expect(decide(93, 7)).toBe('stop');
    expect(decide(85, 7)).toBe('start');
  });
  it('does not treat a reset already past as a drain', () => {
    expect(decide(95, -1)).toBe('stop');
  });
});

/**
 * The lane asks before it starts (v3 #70). On 2026-11-12 gex45 had 13% of its root disk free: the lane checked only
 * the 1-minute load, called `claude-job.sh start` every 30 minutes, and each refusal paged Derek at high priority.
 * Runs the real main(), not in dry-run, with every command the lane would run recorded instead of run.
 */
function runsWith(where: string, percent = 85, hoursLeft = 7): { log: string; calls: string[][]; limitOff: boolean } {
  const code = `
import importlib.util, json, os, tempfile, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
reset = (m.NOW + dt.timedelta(hours=${hoursLeft})).isoformat()
limits = {"weekly_all": {"percent": ${percent}, "resets_at": reset}, "session": {"percent": 0}}
d = tempfile.mkdtemp()
m.STATE = os.path.join(d, "state.json")
m.AUDIT_BASE = os.path.join(d, "audit")
m.PF_BASE = os.path.join(d, "pf")
m.PF_STOP = os.path.join(d, "pf", "STOP")
m.DRY = False
os.environ.pop("JOB_IGNORE_LIMIT", None)
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.last_hour_tick = lambda state: None  # v3 #1950: else it reads the real logins and poll, and may schedule a runner
m.pick_from_needs = lambda tried, area: ({"number": 1, "title": "an issue"}, "needs")
calls, seen = [], {}
def sh(*cmd, timeout=60):
    calls.append([c for c in cmd][:3])
    if cmd[1:2] == ("where",):
        seen["limit_off"] = os.environ.get("JOB_IGNORE_LIMIT") == "1"
        return ${JSON.stringify(where)}
    return ""
m.sh = sh
m.fix_pending = lambda: None  # the v3#930 flag pool, unreadable here
m.route_test_pick = lambda: None  # else node and Mongo (v3#1409); the week's pf round goes first anyway
m.ROOM["r"] = {"open": False, "judge": "claude-p", "accounts": []}  # the agy judge room (#1490), else node and /quota
m.repair_pending = lambda state: None  # else it runs node in the box's checkout (#1121)
m.census_pending = lambda state: None  # same, for the v2#5055 census
logs = []
m.log = logs.append
m.main()
print(json.dumps({"log": " | ".join(logs), "calls": calls, "limitOff": seen.get("limit_off", False)}))
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return JSON.parse(r.stdout.trim().split('\n').pop()!);
}
const WHERE = 'host=gex45 cores=20 load1=109.56 load5=95.57 mem_free_mb=25152 job_disk_free_gb=74 root_free_gb=56 root_free_pct=13 live_jobs=2 weekly_pct=5 account=a@x';
const verbs = (calls: string[][]) => calls.map((c) => c.slice(1, 3).join(' '));

describe('the spare lane asks claude-job.sh where before it starts a job', () => {
  it('starts when the box says ready=yes, after asking', () => {
    const r = runsWith(`${WHERE} ready=yes pace=-\n`);
    expect(verbs(r.calls)).toEqual(['where', 'issue edit', 'start spare-1']);
    expect(r.log).toContain('start spare-1');
  });
  it('waits when the box says no: no start to be refused and paged, and the issue is not claimed', () => {
    const r = runsWith(`${WHERE} ready=no:root-13pct-free,load-4.78-per-core pace=-\n`);
    expect(verbs(r.calls)).toEqual(['where']);
    expect(r.log).toContain('but this box is not ready for a job (no:root-13pct-free,load-4.78-per-core)');
  });
  it('waits when the wrapper gives no answer', () => {
    const r = runsWith('');
    expect(verbs(r.calls)).toEqual(['where']);
    expect(r.log).toContain('no:where-gave-no-answer');
  });
  it('asks with the weekly limit switched off while it drains, so the drain is not held at 90%', () => {
    const r = runsWith(`${WHERE} ready=yes pace=-\n`, 93, 5);
    expect(r.limitOff).toBe(true);
    expect(verbs(r.calls)[0]).toBe('where');
    expect(verbs(r.calls).some((v) => v.startsWith('start spare-pf-'))).toBe(true);
  });
});

/** The last-hour branch (v3 #1950): what last_hour_due() decides for logins whose resets are minutes_left away. */
function lastHour(logins: Array<[string, string, number, number]>, done: string[] = []): Array<Record<string, unknown>> {
  const code = `
import importlib.util, json, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
rows = json.loads(${JSON.stringify(JSON.stringify(logins))})
poll = {"accounts": [{"email": e, "ok": True, "limits": [{"key": "weekly_all:all", "percent": pct, "resets_at": (m.NOW + dt.timedelta(minutes=mins)).isoformat()}]} for d, e, pct, mins in rows]}
logins = [(d, e) for d, e, pct, mins in rows]
done = {}
for d, e, pct, mins in rows:
    for k in ${JSON.stringify(done)}:
        if k == e:
            done[f"{e}|{m.NOW + dt.timedelta(minutes=mins) + dt.timedelta(minutes=30):%Y-%m-%dT%H}"] = {}
print(json.dumps(m.last_hour_due(logins, poll, done)))
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return JSON.parse(r.stdout.trim().split('\n').pop()!);
}

describe('the last hour (v3 #1950)', () => {
  it('schedules a runner at reset - 1 h for every login whose reset is 90 minutes away or less, not only the box\'s own', () => {
    const r = lastHour([['/root/.claude', 'a@x', 60, 80], ['/root/.claude-teamacct', 't@x', 9, 45], ['/root/.claude-derek', 'd@x', 30, 600]]);
    expect(r.map((x) => x.act)).toEqual(['schedule', 'schedule', 'wait']);
    expect(r[0].delay_s).toBeGreaterThan(19 * 60);
    expect(r[0].delay_s).toBeLessThanOrEqual(20 * 60);
    expect(r[1].delay_s).toBe(0);  // already inside the last hour: start now
    expect(String(r[1].dir)).toBe('/root/.claude-teamacct');
  });
  it('schedules once per account-week', () => {
    expect(lastHour([['/root/.claude', 'a@x', 60, 40]], ['a@x'])[0].act).toBe('done');
  });
  it('skips a login at 99% of its week: nothing left to spend', () => {
    expect(lastHour([['/root/.claude', 'a@x', 99, 40]])[0].act).toBe('skip');
  });
  it('does nothing for a reset already past', () => {
    expect(lastHour([['/root/.claude', 'a@x', 50, -5]])[0].act).toBe('wait');
  });
  it('still starts no job SESSION in the final hour: that hour is the runner\'s', () => {
    expect(decide(91, 0.5)).toBe('idle');
  });
});
