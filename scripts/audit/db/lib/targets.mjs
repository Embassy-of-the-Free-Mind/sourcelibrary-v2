/**
 * targets.mjs — where the database audit reads from (v3 #704). Read only, every query time-limited.
 *
 * PRIOR ART: scripts/maintenance/machines-heartbeat.mjs — looks up the db boxes' addresses from the Hetzner
 *   API at run time and ssh's a fixed probe; it opens no database connection. scripts/audit/atlas-egress-sample.mjs
 *   — connects to Atlas members one by one for $currentOp; reused here as the member walk. Nothing in
 *   scripts/ opened a connection to our own set's hidden member or to the Postgres rehearsal copy.
 *
 * Targets
 *   hidden      our set's hidden member sl-db-1 (Helsinki). An ssh tunnel from main to its loopback port, signed
 *               in as the read-only `monitor` user (clusterMonitor, read `bookstore` and `local`). The password is
 *               read over ssh into memory and never printed, written or put in argv. No reader is served from
 *               this member, so heavy reads (scans, samples, the oplog) go here.
 *   member:<n>  the same tunnel to sl-db-2 / sl-db-3 (metadata only: their own $indexStats and serverStatus).
 *   atlas       MONGODB_URI (production). Metadata only: $collStats sizes, and $currentOp of our own user.
 *   supabase    SUPABASE_DB_URL. Catalogue and statistics views only (pg_class, pg_stat_*, cron.*).
 *   pg-rehearsal  the restored copy on sl-web-1, run as `psql` over ssh on that box (localhost there).
 *
 * Needs: node --env-file=/root/sourcelibrary/.env.production.local, and /root/.hcloud.env (HCLOUD_TOKEN) on main.
 * No address, port or password is printed by anything here; errors have the address replaced by <addr>.
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { dirname } from 'node:path';
import { MongoClient } from 'mongodb';
import { newPgClient } from '../../../lib/pg-client.mjs';

export const MAX_MS = Number(process.env.AUDIT_MAX_MS || 600_000); // every Mongo query carries maxTimeMS
export const PG_TIMEOUT = process.env.AUDIT_PG_TIMEOUT || '60s';

let addrCache = null;
export async function boxAddress(name) {
  if (!addrCache) {
    let tok = process.env.HCLOUD_TOKEN;
    if (!tok) {
      try { tok = readFileSync('/root/.hcloud.env', 'utf8').match(/HCLOUD_TOKEN=["']?([^"'\n]+)/)?.[1]; } catch { /* below */ }
    }
    if (!tok) throw new Error('HCLOUD_TOKEN not set (/root/.hcloud.env)');
    const r = await fetch('https://api.hetzner.cloud/v1/servers?per_page=50', { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`hetzner api ${r.status}`);
    addrCache = new Map(((await r.json()).servers || []).map((s) => [s.name, s.public_net?.ipv4?.ip]));
  }
  const a = addrCache.get(name);
  if (!a) throw new Error(`no address for ${name}`);
  return a;
}

const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15'];

