// PRIOR ART: the detectors themselves (uptime-monitor, web-origin-fallbacks, traffic-anomaly-alert, paid-vs-got, ...).
// They are not re-run: traffic-anomaly-alert writes its "firing" state even under --no-push, so a second run would
// swallow the next hourly page. Each one already leaves its newest reading somewhere, and these functions read that.
/**
 * One fixed read-only check per alarm kind (v3 #2150). A check takes no argument from an alarm: it is named in KINDS
 * (alarm-triage.mjs) and reads a state file, an ops_reports row or an index-backed count. Each returns
 *   { level: 'ok' | 'standing' | 'failing' | 'unknown', detail, key }
 * `detail` is one line written by code. `key` is what must change for the fact to count as new evidence, so it holds
 * names and levels, not counts that move every day. A reading older than its writer's schedule allows is `unknown`:
 * a stopped detector must not read as a clean one.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const MIN = 60_000, HOUR = 3600_000;
const STATE = '/var/lib/sourcelibrary';
const hm = (t) => `${new Date(t).toISOString().slice(5, 16).replace('T', ' ')}Z`;
const fact = (level, detail, key = level) => ({ level, detail, key: `${level}:${key}` });
const unknown = (detail) => fact('unknown', detail, 'unknown');
const stale = (at, now, maxMs, what) => {
  const t = new Date(at ?? NaN).getTime();
  if (!Number.isFinite(t)) return unknown(`${what} has no time on it`);
  return now - t > maxMs ? unknown(`${what} is from ${hm(t)}, older than its schedule allows`) : null;
};

// ─────────────────────────────────────────── judging (pure, tested on fixtures)

const ENDPOINTS = { nature: /^nature_/, relay: /^master_relay$/, site: /^(?!nature_|master_relay$)/ };

/**
 * Uptime probes, from the 5-minute rows of the last 24 h. "Up right now" is not enough: a site that went down three
 * or more separate times today and last failed within 6 h is still failing its readers.
 */
export function judgeUptime(rows, arg, now) {
  const mine = rows.filter((r) => ENDPOINTS[arg].test(r.endpoint)).map((r) => ({ ...r, t: new Date(r.checked_at).getTime() })).sort((a, b) => a.t - b.t);
  if (!mine.length) return unknown('no probe rows in 24 h');
  const old = stale(mine.at(-1).t, now, 20 * MIN, 'the newest probe');
  if (old) return old;
  const latest = new Map(mine.map((r) => [r.endpoint, r]));
  const down = [...latest.values()].filter((r) => !r.ok).map((r) => r.endpoint).sort();
  const bad = mine.filter((r) => !r.ok);
  if (down.length) return fact('failing', `${down.join(', ')} failing at ${hm(mine.at(-1).t)}; ${bad.length} of ${mine.length} probes failed in 24 h`, down.join(','));
  if (!bad.length) return fact('ok', `all ${latest.size} probes answer; 0 of ${mine.length} failed in 24 h`);
  // Separate outages: failures more than 15 minutes apart.
  let outages = 0, prev = -Infinity;
  for (const r of bad) { if (r.t - prev > 15 * MIN) outages++; prev = r.t; }
  const line = `up now; ${bad.length} of ${mine.length} probes failed in 24 h, in ${outages} outage${outages > 1 ? 's' : ''}, the last at ${hm(prev)}`;
  if (outages >= 3) return now - prev <= 6 * HOUR ? fact('failing', line, 'repeating') : fact('standing', line, 'repeated');
  return fact('ok', line);
}

export function judgeWebOrigin(s, now) {
  const old = stale(s?.at, now, 20 * MIN, 'the web-origin reading');
  if (old) return old;
  if (s.level === 'ok' || s.level === 'idle') return fact('ok', `the web boxes answer readers within the 2% line at ${hm(s.at)}`);
  if (s.level === 'fail' || s.level === 'silent') return fact('failing', `the web boxes are over the line (${s.level}) at ${hm(s.at)}`, s.level);
  if (s.level === 'canary') return fact('standing', `the staff test request got no box page at ${hm(s.at)}`, 'canary');
  return unknown(`the web-origin watch reads "${String(s.level).slice(0, 20)}" at ${hm(s.at)}`);
}

