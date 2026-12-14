#!/usr/bin/env node
/**
 * Edge cache, daily (v3 #1051): how much of the site Cloudflare's cache answers, one row per UTC day,
 * and one alarm when a full day's share of book pages falls well below its own recent level.
 *
 * PRIOR ART: scripts/workers/edge-stops-daily.mjs — the same Cloudflare dataset and token; this reuses its
 * cfQuery and ZONE. scripts/workers/edge-traffic-log.mjs — keeps every request by client, outcome and path,
 * but not by cache status, upper tier or time to first byte, and its day is 100-300 KB; a cache share is a
 * different question, so a sibling script with its own row, not more keys there. scripts/audit/
 * web-origin-fallbacks.mjs — reads the Worker's Analytics Engine dataset `sl_web_origin`; this reuses its
 * `sql()` and its counting rule SUM(_sample_interval * double3). scripts/workers/edge-crawl-alert.mjs —
 * BOOK_PATH_LIKES (the book pages, locale prefixes included).
 *
 * Why it exists: on 2026-11-25 Derek asked whether the site is "connected to Cloudflare edge caching as well
 * as it was before". Answering took three hand queries (v3 #834), one of which first read as an outage that
 * was not one (Cloudflare's own Early Hints lookups, below). Cloudflare keeps this data 31 days.
 *
 * What a row says, ops_reports `edge-cache-<day>` (type `edge_cache_daily`), for the main host only:
 *   html  HTML answered 200 to a visitor: requests, logged, from_cache, share, by_status, miss_ttfb_ms {p50, p95}
 *   book  the same for book pages alone (/book/*, and its /es /la /nl /zh copies)
 *   box   pages a web box was asked for, from the Worker's own counters: requests, points, hit, miss, bypass, share.
 *         Only outcome `box` (a box answered); hits are the Worker's Cache API, per data centre, never tiered.
 *   tier  every visitor request on the host: requests, through_upper_tier, share, top upper-tier data centres
 *   x5    5xx answered to a visitor on the host: requests, logged, by_status
 *   probe our own canary's requests (a random `?_probe=` that misses on purpose), left out of html and book
 *   speed reader speed by origin (v3 #1093), from the Worker's own timings: per path (SPEED_PATHS: bucket readers
 *         kept on Vercel against bucket readers sent to a box, and the rest) requests, points, p50/p95/p99 ms to the
 *         origin's headers, share over SLOW_MS; and `hours`, the two reader paths per UTC hour. Vercel's figure
 *         includes Cloudflare cache hits for Vercel's answers; see summariseSpeed().
 *   errors: { zone, box, speed } when a source could not be read; that part of the row is null, never zero.
 *
 * The definitions, which every number here depends on:
 *   - VISITOR means requestSource "eyeball". Unfiltered, the host reads about 73,000 5xx an hour, all of them
 *     Cloudflare's own Early Hints lookups (requestSource earlyHintsCache, status 504, origin never asked).
 *     tests/unit/edge-cache-daily.test.ts pins the filter on every Cloudflare query.
 *   - FROM THE CACHE means answered without asking the origin: hit, revalidated, updating, stale (FROM_CACHE).
 *     expired, miss, bypass and dynamic went to the origin.
 *   - Counts are Cloudflare's sample-adjusted estimates; `logged` is how many rows Cloudflare actually logged
 *     behind them (count / avg.sampleInterval). A count with fewer than MIN_LOGGED logged rows is printed as an
 *     estimate ("~"), never as a count.
 *
 * The alarm (ALARM below; the line and the days it was derived from are in the PR for #1051): on a FULL UTC day,
 * the book-page share is LOW when it is under ALARM.ratio x the median of the previous ALARM.baselineDays days
 * that have a reading, with at least ALARM.minBaseline of them and ALARM.minLogged logged book requests that day.
 * WHICH share (bookReading(), 2026-12-03): the zone's, until the Worker `sourcelibrary-web-origin` answers
 * WORKER_ANSWERED of the day's book pages; from then the Worker's own (shared-path hits over shared-path pages,
 * at least ALARM.minPoints points), because the zone labels every request the Worker answered `none`. A day is
 * compared only with earlier days read the same way, so the first ALARM.minBaseline such days are not judged.
 * One high-priority ntfy page per day at most (system_config `edge_cache_state`), and one low-priority line when it
 * clears. A day Cloudflare did not answer for is NO READING: said once, never read as a drop.
 *
 * The morning digest (scripts/maintenance/ntfy-morning-digest.mjs) prints the newest row as one line.
 *
 * Usage (CLOUDFLARE_API_TOKEN_READ for zone analytics; CF_ANALYTICS_TOKEN + R2_ACCOUNT_ID for box pages; MONGODB_URI):
 *   node --env-file=.env.production.local scripts/workers/edge-cache-daily.mjs            # yesterday and the day before
 *   ... --day 2026-11-24          # one day (backfill: does not move the alarm state)
 *   ... --backfill                # every full day Cloudflare still holds (31 days), oldest first
 *   ... --dry-run [--json FILE]   # print, write nothing, push nothing
 *   ... --no-push                 # write rows and move state, send nothing
 *   ... --seed-low                # with --dry-run: judge yesterday as if its book share (zone and Worker) were a quarter of itself
 * Exit: 0 clean, 1 the alarm fires, 2 the check could not run (no reading).
 */
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { cfQuery, ZONE } from './edge-stops-daily.mjs';
import { BOOK_PATH_LIKES } from './edge-crawl-alert.mjs';
import { sql as aeSql } from '../audit/web-origin-fallbacks.mjs';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

