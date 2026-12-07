#!/usr/bin/env node
/**
 * 3-queries-atlas-sample.mjs — which query shapes run long on production right now (v3 #704 section 3).
 *
 * PRIOR ART: scripts/audit/atlas-egress-sample.mjs (#5189) — samples $currentOp on each Atlas member for
 *   cursors and BYTES (egress). Same instrument, different question: here every in-flight operation is kept
 *   with its plan and running time, folded into a query SHAPE (field names and operators, no values), so the
 *   slowest and most frequent shapes and the collection scans can be ranked. Atlas's own profiler and
 *   Performance Advisor would be better, but no credential on the boxes can read them (the app user is
 *   readWriteAnyDatabase: no serverStatus, $queryStats, profile or $indexStats; checked 2026-11-21).
 *
 * What it sees: $currentOp with allUsers:false lists the operations of the SAME database user, and every
 * caller (Vercel, the Hetzner boxes, the Lambdas, CI, laptops) shares it. An operation is seen only while it
 * runs, so a sample every --every ms sees each op of at least that length with high probability and short ops
 * by chance: counts are of LONG operations, not of all queries. Totals are lower bounds (an op's time is the
 * longest running time it was seen at).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/3-queries-atlas-sample.mjs \
 *     [--minutes 60] [--every 1000] [--min-ms 50] [--out DIR]
 * Writes DIR/3-queries-atlas-sample.json (shapes) and DIR/3-queries-atlas-ops.jsonl (one line per op seen).
 */
import { appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { atlasMembers, closeAll, writeJson, table, arg, OUT_DIR } from './lib/targets.mjs';

const MINUTES = Number(arg('minutes', 60));
const EVERY = Number(arg('every', 1000));
const MIN_MS = Number(arg('min-ms', 50));
mkdirSync(OUT_DIR, { recursive: true });
const OPS = `${OUT_DIR}/3-queries-atlas-ops.jsonl`;
writeFileSync(OPS, '');

/** Replace values by their type, keep field names and operators: the query's shape. */
export function shapeOfValue(v, depth = 0) {
  if (v == null) return 'null';
  if (Array.isArray(v)) return depth > 3 ? '[..]' : v.length && typeof v[0] === 'object' && !v[0]?._bsontype ? v.slice(0, 3).map((x) => shapeOfValue(x, depth + 1)) : '[]';
  if (v instanceof Date) return 'date';
  if (v._bsontype) return v._bsontype === 'ObjectId' ? 'oid' : v._bsontype.toLowerCase();
  if (v instanceof RegExp) return 'regex';
  if (typeof v === 'object') {
    if (depth > 4) return '{..}';
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shapeOfValue(v[k], depth + 1)]));
  }
  return typeof v === 'string' ? 's' : typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : typeof v;
}
const stageShape = (st) => { const k = Object.keys(st)[0]; return k === '$match' ? { $match: shapeOfValue(st.$match) } : k === '$lookup' ? { $lookup: st.$lookup.from } : k === '$search' || k === '$vectorSearch' || k === '$searchMeta' ? { [k]: st[k].index || 'default' } : k; };

export function shapeOf(cmd = {}) {
  const c = cmd.getMore != null && cmd.originatingCommand ? cmd.originatingCommand : cmd;
  if (c.find) return { op: 'find', coll: c.find, filter: shapeOfValue(c.filter || {}), sort: c.sort ? Object.keys(c.sort) : undefined, proj: c.projection ? Object.keys(c.projection).length : undefined };
  if (c.aggregate) return { op: 'aggregate', coll: c.aggregate, pipeline: (c.pipeline || []).map(stageShape) };
  if (c.count) return { op: 'count', coll: c.count, filter: shapeOfValue(c.query || {}) };
  if (c.distinct) return { op: 'distinct', coll: c.distinct, key: c.key, filter: shapeOfValue(c.query || {}) };
  if (c.update) return { op: 'update', coll: c.update, q: shapeOfValue(c.updates?.[0]?.q || {}), u: c.updates?.[0]?.u ? (Array.isArray(c.updates[0].u) ? 'pipeline' : Object.keys(c.updates[0].u).sort()) : undefined, multi: c.updates?.[0]?.multi || undefined, n: c.updates?.length };
  if (c.delete) return { op: 'delete', coll: c.delete, q: shapeOfValue(c.deletes?.[0]?.q || {}), n: c.deletes?.length };
  if (c.insert) return { op: 'insert', coll: c.insert, n: c.documents?.length };
  if (c.findAndModify || c.findandmodify) return { op: 'findAndModify', coll: c.findAndModify || c.findandmodify, q: shapeOfValue(c.query || {}), u: c.update ? (Array.isArray(c.update) ? 'pipeline' : Object.keys(c.update).sort()) : undefined };
  const k = Object.keys(c).find((x) => !x.startsWith('$') && x !== 'lsid');
  return { op: k || 'unknown', coll: typeof c[k] === 'string' ? c[k] : undefined };
}

