// The continuous quality sample's estimator (v3#550): eras, Wilson, design weights, the stratified bootstrap, the
// tables and the time series, plus the snapshot's row mapping and the controls plan.
import { describe, expect, it } from 'vitest';
// @ts-expect-error — scripts-side module, no types
import {
  eraOf, wilson, populationsFor, weightsFor, weightedShare, bootstrapDomains, varianceGroups, intervalFromVariance, headline, tables, timeSeries, latestPerBook, controlTally, weekStart,
  apportion, hybridAllocation, cellSd, systematicPositions, yearSorted, designEffect, balance, eligibleBook,
  pageLevel, kappa2, repeatAgreement, versionPairs, textCoverage,
} from '../../scripts/lib/quality-sample.mjs';
// @ts-expect-error — scripts-side module, no types
import { sampleRow, seriesReport, findingPages, analysisCells, whatChanged, changeTest } from '../../scripts/audit/quality-sample-snapshot.mjs';
// @ts-expect-error — scripts-side module, no types
import { planControls } from '../../scripts/audit/quality-sample-controls.mjs';
// @ts-expect-error — scripts-side module, no types
import { roundRecord } from '../../scripts/audit/spare-paired-fifths.mjs';
import { tally as formAuditTally, shuffled, weightedTally } from '../../scripts/audit/quality-sample-form-audit.mjs';

type R = { book_id: string; cell: string; language: string; form: string; era: string; fix?: boolean; serious: boolean; verdict?: string; ocr: boolean; english: boolean; checked_at: string; population?: number | null };
const row = (i: number, cell: string, serious: boolean, extra: Partial<R> = {}): R => ({
  book_id: `${cell}-${i}`, cell, language: cell.split('/')[0], form: cell.split('/')[1], era: '1501–1700',
  fix: serious, serious, verdict: serious ? 'fix' : 'show', ocr: serious, english: false, checked_at: '2026-11-15T00:00:00Z', ...extra,
});
const cellRows = (cell: string, n: number, k: number, extra: Partial<R> = {}) => Array.from({ length: n }, (_, i) => row(i, cell, i < k, extra));

describe('eraOf: the catalogue date post-stratum', () => {
  it('cuts at 1500, 1700 and 1900, inclusive on the left era', () => {
    expect(eraOf({ published: 'Venetiis, 1500' })).toBe('before 1501');
    expect(eraOf({ published: '1501' })).toBe('1501–1700');
    expect(eraOf({ published: 'Amsterdam 1700' })).toBe('1501–1700');
    expect(eraOf({ published: '1701' })).toBe('1701–1900');
    expect(eraOf({ year: 1900 })).toBe('1701–1900');
    expect(eraOf({ year: 1901 })).toBe('after 1900');
  });
  it('reads a stored year first, and gives "no date" when there is none', () => {
    expect(eraOf({ year: 1620, published: '1850' })).toBe('1501–1700');
    expect(eraOf({ published: 's.l., s.a.' })).toBe('no date');
    expect(eraOf({})).toBe('no date');
    expect(eraOf(null)).toBe('no date');
  });
});

describe('wilson', () => {
  it('matches the textbook interval', () => {
    const [lo, hi] = wilson(10, 20);
    expect(lo).toBeCloseTo(0.2993, 3);
    expect(hi).toBeCloseTo(0.7007, 3);
    const [l0, h0] = wilson(0, 10);
    expect(l0).toBe(0);
    expect(h0).toBeCloseTo(0.2775, 3);
    const [l1, h1] = wilson(1, 1);
    expect(l1).toBeCloseTo(0.2065, 3);
    expect(h1).toBe(1);
  });
  it('is null with no observations', () => {
    expect(wilson(0, 0)).toBeNull();
  });
});

