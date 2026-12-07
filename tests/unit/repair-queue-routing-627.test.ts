// PRIOR ART: none for repair-queue.mjs — `git grep repair-queue tests/` found no test; tests/paired-fifths.test.ts
// covers the recorder that feeds it, not the queue.
//
// The router rows here are a fixture, not the live table: a test that reads the live router table passes or fails by
// calendar (tests-that-are-not-guards.md). Each decision string is copied from
// scripts/eval/estimator/router-table/2026-11-01-validated-7263.json as it stood on 2026-11-20.
import { describe, expect, it } from 'vitest';
import {
  cellFor, routeRow, floorFailRoute, agyFloorBlock, deferReason, flaggedPages, failsFloor, AGY_FIRST_READ,
} from '../../scripts/eval/error-zoo/repair-queue.mjs';

const row = (id: string, decision: string, extra: Record<string, unknown> = {}) => [id, { id, decision, routes: [], ...extra }] as const;
const table = {
  name: 'fixture',
  rows: new Map<string, Record<string, unknown>>([
    row('latin-flash3/print', 'HOLD (k/n: the live route 3flash>opus has no defect verdicts)'),
    row('latin-flash3/manuscript', 'UNTESTED (manuscript)'),
    row('latin-flash3/unknown', 'HOLD (k/n: the live route 3flash>opus has no defect verdicts)'),
    row('latin-lite/unknown', 'HOLD (k/n: the live route lite>opus has no defect verdicts (9 books))'),
    row('latin-lite/manuscript', 'HOLD (manuscript: < 10 pages a route)'),
    row('greek-flash3/print', 'held'),
    row('greek-flash3/manuscript', 'planned'),
    row('english-blank-pre1800/unknown', 'HOLD (k/n: the HOLD stands; the defect rule would keep scans-only)'),
    row('latin-lite/print', 'switch (Derek 2026-11-03: V4, PR #8000)', { bound_route: 'agy-flash-low@4-read' }),
  ]),
};
// A Vatican codex dated 1424 (the shape of 69a5e476…, Michael Scot, Pal.lat.1066) and a 1580 print.
const codex = { id: 'b-ms', language: 'Latin', published: '1424', title: 'Liber Introductorius (Pal.lat.1066)', image_source: { provider: 'vatican' }, pipeline_auto: { status: 'complete' } };
const print = { id: 'b-pr', language: 'Latin', published: '1580', title: 'De occulta philosophia', image_source: { provider: 'internet_archive' }, pipeline_auto: { status: 'complete' } };
const page = (over: Record<string, unknown> = {}) => ({ id: 'pg', book_id: 'b', script_type: null, ocr: { model: 'gemini-3-flash-preview' }, ...over });
const flagged = (floor_fail: boolean, families = ['claude']) => ({ page_id: 'pg', families: new Set(families), floor_fail });

describe('repair queue: an unknown script takes the book form (v3#627 3a)', () => {
  it('a page with no script_type in a codex is a manuscript cell, not /unknown', () => {
    expect(cellFor('Latin', 'gemini-3-flash-preview', null, codex, table)).toMatchObject({ cell: 'latin-flash3/manuscript', form_from: 'book' });
    expect(cellFor('Latin', 'gemini-3-flash-preview', null, print, table)).toMatchObject({ cell: 'latin-flash3/print', form_from: 'book' });
  });
  it("the page's own script_type still wins", () => {
    expect(cellFor('Latin', 'gemini-3-flash-preview', 'printed', codex, table)).toMatchObject({ cell: 'latin-flash3/print', form_from: 'page' });
  });
  it('the /unknown row is the fallback when the form has no row', () => {
    const noPrint = { name: 'fixture', rows: new Map([...table.rows].filter(([id]) => id !== 'latin-lite/print')) };
    expect(cellFor('Latin', 'gemini-3.1-flash-lite', null, print, noPrint)).toMatchObject({ cell: 'latin-lite/unknown', form_from: 'unknown' });
  });
});

