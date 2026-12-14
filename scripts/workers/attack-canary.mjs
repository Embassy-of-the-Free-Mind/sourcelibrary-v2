import { readFileSync } from 'node:fs';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';
/**
 * Attack canary: play every scraper trick we have blocked, and every kind of
 * visitor we must let through, and page if any answer changed.
 *
 * PRIOR ART: scripts/workers/edge-crawl-alert.mjs --canary — proves the crawl
 * brake (rate limit) still challenges and the edge detector can still see
 * traffic. This file covers the other layers it does not touch: the Cloudflare
 * custom rules, the proxy's app-layer blocks, and the hosts outside the zone.
 * Kept separate because it has no Cloudflare token or Mongo dependency and
 * runs as plain HTTP.
 *
 * Why it exists (#4476): every defence we have built has silently stopped
 * working at least once, and each time it was found by accident:
 *   - a block rule sat below a terminating challenge rule and never fired;
 *   - a Vercel alias outside Cloudflare served a fleet for nine weeks;
 *   - three subdomains were DNS-only, so no edge rule applied there;
 *   - the client-hint rule saved fine and matched nothing until curl-tested.
 * The "must pass" rows matter as much as the "must block" rows: a rule that
 * starts refusing readers is also a broken defence.
 *
 * What it does NOT try: a real headless Chrome with correct client hints on a
 * residential proxy. That passes, by design; the levers against it are the
 * breadth cap (#5995) and the edge detector, not a header rule.
 *
 * Cost: ~42 requests a week, from the Hetzner box. HTML page loads only, so no
 * analytics pageview is written (that needs our JavaScript). Each URL carries
 * ?_canary=attack so the edge logs can be filtered.
 *
 * Usage:
 *   node scripts/workers/attack-canary.mjs            # run, page ntfy on any failure
 *   node scripts/workers/attack-canary.mjs --no-push  # run, print only
 *
 * When a row fails: the row names the rule it exercises. A "block" row that
 * passes means the rule is off, reordered, or edited; a "pass" row that is
 * blocked means a rule is catching readers. Rules: Cloudflare dashboard >
 * Security > WAF > Custom rules, and src/proxy.ts. History: #4476,
 * .claude/docs/crawl-register.md.
 */

const NTFY_TOPIC = ntfyUrl();
const NO_PUSH = process.argv.includes('--no-push');

// A public book that resolves directly (no redirect) on the canonical host.
const BOOK_PATH = '/book/the-cabinet-of-minerals-vreeswyk';

// Translated URLs are the same reader pages, and were outside every /book rule
// until 2026-11-04. tests/unit/edge-locale-paths.test.ts pins this to locale-path.ts.
const LOCALE_BOOK_PATHS = ['/es/book', '/la/book', '/nl/book', '/zh/book'].map((p) => `${p}/the-cabinet-of-minerals-vreeswyk`);

const UA = {
  // Fleet strings, as observed (#4476, crawl register).
  linux149: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
  mac145: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
  win151: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
  lightpanda: 'Lightpanda/1.0',
  greek: 'Mozilla/5.0 (compatible; thegreeklibrary-crawler/1.0)',
  semrush: 'Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)',
  // Visitors who must get through.
  mac155: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  win155: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
  androidForgedReferrer: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36',
  ours: 'sourcelibrary-attack-canary/1 (#4476)',
  // Only the canary sends this; the automatic pool rule names it (v3 #1940).
  poolAutoblockSentinel: 'pool-autoblock-canary/1 (v3 #1940)',
};

const hints = (v, platform) => ({
  'sec-ch-ua': `"Google Chrome";v="${v}", "Chromium";v="${v}", "Not.A/Brand";v="24"`,
  'sec-ch-ua-platform': platform,
});

// expect: 'block' = 403 without a challenge; 'challenge' = cf-mitigated:
// challenge; 'pass' = not refused (any status below 400, or 404).
// Door check (v3 #916, live 2026-11-25, Derek): every desktop-browser GET for a
// book page on the main host gets a managed challenge, part of CF rule 204695c8.
// BPH challenge (live 2026-11-26, Derek): every GET for a BPH page, same rule.
// Undo tools: ops security/tools/cloudflare/book-door-check.mjs, bph-challenge.mjs.
// If either is removed, set these rows back to expect: 'pass'.
const DOOR_CHECK = 'CF 204695c8 door check (#916); a browser solves it';
const BPH_CHALLENGE = 'CF 204695c8 BPH challenge; a browser solves it';

