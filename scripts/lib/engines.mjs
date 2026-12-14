// PRIOR ART: scripts/lib/agy-cli.mjs agyTosSuspended() and scripts/workers/agy-guard.sh — one BOX's flag for one
// login, read at call time; they stay the enforcement and this does not replace them. scripts/lib/agy-bulk-model.mjs —
// which MODEL the agy lanes run, not whether agy can run; its no-imports shape is copied here. scripts/lib/lane-stop.mjs
// — a STOP file per lane on one box, invisible to the repo. infrastructure/critical-activity.json and lanes.tsv — carry
// hand-typed "while agy is suspended" notes, now pointed here. scripts/lib/router-binding.mjs waivers and
// what-ran-gaps.mjs WAIVERS — the dated-reason-with-issue pattern the unavailable rows follow. Nothing in the repo said
// which engines can run today (searched: git grep "suspended", "unavailable", "engine status"; ls scripts/lib).
/**
 * engines (#2182 step 2): read infrastructure/engines.json, the one file that says which engines can run today.
 *
 * NO IMPORTS (like agy-bulk-model.mjs): ocr-routing.mjs and lanes.mjs are bundled into Next routes, and a page may one day
 * import this. Every function takes the parsed table; loadEngines() reads the file through process.getBuiltinModule.
 *
 *   engineForName(table, name)      the row an engine id or a page's model stamp belongs to ('claude-opus-5-5',
 *                                   'gemini-4-hydrogen-low+agy-cli', 'PaddleOCR-VL-1.6-0.9B'), or null
 *   engineForStep(table, step)      the row of one router route step ('agy-flash-low@4-written', 'lite', 'opus')
 *   routeSteps(route)               'lite>agy-flash-low+diff' -> ['lite', 'agy-flash-low']
 *   routeStatus(table, route)       { available, steps: [{ step, engine }], unavailable: [row], unknown: [step] }:
 *                                   a route is unavailable when ANY step's engine is
 *   nameStatus(table, name)         the same for one engine id
 *   laneEngineNames(lane)           the engine names a lanes.mjs descriptor gives: routes.engines and `meter:<quota.meter>`
 *   challengerEngineName(ch)        the engine a production-pairs challenger calls
 *   engineSkipLine(table, name, w)  null when the engine can run, else the one log line a lane prints before it exits 0
 *
 * THE RULE THIS FILE MUST NOT BREAK: unavailable never falls through. No router (translation-routing.mjs, ocr-routing.mjs,
 * router-binding.mjs) reads this file, so a book routed to an unavailable engine still routes there and waits; nothing
 * here picks a replacement. tests/unit/engines.test.ts pins the routers' answers against the table on origin/main.
 */