describe('repair queue: a floor-failing page in an unmeasured cell goes to agy (v3#627 3b)', () => {
  it('wrong leaf in an UNTESTED cell: agy first read, waiting on the second family', () => {
    const r = routeRow({ p: flagged(true), d: page(), b: codex, table });
    expect(r).toMatchObject({ cell: 'latin-flash3/manuscript', route: AGY_FIRST_READ, route_basis: 'untested-gets-agy', status: 'needs-second-read' });
  });
  it('confirmed by both families it is queued', () => {
    expect(routeRow({ p: flagged(true, ['claude', 'gemini']), d: page(), b: print, table }).status).toBe('queued');
  });
  it('a HOLD for want of verdicts, with or without a book count, is unmeasured', () => {
    for (const cell of ['latin-flash3/print', 'latin-lite/unknown', 'latin-lite/manuscript']) expect(floorFailRoute(cell, table.rows.get(cell))?.route).toBe(AGY_FIRST_READ);
  });
  it('a finding that does not fail the floor keeps no route', () => {
    expect(routeRow({ p: flagged(false), d: page(), b: codex, table })).toMatchObject({ route: null, status: 'no-route' });
  });
  it('held, planned and other HOLDs stay without a route', () => {
    for (const cell of ['greek-flash3/print', 'greek-flash3/manuscript', 'english-blank-pre1800/unknown']) expect(floorFailRoute(cell, table.rows.get(cell))).toBeNull();
  });
  it('a cell whose agy route failed the floor keeps HOLD (#360)', () => {
    const blocked = { id: 'latin-flash3/print', decision: 'HOLD (k/n: the live route 3flash>opus has no defect verdicts)', hard_floor_blocked: ['3flash>agy-flash-low'], routes: [] };
    expect(agyFloorBlock(blocked)).toMatch(/hard floor/);
    expect(floorFailRoute('latin-flash3/print', blocked)).toBeNull();
    const perRoute = { ...blocked, hard_floor_blocked: undefined, routes: [{ id: 'agy-flash-low-read', hard_floor_block: true }] };
    expect(floorFailRoute('latin-flash3/print', perRoute)).toBeNull();
  });
  it('keep_live cells and Syriac never default to agy', () => {
    expect(floorFailRoute('latin-flash3/print', table.rows.get('latin-flash3/print'), { keepLive: { 'latin-flash3/print': 'Derek' } })).toBeNull();
    expect(floorFailRoute('syriac-other/manuscript', undefined)).toBeNull();
  });
  it('a cell with no row gets agy only for a language the router names', () => {
    expect(floorFailRoute('hebrew-other/print', undefined)?.route).toBe(AGY_FIRST_READ);
    expect(floorFailRoute('egyptian hieroglyphs-other/manuscript', undefined)).toBeNull();
  });
  it('a decided cell keeps its bound route', () => {
    expect(routeRow({ p: flagged(true, ['claude', 'gemini']), d: page({ script_type: 'printed', ocr: { model: 'gemini-3.1-flash-lite' } }), b: print, table }))
      .toMatchObject({ cell: 'latin-lite/print', route: 'agy-flash-low@4-read', route_basis: 'bound' });
  });
});

describe('repair queue: floor kinds from label rows', () => {
  // Shapes copied from the 2026-11-16 labels.jsonl (labels.mjs output).
  const line = (errors: unknown[]) => JSON.stringify({ source: 'book_checks', method: 'paired-fifths-check', reader: 'model:claude-opus-5-5', book_id: 'b', page_id: 'p', page_number: 3, exposure: 'served', stale: false, errors });
  it('wrong_leaf and confabulation fail the floor; misread does not', () => {
    expect(flaggedPages([line([{ stage: 'ocr', kind: 'wrong_leaf', severity: 'serious' }])]).get('p')?.floor_fail).toBe(true);
    expect(flaggedPages([line([{ stage: 'ocr', class: 'O1', severity: 'serious' }])]).get('p')?.floor_fail).toBe(true);
    expect(flaggedPages([line([{ stage: 'ocr', class: 'O6', kind: 'misread', severity: 'serious' }])]).get('p')?.floor_fail).toBe(false);
    expect(failsFloor([{ stage: 'other', kind: 'wrong_leaf' }])).toBe(true);
  });
});

describe('repair queue: a book held FOR repair is not deferred (v3#627 1)', () => {
  const held = (reason: string) => ({ pipeline_auto: { status: 'held', hold: { reason } } });
  it('wrong-leaf-auto and the #627 backlog hold are repairable', () => {
    expect(deferReason(held('wrong-leaf-auto'))).toBeNull();
    expect(deferReason(held('wrong-leaf-contain-627'))).toBeNull();
  });
  it('any other hold still defers', () => {
    expect(deferReason(held('by-eye-invented-pages'))).toBe('book is held');
  });
});

// #1827: a page the agy bulk model wrote (a Hydrogen re-read or first read) and a check flagged later must still reach a
// bound route, as a 3.8 Flash low page did by its name; before, Hydrogen pages were latin-other/print, no-route.
describe('agy bulk model pages file under the flash3 cell (#1827)', () => {
  const flagged = () => ({ page_id: 'pg', floor_fail: false, families: new Set(['claude', 'gemini']) });
  const pinned = { name: 'fixture', rows: new Map([row('latin-flash3/print', 'switch (Derek 2026-12-03: #1827, Hydrogen re-read)', { bound_route: 'agy-h4-low@4-read' })]) };
  it('a Hydrogen page in a Latin print book is queued in latin-flash3/print', () => {
    for (const model of ['gemini-4-hydrogen-low', 'gemini-3.8-flash-low', 'gemini-3-flash-preview']) {
      const r = routeRow({ p: flagged(), d: page({ script_type: 'printed', ocr: { model } }), b: print, table: pinned });
      expect([model, r.cell, r.route, r.status]).toEqual([model, 'latin-flash3/print', 'agy-h4-low@4-read', 'queued']);
    }
  });
});