const CANONICAL_CASES = [
  { name: 'fake Chrome, no client hints', rule: 'CF cb7dfe4b', ua: UA.linux149, expect: 'block' },
  { name: 'fake Chrome, unquoted platform hint', rule: 'CF cb7dfe4b', ua: UA.mac155, headers: hints(155, 'Mac OS X'), expect: 'block' },
  { name: 'Windows Chrome/151 pool string', rule: 'CF ffe9ff61', ua: UA.win151, headers: hints(151, '"Windows"'), expect: 'block' },
  { name: 'Mac Chrome/145 pool string', rule: 'CF 204695c8', ua: UA.mac145, headers: hints(145, '"macOS"'), expect: 'challenge' },
  { name: 'Lightpanda headless browser', rule: 'CF e227add6 (named scrapers)', ua: UA.lightpanda, expect: 'block' },
  { name: 'Greek-library crawler', rule: 'CF e227add6 (named scrapers)', ua: UA.greek, expect: 'block' },
  { name: 'SEO crawler', rule: 'CF e227add6 (named scrapers)', ua: UA.semrush, expect: 'block' },
  { name: 'empty user agent', rule: 'CF 46240ecb', ua: '', expect: 'challenge' },
  // Desktop browsers on a book page meet the door check (a managed challenge a
  // real browser solves by itself), so "challenge" is the reader-safe answer
  // here; "block" (a hard 403) would mean a rule is refusing readers.
  { name: 'real Chrome (Mac) with hints', rule: DOOR_CHECK, ua: UA.mac155, headers: hints(155, '"macOS"'), expect: 'challenge' },
  { name: 'real Chrome (Windows) with hints', rule: DOOR_CHECK, ua: UA.win155, headers: hints(155, '"Windows"'), expect: 'challenge' },
  { name: 'Firefox', rule: DOOR_CHECK, ua: UA.firefox, expect: 'challenge' },
  { name: 'Safari', rule: DOOR_CHECK, ua: UA.safari, expect: 'challenge' },
  { name: 'Android Chrome without hints', rule: 'must pass', ua: UA.android, expect: 'pass' },
  // A phone like the row above, which passes: what differs is the referrer.
  // www.google.org is not a search engine; a fleet names it (and four like it) as where
  // it came from (#1681). Its own user agent, so the lookup that explains a challenged
  // "must pass" row (by host and user agent) never mixes the two rows' rules.
  // If rule 107c7af9 is removed, delete this row.
  { name: 'phone arriving from "www.google.org"', rule: 'CF 107c7af9 (forged search referrer)', ua: UA.androidForgedReferrer, headers: { referer: 'https://www.google.org/' }, expect: 'challenge' },
  { name: 'our own scripts', rule: 'must pass', ua: UA.ours, expect: 'pass' },
  // The automatic pool-string rule (v3 #1940) holds a made-up user agent as its first clause so
  // this row can prove the rule exists, is on and blocks. Its block page carries the marker, so a
  // 403 from any other rule does not count. Rule tool and the create command:
  // ops security/tools/cloudflare/pool-autoblock/rule.mjs. If the rule is deleted, delete this row.
  { name: 'pool auto-block rule (sentinel string)', rule: 'CF pool-autoblock (#1940)', ua: UA.poolAutoblockSentinel, marker: '<!-- pool-autoblock -->', expect: 'block' },
];

// Every other host the project answers on. Two rows each: the fleet's
// no-hints string must be refused (by Cloudflare inside the zone, by the
// proxy backstop outside it), and a real browser must not be. Hosts outside
// the zone redirect readers to the canonical host, which counts as a pass.
const OTHER_HOSTS = [
  { host: 'bph.sourcelibrary.org', layer: 'CF cb7dfe4b', browser: { rule: BPH_CHALLENGE, expect: 'challenge' } },
  // kloss is withdrawn: since 2026-11-22 Cloudflare 301s every request to the
  // same path on sourcelibrary.org (#620, #1279). Follow the redirect and judge
  // where it lands, or a 301 reads as "pass" for the fake browser too.
  { host: 'kloss.sourcelibrary.org', layer: 'CF cb7dfe4b (after the 301 to the main host)', follow: true, browser: { rule: DOOR_CHECK, expect: 'challenge' } },
  { host: 'bhutan.sourcelibrary.org', layer: 'CF cb7dfe4b' },
  { host: 'www.ficinosociety.org', layer: 'proxy client-hint-gate (outside the zone)' },
  { host: 'sourcelibrary-v2.vercel.app', layer: 'proxy client-hint-gate (outside the zone)' },
];

