#!/usr/bin/env node
/**
 * web-origin-bot-parity — what a search engine reads on a book page, from a web box and from
 * Vercel, side by side (#1314 step 2). Before any crawler is sent to a box (BOT_PERCENT in
 * workers/web-origin), the box page must match Vercel's on what search reads.
 *
 * PRIOR ART: infrastructure/web-box/stage0-check.mjs checks a box page on the box's loopback
 * (assets under /_box, redirects, the secret) but never compares it with Vercel's, and sends no
 * crawler's User-Agent; scripts/audit/web-origin-fallbacks.mjs sends one staff canary and reads
 * only the status and X-SL-Origin. Neither reads canonical, robots, hreflang or JSON-LD.
 *
 * How: each path is fetched twice through the live Worker on https://sourcelibrary.org, with
 * Googlebot's User-Agent and the same unique query on both:
 *   vercel  no cookie: the Worker keeps a bot on Vercel (decide() → `bot`), untouched;
 *   box     the staff cookie (WEB_ORIGIN_STAFF_TOKEN): staff wins over the bot check in decide(),
 *           so a box renders the page for Googlebot's User-Agent.
 * Both carry the operator pass (SL_EDGE_OPERATOR_PASS) so the edge's bot rules let a Googlebot
 * name from a non-Google address through to the Worker (a forged Googlebot is otherwise not
 * skipped). The value is never printed. A row whose box answer lacks `X-SL-Origin: box`, or
 * whose Vercel answer carries any X-SL-Origin, is marked invalid: it did not compare the two.
 *
 * Compared (what an indexer reads): status, Location (the unique query removed), X-Robots-Tag,
 * <title>, rel=canonical, meta robots / googlebot, hreflang alternates, JSON-LD (parsed, keys
 * sorted), meta description, og:url, the first <h1>, and the visible text length (box/Vercel).
 * Also counted, not compared: asset URLs under /_box/_next vs /_next.
 *
 * Usage (on the main box, which holds both values):
 *   node --env-file=.env.production.local scripts/audit/web-origin-bot-parity.mjs [--json out.json] <path>…
 * Prints a markdown table, then one block per differing field. Exit 0 all match, 1 any differ,
 * 2 could not compare (missing env, or an invalid row).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** PARITY_SAVE_DIR: keep each answer's HTML, gzipped, to read by eye. */
