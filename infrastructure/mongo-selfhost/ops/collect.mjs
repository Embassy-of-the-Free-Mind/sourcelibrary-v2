#!/usr/bin/env node
/**
 * History for the database page (v3 #833 item 1): every 5 minutes, read each member of the self-hosted
 * MongoDB set and keep one small row. Atlas drew charts for weeks back; since the switch (#346) we had
 * thresholds (alarms/check.sh) and a moment's values (ops/health.sh), and could not answer "when did
 * connections start climbing" or "is the disk growing 1 GB a day or 5".
 *
 * Runs ON MAIN, from its crontab (the live crontab is the source of truth):
 *   every 5 min: cd /root/sourcelibrary && [ -f infrastructure/mongo-selfhost/ops/collect.mjs ] && \
 *     SL_DB_SERVERS=<file> flock -n /tmp/sl-db-metrics.lock node --env-file=.env.production.local \
 *     infrastructure/mongo-selfhost/ops/collect.mjs >> /var/log/sourcelibrary/db-metrics.log 2>&1
 *
 * What one run does:
 *   1. sends ops/metrics.sh to every member over ssh, all at once (nothing is installed on a member);
 *   2. appends the row to a file on main, <DB_METRICS_DIR>/YYYY-MM-DD.jsonl, kept 90 days;
 *   3. inserts the same row into Mongo `db_metrics` (TTL 90 days), which the page reads.
 * The file comes first and does not depend on the database: when the set is down the row still records
 * which members answered, and the gap in `db_metrics` is itself the evidence.
 *
 * A member that does not answer is recorded as { reachable: false }. This pages nobody: paging is
 * alarms/check.sh on the members and alarms/watch-members.sh on main. Read-only on the members.
 *
 *   SL_DB_SERVERS=<file of "<member> <ssh address>" lines>   required; addresses are never printed
 *   --dry        print the row, write nothing
 *   exit 0 = row stored in both places · 1 = stored in the file only (Mongo refused) · 2 = nothing stored
 *
 * PRIOR ART: alarms/watch-members.sh reads each member's alarm timer hourly over the same ssh path and
 * keeps nothing; scripts/analytics/snapshot-library-dashboard.mjs snapshots library counts, not the
 * database's own health. No existing collection holds a time series of server metrics.
 */
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, appendFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes('--dry');
const DIR = process.env.DB_METRICS_DIR || '/var/log/sourcelibrary/db-metrics';
const KEEP_DAYS = 90;
const COLLECTION = 'db_metrics';
const stamp = () => new Date().toISOString().slice(0, 19) + 'Z';

const serversFile = process.env.SL_DB_SERVERS;
if (!serversFile) { console.error(`${stamp()} FAILED: SL_DB_SERVERS=<file of "<member> <ssh address>" lines> is required`); process.exit(2); }
const members = readFileSync(serversFile, 'utf8').split('\n').map((l) => l.trim().split(/\s+/))
  .filter(([m, a]) => /^sl-db-\d+$/.test(m || '') && a).map(([member, address]) => ({ member, address }));
if (!members.length) { console.error(`${stamp()} FAILED: no sl-db-N member in the servers file`); process.exit(2); }
const script = readFileSync(join(HERE, 'metrics.sh'));

/** Run metrics.sh on one member. Never rejects; never returns or logs the address. */
function read({ member, address }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', `root@${address}`, 'bash -s'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const kill = setTimeout(() => p.kill('SIGKILL'), 90_000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => {});
    p.on('close', () => {
      clearTimeout(kill);
      const row = { member, reachable: false, ms: Date.now() - t0 };
      for (const line of out.split('\n')) {
        const m = /^(BOX|MONGO) (\{.*\})$/.exec(line);
        if (!m) continue;
        try { row[m[1].toLowerCase()] = JSON.parse(m[2]); row.reachable = true; } catch { /* a cut line: leave the part out */ }
      }
      resolve(row);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(script);
  });
}

const at = new Date();
const sample = { v: 1, at, members: await Promise.all(members.map(read)) };
const answered = sample.members.filter((m) => m.reachable).length;
if (DRY) { console.log(JSON.stringify(sample, null, 1)); process.exit(0); }

let filed = false;
try {
  mkdirSync(DIR, { recursive: true });
  const today = join(DIR, `${at.toISOString().slice(0, 10)}.jsonl`);
  const newDay = !existsSync(today);
  appendFileSync(today, JSON.stringify(sample) + '\n');
  filed = true;
  if (newDay) { // once a day: drop this script's own files past the keep window
    const cutoff = new Date(at.getTime() - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
    for (const f of readdirSync(DIR)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cutoff) unlinkSync(join(DIR, f));
  }
} catch (e) { console.error(`${stamp()} file not written: ${e.code || e.message}`); }

let stored = false, why = '';
const uri = process.env.MONGODB_URI || process.env.MONGODB_URL;
if (!uri) why = 'no MONGODB_URI';
else {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, appName: 'db-metrics-collector' });
  try {
    await client.connect();
    const col = client.db(process.env.DB_NAME || 'bookstore').collection(COLLECTION);
    // The TTL index is this collection's only rule; asking for it again is a no-op once it exists.
    await col.createIndex({ at: 1 }, { name: 'db_metrics_ttl_90d', expireAfterSeconds: KEEP_DAYS * 86400 });
    await col.insertOne(sample);
    stored = true;
  } catch (e) { why = String(e.codeName || e.name || 'error'); } finally { await client.close().catch(() => {}); }
}
console.log(`${stamp()} ${stored && filed ? 'ok' : 'PARTIAL'}: ${answered}/${members.length} members answered; file ${filed ? 'written' : 'NOT written'}; mongo ${stored ? 'stored' : `NOT stored (${why})`}`);
process.exit(stored && filed ? 0 : filed || stored ? 1 : 2);
