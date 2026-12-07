// PRIOR ART: tests/unit/agy-judge-calibration.test.ts (paired-fifths' reader fields and account list, v3 #553) and
// spare-lane-qa-pause.test.ts (the spare lane run under python3 with the box stubbed). This adds what #1490 moved and
// added: the floor, the fallback to claude -p, one judge per test, and the agy trigger.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { AgyJudgePool, agyJudgeRoom, freshGate, judgeWindow, lockJudge, agyJudgeCall, JUDGE_LOCK, AGY_PER_ACCOUNT } from '../../scripts/lib/agy-opus-judge.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { agyClaudeJudgeGate, agyTosSuspended, AGY_CLAUDE_FLOOR } from '../../scripts/lib/agy-cli.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import * as pfc from '../../scripts/eval/paired-fifths-check.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { readerOf } from '../../scripts/audit/repair-recheck.mjs';

const q = (weekly: number | null, h5: number | null) => ({ gemini: { weekly: 0.5, h5: 0.5 }, claude: { weekly, h5 } });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-judge-1490-'));
const quiet = () => {};

describe('the Claude floor', () => {
  it('opens an account only while both Claude buckets hold 10%', () => {
    expect(AGY_CLAUDE_FLOOR).toBe(0.1);
    expect(agyClaudeJudgeGate('', { quota: q(1, 1) }).ok).toBe(true);
    expect(agyClaudeJudgeGate('', { quota: q(0.1, 0.1) }).ok).toBe(true);
    expect(agyClaudeJudgeGate('', { quota: q(0.099, 1) }).ok).toBe(false);
    expect(agyClaudeJudgeGate('', { quota: q(1, 0.05) }).ok).toBe(false);
    expect(agyClaudeJudgeGate('', { quota: q(null, 1) }).ok).toBe(false); // unreadable bucket: closed
    expect(agyClaudeJudgeGate('', { quota: null }).ok).toBe(false); // unreadable quota: closed
  });
  it('the pool spends only open accounts, 2 calls at once each, and an account once off stays off', () => {
    let left: Record<string, number> = { '': 0.5, '/h/.agy-james': 0.05, '/h/.agy-milo': 0.9 };
    const gate = (h: string) => agyClaudeJudgeGate(h, { quota: q(left[h], 1) });
    const pool = new AgyJudgePool({ accounts: Object.keys(left), gate, log: quiet });
    expect(pool.read()).toEqual(['', '/h/.agy-milo']);
    expect(AGY_PER_ACCOUNT).toBe(2);
    expect(pool.homes(10)).toEqual(['', '/h/.agy-milo', '', '/h/.agy-milo']);
    expect(pool.homes(3)).toHaveLength(3);
    // james recovers above the floor: still off for this run (as paired fifths has always done)
    left = { ...left, '/h/.agy-james': 1 };
    expect(pool.read()).toEqual(['', '/h/.agy-milo']);
    expect(pool.off('')).toBe(true); // a quota answer: off, milo still open
    expect(pool.off('/h/.agy-milo')).toBe(false); // the last one: nothing left
    expect(pool.homes(4)).toEqual([]);
  });
});

describe('an account Google suspended (ToS, v3 #182)', () => {
  it('is closed before its quota is read: /quota answers on a suspended account, its calls do not (v3 #1409)', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '.agy-james.suspended'), '2026-12-06T10:10:23Z\n');
    expect(agyTosSuspended('/root/.agy-james', dir)).toBe('2026-12-06T10:10:23Z');
    expect(agyTosSuspended('/root/.agy-milo', dir)).toBeNull();
    fs.writeFileSync(path.join(dir, 'main.suspended'), '2026-12-06T06:00:00Z\n');
    expect(agyTosSuspended('', dir)).toBe('2026-12-06T06:00:00Z');
    const g = freshGate('/root/.agy-james', { suspended: (h: string) => agyTosSuspended(h, dir) });
    expect(g.ok).toBe(false);
    expect(g.reason).toMatch(/suspended by Google/);
  });
});

describe('the fallback', () => {
  it('agy-opus while any account holds the floor, else claude-p', () => {
    const open = (ok: Record<string, boolean>) => agyJudgeRoom({ accounts: Object.keys(ok), gate: (h: string) => ({ ok: ok[h], reason: ok[h] ? 'room' : 'low' }) });
    expect(open({ '': false, '/h/.agy-milo': true })).toMatchObject({ open: true, judge: 'agy-opus' });
    expect(open({ '': false, '/h/.agy-milo': false })).toMatchObject({ open: false, judge: 'claude-p' });
    expect(open({}).judge).toBe('claude-p');
    expect(open({ '/h/.agy-milo': true }).accounts).toEqual([{ account: '.agy-milo', ok: true, reason: 'room; no Claude week running' }]);
  });
});

