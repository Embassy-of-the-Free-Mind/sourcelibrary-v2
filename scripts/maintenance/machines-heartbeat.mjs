#!/usr/bin/env node
/**
 * machines-heartbeat.mjs — the small heartbeat every machine in infrastructure/machines.json pushes (v3 #630 step 3).
 *
 * PRIOR ART: scripts/maintenance/work-board-push.mjs pushes each JOB box's jobs every 10 min but no load, memory or
 * disk; `claude-job.sh where` and the mesh's `health` verb print those for one job box when asked, and keep nothing;
 * infrastructure/mongo-selfhost/alarms/check.sh alarms on the database boxes' own conditions but pushes no reading
 * anyone else can see. The web boxes had nothing. This writes one `ops_reports` document per machine,
 * `machine:<canonical name>`, with the same fields wherever it came from.
 *
 * Two ways in, one probe (scripts/lib/machines.mjs PROBE: loadavg, nproc, meminfo, df /, uptime, hostname):
 *   --self --box <name>   this machine. Called by work-board-push.mjs on every job box (its 10-min cron), so the four
 *                         job boxes need no new cron line. On a GPU box it adds the `gpu` summary from
 *                         /var/log/sourcelibrary/gpu-use (scripts/gpu/gpu-sample.sh, scripts/lib/gpu-use.mjs).
 *   --ssh                 from main: every registry row with heartbeat "ssh-from-main" (the database and web boxes).
 *                         The address is looked up by the row's provider_id in the Hetzner Cloud API at run time
 *                         (HCLOUD_TOKEN), never stored in the repo. ssh as root with main's key, BatchMode, 8 s
 *                         connect timeout, the fixed probe only. A failed ssh writes ok:false with the error, so the
 *                         table says DOWN with the reason instead of going quiet.
 * Writes only ops_reports `machine:*` (readers: situation, /admin/work; neither acts on them). --dry-run prints.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/machines-heartbeat.mjs --ssh
 *   node --env-file=… scripts/maintenance/machines-heartbeat.mjs --self --box gex45 [--dry-run]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, canonicalName, parseProbe, heartbeatDoc, PROBE, HEARTBEAT_PREFIX } from '../lib/machines.mjs';
import { parseSamples, gpuSummary } from '../lib/gpu-use.mjs';

export const GPU_USE_DIR = process.env.GPU_USE_DIR || '/var/log/sourcelibrary/gpu-use';

/** The last 8 days of gpu-sample.sh lines on this box, summarised; null on a box without them. */
export function readGpuSummary(dir = GPU_USE_DIR, now = Date.now()) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.tsv$/.test(f)).sort().slice(-8);
  const samples = files.flatMap((f) => parseSamples(fs.readFileSync(path.join(dir, f), 'utf8')));
  return gpuSummary(samples, now);
}

/**
 * Tell the outside watcher (workers/outside-watch, v3 #2326 step 8) which boxes were seen alive. It runs at
 * Cloudflare and pages when no box, or main, has beaten for 30 minutes: the one alarm that does not live on main.
 * Settings OUTSIDE_WATCH_URL and OUTSIDE_WATCH_TOKEN from the environment, else OUTSIDE_WATCH_ENV_FILE
 * (default /root/.outside-watch.env, root only). Not configured: does nothing. Never throws, and is called BEFORE
 * any MongoDB write, so a database outage cannot silence the beat.
 */
