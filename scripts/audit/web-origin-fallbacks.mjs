/**
 * web-origin-fallbacks — the stop rule of the reader-origin split (#884, #834): page when more
 * than 2% of the readers sent to our web boxes in the last 5 minutes were failed by a box.
 *
 * PRIOR ART: scripts/audit/vercel-prod-watch.mjs — the same ok/fail/unknown state file and one
 * ntfy page per transition, copied in shape; it reads Vercel, not Cloudflare. scripts/audit/
 * visitor-cast.mjs and the edge crawl detector read zone analytics (GraphQL, CLOUDFLARE_API_TOKEN_READ),
 * not the Worker's own Analytics Engine dataset. Nothing read `sl_web_origin` before this.
 *
 * What it reads: the Worker's Analytics Engine dataset `sl_web_origin` (workers/web-origin,
 * `record()`: blob1 outcome box|vercel|fallback|error, blob2 reason, blob3 kind page|asset|api|image,
 * blob4 box, blob5 edge cache hit|miss|bypass, blob6 box errors "web2:timeout web3:unproven_403",
 * blob7 who was sent to a box staff|bucket|bot (`bot` also on a /_box file a crawler asked for, #1314), blob8 who asked for a /_box file page|none
 * ('' on pages, and on points written before #953), blob9 why a box page was not stored at
 * the edge and blob10 the data centre (#1050, not read here), blob11 the page family of a page outside /book
 * (#1538; '' on /book and on assets), double2 status, double3 weight, double4 the
 * Worker's PERCENT), through the SQL API, with CF_ANALYTICS_TOKEN (Account
 * Analytics: Read) and the account id (CLOUDFLARE_ACCOUNT_ID, else R2_ACCOUNT_ID).
 * Counts are SUM(_sample_interval * double3): AE's own sampling times the Worker's.
 *
 * The rule (#904 item 4), per kind (pages, and the /_box assets a box page needs):
 *   sent   = requests sent to a box that the edge cache did NOT answer (a hit never
 *            touches a box, so hits would only dilute the share)
 *   failed = fallback (every box failed, Vercel answered)
 *          + error (the Worker threw; failOpen() sent it to Vercel)
 *          + box_404 where Vercel then answered 2xx/3xx (the box was wrong, not the URL)
 *          + a box answer with status >= 400 (an asset 404 is an unstyled page)
 *   left out of both: a /_box request that no page of this site asked for (blob8 `none`:
 *            no Referer from the site) and a box answered 4xx. /_box is open to anyone, and
 *            a 404 for a made-up path is the right answer, not a box failing (#953). A 5xx,
 *            a fallback and a file a page did ask for all still count.
 *   FAIL when failed / sent > 2% AND failed >= 3.
 * Bots and readers apart (#1314): crawlers sent to a box under BOT_PERCENT (blob7 `bot`) are
 * judged as their own group with the same rule, and so are readers (everyone else, staff
 * included). Without the split a reader failure would be diluted by healthy crawler traffic
 * (bots were 75% of /book requests, #1095), and a crawler-only failure would page as "set
 * PERCENT to 0" when the remedy is BOT_PERCENT. The total is still judged too. A failure only
 * the bots show pages "boxes failing crawlers — set BOT_PERCENT to 0".
 * The API slice (#1539, kind `api`, the Worker's API_PERCENT): judged as its own kind with the same rule,
 * and kept out of the per-box lines and the silent check, so a failing API call pages as "set
 * API_PERCENT to 0" and never as a page failure. The Vercel-path API points (`api_off`, `path`, `key`, …)
 * are never sent to a box and count nowhere.
 * The image slice (#1561, kind `image`, the Worker's IMAGE_PERCENT): judged the same way as the API slice, apart from
 * it and from pages, so a failing image call pages as "set IMAGE_PERCENT to 0". A box image answered from the shared
 * copy (cache `hit`) never touched a box and is left out, as a page hit is. A fallback whose box error was a 5xx
 * and whose Vercel answer was a 5xx too is not counted failed: the source is missing (the route's 502), not the box.
 * Page families apart (#1538): a page outside /book (blob11 set) is its own group, `families`, whatever
 * who asked (reader or crawler), because its switch is FAMILY_PERCENT / FAMILY_BOT_PERCENT, not PERCENT. A
 * failure only the families show pages "boxes failing family pages — empty FAMILY_PERCENT", and the
 * summary lists each family's failed/sent. Family pages are left out of the readers' SILENT check, and
 * their Vercel-path points out of its estimate: PERCENT says nothing about them.
 * And per box: a box that failed > 2% (and >= 3) of the requests that tried it, even when
 * the other box covered every one of them (failover): half the readers then pay a timeout.
 * An asset one box did not have (`web2:not_found`) that the other box then served is not a
 * failure of either: the two boxes deploy a release minutes apart, and until the second has
 * it, a page from the first asks it for chunks it does not have yet (#904 review 908-1).
 *   IDLE    nothing sent to a box, and PERCENT is 0.
 *   SILENT  PERCENT > 0 and no READER (staff left out: the canary is staff, 908-2) reached a
 *           box while enough readers to expect some did not: the Worker routes nobody by
 *           bucket. Pages high. "Enough" is SILENT_MIN_EXPECTED readers, estimated from the
 *           Worker's sampled Vercel-path points (reason `bucket`, readers outside PERCENT)
 *           and summed over consecutive quiet runs, so a low PERCENT is judged over several
 *           windows instead of paging on a quiet five minutes. And never on fewer than
 *           SILENT_MIN_RUNS quiet runs in a row, whatever the estimate says: one sampled
 *           Vercel-path point stands for 100 readers (VERCEL_SAMPLE), so at PERCENT=5 two
 *           points in a window already read "10 expected". On 2026-11-25 that paged
 *           "went silent" on one window with no box reader between two windows that had
 *           them (5 points, "26 expected"), with routing at 5.04% over seven hours.
 * Tunnel or app (#919): the Worker reaches each box through a Workers VPC binding, and a
 * fetch() that throws writes the ProxyError code as its token (`web2:proxy_destination_unavailable`).
 * causeOf() sorts those tokens, and each box's line names the cause: `tunnel` (cloudflared on
 * the box not connected), `caddy` (tunnel up, nothing listening behind it), `next` (Caddy up,
 * no Next process answering: Caddy's own 502/503), `tls` (the VPC service refuses Caddy's
 * certificate), `vpc` (any other Workers VPC code). Other tokens (`timeout`, `status_500`,
 * `unproven_403`, …) name no cause.
 * The hedged first try (#1554, the Worker's HEDGE_MS): a first box with no headers after HEDGE_MS is asked again on the
 * other box, and the first good answer wins. A first box that only LOST that race carries no token in blob6 and is
 * not counted, failed or tried: the reader waited HEDGE_MS for the other box, not the first-box timeout this per-box
 * rule exists for. A first box that reached its own timeout (or failed) during the hedge still carries its token and
 * counts as before, and a hung box still shows here, as `breaker_open` (a lost hedge counts toward its breaker).
 * The summary says how many hedges fired (blob12 `first` | `second` | `none`) and from which first box (blob13); never as a
 * failed/sent pair, which web-origin-raise.mjs would read as one.
 * PERCENT is read from the Worker's own points (double4), so it cannot drift from the
 * deployed value; WEB_ORIGIN_PERCENT and the state file only stand in when the window holds
 * no point.
 *
 * The live canary (#904 item 4, part 4): each run sends one staff request (the sl_box_staff
 * cookie, WEB_ORIGIN_STAFF_TOKEN) with a unique query, so the edge cache cannot answer it,
 * and expects `X-SL-Origin: box`. Anything else is CANARY (a FAIL when the readers' window
 * fails too): its own page, since a WAF or bot rule on the cron box's address answers 403
 * without any box being wrong (#904 review 908-3). And a canary that reached the
 * Worker must show up as a point: when the last run's canary passed and the dataset holds no
 * point in the last 15 minutes, the counters are broken (UNKNOWN), whatever the judge says.
 * Without the token the canary is skipped and every line says so.
 * The operator pass (#933): Cloudflare's bot rules challenge a request shaped like the canary
 * from the main box (403, `cf-mitigated: challenge`) before the Worker runs. With
 * SL_EDGE_OPERATOR_PASS set (64 hex characters, as scripts/qa/by-eye.mjs sends it) the canary
 * carries it in X-SL-Operator-Pass, only to our own host, and every canary line says whether
 * it was sent. The value is never printed. A 403 with a `cf-mitigated` header is its own
 * level, CHALLENGED: the canary never reached the Worker, so it says nothing about the boxes;
 * the stop has lost its live check, not its readers' counts. One default-priority page on the
 * way in and one on the way out, exit 2 (could not measure), never "the box failed".
 *
 * The standby canary (#1601, #1554 "What standby has to mean" item 3): Vercel is the answer when a box
 * fails, and once readers are all on the boxes nothing else proves Vercel still answers. Each run sends
 * one request through the front door (Cloudflare, the Worker, Vercel) in a shape decide() keeps on
 * Vercel without any Worker change: a /book page with a session-shaped cookie (`session`, as a signed-in
 * reader). The value is a fixed non-token, so Auth.js finds no session and the page is the anonymous one;
 * the proxy decodes a session only on listed status pages. The operator pass goes as with the box canary.
 *   Vercel answered  200, no X-SL-Origin (the Worker adds none on its Vercel path, and always adds one on
 *                    a box answer), and Vercel's own x-vercel-id.
 *   which commit     the page's asset URLs carry `dpl=<deployment id>` (Vercel's skew protection), read
 *                    back through the Vercel API (VERCEL_API_TOKEN, as the vercel-prod-watch cron line),
 *                    and compared with `git ls-remote origin refs/heads/release`, the commit
 *                    scripts/audit/web-box-release.mjs holds the boxes to.
 *   FAIL             not a 200, a box answered, or no x-vercel-id: three runs in a row (15 min). Or the
 *                    standby serves another commit than release, STANDBY_GRACE_MIN (20) minutes after this
 *                    check first saw release there: no streak, the twenty minutes are the confirmation.
 *                    Measured 2026-12-02 over the 95 release builds since 7 November: push to READY
 *                    3.5 to 12.7 min, median 5.4, p95 7.6.
 *   UNKNOWN          challenged at the edge (403 + cf-mitigated), no `dpl=` in the page, the Vercel API or
 *                    the release branch unreadable: never FAIL; paged once after three runs in a row.
 * Its own state file (WEB_ORIGIN_STANDBY_STATE) and its own page titles ("web-origin standby: …"), so a
 * standby page is never read as a box page. It runs under --dry-run too (it writes nothing anywhere).
 * Test the page on purpose: WEB_ORIGIN_STANDBY_STATE=/tmp/standby-test.json … --test-standby forces a
 * standby FAIL, pages once with a title starting "TEST", writes no box state and sends no box page;
 * it refuses the real state file. Remove the test state file afterwards.
 *
 * What it does on a transition: one ntfy page. It does NOT set PERCENT itself: that needs a
 * Cloudflare API token with Account → Workers Scripts → Edit, which no box holds
 * (workers/web-origin/README.md, "The automatic stop").
 *
 * Usage:  node --env-file=.env.production.local scripts/audit/web-origin-fallbacks.mjs [--dry-run] [--json] [--test-standby]
 *   --dry-run   judge and print, no state write, no page
 * Exit: 0 ok or idle, 1 fail, silent or canary, 2 could not measure (unknown, or challenged). The standby's
 *   announced level folds in: its fail makes 1, its unknown makes 2 when nothing else is 1.
 * Env: WEB_ORIGIN_PERCENT (only a seed: the Worker's points carry its PERCENT),
 *   WEB_ORIGIN_STAFF_TOKEN (the Worker's STAFF_TOKEN), SL_EDGE_OPERATOR_PASS (the edge's
 *   operator pass, so the bot rules let the canary through), WEB_ORIGIN_CANARY_PATH (default a
 *   public /book landing page), WEB_ORIGIN_WATCH_STATE (state file), WEB_ORIGIN_WATCH_TOPIC
 *   (ntfy URL; unset = NTFY_URL, the locked alarm topic the phone subscribes to, #904 N9),
 *   VERCEL_API_TOKEN (else VERCEL_TOKEN) and VERCEL_ORG_ID for the standby's commit, WEB_ORIGIN_STANDBY_STATE.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { streak } from '../lib/alarm-streak.mjs';

export const DATASET = 'sl_web_origin';
export const WINDOW_MIN = 5;
export const MAX_SHARE = 0.02;
export const MIN_FALLBACKS = 3;
/**
 * A kind this far over the line pages on the first run: a real outage must not wait 15 minutes. Between
 * MAX_SHARE and this is borderline, often one box in one window (2026-11-30: readers 0.0-0.4% overall,
 * "failing box: web3" at 15 of 125), and needs ALARM_STREAK runs in a row (scripts/lib/alarm-streak.mjs).
 */