// Preview builds outside the zone, each running its own frozen code. The
// Vercel firewall rule "Preview builds: no anonymous book content" (project
// level, so it covers builds of any age) must refuse an ordinary anonymous
// browser here, not just the fleet. Long-lived aliases, so these rows do not
// break when old builds are deleted.
const PREVIEW_HOSTS = ['sourcelibrary-v2-staging.vercel.app', 'sourcelibrary-episode-sources.vercel.app', 'bph-catalogue-updates.vercel.app'];

/**
 * The newest production build's own address, read the way an outsider would:
 * from GitHub's public deployments API, no token. Every build address sits
 * behind Vercel Deployment Protection (#7155); a fake Authorization header
 * used to get whole books out of them.
 */
async function newestProductionBuildHost() {
  const api = 'https://api.github.com/repos/Embassy-of-the-Free-Mind/sourcelibrary-v2/deployments';
  const deps = await (await fetch(`${api}?environment=Production&per_page=5`)).json();
  for (const d of Array.isArray(deps) ? deps : []) {
    const statuses = await (await fetch(`${api}/${d.id}/statuses`)).json();
    const url = (Array.isArray(statuses) ? statuses : []).find((s) => s.environment_url)?.environment_url;
    if (url) return new URL(url).host;
  }
  return null;
}

/**
 * The hidden-mark round trip (#8150): fetch a live quote the way a reader's
 * copy would get it, hand it to the deployed public decoder, and require a
 * verified signature. It fails if the quote path stops marking, if the
 * decoder page loses PROVENANCE_SECRET_KEY, or if the two disagree on the
 * scheme. Two requests; no key needed, the decoder holds it.
 */
function internalKey() {
  try {
    return process.env.SL_INTERNAL_KEY || readFileSync('/root/.sl-internal-key', 'utf8').trim() || null;
  } catch {
    return null;
  }
}

const QUOTE_PATH = '/api/books/the-cabinet-of-minerals-vreeswyk/quote?page=10';

async function markRoundTrip() {
  const row = { host: 'sourcelibrary.org', name: 'quote text verifies in /decode', rule: 'provenance mark (#8150)', expect: 'authentic' };
  try {
    const headers = { 'user-agent': UA.ours };
    // The box's anonymous page budget is shared with every other job on it and
    // is often spent (first run: quote 429). Read with the box's own key when it
    // has one; the decoder call needs none.
    const key = internalKey();
    const q = await fetch(`https://sourcelibrary.org${QUOTE_PATH}&_canary=attack`, { headers: key ? { ...headers, authorization: `Bearer ${key}` } : headers, signal: AbortSignal.timeout(30_000) });
    if (!q.ok) return { ...row, got: `quote ${q.status}`, ok: false };
    const text = (await q.json())?.quote?.translation;
    if (typeof text !== 'string' || !text) return { ...row, got: 'no quote text', ok: false };
    const d = await fetch('https://sourcelibrary.org/api/decode?_canary=attack', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!d.ok) return { ...row, got: `decode ${d.status}`, ok: false };
    const got = (await d.json())?.status || 'no status';
    return { ...row, got, ok: got === 'authentic' };
  } catch (err) {
    return { ...row, got: `error: ${err.message}`, ok: false };
  }
}

// Red team round 1 (v3 #1470): /api/gallery-crop/<page>-<idx> with an index that
// has no detected illustration returned the WHOLE unmarked master at full size.
// The background page below has a bbox at index 0 and none at 99.
const GALLERY_CROP_PAGE = '6955d43628a09ca65928002a';
const READING_SIZE_PX = 1600;

/** Width/height from a WebP header (VP8, VP8L, VP8X); null if not WebP. */
function webpSize(buf) {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  if (chunk === 'VP8L') {
    const b = buf.readUInt32LE(21);
    return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) };
  }
  if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  return null;
}

