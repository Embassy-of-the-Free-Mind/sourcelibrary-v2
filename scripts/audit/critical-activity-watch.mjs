#!/usr/bin/env node
/**
 * critical-activity-watch — every 15 minutes on main, and the same from l7a: is every backup and critical job
 * producing? Each row of infrastructure/critical-activity.json names a job's PRODUCT (the newest object in a bucket,
 * a file, a snapshot, a row, the commit production serves) and how old it may be. The watcher reads the product, never
 * the job's exit code or an "ok" in its state file (v3 #1934). Why: on 2026-12-01 the monthly database copy reported
 * ok and saved nothing (#1933); one alarm on the database box read the result, and nothing read it from anywhere else.
 *
 * PRIOR ART: infrastructure/mongo-selfhost/alarms/check.sh (the box-local first line; it reads last-*.json state
 *   files, and its monthly rule reads last-monthly.json, which is what said ok on 12-01; kept as is, this reads the
 *   bucket instead). watch-members.sh and watch-bucket-versions.sh (the ssh-from-main pattern: Hetzner API address,
 *   the s3.env preamble, reused here). scripts/audit/signin-outcome-alarm.mjs (state file, streak, one page per
 *   transition, a refused page leaves the state unwritten; copied in shape). scripts/audit/vercel-prod-watch.mjs (the
 *   13 h release rule; it reads Vercel deployments, this reads what production serves). scripts/lib/alarm-streak.mjs,
 *   scripts/lib/ntfy-send.mjs, scripts/audit/db/lib/targets.mjs (boxAddress, sshRun) are imported. Nothing read every
 *   critical job's product from one place, or from a second box.
 *
 * Judging a row: fresh (product younger than max_age_h), stale (older, or missing), failed (the product exists but
 * says it failed, or is under its size floor), unreadable (the read threw). Stale, failed and unreadable are all bad
 * and page after the same streak: 2 bad runs in a row (<= 30 min at 15-minute runs) raise, 2 good runs clear.
 * severity page = priority high, warn = default. One message per run carries every row that changed.
 *
 * Positive control: the row `positive-control` (kind fixed) is always 1 s past its limit. If it ever reads anything but
 * stale, the judge is broken and the watcher pages "blind" at once. --test --inject-stale <row> forces one real row
 * stale for that run to prove the page path end to end (title TEST, its own state file, raise after 1 run).
 *
 * Boxes: `from` on each row says which boxes can read it (the ssh route to the database boxes, the backup files and
 * the restic key are on main). Rows not readable here are listed as "not read here" and left out of N/N. Each run
 * writes ops_reports `critical-activity:<box>` (the morning digest prints main's as one line; the other box reads it
 * as the heartbeat row `watcher-<box>`, so a dead main pages from l7a). That row is the only write besides the state
 * file; every watched store is only read.
 *
 * Off switch: touch /var/lib/sourcelibrary/critical-activity-watch.off (rm to turn back on), or remove the cron line.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/critical-activity-watch.mjs [--box main] [--dry-run] [--json] [--only a,b]
 *   ... --test --inject-stale <row>     page path proof (TEST title, test state file)
 * Exit: 0 every row read here is fresh, 1 something is stale or failed, 2 something could not be read (or blind).
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { streak } from '../lib/alarm-streak.mjs';

const HOUR = 3600_000;
const HERE = dirname(fileURLToPath(import.meta.url));
export const REGISTER = join(HERE, '../../infrastructure/critical-activity.json');
const STATE_DIR = process.env.CRITICAL_WATCH_STATE_DIR || '/var/lib/sourcelibrary';
const OFF_FILE = join(STATE_DIR, 'critical-activity-watch.off');
export const RAISE_RUNS = 2;
export const CLEAR_RUNS = 2;
// cron's PATH is /usr/bin:/bin; restic, gh and aws may live in /usr/local/bin (the reader packet, #1934)
if (!String(process.env.PATH || '').split(':').includes('/usr/local/bin')) process.env.PATH = `/usr/local/bin:${process.env.PATH || '/usr/bin:/bin'}`;
/** Errors go into ntfy bodies and ops_reports: no connection string, no address. */
const scrub = (s) => String(s).replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>').replace(/https?:\/\/\S+/g, '<url>').replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '<addr>');
const BOX_OF_HOST = { clawdbot: 'main', 'earthai-l7a': 'l7a', 'earthai-live': 'cloudlayer', 'gex45-1': 'gex45' };

// ─────────────────────────────────────────── judging (pure)

