#!/usr/bin/env node
/**
 * Hourly slow operations of the self-hosted MongoDB set, one dot each, for the scatter on /platform/admin/database
 * (v3 #1469): what Atlas's Query Profiler drew. The daily digest (ops/slow-digest.mjs) adds a day up by shape; this
 * keeps single operations, so the page can show WHEN the slow ones cluster and which collection and caller they are.
 *
 * Runs ON MAIN, from its crontab, a few minutes past every hour, for the hour before:
 *   cd /root/sourcelibrary && SL_DB_SERVERS=<file> flock -n /tmp/sl-db-slow-points.lock timeout 1500 \
 *     node --env-file=.env.production.local infrastructure/mongo-selfhost/ops/slow-points.mjs
 *
 * What one run does, for one UTC hour (default: the hour before the current one):
 *   1. sends ops/slowlog.mjs + ops/slowlog.sh with HOUR= to every member over ssh, all at once. The member greps the
 *      day's log and reduces each "Slow query" line to its shape, caller and plan; values never leave the member.
 *      Each member returns its slowest 200 operations of the hour and a uniform random 100.
 *   2. merges them (slow-merge.mjs mergePoints): the 200 slowest of the set plus a random 100 shared by the members
 *      in proportion to their slow operations, with a dictionary of the shapes and callers they use; a shape that
 *      looks like it holds a value is withheld (privacyFaults, as in the daily digest);
 *   3. upserts the hour's one row into Mongo `db_slow_ops` (unique `hour`, TTL 14 days on `at`), which the page reads.
 * Read-only on the members. Pages nobody and files nothing: the daily digest owns the alarm.
 *
 *   SL_DB_SERVERS=<file of "<member> <ssh address>" lines>   required; addresses are never printed
 *   --hour YYYY-MM-DDTHH   the hour to read (default: the last complete hour)
 *   --dry                  print the summary, write nothing
 *   exit 0 = stored · 2 = nothing stored (no member answered, or Mongo refused)
 *
 * PRIOR ART: ops/slow-digest.mjs (same ssh path and parser, one row per DAY grouped by shape, no single operations;
 *   its `read` is the model for this one's); ops/collect.mjs (numbers every 5 min).
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergePoints } from './slow-merge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const DRY = args.includes('--dry');
const KEEP_DAYS = 14;
const COLLECTION = 'db_slow_ops';
const stamp = () => new Date().toISOString().slice(0, 19) + 'Z';
const die = (m) => { console.error(`${stamp()} FAILED: ${m}`); process.exit(2); };

const hour = opt('--hour') || new Date(Date.now() - 3600e3).toISOString().slice(0, 13);
if (!/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(hour)) die('--hour YYYY-MM-DDTHH');
const day = hour.slice(0, 10);
const serversFile = process.env.SL_DB_SERVERS;
if (!serversFile) die('SL_DB_SERVERS=<file of "<member> <ssh address>" lines> is required');
const members = readFileSync(serversFile, 'utf8').split('\n').map((l) => l.trim().split(/\s+/))
  .filter(([m, a]) => /^sl-db-\d+$/.test(m || '') && a).map(([member, address]) => ({ member, address }));
if (!members.length) die('no sl-db-N member in the servers file');

const js = readFileSync(join(HERE, 'slowlog.mjs'), 'utf8');
if (js.includes('__SLOWLOG_JS__')) die('slowlog.mjs contains the heredoc marker');
const script = `DAY=${day}\nHOUR=${hour}\nSLOWLOG_JS=$(cat <<'__SLOWLOG_JS__'\n${js}\n__SLOWLOG_JS__\n)\nexport DAY HOUR SLOWLOG_JS\n${readFileSync(join(HERE, 'slowlog.sh'), 'utf8')}`;

/** Run slowlog.sh for the hour on one member. Never rejects; never returns or logs the address. */
function read({ member, address }) {
  return new Promise((resolve) => {
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', `root@${address}`, 'bash -s'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const kill = setTimeout(() => p.kill('SIGKILL'), 20 * 60_000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => {});
    p.on('close', () => {
      clearTimeout(kill);
      const row = { member, reachable: false };
      for (const line of out.split('\n')) {
        const m = /^(FILES|SLOW) (\{.*\})$/.exec(line);
        if (!m) continue;
        try { row[m[1].toLowerCase()] = JSON.parse(m[2]); row.reachable = true; } catch { row.slow = { error: 'cut line' }; }
      }
      resolve(row);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(script);
  });
}

const t0 = Date.now();
const got = await Promise.all(members.map(read));
const merged = mergePoints(got);
const answered = merged.read;
const at = new Date(Date.parse(`${hour}:00:00Z`));
const row = { v: 1, hour, at, ran_at: new Date(), ...merged };
console.log(`${stamp()} ${hour}: ${answered}/${members.length} members answered in ${Math.round((Date.now() - t0) / 1000)} s; ${merged.slow} slow operations, ${merged.points.length} kept, ${merged.shapes.length} shapes, ${merged.privacy_faults} privacy faults`
  + merged.members.map((m) => `; ${m.member} ${m.reachable ? (m.slow ?? m.error) : 'did not answer'}`).join(''));
if (DRY) process.exit(answered ? 0 : 2);
// A row with no member read would replace a good earlier run of the same hour with an empty one: store nothing.
if (!answered) die('no member returned the hour; nothing stored');

const uri = process.env.MONGODB_URI || process.env.MONGODB_URL;
if (!uri) die('no MONGODB_URI');
const { MongoClient } = await import('mongodb');
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, appName: 'db-slow-points' });
try {
  await client.connect();
  const col = client.db(process.env.DB_NAME || 'bookstore').collection(COLLECTION);
  await col.createIndex({ at: 1 }, { name: 'db_slow_ops_ttl_14d', expireAfterSeconds: KEEP_DAYS * 86400 });
  await col.createIndex({ hour: -1 }, { name: 'hour_unique', unique: true });
  await col.replaceOne({ hour }, row, { upsert: true });
  console.log(`${stamp()} ok: stored ${hour}`);
} catch (e) {
  die(`mongo NOT stored (${String(e.codeName || e.name || 'error')})`);
} finally { await client.close().catch(() => {}); }
