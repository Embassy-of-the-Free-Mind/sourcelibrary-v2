#!/usr/bin/env node
/**
 * Traffic anomaly detector.
 *
 * Written after a scraper fleet on Tencent Cloud (AS132203) read the library
 * for NINE WEEKS undetected — 2,043,739 page views in the final 30 days, 84
 * rotating /24s, 17,357 books. Nothing alerted. It surfaced only because
 * someone went looking at a reading-depth metric that looked wrong.
 *
 * Each check below is one of the three ways that hunt could have ended sooner,
 * and each corresponds to a real failure observed on 2026-07-28/29:
 *
 *   1. CONCENTRATION — one network doing a volume no person could.
 *      Nothing watched per-network volume, so 50K/day looked like "traffic".
 *
 *   2. UNGUARDED HOST — content served on a hostname outside the CDN.
 *      ficinosociety.org (an alias on the same project, no Cloudflare in front)
 *      served the whole library. 100% of the fleet came in that way while the
 *      edge rules sat on sourcelibrary.org doing nothing.
 *
 *   3. EDGE/APP DISAGREEMENT — traffic we believe is blocked at the edge still
 *      reaching the app. A Cloudflare block sat BELOW a managed_challenge rule
 *      for the same ASN; managed_challenge is terminating, so the block never
 *      evaluated once. It read as "enabled" in the dashboard the entire time.
 *
 * Design notes, learned the hard way:
 *
 *   - **Only classified events count.** Events without `traffic_class` predate
 *     write-time classification (#3405) and cannot be attributed; counting them
 *     would produce confident nonsense.
 *   - **Say what to DO.** The `sync_worker_missing` alarm fired daily for seven
 *     weeks and was ignored because it read as a cron nit. Every message here
 *     names the suspected cause and the next command.
 *   - **Report, don't act.** This never blocks anything. Blocking is a decision
 *     with a blast radius; the detector's job is to make the decision possible
 *     in hours instead of months.
 *
 * Usage:
 *   set -a; source .env.production.local; set +a; node scripts/workers/traffic-anomaly-alert.mjs
 *   node scripts/workers/traffic-anomaly-alert.mjs --hours 24 --json
 */

import { MongoClient, ObjectId } from 'mongodb';
import blockedAsnPrefixes from '../../src/lib/blocked-asn-prefixes.json' with { type: 'json' };
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';
import { resolveTxt } from 'node:dns/promises';

// Same topic as uptime-monitor.mjs and daily-health-snapshot.mjs — the channel
// Derek actually reads daily. Deliberately NOT email: `sync_worker_missing`
// emailed itself every morning for seven weeks and was ignored, which is the
// failure this detector exists to avoid repeating.
const NTFY_TOPIC = ntfyUrl();
const NO_PUSH = process.argv.includes('--no-push');

async function pushNtfy(title, message, priority) {
  if (NO_PUSH) { console.log('[traffic-anomaly] --no-push: skipping ntfy'); return false; }
  try {
    const res = await ntfyPost(NTFY_TOPIC, {
      method: 'POST',
      headers: { Title: title, Priority: priority, Tags: 'rotating_light' },
      body: message,
    });
    // ntfyPost hands back the raw Response and never throws on a 4xx/5xx: a
    // rate-limited or refused push is not a sent one (#2041 review).
    if (!res?.ok) { console.error(`[traffic-anomaly] ntfy push refused: HTTP ${res?.status ?? '?'}`); return false; }
    console.log('[traffic-anomaly] ntfy push sent');
    return true;
  } catch (err) {
    console.error(`[traffic-anomaly] ntfy push failed: ${err.message}`);
    return false;
  }
}

// Checked inside run(), not at module scope: the pure predicates below are
// imported by tests, and a module-level process.exit kills the test runner.
const MONGODB_URI = process.env.MONGODB_URI;

const args = process.argv.slice(2);
const HOURS = args.includes('--hours') ? Number(args[args.indexOf('--hours') + 1]) : 24;
const BACKFILL_DAYS = args.includes('--backfill') ? Number(args[args.indexOf('--backfill') + 1]) : 0;
const JSON_OUT = args.includes('--json');

// A /24 above this in the window is not a person. Sized off measured reality:
// the fleet ran ~50,000/day per ASN across ~84 /24s (hundreds to low thousands
// each), while the busiest genuine reader network sits in the low hundreds.
// 2,000/day leaves a wide margin over a shared university NAT.
export const CONCENTRATION_THRESHOLD = 2000;

// The same threshold one level up. On 2026-08-06 this detector fired on exactly
// ONE network — 180.153.197.0, the only member of a four-ASN fleet careless
// enough to use a single address. The rest read 137,000 pages in four days from
// 612 rotating /24s, every one of them under the 2,000 bar, and the /24 check
// could not see any of it. That is the "per-IP rate limits cannot see a fleet"
// lesson this file was written to encode, reappearing one level up inside the
// detector itself: a threshold on a unit the attacker can subdivide is a
// threshold the attacker chooses. Grouping by /16 does not fix that in general
// (nothing on a single axis does), but it raises the cost of hiding by ~256x.
// Sized against what is left AFTER the 2026-08-06 block: with the fleet gone,
// the largest remaining /16 in a 24h window read 938 pages, and it did so at 27
// pages per book — a person, which the shape filter below excludes anyway. So
// 1,500 sits in real space between the loudest genuine network and the quietest
// fleet /16 (2,287), rather than being a round number someone liked.
export const PREFIX16_THRESHOLD = 1500;

// A proxy pool's signature, sized off the 2026-08-06 measurement: a /16 in
// which many distinct /24s each contribute almost nothing. Real traffic from a
// consumer /16 does not look like this — a person reads several pages, so their
// /24 carries more than a couple of reads. The measured pool ran 5,366 /24s at
// 1.45 reads each; the busiest genuine /16 in the same window (31.223.x.x) ran
// 8 /24s at 51 reads each and 22.8 pages per book.
export const SPRAY_MIN_NETS = 25;
export const SPRAY_MAX_READS_PER_NET = 3;

// The pool is only worth waking someone for once it is a real share of traffic.
// Both floors must clear: a percentage alone fires on quiet nights, a count
// alone fires on busy ones.
export const SPRAY_MIN_READS = 2000;
export const SPRAY_MIN_SHARE = 0.05;

// A surge a phone never saw (#8353). On 2026-11-05/06 reads classed human rose about 6x on desktop browsers and not
// at all on phones, across 20,111 books, on the day a YouTube episode went out. It read as an audience and was a
// proxy pool. An audience arrives on phones too: the YouTube visitors of those days were 68% phones.
export const DESKTOP_SURGE_RATIO = 3;
export const DESKTOP_SURGE_MIN_READS = 10000;
export const PHONE_FLAT_RATIO = 1.5;

// ── The fingerprint axis (added 2026-09-20, #4947) ────────────────────────
// Every check above thresholds a NETWORK, and the 2026-09-20 pool showed what
// that costs. It read 149,296 pages over three weeks from 63,599 addresses in
// 11,437 distinct /16 blocks, and the operators resolved to T-Mobile, Comcast,
// Verizon, Cox, Charter, AT&T, Starlink and a long tail of Latin American
// consumer ISPs — the single loudest was 2.5% of the traffic. There is no
// network to threshold and there never will be: that is what a rented
// residential pool is FOR. Both network checks stayed silent (spray reached
// 4.2% against its 5% floor; 75% of the reads sat in /16s too thin for the
// shape test to examine at all) while the pool ran at 87% of site traffic.
//
// So this check thresholds the thing the operator cannot subdivide: the
// DISGUISE. To pass as a browser they must send a coherent UA string, and one
// string across tens of thousands of addresses is not a population. Rotating
// the string is the evasion, and it is not free — it is the one axis where
// hiding costs them the realism they are paying the pool for.
//
// Sizing, measured on this corpus rather than chosen (the Lightpanda rows
// before 2026-09-01 are excluded — they were bot traffic stored as human, and
// including them would have set the bar at 27,000 and hidden everything):
//   widest GENUINE single-UA fan-out, per 24h, Sep 1-20 ....... 220-1,292 addrs
//   the pool, same windows ............ 861 (Sep 2) -> 45,054 (Sep 18) addrs
// 2,500 sits above the widest real day with room to spare, and would have
// fired on 2026-09-09 at 3,198 — ten days before the spike anyone noticed.
// Between ~1,300 and 2,500 the two populations genuinely overlap; a lower bar
// buys a few days at the cost of flagging real browsers, which is the trade
// that turns a detector into noise.
//
// NOTE the reads-per-address trap. The obvious discriminator — "a pool reads
// once per address, a person reads several" — is BACKWARDS here: site bounce
// rate is 92.8%, so genuine UA strings run 1.01-1.26 reads/address while the
// pool ran 1.77. Do not reintroduce it. Same shape as the pages-per-book trap
// below, which this pool also defeats by reading 10.95 pages/book against a
// human baseline of 3.83.
export const UA_FANOUT_ADDRESSES = 2500;
// A wide string is only interesting if it is also carrying real volume — a
// long tail of one-hit strings is what a normal day looks like.
export const UA_FANOUT_MIN_READS = 2000;
export const UA_FANOUT_MIN_SHARE = 0.15;

// Pages-per-book is what separates a fleet from a devoted reader, and it is a
// far better discriminator than volume. The 2026-08-06 fleet read ~1.4-1.8
// pages from each of thousands of books — enumeration. In the same window
// 31.223.11.0 (TurkNet, consumer) read 2,170 pages across just 68 books, ~32
// each: a person, and one who would have been blocked by a volume-only rule.
// Above this ratio we report the network but do NOT call it a fleet.
export const ENUMERATION_PAGES_PER_BOOK = 5;

