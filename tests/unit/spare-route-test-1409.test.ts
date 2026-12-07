// PRIOR ART: tests/unit/spare-lane-qa-pause.test.ts and spare-lane-drain.test.ts (they run the real spare-lane.py under
// python3 with the box stubbed out; this does the same for the window's new order) and repair-recheck-627.test.ts (the
// re-check's pure parts). None covers the route test or the one-round-a-week rule (v3#1409).
/**
 * v3#1409 (Derek 2026-11-30): an account's last 48 h go to fixing, not more measuring. The window starts, in order: a
 * re-check of a finished wave's pages, the account-week's ONE paired-fifths round (never while STOP exists), a route test
 * of the largest no-route cell nobody is testing and nobody tested in 14 days, then a repair wave.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chooseCell, testable, noRouteCells, cellPages, queueReport, queueFresh, offMenu, needsAgy, RETEST_DAYS, tosAccount, withoutSuspended } from '../../scripts/workers/spare-route-test.mjs';
import { REPAIR_RUN_RE } from '../../scripts/audit/repair-recheck.mjs';

const NOW = new Date('2026-12-03T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 864e5).toISOString();

// Rows shaped like the live router table's (2026-11-01-validated-7263), cut to the fields the pick reads.
const ROWS: Record<string, any> = {
  'latin-flash3/print': { decision: 'HOLD (k/n: the live route 3flash>opus has no defect verdicts)', routes: [{ id: '3flash' }, { id: '3flash>opus' }, { id: '3flash>agy-flash-low' }] },
  'greek-flash3/print': { decision: 'held', caveat: 'Derek 2026-10-14 (#6694): Greek stays on lane A', routes: [{ id: '3flash' }] },
  'greek-flash3/manuscript': { decision: 'planned', caveat: 'Derek 2026-10-14 (#6694): Greek stays on lane A', routes: [{ id: '3flash' }, { id: '3flash>opus' }] },
  'latin-flash3/manuscript': { decision: 'UNTESTED (manuscript)', routes: [{ id: '3flash' }, { id: '3flash>opus' }, { id: '3flash>agy-flash-low' }] },
  'hebrew-lite/print': { decision: 'HOLD (print: < 10 pages a route)', routes: [{ id: 'lite' }, { id: 'lite>opus' }] },
  'arabic-lite/print': { decision: 'switch', routes: [{ id: 'lite' }, { id: 'lite>opus' }] },
};
const rowOf = (c: string) => ({ row: ROWS[c] ?? null, bound: ROWS[c]?.decision === 'switch' ? 'lite>opus' : null });
// The 2026-11-23 digest's five largest no-route cells, plus a small Claude-only one.
const CELLS: [string, number][] = [['latin-flash3/print', 1580], ['greek-flash3/manuscript', 674], ['latin-flash3/manuscript', 609], ['greek-flash3/print', 574], ['sanskrit-flash3/print', 402], ['arabic-lite/print', 50], ['hebrew-lite/print', 30]];

describe('the route test the lane picks (spare-route-test.mjs chooseCell)', () => {
  it('is the cell with the most no-route pages', () => {
    const r = chooseCell({ cells: CELLS, rowOf, agyOpen: () => true, now: NOW });
    expect(r).toMatchObject({ cell: 'latin-flash3/print', no_route: 1580, needs_agy: true });
    expect(r.candidates).toEqual(['3flash', '3flash>opus', '3flash>agy-flash-low']);
  });
  it('is nothing while another box holds a live claim, and the cell again once the lease ran out', () => {
    const current = { cell: 'latin-flash3/print', job: 'spare-route-20261203-main', box: 'main', lease_until: new Date(NOW.getTime() + 3600e3) };
    const r = chooseCell({ cells: CELLS, rowOf, agyOpen: () => true, current, now: NOW });
    expect(r.cell).toBeNull();
    expect(r.why).toMatch(/in flight: latin-flash3\/print \(spare-route-20261203-main on main/);
    expect(chooseCell({ cells: CELLS, rowOf, agyOpen: () => true, current: { ...current, lease_until: new Date(NOW.getTime() - 1) }, now: NOW }).cell).toBe('latin-flash3/print');
  });
  it(`skips a cell tested inside ${RETEST_DAYS} days, not one tested before`, () => {
    const inside = chooseCell({ cells: CELLS, rowOf, agyOpen: () => true, history: { 'latin-flash3/print': { started_at: daysAgo(13) } }, now: NOW });
    expect(inside.cell).toBe('latin-flash3/manuscript');
    expect(inside.skipped[0]).toMatchObject({ cell: 'latin-flash3/print', why: expect.stringMatching(/inside 14 days/) });
    expect(chooseCell({ cells: CELLS, rowOf, agyOpen: () => true, history: { 'latin-flash3/print': { started_at: daysAgo(15) } }, now: NOW }).cell).toBe('latin-flash3/print');
  });
  it('skips held and planned cells (a person owns them), cells with no row, decided cells and single-route cells', () => {
    const r = chooseCell({ cells: CELLS.filter(([c]) => !c.startsWith('latin')), rowOf, agyOpen: () => true, now: NOW });
    expect(r.cell).toBe('hebrew-lite/print');
    expect(Object.fromEntries(r.skipped.map((s: any) => [s.cell, s.why.split(':')[0]]))).toEqual({
      'greek-flash3/manuscript': 'planned', 'greek-flash3/print': 'held', 'sanskrit-flash3/print': 'no row in the router table', 'arabic-lite/print': 'decided',
    });
  });
  it('takes the next cell it can run when the candidates need agy and no pool is above its reserve, asking the pools once', () => {
    let asked = 0;
    const r = chooseCell({ cells: CELLS, rowOf, agyOpen: () => (asked++, false), now: NOW });
    expect(r.cell).toBe('hebrew-lite/print');
    expect(r.needs_agy).toBe(false);
    expect(asked).toBe(1);
  });
  it('never asks the pools when no candidate needs agy', () => {
    let asked = 0;
    chooseCell({ cells: [['hebrew-lite/print', 30]], rowOf, agyOpen: () => (asked++, true), now: NOW });
    expect(asked).toBe(0);
  });
  it('says why when nothing is left', () => {
    expect(chooseCell({ cells: [], rowOf, now: NOW })).toMatchObject({ cell: null, why: 'the repair queue lists no no-route pages' });
    expect(chooseCell({ cells: [['greek-flash3/print', 574]], rowOf, now: NOW }).why).toBe('no no-route cell the lane can test now');
  });
});

describe('the repair queue the pick reads (repair-queue.mjs output, reused, not recounted)', () => {
  const queue = {
    built_at: '2026-11-30T06:31:00Z', router_table: '2026-11-01-validated-7263',
    by_cell: { 'latin-flash3/print': { statuses: { 'no-route': 3, deferred: 2 } }, 'german-lite/print': { statuses: { queued: 4 } }, 'greek-flash3/print': { statuses: { 'no-route': 1 } } },
    rows: [
      { page_id: 'p1', book_id: 'b1', cell: 'latin-flash3/print', status: 'no-route' },
      { page_id: 'p2', book_id: 'b1', cell: 'latin-flash3/print', status: 'no-route' },
      { page_id: 'p3', book_id: 'b2', cell: 'latin-flash3/print', status: 'no-route' },
      { page_id: 'p4', book_id: 'b3', cell: 'latin-flash3/print', status: 'deferred' },
      { page_id: 'p5', book_id: 'b4', cell: 'greek-flash3/print', status: 'no-route' },
    ],
  };
  it('counts the no-route status per cell, largest first, and drops cells with none', () => {
    expect(noRouteCells(queue.by_cell)).toEqual([['latin-flash3/print', 3], ['greek-flash3/print', 1]]);
  });
  it('lists a cell\'s no-route pages one a book first', () => {
    expect(cellPages(queue.rows, 'latin-flash3/print').map((p) => p.page_id)).toEqual(['p1', 'p3', 'p2']);
  });
  it('publishes the counts and pages, and refuses a queue older than two weeks', () => {
    const doc = queueReport(queue, { file: '/x/repair-queue.json', host: 'main', now: NOW });
    expect(doc.cells['latin-flash3/print'].no_route).toBe(3);
    expect(Object.keys(doc.cells)).toEqual(['latin-flash3/print', 'greek-flash3/print']);
    expect(queueFresh(doc, NOW)).toBe(true);
    expect(queueFresh({ built_at: daysAgo(15) }, NOW)).toBe(false);
  });
});

describe('candidate routes', () => {
  it('off-menu stages are never candidates; agy routes are known as agy', () => {
    expect(offMenu('3flash>sonnet-read@1', ['sonnet-read@1'])).toBe(true);
    expect(offMenu('lite-text>opus', ['lite-text'])).toBe(true);
    expect(offMenu('3flash>agy-flash-low', ['sonnet-read@1'])).toBe(false);
    expect(testable({ decision: 'UNTESTED', routes: [{ id: 'lite' }, { id: 'lite-text' }] }, { offMenuStages: ['lite-text'] }).ok).toBe(false);
    expect(needsAgy('3flash>agy-flash-low')).toBe(true);
    expect(needsAgy('agy-flash-low-read')).toBe(true);
    expect(needsAgy('lite>opus')).toBe(false);
  });
});

describe('agy pools fenced for a ToS suspension (v3#182)', () => {
  it('the pick skips a pool agy-guard has fenced, named as agy-guard names it', () => {
    expect(tosAccount(null)).toBe('main');
    expect(tosAccount('/root/.agy-james')).toBe('.agy-james');
    const pools = [{ home: null }, { home: '/root/.agy-james' }, { home: '/root/.agy-derek' }];
    const fenced = new Set(['main', '.agy-james']);
    expect(withoutSuspended(pools, (a: string) => fenced.has(a)).map((p) => p.home)).toEqual(['/root/.agy-derek']);
    // 2026-12-06 on l7a: all three fenced, so no pool is left and no agy cell may be picked
    expect(withoutSuspended(pools, () => true)).toEqual([]);
  });
});

describe('the re-check reads the waves too (repair-recheck.mjs)', () => {
  it('accepts the daily repair\'s and the waves\' run ids, not their -ocr twins, sweeps or census rounds', () => {
    expect(REPAIR_RUN_RE.test('wrong-leaf-repair-202611201535')).toBe(true);
    expect(REPAIR_RUN_RE.test('spare-fix-202611271527')).toBe(true);
    expect(REPAIR_RUN_RE.test('spare-fix-202611271527-ocr')).toBe(false);
    expect(REPAIR_RUN_RE.test('spare-fix-sweep-6a2032a0-202611271527')).toBe(false);
    expect(REPAIR_RUN_RE.test('spare-fix-sweep-census-202611281200')).toBe(false);
  });
});

// ── the real spare-lane.py under python3 ──

function py(body: string): string {
  const code = `
import importlib.util, json, os, tempfile, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
${body}
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

const POOL = '{"pages": 5208, "books": 1254, "stopped": None}';
const PICK = '{"cell": "latin-flash3/print", "no_route": 1580, "candidates": ["3flash", "3flash>agy-flash-low"], "needs_agy": True}';
/** window_work's kind, and which of the lazy inputs it asked for. */
function windowWork({ pfRuns = 0, paused = false, recheck = 'None', pick = PICK, pool = POOL } = {}): string {
  return py(`
asked = []
st = {"audit": {"a@x|w": {"pf_runs": ["p"] * ${pfRuns}}}}
def rt():
    asked.append("route"); return ${pick}
def pend():
    asked.append("pool"); return ${pool}
kind, why, _ = m.window_work(st, "a@x|w", pf_paused=${paused ? 'True' : 'False'}, recheck=${recheck}, route_test=rt, pending=pend)
print(kind, ",".join(asked) or "-", "|", why)
`);
}

