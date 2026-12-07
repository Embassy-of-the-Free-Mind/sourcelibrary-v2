// PRIOR ART: scripts/lib/likely-human.mjs — the bot filter this module keeps
// and names; it counts fingerprints per day and per 30 days, not visits,
// bounces or COUNTER item requests, so it is imported here, not extended.
// scripts/lib/pageview-source.mjs — sorts a page view by source; no sessions.
// scripts/analytics/snapshot-metrics.mjs `classifyPath` — counts book page
// views by slug for "most read"; no Investigation/Request split, no sessions,
// no double-click rule.
//
// AUDIENCE NUMBERS IN STANDARD DEFINITIONS (method `standard-v1`, #820)
//
// One pass over `analytics_pageviews` (plus a few `analytics_events`) gives:
//   - the web numbers as Plausible and GA4 define them: pageviews, visitors
//     (unique per day), visits (30 minutes idle ends one), bounce rate,
//     engaged visits, visit duration, views per visit;
//   - book use as COUNTER Release 5.1 counts it: Total and Unique Item
//     Investigations and Requests, Unique Title Investigations and Requests,
//     with the 30-second double-click rule and the COUNTER-Robots list.
// Every rule, its source and each place we differ:
// .claude/docs/metric-definitions.md. Read that before changing a constant.
//
// No cookie and no browser-stored id: a visitor is the anonymised address
// (last octet zeroed at write time) plus the full stored user agent, on one
// UTC day. That is Plausible's unit (hash of IP + user agent + a salt that
// changes daily), and COUNTER's fallback session is the same pair plus the
// hour of the day.

import { readFileSync } from 'node:fs';
import { DEEP_PAGES, EXTERNAL_REF, PHONE_UA } from './likely-human.mjs';

export const STANDARD_METRICS_METHOD = 'standard-v1';

/** Plausible and GA4: a visit ends after 30 minutes with no activity. */
export const VISIT_IDLE_MS = 30 * 60 * 1000;
/** GA4: an engaged session lasts longer than 10 seconds (or has 2+ views or a key event). */
export const ENGAGED_MS = 10 * 1000;
/** COUNTER 5.1 section 7.2: the same URL twice within 30 seconds is one action. */
export const DOUBLE_CLICK_MS = 30 * 1000;

/**
 * Our key events: reader actions in `analytics_events` that GA4 would call key
 * events (a site chooses its own) and Plausible custom events. A visit with one
 * of them is not a bounce. Page turns are not here: they are page views already.
 */
export const KEY_EVENTS = [
  'download', 'share', 'cite', 'read_book_click', 'pane_switch', 'contents_open',
  'book_search_open', 'signup_start', 'donate_click', 'pledge_submit',
];
/** Key events that are also COUNTER Requests of the book's content. */
const REQUEST_EVENTS = new Set(['download']);

/**
 * Book sub-pages that show the text or the scans themselves: COUNTER Requests.
 * Every other public book page (the front page, the guide, the overview, the
 * search in the book) shows information about the book: Investigations only.
 */
export const REQUEST_SUBPATHS = new Set(['page', 'page-number', 'read', 'edition']);
/** Editor tools under /book/<id>/: staff work, not use. Counted as neither. */
export const STAFF_SUBPATHS = new Set(['preview', 'capture', 'pipeline', 'qa', 'split']);

/** Hosts that are not the public site: local runs and Vercel previews. */
export const NON_PUBLIC_HOST = /^(localhost|127\.|.*\.vercel\.app$)/;
const EXTERNAL_REF_RE = new RegExp(EXTERNAL_REF);
const PHONE_UA_RE = new RegExp(PHONE_UA);

const robots = JSON.parse(readFileSync(new URL('./counter-robots-list.json', import.meta.url), 'utf8'));
/** Provenance of the vendored COUNTER-Robots list (repository commit and fetch date). */
export const COUNTER_ROBOTS_SOURCE = { source: robots.source, commit: robots.commit, fetched: robots.fetched, patterns: robots.patterns.length };
const COUNTER_ROBOTS_RE = new RegExp(robots.patterns.map((p) => `(?:${p})`).join('|'), 'i');
/** COUNTER 5.1 section 7.8: a user agent on the COUNTER-Robots list is excluded. Case-insensitive, as the list's README advises. */
export const isCounterRobot = (ua) => COUNTER_ROBOTS_RE.test(ua || '');

/**
 * The book a page view is about, and whether it is a Request.
 * Locale (/es/book/...), provider (/gallica/book/...) and embed
 * (/embed/<tenant>/book/...) prefixes are stripped so the same book counts once.
 * Returns null for a page that is not about one book.
 */