export const MAIN_HOST = 'sourcelibrary.org';
export const FROM_CACHE = ['hit', 'revalidated', 'updating', 'stale'];
export const PROBE_LIKE = '%_probe=%';
export const VISITOR = 'requestSource:"eyeball"';
export const MIN_LOGGED = 30;
export const RETENTION_DAYS = 31;
export const COLLECTION = 'ops_reports';
export const TYPE = 'edge_cache_daily';
const STATE_ID = 'edge_cache_state';
export const rowId = (day) => `edge-cache-${day}`;

// Derived on 2026-11-25 from the backfill of 2026-10-26 to 2026-11-25 (PR for #1051 states the numbers).
export const ALARM = { ratio: 0.4, baselineDays: 14, minBaseline: 7, minLogged: 20000, minPoints: 5000 };
/**
 * The share of a day's book pages the Worker must have answered for the alarm to read the Worker's counters
 * instead of the zone's label (bookReading(), #1051). 2026-11-30 read 26%, 2026-12-01 72%, 2026-12-02 94%.
 */
export const WORKER_ANSWERED = 0.5;
/**
 * The second way a day counts as the Worker's (#1051, 2026-12-08): the Worker's own count of box pages for readers
 * (row.box.requests) is at least BOX_OVER_ZONE x the zone's 200-HTML book pages. From 5 December the zone stopped
 * labelling Worker answers `none` (none fell to 41%, 29%, 23%) while the Worker's box pages rose past the zone's
 * whole book count (1.62x, 1.70x, 1.39x), so the `none` rule read the zone again and paged 7 December at 1.0%
 * "against a usual 12.0%", a Vercel-era median. The last zone-read days stay zone: 30 Nov 0.59x, 4 Dec 0.43x.
 */
export const BOX_OVER_ZONE = 1;
/** What judgeDay() needs of a stored day. Without `box`, every stored Worker day reads as no reading and the baseline never fills. */
export const HISTORY_FIELDS = { day: 1, complete: 1, book: 1, box: 1, errors: 1 };

// The first full day with Tiered Cache on, and what it is compared against (#1051, posted on #834 once).
export const FIRST_REPORT = { day: '2026-11-26', against: ['2026-11-18', '2026-11-25'], issue: 834, repo: 'Embassy-of-the-Free-Mind/sourcelibrary-v3' };

const dayStr = (d) => d.toISOString().slice(0, 10);
export const nextDay = (day) => dayStr(new Date(Date.parse(`${day}T00:00:00Z`) + 864e5));
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const pct = (x) => (x == null ? '?' : `${(x * 100).toFixed(1)}%`);

// ───────────────────────────────────────────── Cloudflare zone analytics

const bookPaths = () => `OR:[${BOOK_PATH_LIKES.map((p) => `{clientRequestPath_like:"${p}"}`).join(', ')}]`;

/** Every alias of the day's one GraphQL request. Each filter starts from `base`, which carries the visitor filter. */
export function zoneQuery(day, zone = ZONE) {
  const base = `datetime_geq:"${day}T00:00:00Z", datetime_lt:"${nextDay(day)}T00:00:00Z", ${VISITOR}, clientRequestHTTPHost:"${MAIN_HOST}"`;
  const html = `${base}, edgeResponseStatus:200, edgeResponseContentTypeName:"html", clientRequestQuery_notlike:"${PROBE_LIKE}"`;
  const byCache = 'count avg { sampleInterval } dimensions { cacheStatus } quantiles { edgeTimeToFirstByteMsP50 edgeTimeToFirstByteMsP95 }';
  const parts = [
    `html: httpRequestsAdaptiveGroups(limit:20, filter:{${html}}, orderBy:[count_DESC]) { ${byCache} }`,
    `book: httpRequestsAdaptiveGroups(limit:20, filter:{${html}, ${bookPaths()}}, orderBy:[count_DESC]) { ${byCache} }`,
    `all: httpRequestsAdaptiveGroups(limit:1, filter:{${base}}) { count avg { sampleInterval } }`,
    `tiers: httpRequestsAdaptiveGroups(limit:12, filter:{${base}, upperTierColoName_neq:""}, orderBy:[count_DESC]) { count dimensions { upperTierColoName } }`,
    `tiered: httpRequestsAdaptiveGroups(limit:1, filter:{${base}, upperTierColoName_neq:""}) { count avg { sampleInterval } }`,
    `x5: httpRequestsAdaptiveGroups(limit:20, filter:{${base}, edgeResponseStatus_geq:500}, orderBy:[count_DESC]) { count avg { sampleInterval } dimensions { edgeResponseStatus } }`,
    `probe: httpRequestsAdaptiveGroups(limit:1, filter:{${base}, clientRequestQuery_like:"${PROBE_LIKE}"}) { count avg { sampleInterval } }`,
  ];
  return `{viewer{zones(filter:{zoneTag:"${zone}"}){\n${parts.join('\n')}\n}}}`;
}

