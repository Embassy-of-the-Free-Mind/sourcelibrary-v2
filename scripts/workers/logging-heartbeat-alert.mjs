#!/usr/bin/env node
/**
 * Logging heartbeat (#850 item 6): did each core kind of analytics row arrive in the last 6 hours?
 *
 * PRIOR ART: scripts/workers/traffic-anomaly-alert.mjs watches for too MUCH traffic of the wrong kind
 * (a fleet, an unguarded host); it never asks whether rows stopped. scripts/uptime-monitor.mjs asks
 * whether pages answer, not whether what they record is stored. scripts/audit/search-probe.mjs times
 * search. scripts/workers/pipeline-health-alert.mjs keeps its once-a-day state in system_config, the
 * pattern reused here. Nothing watched the analytics collections for silence.
 *
 * WHY: since 2026-11-23 these collections are the only audience instrument (no third-party tracker).
 * The failures on record were all silent: a prop dropped by an allowlist, a beacon that stopped
 * firing after a refactor, a writer that answered 200 and stored nothing. Each was found weeks later
 * by someone reading a chart. This notices within hours.
 *
 * WHAT IT CHECKS, every hour:
 *   1. Arrival. For each core type, the rows of the last 6 hours against the same 6 clock hours on
 *      each of the prior 14 days (so night is compared with night). The alarm line is a quarter of
 *      the lower quartile of those days: a type at 1/4 of a quiet day is broken, not quiet. A type
 *      whose quiet day has under 20 rows in 6 hours cannot be judged at this window and is listed
 *      as `sparse`, never as clean. A type first seen under 3 days ago is `learning`.
 *      application_errors is the exception (#1499): error counts are meant to fall when bugs are
 *      fixed, so its volume is printed but never pages. See 3.
 *   3. The error writer, by a test row (#1499). Each run POSTs one synthetic report to the public
 *      https://sourcelibrary.org/api/errors, through Cloudflare like a browser report, with source
 *      `heartbeat_probe` and a run id in the message, then reads it back by that run id and deletes
 *      it. No row within PROBE_READBACK_MS is `low`, with the HTTP status in the page. The probe
 *      uses no key and no special path: the endpoint treats it as any other report.
 *      Why delete rather than mark and exclude: the row lives for seconds, so no reader of
 *      application_errors (admin list, daily chart, rollup digest, an ad-hoc count) has to know it
 *      exists. Rows a crashed run left behind are swept at the start of the next one.
 *   4. Fields. The share of new rows carrying a field every row should have (the visit key, the
 *      device). A check arms itself the first time it sees the field on most rows, so installing
 *      this before a release does not page, and a release that stops writing the field does.
 *
 * PAGING: ntfy, the alarm topic (`sourcelibrary-uptime`, via scripts/lib/ntfy-send.mjs). ONE page
 * per outage: a type that is still low on the next run is not paged again; a low-priority note says
 * when rows return. Before the first page of an outage the count is taken a second time two minutes
 * later, so one slow secondary or a deploy in progress does not page.
 *
 * EXIT (.claude/docs/invariants/detectors-that-file-issues.md): 0 ran, every judged type arriving ·
 * 1 ran, something is low · 2 could not run (no MONGODB_URI, database unreachable). A run that
 * cannot run pages once per 6 hours from a marker file, since it cannot reach its own state.
 *
 * It reads the analytics collections and writes one document: system_config `logging_heartbeat`.
 * It also writes, and then deletes, its own test row in application_errors (source heartbeat_probe).
 *
 * Usage:
 *   set -a; source .env.production.local; set +a; node scripts/workers/logging-heartbeat-alert.mjs
 *     --dry-run             print the table; no page, no state write, no second count
 *                           (it still sends, reads back and deletes the test report)
 *     --json                the results as JSON
 *     --simulate-missing=K  with --dry-run: treat type K (e.g. page_read) as having 0 rows, to see the page it would send
 *     --probe-url=URL       with --dry-run: POST the test report here instead (a dead URL shows the page a broken writer sends)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { ntfyPost } from '../lib/ntfy-send.mjs';

export const WINDOW_HOURS = 6;
export const BASELINE_DAYS = 14;
/** Fewer baseline days than this and a type is still `learning`. */
export const MIN_BASELINE_DAYS = 3;
/** A quiet day's 6 hours must hold at least this many rows for silence to mean anything. */
export const MIN_EXPECTED = 20;
/** The alarm line, as a share of the lower quartile of the baseline days. */
export const LOW_SHARE = 0.25;
/** A field check arms at this share and alarms under half of it. */
export const FIELD_ARM_SHARE = 0.8;
export const FIELD_LOW_SHARE = 0.4;
const CONFIRM_WAIT_MS = 120_000;
export const PROBE_URL = 'https://sourcelibrary.org/api/errors';
export const PROBE_SOURCE = 'heartbeat_probe';
const PROBE_PREFIX = 'heartbeat probe ';
const PROBE_TIMEOUT_MS = 15_000;
const PROBE_READBACK_MS = 20_000;
const STATE_ID = 'logging_heartbeat';

