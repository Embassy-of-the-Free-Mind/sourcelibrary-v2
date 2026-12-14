#!/usr/bin/env node
/**
 * crawler-verdicts — how often the reverse-DNS check on a claimed search crawler is
 * inconclusive (#1470 finding 7). Read-only.
 *
 * PRIOR ART: scripts/workers/bot-scorecard.mjs counts crawler volume and outcomes from
 * Cloudflare, not the app's own DNS verdict; scripts/workers/edge-stops-daily.mjs records
 * refusals at the edge. Neither sees `verified` / `forged` / `unknown`, which only the app
 * layer (src/lib/bot-gate.ts isTrustedBot -> src/lib/bot-access-log.ts recordCrawlerVerdict)
 * knows. This reads those counters from analytics_bot_access.
 *
 * Usage: node --env-file=.env.production.local scripts/audit/crawler-verdicts.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 * Default range: the last 7 days. Counts are requests that reached isTrustedBot with a usable
 * client address. Only days after this counter shipped (2026-12-08 19:10Z) have data.
 *
 * What reaches isTrustedBot, measured 2026-12-11 (#2059). Almost no claimed search crawler
 * does, so an empty or tiny table means "not reached", NOT "the counter is broken" and NOT
 * "zero inconclusive":
 *   - /book/<id>/read: src/proxy.ts answers every UA naming Googlebot or bingbot with a 301
 *     to the front page before the app runs (closesSinglePagesTo, SEARCH_ENGINES_KEPT_ON_PAGES
 *     empty since 2026-12-03). bot_reads held no googlebot/bingbot `read` row from 11-25 on.
 *   - /book/<id> front pages (thousands of crawler hits a day, served by the web boxes)
 *     never call isTrustedBot.
 *   - What is left is the gated API routes (text, quote, dts, iiif search, pages, images),
 *     which real search crawlers rarely call. The first rows, 2026-12-11, were 13 `forged`
 *     on /api/books/* from one address.
 *   - A web box could not record a verdict (its login has no write on analytics_bot_access);
 *     no box-served path a crawler reaches calls isTrustedBot today. If that changes, this
 *     table will undercount without an error.
 */
import { MongoClient } from 'mongodb';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
const from = arg('--from') ?? day(7);
const to = arg('--to') ?? day(0);
const uri = process.env.MONGODB_URI;
if (!uri) { console.error('MONGODB_URI not set'); process.exit(2); }

const client = new MongoClient(uri);
try {
  await client.connect();
  const rows = await client.db('bookstore').collection('analytics_bot_access')
    .find({ date: { $gte: from, $lte: to }, verdicts: { $exists: true } }, { projection: { verdicts: 1, date: 1, path_prefix: 1 } })
    .toArray();
  const total = {};
  const where = {}; // claim -> path prefix -> days, so a count says which routes it came from
  for (const r of rows) {
    for (const [claim, v] of Object.entries(r.verdicts ?? {})) {
      const t = (total[claim] ??= { verified: 0, forged: 0, unknown: 0 });
      for (const k of Object.keys(t)) t[k] += v[k] ?? 0;
      ((where[claim] ??= {})[r.path_prefix] ??= new Set()).add(r.date);
    }
  }
  console.log(`claimed search-crawler requests that reached isTrustedBot, ${from} to ${to}`);
  const names = Object.keys(total).sort();
  if (!names.length) console.log(`  none recorded: ${to < '2026-12-08' ? 'not measured before 2026-12-08' : 'no claim reached isTrustedBot in range (see this file\'s header, #2059)'}`);
  for (const claim of names) {
    const t = total[claim];
    const n = t.verified + t.forged + t.unknown;
    console.log(`  ${claim.padEnd(10)} n=${n}  verified=${t.verified}  forged=${t.forged}  unknown=${t.unknown}  unknown share=${n ? ((100 * t.unknown) / n).toFixed(1) : '0.0'}%`);
    for (const [prefix, days] of Object.entries(where[claim])) console.log(`    ${prefix}  on ${[...days].sort().join(', ')}`);
  }
  console.log('Reader pages are not in this table: the proxy 301s a crawler\'s /read before the app, and front pages do not check.');
} finally {
  await client.close();
}