// Breadth: distinct books opened by ONE (user-agent, /24) in the window (#5995).
// Every volume bar above is one a fleet can sit under by adding addresses; the
// AS401560 fleet (#5993) did ~100 reads/day per /24 for three weeks. Breadth is
// the axis a walker cannot shrink without walking slower. Measured over 14 days
// to 2026-10-06 (48,151 day×UA×/24 units): readers p99 = 6 books/day, p99.9 =
// 26; the fleet ran 100–150 books/day at 1.05–1.25 pages/book. Deep readers
// that also go wide (40–68 books) read 4–23 pages per book, which is why the
// pages-per-book ceiling here is far tighter than ENUMERATION_PAGES_PER_BOOK.
// LOG-ONLY: every match is recorded to WALKER_COLLECTION for a week of
// calibration before anything enforces on it.
export const WALKER_MIN_BOOKS = 50;
export const WALKER_MAX_PAGES_PER_BOOK = 1.5;
export const WALKER_COLLECTION = 'walker_observations';
// Mirrors TRIPWIRE_COLLECTION in src/lib/tripwire.ts (a .mjs worker cannot
// import the TS module). Pinned equal by tests/unit/traffic-anomaly-alert.test.ts.
export const TRIPWIRE_COLLECTION = 'tripwire_hits';

// ── Per-ACCOUNT reading (2026-11-11, Derek: "can we detect users scraping?") ──
// Every check above works per network or per fingerprint. A scraper with one free
// account's session cookie reads from one address at a person's pace per minute and
// was invisible to all of them. Since #8584 the reader's page routes write an
// api_usage row per call (route 'pages_api'), as /text, /quote and /read already did,
// so reading can be summed per account. Thresholds are against the daily reader cap
// (API_LIMITS.session.readerPagesPerDay = 2,000, src/lib/api-limits.ts).
export const ACCOUNT_HEAVY_PAGES = 1500;        // reader pages in the window: 75% of the cap
export const SHARED_ADDRESS_MIN_ACCOUNTS = 3;   // accounts reading from one address
export const SHARED_ADDRESS_MIN_PAGES = 200;    // pages each, to count as reading there

/**
 * Pure: per-account findings from api_usage rows already grouped by the caller.
 *   accounts: [{ user_id, reader_pages, text_pages, capped_calls, addresses, agents }]
 *   addresses: [{ ip_hash, accounts: [{ user_id, pages }] }]
 * Returns { capped, heavy, shared } (each a list, worst first).
 */
export function accountFindings(accounts = [], addresses = [], {
  heavyPages = ACCOUNT_HEAVY_PAGES, minAccounts = SHARED_ADDRESS_MIN_ACCOUNTS, minPages = SHARED_ADDRESS_MIN_PAGES,
} = {}) {
  const capped = accounts.filter((a) => (a.capped_calls || 0) > 0).sort((a, b) => b.reader_pages - a.reader_pages);
  const heavy = accounts.filter((a) => !(a.capped_calls > 0) && (a.reader_pages || 0) >= heavyPages).sort((a, b) => b.reader_pages - a.reader_pages);
  const shared = addresses
    .map((x) => ({ ip_hash: x.ip_hash, accounts: (x.accounts || []).filter((u) => u.user_id && (u.pages || 0) >= minPages) }))
    .filter((x) => x.accounts.length >= minAccounts)
    .sort((a, b) => b.accounts.length - a.accounts.length);
  return { capped, heavy, shared };
}

// ── Per-ACCOUNT downloads (#2041, Derek 2026-12-09: "you didn't see people having accounts scraping?") ──
// The checks above read api_usage, and the download routes write none: a whole-book
// download leaves one row in `download_events` and nothing else. One free account
// took 1,875 books as facsimile PDFs between 22 November and 1 December (1,101 in a
// day, through a format the 20-book cap skipped), then exactly 20 a day once the cap
// held, and no check read the collection. Three shapes, per account:
//   over    more distinct books in 24h than the cap allows: a door is not capped
//   streak  at the cap on several of the last 7 days: taking what the cap gives, daily
//   heavy   many distinct books in 7 days, under both bars
// Platform staff and members are exempt from the cap by design (download route).
// They are never pushed, and are listed in the stored summary under
// `exempt_account_downloads` so a member or staff account taking books is still visible.
export const DOWNLOAD_DAILY_CAP = 20;          // DAILY_FREE_BOOK_CAP in src/lib/download-cap.ts; a test pins them equal
export const DOWNLOAD_CAP_STREAK_DAYS = 3;     // UTC days at the cap, of the last 7
export const DOWNLOAD_HEAVY_BOOKS_7D = 60;     // the heaviest account that never touched the cap took 36 in 30 days
export const ACCOUNT_REALERT_DAYS = 7;         // an account still found at the same grade is pushed again after this long
export const ACCOUNT_REALERT_DAYS_OVER = 1;    // ...and daily while it is past the cap: 1,101 books left in one day
// Grades for the per-account push, worst highest. A higher grade than the one
// last pushed is pushed at once.
export const ACCOUNT_GRADE = { heavy: 1, capped: 2, over: 3 };
// A failed renewal keeps a paid member for this long: PAID_GRACE_MS in src/lib/membership-status.ts (a test pins them equal).
export const MEMBER_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** Pure: is this stored `users.membership` a paid member or a live student seat? Mirrors membershipState(). */
export function hasMemberBenefitsAt(m, now = Date.now()) {
  const ms = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isNaN(t) ? null : t; };
  if (m?.active) {
    const expires = ms(m.expiresAt);
    if (expires === null || expires + MEMBER_GRACE_MS > now) return true;
  }
  const seat = ms(m?.student?.expiresAt);
  return seat !== null && seat > now;
}

/**
 * Pure: per-account download findings.
 *   accounts: [{ user_id, books_24h, books_7d, cap_days, exempt }]  (exempt: 'staff' | 'member' | null)
 * Returns { over, streak, heavy, exempt }: each account in the first list it fits, worst first.
 */
export function downloadFindings(accounts = [], {
  cap = DOWNLOAD_DAILY_CAP, streakDays = DOWNLOAD_CAP_STREAK_DAYS, heavyBooks = DOWNLOAD_HEAVY_BOOKS_7D,
} = {}) {
  const worstFirst = (a, b) => (b.books_7d || 0) - (a.books_7d || 0);
  const fits = (a) => (a.books_24h || 0) > cap ? 'over' : (a.cap_days || 0) >= streakDays ? 'streak' : (a.books_7d || 0) >= heavyBooks ? 'heavy' : null;
  const out = { over: [], streak: [], heavy: [], exempt: [] };
  for (const a of accounts) {
    const kind = fits(a);
    if (kind) out[a.exempt ? 'exempt' : kind].push(a);
  }
  for (const list of Object.values(out)) list.sort(worstFirst);
  return out;
}

/**
 * Per account, from `download_events` over the 7 days before `now`: distinct books
 * in 7 days and in the last 24h, and the number of UTC days at the daily cap.
 * Always 7 days, whatever --hours says: the streak is the point. Anonymous embed
 * keys (`anon-ip:…`) have their own smaller cap and are not accounts.
 */
export async function downloadAccountRows(db, now = Date.now()) {
  const rows = await db.collection('download_events').aggregate([
    { $match: { ts: { $gte: new Date(now - 7 * 86_400_000), $lte: new Date(now) }, user_id: { $type: 'string', $not: /^anon-ip:/ } } },
    { $group: { _id: { u: '$user_id', b: '$book_id' }, last: { $max: '$ts' }, days: { $addToSet: { $dateToString: { date: '$ts', format: '%Y-%m-%d' } } } } },
    { $group: { _id: '$_id.u', books: { $push: { last: '$last', days: '$days' } } } },
  ], { allowDiskUse: true, maxTimeMS: 120000 }).toArray();
  return rows.map((r) => {
    const perDay = {};
    for (const b of r.books) for (const d of b.days) perDay[d] = (perDay[d] || 0) + 1;
    return {
      user_id: r._id,
      books_7d: r.books.length,
      books_24h: r.books.filter((b) => now - new Date(b.last).getTime() <= 86_400_000).length,
      cap_days: Object.values(perDay).filter((n) => n >= DOWNLOAD_DAILY_CAP).length,
    };
  });
}

/**
 * Who among these accounts the download route exempts from the cap, and what else a
 * reader of the alarm should know about them. Never throws: `known: false` means the
 * lookup failed and nothing can be said about exemption this run.
 *   exemptById  user_id -> 'staff' | 'member'
 *   noteById    user_id -> "a partner room's editor", "3 purchased book(s)"
 */