/** Rows Cloudflare logged behind a group's count. A group with no avg is taken as unsampled. */
export const logged = (g) => (g ? g.count / Math.max(1, g.avg?.sampleInterval || 1) : 0);

/** One cache-share block from groups by cacheStatus. */
export function cacheShare(groups) {
  const by_status = {};
  let requests = 0, rows = 0, from_cache = 0, miss = null;
  for (const g of groups || []) {
    const s = g.dimensions.cacheStatus || 'none';
    by_status[s] = { requests: g.count, logged: Math.round(logged(g)) };
    requests += g.count;
    rows += logged(g);
    if (FROM_CACHE.includes(s)) from_cache += g.count;
    if (s === 'miss') miss = g;
  }
  return {
    requests, logged: Math.round(rows), from_cache,
    share: requests ? from_cache / requests : null,
    by_status,
    miss_ttfb_ms: miss?.quantiles ? { p50: miss.quantiles.edgeTimeToFirstByteMsP50, p95: miss.quantiles.edgeTimeToFirstByteMsP95, logged: Math.round(logged(miss)) } : null,
  };
}

/** The zone half of a row from the GraphQL answer. Throws when the host reads zero: that is no reading. */
export function summariseZone(z) {
  const html = cacheShare(z.html);
  if (!html.requests) throw new Error(`Cloudflare returned no HTML requests for ${MAIN_HOST}`);
  const all = z.all?.[0]?.count ?? 0;
  const tiered = z.tiered?.[0]?.count ?? 0;
  const x5 = { requests: 0, logged: 0, by_status: {} };
  for (const g of z.x5 || []) {
    x5.requests += g.count;
    x5.logged += logged(g);
    x5.by_status[g.dimensions.edgeResponseStatus] = g.count;
  }
  x5.logged = Math.round(x5.logged);
  return {
    html,
    book: cacheShare(z.book),
    tier: {
      requests: all, through_upper_tier: tiered, logged: Math.round(logged(z.tiered?.[0])),
      share: all ? tiered / all : null,
      top: (z.tiers || []).map((g) => ({ colo: g.dimensions.upperTierColoName, requests: g.count })),
    },
    x5,
    probe: { requests: z.probe?.[0]?.count ?? 0, logged: Math.round(logged(z.probe?.[0])) },
  };
}

// ───────────────────────────────────────────── the Worker's counters (Analytics Engine)

export function boxQuery(day) {
  return `SELECT blob5 AS cache, blob4 AS box, SUM(_sample_interval * double3) AS n, count() AS points FROM sl_web_origin
WHERE blob3 = 'page' AND blob1 = 'box' AND blob7 != 'bot' AND timestamp >= toDateTime('${day} 00:00:00') AND timestamp < toDateTime('${nextDay(day)} 00:00:00')
GROUP BY cache, box`;
}

/**
 * hit / (hit + miss + bypass) of pages a box answered for readers (crawlers left out in boxQuery, #1314: they never
 * use an edge copy, so counting them would only dilute the readers' hit share). `points` is the evidence behind the weighted counts.
 * `shared_hit`: the hits that came from the shared zone-cache copy (blob4 `shared`, #1111) rather than the
 * Worker's per-data-centre Cache API (blob4 `cache`); `shared`: every page that took the shared path.
 */
export function summariseBox(rows) {
  const out = { requests: 0, points: 0, hit: 0, miss: 0, bypass: 0, shared: 0, shared_hit: 0, shared_points: 0, share: null };
  for (const r of rows || []) {
    const n = Number(r.n) || 0;
    out.requests += n;
    out.points += Number(r.points) || 0;
    if (['hit', 'miss', 'bypass'].includes(r.cache)) out[r.cache] += n;
    if (r.box === 'shared') { out.shared += n; out.shared_points += Number(r.points) || 0; if (r.cache === 'hit') out.shared_hit += n; }
  }
  out.share = out.requests ? out.hit / out.requests : null;
  for (const k of ['requests', 'hit', 'miss', 'bypass', 'shared', 'shared_hit']) out[k] = Math.round(out[k]);
  return out;
}

// ───────────────────────────────────────────── reader speed by origin (v3 #1093)

/**
 * Which way a book page went, from the Worker's own point (blob1 outcome, blob2 reason, blob5 edge cache,
 * blob7 who was sent to a box). The fair comparison is `vercel_reader` against `box_reader`: both are
 * anonymous readers the Worker's random bucket assigned (blob2 / blob7 'bucket'), one kept on Vercel, one
 * sent to a box. `vercel_other` is bots, signed-in sessions and /read; `box_staff` is our own checks.
 * Analytics Engine has no multiIf, so the expression nests if().
 */