describe('design weights', () => {
  it('a book stands for N_c / n_c books, and the weighted share is the population-weighted mean of cell shares', () => {
    // Cell A: 1000 served, 10 read, 2 serious (20%). Cell B: 100 served, 10 read, 10 serious (100%).
    const rows = [...cellRows('A/print', 10, 2), ...cellRows('B/ms', 10, 10)];
    const pop = { 'A/print': 1000, 'B/ms': 100 };
    const w = weightsFor(rows, pop);
    expect(w[0]).toBe(100);
    expect(w[10]).toBe(10);
    const s = weightedShare(rows, w);
    expect(s.est).toBeCloseTo((1000 * 0.2 + 100 * 1) / 1100, 10);
    expect(s.n).toBe(20);
    expect(s.k).toBe(12);
    // Kish: (Σw)² / Σw² = 1100² / (10·100² + 10·10²) = 1,210,000 / 101,000
    expect(s.n_eff).toBeCloseTo(12, 0);
  });
  it('equal weights give n_eff = n and the plain Wilson interval', () => {
    const rows = cellRows('A/print', 20, 10);
    const s = weightedShare(rows, weightsFor(rows, { 'A/print': 500 }));
    expect(s.n_eff).toBe(20);
    expect(s.ci![0]).toBeCloseTo(wilson(10, 20)[0], 10);
  });
  it('leaves out a cell with no population instead of guessing one', () => {
    const rows = [...cellRows('A/print', 4, 4), ...cellRows('X/print', 4, 0)];
    const s = weightedShare(rows, weightsFor(rows, { 'A/print': 10 }));
    expect(s.n).toBe(4);
    expect(s.est).toBe(1);
  });
  it('takes the latest frozen population of a cell, else the current one', () => {
    const rows = [
      row(1, 'A/print', true, { population: 900, checked_at: '2026-11-01T00:00:00Z' }),
      row(2, 'A/print', true, { population: 950, checked_at: '2026-11-08T00:00:00Z' }),
      row(3, 'B/ms', true),
    ];
    expect(populationsFor(rows, { 'A/print': 1000, 'B/ms': 77 })).toEqual({ 'A/print': 950, 'B/ms': 77 });
  });
  it('counts a book read twice once, its latest read', () => {
    const rows = [row(1, 'A/print', true, { checked_at: '2026-11-01T00:00:00Z' }), row(1, 'A/print', false, { checked_at: '2026-11-09T00:00:00Z' })];
    expect(latestPerBook(rows)).toEqual([rows[1]]);
  });
});

describe('rescaled stratified bootstrap (Fable review M1, M2)', () => {
  const rows = [...cellRows('A/print', 30, 6), ...cellRows('B/ms', 30, 27)];
  const pop = { 'A/print': 5000, 'B/ms': 500 };
  const all = [{ key: 'all', keep: () => true }];
  it('brackets the point estimate, is reproducible from its seed, and its SE is the analytic stratified SE', () => {
    const est = weightedShare(rows, weightsFor(rows, pop)).est!;
    const a = bootstrapDomains(rows, pop, all, ['serious'], { draws: 4000, seed: 7 });
    const b = bootstrapDomains(rows, pop, all, ['serious'], { draws: 4000, seed: 7 });
    expect(a.ci).toEqual(b.ci);
    expect(a.est.all.serious).toBeCloseTo(est, 10);
    expect(a.ci.all.serious[0]).toBeLessThan(est);
    expect(a.ci.all.serious[1]).toBeGreaterThan(est);
    // Unbiased stratified SE with the fpc: sqrt(Σ W_h² (1 − f_h) s_h² / n_h), s_h² with n − 1 (the rescaling's point).
    const s2 = (k: number, n: number) => (k * (1 - k / n) ** 2 + (n - k) * (k / n) ** 2) / (n - 1);
    const se = Math.sqrt((5000 / 5500) ** 2 * (1 - 30 / 5000) * s2(6, 30) / 30 + (500 / 5500) ** 2 * (1 - 30 / 500) * s2(27, 30) / 30);
    expect(a.se.all.serious).toBeGreaterThan(se * 0.93);
    expect(a.se.all.serious).toBeLessThan(se * 1.07);
  });
  it('a cell read in full has no sampling variance left (finite-population correction)', () => {
    const full = [...cellRows('A/print', 10, 3)];
    const r = bootstrapDomains(full, { 'A/print': 10 }, all, ['serious'], { draws: 300 });
    expect(r.se.all.serious).toBeLessThan(1e-6);
  });
  it('a cell where every book agrees still gets a smoothed variance, so the interval has width', () => {
    const allBad = cellRows('A/print', 10, 10);
    const r = bootstrapDomains(allBad, { 'A/print': 1000 }, all, ['serious'], { draws: 200 });
    expect(r.se.all.serious).toBeGreaterThan(0.03);
    expect(r.ci.all.serious[0]).toBeLessThan(0.9);
    expect(r.ci.all.serious[1]).toBe(1);
  });
  it('the lower limit stays above 0 when fixes were seen (Wilson at n*, not percentiles)', () => {
    const few = cellRows('A/print', 23, 3);
    const r = bootstrapDomains(few, { 'A/print': 3000 }, all, ['serious'], { draws: 1000, seed: 3 });
    expect(r.ci.all.serious[0]).toBeGreaterThan(0.02);
    const [lo, hi] = intervalFromVariance(3 / 23, (3 / 23) * (20 / 23) / 23, 23);
    expect(r.ci.all.serious[0]).toBeCloseTo(lo, 1);
    expect(r.ci.all.serious[1]).toBeCloseTo(hi, 1);
  });
  it('cells read once are collapsed together for the variance, by form, else into the smallest cell', () => {
    const rs = [...cellRows('A/print', 5, 1), row(1, 'S/print', true), row(1, 'T/print', false), row(1, 'U/ms', true)];
    const g = varianceGroups(rs, { 'A/print': 100, 'S/print': 50, 'T/print': 50, 'U/ms': 50 });
    const cells = g.map((x: { cells: string[] }) => x.cells.slice().sort().join('+')).sort();
    expect(cells).toEqual(['A/print+U/ms', 'S/print+T/print']);
    expect(g.every((x: { collapsed: boolean; f: number }) => !x.collapsed || x.f === 0)).toBe(true);
  });
});