export async function accountExemptions(db, ids = [], now = Date.now()) {
  const exemptById = new Map();
  const noteById = new Map();
  if (!ids.length) return { exemptById, noteById, known: true };
  try {
    // The strict 24-hex test, as src/lib/user-id.ts: ObjectId.isValid also accepts 12-character strings on some drivers.
    const oids = ids.filter((id) => /^[0-9a-f]{24}$/i.test(id)).map((id) => new ObjectId(id));
    const [roles, members, bought] = await Promise.all([
      db.collection('memberships').find({ userId: { $in: ids }, status: 'active', role: { $in: ['superadmin', 'admin', 'editor'] } }, { projection: { _id: 0, userId: 1, role: 1, tenantId: 1 } }).toArray(),
      db.collection('users').find({ _id: { $in: oids } }, { projection: { 'membership.active': 1, 'membership.expiresAt': 1, 'membership.student.expiresAt': 1 } }).toArray(),
      db.collection('purchases').aggregate([{ $match: { userId: { $in: ids }, type: 'book' } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]).toArray(),
    ]);
    for (const m of members) if (hasMemberBenefitsAt(m.membership, now)) exemptById.set(String(m._id), 'member');
    for (const r of roles) {
      if (r.role === 'superadmin' && r.tenantId == null) exemptById.set(String(r.userId), 'staff');
      else if (!noteById.has(String(r.userId))) noteById.set(String(r.userId), `a partner room's ${r.role}`);
    }
    for (const b of bought) noteById.set(String(b._id), [noteById.get(String(b._id)), `${b.n} purchased book(s)`].filter(Boolean).join(', '));
    return { exemptById, noteById, known: true };
  } catch (err) {
    console.error(`[traffic-anomaly] exempt lookup failed: ${err.message}`);
    return { exemptById: new Map(), noteById: new Map(), known: false };
  }
}

/**
 * Pure: which accounts get a push now. The main push below fires only when the SET
 * of critical check names changes, so a second account tripping a check that is
 * already firing was silent. Here each account is pushed the first time it is found,
 * at once when it is found at a worse grade than the one last pushed, and again
 * after `days` at the same grade (one day while past the cap).
 *   found: [{ user_id, line, grade }]   (grade: ACCOUNT_GRADE; the first entry per account wins, so list worst first)
 *   seen:  { [user_id]: { at: ISO time of the last push, grade } }
 */
export function accountsToPush(found = [], seen = {}, now = Date.now(), days = ACCOUNT_REALERT_DAYS) {
  const due = (f) => {
    const last = seen[f.user_id];
    if (!last?.at) return true;
    if ((f.grade || 0) > (last.grade || 0)) return true;
    const wait = f.grade === ACCOUNT_GRADE.over ? ACCOUNT_REALERT_DAYS_OVER : days;
    return now - new Date(last.at).getTime() >= wait * 86_400_000;
  };
  const ids = new Set();
  const first = found.filter((f) => f.user_id && !ids.has(f.user_id) && ids.add(f.user_id));
  return first.filter(due);
}

// ── Breadth through the API, per disguise (#1470 round 4, 2026-12-09) ──────
// The walker check above (1e) reads JS pageviews per (UA, /24). A pool that never
// runs our JavaScript reads through /book/<id>/read and the text routes instead,
// thin enough per address that no per-address or per-/24 check sees it. Summed
// per exact UA string across ALL addresses, it is plain: on 2026-12-07 one Linux
// Chrome string opened 2,070 different books from 1,010 addresses at 1.01 calls
// per book, and two Firefox/159 strings 351 and 159. On 2026-12-01..04 no string
// passed 36 books a day this way. A crowd from one shared link is the opposite
// shape (many people, few books), so this does not fire on a viral day.
export const API_BREADTH_ROUTES = ['book_read', 'books.text', 'books.quote'];
export const API_BREADTH_MIN_BOOKS = 200;          // 5x the busiest ordinary string
export const API_BREADTH_MAX_CALLS_PER_BOOK = 1.5; // one look per book, never back

/**
 * Pure: anonymous API rows grouped per user-agent string,
 *   [{ ua, books, calls, pages, addrs }]  (books = distinct book paths)
 * -> the strings that read wide and shallow, widest first.
 */
export function apiBreadthFindings(rows = [], { minBooks = API_BREADTH_MIN_BOOKS, maxCallsPerBook = API_BREADTH_MAX_CALLS_PER_BOOK } = {}) {
  return rows
    .filter((r) => (r.books || 0) >= minBooks && r.calls / r.books <= maxCallsPerBook)
    .sort((a, b) => b.books - a.books);
}

// Hostnames allowed to serve reader traffic. Anything else answering content
// is either a new alias nobody scoped, or a bypass. Both want a human look.
export const EXPECTED_HOSTS = new Set([
  'sourcelibrary.org',
  'bph.sourcelibrary.org',
  'kloss.sourcelibrary.org', // tenant reading room, same footing as bph
  'bhutan.sourcelibrary.org', // tenant reading room; Cloudflare-proxied since 2026-10-20
  'ficinosociety.org', // scoped to the society surface since #3438 — see below
]);

// Networks we believe are refused. If these still produce events, a control
// that is supposed to be working is not.
//
// Read from the SAME generated file the app blocks from, so the detector cannot
// quietly watch a stale list and report reassuring silence. The five consumer
// /24s are hand-maintained in src/lib/blocked-networks.ts and are the only part
// duplicated here; tests/unit/traffic-anomaly-alert.test.ts pins the union of
// this list against what the app actually enforces.
export const BLOCKED_CONSUMER_CIDRS = [
  '180.153.197.0/24', // China Telecom Shanghai (AS4811)
  '140.206.235.0/24', // China Unicom Shanghai (AS17621)
  '140.206.236.0/24', // China Unicom Shanghai (AS17621)
  '112.65.211.0/24', // China Unicom Shanghai (AS17621)
  '112.65.212.0/24', // China Unicom Shanghai (AS17621)
  '23.230.49.0/24', // EGIHosting (AS18779): hosting, listed narrowly (v3#810)
];

export const SHOULD_BE_BLOCKED = [
  ...blockedAsnPrefixes.groups.map((g) => ({ label: `AS${g.asn} ${g.name}`, cidrs: g.prefixes })),
  { label: 'consumer /24s reading as enumeration', cidrs: BLOCKED_CONSUMER_CIDRS },
];

// When each refusal took effect in PRODUCTION, keyed by the CIDR exactly as listed above or in
// blocked-asn-prefixes.json. A merge does not refuse anything, a release does, and this detector reads the list from
// its checkout hours earlier: on 2026-12-10 it paged for a day about 273 reads 23.230.49.0/24 had made BEFORE it was
// refused (v3#810). Only reads at or after the time count as a leak. When adding a prefix, write the next release
// (07:00, 13:00, 19:00 UTC) plus ten minutes. Too early is loud (a false page); too late hides reads until then, so a
// time further ahead than REFUSED_SINCE_MAX_AHEAD_MS is ignored. No time, or an unusable one, means every read in the
// window counts: a missing entry can only make this check louder.
export const REFUSED_SINCE = {
  '23.230.49.0/24': '2026-12-10T19:10:00Z', // #2129, shipped in the 19:00Z release
};
export const REFUSED_SINCE_MAX_AHEAD_MS = 24 * 3600e3;

/** Pure: epoch ms from which reads by this prefix are a leak; -Infinity when it has no usable time. */
export function refusedFrom(cidr, now = Date.now(), table = REFUSED_SINCE) {
  const t = Object.hasOwn(table, cidr) ? Date.parse(table[cidr]) : NaN;
  return Number.isNaN(t) || t > now + REFUSED_SINCE_MAX_AHEAD_MS ? -Infinity : t;
}

// Cloudflare's published IPv4 egress ranges. Present because the concentration
// check below is only meaningful if the stored address belongs to the CALLER.
// Until the cf-connecting-ip fix, the analytics write paths read
// `x-forwarded-for` — which Vercel sets to whatever connected to Vercel, i.e.
// Cloudflare — so every front-door request was recorded against an edge node.
// The check then flagged 14 "networks each reading >2,000 pages" that were all
// Cloudflare, and told the reader to add them to blocked-networks.ts. Following
// that advice would have taken the site down. An alarm whose remediation is
// self-harm is worse than no alarm, which is the whole point of this file.
// Source: https://www.cloudflare.com/ips-v4
export const CDN_EGRESS_CIDRS = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const o = Number(p);
    if (!Number.isInteger(o) || o < 0 || o > 255) return null;
    n = n * 256 + o;
  }
  return n;
}

/** CIDR strings → [start, end] integer ranges. */
function toRanges(cidrs) {
  return cidrs.map((cidr) => {
    const [base, bits] = cidr.split('/');
    const size = 2 ** (32 - Number(bits));
    const start = ipv4ToInt(base);
    return { cidr, start, end: start + size - 1 };
  });
}

function inRanges(ip, ranges) {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  return ranges.some((r) => n >= r.start && n <= r.end);
}

const CDN_RANGES = toRanges(CDN_EGRESS_CIDRS);
const BLOCKED_RANGES = SHOULD_BE_BLOCKED.map((n) => ({ ...n, ranges: toRanges(n.cidrs) }));

/**
 * Is this address a CDN edge node rather than a caller? Anonymized IPs (last
 * octet zeroed) still fall inside their own /24, so truncation is harmless.
 */
export function isCdnEgress(ip) {
  return inRanges(ip, CDN_RANGES);
}

/** A hostname serving reader traffic that we did not expect. */
export function isUnexpectedHost(host) {
  // Loopback is a local dev server writing to the shared database. It cannot be a public host, so it is not an
  // exposure: two reads from one Mac paged as critical on 2026-11-07 (#8353).
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)(:\d+)?$/.test(host || '')) return false;
  return Boolean(host) && !EXPECTED_HOSTS.has(host);
}

/** Is this client IP in a network we believe is refused? */
export function isSupposedlyBlocked(ip) {
  return Boolean(ip) && BLOCKED_RANGES.some((n) => inRanges(ip, n.ranges));
}

/**
 * Pure: reads that got through a refusal already in effect, per refused network.
 *   reads: [{ ip, host, timestamp }]
 * Returns [{ label, n, hosts: [{ host, n }] }], only networks with a leak. A read inside two listed prefixes counts
 * if either of them was in effect.
 */
export function blockedNetworkLeaks(reads = [], now = Date.now(), table = REFUSED_SINCE) {
  const out = [];
  for (const net of BLOCKED_RANGES) {
    const ranges = net.ranges.map((r) => ({ ...r, from: refusedFrom(r.cidr, now, table) }));
    const byHost = new Map();
    let n = 0;
    for (const read of reads) {
      const at = new Date(read.timestamp).getTime();
      // `!(at < from)`, so a read with an unreadable time is counted, not dropped.
      if (!inRanges(read.ip, ranges.filter((r) => !(at < r.from)))) continue;
      n += 1;
      const host = read.host ?? '?';
      byHost.set(host, (byHost.get(host) || 0) + 1);
    }
    if (n) out.push({ label: net.label, n, hosts: [...byHost].map(([host, count]) => ({ host, n: count })).sort((a, b) => b.n - a.n) });
  }
  return out;
}

/** The /16 an address sits in, as a display string ("116.204.x.x"). */
export function prefix16(ip) {
  const s = String(ip);
  const m = /^(\d{1,3})\.(\d{1,3})\./.exec(s);
  if (m) return `${m[1]}.${m[2]}.x.x`;
  // IPv6. Until 2026-09-20 this returned null, and every v6 address was dropped
  // from nets16 before any /16 or spray check ran — silently, because the
  // checks only ever saw a smaller map. The 2026-09-20 pool exited heavily via
  // LACNIC mobile v6 (2800::/2804:: ranges, Brazil/Ecuador/Colombia): 5,857
  // addresses carrying 11,430 reads in one 24h window, 17.5% of classified
  // traffic, invisible to the instrument that exists to see exactly this.
  // Two hextets is the v6 analogue of a /16 by ROLE, not by mask width — it is
  // the coarse allocation unit, the level at which a pool's spread shows up.
  if (s.includes(':')) {
    const h = s.split(':').filter(Boolean).slice(0, 2);
    if (h.length === 2) return `${h[0]}:${h[1]}::x`;
  }
  return null;
}

/**
 * Does this network's reading LOOK like enumeration rather than reading?
 * A fleet touches thousands of books a page or two deep; a reader goes deep in
 * a few. Volume alone cannot tell them apart and blocking on volume alone
 * eventually blocks a person.
 */
