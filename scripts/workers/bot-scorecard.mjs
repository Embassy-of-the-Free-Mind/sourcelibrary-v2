#!/usr/bin/env node
/**
 * Weekly bot scorecard (#1700, for the decisions on #1681): four numbers, each with the week before.
 *
 * PRIOR ART: scripts/workers/edge-stops-daily.mjs stores daily firewall stops and what assistants and
 * search crawlers ASKED for, but not Cloudflare's human/bot verdict, not cache status, and not what
 * readers who came from an assistant did next. scripts/workers/edge-cache-daily.mjs counts cache hits
 * for book pages only. scripts/seo/gsc-snapshot.py is the Search Console instrument; it needs gcloud
 * credentials that exist only on Derek's laptop, so this script reads its latest posted snapshot
 * instead of calling Google. scripts/lib/pageview-source.mjs decides what counts as "from an
 * assistant" and is imported, not copied. scripts/audit/web-origin-bot-parity.mjs checks box versus
 * Vercel answers for bots, not volumes. None gives the four numbers side by side.
 *
 * The four numbers, and what would make each one fall (each must be able to):
 *   1. Readers: walls (challenges and blocks; the terms card, rule e761ed8c, is a block) shown to requests Cloudflare
 *      scores `likely_human`, and the share that got through (challenges passed + terms-card ticks,
 *      over walls shown). Falls when a new rule catches people (walls up, share down), or when people
 *      give up at the card. Rises when a rule stops catching them.
 *   2. Cost: requests from everything Cloudflare does NOT score likely_human that reached an origin
 *      (not a cache hit, not answered at the edge), split Vercel / our web boxes / our other origins,
 *      and the Vercel part priced at the #1095 rates. Our own workers calling pg-api score as bots too. Falls when bots are cached, stopped at the edge or moved to our boxes; rises
 *      when a new crawler or scraper arrives, or a cache rule breaks.
 *   3. Search: Google clicks for the last two complete weeks, non-brand clicks over 28 days, and how
 *      many of the fixed 48-URL sample Google knows, from the latest gsc-snapshot.py comment on
 *      v2#3755. Falls when Google drops pages or a rule turns Googlebot away. Bing: no instrument.
 *   4. Assistants: visitor-days that arrived from an assistant (utm_source or referrer, by
 *      pageview-source.mjs), and the share that opened a second page that day. Falls when assistants
 *      stop linking to us or the page they land on gives no reason to read on.
 *
 * Instruments and their limits (say them beside the numbers, measurement-instruments.md):
 *   - Cloudflare counts are sampled estimates (each logged request stands for `sampleInterval`).
 *     Filtered to requestSource "eyeball": Cloudflare's own Early Hints lookups are not traffic (#1604).
 *   - `likely_human` is Cloudflare's verdict, not ours. Residential-proxy fleets can score human.
 *   - "Got through" counts requests, not people: a reader with a clearance cookie is counted on every
 *     later request (`*_bypassed`). Read the share as a trend, not as a rate of people.
 *   - Vercel share of cost: since 2026-12-01 every anonymous GET /book* on the apex host, bots included,
 *     goes to our boxes (web-origin Worker, PERCENT=100 and BOT_PERCENT=100), so those are priced at $0.
 *     Everything else is priced as Vercel, which overstates it a little: API, image and family slices
 *     also send a share to the boxes.
 *   - Search is only as fresh as the last laptop run; the report says how old it is.
 *   - Assistants: analytics_pageviews minus the crawler and own-tool user agents of likely-human.mjs
 *     and anything traffic_class (written from 2026-11-24) calls non-human. A visitor is
 *     visit_key, or address + user agent where a row has none, on one UTC day.
 *
 * Reads only. Writes nothing to Mongo or Cloudflare.
 *
 * Usage (needs CLOUDFLARE_API_TOKEN_READ, MONGODB_URI):
 *   node --env-file=.env.production.local scripts/workers/bot-scorecard.mjs              # weeks ending today 00:00 UTC
 *   ... --end 2026-12-03     # weeks ending that day 00:00 UTC (Cloudflare keeps about 30 days)
 *   ... --post 1700          # also post the report as a comment on v3 issue N (not posted once N is closed)
 * Exit: 0 printed, 2 an instrument failed (the report says which).
 */
