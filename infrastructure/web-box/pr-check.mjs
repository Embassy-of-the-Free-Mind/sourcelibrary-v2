#!/usr/bin/env node
// Start a finished build the way a web box does, and ask it real routes (#903 item a, #1559).
//
// PRIOR ART: stage0-check.mjs (asks a live box through Caddy; needs the box secret and a box), time-pages.mjs
// (times pages on a box or production), deploy.sh's switch_to (one favicon per port). None starts a build in CI.
//
// Run after `next build --experimental-build-mode=compile` with SL_ASSET_PREFIX=/_box (next-build.yml does both):
//
//   node infrastructure/web-box/pr-check.mjs
//
// What it does, as a box does it:
//   - the environment is make-env.mjs's own output (the allowlist a box gets), and nothing else: no CI variable,
//     no VERCEL_*, a fresh AUTH_SECRET. Only paths move (the guard file, its log, the app folder, HOME, PATH) and the
//     database is an empty in-memory mongod on loopback instead of our replica set. Throwaway values stand in for the
//     inputs make-env needs (Supabase is a stub on loopback that answers every read with no rows, below; no
//     production secret exists in CI).
//   - `next start -p <port> -H localhost`, as sl-web@.service runs it, with guard.cjs preloaded from NODE_OPTIONS.
//   - the readiness probe deploy.sh uses (/favicon.ico 200 within two minutes), then the routes below, with the
//     headers Caddy sets (Host, X-Forwarded-Host, X-Forwarded-Proto, CF-Connecting-IP, CF-IPCountry). Sent with
//     node:http, not fetch: fetch drops a Host header without a word and sends localhost:<port> (#1603), so before
//     that change no route here was ever asked as sourcelibrary.org, and no partner host could be asked at all.
//   - the database holds pr-check-fixtures.json and nothing else: the /how-it-works page's one book and page, and
//     two made-up partner rooms with a book each plus one global book (#1603).
//
// What a route here can honestly prove, with no production data:
//   - `ok`: answers 200. Only routes whose content needs no database: if one answers 5xx, it will on a box.
//   - `missing`: a book or collection that does not exist answers 404, not 5xx. The route rendered, asked Mongo
//     through the guard, and handled the empty answer.
//   - `up`: a data page answers something other than 5xx against an empty database. Weaker: it proves the route
//     loads and survives an empty answer, not that it renders real books.
//   - the page's CSS is under /_box/_next/static and exists in the build (the unstyled-page trap, deploy-and-caching.md).
//   - no Mongo write was refused by the guard. A refused write is a write a reader box may not make (README,
//     "Database"); on a box it throws inside the render.
//   - the partner-host lockdown (TENANT_ROUTES, tenant-lockdown.md), asked with each partner's Host: a global-only
//     surface answers 404, another room's book and a global book the catalogue does not link answer 307 to the
//     room's home, the locale and own-prefix doors 308 on the host, and no redirect leaves the host. Caddy pins
//     the Host to sourcelibrary.org today, so no partner host reaches a box yet; these keep the code ready for the
//     day one does (#1554 step 5). The catalogue (Supabase) is unreachable here, so catalogue admission is not
//     exercised: an unreachable catalogue admits nothing, which is the refusal asked for below.
//   - no Mongo read outside the webbox role's read list (#1609): the guard runs with GUARD_MONGO_READS set to the
//     collections the role grants `find` on (read-scope.mjs, from the data registry), and a direct read of `users` and
//     of an unregistered collection is refused while a read of `books` is not. Against the fixture database, so only the
//     reads these routes make before they find nothing.
// What it cannot prove: that a page renders real data correctly, anything behind sign-in, and anything the Worker
// or Caddy decides (which paths reach a box; that is workers/web-origin and the Caddyfile, with their own tests).
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { loadRegistry } from '../../scripts/lib/data-registry.mjs';
import { guardReadList } from './read-scope.mjs';