export function judgeWebBoxErrors(s, now) {
  const boxes = Object.entries(s?.boxes ?? {});
  if (!boxes.length) return unknown('no web box in the state file');
  for (const [name, b] of boxes) { const old = stale(b.at * 1000, now, 45 * MIN, `the ${name} reading`); if (old) return old; }
  const firing = boxes.flatMap(([name, b]) => ['s5xx', 'errors', 'missing', 'logship'].filter((k) => b.firing?.[k]).map((k) => `${name} ${k}`));
  return firing.length ? fact('failing', `still over the line: ${firing.join(', ')}`, firing.join(',')) : fact('ok', `no error line is over its limit on ${boxes.length} web boxes`);
}

export const BLOCKED_CHECK = 'blocked_network_still_reaching_app';
/** `recentBlocked`: reads in the last 3 h from networks the app refuses, or null when that was not counted. */
export function judgeTraffic(s, recentBlocked, now) {
  const old = stale(s?.checked_at, now, 3 * HOUR, 'the traffic reading');
  if (old) return old;
  const firing = [...(s.firing ?? [])].map((x) => String(x).replace(/[^\w]/g, '').slice(0, 60)).sort();
  if (!firing.length) return fact('ok', `no critical traffic finding at ${hm(s.checked_at)}`);
  if (firing.length === 1 && firing[0] === BLOCKED_CHECK && recentBlocked === 0) {
    return fact('ok', 'the detector still counts reads from a refused network in its 24 h window, but none arrived in the last 3 h: they stopped, or are from before the block', 'predates-block');
  }
  return fact('standing', `still found at ${hm(s.checked_at)}: ${firing.join(', ')}${recentBlocked ? `; ${recentBlocked} reads from refused networks in the last 3 h` : ''}`, firing.join(','));
}

export function judgeEdgeCrawl(s, now) {
  const old = stale(s?.checked_at, now, 3 * HOUR, 'the crawl reading');
  if (old) return old;
  const n = (s.alerts ?? []).length;
  return n ? fact('standing', `${n} crawler${n > 1 ? 's' : ''} over the line in the hour to ${hm(s.checked_at)}`, 'crawling') : fact('ok', `no crawler over the line in the hour to ${hm(s.checked_at)}`);
}

export function judgeLogging(s, now) {
  const old = stale(s?.last_run, now, 3 * HOUR, 'the logging reading');
  if (old) return old;
  const down = Object.keys(s.down ?? {}).map((k) => k.replace(/[^\w.]/g, '').slice(0, 40)).sort();
  return down.length ? fact('standing', `rows still missing from: ${down.join(', ')}`, down.join(',')) : fact('ok', `every log is receiving rows at ${hm(s.last_run)}`);
}

export function judgeEdgeCache(s, now) {
  const old = stale(s?.checked_at, now, 30 * HOUR, 'the edge cache reading');
  if (old) return old;
  return s.state === 'ok' ? fact('ok', `the share for ${s.day} is above its alarm line`) : fact('standing', `the share for ${s.day} reads "${String(s.state).slice(0, 20)}"`, String(s.state).slice(0, 20));
}

/** The stop holds for 24 h by promise to the library (v3 #466), so a young latch is the rule working, not a fault. */
export function judgeEraraStop(stop, now) {
  if (!stop) return fact('ok', 'no stop is latched on main');
  const t = Date.parse(stop.at);
  if (!Number.isFinite(t)) return unknown('the stop file has no time on it');
  return now - t < 24 * HOUR
    ? fact('ok', `the stop is working as promised to e-rara: it latched at ${hm(t)} after two refusals and runs out at ${hm(t + 24 * HOUR)}`, 'latched')
    : fact('ok', `the stop from ${hm(t)} has run out`);
}

