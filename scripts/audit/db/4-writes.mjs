#!/usr/bin/env node
/**
 * 4-writes.mjs — who writes how much, and who rewrites whole documents (v3 #704 section 4).
 *
 * PRIOR ART: infrastructure/mongo-selfhost/follower/record.mjs — the follower already writes one journal line
 *   per Atlas write event (cluster time, op, collection, _id) on sl-db-1; this reads those files, it does not
 *   add a recorder. scripts/audit/atlas-egress-sample.mjs measures READ bytes, not writes. Nothing summarised
 *   write volume by collection.
 *
 * Three instruments, each optional:
 *   --journal          the follower's journal on sl-db-1 (`/var/lib/sl-follower/journal`, about 3 days of hourly
 *                      files): events per hour by collection and type, and distinct documents touched. Run on
 *                      the box by node over ssh; only counts come back.
 *   --oplog            our set's oplog on the hidden member: window (hours it covers), size, and bytes per
 *                      collection over the last --oplog-hours. NOTE the follower applies every change as a
 *                      whole-document REPLACE, so these bytes are an upper bound on what Atlas's writers send.
 *   --stream-minutes N a change stream on Atlas for N minutes that keeps only sizes: the update description's
 *                      size, the full document's size for inserts and replaces, and the top-level fields an
 *                      update touched. Documents never cross the wire. This is what tells a small $set from a
 *                      writer that sends the whole document back.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/4-writes.mjs --journal --oplog --stream-minutes 20 [--out DIR]
 * Writes DIR/4-writes.json.
 */
import { memberClient, atlasClient, sshRun, closeAll, writeJson, table, GB, MB, MAX_MS, arg } from './lib/targets.mjs';

const out = { measured_at: new Date().toISOString() };

// ---- 1. the follower journal, counted on the box ------------------------------------------------
if (process.argv.includes('--journal')) {
  const onBox = `
import { readdirSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
const dir = '/var/lib/sl-follower/journal';
const files = readdirSync(dir).filter((f) => /^journal-\\d{10}\\.ndjson$/.test(f)).sort();
const byHourColl = {}; const distinct = {}; let first = null; let last = null; let lines = 0;
for (const f of files) {
  const hour = f.slice(8, 18);
  for await (const l of createInterface({ input: createReadStream(dir + '/' + f) })) {
    if (!l || l[0] !== '{') continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    lines++; const t = e.ts?.[0]; if (t) { first = first ?? t; last = t; }
    const k = (e.c || '?') + '|' + (e.op || '?');
    (byHourColl[hour] ||= {})[k] = (byHourColl[hour][k] || 0) + 1;
    if (e.k) { const dk = e.c + '|' + hour; (distinct[dk] ||= new Set()).add(JSON.stringify(e.k)); }
  }
}
const distinctCounts = Object.fromEntries(Object.entries(distinct).map(([k, s]) => [k, s.size]));
process.stdout.write(JSON.stringify({ files: files.length, lines, first, last, byHourColl, distinctCounts }));
`;
  const raw = await sshRun('sl-db-1', 'cd /tmp && timeout 1500 nice -n 19 node --input-type=module -', { input: onBox, timeoutMs: 1_600_000 });
  const j = JSON.parse(raw);
  const hours = Object.keys(j.byHourColl).sort();
  const full = hours.slice(1, -1); // first and last hour are partial
  const coll = {};
  for (const h of full) for (const [k, n] of Object.entries(j.byHourColl[h])) { const [c, op] = k.split('|'); coll[c] ||= { coll: c, events: 0, insert: 0, update: 0, replace: 0, delete: 0, other: 0 }; coll[c].events += n; coll[c][['insert', 'update', 'replace', 'delete'].includes(op) ? op : 'other'] += n; }
  for (const c of Object.values(coll)) {
    const d = full.reduce((s, h) => s + (j.distinctCounts[`${c.coll}|${h}`] || 0), 0);
    c.per_hour = Math.round(c.events / full.length); c.docs_per_hour = Math.round(d / full.length); c.events_per_doc_hour = d ? Math.round((c.events / d) * 10) / 10 : null;
  }
  const perHour = full.map((h) => ({ hour: h, events: Object.values(j.byHourColl[h]).reduce((s, n) => s + n, 0) }));
  out.journal = { files: j.files, events: j.lines, from: j.first && new Date(j.first * 1000).toISOString(), to: j.last && new Date(j.last * 1000).toISOString(), full_hours: full.length,
    events_per_hour: { mean: Math.round(perHour.reduce((s, x) => s + x.events, 0) / perHour.length), max: Math.max(...perHour.map((x) => x.events)), min: Math.min(...perHour.map((x) => x.events)) },
    by_collection: Object.values(coll).sort((a, b) => b.events - a.events), per_hour: perHour };
}