import { MongoClient } from 'mongodb';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageviewSource } from '../lib/pageview-source.mjs';
import { CRAWLER_UA, OWN_TOOL_UA } from '../lib/likely-human.mjs';

const ZONE = process.env.CF_ZONE_ID || process.env.CLOUDFLARE_ZONE_ID || '2a9b9c5c8eaf11ed3f9279ad50a0d06c';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN_READ;
const DAY = 864e5;
// #1095: per-request lines alone (CDN requests + invocations) about $12 per million; the average
// book page, with compute and transfer, about $33 per million. The range is the honest answer.
const VERCEL_USD_PER_M = [12, 33];
const GSC_REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v2';
const GSC_ISSUE = 3755;
const POST_REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const END = arg('--end') ? Date.parse(`${arg('--end')}T00:00:00Z`) : Math.floor(Date.now() / DAY) * DAY;
if (!Number.isFinite(END)) { console.error(`--end wants YYYY-MM-DD, got ${arg('--end')}`); process.exit(2); }
const fmt = (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));
const pct = (x) => (x == null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
const iso = (t) => new Date(t).toISOString();

async function cf(query, variables) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { z: ZONE, ...variables } }),
  });
  const j = await res.json();
  if (j.errors?.length) throw new Error(j.errors[0].message);
  return j.data.viewer.zones[0];
}

const PASSED = /_(solved|bypassed)$/;
const CHALLENGE = /^(managed_challenge|challenge|jschallenge)$/;
// Answered by the origin: everything except a cache hit and an answer made at the edge ('none').
const ORIGIN_CACHE = ['miss', 'dynamic', 'expired', 'bypass', 'revalidated', 'updating', 'stale'];
// Hosts on the zone that Vercel does not serve: the self-hosted Postgres front
// (infrastructure/postgres-selfhost), the R2 image host, and clouds. Measured 2026-12-02: pg-api and
// images were 1.7M of the day's 2.2M non-human origin requests, so leaving them in would price our
// own workers' database calls and R2 reads as Vercel.
const NOT_VERCEL_HOSTS = ['pg-api.sourcelibrary.org', 'images.sourcelibrary.org', 'clouds.sourcelibrary.org'];

/** One UTC day of the two Cloudflare numbers. One query a day: request analytics answer one day per query. */
async function cfDay(a) {
  const w = { a: iso(a), b: iso(a + DAY) };
  const z = await cf(`query($z:String!,$a:Time!,$b:Time!){viewer{zones(filter:{zoneTag:$z}){
    human: httpRequestsAdaptiveGroups(limit:200, filter:{datetime_geq:$a, datetime_lt:$b, requestSource:"eyeball", botManagementDecision:"likely_human"}, orderBy:[count_DESC]) {
      count dimensions { securityAction } }
    origin: httpRequestsAdaptiveGroups(limit:1, filter:{datetime_geq:$a, datetime_lt:$b, requestSource:"eyeball", botManagementDecision_neq:"likely_human", cacheStatus_in:${JSON.stringify(ORIGIN_CACHE)}}) { count }
    vercelish: httpRequestsAdaptiveGroups(limit:1, filter:{datetime_geq:$a, datetime_lt:$b, requestSource:"eyeball", botManagementDecision_neq:"likely_human", cacheStatus_in:${JSON.stringify(ORIGIN_CACHE)}, clientRequestHTTPHost_notin:${JSON.stringify(NOT_VERCEL_HOSTS)}}) { count }
    boxes: httpRequestsAdaptiveGroups(limit:1, filter:{datetime_geq:$a, datetime_lt:$b, requestSource:"eyeball", botManagementDecision_neq:"likely_human", cacheStatus_in:${JSON.stringify(ORIGIN_CACHE)}, clientRequestHTTPHost:"sourcelibrary.org", clientRequestPath_like:"/book%"}) { count }
  }}}`, w);
  const r = { walls: 0, challenges: 0, blocks: 0, passed: 0, origin: z.origin[0]?.count ?? 0, boxes: z.boxes[0]?.count ?? 0, vercelish: z.vercelish[0]?.count ?? 0 };
  for (const { count, dimensions: d } of z.human) {
    if (PASSED.test(d.securityAction)) r.passed += count;
    else if (CHALLENGE.test(d.securityAction)) { r.challenges += count; r.walls += count; } else if (d.securityAction === 'block') { r.blocks += count; r.walls += count; }
  }
  return r;
}

