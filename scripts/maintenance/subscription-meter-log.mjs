#!/usr/bin/env node
// PRIOR ART: climits (the #945 box poller, /usr/local/bin/climits on main) — polls the Claude meters every 5 min and
// keeps latest.json; its history.jsonl keeps ok reads only and no reset time, and its agy-history.jsonl copies
// pools.json's hourly snapshot (null reads included, but an hour apart). This does not poll Claude again: it records
// climits' read, with the reset and ok|blind. scripts/maintenance/pipeline-now-push.mjs + agyQuota (scripts/lib/
// agy-cli.mjs) — write pools.json hourly and overwrite it (#1404 step 1 wants it kept); agyQuota drops reset times, so
// agy is read here with scripts/lib/agy-pools.mjs readQuotaStdout/parseQuota, which return them.
/**
 * subscription-meter-log — append one row per meter bucket per read to an append-only history on main (v3 #1488):
 *   - Claude: every account in climits' latest.json (account, bucket, remaining, reset, read time, ok|blind).
 *   - agy: each login home (default, POOL_HOMES) through agy-guard (`agy` on PATH, AGY_HOME for a second login: the
 *     guard maps it onto HOME, the only thing agy reads, #1476), Gemini and Claude-group buckets; every AGY_EVERY_MIN,
 *     and on every run in the last AGY_NEAR_MIN before a stated reset.
 * The history is read by subscription-waste-report.mjs. Spends nothing: /quota runs no model turn.
 *
 *   node scripts/maintenance/subscription-meter-log.mjs [--dry] [--out=/root/subscription-meters]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { POOL_HOMES, readQuotaStdout, parseQuota, quotaError, weeklyFloor } from '../lib/agy-pools.mjs';
import { AGY_QUOTA_MODEL } from '../lib/agy-cli.mjs';
import { rowsFromClimitsLatest, rowsFromQuota, markSameAccountReads } from '../lib/subscription-waste.mjs';
import { engineUnavailable } from '../lib/engines.mjs';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const DRY = process.argv.includes('--dry');
export const DIR = arg('out', process.env.SUBSCRIPTION_METERS_DIR || '/root/subscription-meters');
const LATEST = arg('climits', '/root/.claude-limits/latest.json');
const AGY_EVERY_MIN = Number(arg('agy-every-min', '10'));
const AGY_NEAR_MIN = 30;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** Is `agy` on PATH the guard? A bare binary with AGY_HOME set reads root's login for every pool (#1476). */
export function agyIsGuard() {
  try {
    const p = execFileSync('bash', ['-c', 'command -v agy'], { encoding: 'utf8' }).trim();
    return /agy-guard/.test(fs.realpathSync(p)) || /agy-guard \(#7075\)/.test(fs.readFileSync(fs.realpathSync(p), 'utf8').slice(0, 4000));
  } catch { return false; }
}

/** Should this home be read now? state: { [pool]: { t, resets: [iso] } }. */
export function agyDue(st, now, { every = AGY_EVERY_MIN, near = AGY_NEAR_MIN } = {}) {
  if (!st?.t) return true;
  if (now - Date.parse(st.t) >= (every - 1) * 60e3) return true;
  return (st.resets || []).some((r) => { const d = Date.parse(r) - now; return d >= -5 * 60e3 && d <= near * 60e3; });
}

async function main() {
  const now = Date.now();
  const t = new Date(now).toISOString();
  fs.mkdirSync(DIR, { recursive: true });
  const statePath = path.join(DIR, 'recorder-state.json');
  const state = readJson(statePath, { claude: {}, agy: {} });
  const rows = [];

  // Claude: what climits read, once per (account, checked_at).
  const latest = readJson(LATEST, null);
  for (const r of rowsFromClimitsLatest(latest, { now })) {
    const k = `${r.account}|${r.bucket}`;
    if (r.status === 'ok' && state.claude[k] === r.t) continue;
    if (r.status === 'ok') state.claude[k] = r.t;
    rows.push(r);
  }

  // agy: each home through the guard.
  const guard = agyIsGuard();
  const agyRows = [];
  for (const home of [null, ...POOL_HOMES]) {
    const pool = home ? path.basename(home) : 'default';
    if (home && !fs.existsSync(home)) continue;
    if (!agyDue(state.agy[pool], now)) continue;
    const rt = new Date().toISOString();
    if (!guard) { agyRows.push(...rowsFromQuota(null, { t: rt, pool, err: '`agy` on PATH is not agy-guard; refusing to read (#1476)' })); continue; }
    // #2182: no /quota read while infrastructure/engines.json marks agy unavailable; the row says why it is blind
    if (engineUnavailable('meter:agy')) { agyRows.push(...rowsFromQuota(null, { t: rt, pool, err: 'engine agy is unavailable in infrastructure/engines.json; not read (#2182)' })); continue; }
    // Name the quota model: an old guard fills in a withdrawn one when none is given (v3 #1472, #1485).
    const out = readQuotaStdout(home, { model: AGY_QUOTA_MODEL });
    const q = parseQuota(out);
    agyRows.push(...rowsFromQuota(q, { t: rt, pool, floorPct: Math.round(weeklyFloor(home) * 100), err: q ? null : (quotaError(out) || 'unreadable') + ': ' + String(out).replace(/\s+/g, ' ').slice(0, 140) }));
    state.agy[pool] = { t: rt, resets: q ? [q.weeklyReset, q.claude?.weeklyReset].filter(Boolean) : (state.agy[pool]?.resets || []) };
  }
  rows.push(...markSameAccountReads(agyRows));

  if (DRY) { for (const r of rows) console.log(JSON.stringify(r)); return; }
  if (rows.length) fs.appendFileSync(path.join(DIR, 'history.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(`${statePath}.tmp`, JSON.stringify(state)); fs.renameSync(`${statePath}.tmp`, statePath);
  const blind = rows.filter((r) => r.status !== 'ok').length;
  console.log(`${t} recorded ${rows.length} rows (${blind} blind)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