const DISK = { main: { names: ['main'], warn: 85, fail: 95 }, postgres: { names: ['sl-pg-1', 'sl-pg-2'], warn: 75, fail: 90 } };
export function judgeDisk(docs, arg, now) {
  const { names, warn, fail } = DISK[arg];
  const read = [];
  for (const n of names) {
    const d = docs.find((x) => x.name === n);
    if (!d || d.ok === false || !Number.isFinite(d.disk_root_pct)) return unknown(`${n} gave no disk reading`);
    const old = stale(d.at, now, 45 * MIN, `the ${n} reading`);
    if (old) return old;
    // A database on its own volume leaves / nearly empty: without that disk's reading, "fine" would be a guess.
    if (arg === 'postgres' && !Number.isFinite(d.disk_db_pct)) return unknown(`${n} gave no reading of the database's own disk`);
    read.push({ n, pct: Math.max(d.disk_root_pct, arg === 'postgres' ? d.disk_db_pct : 0) });
  }
  const line = `${read.map((r) => `${r.n} ${r.pct}%`).join(', ')} full (alarm above ${warn}%)`;
  const over = read.filter((r) => r.pct > warn).map((r) => r.n);
  if (read.some((r) => r.pct >= fail)) return fact('failing', line, over.join(','));
  return over.length ? fact('standing', line, over.join(',')) : fact('ok', line);
}

export function judgeGeminiBatches(d, now) {
  const old = stale(d?.generated_at, now, 3 * HOUR, 'the batch ledger');
  if (old) return old;
  if (!d.gemini || d.gemini.unknown?.length) return unknown('the ledger could not read every Gemini key');
  const c = d.gemini.counts ?? {};
  const lost = c.succeeded_uncollected?.actionable ?? 0, orphan = c.unknown_to_db?.actionable ?? 0, alive = c.terminal_while_alive?.actionable ?? 0;
  const dbFail = d.collection?.fail ?? 0;
  if (!lost && !orphan && !alive && !dbFail && d.verdict?.status !== 'FAIL') return fact('ok', `every finished batch is collected at ${hm(d.generated_at)}`);
  const parts = [
    lost && `${lost} finished and not collected (${c.succeeded_uncollected.actionable_pages} pages)`,
    orphan && `${orphan} finished that no record of ours names (${c.unknown_to_db.actionable_pages} pages)`,
    alive && `${alive} marked ended here and still running there`,
    dbFail && `${dbFail} of our own open jobs past their limit`,
  ].filter(Boolean);
  return fact('standing', parts.join('; ') || 'the ledger still reads FAIL', [lost && 'uncollected', orphan && 'orphan', alive && 'alive', dbFail && 'db'].filter(Boolean).join(','));
}

/** `limits`: climits' latest.json. `where`: [{ box, line }] from each box's `where` verb. No address leaves this function. */
export function judgeClaudeLogin(limits, where, now) {
  const old = stale(limits?.checked_at, now, 45 * MIN, 'the login reading');
  if (old) return old;
  const accounts = limits.accounts ?? [];
  if (!accounts.length) return unknown('no login in the meter file');
  const silent = where.filter((w) => !/\bready=/.test(w.line)).map((w) => w.box);
  const out = where.filter((w) => /ready=no:\S*claude-not-logged-in/.test(w.line)).map((w) => w.box).sort();
  const dead = accounts.filter((a) => !a.ok).length;
  if (out.length || dead) return fact('standing', [out.length && `no Claude login on ${out.join(', ')}`, dead && `${dead} of ${accounts.length} accounts refused when read`].filter(Boolean).join('; '), `${out.join(',')}:${dead}`);
  if (silent.length) return unknown(`no answer from ${silent.join(', ')}`);
  return fact('ok', `all ${accounts.length} accounts answer and all ${where.length} job boxes hold a login`);
}

