#!/usr/bin/env node
/**
 * data-registry-check.mjs — is infrastructure/data-registry.json true? (v3 #716 step 2). Daily on main.
 *
 * PRIOR ART: scripts/maintenance/machines-check.mjs is the same check for machines (registry against the providers'
 * lists, one alarm, one ops_reports document), and this copies it. scripts/workers/lib/mongo-collection-counts.mjs
 * lists the collections for the backup but compares them with nothing; infrastructure/mongo-selfhost/backup/
 * restore-test.sh checks a restore against the backup's manifest, not against what the code expects to exist.
 *
 * Reads, metadata only ($0, no document or row is read):
 *   MongoDB   on our set's HIDDEN member sl-db-1, over ssh from main (address looked up in the Hetzner Cloud API by
 *             the provider_id in infrastructure/machines.json, never stored): a fixed mongosh script, signed in as
 *             the read-only `monitor` user with the password file on that box, lists `bookstore`'s collections with
 *             $collStats storageStats (count, sizes), and reads the restore-test and backup state files there.
 *             If the ssh fails, the app's MONGODB_URI is asked for the same list (listCollections + $collStats), and
 *             the restore test is "not read".
 *   Postgres  SUPABASE_DB_URL (scripts/lib/pg-client.mjs): pg_class for the public schema (tables, partitioned
 *             tables, materialized views; partitions are their parent's), reltuples and pg_total_relation_size.
 * Writes: ops_reports `data-registry:truth` (what each database listed, the verdict, the sizes snapshot the page at
 * /admin/system-map draws, the four scorecard lines) and, on a mismatch, ONE ntfy alarm naming every unregistered
 * collection or table and every gone row. It never creates, drops, renames or changes anything in either database.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/data-registry-check.mjs
 *     [--dry-run]            print the verdict and the alarm it would send; write and send nothing
 *     [--registry=<file>]    check another registry file (a planted registry never overwrites the page's document)
 *     [--observed=<file>]    use a saved { mongo, postgres } listing instead of reading the databases (the planted-
 *                            row proof on #716 runs this way, with no database touched)
 *     [--no-alarm]
 * Exit: 0 matches, 3 mismatch, 1 the check itself failed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, truthCheck, truthAlarm, unreadAlarm, sizesSnapshot, scorecard, registryCounts, TRUTH_DOC_ID, REGISTRY_PATH } from '../lib/data-registry.mjs';
import { loadRegistry as loadMachines } from '../lib/machines.mjs';

const HIDDEN = 'sl-db-1';
const T = (ms) => AbortSignal.timeout(ms);

/** The fixed script run on the hidden member: metadata and two state files, printed as one JSON line. Sizes are
 *  64-bit Longs in mongosh, which `+` would join as strings: every number goes through Number() first. */
export const MONGO_META_JS = `
db.getSiblingDB('admin').auth('monitor', fs.readFileSync('/etc/sl-mongo/monitor.pw', 'utf8').trim());
const d = db.getSiblingDB('bookstore'); const items = [];
for (const c of d.getCollectionInfos()) {
  if (c.name.startsWith('system.')) continue;
  const r = { name: c.name, type: c.type };
  if (c.type === 'collection') {
    try { const s = d.getCollection(c.name).aggregate([{ $collStats: { storageStats: {} } }]).toArray()[0].storageStats;
      r.count = Number(s.count); r.bytes = Number(s.storageSize) + Number(s.totalIndexSize); r.data_bytes = Number(s.size); } catch (e) { r.error = String(e.message).slice(0, 120); }
  }
  items.push(r);
}
const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
print(JSON.stringify({ member: rs.status().members.find((m) => m.self).stateStr, items,
  restore_test: rd('/var/lib/sl-backup/restore-test.json'), last_backup: rd('/var/lib/sl-backup/last-backup.json') }));
`;

