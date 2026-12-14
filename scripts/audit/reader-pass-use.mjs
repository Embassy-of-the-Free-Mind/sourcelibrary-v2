#!/usr/bin/env node
/**
 * Reader passes used to evade the door check (v3 #1935, #2020).
 *
 * The reader pass (src/lib/reader-pass.ts) lets a browser that has been reading skip
 * Cloudflare's door check on book pages. It is bound to the reader's network (ASN): the
 * web-origin Worker refuses a pass on any other network. The Worker records one point per
 * book-page request that carries an sl_reader cookie (recordPassSighting, dataset
 * sl_reader_pass): blob1 pass id ("-" for a malformed cookie), blob2 the request's ASN,
 * blob3 country, blob4 colo, blob5 verdict ok|copied|malformed, blob6 book slug, blob7 the
 * pass's issue time (unix seconds). This reads the last 24 hours and flags:
 *   - a pass that loaded more than PAGES_LIMIT pages (a person reads tens, a scraper thousands);
 *   - a pass seen from NETWORKS_LIMIT or more networks (copies are being replayed; the Worker
 *     refused them, but the holder is the source);
 *   - a pass that opened more than BOOKS_LIMIT different books (a sweep, not reading);
 *   - a pass used from a cloud or hosting network (HOSTING_ASNS): people read from home,
 *     office, campus and phone networks, scrapers from rented servers. Some of these networks
 *     (M247, Datacamp) also carry consumer VPNs, so this flag means "look", not "bot";
 *   - a network that earned BURST_LIMIT or more passes within one hour (a farm of browsers,
 *     each earning its own pass to stay under the per-pass limits);
 *   - REFUSED_LIMIT or more refused requests in the day (copied or malformed passes: someone
 *     is probing).
 * Each finding pages ntfy once (state file), with the command that cancels a pass.
 *
 * PRIOR ART: scripts/audit/web-origin-fallbacks.mjs (reads the Worker's other dataset with
 * the same SQL API; its sql() is reused here) and scripts/audit/crawler-verdicts.mjs (judges
 * crawlers by user agent, not by cookie). Neither looks at the pass.
 *
 * Usage: node --env-file=.env.production.local scripts/audit/reader-pass-use.mjs [--apply]
 *   Without --apply it prints and pages no one. Env: CF_ANALYTICS_TOKEN, CLOUDFLARE_ACCOUNT_ID
 *   (or R2_ACCOUNT_ID), READER_PASS_USE_STATE (default /var/lib/sourcelibrary/reader-pass-use.json),
 *   NTFY_URL through ntfyPost.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sql } from './web-origin-fallbacks.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';

export const PAGES_LIMIT = 2000;
export const NETWORKS_LIMIT = 3;
export const BOOKS_LIMIT = 200;
export const BURST_LIMIT = 10;
export const REFUSED_LIMIT = 50;
const STATE_FILE = process.env.READER_PASS_USE_STATE || '/var/lib/sourcelibrary/reader-pass-use.json';

/**
 * Cloud and hosting networks. Owner names checked 2026-12-09 with
 * `whois -h whois.cymru.com " -v AS<n>"`; add a network the same way, with its owner.
 */
export const HOSTING_ASNS = {
  16509: 'Amazon', 14618: 'Amazon', 15169: 'Google', 396982: 'Google Cloud', 8075: 'Microsoft',
  24940: 'Hetzner', 213230: 'Hetzner Cloud', 16276: 'OVH', 14061: 'DigitalOcean', 63949: 'Akamai/Linode',
  20473: 'Vultr', 31898: 'Oracle Cloud', 45102: 'Alibaba', 132203: 'Tencent', 51167: 'Contabo',
  40021: 'Contabo', 12876: 'Scaleway', 60781: 'Leaseweb', 9009: 'M247 (also VPNs)',
  212238: 'Datacamp (also VPNs)', 36352: 'ColoCrossing', 46606: 'Unified Layer', 62240: 'Clouvider',
};

export const QUERY = `SELECT blob1 AS id, blob2 AS asn, blob5 AS verdict, blob6 AS book, blob7 AS issued, SUM(_sample_interval) AS pages
FROM sl_reader_pass
WHERE timestamp > NOW() - INTERVAL '1' DAY
GROUP BY id, asn, verdict, book, issued
FORMAT JSON`;

const isPassId = (id) => /^[0-9a-f]{16}$/.test(String(id));
const refused = (r) => r.verdict === 'copied' || r.verdict === 'malformed';
const hosting = (asn) => HOSTING_ASNS[Number(asn)];

