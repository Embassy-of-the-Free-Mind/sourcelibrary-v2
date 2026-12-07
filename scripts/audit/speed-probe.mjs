#!/usr/bin/env node
/**
 * Fixed speed probe (#896, part of #834): the same four requests, timed every 15 minutes from main, so moving
 * the web tier off Vercel can be judged like with like. Real-traffic medians move when the mix of callers
 * moves (book-detail medians rose on 23-24 Nov 2026 while nothing changed, because call volume fell to a
 * third, #346); this does not.
 *
 * The four, fixed here and never chosen at run time (public, finished, not about to change):
 *   book     /book/amphitheatre-of-anatomy-fludd                     Fludd, Anatomiae Amphitheatrum (1623), 344 pages
 *   reader   /book/amphitheatre-of-anatomy-fludd/page/<page 200>     a reader page deep in the same book
 *   search   /api/search?q=hermes trismegistus&limit=20              one site search
 *   mcp      POST /api/mcp tools/call get_book {book_id: <slug>}     one MCP call
 * Each is made twice, one at a time: `cached` as a reader gets it (the edge cache may answer), then `origin`
 * with a fresh `_probe=` query so no edge cache key matches and the request reaches the origin. What the origin
 * then does is its own: the book page is ISR, and Vercel answers it from its own page cache whatever the query
 * (x-vercel-cache HIT, measured 2026-11-24), as a box's Next server answers from its ISR cache; the reader page
 * and the search render each time. (An MCP POST is never cached; its two rows are two origin calls.)
 *
 * Per request it records: ms to the LAST byte (pages stream, so headers come early; time-pages.mjs, v2#8384),
 * ms to the first byte, status, bytes, Cloudflare's cf-cache-status, Vercel's x-vercel-cache, and which origin
 * answered when the response says so: `box` (the web box's Caddy sends X-SL-Origin), `vercel:<regions>` (from
 * x-vercel-id), else the Server header. And `ok`: whether it got the REAL answer. From a Hetzner address
 * Cloudflare answers HTML with a challenge ("Just a moment...", cf-mitigated: challenge; measured 2026-11-21 and
 * again 2026-11-24); timing that page would be worse than no probe, so a page counts only if it is a 200 with the
 * book's own <title>, a search only with results, an MCP call only with the book in its answer. Anything else is
 * a failed row with the reason (`challenge`, `HTTP 429`, `wrong page`, `timeout`).
 *
 * Getting past the edge. HTML goes out as `sourcelibrary-speed-probe/1 (#896)`: Cloudflare already passes
 * user agents starting `sourcelibrary` (the attack canary's "our own scripts" row, #4476), and the edge
 * traffic log files them as `own` (scripts/workers/edge-traffic-log.mjs). The two API calls go out as
 * `sl-speed-probe/1 (#896)`, the way the search probe's do: /api routes are not challenged.
 *
 * Not a reader. No page view (that needs our JavaScript, which a fetch does not run). The HTML loads write no
 * bot-read row (src/proxy.ts logBotRead is a no-op for a user agent outside KNOWN_BOTS) and no read-budget row
 * (only /book/<id>/read and the page APIs are metered; this reads neither). The search writes one
 * `search_queries` row and the MCP call one `mcp_tool_calls` row per call, both under `sl-speed-probe/1`,
 * which OWN_TOOL_UA (scripts/lib/likely-human.mjs) already excludes from the dashboards' human counts, as it
 * does the search probe's `sl-search-probe/1`. No API key is sent, so no key's usage grows.
 *
 * Cost: eight requests a run, 96 runs a day (768 requests): four origin renders per run, so ~400 Vercel function
 * invocations a day, about a tenth of the search probe's. No model call of its own; the search query is fixed,
 * so a cold instance embeds it at most once (as for the search probe). No ntfy and no paging (#896 item 6): it
 * records; an alarm is a later decision.
 *
 *   node scripts/audit/speed-probe.mjs [--target https://sourcelibrary.org] [--log <file>] [--dry-run]
 *   node scripts/audit/speed-probe.mjs report [--hours 24] [--target <base>] [--log <file>]
 *
 * --target: the base URL the four go to; later a web box, for the comparison rows (rows carry their target, and
 * `report` reads one target at a time). --dry-run: print the run, append nothing.
 * Log: one JSON line per run, /var/log/sourcelibrary/speed-probe.jsonl on main.
 * Cron line: scripts/workers/crontab.production ("Fixed speed probe").
 *
 * PRIOR ART: scripts/audit/search-probe.mjs — the 15-minute cron on main, the JSONL log, the nonce and the
 * own-tool user agent are copied from it; it times ten search queries through four search surfaces and alarms,
 * and never loads a page, so adding pages there would change its numbers and its alarm. infrastructure/web-box/
 * time-pages.mjs — the timing method (last byte, one request at a time, --bust); a one-shot tool over a path
 * list with no log, and its --connect goes around Cloudflare, which would hide the cache status this records.
 */