async function mongoHidden() {
  const { hetznerAddresses } = await import('./machines-heartbeat.mjs');
  const row = loadMachines().machines.find((m) => m.name === HIDDEN);
  const addr = (await hetznerAddresses()).get(String(row?.provider_id));
  if (!addr) throw new Error(`the Hetzner API lists no server for ${HIDDEN}`);
  try {
    const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', `root@${addr}`,
      'timeout 150 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true" --file /dev/stdin'],
    { input: MONGO_META_JS, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    const j = JSON.parse(out.trim().split('\n').pop());
    return { readable: true, source: `${HIDDEN} (hidden member, ${j.member})`, items: j.items, restore_test: j.restore_test, last_backup: j.last_backup };
  } catch (e) {
    throw new Error(`ssh ${HIDDEN}: ${String(e.stderr || e.message).replaceAll(addr, '<addr>').trim().split('\n').slice(-2).join(' | ')}`);
  }
}

async function mongoPrimary() {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000, readPreference: 'secondaryPreferred' });
  await client.connect();
  try {
    const d = client.db('bookstore');
    const items = [];
    for (const c of await d.listCollections({}, { nameOnly: false }).toArray()) {
      if (c.name.startsWith('system.')) continue;
      const r = { name: c.name, type: c.type };
      if (c.type === 'collection') {
        try { const [s] = await d.collection(c.name).aggregate([{ $collStats: { storageStats: {} } }], { maxTimeMS: 30_000 }).toArray(); r.count = Number(s.storageStats.count); r.bytes = Number(s.storageStats.storageSize) + Number(s.storageStats.totalIndexSize); } catch (e) { r.error = String(e.message).slice(0, 120); }
      }
      items.push(r);
    }
    return { readable: true, source: 'app connection (MONGODB_URI, secondary preferred): the hidden member could not be read', items };
  } finally { await client.close(); }
}

async function readMongo() {
  let hiddenErr = null;
  try { return await mongoHidden(); } catch (e) { hiddenErr = e.message; }
  if (!process.env.MONGODB_URI) return { readable: false, error: `${hiddenErr}; and MONGODB_URI is not set` };
  try { const o = await mongoPrimary(); o.hidden_error = hiddenErr; return o; } catch (e) { return { readable: false, error: `${hiddenErr}; app connection: ${e.message}` }; }
}

export const PG_META_SQL = `
  select c.relname as name, case c.relkind when 'r' then 'table' when 'p' then 'partitioned' when 'm' then 'matview' end as type,
         greatest(c.reltuples, 0)::bigint as count, pg_total_relation_size(c.oid) as bytes
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'm') and not c.relispartition
   order by 1`;

async function readPostgres() {
  const { newPgClient, hasSupabaseDbUrl } = await import('../lib/pg-client.mjs');
  if (!hasSupabaseDbUrl()) return { readable: false, error: 'SUPABASE_DB_URL is not set' };
  // The pooler refuses statement_timeout as a startup parameter, so it is set on the session.
  const c = newPgClient({ connectionTimeoutMillis: 20_000 });
  try {
    await c.connect();
    await c.query("set statement_timeout = '60s'");
    const { rows } = await c.query(PG_META_SQL);
    return { readable: true, source: 'SUPABASE_DB_URL (pg_class metadata)', items: rows.map((r) => ({ name: r.name, type: r.type, count: Number(r.count), bytes: Number(r.bytes) })) };
  } catch (e) { return { readable: false, error: `Postgres: ${e.message}` }; } finally { await c.end().catch(() => {}); }
}

