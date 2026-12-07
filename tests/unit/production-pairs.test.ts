/**
 * scripts/lib/production-pairs.mjs (v3 #1381): the seeded assignment of a new book's paired pages, the admitted
 * challenger per cell, and the provenance stamp the lanes hand their children.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  loadPairsConfig, validatePairsConfig, challengerFor, pairCount, drawPairPages, planPairs, bookDrawn, pairSeed,
  pairedIn, pairChildEnv, pairStampFor, challengerReaderArgs, PAIR_ENV, cellWeight, cellOpen, loadPairsTable,
  pairedPagesOf, preferPairedDraw, armVerdict, pairRowInput, pairedEvidence, PAIRS_EVIDENCE,
} from '../../scripts/lib/production-pairs.mjs';
import { pairedFifths, partnerIndex } from '../../scripts/lib/paired-fifths.mjs';
import { testRow } from '../../scripts/eval/lib/judge-rows.mjs';

const committed = loadPairsConfig();
// The config as of #1790, frozen, for the tests written on its Haiku and Sonnet challengers (#1792 retired both).
const prior = validatePairsConfig(JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/production-pairs-1790.json'), 'utf8')));
// The planning tests pin their own weights and switch, so the committed dial can move without rewriting them.
const on = { ...committed, enabled: true, weight: { ...committed.weight, max: 1, max_by_function: {}, by_cell: {} } };
const off = { ...on, enabled: false };
const onPrior = { ...prior, enabled: true, weight: { ...prior.weight, max: 1, max_by_function: {}, by_cell: {} } };
const pagesOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, page_number: i + 1 }));

describe('the committed config', () => {
  it('is valid and ON since the switch-on PR, with the audit window start (v3 #1381)', () => {
    expect(committed.enabled).toBe(true);
    expect(Number.isFinite(Date.parse(committed.enabled_at))).toBe(true);
    expect(committed.judge.enabled).toBe(true);
  });
  it('refuses an enabled config without enabled_at', () => {
    const { enabled_at, ...rest } = committed;
    expect(() => validatePairsConfig({ ...rest, enabled: true })).toThrow(/enabled_at/);
    expect(() => validatePairsConfig({ ...rest, enabled: false })).not.toThrow();
  });
  it('admits every challenger on a named screening result', () => {
    for (const c of committed.challengers) {
      expect(c.admitted_by.issue).toBeGreaterThan(0);
      expect(c.admitted_by.file).toMatch(/^scripts\/eval\/experiments\//);
    }
  });
  it('refuses a challenger with no screening result', () => {
    const bad = { ...committed, challengers: [{ ...committed.challengers[0], admitted_by: undefined }] };
    expect(() => validatePairsConfig(bad)).toThrow(/admitted_by/);
  });
  it('refuses a reader that does not do the function', () => {
    const bad = { ...committed, challengers: [{ ...committed.challengers[0], reader: 'claude-translate' }] };
    expect(() => validatePairsConfig(bad)).toThrow(/does not do ocr/);
  });
});

describe('challengerFor', () => {
  it('finds the admitted challenger by cell (ocr) or routing row (translation)', () => {
    expect(challengerFor(prior, 'ocr', 'french-blank/print')?.id).toBe('haiku-read');
    expect(challengerFor(prior, 'ocr', 'latin-blank/print')).toBeNull();   // withdrawn (#1570)
    expect(challengerFor(prior, 'translation', 'pali-cli-opus')?.id).toBe('agy-translate-pali');
    expect(challengerFor(prior, 'translation', 'german-cli-agy4')?.id).toBe('sonnet-translate');
  });
  it('a cell nobody was admitted for gets no challenger, so no pairs', () => {
    expect(challengerFor(committed, 'ocr', 'zh-lite/print')).toBeNull();
    expect(challengerFor(committed, 'translation', 'tibetan-cli-agy')).toBeNull();
    expect(challengerFor(committed, 'ocr', undefined)).toBeNull();
  });
});

describe('the page draw', () => {
  it('pairs about 1 in 100 pages, at least 2 and at most 6', () => {
    expect(pairCount(50, committed)).toBe(2);
    expect(pairCount(300, committed)).toBe(3);
    expect(pairCount(5000, committed)).toBe(6);
    expect(pairCount(1, committed, 1)).toBe(1);
  });
  it('is the same for the same seed, different for another book', () => {
    const p = pagesOf(400);
    const a = drawPairPages(p, pairSeed('x', 'book-a', 'ocr'), committed);
    expect(drawPairPages([...p].reverse(), pairSeed('x', 'book-a', 'ocr'), committed)).toEqual(a);
    expect(drawPairPages(p, pairSeed('x', 'book-b', 'ocr'), committed)).not.toEqual(a);
    expect(a).toHaveLength(4);
  });
  it('draws interior pages only', () => {
    const p = pagesOf(200);
    for (let s = 0; s < 50; s++) {
      for (const id of drawPairPages(p, s, committed)) {
        const n = Number(id.slice(1));
        expect(n).toBeGreaterThan(20);
        expect(n).toBeLessThanOrEqual(180);
      }
    }
  });
  it('the book coin follows the weight', () => {
    let k = 0;
    for (let i = 0; i < 4000; i++) k += bookDrawn(pairSeed('x', `b${i}`, 'ocr'), 0.1) ? 1 : 0;
    expect(k / 4000).toBeGreaterThan(0.08);
    expect(k / 4000).toBeLessThan(0.12);
  });
});

describe('planPairs', () => {
  const book = { id: 'b1' };
  it('is null when off or when no challenger is admitted', () => {
    expect(planPairs(off, 'ocr', book, { cell: 'french-blank/print', live: 'agy' }, pagesOf(100))).toBeNull();
    expect(planPairs(on, 'ocr', book, { cell: 'zh-lite/print', live: 'agy' }, pagesOf(100))).toBeNull();
  });
  it('an open cell (q = 1) pairs every book and records the screening that admitted the challenger', () => {
    const a = planPairs(onPrior, 'ocr', book, { cell: 'french-blank/print', live: 'agy-flash-low@4-written', open: 1 }, pagesOf(300));
    expect(a.drawn).toBe(true);
    expect(a.pages).toHaveLength(3);
    expect(a.challenger).toMatchObject({ id: 'haiku-read', reader: 'claude-ocr', model: 'haiku', admitted_by: { issue: 1380 } });
    expect(a.seed).toBe(pairSeed(on.experiment, 'b1', 'ocr'));
  });
  it('a settled cell (q = 0.1) pairs a book only on its seeded coin, and stores q and the table', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `b${i}`);
    const drawn = ids.filter((id) => planPairs(on, 'translation', { id }, { cell: 'pali-cli-opus', live: 'opus', open: 0.1 }, pagesOf(100)).drawn);
    expect(drawn.length).toBeGreaterThan(10);
    expect(drawn.length).toBeLessThan(60);
    expect(planPairs(on, 'translation', { id: 'b0' }, { cell: 'pali-cli-opus', live: 'opus', open: 0.1 }, pagesOf(100))).toMatchObject({ open: 0.1, weight: 0.1, table: committed.weight.table });
  });
});

describe('the provenance stamp', () => {
  const a = planPairs(onPrior, 'ocr', { id: 'b1' }, { cell: 'french-blank/print', live: 'agy', open: 1 }, pagesOf(300));
  it('stamps only the paired pages the lane named, with arm, seed and the admitting result', () => {
    const env = pairChildEnv({}, a, 'live', pairedIn(a, a.pages));
    const s = pairStampFor(a.pages[0], env);
    expect(s).toMatchObject({ id: 'pp-1381-v1', arm: 'live', seed: a.seed, cell: 'french-blank/print', challenger: 'haiku-read', page_id: a.pages[0] });
    expect(s.admitted_by.issue).toBe(1380);
    expect(pairStampFor('p1', env)).toBeNull();
  });
  it('leaves the environment alone when there is nothing to stamp', () => {
    const env = { A: '1' };
    expect(pairChildEnv(env, a, 'live', [])).toBe(env);
    expect(pairChildEnv(env, { ...a, drawn: false }, 'live', a.pages)).toBe(env);
  });
  it('a malformed value stamps nothing', () => {
    expect(pairStampFor('p1', { [PAIR_ENV]: '{nope' })).toBeNull();
    expect(pairStampFor('p1', { [PAIR_ENV]: JSON.stringify({ id: 'x', arm: 'judge', pages: ['p1'] }) })).toBeNull();
  });
});

describe('challengerReaderArgs', () => {
  it('reads OCR through claude-ocr.mjs on the challenger model, one page a call', () => {
    const a = planPairs(onPrior, 'ocr', { id: 'b1' }, { cell: 'french-blank/print', live: 'agy', open: 1 }, pagesOf(300));
    const argv = challengerReaderArgs(a, { root: '/r', idsFile: '/d/ids.json', dir: '/d', job: 'j' });
    expect(argv[0]).toBe('/r/scripts/batch/claude-ocr.mjs');
    expect(argv).toContain('--model=haiku');
    expect(argv).toContain('--per-call=1');
    expect(argv).not.toContain('read');
  });
  it('translates through claude-translate.mjs read, on agy for the Pali challenger, with the live gate note', () => {
    const a = planPairs(on, 'translation', { id: 'b2' }, { cell: 'pali-cli-opus', live: 'opus', open: 1 }, pagesOf(300));
    const argv = challengerReaderArgs(a, { root: '/r', idsFile: '/d/ids.json', dir: '/d', job: 'j', ocrChecked: 'gate note' });
    expect(argv.slice(0, 2)).toEqual(['/r/scripts/batch/claude-translate.mjs', 'read']);
    expect(argv).toContain('--cli=agy');
    expect(argv).toContain('--ocr-checked=gate note');
  });
});

describe('judging the pairs (paired-fifths-check)', () => {
  const eligible = (n: number) => Array.from({ length: n }, (_, i) => ({ page_number: i + 1, eligible: true }));
  it('lists the drawn pages of each function, in page order', () => {
    const book = { production_pairs: { ocr: { drawn: true, pages: ['p40', 'p12'] }, translation: { drawn: false, pages: [] } } };
    expect(pairedPagesOf(book, pagesOf(100)).map((x: any) => [x.fn, x.page_number])).toEqual([['ocr', 12], ['ocr', 40]]);
    expect(pairedPagesOf({}, pagesOf(100))).toEqual([]);
  });
  it('moves a paired page into its own fifth, with the draw partner rule, and leaves the other fifths alone', () => {
    const pages = eligible(100);
    const drawn = pairedFifths(pages, 'book-x');
    const out = preferPairedDraw(drawn, pages, [47], partnerIndex);
    expect(out).toHaveLength(drawn.length);
    const moved = out.find((p: any) => p.prefer);
    expect(moved).toMatchObject({ fifth: 3, first: 47, second: 48 });
    expect(out.filter((p: any) => !p.prefer)).toEqual(drawn.filter((p: any) => p.fifth !== 3));
    const nums = out.flatMap((p: any) => [p.first, p.second]);
    expect(new Set(nums).size).toBe(nums.length);   // no page judged twice
  });
  it('a page the check cannot read, or one already drawn, changes nothing', () => {
    const pages = eligible(100); pages[46].eligible = false;
    const drawn = pairedFifths(pages, 'book-x');
    expect(preferPairedDraw(drawn, pages, [47], partnerIndex)).toEqual(drawn);
    expect(preferPairedDraw(drawn, pages, [drawn[0].first], partnerIndex)).toEqual(drawn);
  });
  it('scores each arm on its own layer, mapping the rubric as route-evidence does', () => {
    const entry = { accept: false, fidelity: 3, en_accept: true, reader_note: 'n', defects: [
      { layer: 'transcription', class: 'O6', severity: 'critical', sure: true, quote: 'a' },
      { layer: 'transcription', class: 'O2', severity: 'minor', sure: true, quote: 'b' },
      { layer: 'english', class: 'T1', severity: 'major', sure: false, quote: 'c' }] };
    const o = armVerdict(entry, 'ocr')!;
    expect(o.accept).toBe(false);
    expect(o.defects.map((d: any) => d.severity)).toEqual(['wrong_text', 'cosmetic']);
    const t = armVerdict(entry, 'translation')!;
    expect(t.accept).toBe(true);
    expect(t.defects.map((d: any) => d.severity)).toEqual(['misleads']);
    expect(armVerdict({ defects: [] }, 'translation')).toBeNull();
  });
  it('gives the two arms of one page two rows, and a page paired for both functions four', () => {
    const stamp = { id: 'pp-1381-v1', arm: 'live', seed: 1, cell: 'latin-blank/print', live: 'agy-flash-low@4-written', challenger: 'haiku-read', admitted_by: { issue: 1380 }, page_id: 'p12' };
    const v = { accept: true, fidelity: 5, defects: [], reader_note: null };
    const row = (fn: string, arm: string) => testRow(pairRowInput({ book: { id: 'b1', language: 'Latin' }, page: { id: 'p12', page_number: 12 }, fn, arm, stamp, verdict: v, textHash: 'abc', judge: { instrument: 'paired-fifths-check@3:p5-656', model: 'opus' }, runId: 'r', record: 'f.json', judgedAt: new Date() }));
    const rows = ['ocr', 'translation'].flatMap((fn) => ['live', 'challenger'].map((arm) => row(fn, arm)));
    expect(new Set(rows.map((r: any) => r._id)).size).toBe(4);
    expect(rows[0]).toMatchObject({ origin: 'test', selection: 'random', route: 'agy-flash-low@4-written', test: { evidence: PAIRS_EVIDENCE, arm: 'live' } });
    expect(rows[1].route).toBe('haiku-read');
  });
});

describe('pairedEvidence (route-evidence export)', () => {
  const row = (page: string, arm: string, accept: boolean, sev: string[] = [], words = 500, at = '2026-12-01') => ({
    test: { id: 'pp:pp-1381-v1:ocr', evidence: PAIRS_EVIDENCE, arm, judged_at: new Date(at) }, page_id: page, book_id: `b-${page}`, cell: 'latin-blank/print', task: 'ocr',
    route: arm === 'live' ? 'agy-flash-low@4-written' : 'haiku-read', words, verdict: { accept, defects: sev.map((severity) => ({ severity })) },
  });
  it('counts pages by which arm the judge accepted, in build.py paired shape, and rates defects per 1,000 words', () => {
    const e = pairedEvidence([row('p1', 'live', true), row('p1', 'challenger', true), row('p2', 'live', true, ['misleads']), row('p2', 'challenger', false, ['wrong_text', 'misleads']),
      row('p3', 'live', false), row('p3', 'challenger', true), row('p4', 'live', true)]);
    const c = e.cells['latin-blank/print'].paired['agy-flash-low@4-written|haiku-read'];
    expect(c).toMatchObject({ n: 3, books: 3, both: 1, a_only: 1, b_only: 1, neither: 0, routes: ['agy-flash-low@4-written', 'haiku-read'] });
    expect(c.a.per_1k.misleads).toBeCloseTo(1 / 1.5, 3);
    expect(c.b.per_1k.wrong_text).toBeCloseTo(1 / 1.5, 3);
    expect(e.pages_one_armed).toBe(1);
    expect(e.decide).toBe(false);
  });
  it('keeps the newest judgement of an arm, and ignores rows that are not pairs', () => {
    const e = pairedEvidence([row('p1', 'live', false, [], 500, '2026-12-01'), row('p1', 'live', true, [], 500, '2026-12-02'), row('p1', 'challenger', true), { ...row('p9', 'live', true), test: { id: 'x', arm: 'live' } }]);
    expect(e.cells['latin-blank/print'].paired['agy-flash-low@4-written|haiku-read']).toMatchObject({ n: 1, both: 1 });
  });
});

describe('the weight from the router table (#1525)', () => {
  const table = { rows: [
    { id: 'french-blank/print', live: 'agy', open_vs_live: { 'haiku-read@1': 0.2 } },
    { id: 'pali-tr/unknown', live: 'opus-cli@1', open_vs_live: { 'agy-h4-low@1': 0.6 } },
  ] };
  it('is weight.max x q, clamped, and q = 1 when unknown', () => {
    const cfg = { weight: { max: 0.025 } };
    expect(cellWeight(cfg, 1)).toBeCloseTo(0.025);
    expect(cellWeight(cfg, 0.4)).toBeCloseTo(0.01);
    expect(cellWeight(cfg, 0)).toBe(0);
    expect(cellWeight(cfg, 2)).toBeCloseTo(0.025);
    expect(cellWeight(cfg, undefined)).toBeCloseTo(0.025);
  });
  it('reads q by cell (ocr) or by the row\'s table cell (translation), on the challenger\'s table route', () => {
    expect(cellOpen({ ...prior, challengers: prior.challengers.map(({ q_from, ...c }: any) => c) }, 'ocr', 'french-blank/print', table)).toBe(0.2);
    expect(cellOpen(prior, 'translation', 'pali-cli-opus', table)).toBe(0.6);
  });
  it('a pair the table has no posterior for, or a cell with no row, is open; no challenger is null', () => {
    expect(cellOpen(prior, 'ocr', 'spanish-lite/print', table)).toBe(1);   // q_from names a row this table lacks
    expect(cellOpen(prior, 'translation', 'everything-cli-agy', table)).toBe(1);
    expect(cellOpen(prior, 'ocr', 'zh-lite/print', table)).toBeNull();
  });
  it('the committed table holds q for every pair it has a posterior for, in [0, 1]', () => {
    const t = loadPairsTable(committed);
    const pali = cellOpen(committed, 'translation', 'pali-cli-opus', t);
    expect(pali).toBeGreaterThan(0);
    expect(pali).toBeLessThan(1);
    for (const r of t.rows) for (const q of Object.values(r.open_vs_live || {})) { expect(q).toBeGreaterThanOrEqual(0); expect(q).toBeLessThanOrEqual(1); }
  });
  it('a function cap overrides weight.max (the switch that turned OCR off until #1528)', () => {
    const cfg = { weight: { max: 0.05, max_by_function: { ocr: 0 } } };
    expect(cellWeight(cfg, 1, 'ocr')).toBe(0);
    expect(cellWeight(cfg, 0.5, 'translation')).toBeCloseTo(0.025);
    // OCR is back on since #1381's lane fix (#1528): no cap, so it runs at weight.max x q
    expect(cellWeight(committed, 1, 'ocr')).toBe(committed.weight.max);
    expect(() => validatePairsConfig({ ...committed, weight: { ...committed.weight, max_by_function: { ocr: 0.2 } } })).toThrow(/max_by_function/);
  });
  it('a challenger with q_from reads the paired comparison it was measured in, in every cell it is admitted to', () => {
    const t = { rows: [{ id: 'latin-lite/unknown', open_paired: { 'haiku-read@1|agy-flash-low-read': 0.21 } }, { id: 'french-blank/print', open_vs_live: { 'haiku-read@1': 0.9 } }] };
    expect(cellOpen(prior, 'ocr', 'french-blank/print', t)).toBe(0.21);
    expect(cellOpen(prior, 'ocr', 'spanish-lite/print', t)).toBe(0.21);
    const q = cellOpen(prior, 'ocr', 'french-blank/print', loadPairsTable(prior));
    expect(q).toBeGreaterThan(0); expect(q).toBeLessThan(0.5);   // #1397 B2: agy 3 pages to 0
  });
  it('refuses a weight.max over 0.05 or a missing table', () => {
    expect(() => validatePairsConfig({ ...committed, weight: { ...committed.weight, max: 0.06 } })).toThrow(/weight.max/);
    expect(() => validatePairsConfig({ ...committed, weight: { max: 0.02 } })).toThrow(/weight.table/);
  });
});