const APP = process.cwd();
const HERE = path.dirname(new URL(import.meta.url).pathname);
// A free port, not a fixed one: gex45 hosts six runners, and two next-build jobs on one box must not ask each
// other's server. Set in main().
let PORT = Number(process.env.PR_CHECK_PORT || 0);
let TMP, GUARD_LOG, SERVER_LOG; // made in main(), so importing this file (the tests) writes nothing
const UP_WITHIN_S = 120; // deploy.sh: 60 tries, 2 s apart
const ROUTE_TIMEOUT_MS = 60_000;

// `want`: ok (200), missing (404), up (anything below 500). See the header for what each proves.
export const ROUTES = [
  { path: '/favicon.ico', want: 'ok' }, // deploy.sh's own readiness probe
  { path: '/robots.txt', want: 'ok' },
  { path: '/privacy', want: 'ok', html: true },
  { path: '/terms', want: 'ok', html: true },
  { path: '/licensing', want: 'ok', html: true },
  { path: '/book/sl-pr-check-no-such-book', want: 'missing', html: true },
  { path: '/', want: 'up', html: true },
  { path: '/about', want: 'up', html: true },
  { path: '/collections', want: 'up', html: true },
  { path: '/search?q=hermes', want: 'up', html: true },
  { path: '/es', want: 'up', html: true },
  { path: '/api/presence/count', want: 'up' },
  // Needs its book and page (pr-check-fixtures.json) and nothing a box lacks: it answered 500 on every box while its
  // optional search panel asked for an embedding key a box does not hold (#1603).
  { path: '/how-it-works', want: 'ok', html: true },
];

// The partner-host lockdown, as a box would answer it (#1603, tenant-lockdown.md). `status` is exact; `location`,
// when given, is the path the Location must name, on the partner's own host. Books are pr-check-fixtures.json's.
const BPH = 'bph.sourcelibrary.org';
const BHUTAN = 'bhutan.sourcelibrary.org';
export const TENANT_ROUTES = [
  { host: BPH, path: '/', status: 'up' }, // the room's home, rewritten to /embed/bph
  { host: BPH, path: '/book/sl-pr-check-bph-book', status: 'up' }, // its own book
  { host: BPH, path: '/book/sl-pr-check-bhutan-book', status: 307, location: '/' }, // another room's book
  { host: BPH, path: '/book/sl-pr-check-global-book', status: 307, location: '/' }, // a global book not in its catalogue
  { host: BPH, path: '/book/sl-pr-check-global-book/overview', status: 307, location: '/' },
  { host: BPH, path: '/encyclopedia', status: 404 }, // corpus-wide surfaces (tenant-global-paths.ts)
  { host: BPH, path: '/explore/map', status: 404 },
  { host: BPH, path: '/api/ngrams?q=gold', status: 404 },
  { host: BPH, path: '/how-it-works', status: 404 },
  { host: BPH, path: '/search/text?q=gold', status: 404 },
  { host: BPH, path: '/es', status: 308, location: '/' }, // the locale door
  { host: BPH, path: '/es/book/sl-pr-check-bph-book', status: 308, location: '/book/sl-pr-check-bph-book' },
  { host: BPH, path: '/bph/collections/x', status: 308, location: '/collections/x' }, // its own path prefix
  { host: BHUTAN, path: '/', status: 'up' },
  { host: BHUTAN, path: '/book/sl-pr-check-bhutan-book', status: 'up' },
  { host: BHUTAN, path: '/book/sl-pr-check-bph-book', status: 307, location: '/' },
  { host: BHUTAN, path: '/explore/map', status: 404 },
  { host: BHUTAN, path: '/es', status: 308, location: '/' },
];

function fail(msg) {
  console.error(`box check: FAIL ${msg}`);
  return 1;
}