export const SPEED_PATHS = ['vercel_reader', 'box_reader', 'box_edge_hit', 'fallback', 'vercel_other', 'box_staff', 'box_bot'];
// `box_bot` (#1314): a crawler sent to a box under BOT_PERCENT (blob7 'bot'), kept out of `box_reader` so the
// reader comparison stays readers against readers. Bots never use an edge copy, so none is an edge hit.
export const PATH_EXPR = "if(blob1 = 'box' AND blob7 = 'staff', 'box_staff', if(blob1 = 'box' AND blob7 = 'bot', 'box_bot', if(blob1 = 'box' AND blob5 = 'hit', 'box_edge_hit', if(blob1 = 'box', 'box_reader', if(blob1 = 'vercel' AND blob2 = 'bucket', 'vercel_reader', if(blob1 = 'vercel', 'vercel_other', blob1))))))";
/** The first box's time limit before the Worker tries the other box (workers/web-origin); "slow" means over it. */
export const SLOW_MS = 1500;
const W = '_sample_interval * double3';
const speedCols = `SUM(${W}) AS n, count() AS points,
  quantileExactWeighted(0.5)(double1, toUInt32(${W})) AS p50,
  quantileExactWeighted(0.95)(double1, toUInt32(${W})) AS p95,
  quantileExactWeighted(0.99)(double1, toUInt32(${W})) AS p99,
  SUM(if(double1 > ${SLOW_MS}, ${W}, 0.0)) AS slow`;
const dayWhere = (day) => `blob3 = 'page' AND timestamp >= toDateTime('${day} 00:00:00') AND timestamp < toDateTime('${nextDay(day)} 00:00:00')`;

/** One row per path for the day: weighted count, the Worker's points behind it, ms quantiles, and requests over SLOW_MS. */
export function speedQuery(day) {
  return `SELECT ${PATH_EXPR} AS path, ${speedCols} FROM sl_web_origin WHERE ${dayWhere(day)} GROUP BY path`;
}

/** The same per UTC hour, for the two paths a reader is compared on. */
export function speedHourlyQuery(day) {
  return `SELECT ${PATH_EXPR} AS path, toStartOfHour(timestamp) AS hour, ${speedCols} FROM sl_web_origin WHERE ${dayWhere(day)} GROUP BY path, hour ORDER BY hour`;
}

const speedCell = (r) => {
  const n = Number(r.n) || 0;
  return { requests: Math.round(n), points: Number(r.points) || 0, p50: Number(r.p50), p95: Number(r.p95), p99: Number(r.p99), slow_share: n ? (Number(r.slow) || 0) / n : null };
};

/**
 * The row's `speed` block. ms is the Worker's time from the request to the origin's headers: for a box, its
 * render (or its own saved copy); for Vercel, a fetch that passes through Cloudflare's cache, so `vercel_*`
 * mixes Vercel renders with edge hits. The zone's book.miss_ttfb_ms is the uncached reference.
 */
export function summariseSpeed(rows, hourly = []) {
  const paths = {};
  for (const r of rows || []) if (SPEED_PATHS.includes(r.path)) paths[r.path] = speedCell(r);
  const byHour = new Map();
  for (const r of hourly || []) {
    if (r.path !== 'vercel_reader' && r.path !== 'box_reader') continue;
    const hour = String(r.hour).slice(11, 13);
    if (!byHour.has(hour)) byHour.set(hour, { hour });
    byHour.get(hour)[r.path] = speedCell(r);
  }
  return { slow_ms: SLOW_MS, paths, hours: [...byHour.values()].sort((a, b) => (a.hour < b.hour ? -1 : 1)) };
}

/** "p50/p95 ms (n)" for one path, or null. A path with under MIN_LOGGED points is an estimate (~). */
export function speedText(p) {
  if (!p || !p.requests) return null;
  return `${Math.round(p.p50)}/${Math.round(p.p95)} ms${p.points < MIN_LOGGED ? ` (~${p.points} pts)` : ''}`;
}

async function readDay(day) {
  const row = { _id: rowId(day), type: TYPE, day, host: MAIN_HOST, html: null, book: null, tier: null, x5: null, probe: null, box: null, speed: null, errors: {}, fetched_at: new Date() };
  row.complete = Date.now() >= Date.parse(`${nextDay(day)}T00:00:00Z`);
  try {
    Object.assign(row, summariseZone(await cfQuery(zoneQuery(day))));
  } catch (e) { row.errors.zone = String(e.message || e).slice(0, 300); }
  try {
    const r = await aeSql(boxQuery(day));
    row.box = r.missing ? null : summariseBox(r.rows);
    if (r.missing) row.errors.box = 'dataset sl_web_origin not found';
  } catch (e) { row.errors.box = String(e.message || e).slice(0, 300); }
  try {
    const d = await aeSql(speedQuery(day));
    const h = d.missing ? { rows: [] } : await aeSql(speedHourlyQuery(day));
    row.speed = d.missing ? null : summariseSpeed(d.rows, h.rows);
    if (d.missing) row.errors.speed = 'dataset sl_web_origin not found';
  } catch (e) { row.errors.speed = String(e.message || e).slice(0, 300); }
  return row;
}