// ─────────────────────────────────────────── reading (I/O, read-only)

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const config = (ctx, id) => ctx.db.collection('system_config').findOne({ _id: id }, { maxTimeMS: 20_000 });

export const CHECKS = {
  control: async () => fact('failing', 'the planted check always fails', 'control'),
  uptime: async (ctx, arg) => judgeUptime(await ctx.db.collection('uptime_checks')
    .find({ checked_at: { $gte: new Date(ctx.now - 24 * HOUR) } }, { projection: { endpoint: 1, ok: 1, checked_at: 1 } }).maxTimeMS(30_000).toArray(), arg, ctx.now),
  webOrigin: async (ctx) => judgeWebOrigin(readJson(`${STATE}/web-origin-fallbacks.json`), ctx.now),
  webBoxErrors: async (ctx) => judgeWebBoxErrors(readJson(`${STATE}/web-box-errors.json`), ctx.now),
  traffic: async (ctx) => {
    const s = await config(ctx, 'traffic_anomaly_state');
    let recent = null;
    if ((s?.firing ?? []).includes(BLOCKED_CHECK)) {
      const { isSupposedlyBlocked } = await import('../workers/traffic-anomaly-alert.mjs');
      const ips = await ctx.db.collection('analytics_events').aggregate([
        { $match: { event: { $in: ['page_read', 'book_read'] }, timestamp: { $gte: new Date(ctx.now - 3 * HOUR) } } },
        { $group: { _id: '$ip', n: { $sum: 1 } } },
      ], { maxTimeMS: 60_000 }).toArray();
      // No event at all in 3 h is a logging gap, not proof that the block holds.
      recent = ips.length ? ips.filter((r) => isSupposedlyBlocked(r._id)).reduce((a, r) => a + r.n, 0) : null;
    }
    return judgeTraffic(s, recent, ctx.now);
  },
  edgeCrawl: async (ctx) => judgeEdgeCrawl(await config(ctx, 'edge_crawl_state'), ctx.now),
  logging: async (ctx) => judgeLogging(await config(ctx, 'logging_heartbeat'), ctx.now),
  edgeCache: async (ctx) => judgeEdgeCache(await config(ctx, 'edge_cache_state'), ctx.now),
  eraraStop: async (ctx) => { const f = `${STATE}/erara-fetch/STOP.json`; return judgeEraraStop(fs.existsSync(f) ? readJson(f) : null, ctx.now); },
  disk: async (ctx, arg) => judgeDisk(await ctx.db.collection('ops_reports').find({ _id: { $in: DISK[arg].names.map((n) => `machine:${n}`) } })
    .project({ name: 1, at: 1, ok: 1, disk_root_pct: 1, disk_db_pct: 1 }).maxTimeMS(20_000).toArray(), arg, ctx.now),
  geminiBatches: async (ctx) => judgeGeminiBatches(await ctx.db.collection('ops_reports').findOne({ _id: 'paid-vs-got-collection' }, { maxTimeMS: 20_000 }), ctx.now),
  claudeLogin: async (ctx) => {
    const ask = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return ''; } };
    const where = [{ box: 'main', line: ask('/root/bin/claude-job.sh', ['where']) },
      ...['gex45', 'l7a', 'cloudlayer'].map((box) => ({ box, line: ask('/root/bin/box.sh', [box, 'where']) }))];
    return judgeClaudeLogin(readJson('/root/.claude-limits/latest.json'), where, ctx.now);
  },
};

/** Run one kind's check. A check that throws is `unknown`, with the error's class only: its text may quote anything. */
export async function runCheck(kind, ctx) {
  try { return await CHECKS[kind.check](ctx, kind.arg); } catch (e) {
    return unknown(`the check could not run (${String(e?.code || e?.name || 'error').replace(/\W/g, '').slice(0, 40)})`);
  }
}