const ev = (event) => ({ coll: 'analytics_events', ts: 'timestamp', match: { event } });

/**
 * The core types. `what` names the writer, so a page says where to look first.
 * search_queries stamps `ts`; application_errors has no index on its time, so it is counted on `_id`.
 */
export const CHECKS = [
  { key: 'pageview', coll: 'analytics_pageviews', ts: 'timestamp', match: {}, what: 'POST /api/track (PageTracker)' },
  { key: 'page_read', ...ev('page_read'), what: 'POST /api/analytics/track (reader page turns)' },
  { key: 'book_read', ...ev('book_read'), what: 'POST /api/analytics/track (book opens)' },
  { key: 'search_query', ...ev('search_query'), what: 'src/lib/search-event-log.ts' },
  { key: 'shortlink_visit', ...ev('shortlink_visit'), what: 'src/lib/shortlink-visit-log.ts' },
  { key: 'web_vitals', ...ev('web_vitals'), what: 'POST /api/analytics/event (PageMeasures)' },
  { key: 'scroll_depth', ...ev('scroll_depth'), what: 'POST /api/analytics/event (PageMeasures)' },
  { key: 'engaged_time', ...ev('engaged_time'), what: 'POST /api/analytics/event (PageMeasures)' },
  { key: 'search_queries', coll: 'search_queries', ts: 'ts', match: {}, what: 'src/lib/search-log.ts' },
  // Only the ErrorReporter's own sources (#1495). Server-side rows (server_route, server_render) come in storms: 164K
  // "failed to pipe response" rows on 11-15..11-27 lifted the 14-day baseline so far that the return to
  // normal paged as an outage on 12-01. Volume only, never pages: the writer is judged by its test row (#1499).
  { key: 'application_errors', coll: 'application_errors', byId: true, match: { source: { $in: ['window.onerror', 'unhandledrejection'] } }, info: true, what: 'POST /api/errors (ErrorReporter)' },
];

/** Fields every new row of a type should carry. `of` is the arrival check whose rows are the denominator. */
export const FIELD_CHECKS = [
  { key: 'pageview.visit_key', of: 'pageview', has: { visit_key: { $type: 'string' } }, what: 'the visit key (src/lib/visit-key.ts: the daily salt in analytics_salts)' },
  { key: 'pageview.device', of: 'pageview', has: { device: { $type: 'string' } }, what: 'the device class (src/lib/ua-summary.ts)' },
  { key: 'page_read.visit_key', of: 'page_read', has: { visit_key: { $type: 'string' } }, what: 'the visit key on reader events' },
];

function quantile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.floor(p * (sorted.length - 1))];
}

/**
 * One arrival verdict. `baseline` holds the count of the same 6 clock hours on each prior day the
 * type existed. Pure.
 *   ok       at or above the alarm line
 *   low      under it
 *   sparse   a quiet day has under MIN_EXPECTED rows: silence here proves nothing
 *   learning under MIN_BASELINE_DAYS days of history
 */
export function judgeArrival(current, baseline) {
  if (baseline.length < MIN_BASELINE_DAYS) return { status: 'learning', expected: null, threshold: null };
  const sorted = [...baseline].sort((a, b) => a - b);
  const quiet = quantile(sorted, 0.25);
  const expected = quantile(sorted, 0.5);
  if (quiet < MIN_EXPECTED) return { status: 'sparse', expected, threshold: null };
  const threshold = Math.max(1, Math.floor(quiet * LOW_SHARE));
  return { status: current < threshold ? 'low' : 'ok', expected, threshold };
}

/**
 * One field verdict. `armed` is whether an earlier run saw the field on most rows. Pure.
 * Returns the new `armed` too: a check arms once and stays armed.
 */
export function judgeField(withField, total, armed) {
  if (total < MIN_EXPECTED) return { status: 'sparse', share: null, armed };
  const share = withField / total;
  if (!armed) return share >= FIELD_ARM_SHARE ? { status: 'ok', share, armed: true } : { status: 'unarmed', share, armed: false };
  return { status: share < FIELD_LOW_SHARE ? 'low' : 'ok', share, armed: true };
}

