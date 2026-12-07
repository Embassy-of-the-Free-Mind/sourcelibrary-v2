#!/usr/bin/env node
/**
 * Edge traffic log, daily (v3 #763): every request Cloudflare saw, by host, client, outcome and path.
 *
 * PRIOR ART: scripts/workers/edge-stops-daily.mjs — reads the same dataset with the same token and
 * keeps one small summary a day (what was stopped, plus named assistants and search engines). This
 * reuses its cfQuery, PATH_CLASSES, loggedRequests and agent lists. Kept as a sibling script with its
 * own cron line and collection rather than more keys on analytics_edge_daily because (1) a failure here
 * must not cost the stops total or move the search-crawler alarm, and a separate process cannot;
 * (2) this reads 24+ queries a day instead of a dozen, and a slow or refused run should not delay the
 * alarm; (3) a day here is ~100-300 KB, which would make every read of analytics_edge_daily heavy.
 * scripts/workers/edge-crawl-alert.mjs is the hourly crawler detector; its invited lists name clients here.
 *
 * Why it exists: Cloudflare keeps this data 31 days. On 2026-11-22 two things had gone unseen for that
 * reason: kloss.sourcelibrary.org serving the whole library to crawlers as a second copy (691K requests
 * a day), and PerplexityBot refused 97% of the time for ten days. Saving each day is the only way to
 * answer "how much of last month's traffic was crawlers, on which host, and how much did we refuse?"
 * for any month but the last one.
 *
 * What it stores, one doc per UTC day in `analytics_edge_log`:
 *   _id: 'YYYY-MM-DD', hours_read, hours_missing (aged out at Cloudflare when first read), partial,
 *   hosts: [{ host, requests, logged, rsc: {requests, logged}, kept_share,
 *             by_client, by_outcome, by_path        // each { name: {requests, logged} }
 *             cells: [{ client, outcome, path, requests, logged }],
 *             top_agents (50), top_networks (50), top_countries (20) }],   // each with served/refused/stopped
 *   truncated: windows where a query hit Cloudflare's 10,000-group limit even at 15 minutes,
 *   path_overlap: requests the path classes counted twice (should be ~0), fetched_at.
 * `requests` is Cloudflare's sample-adjusted estimate; `logged` is how many requests were actually logged
 * behind it (count / sampleInterval). One logged row can stand for 10,000 requests: read `logged` as the
 * evidence. `kept_share` is the share of the host's total (an exact, one-dimension query) that the cells
 * account for; under 1 means some long-tail rows were cut off by the group limit. A little over 1 (up to
 * ~1.002 seen) is Cloudflare's estimates differing between queries, as is a small path_overlap.
 *
 * Rules (from the issue): no client IP is read or stored, networks and countries only; eyeball requests
 * only, early-hints rows dropped; Next.js `_rsc` fetches are path 'rsc', never a page view; always by
 * host; hourly windows, halved down to 15 minutes when a query fills the group limit.
 *
 * Failure: a day whose main host reads zero, or whose query is refused twice, is NOT written; the job
 * exits 2 and pushes ntfy. An hour Cloudflare has already aged out (the oldest day of a backfill) is
 * listed in hours_missing, and a re-run never replaces a stored day with a less complete one.
 *
 * Usage (needs CLOUDFLARE_API_TOKEN_READ, zone analytics read; MONGODB_URI unless --dry-run):
 *   node --env-file=.env.production.local scripts/workers/edge-traffic-log.mjs           # yesterday and the day before
 *   ... --day 2026-11-21          # one day
 *   ... --backfill                # every day Cloudflare still holds, oldest first; skips complete stored days
 *   ... --dry-run [--json FILE]   # print (and save the doc), do not write
 *   ... --no-push                 # no ntfy on failure
 */
import { writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { ASSISTANT_AGENTS, PATH_CLASSES, SEARCH_ENGINES, cfQuery, loggedRequests } from './edge-stops-daily.mjs';
import { DETECTOR_ONLY, INVITED_IF_VERIFIED_NAMES, INVITED_NAMES, INVITED_NAMES_ANY_CASE, STOPPED } from './edge-crawl-alert.mjs';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const ZONE = process.env.CF_ZONE_ID || process.env.CLOUDFLARE_ZONE_ID || '2a9b9c5c8eaf11ed3f9279ad50a0d06c';
export const COLLECTION = 'analytics_edge_log';
export const MAIN_HOST = 'sourcelibrary.org';
const GROUP_LIMIT = 10000;
const MIN_WINDOW_MS = 15 * 60e3;
const RETENTION_DAYS = 31;
const TOP = { agents: 50, networks: 50, countries: 20 };

// ---------------------------------------------------------------- classifiers

// Named clients, in match order: the first name found in the user agent wins. The assistants and
// search engines tracked by edge-stops-daily come first, then the invited lists of edge-crawl-alert.
const NAMED = [...new Set([
  ...ASSISTANT_AGENTS.map((a) => a.agent),
  ...SEARCH_ENGINES.map((e) => e.agent),
  ...INVITED_NAMES,
  ...INVITED_IF_VERIFIED_NAMES,
  ...Object.keys(DETECTOR_ONLY),
])];
const NAMED_ANY_CASE = INVITED_NAMES_ANY_CASE.map((name) => ({ name, lower: name.toLowerCase() }));
// Our own jobs and warmers name themselves first (SourceLibrary/1.0, SourceLibrary-eval/…, sourcelibrary-paddle-lane/…).
// Anchored, so a scraper that mentions the site later in its user agent is not counted as us.
const OWN = /^sourcelibrary/i;
// Declared HTTP libraries and command-line tools: the name is the first token of the user agent.
const TOOL = /^(curl|wget|python|aiohttp|httpx|requests|urllib|node|undici|axios|got|bun|deno|go-http-client|go |okhttp|java|apache-httpclient|jakarta|libwww-perl|lwp|php|guzzle|ruby|faraday|rust|reqwest|hyper|dart|postmanruntime|insomnia|httpie|powershell|winhttp|scrapy|colly|headlesschrome|playwright|puppeteer|electron)\b/i;
// Anything else that calls itself a crawler.
const OTHER_BOT = /bot\b|crawl|spider|slurp/i;
const BROWSER = /^(Mozilla\/5\.0 \(|Opera\/)/;

/** The client class of a user agent: agent:<name>, own, tool, other_bot, browser, empty or other. */
export function clientClass(userAgent) {
  const ua = (userAgent || '').trim();
  if (!ua || ua === '-') return 'empty';
  if (OWN.test(ua)) return 'own';
  for (const name of NAMED) if (ua.includes(name)) return `agent:${name}`;
  const lower = ua.toLowerCase();
  for (const { name, lower: l } of NAMED_ANY_CASE) if (lower.includes(l)) return `agent:${name}`;
  if (TOOL.test(ua)) return 'tool';
  if (OTHER_BOT.test(ua)) return 'other_bot';
  if (BROWSER.test(ua)) return 'browser';
  return 'other';
}

// Edge actions that mean the request never reached the site. 'ratelimit' is listed in case a rate-limit
// rule is ever set to block; today ours answers with a managed challenge, so it shows as that.
const EDGE_STOPS = new Set([...STOPPED, 'ratelimit']);

/**
 * What became of a request: stopped_<action> at the edge, refused (403/429 from the site), served
 * (2xx/3xx), origin_error (5xx), other_4xx, or other.
 */
export function outcomeOf(edgeResponseStatus, securityAction) {
  if (EDGE_STOPS.has(securityAction)) return `stopped_${securityAction}`;
  const s = Number(edgeResponseStatus);
  if (s === 403 || s === 429) return 'refused';
  if (s >= 200 && s < 400) return 'served';
  if (s >= 500) return 'origin_error';
  if (s >= 400) return 'other_4xx';
  return 'other';
}
const bucket = (outcome) => (outcome === 'served' ? 'served' : outcome === 'refused' ? 'refused' : outcome.startsWith('stopped_') ? 'stopped' : 'error');

// ---------------------------------------------------------------- path classes

// Disjoint by construction so 'other' can be the remainder. `book` is PATH_CLASSES.book from
// edge-stops-daily (every locale's book URL). Its finer classes (quote, book_text, mcp, search...)
// all sit under api or other here; edge-stops-daily keeps them for the named agents.
const like = (field, values) => `OR:[${values.map((v) => `{${field}_like:"${v}"}`).join(', ')}]`;
const notLike = (values) => `AND:[${values.map((v) => `{clientRequestPath_notlike:"${v}"}`).join(', ')}]`;
export const TRAFFIC_PATHS = {
  book: like('clientRequestPath', PATH_CLASSES.book),
  api: 'clientRequestPath_like:"/api/%"',
  static: `${like('clientRequestPath', ['/_next/static/%', '/fonts/%', '%.css', '%.js', '%.woff2', '%.woff', '%.ico', '%.svg', '%.webmanifest'])}, ${notLike(['/api/%', '/book/%'])}`,
  image: `${like('clientRequestPath', ['/_next/image%', '%.jpg', '%.jpeg', '%.png', '%.webp', '%.avif', '%.gif', '%.tif', '%.tiff'])}, ${notLike(['/api/%', '/book/%', '/_next/static/%', '/fonts/%'])}`,
};
const NOT_RSC = 'clientRequestQuery_notlike:"%_rsc=%"';
const RSC = 'clientRequestQuery_like:"%_rsc=%"';
const UA_DIMS = 'clientRequestHTTPHost userAgent edgeResponseStatus securityAction';

/** The aliases one window asks for: name -> { filter, dims, limit }. */
export function windowAliases() {
  return {
    hosts: { filter: '', dims: 'clientRequestHTTPHost', limit: 1000 },
    all: { filter: NOT_RSC, dims: UA_DIMS, limit: GROUP_LIMIT },
    rsc: { filter: RSC, dims: UA_DIMS, limit: GROUP_LIMIT },
    ...Object.fromEntries(Object.entries(TRAFFIC_PATHS).map(([name, f]) => [`path_${name}`, { filter: `${NOT_RSC}, ${f}`, dims: UA_DIMS, limit: GROUP_LIMIT }])),
    asn: { filter: '', dims: 'clientRequestHTTPHost clientAsn clientASNDescription edgeResponseStatus securityAction', limit: GROUP_LIMIT },
    country: { filter: '', dims: 'clientRequestHTTPHost clientCountryName edgeResponseStatus securityAction', limit: GROUP_LIMIT },
  };
}

function aliasQuery(names, from, to) {
  const aliases = windowAliases();
  const base = `datetime_geq:"${from.toISOString()}", datetime_lt:"${to.toISOString()}", requestSource:"eyeball", userAgent_notlike:"%early hints%"`;
  const parts = names.map((name) => {
    const { filter, dims, limit } = aliases[name];
    return `${name}: httpRequestsAdaptiveGroups(limit:${limit}, filter:{${base}${filter ? `, ${filter}` : ''}}, orderBy:[count_DESC]) { count avg { sampleInterval } dimensions { ${dims} } }`;
  });
  return `{viewer{zones(filter:{zoneTag:"${ZONE}"}){\n${parts.join('\n')}\n}}}`;
}

export class AgedOut extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One query, retried once. An hour Cloudflare no longer holds is AgedOut, never retried. */
async function query(q) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await cfQuery(q);
    } catch (e) {
      const msg = String(e.message || e);
      if (/cannot request data older than/.test(msg)) throw new AgedOut(msg);
      if (attempt >= 2) throw new Error(`Cloudflare refused twice: ${msg}`);
      await sleep(10e3);
    }
  }
}