describe('spend down, not spend first (Derek 2026-12-02)', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const q = (reset: string | null) => ({ claude: { weekly: 0.9, h5: 1, weeklyReset: reset } });
  it('opens a new test only in the last 48 h of the Claude week, or when no week runs', () => {
    expect(judgeWindow(q('2026-12-08T11:44:05Z'), now).ok).toBe(false); // day one of the week: claude -p
    expect(judgeWindow(q('2026-12-03T23:00:00Z'), now).ok).toBe(true); // 47 h left: spend it down
    expect(judgeWindow(q('1970-01-01T00:00:00Z'), now).ok).toBe(true); // unused this week
    expect(judgeWindow(q(null), now).ok).toBe(true);
  });
  it('a room with every account early in its week falls back to claude-p', () => {
    const gate = () => ({ ok: true, reason: 'room', quota: q('2026-12-08T11:44:05Z') });
    expect(agyJudgeRoom({ accounts: ['', '/h/.agy-milo'], gate, now })).toMatchObject({ open: false, judge: 'claude-p' });
    const late = (h: string) => ({ ok: true, reason: 'room', quota: q(h ? '2026-12-03T12:00:00Z' : '2026-12-08T11:44:05Z') });
    expect(agyJudgeRoom({ accounts: ['', '/h/.agy-milo'], gate: late, now })).toMatchObject({ open: true, judge: 'agy-opus' });
  });
});

describe('one judge per test', () => {
  it('a test directory keeps the path of its first call and refuses the other', () => {
    const d = tmp();
    expect(lockJudge(d, 'agy-opus')).toBe('agy-opus');
    expect(JSON.parse(fs.readFileSync(path.join(d, JUDGE_LOCK), 'utf8')).judge).toBe('agy-opus');
    expect(lockJudge(d, 'agy-opus')).toBe('agy-opus');
    expect(lockJudge(d, undefined)).toBe('agy-opus'); // a resume without --judge keeps the stored path
    expect(() => lockJudge(d, 'claude-p')).toThrow(/one judge per test/);
    expect(lockJudge(tmp(), undefined)).toBe('claude-p'); // the default
    expect(() => lockJudge(tmp(), 'gpt')).toThrow(/--judge must be one of/);
  });
  it('a one-page judge call that did not open its image is no verdict', async () => {
    const run = async (opened: string[]) => {
      const ws = tmp();
      const call = async () => {
        fs.writeFileSync(path.join(ws, '.agents', 'gate.jsonl'), opened.map((f) => JSON.stringify({ tool: 'read_file', decision: 'allow', path: path.join(ws, f) })).join('\n') + '\n');
        return { text: '{"accept": true, "fidelity": 5, "defects": []}', cls: null };
      };
      return agyJudgeCall('prompt', ws, '/h/.agy-milo', { call, images: ['page.jpg'] });
    };
    expect(await run(['page.jpg'])).toMatchObject({ cls: null, via: 'agy', pool: '.agy-milo' });
    expect(await run([])).toMatchObject({ text: '', cls: 'image_not_opened' });
  });
  it('paired fifths still exports the moved names, unchanged', () => {
    expect(pfc.JUDGES).toEqual(['claude-p', 'agy-opus']);
    expect(pfc.AGY_PER_ACCOUNT).toBe(2);
    expect(pfc.accountName('')).toBe('default');
    expect(typeof pfc.agyJudgeCall).toBe('function');
  });
  it('a re-check row names its reader', () => {
    expect(readerOf([{ model: 'claude-opus-5-5' }])).toEqual({ kind: 'model', model: 'claude-opus-5-5', image_opened: true, via: 'claude-p' });
    expect(readerOf([{ model: 'claude-opus-5-5-high', via: 'agy', pool: '.agy-milo' }, { via: 'agy', pool: '.agy-milo' }]))
      .toEqual({ kind: 'model', model: 'claude-opus-5-5-high', image_opened: true, via: 'agy', pool: '.agy-milo' });
    expect(readerOf([{ via: 'agy', pool: 'default' }, { via: 'agy', pool: '.agy-james' }]).pool).toBe('mixed');
  });
});