describe('tables and the headline', () => {
  const rows = [
    ...cellRows('Latin/print', 25, 5, { era: '1501–1700' }),
    ...cellRows('Latin/ms', 10, 9, { era: 'before 1501' }),
    ...cellRows('English/print', 25, 2, { era: 'after 1900' }),
  ];
  const pop = { 'Latin/print': 4000, 'Latin/ms': 400, 'English/print': 6000 };
  it('weights a language across its print and manuscript cells', () => {
    const t = tables(rows, pop);
    const latin = t.languages.find((l: { language: string }) => l.language === 'Latin');
    expect(latin.n).toBe(35);
    expect(latin.serious.est).toBeCloseTo((4000 * 0.2 + 400 * 0.9) / 4400, 4);
    expect(latin.indicative).toBe(false);
    const ms = t.cells.find((c: { cell: string }) => c.cell === 'Latin/ms');
    expect(ms.indicative).toBe(true);
    expect(ms.frame_books).toBe(400);
    expect(latin.fix.ci_method).toBe('bootstrap');
    expect(latin.by_form.map((f: { form: string }) => f.form)).toEqual(['ms', 'print']);
    expect(latin.by_era.map((e: { era: string }) => e.era)).toEqual(['before 1501', '1501–1700']);
    expect(t.hands.map((h: { form: string }) => h.form)).toEqual(['ms', 'print']);
    expect(t.eras.map((e: { era: string }) => e.era)).toEqual(['before 1501', '1501–1700', 'after 1900']);
    expect(t.hand_era).toHaveLength(3);
  });
  it('the headline says how much of the library its cells cover', () => {
    const h = headline(rows, pop, { draws: 200 });
    expect(h.cells_read).toBe(3);
    expect(h.frame_books_covered).toBe(10400);
    const est = (4000 * 0.2 + 400 * 0.9 + 6000 * 0.08) / 10400;
    expect(h.fix.est).toBeCloseTo(est, 4);
    expect(h.fix.ci[0]).toBeLessThan(h.fix.est);
    expect(h.verdicts.fix).toBeCloseTo(est, 4);
    expect(h.verdicts.show).toBeCloseTo(1 - est, 4);
    expect(h.deff).toBeGreaterThan(1);
  });
});

describe('time series', () => {
  it('one point a month, and rolling eight-week windows ending each Monday and now', () => {
    const rows = [
      ...cellRows('A/print', 4, 1, { checked_at: '2026-10-20T10:00:00Z' }),
      ...cellRows('B/print', 4, 4, { checked_at: '2026-11-17T10:00:00Z' }),
    ];
    const t = timeSeries(rows, { 'A/print': 100, 'B/print': 100 }, { draws: 100, now: new Date('2026-11-19T00:00:00Z') });
    expect(t.months.map((m: { month: string }) => m.month)).toEqual(['2026-10', '2026-11']);
    expect(t.months[0].serious.est).toBe(0.25);
    expect(t.months[1].serious.est).toBe(1);
    const last = t.rolling[t.rolling.length - 1];
    expect(last.window_end).toBe('2026-11-19T00:00:00.000Z');
    expect(last.n).toBe(8);
    expect(t.rolling[0].window_end).toBe('2026-10-26T00:00:00.000Z');
    expect(t.rolling[0].n).toBe(4);
  });
  it('weekStart is the Monday', () => {
    expect(weekStart('2026-11-19T12:00:00Z').toISOString()).toBe('2026-11-16T00:00:00.000Z');
    expect(weekStart('2026-11-16T00:00:00Z').toISOString()).toBe('2026-11-16T00:00:00.000Z');
  });
});