/** reading: { at: ms|null, failed?: string, detail } or { error }. Returns { status, age_h, detail }. */
export function judge(row, reading, now) {
  if (reading.error) return { status: 'unreadable', age_h: null, detail: reading.error };
  const age_h = reading.at == null ? null : (now - reading.at) / HOUR;
  if (reading.failed) return { status: 'failed', age_h, detail: reading.failed };
  if (reading.at == null) return { status: 'stale', age_h, detail: reading.detail || 'no product found' };
  return { status: age_h > row.max_age_h ? 'stale' : 'fresh', age_h, detail: reading.detail || '' };
}

/** The positive control must read stale; anything else means the judge cannot see a stale row. */
export function controlBlind(row, verdict) { return row.control && verdict.status !== 'stale'; }

/** The month whose copy must exist: this month from `from_day`, the previous one before it. */
export function wantMonth(now, fromDay = 3) {
  const d = new Date(now);
  if (d.getUTCDate() >= fromDay) return d.toISOString().slice(0, 7);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)).toISOString().slice(0, 7);
}

/** pgBackRest label -> its newest timestamp (a diff label is <full>_<YYYYMMDD-HHMMSS>D). */
export function labelTime(label) {
  const m = [...String(label).matchAll(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)[FDI]/g)].at(-1);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

/** Newest object from a list-objects-v2 answer that matches the row. */
export function newestObject(listing, ev) {
  const re = ev.match ? new RegExp(ev.match) : null;
  const objs = (listing.Contents || []).filter((o) => !re || re.test(o.Key))
    .map((o) => ({ key: o.Key, at: Date.parse(o.LastModified), size: Number(o.Size) }))
    .sort((a, b) => b.at - a.at);
  return { newest: objs[0] || null, n: objs.length };
}

const fmtH = (h) => (h == null ? '?' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);
const gb = (b) => `${(b / 1e9).toFixed(2)} GB`;

/** The state step for one row. state: { bad, pending, status }. Returns { state, page|null }. */
export function stepRow(row, prev, verdict, { raiseRuns = RAISE_RUNS, clearRuns = CLEAR_RUNS } = {}) {
  const observedBad = verdict.status !== 'fresh';
  const s = streak(prev, observedBad, { raiseRuns, clearRuns });
  const state = { bad: s.bad, pending: s.pending, status: verdict.status, age_h: verdict.age_h };
  if (!s.changed) return { state, page: null };
  return { state, page: { row: row.name, up: s.bad, severity: row.severity, line: s.bad
    ? `${row.name} ${verdict.status.toUpperCase()}: ${verdict.detail || ''}${verdict.age_h != null ? ` (product ${fmtH(verdict.age_h)} old, ${fmtH(row.max_age_h)} allowed)` : ''}; ${row.what}; ${row.owner_issue}`
    : `${row.name} fresh again: ${verdict.detail || ''}` } };
}

// ─────────────────────────────────────────── readers

/** One ssh to a bucket box runs critical-activity-remote.sh: every s3 read for that box, one JSON line each. */
const REMOTE = readFileSync(join(HERE, 'critical-activity-remote.sh'), 'utf8');

async function readBuckets(rows, now, ctx) {
  const byBox = new Map();
  for (const r of rows) {
    const ev = r.evidence;
    if (!['s3', 's3-month', 's3-json'].includes(ev.kind)) continue;
    const q = { id: r.name };
    if (ev.kind === 's3-json') q.key = ev.key;
    else { q.prefix = ev.kind === 's3-month' ? `${ev.prefix}${wantMonth(now, ev.from_day)}/` : ev.prefix; if (ev.delimiter) q.delimiter = ev.delimiter; }
    if (!byBox.has(ev.box)) byBox.set(ev.box, []);
    byBox.get(ev.box).push(q);
  }
  const answers = new Map();
  for (const [box, qs] of byBox) {
    try {
      const out = await ctx.ssh(box, `bash -s -- ${shq(JSON.stringify(qs))}`, REMOTE);
      for (const line of out.split('\n').filter((l) => l.startsWith('{'))) { const a = JSON.parse(line); answers.set(a.id, a); }
      for (const q of qs) if (!answers.has(q.id)) answers.set(q.id, { err: `no answer from ${box}` });
    } catch (e) { for (const q of qs) answers.set(q.id, { err: String(e.message).slice(0, 300) }); }
  }
  return answers;
}
const shq = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

