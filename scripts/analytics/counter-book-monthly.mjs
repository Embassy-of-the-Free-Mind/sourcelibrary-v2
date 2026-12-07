#!/usr/bin/env node
// Per-book monthly book use, counted following COUNTER 5.1 definitions (#820).
//
// One document per calendar month in `counter_book_monthly` (_id "YYYY-MM"):
// the month's Total and Unique Item Requests and Investigations per book, in
// the likely-human tier, plus the month's totals in every tier. The page-view
// log it reads from is pruned by hand (scripts/maintenance/prune-telemetry.mjs),
// so a stored month is the only record left once its rows are pruned: the
// script never overwrites a complete month unless --force is given.
// Definitions: .claude/docs/metric-definitions.md. Shown at /admin/book-use.
//
// PRIOR ART: scripts/analytics/standard-metrics-report.mjs --month: prints the
// same per-book table for one month but stores nothing; this script stores it.
// The tally itself is scripts/lib/standard-metrics.mjs, shared by both.
//
// Run:  node --env-file=.env.production.local scripts/analytics/counter-book-monthly.mjs
//         [--month YYYY-MM] (default: the previous month) [--force] [--dry-run]
// Cron: scripts/workers/crontab.production, 06:30 UTC on the 2nd of each month.

import { ObjectId } from 'mongodb';
import { withMongo } from '../lib/mongo.mjs';
import { activePoolFingerprints, excludePoolFilter } from '../lib/suspected-pool.mjs';
import { CRAWLER_UA } from '../lib/likely-human.mjs';
import { createStandardTally, bookResolver, KEY_EVENTS } from '../lib/standard-metrics.mjs';

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : dflt; };
const FORCE = process.argv.includes('--force');
const DRY = process.argv.includes('--dry-run');
const DAY = 864e5;

const now = new Date();
const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
const MONTH = arg('--month', prev.toISOString().slice(0, 7));
if (!/^\d{4}-\d{2}$/.test(MONTH)) { console.error(`--month must be YYYY-MM, got ${MONTH}`); process.exit(1); }

await withMongo(async (db) => {
  const coll = db.collection('counter_book_monthly');
  const [y, m] = MONTH.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const monthEnd = new Date(Date.UTC(y, m, 1));
  const today = new Date(Math.floor(Date.now() / DAY) * DAY);
  const to = monthEnd < today ? monthEnd : today;
  if (to <= from) { console.error(`${MONTH} has no full day yet`); process.exit(1); }
  const complete = +to === +monthEnd;

  const existing = await coll.findOne({ _id: MONTH }, { projection: { complete: 1, generatedAt: 1 } });
  if (existing?.complete && !FORCE) {
    console.log(`${MONTH} already stored (complete, ${existing.generatedAt?.toISOString?.() ?? existing.generatedAt}); --force to recount`);
    return;
  }

  const pv = db.collection('analytics_pageviews');
  const poolUas = await activePoolFingerprints(db, { staleDays: Math.max(30, Math.ceil((Date.now() - +from) / DAY)) });
  const notPool = excludePoolFilter(poolUas, 'userAgent');
  const tally = createStandardTally({ from, to, isCrawler: (ua) => !ua || CRAWLER_UA.test(ua) });
  const t0 = Date.now();
  let rows = 0;
  const cur = pv.find({ timestamp: { $gte: from, $lt: to }, ...notPool }, { projection: { path: 1, userAgent: 1, referrer: 1, ip: 1, host: 1, timestamp: 1 } }).batchSize(5000);
  for await (const d of cur) { tally.add(d); rows++; }
  const evs = await db.collection('analytics_events').find(
    { event: { $in: KEY_EVENTS }, timestamp: { $gte: from, $lt: to } },
    { projection: { event: 1, book_id: 1, bookId: 1, format: 1, ip: 1, user_agent: 1, host: 1, traffic_class: 1, timestamp: 1 } },
  ).toArray();
  for (const e of evs) tally.addEvent(e);
  const std = await tally.result({ resolveBooks: bookResolver(db) });

  // Titles for every book with a use this month, by `id` or `_id`
  // (book-deletion-and-identity.md: an `_id`-only lookup misses re-minted books).
  const list = std.books.likely.filter((b) => b.tii > 0 || b.tir > 0);
  const ids = list.map((b) => b.book);
  const meta = new Map();
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const oids = chunk.filter((k) => /^[a-f0-9]{24}$/i.test(k)).map((k) => new ObjectId(k));
    const docs = await db.collection('books').find({ $or: [{ id: { $in: chunk } }, { _id: { $in: oids } }] }, { projection: { id: 1, slug: 1, title: 1, author: 1, language: 1 } }).toArray();
    for (const d of docs) { meta.set(String(d._id), d); if (d.id) meta.set(String(d.id), d); }
  }

  const totals = Object.fromEntries(Object.entries(std.tiers).map(([t, x]) => [t, { visitors: x.visitors, visits: x.visits, pageviews: x.pageviews, ...x.counter }]));
  const doc = {
    _id: MONTH,
    month: MONTH,
    from, to, complete,
    method: std.method,
    robotsList: std.robotsList,
    tier: 'likely',
    sourceRows: { pageviews: rows, keyEvents: evs.length },
    totals,
    booksUsed: list.length,
    books: list.map((b) => {
      const md = meta.get(b.book);
      return {
        book: b.book,
        title: md ? String(md.title || '').slice(0, 120) : null,
        author: md ? String((Array.isArray(md.author) ? md.author[0] : md.author) || '').slice(0, 80) : null,
        slug: md?.slug || null,
        tir: b.tir, uir: b.uir, tii: b.tii, uii: b.uii,
      };
    }),
    generatedAt: new Date(),
  };
  const L = totals.likely;
  console.log(`${MONTH} ${complete ? '' : '(to date) '}${from.toISOString().slice(0, 10)}..${to.toISOString().slice(0, 10)}: ${rows} page views, ${evs.length} key events, ${Math.round((Date.now() - t0) / 1000)} s`);
  console.log(`  likely tier: Total_Item_Requests ${L.totalItemRequests}, Unique_Title_Requests ${L.uniqueTitleRequests}, Total_Item_Investigations ${L.totalItemInvestigations}; ${list.length} books, ${list.filter((b) => !meta.get(b.book)).length} unresolved; doc ${JSON.stringify(doc).length} bytes`);
  if (DRY) { console.log('  --dry-run: not written'); return; }
  await coll.replaceOne({ _id: MONTH }, doc, { upsert: true });
  console.log(`  stored counter_book_monthly/${MONTH}`);
});