/**
 * What to send, given the outages already paged (`down`: key -> { since }) and this run's results.
 * Pure. A key pages when it is low and not already down; it recovers when it is down and now `ok`.
 * A key that turns `sparse` or `learning` while down stays down: no evidence is not recovery.
 */
export function planNotifications(down, results, nowIso) {
  const newlyDown = [];
  const recovered = [];
  const nextDown = {};
  for (const r of results) {
    if (r.info) continue;
    const was = down[r.key];
    if (r.status === 'low') {
      nextDown[r.key] = was ?? { since: nowIso };
      if (!was) newlyDown.push(r);
    } else if (was && r.status !== 'ok') {
      nextDown[r.key] = was;
    } else if (was) {
      recovered.push({ ...r, since: was.since });
    }
  }
  return { newlyDown, recovered, nextDown };
}

const n = (x) => Number(x).toLocaleString('en-US');

export function describeLow(r) {
  if (r.kind === 'probe') {
    const answer = r.httpStatus ? `answered HTTP ${r.httpStatus}` : `got no answer (${r.error})`;
    return `${r.key}: a test report POSTed to ${r.url} ${answer}, and no row with its run id was stored within ${PROBE_READBACK_MS / 1000} s. Writer: ${r.what}.`;
  }
  if (r.kind === 'field') {
    return `${r.key}: ${Math.round(r.share * 100)}% of the last ${WINDOW_HOURS} h of rows carry it (${n(r.withField)} of ${n(r.total)}). It was on most rows before. Writer: ${r.what}.`;
  }
  return `${r.key}: ${n(r.current)} rows in the last ${WINDOW_HOURS} h. These hours normally hold about ${n(r.expected)}; the alarm line is ${n(r.threshold)}. Writer: ${r.what}.`;
}

export function pageText(newlyDown) {
  return [
    ...newlyDown.map(describeLow),
    '',
    'Readers may be fine: this says rows stopped being stored, not that pages are down. Check the last release and that the writer answers 200 and stores a row.',
    'Every type: node scripts/workers/logging-heartbeat-alert.mjs --dry-run. One page per outage; a note follows when rows return.',
  ].join('\n');
}

function idRange(from, to) {
  return { $gte: ObjectId.createFromTime(Math.floor(from.getTime() / 1000)), $lt: ObjectId.createFromTime(Math.floor(to.getTime() / 1000)) };
}

async function countWindow(db, check, from, to, extra = {}) {
  const range = check.byId ? { _id: idRange(from, to) } : { [check.ts]: { $gte: from, $lt: to } };
  return db.collection(check.coll).countDocuments({ ...check.match, ...range, ...extra }, { maxTimeMS: 60_000 });
}

async function firstSeen(db, check) {
  if (check.byId) return new Date(0);
  const doc = await db.collection(check.coll).findOne(check.match, { sort: { [check.ts]: 1 }, projection: { [check.ts]: 1 }, maxTimeMS: 60_000 });
  return doc?.[check.ts] ? new Date(doc[check.ts]) : null;
}

/**
 * The test row's verdict. Pure. `ok` only when the row was read back: a 200 with nothing stored
 * is exactly the silent failure this is for.
 */
export function judgeProbe({ landed }) {
  return { status: landed ? 'ok' : 'low' };
}

/** The probe's rows written in [sinceMs, untilMs), matched on `_id` so the only index is used. */
function probeRows(sinceMs, untilMs = Date.now() + 3600_000) {
  const id = (ms) => ObjectId.createFromTime(Math.floor(ms / 1000));
  return { _id: { $gte: id(sinceMs), $lt: id(untilMs) }, source: PROBE_SOURCE, message: { $regex: `^${PROBE_PREFIX}` } };
}

/**
 * POST one synthetic error report to the public endpoint, read it back by its run id, delete it.
 * Writes only the probe's own row. `fetchImpl` and `sleep` are for tests.
 */
