#!/usr/bin/env node
/**
 * 8-pass2-querystats.mjs — pass 2 of the database audit (v3 #704 section 3): the slowest and most frequent query
 * shapes on OUR set, from MongoDB's own per-shape counters, after real traffic has run on it for a week.
 *
 * PRIOR ART: scripts/audit/db/3-queries-atlas-sample.mjs — samples $currentOp on Atlas, which sees only ops that
 *   are running at the instant of a sample (long ops, lower bounds). On our set the `monitor` user can read
 *   $queryStats, which counts EVERY execution of every shape since the member started: no sampling, no profiler.
 *   scripts/audit/db/2-indexes-mongo.mjs — per-index use counters; run it beside this one in pass 2.
 *
 * Reads, per member (default sl-db-2 and sl-db-3, the two that serve), with maxTimeMS: $queryStats (shapes come
 * back with values already replaced by their type, so no query values leave the box) and serverStatus uptime.
 * Nothing is written to any member, and the profiler is never touched.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/8-pass2-querystats.mjs \
 *     [--out DIR] [--members sl-db-2,sl-db-3] [--top 40]
 * Writes DIR/8-pass2-querystats.json and prints two tables: by total time, and by executions.
 */
import { memberClient, closeAll, arg, writeJson, table, MAX_MS } from './lib/targets.mjs';

const members = String(arg('members', 'sl-db-2,sl-db-3')).split(',').filter(Boolean);
const TOP = Number(arg('top', 40));

// Field names and operators only: $queryStats already replaced every value by its type ("?string").
function keysOf(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 3) return '';
  if (Array.isArray(o)) return o.map((x) => keysOf(x, depth + 1)).join(',');
  return Object.entries(o).map(([k, v]) => (v && typeof v === 'object' ? `${k}{${keysOf(v, depth + 1)}}` : k)).join(',');
}
function shapeLabel(key) {
  const q = key?.queryShape || {};
  const parts = [];
  if (q.filter) parts.push(`filter ${keysOf(q.filter)}`);
  if (q.sort) parts.push(`sort ${keysOf(q.sort)}`);
  if (q.pipeline) parts.push(`pipeline ${q.pipeline.map((st) => `${Object.keys(st)[0]}(${keysOf(Object.values(st)[0], 2)})`).join(' ')}`);
  if (q.command && !['find', 'aggregate'].includes(q.command)) parts.push(q.command);
  const s = parts.join(' | ') || '(no filter)';
  return {
    coll: q.cmdNs?.coll || '?',
    cmd: q.command || '?',
    // Who sent it: the driver's appName if set, else the client platform (arm64 = a Hetzner box, x64 = elsewhere).
    caller: key?.client?.application?.name || `${key?.client?.os?.architecture || '?'}`,
    time_limit: key?.maxTimeMS ? 'yes' : 'NO',
    shape: s.length > 200 ? `${s.slice(0, 197)}…` : s,
  };
}

const out = { measured_at: new Date().toISOString(), members: {} };
for (const m of members) {
  const client = await memberClient(m);
  const admin = client.db('admin');
  const status = await admin.command({ serverStatus: 1, maxTimeMS: MAX_MS });
  const rows = await admin.aggregate([{ $queryStats: {} }], { maxTimeMS: MAX_MS }).toArray();
  const shapes = rows.map((r) => {
    const mt = r.metrics || {};
    const total = Number(mt.totalExecMicros?.sum ?? 0);
    const n = Number(mt.execCount ?? 0);
    return {
      ...shapeLabel(r.key),
      exec: n,
      total_s: Math.round(total / 1e4) / 100,
      mean_ms: n ? Math.round(total / n / 100) / 10 : null,
      max_ms: Math.round(Number(mt.totalExecMicros?.max ?? 0) / 100) / 10,
      docs_examined: Number(mt.queryExec?.docsExamined?.sum ?? 0),
      keys_examined: Number(mt.queryExec?.keysExamined?.sum ?? 0),
      returned: Number(mt.queryExec?.docsReturned?.sum ?? 0),
    };
  });
  const byTime = [...shapes].sort((a, b) => b.total_s - a.total_s).slice(0, TOP);
  const byExec = [...shapes].sort((a, b) => b.exec - a.exec).slice(0, TOP);
  out.members[m] = { uptime_h: Math.round(status.uptime / 360) / 10, shapes: shapes.length, by_time: byTime, by_exec: byExec };
  const noLimit = shapes.filter((x) => x.time_limit === 'NO' && x.max_ms > 5000);
  out.members[m].slow_without_time_limit = noLimit.length;
  console.log(`\n${m}: ${shapes.length} shapes (${noLimit.length} ran over 5 s with no maxTimeMS), member up ${out.members[m].uptime_h} h`);
  const cols = ['coll', 'cmd', 'caller', 'time_limit', 'exec', 'total_s', 'mean_ms', 'max_ms', 'docs_examined', 'returned', 'shape'];
  console.log('By total time:');
  console.log(table(byTime, cols));
  console.log('By executions:');
  console.log(table(byExec.slice(0, 20), cols));
}
writeJson('8-pass2-querystats.json', out);
await closeAll();
