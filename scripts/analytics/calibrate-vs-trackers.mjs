#!/usr/bin/env node
// PRIOR ART: scripts/analytics/snapshot-metrics.mjs — reports the last 30 days and a daily
// series from the likely-human rule; it has no calendar-month table and no visit count.
// scripts/analytics/posthog-archive/export.mjs wrote the PostHog side of this comparison.
// Nothing put our own months beside a tracker's months (#850 item 7).
//
// Calibration: our own pageview records per calendar month, in the units the old trackers
// used, so the switch to first-party counting (2026-11-23, #800) does not silently move
// the baseline. READ ONLY. One pass over `analytics_pageviews` per month, streamed.
//
//   node --env-file=.env.production.local scripts/analytics/calibrate-vs-trackers.mjs \
//     [--from 2026-06] [--to 2026-11] [--out file.json]
//
// Units (each is defined so that it has a counterpart on the other side):
//   visitor-day   one address plus full user agent on one UTC day (Plausible's "visitor" for a
//                 day; a month's figure is the sum of its days). GA's "users" is distinct over the
//                 month by a cookie, so ours is higher for anyone who came on two days.
//   visit         pageviews of one visitor-day with no gap over 30 minutes (GA4 "session",
//                 Plausible "visit").
//   pageview      one stored row. Ours counts page turns inside the reader; PostHog and GA
//                 "views" count a turn only when the address changed through the History API
//                 (GA enhanced measurement) or a full load (PostHog). `entry_pageviews` (the
//                 first row of each visit) is the nearest thing we hold to a full page load.
// Filters:
//   likely        the read-time likely-human rule, judged per visitor-day: referred, a phone,
//                 or 3+ pageviews (scripts/lib/likely-human.mjs, method likely-human-v1).
//   strict        referred or a phone.
//   reader_like   PostHog's PH_READER rule per PAGEVIEW: a phone, or a referrer from another
//                 site. `reader_like_no_linux` also drops referred desktop Linux rows, the
//                 fleet that sends google.com as its referrer (#808).
// Proxy-pool strings are excluded for the days their pool ran (suspected-pool.mjs).

import { writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { EXTERNAL_REF, PHONE_UA, DEEP_PAGES } from '../lib/likely-human.mjs';
import { POOL_COLLECTION } from '../lib/suspected-pool.mjs';

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(`--${name}`); return i === -1 ? dflt : args[i + 1]; };
const FROM = arg('from', '2026-06');
const TO = arg('to', '2026-11');
const OUT = arg('out', null);

const BOT_RE = /(bot|crawler|spider|preview|monitor|uptime|wget|curl|python-requests|libwww|http-client|headless|chrome-lighthouse|MCP)/i;
const EXT = new RegExp(EXTERNAL_REF);
const PHONE = new RegExp(PHONE_UA);
const TABLET = /iPad|Tablet/i;
const LINUX_DESKTOP = /X11; Linux/;
const VISIT_GAP_MS = 30 * 60 * 1000;
const MAIN_HOSTS = new Set(['sourcelibrary.org', null, undefined, '']);

