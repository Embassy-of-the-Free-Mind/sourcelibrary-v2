#!/usr/bin/env node
/**
 * 5-6-reliability-search.mjs — v3 #704 sections 5 (reliability) and 6 (search): disks and days to 80 %, backups
 * and the last restore test, the oplog window, and the size of each search index on our own set.
 *
 * PRIOR ART: infrastructure/mongo-selfhost/alarms/check.sh — pages on disk over 75 %, oplog under 24 h and a
 *   backup over 26 h old, but keeps no growth figure. infrastructure/mongo-selfhost/backup/manifest.js — the
 *   per-backup count manifests this reads for growth. scripts/audit/architecture-stats.mjs — corpus counts, no boxes.
 *
 * Reads (over ssh: df, free, du, the state files in /var/lib/sl-backup, the manifests; Mongo as `monitor` on the
 * hidden member: replSetGetStatus, the oplog's first and last entry, $listSearchIndexes). Nothing is written to
 * any box. Growth: documents per day per collection between the oldest and newest daily manifest, times the
 * collection's on-disk bytes per document from 1-contents-mongo.json (run that first; same --out).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/5-6-reliability-search.mjs [--out DIR]
 * Writes DIR/5-6-reliability-search.json.
 */
import fs from 'node:fs';
import { memberClient, sshRun, closeAll, writeJson, table, GB, OUT_DIR } from './lib/targets.mjs';

const out = { measured_at: new Date().toISOString() };
const BOXES = ['sl-db-1', 'sl-db-2', 'sl-db-3', 'sl-web-2', 'sl-web-3', 'sl-pg-1'];
const DU = '/var/lib/mongodb /var/lib/mongot /var/lib/postgresql /var/lib/pgbackrest /srv';

out.boxes = [];
for (const box of BOXES) {
  try {
    const s = await sshRun(box, `df -B1 --output=size,used / | tail -1; free -b | awk '/Mem:/{print $2}'; nproc; for d in ${DU}; do [ -d $d ] && sudo du -sxB1 $d 2>/dev/null; done`, { timeoutMs: 300_000 });
    const [dfl, mem, cpu, ...dus] = s.trim().split('\n');
    const [size, used] = dfl.trim().split(/\s+/).map(Number);
    out.boxes.push({ box, cpus: Number(cpu), ram_gb: GB(Number(mem)), disk_gb: GB(size), used_gb: GB(used), used_pct: Math.round((100 * used) / size),
      dirs: dus.map((l) => { const [b, p] = l.split(/\s+/); return `${p.replace('/var/lib/', '')}=${GB(Number(b))}`; }).join(' ') });
  } catch (e) { out.boxes.push({ box, error: String(e.message).slice(0, 120) }); }
}

// ---- backups: state files and manifests on sl-db-1 -------------------------------------------------------------
const st = await sshRun('sl-db-1', 'cd /var/lib/sl-backup && for f in last-backup.json last-fallback.json last-full-restore-test.json restore-test.json; do [ -f $f ] && printf "%s\\t%s\\n" $f "$(cat $f)"; done');
out.backup_state = Object.fromEntries(st.trim().split('\n').map((l) => { const [f, j] = l.split('\t'); try { const o = JSON.parse(j); delete o.note; return [f, o]; } catch { return [f, null]; } }));
const man = await sshRun('sl-db-1', `cd /var/lib/sl-backup && python3 -c '
import json,glob
fs=sorted(glob.glob("manifest-2*.json")); a=json.load(open(fs[0])); b=json.load(open(fs[-1]))
print(json.dumps({"from":a["at"],"to":b["at"],"a":{k:v["n"] for k,v in a["dbs"]["bookstore"].items()},"b":{k:{"n":v["n"],"ttl":v["ttl"]} for k,v in b["dbs"]["bookstore"].items()}}))'`);
const m = JSON.parse(man);
const days = (Date.parse(m.to) - Date.parse(m.from)) / 86400e3;
let contents = null;
try { contents = JSON.parse(fs.readFileSync(`${OUT_DIR}/1-contents-mongo.json`, 'utf8')); } catch { /* optional */ }
const perDoc = Object.fromEntries((contents?.collections || []).map((c) => [c.name, c.count ? (c.storage_bytes + c.index_bytes) / c.count : 0]));
out.growth = Object.entries(m.b).map(([name, v]) => {
  const perDay = (v.n - (m.a[name] ?? 0)) / days;
  return { name, docs: v.n, docs_per_day: Math.round(perDay), disk_mb_per_day: Math.round((perDay * (perDoc[name] || 0)) / 1e5) / 10, ttl: v.ttl };
}).sort((x, y) => y.disk_mb_per_day - x.disk_mb_per_day);
out.growth_window = { from: m.from, to: m.to, days: Math.round(days * 10) / 10 };
const mongodPerDay = out.growth.reduce((s, g) => s + Math.max(0, g.disk_mb_per_day), 0) / 1e3; // GB/day
out.days_to_80 = out.boxes.filter((b) => b.disk_gb).map((b) => {
  const isDb = b.box.startsWith('sl-db');
  // a member grows by mongod's growth plus mongot's in proportion (mongot / mongod on disk today)
  const mg = /mongodb=([\d.]+)/.exec(b.dirs || ''); const mt = /mongot=([\d.]+)/.exec(b.dirs || '');
  const perDay = isDb && mg ? mongodPerDay * (1 + (mt ? Number(mt[1]) / Number(mg[1]) : 0)) : null;
  const head = 0.8 * b.disk_gb - b.used_gb;
  return { box: b.box, used_pct: b.used_pct, headroom_to_80_gb: Math.round(head), gb_per_day: perDay && Math.round(perDay * 100) / 100, days: perDay ? Math.round(head / perDay) : (head < 0 ? 'over 80 % now' : 'growth not measured') };
});