// ───────────────────────────────────────────── the alarm

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * What the alarm reads for a day's book pages, and from where (#1051, 2026-12-03). The zone labels a visitor's
 * request `none` when the Worker `sourcelibrary-web-origin` answered it, whatever the Worker's own shared copy
 * did. So on a day the Worker answered WORKER_ANSWERED or more of the book pages, the zone's share cannot see
 * them (2026-12-02: 0.2%, with 94% `none`, paged as a drop that did not happen), and the reading is the Worker's
 * own: hits over pages on its shared path (box.shared_hit / box.shared, #1111; crawlers never take that path).
 * Returns null for a row with no book reading, and share null when the Worker's counters gave no shared pages.
 */
export function bookReading(row) {
  const b = row?.book;
  if (!b || b.share == null) return null;
  const worker_answered = b.requests ? (b.by_status?.none?.requests ?? 0) / b.requests : 0;
  const x = row.box;
  const box_over_zone = b.requests && x?.requests ? x.requests / b.requests : 0;
  if (worker_answered < WORKER_ANSWERED && box_over_zone < BOX_OVER_ZONE) return { source: 'zone', share: b.share, evidence: b.logged, worker_answered };
  if (!x || !x.shared) return { source: 'worker', share: null, evidence: 0, worker_answered, box_over_zone };
  // A row stored before shared_points existed has only the weighted count, which is never under its points.
  return { source: 'worker', share: x.shared_hit / x.shared, evidence: x.shared_points ?? x.shared, worker_answered, box_over_zone };
}

/**
 * Judge one day against the rows before it. `history` is any rows (older, newer, the day itself), each
 * { day, complete, book, box }. Returns { state: 'ok' | 'low' | 'no_reading' | 'thin' | 'part_day' | 'no_baseline', ... }.
 * A day is compared only with earlier days read from the same source (bookReading()): the zone's share and the
 * Worker's are different instruments, and a median across both is a number about neither.
 */
export function judgeDay(row, history, o = ALARM) {
  const day = row.day;
  if (!row.book || row.book.share == null || row.errors?.zone) return { state: 'no_reading', day, line: `Edge cache ${day}: no reading (${row.errors?.zone || 'no book-page row'}). Not a drop: Cloudflare did not answer.` };
  const r = bookReading(row);
  const viaWorker = r.source === 'worker';
  if (viaWorker && r.share == null) return { state: 'no_reading', day, source: r.source, line: `Edge cache ${day}: no reading (the Worker answered ${pct(r.worker_answered)} of book pages, and its counters gave no shared-path pages${row.errors?.box ? `: ${row.errors.box}` : ''}). Not a drop.` };
  if (!row.complete) return { state: 'part_day', day, line: `Edge cache ${day}: part-day, not judged.` };
  if (!viaWorker && r.evidence < o.minLogged) return { state: 'thin', day, share: r.share, source: r.source, line: `Edge cache ${day}: ${fmt(r.evidence)} logged book requests, under ${fmt(o.minLogged)}; not judged.` };
  if (viaWorker && r.evidence < o.minPoints) return { state: 'thin', day, share: r.share, source: r.source, line: `Edge cache ${day}: ${fmt(r.evidence)} Worker points on the shared path, under ${fmt(o.minPoints)}; not judged.` };
  const what = viaWorker
    ? `book pages ${pct(r.share)} from the Worker's shared copy (${r.worker_answered >= WORKER_ANSWERED ? `the Worker answered ${pct(r.worker_answered)} of them` : `the Worker sent ${r.box_over_zone.toFixed(2)}x the zone's book pages to a box`}, so the zone's own ${pct(row.book.share)} cannot see them)`
    : `book pages ${pct(r.share)} from the cache`;
  const before = history
    .filter((h) => h.day < day && h.complete && !h.errors?.zone)
    .map((h) => ({ day: h.day, r: bookReading(h) }))
    .filter((h) => h.r && h.r.source === r.source && h.r.share != null)
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .slice(0, o.baselineDays);
  if (before.length < o.minBaseline) {
    const line = viaWorker
      ? `Edge cache ${day}: ${what}; ${before.length} earlier day(s) read that way, ${o.minBaseline} needed; not judged.`
      : `Edge cache ${day}: only ${before.length} earlier days with a reading; not judged.`;
    return { state: 'no_baseline', day, share: r.share, source: r.source, line };
  }
  const usual = median(before.map((h) => h.r.share));
  const bar = usual * o.ratio;
  const low = r.share < bar;
  const line = `Edge cache ${day}: ${what}, against a usual ${pct(usual)} (median of ${before.length} days); the alarm line is ${pct(bar)}.`;
  return { state: low ? 'low' : 'ok', day, share: r.share, source: r.source, usual, bar, baseline: before.map((h) => h.day), line };
}

/** One ntfy message on a change of state, or null. `prev` is the stored state. At most one page per day. */
export function alarmMessage(verdict, prev = {}) {
  const was = prev.state;
  if (verdict.state === 'low') {
    if (prev.paged_day === verdict.day) return null;
    return {
      title: `Edge cache share fell: book pages ${pct(verdict.share)} on ${verdict.day}`,
      priority: 'high',
      body: `${verdict.line}\n\nWhat to read next: (1) the row, ops_reports edge-cache-${verdict.day} (by_status, tier, x5) and the morning digest line; (2) Cloudflare Caching > Tiered Cache and Cache Rules, and the audit log for that day; (3) a release that changed Cache-Control or CDN-Cache-Control on /book/* (.claude/docs/invariants/deploy-and-caching.md); (4) a crawler burst that reads a new page each time (scripts/workers/edge-crawl-alert.mjs) dilutes the share without anything breaking. #1051`,
    };
  }
  if (verdict.state === 'no_reading') {
    if (was === 'no_reading') return null;
    const where = verdict.source === 'worker'
      ? 'The Worker answered most book pages that day, so the reading is its own counters: CF_ANALYTICS_TOKEN and R2_ACCOUNT_ID on main, then boxQuery in scripts/workers/edge-cache-daily.mjs. Counters that answer with no shared-path pages mean the shared copy is off (BOX_SHARED in workers/web-origin/wrangler.toml) or its breaker stayed open.'
      : 'For the check itself: CLOUDFLARE_API_TOKEN_READ on main, then zoneQuery in scripts/workers/edge-cache-daily.mjs.';
    return { title: 'Edge cache check: no reading', priority: 'default', body: `${verdict.line}\n\n${where} #1051` };
  }
  if (verdict.state === 'ok' && (was === 'low' || was === 'no_reading')) {
    return { title: 'Edge cache: cleared', priority: 'low', body: verdict.line };
  }
  return null;
}

// ───────────────────────────────────────────── what a person reads

const est = (n, rows) => (rows < MIN_LOGGED ? `~${fmt(n)} (${fmt(rows)} logged)` : fmt(n));

/** The morning digest's one line. */
export function digestLine(row) {
  if (!row) return 'Edge cache: no row yet (scripts/workers/edge-cache-daily.mjs, #1051)';
  if (row.errors?.zone || !row.book) return `Edge cache ${row.day}: no reading (${String(row.errors?.zone || 'no book-page row').slice(0, 80)})`;
  const ttfb = row.book.miss_ttfb_ms ? ` · miss TTFB ${row.book.miss_ttfb_ms.p50}/${row.book.miss_ttfb_ms.p95} ms` : '';
  const box = row.box ? ` · box ${row.box.requests ? `${pct(row.box.share)} of ${est(row.box.requests, row.box.points)}${row.box.shared_hit ? ` (${fmt(row.box.shared_hit)} from the shared copy)` : ''}` : 'none sent'}` : ` · box ${row.errors?.box ? 'unreadable' : '?'}`;
  const tier = row.tier ? ` · upper tier ${pct(row.tier.share)}` : '';
  const verdict = row.verdict ? ` [${row.verdict.state}${row.verdict.usual != null ? `, usual ${pct(row.verdict.usual)}` : ''}]` : '';
  const sp = row.speed?.paths;
  const speed = sp && (sp.vercel_reader || sp.box_reader)
    ? ` · reader speed p50/p95: Vercel ${speedText(sp.vercel_reader) ?? 'none'}, box ${speedText(sp.box_reader) ?? 'none'}`
    : '';
  const r = bookReading(row);
  const book = r?.source === 'worker'
    ? `book pages ${r.share == null ? '?' : pct(r.share)} from the Worker's shared copy (it answered ${pct(r.worker_answered)}; zone ${pct(row.book.share)})`
    : `book pages ${pct(row.book.share)} from cache`;
  return `Edge cache ${row.day}${row.complete ? '' : ' (part-day)'}: ${book}, all HTML ${pct(row.html.share)}${box}${tier}${ttfb} · 5xx ${est(row.x5.requests, row.x5.logged)}${speed}${verdict}`;
}

/** The printed table for one or more rows (the log, and the first report on #834). */
export function tableMarkdown(rows) {
  const cols = rows.map((r) => r.day.slice(5));
  const cell = (fn) => rows.map((r) => { try { return fn(r) ?? 'no reading'; } catch { return 'no reading'; } });
  const line = (label, cells) => `| ${label} | ${cells.join(' | ')} |`;
  return [
    `| Day | ${cols.join(' | ')} |`,
    `|---|${cols.map(() => '---:').join('|')}|`,
    line('`/book/*` HTML 200, thousands', cell((r) => fmt(r.book.requests / 1000))),
    line('`/book/*` from the edge cache', cell((r) => pct(r.book.share))),
    line('all HTML from the edge cache', cell((r) => pct(r.html.share))),
    line('`/book/*` miss, time to first byte: median / slowest 5%', cell((r) => r.book.miss_ttfb_ms && `${r.book.miss_ttfb_ms.p50} / ${r.book.miss_ttfb_ms.p95} ms`)),
    line('requests through an upper tier', cell((r) => pct(r.tier.share))),
    line('box pages from the Worker cache', cell((r) => (!r.box ? null : r.box.requests ? `${pct(r.box.share)} of ${est(r.box.requests, r.box.points)}` : 'none sent'))),
    line('5xx answered to a visitor', cell((r) => est(r.x5.requests, r.x5.logged))),
    line('bucket readers on Vercel, ms to headers: median / slowest 5%', cell((r) => r.speed && (speedText(r.speed.paths.vercel_reader) ?? 'none'))),
    line('bucket readers on a box, ms to headers: median / slowest 5%', cell((r) => r.speed && (speedText(r.speed.paths.box_reader) ?? 'none'))),
  ].join('\n');
}

/** The first report (#834): FIRST_REPORT.day against its baseline days. */
export function firstReport(target, baseline) {
  const shares = baseline.filter((r) => r.book?.share != null);
  const b = shares.map((r) => r.book.share);
  const ttfb = shares.map((r) => r.book.miss_ttfb_ms?.p50).filter((x) => x != null);
  const t = target.book;
  const rise = t && b.length ? (t.share > Math.max(...b) ? 'above every one of' : t.share > median(b) ? 'above the median of' : 'not above the median of') : null;
  const slower = t?.miss_ttfb_ms && ttfb.length ? (t.miss_ttfb_ms.p50 > Math.max(...ttfb) ? 'slower than on any of' : t.miss_ttfb_ms.p50 > median(ttfb) ? 'slower than the median of' : 'not slower than the median of') : null;
  return [
    `**Edge cache, ${target.day} (the first full UTC day with Tiered Cache on) against ${baseline[0].day.slice(5)} to ${baseline[baseline.length - 1].day.slice(5)}.** Written by \`scripts/workers/edge-cache-daily.mjs\` (#1051) from Cloudflare's request analytics, visitors only (\`requestSource\` eyeball), HTML answered 200 on the main host, our canary's \`?_probe=\` requests left out. Sample-adjusted estimates. "From the edge cache" is hit, revalidated, updating or stale: answered without asking the origin.`,
    '',
    tableMarkdown([...baseline, target]),
    '',
    t ? `- **Did the share rise?** Book pages ${pct(t.share)} on ${target.day}, ${rise} the ${b.length} days before (median ${pct(median(b))}).` : `- ${target.day}: no reading.`,
    slower ? `- **Did misses get slower?** Median time to first byte of a book-page miss ${t.miss_ttfb_ms.p50} ms, ${slower} those days (median ${median(ttfb)} ms); slowest 5% ${t.miss_ttfb_ms.p95} ms.` : '',
    target.tier ? `- Upper tier: ${pct(target.tier.share)} of visitor requests on the host passed through one (${(target.tier.top || []).slice(0, 6).map((x) => x.colo).join(', ')}).` : '',
    '',
    `Rows: ops_reports \`edge-cache-<day>\`; one line a day in the morning digest.`,
  ].filter((x) => x !== '').join('\n');
}

// ───────────────────────────────────────────── main

async function pushNtfy(msg, noPush) {
  if (noPush) { console.log(`[edge-cache] would push: ${msg.title}`); return; }
  try {
    await ntfyPost(ntfyUrl(), { method: 'POST', headers: { Title: msg.title, Priority: msg.priority, Tags: 'zap' }, body: msg.body });
    console.log('[edge-cache] ntfy push sent');
  } catch (e) { console.error(`[edge-cache] ntfy push failed: ${e.message}`); }
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const DRY = args.includes('--dry-run');
  const NO_PUSH = DRY || args.includes('--no-push');
  const BACKFILL = args.includes('--backfill') || Boolean(arg('--day'));
  if (!process.env.CLOUDFLARE_API_TOKEN_READ) { console.error('CLOUDFLARE_API_TOKEN_READ is not set'); return 2; }

  const today = dayStr(new Date());
  let days;
  if (arg('--day')) days = [arg('--day')];
  else if (args.includes('--backfill')) {
    days = [];
    for (let n = RETENTION_DAYS - 1; n >= 1; n--) days.push(dayStr(new Date(Date.parse(`${today}T00:00:00Z`) - n * 864e5)));
  } else days = [2, 1].map((n) => dayStr(new Date(Date.parse(`${today}T00:00:00Z`) - n * 864e5)));

  const rows = [];
  for (const day of days) {
    const row = await readDay(day);
    rows.push(row);
    console.log(digestLine(row));
    for (const [k, v] of Object.entries(row.errors)) console.error(`  ${day} ${k}: ${v}`);
  }

  const client = DRY && !args.includes('--seed-low') && !arg('--json') ? null : process.env.MONGODB_URI ? new MongoClient(process.env.MONGODB_URI) : null;
  if (!DRY && !client) { console.error('MONGODB_URI is not set'); return 2; }
  if (client) await client.connect();
  const db = client?.db('bookstore');
  // A re-read never replaces a reading with no reading: Cloudflare's counts settle, its outages pass. The stored
  // reading stands in for the failed one, for the verdict as well as the row.
  for (let i = 0; db && i < rows.length; i++) {
    if (rows[i].errors.speed && !rows[i].errors.zone) {
      // Same rule for the Worker's timings: a failed re-read keeps the stored speed block (#1093).
      const prev = await db.collection(COLLECTION).findOne({ _id: rows[i]._id }, { projection: { speed: 1 } });
      if (prev?.speed) rows[i].speed = prev.speed;
    }
    if (rows[i].errors.box && !rows[i].errors.zone) {
      // And for its counters: since 2026-12-03 `box` is what the alarm reads on a Worker day (bookReading()), so a
      // failed re-read must not write null over a day the baseline needs.
      const prev = await db.collection(COLLECTION).findOne({ _id: rows[i]._id }, { projection: { box: 1 } });
      if (prev?.box) {
        console.error(`  ${rows[i].day}: kept the stored box counters (this read failed: ${rows[i].errors.box})`);
        rows[i].box = prev.box;
        rows[i].errors.box_kept = rows[i].errors.box;
        delete rows[i].errors.box;
      }
    }
    if (!rows[i].errors.zone) continue;
    const prev = await db.collection(COLLECTION).findOne({ _id: rows[i]._id });
    if (prev?.book && !prev.errors?.zone) {
      console.error(`  ${rows[i].day}: kept the stored reading (this read failed: ${rows[i].errors.zone})`);
      rows[i] = { ...prev, kept: true };
    }
  }
  const stored = db ? await db.collection(COLLECTION).find({ type: TYPE }).project(HISTORY_FIELDS).toArray() : [];
  const history = [...stored.filter((s) => !rows.some((r) => r.day === s.day)), ...rows];
  for (const row of rows) row.verdict = judgeDay(row, history);

  const newest = rows[rows.length - 1];
  let verdict = newest.verdict;
  if (args.includes('--seed-low') && newest.book) {
    const seeded = { ...newest, book: { ...newest.book, share: newest.book.share / 4 } };
    if (newest.box?.shared_hit != null) seeded.box = { ...newest.box, shared_hit: newest.box.shared_hit / 4 };
    verdict = judgeDay(seeded, history);
    console.log(`[edge-cache] SEEDED (share / 4): ${verdict.state}: ${verdict.line}`);
  }
  for (const r of rows) console.log(`  ${r.verdict.state}: ${r.verdict.line}`);
  if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify(rows, null, 1));
  const exit = verdict.state === 'no_reading' ? 2 : verdict.state === 'low' ? 1 : 0;
  if (DRY) { await client?.close(); return exit; }

  const col = db.collection(COLLECTION);
  const fresh = rows.filter((r) => !r.kept);
  for (const r of fresh) await col.replaceOne({ _id: r._id }, r, { upsert: true });
  console.log(`[edge-cache] wrote ${fresh.length} row(s) to ${COLLECTION} (${TYPE})`);

  if (!BACKFILL) {
    const state = db.collection('system_config');
    const prev = (await state.findOne({ _id: STATE_ID })) || {};
    const msg = alarmMessage(verdict, prev);
    if (msg) await pushNtfy(msg, NO_PUSH);
    const set = { state: verdict.state, day: verdict.day, line: verdict.line, checked_at: new Date() };
    if (verdict.state === 'low' && msg) set.paged_day = verdict.day;
    await state.updateOne({ _id: STATE_ID }, { $set: set }, { upsert: true });
    if (!prev.first_report_posted) await maybeFirstReport(col, state, NO_PUSH);
  }
  await client.close();
  return exit;
}

