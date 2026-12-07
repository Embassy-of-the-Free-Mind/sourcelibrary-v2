#!/usr/bin/env node
/**
 * 2-indexes-mongo.mjs — MongoDB indexes: size, use, redundancy, and do they fit in memory (v3 #704 section 2).
 *
 * PRIOR ART: scripts/maintenance/ensure-indexes.mjs — the index MANIFEST and `computeIndexDrift()`, reused here
 *   for "declared vs live". scripts/maintenance/check-indexes.mjs / quick-index-check.mjs — list index builds,
 *   no sizes or use. Nothing read $indexStats or flagged prefix-redundant indexes.
 *
 * Reads: $collStats indexSizes and listIndexes on the hidden member sl-db-1 (sizes are the same on every member
 *   to within compaction); $indexStats on each of OUR members (sl-db-1/2/3: counters since that member's last
 *   restart, so before the switch they count only the follower and our own checks); $indexStats on each Atlas
 *   member if the credential allows it (it does not, 2026-11-21: recorded, not guessed); serverStatus for the
 *   cache size. Nothing is built or dropped.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/2-indexes-mongo.mjs [--out DIR] [--members sl-db-1,sl-db-2,sl-db-3]
 * Writes DIR/2-indexes-mongo.json.
 */
import { memberClient, atlasMembers, closeAll, writeJson, table, GB, MB, MAX_MS, arg } from './lib/targets.mjs';
import { INDEXES, computeIndexDrift } from '../../maintenance/ensure-indexes.mjs';

const MEMBERS = String(arg('members', 'sl-db-1,sl-db-2,sl-db-3')).split(',');
const hidden = await memberClient('sl-db-1');
const db = hidden.db('bookstore');
const opt = { maxTimeMS: MAX_MS };

const ss = await hidden.db('admin').command({ serverStatus: 1 });
const mem = { cache_bytes: ss.wiredTiger.cache['maximum bytes configured'], in_cache_bytes: ss.wiredTiger.cache['bytes currently in the cache'], resident_mb: ss.mem?.resident, uptime_h: Math.round(ss.uptime / 3600) };
const hostInfo = await hidden.db('admin').command({ hostInfo: 1 });
mem.ram_bytes = hostInfo.system?.memSizeMB * 1e6;

const colls = (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map((c) => c.name);
const idx = [];
for (const name of colls) {
  let sizes = {};
  try { sizes = (await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }], opt).toArray())[0].storageStats.indexSizes || {}; } catch { /* view or gone */ }
  const list = await db.collection(name).listIndexes().toArray().catch(() => []);
  for (const i of list) idx.push({ coll: name, name: i.name, key: i.key, unique: !!i.unique, sparse: !!i.sparse, partial: !!i.partialFilterExpression, ttl_days: i.expireAfterSeconds != null ? Math.round(i.expireAfterSeconds / 8640) / 10 : null, text: Object.values(i.key).includes('text'), bytes: sizes[i.name] ?? null });
}

// prefix redundancy: a plain index whose key is a leading prefix of another index on the same collection
const keyList = (k) => Object.entries(k).map(([f, d]) => `${f}:${d}`);
for (const a of idx) {
  if (a.name === '_id_' || a.unique || a.partial || a.sparse || a.ttl_days != null || a.text) continue;
  const ka = keyList(a.key);
  const b = idx.find((x) => x !== a && x.coll === a.coll && !x.partial && !x.sparse && !x.text && keyList(x.key).length > ka.length && ka.every((s, n) => keyList(x.key)[n] === s));
  if (b) a.prefix_of = b.name;
}

// use counters on our members
const usage = {};
for (const m of MEMBERS) {
  try {
    const c = m === 'sl-db-1' ? hidden : await memberClient(m);
    const mdb = c.db('bookstore');
    const st = (await c.db('admin').command({ serverStatus: 1 }));
    usage[m] = { uptime_h: Math.round(st.uptime / 3600), state: (await c.db('admin').command({ hello: 1 })).isWritablePrimary ? 'primary' : 'secondary', counters: {} };
    for (const name of colls) {
      try { for (const s of await mdb.collection(name).aggregate([{ $indexStats: {} }], opt).toArray()) usage[m].counters[`${name}.${s.name}`] = { ops: Number(s.accesses.ops), since: s.accesses.since }; } catch { /* skip */ }
    }
  } catch (e) { usage[m] = { error: e.message.slice(0, 120) }; }
}
let atlasUsage;
try {
  const am = await atlasMembers();
  atlasUsage = {};
  for (const m of am) {
    try { await m.client.db('bookstore').collection('books').aggregate([{ $indexStats: {} }], { maxTimeMS: 30_000 }).toArray(); atlasUsage[m.label] = 'readable (extend this script to keep the counters)'; } catch (e) { atlasUsage[m.label] = `not readable: ${e.codeName || e.message.slice(0, 60)}`; }
  }
} catch (e) { atlasUsage = { error: e.message.slice(0, 120) }; }

for (const i of idx) i.ops = Object.fromEntries(MEMBERS.map((m) => [m, usage[m]?.counters?.[`${i.coll}.${i.name}`]?.ops ?? null]));

const drift = await computeIndexDrift(db);
const total = idx.reduce((s, i) => s + (i.bytes || 0), 0);
const byColl = Object.entries(idx.reduce((m, i) => { m[i.coll] = (m[i.coll] || 0) + (i.bytes || 0); return m; }, {})).sort((a, b) => b[1] - a[1]);
const redundant = idx.filter((i) => i.prefix_of);
const summary = {
  measured_at: new Date().toISOString(), indexes: idx.length, collections: colls.length, index_gb: GB(total),
  wiredtiger_cache_gb: GB(mem.cache_bytes), ram_gb: GB(mem.ram_bytes), index_to_cache: Math.round((total / mem.cache_bytes) * 100) / 100,
  prefix_redundant: redundant.length, prefix_redundant_gb: GB(redundant.reduce((s, i) => s + (i.bytes || 0), 0)),
  ttl_indexes: idx.filter((i) => i.ttl_days != null).length,
  manifest: { declared: INDEXES.length, missing_from_live: drift.missingFromLive.length, unknown_live: drift.unknownLive.length, mismatched: drift.mismatched.length },
  atlas_index_counters: atlasUsage,
};
const file = writeJson('2-indexes-mongo.json', { summary, memory: mem, usage_meta: Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, { uptime_h: v.uptime_h, state: v.state, error: v.error }])), indexes: idx, drift: { missingFromLive: drift.missingFromLive.map((s) => `${s.collection}.${s.options.name}`), unknownLive: drift.unknownLive, mismatched: drift.mismatched } });

console.log(JSON.stringify(summary, null, 1));
console.log('\nIndex bytes by collection (top 15):');
console.log(table(byColl.slice(0, 15).map(([coll, b]) => ({ coll, index_GB: GB(b), share_pct: Math.round((100 * b) / total), n: idx.filter((i) => i.coll === coll).length }))));
console.log('\nLargest indexes:');
console.log(table([...idx].sort((a, b) => (b.bytes || 0) - (a.bytes || 0)).slice(0, 25).map((i) => ({ coll: i.coll, index: i.name, MB: MB(i.bytes), key: JSON.stringify(i.key).slice(0, 60), prefix_of: i.prefix_of || '' }))));
console.log('\nPrefix-redundant (a leading prefix of another index; candidates only, check sort/hint use first):');
console.log(table(redundant.map((i) => ({ coll: i.coll, index: i.name, MB: MB(i.bytes), covered_by: i.prefix_of }))));
console.log(`\nwrote ${file}`);
await closeAll();
