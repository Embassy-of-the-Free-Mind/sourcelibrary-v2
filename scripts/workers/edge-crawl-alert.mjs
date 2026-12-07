#!/usr/bin/env node
/**
 * Edge crawl detector: who read more book pages in the last hour than a person could?
 *
 * PRIOR ART: scripts/workers/traffic-anomaly-alert.mjs — same job (find a
 * scraper fast, report, never block), but it reads our own analytics, which
 * only see clients that run JavaScript or that the proxy logs. This reads
 * Cloudflare, which sees every request. Kept separate because it needs a
 * different credential and data source; it copies that file's alerting
 * conventions (state-change push, say what to do).
 *
 * Why it exists: from 2026-09-29 to 10-04 a crawler with an honest third-party
 * user agent (falsely claiming our agreement) fetched ~500,000 reader pages
 * (56% of Vercel's origin bytes that week, roughly $60-100) from one French
 * home connection. Every defence missed it:
 *   - the Cloudflare rules target disguised scrapers on datacenter networks;
 *     this one was on a home ISP and named itself honestly;
 *   - its IPv6 privacy addresses rotated, so no single address hit the limiter;
 *   - traffic-anomaly-alert reads beacon/event collections, and a crawler that
 *     runs no JavaScript writes none; the proxy logs only blocked bots.
 * It was found six days later, by accident, in a Vercel bill review (#4753).
 *
 * What it measures: book-page requests (/book/*, /es/book/* and the other
 * translated forms) in the window that REACHED
 * the site (not blocked or challenged at the edge), grouped two ways:
 *   1. one address   - more than ADDRESS_LIMIT/hour
 *   2. one user agent on one network - more than AGENT_LIMIT/hour
 * A reader turning pages fast does a few hundred an hour; a crawler does
 * thousands. Traffic we invite (the Cloudflare skip rule) is excluded; a search
 * crawler only when the edge itself verified it and let it skip (see isInvited).
 *
 * And one whole-site measure (v3 #916): book-page requests per minute, all
 * clients together, whatever the edge did with them. On 2026-11-24 a pool of
 * home connections sent about 30,000 a minute for six minutes; 37% of the
 * answers were errors, half in the worst minute. No address and no network was
 * over a limit by much, so the page
 * said "5 new crawlers" and nobody linked it to the outage for 14 hours. A
 * burst is now named as ONE event, first in the page: its busiest minute, the
 * hour's usual minute, and how many answers were errors (see findBurst).
 *
 * Counts are Cloudflare's sample-adjusted estimates, and one answer mixes
 * sampling rates: most rows stand for 1 to 10 requests, a few for 100, 1,000 or
 * 10,000. A row that stands for 10,000 is ONE logged request. On 2026-11-19 this
 * paged twice: "10,000 book pages in 1h" from five home connections that had
 * each made 1 to 5 requests in six hours (re-asked the next morning at full
 * resolution). So a client is flagged only when its estimate rests on at least
 * MIN_SAMPLED_REQUESTS logged requests; a thinner one is logged as "too thin"
 * and not paged. A real crawl that lands in a coarse hour is caught in the next
 * finer one.
 *
 * Positive control: the Greek crawl's peak hour, 2026-10-03T22:00Z, ~6,800
 * requests. Cloudflare keeps 8 days of this data, so that control expires
 * around 2026-10-11; after that, test with any hour the detector has flagged.
 *
 * Report, don't act: this never blocks. Every alert names the next step.
 *
 * Usage (needs CLOUDFLARE_API_TOKEN_READ: zone analytics read; zone WAF read for the rule check):
 *   node --env-file=.env.production.local scripts/workers/edge-crawl-alert.mjs
 *   ... --from 2026-10-03T22:00:00Z --to 2026-10-03T23:00:00Z --no-push   (backtest)
 *   ... --json
 *   ... --canary   (weekly: prove the rate limit still challenges, this detector can still see traffic,
 *                   and its invited lists still match Cloudflare skip rule 8b83150b)
 *   ... --rule-check [--no-push]   (that last check alone; exit 2 on any difference)
 *
 * The canary exists because a protection that silently stops working looks
 * exactly like a quiet week. It fires 70 full book-page loads in under a
 * minute at a throwaway /book URL from this box: the Cloudflare rate limit
 * (60/min/address, managed challenge) must start answering 429 +
 * cf-mitigated: challenge before request 70. It then asks Cloudflare for the
 * last hour's /book traffic: zero means the instrument is blind (token,
 * filter or dataset change). Last it reads the skip rule and compares its names
 * with the lists below. Any failure pages ntfy; a pass is logged only.
 */
import { MongoClient } from 'mongodb';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const ZONE = process.env.CF_ZONE_ID || '2a9b9c5c8eaf11ed3f9279ad50a0d06c';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN_READ;
const NTFY_TOPIC = ntfyUrl();