describe('the snapshot', () => {
  const check = (book_id: string, findings: object[], frame: object, exposure = 'served') => ({
    book_id, run_id: 'r-uniform', method_version: '2', checked_at: new Date('2026-11-15T00:00:00Z'), verdict: findings.length ? 'caveat' : 'show',
    pages_read: [1, 2], page_findings: findings, exposure: [1, 2].map((page_number) => ({ page_number, exposure })), frame: { stratum: 'uniform', ...frame },
  });
  it('maps a row with the spare lane rule: English counts only where it is served', () => {
    const r = sampleRow(check('b1', [{ page_number: 1, errors: [{ stage: 'translation' }] }], { cell: 'Latin/print' }, 'no_english'), { id: 'b1', language: 'Latin', published: '1610', pages_ocr: 100, pages_count: 100 });
    expect(r.serious).toBe(false);
    expect(r.era).toBe('1501–1700');
    expect(r.era_from).toBe('catalogue now');
    expect(r.population).toBeNull();
    // The round recorded the cell's eligible books under the eligible frame, but other/<form> is never frozen: the draw's
    // remainder cell can hold cells the analysis now carves out (Fable review), so today's count stands in.
    const rounds = new Map([['qs-1', { frame_def: 'served, pages_ocr >= 10', cells: { 'other/ms': { eligible: 321 } } }]]);
    const book = { id: 'b2', language: 'Syriac', title: 'Codex', image_source: { provider: 'vatican' }, pages_ocr: 50, pages_count: 50 };
    const s = sampleRow(check('b2', [{ page_number: 2, errors: [{ stage: 'ocr' }] }], { cell: 'other/ms', round: 'qs-1', era: 'before 1501' }), book, new Set(), rounds);
    expect(s).toMatchObject({ serious: true, ocr: true, english: false, language: 'Syriac', cell: 'other/ms', era: 'before 1501', era_from: 'draw', population: null, in_frame_now: true });
    // The same row post-stratified into a different cell today keeps no frozen population.
    const t = sampleRow(check('b2', [], { cell: 'other/ms', round: 'qs-1' }), book, new Set(['Syriac/ms']), rounds);
    expect(t).toMatchObject({ cell: 'Syriac/ms', draw_cell: 'other/ms', population: null });
    // A partial transcription is outside today's frame.
    expect(sampleRow(check('b3', [], { cell: 'Latin/print' }), { id: 'b3', language: 'Latin', pages_ocr: 20, pages_count: 400 }).in_frame_now).toBe(false);
  });
  it('a series carries each round with its controls, and counts the fallbacks it used', () => {
    const recs = new Map([['qs-weekly-20261125', { _id: 'qs-weekly-20261125', box: 'earthai-l7a', frame_def: 'eligible', allocation: 'hybrid', excluded_recent: 3, cells: { 'Latin/print': { eligible: 50 } }, controls: { tally: { carry_over: { planted: 5, caught: 5 } } } }]]);
    const rows = [
      sampleRow(check('b1', [], { cell: 'Latin/print', round: 'qs-weekly-20261125', era: '1501–1700' }), { id: 'b1', language: 'Latin', pages_ocr: 30, pages_count: 30 }, new Set(['Latin/print']), recs),
      sampleRow(check('b2', [{ page_number: 1, errors: [{ stage: 'ocr' }] }], { cell: 'Latin/print', round: 'spare-pf-1' }), { id: 'b2', language: 'Latin', published: '1600', pages_ocr: 30, pages_count: 30 }, new Set(['Latin/print']), recs),
      sampleRow(check('b3', [{ page_number: 1, errors: [{ stage: 'ocr' }] }], { cell: 'Latin/print', round: 'spare-pf-1' }), { id: 'b3', language: 'Latin', pages_ocr: 5, pages_count: 300 }, new Set(['Latin/print']), recs),
    ];
    const s = seriesReport('2', rows, { 'Latin/print': 60 }, [...recs.values()], new Date('2026-11-19T00:00:00Z'));
    expect(s.books).toBe(2);
    expect(s.windows.all.headline.serious.est).toBe(0.5);
    expect(s.windows.w8.headline.n).toBe(2);
    expect(s.windows.month.headline.n).toBe(2);
    expect(s.provenance).toEqual({ era_from_draw: 1, era_from_catalogue_now: 1, population_from_draw: 1, population_current: 1, outside_frame_now: 1, post_stratified: 0 });
    // The book outside today's frame is listed, flagged, and left out of every figure.
    expect(s.book_rows).toHaveLength(3);
    expect(s.book_rows.find((b: { book_id: string }) => b.book_id === 'b3').in_frame_now).toBe(false);
    expect(s.book_rows.find((b: { book_id: string }) => b.book_id === 'b2').finding_pages).toEqual([{ page: 1, kinds: ['transcription'] }]);
    expect(s.rounds.find((r: { round: string }) => r.round === 'qs-weekly-20261125').controls).toEqual({ carry_over: { planted: 5, caught: 5 } });
    expect(s.rounds.find((r: { round: string }) => r.round === 'spare-pf-1').controls).toBeNull();
    expect(s.rounds.find((r: { round: string }) => r.round === 'qs-weekly-20261125')).toMatchObject({ allocation: 'hybrid', excluded_recent: 3 });
  });
});

