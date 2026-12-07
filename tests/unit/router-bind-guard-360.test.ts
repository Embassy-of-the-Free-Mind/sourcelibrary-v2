/**
 * v3 #360: the nightly bind's guard (Derek 2026-12-02, #1596 item 3). The nightly applies a move by itself unless it moves
 * more than 3 cells or more than 200,000 waiting pages at once; a larger move is held for a session. A cell with a live
 * waiver is left to its waiver (the Hydrogen cells belong to #1515), and counts toward neither limit.
 */
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { planBind, bindGuard, bindSignature, bindDiffMarkdown, cellWaiver, BIND_GUARD } from '../../scripts/lib/router-binding.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { bindRecord } from '../../scripts/eval/lane-judge-sampler.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const TODAY = '2026-12-03';
const route = (id: string, k: number, n: number) => ({ id, k, n });
const row = (id: string, bound: string | null, pages = 1000, extra = {}) => ({
  id, decision: 'switch (default: agy, untested here)', route: bound, bound_route: bound, pages_waiting: pages,
  routes: bound ? [route(bound, 18, 20), route('x', 10, 20)] : [], v3: null, ...extra,
});
const CELLS = ['a/print', 'b/print', 'c/print', 'd/print', 'e/print'];
const live = (waivers: any[] = []) => ({
  name: 'old', waivers,
  rows: new Map(CELLS.map((c) => [c, { ...row(c, 'x'), routes: [route('x', 10, 20)] }])),
  pointer: { table: 'old', set: '2026-11-01', why: 'w', cells: {}, waivers },
});
const next = (moves: Record<string, number>) => ({ rows: CELLS.map((c) => (c in moves ? row(c, 'y', moves[c]) : row(c, 'x'))) });
const run = (moves: Record<string, number>, waivers: any[] = []) => {
  const plan = planBind(live(waivers), next(moves), { name: 'n', today: TODAY });
  return { plan, guard: bindGuard(plan) };
};

describe('the bind guard (#360)', () => {
  it('the limits are Derek\'s: 3 cells, 200,000 pages', () => {
    expect(BIND_GUARD).toEqual({ maxCells: 3, maxPages: 200_000 });
  });

  it('a 2-cell change applies', () => {
    const { plan, guard } = run({ 'a/print': 40_000, 'b/print': 60_000 });
    expect(plan.moved.map((m: any) => m.cell)).toEqual(['a/print', 'b/print']);
    expect(guard).toMatchObject({ verdict: 'apply', cells: 2, pages: 100_000, over: [] });
  });

  it('a 4-cell change holds, though its pages are few', () => {
    const { guard } = run({ 'a/print': 10, 'b/print': 10, 'c/print': 10, 'd/print': 10 });
    expect(guard.verdict).toBe('hold');
    expect(guard.over).toHaveLength(1);
    expect(guard.over[0]).toMatch(/4 cells/);
  });

  it('a 1-cell change of 250,000 waiting pages holds', () => {
    const { guard } = run({ 'a/print': 250_000 });
    expect(guard).toMatchObject({ verdict: 'hold', cells: 1, pages: 250_000 });
    expect(guard.over[0]).toMatch(/250,000 waiting pages/);
  });

  it('the limits are inclusive: 3 cells and exactly 200,000 pages apply', () => {
    expect(run({ 'a/print': 100_000, 'b/print': 50_000, 'c/print': 50_000 }).guard.verdict).toBe('apply');
    expect(run({ 'a/print': 200_001 }).guard.verdict).toBe('hold');
  });

  it('nothing moves: verdict none, so no PR and no page', () => {
    expect(run({}).guard).toMatchObject({ verdict: 'none', cells: 0, pages: 0 });
  });

  it('a cell with a live waiver is left to it, pinned where it runs, and not counted', () => {
    const w = { cell: 'a/print', lane: 'first-read', set: '2026-12-01', until: '2026-12-15', reason: 'Hydrogen (#1515)' };
    const { plan, guard } = run({ 'a/print': 500_000, 'b/print': 10 }, [w]);
    expect(plan.moved.map((m: any) => m.cell)).toEqual(['b/print']);
    expect(plan.blocked).toEqual([expect.objectContaining({ cell: 'a/print', waived: '2026-12-15' })]);
    expect(plan.pointer.cells['a/print']).toMatchObject({ table: 'old' });
    expect(guard).toMatchObject({ verdict: 'apply', cells: 1, pages: 10 });
  });

  it('NEGATIVE CONTROL: an expired, undated or over-long waiver leaves nothing alone', () => {
    const base = { cell: 'a/print', reason: 'r' };
    for (const w of [{ ...base, set: '2026-11-11', until: '2026-11-25' }, { ...base, until: '2026-12-15' }, { ...base, set: '2026-11-01', until: '2026-12-15' }]) {
      expect(cellWaiver([w], 'a/print', TODAY)).toBeNull();
      expect(run({ 'a/print': 500_000 }, [w]).guard.verdict).toBe('hold');
    }
  });

  it('the diff says what each cell runs now and would run, with k/n and pages, biggest first', () => {
    const { plan, guard } = run({ 'a/print': 10, 'b/print': 250_000 });
    const md = bindDiffMarkdown(plan, guard, { name: 'n', sha: 'abc' });
    expect(md).toContain('**Held.**');
    expect(md.indexOf('b/print')).toBeLessThan(md.indexOf('a/print'));
    expect(md).toContain('| b/print | `x` (10/20) | `y` (18/20) |');
    expect(md).toContain('250,000');
  });

  it('the same moves give the same signature (one page), other moves another', () => {
    const s1 = bindSignature(run({ 'a/print': 1, 'b/print': 2 }).plan);
    expect(bindSignature(run({ 'b/print': 5, 'a/print': 9 }).plan)).toBe(s1);
    expect(bindSignature(run({ 'a/print': 1 }).plan)).not.toBe(s1);
  });

  it('the record carries what moved, k/n and pages, for /admin/router', () => {
    const { plan, guard } = run({ 'a/print': 40_000 });
    const rec = bindRecord({ name: 'n', stamp: TODAY, sha: 'abc', plan, guard, outcome: 'applied', pr: 9, now: new Date(0) });
    expect(rec).toMatchObject({ _id: `router-bind:${TODAY}`, type: 'router-bind', outcome: 'applied', pr: 9, cells: 1, pages: 40_000 });
    expect(rec.moved[0]).toMatchObject({ cell: 'a/print', from: 'x', to: 'y', kn_from: '10/20', kn_to: '18/20', pages_waiting: 40_000 });
  });
});