/** Rows → one entry per pass, with its total, networks and books; flagged ones first. Pure. */
export function judge(rows, { pagesLimit = PAGES_LIMIT, networksLimit = NETWORKS_LIMIT, booksLimit = BOOKS_LIMIT } = {}) {
  const byPass = new Map();
  for (const r of rows) {
    if (!isPassId(r.id)) continue;
    const p = byPass.get(r.id) ?? { id: r.id, pages: 0, networks: new Set(), books: new Set(), home: new Set() };
    p.pages += Number(r.pages) || 0;
    if (r.asn) p.networks.add(String(r.asn));
    if (r.book) p.books.add(String(r.book));
    // the network the pass is actually used on (a refused copy elsewhere says nothing about the holder's)
    if (r.asn && !refused(r)) p.home.add(String(r.asn));
    byPass.set(r.id, p);
  }
  return [...byPass.values()]
    .map((p) => {
      const why = [];
      if (p.pages > pagesLimit) why.push(`${Math.round(p.pages)} pages in 24 h`);
      if (p.networks.size >= networksLimit) why.push(`${p.networks.size} networks (${[...p.networks].slice(0, 6).join(', ')})`);
      if (p.books.size > booksLimit) why.push(`${p.books.size} different books in 24 h`);
      const cloud = [...p.home].filter(hosting);
      if (cloud.length) why.push(`used from a hosting network: ${cloud.map((a) => `AS${a} ${hosting(a)}`).join(', ')}`);
      return { id: p.id, pages: Math.round(p.pages), networks: p.networks.size, books: p.books.size, why };
    })
    .sort((a, b) => b.why.length - a.why.length || b.pages - a.pages);
}

/** Networks where BURST_LIMIT or more passes were issued within one hour. Pure. */
export function bursts(rows, { burstLimit = BURST_LIMIT } = {}) {
  const issuedByAsn = new Map();
  for (const r of rows) {
    const t = Number(r.issued);
    if (!isPassId(r.id) || refused(r) || !r.asn || !Number.isFinite(t) || t <= 0) continue;
    const m = issuedByAsn.get(String(r.asn)) ?? new Map();
    m.set(r.id, t);
    issuedByAsn.set(String(r.asn), m);
  }
  const out = [];
  for (const [asn, m] of issuedByAsn) {
    const times = [...m.values()].sort((a, b) => a - b);
    let best = { count: 0, from: 0 };
    for (let i = 0, j = 0; j < times.length; j++) {
      while (times[j] - times[i] > 3600) i++;
      if (j - i + 1 > best.count) best = { count: j - i + 1, from: times[i] };
    }
    if (best.count >= burstLimit) out.push({ asn, passes: best.count, from: best.from, total: times.length });
  }
  return out.sort((a, b) => b.passes - a.passes);
}

/** Refused requests (copied or malformed passes) in the window, by verdict and network. Pure. */
export function refusals(rows) {
  const byVerdict = {};
  const byAsn = new Map();
  let total = 0;
  for (const r of rows) {
    if (!refused(r)) continue;
    const n = Number(r.pages) || 0;
    total += n;
    byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + n;
    byAsn.set(String(r.asn || '?'), (byAsn.get(String(r.asn || '?')) ?? 0) + n);
  }
  const top = [...byAsn].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, n]) => `AS${a} ${Math.round(n)}`);
  return { total: Math.round(total), byVerdict, top };
}