export const HARD_SHARE = 0.10;
/** Readers a working split would have sent to a box, before "none arrived" is silence. */
export const SILENT_MIN_EXPECTED = 10;
/**
 * Quiet runs in a row before "none arrived" is silence, however many were expected. Measured
 * 2026-11-25 at PERCENT=5 (88 windows, 10:55 to 18:15 UTC): 1 window with no box reader, 0
 * stretches of three.
 */
export const SILENT_MIN_RUNS = 3;
/** How far back the canary's own point may be looked for (cron every 5 min, AE lag ~1 min). */
export const CANARY_LOOKBACK_MIN = 15;
export const CANARY_ORIGIN = 'https://sourcelibrary.org';
// A book that is NOT a BPH book: since #1100 the main host answers every BPH book (books.tenantId
// = the bph tenant) with a 308 to bph.sourcelibrary.org, so a BPH canary reads "canary 308" on
// every run. This one is Fludd, Utriusque Cosmi Historia vol. 1 (no tenantId), 301 to its slug, then
// 200 from a box (measured from main 2026-11-26 14:2x UTC).
export const DEFAULT_CANARY_PATH = '/book/6952dac677f38f6761bc683a';
/** The operator pass goes only to these hosts (as scripts/qa/by-eye.mjs). */
const OUR_HOSTS = /(^|\.)sourcelibrary\.org$/;
const PASS_SHAPE = /^[0-9a-f]{64}$/;
const STATE_FILE = process.env.WEB_ORIGIN_WATCH_STATE || '/var/lib/sourcelibrary/web-origin-fallbacks.json';

const N = 'SUM(_sample_interval * double3) AS n';
export const QUERY =
  `SELECT blob1 AS outcome, blob2 AS reason, blob3 AS kind, blob4 AS box, blob5 AS cache, blob6 AS errors, ` +
  `blob7 AS who, blob8 AS asked, blob11 AS family, blob12 AS hedge, blob13 AS hedge_from, double2 AS status, double4 AS percent, double5 AS bot_percent, ${N} FROM ${DATASET} ` +
  `WHERE timestamp > NOW() - INTERVAL '${WINDOW_MIN}' MINUTE ` +
  `GROUP BY outcome, reason, kind, box, cache, errors, who, asked, family, hedge, hedge_from, status, percent, bot_percent FORMAT JSON`;
export const PULSE_QUERY =
  `SELECT SUM(_sample_interval) AS n FROM ${DATASET} ` +
  `WHERE timestamp > NOW() - INTERVAL '${CANARY_LOOKBACK_MIN}' MINUTE FORMAT JSON`;

const num = (v) => Number(v || 0);
/** "web2:timeout web3:404" → [['web2','timeout'], ['web3','404']] */
const errorTokens = (errors) =>
  String(errors || '').split(/\s+/).filter(Boolean).map((t) => {
    const i = t.indexOf(':');
    return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [t, ''];
  });
/**
 * What broke, by a box error token (#919): Workers VPC's ProxyError codes, as the Worker
 * writes them (`proxy_<code>`, workers/web-origin thrownToken()). The codes are Cloudflare's
 * (https://developers.cloudflare.com/workers-vpc/reference/troubleshooting/); the two the
 * trial on #898 produced are `destination_unavailable` (tunnel stopped, ~22 ms) and
 * `connection_refused` (tunnel up, app stopped, ~55 ms); the laptop's check on sl-web-2/3
 * (2026-11-24, #919) saw the same two for a stopped tunnel and a stopped Caddy, and, with
 * Caddy up and every Next process stopped, no throw but Caddy's 502 or 503 after its 2 s
 * upstream retry (`status_502`, `status_503`). null for any other token.
 */
export function causeOf(why) {
  const m = /^proxy_([a-z0-9_]+)$/.exec(String(why || ''));
  if (!m) return why === 'status_502' || why === 'status_503' ? 'next' : null;
  const code = m[1];
  if (code === 'destination_unavailable' || code === 'destination_not_found') return 'tunnel';
  if (code === 'connection_refused' || code === 'connection_terminated' || code === 'connection_timeout') return 'caddy';
  if (code.startsWith('tls_')) return 'tls';
  return 'vpc';
}
/** What a person reads for each cause, in the per-box line and so in the page. */
export const CAUSE_TEXT = {
  tunnel: 'tunnel down: cloudflared on the box is not connected',
  caddy: 'Caddy down behind a live tunnel: nothing listens on the box at the VPC service port',
  next: 'Next down behind Caddy: Caddy answers 502/503',
  tls: 'TLS: the VPC service refuses the certificate Caddy shows',
  vpc: 'Workers VPC error',
};

