// PRIOR ART: scripts/lib/route-stages.mjs routeStageTable() — walks the same routing rows and router cells, for their QA
// stages, not their engines; scripts/lib/lanes.mjs LANES — the lane registry this counts; scripts/lib/engines.mjs — the
// pure reader this feeds (it may not import the tables: ocr-routing.mjs is bundled into Next routes). Nothing counted
// which routes and lanes name an engine (searched: git grep "named by", "engines named"; ls scripts/lib).
/**
 * engines-census (#2182 step 2): for each row of infrastructure/engines.json, how many translation routing rows,
 * translation router cells, OCR router cells, lanes (lanes.mjs) and admitted production-pairs challengers name it, and
 * every engine name none of the rows claims (tests/unit/engines.test.ts fails on those). Reads the checkout's files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANES } from './lanes.mjs';
import { loadEngines, engineForName, routeStatus, laneEngineNames, challengerEngineName } from './engines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

/** The sources, injectable for tests: the two routing tables, the lanes and the production-pairs config. */
export function censusSources() {
  return {
    tr: readJson('scripts/lib/translation-routing-table.json'),
    ocr: readJson('scripts/lib/ocr-routing-table.json'),
    lanes: LANES,
    pairs: readJson('scripts/lib/production-pairs.json'),
  };
}

/** An admitted challenger: one with at least one cell (OCR) or row (translation) left. */
export const admittedChallengers = (pairs) => (pairs?.challengers ?? []).filter((c) => ((c.function === 'ocr' ? c.cells : c.rows) ?? []).length);

/**
 * Every place an engine is named, each with the engine row(s) it resolves to:
 * [{ kind: 'translation_row'|'translation_default'|'translation_leftover'|'translation_cell'|'ocr_cell'|'lane'|'challenger',
 *    id, name, engines: [row ids], unknown: [names or steps no row claims] }]
 */
export function namedEngines(table, { tr, ocr, lanes, pairs } = censusSources()) {
  const out = [];
  const byName = (kind, id, name) => {
    const e = engineForName(table, name);
    out.push({ kind, id, name, engines: e ? [e.id] : [], unknown: e ? [] : [name] });
  };
  const byRoute = (kind, id, route) => {
    const st = routeStatus(table, route);
    out.push({ kind, id, name: route, engines: [...new Set(st.steps.map((s) => s.engine?.id).filter(Boolean))], unknown: st.unknown });
  };
  for (const r of tr.rows ?? []) {
    byName('translation_row', r.id, r.engine);
    if (r.leftover?.engine) byName('translation_leftover', r.id, r.leftover.engine);
  }
  if (tr.default?.engine) byName('translation_default', 'default', tr.default.engine);
  for (const c of tr.router_cells ?? []) byRoute('translation_cell', c.cell, c.route);
  for (const c of ocr.router_cells ?? []) byRoute('ocr_cell', c.cell, c.route);
  for (const l of lanes ?? []) for (const n of laneEngineNames(l)) byName('lane', l.name, n);
  for (const c of admittedChallengers(pairs)) byRoute('challenger', c.id, challengerEngineName(c));
  return out;
}

const KINDS = { translation_row: 'translation_rows', translation_cell: 'translation_cells', ocr_cell: 'ocr_cells', lane: 'lanes', challenger: 'challengers' };

/**
 * { by_engine: { <id>: { translation_rows, translation_cells, ocr_cells, lanes, challengers } }, totals, unknown }.
 * A lane naming one engine twice (routes.engines and its meter) counts once.
 */
export function engineCensus(table = loadEngines(), sources = censusSources()) {
  const named = namedEngines(table, sources);
  const by = Object.fromEntries(table.engines.map((e) => [e.id, Object.fromEntries(Object.values(KINDS).map((k) => [k, 0]))]));
  const counted = new Set();
  for (const n of named) {
    const k = KINDS[n.kind];
    if (!k) continue;
    for (const e of n.engines) {
      const key = `${k}|${n.id}|${e}`;
      if (counted.has(key)) continue;
      counted.add(key);
      by[e][k]++;
    }
  }
  return {
    by_engine: by,
    totals: { translation_rows: (sources.tr.rows ?? []).length, translation_cells: (sources.tr.router_cells ?? []).length, ocr_cells: (sources.ocr.router_cells ?? []).length, lanes: (sources.lanes ?? []).length, challengers: admittedChallengers(sources.pairs).length },
    unknown: named.filter((n) => n.unknown.length),
  };
}

// CLI: node scripts/lib/engines-census.mjs [--json]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { formatEngines } = await import('./engines.mjs');
  const table = loadEngines();
  const c = engineCensus(table);
  if (process.argv.includes('--json')) console.log(JSON.stringify(c, null, 1));
  else {
    console.log(formatEngines(table, c).join('\n'));
    for (const e of table.engines) console.log(`   ${e.status === 'unavailable' ? 'OFF' : 'on '} ${e.id.padEnd(22)} ${Object.entries(c.by_engine[e.id]).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
    for (const u of c.unknown) console.log(`   NO ROW: ${u.kind} ${u.id} names ${u.unknown.join(', ')}`);
  }
}