describe('finding kinds and the analysis cells', () => {
  it('a page is transcription, English (served only) or break; a wrong leaf is transcription and break', () => {
    const r = {
      exposure: [{ page_number: 3, exposure: 'served' }, { page_number: 4, exposure: 'no_english' }],
      page_findings: [
        { page_number: 4, errors: [{ stage: 'translation', problem: 'x' }] },
        { page_number: 3, errors: [{ stage: 'translation', problem: 'x' }, { stage: 'ocr', problem: 'page break: carry_over — "q"' }] },
        { page_number: 9, wrong_page: true, errors: [{ stage: 'other', problem: "another leaf's text" }] },
      ],
    };
    expect(findingPages(r)).toEqual([{ page: 3, kinds: ['transcription', 'english', 'break'] }, { page: 9, kinds: ['transcription', 'break'] }]);
  });
  it('an old draw cell that fell under the size floor stays its own post-stratum', () => {
    const books = [...Array(120)].map((_, i) => ({ id: `l${i}`, language: 'Latin', title: 'x' })).concat([{ id: 'w', language: 'Welsh', title: 'x' }]);
    const big = analysisCells(books, ['Welsh/print', 'other/print', null]);
    expect([...big].sort()).toEqual(['Latin/print', 'Welsh/print']);
  });
  it('tests the change over the cells both windows read, and says so only when it is outside ± 1.96 SE (Fable M7)', () => {
    const cur = [...cellRows('A/print', 40, 4), ...cellRows('B/print', 30, 3), ...cellRows('Z/ms', 5, 5)];
    const prev = [...cellRows('A/print', 40, 20).map((r) => ({ ...r, book_id: `p-${r.book_id}` })), ...cellRows('B/print', 30, 15).map((r) => ({ ...r, book_id: `p-${r.book_id}` }))];
    const pop = { 'A/print': 1000, 'B/print': 1000, 'Z/ms': 1000 };
    const t = changeTest(cur, prev, pop, { draws: 300 });
    expect(t.cells).toBe(2); // Z/ms, read only now, is left out of both
    expect(t.n_cur).toBe(70);
    expect(t.cur).toBeCloseTo(0.1, 4);
    expect(t.prev).toBeCloseTo(0.5, 4);
    expect(t.changed).toBe(true);
    expect(whatChanged(t)).toMatch(/fell from 50% .* to 10% .* ± \d+ points/);
    const same = changeTest(cur, cur.map((r) => ({ ...r, book_id: `q-${r.book_id}` })), pop, { draws: 300 });
    expect(same.changed).toBe(false);
    expect(whatChanged(same)).toBeNull();
    expect(changeTest(cur, [], pop)).toBeNull();
  });
});