/** make-env.mjs's output for throwaway inputs, as KEY → value. Values are never printed. */
export function boxEnv(mongoUri, { app = APP, guardLog, home, supabaseUrl = 'https://sl-pr-check.supabase.invalid' } = {}) {
  const fake = {
    PATH: process.env.PATH,
    // make-env refuses any login but webbox; the URI it writes is replaced below by the in-memory one.
    BOX_MONGODB_URI: 'mongodb://webbox:x@127.0.0.1:1/',
    GUARD_MONGO_HOSTS: '127.0.0.1',
    MONGODB_DB: 'bookstore',
    SUPABASE_URL: supabaseUrl,
    SUPABASE_ANON_KEY: 'pr-check-anon',
    PROVENANCE_SECRET_KEY: randomBytes(16).toString('hex'),
    // Production's reader policy as the README records it (2026-11-24). make-env has no default on purpose; these
    // only decide what an anonymous reader is shown, and every route here is answered before that matters.
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1',
  };
  const out = execFileSync(process.execPath, [path.join(HERE, 'make-env.mjs')], { env: fake, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const env = {};
  for (const line of out.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  // The box's paths, moved to this checkout. Everything else is as make-env wrote it.
  const rp = (env.MONGODB_URI.match(/readPreference=[A-Za-z]+/) || ['readPreference=secondaryPreferred'])[0];
  env.MONGODB_URI = `${mongoUri.replace(/\/?(\?.*)?$/, '/')}?${rp}`;
  env.PATH = process.env.PATH;
  env.HOME = home;
  env.NODE_OPTIONS = env.NODE_OPTIONS.replace('/etc/sl-web/guard.cjs', path.join(HERE, 'guard.cjs'));
  env.GUARD_LOG = guardLog;
  delete env.GUARD_STATS;
  env.GUARD_APP_DIR = app;
  return env;
}

/** The stylesheet hrefs in a page, and which of them are not under /_box or not in the build. */
export function cssProblems(html, staticDir) {
  const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g), ...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*rel="stylesheet"/g)]
    .map((m) => m[1]);
  const problems = [];
  for (const href of new Set(hrefs)) {
    if (!href.startsWith('/_box/_next/static/')) { problems.push(`${href} is not under /_box/_next/static (a box page would load Vercel's CSS)`); continue; }
    const file = path.join(staticDir, href.slice('/_box/_next/static/'.length).split('?')[0]);
    if (!fs.existsSync(file)) problems.push(`${href} is not in this build`);
  }
  return { hrefs: [...new Set(hrefs)], problems };
}

export function judge(want, status) {
  if (want === 'ok') return status === 200;
  if (want === 'missing') return status === 404;
  return status > 0 && status < 500;
}

// ── Read scope (#1609) ──────────────────────────────────────────────────────────────────────────────────────────
// The server runs with the guard's read list on: the collections the webbox role grants `find` on, generated from the
// data registry (read-scope.mjs). The role itself is not involved (the in-memory database has no users); the guard
// refuses what the role would refuse, so a route that reads an unlisted collection fails here, not on a box.

// People collections a box page reads today, refused on purpose and kept refused (#1609 found them; the follow-up
// issue #1624 moves each page off it). The page must still answer: these are reported, not failed. Anything else refused fails.
// Never add a collection here to make the check pass; add one only with an issue that takes the read away.
export const KNOWN_REFUSED_READS = {
  likes: 'home "most liked" shelf and gallery like counts: degrade to empty without it (#1624)',
  research_notebooks: '/librarian findings: falls back without it (#1624)',
};

/** GUARD_MONGO_READS for the check. */
export function readScopeEnv() {
  return { GUARD_MONGO_READS: guardReadList(loadRegistry()) };
}