/** Post FIRST_REPORT on its issue once its day is complete and read. Marks itself done in state. */
async function maybeFirstReport(col, state, noPush) {
  const t = await col.findOne({ _id: rowId(FIRST_REPORT.day) });
  if (!t?.complete || !t.book) return;
  const base = [];
  for (let d = FIRST_REPORT.against[0]; d <= FIRST_REPORT.against[1]; d = nextDay(d)) {
    const r = await col.findOne({ _id: rowId(d) });
    if (r) base.push(r);
  }
  if (!base.length) return;
  const body = firstReport(t, base);
  if (noPush) { console.log(`[edge-cache] would post on #${FIRST_REPORT.issue}:\n${body}`); return; }
  try {
    execFileSync('gh', ['issue', 'comment', String(FIRST_REPORT.issue), '-R', FIRST_REPORT.repo, '--body-file', '-'], { input: body, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000 });
    await state.updateOne({ _id: STATE_ID }, { $set: { first_report_posted: new Date() } });
    console.log(`[edge-cache] first report posted on #${FIRST_REPORT.issue}`);
  } catch (e) { console.error(`[edge-cache] first report not posted: ${e.message}`); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // A crash is the instrument failing (2), never a finding (1).
  main().then((code) => process.exit(code)).catch((e) => { console.error(`[edge-cache] FAILED: ${e.message}`); process.exit(2); });
}
