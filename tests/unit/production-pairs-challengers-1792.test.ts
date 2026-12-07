/**
 * v3 #1792: the production pairs test challengers the router may pick. Haiku and Sonnet are off the router menu (#8283),
 * so no pair verdict could route a page to them; both are retired (`withdrawn_from`). Each paired cell takes the on-menu
 * route nearest its live one that no test has decided against it: Hydrogen low, one page a call, against the lanes'
 * four a call. The export writes the pairs in the router table's terms (#1784 step 5 item 2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../scripts/lib/model-limits.mjs', () => ({ claudeBlocked: () => null }));

import {
  loadPairsConfig, validatePairsConfig, challengerFor, cellWeight, cellOpen, planPairs, challengerReaderArgs, pairChunk,
  pairWithdrawn, pairedEvidence, tableTerms, PAIRS_EVIDENCE,
} from '../../scripts/lib/production-pairs.mjs';

const committed = loadPairsConfig();
const byId = (id: string) => committed.challengers.find((c: { id: string }) => c.id === id);
const pagesOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `p${from + i}`, page_number: from + i }));

describe('the committed challengers (#1792)', () => {
  it('each paired cell takes Hydrogen low one page a call; the everything row and the re-read cells take none', () => {
    for (const c of ['latin-blank/print', 'german-blank/print', 'french-blank/print']) expect(challengerFor(committed, 'ocr', c)?.id).toBe('agy-h4-low-read');
    for (const r of ['latin-cli-agy4', 'german-cli-agy4', 'french-cli-agy4', 'italian-cli-agy4']) expect(challengerFor(committed, 'translation', r)?.id).toBe('agy-h4-low-translate-1');
    expect(challengerFor(committed, 'translation', 'everything-cli-agy')).toBeNull();
    for (const c of ['italian-lite/print', 'spanish-lite/print', 'english-blank-pre1800/print']) expect(challengerFor(committed, 'ocr', c)).toBeNull();
    expect(challengerFor(committed, 'translation', 'pali-cli-opus')?.id).toBe('agy-translate-pali');   // unchanged
  });
  it('every new challenger is an agy route on the router menu, with its table route', () => {
    const menu = JSON.parse(fs.readFileSync(path.join(__dirname, '../../scripts/eval/estimator/router-table/rules.json'), 'utf8')).menu;
    for (const id of ['agy-h4-low-read', 'agy-h4-low-translate-1']) {
      const c = byId(id);
      expect(c.cli).toBe('agy');
      expect(c.model).toBe('gemini-4-hydrogen-low');
      expect(c.per_call).toBe(1);
      expect(menu.off_menu_stages).not.toContain(c.table_route);
    }
    expect(byId('agy-h4-low-read').reader).toBe('cli-ocr');
    expect(byId('agy-h4-low-translate-1').table_route).toBe('agy-h4-low@1');
  });
  it('Haiku and Sonnet are retired from every cell, on #1792, so their stored pairs are not judged', () => {
    const haiku = byId('haiku-read'), sonnet = byId('sonnet-translate');
    expect(haiku.cells).toEqual([]);
    expect(sonnet.rows).toEqual([]);
    for (const c of ['french-blank/print', 'italian-lite/print', 'spanish-lite/print', 'english-blank-pre1800/print']) expect(haiku.withdrawn_from[c]).toMatchObject({ issue: 1792 });
    for (const c of ['latin-blank/print', 'german-blank/print']) expect(haiku.withdrawn_from[c]).toMatchObject({ issue: 1570 });   // kept
    for (const r of ['latin-cli-agy4', 'german-cli-agy4', 'french-cli-agy4', 'italian-cli-agy4', 'everything-cli-agy']) expect(sonnet.withdrawn_from[r]).toMatchObject({ issue: 1792 });
    expect(pairWithdrawn(committed, { cell: 'french-blank/print', challenger: { id: 'haiku-read' } })).toBe(true);
    expect(pairWithdrawn(committed, { cell: 'latin-cli-agy4', challenger: { id: 'sonnet-translate' } })).toBe(true);
    expect(pairWithdrawn(committed, { cell: 'latin-cli-agy4', challenger: { id: 'agy-h4-low-translate-1' } })).toBe(false);
  });
  it('the weights: about 99 challenger reads a week as planned on #1792; the judge cap and the ceiling unchanged', () => {
    const w = (fn: string, k: string) => cellWeight(committed, 1, fn, k);
    expect(w('ocr', 'latin-blank/print')).toBe(0.0025);
    expect(w('ocr', 'german-blank/print')).toBe(0.002);
    expect(w('ocr', 'french-blank/print')).toBe(0.005);
    expect(w('translation', 'latin-cli-agy4')).toBe(0.0016);
    expect(w('translation', 'german-cli-agy4')).toBe(0.005);
    expect(w('translation', 'french-cli-agy4')).toBe(0.025);
    expect(w('translation', 'italian-cli-agy4')).toBe(0.05);
    expect(committed.judge.weekly_cap).toBe(150);
    expect(committed.weight.max).toBe(0.05);
    // the plan's reads a week: new books a day x 7 x weight x pages a drawn book (#1784's measures; 1.7 for OCR)
    const plan = 896 * 7 * 1.7 * 0.0025 + 507 * 7 * 1.7 * 0.002 + 1963 * 0.005 + 250 * 7 * 1.4 * 0.005 + 492 * 7 * 1.8 * 0.0016 + 560 * 0.025 + 280 * 0.05;
    expect(plan).toBeLessThanOrEqual(101);   // #1790: about 100 a week
  });
});

describe('q from the pair the pairs measure (#1792)', () => {
  it('q_from without a cell reads the lane cell: the OCR cell, or the translation row\'s table cell', () => {
    const t = { rows: [
      { id: 'latin-tr-first/print', open_vs_live: { 'agy-h4-low@1': 0.0163 }, open_paired: { 'agy-h4-low@1|agy-h4-low@4': 0.7 } },
      { id: 'german-blank/print', open_paired: { 'agy-h4-low-read|agy-h4-low@4-written': 0.4 } },
    ] };
    expect(cellOpen(committed, 'translation', 'latin-cli-agy4', t)).toBe(0.7);   // not open_vs_live (flash-lite)
    expect(cellOpen(committed, 'ocr', 'german-blank/print', t)).toBe(0.4);
    expect(cellOpen(committed, 'translation', 'german-cli-agy4', t)).toBe(1);   // no row: open
    expect(cellOpen(committed, 'ocr', 'latin-blank/print', loadPairsTableOrEmpty())).toBe(1);   // no table has the pair yet
  });
});
function loadPairsTableOrEmpty() { return { rows: [] }; }

describe('the validator (#1792)', () => {
  it('lets a challenger with no cell left stand only when its cells are withdrawn', () => {
    const put = (id: string, f: (c: Record<string, unknown>) => Record<string, unknown>) => ({ ...committed, challengers: committed.challengers.map((c: Record<string, unknown>) => (c.id === id ? f(c) : c)) });
    expect(() => validatePairsConfig(put('haiku-read', (c) => ({ ...c, withdrawn_from: {} })))).toThrow(/names its router cells/);
    expect(() => validatePairsConfig(put('sonnet-translate', (c) => ({ ...c, withdrawn_from: undefined })))).toThrow(/names its routing rows/);
  });
  it('refuses the agy OCR reader off agy, and a q_from with no pair', () => {
    const put = (f: (c: Record<string, unknown>) => Record<string, unknown>) => ({ ...committed, challengers: committed.challengers.map((c: Record<string, unknown>) => (c.id === 'agy-h4-low-read' ? f(c) : c)) });
    expect(() => validatePairsConfig(put((c) => ({ ...c, cli: undefined })))).toThrow(/cli-ocr reader is agy/);
    expect(() => validatePairsConfig(put((c) => ({ ...c, q_from: { cell: 'x' } })))).toThrow(/q_from.pair/);
  });
});

describe('the agy OCR challenger read (#1792)', () => {
  const on = { ...committed, weight: { ...committed.weight, max: 1, max_by_function: {}, by_cell: {} } };
  it('runs cli-ocr.mjs read on Hydrogen low, one page a call, stopping on a spent pool', () => {
    const a = planPairs(on, 'ocr', { id: 'b1' }, { cell: 'latin-blank/print', live: 'agy-h4-low@4-written', open: 1 }, pagesOf(1, 300));
    expect(a.challenger).toMatchObject({ id: 'agy-h4-low-read', reader: 'cli-ocr', cli: 'agy', per_call: 1, admitted_by: { issue: 218 } });
    const argv = challengerReaderArgs(a, { root: '/r', idsFile: '/d/ids.json', dir: '/d', job: 'j' });
    expect(argv.slice(0, 2)).toEqual(['/r/scripts/batch/cli-ocr.mjs', 'read']);
    expect(argv).toEqual(expect.arrayContaining(['--page-ids-file=/d/ids.json', '--out=/d', '--model=gemini-4-hydrogen-low', '--per-call=1', '--stop-on-quota']));
    expect(argv.some((x: string) => x.startsWith('--cli'))).toBe(false);
  });
  it('every challenger reader calls fresh: a same-model challenger is never handed the live arm\'s kept read', () => {
    for (const [fn, cell] of [['ocr', 'latin-blank/print'], ['translation', 'latin-cli-agy4'], ['translation', 'pali-cli-opus']]) {
      const a = planPairs(on, fn, { id: 'b1' }, { cell, live: 'x', open: 1 }, pagesOf(1, 300));
      expect(challengerReaderArgs(a, { root: '/r', idsFile: '/d/ids.json', dir: '/d', job: 'j' })).toContain('--fresh');
    }
  });
  it('a book assigned to a withdrawn challenger reads no challenger on a later chunk, and stamps nothing', async () => {
    const stored = { experiment: committed.experiment, seed: 1, cell: 'french-blank/print', live: 'agy-h4-low@4-written', drawn: true, pages: ['p50'], challenger: { id: 'haiku-read', route: 'haiku-read', reader: 'claude-ocr', model: 'haiku', per_call: 1, admitted_by: { issue: 1380 } } };
    let spawned = 0;
    const r = await pairChunk({
      db: { collection: () => ({}) }, cfg: committed, fn: 'ocr', book: { id: 'bw', production_pairs: { ocr: stored } }, ctx: { cell: 'french-blank/print', live: 'agy-h4-low@4-written', open: 1 },
      chunkIds: ['p50'], root: '/repo', dir: '/tmp', job: 't', apply: true, env: { A: '1' }, spawn: async () => { spawned++; return 0; }, log: () => {}, pagesOf: async () => pagesOf(40, 60),
    });
    expect(spawned).toBe(0);
    expect(r.paired).toEqual([]);
    expect(r.env).toEqual({ A: '1' });
    expect(r.note).toMatch(/withdrawn/);
  });
});

describe('the export in the router table\'s terms (#1792; #1784 step 5)', () => {
  const row = (page: string, arm: string, accept: boolean, cell: string, task: string, live: string, ch: string) => ({
    test: { id: `pp:pp-1381-v1:${task}`, evidence: PAIRS_EVIDENCE, arm, judged_at: new Date('2026-12-05') }, page_id: page, book_id: `b-${page}`, cell, task,
    route: arm === 'live' ? live : ch, words: 400, verdict: { accept, defects: [] },
  });
  it('maps the translation row to its table cell and both arms to table route ids', () => {
    expect(tableTerms(committed, 'translation', 'latin-cli-agy4', 'latin-cli-agy4:gemini-4-hydrogen-low+agy-cli', 'agy-h4-low-translate@1'))
      .toEqual({ cell: 'latin-tr-first/print', live: 'agy-h4-low@4', challenger: 'agy-h4-low@1' });
    expect(tableTerms(committed, 'ocr', 'latin-blank/print', 'agy-h4-low@4-written', 'agy-h4-low-read'))
      .toEqual({ cell: 'latin-blank/print', live: 'agy-h4-low@4-written', challenger: 'agy-h4-low-read' });
    const rows = [
      row('p1', 'live', true, 'latin-cli-agy4', 'translation', 'latin-cli-agy4:gemini-4-hydrogen-low+agy-cli', 'agy-h4-low-translate@1'),
      row('p1', 'challenger', false, 'latin-cli-agy4', 'translation', 'latin-cli-agy4:gemini-4-hydrogen-low+agy-cli', 'agy-h4-low-translate@1'),
      row('p2', 'live', true, 'everything-cli-agy', 'translation', 'everything-cli-agy:gemini-4-hydrogen-low+agy-cli', 'sonnet-translate@1'),
      row('p2', 'challenger', true, 'everything-cli-agy', 'translation', 'everything-cli-agy:gemini-4-hydrogen-low+agy-cli', 'sonnet-translate@1'),
    ];
    const e = pairedEvidence(rows, { cfg: committed });
    expect(e.terms).toBe('table');
    const c = e.cells['latin-tr-first/print'];
    expect(c.lane_cells).toEqual(['latin-cli-agy4']);
    expect(c.paired['agy-h4-low@4|agy-h4-low@1']).toMatchObject({ n: 1, a_only: 1, routes: ['agy-h4-low@4', 'agy-h4-low@1'], lane_routes: [['latin-cli-agy4:gemini-4-hydrogen-low+agy-cli', 'agy-h4-low-translate@1']] });
    expect(c.paired['agy-h4-low@4|agy-h4-low@1'].b.route).toBe('agy-h4-low@1');
    // no table cell for the everything row: kept in the lane's terms and listed, never passed off as table evidence
    expect(e.unmapped).toEqual({ 'everything-cli-agy everything-cli-agy:gemini-4-hydrogen-low+agy-cli|sonnet-translate@1': 1 });
    expect(e.cells['everything-cli-agy'].paired['everything-cli-agy:gemini-4-hydrogen-low+agy-cli|sonnet-translate@1'].n).toBe(1);
    expect(e.decide).toBe(false);
  });
  it('without the config it writes the lane\'s terms, as before', () => {
    const e = pairedEvidence([row('p1', 'live', true, 'latin-blank/print', 'ocr', 'agy-h4-low@4-written', 'haiku-read'), row('p1', 'challenger', true, 'latin-blank/print', 'ocr', 'agy-h4-low@4-written', 'haiku-read')]);
    expect(e.terms).toBeUndefined();
    expect(e.cells['latin-blank/print'].paired['agy-h4-low@4-written|haiku-read'].n).toBe(1);
  });
});