// One process with the server's environment (the guard preloaded, the read list on) asks three collections directly.
const READ_PROBE = String.raw`
const { MongoClient } = require('mongodb');
(async () => {
  const c = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  const out = {};
  for (const coll of ['users', 'sl_pr_check_unregistered', 'books']) {
    try { await c.db(process.env.MONGODB_DB).collection(coll).findOne({}); out[coll] = 'read'; }
    catch (e) { out[coll] = /SL-WEB-GUARD/.test(String(e.message)) ? 'refused' : 'error: ' + String(e.message).slice(0, 160); }
  }
  await c.close();
  console.log(JSON.stringify(out));
})().catch((e) => console.log(JSON.stringify({ fatal: String(e.message).slice(0, 160) })));
`;

/** Problems: every read the guard refused while the routes rendered, and a probe whose private reads were not refused. */
export function readScopeProblems(env, guardLog) {
  const problems = [];
  const lines = (fs.existsSync(guardLog) ? fs.readFileSync(guardLog, 'utf8').split('\n') : []).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l && l.kind === 'mongo_read');
  const seen = new Set();
  for (const l of lines) {
    const k = `${l.cmd} ${(l.colls || []).join(',')}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const known = (l.colls || []).length > 0 && (l.colls || []).every((c) => Object.hasOwn(KNOWN_REFUSED_READS, c));
    if (known) { console.log(`  read scope: refused ${(l.colls || []).join(', ')} (${l.cmd}), known: ${(l.colls || []).map((c) => KNOWN_REFUSED_READS[c]).join('; ')}`); continue; }
    problems.push(`a route read ${(l.colls || []).join(', ')} (${l.cmd}), which the webbox role will not grant: flag it in infrastructure/data-registry.json (never a people collection) or read something else (README "Database: read scope")`);
  }
  const r = spawnSync(process.execPath, ['-e', READ_PROBE], { cwd: env.GUARD_APP_DIR, env, encoding: 'utf8', timeout: 60_000 });
  let got = {};
  try { got = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { got = { fatal: `no answer (${String(r.stderr).slice(0, 160)})` }; }
  const n = String(env.GUARD_MONGO_READS || '').split(',').filter(Boolean).length;
  console.log(`  read scope: ${n} collections readable; probe: users ${got.users ?? '?'}, an unregistered collection ${got.sl_pr_check_unregistered ?? '?'}, books ${got.books ?? '?'}${got.fatal ? ` (${got.fatal})` : ''}`);
  if (got.users !== 'refused') problems.push(`a read of users (a people collection) was not refused under the read list: ${got.users ?? got.fatal}`);
  if (got.sl_pr_check_unregistered !== 'refused') problems.push(`a read of an unregistered collection was not refused: ${got.sl_pr_check_unregistered ?? got.fatal}`);
  if (got.books !== 'read') problems.push(`a read of books failed under the read list: ${got.books ?? got.fatal}`);
  return problems;
}

/** A partner-host answer against its TENANT_ROUTES row: null when it passes, else what is wrong. */
export function judgeTenant(route, { status, location }) {
  if (route.status === 'up') {
    if (!(status > 0 && status < 500)) return `answered ${status || 'nothing'}, wanted below 500`;
  } else if (status !== route.status) {
    return `answered ${status || 'nothing'}${location ? ` to ${location}` : ''}, wanted ${route.status}`;
  }
  if (location) {
    // tenant-lockdown.md invariant 1: a redirect never leaves the partner's host.
    let target;
    try { target = new URL(location, `https://${route.host}`); } catch { return `Location ${location} does not parse`; }
    if (target.host !== route.host) return `redirects off the partner host, to ${location}`;
    if (route.location && `${target.pathname}${target.search}` !== route.location) return `redirects to ${location}, wanted ${route.location}`;
  } else if (route.location) {
    return `no Location, wanted ${route.location}`;
  }
  return null;
}

