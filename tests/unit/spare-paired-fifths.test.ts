/**
 * The spare lane's paired-fifths round (v3#197): which round the lane starts, how its pooled comment is posted, how
 * the uniform stratum spreads books over language x form cells, and what the pooled report counts toward repair.
 * Pure parts only; nothing here reads Mongo or calls a model.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  allocate, bigCells, cellOf, summariseRow, poolMarkdown, engineLines, callsMade, cellsOutOfFrame, claimedRiskBooks, lostClaims, repeatPicks, roundRecord, pickPairBooks,
  LEAVE_AFTER_ROUNDS, REPEAT_STRATUM, STRATA,
} from '../../scripts/audit/spare-paired-fifths.mjs';
import { parseBookList, evidencePath } from '../../scripts/eval/paired-fifths-check.mjs';
import { mulberry32 } from '../../scripts/lib/paired-fifths.mjs';

function py(body: string, env: Record<string, string> = {}): string {
  const code = `
import importlib.util, datetime as dt, json
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
${body}`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8', env: { ...process.env, SPARE_LANE_ROUND: '', ...env } });
  expect(r.stderr).toBe('');
  return r.stdout.trim();
}

const drain = `
reset = (m.NOW + dt.timedelta(hours=5)).isoformat()
limits = {"weekly_all": {"percent": 91, "resets_at": reset}, "session": {"percent": 0}}
m.STATE = "/nonexistent/state.json"
m.PF_STOP = "/nonexistent/STOP"  # the boxes (and the CI runner) hold a real spare-pf/STOP pause (#1274)
m.DRY = True
m.this_box_account = lambda: "a@x"
m.account_limits = lambda: ("a@x", limits)
m.lane_jobs = lambda: []
m.os.getloadavg = lambda: (0.0, 0.0, 0.0)
m.pending_digest = lambda state: None
m.box_ready = lambda: "yes"
m.box_name = lambda: "GEX45"
m.fix_pending = lambda: None  # the v3#930 repair pool unreadable
m.route_test_pick = lambda: None  # else node and Mongo (v3#1409); the week's pf round goes first anyway
m.repair_pending = lambda state: None  # else it runs node in the box's checkout (#1121)
m.census_pending = lambda state: None  # same, for the v2#5055 census
m.log = lambda s: s.startswith("start ") and print(s.split(" ")[1])
m.main()
`;

describe('the spare round the lane starts', () => {
  it('is a paired-fifths round by default', () => {
    expect(py(drain)).toMatch(/^spare-pf-\d{8}-gex45-1$/);
  });
  it('is never the retired #6420 convergent round, even with SPARE_LANE_ROUND=convergent (v3#381)', () => {
    expect(py(drain, { SPARE_LANE_ROUND: 'convergent' })).toMatch(/^spare-pf-\d{8}-gex45-1$/);
  });
});

describe('the pooled comment', () => {
  it('posts each kind of round once, and marks the week posted only when every kind is', () => {
    const out = py(`
calls = []
class R:
    def __init__(self, rc): self.returncode, self.stderr = rc, "boom" if rc else ""
fail = {"paired-fifths": True}
def run(cmd, **kw):
    kind = "paired-fifths" if "scripts/audit/spare-paired-fifths.mjs" in cmd else "convergent"
    calls.append(kind)
    return R(1 if fail.get(kind) else 0)
m.subprocess.run = run
m.box_name = lambda: "main"
m.save_state = lambda s: None
m.log = lambda s: None
past = (m.NOW - dt.timedelta(hours=2)).strftime("%Y-%m-%dT%H")
state = {"audit": {f"a@x|{past}": {"runs": ["/j/spare-audit-1"], "pf_runs": ["/j/spare-pf-1"], "posted": False}}}
m.post_pooled_audits(state, [])
rec = state["audit"][f"a@x|{past}"]
print(json.dumps([calls, rec["posted_kinds"], bool(rec["posted"])]))
fail["paired-fifths"] = False
m.post_pooled_audits(state, [])
print(json.dumps([calls, rec["posted_kinds"], bool(rec["posted"])]))
`);
    expect(out.split('\n').map((l) => JSON.parse(l))).toEqual([
      [['convergent', 'paired-fifths'], ['convergent'], false],
      [['convergent', 'paired-fifths', 'paired-fifths'], ['convergent', 'paired-fifths'], true],
    ]);
  });
  it('waits while a round of the week is still running', () => {
    const out = py(`
m.subprocess.run = lambda cmd, **kw: print("posted")
m.box_name = lambda: "main"
past = (m.NOW - dt.timedelta(hours=2)).strftime("%Y-%m-%dT%H")
m.post_pooled_audits({"audit": {f"a@x|{past}": {"runs": [], "pf_runs": ["/j/spare-pf-20990101-1"], "posted": False}}}, ["spare-pf-20990101-1"])
print("waited")
`);
    expect(out).toBe('waited');
  });
});

describe('uniform cells', () => {
  const book = (language: string, extra: Record<string, unknown> = {}) => ({ language, title: 'A book', published: '1650', ...extra });
  it('keeps a language x form cell with enough books and pools the rest by form', () => {
    const books = [...Array(5)].map(() => book('Latin')).concat([book('Latin', { published: '1300' }), book('Welsh')]);
    const big = bigCells(books, 5);
    expect([...big]).toEqual(['Latin/print']);
    expect(cellOf(book('Latin'), big)).toBe('Latin/print');
    expect(cellOf(book('Latin', { published: '1300' }), big)).toBe('other/ms');
    expect(cellOf(book('Welsh'), big)).toBe('other/print');
  });
  it('gives each slot to the cell with the fewest books this month, skipping a cell that ran dry', () => {
    const got = allocate(['A', 'B', 'C', 'D'], { A: 3, B: 0, C: 1 }, 6, mulberry32(1), new Set(['D']));
    const n = (c: string) => got.filter((x) => x === c).length;
    expect(got).toHaveLength(6);
    expect(n('D')).toBe(0);
    // B 0 -> 3, C 1 -> 3 (or one of them 4), A stays 3: the floor rises evenly.
    expect(n('A') + n('B') + n('C')).toBe(6);
    expect(Math.max(3 + n('A'), n('B'), 1 + n('C')) - Math.min(3 + n('A'), n('B'), 1 + n('C'))).toBeLessThanOrEqual(1);
  });
});

describe('the pooled report', () => {
  const row = (stratum: string, cell: string | null, verdict: string, findings: object[], exposure = 'served') => ({
    book_id: `${stratum}-${cell}-${verdict}`, run_id: 'r', method_version: '3', frame: { stratum, cell }, verdict,
    pages_read: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], page_findings: findings,
    exposure: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((page_number) => ({ page_number, exposure })),
  });
  it('counts toward repair only served pages with a serious OCR or wrong-leaf finding', () => {
    const s = summariseRow(row('uniform', 'Latin/print', 'caveat', [
      { page_number: 1, errors: [{ stage: 'ocr', problem: 'misread' }] },
      { page_number: 2, errors: [{ stage: 'translation', problem: 'negation' }] },
      { page_number: 3, wrong_page: true, errors: [{ stage: 'ocr', kind: 'carry_over', problem: 'page break: carry_over — "x"' }] },
    ]));
    expect(s).toMatchObject({ serious_pages: 3, ocr_pages: 2, translation_pages: 1, break_findings: 1, to_queue: 2 });
    const hidden = summariseRow(row('risk', null, 'fix', [{ page_number: 1, errors: [{ stage: 'ocr', problem: 'x' }] }], 'withheld'));
    expect(hidden.to_queue).toBe(0);
  });
  it('does not count a page with no English yet as a wrong English page', () => {
    const s = summariseRow(row('uniform', 'Chinese/print', 'caveat', [
      { page_number: 1, errors: [{ stage: 'translation', class: 'T1', problem: 'no English translation was supplied for the page' }] },
    ], 'no_english'));
    expect(s).toMatchObject({ verdict: 'show', untranslated_only: true, serious_pages: 0, translation_pages: 0, to_queue: 0 });
    const ocrToo = summariseRow(row('uniform', 'Chinese/print', 'caveat', [
      { page_number: 1, errors: [{ stage: 'ocr', problem: 'misread' }, { stage: 'translation', class: 'T1', problem: 'none' }] },
    ], 'no_english'));
    expect(ocrToo).toMatchObject({ verdict: 'caveat', untranslated_only: false, serious_pages: 1, ocr_pages: 1, translation_pages: 0 });
  });
  it('reports the strata apart and weights the uniform cells by readable books, on fix (v3#811 item 10)', () => {
    const rows = [
      row('uniform', 'Latin/print', 'show', []),
      row('uniform', 'Greek/print', 'fix', [{ page_number: 1, errors: [{ stage: 'ocr', problem: 'x' }] }]),
      row('risk', null, 'caveat', [{ page_number: 4, errors: [{ stage: 'ocr', problem: 'y' }] }]),
    ].map(summariseRow);
    const md = poolMarkdown(rows, { label: 'main, week to 2099-01-01', population: { 'Latin/print': 900, 'Greek/print': 100 }, rounds: 1 });
    expect(md).toContain('| uniform | 2 | 1 | 0 | 1 |');
    expect(md).toContain('| risk | 1 | 0 | 1 | 0 |');
    expect(md).toContain('| Greek/print | 1 | 0 | 0 | 1 |');
    expect(md).toContain('**10% of books have a page to fix**');
    expect(md).toContain('Weighted by readable books a cell');
    expect(md).not.toContain('equal books a cell');
    expect(md).toContain('**To repair:** 2 served page(s)');
    expect(md).toContain('paired-fifths-check v3,');
  });
  it('splits each cell by the engine that wrote the pages, inside the cell only (v3 #1514 Part C)', () => {
    const known = (model: string) => ({ model, known: true, grade: 'recorded' });
    const prov = (ocr: string, tr: string) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((page_number) => ({ page_number, ocr: known(ocr), translation: known(tr) }));
    const withProv = (r: ReturnType<typeof row>, ocr: string, tr: string) => ({ ...r, frame: { ...r.frame, page_provenance: prov(ocr, tr) } });
    const a = withProv(row('uniform', 'Latin/print', 'caveat', [
      { page_number: 1, errors: [{ stage: 'ocr', problem: 'misread' }] },
      { page_number: 2, errors: [{ stage: 'translation', problem: 'negation' }] },
      { page_number: 3, wrong_page: true, errors: [{ stage: 'ocr', problem: 'another leaf' }] },
    ]), 'gemini-3.8-flash-low', 'gemini-3.8-flash-low');
    const b = { ...withProv(row('uniform', 'Latin/print', 'show', []), 'gemini-4-hydrogen-low', 'gemini-4-hydrogen-low'), book_id: 'other-book' };
    const c = { ...withProv(row('uniform', 'Greek/print', 'show', []), 'gemini-4-hydrogen-low', 'gemini-4-hydrogen-low'), book_id: 'greek-book' };
    const s = summariseRow(a);
    // the wrong leaf is neither engine's; page 1's transcription error is not the translator's
    expect(s.engines.filter((u: { task: string }) => u.task === 'ocr')).toHaveLength(9);
    expect(s.engines.filter((u: { task: string; y: number }) => u.task === 'ocr' && u.y)).toHaveLength(1);
    expect(s.engines.filter((u: { task: string }) => u.task === 'translation')).toHaveLength(8);
    const lines = engineLines([a, b, c].map(summariseRow));
    expect(lines.map((l) => l.cell)).not.toContain('Greek/print'); // one engine only: no comparison
    expect(lines).toContainEqual({ cell: 'Latin/print', task: 'ocr', engine: 'gemini-3.8-flash-low', books: 1, pages: 9, serious: 1 });
    expect(lines).toContainEqual({ cell: 'Latin/print', task: 'ocr', engine: 'gemini-4-hydrogen-low', books: 1, pages: 10, serious: 0 });
    const md = poolMarkdown([a, b, c].map(summariseRow), { label: 'x', population: { 'Latin/print': 10, 'Greek/print': 10 }, rounds: 1 });
    expect(md).toContain('**By engine, inside each cell**');
    expect(md).toContain('| Latin/print | English | gemini-3.8-flash-low | 1 | 8 | 1 (13%) |');
    // a row written before page_provenance (#581) adds nothing
    expect(summariseRow(row('uniform', 'Latin/print', 'show', [])).engines).toEqual([]);
  });
});

describe('paired-fifths-check book lists', () => {
  it('reads plain ids and JSON lines, keeping only stratum, cell and round for the frame', () => {
    expect(parseBookList('a, b\nc')).toEqual([{ id: 'a', frame: {} }, { id: 'b', frame: {} }, { id: 'c', frame: {} }]);
    expect(parseBookList('{"book_id":"x","stratum":"uniform","cell":"Latin/print","round":"r1","title":"no"}\n')).toEqual([
      { id: 'x', frame: { stratum: 'uniform', cell: 'Latin/print', round: 'r1' } },
    ]);
    expect(() => parseBookList('{"stratum":"risk"}')).toThrow(/book_id/);
  });
  it('marks a deliberate repeat read on the frame (v3#811 item 5)', () => {
    expect(parseBookList('{"book_id":"x","stratum":"uniform-repeat","cell":"Latin/print","round":"r1","repeat_of":"r1-uniform"}')).toEqual([
      { id: 'x', frame: { stratum: 'uniform-repeat', cell: 'Latin/print', round: 'r1', repeat_of: 'r1-uniform' } },
    ]);
  });
  it('carries the era post-stratum and the frozen cell population into the frame (v3#550)', () => {
    expect(parseBookList('{"book_id":"x","stratum":"uniform","cell":"Latin/print","round":"r1","era":"1501–1700","cell_population":4210}')).toEqual([
      { id: 'x', frame: { stratum: 'uniform', cell: 'Latin/print', round: 'r1', era: '1501–1700', cell_population: 4210 } },
    ]);
  });
  it('records evidence in the repo as a relative path and scratch evidence as an absolute one', () => {
    expect(evidencePath(`${process.cwd()}/scripts/eval/results/paired-fifths-check/r.json`)).toBe('scripts/eval/results/paired-fifths-check/r.json');
    expect(evidencePath('/mnt/jobs/spare-pf/r/evidence/r.json')).toBe('/mnt/jobs/spare-pf/r/evidence/r.json');
  });
});

describe('the daily lane\'s call cap (v3#381)', () => {
  it('counts every call made, failed ones too, across the strata of a round', () => {
    expect(callsMade([{ attempts: 7, books: { a: { calls: { '1/2': {} } } } }, { attempts: 3 }])).toBe(10);
  });
  it('falls back to the stored calls for an evidence file from before the counter', () => {
    expect(callsMade([{ books: { a: { calls: { '1/2': {}, '3/4': {} } }, b: { calls: { '5/6': {} } } } }])).toBe(3);
  });
  it('is zero for a round not yet started', () => {
    expect(callsMade([])).toBe(0);
  });
});

describe('the draw\'s round bookkeeping (v3#811)', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 24, h)).toISOString();
  const round = (id: string, h: number, cells: Record<string, { tried: number; drawn: number }>, extra: object = {}) => ({ _id: id, created_at: at(h), cells, ...extra });

  it('takes a cell out of the frame after its last rounds that tried it all paired nothing', () => {
    const rounds = [...Array(LEAVE_AFTER_ROUNDS)].map((_, i) => round(`r${i}`, i, { 'X/print': { tried: 160, drawn: 0 }, 'Latin/print': { tried: 3, drawn: 3 } }));
    expect(cellsOutOfFrame(rounds)).toEqual({ 'X/print': { rounds: LEAVE_AFTER_ROUNDS, tried: 160 * LEAVE_AFTER_ROUNDS, last: `r${LEAVE_AFTER_ROUNDS - 1}` } });
  });
  it('keeps a cell that paired a book in any of its last rounds, or has too few rounds to judge', () => {
    const rounds = [...Array(LEAVE_AFTER_ROUNDS)].map((_, i) => round(`r${i}`, i, { 'X/print': { tried: 5, drawn: i === 2 ? 1 : 0 } }));
    expect(cellsOutOfFrame(rounds)).toEqual({});
    expect(cellsOutOfFrame(rounds.slice(0, LEAVE_AFTER_ROUNDS - 1).map((r) => ({ ...r, cells: { 'X/print': { tried: 5, drawn: 0 } } })))).toEqual({});
  });
  it('counts only the rounds that tried the cell, so rounds that gave it no slot do not bring it back', () => {
    const tried = [...Array(LEAVE_AFTER_ROUNDS)].map((_, i) => round(`r${i}`, i, { 'X/print': { tried: 9, drawn: 0 } }));
    const skipped = [round('later', 20, { 'X/print': { tried: 0, drawn: 0 } })];
    expect(Object.keys(cellsOutOfFrame([...tried, ...skipped]))).toEqual(['X/print']);
  });
  it('skips risk books other rounds claimed, and settles a same-minute race for the earlier round', () => {
    const rs = [round('a', 1, {}, { risk_books: ['b1', 'b2'] }), round('me', 2, {}, { risk_books: ['b2', 'b3'] })];
    expect([...claimedRiskBooks(rs, 'me')]).toEqual(['b1', 'b2']);
    const me = { _id: 'me', created_at: at(2), risk_books: ['b2', 'b3', 'b4'] };
    expect([...lostClaims(me, [{ _id: 'a', created_at: at(1), risk_books: ['b2'] }, { _id: 'z', created_at: at(3), risk_books: ['b3'] }, { _id: 'b', created_at: at(2), risk_books: ['b4'] }])]).toEqual(['b2', 'b4']);
  });
  it('reads 5% of the uniform books twice, at least one in a round of ten or more, seeded', () => {
    const u = [...Array(24)].map((_, i) => ({ book_id: `u${i}` }));
    expect(repeatPicks(u, mulberry32(1))).toHaveLength(1);
    expect(repeatPicks([...Array(80)].map((_, i) => ({ book_id: `u${i}` })), mulberry32(1))).toHaveLength(4);
    expect(repeatPicks(u.slice(0, 6), mulberry32(1))).toHaveLength(0);
    expect(repeatPicks(u, mulberry32(7))).toEqual(repeatPicks(u, mulberry32(7)));
  });
  it('reads the repeat after the uniform books and before risk, in a stratum no estimate reads as uniform', () => {
    expect(STRATA).toEqual(['uniform', REPEAT_STRATUM, 'pairs', 'risk']);
    expect(REPEAT_STRATUM).not.toBe('uniform');
  });
  it('records the claims, the repeats and the cells out of the frame on the round', () => {
    const d = {
      name: 'spare-pf-20261124-gex45-1', method: 'paired-fifths-check', method_version: '3', created_at: at(1), seed: 1, run_ids: {},
      cells: { 'X/print': { eligible: 167, served: 383, alloc: 0, drawn: 0, tried: 0, not_drawable: 0, left_frame: true, recent_8w: { k: 0, n: 1 } } },
      uniform: [{ book_id: 'u1' }], [REPEAT_STRATUM]: [{ book_id: 'u1' }], risk: [{ book_id: 'k1' }],
      left_frame: { 'X/print': { rounds: 5, tried: 800, last: 'r' } }, left_frame_books: 167,
    };
    const rec = roundRecord(d, 'gex45-1');
    expect(rec).toMatchObject({ _id: d.name, method_version: '3', box: 'gex45-1', risk_books: ['k1'], repeat_books: ['u1'], left_frame_books: 167, pairs: 0, pairs_books: [] });
    expect(roundRecord({ ...d, pairs: [{ book_id: 'p1' }] }).pairs_books).toEqual(['p1']);
    expect(rec.cells['X/print']).toEqual({ eligible: 167, served: 383, alloc: 0, drawn: 0, tried: 0, not_drawable: 0, left_frame: true });
  });
  it('pools the repeat reads apart from the uniform stratum', () => {
    const r = (stratum: string) => summariseRow({ book_id: 'b', run_id: 'r', frame: { stratum, cell: 'Latin/print' }, verdict: 'show', pages_read: [1], page_findings: [], exposure: [] });
    const md = poolMarkdown([r('uniform'), r(REPEAT_STRATUM)], { label: 'x', population: { 'Latin/print': 10 }, rounds: 1 });
    expect(md).toContain('| uniform | 1 |');
    expect(md).toContain(`| ${REPEAT_STRATUM} | 1 |`);
  });
});

describe('the pairs stratum (v3 #1381)', () => {
  const a = (at: string, drawn = true, experiment = 'e1') => ({ experiment, drawn, at, pages: drawn ? [3] : [] });
  const books = [
    { id: 'new', production_pairs: { ocr: a('2026-12-05T00:00:00Z') } },
    { id: 'old', production_pairs: { translation: a('2026-12-01T00:00:00Z'), ocr: a('2026-12-03T00:00:00Z') } },
    { id: 'notdrawn', production_pairs: { ocr: a('2026-11-01T00:00:00Z', false) } },
    { id: 'otherexp', production_pairs: { ocr: a('2026-11-01T00:00:00Z', true, 'e0') } },
    { id: 'read', production_pairs: { ocr: a('2026-11-02T00:00:00Z') } },
  ];
  it('takes drawn books of the running experiment, oldest assignment first, skipping the excluded', () => {
    const got = pickPairBooks(books, { exp: 'e1', exclude: new Set(['read']), n: 5 });
    expect(got.map((b) => b.book_id)).toEqual(['old', 'new']);
    expect(got[0]).toMatchObject({ stratum: 'pairs', functions: ['ocr', 'translation'] });
    expect(pickPairBooks(books, { exp: 'e1', n: 1 }).map((b) => b.book_id)).toEqual(['read']);
    expect(pickPairBooks(books, { exp: 'e1', n: 0 })).toEqual([]);
  });
  it('waits on a book until every paired page of every drawn function is read', () => {
    const notYet = (fn: string, id: number) => !(fn === 'translation' && id === 3);
    expect(pickPairBooks(books, { exp: 'e1', exclude: new Set(['read']), ready: notYet, n: 5 }).map((b) => b.book_id)).toEqual(['new']);
  });
  it('pools the pairs books apart, only when there are any', () => {
    const r = (stratum: string) => summariseRow({ book_id: 'b', run_id: 'r', frame: { stratum, cell: 'Latin/print' }, verdict: 'show', pages_read: [1], page_findings: [], exposure: [] });
    expect(poolMarkdown([r('uniform'), r('pairs')], { label: 'x', population: { 'Latin/print': 10 }, rounds: 1 })).toContain('| pairs | 1 |');
    expect(poolMarkdown([r('uniform')], { label: 'x', population: { 'Latin/print': 10 }, rounds: 1 })).not.toContain('| pairs |');
  });
});
