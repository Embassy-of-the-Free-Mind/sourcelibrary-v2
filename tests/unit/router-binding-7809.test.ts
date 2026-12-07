/**
 * #7809: lanes check the routes they run against the current router table's decisions.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { checkBinding, servedByFirstRead, servedByCorrect, servedByReread, servedByArmcFirstRead, loadCurrentTable } from '../../scripts/lib/router-binding.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { servedByCrontab } from '../../scripts/maintenance/router-board-push.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { AGY_ROUTE } from '../../scripts/lib/agy-bulk-model.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { FIRST_READ_PER_CALL_LANGUAGES, FIRST_READ_PER_CALL_BY_LANGUAGE, firstReadPerCall, greekPeriodReason, greekInstructionArgs } from '../../scripts/batch/cli-ocr-lane.mjs';

const row = (id: string, decision: string, route: string) => ({ id, decision, route, routes: [{ id: route, k: 9, n: 10 }] });
const table = (rows: ReturnType<typeof row>[], waivers: unknown[] = []) => ({ name: 't', rows: new Map(rows.map((r) => [r.id, r])), waivers });
const PCL = ['lat', 'deu', 'fra'];

describe('servedByFirstRead: the route id from the lane flags', () => {
  it('per-call only for the per-call languages, the correction pass only where --correct names the language', () => {
    expect(servedByFirstRead({ languages: ['deu', 'ita'], correct: ['deu'], perCall: 4, perCallLanguages: PCL })).toEqual([
      { lane: 'first-read', cell: 'german-blank/print', route: `${AGY_ROUTE}@4>${AGY_ROUTE}-written` },
      { lane: 'first-read', cell: 'italian-blank/print', route: `${AGY_ROUTE}-written` },
    ]);
  });
  it('perCallByLanguage raises one language when per-call > 1; --per-call=1 still reads one (#6740 German 8 a call)', () => {
    expect(servedByFirstRead({ languages: ['deu', 'lat'], perCall: 4, perCallLanguages: PCL, perCallByLanguage: { deu: 8 } }).map((s: { route: string }) => s.route))
      .toEqual([`${AGY_ROUTE}@8-written`, `${AGY_ROUTE}@4-written`]);
    expect(servedByFirstRead({ languages: ['deu'], perCall: 1, perCallLanguages: PCL, perCallByLanguage: { deu: 8 } })[0].route).toBe(`${AGY_ROUTE}-written`);
    expect([firstReadPerCall('deu', 4), firstReadPerCall('lat', 4), firstReadPerCall('fra', 4), firstReadPerCall('deu', 1), firstReadPerCall('ita', 4)]).toEqual([4, 4, 4, 1, 1]);   // German back to 4 a call (v3 #1462)
  });
  it('names the model the lane runs (v3 #1472): Hydrogen low by default, the measured flash-low ids only for a flash-low run', () => {
    const at4 = { languages: ['deu'], correct: ['deu'], perCall: 4, perCallLanguages: PCL };
    expect(servedByFirstRead(at4)[0].route).toBe(`${AGY_ROUTE}@4>${AGY_ROUTE}-written`);
    expect(servedByFirstRead({ ...at4, model: 'gemini-3.8-flash-low' })[0].route).toBe('agy-flash-low@4>agy-flash-low-written');
    expect(servedByReread({ languages: ['French'], perCall: 4, model: 'gemini-3.8-flash-low' })[0].route).toBe('agy-flash-low@4-read');
    expect(servedByArmcFirstRead({ langs: ['la'] })[0].route).toBe(`pero>${AGY_ROUTE}-written`);
    expect(servedByCorrect({ languages: ['German'] })[0].route).toBe(`lite>${AGY_ROUTE}`);
  });
  it('refuses to guess the per-call languages', () => {
    expect(() => servedByFirstRead({ languages: ['deu'] } as never)).toThrow(/FIRST_READ_PER_CALL_LANGUAGES/);
  });
});

describe('checkBinding', () => {
  const served = [{ lane: 'first-read', cell: 'german-blank/print', route: 'agy-flash-low@4-written' }];
  it('ok when the lane runs the decided route', () => {
    expect(checkBinding(table([row('german-blank/print', 'switch', 'agy-flash-low@4-written')]), served)[0].status).toBe('ok');
  });
  it('mismatch when a keep/switch decision names another route', () => {
    expect(checkBinding(table([row('german-blank/print', 'switch', 'agy-flash-low@4>agy-flash-low-written')]), served)[0].status).toBe('mismatch');
  });
  it('a HOLD, UNTESTED or planned cell is undecided, never a mismatch', () => {
    for (const d of ['HOLD', 'HOLD (manuscript: < 10 pages a route)', 'UNTESTED (manuscript)', 'keep (UNTESTED)', 'planned']) {
      expect(checkBinding(table([row('german-blank/print', d, 'other')]), served)[0].status).toBe('undecided');
    }
  });
  it('no-cell when the table has no such cell', () => {
    expect(checkBinding(table([]), served)[0].status).toBe('no-cell');
  });
  it('a waiver holds until its date, at most 14 days, and needs a reason', () => {
    const r = [row('german-blank/print', 'switch', 'x')];
    const w = { cell: 'german-blank/print', set: '2026-10-30', until: '2026-11-06', reason: 'capacity' };
    expect(checkBinding(table(r, [w]), served, { today: '2026-11-01' })[0].status).toBe('waived');
    expect(checkBinding(table(r, [w]), served, { today: '2026-11-07' })[0].status).toBe('mismatch');
    expect(checkBinding(table(r, [{ ...w, until: '2026-12-30' }]), served, { today: '2026-11-01' })[0].status).toBe('mismatch');
    expect(checkBinding(table(r, [{ ...w, reason: '' }]), served, { today: '2026-11-01' })[0].status).toBe('mismatch');
    expect(checkBinding(table(r, [{ ...w, lane: 'correct' }]), served, { today: '2026-11-01' })[0].status).toBe('mismatch');
  });
});

describe('servedByCrontab', () => {
  const cron = [
    '#OCRFIRST-7701 50 * * * * f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; node $f correct --out=/x --apply',
    '50 * * * * f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; node $f run --cohort=visible-unread --languages=deu,fra --per-call=4 --out=/x --apply',
    '20 * * * * f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; node $f run --cohort=visible-unread --languages=deu,fra --per-call=4 --out=/x --agy-home=/root/.agy-james --apply',
    '35 * * * * f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; sh -c "node $f armc-plan --frame=first-read --langs=la && node $f armc --frame=first-read --langs=la --apply"',
  ].join('\n');
  it('reads live lines only, one finding per lane and cell', () => {
    expect(servedByCrontab(cron)).toEqual([
      { lane: 'first-read', cell: 'german-blank/print', route: `${AGY_ROUTE}@4-written` },   // German 8 a call (#6740) ended 2026-12-01 (v3 #1462)
      { lane: 'first-read', cell: 'french-blank/print', route: `${AGY_ROUTE}@4-written` },
      { lane: 'armc-first-read', cell: 'latin-blank/print', route: `pero>${AGY_ROUTE}-written` },
    ]);
  });
  it('a correct line serves the correction cells', () => {
    expect(servedByCrontab('10 * * * * node scripts/batch/cli-ocr-lane.mjs correct --out=/x').map((s: { cell: string }) => s.cell))
      .toEqual(servedByCorrect({ languages: ['German', 'French'] }).map((s: { cell: string }) => s.cell));
  });
  it('a correct line with --reread-per-call serves the re-read cells, print only (#7853)', () => {
    expect(servedByCrontab('50 */2 * * * f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; node $f correct --out=/x --reread-per-call=4 --agy-home=default --apply')).toEqual([
      { lane: 'reread', cell: 'german-lite/print', route: `${AGY_ROUTE}@4-read` },
      { lane: 'reread', cell: 'french-lite/print', route: `${AGY_ROUTE}@4-read` },
    ]);
  });
});