describe('the window\'s order of work (spare-lane.py window_work)', () => {
  it('a finished wave\'s re-check first', () => {
    expect(windowWork({ recheck: '{"wave": "/j/spare-fix-20261203-gex45-1", "run_id": "spare-fix-202612031200", "written": 12}' })).toMatch(/^recheck - \| wave spare-fix-20261203-gex45-1 wrote 12/);
  });
  it('then the account-week\'s one paired-fifths round, without asking the route pick or the pool', () => {
    expect(windowWork()).toMatch(/^pf - /);
  });
  it('one round per account-week: with a round recorded this week, the route test', () => {
    expect(windowWork({ pfRuns: 1 })).toMatch(/^route route \| route test of latin-flash3\/print: 1580/);
  });
  it('the STOP file: no paired-fifths round, the route test instead', () => {
    expect(windowWork({ paused: true })).toMatch(/^route route /);
  });
  it('a repair wave when no route test can start', () => {
    const out = windowWork({ paused: true, pick: '{"cell": None, "why": "a route test is in flight: greek (x on main)"}' });
    expect(out).toMatch(/^fix route,pool \| 5208 flagged pages/);
    expect(out).toContain('route test: a route test is in flight');
  });
  it('a repair wave takes any non-empty pool: the 300-page feed line is gone', () => {
    expect(windowWork({ paused: true, pick: 'None', pool: '{"pages": 12, "books": 3, "stopped": None}' })).toMatch(/^fix /);
  });
  it('idle, with every step\'s reason, when nothing can start', () => {
    const out = windowWork({ paused: true, pick: '{"cell": None, "why": "no repair queue published yet"}', pool: '{"pages": 900, "stopped": {"why": "wave audit: 3 of 10 worse"}}' });
    expect(out).toMatch(/^idle route,pool \| /);
    expect(out).toContain('paired-fifths: QA rounds are paused');
    expect(out).toContain('route test: no repair queue published yet');
    expect(out).toContain('repair wave: stopped (wave audit: 3 of 10 worse)');
  });
});