describe('the draw design (v3#550 stratification requirements)', () => {
  it('the frame: at least 10 transcribed pages and 80% of the book', () => {
    expect(eligibleBook({ pages_ocr: 10, pages_count: 12 })).toBe(true);
    expect(eligibleBook({ pages_ocr: 9, pages_count: 9 })).toBe(false);
    expect(eligibleBook({ pages_ocr: 25, pages_count: 400 })).toBe(false);
    expect(eligibleBook({})).toBe(false);
  });
  it('apportion splits n by share, largest remainder, within caps', () => {
    const a = apportion(10, { a: 1, b: 1, c: 2 }, {}, () => 0.5);
    expect(a).toEqual({ a: 3, b: 2, c: 5 });
    const capped = apportion(10, { a: 1, b: 9 }, { b: 4 }, () => 0.5);
    expect(capped).toEqual({ a: 6, b: 4 });
    expect(apportion(5, { a: 0, b: 0 })).toEqual({ a: 0, b: 0 });
  });
  it('S_h is smoothed, and 0.5 for a cell with no recent reads', () => {
    expect(cellSd(0, 0)).toBe(0.5);
    expect(cellSd(0, 10)).toBeCloseTo(Math.sqrt((1 / 12) * (11 / 12)), 6);
  });
  it('hybrid: the month floor first, the rest by N_h·S_h', () => {
    const cells = { big: { N: 9000, avail: 9000 }, small: { N: 1000, avail: 1000 }, full: { N: 5000, avail: 5000 } };
    const r = hybridAllocation({ cells, month: { full: 12 }, recent: { big: { k: 5, n: 10 }, small: { k: 5, n: 10 }, full: { k: 0, n: 30 } }, U: 80, rng: () => 0.5 });
    expect(r.floor).toEqual({ big: 12, small: 12, full: 0 });
    expect(r.n.big + r.n.small + r.n.full).toBe(80);
    // The 56 Neyman books follow N_h·S_h: big 9000·0.5, small 1000·0.5, full 5000·0.177.
    expect(r.neyman.big).toBeGreaterThan(r.neyman.full);
    expect(r.neyman.full).toBeGreaterThan(r.neyman.small);
    // Deficits beyond U are shared in proportion to the deficits.
    const tight = hybridAllocation({ cells, U: 12, rng: () => 0.5 });
    expect(tight.n.big + tight.n.small + tight.n.full).toBe(12);
    expect(tight.neyman).toEqual({ big: 0, small: 0, full: 0 });
    // A cell cannot get more books than it has available.
    expect(hybridAllocation({ cells: { a: { N: 100, avail: 3 }, b: { N: 100, avail: 100 } }, U: 20, rng: () => 0.5 }).n.a).toBe(3);
  });
  it('hybrid, after a method change (v3#811 item 1): cells with no row on the new version take the round, a slot each first', () => {
    // 8 big cells already at the floor on the new version, 17 small ones with none: the old version's rows no longer count.
    const cells: Record<string, { N: number; avail: number }> = {};
    const month: Record<string, number> = {};
    for (let i = 0; i < 8; i++) { cells[`big${i}`] = { N: 4000, avail: 4000 }; month[`big${i}`] = 30; }
    for (let i = 0; i < 17; i++) cells[`small${i}`] = { N: 300, avail: 300 };
    const r = hybridAllocation({ cells, month, U: 24, rng: (() => { let x = 0; return () => ((x = (x * 9301 + 49297) % 233280) / 233280); })() });
    const small = Object.keys(cells).filter((c) => c.startsWith('small'));
    expect(small.every((c) => r.n[c] >= 1)).toBe(true);
    expect(small.reduce((a, c) => a + r.n[c], 0)).toBe(24);
  });
  it('systematic positions: interval N/n, random start, in range, distinct', () => {
    const p = systematicPositions(100, 10, () => 0.3);
    expect(p).toEqual([3, 13, 23, 33, 43, 53, 63, 73, 83, 93]);
    expect(systematicPositions(5, 9)).toEqual([0, 1, 2, 3, 4]);
    expect(systematicPositions(0, 3)).toEqual([]);
    const q = systematicPositions(37, 7, () => 0.999);
    expect(new Set(q).size).toBe(7);
    expect(Math.max(...q)).toBeLessThan(37);
  });
  it('year order puts undated books last as one block', () => {
    const b = [{ y: 1700 }, { y: null }, { y: 1500 }, { y: 1600 }];
    expect(yearSorted(b, (x: { y: number | null }) => x.y, () => 0.5).map((x: { y: number | null }) => x.y)).toEqual([1500, 1600, 1700, null]);
  });
  it('design effect is 1 for equal weights and grows with unequal ones', () => {
    expect(designEffect([2, 2, 2, 2])).toBe(1);
    expect(designEffect([1, 1, 1, 9])).toBeGreaterThan(1.5);
    expect(designEffect([])).toBeNull();
  });
  it('balance sets the weighted sample beside the frame, per dimension', () => {
    const frame = [{ era: 'a', provider: 'p', pages: 10 }, { era: 'a', provider: 'p', pages: 300 }, { era: 'b', provider: 'q', pages: 300 }, { era: 'b', provider: 'q', pages: 300 }];
    const sample = [{ era: 'a', provider: 'p', pages: 10 }, { era: 'b', provider: 'q', pages: 300 }];
    const b = balance(frame, sample, [1, 3]);
    const era = b.find((d: { dim: string }) => d.dim === 'era');
    expect(era.rows.find((r: { cat: string }) => r.cat === 'a')).toMatchObject({ cat: 'a', frame: 0.5, sample: 0.25, diff: -0.25 });
    expect(era.max_diff).toBe(0.25);
  });
});

describe('bootstrap over domains', () => {
  const rows = [...cellRows('A/print', 20, 4), ...cellRows('B/ms', 15, 9)];
  const pop = { 'A/print': 800, 'B/ms': 200 };
  it('a domain inside one cell gets its own interval; one where every book agrees still has width', () => {
    const t = tables(rows, pop, { draws: 300 });
    const b = t.cells.find((c: { cell: string }) => c.cell === 'B/ms');
    expect(b.fix.ci_method).toBe('bootstrap');
    expect(b.fix.ci[0]).toBeLessThan(0.6);
    expect(b.fix.ci[1]).toBeGreaterThan(0.6);
    const none = tables(cellRows('C/print', 12, 0), { 'C/print': 50 }, { draws: 100 });
    expect(none.cells[0].fix.ci[0]).toBe(0);
    expect(none.cells[0].fix.ci[1]).toBeGreaterThan(0.1);
  });
  it('marks a domain indicative on its effective n, not its n (Fable review M6)', () => {
    // 22 books, but one carries almost all the weight: n_eff far under 20.
    const rs = [...cellRows('H/print', 2, 1, { era: '1701–1900' }), ...cellRows('L/print', 20, 2, { era: '1701–1900' })];
    const t = tables(rs, { 'H/print': 100000, 'L/print': 100 }, { draws: 50 });
    const era = t.eras.find((e: { era: string }) => e.era === '1701–1900');
    expect(era.n).toBe(22);
    expect(era.n_eff).toBeLessThan(20);
    expect(era.indicative).toBe(true);
  });
});

