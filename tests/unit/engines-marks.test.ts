/**
 * #2182 step 2 (PR 3): the views that name a route mark it when infrastructure/engines.json says its engine cannot run —
 * route-stages.mjs's table, the router board (/admin/router) and its stale list. They MARK, never hide or reroute: the
 * route, its stages and its decision stay exactly what they are with every engine available.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeStageTable, renderText } from '../../scripts/lib/route-stages.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { routerBoard, cronLanes, driftReport, engineOff } from '../../scripts/maintenance/router-board-push.mjs';
import { staleRoutes } from '../../scripts/lib/stale-routes.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ENGINES = JSON.parse(fs.readFileSync(path.join(ROOT, 'infrastructure/engines.json'), 'utf8'));
const withAgy = (status: 'available' | 'unavailable') => ({
  ...ENGINES,
  engines: ENGINES.engines.map((e: { id: string }) => (e.id === 'agy' ? { ...e, status, review_by: '2026-12-18' } : e)),
});
const OFF = withAgy('unavailable');
const ON = withAgy('available');

type Route = { id: string; engine_status: { available: boolean; unavailable: string[] }; stages: unknown };

describe('route-stages marks a route whose engine is off (#2182)', () => {
  const off = routeStageTable({ engines: OFF });
  const on = routeStageTable({ engines: ON });
  const by = (t: { routes: Route[] }) => Object.fromEntries(t.routes.map((r) => [r.id, r]));

  it('an agy translation row and an agy OCR cell are marked off; an Opus row and a Flash-Lite cell are not', () => {
    const b = by(off);
    expect(b['latin-cli-agy4'].engine_status).toEqual({ available: false, unavailable: ['agy'] });
    expect(b['latin-lite/print'].engine_status.unavailable).toContain('agy');
    expect(b['pali-cli-opus'].engine_status.available).toBe(true);
    expect(b['default'].engine_status.available).toBe(true);
    expect(renderText(off)).toMatch(/latin-cli-agy4 .*\(engine off: agy\)/);
  });

  it('negative control: with agy available no agy route is marked', () => {
    const b = by(on);
    expect(b['latin-cli-agy4'].engine_status.available).toBe(true);
    expect(b['latin-lite/print'].engine_status.unavailable).not.toContain('agy');
  });

  it('marking changes nothing else: same routes, same stages', () => {
    const strip = (t: { routes: Route[] }) => t.routes.map(({ engine_status: _e, ...r }) => r);
    expect(strip(off)).toEqual(strip(on));
  });
});

describe('router board and stale list mark a route whose engine is off (#2182)', () => {
  const row = (id: string, route: string, pages = 0) => ({ id, decision: 'switch', route, pages_waiting: pages, title: id,
    routes: [{ id: route, k: 9, n: 10, mean: 0.85 }, { id: 'lite>opus', k: 8, n: 10, mean: 0.8 }] });
  const t = { name: 't', rows: new Map([row('latin-lite/print', 'agy-flash-low@4-read', 1000), row('greek-lite/print', 'lite>opus', 10)].map((r) => [r.id, r])), waivers: [], pointer: { set: '2026-11-01' } };
  const make = (engines: unknown) => {
    const drift = driftReport({ table: t, crontabs: {}, routingTables: {}, today: '2026-12-11' });
    return routerBoard({ table: t, drift, lanes: cronLanes({}), today: '2026-12-11', engines });
  };

  it('the decided route and each route row carry engine_off; the stale finding says so', () => {
    const b = make(OFF);
    const c = b.cells.find((x: { cell: string }) => x.cell === 'latin-lite/print');
    expect(c.engine_off).toEqual(['agy']);
    expect(c.routes.map((r: { id: string; engine_off: string[] }) => [r.id, r.engine_off])).toEqual([['agy-flash-low@4-read', ['agy']], ['lite>opus', []]]);
    expect(b.cells.find((x: { cell: string }) => x.cell === 'greek-lite/print').engine_off).toEqual([]);
    const f = b.stale.find((x: { cell: string }) => x.cell === 'latin-lite/print');
    expect(f.why).toContain('engine off: agy');
  });

  it('negative control: agy available, or no engines table, marks nothing and keeps every status', () => {
    for (const e of [ON, null]) {
      const b = make(e);
      expect(b.cells.every((c: { engine_off: string[] }) => c.engine_off.length === 0)).toBe(true);
      expect(b.stale.some((x: { why: string }) => x.why.includes('engine off'))).toBe(false);
    }
    const strip = (b: { cells: Record<string, unknown>[] }) => b.cells.map((c) => ({ cell: c.cell, status: c.status, route: c.route }));
    expect(strip(make(OFF))).toEqual(strip(make(ON)));
  });

  it('engineOff and staleRoutes are pure over their inputs', () => {
    expect(engineOff(OFF, 'pero>agy-flash-low')).toEqual(['agy']);
    expect(engineOff(OFF, 'lite')).toEqual([]);
    expect(engineOff(null, 'agy')).toEqual([]);
    const list = staleRoutes({ cells: [{ cell: 'x/print', status: 'unshipped', decision: 'switch', route: 'agy', pages_waiting: 5, engine_off: ['agy'], lanes: [], waivers: [], routes: [] }] }, { today: '2026-12-11' });
    expect(list[0].why).toMatch(/no cron lane runs it; engine off: agy/);
  });
});