// node:http, not fetch: fetch replaces a Host header with localhost:<port> and says nothing (#1603).
function ask(p, host = 'sourcelibrary.org') {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const req = http.request({
      host: 'localhost', port: PORT, path: p, method: 'GET', timeout: ROUTE_TIMEOUT_MS,
      // What Caddy sends a box process (Caddyfile): the public Host, the forwarded host and scheme, and the client
      // identity from the Worker.
      headers: {
        host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https',
        'cf-connecting-ip': '203.0.113.7', 'cf-ipcountry': 'NL', 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Mozilla/5.0 (sl-pr-check)',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location || null, body: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - t0 }));
      res.on('error', (e) => resolve({ status: 0, body: '', ms: Date.now() - t0, error: String(e.message || e) }));
    });
    req.on('timeout', () => req.destroy(new Error(`no answer in ${ROUTE_TIMEOUT_MS / 1000} s`)));
    req.on('error', (e) => resolve({ status: 0, body: '', ms: Date.now() - t0, error: String(e.message || e) }));
    req.end();
  });
}

/**
 * Supabase for this check: every read answers 200 with no rows, at once. An unreachable host costs 7 s a query
 * (postgrest-js retries a failed fetch after 1, 2 and 4 s), and the apex book redirect and the partner catalogue
 * both ask it, so the routes above took up to 21 s each (#1603). No rows is also what a refusal needs: a partner
 * catalogue that links nothing admits no global book. Loopback, so the guard lets GET and HEAD through and
 * refuses the rest, as it refuses a non-read call to the real Supabase.
 */
export function startSupabaseStub() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-range': '*/0' });
      res.end('[]');
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() }));
  });
}

/** pr-check-fixtures.json into the empty database, before the server starts. */
async function seed(uri) {
  const { MongoClient, BSON } = await import('mongodb');
  const fx = BSON.EJSON.parse(fs.readFileSync(path.join(HERE, 'pr-check-fixtures.json'), 'utf8'));
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db('bookstore');
    for (const [coll, docs] of Object.entries(fx)) {
      if (Array.isArray(docs) && docs.length) await db.collection(coll).insertMany(docs);
    }
  } finally { await client.close(); }
}

function tail(file, n = 60) {
  try { return fs.readFileSync(file, 'utf8').split('\n').slice(-n).join('\n'); } catch { return '(no log)'; }
}