export async function probeErrorWriter(db, { url = PROBE_URL, runId, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), readbackMs = PROBE_READBACK_MS } = {}) {
  const col = db.collection('application_errors');
  // Rows an earlier run left behind (it crashed between the read and the delete). Only rows over
  // 10 minutes old: a manual --dry-run alongside the cron run must not delete the other's fresh row.
  const swept = (await col.deleteMany(probeRows(Date.now() - 7 * 86400_000, Date.now() - 600_000), { maxTimeMS: 60_000 })).deletedCount;
  const message = `${PROBE_PREFIX}${runId}`;
  const startedMs = Date.now();
  let httpStatus = null;
  let error = null;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'sourcelibrary-logging-heartbeat/1 (+https://sourcelibrary.org)' },
      body: JSON.stringify({ message, source: PROBE_SOURCE, url: '/heartbeat-probe' }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    httpStatus = res.status;
  } catch (e) {
    error = `${e.name}: ${e.message}`;
  }
  let row = null;
  if (httpStatus !== null) {
    // Look even after a non-200: what matters is whether a row was stored.
    for (let waited = 0; ; waited += 2000) {
      row = await col.findOne({ ...probeRows(startedMs - 60_000), message }, { projection: { _id: 1 }, maxTimeMS: 30_000 });
      if (row || waited >= readbackMs) break;
      await sleep(2000);
    }
  }
  // A failed delete is not a failed writer: the next run's sweep removes the row.
  if (row) await col.deleteOne({ _id: row._id }).catch((e) => console.error(`[logging-heartbeat] test row not deleted (${e.message}); the next run sweeps it`));
  return {
    kind: 'probe', key: 'application_errors.write', what: 'POST /api/errors (src/app/api/errors/route.ts)',
    url, runId, httpStatus, error, landed: Boolean(row), ms: Date.now() - startedMs, swept,
    ...judgeProbe({ landed: Boolean(row) }),
  };
}

/** Counts and verdicts for every check at `now`. Reads only, apart from the probe's own row. */
export async function measure(db, now, { simulateMissing = null, armed = {}, probeUrl = PROBE_URL } = {}) {
  const H = 3600_000;
  const to = now;
  const from = new Date(now.getTime() - WINDOW_HOURS * H);
  const results = [];
  const currentOf = {};
  for (const check of CHECKS) {
    const seen = await firstSeen(db, check);
    let current = seen ? await countWindow(db, check, from, to) : 0;
    if (simulateMissing === check.key) current = 0;
    currentOf[check.key] = current;
    const baseline = [];
    for (let d = 1; d <= BASELINE_DAYS && seen; d++) {
      const bFrom = new Date(from.getTime() - d * 24 * H);
      if (bFrom < seen) break;
      baseline.push(await countWindow(db, check, bFrom, new Date(to.getTime() - d * 24 * H)));
    }
    results.push({ kind: 'arrival', key: check.key, what: check.what, current, baselineDays: baseline.length, ...(check.info ? { info: true } : {}), ...judgeArrival(current, baseline) });
  }
  for (const f of FIELD_CHECKS) {
    const check = CHECKS.find((c) => c.key === f.of);
    const total = currentOf[f.of];
    const withField = total > 0 ? await countWindow(db, check, from, to, f.has) : 0;
    results.push({ kind: 'field', key: f.key, what: f.what, total, withField, ...judgeField(withField, total, Boolean(armed[f.key])) });
  }
  // After the counts, so the test row is never in them.
  results.push(await probeErrorWriter(db, { url: probeUrl, runId: `${now.toISOString()}-${process.pid}` }));
  return results;
}

function table(results) {
  const lines = [];
  for (const r of results) {
    if (r.kind === 'probe') {
      lines.push(`${r.status.padEnd(8)} ${r.key.padEnd(22)} test row ${r.landed ? 'stored and read back' : 'NOT stored'}   HTTP ${r.httpStatus ?? r.error}   ${r.ms} ms   run ${r.runId}${r.swept ? `   swept ${r.swept} left-over test rows` : ''}`);
    } else if (r.info) {
      lines.push(`${'info'.padEnd(8)} ${r.key.padEnd(22)} ${String(r.current).padStart(8)} rows / ${WINDOW_HOURS} h   normal ${r.expected ?? '-'}   (volume only, never pages; the writer is judged by its test row)`);
    } else if (r.kind === 'arrival') {
      lines.push(`${r.status.padEnd(8)} ${r.key.padEnd(22)} ${String(r.current).padStart(8)} rows / ${WINDOW_HOURS} h   normal ${r.expected ?? '-'}   alarm under ${r.threshold ?? '-'}   (${r.baselineDays} baseline days)`);
    } else {
      lines.push(`${r.status.padEnd(8)} ${r.key.padEnd(22)} ${r.share === null ? '       -' : String(Math.round(r.share * 100)).padStart(7) + '%'} of ${r.total} rows   ${r.armed ? 'armed' : 'not armed yet'}`);
    }
  }
  return lines.join('\n');
}

const MARKER = path.join(os.tmpdir(), 'sl-logging-heartbeat-cannot-run');