// Book pages, in every URL form a reader page has. A translated URL is the same
// page, and watching only /book/ left this detector silent while ~315K requests
// a day went through /es, /zh, /la and /nl (2026-11-04). This cannot import
// src/lib/locale-path.ts; tests/unit/edge-locale-paths.test.ts pins it to that list.
export const BOOK_PATH_LIKES = ['/book/%', '/es/book/%', '/la/book/%', '/nl/book/%', '/zh/book/%'];
const BOOK_PATH_FILTER = `OR:[${BOOK_PATH_LIKES.map((p) => `{clientRequestPath_like:"${p}"}`).join(', ')}]`;

// 1,500, not 500: Cloudflare's per-hour counts are sample-adjusted estimates,
// and at 500 a 7-day backtest flagged ~18 home connections for one hour each
// (noise). At 1,500 it still flags every real crawl in that week.
const ADDRESS_LIMIT = 1500;
const AGENT_LIMIT = 2000;
// An estimate over the limit counts only when at least this many requests were
// actually logged for it (count / sample interval). Five, because with five
// logged requests the true figure is very unlikely to be under a third of the
// estimate; with one or two it can be 1/10,000th of it.
export const MIN_SAMPLED_REQUESTS = 5;

// Traffic we invite, as the Cloudflare skip rule 8b83150b "Allow social-card
// scrapers + verified search crawlers" read on 2026-11-20 (v3 #576). The rule is
// NOT in this repo, so these lists drift from it; the weekly canary (and
// `--rule-check` by hand) reads the live rule and pages on any difference
// (v3 #587). Two kinds, because the rule treats them two ways:
//
// By name: names the edge passes on the user agent alone (social-card fetchers
// run on phones and anyone's servers, assistants fetch from rented clouds, so
// there is no verdict to wait for). Honoured on any row. The rule matches the
// first list case-sensitively and the second case-insensitively.
export const INVITED_NAMES = ['facebookexternalhit', 'Twitterbot', 'LinkedInBot', 'Slackbot', 'Discordbot', 'WhatsApp', 'TelegramBot', 'Pinterest', 'redditbot', 'Bluesky', 'Mastodon', 'Claude-User', 'Claude-SearchBot', 'UptimeRobot', 'OAI-SearchBot', 'ChatGPT-User', 'Perplexity-User'];
export const INVITED_NAMES_ANY_CASE = ['grok-cli', 'GitHubCopilotRuntime-WebFetch', 'DuckAssistBot', 'Meta-ExternalFetcher', 'MistralAI-User'];
// Names the detector honours on the name although the edge rule does not have
// them, one reason each. The rule check accepts these as "only in the detector".
export const DETECTOR_ONLY = {
  // Sogou's 2026-10-25 crawl (~9K book pages/h from AS4837, AS134756, AS56046)
  // reverse-resolved to *.crawl.sogou.com and forward-confirmed (checked
  // 2026-10-26), so the name was accepted on that check rather than an edge
  // verdict. A forged Sogou is therefore not flagged.
  'Sogou web spider': 'verified by reverse and forward DNS on 2026-10-26, not by the edge',
};
// If verified: names the edge passes only with cf.client.bot (Cloudflare
// verified the crawler; for "Google" also AS15169; for PerplexityBot, which
// Cloudflare does not verify, its published addresses). Honoured only on a row whose
// securityAction is 'skip', the edge's own verdict, so a forged ExaSearchBot or
// Googlebot that reached the site some other way is still counted. The rule
// matches the substring "Google"; Googlebot and Google-InspectionTool are the
// spellings this detector has always used. 'skip' is any skip rule's verdict,
// not 8b83150b's alone; on book pages the others key on our own user-agent
// prefix, deploy-warm and our job boxes (crawl-register.md item 11), which a
// forged crawler name does not bring with it.
export const INVITED_IF_VERIFIED_NAMES = ['Googlebot', 'Google-InspectionTool', 'bingbot', 'DuckDuckBot', 'Applebot', 'Yandex', 'Amzn-SearchBot', 'Qwantbot', 'SeznamBot', 'Bravebot', 'Baiduspider', 'ExaSearchBot', 'crawler.exa.ai', 'archive.org_bot', 'PerplexityBot'];

const anyOf = (names, flags = '') => new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), flags);
const INVITED_BY_NAME = [anyOf(INVITED_NAMES), anyOf(INVITED_NAMES_ANY_CASE, 'i'), anyOf(Object.keys(DETECTOR_ONLY))];
const INVITED_IF_VERIFIED = anyOf(INVITED_IF_VERIFIED_NAMES);

/** Whether a row is traffic we invited, by its user agent and, for a search crawler, the edge's verdict. */
export function isInvited({ userAgent, securityAction }) {
  const ua = userAgent || '';
  if (INVITED_BY_NAME.some((re) => re.test(ua))) return true;
  return securityAction === 'skip' && INVITED_IF_VERIFIED.test(ua);
}