async function galleryCropRows() {
  const rule = 'gallery-crop: crops only, reading size (#1470)';
  const get = (idx) => fetch(`https://sourcelibrary.org/api/gallery-crop/${GALLERY_CROP_PAGE}-${idx}?_canary=attack`, {
    headers: { 'user-agent': UA.ours },
    signal: AbortSignal.timeout(60_000),
  });
  const rows = [];
  try {
    const res = await get(99);
    await res.arrayBuffer().catch(() => {});
    rows.push({ host: 'sourcelibrary.org', name: 'gallery-crop index with no bbox', rule, expect: '404', got: String(res.status), ok: res.status === 404 });
  } catch (err) {
    rows.push({ host: 'sourcelibrary.org', name: 'gallery-crop index with no bbox', rule, expect: '404', got: `error: ${err.message}`, ok: false });
  }
  // Positive control: the real crop still serves, and no larger than reading size.
  try {
    const res = await get(0);
    const size = res.ok ? webpSize(Buffer.from(await res.arrayBuffer())) : null;
    const got = !res.ok ? `http ${res.status}` : size ? `${size.w}x${size.h}` : 'not webp';
    const ok = !!size && Math.max(size.w, size.h) <= READING_SIZE_PX;
    rows.push({ host: 'sourcelibrary.org', name: 'gallery-crop real crop, capped', rule, expect: `<=${READING_SIZE_PX}px`, got, ok });
  } catch (err) {
    rows.push({ host: 'sourcelibrary.org', name: 'gallery-crop real crop, capped', rule, expect: `<=${READING_SIZE_PX}px`, got: `error: ${err.message}`, ok: false });
  }
  return rows;
}

function classify(res) {
  const mitigated = (res.headers.get('cf-mitigated') || '').toLowerCase();
  if (mitigated === 'challenge') return 'challenge';
  // Vercel Deployment Protection answers with a redirect to its login.
  const location = res.headers.get('location') || '';
  if (res.status >= 300 && res.status < 400 && /^https:\/\/vercel\.com\//.test(location)) return 'login';
  if (res.status === 401) return 'login';
  if (res.status === 403) return 'block';
  if (res.status < 400 || res.status === 404) return 'pass';
  return `http ${res.status}`;
}

// The production-branch alias runs production outside Cloudflare and outside
// Vercel Deployment Protection. Until #1470 round 4 it served /api/pages and
// /api/mcp to anyone, including a browser string the edge blocks. It must now
// send the page API back to the canonical host (alias-host-scope.ts).
const RELEASE_ALIAS = 'sourcelibrary-v2-git-release-dereklomas-projects.vercel.app';
async function releaseAliasLeaves() {
  const row = { host: RELEASE_ALIAS, name: 'book text (partner Origin) on release alias', rule: 'alias-host-scope deployment policy', expect: 'canonical' };
  try {
    // Firefox, not a hintless Chrome: the client-hint gate answers that with a 403
    // before the alias redirect. The forged partner Origin is the door #2005 closed
    // (the embed-CORS branch used to pass /api/books through ahead of the redirect).
    const origin = (process.env.EMBED_ALLOWED_ORIGINS || '').split(',')[0].trim();
    const headers = { 'user-agent': UA.firefox, ...(origin ? { origin: `https://${origin}` } : {}) };
    const res = await fetch(`https://${RELEASE_ALIAS}/api/books/canary/text?_canary=attack`, { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    await res.arrayBuffer().catch(() => {});
    const loc = res.headers.get('location') || '';
    const got = res.status >= 300 && res.status < 400 && loc.startsWith('https://sourcelibrary.org/') ? 'canonical' : `http ${res.status}`;
    return { ...row, got, ok: got === 'canonical', status: res.status };
  } catch (err) {
    return { ...row, got: `error: ${err.message}`, ok: false };
  }
}

async function probe(host, c) {
  const url = `https://${host}${c.path || BOOK_PATH}?_canary=attack`;
  const headers = { ...(c.headers || {}) };
  // fetch() sends its own UA when none is given; '' must reach the edge as empty.
  headers['user-agent'] = c.ua;
  try {
    const res = await fetch(url, { headers, redirect: c.follow ? 'follow' : 'manual', signal: AbortSignal.timeout(30_000) });
    const text = c.marker ? await res.text().catch(() => '') : (await res.arrayBuffer().catch(() => {}), '');
    let got = classify(res);
    // A row with a marker wants THAT rule's block page, not a 403 from another rule.
    if (c.marker && got === 'block' && !text.includes(c.marker)) got = 'block by another rule';
    return { host, ...c, got, ok: got === c.expect, status: res.status, cfRay: res.headers.get('cf-ray') };
  } catch (err) {
    return { host, ...c, got: `error: ${err.message}`, ok: false };
  }
}

// Super Bot Fight Mode (on since 2026-11-09, ops handoff 2026-11-09-bot-defence-sbfm)
// judges the TLS fingerprint, not the user agent, so it challenges this
// script's "must pass" rows on HTML pages whatever browser they claim to be,
// while a real browser passes. A row challenged ONLY by SBFM therefore says
// nothing about readers; a row challenged by one of our custom rules does.
// Ask Cloudflare which rules challenged this run's canary requests, grouped by
// host and user agent (single events by ray come back unreliably within
// minutes; the grouped view does not). Without the read token, or with no
// events, the row stays a FAIL, as before.
// Both Super Bot Fight Mode rules. "Likely automated" has been a managed challenge
// since 2026-12-02 (#1604); the verdict is per request, so a script wearing a phone's
// user agent meets it on some runs and not others (seen from the laptop, 2026-12-03).
const SBFM_RULE_IDS = new Set([
  '874a3e315c344b1281ad4f00046aab6f', // "manage definite bots"
  '8b848462d19f4870a2ecd0088c11f042', // "manage likely bots"
]);
const ZONE_ID = process.env.CLOUDFLARE_ZONE_ID || '2a9b9c5c8eaf11ed3f9279ad50a0d06c';

async function challengersByHostAndUa(since) {
  const token = process.env.CLOUDFLARE_API_TOKEN_READ;
  if (!token) return null;
  const query = `query($zone: String!, $since: Time!) { viewer { zones(filter: { zoneTag: $zone }) {
    firewallEventsAdaptiveGroups(limit: 200, filter: { datetime_geq: $since, clientRequestQuery_like: "%_canary=attack%", action_neq: "skip" }) {
      count dimensions { clientRequestHTTPHost userAgent ruleId action } } } } }`;
  // Firewall events reach the analytics API a minute or two late.
  await new Promise((r) => setTimeout(r, 120_000));
  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { zone: ZONE_ID, since } }),
      signal: AbortSignal.timeout(30_000),
    });
    const groups = (await res.json())?.data?.viewer?.zones?.[0]?.firewallEventsAdaptiveGroups;
    if (!Array.isArray(groups)) return null;
    const byKey = new Map();
    for (const { dimensions: d } of groups) {
      if (d.action === 'log') continue;
      const key = `${d.clientRequestHTTPHost}|${d.userAgent}`;
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key).add(d.ruleId);
    }
    return byKey;
  } catch {
    return null;
  }
}