/**
 * Rows for `names` over [from, to). An alias that comes back full is asked again in two halves, down to
 * 15 minutes; past that its cut-off is recorded in `truncated` and kept_share shows what it cost.
 */
async function fetchWindow(names, from, to, truncated) {
  const zone = await query(aliasQuery(names, from, to));
  const out = Object.fromEntries(names.map((n) => [n, zone[n]]));
  const aliases = windowAliases();
  const full = names.filter((n) => zone[n].length >= aliases[n].limit);
  if (!full.length) return out;
  const span = to - from;
  if (span / 2 < MIN_WINDOW_MS) {
    for (const n of full) truncated.push({ alias: n, from: from.toISOString(), to: to.toISOString() });
    return out;
  }
  const mid = new Date(from.getTime() + span / 2);
  const halves = [await fetchWindow(full, from, mid, truncated), await fetchWindow(full, mid, to, truncated)];
  for (const n of full) out[n] = [...halves[0][n], ...halves[1][n]];
  return out;
}

// ---------------------------------------------------------------- aggregation

const add = (map, key, count, logged) => {
  const cur = map.get(key) || { requests: 0, logged: 0 };
  cur.requests += count;
  cur.logged += logged;
  map.set(key, cur);
  return cur;
};
const round = (o) => ({ requests: Math.round(o.requests), logged: Math.round(o.logged) });
const SEP = '\u0001';