/** Everything worth a page, each with a key the state file remembers so it pages once. Pure. */
export function findings(rows) {
  const out = [];
  for (const p of judge(rows).filter((x) => x.why.length)) {
    out.push({
      key: p.id,
      title: `Reader pass looks misused: ${p.id}`,
      body: `Pass ${p.id}: ${p.why.join('; ')}. A reader loads tens of pages a day from one home, office or phone network. Cancel this one pass: ops security/tools/cloudflare/book-door-check.mjs revoke ${p.id} (then apply). Rotating READER_PASS_SECRET cancels every pass. #1935`,
    });
  }
  for (const b of bursts(rows)) {
    const hour = new Date(b.from * 1000).toISOString().slice(0, 13);
    out.push({
      key: `burst:${b.asn}`,
      cooldown: true,
      title: `Reader passes in a burst: ${b.passes} from AS${b.asn} in one hour`,
      body: `${b.passes} passes were earned from network AS${b.asn}${hosting(b.asn) ? ` (${hosting(b.asn)})` : ''} within one hour from ${hour}:00 UTC (${b.total} seen from it in 24 h). Many browsers each earning a pass stay under the per-pass limits. Their ids: node scripts/audit/reader-pass-use.mjs, then revoke each with ops book-door-check.mjs revoke <id>. #1935`,
    });
  }
  const r = refusals(rows);
  if (r.total >= REFUSED_LIMIT) {
    out.push({
      key: 'refused',
      cooldown: true,
      title: `Reader pass: ${r.total} refused requests in 24 h`,
      body: `The Worker refused ${r.total} book-page requests carrying a copied or malformed pass (${Object.entries(r.byVerdict).map(([v, n]) => `${v} ${Math.round(n)}`).join(', ')}); top networks: ${r.top.join(', ')}. Someone is probing the pass; nothing got through. If one network dominates, consider a door-check rule for it. #1935`,
    });
  }
  // network-wide findings first: they are fewer and say more than any one pass
  return [...out.filter((f) => f.cooldown), ...out.filter((f) => !f.cooldown)];
}

export const MAX_PAGES_PER_RUN = 5;
const DAY_MS = 86_400_000;

/**
 * What to page this run, given what was paged before. A pass pages once ever; a burst or the
 * refusal count at most once a day. At most MAX_PAGES_PER_RUN pages: the rest collapse into one
 * summary (at most once a day). The cap matters because the Worker cannot check signatures,
 * so anyone already past the door check can invent pass ids by the thousand. Pure.
 */
export function toSend(found, paged, now = new Date(), max = MAX_PAGES_PER_RUN) {
  const fresh = found.filter((f) => {
    const last = paged[f.key];
    if (!last) return true;
    return f.cooldown && now.getTime() - Date.parse(last) >= DAY_MS;
  });
  if (fresh.length <= max) return fresh;
  const kept = fresh.slice(0, max - 1);
  const rest = fresh.slice(max - 1);
  const lastSummary = paged.summary;
  if (lastSummary && now.getTime() - Date.parse(lastSummary) < DAY_MS) return kept;
  return [
    ...kept,
    {
      key: 'summary',
      cooldown: true,
      title: `Reader pass: ${rest.length} more findings`,
      body: `${rest.length} more reader-pass findings this run (${rest.slice(0, 8).map((f) => f.key).join(', ')}${rest.length > 8 ? ', ...' : ''}). Full list: node scripts/audit/reader-pass-use.mjs on main. Very many at once usually means invented pass ids on pages the visitor was already let into: harmless to the door, noisy here. #1935`,
      covers: rest.map((f) => f.key),
    },
  ];
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { paged: {} };
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { missing, rows } = await sql(QUERY);
  if (missing) {
    console.log('sl_reader_pass has no points yet (the Worker has not seen a pass): nothing to judge');
    return;
  }
  const passes = judge(rows);
  const found = findings(rows);
  const r = refusals(rows);
  console.log(`${new Date().toISOString()} passes seen in 24 h: ${passes.length}, pages: ${passes.reduce((s, p) => s + p.pages, 0)}, refused requests: ${r.total}, findings: ${found.length}`);
  for (const p of passes.slice(0, 10)) console.log(`  ${p.id} ${p.pages} pages, ${p.books} book(s), ${p.networks} network(s)${p.why.length ? ' FLAGGED: ' + p.why.join('; ') : ''}`);
  for (const f of found.filter((x) => !/^[0-9a-f]{16}$/.test(x.key))) console.log(`  ${f.title}`);
  if (!apply) return;

  const state = readState();
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  for (const f of toSend(found, state.paged)) {
    try {
      await ntfyPost(null, { headers: { Title: f.title, Priority: 'default', Tags: 'reader-pass' }, body: f.body }, { src: 'reader-pass-use' });
    } catch (e) {
      console.error(`ntfy failed: ${e.message}`); // not marked: the next run tries again
      continue;
    }
    // Saved after every page, so a run cut short by its timeout never re-sends what went out.
    // A summary also marks the findings it covers, so they do not page one by one next hour.
    const now = new Date().toISOString();
    for (const key of [f.key, ...(f.covers ?? [])]) state.paged[key] = now;
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  }
}

if (process.argv[1] && process.argv[1].endsWith('reader-pass-use.mjs')) {
  main().catch((e) => {
    console.error(`reader-pass-use: ${e.message}`);
    process.exit(1);
  });
}