// ---- the set: oplog window, members, search indexes -------------------------------------------------------------
const c = await memberClient('sl-db-1');
const local = c.db('local');
const first = await local.collection('oplog.rs').find({}, { projection: { ts: 1 } }).sort({ $natural: 1 }).limit(1).maxTimeMS(60_000).next();
const last = await local.collection('oplog.rs').find({}, { projection: { ts: 1 } }).sort({ $natural: -1 }).limit(1).maxTimeMS(60_000).next();
out.oplog_window_hours = Math.round(((last.ts.high - first.ts.high) / 3600) * 10) / 10;
const rs = await c.db('admin').command({ replSetGetStatus: 1 });
out.members = rs.members.map((x) => ({ name: x.name.replace(/:\d+$/, '').replace(/^[\d.]+$/, 'member'), state: x.stateStr, lag_s: x.optimeDate && rs.members.find((p) => p.stateStr === 'PRIMARY') ? Math.round((rs.members.find((p) => p.stateStr === 'PRIMARY').optimeDate - x.optimeDate) / 1000) : null }));
out.search_indexes = [];
for (const coll of ['pages', 'books', 'entities', 'gallery_images', 'chapter_texts']) {
  try {
    const idx = await c.db('bookstore').collection(coll).aggregate([{ $listSearchIndexes: {} }], { maxTimeMS: 60_000 }).toArray();
    for (const i of idx) out.search_indexes.push({ coll, name: i.name, type: i.type || 'search', status: i.status, queryable: i.queryable, fields: Object.keys(i.latestDefinition?.mappings?.fields || {}).join(' ') || (i.latestDefinition?.mappings?.dynamic ? 'dynamic' : '') });
  } catch (e) { out.search_indexes.push({ coll, error: String(e.message).slice(0, 80) }); }
}
const mt = await sshRun('sl-db-1', 'sudo du -sxB1 /var/lib/mongot/* 2>/dev/null | sort -n | tail -8');
out.mongot_dirs = mt.trim().split('\n').map((l) => { const [b, p] = l.split(/\s+/); return { dir: p.replace('/var/lib/mongot/', ''), gb: GB(Number(b)) }; });

writeJson('5-6-reliability-search.json', out);
console.log('Boxes:'); console.log(table(out.boxes));
console.log('\nDays until / reaches 80 %:'); console.log(table(out.days_to_80));
console.log(`\nGrowth ${out.growth_window.from} → ${out.growth_window.to} (${out.growth_window.days} d), top by disk:`);
console.log(table(out.growth.slice(0, 15)));
console.log('\nBackup state:'); console.log(JSON.stringify(out.backup_state, null, 1));
console.log(`\nOplog window ${out.oplog_window_hours} h; members:`); console.log(table(out.members));
console.log('\nSearch indexes:'); console.log(table(out.search_indexes)); console.log(table(out.mongot_dirs));
await closeAll();
process.exit(0);
