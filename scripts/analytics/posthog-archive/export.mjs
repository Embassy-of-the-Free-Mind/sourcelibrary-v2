#!/usr/bin/env node
// PRIOR ART: scripts/analytics/snapshot-metrics.mjs — its `posthog()` function and
// PH_EXTERNAL / PH_READER filters are reused here by definition. It reads the last
// 30 days for the live dashboard; this writes the whole PostHog history once, as
// aggregates, before the tracker is removed (#800).
//
// Exports aggregate PostHog history to JSON files beside this script.
// Read only. No person ids, distinct ids, session ids, IPs or replay URLs leave PostHog:
// every query groups by month and a public dimension.
//
// Run: node --env-file=.env.production.local scripts/analytics/posthog-archive/export.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const FROM = '2026-03-01';
const TO = process.env.PH_ARCHIVE_TO || '2026-11-24'; // exclusive
const HOSTS = "properties.$host in ('sourcelibrary.org','www.sourcelibrary.org')";
const WHERE = `event = '$pageview' and timestamp >= '${FROM}' and timestamp < '${TO}'`;
// Same definitions as snapshot-metrics.mjs.
const EXTERNAL = "properties.$referring_domain not in ('$direct', 'sourcelibrary.org', 'www.sourcelibrary.org')";
const READER = `(properties.$device_type = 'Mobile' or ${EXTERNAL})`;
const MONTH = "formatDateTime(toStartOfMonth(timestamp), '%Y-%m')";
const COUNTS = `count() pageviews, countIf(${READER}) reader_like_pageviews`;
// Path pattern: locale prefix -> :loc, 24-hex object ids -> :oid, a slug under a known root -> :id, numbers -> :n.
const PAT = (p) => `replaceRegexpAll(replaceRegexpAll(replaceRegexpAll(replaceRegexpOne(${p}, '^/(es|la|zh|de|fr|it|nl|pt|ar|he|ja|ru)(/|$)', '/:loc\\\\2'), '[0-9a-f]{24}(-[0-9]+)?', ':oid'), '^((/:loc)?/(book|collections|author|gallery|articles|work|encyclopedia|read|artwork|concept|entity|topic|tradition|edition|b|s|q|people|person|libraries|languages|browse|rooms|listen|podcast|quote|image)/)[^/]+', '\\\\1:id'), '/[0-9]+(/|$)', '/:n\\\\1')`;
const BOOK_ID = "extract(properties.$pathname, '^(?:/[a-z]{2})?/book/([^/?#]+)')";

async function ph(query) {
  for (let i = 0; ; i++) {
    const res = await fetch('https://eu.posthog.com/api/projects/148667/query/', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.POSTHOG_PERSONAL_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
      signal: AbortSignal.timeout(300_000),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(body.results)) return body.results.map((r) => Object.fromEntries(body.columns.map((c, j) => [c, r[j]])));
    if (i >= 3 || res.status === 400) throw new Error(`PostHog ${res.status} ${JSON.stringify(body).slice(0, 500)}`);
    await new Promise((r) => setTimeout(r, 15000 * (i + 1)));
  }
}