describe('which wave owes a re-check (spare-lane.py recheck_owed)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spare-recheck-'));
  const wave = (name: string, summary: object | null) => {
    const d = path.join(dir, name);
    fs.mkdirSync(d, { recursive: true });
    if (summary) fs.writeFileSync(path.join(d, 'summary.json'), JSON.stringify(summary));
    return d;
  };
  const wrote = wave('spare-fix-20261203-gex45-1', { run_id: 'spare-fix-202612031000', apply: true, by_result: { 'corrected+translated': 5, translated: 2, left: 30 }, audit: { stands: true } });
  const reverted = wave('spare-fix-20261203-gex45-2', { run_id: 'spare-fix-202612031100', apply: true, by_result: { translated: 9 }, audit: { stands: false } });
  const nothing = wave('spare-fix-20261203-gex45-3', { run_id: 'spare-fix-202612031200', apply: true, by_result: { left: 60 } });
  const running = wave('spare-fix-20261203-gex45-4', null);
  const owed = (done: string[] = [], live: string[] = []) => py(`
st = {"audit": {"a@x|w": {"fix_runs": ${JSON.stringify([wrote, reverted, nothing, running])}}}, "recheck": {"done": ${JSON.stringify(done)}}}
print(json.dumps(m.recheck_owed(st, ${JSON.stringify(live)})))
`);
  it('is the newest finished wave that re-translated pages and stood its audit', () => {
    expect(JSON.parse(owed())).toEqual({ wave: wrote, run_id: 'spare-fix-202612031000', written: 7 });
  });
  it('none once that wave is re-checked: a reverted wave, a wave that wrote nothing and an unfinished one owe nothing', () => {
    expect(owed([wrote])).toBe('null');
  });
});