/**
 * Does this /16's traffic look like a proxy pool rather than a network of
 * readers? Many /24s, each contributing almost nothing. Deliberately says
 * nothing about volume: the pool's defining property is that its per-unit
 * volume is ~1 at every unit you might threshold.
 */
/** Which kind of device a user agent claims to be. Phones and tablets count together. */
export function deviceClass(ua = '') {
  if (/iPhone|iPad|Android/.test(ua)) return 'phone';
  if (/Windows NT|Macintosh/.test(ua)) return 'desktop';
  return 'other';
}

export const medianOf = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** Today's desktop reads far above their baseline while phone reads are not. Baselines are daily medians. */
export function looksLikeDesktopSurge({ desktop, phone, desktopBase, phoneBase }) {
  if (desktop < DESKTOP_SURGE_MIN_READS || !desktopBase) return false;
  return desktop >= desktopBase * DESKTOP_SURGE_RATIO && phone < Math.max(phoneBase, 1) * PHONE_FLAT_RATIO;
}

// ── Who owns a network? ─────────────────────────────────────────────────────
// Every network alarm used to end with "run whois yourself", and the spray
// alarm's advice (block or don't) depended entirely on that answer. On
// 2026-11-08 it fired for two days calling a DigitalOcean fleet a "residential
// proxy pool" because nobody ran the whois. So the detector asks Team Cymru's
// DNS service itself and puts the owner in the message.
//
// HOSTING_ASNS: rented-server networks we already treat as non-readers on
// /book (Cloudflare rules 62774895 / 5330bd83 / cb7dfe4b, crawl register),
// plus the operators in blocked-asn-prefixes.json. Not AWS (our Vercel
// functions) and not Hetzner (our job boxes) — those are never "safe to block".
export const HOSTING_ASNS = new Map([
  [14061, 'DigitalOcean'], [16276, 'OVH'], [8075, 'Microsoft Azure'], [9009, 'M247'],
  [20473, 'Vultr'], [51167, 'Contabo'], [60781, 'Leaseweb NL'], [63949, 'Akamai/Linode'],
  [212238, 'Datacamp'], [394380, 'Leaseweb US'], [396982, 'Google Cloud'],
  [45102, 'Alibaba Cloud'], [396986, 'Bytedance'],
  ...blockedAsnPrefixes.groups.map((g) => [g.asn, g.name]),
]);

/** "137.184.x.x" → { asn, name } via origin.asn.cymru.com; null when the lookup fails. */
export async function lookupPrefixOwner(prefix) {
  const [a, b] = String(prefix).split('.');
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
  try {
    const [origin] = await resolveTxt(`1.1.${b}.${a}.origin.asn.cymru.com`);
    const asn = Number(String(origin.join('')).split('|')[0].trim().split(' ')[0]);
    if (!asn) return null;
    let name = HOSTING_ASNS.get(asn) || '';
    if (!name) {
      const [desc] = await resolveTxt(`AS${asn}.asn.cymru.com`).catch(() => [['']]);
      name = String(desc.join('')).split('|').pop().trim().split(' - ')[0].slice(0, 40);
    }
    return { asn, name, hosting: HOSTING_ASNS.has(asn) };
  } catch {
    return null;
  }
}

/** One line naming the owners of the top prefixes and what that means for the lever. */
export async function describeOwners(prefixes) {
  const owners = await Promise.all(prefixes.map(lookupPrefixOwner));
  const known = owners.filter(Boolean);
  if (!known.length) return 'Owner lookup failed (Team Cymru DNS); resolve by hand: whois -h whois.cymru.com " -v A.B.1.1".';
  const byAsn = new Map();
  for (const o of known) byAsn.set(o.asn, o);
  const list = [...byAsn.values()].map((o) => `AS${o.asn} ${o.name}${o.hosting ? ' (hosting)' : ''}`).join(', ');
  const allHosting = known.every((o) => o.hosting) && known.length === prefixes.length;
  const noneHosting = known.every((o) => !o.hosting);
  const verdict = allHosting
    ? 'Every top network is a RENTED-SERVER network: no readers live there, so this is not a residential pool. Block it at the edge on reader paths (extend the hosting-ASN clause of Cloudflare rule cb7dfe4b), then re-run scripts/workers/attack-canary.mjs.'
    : noneHosting
      ? 'None of the top networks is a hosting network: this is consumer/mobile space where real readers live. Do NOT block the networks; the lever is a managed challenge or the breadth cap (#5995), a decision for a human.'
      : 'Mixed hosting and consumer networks: block only the hosting ASNs at the edge; leave the consumer ones to a challenge.';
  return `Owners: ${list}. ${verdict}`;
}

export function looksLikeSpray(reads, nets) {
  if (!nets || nets < SPRAY_MIN_NETS) return false;
  return reads / nets <= SPRAY_MAX_READS_PER_NET;
}

/** Wide and shallow from one (UA, /24): see WALKER_* above. */
export function looksLikeWalker(reads, books) {
  if (!books || books < WALKER_MIN_BOOKS) return false;
  return reads / books <= WALKER_MAX_PAGES_PER_BOOK;
}

export function looksLikeEnumeration(reads, books) {
  if (!books || books < 20) return false; // too few books to judge the shape
  return reads / books < ENUMERATION_PAGES_PER_BOOK;
}

/**
 * One exact user-agent string spread across more addresses than any real
 * browser population reaches, while carrying a meaningful share of traffic.
 * See the UA_FANOUT_* constants for why these numbers and not others.
 *
 * `share` is this string's share of classified reads in the window.
 */
export function looksLikeSharedFingerprint(addrs, reads, share) {
  if (addrs < UA_FANOUT_ADDRESSES) return false;
  if (reads < UA_FANOUT_MIN_READS) return false;
  return share >= UA_FANOUT_MIN_SHARE;
}

/**
 * Walk back N days and record the pool fingerprints active on each one.
 *
 * The hourly run only ever sees a 24h window, so on the day this check shipped
 * the fingerprint collection knew about exactly one string — today's. Every
 * metric with a longer window (MAU is 30 days) stayed contaminated by strings
 * that had already stopped. Backfilling is how a 30-day figure becomes true on
 * the day the detector lands rather than a month later.
 *
 * Each day is scored on its OWN share of that day's traffic, not the window's,
 * so a pool that ran for three days in a quiet week is still caught.
 */
