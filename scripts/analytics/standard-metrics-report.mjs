#!/usr/bin/env node
// Audience numbers in standard definitions beside the house ones (#820).
//
// Reads the last N full UTC days (default 30, today excluded) of
// `analytics_pageviews` and the key events in `analytics_events`, computes the
// standard metrics (scripts/lib/standard-metrics.mjs) and the house figures the
// dashboard shows today over the SAME window, and prints a side-by-side table.
// Read only. Definitions: .claude/docs/metric-definitions.md.
//
// Run:  node --env-file=.env.production.local scripts/analytics/standard-metrics-report.mjs [--days 30] [--json out.json]
//
// --month YYYY-MM instead counts one calendar month and prints the per-book
// COUNTER-style table (Total and Unique Item Requests and Investigations).

import { writeFileSync } from 'node:fs';
import { withMongo } from '../lib/mongo.mjs';
import { activePoolFingerprints, excludePoolFilter } from '../lib/suspected-pool.mjs';
import { CRAWLER_UA, likelyHumanDaily, likelyHumanTotal, median } from '../lib/likely-human.mjs';
import { createStandardTally, bookResolver, KEY_EVENTS } from '../lib/standard-metrics.mjs';

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : dflt; };
const DAYS = Number(arg('--days', 30));
const MONTH = arg('--month', null);
const JSON_OUT = arg('--json', null);
const DAY = 864e5;