const FILES = {
  'country-month': {
    note: 'Pageviews by GeoIP country code and month, main site hosts.',
    query: `select ${MONTH} ym, coalesce(properties.$geoip_country_code, '') country, ${COUNTS}
      from events where ${WHERE} and ${HOSTS} group by ym, country order by ym, pageviews desc limit 20000`,
  },
  'path-pattern-month': {
    note: 'Pageviews by path pattern and month for the 500 patterns with the most pageviews over the whole period (10 or more), main site hosts. Ids are collapsed (:id, :oid, :n, :loc).',
    query: `select ${MONTH} ym, ${PAT('properties.$pathname')} path_pattern, ${COUNTS}
      from events where ${WHERE} and ${HOSTS} and ${PAT('properties.$pathname')} in (
        select ${PAT('properties.$pathname')} from events where ${WHERE} and ${HOSTS} group by 1 having count() >= 10 order by count() desc limit 500)
      group by ym, path_pattern order by ym, pageviews desc limit 20000`,
  },
  'book-month': {
    note: 'Pageviews by book id and month for the 500 books with the most reader-like pageviews over the whole period (front page, reader pages and /read together), main site hosts.',
    query: `select ${MONTH} ym, ${BOOK_ID} book_id, ${COUNTS}
      from events where ${WHERE} and ${HOSTS} and ${BOOK_ID} in (
        select ${BOOK_ID} b from events where ${WHERE} and ${HOSTS} and ${READER} and ${BOOK_ID} != '' group by b order by count() desc limit 500)
      group by ym, book_id order by ym, reader_like_pageviews desc limit 20000`,
  },
  'referrer-domain-month': {
    note: 'Pageviews by referring domain and month, main site hosts. Domains with fewer than 5 pageviews over the whole period, IP addresses, localhost and preview deployments are folded into "(other)". "$direct" is no referrer. utm_source is the value in the landing URL, which is how ChatGPT traffic shows (it rarely sends a referrer).',
    query: `select ${MONTH} ym,
        if(properties.$referring_domain in (select properties.$referring_domain from events where ${WHERE} and ${HOSTS} group by 1 having count() >= 5), coalesce(properties.$referring_domain, ''), '(other)') referring_domain,
        coalesce(extract(properties.$current_url, '[?&]utm_source=([A-Za-z0-9_.-]+)'), '') utm_source,
        count() pageviews, countIf(properties.$device_type = 'Mobile') mobile_pageviews
      from events where ${WHERE} and ${HOSTS} group by ym, referring_domain, utm_source order by ym, pageviews desc limit 30000`,
  },
  'device-browser-month': {
    note: 'Pageviews by device type, browser, operating system and month, main site hosts. Combinations under 5 pageviews in a month are folded into browser "(other)".',
    query: `select ym, device_type, if(pv >= 5, browser, '(other)') browser, if(pv >= 5, os, '(other)') os, sum(pv) pageviews, sum(ext) external_referrer_pageviews from (
        select ${MONTH} ym, coalesce(properties.$device_type, '') device_type, coalesce(properties.$browser, '') browser, coalesce(properties.$os, '') os,
          count() pv, countIf(${EXTERNAL}) ext
        from events where ${WHERE} and ${HOSTS} group by ym, device_type, browser, os)
      group by ym, device_type, browser, os order by ym, pageviews desc limit 20000`,
  },
  'host-month': {
    note: 'Pageviews by host and month, every production host that sent events (partner subdomains included). Preview deployments, localhost and hosts under 20 pageviews are folded into "(other)".',
    query: `select ${MONTH} ym,
        if(properties.$host in (select properties.$host from events where ${WHERE} group by 1 having count() >= 20), coalesce(properties.$host, ''), '(other)') host, ${COUNTS}
      from events where ${WHERE} group by ym, host order by ym, pageviews desc limit 5000`,
  },
  'event-month': {
    note: 'Count of every event type by month, all hosts. Shows what PostHog recorded and from when.',
    query: `select ${MONTH} ym, event, count() events from events where timestamp >= '${FROM}' and timestamp < '${TO}' group by ym, event order by ym, events desc limit 5000`,
  },
};

// Fold values that could identify a machine or an account (IP addresses, localhost, preview deployments)
// into "(other)" and add the folded rows together.
const PRIVATE_HOST = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$|^localhost|\.vercel\.app$|\.netlify\.app$|^newtab$/;
function fold(rows, key, isPrivate) {
  const out = new Map();
  for (const r of rows) {
    const row = { ...r, [key]: isPrivate(r[key]) ? '(other)' : r[key] };
    const id = Object.entries(row).filter(([, v]) => typeof v !== 'number').map(([, v]) => v).join('\u0001');
    const have = out.get(id);
    if (!have) out.set(id, row);
    else for (const [k, v] of Object.entries(row)) if (typeof v === 'number') have[k] += v;
  }
  return [...out.values()];
}
const CLEAN = {
  'referrer-domain-month': (rows) => fold(rows, 'referring_domain', (d) => PRIVATE_HOST.test(d)),
  'host-month': (rows) => fold(rows, 'host', (h) => !/(^|\.)(sourcelibrary|ficinosociety)\.org$/.test(h)),
};

const only = process.argv.slice(2);
const summary = {};
for (const [name, { note, query }] of Object.entries(FILES)) {
  if (only.length && !only.includes(name)) continue;
  const rows = (CLEAN[name] || ((x) => x))(await ph(query));
  const out = {
    source: 'PostHog EU project 148667, HogQL query API',
    exported: new Date().toISOString().slice(0, 10),
    range: { from: FROM, to_exclusive: TO },
    note,
    reader_like: "device type Mobile, or a referring domain other than none and our own (the PH_READER rule in scripts/analytics/snapshot-metrics.mjs). Pageviews outside it are mostly automated desktop loads.",
    query: query.replace(/\s+/g, ' '),
    row_count: rows.length,
    rows,
  };
  writeFileSync(join(DIR, `${name}.json`), JSON.stringify(out, null, 1) + '\n');
  summary[name] = rows.length;
  console.log(name, rows.length);
}
console.log(JSON.stringify(summary));