export function bucketReading(row, a, now) {
  const ev = row.evidence;
  if (!a) return { error: 'not asked' };
  if (a.err) return { error: scrub(`${ev.box} bucket: ${a.err}`).slice(0, 300) };
  if (ev.kind === 's3-json') {
    let j; try { j = JSON.parse(a.out); } catch { return { error: `${ev.key} is not JSON` }; }
    const at = Date.parse(j.at);
    if (!Number.isFinite(at)) return { error: `${ev.key} has no readable "at"` };
    const note = String(j.note || '').slice(0, 160);
    return { at, failed: j.ok === false ? `${ev.key} says it failed: ${note}` : null, detail: `${ev.key} at ${j.at}${j.backup ? `, backup ${j.backup}` : ''}` };
  }
  let listing; try { listing = a.out.trim() ? JSON.parse(a.out) : {}; } catch { return { error: 'listing is not JSON' }; }
  if (ev.labels) {
    const labels = (listing.CommonPrefixes || []).map((p) => p.Prefix.slice(ev.prefix.length).replace(/\/$/, ''))
      .map((l) => ({ l, at: labelTime(l) })).filter((x) => x.at).sort((x, y) => y.at - x.at);
    if (!labels.length) return { at: null, detail: `no backup label under ${ev.prefix}` };
    return { at: labels[0].at, detail: `newest label ${labels[0].l} (${labels.length} kept)` };
  }
  const { newest, n } = newestObject(listing, ev);
  const where = ev.kind === 's3-month' ? `${ev.prefix}${wantMonth(now, ev.from_day)}/` : ev.prefix;
  if (!newest) return { at: null, detail: `nothing matching under ${where}${ev.kind === 's3-month' ? ` (the ${wantMonth(now, ev.from_day)} copy is due from day ${ev.from_day})` : ''}` };
  const failed = ev.min_bytes && newest.size < ev.min_bytes ? `newest ${newest.key} is ${gb(newest.size)}, under the ${gb(ev.min_bytes)} floor` : null;
  return { at: newest.at, failed, detail: `newest ${newest.key}, ${gb(newest.size)}, ${new Date(newest.at).toISOString().slice(0, 16)}Z (${n} under ${where})` };
}