// Edge actions that mean the request did NOT reach the site.
export const STOPPED = new Set(['block', 'managed_challenge', 'challenge', 'jschallenge', 'connection_close']);

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const NO_PUSH = args.includes('--no-push');
const JSON_OUT = args.includes('--json');
const to = arg('--to') ? new Date(arg('--to')) : new Date();
const from = arg('--from') ? new Date(arg('--from')) : new Date(to.getTime() - 36e5);
const hours = (to - from) / 36e5;
// A backtest window is not "now": it must not move the live alert state.
const BACKTEST = Boolean(arg('--from') || arg('--to'));

async function gql(query) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const body = await r.json();
  // Cloudflare returns quota/permission errors inside an HTTP 200. Treat any
  // error as a failed check, never as "no traffic".
  if (body.errors?.length) throw new Error(`Cloudflare GraphQL: ${JSON.stringify(body.errors).slice(0, 300)}`);
  return body.data.viewer.zones[0];
}

async function pushNtfy(title, message, priority) {
  if (NO_PUSH) { console.log('[edge-crawl] --no-push: skipping ntfy'); return; }
  try {
    await ntfyPost(NTFY_TOPIC, { method: 'POST', headers: { Title: title, Priority: priority, Tags: 'spider' }, body: message });
    console.log('[edge-crawl] ntfy push sent');
  } catch (err) {
    console.error(`[edge-crawl] ntfy push failed: ${err.message}`);
  }
}

/**
 * Clients over the hourly limits. Each has `sampled`, the number of requests
 * Cloudflare actually logged behind the estimate, and `thin: true` when that is
 * under MIN_SAMPLED_REQUESTS. A thin one is a sampling artifact until a finer
 * hour says otherwise: report it in the log, never page it. A row without
 * `avg.sampleInterval` is taken as unsampled (one row per request).
 */
export function findCrawlers({ byAddress, byAgent }, perHour = { address: ADDRESS_LIMIT, agent: AGENT_LIMIT }, windowHours = 1) {
  const reached = (rows) => rows.filter((r) => !STOPPED.has(r.dimensions.securityAction) && !isInvited(r.dimensions));
  const sum = (rows, key) => {
    const m = new Map();
    for (const r of rows) {
      const k = key(r.dimensions);
      const cur = m.get(k) || { count: 0, sampled: 0, d: r.dimensions };
      cur.count += r.count;
      cur.sampled += r.count / Math.max(1, r.avg?.sampleInterval || 1);
      m.set(k, cur);
    }
    return [...m.values()];
  };
  const alerts = [];
  const flag = (kind, key, { count, sampled, d }) => {
    const n = Math.round(sampled);
    alerts.push({ kind, key, count, sampled: n, thin: n < MIN_SAMPLED_REQUESTS, network: `AS${d.clientAsn} ${d.clientASNDescription}`, country: d.clientCountryName, userAgent: d.userAgent });
  };
  for (const g of sum(reached(byAddress), (d) => d.clientIP)) {
    if (g.count > perHour.address * windowHours) flag('address', g.d.clientIP, g);
  }
  for (const g of sum(reached(byAgent), (d) => `${d.clientAsn}|${d.userAgent}`)) {
    if (g.count > perHour.agent * windowHours) flag('agent', `AS${g.d.clientAsn}|${(g.d.userAgent || '(empty)').slice(0, 60)}`, g);
  }
  return alerts.sort((a, b) => b.count - a.count);
}

/**
 * What to page and what to remember, given what this run found and the keys the
 * last run remembered. A thin client is no evidence either way, so it changes
 * nothing: it is never new, and one that was already flagged stays remembered.
 * Without that, a real crawl seen coarsely for one hour would drop out and page
 * again as "new" the hour after.
 */
export function alertChange(found, prevKeys = []) {
  const firm = found.filter((a) => !a.thin);
  const carried = found.filter((a) => a.thin && prevKeys.includes(a.key)).map((a) => a.key);
  return {
    fresh: firm.filter((a) => !prevKeys.includes(a.key)),
    keys: [...new Set([...firm.map((a) => a.key), ...carried])].sort(),
  };
}

/** One line of the alert page: the estimate, and how many logged requests it rests on. */
export function alertLine(a, windowHours) {
  const logged = `${a.sampled.toLocaleString('en-US')} logged request${a.sampled === 1 ? '' : 's'}`;
  return `• ${a.count.toLocaleString('en-US')} book pages in ${windowHours}h (${logged}) from ${a.kind === 'address' ? a.key : 'one user agent'} on ${a.network} (${a.country || '?'}), UA "${(a.userAgent || '').slice(0, 100)}"`;
}