describe('controls', () => {
  const books = ['a', 'b', 'c', 'd'].map((id) => ({ book_id: id, lang: id === 'd' ? 'German' : 'Latin', pairs: [{ first: 3, second: 4 }, { first: 20, second: 21 }] }));
  it('alternates carry-over and wrong-leaf, seeded by the round, with a donor of the same language when there is one', () => {
    const p = planControls(books, 4, 'qs-weekly-20261125');
    expect(p.map((x: { kind: string }) => x.kind)).toEqual(['carry_over', 'wrong_leaf', 'carry_over', 'wrong_leaf']);
    expect(planControls(books, 4, 'qs-weekly-20261125')).toEqual(p);
    for (const w of p.filter((x: { kind: string }) => x.kind === 'wrong_leaf')) {
      expect(w.donor_book).not.toBe(w.book_id);
      if (w.lang === 'Latin') expect(books.find((b) => b.book_id === w.donor_book)!.lang).toBe('Latin');
    }
  });
  it('skips a carry-over where a page has no English to carry', () => {
    const p = planControls(books, 2, 'r', () => false);
    expect(p.map((x: { kind: string }) => x.kind)).toEqual(['wrong_leaf', 'wrong_leaf']);
  });
  it('tallies only judged controls', () => {
    expect(controlTally([{ kind: 'carry_over', caught: true }, { kind: 'carry_over', caught: false }, { kind: 'wrong_leaf', caught: null }])).toEqual({ carry_over: { planted: 2, caught: 1 } });
  });
  it('the round record freezes each cell\'s served books', () => {
    const rec = roundRecord({ name: 'qs-weekly-1', method: 'paired-fifths-check', created_at: '2026-11-25T08:30:00Z', seed: 1, run_ids: { uniform: 'u', risk: 'r' },
      cells: { 'Latin/print': { served: 4000, drawn: 3, month_before: 9, tried: 4 } }, uniform: [{}, {}, {}], risk: [] }, 'earthai-l7a');
    expect(rec).toMatchObject({ _id: 'qs-weekly-1', box: 'earthai-l7a', cells: { 'Latin/print': { served: 4000, drawn: 3 } }, uniform: 3, risk: 0 });
  });
});