/** Run a command on a box; stdout as a string. The address never reaches a message. */
export async function sshRun(box, cmd, { timeoutMs = 120_000, input } = {}) {
  const addr = await boxAddress(box);
  try {
    return execFileSync('ssh', [...(input == null ? ['-n'] : []), ...SSH_OPTS, `root@${addr}`, cmd], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 512 * 1024 * 1024, input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  } catch (e) {
    throw new Error(`ssh ${box}: ${String(e.stderr || e.message).replaceAll(addr, '<addr>').trim().split('\n').slice(-3).join(' | ')}`);
  }
}

function freePort() {
  return new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}

const tunnels = [];
async function tunnel(box, remotePort = 27017) {
  const addr = await boxAddress(box);
  const port = await freePort();
  const p = spawn('ssh', ['-N', ...SSH_OPTS, '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:${remotePort}`, `root@${addr}`], { stdio: 'ignore' });
  tunnels.push(p);
  for (let i = 0; i < 40; i++) { // wait until the forward accepts
    await new Promise((r) => setTimeout(r, 250));
    const ok = await new Promise((res) => { const s = connect(port, '127.0.0.1', () => { s.end(); res(true); }); s.on('error', () => res(false)); });
    if (ok) return port;
  }
  throw new Error(`tunnel to ${box} did not open`);
}

const clients = [];
/** A MongoClient on our own set's member, as `monitor`, directConnection (it is a hidden member: no discovery). */
export async function memberClient(box = 'sl-db-1') {
  const pw = (await sshRun(box, 'cat /etc/sl-mongo/monitor.pw')).trim();
  const port = await tunnel(box);
  const c = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true&authSource=admin&readPreference=secondaryPreferred`, {
    auth: { username: 'monitor', password: pw }, appName: 'db-audit-704', serverSelectionTimeoutMS: 20_000, socketTimeoutMS: MAX_MS + 60_000,
  });
  await c.connect();
  clients.push(c);
  return c;
}

/** The member's URI through a fresh tunnel, as `monitor` (for handing to a reused script as MONGODB_URI; never print it). */
export async function memberUri(box = 'sl-db-1') {
  const pw = (await sshRun(box, 'cat /etc/sl-mongo/monitor.pw')).trim();
  const port = await tunnel(box);
  return `mongodb://monitor:${encodeURIComponent(pw)}@127.0.0.1:${port}/?directConnection=true&authSource=admin&readPreference=secondaryPreferred&appName=db-audit-704`;
}

/** Atlas, as the app user (readWriteAnyDatabase: no serverStatus, $indexStats or $queryStats). */
export async function atlasClient({ direct } = {}) {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI unset (run with --env-file=/root/sourcelibrary/.env.production.local)');
  const c = new MongoClient(process.env.MONGODB_URI, { appName: 'db-audit-704', readPreference: 'secondaryPreferred', serverSelectionTimeoutMS: 20_000, ...(direct || {}) });
  await c.connect();
  clients.push(c);
  return c;
}

/** One client per Atlas member (directConnection), as atlas-egress-sample.mjs walks them. */
export async function atlasMembers() {
  const base = await atlasClient();
  const hello = await base.db('admin').command({ hello: 1 });
  const hosts = [...(hello.hosts || []), ...(hello.passives || [])];
  const u = new URL(process.env.MONGODB_URI.replace('mongodb+srv://', 'https://'));
  const out = [];
  for (const h of hosts) {
    const uri = `mongodb://${encodeURIComponent(decodeURIComponent(u.username))}:${encodeURIComponent(decodeURIComponent(u.password))}@${h}/?tls=true&authSource=admin&directConnection=true`;
    const c = new MongoClient(uri, { appName: 'db-audit-704', serverSelectionTimeoutMS: 20_000 });
    await c.connect();
    clients.push(c);
    const me = await c.db('admin').command({ hello: 1 });
    out.push({ label: memberLabel(h), primary: !!me.isWritablePrimary, client: c });
  }
  return out;
}
/** "shard-00-01" from an Atlas host name: names the member without its cluster address. */
export function memberLabel(h) { return (h.match(/shard-\d+-\d+/) || ['member'])[0]; }

export async function supabaseClient() {
  const c = newPgClient({ direct: true, statement_timeout: 60_000, query_timeout: 90_000, application_name: 'db-audit-704' });
  await c.connect();
  await c.query(`set statement_timeout = '${PG_TIMEOUT}'; set default_transaction_read_only = on`);
  clients.push({ close: () => c.end() });
  return c;
}

/**
 * Run read-only SQL on the rehearsal copy on sl-web-1 (as postgres, over ssh); rows as objects.
 * The box was deleted on 2026-11-30 (v3#1385) and the copy went with it: this now fails at once with that reason, and
 * 1-6-postgres.mjs records it as `rehearsal.error`. The numbers it gave are in infrastructure/db-audit/2026-11-baseline.md.
 */
export async function rehearsalQuery() {
  throw new Error('the Postgres rehearsal copy is gone: sl-web-1 was deleted on 2026-11-30 (v3#1385); run with --no-rehearsal');
}

export async function closeAll() {
  for (const c of clients) { try { await c.close(); } catch { /* closing */ } }
  for (const t of tunnels) { try { t.kill(); } catch { /* gone */ } }
}

// ---- output -----------------------------------------------------------------------------------
export function arg(k, d) { const i = process.argv.indexOf(`--${k}`); if (i < 0) return d; const v = process.argv[i + 1]; return v && !v.startsWith('--') ? v : true; }
export const OUT_DIR = arg('out', process.env.JOB_SCRATCH ? `${process.env.JOB_SCRATCH}/db-audit` : '/tmp/db-audit');

export function writeJson(name, obj) {
  const p = `${OUT_DIR}/${name}`;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 1));
  return p;
}
export const GB = (b) => (b == null ? null : Math.round((b / 1e9) * 100) / 100);
export const MB = (b) => (b == null ? null : Math.round((b / 1e6) * 10) / 10);
/** A plain fixed-width table for the terminal and for pasting into the report. */
export function table(rows, cols) {
  if (!rows.length) return '(none)';
  cols = cols || Object.keys(rows[0]);
  const s = (v) => (v == null ? '' : typeof v === 'number' ? v.toLocaleString('en-US') : String(v));
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => s(r[c]).length)));
  const line = (vals) => vals.map((v, i) => (typeof v === 'number' ? s(v).padStart(w[i]) : s(v).padEnd(w[i]))).join('  ');
  return [line(cols), w.map((n) => '-'.repeat(n)).join('  '), ...rows.map((r) => line(cols.map((c) => r[c])))].join('\n');
}
export function mdTable(rows, cols) {
  if (!rows.length) return '(none)';
  cols = cols || Object.keys(rows[0]);
  const s = (v) => (v == null ? '' : typeof v === 'number' ? v.toLocaleString('en-US') : String(v).replaceAll('|', '\\|'));
  return [`| ${cols.join(' | ')} |`, `|${cols.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${cols.map((c) => s(r[c])).join(' | ')} |`)].join('\n');
}