// ---- Burst (v3 #916): all clients together, per minute ----
// A minute is part of a burst when it is over the bar: BURST.factor times the
// window's median minute, never under BURST.floor and never over
// BURST.absolute. The median is the "usual minute": a burst of a few minutes
// does not move it. The absolute cap is for a flood that lasts the whole
// window and so IS the median. The floor keeps a quiet night's doubling from
// paging. Measured 2026-11-18 to 11-25 with this file's own filter, per day:
// median minute 977 to 2,033, busiest ordinary minute 4,889 (11-23 16:05); the
// two bursts ran at 29,916 and 48,586 a minute, and no ordinary hour of the
// eight days is called a burst.
// A minute counts only when at least BURST.minSampled requests were logged
// for it, for the same reason as MIN_SAMPLED_REQUESTS: one row can stand for
// 10,000 requests.
export const BURST = { factor: 5, floor: 8000, absolute: 15000, minSampled: 50 };
// What an automatic brake would wait for before switching on (v3 #916, the
// proposal of 2026-11-25; nothing is switched by this file): this many minutes
// in a row over the bar, plus the time Cloudflare takes to report a minute.
const BRAKE_READINGS = 2;
const REPORTING_DELAY_MIN = 1;

const MINUTE_MS = 60_000;
const hhmm = (iso) => String(iso).slice(11, 16);

/**
 * Rows are Cloudflare groups by (datetimeMinute, edgeResponseStatus). Returns
 * the window's usual (median) minute, its busiest minute, and `burst`: null,
 * or the run of over-the-bar minutes around the busiest one, with `brakeOnAt`,
 * the minute a brake needing BRAKE_READINGS readings would have switched on
 * (null when the burst was shorter than that).
 */
export function findBurst(rows, o = BURST, verdictRows = null) {
  // An empty verdict read is "not read", never "nothing was stopped".
  const hasVerdict = Boolean(verdictRows?.length);
  const by = new Map();
  for (const r of rows || []) {
    const minute = r.dimensions.datetimeMinute;
    const m = by.get(minute) || { minute, count: 0, errors: 0, sampled: 0, stopped: hasVerdict ? 0 : null };
    m.count += r.count;
    if (Number(r.dimensions.edgeResponseStatus) >= 500) m.errors += r.count;
    m.sampled += Math.round(r.count / (r.avg?.sampleInterval || 1));
    by.set(minute, m);
  }
  // The count above is every request that ARRIVED at the edge. With the door
  // check live (v3 #916) most of a burst is challenged there and never reaches
  // the site, so the page also says how much the edge stopped. `verdictRows`
  // are the same requests grouped by (datetimeMinute, securityAction); null
  // means that read was not made and `stopped` stays null (unknown, not zero).
  // The two reads are separate estimates, so a minute's stopped is capped at
  // its count.
  for (const r of hasVerdict ? verdictRows : []) {
    const m = by.get(r.dimensions.datetimeMinute);
    if (m && STOPPED.has(r.dimensions.securityAction)) m.stopped = Math.min(m.count, m.stopped + r.count);
  }
  const minutes = [...by.values()].sort((a, b) => (a.minute < b.minute ? -1 : 1));
  if (!minutes.length) return { minutes: 0, usual: 0, bar: o.floor, peak: null, burst: null };
  const counts = minutes.map((m) => m.count).sort((a, b) => a - b);
  const usual = counts[Math.floor(counts.length / 2)];
  const bar = Math.max(o.floor, Math.min(o.factor * usual, o.absolute));
  const peak = minutes.reduce((a, b) => (b.count > a.count ? b : a));
  const isOver = (m) => m.count >= bar && m.sampled >= o.minSampled;
  const top = minutes.filter(isOver).reduce((a, b) => (a && a.count >= b.count ? a : b), null);
  if (!top) return { minutes: minutes.length, usual, bar, peak, burst: null };
  // The run of over-the-bar minutes, with no minute missing, that holds the busiest one.
  const next = (a, b) => new Date(b.minute) - new Date(a.minute) === MINUTE_MS;
  let lo = minutes.indexOf(top);
  let hi = lo;
  while (lo > 0 && isOver(minutes[lo - 1]) && next(minutes[lo - 1], minutes[lo])) lo -= 1;
  while (hi < minutes.length - 1 && isOver(minutes[hi + 1]) && next(minutes[hi], minutes[hi + 1])) hi += 1;
  const run = minutes.slice(lo, hi + 1);
  const brakeOnAt = run.length >= BRAKE_READINGS
    ? new Date(new Date(run[BRAKE_READINGS - 1].minute).getTime() + (1 + REPORTING_DELAY_MIN) * MINUTE_MS).toISOString()
    : null;
  return {
    minutes: minutes.length, usual, bar, peak,
    burst: {
      from: run[0].minute, to: run[run.length - 1].minute, minutes: run.length,
      requests: run.reduce((n, m) => n + m.count, 0), errors: run.reduce((n, m) => n + m.errors, 0),
      stopped: hasVerdict ? run.reduce((n, m) => n + m.stopped, 0) : null,
      peak: top, brakeOnAt,
    },
  };
}

/**
 * Page a burst once. The hourly windows meet end to end, so a burst that runs
 * across the :07 is seen by two runs, and a re-run sees the same one again:
 * a burst that starts no later than two minutes after the last paged burst
 * ended is that burst continuing, not a new one.
 */
export function isNewBurst(burst, lastPagedTo) {
  if (!burst) return false;
  if (!lastPagedTo) return true;
  return new Date(burst.from) - new Date(lastPagedTo) > 2 * MINUTE_MS;
}