describe('servedByReread (#7853)', () => {
  it('the route id from the pages a call; the print cells only (the writer runs --print-only)', () => {
    expect(servedByReread({ languages: ['German'], perCall: 4 })).toEqual([{ lane: 'reread', cell: 'german-lite/print', route: `${AGY_ROUTE}@4-read` }]);
    expect(servedByReread({ languages: ['French'], perCall: 1 })).toEqual([{ lane: 'reread', cell: 'french-lite/print', route: `${AGY_ROUTE}-read` }]);
  });
});

describe('current.json `cells`: the pointer moved for named cells only (#7853)', () => {
  it('a named cell takes its row from its own build; every other cell stays on `table`', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
    const w = (n: string, o: unknown) => fs.writeFileSync(path.join(dir, n), JSON.stringify(o));
    w('old.json', { rows: [row('a/print', 'keep', 'x'), row('b/print', 'HOLD', 'y')] });
    w('new.json', { rows: [row('a/print', 'switch', 'z'), row('b/print', 'switch', 'w')] });
    w('current.json', { table: 'old', cells: { 'b/print': { table: 'new', set: '2026-11-01', why: 't' } } });
    const t = loadCurrentTable(dir);
    expect([t.rows.get('a/print').route, t.rows.get('b/print').route, t.rows.get('b/print').table]).toEqual(['x', 'w', 'new']);
    const f = checkBinding(t, [{ lane: 'l', cell: 'b/print', route: 'w' }])[0];
    expect([f.status, f.table]).toEqual(['ok', 'new']);
    w('current.json', { table: 'old', cells: { 'c/print': { table: 'new' } } });
    expect(() => loadCurrentTable(dir)).toThrow(/no cell c\/print/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('the committed pointer', () => {
  it('names a table that exists and has rows', () => {
    const t = loadCurrentTable();
    expect(t.rows.size).toBeGreaterThan(0);
  });
  // Fixed dates, not today: a waiver lapsing must page the lane (warn mode), never turn main's test red (v3 #1462).
  const FR = { perCall: 4, perCallLanguages: FIRST_READ_PER_CALL_LANGUAGES, perCallByLanguage: FIRST_READ_PER_CALL_BY_LANGUAGE };
  it('the live first-read routes: the decided routes on flash-low; on Hydrogen, waived to 12-15 (v3 #1472), then paged; arm C is not the Latin route (#7701)', () => {
    // German ran 8 a call under a waiver (#6740) until 2026-11-30; since v3 #1462 it reads 4, the table's decided route.
    // Latin first reads are read@4 by Derek's 2026-11-04 decision (arm C paused, #7701), recorded in the table on 2026-12-03
    // (v3 #1723); before that the cell pinned arm C's route and the read@4 lanes paged every day.
    const served = (model?: string) => [...servedByFirstRead({ languages: ['deu', 'fra', 'lat'], ...FR, ...(model && { model }) }), ...servedByArmcFirstRead({ langs: ['la'], ...(model && { model }) })];
    const status = (model: string | undefined, today: string) => checkBinding(loadCurrentTable(), served(model), { today }).map((f: { status: string }) => f.status);
    // the waiver is the model swap alone: the same lanes on the measured model run the decided routes, on any date.
    // Arm C restarted would be a mismatch on any model and any date: no waiver covers it.
    for (const today of ['2026-11-16', '2026-12-01', '2027-06-01']) expect(status('gemini-3.8-flash-low', today)).toEqual(['ok', 'ok', 'ok', 'mismatch']);
    expect(status(undefined, '2026-12-03')).toEqual(['waived', 'waived', 'waived', 'mismatch']);
    expect(status(undefined, '2026-12-15')).toEqual(['waived', 'waived', 'waived', 'mismatch']);
    // the day after the last waiver on these cells ends, a mismatch again. Read from the pointer, not a fixed date: a
    // #1599 model swap adds its own 14-day waiver on the same cells, and its PR must pass this test unedited.
    const cells = new Set(served().map((f: { cell: string }) => f.cell));
    const last = loadCurrentTable().waivers.filter((x: { cell: string }) => cells.has(x.cell)).map((x: { until: string }) => x.until).sort().at(-1);
    const after = new Date(Date.parse(last) + 864e5).toISOString().slice(0, 10);
    expect(status(undefined, after)).toEqual(['mismatch', 'mismatch', 'mismatch', 'mismatch']);
    const w = checkBinding(loadCurrentTable(), served(), { today: '2026-12-01' })[0];
    expect(w).toMatchObject({ runs: `${AGY_ROUTE}@4-written`, decided: 'agy-flash-low@4-written', decided_kn: '63/68', waiver: { set: '2026-12-01', until: '2026-12-15' } });
    expect(w.waiver.reason).toMatch(/#1472/);
    const la = checkBinding(loadCurrentTable(), served(), { today: '2026-12-03' })[2];
    expect(la).toMatchObject({ cell: 'latin-blank/print', runs: `${AGY_ROUTE}@4-written`, decided: 'agy-flash-low@4-written', waiver: { lane: 'first-read', until: '2026-12-15' } });
  });
  it('German first reads at 4 a call are the decided route (v3 #1462: the #6740 waiver lapsed 11-30, not renewed)', () => {
    const served = servedByFirstRead({ languages: ['deu'], ...FR, model: 'gemini-3.8-flash-low' });
    expect(served[0].route).toBe('agy-flash-low@4-written');
    for (const today of ['2026-11-16', '2026-12-01', '2027-06-01']) expect(checkBinding(loadCurrentTable(), served, { today })[0].status).toBe('ok');
  });
  it('the re-read mode (#7853): read@4 is the decided route for French and, by the recorded 2026-11-01 decision, German (v3 #1723)', () => {
    // 2026-11: the lanes ran 3.8 Flash low (v3 #1472 moved them to Hydrogen on 12-01). Until 2026-12-03 German kept lite>opus
    // in the table and ran the re-read on 14-day waivers that lapsed 11-27 (#194); the decision is now in rules.json `planned`.
    const flash = (languages: string[], today: string) => checkBinding(loadCurrentTable(), servedByReread({ languages, perCall: 4, model: 'gemini-3.8-flash-low' }), { today });
    for (const today of ['2026-11-01', '2026-11-28', '2027-06-01']) expect(flash(['German', 'French'], today).map((x: { cell: string; status: string }) => [x.cell, x.status])).toEqual([['german-lite/print', 'ok'], ['french-lite/print', 'ok']]);
    // the build the pointer resolves for the cell, not a dated name: a nightly bind (#8283) moves `table` without changing the decision
    const ptr = JSON.parse(fs.readFileSync(path.join(__dirname, '../../scripts/eval/estimator/router-table/current.json'), 'utf8'));
    const f = flash(['German', 'French'], '2026-11-01');
    expect(f[0]).toMatchObject({ decided: 'agy-flash-low@4-read', table: ptr.cells?.['german-lite/print']?.table ?? ptr.table });
    expect(f[1]).toMatchObject({ decided: 'agy-flash-low@4-read', table: ptr.cells?.['french-lite/print']?.table ?? ptr.table });
    // the rule's own answer stays on the row: a person's decision, not a pick
    expect(String(loadCurrentTable().rows.get('german-lite/print').rule_alone)).toMatch(/^keep lite>opus/);
    // on Hydrogen the lane is waived for the model swap alone, to the date v3 #1515 decides by
    const h = checkBinding(loadCurrentTable(), servedByReread({ languages: ['German'], perCall: 4 }), { today: '2026-12-03' })[0];
    expect(h).toMatchObject({ status: 'waived', runs: `${AGY_ROUTE}@4-read`, waiver: { lane: 'reread', until: '2026-12-15' } });
  });
  it('Greek print (#1026 Option A): Hydrogen 1/call binds both 1600on and pre-1600 with no waiver, and cli-ocr-lane admits 1450+ with diplomatic instruction', () => {
    const grc = checkBinding(loadCurrentTable(), servedByFirstRead({ languages: ['grc'], ...FR }), { today: '2026-12-20' });
    expect(grc.map((x: { cell: string; status: string; decided: string; runs: string }) => [x.cell, x.status, x.decided, x.runs])).toEqual([
      ['greek-print-1600on/print', 'ok', 'agy-h4-low-read', 'agy-h4-low-read'],
      ['greek-print-pre1600/print', 'ok', 'agy-h4-low-read', 'agy-h4-low-read'],
    ]);
    expect(greekPeriodReason({ language: 'Greek', published: '1533' })).toBeNull();
    expect(greekPeriodReason({ language: 'Greek', published: '1450' })).toBeNull();
    expect(greekPeriodReason({ language: 'Greek', published: '1449' })).toMatch(/before 1450/);
    expect(greekPeriodReason({ language: 'Greek' })).toMatch(/no year/);
    expect(greekInstructionArgs({ language: 'Greek' })[0]).toMatch(/--instruction-file=.*greek-diplomatic-instruction\.txt$/);
    expect(greekInstructionArgs({ language: 'Latin' })).toEqual([]);
  });
});

describe('the defect rule decides, k/n is the fallback (#6740)', () => {
  const RT = path.join(__dirname, '../../scripts/eval/estimator/router-table');
  const served = [{ lane: 'first-read', cell: 'german-blank/print', route: 'agy-flash-low@4-written' }];
  it('a k/n fallback is still a decision the lanes are held to; a defect HOLD is not', () => {
    expect(checkBinding(table([row('german-blank/print', 'keep (k/n: the live route x has no defect verdicts)', 'agy-flash-low@4-written')]), served)[0].status).toBe('ok');
    expect(checkBinding(table([row('german-blank/print', 'switch (k/n: no other route has defect verdicts)', 'other')]), served)[0].status).toBe('mismatch');
    expect(checkBinding(table([row('german-blank/print', 'HOLD (defects: the pick moves with the misleads weight, $0.001 → a, $0.01 → b, $0.1 → b)', 'b')]), served)[0].status).toBe('undecided');
  });
  it('the scenario build pins one defect-rule decision and one k/n fallback, each row keeping its k/n decision', () => {
    const t = JSON.parse(fs.readFileSync(path.join(RT, '2026-10-31-defect-rule-6740.json'), 'utf8'));
    const by = Object.fromEntries(t.rows.map((r: { id: string }) => [r.id, r]));
    for (const r of t.rows) expect(r).toHaveProperty('decision_kn');
    // German Flash-Lite correction: the live Opus route has a fifth of agy's wrong text per word; agy fails the gate
    expect([by['german-lite/print'].rule, by['german-lite/print'].decision, by['german-lite/print'].route]).toEqual(['defects', 'keep', 'lite>opus']);
    expect(by['german-lite/print'].defects_rule.gates['lite>agy-flash-low'].wrong_text).toBe(false);
    // Latin Flash-Lite: the live Opus route has 9 books of defect verdicts (< 10): k/n decides, labelled
    expect([by['latin-lite/print'].rule, by['latin-lite/print'].decision]).toEqual(['k/n', 'keep (k/n: the live route lite>opus has no defect verdicts (9 books))']);
  });
  it('latin-lite/print is a person\'s decision (#7263): it binds the re-read at 4 a call, and the row keeps the rule\'s own pick', () => {
    const table = loadCurrentTable(RT);
    const [f] = checkBinding(table, servedByReread({ languages: ['Latin'], perCall: 4, model: 'gemini-3.8-flash-low' }), { today: '2026-11-03' });
    expect([f.cell, f.status, f.decided]).toEqual(['latin-lite/print', 'ok', 'agy-flash-low@4-read']);
    expect(table.rows.get('latin-lite/print').rule_alone).toMatch(/agy-flash-low-read$/);
  });
  const py = spawnSync('python3', ['--version']);
  it.skipIf(py.status !== 0)('build.py decide_defects: switch, gates, the weight HOLD and every fallback (test_pick.py DefectRule)', () => {
    const r = spawnSync('python3', ['-m', 'unittest', 'test_pick.DefectRule'], { cwd: RT, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });
});