/** Folds a day's windows into the stored shape. Exported for tests: no network. */
export function buildDay(day, windows, { hoursMissing = [], truncated = [] } = {}) {
  const hostTotals = new Map();
  const all = new Map(); // host|client|outcome (non-rsc)
  const classed = new Map(); // host|client|outcome|path
  const rsc = new Map(); // host|client|outcome
  const agents = new Map(); // host|ua -> counts + buckets
  const networks = new Map();
  const countries = new Map();
  const topAdd = (map, key, extra, g, outcome) => {
    const cur = map.get(key) || { ...extra, requests: 0, logged: 0, served: 0, refused: 0, stopped: 0 };
    cur.requests += g.count;
    cur.logged += loggedRequests(g);
    const b = bucket(outcome);
    if (b !== 'error') cur[b] += g.count;
    map.set(key, cur);
  };
  const uaRows = (rows, target, path) => {
    for (const g of rows || []) {
      const d = g.dimensions;
      const client = clientClass(d.userAgent);
      const outcome = outcomeOf(d.edgeResponseStatus, d.securityAction);
      const key = [d.clientRequestHTTPHost, client, outcome, ...(path ? [path] : [])].join(SEP);
      add(target, key, g.count, loggedRequests(g));
      if (target === all || target === rsc) topAdd(agents, d.clientRequestHTTPHost + SEP + (d.userAgent || ''), { user_agent: d.userAgent || '', client }, g, outcome);
    }
  };
  for (const w of windows) {
    for (const g of w.hosts || []) add(hostTotals, g.dimensions.clientRequestHTTPHost, g.count, loggedRequests(g));
    uaRows(w.all, all);
    uaRows(w.rsc, rsc);
    for (const name of Object.keys(TRAFFIC_PATHS)) uaRows(w[`path_${name}`], classed, name);
    for (const g of w.asn || []) {
      const d = g.dimensions;
      topAdd(networks, d.clientRequestHTTPHost + SEP + d.clientAsn, { asn: Number(d.clientAsn), name: d.clientASNDescription || '' }, g, outcomeOf(d.edgeResponseStatus, d.securityAction));
    }
    for (const g of w.country || []) {
      const d = g.dimensions;
      topAdd(countries, d.clientRequestHTTPHost + SEP + d.clientCountryName, { country: d.clientCountryName || '' }, g, outcomeOf(d.edgeResponseStatus, d.securityAction));
    }
  }

  // cells = classed paths + other (all minus classed, per host|client|outcome) + rsc.
  const cells = new Map();
  const classedSum = new Map();
  for (const [key, v] of classed) {
    cells.set(key, v);
    const base = key.split(SEP).slice(0, 3).join(SEP);
    add(classedSum, base, v.requests, v.logged);
  }
  let pathOverlap = 0;
  for (const [base, v] of all) {
    const c = classedSum.get(base) || { requests: 0, logged: 0 };
    const rest = { requests: v.requests - c.requests, logged: v.logged - c.logged };
    if (rest.requests < 0) pathOverlap += -rest.requests;
    if (rest.requests > 0.5) cells.set(`${base}${SEP}other`, { requests: rest.requests, logged: Math.max(0, rest.logged) });
  }
  for (const [base, v] of rsc) cells.set(`${base}${SEP}rsc`, v);

  const byHost = new Map();
  const hostEntry = (host) => {
    if (!byHost.has(host)) byHost.set(host, { host, cells: [], by_client: new Map(), by_outcome: new Map(), by_path: new Map(), rsc: { requests: 0, logged: 0 }, top_agents: [], top_networks: [], top_countries: [] });
    return byHost.get(host);
  };
  for (const [key, v] of cells) {
    const [host, client, outcome, path] = key.split(SEP);
    const h = hostEntry(host);
    h.cells.push({ client, outcome, path, ...round(v) });
    add(h.by_client, client, v.requests, v.logged);
    add(h.by_outcome, outcome, v.requests, v.logged);
    add(h.by_path, path, v.requests, v.logged);
    if (path === 'rsc') { h.rsc.requests += v.requests; h.rsc.logged += v.logged; }
  }
  const tops = (map, field, n) => {
    const per = new Map();
    for (const [key, v] of map) {
      const host = key.split(SEP)[0];
      if (!per.has(host)) per.set(host, []);
      per.get(host).push(v);
    }
    for (const [host, rows] of per) {
      hostEntry(host)[field] = rows.sort((x, y) => y.requests - x.requests).slice(0, n)
        .map((r) => ({ ...r, requests: Math.round(r.requests), logged: Math.round(r.logged), served: Math.round(r.served), refused: Math.round(r.refused), stopped: Math.round(r.stopped) }));
    }
  };
  tops(agents, 'top_agents', TOP.agents);
  tops(networks, 'top_networks', TOP.networks);
  tops(countries, 'top_countries', TOP.countries);
  for (const host of hostTotals.keys()) hostEntry(host);

  const asObj = (m) => Object.fromEntries([...m].sort((x, y) => y[1].requests - x[1].requests).map(([k, v]) => [k, round(v)]));
  const hosts = [...byHost.values()].map((h) => {
    const total = hostTotals.get(h.host) || { requests: 0, logged: 0 };
    const kept = h.cells.reduce((n, c) => n + c.requests, 0);
    return {
      host: h.host,
      ...round(total),
      rsc: round(h.rsc),
      kept_share: total.requests ? Math.round((kept / total.requests) * 1e4) / 1e4 : null,
      by_client: asObj(h.by_client),
      by_outcome: asObj(h.by_outcome),
      by_path: asObj(h.by_path),
      cells: h.cells.sort((x, y) => y.requests - x.requests),
      top_agents: h.top_agents,
      top_networks: h.top_networks,
      top_countries: h.top_countries,
    };
  }).sort((x, y) => y.requests - x.requests);

  return {
    _id: day,
    hours_read: 24 - hoursMissing.length,
    hours_missing: hoursMissing,
    partial: hoursMissing.length > 0,
    hosts,
    truncated,
    path_overlap: Math.round(pathOverlap),
    fetched_at: new Date(),
  };
}