async function cannotRun(reason, { push }) {
  console.error(`[logging-heartbeat] COULD NOT RUN: ${reason}`);
  let last = 0;
  try { last = fs.statSync(MARKER).mtimeMs; } catch { /* no marker yet */ }
  if (push && Date.now() - last > WINDOW_HOURS * 3600_000) {
    try {
      fs.writeFileSync(MARKER, new Date().toISOString());
      await ntfyPost(null, {
        method: 'POST',
        headers: { Title: 'Logging heartbeat could not run', Priority: 'high', Tags: 'rotating_light' },
        body: `${reason}\nNothing is checking that analytics rows arrive until this runs again. Log: /var/log/sourcelibrary/logging-heartbeat.log`,
      });
    } catch (e) {
      console.error(`[logging-heartbeat] ntfy failed: ${e.message}`);
    }
  }
  process.exit(2);
}

async function run() {
  const args = process.argv.slice(2);
  const DRY = args.includes('--dry-run');
  const JSON_OUT = args.includes('--json');
  const simulateMissing = args.find((a) => a.startsWith('--simulate-missing='))?.split('=')[1] ?? null;
  if (simulateMissing && !DRY) { console.error('--simulate-missing needs --dry-run'); process.exit(2); }
  if (simulateMissing && !CHECKS.some((c) => c.key === simulateMissing)) { console.error(`unknown type ${simulateMissing}`); process.exit(2); }
  const probeUrl = args.find((a) => a.startsWith('--probe-url='))?.slice('--probe-url='.length) ?? PROBE_URL;
  if (probeUrl !== PROBE_URL && !DRY) { console.error('--probe-url needs --dry-run'); process.exit(2); }

  const uri = process.env.MONGODB_URI;
  if (!uri) await cannotRun('MONGODB_URI is not set', { push: !DRY });

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20_000 });
  let exit = 0;
  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const state = (await db.collection('system_config').findOne({ _id: STATE_ID })) || {};
    const down = state.down || {};
    const armed = state.armed || {};
    const now = new Date();
    let results = await measure(db, now, { simulateMissing, armed, probeUrl });
    let plan = planNotifications(down, results, now.toISOString());

    if (plan.newlyDown.length > 0 && !DRY) {
      // Count again before the first page of an outage.
      await new Promise((r) => setTimeout(r, CONFIRM_WAIT_MS));
      const again = new Date();
      results = await measure(db, again, { armed, probeUrl });
      plan = planNotifications(down, results, again.toISOString());
    }

    const judged = results.filter((r) => !r.info && (r.status === 'ok' || r.status === 'low')).length;
    const low = results.filter((r) => !r.info && r.status === 'low');
    if (JSON_OUT) console.log(JSON.stringify({ at: now.toISOString(), judged, results }, null, 2));
    else {
      console.log(`[logging-heartbeat] ${now.toISOString()} judged ${judged} of ${results.length} checks; ${low.length} low; ${Object.keys(plan.nextDown).length} in an outage already paged or paging now`);
      console.log(table(results));
    }
    if (judged === 0) await cannotRun('no check could be judged: every type is sparse or learning, which is itself not normal', { push: !DRY });

    if (plan.newlyDown.length > 0) {
      const title = `Logging gap: ${plan.newlyDown.map((r) => r.key).join(', ')}`.slice(0, 120);
      const body = pageText(plan.newlyDown);
      if (DRY) console.log(`\n--dry-run, would page:\n${title}\n${body}`);
      else await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: 'high', Tags: 'rotating_light' }, body });
    }
    if (plan.recovered.length > 0) {
      const body = plan.recovered.map((r) => `${r.key}: rows are arriving again (down since ${r.since}).`).join('\n');
      if (DRY) console.log(`\n--dry-run, would send the recovery note:\n${body}`);
      else await ntfyPost(null, { method: 'POST', headers: { Title: 'Logging gap closed', Priority: 'low', Tags: 'white_check_mark' }, body });
    }

    if (!DRY) {
      const nextArmed = { ...armed };
      for (const r of results) if (r.kind === 'field' && r.armed) nextArmed[r.key] = true;
      await db.collection('system_config').updateOne(
        { _id: STATE_ID },
        { $set: { down: plan.nextDown, armed: nextArmed, last_run: now, last_low: low.map((r) => r.key), updated_at: new Date() } },
        { upsert: true },
      );
      try { fs.unlinkSync(MARKER); } catch { /* none */ }
    }
    exit = low.length > 0 ? 1 : 0;
  } catch (e) {
    await client.close().catch(() => {});
    await cannotRun(`${e.name}: ${e.message}`, { push: !process.argv.includes('--dry-run') });
  }
  await client.close();
  process.exit(exit);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