/** Was this request sent to a box (a box tried it, or the cache answered for one)? */
const sentToBox = (r) => r.outcome !== 'vercel' || r.reason === 'box_404';
/** Did a box fail this reader? (Only for rows the edge cache did not answer.) */
export function failedRow(r) {
  const status = num(r.status);
  // An image a box answered 5xx and Vercel then answered 5xx too (#1561): the source is missing or broken (the
  // route's 502 when our image host has no such file), and the box said so. Not a box failure.
  if (r.kind === 'image' && r.outcome === 'fallback' && /^status_5\d\d$/.test(String(r.reason)) && status >= 500) return false;
  if (r.outcome === 'fallback' || r.outcome === 'error') return true;
  if (r.reason === 'box_404') return status >= 200 && status < 400; // Vercel had the page
  // An API 4xx from a box is the route's own answer to the caller (a missing parameter, a 429): a
  // box 5xx never reaches the caller (it falls back), and a box 404 is checked with Vercel above (#1539).
  // The same for an image (#1561): 400 without `url`, 413 for a source over the size cap, 429 over a budget.
  // The same for the app box (#1987): a 401, 403 or 404 is the app's own answer to that caller.
  if (r.kind === 'api' || r.kind === 'image' || r.kind === 'app') return false;
  return r.outcome === 'box' && status >= 400;
}
/**
 * A /_box request that no page of this site asked for, answered 4xx by a box (#953): the
 * path is wrong, not the box. Only a point that says `none`: a point with no blob8 (a Worker
 * from before #953) is counted as it always was.
 */
export function strayAsset(r) {
  const status = num(r.status);
  return r.kind === 'asset' && r.outcome === 'box' && r.asked === 'none' && status >= 400 && status < 500;
}

/**
 * Which group a row's request belongs to: `families` (a page outside /book, blob11, #1538), `bots` (blob7
 * `bot`, #1314) or `readers` (everyone else, staff too).
 */
export const groupOf = (r) => (r.family ? 'families' : r.who === 'bot' ? 'bots' : 'readers');

/** The BOT_PERCENT the Worker ran with in this window (double5), 0 when no point carries it (a Worker from before #1314). */
export function deployedBotPercent(rows) {
  let p = 0;
  for (const r of rows) if (r.bot_percent !== undefined && r.bot_percent !== null) p = Math.max(p, num(r.bot_percent));
  return p;
}

/** The PERCENT the Worker ran with in this window (its points' double4), or null with no point. */
export function deployedPercent(rows) {
  let p = null;
  for (const r of rows) if (r.percent !== undefined && r.percent !== null) p = Math.max(p ?? 0, num(r.percent));
  return p;
}

/**
 * Judge one window. rows: the QUERY's rows. Pure.
 * expectedPercent: PERCENT when the rows carry none. quietExpected: readers expected at a box
 * over the previous consecutive runs in which none arrived, and quietRuns: how many such
 * runs (both from the state file).
 * Returns { level: 'ok'|'fail'|'idle'|'silent', kinds, boxes, percent, quietExpected, quietRuns, summary };
 * the caller stores quietExpected and quietRuns for the next run.
 */
