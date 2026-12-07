// data-registry.mjs — the data registry (infrastructure/data-registry.json, v3 #716) and everything computed from it:
// the daily truth check against what the databases list, the sizes snapshot, the four-line scorecard, the prune list.
//
// PRIOR ART: scripts/lib/machines.mjs is the same shape for machines (registry, validate, truthCheck, truthAlarm) and
// this file copies its pattern; it knows nothing of collections. scripts/workers/lib/mongo-collection-counts.mjs lists
// collections for the backup but has no list of what SHOULD exist. scripts/maintenance/ensure-indexes.mjs declares
// indexes per collection, not purpose, owner or safety. Nothing held one row per collection AND table.
//
// Pure except loadRegistry() (one file read). Pinned by tests/unit/data-registry.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REGISTRY_PATH = (() => {
  try { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../infrastructure/data-registry.json'); } catch { return null; }
})();

/** The ops_reports document the check writes and the page reads. */
export const TRUTH_DOC_ID = 'data-registry:truth';

export const ENGINES = ['mongo', 'postgres'];
export const LAYERS = ['corpus', 'people', 'telemetry', 'operations'];
export const BLOCKS = ['Person', 'Trust level', 'Change', 'Task', 'Thread', 'Event'];
export const STATUSES = ['live', 'half-built', 'dead'];
export const ROBUSTNESS = ['irreplaceable', 'rebuildable', 'expendable'];
export const ENFORCED = ['database', 'code', 'audit', 'none'];

/** A restore test older than this does not count for the robustness line. */
export const RESTORE_FRESH_DAYS = 7;
/** A collection whose rows say who wrote them at least this often passes the provenance line. */
export const PROVENANCE_PASS = 0.95;

export function loadRegistry(file = REGISTRY_PATH) {
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateRegistry(reg);
  return reg;
}

const key = (engine, name) => `${engine}:${name}`;

/** Throws on a registry every reader would get wrong: a missing field, a value outside its list, a row twice. */
export function validateRegistry(reg) {
  if (!Array.isArray(reg.rows)) throw new Error('data-registry.json: no rows');
  const seen = new Set();
  for (const r of reg.rows) {
    const id = `${r.engine}:${r.name}`;
    if (!ENGINES.includes(r.engine)) throw new Error(`data-registry.json: ${id} engine "${r.engine}" unknown`);
    if (!r.name) throw new Error('data-registry.json: a row has no name');
    if (seen.has(id)) throw new Error(`data-registry.json: ${id} is registered twice`);
    seen.add(id);
    if (typeof r.purpose !== 'string' || !r.purpose.trim()) throw new Error(`data-registry.json: ${id} has no purpose (write "unknown", never leave it out)`);
    if (r.layer != null && !LAYERS.includes(r.layer)) throw new Error(`data-registry.json: ${id} layer "${r.layer}" unknown`);
    if (r.block != null && !BLOCKS.includes(r.block)) throw new Error(`data-registry.json: ${id} block "${r.block}" unknown`);
    if (!STATUSES.includes(r.status)) throw new Error(`data-registry.json: ${id} status "${r.status}" unknown`);
    if (r.robustness?.kind != null && !ROBUSTNESS.includes(r.robustness.kind)) throw new Error(`data-registry.json: ${id} robustness "${r.robustness.kind}" unknown`);
    if (r.integrity?.enforced != null && !ENFORCED.includes(r.integrity.enforced)) throw new Error(`data-registry.json: ${id} integrity.enforced "${r.integrity.enforced}" unknown`);
    // web_box_read (#1609): the web boxes' database login may read this collection (infrastructure/web-box/
    // read-scope.mjs). Never a person's data, never a row nobody has placed in a layer, never Postgres.
    if (r.web_box_read != null) {
      if (r.web_box_read !== true) throw new Error(`data-registry.json: ${id} web_box_read must be true or absent`);
      if (r.engine !== 'mongo') throw new Error(`data-registry.json: ${id} web_box_read is for MongoDB collections only`);
      if (r.layer == null || r.layer === 'people') throw new Error(`data-registry.json: ${id} is in layer ${r.layer ?? 'none'}: a web box may not read it`);
      if (r.status === 'dead') throw new Error(`data-registry.json: ${id} is dead: a web box has nothing to read there`);
    }
    const share = r.provenance?.share;
    if (share != null && !(typeof share === 'number' && share >= 0 && share <= 1 && r.provenance.measured_at)) throw new Error(`data-registry.json: ${id} provenance.share must be 0..1 with measured_at`);
  }
  for (const t of reg.transient || []) {
    if (!ENGINES.includes(t.engine) || !t.pattern || !t.why) throw new Error('data-registry.json: a transient entry needs engine, pattern and why');
    new RegExp(t.pattern); // throws on a bad pattern
  }
  return true;
}