export const ENGINES_FILE = 'infrastructure/engines.json';
export const ENGINE_STATUSES = Object.freeze(['available', 'unavailable']);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE = /^(v2#)?\d+$/;

const compiled = new WeakMap();
function rx(table) {
  let c = compiled.get(table);
  if (!c) {
    c = (table?.engines ?? []).map((row) => ({
      row,
      ids: (row.engine_ids ?? []).map((s) => new RegExp(s, 'i')),
      steps: (row.route_steps ?? []).map((s) => new RegExp(s, 'i')),
      meters: new Set(row.meters ?? []),
    }));
    compiled.set(table, c);
  }
  return c;
}

/** Throws on a row the readers cannot use. An unavailable row needs an issue and a review_by date. Returns the table. */
export function validateEngines(table) {
  if (!Array.isArray(table?.engines) || !table.engines.length) throw new Error(`${ENGINES_FILE}: no engines`);
  const seen = new Set();
  for (const r of table.engines) {
    const at = `${ENGINES_FILE}: engine ${r?.id}`;
    if (!r?.id || typeof r.id !== 'string') throw new Error(`${ENGINES_FILE}: a row has no id`);
    if (seen.has(r.id)) throw new Error(`${at} appears twice`);
    seen.add(r.id);
    if (!ENGINE_STATUSES.includes(r.status)) throw new Error(`${at}: status ${r.status} is not one of ${ENGINE_STATUSES.join(', ')}`);
    if (!DAY.test(String(r.since ?? ''))) throw new Error(`${at}: since must be YYYY-MM-DD`);
    if (!String(r.why ?? '').trim()) throw new Error(`${at}: no why`);
    if (r.issue == null || !ISSUE.test(String(r.issue))) throw new Error(`${at}: issue must be a number (v3) or 'v2#N'`);
    if (r.status === 'unavailable' && !DAY.test(String(r.review_by ?? ''))) throw new Error(`${at} is unavailable with no review_by date (YYYY-MM-DD): say when it is looked at again`);
    for (const k of ['engine_ids', 'route_steps', 'meters']) {
      if (r[k] != null && (!Array.isArray(r[k]) || r[k].some((s) => typeof s !== 'string' || !s))) throw new Error(`${at}: ${k} must be a list of non-empty strings`);
    }
    for (const s of [...(r.engine_ids ?? []), ...(r.route_steps ?? [])]) {
      try { new RegExp(s); } catch (e) { throw new Error(`${at}: bad regex ${s}: ${e.message}`); }
    }
  }
  return table;
}

/** Read and validate the file. `file`: an absolute path, else ENGINES_FILE under `root` (default: the repo root). */
export function loadEngines(file = null, root = null) {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  const url = process.getBuiltinModule('node:url');
  const repo = root ?? path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
  // SL_ENGINES_FILE: a fixture file, honoured only under NODE_ENV=test (tests/unit/engines-skip.test.ts runs lanes with an
  // engine flipped); a box never sets NODE_ENV=test, so a stray variable there cannot bypass the committed file
  const fixture = process.env.NODE_ENV === 'test' ? process.env.SL_ENGINES_FILE : null;
  return validateEngines(JSON.parse(fs.readFileSync(file ?? fixture ?? path.join(repo, ENGINES_FILE), 'utf8')));
}

export const isUnavailable = (row) => row?.status === 'unavailable';

/** The row an engine id or page model stamp belongs to (first match in file order), or null. `meter:<m>` names a quota meter. */
export function engineForName(table, name) {
  const s = String(name ?? '').trim();
  if (!s) return null;
  if (s.startsWith('meter:')) {
    const m = s.slice(6);
    return rx(table).find((c) => c.meters.has(m))?.row ?? null;
  }
  return rx(table).find((c) => c.ids.some((re) => re.test(s)))?.row ?? null;
}

/** One route step without its shape marks: '@4', '+diff', '-written', '-read', ' (off menu)', ' †'. */
export const normStep = (step) => String(step ?? '').replace(/[\s†*]+$/, '').replace(/\s*\(.*\)\s*$/, '').trim()
  .replace(/\+[\w-]+$/, '').replace(/@\d+.*$/, '').replace(/-(written|read)$/, '').trim();

/** The steps of a route string, in order: 'lite>agy-flash-low+diff' -> ['lite', 'agy-flash-low']. */
export const routeSteps = (route) => String(route ?? '').split('>').map(normStep).filter(Boolean);

/** The row one route step runs on, or null. */
export function engineForStep(table, step) {
  const s = normStep(step);
  if (!s) return null;
  return rx(table).find((c) => c.steps.some((re) => re.test(s)))?.row ?? null;
}

/** A route string's engines; unavailable when any step's engine is. A step no row names is `unknown` (not unavailable). */
export function routeStatus(table, route) {
  const steps = routeSteps(route).map((step) => ({ step, engine: engineForStep(table, step) }));
  const unavailable = [...new Set(steps.map((s) => s.engine).filter(isUnavailable))];
  return { route, available: unavailable.length === 0, steps, unavailable, unknown: steps.filter((s) => !s.engine).map((s) => s.step) };
}

/** One engine id's status, in routeStatus's shape. */
export function nameStatus(table, name) {
  const engine = engineForName(table, name);
  return { name, available: !isUnavailable(engine), engine, unavailable: isUnavailable(engine) ? [engine] : [], unknown: engine ? [] : [name] };
}

/** The engine names a lanes.mjs descriptor gives: its routing engines, and its quota meter as `meter:<m>`. */
export function laneEngineNames(lane) {
  return [...(lane?.routes?.engines ?? []), ...(lane?.quota?.meter ? [`meter:${lane.quota.meter}`] : [])];
}

/**
 * The engine name a production-pairs challenger calls, as a route string engineSkipLine and routeStatus read: the agy CLI
 * when `cli: 'agy'` or its reader is cli-ocr (the agy reader), else its route ('haiku-read', 'sonnet-translate@1').
 */
export function challengerEngineName(ch) {
  if (ch?.cli === 'agy' || ch?.reader === 'cli-ocr') return 'agy';
  return String(ch?.route ?? ch?.id ?? '');
}

/** The unavailable rows, in file order. */
export const unavailableEngines = (table) => (table?.engines ?? []).filter(isUnavailable);

const issueRef = (i) => (String(i).startsWith('v2#') ? String(i) : `#${i}`);

/**
 * null when `name` (an engine id, a route string with '>' or `meter:<m>`) can run, else the one line a lane logs before it
 * ends with exit 0, naming the file. `who`: the lane or job name for the line.
 */
/**
 * The engine skip line a log ends on, or null: `{ engine, line }` when the newest non-empty line of `tail` is one
 * engineSkipLine wrote (any `who`, any tail after the file name). pipeline-now-push marks such a cron line `off`, and
 * judgeCronLine (lanes.mjs) does not call it idle: it ran, and ended where it should (#2182 step 2).
 */
export const ENGINE_OFF_RE = /engine (\S+) is unavailable since \S+ \(.*\) in infrastructure\/engines\.json/;
export function engineOffLine(tail) {
  const lines = String(tail ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? '';
  const m = last.match(ENGINE_OFF_RE);
  return m ? { engine: m[1], line: last.slice(0, 300) } : null;
}

export function engineSkipLine(table, name, who = 'lane') {
  if (!table) return null;   // an unreadable file stops nothing: the box flags still apply at call time
  const st = String(name).includes('>') || !engineForName(table, name) ? routeStatus(table, name) : nameStatus(table, name);
  if (st.available) return null;
  const r = st.unavailable[0];
  return `${who}: engine ${r.id} is unavailable since ${r.since} (${issueRef(r.issue)}, review by ${r.review_by}) in ${ENGINES_FILE}; nothing called, no probe, no quota read. Exit 0.`;
}

let fileCache = null;
/** The checkout's table, read once per process; null (and a reason) when the file cannot be read. */
export function enginesOrNull() {
  if (fileCache) return fileCache;
  try { fileCache = { table: loadEngines() }; } catch (e) { fileCache = { table: null, error: e.message }; }
  return fileCache;
}

/**
 * THE LANE GATE (#2182 step 2, C). Call it first in a lane or job that would call `name` (an engine id, a route, 'agy',
 * or `meter:<m>`), before any model call, probe or quota read. When the engine is unavailable it logs ONE line naming
 * the file and exits 0 (`exit` is injectable for tests and returns true instead). A file that cannot be read never stops a
 * lane: it says so and goes on, and the box flags (agy-guard.sh) still refuse a suspended login at the call.
 */
export function skipIfEngineUnavailable(name, who, { table = undefined, log = console.log, exit = (code) => process.exit(code) } = {}) {
  const t = table === undefined ? enginesOrNull().table : table;
  if (!t) { log(`${who}: ${ENGINES_FILE} could not be read (${enginesOrNull().error ?? 'no table'}); going on, the box flags still apply`); return false; }
  const line = engineSkipLine(t, name, who);
  if (!line) return false;
  log(line);
  exit(0);
  return true;
}

/** True when `name` is unavailable in the checkout's file (false when the file cannot be read). For a check inside a loop. */
export function engineUnavailable(name, table = undefined) {
  const t = table === undefined ? enginesOrNull().table : table;
  return Boolean(t && engineSkipLine(t, name, 'x'));
}

/**
 * Disagreements between the file and the boxes (#2182 E), pure:
 *  - flagged: the file says available, and every login of that engine the box reports name is flagged (pools[].tos_suspended)
 *  - wrote:   the file says unavailable, and yesterday's what-ran counts show fresh reads stamped with that engine's model
 * `pools`: situation's agy pool rows (each with tos_suspended: a timestamp, null, or undefined when the box does not
 * report it yet). `whatRan`: a stage snapshot's what_ran. Returns { rows: [{ engine, kind, text }], unknown: [text] }.
 */
export function engineDisagreements(table, { pools = [], whatRan = null } = {}) {
  const rows = [], unknown = [];
  for (const e of table?.engines ?? []) {
    if (e.box_flags && !isUnavailable(e)) {
      const reported = pools.filter((p) => p.tos_suspended !== undefined);
      if (!reported.length) unknown.push(`${e.id}: no box reports its login flags yet`);
      else if (reported.every((p) => p.tos_suspended)) rows.push({ engine: e.id, kind: 'flagged', text: `${e.id} is available in ${ENGINES_FILE}, but every login the boxes report is flagged (${reported.map((p) => `${p.read_on ?? '?'} ${p.pool}`).join(', ')})` });
    }
    if (isUnavailable(e) && (!whatRan || whatRan.error)) unknown.push(`${e.id}: yesterday's pages could not be read (${whatRan?.error ?? 'no what-ran snapshot'})`);
    if (isUnavailable(e) && whatRan && !whatRan.error) {
      const fresh = [...(whatRan.translation ?? []), ...(whatRan.ocr ?? [])].filter((r) => r.kind === 'read' && engineForName(table, r.model)?.id === e.id);
      const pages = fresh.reduce((a, r) => a + (r.pages || 0), 0);
      if (pages) rows.push({ engine: e.id, kind: 'wrote', text: `${e.id} is unavailable in ${ENGINES_FILE}, but ${pages.toLocaleString('en-US')} page(s) were read with ${[...new Set(fresh.map((r) => r.model))].join(', ')} on ${whatRan.day}` });
    }
  }
  return { rows, unknown };
}

/**
 * The situation / mail block (pure): every unavailable engine with since, issue and review date, and how many translation
 * routes, OCR routes, lanes and challengers name it (`census`: engines-census.mjs engineCensus()), then the disagreements.
 */
export function formatEngines(table, census = null, check = null) {
  const off = unavailableEngines(table);
  const L = [`== Engines that cannot run today (${ENGINES_FILE}, #2182): ${off.length} of ${(table?.engines ?? []).length} unavailable${off.length ? '' : ', every engine can run'}`];
  for (const e of off) {
    const c = census?.by_engine?.[e.id];
    const kinds = [['translation_rows', 'translation routes'], ['translation_cells', 'translation router cells'], ['ocr_cells', 'OCR router cells'], ['lanes', 'lanes'], ['challengers', 'production-pairs challengers']];
    const parts = c ? kinds.filter(([k]) => c[k]).map(([k, label]) => `${c[k]} of ${census.totals[k]} ${label}`) : [];
    const named = c ? ` · named by ${parts.length ? parts.join(', ') : 'no route, lane or challenger'}` : '';
    L.push(`   OFF ${e.id.padEnd(22)} since ${e.since} (${issueRef(e.issue)}, review by ${e.review_by})${named}`);
  }
  for (const d of check?.rows ?? []) L.push(`   DISAGREES ${d.text}`);
  for (const u of check?.unknown ?? []) L.push(`   check not made: ${u}`);
  if (check && !check.rows?.length) L.push(`   no disagreement between the file, the box flags and yesterday's pages${check.unknown?.length ? ' where they could be compared' : ''}`);
  return L;
}