export function assess(rows, { maxShare = MAX_SHARE, minFallbacks = MIN_FALLBACKS, expectedPercent = 0, quietExpected = 0, quietRuns = 0 } = {}) {
  const over = (failed, sent) => sent > 0 && failed / sent > maxShare && failed >= minFallbacks;
  const kinds = {};
  let touched = 0; // every request sent to a box, cache hits included
  let readers = 0; // the same, staff and bots left out (the canary is staff; a crawler is not a reader)
  for (const kind of ['page', 'asset', 'api', 'image', 'app']) {
    let hits = 0, sent = 0, failed = 0, stray = 0;
    const groups = { readers: { sent: 0, failed: 0 }, bots: { sent: 0, failed: 0 }, families: { sent: 0, failed: 0, by: {} } };
    for (const r of rows) {
      if (r.kind !== kind || !sentToBox(r)) continue;
      const n = num(r.n);
      touched += n;
      if (kind === 'page' && r.who !== 'staff' && r.who !== 'bot' && !r.family) readers += n;
      if (r.cache === 'hit') { hits += n; continue; }
      if (strayAsset(r)) { stray += n; continue; }
      const g = groups[groupOf(r)];
      sent += n;
      g.sent += n;
      const fam = r.family ? (g.by[r.family] ??= { sent: 0, failed: 0 }) : null;
      if (fam) fam.sent += n;
      if (failedRow(r)) { failed += n; g.failed += n; if (fam) fam.failed += n; }
    }
    for (const g of Object.values(groups)) {
      g.share = g.sent > 0 ? g.failed / g.sent : 0;
      g.fail = over(g.failed, g.sent);
    }
    kinds[kind] = { hits, sent, failed, stray, share: sent > 0 ? failed / sent : 0, fail: over(failed, sent) || groups.readers.fail || groups.bots.fail || groups.families.fail, groups };
  }
  const boxes = {};
  for (const r of rows) {
    // The app box (#1987) is one machine with its own dial and line, not a reader box: kept out of the per-box lines.
    if (!sentToBox(r) || r.cache === 'hit' || r.kind === 'api' || r.kind === 'image' || r.kind === 'app') continue;
    const n = num(r.n);
    // An `error` point's blob6 is the exception text, not box errors.
    const toks = r.outcome === 'error' ? [] : errorTokens(r.errors);
    const labels = new Set(toks.map(([b]) => b));
    if (r.box && r.box !== 'cache') labels.add(r.box);
    for (const b of labels) {
      const s = (boxes[b] ??= { tried: 0, failed: 0, causes: {} });
      s.tried += n;
      // A box 404 that Vercel confirmed (404 there too) is a right answer, not a box failure.
      // An asset this box did not have that another box served (the row's status is the
      // answer's) is a release in progress, not a failure (908-1).
      // A redirect off the apex through the shared name (`shared:location`) is the Worker declining to
      // keep it, by design (fetchShared()): the reader got the same redirect from a box over its binding.
      // Every book of a tenant answers this way (308 to bph.sourcelibrary.org), 116 of 2,243 box pages
      // on 2026-11-27, so counting it failed the shared name on the day it went on (#1111).
      const fine = (why) =>
        (why === '404' && r.reason === 'box_404' && num(r.status) >= 400) ||
        (why === 'not_found' && r.kind === 'asset' && num(r.status) < 400) ||
        (why === 'location' && b === 'shared');
      const mine = toks.filter(([tb, why]) => tb === b && !fine(why));
      if (mine.length) s.failed += n;
      for (const [, why] of mine) {
        const c = causeOf(why);
        if (c) s.causes[c] = (s.causes[c] ?? 0) + n;
      }
    }
  }
  for (const s of Object.values(boxes)) {
    s.share = s.tried > 0 ? s.failed / s.tried : 0;
    s.fail = over(s.failed, s.tried);
  }
  const failing = Object.entries(boxes).filter(([, s]) => s.fail).map(([b]) => b);
  // Hedged first tries (#1554): counted for the summary only; the rule above is unchanged by them.
  const hedges = { first: 0, second: 0, none: 0 };
  const hedgeFrom = {};
  for (const r of rows) {
    if (!(r.hedge in hedges)) continue;
    hedges[r.hedge] += num(r.n);
    if (r.hedge_from) hedgeFrom[r.hedge_from] = (hedgeFrom[r.hedge_from] ?? 0) + num(r.n);
  }
  const percent = deployedPercent(rows) ?? expectedPercent;
  const botPercent = deployedBotPercent(rows);
  // Only the crawlers fail (#1314): the remedy is BOT_PERCENT, and readers are not shown failing.
  const readersFail = kinds.page.groups.readers.fail || kinds.asset.groups.readers.fail;
  const botsFail = kinds.page.groups.bots.fail || kinds.asset.groups.bots.fail;
  const familiesFail = kinds.page.groups.families.fail;
  const botsOnly = botsFail && !readersFail && !familiesFail && !kinds.api.fail && !kinds.image.fail && !kinds.app.fail;
  // Only the page families fail (#1538): the remedy is FAMILY_PERCENT, and /book keeps its boxes.
  const familiesOnly = familiesFail && !readersFail && !botsFail && !kinds.api.fail && !kinds.image.fail && !kinds.app.fail;
  // Readers the split would have sent to a box: those it kept on Vercel by bucket (sampled,
  // weighted), times the box share over the Vercel share. Not an API call (#1539) or a family page (#1538).
  let outside = 0;
  for (const r of rows) if (r.outcome === 'vercel' && r.reason === 'bucket' && r.kind !== 'api' && r.kind !== 'image' && r.kind !== 'app' && !r.family) outside += num(r.n);
  const expected = percent > 0 && percent < 100 ? (outside * percent) / (100 - percent) : 0;
  const isQuiet = percent > 0 && readers === 0;
  const quiet = isQuiet ? quietExpected + expected : 0;
  const runs = isQuiet ? quietRuns + 1 : 0;
  const level =
    kinds.page.fail || kinds.asset.fail || kinds.api.fail || kinds.image.fail || kinds.app.fail || failing.length ? 'fail'
    : quiet >= SILENT_MIN_EXPECTED && runs >= SILENT_MIN_RUNS ? 'silent'
    : touched === 0 && percent === 0 ? 'idle'
    : 'ok';
  const pct = (k) => `${(k.share * 100).toFixed(1)}%`;
  let summary =
    `pages: ${kinds.page.failed} of ${kinds.page.sent} box misses failed (${pct(kinds.page)}, ${kinds.page.hits} cache hits); ` +
    `assets: ${kinds.asset.failed} of ${kinds.asset.sent} failed (${pct(kinds.asset)})` +
    (kinds.asset.stray ? `, ${kinds.asset.stray} left out (4xx for a file no page of the site asked for)` : '');
  // Bots and readers apart, once any crawler was sent to a box (#1314).
  const g = (k, name) => `${k.groups[name].failed}/${k.groups[name].sent}`;
  if (kinds.page.groups.bots.sent || kinds.asset.groups.bots.sent) {
    summary += `; readers: pages ${g(kinds.page, 'readers')}, assets ${g(kinds.asset, 'readers')}; ` +
      `bots (BOT_PERCENT ${botPercent}): pages ${g(kinds.page, 'bots')}, assets ${g(kinds.asset, 'bots')}`;
    if (botsOnly) summary += ' (only the bots fail)';
  }
  // The API slice (#1539), once any call was sent to a box: its own line and its own remedy.
  if (kinds.api.sent || kinds.api.hits) {
    summary += `; api: ${kinds.api.failed} of ${kinds.api.sent} failed (${pct(kinds.api)})`;
    if (kinds.api.fail) summary += ' (the API slice: set API_PERCENT to 0, workers/web-origin/README.md "The API slice")';
  }
  // The image slice (#1561), once any call was sent to a box: its own line and its own remedy.
  if (kinds.image.sent || kinds.image.hits) {
    summary += `; images: ${kinds.image.failed} of ${kinds.image.sent} box misses failed (${pct(kinds.image)}, ${kinds.image.hits} shared-copy hits)`;
    if (kinds.image.fail) summary += ' (the image slice: set IMAGE_PERCENT to 0, workers/web-origin/README.md "The image slice")';
  }
  // The app box (#1987), once any request was sent to it: its own line and its own remedy.
  if (kinds.app.sent || kinds.app.hits) {
    summary += `; app: ${kinds.app.failed} of ${kinds.app.sent} failed (${pct(kinds.app)})`;
    if (kinds.app.fail) summary += ' (the app box: set APP_PERCENT to 0, infrastructure/app-box/README.md "Stop")';
  }
  // The page families apart, once any family page was sent to a box (#1538).
  const fams = kinds.page.groups.families;
  if (fams.sent) {
    const by = Object.entries(fams.by).sort(([a], [b]) => a.localeCompare(b)).map(([f, s]) => `${f} ${s.failed}/${s.sent}`).join(', ');
    summary += `; families: pages ${fams.failed}/${fams.sent} (${by})`;
    if (familiesOnly) summary += ' (only the family pages fail)';
  }
  const causes = (s) => {
    const c = Object.entries(s.causes).sort((x, y) => y[1] - x[1]);
    return c.length ? ` (${c.map(([k, v]) => `${CAUSE_TEXT[k]} ×${v}`).join('; ')})` : '';
  };
  const perBox = Object.entries(boxes).map(([b, s]) => `${b} ${s.failed}/${s.tried}${causes(s)}`).join(', ');
  if (perBox) summary += `; per box: ${perBox}`;
  const fired = hedges.first + hedges.second + hedges.none;
  // Never "n/m" or "n of m": web-origin-raise.mjs reads every such pair in the line as failed/sent.
  // Which first box was slow, so a box getting worse shows here even while the hedges cover it (`×` keeps it off badPairs).
  const from = Object.entries(hedgeFrom).sort(([a], [b]) => a.localeCompare(b)).map(([b, n]) => `${b} ×${n}`).join(', ');
  if (fired) summary += `; hedges: ${fired} fired, the second box won ${hedges.second}, the first ${hedges.first}, neither ${hedges.none}${from ? ` (first box ${from})` : ''}`;
  if (failing.length) summary += `; failing box: ${failing.join(', ')}`;
  // `shared` is the boxes' shared name (#1111), tried before the bindings: readers it failed were served by a
  // box over its binding (or Vercel), so the remedy is to turn the shared path off, not PERCENT.
  if (failing.includes('shared')) summary += ' (shared: the box-edge name; turn it off with BOX_SHARED=0, workers/web-origin/README.md "The shared copy")';
  if (level === 'silent') {
    summary = `no reader reached a box while PERCENT is ${percent}, where about ${Math.round(quiet)} were expected, over ${runs} runs in a row (${runs * WINDOW_MIN} min)`;
  } else {
    if (isQuiet) summary += `; no reader reached a box yet (PERCENT ${percent}, quiet run ${runs} of ${SILENT_MIN_RUNS}, about ${quiet.toFixed(1)} expected so far, silent at ${SILENT_MIN_EXPECTED})`;
    summary += `, last ${WINDOW_MIN} min`;
  }
  const hard = ['page', 'asset', 'api', 'image', 'app'].some((k) => kinds[k].share >= HARD_SHARE && kinds[k].failed >= MIN_FALLBACKS);
  // Only the API slice fails (#1539): the remedy is API_PERCENT, and pages are not shown failing.
  const apiOnly = kinds.api.fail && !kinds.page.fail && !kinds.asset.fail && !kinds.image.fail && !kinds.app.fail && !failing.length;
  // Only the image slice fails (#1561): the remedy is IMAGE_PERCENT.
  const imageOnly = kinds.image.fail && !kinds.page.fail && !kinds.asset.fail && !kinds.api.fail && !kinds.app.fail && !failing.length;
  // Both slices fail and nothing else does: both dials, never PERCENT (it would stop neither).
  const slicesOnly = kinds.api.fail && kinds.image.fail && !kinds.page.fail && !kinds.asset.fail && !kinds.app.fail && !failing.length;
  // Only the app box fails (#1987): the remedy is APP_PERCENT; the reader boxes keep their share.
  const appOnly = kinds.app.fail && !kinds.page.fail && !kinds.asset.fail && !kinds.api.fail && !kinds.image.fail && !failing.length;
  return { level, hard, kinds, boxes, hedges, percent, botPercent, botsOnly, apiOnly, imageOnly, slicesOnly, appOnly, familiesOnly, quietExpected: quiet, quietRuns: runs, summary };
}

/** A missing dataset means the Worker has never written a point: not deployed, or PERCENT=0 and no staff. */
export function isMissingDataset(text) {
  return /unknown table|table .* (?:does not exist|not found)|UNKNOWN_TABLE|dataset .* not found/i.test(String(text));
}

export async function sql(query, { fetchImpl = fetch, env = process.env } = {}) {
  const account = env.CLOUDFLARE_ACCOUNT_ID || env.R2_ACCOUNT_ID;
  const token = env.CF_ANALYTICS_TOKEN;
  if (!account || !token) throw new Error('CF_ANALYTICS_TOKEN and CLOUDFLARE_ACCOUNT_ID (or R2_ACCOUNT_ID) are required');
  const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: query,
  });
  const text = await res.text();
  if (!res.ok) {
    if (isMissingDataset(text)) return { missing: true, rows: [] };
    throw new Error(`Analytics Engine SQL answered HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Analytics Engine SQL answered non-JSON: ${text.slice(0, 200)}`);
  }
  if (!Array.isArray(json.data)) throw new Error(`Analytics Engine SQL answered without a data array: ${text.slice(0, 200)}`);
  return { missing: false, rows: json.data };
}

export const readWindow = ({ fetchImpl = fetch, env = process.env } = {}) => sql(QUERY, { fetchImpl, env });

/** Points in the last CANARY_LOOKBACK_MIN minutes, any outcome. */
export async function readPulse({ fetchImpl = fetch, env = process.env } = {}) {
  const w = await sql(PULSE_QUERY, { fetchImpl, env });
  return w.rows.reduce((a, r) => a + num(r.n), 0);
}