export async function backfillFingerprints(db, days) {
  const ev = db.collection('analytics_events');
  const found = new Map();
  for (let d = days; d >= 1; d--) {
    const from = new Date(Date.now() - d * 864e5);
    const to = new Date(Date.now() - (d - 1) * 864e5);
    // Same event filter as run(), so a day's share is measured against the
    // same denominator the live check uses. A backfill scored on a different
    // population would flag different strings than the hourly run.
    const dayMatch = {
      event: { $in: ['page_read', 'book_read'] },
      timestamp: { $gte: from, $lt: to },
      traffic_class: { $exists: true },
    };
    const dayTotal = await ev.countDocuments(dayMatch);
    if (!dayTotal) continue;
    const rows = await ev.aggregate([
      { $match: { ...dayMatch, traffic_class: 'human' } },
      { $group: { _id: { ua: '$user_agent', ip: '$ip' }, n: { $sum: 1 } } },
      { $group: { _id: '$_id.ua', addrs: { $sum: 1 }, reads: { $sum: '$n' } } },
      { $sort: { addrs: -1 } }, { $limit: 25 },
    ], { allowDiskUse: true }).toArray();

    for (const r of rows) {
      const share = r.reads / dayTotal;
      if (!looksLikeSharedFingerprint(r.addrs, r.reads, share)) continue;
      const ua = r._id || '(empty)';
      const prev = found.get(ua);
      // last_seen must be the LATEST day the string was flagged, because that
      // is what the staleness window in scripts/lib/suspected-pool.mjs reads.
      if (!prev || to > prev.last_seen) {
        found.set(ua, { last_seen: to, addrs: r.addrs, reads: r.reads, share, days: (prev?.days || 0) + 1 });
      } else {
        prev.days += 1;
      }
      console.log(`  ${to.toISOString().slice(0, 10)}  ${String(r.addrs).padStart(6)} addrs  ${String(r.reads).padStart(6)} reads  ${(share * 100).toFixed(1)}%  "${ua.slice(0, 60)}"`);
    }
  }

  if (!found.size) { console.log('[backfill] no historical pool fingerprints found'); return 0; }
  await db.collection('suspected_pool_fingerprints').bulkWrite(
    [...found.entries()].map(([ua, v]) => ({
      updateOne: {
        filter: { _id: ua },
        update: {
          $max: { last_seen: v.last_seen },
          $setOnInsert: { first_seen: v.last_seen },
          $set: { last_addrs: v.addrs, last_reads: v.reads, last_share: Number((v.share * 100).toFixed(1)) },
          $inc: { windows_flagged: v.days },
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  console.log(`[backfill] recorded ${found.size} fingerprint(s) over ${days} days`);
  return found.size;
}

async function run() {
  if (!MONGODB_URI) { console.error('MONGODB_URI not set'); process.exit(1); }
  const client = new MongoClient(MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 10000 });
  await client.connect();
  const db = client.db('bookstore');
  const ev = db.collection('analytics_events');
  const since = new Date(Date.now() - HOURS * 3600e3);
  const alerts = [];

  // One-shot maintenance mode: record historical pool fingerprints so the
  // longer-window metrics (MAU is 30 days) are correct immediately rather than
  // once the contaminated days age out. Exits without alerting.
  if (BACKFILL_DAYS > 0) {
    console.log(`[traffic-anomaly] backfilling pool fingerprints over ${BACKFILL_DAYS} days`);
    await backfillFingerprints(db, BACKFILL_DAYS);
    await client.close();
    return;
  }

  const base = { event: { $in: ['page_read', 'book_read'] }, timestamp: { $gte: since } };
  const classified = { ...base, traffic_class: { $exists: true } };

  const total = await ev.countDocuments(base);
  const classifiedCount = await ev.countDocuments(classified);
  const coverage = total ? classifiedCount / total : 1;

  // Guard: if most events are unclassified the rest of this is not measurable.
  if (total > 0 && coverage < 0.5) {
    alerts.push({
      level: 'warning',
      check: 'classification_coverage_low',
      message: `Only ${(coverage * 100).toFixed(1)}% of read events in the last ${HOURS}h carry traffic_class (${classifiedCount}/${total}). Anomaly checks below are unreliable until this is ~100%. If this appears after a deploy, an analytics write path is skipping classifyRequest() — see src/lib/analytics-ingest.ts (#3405).`,
    });
  }

  // One pass over every /24 that read anything, reused by the /24 check and the
  // /16 check below. Grouping is done once because the fleet is only visible
  // when you can look at the SAME numbers at more than one scale — the
  // 2026-08-06 fleet was invisible per-/24 and obvious per-/16, and a second
  // aggregation would have made that comparison expensive enough to skip.
  const perNet = await ev.aggregate([
    { $match: { ...classified, traffic_class: 'human' } },
    { $group: { _id: '$ip', n: { $sum: 1 }, books: { $addToSet: '$book_id' }, hosts: { $addToSet: '$host' } } },
    { $project: { n: 1, books: { $size: '$books' }, hosts: 1 } },
    { $sort: { n: -1 } },
  ], { allowDiskUse: true }).toArray();

  // ── 1. Concentration, per /24 ─────────────────────────────────────────────
  const heavy = perNet.filter((h) => h.n > CONCENTRATION_THRESHOLD).slice(0, 20);

  // A CDN edge node is not an actor. Split before alerting: a heavy hitter that
  // is really Cloudflare says the WRITE PATH is broken, not that a fleet is
  // reading — and those two findings need opposite responses.
  const heavyReal = heavy.filter((h) => !isCdnEgress(h._id));
  const heavyCdn = heavy.filter((h) => isCdnEgress(h._id));

  // Volume says "look"; pages-per-book says what you are looking at. Reporting
  // a devoted reader as a fleet is how a volume-only rule eventually blocks a
  // person — 31.223.11.0 read 2,170 pages in one such window, all from 68 books.
  const heavyEnum = heavyReal.filter((h) => looksLikeEnumeration(h.n, h.books));
  const heavyDeep = heavyReal.filter((h) => !looksLikeEnumeration(h.n, h.books));

  if (heavyEnum.length) {
    const worst = heavyEnum[0];
    const sum = heavyEnum.reduce((s, h) => s + h.n, 0);
    alerts.push({
      level: 'critical',
      check: 'traffic_concentration',
      message: `${heavyEnum.length} network(s) each read >${CONCENTRATION_THRESHOLD} pages in ${HOURS}h while classified HUMAN — ${sum.toLocaleString()} events total. Worst: ${worst._id} with ${worst.n.toLocaleString()} reads across ${worst.books.toLocaleString()} books (${(worst.n / worst.books).toFixed(1)} pages/book) via ${(worst.hosts || []).join(',') || '?'}. A person does not read at this rate, and reading one or two pages each from thousands of books is enumeration, not reading. Confirm with: whois -h whois.cymru.com " -v ${String(worst._id).replace(/0$/, '1')}" — then consider a network block in src/lib/blocked-networks.ts. Networks: ${heavyEnum.slice(0, 8).map(h => `${h._id}(${h.n})`).join(' ')}`,
    });
  }

  if (heavyDeep.length) {
    alerts.push({
      level: 'warning',
      check: 'heavy_reader_networks',
      message: `${heavyDeep.length} network(s) read >${CONCENTRATION_THRESHOLD} pages in ${HOURS}h but went DEEP rather than wide (>=${ENUMERATION_PAGES_PER_BOOK} pages per book): ${heavyDeep.slice(0, 6).map(h => `${h._id}(${h.n} reads/${h.books} books)`).join(' ')}. Reported, not flagged: this is the shape of a shared NAT, a research group, or one very engaged reader. Do NOT add these to blocked-networks.ts without looking at what they actually read — a volume-only rule blocks this person eventually.`,
    });
  }

  // The instrument, not the readers. Fires when the top talkers are the CDN,
  // which means the caller's address was never written down and concentration
  // cannot be measured at all for front-door traffic.
  if (heavyCdn.length && !heavyReal.length) {
    const sum = heavyCdn.reduce((s, h) => s + h.n, 0);
    alerts.push({
      level: 'critical',
      check: 'client_ip_not_recorded',
      message: `${heavyCdn.length} of the top-reading "networks" in ${HOURS}h are CLOUDFLARE EDGE NODES (${heavyCdn.slice(0, 4).map(h => `${h._id}(${h.n})`).join(' ')}, ${sum.toLocaleString()} events). That is our own CDN, not a caller — do NOT block these. It means an analytics write path recorded x-forwarded-for (which Vercel sets to the Cloudflare edge) instead of cf-connecting-ip, so no front-door traffic can be attributed to a network and the concentration check above is blind. Fix at the source: clientIpFromHeaders() in src/lib/analytics-ingest.ts must read cf-connecting-ip first, and every analytics writer must use it (src/app/api/track/route.ts was the second one). Compare with src/lib/rate-limit.ts, which has always had the order right.`,
    });
  }

  // ── 1b. Concentration, per /16 — the distributed case ─────────────────────
  // The check above asks "is any single /24 too loud?". A fleet answers that by
  // spreading. On 2026-08-06 four cloud ASNs read 137,000 pages from 612 /24s
  // in four days and not one /24 crossed the bar. Rolling the SAME rows up to
  // /16 made it unmissable: 116.204.x.x alone was 28,595 reads from 90 /24s.
  //
  // Distinct books are counted by a SEPARATE aggregation rather than by summing
  // the per-/24 counts. Summing double-counts every book that more than one /24
  // touched, which inflates the book count and therefore DEFLATES pages-per-book
  // — pushing legitimate networks toward the enumeration verdict. The first cut
  // of this check made that mistake (#3658); on the fleet it did not matter
  // (~1.0 either way), on a busy consumer /16 it would have.
  const books16raw = await ev.aggregate([
    { $match: { ...classified, traffic_class: 'human' } },
    { $addFields: { p16: { $regexFind: { input: '$ip', regex: /^\d{1,3}\.\d{1,3}/ } } } },
    { $match: { 'p16.match': { $ne: null } } },
    { $group: { _id: { p: '$p16.match', b: '$book_id' } } },
    { $group: { _id: '$_id.p', books: { $sum: 1 } } },
  ], { allowDiskUse: true }).toArray();
  const books16 = new Map(books16raw.map((r) => [`${r._id}.x.x`, r.books]));

  const nets16 = new Map();
  for (const h of perNet) {
    if (isCdnEgress(h._id)) continue; // our own CDN is not an actor
    const p = prefix16(h._id);
    if (!p) continue;
    const cur = nets16.get(p) || { n: 0, nets: 0 };
    cur.n += h.n;
    cur.nets += 1;
    nets16.set(p, cur);
  }
  for (const [p, v] of nets16) v.books = books16.get(p) ?? 0;

  // A /16 is only interesting if the volume is spread across many /24s — a
  // single loud /24 is check 1's job and would otherwise be reported twice.
  const spread = [...nets16.entries()]
    .map(([p, v]) => ({ p, ...v }))
    .filter((v) => v.n > PREFIX16_THRESHOLD && v.nets >= 4 && looksLikeEnumeration(v.n, v.books))
    .sort((a, b) => b.n - a.n);

  if (spread.length) {
    const sum = spread.reduce((s, v) => s + v.n, 0);
    const worst = spread[0];
    alerts.push({
      level: 'critical',
      check: 'distributed_fleet',
      message: `${spread.length} /16 network(s) read >${PREFIX16_THRESHOLD} pages in ${HOURS}h spread across many /24s, all classified HUMAN — ${sum.toLocaleString()} events total. Worst: ${worst.p} with ${worst.n.toLocaleString()} reads from ${worst.nets} distinct /24s at ${(worst.n / worst.books).toFixed(1)} pages per book. Rotating /24s is how a fleet stays under a per-/24 threshold, so treat the /24 numbers as meaningless here. Resolve the OPERATOR, not the address: whois -h whois.cymru.com " -v ${worst.p.replace(/x\.x$/, '1.1')}" — and block the operator's measured allocations, because blocking one allocation just moves the fleet to the next (AS132203 → AS45090 did exactly that). Networks: ${spread.slice(0, 8).map(v => `${v.p}(${v.n}/${v.nets} nets)`).join(' ')}`,
    });
  }

  // ── 1c. Spray — a pool too diffuse for ANY per-network threshold ──────────
  // Third iteration of the same lesson. Check 1 asks whether a /24 is too loud;
  // check 1b asks whether a /16 is. Hours after the 2026-08-06 cloud block, ~26%
  // of reads were arriving from China Mobile provincial ASNs as 5,366 distinct
  // /24s averaging 1.45 reads each — 24,044 addresses in 12h, of which 20,643
  // made EXACTLY ONE read. No /16 came near PREFIX16_THRESHOLD (the loudest was
  // 253). A residential/mobile proxy pool defeats every per-unit threshold by
  // construction, because the per-unit volume is ~1 by design.
  //
  // So this check does not threshold a network at all. It identifies the SHAPE
  // — many /24s inside one /16, each contributing almost nothing — and then sums
  // across every /16 with that shape, because the whole point is that no single
  // one is alarming. Measure the aggregate, not the loudest member.
  const sprayed = [...nets16.entries()]
    .map(([p, v]) => ({ p, ...v }))
    .filter((v) => looksLikeSpray(v.n, v.nets))
    .sort((a, b) => b.n - a.n);

  const sprayReads = sprayed.reduce((s, v) => s + v.n, 0);
  const sprayNets = sprayed.reduce((s, v) => s + v.nets, 0);
  const sprayShare = classifiedCount ? sprayReads / classifiedCount : 0;

  if (sprayed.length && sprayReads >= SPRAY_MIN_READS && sprayShare >= SPRAY_MIN_SHARE) {
    const sprayOwners = await describeOwners(sprayed.slice(0, 6).map((v) => v.p));
    alerts.push({
      level: 'critical',
      check: 'distributed_proxy_pool',
      message: `${sprayReads.toLocaleString()} reads in ${HOURS}h (${(sprayShare * 100).toFixed(1)}% of classified traffic) arrived as a SPRAY: ${sprayed.length} /16 networks, ${sprayNets.toLocaleString()} distinct /24s, averaging ${(sprayReads / sprayNets).toFixed(2)} reads per /24. This shape says only that the reads were spread too thin for any per-IP, per-/24 or per-/16 threshold to see; it does not say who sent them. ${sprayOwners} It has been both: consumer mobile space on 2026-08-06 (China Mobile provincial ASNs) and mostly DigitalOcean on 2026-11-07. **If the owner is a consumer ISP or mobile carrier, do NOT add it to blocked-networks.ts**: real readers live there and an app-layer block would refuse them too. The lever that fits is a Cloudflare managed challenge scoped to the offending ASNs (real browsers pass, headless clients mostly do not), a decision with a real blast radius, so it wants a human. Top: ${sprayed.slice(0, 6).map(v => `${v.p}(${v.n}/${v.nets} nets)`).join(' ')}`,
    });
  }

  // ── 1d. Shared fingerprint — the axis the pool cannot subdivide ───────────
  // Checks 1, 1b and 1c all threshold a network. This one thresholds the
  // disguise. See the UA_FANOUT_* block above for the measurement this is
  // sized on and for the two discriminators (reads-per-address,
  // pages-per-book) that this pool inverts.
  const perUa = await ev.aggregate([
    { $match: { ...classified, traffic_class: 'human' } },
    { $group: { _id: { ua: '$user_agent', ip: '$ip' }, n: { $sum: 1 } } },
    {
      $group: {
        _id: '$_id.ua',
        addrs: { $sum: 1 },
        reads: { $sum: '$n' },
      },
    },
    { $sort: { addrs: -1 } },
    { $limit: 50 },
  ], { allowDiskUse: true }).toArray();

  const fingerprints = perUa
    .map((u) => ({
      ua: u._id || '(empty)',
      addrs: u.addrs,
      reads: u.reads,
      share: classifiedCount ? u.reads / classifiedCount : 0,
    }))
    .filter((u) => looksLikeSharedFingerprint(u.addrs, u.reads, u.share))
    .sort((a, b) => b.reads - a.reads);

  if (fingerprints.length) {
    const worst = fingerprints[0];
    const sum = fingerprints.reduce((s, u) => s + u.reads, 0);
    alerts.push({
      level: 'critical',
      check: 'shared_fingerprint_pool',
      message: `${fingerprints.length} user-agent string(s) each arrived from more than ${UA_FANOUT_ADDRESSES.toLocaleString()} distinct addresses in ${HOURS}h — ${sum.toLocaleString()} reads, all classified HUMAN. Worst: ${worst.addrs.toLocaleString()} addresses, ${worst.reads.toLocaleString()} reads (${(worst.share * 100).toFixed(1)}% of classified traffic) for the single exact string "${worst.ua.slice(0, 90)}". A real browser population does not share one byte-identical UA across that many addresses; the widest genuine string measured on this corpus was 1,292/day. This is a rented residential proxy pool, so do NOT reach for blocked-networks.ts — measured 2026-09-20 the operators were T-Mobile, Comcast, Verizon, Cox, Charter, AT&T and Starlink, consumer space full of real readers, and the loudest was 2.5% of the traffic. The lever that fits is a Cloudflare MANAGED CHALLENGE scoped to the UA string (real browsers pass silently, pool clients mostly do not) — a decision with a real blast radius, so it wants a human. Expect the string to rotate once challenged: that is this check re-firing on a new string, not the problem going away. Strings: ${fingerprints.slice(0, 4).map(u => `"${u.ua.slice(0, 44)}"(${u.addrs} addrs/${u.reads} reads)`).join(' ')}`,
    });
  }

  // Record the flagged fingerprints so the ANALYTICS scripts stop reporting
  // them as audience. This is the durable half of the fix: the alert tells a
  // human, but `audience-metrics` and `usage-deepdive` are read far more often
  // than any alert, and for three weeks they reported a proxy pool as record
  // traffic (78,353 pageviews on 2026-09-19, 87% of it one string). Storing
  // the verdict — rather than hardcoding a UA into classifyTraffic() — is what
  // makes this survive the rotation, and it avoids libelling the real Chrome
  // users who share that string. See scripts/lib/suspected-pool.mjs.
  if (fingerprints.length) {
    const now = new Date();
    await db.collection('suspected_pool_fingerprints').bulkWrite(
      fingerprints.map((u) => ({
        updateOne: {
          filter: { _id: u.ua },
          update: {
            $set: { last_seen: now, last_addrs: u.addrs, last_reads: u.reads, last_share: Number((u.share * 100).toFixed(1)) },
            $setOnInsert: { first_seen: now },
            $inc: { windows_flagged: 1 },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    ).catch((err) => console.error(`[traffic-anomaly] fingerprint write failed: ${err.message}`));
  }

  // ── 1e. Walkers and the tripwire (#5995) ──────────────────────────────────
  // Breadth per (UA, /24), plus who fetched the invisible robots-disallowed
  // link on book pages. Either alone is a warning; together — a client that
  // walks wide AND ignores robots.txt — is the one combination with no
  // innocent explanation we know of, so it is the only critical here.
  const perWalker = await ev.aggregate([
    { $match: { ...classified, traffic_class: 'human' } },
    { $group: { _id: { ua: '$user_agent', ip: '$ip' }, n: { $sum: 1 }, books: { $addToSet: '$book_id' } } },
    { $project: { n: 1, books: { $size: '$books' } } },
    { $match: { books: { $gte: WALKER_MIN_BOOKS } } },
  ], { allowDiskUse: true }).toArray();
  const walkers = perWalker
    .filter((w) => !isCdnEgress(w._id.ip) && looksLikeWalker(w.n, w.books))
    .sort((a, b) => b.books - a.books);

  const trips = await db.collection(TRIPWIRE_COLLECTION)
    .find({ last_seen: { $gte: since } })
    .project({ ip: 1, user_agent: 1, hits: 1 })
    .toArray()
    .catch(() => []);
  const tripKey = (ip, ua) => `${ip}|${ua || ''}`;
  const tripped = new Set(trips.map((t) => tripKey(t.ip, t.user_agent)));
  const trippedWalkers = walkers.filter((w) => tripped.has(tripKey(w._id.ip, w._id.ua)));

  const fmtWalker = (w) => `${w._id.ip}(${w.books} books/${w.n} reads, "${String(w._id.ua || '').slice(0, 50)}")`;
  if (trippedWalkers.length) {
    alerts.push({
      level: 'critical',
      check: 'walker_tripped_wire',
      message: `${trippedWalkers.length} (user-agent, /24) pair(s) read ${WALKER_MIN_BOOKS}+ distinct books at <=${WALKER_MAX_PAGES_PER_BOOK} pages each in ${HOURS}h AND fetched the robots-disallowed tripwire link (src/lib/tripwire.ts). That is a scraper ignoring robots.txt, whatever UA it wears. Resolve the operator before acting: whois -h whois.cymru.com " -v <ip with last octet 1>". Hosting/leasing operator → refresh-blocked-asn-prefixes.mjs (as #5993). Consumer or VPN space (e.g. Cloudflare WARP 104.28.0.0/16) → do NOT block the network; this is what the breadth cap in #5995 is for. Pairs: ${trippedWalkers.slice(0, 6).map(fmtWalker).join(' ')}`,
    });
  }
  if (walkers.length) {
    alerts.push({
      level: 'warning',
      check: 'wide_shallow_walker',
      message: `${walkers.length} (user-agent, /24) pair(s) opened ${WALKER_MIN_BOOKS}+ distinct books in ${HOURS}h at <=${WALKER_MAX_PAGES_PER_BOOK} pages per book (reader p99.9 is 26 books/day). Log-only during calibration (#5995); recorded to ${WALKER_COLLECTION}. Top: ${walkers.slice(0, 6).map(fmtWalker).join(' ')}`,
    });
  }
  if (trips.length) {
    const hits = trips.reduce((s, t) => s + (t.hits || 0), 0);
    alerts.push({
      level: 'warning',
      check: 'tripwire_hits',
      message: `${trips.length} (UA, /24) pair(s) fetched the tripwire in ${HOURS}h (${hits} hits). Alone this is evidence, not a verdict — link-prefetch extensions and some archivers trip it too. Top: ${trips.sort((a, b) => (b.hits || 0) - (a.hits || 0)).slice(0, 6).map((t) => `${t.ip}(${t.hits}, "${String(t.user_agent || '').slice(0, 40)}")`).join(' ')}`,
    });
  }

  // The calibration log: one row per (UTC day, /24, UA). Re-written hourly with
  // the latest 24h figures, so `books`/`reads` hold the day's high-water mark.
  if (walkers.length) {
    const day = new Date().toISOString().slice(0, 10);
    await db.collection(WALKER_COLLECTION).bulkWrite(
      walkers.map((w) => ({
        updateOne: {
          filter: { _id: `${day}|${w._id.ip}|${w._id.ua || ''}` },
          update: {
            $max: { books: w.books, reads: w.n },
            $set: { day, ip: w._id.ip, user_agent: w._id.ua || '', tripped: tripped.has(tripKey(w._id.ip, w._id.ua)), last_seen: new Date() },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    ).catch((err) => console.error(`[traffic-anomaly] walker write failed: ${err.message}`));
  }

  // ── 2. Unguarded / unexpected host ────────────────────────────────────────
  const hosts = await ev.aggregate([
    { $match: { ...classified, host: { $exists: true, $ne: null } } },
    { $group: { _id: '$host', n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]).toArray();

  const unexpected = hosts.filter((h) => !EXPECTED_HOSTS.has(h._id));
  if (unexpected.length) {
    alerts.push({
      level: 'critical',
      check: 'reader_traffic_on_unexpected_host',
      message: `Reader traffic on ${unexpected.length} unexpected hostname(s): ${unexpected.map(h => `${h._id}=${h.n}`).join(' ')}. Any host outside the Cloudflare zone serves content with NO edge protection — no ASN blocks, no bot rules, no crawler gate. This is how a fleet read the corpus for nine weeks. Check with: curl -sI https://<host>/ | grep -i cf-ray — no cf-ray means the CDN is not in front of it. Fix by scoping the alias (src/lib/alias-host-scope.ts) or putting it behind Cloudflare.`,
    });
  }

  // ── 2b. Expected host that has slipped outside the CDN ─────────────────
  // Being on EXPECTED_HOSTS says a host may serve readers, not that the edge
  // is in front of it. bph, kloss and bhutan were all DNS-only (grey cloud)
  // until 2026-10-20, so every edge rule skipped them while check 2 stayed
  // quiet. Probe each zone host for cf-ray; ficinosociety.org is outside the
  // zone by design and scoped in the app instead.
  for (const host of EXPECTED_HOSTS) {
    if (host !== 'sourcelibrary.org' && !host.endsWith('.sourcelibrary.org')) continue;
    try {
      const res = await fetch(`https://${host}/robots.txt`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
      if (!res.headers.get('cf-ray')) {
        alerts.push({
          level: 'critical',
          check: 'expected_host_outside_cdn',
          message: `${host} answered without cf-ray: it is not behind Cloudflare, so no edge rule (fleet blocks, ASN challenges, bot rules) applies to it. Turn the proxy back on for its DNS record (orange cloud) and re-check with: curl -sI https://${host}/ | grep -i cf-ray`,
        });
      }
    } catch (err) {
      console.error(`[traffic-anomaly] cdn probe failed for ${host}: ${err.message}`);
    }
  }

  // ── 3. Edge/app disagreement ──────────────────────────────────────────────
  // Matched in JS against CIDR ranges rather than in Mongo: the blocked set is
  // now 74 prefixes across five operators, and a regex over dotted-quad text
  // cannot express a /17. One grouping finds the addresses, then only the
  // refused ones are read event by event, because a refusal has a start time.
  const seenIps = await ev.aggregate([{ $match: base }, { $group: { _id: '$ip' } }], { allowDiskUse: true }).toArray();
  const refusedIps = seenIps.map((r) => r._id).filter(isSupposedlyBlocked);
  const refusedReads = refusedIps.length
    ? await ev.find({ ...base, ip: { $in: refusedIps } }, { projection: { _id: 0, ip: 1, host: 1, timestamp: 1 } }).toArray()
    : [];

  for (const leak of blockedNetworkLeaks(refusedReads)) {
    alerts.push({
      level: 'critical',
      check: 'blocked_network_still_reaching_app',
      message: `${leak.label} is supposed to be refused, but produced ${leak.n.toLocaleString()} read events in ${HOURS}h via ${leak.hosts.map((h) => `${h.host}=${h.n}`).join(' ')}. Either the app-layer block regressed (src/lib/blocked-networks.ts + the check at the top of src/proxy.ts), or traffic is arriving on a host that bypasses it. If a prefix was added in the last day, check that REFUSED_SINCE in this script carries the time its release went live: without it, reads from before the block are counted too. NOTE: a Cloudflare rule can read as "enabled" and never fire — a terminating action above it (managed_challenge) stops evaluation. Verify placement, don't trust the dashboard.`,
    });
  }

  // ── 1e. Desktop surge — the audience that is not one (#8353) ─────────────
  // Compares the last 24 h with the median of the seven days before it, in 24 h buckets counted back from now, so
  // it ignores --hours and needs no calendar. A median, because a surge sits in the baseline for a week afterwards.
  const NOW = Date.now();
  const byDay = await ev.aggregate([
    { $match: { event: { $in: ['page_read', 'book_read'] }, traffic_class: 'human', timestamp: { $gte: new Date(NOW - 8 * 864e5) } } },
    { $group: { _id: { d: { $floor: { $divide: [{ $subtract: [new Date(NOW), '$timestamp'] }, 864e5] } }, ua: '$user_agent' }, n: { $sum: 1 } } },
  ], { allowDiskUse: true }).toArray();
  const days = Array.from({ length: 8 }, () => ({ desktop: 0, phone: 0 }));
  for (const r of byDay) {
    const device = deviceClass(r._id.ua);
    if (device !== 'other' && days[r._id.d]) days[r._id.d][device] += r.n;
  }
  const surge = {
    desktop: days[0].desktop, phone: days[0].phone,
    desktopBase: medianOf(days.slice(1).map((d) => d.desktop)), phoneBase: medianOf(days.slice(1).map((d) => d.phone)),
  };
  if (looksLikeDesktopSurge(surge)) {
    alerts.push({
      level: 'critical',
      check: 'desktop_surge',
      message: `Desktop reads ${surge.desktop.toLocaleString()} in 24 h against a daily median of ${surge.desktopBase.toLocaleString()}, while phone reads are ${surge.phone.toLocaleString()} against ${surge.phoneBase.toLocaleString()}. An audience shows up on phones too, so treat this as a proxy pool until shown otherwise, even if a talk or video just came out. Count the real audience by referrer in analytics_pageviews, then read Cloudflare's firewall events (CLOUDFLARE_API_TOKEN_READ). #8286 is the last time this happened.`,
    });
  }

  // ── Per-account reading (api_usage; see accountFindings) ────────────────
  // Signed-in accounts only: an API key has its own published cap and a known holder.
  const usageSince = new Date(Date.now() - HOURS * 3600e3);
  const usage = db.collection('api_usage');
  const [acctRows, addrRows] = await Promise.all([
    usage.aggregate([
      { $match: { ts: { $gte: usageSince }, identity_kind: 'session', user_id: { $ne: null } } },
      { $group: {
        _id: '$user_id',
        reader_pages: { $sum: { $cond: [{ $eq: ['$route', 'pages_api'] }, '$pages_served', 0] } },
        text_pages: { $sum: { $cond: [{ $in: ['$route', ['pages_api', 'image']] }, 0, '$pages_served'] } },
        capped_calls: { $sum: { $cond: [{ $eq: ['$reason', 'reader_page_budget'] }, 1, 0] } },
        addresses: { $addToSet: '$ip_hash' },
        agents: { $addToSet: { $substrCP: [{ $ifNull: ['$user_agent', ''] }, 0, 60] } },
      } },
      { $project: { _id: 0, user_id: '$_id', reader_pages: 1, text_pages: 1, capped_calls: 1, addresses: { $size: '$addresses' }, agents: { $slice: ['$agents', 3] } } },
    ], { allowDiskUse: true, maxTimeMS: 120000 }).toArray(),
    usage.aggregate([
      { $match: { ts: { $gte: usageSince }, identity_kind: 'session', user_id: { $ne: null }, pages_served: { $gt: 0 }, route: { $ne: 'image' }, reservation: { $ne: true } } },
      { $group: { _id: { ip: '$ip_hash', u: '$user_id' }, pages: { $sum: '$pages_served' } } },
      { $group: { _id: '$_id.ip', accounts: { $push: { user_id: '$_id.u', pages: '$pages' } } } },
      { $match: { [`accounts.${SHARED_ADDRESS_MIN_ACCOUNTS - 1}`]: { $exists: true } } },
      { $project: { _id: 0, ip_hash: '$_id', accounts: 1 } },
    ], { allowDiskUse: true, maxTimeMS: 120000 }).toArray(),
  ]).catch((err) => { console.error(`[traffic-anomaly] account check failed: ${err.message}`); return [[], []]; });
  const acct = accountFindings(acctRows, addrRows);
  const fmtAcct = (a) => `user ${String(a.user_id).slice(-8)}: ${a.reader_pages.toLocaleString()} reader pages + ${a.text_pages.toLocaleString()} API/read pages, ${a.addresses} address(es), "${(a.agents || []).join('" / "')}"`;
  if (acct.capped.length) {
    alerts.push({
      level: 'critical',
      check: 'reader_account_capped',
      message: `${acct.capped.length} signed-in account(s) hit the daily reader cap (2,000 pages; src/lib/pages-api-meter.ts) in ${HOURS}h. A person does not read 2,000 pages a day: treat it as a script until shown otherwise. Read the account's rows (api_usage by user_id, newest first) before acting. The cap already stops it; suspending the account is a decision. ${acct.capped.slice(0, 5).map(fmtAcct).join(' | ')}`,
    });
  }
  if (acct.heavy.length) {
    alerts.push({
      level: 'warning',
      check: 'heavy_reader_accounts',
      message: `${acct.heavy.length} signed-in account(s) read ${ACCOUNT_HEAVY_PAGES.toLocaleString()}+ pages through the reader in ${HOURS}h, under the cap. Could be one very engaged reader; read what they read before acting. ${acct.heavy.slice(0, 5).map(fmtAcct).join(' | ')}`,
    });
  }
  if (acct.shared.length) {
    alerts.push({
      level: 'warning',
      check: 'accounts_sharing_an_address',
      message: `${acct.shared.length} address(es) had ${SHARED_ADDRESS_MIN_ACCOUNTS}+ signed-in accounts each reading ${SHARED_ADDRESS_MIN_PAGES}+ pages in ${HOURS}h: the shape of free accounts farmed to multiply the cap, or a library or classroom behind one address. ${acct.shared.slice(0, 5).map((x) => `${x.ip_hash}: ${x.accounts.length} accounts (${x.accounts.map((u) => u.pages).sort((a, b) => b - a).slice(0, 5).join('/')} pages)`).join(' | ')}`,
    });
  }

  // ── Per-account downloads (download_events; see downloadFindings) ────────
  const dlNow = Date.now();
  const dlAccounts = await downloadAccountRows(db, dlNow)
    .catch((err) => { console.error(`[traffic-anomaly] download check failed: ${err.message}`); return []; });

  // Who the download route exempts by design, looked up only for accounts over a bar:
  //   staff      a platform superadmin (the only role the main site resolves, src/lib/auth.ts)
  //   member     a paid subscription (with its renewal grace) or a live student seat
  // A partner's editor is capped on the main site, so is NOT exempt: the line says so.
  // A book the account bought is exempt too; the line carries the purchase count.
  const flaggedIds = [...new Set([
    ...Object.values(downloadFindings(dlAccounts)).flat().map((a) => a.user_id),
    ...acct.capped.map((a) => a.user_id), ...acct.heavy.map((a) => a.user_id),
  ])];
  const { exemptById, noteById, known: exemptKnown } = await accountExemptions(db, flaggedIds, dlNow);
  const dl = downloadFindings(dlAccounts.map((a) => ({ ...a, exempt: exemptById.get(a.user_id) || null })));
  const fmtDl = (a) => `user ${String(a.user_id).slice(-8)}: ${a.books_24h} books in 24h, ${a.books_7d} in 7 days, ${a.cap_days} day(s) at the cap${[a.exempt, noteById.get(a.user_id)].filter(Boolean).map((x) => ` (${x})`).join('')}`;
  const dlHow = 'Downloads: read download_events by user_id, newest first, and what the books are. Reading: api_usage by user_id. Nothing here blocks: whether to hold an account is a decision (#2041).';
  const unknownNote = exemptKnown ? '' : ' THE STAFF/MEMBER LOOKUP FAILED THIS RUN: an account below may be exempt by design.';
  if (dl.over.length) {
    alerts.push({
      level: 'critical',
      check: 'download_account_over_cap',
      message: `${dl.over.length} account(s) downloaded more than ${DOWNLOAD_DAILY_CAP} distinct books in 24h without being platform staff or a member. The daily cap (src/lib/download-cap.ts) allows that only for books the account bought, so unless the line shows purchases, a download door is not capped: find the format in the account's rows and the branch of the download route it took.${unknownNote} ${dlHow} ${dl.over.slice(0, 5).map(fmtDl).join(' | ')}`,
    });
  }
  if (dl.streak.length) {
    alerts.push({
      level: 'warning',
      check: 'download_account_at_cap_daily',
      message: `${dl.streak.length} account(s) took the full ${DOWNLOAD_DAILY_CAP} books on ${DOWNLOAD_CAP_STREAK_DAYS}+ of the last 7 days. The cap has no memory, so this is ${DOWNLOAD_DAILY_CAP * 365} books a year for one free account. A day counts when 20 books were downloaded on it, re-downloads included: compare with the 7-day total.${unknownNote} ${dlHow} ${dl.streak.slice(0, 5).map(fmtDl).join(' | ')}`,
    });
  }
  if (dl.heavy.length) {
    alerts.push({
      level: 'warning',
      check: 'download_account_heavy',
      message: `${dl.heavy.length} account(s) downloaded ${DOWNLOAD_HEAVY_BOOKS_7D}+ distinct books in 7 days.${unknownNote} ${dlHow} ${dl.heavy.slice(0, 5).map(fmtDl).join(' | ')}`,
    });
  }
  if (dl.exempt.length) {
    // Not a push, but stored with the summary: a member or a staff account taking books should not be invisible.
    alerts.push({
      level: 'warning',
      check: 'exempt_account_downloads',
      message: `${dl.exempt.length} account(s) exempt from the download cap (platform staff, or a member) are over one of the download bars. Expected for our own work; a member or a compromised staff login doing this is not. ${dl.exempt.slice(0, 5).map(fmtDl).join(' | ')}`,
    });
  }

  // One line per account for the per-account push below, worst grade first.
  // Platform staff are exempt from both caps by role and are never pushed. A
  // member is exempt from the download cap only, so a member's reading still is.
  // When the exempt lookup failed nothing is pushed per account this run: a
  // push about our own staff would also use up that account's first alert.
  const isStaff = (id) => exemptById.get(id) === 'staff';
  const accountsFound = !exemptKnown ? [] : [
    ...dl.over.map((a) => ({ user_id: a.user_id, grade: ACCOUNT_GRADE.over, line: `PAST THE DOWNLOAD CAP. ${fmtDl(a)}` })),
    ...dl.streak.map((a) => ({ user_id: a.user_id, grade: ACCOUNT_GRADE.capped, line: `At the download cap daily. ${fmtDl(a)}` })),
    ...acct.capped.filter((a) => !isStaff(a.user_id)).map((a) => ({ user_id: a.user_id, grade: ACCOUNT_GRADE.capped, line: `Hit the reader cap. ${fmtAcct(a)}` })),
    ...dl.heavy.map((a) => ({ user_id: a.user_id, grade: ACCOUNT_GRADE.heavy, line: `Heavy downloads. ${fmtDl(a)}` })),
    ...acct.heavy.filter((a) => !isStaff(a.user_id)).map((a) => ({ user_id: a.user_id, grade: ACCOUNT_GRADE.heavy, line: `Heavy reading, under the cap (may be one keen reader). ${fmtAcct(a)}` })),
  ];
  if (!exemptKnown) console.error('[traffic-anomaly] per-account push skipped this run: staff/member lookup failed');
  // ── Breadth through the API, per disguise (see apiBreadthFindings) ────────
  const breadthRows = await usage.aggregate([
    // Reservation rows (#855) are a call's pages held in flight, not a call: counted, they would double calls per book.
    { $match: { ts: { $gte: usageSince }, identity_kind: 'anon', pages_served: { $gt: 0 }, route: { $in: API_BREADTH_ROUTES }, reservation: { $ne: true } } },
    { $group: {
      _id: { $substrCP: [{ $ifNull: ['$user_agent', ''] }, 0, 200] },
      books: { $addToSet: '$path' }, calls: { $sum: 1 }, pages: { $sum: '$pages_served' }, addrs: { $addToSet: '$ip_hash' },
    } },
    { $project: { _id: 0, ua: '$_id', books: { $size: '$books' }, calls: 1, pages: 1, addrs: { $size: '$addrs' } } },
    { $match: { books: { $gte: API_BREADTH_MIN_BOOKS } } },
  ], { allowDiskUse: true, maxTimeMS: 120000 }).toArray()
    .catch((err) => {
      // A failed query is not a quiet day: say so, or a timeout reads as "no pool".
      alerts.push({ level: 'warning', check: 'api_breadth_unread', message: `The API breadth check could not read api_usage (${err.message}); it did not run this hour.` });
      return [];
    });
  const wide = apiBreadthFindings(breadthRows);
  if (wide.length) {
    alerts.push({
      level: 'critical',
      check: 'api_breadth_pool',
      message: `${wide.length} user-agent string(s) opened ${API_BREADTH_MIN_BOOKS}+ different books in ${HOURS}h through the API without signing in, at <=${API_BREADTH_MAX_CALLS_PER_BOOK} calls per book. People who arrive from one link read a few books; this is the whole shelf taken one book at a time, spread over many addresses so no per-address limit sees it. Nothing is blocked by this alarm. Check first that it is not a real audience (analytics_pageviews referrers for the same hours). If it is a pool, the lever is the one used on 2026-12-08: a Cloudflare rule on the EXACT string, and never on a string that is the current release of a mainstream browser, which real readers carry (real browsers carry current, complete strings; see scraper-fleets.md), not a network block. Expect it to come back under another string. ${wide.slice(0, 4).map((w) => `"${w.ua.slice(0, 90)}": ${w.books.toLocaleString()} books, ${w.calls.toLocaleString()} calls, ${w.pages.toLocaleString()} pages, ${w.addrs.toLocaleString()} addresses`).join(' | ')}`,
    });
  }

  // ── Report ────────────────────────────────────────────────────────────────
  const summary = {
    window_hours: HOURS,
    read_events: total,
    classified: classifiedCount,
    classification_coverage: Number((coverage * 100).toFixed(1)),
    hosts: hosts.map((h) => ({ host: h._id, events: h.n })),
    alerts,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[traffic-anomaly] window=${HOURS}h reads=${total.toLocaleString()} classified=${(coverage * 100).toFixed(1)}%`);
    console.log(`[traffic-anomaly] hosts: ${hosts.map(h => `${h._id}=${h.n}`).join('  ') || '(none)'}`);
    if (!alerts.length) console.log('[traffic-anomaly] no anomalies');
    for (const a of alerts) console.log(`\n[${a.level.toUpperCase()}] ${a.check}\n  ${a.message}`);
  }

  // Push only when the set of firing checks CHANGES. A detector that repeats
  // the same alert every hour trains you to swipe it away — which is exactly
  // how the seven-week sync_worker_missing alarm became invisible.
  const firing = alerts.filter((a) => a.level === 'critical').map((a) => a.check).sort();
  const prev = await db.collection('system_config').findOne({ _id: 'traffic_anomaly_state' });
  const prevFiring = (prev?.firing || []).slice().sort();
  const changed = JSON.stringify(firing) !== JSON.stringify(prevFiring);

  if (changed && firing.length) {
    await pushNtfy(
      `Traffic anomaly: ${firing.length} critical`,
      alerts.filter((a) => a.level === 'critical').map((a) => `• ${a.message}`).join('\n\n').slice(0, 3500),
      'high',
    );
  } else if (changed && !firing.length && prevFiring.length) {
    await pushNtfy('Traffic anomaly cleared', `Resolved: ${prevFiring.join(', ')}. No anomalies in the last ${HOURS}h.`, 'low');
  } else if (firing.length) {
    console.log(`[traffic-anomaly] ${firing.length} critical still firing (unchanged) — no push`);
  }

  // Per-account push (#2041): see accountsToPush. Skipped whole under --no-push,
  // so a dry run never uses up an account's first alert.
  if (!NO_PUSH && accountsFound.length) {
    const seenDoc = await db.collection('system_config').findOne({ _id: 'account_alarm_seen' }).catch(() => null);
    const fresh = accountsToPush(accountsFound, seenDoc?.seen || {}).slice(0, 8); // the rest go out next hour
    if (fresh.length) {
      const worst = Math.max(...fresh.map((f) => f.grade));
      const sent = await pushNtfy(
        `${worst === ACCOUNT_GRADE.over ? 'Account past the download cap' : 'Accounts over a reading or download bar'}: ${fresh.length}`,
        `${fresh.map((f) => `• ${f.line}`).join('\n')}\n\n${dlHow}`.slice(0, 3500),
        worst >= ACCOUNT_GRADE.capped ? 'high' : 'default',
      );
      // Marked seen only once ntfy accepted the push: a refused or failed one is retried next hour.
      const at = new Date().toISOString();
      if (sent) await db.collection('system_config').updateOne(
        { _id: 'account_alarm_seen' },
        { $set: Object.fromEntries(fresh.map((f) => [`seen.${f.user_id}`, { at, grade: f.grade }])) },
        { upsert: true },
      ).catch(() => {});
    }
  } else if (accountsFound.length) {
    console.log(`[traffic-anomaly] accounts found (no push): ${accountsFound.map((f) => f.line).join(' || ')}`);
  }

  await db.collection('system_config').updateOne(
    { _id: 'traffic_anomaly_state' },
    { $set: { ...summary, firing, checked_at: new Date() } },
    { upsert: true },
  ).catch(() => {});

  await client.close();
  // Non-zero on a critical so a cron wrapper or CI can act on it.
  process.exit(alerts.some((a) => a.level === 'critical') ? 2 : 0);
}

// Only run when invoked directly — importing this module (tests) must not
// connect to Mongo or call process.exit.
if (process.argv[1] && process.argv[1].endsWith('traffic-anomaly-alert.mjs')) {
  run().catch((err) => { console.error(err); process.exit(1); });
}