/** Why a day must not be stored, or null. A main host that reads zero is the instrument failing. */
export function dayProblem(doc) {
  if (doc.hours_read === 0) return `${doc._id}: every hour has aged out at Cloudflare`;
  const main = doc.hosts.find((h) => h.host === MAIN_HOST);
  if (!main || !(main.requests > 0)) return `${doc._id}: ${MAIN_HOST} read zero requests in ${doc.hours_read} hour(s), so the query is suspect`;
  if (!main.cells.length) return `${doc._id}: ${MAIN_HOST} has a total but no rows by client, so the query is suspect`;
  return null;
}

/** Whether a newly read day may replace the stored one: never with fewer hours. */
export const shouldReplace = (stored, fresh) => !stored || (fresh.hours_read ?? 0) >= (stored.hours_read ?? 0);

// ---------------------------------------------------------------- run

async function readDay(day) {
  const start = Date.parse(`${day}T00:00:00Z`);
  const windows = [];
  const hoursMissing = [];
  const truncated = [];
  const names = Object.keys(windowAliases());
  for (let h = 0; h < 24; h++) {
    const from = new Date(start + h * 3600e3);
    const to = new Date(from.getTime() + 3600e3);
    if (to > new Date()) throw new Error(`${day}: hour ${h} has not ended yet`);
    try {
      windows.push(await fetchWindow(names, from, to, truncated));
    } catch (e) {
      if (e instanceof AgedOut) { hoursMissing.push(h); continue; }
      throw new Error(`${day} hour ${h}: ${e.message}`);
    }
  }
  return buildDay(day, windows, { hoursMissing, truncated });
}