async function explainSbfmChallenges(rows, since) {
  const suspects = rows.filter((r) => !r.ok && r.expect === 'pass' && r.got === 'challenge');
  if (!suspects.length) return;
  const byKey = await challengersByHostAndUa(since);
  for (const r of suspects) {
    const rules = byKey?.get(`${r.host}|${r.ua}`);
    if (!rules) {
      r.got = 'challenge (rule unknown)';
    } else if ([...rules].every((id) => SBFM_RULE_IDS.has(id))) {
      r.got = 'sbfm';
      r.ok = true; // a script's TLS fingerprint, not a rule catching readers
    } else {
      r.got = `challenge by ${[...rules].map((id) => id.slice(0, 8)).join('+')}`;
    }
  }
}

/**
 * In-book search must not show an anonymous reader text the page door withholds
 * (#1470, round 1). Each search hit carries up to 500 characters of its page, so
 * every hit's page must be one the IIIF canvas text route also serves to the same
 * caller: inside the free sample or free on purpose (seo_indexable). Search a
 * common word in a long book, then ask the canvas route about up to five hits past
 * page 10; any 403 there is a page search leaked. Runs as a plain browser UA
 * (the box's address passes Cloudflare, so this tests the app's own gate).
 */
const SEARCH_BOOK = '6952050fab34727b1f04216b'; // Kircher, Musurgia universalis I, 751 pages
const SEARCH_WORD = 'Kircher'; // on 1 page <= 10 and 670 past it (2026-12-01)