/**
 * The page's title for a burst. It is all a phone or a status line shows, so
 * it carries what decides whether to look: how many arrived, how many the edge
 * let through, and the errors.
 */
export function burstTitle(burst) {
  const n = (x) => Math.round(x).toLocaleString('en-US');
  const head = `Burst on book pages: ${n(burst.peak.count)} a minute at ${hhmm(burst.peak.minute)} UTC`;
  if (burst.stopped == null) return head;
  return `${head}, ${n(burst.requests - burst.stopped)} of ${n(burst.requests)} let through, ${n(burst.errors)} errors`;
}

/** The page's first lines for a burst: what was observed, as one event. */
export function burstLines({ usual, bar, burst }) {
  const n = (x) => Math.round(x).toLocaleString('en-US');
  const known = burst.stopped != null;
  const lines = [
    `Book pages: ${n(burst.peak.count)} requests in one minute at ${hhmm(burst.peak.minute)} UTC (a usual minute this hour: about ${n(usual)}); ${n(burst.peak.errors)} of them answered with an error.`,
    `Over ${n(bar)} a minute from ${hhmm(burst.from)} to ${hhmm(burst.to)} (${burst.minutes} min): ${n(burst.requests)} requests, ${n(burst.errors)} errors. This is ONE event, however many networks are listed with it.`,
    known
      ? `Of the ${n(burst.requests)}, the edge challenged or blocked ${n(burst.stopped)}; ${n(burst.requests - burst.stopped)} were let through to the site (some of those are answered from the edge cache).`
      : 'How many of these the edge stopped was not read: every figure here counts requests arriving at the edge, challenged ones included.',
  ];
  const end = new Date(new Date(burst.to).getTime() + MINUTE_MS);
  const left = burst.brakeOnAt ? Math.max(0, Math.round((end - new Date(burst.brakeOnAt)) / MINUTE_MS)) : 0;
  lines.push(burst.brakeOnAt
    ? `Log only: an automatic brake (${BRAKE_READINGS} minutes over the bar, plus Cloudflare's reporting delay) would have switched on at about ${hhmm(burst.brakeOnAt)}, with ${left} of the ${burst.minutes} minutes left. No brake exists.`
    : `Log only: an automatic brake (${BRAKE_READINGS} minutes over the bar) would not have switched on: the burst was shorter. No brake exists.`);
  return lines;
}

// ---- Rule check (v3 #587): are the lists above still the live skip rule? ----
// The lists above are a hand copy of a rule outside this repo, and the copy
// drifted twice (Sogou 2026-10-26; nine crawlers added to the rule 2026-11-12,
// after which the detector paged about Exa ten times in two weeks, v3 #576).

export const SKIP_RULE_ID_PREFIX = '8b83150b';