/**
 * Where a redirected canary goes next: the Location, only when it is a /book page on the host
 * the canary was sent to, with the canary's own query in place of whatever the redirect kept.
 * Anything else (another host, another section, no Location) is null: the redirect is the answer.
 */
export function slugHop(location, from, now) {
  if (!location) return null;
  try {
    const src = new URL(from);
    const to = new URL(location, src);
    if (to.protocol !== 'https:' || to.host !== src.host || !to.pathname.startsWith('/book/')) return null;
    to.search = `?sl_canary=${now}`;
    to.hash = '';
    return to.toString();
  } catch {
    return null;
  }
}

/**
 * One staff request through the Worker. Returns { ran, ok, challenged, passSent, detail }. Never throws.
 * The unique query keeps the edge cache out of it, so a pass means a box rendered the page.
 * A 301 or 308 to a /book page on the same host is followed once (an id redirects to its slug).
 * With a well-formed SL_EDGE_OPERATOR_PASS it carries X-SL-Operator-Pass (our host only), and
 * the detail says whether it did; the value itself never appears in the detail.
 * A 403 with `cf-mitigated` is `challenged`: Cloudflare answered, the Worker never ran (#933).
 */
/**
 * The operator pass for a canary URL (#933): sent only when well formed and only to our own host.
 * Returns the value to send ('' for none), the note every canary line carries, and a scrub() that
 * takes the value out of any text. Pure.
 */
export function operatorPass(raw, url) {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* judged by the fetch */ }
  const pass = PASS_SHAPE.test(raw) && OUR_HOSTS.test(host) ? raw : '';
  const note =
    pass ? 'operator pass sent'
    : !raw ? 'operator pass not sent: SL_EDGE_OPERATOR_PASS not set'
    : !PASS_SHAPE.test(raw) ? 'operator pass not sent: SL_EDGE_OPERATOR_PASS is not 64 hex characters'
    : `operator pass not sent: ${host || 'the canary URL'} is not our host`;
  // Belt and braces: whatever text comes back, the pass is not in it.
  const scrub = (t) => (raw ? String(t).split(raw).join('[operator pass]') : String(t));
  return { pass, note, scrub };
}