async function cfWeek(end) {
  const sum = {};
  for (let t = end - 7 * DAY; t < end; t += DAY) {
    const d = await cfDay(t);
    for (const [k, v] of Object.entries(d)) sum[k] = (sum[k] || 0) + v;
  }
  return sum;
}

/** Assistant arrivals and second pages, plus terms-card ticks, for [end - 7 d, end). */
async function mongoWeek(db, end) {
  const from = new Date(end - 7 * DAY);
  const to = new Date(end);
  const groups = await db.collection('analytics_pageviews').aggregate([
    // traffic_class is written only from 2026-11-24 (null before), so a week spanning that day would
    // count half a week. The crawler and own-tool patterns apply to every row; traffic_class removes
    // what it can where it exists. Every assistant arrival is referred, so the likely-human rule passes it.
    { $match: { timestamp: { $gte: from, $lt: to }, traffic_class: { $in: ['human', null] }, $nor: [{ userAgent: CRAWLER_UA }, { userAgent: OWN_TOOL_UA }] } },
    { $group: {
      _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
        v: { $ifNull: ['$visit_key', { $concat: [{ $ifNull: ['$ip', ''] }, '|', { $ifNull: ['$userAgent', ''] }] }] } },
      paths: { $addToSet: '$path' },
      srcs: { $addToSet: { utm: { source: '$utm.source' }, referrer: '$referrer' } },
    } },
  ], { allowDiskUse: true }).toArray();
  let arrived = 0;
  let second = 0;
  const bySource = {};
  for (const g of groups) {
    const hit = g.srcs.map((s) => pageviewSource(s)).find((s) => s.assistant);
    if (!hit) continue;
    arrived += 1;
    if (g.paths.length >= 2) second += 1;
    bySource[hit.source] = (bySource[hit.source] || 0) + 1;
  }
  const ticks = await db.collection('reader_terms_acceptances').countDocuments({ accepted_at: { $gte: from, $lt: to } });
  return { visitorDays: groups.length, arrived, second, bySource, ticks };
}

/** 'YYYY-Www' to the date of that ISO week's Sunday, 'YYYY-MM-DD'. */
function isoWeekSunday(week) {
  const [y, w] = week.split('-W').map(Number);
  const jan4 = Date.UTC(y, 0, 4);
  const monday1 = jan4 - (((new Date(jan4).getUTCDay() + 6) % 7) * DAY);
  return iso(monday1 + ((w - 1) * 7 + 6) * DAY).slice(0, 10);
}