// ── the spare lane (python), box stubbed ──
function py(body: string): string {
  const code = `
import importlib.util, datetime as dt, json
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.DRY = True
m.log = lambda s: print(s)
m.STATE = "/nonexistent/state.json"
m.PF_STOP = "/nonexistent/STOP"
${body}
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}
const ROOM_OPEN = 'm.ROOM["r"] = {"open": True, "judge": "agy-opus", "accounts": [{"account": ".agy-milo", "ok": True, "reason": "judging"}]}';
const ROOM_SHUT = 'm.ROOM["r"] = {"open": False, "judge": "claude-p", "accounts": [{"account": "default", "ok": False, "reason": "Claude h5 5.0% left"}]}';
const OWED = 'm.recheck_owed = lambda state, running: {"wave": "/j/spare-fix-202612010000-gex45-1", "run_id": "spare-fix-202612010000", "written": 12}';
const ROUTE = 'm.route_test_pick = lambda: {"cell": "latin/print", "no_route": 40, "candidates": ["a", "b"]}';

describe('spare lane: the judge it chooses', () => {
  it('a window re-check or route test takes agy-opus when agy has room, claude-p when not', () => {
    expect(py(`${ROOM_OPEN}\nprint(m.judge_for_test())`)).toMatch(/agy-opus$/);
    expect(py(`${ROOM_SHUT}\nprint(m.judge_for_test())`)).toMatch(/judge: claude-p — agy Claude no room[\s\S]*claude-p$/);
    // an unreadable room read is no room
    expect(py(`m.JUDGE_HELPER = "/nonexistent.mjs"\nprint(m.judge_for_test())`)).toMatch(/claude-p$/);
  });
  it('the briefs carry the judge to the job', () => {
    const recheck = py(`print(m.RECHECK_BRIEF.format(sl="/sl", base="/b", name="n", wave="w", written=3, run_id="r", max=20, calls=40, judge="agy-opus", via="agy"))`);
    expect(recheck).toContain('--judge=agy-opus --apply');
    expect(recheck).toContain('reader.via agy');
    const route = py(`print(m.ROUTE_BRIEF.format(sl="/sl", base="/b", name="n", cell="c", n=1, candidates="a", decision="d", pages=30, helper="h", agy="no", slug="s", judge="agy-opus"))`);
    expect(route).toContain('judge.mjs judge --out=<dir> --judge=agy-opus');
  });
});

describe('spare lane: the agy trigger', () => {
  const state = '{"tried": {}}';
  it('starts the owed re-check on agy-opus when agy has room', () => {
    const out = py(`${ROOM_OPEN}\n${OWED}\nprint(m.agy_tick("a@x", "on pace", ${state}, []))`);
    expect(out).toMatch(/start spare-recheck-202612010000-gex45-1 .*judge agy-opus/);
    expect(out).toMatch(/True$/);
  });
  it('else a route test, on agy-opus', () => {
    const out = py(`${ROOM_OPEN}\nm.recheck_owed = lambda s, r: None\n${ROUTE}\nm.box_slug = lambda: "gex45-1"\nprint(m.agy_tick("a@x", "on pace", ${state}, []))`);
    expect(out).toMatch(/start spare-route-\d{8}-gex45-1 .*judge agy-opus/);
    expect(out).toMatch(/True$/);
  });
  it('starts nothing when agy has no room (the Claude window decides then)', () => {
    const out = py(`${ROOM_SHUT}\n${OWED}\n${ROUTE}\nprint(m.agy_tick("a@x", "on pace", ${state}, []))`);
    expect(out).not.toContain('start spare-');
    expect(out).toMatch(/no room[\s\S]*False$/);
  });
  it('one judge job on the box at a time: a running re-check or route test holds it', () => {
    for (const running of ['spare-recheck-x', 'spare-route-20261201-gex45-1']) {
      const out = py(`${ROOM_OPEN}\n${OWED}\n${ROUTE}\nprint(m.agy_tick("a@x", "on pace", ${state}, ["${running}"]))`);
      expect(out).not.toContain('start spare-');
      expect(out).toMatch(/one judge job at a time[\s\S]*False$/);
    }
  });
  it('at most one route test a day from the trigger', () => {
    const recent = `{"tried": {}, "agy_tick": {"route_at": (m.NOW - dt.timedelta(hours=3)).isoformat()}}`;
    const out = py(`${ROOM_OPEN}\nm.recheck_owed = lambda s, r: None\n${ROUTE}\nprint(m.agy_tick("a@x", "on pace", ${recent}, []))`);
    expect(out).not.toContain('start spare-route');
    expect(out).toMatch(/False$/);
  });
  it('runs on an on-pace account mid-week, outside the last 48 h, and never past the on-pace line', () => {
    const run = (weekly: number) => py(`
reset = (m.NOW + dt.timedelta(days=4)).isoformat()
limits = {"weekly_all": {"percent": ${weekly}, "resets_at": reset}, "session": {"percent": 10}}
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.box_ready = lambda: "yes"
m.daily_repair = lambda email, why, state: False
m.pending_digest = lambda state: None
${ROOM_OPEN}
${OWED}
m.main()
`);
    expect(run(60)).toMatch(/start spare-recheck-.*judge agy-opus/); // fair share ~43%: on pace, nothing spare
    expect(run(88)).not.toContain('start spare-');                    // above REPAIR_WEEKLY_MAX (85)
  });
});

describe('spare lane: a refused start does not hold the run', () => {
  it('a route claim refused lets the run go on to issue work', () => {
    const out = py(`${ROOM_OPEN}
m.DRY = False
m.recheck_owed = lambda s, r: None
${ROUTE}
m.box_slug = lambda: "gex45-1"
m.save_state = lambda s: None
class R:
    stdout = '{"ok": false, "why": "another box holds latin/print"}'
m.subprocess.run = lambda *a, **k: R()
print(m.agy_tick("a@x", "on pace", {"tried": {}}, []))`);
    expect(out).toMatch(/claim was refused[\s\S]*False$/);
  });
});