describe('the route test start (spare-lane.py main, dry run)', () => {
  it('in the drain, with QA paused and a testable cell, starts a route test before a repair wave', () => {
    const out = py(`
reset = (m.NOW + dt.timedelta(hours=5)).isoformat()
limits = {"weekly_all": {"percent": 91, "resets_at": reset}, "session": {"percent": 0}}
m.STATE = "/nonexistent/state.json"
m.DRY = True
m.PF_STOP = tempfile.NamedTemporaryFile(delete=False).name
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.box_ready = lambda: "yes"
m.box_name = lambda: "gex45"
m.pending_digest = lambda state: None
m.repair_pending = lambda state: None
m.census_pending = lambda state: None
m.route_test_pick = lambda: ${PICK}
m.ROOM["r"] = {"open": False, "judge": "claude-p", "accounts": []}  # the agy judge room (#1490), else node and /quota
m.fix_pending = lambda: ${POOL}
m.log = lambda s: s.startswith("start ") and print(s.split(" — reason: ")[0].split(" ")[1], "|", s.split(" — reason: ")[1])
m.main()
`);
    expect(out).toMatch(/^spare-route-\d{8}-gex45 \| route test of latin-flash3\/print \(1580 flagged pages/);
    expect(out).not.toContain('spare-fix-');
  });
});