export const OUTSIDE_WATCH_ENV_FILE = process.env.OUTSIDE_WATCH_ENV_FILE || '/root/.outside-watch.env';
export function outsideWatchSettings(env = process.env, file = OUTSIDE_WATCH_ENV_FILE) {
  let url = env.OUTSIDE_WATCH_URL || '', token = env.OUTSIDE_WATCH_TOKEN || '';
  if ((!url || !token) && fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?(OUTSIDE_WATCH_URL|OUTSIDE_WATCH_TOKEN)=(.*)$/);
      if (!m) continue;
      const v = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
      if (m[1] === 'OUTSIDE_WATCH_URL') url ||= v; else token ||= v;
    }
  }
  return url && token ? { url, token } : null;
}
export async function outsideBeat(boxes, { settings = outsideWatchSettings(), f = fetch } = {}) {
  if (!settings || !boxes.length) return null;
  try {
    const r = await f(new URL('/beat', settings.url), {
      method: 'POST', headers: { Authorization: `Bearer ${settings.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ boxes }), signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) console.log(`[machines-heartbeat] outside watch beat: HTTP ${r.status}`);
    return r.status;
  } catch (e) {
    console.log(`[machines-heartbeat] outside watch beat failed: ${e.message}`);
    return null;
  }
}

async function upsert(db, doc) {
  const { _id, ...rest } = doc;
  await db.collection('ops_reports').replaceOne({ _id }, rest, { upsert: true });
}

/**
 * This machine's heartbeat, for work-board-push.mjs (`box` is its --box value, e.g. "hetzner") or the CLI.
 * Never throws: a heartbeat that fails must not stop the work-board push that carries it.
 */
export async function pushSelfHeartbeat(db, box, { dry = false, reg = null } = {}) {
  try {
    reg ??= loadRegistry();
    const name = canonicalName(reg, box);
    const prev = db ? await db.collection('ops_reports').findOne({ _id: `${HEARTBEAT_PREFIX}${name}` }, { projection: { busy_at: 1, last_ok_at: 1 } }).catch(() => null) : null;
    const probe = parseProbe(execFileSync('bash', ['-c', PROBE], { encoding: 'utf8', timeout: 20_000 }));
    const gpu = readGpuSummary();
    const doc = heartbeatDoc({ name, via: 'self', probe, prev, extra: gpu ? { gpu } : {} });
    if (dry || !db) { console.log(JSON.stringify(doc, null, 2)); return doc; }
    await outsideBeat([name]);
    await upsert(db, doc);
    console.log(`[machines-heartbeat] ${doc.at.toISOString()} ${doc._id}: load ${probe.load5}/${probe.cores}, disk ${probe.disk_root_pct}%${gpu?.h24 ? `, gpu 24h held ${Math.round(gpu.h24.held_share * 100)}%` : ''}`);
    return doc;
  } catch (e) {
    console.log(`[machines-heartbeat] self heartbeat failed: ${e.message}`);
    return null;
  }
}

/** Hetzner Cloud server id → public IPv4, read now; nothing is stored. */
export async function hetznerAddresses() {
  const tok = process.env.HCLOUD_TOKEN;
  if (!tok) throw new Error('HCLOUD_TOKEN not set (/root/.hcloud.env)');
  const r = await fetch('https://api.hetzner.cloud/v1/servers?per_page=50', { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Hetzner API ${r.status}`);
  return new Map(((await r.json()).servers || []).map((s) => [String(s.id), s.public_net?.ipv4?.ip ?? null]));
}

function sshProbe(addr) {
  return execFileSync('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', `root@${addr}`, PROBE], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function pushSsh(db, { dry }) {
  const reg = loadRegistry();
  const rows = reg.machines.filter((m) => m.heartbeat === 'ssh-from-main');
  let addrs = new Map(), addrErr = null;
  try { addrs = await hetznerAddresses(); } catch (e) { addrErr = e.message; }
  let failed = 0;
  const alive = [];
  const self = canonicalName(reg, os.hostname());
  // main is alive now: say so before the probes, which can take minutes (the cron kills the run at 4 min)
  if (!dry) await outsideBeat([self]);
  try {
    for (const m of rows) {
      const prev = db ? await db.collection('ops_reports').findOne({ _id: `${HEARTBEAT_PREFIX}${m.name}` }).catch(() => null) : null;
      let probe = null, error = null;
      const addr = addrs.get(String(m.provider_id));
      if (!addr) error = addrErr ? `address lookup failed: ${addrErr}` : 'the Hetzner API lists no server with this id';
      else {
        try { probe = parseProbe(sshProbe(addr)); } catch (e) { error = `ssh: ${String(e.stderr || e.message).trim().split('\n').pop()}`.replaceAll(addr, '<addr>'); }
      }
      if (probe && probe.hostname !== m.provider_name) { error = `answered as ${probe.hostname}, expected ${m.provider_name}`; probe = null; }
      const doc = heartbeatDoc({ name: m.name, via: 'ssh-from-main', probe, prev, error });
      if (!doc.ok) failed++; else alive.push(m.name);
      console.log(`[machines-heartbeat] ${m.name}: ${doc.ok ? `load ${doc.load5}/${doc.cores}, mem ${doc.mem_avail_mb}/${doc.mem_total_mb} MB free, disk ${doc.disk_root_pct}%${doc.disk_db_pct != null ? `, database disk ${doc.disk_db_mount} ${doc.disk_db_pct}%` : ''}` : `FAILED ${doc.error}`}`);
      if (dry || !db) continue;
      await upsert(db, doc);
    }
  } finally {
    // this run is on main (crontab.production): main itself, and every box it reached, even if a write failed
    if (!dry) await outsideBeat([self, ...alive]);
  }
  return failed;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const dry = argv.includes('--dry-run');
  let client = null, db = null, mongoDown = false;
  if (!dry) {
    if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not set: node --env-file=…/.env.production.local'); process.exit(2); }
    const { MongoClient } = await import('mongodb');
    client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
    try {
      await client.connect();
      db = client.db('bookstore');
    } catch (e) {
      // --ssh still probes and tells the outside watcher (nothing is stored); the run exits 1
      if (!argv.includes('--ssh')) throw e;
      console.log(`[machines-heartbeat] MongoDB unreachable (${e.message}): probing anyway, nothing stored`);
      mongoDown = true;
    }
  }
  try {
    if (argv.includes('--ssh')) return ((await pushSsh(db, { dry })) || mongoDown) ? 1 : 0;
    if (argv.includes('--self')) {
      const box = arg('--box');
      if (!box) { console.error('--self needs --box <name>'); return 2; }
      return (await pushSelfHeartbeat(db, box, { dry })) ? 0 : 1;
    }
    console.error('usage: machines-heartbeat.mjs --ssh | --self --box <name> [--dry-run]');
    return 2;
  } finally { await client?.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((c) => process.exit(c)).catch((e) => { console.error(`[machines-heartbeat] FAILED: ${e.stack || e}`); process.exit(1); });
}