/** The two newest gsc-snapshot.py comments on v2#3755, parsed. */
function searchSnapshots() {
  const out = execFileSync('gh', ['api', `repos/${GSC_REPO}/issues/${GSC_ISSUE}/comments`, '--paginate', '-q',
    '[.[] | select(.body | startswith("**Search Console snapshot")) | {at: .created_at, body}]'], { encoding: 'utf8' });
  const list = out.trim().split('\n').filter(Boolean).flatMap((line) => JSON.parse(line));
  return list.slice(-2).reverse().map(({ at, body }) => {
    const weeks = [...body.matchAll(/^\| (\d{4}-W\d{2}) \| (\d+) \| (\d+) \|$/gm)].map((m) => ({ week: m[1], clicks: +m[2], impressions: +m[3] }));
    const brand = body.match(/Brand-query share of clicks \(28d\): \d+% \((\d+)\/(\d+)/);
    const known = body.match(/\*\*(\d+) inspected, (\d+) known to Google/);
    // A week is complete only when its Sunday is on or before the last day of data: Search Console lags 2–3 days.
    const dataTo = body.match(/data to (\d{4}-\d{2}-\d{2})/)?.[1];
    return {
      at: at.slice(0, 10),
      dataTo,
      weeks: weeks.filter((w) => dataTo && isoWeekSunday(w.week) <= dataTo),
      nonBrand28: brand ? +brand[2] - +brand[1] : null,
      named28: brand ? +brand[2] : null,
      inspected: known ? +known[1] : null,
      known: known ? +known[2] : null,
    };
  });
}

function costLine(w) {
  // Apex /book is a subset of the Vercel-served hosts, and goes to our boxes (see the header).
  const vercel = Math.max(0, w.vercelish - w.boxes);
  const [lo, hi] = VERCEL_USD_PER_M.map((r) => (vercel / 1e6) * r * (30 / 7));
  return { vercel, lo, hi, own: Math.max(0, w.origin - w.vercelish) };
}

async function main() {
  const problems = [];
  const weeks = [END, END - 7 * DAY];
  const label = (end) => `${iso(end - 7 * DAY).slice(0, 10)} to ${iso(end - DAY).slice(0, 10)}`;

  let cfw = [null, null];
  if (!TOKEN) problems.push('Cloudflare: CLOUDFLARE_API_TOKEN_READ is not set');
  else {
    try { cfw = [await cfWeek(weeks[0]), await cfWeek(weeks[1])]; } catch (e) { problems.push(`Cloudflare: ${e.message}`); cfw = [null, null]; }
    if (cfw[0] && cfw[0].origin === 0) problems.push('Cloudflare: no request reached an origin all week, so the query is suspect');
  }

  let mw = [null, null];
  const client = new MongoClient(process.env.MONGODB_URI);
  try {
    await client.connect();
    const db = client.db('bookstore');
    mw = [await mongoWeek(db, weeks[0]), await mongoWeek(db, weeks[1])];
    if (!mw[0].visitorDays) problems.push('Mongo: no human pageviews all week, so the query is suspect');
  } catch (e) {
    // The driver's message names the database hosts, and the report is posted as a GitHub comment:
    // the detail goes to stderr (the box's log), the report gets the error's name only.
    console.error(`Mongo: ${e.message}`);
    problems.push(`Mongo: ${e.name || 'error'}${e.code ? ` (code ${e.code})` : ''}, detail in the box log`);
  } finally { await client.close().catch(() => {}); }

  let gsc = [];
  try {
    gsc = searchSnapshots();
    if (!gsc.length) problems.push(`Search: no gsc-snapshot comment found on v2#${GSC_ISSUE}`);
    // A changed snapshot format reads as dashes; say so rather than print a quiet gap.
    else if (!gsc[0].weeks.length || gsc[0].known == null || gsc[0].nonBrand28 == null) problems.push(`Search: the snapshot of ${gsc[0].at} did not parse (format changed?)`);
  } catch (e) { problems.push(`Search: ${e.message.split('\n')[0]}`); }

  const L = [];
  L.push(`**Bot scorecard, weeks ending ${iso(END).slice(0, 10)}** (\`scripts/workers/bot-scorecard.mjs\`, #1700)`);
  L.push('');
  L.push(`This week: ${label(weeks[0])}. Last week: ${label(weeks[1])} (UTC). Cloudflare numbers are sampled estimates.`);
  L.push('');
  L.push('| | This week | Last week | Falls when |');
  L.push('|---|---:|---:|---|');
  const [c0, c1] = cfw;
  const [m0, m1] = mw;
  const through = (c, m) => (c && m && c.walls ? (c.passed + m.ticks) / c.walls : null);
  L.push(`| **1. Readers:** walls shown to likely-human requests | ${fmt(c0?.walls)} | ${fmt(c1?.walls)} | a rule starts catching people |`);
  L.push(`| … terms-card ticks (reader_terms_acceptances) | ${fmt(m0?.ticks)} | ${fmt(m1?.ticks)} | |`);
  L.push(`| … share that got through (challenges passed + card ticks, per wall) | ${pct(through(c0, m0))} | ${pct(through(c1, m1))} | people give up at a wall |`);
  const k0 = c0 && costLine(c0);
  const k1 = c1 && costLine(c1);
  L.push(`| **2. Cost:** non-human requests that reached an origin | ${fmt(c0?.origin)} | ${fmt(c1?.origin)} | bots are cached, stopped or moved |`);
  L.push(`| … to Vercel (site hosts, not /book on the apex) | ${fmt(k0?.vercel)} | ${fmt(k1?.vercel)} | |`);
  L.push(`| … to our web boxes (/book on the apex) | ${fmt(c0?.boxes)} | ${fmt(c1?.boxes)} | |`);
  L.push(`| … to our other origins (pg-api, R2 images, clouds) | ${fmt(k0?.own)} | ${fmt(k1?.own)} | |`);
  L.push(`| … Vercel cost at #1095 rates, per month | ${k0 ? `$${fmt(k0.lo)}–${fmt(k0.hi)}` : '–'} | ${k1 ? `$${fmt(k1.lo)}–${fmt(k1.hi)}` : '–'} | |`);
  const [g0, g1] = gsc;
  const lastWeeks = g0?.weeks.slice(-2) || [];
  L.push(`| **3. Search:** Google clicks, newest complete week in the snapshot (${lastWeeks[1]?.week || '–'} / ${lastWeeks[0]?.week || '–'}) | ${fmt(lastWeeks[1]?.clicks)} | ${fmt(lastWeeks[0]?.clicks)} | Google drops pages or Googlebot is turned away |`);
  L.push(`| … non-brand clicks, 28 days (snapshot ${g0?.at || '–'} / ${g1?.at || '–'}) | ${fmt(g0?.nonBrand28)} | ${fmt(g1?.nonBrand28)} | |`);
  L.push(`| … fixed 48-URL sample known to Google | ${g0 ? `${g0.known}/${g0.inspected}` : '–'} | ${g1 ? `${g1.known}/${g1.inspected}` : '–'} | |`);
  L.push(`| **4. Assistants:** visitor-days that arrived from an assistant | ${fmt(m0?.arrived)} | ${fmt(m1?.arrived)} | assistants stop linking to us |`);
  L.push(`| … share that opened a second page that day | ${pct(m0 && m0.arrived ? m0.second / m0.arrived : null)} | ${pct(m1 && m1.arrived ? m1.second / m1.arrived : null)} | the landing page gives no reason to read on |`);
  L.push('');
  if (c0) L.push(`Readers detail (this week): ${fmt(c0.challenges)} challenges, ${fmt(c0.blocks)} blocks (the card counts as a block), ${fmt(c0.passed)} requests let through after a challenge, ${fmt(m0?.ticks)} card ticks. "Got through" counts requests, not people.`);
  if (m0) L.push(`Assistants by source (this week, visitor-days): ${Object.entries(m0.bySource).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ') || 'none'}.`);
  if (g0) {
    const age = Math.round((END - Date.parse(`${g0.at}T00:00:00Z`)) / DAY);
    L.push(`Search comes from the gsc-snapshot.py comment of ${g0.at} on v2#${GSC_ISSUE} (data to ${g0.dataTo}), ${age} days old${age > 10 ? ': **stale**, the laptop job has not posted since' : ''}. Bing: no instrument.`);
  }
  L.push('');
  L.push('Limits: `likely_human` is Cloudflare\'s verdict, not ours, and residential-proxy fleets can score human. Cost: pg-api traffic is mostly our own workers, not crawlers. It treats every other non-/book origin request on a site host as Vercel, a slight overstatement (some API, image and family requests go to our boxes), and every apex /book origin request as our boxes, which holds only from 2026-12-01 15:47 UTC (BOT_PERCENT=100): before that, bots on /book went to Vercel. Assistants count visitor-days in `analytics_pageviews` (crawler user agents removed), not people.');
  if (problems.length) {
    L.push('');
    L.push(`**Not measured this run:** ${problems.join('; ')}. A dash is a missing measurement, not a zero.`);
  }
  const report = L.join('\n');
  console.log(report);

  const post = arg('--post');
  // A closed issue is the stop condition for the weekly cron: the report is still printed, not posted.
  let open = true;
  if (post) {
    try {
      open = execFileSync('gh', ['issue', 'view', post, '--repo', POST_REPO, '--json', 'state', '-q', '.state'], { encoding: 'utf8' }).trim() === 'OPEN';
    } catch (e) { console.error(`could not read the state of #${post}; posting anyway: ${e.message.split('\n')[0]}`); }
    if (!open) console.error(`#${post} is closed: report printed, not posted. Remove the cron line or give --post an open issue.`);
  }
  if (post && open) {
    const file = join(process.env.TMPDIR || tmpdir(), `bot-scorecard-${process.pid}.md`);
    writeFileSync(file, report);
    execFileSync('gh', ['issue', 'comment', post, '--repo', POST_REPO, '--body-file', file], { stdio: 'inherit' });
  }
  return problems.length ? 2 : 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(2); });