/** True when a name the database lists is a short-lived build artefact the registry names by pattern. */
export function isTransient(reg, engine, name) {
  return (reg.transient || []).some((t) => t.engine === engine && new RegExp(t.pattern).test(name));
}

// ───────────────────────────────────────────── the truth check (#716 step 2)

/**
 * Registry against what the databases list. `observed` maps an engine to
 *   { readable: true, source, items: [{ name, type?, count?, bytes? }] }   or   { readable: false, error }.
 * Returns:
 *   unregistered  names a database lists that no row names (and no transient pattern covers)
 *   gone          rows whose database was read and does not list them
 *   unverifiable  engines that could not be read (their rows are said, never counted as present or gone)
 *   matched       how many rows were found
 *   ok            no unregistered and no gone
 */
export function truthCheck(reg, observed) {
  const unregistered = [], gone = [], unverifiable = [];
  let matched = 0;
  for (const engine of ENGINES) {
    const rows = reg.rows.filter((r) => r.engine === engine);
    const o = observed[engine];
    if (!o || !o.readable) { unverifiable.push({ engine, rows: rows.length, why: o?.error || 'not read' }); continue; }
    const listed = new Map(o.items.map((i) => [i.name, i]));
    const registered = new Set(rows.map((r) => r.name));
    for (const r of rows) {
      if (listed.has(r.name)) matched++;
      else gone.push({ engine, name: r.name, purpose: r.purpose });
    }
    for (const i of o.items) {
      if (registered.has(i.name) || isTransient(reg, engine, i.name)) continue;
      unregistered.push({ engine, name: i.name, type: i.type ?? null, count: i.count ?? null, bytes: i.bytes ?? null });
    }
  }
  return { ok: !unregistered.length && !gone.length, matched, unregistered, gone, unverifiable };
}

/** A check that could not read an engine must say so every day, or a dead credential looks like a match. */
export function unreadAlarm(t) {
  if (!t.unverifiable.length) return null;
  return {
    title: 'Data registry check could not read a database',
    message: `${t.unverifiable.map((u) => `${ENGINE_WORD[u.engine]} (${u.rows} rows not checked): ${u.why}`).join('. ')}. Its collections were neither confirmed nor counted as gone (v3#716).`,
    priority: 'default',
  };
}

const ENGINE_WORD = { mongo: 'MongoDB', postgres: 'Postgres' };

/** One alarm for a mismatch, naming every name; null when the registry is true. */
export function truthAlarm(t) {
  if (t.ok) return null;
  const parts = [];
  if (t.unregistered.length) parts.push(`${t.unregistered.length} collection(s) or table(s) nobody registered: ${t.unregistered.map((u) => `${ENGINE_WORD[u.engine]} ${u.name}${u.count != null ? ` (${u.count} rows)` : ''}`).join(', ')}`);
  if (t.gone.length) parts.push(`${t.gone.length} registry row(s) whose collection or table is gone: ${t.gone.map((g) => `${ENGINE_WORD[g.engine]} ${g.name}`).join(', ')}`);
  return {
    title: 'Data registry does not match the databases',
    message: `${parts.join('. ')}. Add a row to infrastructure/data-registry.json (purpose "unknown" is allowed), or remove the row that is gone, in a PR. Nothing was changed in either database (v3#716).`,
    priority: 'high',
  };
}

/** The sizes the page draws: per engine, name → { count, bytes }. Small enough for one ops_reports document. */
export function sizesSnapshot(observed) {
  const out = {};
  for (const engine of ENGINES) {
    const o = observed[engine];
    if (!o?.readable) continue;
    const num = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Number(x));
    out[engine] = Object.fromEntries(o.items.map((i) => [i.name, { count: num(i.count), bytes: num(i.bytes) }]));
  }
  return out;
}

// ───────────────────────────────────────────── the scorecard (#716 step 3)

const daysBetween = (a, b) => (b - a) / 86_400_000;

/**
 * Is this row covered by a restore test younger than RESTORE_FRESH_DAYS? `tests` maps an engine to
 *   { at, ok, scope, left_out: [names] }   (Mongo: read from sl-db-1 by the check; Postgres: the registry's backups).
 */
export function restoreCovered(row, tests, now) {
  const t = tests?.[row.engine];
  if (!t || !t.ok || !t.at) return false;
  if (daysBetween(Date.parse(t.at), now) > RESTORE_FRESH_DAYS) return false;
  // A partial restore covers only what it names, and we do not record what it named: count it as covering nothing.
  if (t.scope && t.scope !== 'full') return false;
  return !(t.left_out || []).includes(row.name);
}