import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const TARGET = opt('target', 'https://sourcelibrary.org').replace(/\/$/, '');
const LOG = opt('log', '/var/log/sourcelibrary/speed-probe.jsonl');
const DRY = argv.includes('--dry-run');
const TIMEOUT_MS = 30000;
const UA_HTML = 'sourcelibrary-speed-probe/1 (#896)';
const UA_API = 'sl-speed-probe/1 (#896)';

const BOOK_SLUG = 'amphitheatre-of-anatomy-fludd';
const READER_PAGE_ID = '695591c87bd6d2cd1d619853'; // page 200 of 344

/** The four requests. `check` gets { res, text } and returns null for the real answer, else why it is not. */
export const REQUESTS = [
  {
    name: 'book', ua: UA_HTML, path: `/book/${BOOK_SLUG}`,
    check: ({ text }) => (/<title>[^<]*Anatomiae Amphitheatrum/.test(text) ? null : 'wrong page'),
  },
  {
    name: 'reader', ua: UA_HTML, path: `/book/${BOOK_SLUG}/page/${READER_PAGE_ID}`,
    check: ({ text }) => (/<title>[^<]*Page 200/.test(text) ? null : 'wrong page'),
  },
  {
    name: 'search', ua: UA_API, path: `/api/search?q=${encodeURIComponent('hermes trismegistus')}&limit=20`,
    check: ({ text }) => {
      let n = 0;
      try { n = JSON.parse(text)?.results?.length ?? 0; } catch { return 'not json'; }
      return n > 0 ? null : 'empty';
    },
  },
  {
    name: 'mcp', ua: UA_API, path: '/api/mcp', method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_book', arguments: { book_id: BOOK_SLUG } } }),
    check: ({ text }) => {
      const line = text.split('\n').find((l) => l.startsWith('data: '));
      let body;
      try { body = JSON.parse(line ? line.slice(6) : text); } catch { return 'not json'; }
      if (body.error || body.result?.isError) return 'mcp error';
      const out = body.result?.content?.map((c) => c.text || '').join('\n') || '';
      return /Fludd/.test(out) ? null : 'wrong book';
    },
  },
];