export function bookAction(path) {
  if (!path) return null;
  let parts = String(path).split(/[?#]/)[0].split('/').filter(Boolean);
  if (parts[0] === 'embed' && parts[2] === 'book') parts = parts.slice(2);
  else if (parts[0] !== 'book' && parts[1] === 'book') parts = parts.slice(1);
  if (parts[0] !== 'book' || !parts[1]) return null;
  const sub = parts[2];
  if (sub && STAFF_SUBPATHS.has(sub)) return null;
  let key = parts[1];
  try { key = decodeURIComponent(key); } catch { /* keep raw */ }
  return { key, request: !!sub && REQUEST_SUBPATHS.has(sub), url: '/' + parts.join('/') };
}

/**
 * The tiers every figure is reported under, widest first. A tier is a test on
 * one visitor-day (address + user agent + UTC day):
 *   stored   - every row the beacon wrote (the write-time classifier and the
 *              60-second repeat filter in /api/track already ran);
 *   counter  - minus user agents on the COUNTER-Robots list (section 7.8);
 *   standard - minus our own crawler pattern too (`isCrawler`), which is what
 *              the current dashboard calls human page views;
 *   likely   - the standard tier, likely human: came from another site, used a
 *              phone, or read 3+ pages that day (scripts/lib/likely-human.mjs);
 *   strict   - the standard tier, referred or phone only (the floor).
 */
export const TIERS = ['stored', 'counter', 'standard', 'likely', 'strict'];

function emptyTier() {
  return {
    pageviews: 0, visitors: 0, visits: 0, bounces: 0, engagedVisits: 0, durationSec: 0, durations: [],
    counter: { totalItemInvestigations: 0, totalItemRequests: 0, uniqueItemInvestigations: 0, uniqueItemRequests: 0, doubleClicksRemoved: 0 },
    byDay: new Map(),
  };
}

/**
 * Accumulates rows, then computes every tier in `result()`.
 *   const t = createStandardTally({ from, to, isCrawler });
 *   for (const row of pageviews) t.add(row);   // analytics_pageviews rows
 *   for (const ev of events) t.addEvent(ev);   // analytics_events rows (KEY_EVENTS)
 *   const r = await t.result({ resolveBooks });
 * `from`/`to` should be UTC midnights so every day is whole.
 */
export function createStandardTally({ from, to, isCrawler = () => false, perBookTiers = ['standard', 'likely'] }) {
  const lo = +from, hi = +to;
  const vdays = new Map(); // date|ip|ua -> visitor-day
  const rawKeys = new Set();
  let skippedHosts = 0;

  function vday(ts, ip, ua) {
    const date = new Date(ts).toISOString().slice(0, 10);
    const k = `${date}|${ip}|${ua}`;
    let v = vdays.get(k);
    if (!v) {
      v = { date, ua, pv: [], ev: [], referred: false, phone: false };
      vdays.set(k, v);
    }
    return v;
  }

  function add(row) {
    const ts = +new Date(row.timestamp);
    if (!(ts >= lo && ts < hi)) return;
    if (row.host && NON_PUBLIC_HOST.test(row.host)) { skippedHosts++; return; }
    const ua = row.userAgent || '';
    const v = vday(ts, row.ip || '', ua);
    const act = bookAction(row.path);
    if (act) rawKeys.add(act.key);
    v.pv.push({ ts, act });
    if (!v.referred && EXTERNAL_REF_RE.test(row.referrer || 'direct')) v.referred = true;
    if (!v.phone && PHONE_UA_RE.test(ua)) v.phone = true;
  }

  function addEvent(e) {
    if (!KEY_EVENTS.includes(e.event)) return;
    if (e.traffic_class && e.traffic_class !== 'human') return;
    const ts = +new Date(e.timestamp);
    if (!(ts >= lo && ts < hi)) return;
    if (e.host && NON_PUBLIC_HOST.test(e.host)) return;
    const v = vday(ts, e.ip || '', e.user_agent || '');
    // `trackEvent()` writes `bookId`; the older /api/analytics/track writes `book_id`.
    const bid = e.bookId || e.book_id;
    const act = REQUEST_EVENTS.has(e.event) && bid
      ? { key: String(bid), request: true, url: `${e.event}:${bid}:${e.format || ''}` } : null;
    if (act) rawKeys.add(act.key);
    v.ev.push({ ts, act });
  }

  async function result({ resolveBooks = async () => new Map() } = {}) {
    const canon = await resolveBooks([...rawKeys]);
    const c = (k) => canon.get(k) || k;
    const tiers = Object.fromEntries(TIERS.map((t) => [t, emptyTier()]));
    const books = Object.fromEntries(perBookTiers.map((t) => [t, new Map()]));
    // Robots cross-check: visitor-days and page views each list removes.
    const robots = { counterOnly: { vdays: 0, pv: 0, likely: 0 }, crawlerOnly: { vdays: 0, pv: 0 }, both: { vdays: 0, pv: 0 }, counterUas: new Map() };

    for (const v of vdays.values()) {
      const robot = isCounterRobot(v.ua);
      const crawler = !!isCrawler(v.ua);
      const likely = v.referred || v.phone || v.pv.length >= DEEP_PAGES;
      const strict = v.referred || v.phone;
      const inTier = {
        stored: true,
        counter: !robot,
        standard: !robot && !crawler,
        likely: !robot && !crawler && likely,
        strict: !robot && !crawler && strict,
      };
      if (robot && !crawler) {
        robots.counterOnly.vdays++; robots.counterOnly.pv += v.pv.length; if (likely) robots.counterOnly.likely++;
        const short = v.ua.slice(0, 80);
        robots.counterUas.set(short, (robots.counterUas.get(short) || 0) + v.pv.length);
      } else if (crawler && !robot) { robots.crawlerOnly.vdays++; robots.crawlerOnly.pv += v.pv.length; }
      else if (crawler && robot) { robots.both.vdays++; robots.both.pv += v.pv.length; }

      const m = measureVisitorDay(v, c);
      for (const t of TIERS) {
        if (!inTier[t]) continue;
        const T = tiers[t];
        T.pageviews += v.pv.length;
        if (v.pv.length) T.visitors++;
        T.visits += m.visits; T.bounces += m.bounces; T.engagedVisits += m.engaged;
        T.durationSec += m.durationSec; for (const d of m.durations) T.durations.push(d);
        const C = T.counter;
        C.totalItemInvestigations += m.tii; C.totalItemRequests += m.tir;
        C.uniqueItemInvestigations += m.uii.size; C.uniqueItemRequests += m.uir.size;
        C.doubleClicksRemoved += m.dropped;
        const D = T.byDay.get(v.date) || { date: v.date, visitors: 0, pageviews: 0, visits: 0, uniqueItemRequests: 0 };
        if (v.pv.length) D.visitors++;
        D.pageviews += v.pv.length; D.visits += m.visits; D.uniqueItemRequests += m.uir.size;
        T.byDay.set(v.date, D);
        if (books[t]) {
          for (const [book, n] of m.perBook) {
            const B = books[t].get(book) || { book, tii: 0, tir: 0, uii: 0, uir: 0 };
            B.tii += n.tii; B.tir += n.tir; B.uii += n.uii; B.uir += n.uir;
            books[t].set(book, B);
          }
        }
      }
    }

    const out = {};
    for (const t of TIERS) out[t] = summarise(tiers[t]);
    return {
      method: STANDARD_METRICS_METHOD,
      from: new Date(lo).toISOString(), to: new Date(hi).toISOString(), days: Math.round((hi - lo) / 864e5),
      robotsList: COUNTER_ROBOTS_SOURCE,
      skippedNonPublicRows: skippedHosts,
      tiers: out,
      robots: {
        counterOnly: robots.counterOnly, crawlerOnly: robots.crawlerOnly, both: robots.both,
        topCounterOnlyAgents: [...robots.counterUas.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([ua, pageviews]) => ({ ua, pageviews })),
      },
      books: Object.fromEntries(Object.entries(books).map(([t, m]) => [t, [...m.values()].sort((a, b) => b.uir - a.uir || b.uii - a.uii)])),
    };
  }

  return { add, addEvent, result, get size() { return vdays.size; } };
}

/**
 * Visits, bounces, engagement and COUNTER actions for one visitor-day.
 * `c` maps a raw book key (slug, id or _id) to the book's canonical id.
 */
export function measureVisitorDay(v, c = (k) => k) {
  // Web: visits over page views and key events together (an event keeps a visit alive).
  const timeline = [...v.pv.map((p) => ({ ts: p.ts, view: 1 })), ...v.ev.map((e) => ({ ts: e.ts, view: 0 }))].sort((a, b) => a.ts - b.ts);
  let visits = 0, bounces = 0, engaged = 0, durationSec = 0;
  const durations = [];
  let start = null, prev = null, views = 0, keys = 0;
  const close = () => {
    if (start === null) return;
    if (views > 0) { // a visit is counted from its page views; an event alone is not a visit
      const dur = (prev - start) / 1000;
      visits++; durationSec += dur; durations.push(dur);
      if (views <= 1 && keys === 0) bounces++;
      if (views >= 2 || dur > ENGAGED_MS / 1000 || keys > 0) engaged++;
    }
    start = null; views = 0; keys = 0;
  };
  for (const x of timeline) {
    if (start !== null && x.ts - prev > VISIT_IDLE_MS) close();
    if (start === null) start = x.ts;
    prev = x.ts; if (x.view) views++; else keys++;
  }
  close();

  // COUNTER: book actions, double-click filtered per URL (remove the first, keep the second).
  const acts = [...v.pv, ...v.ev].filter((a) => a.act).sort((a, b) => a.ts - b.ts);
  const kept = new Array(acts.length).fill(true);
  const lastByUrl = new Map();
  let dropped = 0;
  acts.forEach((a, i) => {
    const j = lastByUrl.get(a.act.url);
    if (j !== undefined && a.ts - acts[j].ts <= DOUBLE_CLICK_MS) { kept[j] = false; dropped++; }
    lastByUrl.set(a.act.url, i);
  });
  let tii = 0, tir = 0;
  const uii = new Set(), uir = new Set();
  const perBook = new Map();
  const nb = (b) => { let n = perBook.get(b); if (!n) { n = { tii: 0, tir: 0, uii: 0, uir: 0 }; perBook.set(b, n); } return n; };
  acts.forEach((a, i) => {
    const book = c(a.act.key);
    // COUNTER's surrogate session: address + user agent + date + hour of day.
    const session = `${new Date(a.ts).getUTCHours()}|${book}`;
    if (!uii.has(session)) { uii.add(session); nb(book).uii++; }
    if (a.act.request && !uir.has(session)) { uir.add(session); nb(book).uir++; }
    if (!kept[i]) return;
    tii++; nb(book).tii++;
    if (a.act.request) { tir++; nb(book).tir++; }
  });
  return { visits, bounces, engaged, durationSec, durations, tii, tir, uii, uir, dropped, perBook };
}

function summarise(T) {
  const days = [...T.byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); if (!s.length) return 0; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const r1 = (x) => Math.round(x * 10) / 10;
  const C = T.counter;
  return {
    pageviews: T.pageviews,
    // Plausible: one visitor per address + browser per day, so a month's visitors are the sum of its days.
    visitors: T.visitors,
    visitorsPerDayMedian: Math.round(med(days.map((d) => d.visitors))),
    visitorsPerDayMedianLast14: Math.round(med(days.slice(-14).map((d) => d.visitors))),
    visitorsPerDayMean: Math.round(T.visitors / (days.length || 1)),
    visits: T.visits,
    viewsPerVisit: r1(T.pageviews / (T.visits || 1)),
    bounceRate: r1((100 * T.bounces) / (T.visits || 1)),
    engagedVisits: T.engagedVisits,
    engagementRate: r1((100 * T.engagedVisits) / (T.visits || 1)),
    visitDurationMeanSec: Math.round(T.durationSec / (T.visits || 1)),
    visitDurationMedianSec: Math.round(med(T.durations)),
    counter: {
      totalItemInvestigations: C.totalItemInvestigations,
      uniqueItemInvestigations: C.uniqueItemInvestigations,
      totalItemRequests: C.totalItemRequests,
      uniqueItemRequests: C.uniqueItemRequests,
      // An item is the whole book (we hold no chapter-level identifiers), so the title figures equal the item figures.
      uniqueTitleInvestigations: C.uniqueItemInvestigations,
      uniqueTitleRequests: C.uniqueItemRequests,
      doubleClicksRemoved: C.doubleClicksRemoved,
    },
    daily: days,
  };
}

/**
 * Map raw book keys from URLs (slug, `id`, or `_id` hex) to the book's `id`
 * (falling back to `_id`), so one book reached by two URLs counts once.
 * Unresolved keys map to themselves.
 */
export function bookResolver(db) {
  return async (keys) => {
    const map = new Map();
    const books = db.collection('books');
    const proj = { projection: { _id: 1, id: 1, slug: 1 } };
    const canonOf = (b) => String(b.id || b._id);
    const { ObjectId } = await import('mongodb');
    for (let i = 0; i < keys.length; i += 1000) {
      const chunk = keys.slice(i, i + 1000);
      const hex = chunk.filter((k) => /^[a-f0-9]{24}$/i.test(k));
      const oids = hex.map((k) => { try { return new ObjectId(k); } catch { return null; } }).filter(Boolean);
      const found = await books.find({ $or: [{ slug: { $in: chunk } }, { id: { $in: chunk } }, ...(oids.length ? [{ _id: { $in: oids } }] : [])] }, proj).toArray();
      for (const b of found) {
        if (b.slug) map.set(b.slug, canonOf(b));
        if (b.id) map.set(String(b.id), canonOf(b));
        map.set(String(b._id), canonOf(b));
      }
    }
    return map;
  };
}