await withMongo(async (db) => {
  const today = Math.floor(Date.now() / DAY) * DAY;
  let from, to;
  if (MONTH) {
    const [y, m] = MONTH.split('-').map(Number);
    from = new Date(Date.UTC(y, m - 1, 1)); to = new Date(Math.min(Date.UTC(y, m, 1), today));
  } else {
    from = new Date(today - DAYS * DAY); to = new Date(today);
  }
  const pv = db.collection('analytics_pageviews');
  const poolUas = await activePoolFingerprints(db, { staleDays: Math.max(30, Math.ceil((Date.now() - +from) / DAY)) });
  const notPool = excludePoolFilter(poolUas, 'userAgent');
  const isCrawler = (ua) => !ua || CRAWLER_UA.test(ua);

  const t0 = Date.now();
  const tally = createStandardTally({ from, to, isCrawler });
  const cur = pv.find({ timestamp: { $gte: from, $lt: to }, ...notPool }, { projection: { path: 1, userAgent: 1, referrer: 1, ip: 1, host: 1, timestamp: 1 } }).batchSize(5000);
  let rows = 0;
  for await (const d of cur) { tally.add(d); rows++; }
  const evs = await db.collection('analytics_events').find(
    { event: { $in: KEY_EVENTS }, timestamp: { $gte: from, $lt: to } },
    { projection: { event: 1, book_id: 1, bookId: 1, format: 1, ip: 1, user_agent: 1, host: 1, traffic_class: 1, timestamp: 1 } },
  ).toArray();
  for (const e of evs) tally.addEvent(e);
  const std = await tally.result({ resolveBooks: bookResolver(db) });
  console.error(`standard: ${rows} page views, ${evs.length} key events, ${tally.size} visitor-days, ${Math.round((Date.now() - t0) / 1000)} s`);

  if (MONTH) {
    const fmt = (b) => `| ${b.book} | ${b.tir} | ${b.uir} | ${b.tii} | ${b.uii} |`;
    console.log(`Per-book, ${MONTH} (${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}), likely-human tier, top 25 by Unique_Title_Requests`);
    console.log('| book | Total_Item_Requests | Unique_Item_Requests | Total_Item_Investigations | Unique_Item_Investigations |\n|---|---|---|---|---|');
    for (const b of std.books.likely.slice(0, 25)) console.log(fmt(b));
    if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(std, null, 1));
    return;
  }

  // House figures over the same window, as the dashboard computes them.
  const humanMatch = { userAgent: { $exists: true, $not: CRAWLER_UA } };
  const daily = await likelyHumanDaily(pv, { from, to, match: { ...humanMatch, ...notPool } });
  const last14 = daily.slice(-14);
  const total = await likelyHumanTotal(pv, { from, to, match: { ...humanMatch, ...notPool } });
  const fpAll = (await pv.aggregate([
    { $match: { timestamp: { $gte: from, $lt: to }, ...notPool } },
    { $group: { _id: { ip: '$ip', ua: { $substr: ['$userAgent', 0, 60] } } } }, { $count: 'n' },
  ], { allowDiskUse: true }).toArray())[0]?.n || 0;
  const house = {
    likelyDauMedian14: median(last14.map((d) => d.likely)),
    likelyDauStrictMedian14: median(last14.map((d) => d.strict)),
    likelyMau30: total.likely, likelyMauStrict30: total.strict, fingerprints30: fpAll,
    likelyFingerprintDays: daily.reduce((s, d) => s + d.likely, 0),
    humanPageviews: total.pageviews, likelyPageviews: total.likelyPageviews,
  };

  const T = std.tiers;
  const n = (x) => (typeof x === 'number' ? x.toLocaleString('en-US') : x);
  const pct = (a, b) => (b ? `${a >= b ? '+' : ''}${(100 * (a - b) / b).toFixed(1)}%` : 'n/a');
  const rowsOut = [
    ['Visitors, 30 days (Plausible: one per address + browser per day, summed)', T.likely.visitors, 'Likely-human fingerprints, 30 days (distinct)', house.likelyMau30],
    ['Visitors per day, median of the last 14 days', T.likely.visitorsPerDayMedianLast14, 'Likely-human "DAU" (median of last 14 days)', house.likelyDauMedian14],
    ['Visitors per day, strict floor, median of the last 14 days', T.strict.visitorsPerDayMedianLast14, 'Strict "DAU" (median of last 14 days)', house.likelyDauStrictMedian14],
    ['Visitors, 30 days (as above)', T.likely.visitors, 'Likely-human fingerprint-days, summed (60-char UA)', house.likelyFingerprintDays],
    ['Visitors, 30 days, strict floor', T.strict.visitors, 'Strict fingerprints, 30 days (distinct)', house.likelyMauStrict30],
    ['Pageviews, likely human', T.likely.pageviews, 'Likely-human page views (30-day rule)', house.likelyPageviews],
    ['Pageviews, standard tier (no robots, no crawlers)', T.standard.pageviews, '"Human page views" (crawler pattern only)', house.humanPageviews],
    ['Visitors, 30 days, standard tier (all non-robot)', T.standard.visitors, 'All fingerprints, 30 days (old "MAU")', house.fingerprints30],
  ];
  const lines = [];
  lines.push(`Window: ${from.toISOString().slice(0, 10)} to ${new Date(+to - 1).toISOString().slice(0, 10)} (${std.days} full UTC days). ${rows.toLocaleString('en-US')} stored page views, ${evs.length.toLocaleString('en-US')} key events.`);
  lines.push('');
  lines.push('| Standard metric | Value | House metric | Value | Difference |\n|---|---|---|---|---|');
  for (const [a, av, b, bv] of rowsOut) lines.push(`| ${a} | ${n(av)} | ${b} | ${n(bv)} | ${pct(av, bv)} |`);
  lines.push('');
  lines.push('| Tier | Pageviews | Visitors (sum of days) | Visitors/day (median) | Visits | Views/visit | Bounce rate | Engaged visits (GA4) | Mean visit (s) | Median visit (s) | Total_Item_Investigations | Unique_Item_Investigations | Total_Item_Requests | Unique_Item_Requests (= Unique_Title_Requests) | Double-clicks removed |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const t of ['stored', 'counter', 'standard', 'likely', 'strict']) {
    const x = T[t], c = x.counter;
    lines.push(`| ${t} | ${n(x.pageviews)} | ${n(x.visitors)} | ${n(x.visitorsPerDayMedian)} | ${n(x.visits)} | ${x.viewsPerVisit} | ${x.bounceRate}% | ${n(x.engagedVisits)} (${x.engagementRate}%) | ${x.visitDurationMeanSec} | ${x.visitDurationMedianSec} | ${n(c.totalItemInvestigations)} | ${n(c.uniqueItemInvestigations)} | ${n(c.totalItemRequests)} | ${n(c.uniqueItemRequests)} | ${n(c.doubleClicksRemoved)} |`);
  }
  lines.push('');
  const R = std.robots;
  lines.push(`COUNTER-Robots list (${std.robotsList.patterns} patterns, commit ${std.robotsList.commit.slice(0, 7)}) against our crawler pattern, visitor-days (page views):`);
  lines.push(`- removed by COUNTER-Robots only: ${n(R.counterOnly.vdays)} (${n(R.counterOnly.pv)}); of these, ${n(R.counterOnly.likely)} visitor-days pass the likely-human rule`);
  lines.push(`- removed by our crawler pattern only: ${n(R.crawlerOnly.vdays)} (${n(R.crawlerOnly.pv)})`);
  lines.push(`- removed by both: ${n(R.both.vdays)} (${n(R.both.pv)})`);
  lines.push(`- top agents removed by COUNTER-Robots only: ${R.topCounterOnlyAgents.map((a) => `\`${a.ua}\` ${a.pageviews}`).join('; ')}`);
  lines.push(`- rows from local and preview hosts skipped: ${n(std.skippedNonPublicRows)}`);
  console.log(lines.join('\n'));
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ std: { ...std, books: { likely: std.books.likely.slice(0, 200), standard: std.books.standard.slice(0, 200) } }, house }, null, 1));
});