const dayStr = (d) => d.toISOString().slice(0, 10);

function summaryLine(doc) {
  const hosts = doc.hosts.filter((h) => h.requests >= 1000).map((h) => `${h.host.replace('.sourcelibrary.org', '')}=${h.requests.toLocaleString('en-US')}`).join(' ');
  return `${doc._id} hours=${doc.hours_read}${doc.partial ? ` (missing ${doc.hours_missing.join(',')})` : ''} truncated=${doc.truncated.length} overlap=${doc.path_overlap} ${hosts}`;
}

async function run() {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const DRY = args.includes('--dry-run');
  const NO_PUSH = args.includes('--no-push') || DRY;
  if (!process.env.CLOUDFLARE_API_TOKEN_READ) { console.error('CLOUDFLARE_API_TOKEN_READ is not set'); return 2; }

  let days;
  if (arg('--day')) days = [arg('--day')];
  else if (args.includes('--backfill')) {
    days = [];
    for (let n = RETENTION_DAYS; n >= 1; n--) days.push(dayStr(new Date(Date.now() - n * 864e5)));
  } else days = [2, 1].map((n) => dayStr(new Date(Date.now() - n * 864e5)));

  let client = null;
  let col = null;
  if (!DRY) {
    client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    col = client.db('bookstore').collection(COLLECTION);
  }
  const failures = [];
  try {
    for (const day of days) {
      if (col && args.includes('--backfill') && !args.includes('--force')) {
        const stored = await col.findOne({ _id: day }, { projection: { hours_read: 1 } });
        if (stored?.hours_read === 24) { console.log(`${day} already stored complete, skipped`); continue; }
      }
      const t0 = Date.now();
      let doc;
      try {
        doc = await readDay(day);
      } catch (e) {
        failures.push(String(e.message || e));
        console.error(`[edge-traffic-log] FAILED ${e.message}`);
        continue;
      }
      const problem = dayProblem(doc);
      if (problem) { failures.push(problem); console.error(`[edge-traffic-log] NOT STORED ${problem}`); continue; }
      console.log(`${summaryLine(doc)} (${Math.round((Date.now() - t0) / 1000)}s, ${Math.round(JSON.stringify(doc).length / 1024)} KB)`);
      if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify(doc, null, 1));
      if (!col) continue;
      const stored = await col.findOne({ _id: day }, { projection: { hours_read: 1 } });
      if (!shouldReplace(stored, doc)) { console.log(`${day}: stored copy has ${stored.hours_read} hours, this read ${doc.hours_read}; kept the stored one`); continue; }
      await col.replaceOne({ _id: day }, doc, { upsert: true });
    }
  } finally {
    if (client) await client.close();
  }

  if (failures.length) {
    if (!NO_PUSH) {
      try {
        await ntfyPost(ntfyUrl(), {
          method: 'POST',
          headers: { Title: 'Edge traffic log: day(s) not stored', Priority: 'default', Tags: 'warning' },
          body: `${failures.join('\n')}\n\nNothing was written for these days. Cloudflare keeps 31 days, so a re-run within that window recovers them: node scripts/workers/edge-traffic-log.mjs --day YYYY-MM-DD. Check CLOUDFLARE_API_TOKEN_READ first. Log: /var/log/sourcelibrary/edge-traffic-log.log`.slice(0, 3500),
        });
      } catch (e) { console.error(`[edge-traffic-log] ntfy push failed: ${e.message}`); }
    }
    return 2;
  }
  return 0;
}

// Only run when invoked directly: importing this module (tests) must not call Cloudflare or Mongo.
if (process.argv[1] && process.argv[1].endsWith('edge-traffic-log.mjs')) {
  run().then((code) => process.exit(code)).catch((err) => { console.error(`[edge-traffic-log] FAILED: ${err.message}`); process.exit(2); });
}