function months(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

function device(ua) {
  if (TABLET.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
  if (PHONE.test(ua)) return 'phone';
  return 'desktop';
}

function emptyTotals() {
  return {
    stored_pageviews: 0, pool_excluded_pageviews: 0, bot_pattern_pageviews: 0,
    pageviews: 0, visitor_days: 0, visits: 0, entry_pageviews: 0,
    likely: { pageviews: 0, visitor_days: 0, visits: 0 },
    strict: { pageviews: 0, visitor_days: 0, visits: 0 },
    reader_like_pageviews: 0, reader_like_no_linux_pageviews: 0,
    likely_by_device: {}, likely_by_country: {}, likely_by_source: {},
    reader_like_by_country: {},
    days_with_rows: 0,
  };
}

const bump = (obj, key, field, n = 1) => {
  const row = (obj[key] ||= { visitor_days: 0, pageviews: 0 });
  row[field] += n;
};

const top = (obj, n, field = 'visitor_days') =>
  Object.entries(obj).sort((a, b) => b[1][field] - a[1][field]).slice(0, n)
    .map(([key, v]) => ({ key, ...v }));

async function month(db, ym, pools) {
  const from = new Date(`${ym}-01T00:00:00Z`);
  const to = new Date(from); to.setUTCMonth(to.getUTCMonth() + 1);
  const scopes = { main: emptyTotals(), all: emptyTotals() };
  const days = new Set();
  // One entry per scope|day|ip|ua. Flushed at each day boundary to bound memory.
  let visitors = new Map();
  let currentDay = null;

  const flush = () => {
    for (const [key, v] of visitors) {
      const t = scopes[key.startsWith('m|') ? 'main' : 'all'];
      t.visitor_days += 1; t.visits += v.visits; t.entry_pageviews += v.visits;
      const likely = v.referred || v.phone || v.pv >= DEEP_PAGES;
      const strict = v.referred || v.phone;
      if (likely) {
        t.likely.visitor_days += 1; t.likely.visits += v.visits; t.likely.pageviews += v.pv;
        bump(t.likely_by_device, v.device, 'visitor_days'); bump(t.likely_by_device, v.device, 'pageviews', v.pv);
        bump(t.likely_by_country, v.country, 'visitor_days'); bump(t.likely_by_country, v.country, 'pageviews', v.pv);
        bump(t.likely_by_source, v.source, 'visitor_days'); bump(t.likely_by_source, v.source, 'pageviews', v.pv);
      }
      if (strict) { t.strict.visitor_days += 1; t.strict.visits += v.visits; t.strict.pageviews += v.pv; }
    }
    visitors = new Map();
  };

  const cursor = db.collection('analytics_pageviews')
    .find({ timestamp: { $gte: from, $lt: to } })
    .project({ _id: 0, timestamp: 1, ip: 1, userAgent: 1, referrer: 1, 'utm.source': 1, country: 1, host: 1 })
    .sort({ timestamp: 1 })
    .batchSize(5000);

  for await (const r of cursor) {
    const ts = +r.timestamp;
    const day = r.timestamp.toISOString().slice(0, 10);
    if (day !== currentDay) { flush(); currentDay = day; days.add(day); }
    const ua = r.userAgent || '';
    const isMain = MAIN_HOSTS.has(r.host);
    const targets = isMain ? ['main', 'all'] : ['all'];
    for (const s of targets) scopes[s].stored_pageviews += 1;
    if (!ua || BOT_RE.test(ua)) { for (const s of targets) scopes[s].bot_pattern_pageviews += 1; continue; }
    const windows = pools.get(ua);
    if (windows && windows.some(([a, b]) => ts >= a && ts <= b)) {
      for (const s of targets) scopes[s].pool_excluded_pageviews += 1;
      continue;
    }
    const referred = EXT.test(r.referrer || 'direct') || Boolean(r.utm?.source);
    const phone = PHONE.test(ua);
    const readerLike = phone || EXT.test(r.referrer || 'direct');
    const country = r.country || 'Unknown';
    for (const s of targets) {
      const t = scopes[s];
      t.pageviews += 1;
      if (readerLike) {
        t.reader_like_pageviews += 1;
        if (phone || !LINUX_DESKTOP.test(ua)) {
          t.reader_like_no_linux_pageviews += 1;
          bump(t.reader_like_by_country, country, 'pageviews');
        }
      }
      const key = `${s === 'main' ? 'm' : 'a'}|${r.ip}|${ua}`;
      let v = visitors.get(key);
      if (!v) {
        v = {
          pv: 0, visits: 0, last: 0, referred: false, phone, device: device(ua), country,
          source: r.utm?.source ? `utm:${String(r.utm.source).toLowerCase()}` : (r.referrer || 'direct'),
        };
        visitors.set(key, v);
      }
      v.pv += 1;
      if (referred) v.referred = true;
      if (ts - v.last > VISIT_GAP_MS) v.visits += 1;
      v.last = ts;
    }
  }
  flush();

  const shape = (t) => ({
    ...t,
    days_with_rows: days.size,
    likely_by_device: top(t.likely_by_device, 5),
    likely_by_country: top(t.likely_by_country, 20),
    likely_by_source: top(t.likely_by_source, 20),
    reader_like_by_country: top(t.reader_like_by_country, 20, 'pageviews'),
  });
  return { month: ym, first_day: [...days].sort()[0] || null, last_day: [...days].sort().pop() || null, main: shape(scopes.main), all: shape(scopes.all) };
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');

  const pools = new Map();
  for (const p of await db.collection(POOL_COLLECTION).find({}, { projection: { first_seen: 1, last_seen: 1 } }).toArray()) {
    if (!p.first_seen || !p.last_seen) continue;
    const w = [+new Date(p.first_seen) - 864e5, +new Date(p.last_seen) + 864e5];
    pools.set(p._id, [...(pools.get(p._id) || []), w]);
  }

  const out = { generated_at: new Date().toISOString(), method: 'likely-human-v1, per visitor-day', pool_strings: pools.size, months: [] };
  for (const ym of months(FROM, TO)) {
    const started = Date.now();
    const m = await month(db, ym, pools);
    out.months.push(m);
    console.error(`${ym}: ${m.all.stored_pageviews} rows, ${m.main.likely.visitor_days} likely visitor-days (main), ${Math.round((Date.now() - started) / 1000)}s`);
    if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 1));
  }
  if (!OUT) console.log(JSON.stringify(out, null, 1));
  await client.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