/** The challenge or block page Cloudflare serves in place of ours. */
export function edgeRefusal(res, text) {
  if ((res.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge') return 'challenge';
  if (/<title>Just a moment\.\.\.<\/title>|challenge-platform/.test(text.slice(0, 20000))) return 'challenge';
  return null;
}

/** Which origin answered, when the response says so. */
export function originOf(headers) {
  const sl = headers.get('x-sl-origin');
  if (sl) return sl;
  const vid = headers.get('x-vercel-id');
  if (vid) return `vercel:${vid.split('::').slice(0, -1).join('>')}`;
  return headers.get('server') || null;
}

async function timeOne(req, mode, nonce) {
  const sep = req.path.includes('?') ? '&' : '?';
  const url = `${TARGET}${mode === 'origin' ? `${req.path}${sep}_probe=${nonce}` : req.path}`;
  const headers = { 'user-agent': req.ua, accept: req.method === 'POST' ? 'application/json, text/event-stream' : req.path.startsWith('/api/') ? 'application/json' : 'text/html' };
  if (req.body) headers['content-type'] = 'application/json';
  const t0 = performance.now();
  let ttfb = null;
  try {
    const res = await fetch(url, { method: req.method || 'GET', headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    ttfb = Math.round(performance.now() - t0);
    const text = await res.text();
    const ms = Math.round(performance.now() - t0);
    const why = res.status !== 200 ? (edgeRefusal(res, text) || `HTTP ${res.status}`) : (edgeRefusal(res, text) || req.check({ res, text }));
    return {
      req: req.name, mode, ms, ttfb, status: res.status, bytes: Buffer.byteLength(text),
      cf: res.headers.get('cf-cache-status'), vc: res.headers.get('x-vercel-cache'), origin: originOf(res.headers),
      ok: !why, ...(why ? { why } : {}),
    };
  } catch (e) {
    return { req: req.name, mode, ms: Math.round(performance.now() - t0), ttfb, status: 0, ok: false, why: e.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS} ms` : String(e.message).slice(0, 120) };
  }
}

async function run() {
  const nonce = Date.now().toString(36);
  const rows = [];
  // One at a time: a reader's pace, not a load test. Cached first, so the origin request cannot warm it.
  for (const req of REQUESTS) for (const mode of ['cached', 'origin']) rows.push(await timeOne(req, mode, nonce));
  const line = { ts: new Date().toISOString(), target: TARGET, rows };
  if (!DRY) { mkdirSync(path.dirname(LOG), { recursive: true }); appendFileSync(LOG, JSON.stringify(line) + '\n'); }
  console.log(JSON.stringify(line));
}

const pct = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null; };

/** Exported for tests: median and slowest one in ten of the good rows, per request and mode. */
export function summarize(runs) {
  const out = [];
  for (const req of REQUESTS.map((r) => r.name)) {
    for (const mode of ['cached', 'origin']) {
      const rs = runs.flatMap((r) => r.rows).filter((x) => x.req === req && x.mode === mode);
      const good = rs.filter((x) => x.ok).map((x) => x.ms);
      const cf = {};
      for (const x of rs) if (x.ok) cf[x.cf || '-'] = (cf[x.cf || '-'] || 0) + 1;
      out.push({ req, mode, n: rs.length, failed: rs.length - good.length, p50: pct(good, 0.5), p90: pct(good, 0.9), cf, origins: [...new Set(rs.map((x) => x.origin).filter(Boolean))] });
    }
  }
  return out;
}

function report() {
  const hours = Number(opt('hours', '24'));
  if (!existsSync(LOG)) { console.error(`no log at ${LOG}`); process.exit(1); }
  const since = Date.now() - hours * 3600e3;
  const runs = readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && r.target === TARGET && Date.parse(r.ts) >= since);
  console.log(`${TARGET}: ${runs.length} runs in the last ${hours} h${runs.length ? ` (${runs[0].ts.slice(0, 16)}Z to ${runs.at(-1).ts.slice(0, 16)}Z)` : ''}. ms to last byte, good rows only.`);
  console.log(['request', 'mode', 'runs', 'failed', 'median', 'p90', 'cf-cache-status', 'origin'].join('\t'));
  for (const s of summarize(runs)) {
    console.log([s.req, s.mode, s.n, s.failed, s.p50 ?? '-', s.p90 ?? '-', Object.entries(s.cf).map(([k, v]) => `${k} ${v}`).join(', ') || '-', s.origins.map((o) => o.replace(/^vercel:.*/, 'vercel')).filter((o, i, a) => a.indexOf(o) === i).join(', ') || '-'].join('\t'));
  }
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  (argv[0] === 'report' ? Promise.resolve(report()) : run()).catch((e) => { console.error(e); process.exit(1); });
}