async function readOne(row, now, ctx) {
  const ev = row.evidence;
  switch (ev.kind) {
    case 'fixed': return { at: now - row.max_age_h * HOUR - ev.over_s * 1000, detail: `fixed ${ev.over_s} s past the limit` };
    case 'file': {
      const st = statSync(ev.path);
      const failed = ev.min_bytes && st.size < ev.min_bytes ? `${ev.path} is ${gb(st.size)}, under the ${gb(ev.min_bytes)} floor` : null;
      return { at: st.mtimeMs, failed, detail: `${ev.path}, ${st.size} bytes, ${new Date(st.mtimeMs).toISOString().slice(0, 16)}Z` };
    }
    case 'ssh-json': {
      const out = await ctx.ssh(ev.box, `cat ${shq(ev.path)}`);
      const j = JSON.parse(out);
      const at = Date.parse(j.at);
      if (!Number.isFinite(at)) throw new Error(`${ev.path} on ${ev.box} has no readable "at"`);
      return { at, failed: j.ok === false ? `says it failed: ${String(j.note || '').slice(0, 160)}` : null, detail: `${ev.box}:${ev.path} at ${j.at}` };
    }
    case 'restic': {
      const env = { ...process.env };
      for (const line of readFileSync(ev.env_file, 'utf8').split('\n')) {
        const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/);
        if (m) env[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
      }
      // `host`: several boxes write the same tag (every box's `transcripts`). Without it the newest snapshot of
      // ANY box answers for all of them, and one box's stopped backup hides behind the other three.
      const hostArgs = ev.host ? ['--host', ev.host] : [];
      const out = execFileSync('restic', ['snapshots', '--no-lock', '--json', '--tag', ev.tag, ...hostArgs, '--latest', '1'], { env, encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
      const snaps = JSON.parse(out).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
      if (!snaps.length) return { at: null, detail: `no snapshot tagged ${ev.tag}${ev.host ? ` from host ${ev.host}` : ''}` };
      return { at: Date.parse(snaps[0].time), detail: `newest ${ev.tag} snapshot ${snaps[0].short_id} at ${snaps[0].time.slice(0, 16)}Z on ${snaps[0].hostname} (${snaps.length} read)` };
    }
    case 'mongo': {
      const db = await ctx.db();
      const doc = await db.collection(ev.collection).find({ [ev.field]: { $type: 'date' } }, { projection: { [ev.field]: 1 } })
        .sort({ [ev.field]: -1 }).limit(1).maxTimeMS(30_000).next();
      const v = doc && ev.field.split('.').reduce((o, k) => o?.[k], doc);
      if (!v) return { at: null, detail: `no ${ev.collection}.${ev.field}` };
      return { at: new Date(v).getTime(), detail: `newest ${ev.collection}.${ev.field} ${new Date(v).toISOString().slice(0, 16)}Z` };
    }
    case 'heartbeat': {
      const db = await ctx.db();
      const doc = await db.collection('ops_reports').findOne({ _id: `critical-activity:${ev.box}` }, { maxTimeMS: 20_000 });
      if (!doc) return { at: null, detail: `no ops_reports critical-activity:${ev.box} yet` };
      return { at: Date.parse(doc.at), detail: `${ev.box} watcher ran ${doc.at.slice(0, 16)}Z: ${doc.fresh}/${doc.total} fresh` };
    }
    case 'ntfy': {
      const { ntfyPollText } = await import('../lib/ntfy-send.mjs');
      // both topics (#1431): most alarms go to the quiet one now
      const times = (await ntfyPollText(`/json?poll=1&since=${ev.since}`, { signal: AbortSignal.timeout(20_000) })).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
        .filter((m) => m?.event === 'message').map((m) => m.time * 1000);
      if (!times.length) return { at: null, detail: `no message on the alarm topic in ${ev.since}` };
      return { at: Math.max(...times), detail: `${times.length} messages in ${ev.since}, newest ${new Date(Math.max(...times)).toISOString().slice(0, 16)}Z` };
    }
    case 'release': {
      const st = await fetch(ev.status_url, { signal: AbortSignal.timeout(20_000), headers: ctx.slKey ? { Authorization: `Bearer ${ctx.slKey}` } : {} });
      if (!st.ok) throw new Error(`${ev.status_url} HTTP ${st.status}`);
      const prod = (await st.json()).version;
      if (!/^[0-9a-f]{7,}$/.test(String(prod))) throw new Error(`production reports version ${prod}`);
      const gh = (path, jq) => JSON.parse(execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }));
      const cmp = gh(`repos/${ev.repo}/compare/${prod}...main`, '{status, ahead_by, commits: [.commits[] | {sha, date: .commit.committer.date}]}');
      if (cmp.ahead_by === 0) return { at: now, detail: `production serves ${prod}, main's tip` };
      if (cmp.status !== 'ahead') throw new Error(`production ${prod} is not an ancestor of main (compare: ${cmp.status})`);
      // release.yml leaves `release` where it is when no build input changed (a docs or scripts merge), so the clock
      // starts at the oldest unshipped commit that touches a build input: vercel-prod-watch.mjs's behind_main rule.
      const { buildInputs } = await import('../vercel-ignore-build.mjs');
      const inputs = buildInputs(join(HERE, '../..'));
      const touches = (f) => inputs.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
      const list = cmp.commits.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      for (const c of list.slice(0, 40)) {
        if (gh(`repos/${ev.repo}/commits/${c.sha}`, '[.files[].filename]').some(touches)) {
          return { at: Date.parse(c.date), detail: `production serves ${prod}; main is ${cmp.ahead_by} commit(s) ahead, the oldest touching a build input ${c.sha.slice(0, 8)} at ${c.date.slice(0, 16)}Z` };
        }
      }
      if (list.length > 40) throw new Error(`main is ${cmp.ahead_by} commits ahead of production ${prod}; more than 40 to check`);
      return { at: now, detail: `production serves ${prod}; main is ${cmp.ahead_by} commit(s) ahead, none touching a build input` };
    }
    default: throw new Error(`unknown evidence kind ${ev.kind}`);
  }
}

// ─────────────────────────────────────────── run

export function loadRegister(file = REGISTER) {
  const reg = JSON.parse(readFileSync(file, 'utf8'));
  const names = new Set();
  for (const r of reg.rows) {
    for (const k of ['name', 'what', 'owner_issue', 'max_age_h', 'severity', 'from', 'evidence']) if (r[k] == null) throw new Error(`register row ${r.name || '?'}: no ${k}`);
    if (names.has(r.name)) throw new Error(`register: ${r.name} twice`);
    names.add(r.name);
    if (!['page', 'warn'].includes(r.severity)) throw new Error(`register row ${r.name}: severity ${r.severity}`);
  }
  if (!reg.rows.some((r) => r.control)) throw new Error('register: no positive control row');
  return reg;
}