describe('form audit tally (v3#550 req 7)', () => {
  it('counts a judged form that differs from the catalogue label, and leaves unclear out of n', () => {
    const manifest = [
      { file: '01.jpg', label: 'print' }, { file: '02.jpg', label: 'print' }, { file: '03.jpg', label: 'ms' },
      { file: '04.jpg', label: 'ms' }, { file: '05.jpg', label: 'print' },
    ];
    const t = formAuditTally(manifest, [
      { file: '01.jpg', form: 'print' }, { file: '02.jpg', form: 'ms' }, { file: '03.jpg', form: 'ms' },
      { file: '04.jpg', form: 'print' }, { file: '05.jpg', form: 'unclear' },
    ]);
    expect(t.n).toBe(4);
    expect(t.misclassified).toBe(2);
    expect(t.rate).toBe(0.5);
    expect(t.by_label.print).toEqual({ n: 2, misclassified: 1, unclear: 1 });
    expect(t.by_label.ms).toEqual({ n: 2, misclassified: 1, unclear: 0 });
  });
  it('a book with no judgment counts as unclear', () => {
    expect(formAuditTally([{ file: '01.jpg', label: 'ms' }], []).unclear).toBe(1);
  });
  it('shuffled is a seeded permutation', () => {
    expect(shuffled([1, 2, 3, 4, 5], 7)).toEqual(shuffled([1, 2, 3, 4, 5], 7));
    expect([...shuffled([1, 2, 3, 4, 5], 7)].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('form audit weighted to the frame (Fable review M5)', () => {
  it('weights each audited cell by its frame books, per label, and pools labels by their frame share', () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => ({ cell: 'Chinese/print', label: 'print', judged: 'ms', misclassified: true, file: `c${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ cell: 'Latin/print', label: 'print', judged: 'print', misclassified: false, file: `l${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ cell: 'Hebrew/ms', label: 'ms', judged: i < 2 ? 'print' : 'ms', misclassified: i < 2, file: `h${i}` })),
      { cell: 'Latin/print', label: 'print', judged: 'unclear', misclassified: null, file: 'u' },
    ];
    const N = { 'Chinese/print': 3000, 'Latin/print': 1000, 'Hebrew/ms': 1000, 'Greek/print': 1000 };
    const t = weightedTally(rows, N);
    expect(t.by_label.print.rate).toBeCloseTo(0.75, 6); // 3000 of the 4000 audited-cell books
    expect(t.by_label.print.frame_covered).toBeCloseTo(0.8, 6); // Greek/print not audited
    expect(t.by_label.ms.rate).toBeCloseTo(0.2, 6);
    expect(t.rate).toBeCloseTo((5000 * 0.75 + 1000 * 0.2) / 6000, 6);
    expect(t.by_cell[0]).toMatchObject({ cell: 'Chinese/print', est_books: 3000 });
    expect(t.approximate).toBe(true);
  });
});

describe('the page-level rate, repeat reads and coverage (v3#811)', () => {
  const book = (cell: string, pages_count: number, any: number, read = 10) => ({ cell, pages_count, pages_read_n: read, k: { any, transcription: any, english: 0 } });

  it('weights each book by its cell and its length, and reads its rate from its pages read', () => {
    // Cell A (100 books, 2 read): a 100-page book with 5 of 10 pages hit, a 300-page book with none. Cell B (100 books, 1 read... collapsed) etc.
    const rows = [book('A', 100, 5), book('A', 300, 0), book('B', 200, 10), book('B', 200, 0)];
    const r = pageLevel(rows, { A: 100, B: 100 }, { draws: 200 });
    // A: w = 50 each; mass 5000 (rate .5) and 15000 (rate 0). B: w = 50; mass 10000 (rate 1) and 10000 (0).
    expect(r.any.est).toBeCloseTo((5000 * 0.5 + 10000 * 1) / 40000, 4);
    expect(r.books).toBe(4);
    expect(r.pages_read).toBe(40);
    expect(r.any.pages_hit).toBe(15);
    expect(r.any.ci![0]).toBeLessThan(r.any.est!);
    expect(r.any.ci![1]).toBeGreaterThan(r.any.est!);
  });
  it('uses the pages read when a book has no page count, and leaves out a book with none read', () => {
    const r = pageLevel([book('A', 0, 2), book('A', 50, 0, 0)], { A: 10 }, { draws: 10 });
    expect(r.books).toBe(1);
    expect(r.any.est).toBeCloseTo(0.2, 6);
  });

  it('kappa: 1 for perfect agreement, 0 at chance', () => {
    expect(kappa2(10, 0, 0, 10)).toBe(1);
    expect(kappa2(25, 25, 25, 25)).toBe(0);
  });
  it('pairs reads of the same pages within a version, each against the one before', () => {
    const r = (book_id: string, v: string, fix: boolean, t: number, pages = [1, 2], stratum = 'risk') =>
      ({ book_id, method_version: v, fix, checked_at: new Date(Date.UTC(2026, 10, t)).toISOString(), pages_read: pages, stratum });
    const out = repeatAgreement([
      r('a', '3', true, 1), r('a', '3', true, 2), r('a', '3', false, 3, [2, 1], 'uniform-repeat'),
      r('b', '3', false, 1), r('b', '3', false, 2, [3, 4]), // other pages: no pair
      r('c', '2', false, 1), r('c', '3', false, 2), // other versions: no pair
    ]);
    expect(out['3']).toMatchObject({ pairs: 2, books: 1, agree: 1, both_fix: 1, fix_to_not: 1, not_to_fix: 0, deliberate: 1 });
    expect(out['2']).toBeUndefined();
  });
  it('compares the latest read under each of two versions on the same pages, with a paired interval', () => {
    const r = (book_id: string, v: string, fix: boolean, t = 1, pages = [1, 2]) => ({ book_id, method_version: v, fix, checked_at: new Date(Date.UTC(2026, 10, t)).toISOString(), pages_read: pages });
    const rows = [
      r('a', '2', true), r('a', '3', true),
      r('b', '2', false), r('b', '3', true),
      r('c', '2', false), r('c', '3', false, 1), r('c', '3', true, 0), // the latest v3 read of c says not fix
      r('d', '2', true), r('d', '3', true, 1, [5, 6]), // other pages: not a pair
    ];
    const p = versionPairs(rows, '2', '3');
    expect(p).toMatchObject({ pairs: 3, books: 3, both_fix: 1, fix_only_from: 0, fix_only_to: 1, neither: 1 });
    expect(p.shift).toBeCloseTo(1 / 3, 4);
    expect(p.ci[0]).toBeLessThan(p.shift);
    expect(versionPairs(rows.slice(0, 1), '2', '3')).toBeNull();
  });
  it('states how much of the served text the frame reaches, and what it leaves out', () => {
    const books = [
      { pages_ocr: 100, pages_count: 100, cell: 'A' }, // readable
      { pages_ocr: 50, pages_count: 400, cell: 'A' }, // partly transcribed
      { pages_ocr: 0, pages_count: 30, cell: 'A' }, // no text
      { pages_ocr: 40, pages_count: 40, cell: 'X' }, // readable, but its cell left the frame
    ];
    const t = textCoverage(books, new Set(['X']), (b: { cell: string }) => b.cell);
    expect(t).toMatchObject({ served_text_pages: 190, frame_text_pages: 100, partial_books: 1, partial_pages: 50, no_text_books: 1, left_frame: { cells: ['X'], books: 1, pages: 40 } });
    expect(t.share).toBeCloseTo(100 / 190, 4);
  });
});