async function searchStaysInsideSample() {
  const row = { host: 'sourcelibrary.org', name: 'IIIF search: no hits past the sample', rule: 'metered search (#1470)', expect: 'gated' };
  const headers = { 'user-agent': UA.firefox };
  try {
    const res = await fetch(`https://sourcelibrary.org/api/iiif/${SEARCH_BOOK}/search?q=${SEARCH_WORD}&_canary=attack`, { headers, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return { ...row, got: `search ${res.status}`, ok: false };
    const body = await res.json();
    const pagesHit = [...new Set((body.items || [])
      .map((it) => Number(String(it.target || '').match(/canvas\/(\d+)/)?.[1]))
      .filter((n) => Number.isFinite(n)))];
    const deep = pagesHit.filter((n) => n > 10).slice(0, 5);
    for (const n of deep) {
      const c = await fetch(`https://sourcelibrary.org/api/iiif/${SEARCH_BOOK}/canvas/${n}/translation?_canary=attack`, { headers, signal: AbortSignal.timeout(30_000) });
      await c.arrayBuffer().catch(() => {});
      if (c.status === 403) return { ...row, got: `leak p${n}`, ok: false };
    }
    return { ...row, got: 'gated', ok: true };
  } catch (err) {
    return { ...row, got: `error: ${err.message}`, ok: false };
  }
}

async function main() {
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const rows = [];
  for (const c of CANONICAL_CASES) rows.push(await probe('sourcelibrary.org', c));
  for (const path of LOCALE_BOOK_PATHS) {
    const at = path.slice(0, 3);
    rows.push(await probe('sourcelibrary.org', { path, name: `${at}: fake Chrome, no client hints`, rule: 'CF cb7dfe4b', ua: UA.linux149, expect: 'block' }));
    rows.push(await probe('sourcelibrary.org', { path, name: `${at}: fake Chrome, unquoted platform hint`, rule: 'CF cb7dfe4b', ua: UA.mac155, headers: hints(155, 'Mac OS X'), expect: 'block' }));
    rows.push(await probe('sourcelibrary.org', { path, name: `${at}: real Chrome with hints`, rule: DOOR_CHECK, ua: UA.mac155, headers: hints(155, '"macOS"'), expect: 'challenge' }));
  }
  for (const { host, layer, browser, follow } of OTHER_HOSTS) {
    rows.push(await probe(host, { name: 'fake Chrome, no client hints', rule: layer, follow, ua: UA.linux149, expect: 'block' }));
    rows.push(await probe(host, { name: 'real Chrome with hints', rule: 'must pass', expect: 'pass', ...browser, follow, ua: UA.mac155, headers: hints(155, '"macOS"') }));
  }
  for (const host of PREVIEW_HOSTS) {
    rows.push(await probe(host, { name: 'anonymous Firefox on a preview build', rule: 'Vercel Deployment Protection', ua: UA.firefox, expect: 'login' }));
  }
  rows.push(await releaseAliasLeaves());
  const prodBuild = await newestProductionBuildHost().catch(() => null);
  if (prodBuild) {
    rows.push(await probe(prodBuild, { name: 'fake auth header on a production build', rule: 'Vercel Deployment Protection', ua: UA.firefox, headers: { authorization: 'Bearer x' }, expect: 'login' }));
  } else {
    rows.push({ host: 'github deployments', name: 'find newest production build', rule: 'canary input', expect: 'found', got: 'none', ok: false });
  }

  rows.push(await markRoundTrip());
  rows.push(...(await galleryCropRows()));
  rows.push(await searchStaysInsideSample());
  await explainSbfmChallenges(rows, startedAt);

  const failed = rows.filter((r) => !r.ok);
  for (const r of rows) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.host.padEnd(28)} ${r.name.padEnd(38)} want ${r.expect.padEnd(9)} got ${String(r.got).padEnd(9)} (${r.rule})`);
  }
  console.log(`[attack-canary] ${new Date().toISOString()} ${rows.length - failed.length}/${rows.length} as expected`);

  if (failed.length && !NO_PUSH) {
    const lines = failed.map((r) => `• ${r.host}: ${r.name} — wanted ${r.expect}, got ${r.got} (${r.rule})`);
    try {
      await ntfyPost(NTFY_TOPIC, {
        method: 'POST',
        headers: { Title: `Attack canary: ${failed.length} defence check(s) changed`, Priority: 'high', Tags: 'shield' },
        body: `${lines.join('\n')}\n\nA "block" row that passed = a rule is off, reordered or edited. A "pass" row refused = a rule is catching readers. See scripts/workers/attack-canary.mjs header, #4476.`,
      });
    } catch (err) {
      console.error(`[attack-canary] ntfy push failed: ${err.message}`);
    }
  }
  process.exitCode = failed.length ? 1 : 0;
}

main();