export async function readAll(rows, now, ctx) {
  const buckets = await readBuckets(rows, now, ctx);
  const out = {};
  for (const r of rows) {
    if (['s3', 's3-month', 's3-json'].includes(r.evidence.kind)) { out[r.name] = bucketReading(r, buckets.get(r.name), now); continue; }
    const cached = ctx.cache?.[r.name];
    if (r.evidence.every_min && cached && now - cached.read_at < r.evidence.every_min * 60_000) { out[r.name] = { ...cached.reading, cached: true }; continue; }
    try { out[r.name] = await readOne(r, now, ctx); } catch (e) {
      out[r.name] = { error: scrub(e.message || e).split('\n').slice(-2).join(' | ').slice(0, 300) };
    }
  }
  return out;
}

function selfBox(args) {
  const i = args.indexOf('--box');
  return i >= 0 ? args[i + 1] : BOX_OF_HOST[hostname()] || hostname();
}

async function send(pages, { test, box, blind, blindCleared }) {
  const { ntfyPost } = await import('../lib/ntfy-send.mjs');
  const ups = pages.filter((p) => p.up);
  const high = blind || ups.some((p) => p.severity === 'page');
  const title = `${test ? 'TEST ' : ''}critical activity${blind ? ': watcher BLIND' : ups.length ? `: ${ups.map((p) => p.row).join(', ')} not fresh` : ': fresh again'} (${box})`;
  const body = [
    ...(test ? ['TEST, not a real finding: a row was forced stale on purpose (--inject-stale).'] : []),
    ...(blind ? [`The positive control row did not read stale: this watcher cannot see a stale product, so every "fresh" below is unproven. ${blind}`] : []),
    ...(blindCleared ? ['The positive control reads stale again: this watcher can see a stale product.'] : []),
    ...pages.map((p) => p.line),
    'Register: infrastructure/critical-activity.json; watcher scripts/audit/critical-activity-watch.mjs (v3 #1934). Off: touch /var/lib/sourcelibrary/critical-activity-watch.off',
  ].join('\n');
  const res = await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: high ? 'high' : ups.length ? 'default' : 'low', Tags: ups.length || blind ? 'rotating_light,floppy_disk' : 'white_check_mark' }, body });
  console.log(`sent: ${title}${res.ok ? '' : ` HTTP ${res.status}`}`);
  return { ok: res.ok, title, body };
}