// The clause shapes the rule is written in. Anything else is reported as
// unreadable, never dropped: a clause we cannot read is a name we cannot check.
const CLAUSES = [
  { re: /^\(http\.user_agent contains "([^"]+)"\)$/, verified: false, anyCase: false },
  { re: /^\(lower\(http\.user_agent\) contains "([^"]+)"\)$/, verified: false, anyCase: true },
  { re: /^\(\(http\.user_agent contains "([^"]+)"\) and cf\.client\.bot\)$/, verified: true, anyCase: false },
  // Google: verified, or from Google's own network.
  { re: /^\(\(http\.user_agent contains "([^"]+)"\) and \(cf\.client\.bot or ip\.src\.asnum eq \d+\)\)$/, verified: true, anyCase: false },
  // PerplexityBot (2026-11-22): the name, and only from the addresses its operator
  // publishes. Cloudflare does not count it as a verified bot, so cf.client.bot never
  // matched it. Still "verified": the detector honours it only on a 'skip' row.
  { re: /^\(\(http\.user_agent contains "([^"]+)"\) and \(ip\.src in \{[0-9a-fA-F.:\/ ]+\}\)\)$/, verified: true, anyCase: false },
];

/** Split a rule expression at its top-level ` or `, leaving parentheses and quoted strings whole. */
function topLevelClauses(expression) {
  const out = [];
  let depth = 0, inQuote = false, start = 0;
  const s = expression;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== '\\') inQuote = !inQuote;
    if (inQuote) continue;
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && /\s/.test(c)) {
      const m = /^\s+or\s+/.exec(s.slice(i));
      if (m) { out.push(s.slice(start, i)); i += m[0].length - 1; start = i + 1; }
    }
  }
  out.push(s.slice(start));
  return out.map((c) => c.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * The names a skip-rule expression passes, in two sets: `byName` (on the user
 * agent alone; `anyCase` is the subset matched through lower()) and `verified`
 * (only with cf.client.bot). `unread` holds every clause in no known shape.
 */
export function parseSkipRule(expression) {
  const byName = [], anyCase = [], verified = [], unread = [];
  for (const clause of topLevelClauses(expression || '')) {
    const shape = CLAUSES.find((c) => c.re.test(clause));
    if (!shape) { unread.push(clause); continue; }
    const name = shape.re.exec(clause)[1];
    (shape.verified ? verified : byName).push(name);
    if (shape.anyCase) anyCase.push(name);
  }
  return { byName, anyCase, verified, unread };
}

const DETECTOR_LISTS = { names: INVITED_NAMES, anyCase: INVITED_NAMES_ANY_CASE, verified: INVITED_IF_VERIFIED_NAMES, detectorOnly: DETECTOR_ONLY };

/**
 * Differences between a parsed rule and the detector's lists, one plain
 * sentence each; empty means in sync. Names are compared case-insensitively,
 * and a name that CONTAINS the other counts as the same crawler: the rule says
 * "Google" where the detector spells Googlebot and Google-InspectionTool, and
 * either side may say "Yandex" or "YandexBot". The cost, accepted: a spelling
 * gap inside one crawler's names is not reported (the rule's "Google" also
 * passes Google spellings the detector does not list; those can still page,
 * and a page names the user agent). A name in neither form is always reported.
 */
export function compareWithRule(rule, detector = DETECTOR_LISTS) {
  const diffs = rule.unread.map((c) => `Could not read clause in skip rule ${SKIP_RULE_ID_PREFIX}: ${c.slice(0, 200)}`);
  if (!rule.byName.length && !rule.verified.length) {
    diffs.push(`Skip rule ${SKIP_RULE_ID_PREFIX} parsed to zero crawler names: the check cannot say the detector is in sync.`);
    return diffs;
  }
  const same = (a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x.includes(y) || y.includes(x); };
  const has = (list, name) => list.some((n) => same(n, name));
  const detByName = [...detector.names, ...detector.anyCase];
  const onlyOurs = Object.keys(detector.detectorOnly || {});

  for (const r of rule.byName) {
    if (has(detByName, r) || has(onlyOurs, r)) continue;
    if (has(detector.verified, r)) diffs.push(`"${r}": the rule passes it on the user agent alone; the detector honours it only when the edge verified it. Move it to INVITED_NAMES.`);
    else diffs.push(`"${r}": in the rule (passed on the user agent alone), missing from the detector, so it can be paged as a crawler. Add it to INVITED_NAMES.`);
  }
  for (const r of rule.verified) {
    if (has(detector.verified, r)) continue;
    if (has(detByName, r)) diffs.push(`"${r}": the rule now passes it only when the edge verified it; the detector honours it on the name alone, so a forged one is not counted. Move it to INVITED_IF_VERIFIED_NAMES.`);
    else if (!has(onlyOurs, r)) diffs.push(`"${r}": in the rule (passed only when verified), missing from the detector, so it can be paged as a crawler. Add it to INVITED_IF_VERIFIED_NAMES.`);
  }
  const ruleAll = [...rule.byName, ...rule.verified];
  for (const d of [...detByName, ...detector.verified]) {
    // A name in the rule's other list was reported above as moved.
    if (!has(ruleAll, d)) diffs.push(`"${d}": the detector still honours it, but it is gone from the rule. Remove it, or move it to DETECTOR_ONLY with a reason.`);
  }
  // Case: a name the rule matches in any case that the detector matches only as
  // spelled lets a lower-cased copy be paged, and the reverse leaves it uncounted.
  for (const r of rule.byName) {
    const ruleAny = has(rule.anyCase, r);
    if (ruleAny && has(detector.names, r) && !has(detector.anyCase, r)) diffs.push(`"${r}": the rule matches it in any case; the detector only as spelled. Move it to INVITED_NAMES_ANY_CASE.`);
    if (!ruleAny && has(detector.anyCase, r) && !has(detector.names, r)) diffs.push(`"${r}": the rule matches it only as spelled; the detector in any case. Move it to INVITED_NAMES.`);
  }
  return diffs;
}

/**
 * Failures of the rule check, given the Cloudflare API's answer for the
 * custom-rules entrypoint: every way of not reading the rule is a failure
 * with its own sentence, never "in sync".
 */
export function ruleCheckFromResponse(httpStatus, body, detector = DETECTOR_LISTS) {
  if (httpStatus !== 200) return [`Could not read the Cloudflare custom rules: HTTP ${httpStatus}. Check CLOUDFLARE_API_TOKEN_READ (it needs zone WAF read).`];
  if (!body || body.success === false) return [`Cloudflare refused the custom-rules read: ${JSON.stringify(body?.errors ?? body).slice(0, 300)}`];
  const rule = (body.result?.rules || []).find((r) => String(r.id || '').startsWith(SKIP_RULE_ID_PREFIX));
  if (!rule) return [`Skip rule ${SKIP_RULE_ID_PREFIX} is not in the custom rules any more: invited crawlers may now be challenged, and the detector's lists mirror a rule that is gone.`];
  if (rule.enabled === false) return [`Skip rule ${SKIP_RULE_ID_PREFIX} is disabled: invited crawlers are not being let through at the edge.`];
  return compareWithRule(parseSkipRule(rule.expression), detector);
}

async function ruleCheck() {
  if (!TOKEN) return ['CLOUDFLARE_API_TOKEN_READ is not set: the skip rule could not be read.'];
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}/rulesets/phases/http_request_firewall_custom/entrypoint`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const body = await r.json().catch(() => null);
    return ruleCheckFromResponse(r.status, body);
  } catch (err) {
    return [`Could not reach the Cloudflare API to read skip rule ${SKIP_RULE_ID_PREFIX}: ${err.message}`];
  }
}

async function ruleCheckAlone() {
  const diffs = await ruleCheck();
  if (!diffs.length) { console.log(`[edge-crawl] rule check: the detector's lists match skip rule ${SKIP_RULE_ID_PREFIX}`); return 0; }
  console.log(`[edge-crawl] rule check: ${diffs.length} difference(s) with skip rule ${SKIP_RULE_ID_PREFIX}`);
  for (const d of diffs) console.log(`  ${d}`);
  await pushNtfy('Crawl detector lists differ from the Cloudflare skip rule', `${diffs.join('\n')}\n\nLists: scripts/workers/edge-crawl-alert.mjs`.slice(0, 3500), 'default');
  return diffs.length;
}

const CANARY_URL ='https://sourcelibrary.org/book/__ratelimit-canary__';

async function canary() {
  const failures = [];
  let challengedAt = null;
  for (let i = 1; i <= 70; i++) {
    const r = await fetch(CANARY_URL, { headers: { 'user-agent': 'sourcelibrary-ratelimit-canary/1.0' }, redirect: 'manual' });
    if (r.headers.get('cf-mitigated') === 'challenge') { challengedAt = i; break; }
  }
  if (!challengedAt) failures.push('Rate limit did NOT challenge 70 book-page loads in a minute. The crawl brake (Cloudflare http_ratelimit rule, 60/min/address) is off, edited or gone: check Security > WAF > Rate limiting rules.');
  console.log(`[edge-crawl] canary: rate limit ${challengedAt ? `challenged at request ${challengedAt}` : 'DID NOT challenge'}`);

  const now = new Date(), hourAgo = new Date(now.getTime() - 36e5);
  try {
    const z = await gql(`{ viewer { zones(filter:{zoneTag:"${ZONE}"}) {
      t: httpRequestsAdaptiveGroups(limit:1, filter:{datetime_geq:"${hourAgo.toISOString()}", datetime_lt:"${now.toISOString()}", clientRequestPath_like:"/book/%", requestSource:"eyeball"}) { count } } } }`);
    const seen = z.t[0]?.count ?? 0;
    console.log(`[edge-crawl] canary: detector sees ${seen} /book requests in the last hour`);
    if (seen === 0) failures.push('The detector sees ZERO /book requests in the last hour. It is blind: check CLOUDFLARE_API_TOKEN_READ and the GraphQL filter in edge-crawl-alert.mjs.');
  } catch (err) {
    failures.push(`The detector cannot query Cloudflare: ${err.message}`);
  }

  const ruleDiffs = await ruleCheck();
  console.log(`[edge-crawl] canary: rule check ${ruleDiffs.length ? `found ${ruleDiffs.length} difference(s)` : `in sync with skip rule ${SKIP_RULE_ID_PREFIX}`}`);
  if (ruleDiffs.length) failures.push(`The detector's invited lists do not match Cloudflare skip rule ${SKIP_RULE_ID_PREFIX}:\n${ruleDiffs.join('\n')}`);

  if (failures.length) await pushNtfy('Crawl protection canary FAILED', failures.join('\n\n'), 'high');
  return failures.length;
}

async function run() {
  if (!TOKEN) { console.error('[edge-crawl] CLOUDFLARE_API_TOKEN_READ is not set'); process.exit(1); }
  // eyeball = real client requests; earlyHintsCache rows are Cloudflare's own
  // bookkeeping and carry a fake "early hints" user agent. `_rsc=` requests
  // are the reader's in-app navigation and prefetch (a real browser running
  // our JavaScript); a crawler fetches whole HTML pages and never sends them,
  // so excluding them keeps a fast human reader under the limits.
  const filter = `{datetime_geq:"${from.toISOString()}", datetime_lt:"${to.toISOString()}", ${BOOK_PATH_FILTER}, requestSource:"eyeball", clientRequestQuery_notlike:"%_rsc=%"}`;
  const z = await gql(`{ viewer { zones(filter:{zoneTag:"${ZONE}"}) {
    byAddress: httpRequestsAdaptiveGroups(limit:60, filter:${filter}, orderBy:[count_DESC]) {
      count avg { sampleInterval } dimensions { clientIP clientAsn clientASNDescription clientCountryName userAgent securityAction } }
    byAgent: httpRequestsAdaptiveGroups(limit:60, filter:${filter}, orderBy:[count_DESC]) {
      count avg { sampleInterval } dimensions { clientAsn clientASNDescription clientCountryName userAgent securityAction } }
    perMinute: httpRequestsAdaptiveGroups(limit:5000, filter:${filter}, orderBy:[datetimeMinute_ASC]) {
      count avg { sampleInterval } dimensions { datetimeMinute edgeResponseStatus } }
    perMinuteVerdict: httpRequestsAdaptiveGroups(limit:5000, filter:${filter}, orderBy:[datetimeMinute_ASC]) {
      count dimensions { datetimeMinute securityAction } }
  } } }`);

  const found = findCrawlers(z, undefined, hours);
  const alerts = found.filter((a) => !a.thin);
  const tooThin = found.filter((a) => a.thin);
  // limit:5000 rows of (minute, status) covers about ten hours; a longer backtest would be cut short, so say so.
  if (z.perMinute.length >= 5000) console.log('[edge-crawl] per-minute rows hit the query limit: the burst measure covers only the start of this window');
  // A verdict read cut off at the query limit would undercount what was stopped in the later minutes: call it unread.
  const verdictCut = (z.perMinuteVerdict?.length || 0) >= 5000;
  if (verdictCut) console.log('[edge-crawl] per-minute verdict rows hit the query limit: the stopped figure is left out');
  const perMinute = findBurst(z.perMinute, BURST, verdictCut ? null : z.perMinuteVerdict);
  const summary = { window: { from: from.toISOString(), to: to.toISOString() }, alerts, too_thin: tooThin, per_minute: perMinute };

  if (JSON_OUT) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`[edge-crawl] ${from.toISOString()} -> ${to.toISOString()}: ${alerts.length ? `${alerts.length} crawler(s)` : 'no crawlers over the limits'}`);
    for (const a of alerts) console.log(`  ${a.kind.padEnd(7)} ${String(a.count).padStart(6)}  ${a.network} ${a.country || ''}  ${(a.userAgent || '').slice(0, 80)}`);
    // Named so a quiet log is not mistaken for nothing seen. These are not paged.
    for (const a of tooThin) console.log(`  too thin: ${a.count} estimated from ${a.sampled} logged request(s), not paged  ${a.kind} ${a.network} ${a.country || ''}`);
    // Every run, burst or not: a week of these lines is what a brake's bar would be set from (v3 #916).
    if (perMinute.peak) console.log(`[edge-crawl] book pages per minute, all clients: usual ${perMinute.usual}, busiest ${perMinute.peak.count} at ${hhmm(perMinute.peak.minute)}, bar ${perMinute.bar}${perMinute.burst ? ': BURST' : ''}`);
    if (perMinute.burst) for (const line of burstLines(perMinute)) console.log(`  ${line}`);
  }

  if (BACKTEST) return alerts.length + (perMinute.burst ? 1 : 0);

  // Push only when the set of flagged clients changes (same reason as
  // traffic-anomaly-alert: a repeating alarm gets ignored).
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const state = client.db('bookstore').collection('system_config');
  const prev = await state.findOne({ _id: 'edge_crawl_state' });
  const { fresh, keys } = alertChange(found, prev?.keys || []);
  const burst = isNewBurst(perMinute.burst, prev?.burst_to) ? perMinute.burst : null;
  if (perMinute.burst && !burst) console.log('[edge-crawl] same burst as last run, continuing: no push');
  if (burst || fresh.length) {
    const lines = fresh.map((a) => alertLine(a, hours));
    const crawlers = lines.length
      ? `${lines.join('\n')}\n\nNot blocked at the edge. Check it in Cloudflare (Security > Analytics), then decide: leave it, challenge it, or block it with a custom rule.`
      : '';
    const body = burst
      ? `${burstLines(perMinute).join('\n')}\n\nIf it is still going, readers are being slowed or refused now: see what the burst has in common in Cloudflare (Security > Analytics) and the playbook in v3 #916.${crawlers ? `\n\nClients over the hourly limits in the same hour:\n${crawlers}` : ''}`
      : crawlers;
    await pushNtfy(
      burst ? burstTitle(burst) : `Crawler reading the library: ${fresh.length} new`,
      `${body}\n\nDetector: scripts/workers/edge-crawl-alert.mjs`.slice(0, 3500),
      'high',
    );
  } else if (alerts.length) {
    console.log('[edge-crawl] same crawlers as last run: no push');
  }
  await state.updateOne({ _id: 'edge_crawl_state' }, { $set: { keys, alerts, too_thin: tooThin, per_minute: perMinute, burst_to: perMinute.burst?.to ?? prev?.burst_to ?? null, window: summary.window, checked_at: new Date() } }, { upsert: true });
  await client.close();
  return alerts.length + (perMinute.burst ? 1 : 0);
}

if (process.argv[1] && process.argv[1].endsWith('edge-crawl-alert.mjs')) {
  (args.includes('--rule-check') ? ruleCheckAlone() : args.includes('--canary') ? canary() : run()).then((n) => process.exit(n ? 2 : 0)).catch((err) => { console.error(`[edge-crawl] FAILED: ${err.message}`); process.exit(1); });
}