async function main() {
  if (!fs.existsSync(path.join(APP, '.next', 'BUILD_ID'))) return fail('no build in .next (run the compile-only build first)');
  TMP = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'sl-box-check-'));
  GUARD_LOG = path.join(TMP, 'guard.jsonl');
  SERVER_LOG = path.join(TMP, 'next.log');
  if (!PORT) PORT = await new Promise((res, rej) => { const srv = net.createServer().listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => res(p)); }); srv.on('error', rej); });
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 180_000 } });
  const supabase = await startSupabaseStub();
  let server;
  let code = 0;
  try {
    await seed(mongod.getUri());
    const env = { ...boxEnv(mongod.getUri(), { guardLog: GUARD_LOG, home: TMP, supabaseUrl: supabase.url }), PORT: String(PORT), ...readScopeEnv() };
    const out = fs.openSync(SERVER_LOG, 'a');
    // sl-web@.service: ExecStart=…/node_modules/.bin/next start -p %i -H localhost, EnvironmentFile=/etc/sl-web/env.
    server = spawn(path.join(APP, 'node_modules', '.bin', 'next'), ['start', '-p', String(PORT), '-H', 'localhost'], { cwd: APP, env, stdio: ['ignore', out, out], detached: true });
    let exited = null;
    server.on('exit', (c, s) => { exited = `exited (code ${c}, signal ${s})`; });

    const t0 = Date.now();
    let up = false;
    while (!up && !exited && Date.now() - t0 < UP_WITHIN_S * 1000) {
      const r = await ask('/favicon.ico');
      if (r.status === 200) up = true; else await new Promise((res) => setTimeout(res, 2000));
    }
    if (!up) {
      console.error(tail(SERVER_LOG));
      console.error(tail(GUARD_LOG, 20));
      return (code = fail(`next start under the box guard did not answer /favicon.ico 200 within ${UP_WITHIN_S} s${exited ? `: it ${exited}` : ''}`));
    }
    console.log(`box check: next start answered in ${((Date.now() - t0) / 1000).toFixed(1)} s, guard ${fs.existsSync(GUARD_LOG) && /"kind":"armed"/.test(fs.readFileSync(GUARD_LOG, 'utf8')) ? 'armed' : 'NOT armed'}`);

    const bad = [];
    for (const r of ROUTES) {
      const a = await ask(r.path);
      const pass = judge(r.want, a.status);
      console.log(`  ${pass ? 'pass' : 'FAIL'}  ${String(a.status).padStart(3)}  ${String(a.ms).padStart(5)} ms  ${r.want.padEnd(7)} ${r.path}${a.error ? `  (${a.error})` : ''}`);
      if (!pass) bad.push(`${r.path}: ${a.status || a.error}, wanted ${r.want === 'ok' ? '200' : r.want === 'missing' ? '404' : 'below 500'}`);
      if (pass && r.html && a.status === 200) {
        const { hrefs, problems } = cssProblems(a.body, path.join(APP, '.next', 'static'));
        if (!hrefs.length) bad.push(`${r.path}: the page names no stylesheet`);
        for (const p of problems) bad.push(`${r.path}: ${p}`);
      }
    }

    console.log('box check: partner hosts (tenant-lockdown.md)');
    for (const r of TENANT_ROUTES) {
      const a = await ask(r.path, r.host);
      const why = a.error ? a.error : judgeTenant(r, a);
      console.log(`  ${why ? 'FAIL' : 'pass'}  ${String(a.status).padStart(3)}  ${String(a.ms).padStart(5)} ms  ${r.host.split('.')[0].padEnd(7)} ${r.path}${a.location ? ` -> ${a.location}` : ''}`);
      if (why) bad.push(`${r.host}${r.path}: ${why}`);
    }

    bad.push(...readScopeProblems(env, GUARD_LOG));
    const guardLines = (fs.existsSync(GUARD_LOG) ? fs.readFileSync(GUARD_LOG, 'utf8').split('\n') : []).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    if (!guardLines.some((l) => l.kind === 'armed')) bad.push('the guard never armed (guard.cjs not loaded, or it could not find mongodb)');
    const refused = guardLines.filter((l) => ['mongo_write', 'socket', 'http'].includes(l.kind));
    const byKind = {};
    for (const l of refused) {
      const k = l.kind === 'mongo_write' ? `mongo write ${l.cmd} ${l.coll || ''}`.trim() : l.kind === 'socket' ? `socket to ${l.host}` : `${l.method} ${String(l.url || '').replace(/\?.*$/, '')}`;
      byKind[k] = (byKind[k] || 0) + 1;
    }
    for (const [k, n] of Object.entries(byKind)) console.log(`  guard refused: ${k} (${n}×)`);
    for (const l of refused.filter((x) => x.kind === 'mongo_write')) {
      bad.push(`the guard refused a Mongo ${l.cmd} on ${l.coll || '?'}: a reader box may not make that write (README "Database"; tests/web-box-guard-writes.test.ts)`);
    }

    if (bad.length) {
      console.error(tail(SERVER_LOG, 40));
      code = fail(`${bad.length} problem(s):\n  ${[...new Set(bad)].join('\n  ')}`);
    } else {
      console.log(`box check: ok, ${ROUTES.length} routes and ${TENANT_ROUTES.length} partner-host routes`);
    }
  } finally {
    // The whole process group (next start forks a worker); the runner's job-completed hook is the net behind this.
    if (server && server.exitCode === null) { try { process.kill(-server.pid, 'SIGTERM'); } catch {} }
    supabase.close();
    await mongod.stop();
  }
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
}