async function main() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const test = has('--test'), dry = has('--dry-run'), json = has('--json');
  if (!test && existsSync(OFF_FILE)) { console.log(`${new Date().toISOString()} off (${OFF_FILE} exists)`); return 0; }
  const inject = arg('--inject-stale');
  if (inject && !test) throw new Error('--inject-stale runs only with --test');
  const box = selfBox(args);
  const now = Date.now();
  const reg = loadRegister(arg('--register') || REGISTER);
  const only = arg('--only')?.split(',');
  const here = reg.rows.filter((r) => r.from.includes(box) && (!only || only.includes(r.name) || r.control));
  const elsewhere = reg.rows.filter((r) => !r.from.includes(box)).map((r) => r.name);
  const stateFile = join(STATE_DIR, `critical-activity-watch${test ? '.test' : ''}.json`);
  let state = {}; try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { /* first run */ }

  let client = null;
  const ctx = {
    cache: state.cache || {},
    slKey: (() => { try { return readFileSync('/root/.sl-internal-key', 'utf8').trim(); } catch { return null; } })(),
    db: async () => {
      if (!client) {
        if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
        const { MongoClient } = await import('mongodb');
        client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
        await client.connect();
      }
      return client.db(process.env.MONGODB_DB || 'bookstore');
    },
    ssh: async (b, cmd, input) => { const { sshRun } = await import('./db/lib/targets.mjs'); return sshRun(b, cmd, { timeoutMs: 240_000, input }); },
  };
  let readings;
  try { readings = await readAll(here, now, ctx); } finally { /* client closed below */ }
  if (inject) {
    const r = here.find((x) => x.name === inject);
    if (!r) throw new Error(`--inject-stale ${inject}: no such row readable on ${box}`);
    readings[inject] = { at: now - r.max_age_h * HOUR - 3600_000, detail: `INJECTED stale for the test (real reading: ${readings[inject].detail || readings[inject].error})` };
  }

  const rowsState = { ...(state.rows || {}) };
  const pages = [];
  const verdicts = {};
  let blind = null;
  for (const r of here) {
    const v = judge(r, readings[r.name], now);
    verdicts[r.name] = v;
    if (r.control) { if (controlBlind(r, v)) blind = `${r.name} read ${v.status} (${v.detail})`; continue; }
    const step = stepRow(r, rowsState[r.name], v, test ? { raiseRuns: 1, clearRuns: 1 } : {});
    rowsState[r.name] = step.state;
    if (step.page) pages.push(step.page);
  }
  const watched = here.filter((r) => !r.control);
  const fresh = watched.filter((r) => verdicts[r.name].status === 'fresh');
  const notFresh = watched.filter((r) => verdicts[r.name].status !== 'fresh');
  const summary = `critical activity: ${fresh.length}/${watched.length} fresh${notFresh.length ? `; not fresh: ${notFresh.map((r) => `${r.name} (${verdicts[r.name].status}${verdicts[r.name].age_h != null ? `, ${fmtH(verdicts[r.name].age_h)}` : ''})`).join(', ')}` : ''}`;

  if (json) console.log(JSON.stringify({ at: new Date(now).toISOString(), box, summary, blind, verdicts, readings, pages, not_read_here: elsewhere }, null, 1));
  else {
    console.log(`${new Date(now).toISOString()} ${box} ${summary}${blind ? ` BLIND: ${blind}` : ''}${test ? ' TEST' : ''}`);
    for (const r of here) console.log(`  ${verdicts[r.name].status.padEnd(10)} ${r.name.padEnd(22)} ${verdicts[r.name].detail}${readings[r.name].cached ? ' (cached)' : ''}`);
    if (elsewhere.length) console.log(`  not read on ${box}: ${elsewhere.join(', ')}`);
  }

  // cache the slow readers' last real reading
  const cache = { ...(state.cache || {}) };
  for (const r of here) if (r.evidence.every_min && !readings[r.name].cached && !readings[r.name].error) cache[r.name] = { read_at: now, reading: readings[r.name] };

  const blindChanged = Boolean(blind) !== Boolean(state.blind);
  let code = blind || notFresh.some((r) => verdicts[r.name].status === 'unreadable') ? 2 : notFresh.length ? 1 : 0;
  if (dry) {
    for (const p of pages) console.log(`would page: ${p.line}`);
    if (blindChanged) console.log(blind ? `would page: watcher BLIND: ${blind}` : 'would page: positive control reads stale again (watcher can see)');
  } else {
    if (pages.length || blindChanged) { // blindChanged both ways: BLIND, and the control reading stale again
      let sent = { ok: false };
      try { sent = await send(pages, { test, box, blind: blindChanged ? blind : null, blindCleared: blindChanged && !blind }); } catch (e) { console.log(`send failed: ${String(e.message).slice(0, 200)}`); }
      if (!sent.ok) { console.log('a page was refused: state not advanced, the next run sends it again'); await client?.close().catch(() => {}); return 2; }
      if (test) console.log(`--- page text ---\n${sent.title}\n${sent.body}`);
    }
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ at: new Date(now).toISOString(), box, blind, rows: rowsState, cache }));
    if (!test && !only) { // a partial run (--only) must not stand in for the whole watch
      try {
        const db = await ctx.db();
        await db.collection('ops_reports').replaceOne({ _id: `critical-activity:${box}` }, {
          type: 'critical-activity', box, at: new Date(now).toISOString(), fresh: fresh.length, total: watched.length, summary, blind,
          rows: watched.map((r) => ({ name: r.name, status: verdicts[r.name].status, age_h: verdicts[r.name].age_h, severity: r.severity, detail: verdicts[r.name].detail })),
          not_read_here: elsewhere,
        }, { upsert: true });
      } catch (e) { console.log(`could not write ops_reports critical-activity:${box}: ${String(e.message).slice(0, 160)}`); code = 2; }
    }
  }
  await client?.close().catch(() => {});
  return code;
}

/** The morning digest's one line, from main's ops_reports row (null when the row is missing). */
export function digestLine(doc, now = Date.now()) {
  if (!doc) return 'critical activity: no report from the watcher (ops_reports critical-activity:main missing)';
  const age = (now - Date.parse(doc.at)) / HOUR;
  return `${doc.summary}${age > 1 ? ` [report ${fmtH(age)} old: the watcher on ${doc.box} has stopped]` : ''}${doc.blind ? ' [watcher BLIND: positive control failed]' : ''}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((c) => process.exit(c ?? 0)).catch((e) => { console.error(`critical-activity-watch could not run: ${String(e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>')}`); process.exit(2); });
}