// ---- 2. our oplog on the hidden member ---------------------------------------------------------
if (process.argv.includes('--oplog')) {
  const c = await memberClient('sl-db-1');
  const local = c.db('local');
  const [cs] = await local.collection('oplog.rs').aggregate([{ $collStats: { storageStats: {} } }], { maxTimeMS: 60_000 }).toArray();
  const firstE = await local.collection('oplog.rs').find({}, { projection: { ts: 1 } }).sort({ $natural: 1 }).limit(1).maxTimeMS(60_000).next();
  const lastE = await local.collection('oplog.rs').find({}, { projection: { ts: 1 } }).sort({ $natural: -1 }).limit(1).maxTimeMS(60_000).next();
  const H = Number(arg('oplog-hours', 24));
  const { Timestamp } = await import('mongodb');
  const by = await local.collection('oplog.rs').aggregate([
    { $match: { ts: { $gte: new Timestamp({ t: lastE.ts.high - H * 3600, i: 0 }) } } },
    { $group: { _id: { ns: '$ns', op: '$op' }, n: { $sum: 1 }, bytes: { $sum: { $bsonSize: '$$ROOT' } } } },
    { $sort: { bytes: -1 } }, { $limit: 60 },
  ], { maxTimeMS: MAX_MS }).toArray();
  const windowH = (lastE.ts.high - firstE.ts.high) / 3600;
  out.oplog = { max_bytes: cs.storageStats.maxSize, data_bytes: cs.storageStats.size, storage_bytes: cs.storageStats.storageSize, entries: cs.storageStats.count, window_hours: Math.round(windowH * 10) / 10, first: new Date(firstE.ts.high * 1000).toISOString(), last: new Date(lastE.ts.high * 1000).toISOString(), hours_summed: H,
    bytes_per_hour: Math.round(by.reduce((s, x) => s + x.bytes, 0) / H), by_ns: by.map((x) => ({ ns: x._id.ns, op: x._id.op, n: x.n, mb: MB(x.bytes), mb_per_hour: MB(x.bytes / H) })) };
}

// ---- 3. sizes of Atlas's own change events ------------------------------------------------------
const SM = Number(arg('stream-minutes', 0));
if (SM > 0) {
  const a = await atlasClient();
  const adb = a.db(process.env.MONGODB_DB || 'bookstore');
  const stream = adb.watch([
    { $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } },
    { $project: { _id: 1, operationType: 1, ns: 1,
      upd_bytes: { $cond: [{ $eq: ['$operationType', 'update'] }, { $bsonSize: '$updateDescription' }, 0] },
      doc_bytes: { $cond: [{ $in: ['$operationType', ['insert', 'replace']] }, { $bsonSize: '$fullDocument' }, 0] },
      fields: { $cond: [{ $eq: ['$operationType', 'update'] }, { $map: { input: { $slice: [{ $objectToArray: '$updateDescription.updatedFields' }, 30] }, as: 'f', in: '$$f.k' } }, []] },
      removed: { $size: { $ifNull: ['$updateDescription.removedFields', []] } } } },
  ], { maxAwaitTimeMS: 5000 });
  const agg = {}; let n = 0;
  const stop = Date.now() + SM * 60_000;
  const timer = setTimeout(() => stream.close().catch(() => {}), SM * 60_000 + 1000);
  try {
    while (Date.now() < stop) {
      const ev = await Promise.race([stream.tryNext(), new Promise((r) => setTimeout(() => r(null), 6000))]);
      if (!ev) continue;
      n++;
      const k = `${ev.ns?.coll}|${ev.operationType}`;
      const g = (agg[k] ||= { coll: ev.ns?.coll, op: ev.operationType, n: 0, upd_bytes: 0, doc_bytes: 0, max_upd: 0, fields: {} });
      g.n++; g.upd_bytes += ev.upd_bytes || 0; g.doc_bytes += ev.doc_bytes || 0; g.max_upd = Math.max(g.max_upd, ev.upd_bytes || 0);
      for (const f of ev.fields || []) { const top = f.split('.')[0]; g.fields[top] = (g.fields[top] || 0) + 1; }
    }
  } finally { clearTimeout(timer); await stream.close().catch(() => {}); }
  out.atlas_stream = { minutes: SM, events: n, per_hour: Math.round((n / SM) * 60), by: Object.values(agg).sort((x, y) => (y.upd_bytes + y.doc_bytes) - (x.upd_bytes + x.doc_bytes)).map((g) => ({ ...g, mb_per_hour: MB(((g.upd_bytes + g.doc_bytes) / SM) * 60), avg_bytes: Math.round((g.upd_bytes + g.doc_bytes) / g.n), fields: Object.entries(g.fields).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([f, c]) => `${f}:${c}`).join(' ') })) };
}

const file = writeJson('4-writes.json', out);
if (out.journal) {
  console.log(`Journal: ${out.journal.events.toLocaleString()} events ${out.journal.from} → ${out.journal.to}; ${out.journal.full_hours} full hours; per hour mean ${out.journal.events_per_hour.mean}, max ${out.journal.events_per_hour.max}`);
  console.log(table(out.journal.by_collection.slice(0, 25).map(({ coll, per_hour, docs_per_hour, events_per_doc_hour, insert, update, replace, delete: del }) => ({ coll, per_hour, docs_per_hour, events_per_doc_hour, insert, update, replace, delete: del }))));
}
if (out.oplog) {
  console.log(`\nOplog (our set): window ${out.oplog.window_hours} h, ${GB(out.oplog.data_bytes)} GB of ${GB(out.oplog.max_bytes)} GB cap, ${MB(out.oplog.bytes_per_hour)} MB/h over the last ${out.oplog.hours_summed} h`);
  console.log(table(out.oplog.by_ns.slice(0, 20)));
}
if (out.atlas_stream) {
  console.log(`\nAtlas change events, ${SM} min: ${out.atlas_stream.events} (${out.atlas_stream.per_hour}/h)`);
  console.log(table(out.atlas_stream.by.slice(0, 25).map(({ coll, op, n, avg_bytes, max_upd, mb_per_hour, fields }) => ({ coll, op, n, avg_bytes, max_upd, mb_per_hour, fields: fields.slice(0, 70) }))));
}
console.log(`\nwrote ${file}`);
await closeAll();