function save(dir, path, side, html) {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${path.replace(/[^a-z0-9]+/gi, '_').slice(0, 80)}.${side}.html.gz`);
  writeFileSync(f, gzipSync(html));
  return f;
}

export const ORIGIN = 'https://sourcelibrary.org';
export const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const PASS_SHAPE = /^[0-9a-f]{64}$/;
const GAP_MS = 1500; // the crawl brake is 60 /book loads a minute per address; stay far under it

const decode = (s) =>
  String(s ?? '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();

/** Attributes of one tag as a map (lower-case names). */
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return out;
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

/**
 * The parts of a page an indexer reads. Pure. Each is read from <head> only, as a crawler that
 * does not run JavaScript reads it (Next 16 streams metadata into <body> for any crawler outside
 * its HTML-limited list, Googlebot included, on a render that is not a cached copy), and
 * `in_body` lists the fields found only after </head>.
 */
export function seoFields(html, headers = new Headers()) {
  const cut = html.search(/<\/head>/i);
  const head = cut >= 0 ? html.slice(0, cut) : html;
  const inHead = headFields(head, headers);
  const whole = headFields(html, headers);
  const in_body = ['title', 'canonical', 'robots', 'hreflang', 'jsonld', 'description', 'og_url'].filter((k) => !inHead[k] && whole[k]);
  const body = (/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html) ?? [])[1] ?? '';
  const text = decode(body.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))(?:\?[^"]*)?"/g)].map((m) => m[1]);
  return {
    ...inHead,
    in_body: in_body.join(' '),
    h1: decode(((/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html) ?? [])[1] ?? '').replace(/<[^>]+>/g, ' ')),
    textLength: text.length,
    boxAssets: assets.filter((a) => a.startsWith('/_box/_next/')).length,
    bareAssets: assets.filter((a) => a.startsWith('/_next/')).length,
  };
}

/** The head fields of one stretch of HTML. */
function headFields(html, headers) {
  const tags = [...html.matchAll(/<(meta|link)\b[^>]*>/gi)].map((m) => ({ name: m[1].toLowerCase(), a: attrs(m[0]) }));
  const meta = (key) =>
    tags.filter((t) => t.name === 'meta' && (t.a.name ?? t.a.property ?? '').toLowerCase() === key).map((t) => t.a.content ?? '').join(' | ');
  const canon = tags.filter((t) => t.name === 'link' && (t.a.rel ?? '').toLowerCase().split(/\s+/).includes('canonical')).map((t) => t.a.href);
  const hreflang = tags
    .filter((t) => t.name === 'link' && (t.a.rel ?? '').toLowerCase() === 'alternate' && t.a.hreflang)
    .map((t) => `${t.a.hreflang}=${t.a.href}`)
    .sort();
  const jsonld = [];
  for (const m of html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      jsonld.push(JSON.stringify(sortKeys(JSON.parse(m[1]))));
    } catch {
      jsonld.push(`unparsable:${m[1].length}`);
    }
  }
  jsonld.sort();
  const title = decode((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html) ?? [])[1] ?? '');
  return {
    x_robots_tag: headers.get('x-robots-tag') ?? '',
    title,
    canonical: canon.join(' | '),
    robots: meta('robots'),
    googlebot: meta('googlebot'),
    hreflang: hreflang.join(' '),
    jsonld: jsonld.join('\n'),
    description: meta('description'),
    og_url: meta('og:url'),
  };
}

/** Fields that must be equal for search to read the same page. textLength is judged apart (within 2%). */
export const COMPARED = ['status', 'location', 'x_robots_tag', 'title', 'canonical', 'robots', 'googlebot', 'hreflang', 'jsonld', 'description', 'og_url', 'h1', 'in_body'];

export function stripQuery(location, key) {
  if (!location) return '';
  try {
    const u = new URL(location, ORIGIN);
    u.searchParams.delete(key);
    return u.toString();
  } catch {
    return location;
  }
}

/** Compare two answers' fields. Pure. Returns the list of differing field names. */
export function differences(a, b) {
  const diff = COMPARED.filter((k) => String(a[k] ?? '') !== String(b[k] ?? ''));
  const ta = a.textLength ?? 0;
  const tb = b.textLength ?? 0;
  if (Math.max(ta, tb) > 0 && Math.abs(ta - tb) / Math.max(ta, tb) > 0.02) diff.push('textLength');
  return diff;
}

async function fetchOne(path, { staff, pass, key, tag }) {
  const url = `${ORIGIN}${path}${path.includes('?') ? '&' : '?'}${key}=${tag}`;
  const headers = { 'user-agent': GOOGLEBOT_UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en' };
  if (pass) headers['x-sl-operator-pass'] = pass;
  if (staff) headers.cookie = `sl_box_staff=${staff}`;
  const t0 = Date.now();
  const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
  const html = await res.text();
  const ct = res.headers.get('content-type') ?? '';
  const fields = ct.includes('text/html') ? seoFields(html, res.headers) : { x_robots_tag: res.headers.get('x-robots-tag') ?? '' };
  return {
    status: res.status,
    location: stripQuery(res.headers.get('location'), key),
    origin: res.headers.get('x-sl-origin') ?? '',
    cfMitigated: res.headers.get('cf-mitigated') ?? '',
    // Was it a stored copy? Next streams metadata only on a fresh render.
    cached: ['cf-cache-status', 'x-vercel-cache', 'x-nextjs-cache', 'x-sl-edge-cache', 'age'].map((h) => `${h}=${res.headers.get(h) ?? '-'}`).join(' '),
    ms: Date.now() - t0,
    bytes: html.length,
    ...fields,
    ...(process.env.PARITY_SAVE_DIR ? { saved: save(process.env.PARITY_SAVE_DIR, path, staff ? 'box' : 'vercel', html) } : {}),
  };
}

const short = (v, n = 160) => {
  const s = String(v ?? '');
  return s.length > n ? `${s.slice(0, n)}… (${s.length} chars)` : s;
};

async function main() {
  const args = process.argv.slice(2);
  let jsonOut = null;
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') jsonOut = args[++i];
    else paths.push(args[i]);
  }
  const staff = process.env.WEB_ORIGIN_STAFF_TOKEN;
  const raw = process.env.SL_EDGE_OPERATOR_PASS || '';
  const pass = PASS_SHAPE.test(raw) ? raw : '';
  if (!staff || !pass || paths.length === 0) {
    console.error('needs WEB_ORIGIN_STAFF_TOKEN, SL_EDGE_OPERATOR_PASS (64 hex) and at least one /book path');
    process.exit(2);
  }
  const scrub = (t) => (raw ? String(t).split(raw).join('[operator pass]').split(staff).join('[staff]') : String(t));
  const key = 'sl_parity';
  const rows = [];
  for (const path of paths) {
    const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    let vercel, box, error = '';
    try {
      vercel = await fetchOne(path, { staff: null, pass, key, tag });
      await new Promise((r) => setTimeout(r, GAP_MS));
      box = await fetchOne(path, { staff, pass, key, tag });
      await new Promise((r) => setTimeout(r, GAP_MS));
    } catch (e) {
      error = scrub(e.message);
    }
    const invalid =
      error ? `fetch: ${error}`
      : box.origin !== 'box' ? `box answer has X-SL-Origin "${box.origin}" (status ${box.status}${box.cfMitigated ? `, cf-mitigated ${box.cfMitigated}` : ''})`
      : vercel.origin ? `Vercel answer has X-SL-Origin "${vercel.origin}"`
      : vercel.cfMitigated ? `Vercel answer challenged (${vercel.cfMitigated})`
      : '';
    const diff = invalid ? [] : differences(vercel, box);
    rows.push({ path, vercel, box, diff, invalid });
    console.error(`${path}: ${invalid || (diff.length ? `differs: ${diff.join(', ')}` : 'same')}`);
  }

  const yes = (b) => (b ? 'same' : '**differs**');
  console.log(`Googlebot UA, both origins through the live Worker, ${new Date().toISOString()}\n`);
  console.log('| # | Path | Status V / B | Canonical | Robots | hreflang | JSON-LD | Title | Only in body V / B | Text B/V | Assets B (/_box) | Verdict |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  rows.forEach((r, i) => {
    if (r.invalid) {
      console.log(`| ${i + 1} | \`${r.path}\` | | | | | | | | | | invalid: ${r.invalid} |`);
      return;
    }
    const d = new Set(r.diff);
    const ratio = r.vercel.textLength ? (r.box.textLength / r.vercel.textLength).toFixed(3) : '-';
    const st = `${r.vercel.status} / ${r.box.status}${r.vercel.location || r.box.location ? ' →' : ''}`;
    console.log(
      `| ${i + 1} | \`${r.path}\` | ${st}${d.has('status') || d.has('location') ? ' **differs**' : ''} | ${yes(!d.has('canonical'))} | ${yes(!d.has('robots') && !d.has('googlebot') && !d.has('x_robots_tag'))} | ${yes(!d.has('hreflang'))} | ${yes(!d.has('jsonld'))} | ${yes(!d.has('title'))} | ${r.vercel.in_body || '-'} / ${r.box.in_body || '-'} | ${ratio} | ${r.box.boxAssets ?? 0} (bare ${r.box.bareAssets ?? 0}) | ${r.diff.length ? `differs: ${r.diff.join(', ')}` : 'same'} |`,
    );
  });
  console.log('\nWas each answer a stored copy (headers):');
  rows.forEach((r, i) => r.vercel && console.log(`- ${i + 1} Vercel: ${r.vercel.cached} · box: ${r.box?.cached ?? '-'}`));
  const differing = rows.filter((r) => r.diff.length);
  for (const r of differing) {
    console.log(`\n**${r.path}**`);
    for (const k of r.diff) console.log(`- ${k}: Vercel \`${short(r.vercel[k])}\` · box \`${short(r.box[k])}\``);
  }
  if (jsonOut) writeFileSync(jsonOut, scrub(JSON.stringify(rows, null, 1)));
  process.exit(rows.some((r) => r.invalid) ? 2 : differing.length ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => {
  console.error(`web-origin-bot-parity could not run: ${e.message}`);
  process.exit(2);
});
