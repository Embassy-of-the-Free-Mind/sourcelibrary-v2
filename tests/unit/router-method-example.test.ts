/**
 * /admin/router/method (#1384) prints numbers from example.ts. This test re-reads the committed files they come
 * from and fails when a value drifts, and checks that the page's own arithmetic reproduces the table's picks.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import {
  CELL, CELL_MAP, LEFT_OUT, ROUTES, RULE, RULES_PATH, TABLE_PATH, breakEvenUsd, pickAt, priceUsd, weightedPerPage, type CellKind,
} from '@/app/admin/router/method/example';
import { BORROWED, SOURCES } from '@/app/admin/router/method/sources';

const table = JSON.parse(readFileSync(TABLE_PATH, 'utf8'));
const rules = JSON.parse(readFileSync(RULES_PATH, 'utf8'));
const row = table.rows.find((r: { id: string }) => r.id === CELL.id);
const route = (id: string) => row.routes.find((r: { id: string }) => r.id === id);

describe('router method page numbers (#1384)', () => {
  it('the rule weights match rules.json', () => {
    const d = rules.decision_rule;
    expect(d.misleads_usd).toBe(RULE.misleadsUsd);
    expect(d.misleads_usd_sensitivity).toEqual([...RULE.misleadsUsdRange]);
    expect(d.wrong_text_weight).toBe(RULE.wrongTextWeight);
    expect(d.wrong_text_delta_per_1k).toBe(RULE.wrongTextDeltaPer1k);
    expect(d.accept_floor.within * 100).toBe(RULE.acceptFloorPoints);
    expect(d.min_books).toBe(RULE.minBooks);
    expect(rules.hard_floor.rate).toBe(RULE.hardFloor.rate);
    expect(rules.hard_floor.p).toBe(RULE.hardFloor.p);
    expect(rules.hard_floor.classes).toEqual(RULE.hardFloor.classes);
    expect(rules.fees.default_plan_month_usd).toBe(RULE.planMonthUsd);
    expect(rules.typed_edition.margin).toBe(RULE.typedEdition.margin);
    expect(rules.typed_edition.min_pages).toBe(RULE.typedEdition.minPages);
  });

  it('the cell matches the committed build', () => {
    expect(row.pages_waiting).toBe(CELL.pagesWaiting);
    expect(row.defects_rule.words_per_page).toBe(CELL.wordsPerPage);
    expect(row.defects_rule.picks).toEqual(CELL.picks);
    expect(row.decision).toBe(CELL.decision);
    expect(row.route).toBe(CELL.liveRoute);
    expect(row.defects_rule.bar.startsWith(CELL.bar)).toBe(true);
  });

  it.each(ROUTES.map((r) => [r.id, r] as const))('route %s matches the build', (_id, r) => {
    const t = route(r.id);
    expect(t.share).toBe(r.share);
    expect(t.units).toBe(r.calls);
    // The price is build.py usd_per_page: the stage's calls a page x its share of a monthly plan x the plan fee.
    // (route.share is a share of free weekly capacity; pricing with it overstated the price about six times.)
    if (r.calls > 0) {
      const stage = rules.stages[t.stage];
      expect(stage.draw).toBe(r.calls);
      expect(stage.agy_share).toBe(RULE.agySharePerCall);
      expect(priceUsd(r)).toBeCloseTo(stage.draw * stage.agy_share * rules.fees.default_plan_month_usd, 10);
      expect(priceUsd(r)).toBeLessThan(0.002);
    } else {
      expect(priceUsd(r)).toBe(0);
    }
    const d = t.defects;
    expect([d.books, d.pages]).toEqual([r.books, r.pages]);
    expect([d.cosmetic_per_1k, d.misleads_per_1k, d.wrong_text_per_1k]).toEqual([r.cosmeticPer1k, r.misleadsPer1k, r.wrongTextPer1k]);
    expect([d.misleads_per_1k_posterior[1], d.wrong_text_per_1k_posterior[1]]).toEqual([r.misleadsPost, r.wrongTextPost]);
    expect(row.defects_rule.defects_per_page[r.id]).toBe(r.weightedPerPage);
    const g = row.defects_rule.gates[r.id];
    expect(g.wrong_text && g.accept).toBe(r.passesGates);
    // the page's own arithmetic gives the table's weighted errors a page
    expect(weightedPerPage(r)).toBeCloseTo(r.weightedPerPage!, 3);
  });

  it('the severity ladder cosmetic figure is the build posterior', () => {
    expect(route('pero>agy-flash-low').defects.cosmetic_per_1k_posterior[1]).toBe(4.6988);
  });

  it('the page arithmetic reproduces the picks at every weight, and the break-even sits between them', () => {
    for (const [w, id] of Object.entries(CELL.picks)) expect(pickAt(Number(w))).toBe(id);
    const be = breakEvenUsd(ROUTES[1], ROUTES[2])!;
    expect(be).toBeGreaterThan(0.001);
    expect(be).toBeLessThan(0.01);
    // build.py's own break-even for this pair, read from a probe of decide_defects on this table (2026-11-30): $0.0014
    expect(be).toBeCloseTo(0.0014, 4);
  });

  it('the routes left out match the build', () => {
    const o = route(LEFT_OUT.opus.id).defects;
    expect([o.books, o.pages, o.misleads_per_1k, o.wrong_text_per_1k]).toEqual([LEFT_OUT.opus.books, LEFT_OUT.opus.pages, 0, 0]);
    const g = route(LEFT_OUT.gpuAgy.id).defects;
    expect([g.books, g.pages, g.misleads_per_1k, g.wrong_text_per_1k]).toEqual([LEFT_OUT.gpuAgy.books, LEFT_OUT.gpuAgy.pages, LEFT_OUT.gpuAgy.misleadsPer1k, LEFT_OUT.gpuAgy.wrongTextPer1k]);
    expect(g.books).toBeLessThan(RULE.minBooks);
    const r4 = route(LEFT_OUT.read4.id);
    expect([r4.units, r4.k, r4.n]).toEqual([LEFT_OUT.read4.calls, LEFT_OUT.read4.k, LEFT_OUT.read4.n]);
  });

  it('the map of cells counts every row of the build', () => {
    const classify = (d: string): CellKind => {
      if (d.startsWith('HOLD') || d === 'held' || d.includes('UNTESTED')) return 'hold';
      if (d.includes('default:')) return 'default';
      if (d.includes('Derek') || d.startsWith('planned')) return 'person';
      if (d.includes('CER')) return 'edition';
      return 'rule';
    };
    const got: Record<string, { cells: number; pages: number }> = {};
    for (const r of table.rows) {
      const k = classify(r.decision);
      got[k] ??= { cells: 0, pages: 0 };
      got[k].cells += 1;
      got[k].pages += r.pages_waiting;
    }
    for (const k of Object.keys(CELL_MAP) as CellKind[]) expect(got[k]).toEqual({ cells: CELL_MAP[k].cells, pages: CELL_MAP[k].pages });
  });

  it('every source a row cites exists and links out', () => {
    for (const r of BORROWED) for (const k of r.refs) expect(SOURCES[k]?.href).toMatch(/^https:\/\//);
  });
});