export async function canary({ fetchImpl = fetch, env = process.env, now = Date.now() } = {}) {
  const raw = env.SL_EDGE_OPERATOR_PASS || '';
  const token = env.WEB_ORIGIN_STAFF_TOKEN;
  if (!token) {
    return { ran: false, ok: null, challenged: false, passSent: false, detail: 'canary skipped: WEB_ORIGIN_STAFF_TOKEN not set (operator pass not sent)' };
  }
  const url = `${CANARY_ORIGIN}${env.WEB_ORIGIN_CANARY_PATH || DEFAULT_CANARY_PATH}?sl_canary=${now}`;
  const { pass, note: passNote, scrub } = operatorPass(raw, url);
  const headers = { cookie: `sl_box_staff=${token}`, 'user-agent': 'Mozilla/5.0 (sl web-origin canary)' };
  if (pass) headers['x-sl-operator-pass'] = pass;
  try {
    let res = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    await res.arrayBuffer().catch(() => {});
    // The default canary names its book by id, which never changes, and a box answers an id
    // with a 301 to the book's slug without the query (measured from the main box 2026-11-24:
    // every run would have said "canary 301"). One hop, to a /book page on the same host only,
    // with the unique query put back so the edge cache still cannot answer.
    let hop = '';
    if (res.status === 301 || res.status === 308) {
      const to = slugHop(res.headers.get('location'), url, now);
      if (to) {
        hop = ` (after a ${res.status} to the book's slug)`;
        res = await fetchImpl(to, { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
        await res.arrayBuffer().catch(() => {});
      }
    }
    const origin = res.headers.get('x-sl-origin');
    const mitigated = res.headers.get('cf-mitigated');
    if (res.status === 403 && mitigated) {
      return {
        ran: true, ok: false, challenged: true, passSent: !!pass,
        detail: scrub(`canary challenged at the edge (403, cf-mitigated: ${mitigated}), ${passNote}`),
      };
    }
    const ok = res.status === 200 && origin === 'box';
    return { ran: true, ok, challenged: false, passSent: !!pass, detail: scrub(`canary ${res.status}${hop}, X-SL-Origin: ${origin ?? '(none)'}, ${passNote}`) };
  } catch (e) {
    return { ran: true, ok: false, challenged: false, passSent: !!pass, detail: scrub(`canary could not fetch: ${e.message}, ${passNote}`) };
  }
}

/**
 * Fold the canary and the pulse into the window's verdict. Pure.
 * prevCanaryOk: the last run's canary passed (so its point should be in the pulse window).
 */
export function combine(verdict, { canary: c, pulse, prevCanaryOk }) {
  if (prevCanaryOk && pulse === 0) {
    return { level: 'unknown', error: `the last canary reached a box but the dataset holds no point in ${CANARY_LOOKBACK_MIN} min: the counters are broken` };
  }
  if (c?.ran && !c.ok) {
    // Readers failing too: the boxes. Readers fine: the canary's own path (908-3); stopped by
    // Cloudflare before the Worker: the canary saw nothing at all (#933).
    const level = verdict.level === 'fail' || verdict.level === 'silent' ? verdict.level : c.challenged ? 'challenged' : 'canary';
    return { level, error: null, summary: `${c.detail}; readers: ${verdict.summary}` };
  }
  return { level: verdict.level, error: null, summary: c?.ran ? `${verdict.summary}; ${c.detail}` : `${verdict.summary}; ${c?.detail ?? ''}` };
}

const STOP =
  'Stop the split: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → PERCENT = 0 and BOT_PERCENT = 0 ' +
  '(or from the laptop: cd workers/web-origin && npx wrangler deploy --var PERCENT:0 --var BOT_PERCENT:0). ' +
  'If the summary shows family pages or API calls sent to a box, empty FAMILY_PERCENT and FAMILY_BOT_PERCENT and set API_PERCENT to 0 ' +
  'too (--var FAMILY_PERCENT: --var FAMILY_BOT_PERCENT: --var API_PERCENT:0). ' +
  'This watch reads PERCENT from the Worker itself; the cron line needs no change.';
/** Only the crawlers fail (#1314): readers keep their boxes. */
const STOP_BOTS =
  'Take the crawlers off the boxes: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → BOT_PERCENT = 0 ' +
  '(or from the laptop: cd workers/web-origin && npx wrangler deploy --var BOT_PERCENT:0). Readers are not failing; PERCENT can stay.';

/** Only the API slice fails (#1539): pages keep their boxes. */
const STOP_API =
  'Take the API calls off the boxes: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → API_PERCENT = 0 ' +
  '(or from the laptop: cd workers/web-origin && npx wrangler deploy --var API_PERCENT:0). Pages are not failing; PERCENT can stay.';
/** Only the image slice fails (#1561): pages, assets and the API slice keep their boxes. */
const STOP_IMAGE =
  'Take the image calls off the boxes: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → IMAGE_PERCENT = 0 ' +
  '(or from the laptop: cd workers/web-origin && npx wrangler deploy --var IMAGE_PERCENT:0). Pages are not failing; PERCENT can stay.';
/** Only the app box fails (#1987): sign-in, admin and keyed calls back on Vercel; reader boxes keep their share. */
const STOP_APP =
  'Take the app paths off the app box: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → APP_PERCENT = 0 ' +
  '(or from the laptop: cd workers/web-origin && npx wrangler deploy --var APP_PERCENT:0). Reader pages are not failing; PERCENT can stay.';
/** Only the page families fail (#1538): /book keeps its boxes. */
const STOP_FAMILIES =
  'Take the page families off the boxes: Cloudflare dashboard → Workers → sourcelibrary-web-origin → Settings → Variables → ' +
  'FAMILY_PERCENT and FAMILY_BOT_PERCENT empty (or from the laptop: cd workers/web-origin && npx wrangler deploy ' +
  '--var FAMILY_PERCENT: --var FAMILY_BOT_PERCENT:). Book pages are not failing; PERCENT and BOT_PERCENT can stay.';

/**
 * Wake or quiet (#1431): the ntfyPost options for a transition's page. Class reader-down when the boxes fail
 * readers (every `fail` but the app box's sign-in/admin calls and the crawlers) or no reader reaches a box
 * (`silent`); the way back from either is its all-clear (on the alarm topic, no louder than low). Everything
 * else here (canary, challenged, unknown, the standby) goes to the quiet topic. Pure.
 */
export function wakeFor(prev, next, verdict) {
  if (next === 'fail' && !verdict?.appOnly && !verdict?.botsOnly) return { wake: 'reader-down' };
  if (next === 'silent') return { wake: 'reader-down' };
  if ((next === 'ok' || next === 'idle') && (prev === 'fail' || prev === 'silent')) return { wake: 'reader-down', cleared: true };
  return {};
}

/** The ntfy page for a transition, or null when nothing changed. Pure. */
export function pageFor(prev, next, verdict, error) {
  if (prev === next) return null;
  if (next === 'fail' && verdict?.appOnly) {
    return {
      title: 'web-origin: app box failing sign-in/admin/keyed calls — set APP_PERCENT to 0',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the requests sent to the app box were failed by it. ${STOP_APP} (#1987)`,
    };
  }
  if (next === 'fail' && verdict?.apiOnly) {
    return {
      title: 'web-origin: boxes failing API calls — set API_PERCENT to 0',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the API calls sent to a box were failed by one. ${STOP_API} (#1539)`,
    };
  }
  if (next === 'fail' && verdict?.slicesOnly) {
    return {
      title: 'web-origin: boxes failing API and image calls — set API_PERCENT and IMAGE_PERCENT to 0',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the API calls and of the image calls sent to a box were failed by one. ${STOP_API} ${STOP_IMAGE} (#1539, #1561)`,
    };
  }
  if (next === 'fail' && verdict?.imageOnly) {
    return {
      title: 'web-origin: boxes failing image calls — set IMAGE_PERCENT to 0',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the image calls sent to a box were failed by one. ${STOP_IMAGE} (#1561)`,
    };
  }
  if (next === 'fail' && verdict?.familiesOnly) {
    return {
      title: 'web-origin: boxes failing family pages — empty FAMILY_PERCENT',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the family pages sent to a box were failed by one. ${STOP_FAMILIES} (#1538)`,
    };
  }
  if (next === 'fail' && verdict?.botsOnly) {
    return {
      title: 'web-origin: boxes failing crawlers — set BOT_PERCENT to 0',
      priority: 'high',
      body: `${verdict.summary}. Over ${MAX_SHARE * 100}% of the crawlers sent to a box were failed by one. ${STOP_BOTS} (#1314)`,
    };
  }
  if (next === 'fail') {
    return {
      title: 'web-origin: boxes failing readers — set PERCENT to 0',
      priority: 'high',
      body:
        `${verdict.summary}. Over ${MAX_SHARE * 100}% means the boxes are failing readers. ${STOP} ` +
        'Each Worker isolate already skips a box after 3 failures in a row, for 30 s. (#884)',
    };
  }
  if (next === 'silent') {
    return {
      title: 'web-origin: went silent — no reader reached a box',
      priority: 'high',
      body:
        `${verdict.summary}. The Worker is not running, not routing or not counting, and the stop rule ` +
        `cannot see the boxes. Check the Worker's routes and logs; if readers are failing, ${STOP} (#904)`,
    };
  }
  if (next === 'canary') {
    return {
      title: 'web-origin: canary failed — the staff request got no box page',
      priority: (verdict?.percent ?? 0) > 0 ? 'high' : 'default',
      body:
        `${verdict?.summary ?? ''}. The readers' own counts are not failing. A 403 without X-SL-Origin is most ` +
        'likely a WAF, bot or crawl rule on the cron box\'s address (Security → Events), not the boxes; ' +
        `a vercel-fallback means both boxes refused the canary's page. If the line says the operator pass was not sent, ` +
        `give the cron SL_EDGE_OPERATOR_PASS (#933). If readers start failing too, ${STOP} (#904)`,
    };
  }
  if (next === 'challenged') {
    // Default, not high: readers are not shown failing (their counts are judged above and
    // would make this `fail`); what is lost is the live check, as with `unknown` (#933).
    return {
      title: 'web-origin: canary challenged at the edge — the stop cannot see through it',
      priority: 'default',
      body:
        `${verdict?.summary ?? ''}. Cloudflare's bot rules answered the canary 403 before the Worker ran, so ` +
        'it says nothing about the boxes, and the readers\' own counts are not failing. Give the cron the operator pass: ' +
        'SL_EDGE_OPERATOR_PASS in the env file the cron line sources (the value scripts/qa/by-eye.mjs uses). ' +
        'If the line says the pass was sent, the pass is stale or the rule no longer honours it: Security → Events. (#933)',
    };
  }
  if (next === 'unknown') {
    return {
      title: 'web-origin: fallback watch cannot read its counters',
      priority: 'default',
      body: `The stop rule is blind until this clears: ${error}. (#884)`,
    };
  }
  if (next === 'idle' && (prev === 'fail' || prev === 'silent')) {
    // Not "back under the line": nothing is being measured. Expected after someone set PERCENT=0.
    return {
      title: 'web-origin: idle — nothing is sent to a box',
      priority: 'default',
      body: `${verdict?.summary ?? ''}. Expected only if PERCENT was set to 0. (#904)`,
    };
  }
  if ((next === 'ok' || next === 'idle') && prev === 'challenged') {
    return { title: 'web-origin: canary gets past the edge again', priority: 'default', body: `${verdict?.summary ?? ''}. (#933)` };
  }
  if (next === 'ok' && prev === 'canary') {
    return { title: 'web-origin: canary passes again', priority: 'default', body: `${verdict?.summary ?? ''}. (#904)` };
  }
  if (next === 'ok' && (prev === 'fail' || prev === 'silent')) {
    return { title: 'web-origin: boxes back under the line', priority: 'default', body: `${verdict?.summary ?? ''}. (#884)` };
  }
  return null; // idle <-> ok, unknown -> ok/idle: no page
}

// ── The standby canary (#1601): see the header ────────────────────────────────────────────────

/** Minutes release may point at a commit before a standby on another one fails (measured: see the header). */
export const STANDBY_GRACE_MIN = 20;
/** Unreadable runs in a row before the standby says UNKNOWN (15 minutes). */
export const STANDBY_UNKNOWN_RUNS = 3;
/**
 * A cookie the Worker's SESSION_COOKIE_RE matches, so decide() keeps the request on Vercel (`session`),
 * as it keeps every signed-in reader. The value is not a token: Auth.js finds no session in it.
 */
export const STANDBY_COOKIE = '__Secure-authjs.session-token=sl-standby-canary';
const STANDBY_STATE_DEFAULT = '/var/lib/sourcelibrary/web-origin-standby.json';
const STANDBY_STATE_FILE = process.env.WEB_ORIGIN_STANDBY_STATE || STANDBY_STATE_DEFAULT;
// Public identifier (Vercel's own PR comments print it), the same one scripts/audit/vercel-prod-watch.mjs uses.
const VERCEL_TEAM_ID = 'team_lpvBLTNADOdDvzq054wPGov8';
const SHA40 = /^[0-9a-f]{40}$/;
const short = (sha) => (SHA40.test(sha || '') ? sha.slice(0, 8) : String(sha || 'none'));

/**
 * The Vercel deployment that rendered a page: the `dpl=` its asset URLs carry (skew protection), the most
 * frequent one; null when the page carries none. Pure.
 */
export function deploymentIdOf(html) {
  const counts = new Map();
  for (const m of String(html || '').matchAll(/[?&](?:amp;)?dpl=(dpl_[A-Za-z0-9]+)/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  let best = null;
  let n = 0;
  for (const [id, c] of counts) if (c > n) { best = id; n = c; }
  return best;
}

/**
 * One request to Vercel through the front door. Returns { ran, answered, challenged, status, deployment,
 * detail }. Never throws. answered: 200, no X-SL-Origin (a box answer always has one), and x-vercel-id.
 * A 301 or 308 to the book's slug is followed once, as the box canary does.
 */
export async function standbyProbe({ fetchImpl = fetch, env = process.env, now = Date.now() } = {}) {
  const url = `${CANARY_ORIGIN}${env.WEB_ORIGIN_CANARY_PATH || DEFAULT_CANARY_PATH}?sl_standby=${now}`;
  const { pass, note, scrub } = operatorPass(env.SL_EDGE_OPERATOR_PASS || '', url);
  const headers = { cookie: STANDBY_COOKIE, 'user-agent': 'Mozilla/5.0 (sl web-origin standby canary)' };
  if (pass) headers['x-sl-operator-pass'] = pass;
  const base = { ran: true, answered: false, challenged: false, status: 0, deployment: null };
  try {
    let res = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    let hop = '';
    if (res.status === 301 || res.status === 308) {
      const to = slugHop(res.headers.get('location'), url, now);
      if (to) {
        await res.arrayBuffer().catch(() => {});
        hop = ` (after a ${res.status} to the book's slug)`;
        res = await fetchImpl(to, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
      }
    }
    const origin = res.headers.get('x-sl-origin');
    const mitigated = res.headers.get('cf-mitigated');
    const vercelId = res.headers.get('x-vercel-id');
    if (res.status === 403 && mitigated) {
      await res.arrayBuffer().catch(() => {});
      return { ...base, status: 403, challenged: true, detail: scrub(`standby request challenged at the edge (403, cf-mitigated: ${mitigated}), ${note}`) };
    }
    const html = res.status === 200 ? await res.text() : (await res.arrayBuffer().catch(() => {}), '');
    const answered = res.status === 200 && !origin && !!vercelId;
    const who = origin ? `, a box answered (X-SL-Origin: ${origin})` : vercelId ? '' : ', no x-vercel-id: not Vercel\'s answer';
    return {
      ...base,
      answered,
      status: res.status,
      deployment: answered ? deploymentIdOf(html) : null,
      detail: scrub(`Vercel ${res.status}${hop}${who}, ${note}`),
    };
  } catch (e) {
    return { ...base, detail: scrub(`standby request could not fetch: ${e.message}, ${note}`) };
  }
}

/** The commit a Vercel deployment was built from, from the Vercel API. Throws when it cannot say. */
export async function deploymentCommit(id, { fetchImpl = fetch, env = process.env } = {}) {
  const token = env.VERCEL_API_TOKEN || env.VERCEL_TOKEN;
  if (!token) throw new Error('VERCEL_API_TOKEN (or VERCEL_TOKEN) not set');
  const url = new URL(`https://api.vercel.com/v13/deployments/${encodeURIComponent(id)}`);
  url.searchParams.set('teamId', env.VERCEL_ORG_ID || VERCEL_TEAM_ID);
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`the Vercel API answered HTTP ${res.status} for ${id}`);
  const sha = (await res.json())?.meta?.githubCommitSha;
  if (!SHA40.test(sha || '')) throw new Error(`deployment ${id} names no commit`);
  return sha;
}

/** The commit `release` points at, as scripts/audit/web-box-release.mjs reads it. Throws when unreadable. */
export function releaseHead({ run = execFileSync } = {}) {
  const out = run('git', ['ls-remote', 'origin', 'refs/heads/release'], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const sha = String(out).trim().split(/\s+/)[0];
  if (!SHA40.test(sha || '')) throw new Error('git ls-remote origin refs/heads/release printed no commit');
  return sha;
}

/** Track the release commit and when this check first saw it (as web-box-release.mjs nextHead). Pure. */
export function nextReleaseHead(was, sha, nowS) {
  if (!sha) return was || null;
  return was && was.sha === sha ? was : { sha, since: nowS };
}

/**
 * Judge one standby reading. Pure. Returns { observed: 'ok'|'fail'|'unknown', why, hard, detail }.
 * probe: standbyProbe()'s result; served / servedError: the deployment's commit or why it is unknown;
 * head: { sha, since } (since in seconds) or null, headError; firing: the standby is announced failing on
 * release already, so a release that moves again does not restart the grace (as web-box-release.mjs).
 */
export function judgeStandby({ probe, served = null, servedError = null, head = null, headError = null, nowS, firing = false, graceMin = STANDBY_GRACE_MIN }) {
  if (!probe?.ran) return { observed: 'unknown', why: 'not_run', hard: false, detail: `not measured: ${probe?.detail ?? 'the request was not sent'}` };
  if (probe.challenged) return { observed: 'unknown', why: 'challenged', hard: false, detail: `could not measure: ${probe.detail}` };
  if (!probe.answered) return { observed: 'fail', why: 'answer', hard: false, detail: `Vercel did not answer the page: ${probe.detail}` };
  const at = `deployment ${probe.deployment ?? '(none)'}`;
  if (!probe.deployment) return { observed: 'unknown', why: 'commit', hard: false, detail: `${probe.detail}; commit unreadable: no dpl= in the page` };
  if (!served) return { observed: 'unknown', why: 'commit', hard: false, detail: `${probe.detail}; commit unreadable: ${servedError ?? 'unknown'}` };
  if (!head) return { observed: 'unknown', why: 'release', hard: false, detail: `${probe.detail}, ${at} on ${short(served)}; release unreadable: ${headError ?? 'unknown'}` };
  if (served === head.sha) return { observed: 'ok', why: '', hard: false, detail: `${probe.detail}, ${at} on ${short(served)} = release` };
  const min = Math.max(0, (nowS - head.since) / 60);
  if (min < graceMin && !firing) {
    return { observed: 'ok', why: '', hard: false, detail: `${probe.detail}, ${at} on ${short(served)}; release is ${short(head.sha)}, seen ${Math.round(min)} of ${graceMin} min: a release building` };
  }
  return {
    observed: 'fail', why: 'release', hard: true,
    detail: `${probe.detail}, ${at} on ${short(served)}; release has been ${short(head.sha)} for ${Math.round(min)} min (grace ${graceMin})`,
  };
}

/**
 * The standby's announced level after one reading. Pure. state: { level, why, pending, unknownRuns } as
 * written last run. A fail is announced after ALARM_STREAK readings in a row, or at once when `hard` (the
 * grace was the confirmation); the all-clear after ALARM_STREAK good ones. UNKNOWN after
 * STANDBY_UNKNOWN_RUNS unreadable runs in a row; until then the last level stands. test: a forced fail.
 */
export function nextStandby(state = {}, j, { test = false } = {}) {
  const prev = state.level ?? 'ok';
  if (test) return { level: 'fail', why: 'test', pending: 0, unknownRuns: 0 };
  if (j.observed === 'unknown') {
    const unknownRuns = num(state.unknownRuns) + 1;
    const now = unknownRuns >= STANDBY_UNKNOWN_RUNS;
    return { level: now ? 'unknown' : prev, why: now ? j.why : state.why ?? '', pending: num(state.pending), unknownRuns };
  }
  const s = streak({ bad: prev === 'fail', pending: num(state.pending) }, j.observed === 'fail', { hard: !!j.hard });
  const level = s.bad ? 'fail' : prev === 'unknown' && j.observed === 'fail' ? 'unknown' : 'ok';
  const why = level === 'fail' ? (j.observed === 'fail' ? j.why : state.why ?? '') : '';
  return { level, why, pending: s.pending, unknownRuns: 0 };
}

const STANDBY_WHAT =
  'Readers are not affected while the boxes answer; the risk is the next box failure, when readers would get ' +
  'what Vercel gives. What to do: workers/web-origin/README.md, "The standby canary". (#1601)';

/** The ntfy page for a standby transition, or null. Titles all start "web-origin standby:" (TEST first when forced). Pure. */
export function standbyPageFor(prev, next, j, { test = false } = {}) {
  if (prev === next && !test) return null;
  const t = (title) => (test ? `TEST ${title}` : title);
  const detail = j?.detail ?? '';
  if (next === 'fail' && (test || j?.why === 'answer' || j?.why === 'test')) {
    return {
      title: t('web-origin standby: Vercel is not answering — a box failure would reach readers as errors'),
      priority: 'high',
      body: `${test ? 'A forced test of the standby page (--test-standby), nothing is broken. ' : ''}${detail}. ${STANDBY_WHAT}`,
    };
  }
  if (next === 'fail') {
    return {
      title: t('web-origin standby: Vercel is on another release than the boxes'),
      priority: 'default',
      body: `${detail}. Vercel did not take the release: a failed or stuck build, or a production deployment promoted by hand. ${STANDBY_WHAT}`,
    };
  }
  if (next === 'unknown') {
    return {
      title: t('web-origin standby: cannot measure the standby'),
      priority: 'default',
      body: `${STANDBY_UNKNOWN_RUNS} runs in a row: ${detail}. Nothing says Vercel is broken; nothing says it works. ${STANDBY_WHAT}`,
    };
  }
  if (next === 'ok' && prev === 'fail') return { title: t('web-origin standby: Vercel answers on release again'), priority: 'default', body: `${detail}. (#1601)` };
  if (next === 'ok' && prev === 'unknown') return { title: t('web-origin standby: measured again'), priority: 'default', body: `${detail}. (#1601)` };
  return null;
}

/** Measure the standby: probe, its deployment's commit, the release head. Never throws. */
export async function measureStandby({ state = {}, nowS = Date.now() / 1000, fetchImpl = fetch, env = process.env, run = execFileSync } = {}) {
  const probe = await standbyProbe({ fetchImpl, env, now: Math.round(nowS * 1000) });
  let served = null;
  let servedError = null;
  if (probe.answered && probe.deployment) {
    try { served = await deploymentCommit(probe.deployment, { fetchImpl, env }); } catch (e) { servedError = e.message; }
  }
  let sha = null;
  let headError = null;
  try { sha = releaseHead({ run }); } catch (e) { headError = String(e.message).split('\n')[0]; }
  const head = nextReleaseHead(state.head, sha, nowS);
  const firing = state.level === 'fail' && state.why === 'release';
  return { judged: judgeStandby({ probe, served, servedError, head: sha ? head : null, headError, nowS, firing }), head };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, s) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(s));
}
const readState = () => readJson(STATE_FILE, { level: 'ok' });
const writeState = (s) => writeJson(STATE_FILE, s);

/**
 * The judge must fire on each failure shape the Worker writes and stay quiet on a good
 * window. This proves the judge only; the live pipeline is proved by the canary + pulse.
 */
export function selfTest() {
  const good = { outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'miss', errors: '', status: 200, n: 1000 };
  const bad = [
    { outcome: 'fallback', reason: 'timeout', kind: 'page', box: '', cache: '', errors: 'web2:timeout web3:timeout', status: 200, n: 30 },
    { outcome: 'box', reason: 'failover', kind: 'page', box: 'web3', cache: 'miss', errors: 'web2:unproven_403', status: 200, n: 30 },
    { outcome: 'box', reason: 'asset', kind: 'asset', box: 'web2', cache: '', errors: '', status: 404, n: 30 },
    { outcome: 'vercel', reason: 'box_404', kind: 'page', box: 'web2', cache: '', errors: 'web2:404', status: 200, n: 30 },
    { outcome: 'error', reason: 'exception', kind: 'page', box: '', cache: '', errors: 'x', status: 0, n: 30 },
    // #919: both tunnels down; one tunnel down and the other box covering every reader.
    { outcome: 'fallback', reason: 'proxy_destination_unavailable', kind: 'page', box: '', cache: '', errors: 'web2:proxy_destination_unavailable web3:proxy_destination_unavailable', status: 200, n: 30 },
    { outcome: 'box', reason: 'failover', kind: 'page', box: 'web3', cache: 'miss', errors: 'web2:proxy_connection_refused', status: 200, n: 30 },
  ];
  const tunnel = assess([good, bad[5]]).boxes.web2?.causes ?? {};
  const caddy = assess([good, bad[6]]).boxes.web2?.causes ?? {};
  if (!(tunnel.tunnel === 30 && !tunnel.caddy && caddy.caddy === 30 && !caddy.tunnel)) return false;
  const outside = { outcome: 'vercel', reason: 'bucket', kind: 'page', box: '', cache: '', errors: '', who: '', status: 200, percent: 5, n: 1000 };
  const staff = { ...good, who: 'staff', percent: 5, n: 1 };
  // #1314: a reader failure hidden in a crowd of healthy crawlers still fails; a crawler-only one says so.
  const crowd = { ...good, who: 'bot', reason: 'bot', n: 100000 };
  const readerFail = { ...bad[0], who: 'bucket' };
  const botFail = { ...bad[0], who: 'bot' };
  if (assess([crowd, readerFail]).level !== 'fail' || assess([crowd, readerFail]).botsOnly) return false;
  if (!assess([good, botFail]).botsOnly) return false;
  return assess([good]).level === 'ok' && bad.every((b) => assess([good, b]).level === 'fail') &&
    assess([outside, staff]).level === 'ok' &&
    assess([outside, staff], { quietExpected: 100, quietRuns: SILENT_MIN_RUNS - 1 }).level === 'silent';
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const testStandby = args.has('--test-standby');
  if (testStandby && STANDBY_STATE_FILE === STANDBY_STATE_DEFAULT) {
    console.error(`--test-standby refuses the real state file: set WEB_ORIGIN_STANDBY_STATE to a throwaway path. Exit 2.`);
    process.exit(2);
  }
  // A standby test leaves the boxes' half alone: no box canary, no box state, no box page.
  const dry = args.has('--dry-run') || testStandby;
  if (!selfTest()) {
    console.error('SELF-TEST DID NOT FIRE — the judge is broken. Exit 2.');
    process.exit(2);
  }
  const state = readState();
  const prev = state.level ?? 'ok';
  // Last seen in the Worker's own points, else the cron's seed.
  const expectedPercent = Number.isFinite(state.percent) ? state.percent : Number(process.env.WEB_ORIGIN_PERCENT || 0);
  let level;
  let verdict = null;
  let error = null;
  // The canary first, so its own point lands before the next run's pulse check.
  const c = dry ? { ran: false, ok: null, challenged: false, passSent: false, detail: 'canary skipped: --dry-run (operator pass not sent)' } : await canary();
  try {
    const w = await readWindow();
    verdict = assess(w.rows, { expectedPercent, quietExpected: num(state.quietExpected), quietRuns: num(state.quietRuns) });
    if (w.missing) verdict.summary = `dataset ${DATASET} does not exist yet (Worker never wrote a point); ${verdict.summary}`;
    const pulse = state.canaryOk ? await readPulse() : null;
    const r = combine(verdict, { canary: c, pulse, prevCanaryOk: !!state.canaryOk });
    level = r.level;
    error = r.error;
    if (r.summary) verdict.summary = r.summary;
  } catch (e) {
    level = 'unknown';
    error = e.message;
  }
  // Hysteresis: a borderline fail pages only on the 3rd bad run in a row, and the all-clear comes only after
  // 3 good ones (ALARM_STREAK). A hard fail, and every other level (canary, silent, challenged, unknown), is at once.
  let pending = 0;
  const flips = (l) => l === 'fail' || l === 'ok' || l === 'idle';
  if (flips(level) && flips(prev)) {
    const s = streak({ bad: prev === 'fail', pending: num(state.pending) }, level === 'fail', { hard: !!verdict?.hard });
    pending = s.pending;
    if (s.bad) level = 'fail';
    else if (level === 'fail') level = prev; // a bad run still short of the streak: not announced
  }
  const line = { at: new Date().toISOString(), level, prev, percent: verdict?.percent ?? expectedPercent, summary: verdict?.summary ?? null, error, canary: c.detail };
  console.log(
    args.has('--json')
      ? JSON.stringify({ ...line, kinds: verdict?.kinds ?? null, boxes: verdict?.boxes ?? null })
      : `${line.at} ${level}: ${error ? `${error}; ${c.detail}` : line.summary}`,
  );

  // The standby (#1601): its own reading, state and page. Measured under --dry-run too (it writes nothing).
  const sState = readJson(STANDBY_STATE_FILE, { level: 'ok' });
  const sPrev = sState.level ?? 'ok';
  const { judged, head } = await measureStandby({ state: sState });
  const sNext = nextStandby(sState, judged, { test: testStandby });
  const shown = sNext.level === judged.observed ? sNext.level : `${sNext.level} (this run: ${judged.observed})`;
  console.log(
    args.has('--json')
      ? JSON.stringify({ at: line.at, standby: { level: sNext.level, prev: sPrev, observed: judged.observed, why: sNext.why, detail: judged.detail, test: testStandby } })
      : `${line.at} standby: ${testStandby ? 'TEST ' : ''}${shown}: ${judged.detail}`,
  );
  if (!args.has('--dry-run')) {
    const sPage = standbyPageFor(sPrev, sNext.level, judged, { test: testStandby });
    if (sPage) {
      await ntfyPost(process.env.WEB_ORIGIN_WATCH_TOPIC || null, {
        headers: { Title: sPage.title, Priority: sPage.priority, Tags: 'web-origin,standby' },
        body: sPage.body,
      }).catch((e) => console.error(`ntfy failed: ${e.message}`));
    }
    writeJson(STANDBY_STATE_FILE, { ...sNext, at: line.at, observed: judged.observed, head });
  }

  if (!dry) {
    const page = pageFor(prev, level, verdict, error);
    if (page) {
      // null = ntfyUrl(): NTFY_URL from the env file, the locked alarm topic (#904 N9).
      await ntfyPost(process.env.WEB_ORIGIN_WATCH_TOPIC || null, {
        headers: { Title: page.title, Priority: page.priority, Tags: 'web-origin' },
        body: page.body,
      }, wakeFor(prev, level, verdict)).catch((e) => console.error(`ntfy failed: ${e.message}`));
    }
    writeState({
      level,
      at: line.at,
      canaryOk: c.ran && c.ok === true,
      pending,
      percent: verdict?.percent ?? expectedPercent,
      quietExpected: verdict?.quietExpected ?? num(state.quietExpected),
      quietRuns: verdict?.quietRuns ?? num(state.quietRuns),
    });
  }
  process.exit(exitCode(level, sNext.level));
}

/** The process exit: 1 when the boxes' level or the standby fails, else 2 when either could not measure, else 0. Pure. */
export function exitCode(level, standbyLevel = 'ok') {
  if (level === 'fail' || level === 'silent' || level === 'canary' || standbyLevel === 'fail') return 1;
  if (level === 'unknown' || level === 'challenged' || standbyLevel === 'unknown') return 2;
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(`web-origin-fallbacks could not run: ${e.message}`);
    process.exit(2);
  });
}