const members = await atlasMembers();
console.error(`sampling ${members.map((m) => `${m.label}${m.primary ? '(P)' : ''}`).join(', ')} every ${EVERY} ms for ${MINUTES} min, ops >= ${MIN_MS} ms`);
const seen = new Map(); // member:opid -> record
const end = Date.now() + MINUTES * 60_000;
let polls = 0; let errors = 0;
while (Date.now() < end) {
  const t0 = Date.now();
  await Promise.all(members.map(async (m) => {
    try {
      const ops = await m.client.db('admin').aggregate([{ $currentOp: { allUsers: false, idleConnections: false, idleCursors: false, localOps: false } }, { $match: { active: true, microsecs_running: { $gte: MIN_MS * 1000 } } }], { maxTimeMS: 5000 }).toArray();
      for (const o of ops) {
        if (o.appName === 'db-audit-704' || !o.ns || o.ns.startsWith('admin.') || o.ns.startsWith('local.') || o.ns.includes('$cmd') || o.op === 'none' || o.command?.pipeline?.[0]?.$changeStream || o.cursor?.tailable) continue;
        const id = `${m.label}:${o.opid}`;
        const ms = Math.round(o.microsecs_running / 1000);
        const prev = seen.get(id);
        if (prev) { prev.ms = Math.max(prev.ms, ms); prev.plan = prev.plan || o.planSummary; prev.docsExamined = o.docsExamined ?? prev.docsExamined; continue; }
        const shape = shapeOf(o.command);
        seen.set(id, { t: new Date().toISOString(), member: m.label, primary: m.primary, ns: o.ns, op: o.op, app: o.appName || o.clientMetadata?.application?.name || null, driver: o.clientMetadata?.driver?.name || null, platform: (o.clientMetadata?.platform || '').slice(0, 40) || null, env: o.clientMetadata?.env?.name || null, plan: o.planSummary || null, docsExamined: o.docsExamined ?? null, ms, shape, key: JSON.stringify(shape) });
      }
    } catch { errors++; }
  }));
  polls++;
  if (seen.size > 20_000) { // flush finished ones to keep memory flat
    for (const [id, r] of seen) { if (Date.parse(r.t) < Date.now() - 600_000) { appendFileSync(OPS, JSON.stringify(r) + '\n'); seen.delete(id); } }
  }
  const wait = EVERY - (Date.now() - t0);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}
for (const r of seen.values()) appendFileSync(OPS, JSON.stringify(r) + '\n');

// ---- fold ---------------------------------------------------------------------------------------
const { readFileSync } = await import('node:fs');
const all = readFileSync(OPS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const by = new Map();
for (const r of all) {
  const g = by.get(r.key) || { shape: r.shape, ns: r.ns, ops: 0, total_ms: 0, max_ms: 0, collscan: 0, plans: new Set(), apps: new Set(), members: new Set() };
  g.ops++; g.total_ms += r.ms; g.max_ms = Math.max(g.max_ms, r.ms);
  if (/COLLSCAN/.test(r.plan || '')) g.collscan++;
  if (r.plan) g.plans.add(r.plan.slice(0, 120));
  g.apps.add(r.app || r.driver || '?'); g.members.add(r.member);
  by.set(r.key, g);
}
const shapes = [...by.values()].map((g) => ({ ...g, plans: [...g.plans].slice(0, 4), apps: [...g.apps].slice(0, 6), members: [...g.members] })).sort((a, b) => b.total_ms - a.total_ms);
const file = writeJson('3-queries-atlas-sample.json', { measured_at: new Date().toISOString(), minutes: MINUTES, every_ms: EVERY, min_ms: MIN_MS, polls, errors, members: members.map((m) => ({ label: m.label, primary: m.primary })), ops_seen: all.length, shapes });
const short = (s) => JSON.stringify(s.shape).replace(/"/g, '').slice(0, 110);
console.log(`${all.length} ops >= ${MIN_MS} ms in ${MINUTES} min (${polls} polls, ${errors} errors); ${shapes.length} shapes`);
console.log('\nBy total time seen:');
console.log(table(shapes.slice(0, 25).map((s) => ({ ns: s.ns.replace(/^bookstore\./, ''), ops: s.ops, total_s: Math.round(s.total_ms / 100) / 10, max_ms: s.max_ms, collscan: s.collscan, plan: (s.plans[0] || '').slice(0, 40), shape: short(s) }))));
console.log('\nCollection scans:');
console.log(table(shapes.filter((s) => s.collscan).slice(0, 15).map((s) => ({ ns: s.ns.replace(/^bookstore\./, ''), ops: s.ops, collscan: s.collscan, max_ms: s.max_ms, apps: s.apps.join(','), shape: short(s) }))));
console.log(`\nwrote ${file}`);
await closeAll();