/**
 * Four lines, one per word Derek used (2026-11-21): robustness, stability, provenance, integrity. Each a measured
 * share n of m with what it counts, so a reader can check it. Rows of another project and dead rows are left out of
 * every denominator: the question is about the data this library runs on.
 */
export function scorecard(reg, { tests = {}, now = Date.now() } = {}) {
  const ours = reg.rows.filter((r) => r.status !== 'dead' && !String(r.owner || '').startsWith('other'));
  const irreplaceable = ours.filter((r) => r.robustness?.kind === 'irreplaceable');
  const restored = irreplaceable.filter((r) => restoreCovered(r, tests, now));
  const publicIds = ours.filter((r) => r.stability?.public_id);
  const kept = publicIds.filter((r) => r.stability.kept_by && !/^(nothing|none)\b/i.test(r.stability.kept_by));
  const mustSay = ours.filter((r) => r.provenance?.required);
  const measured = mustSay.filter((r) => r.provenance.share != null);
  const says = measured.filter((r) => r.provenance.share >= PROVENANCE_PASS);
  const ruled = ours.filter((r) => ['corpus', 'people'].includes(r.layer) && r.robustness?.kind === 'irreplaceable');
  const before = ruled.filter((r) => ['database', 'code'].includes(r.integrity?.enforced));
  const after = ruled.filter((r) => r.integrity?.enforced === 'audit');
  const oldest = (xs) => xs.map((r) => r.provenance.measured_at).sort()[0] ?? null;
  const testDates = Object.fromEntries(Object.entries(tests).map(([e, t]) => [e, t?.at ?? null]));
  return [
    { word: 'robustness', n: restored.length, m: irreplaceable.length, line: `irreplaceable collections and tables covered by a restore test in the last ${RESTORE_FRESH_DAYS} days`, detail: `last restore tests: ${ENGINES.map((e) => `${ENGINE_WORD[e]} ${testDates[e] ? String(testDates[e]).slice(0, 10) : 'none recorded'}`).join(', ')}`, missing: irreplaceable.filter((r) => !restoreCovered(r, tests, now)).map((r) => key(r.engine, r.name)) },
    { word: 'stability', n: kept.length, m: publicIds.length, line: 'collections whose ids are public (URLs, shortlinks, DOIs, API) with something that keeps those ids from changing', detail: 'kept_by names a unique index or a guard in code', missing: publicIds.filter((r) => !kept.includes(r)).map((r) => key(r.engine, r.name)) },
    { word: 'provenance', n: says.length, m: mustSay.length, line: `content collections whose rows say who or what wrote them, on at least ${Math.round(PROVENANCE_PASS * 100)}% of rows`, detail: `${mustSay.length - measured.length} not measured yet${measured.length ? `; oldest measurement ${String(oldest(measured)).slice(0, 10)}` : ''}`, missing: mustSay.filter((r) => !says.includes(r)).map((r) => key(r.engine, r.name)) },
    { word: 'integrity', n: before.length, m: ruled.length, line: 'irreplaceable corpus and people collections whose rule is enforced before the write (database or code)', detail: `${after.length} checked only afterwards by an audit; ${ruled.length - before.length - after.length} with no stated enforcement`, missing: ruled.filter((r) => !before.includes(r)).map((r) => key(r.engine, r.name)) },
  ];
}

/** Counts for the page header and the #716 report. */
export function registryCounts(reg) {
  const by = (f) => reg.rows.reduce((a, r) => { const k = f(r) ?? 'none'; a[k] = (a[k] ?? 0) + 1; return a; }, {});
  return {
    rows: reg.rows.length,
    by_engine: by((r) => r.engine),
    unknown_purpose: reg.rows.filter((r) => r.purpose.trim().toLowerCase() === 'unknown').length,
    by_status: by((r) => r.status),
    by_layer: by((r) => r.layer),
    other_project: reg.rows.filter((r) => String(r.owner || '').startsWith('other')).length,
  };
}

/**
 * The prune list (#716 step 5): rows the code scan found nothing writing and nothing reading, with their size.
 * Code columns come from scripts/audit/data-registry-refs.mjs. A list for a human to decide on, never an action.
 */
export function pruneList(reg, sizes = {}) {
  return reg.rows
    // A row the curation found live (e.g. written by the NextAuth adapter, which names no collection) is not listed.
    .filter((r) => r.code && r.code.writers === 0 && r.code.readers === 0 && r.status !== 'live')
    .map((r) => ({ engine: r.engine, name: r.name, purpose: r.purpose, status: r.status, owner: r.owner ?? null, other_refs: r.code.other_refs, bytes: sizes[r.engine]?.[r.name]?.bytes ?? r.size?.bytes ?? null, count: sizes[r.engine]?.[r.name]?.count ?? r.size?.count ?? null }))
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
}