/** The restore tests the scorecard counts: Mongo's from the hidden member, Postgres's from the registry. */
export function restoreTests(reg, mongo) {
  const t = mongo?.restore_test;
  const list = (label) => String(t?.note || '').match(new RegExp(`${label}: ([^;]+)`))?.[1]?.split(/,\s*/).map((s) => s.replace(/^bookstore\./, '').trim()) ?? [];
  const left = [...list('left out as ephemeral'), ...list('not dumped')];
  return {
    mongo: t ? { at: t.at, ok: Boolean(t.ok), scope: t.scope ?? null, left_out: left, source: `${HIDDEN} /var/lib/sl-backup/restore-test.json` } : null,
    postgres: reg.backups?.postgres?.last_restore_test ?? null,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
  const dry = argv.includes('--dry-run');
  const file = arg('registry') ? path.resolve(arg('registry')) : REGISTRY_PATH;
  const reg = loadRegistry(file);
  const observed = arg('observed') ? JSON.parse(fs.readFileSync(arg('observed'), 'utf8')) : Object.fromEntries(await Promise.all([['mongo', readMongo()], ['postgres', readPostgres()]].map(async ([k, p]) => [k, await p])));
  const result = truthCheck(reg, observed);
  const mismatch = truthAlarm(result), unread = unreadAlarm(result);
  const alarm = mismatch && unread ? { ...mismatch, message: `${mismatch.message} Also: ${unread.message}` } : (mismatch ?? unread);
  const now = new Date();
  const tests = restoreTests(reg, observed.mongo);
  const card = scorecard(reg, { tests, now: now.getTime() });

  console.log(`[data-registry-check] ${now.toISOString()} registry ${path.relative(process.cwd(), file) || file}: ${reg.rows.length} rows`);
  for (const [e, o] of Object.entries(observed)) console.log(`  ${e.padEnd(9)} ${o.readable ? `${o.items.length} listed, from ${o.source}` : `NOT READ: ${o.error}`}`);
  console.log(`  matched ${result.matched} · unregistered ${result.unregistered.length} · gone ${result.gone.length} · engines not read ${result.unverifiable.length}`);
  for (const u of result.unregistered) console.log(`  UNREGISTERED ${u.engine} ${u.name} (${u.type ?? '?'}, ${u.count ?? '?'} rows)`);
  for (const g of result.gone) console.log(`  GONE         ${g.engine} ${g.name}`);
  for (const l of card) console.log(`  ${l.word.padEnd(10)} ${l.n} of ${l.m}: ${l.line} (${l.detail})`);
  if (alarm) console.log(`  ALARM: ${alarm.title}: ${alarm.message}`);

  if (dry) { console.log('  (dry run: nothing written or sent)'); return alarm ? 3 : 0; }
  // A planted registry or listing is a test, not the truth: it never overwrites the document the page reads.
  if (file === REGISTRY_PATH && !arg('observed')) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
    await client.connect();
    try {
      const strip = (o) => (o.readable ? { readable: true, source: o.source, listed: o.items.length, hidden_error: o.hidden_error ?? null } : { readable: false, error: o.error });
      const doc = {
        type: 'data-registry-truth', at: now, host: os.hostname(), generated_by: 'scripts/maintenance/data-registry-check.mjs',
        observed: { mongo: strip(observed.mongo), postgres: strip(observed.postgres) },
        result, sizes: sizesSnapshot(observed), restore_tests: tests, scorecard: card, counts: registryCounts(reg),
        last_backup: observed.mongo?.last_backup ?? null,
      };
      await client.db('bookstore').collection('ops_reports').replaceOne({ _id: TRUTH_DOC_ID }, doc, { upsert: true });
      console.log(`  wrote ops_reports ${TRUTH_DOC_ID}`);
    } finally { await client.close(); }
  }
  // A planted registry or listing is a test: it never pages anyone either.
  if (alarm && !argv.includes('--no-alarm') && file === REGISTRY_PATH && !arg('observed')) {
    const { ntfyFetch, ntfyUrl } = await import('../lib/ntfy-send.mjs');
    const res = await ntfyFetch(ntfyUrl(), { method: 'POST', body: alarm.message, headers: { Title: alarm.title, Priority: alarm.priority, Tags: 'card_index' }, signal: T(15_000) });
    console.log(`  alarm sent: ntfy ${res.status}`);
  }
  return alarm ? 3 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => { console.error(`[data-registry-check] FAILED: ${e.stack || e}`); process.exit(1); });
}
