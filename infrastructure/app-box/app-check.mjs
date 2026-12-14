#!/usr/bin/env node
// Start one finished build twice, as the app box and as Vercel, and prove a signed-in reader is the same reader on
// both (#1987 step 6). Then ask the app box the partner-host lockdown and the signed-out answers of its own routes.
//
// PRIOR ART: infrastructure/web-box/pr-check.mjs, which starts a build the way a reader box does and asks it real
// routes. This reuses its machinery (the Supabase stub, the fixtures, the tenant routes and their judge) and adds
// what a reader box never sees: a session cookie.
//
// Run after `SL_ASSET_PREFIX=/_app next build --experimental-build-mode=compile`, from the checkout that holds .next:
//   node infrastructure/app-box/app-check.mjs
//
// The two servers share one build, one in-memory Mongo and one AUTH_SECRET (the app box carries production's):
//   app     make-env.mjs's environment (SL_SHARED_SESSION_COOKIE=1, SL_ASSET_PREFIX=/_app, no VERCEL_*), the box's
//           database login replaced by the in-memory one.
//   vercel  the same, with VERCEL_ENV=production and without SL_SHARED_SESSION_COOKIE: what decides the cookie on Vercel.
// What it proves:
//   - a session cookie minted the way Auth.js mints it is accepted by both (GET /api/auth/session names the reader);
//   - each server re-issues it under the same name with Domain=.sourcelibrary.org, and the copy one server set is
//     accepted by the other (a reader moving between a box answer and a Vercel answer stays signed in);
//   - a cookie sealed with another secret is refused by both, and a third server with neither switch sets a
//     host-only cookie (the check can fail; the switch in src/lib/auth.ts is what shares it);
//   - the CSRF cookie stays host-only (`__Host-`, no Domain) on both (auth-subdomains.md);
//   - the app box answers the partner-host lockdown as a reader box must (web-box TENANT_ROUTES, tenant-lockdown.md),
//     and with the session cookie on a partner host it knows the reader (identity shares; roles do not);
//   - its pages name stylesheets under /_app/_next/static that exist in the build.
// What it cannot prove: Google or email sign-in end to end (outside services), writes against the real logins
// (no production data here), anything the Worker decides (workers/web-origin tests).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEnv, namesReadByApp } from './make-env.mjs';
import { TENANT_ROUTES, judgeTenant, startSupabaseStub } from '../web-box/pr-check.mjs';

const APP = process.cwd();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const COOKIE = '__Secure-authjs.session-token';
const UP_WITHIN_S = 180;

const fakeJwt = (role) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.x`;

/** The app box's env (make-env.mjs) for throwaway inputs, pointed at this checkout and the in-memory Mongo. */
export function appEnv(mongoUri, { secret, supabaseUrl, home }) {
  const src = {
    APP_MONGODB_URI: 'mongodb://appbox:x@127.0.0.1:1/',
    APP_SUPABASE_ANON_KEY: fakeJwt('anon'),
    APP_SUPABASE_SERVICE_ROLE_KEY: fakeJwt('sl_app_box'),
    SUPABASE_URL: supabaseUrl,
    MONGODB_DB: 'bookstore',
    AUTH_SECRET: secret,
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120',
  };
  const { env } = buildEnv(src, namesReadByApp(APP));
  return { ...env, MONGODB_URI: mongoUri, PATH: process.env.PATH, HOME: home };
}

/** What Vercel's runtime decides the cookie with: VERCEL_ENV=production, and no app-box switch. */
export function vercelEnv(app) {
  const env = { ...app, VERCEL_ENV: 'production' };
  delete env.SL_SHARED_SESSION_COOKIE;
  delete env.SL_BOX_CLIENT_IDENTITY;
  return env;
}

function ask(port, p, { host = 'sourcelibrary.org', cookie, method = 'GET' } = {}) {
  return new Promise((resolve) => {
    const req = http.request({
      host: 'localhost', port, path: p, method, timeout: 60_000,
      headers: {
        host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'cf-connecting-ip': '203.0.113.7', 'cf-ipcountry': 'NL',
        'x-forwarded-for': '203.0.113.7', 'user-agent': 'Mozilla/5.0 (sl-app-check)', ...(cookie ? { cookie } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, location: res.headers.location || null, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 60 s')));
    req.on('error', (e) => resolve({ status: 0, headers: {}, body: '', error: String(e.message || e) }));
    req.end();
  });
}

/** The Set-Cookie entries of an answer, parsed: name, value, attributes (lower-cased keys). */
export function setCookies(headers) {
  const raw = headers?.['set-cookie'] || [];
  return (Array.isArray(raw) ? raw : [raw]).map((line) => {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const i = pair.indexOf('=');
    const a = {};
    for (const at of attrs) { const j = at.indexOf('='); a[(j < 0 ? at : at.slice(0, j)).toLowerCase()] = j < 0 ? true : at.slice(j + 1); }
    return { name: pair.slice(0, i), value: pair.slice(i + 1), attrs: a };
  });
}

async function freePort() {
  return new Promise((res, rej) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}

async function startNext(name, env, tmp) {
  const port = await freePort();
  const log = path.join(tmp, `${name}.log`);
  const out = fs.openSync(log, 'a');
  const proc = spawn(path.join(APP, 'node_modules', '.bin', 'next'), ['start', '-p', String(port), '-H', 'localhost'],
    { cwd: APP, env: { ...env, PORT: String(port) }, stdio: ['ignore', out, out], detached: true });
  let exited = null;
  proc.on('exit', (c, s) => { exited = `exited (code ${c}, signal ${s})`; });
  const t0 = Date.now();
  while (!exited && Date.now() - t0 < UP_WITHIN_S * 1000) {
    if ((await ask(port, '/favicon.ico')).status === 200) return { name, port, proc, log, ms: Date.now() - t0 };
    await new Promise((r) => setTimeout(r, 2000));
  }
  try { process.kill(-proc.pid, 'SIGTERM'); } catch {}
  throw new Error(`${name}: next start did not answer /favicon.ico within ${UP_WITHIN_S} s${exited ? `: ${exited}` : ''}\n${fs.readFileSync(log, 'utf8').split('\n').slice(-30).join('\n')}`);
}

async function main() {
  if (!fs.existsSync(path.join(APP, '.next', 'BUILD_ID'))) { console.error('app check: FAIL no build in .next'); return 1; }
  const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sl-app-check-'));
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const { MongoClient, BSON, ObjectId } = await import('mongodb');
  const { encode } = await import('next-auth/jwt');
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 180_000 } });
  const supabase = await startSupabaseStub();
  const servers = [];
  const bad = [];
  const check = (ok, what) => { console.log(`  ${ok ? 'pass' : 'FAIL'}  ${what}`); if (!ok) bad.push(what); };
  try {
    const uri = mongod.getUri();
    const client = new MongoClient(uri);
    await client.connect();
    const db = client.db('bookstore');
    const fx = BSON.EJSON.parse(fs.readFileSync(path.join(HERE, '../web-box/pr-check-fixtures.json'), 'utf8'));
    for (const [coll, docs] of Object.entries(fx)) if (Array.isArray(docs) && docs.length) await db.collection(coll).insertMany(docs);
    const userId = new ObjectId();
    const email = 'reader@sl-app-check.invalid';
    await db.collection('users').insertOne({ _id: userId, email, name: 'App Check Reader', emailVerified: new Date(), welcomedAt: new Date() });
    await client.close();

    const secret = randomBytes(32).toString('hex');
    const app = appEnv(uri, { secret, supabaseUrl: supabase.url, home: tmp });
    if (app.SL_SHARED_SESSION_COOKIE !== '1' || app.SL_ASSET_PREFIX !== '/_app' || Object.keys(app).some((k) => k.startsWith('VERCEL'))) {
      bad.push('make-env.mjs did not write the app box switches (SL_SHARED_SESSION_COOKIE=1, SL_ASSET_PREFIX=/_app, no VERCEL_*)');
    }
    servers.push(await startNext('app', app, tmp));
    servers.push(await startNext('vercel', vercelEnv(app), tmp));
    // The control: neither VERCEL_ENV nor the app box switch. It must set a host-only cookie, or the check above
    // could pass whatever src/lib/auth.ts decides.
    const control = vercelEnv(app);
    delete control.VERCEL_ENV;
    servers.push(await startNext('control', control, tmp));
    const [A, V, C] = servers;
    console.log(`app check: app box up in ${(A.ms / 1000).toFixed(1)} s, Vercel-like up in ${(V.ms / 1000).toFixed(1)} s`);

    const now = Math.floor(Date.now() / 1000);
    const token = { sub: String(userId), id: String(userId), email, name: 'App Check Reader', role: 'reader', iat: now, exp: now + 3600 };
    const good = await encode({ token, secret, salt: COOKIE });
    const forged = await encode({ token, secret: randomBytes(32).toString('hex'), salt: COOKIE });

    console.log('app check: the session cookie on both origins');
    const reissued = {};
    {
      const r = await ask(C.port, '/api/auth/session', { cookie: `${COOKIE}=${good}` });
      const c = setCookies(r.headers).find((x) => /session-token$/.test(x.name));
      check(!!c && !c.attrs.domain, `control (no VERCEL_ENV, no SL_SHARED_SESSION_COOKIE): the cookie is host-only (${c ? `${c.name}, domain ${c.attrs.domain ?? 'none'}` : 'not re-issued'}), so the switch is what shares it`);
    }
    for (const s of [A, V]) {
      const r = await ask(s.port, '/api/auth/session', { cookie: `${COOKIE}=${good}` });
      let body = null;
      try { body = JSON.parse(r.body); } catch { /* judged below */ }
      check(r.status === 200 && body?.user?.email === email, `${s.name}: the session cookie is accepted (${r.status}, user ${body?.user?.email ?? 'none'})`);
      const c = setCookies(r.headers).find((x) => x.name === COOKIE);
      check(!!c && c.attrs.domain === '.sourcelibrary.org' && c.attrs.secure === true && c.attrs.httponly === true,
        `${s.name}: re-issues ${COOKIE} with Domain=.sourcelibrary.org, Secure, HttpOnly (${c ? `domain ${c.attrs.domain ?? 'none'}` : 'not re-issued'})`);
      if (c) reissued[s.name] = c.value;
      const f = await ask(s.port, '/api/auth/session', { cookie: `${COOKIE}=${forged}` });
      let fb = null;
      try { fb = JSON.parse(f.body); } catch { /* */ }
      check(f.status === 200 && !fb?.user, `${s.name}: a cookie sealed with another secret is refused (${f.status}, user ${fb?.user?.email ?? 'none'})`);
      const csrf = await ask(s.port, '/api/auth/csrf');
      const cc = setCookies(csrf.headers).find((x) => /csrf-token$/.test(x.name));
      check(!!cc && cc.name.startsWith('__Host-') && !cc.attrs.domain, `${s.name}: the CSRF cookie is host-only (${cc ? `${cc.name}, domain ${cc.attrs.domain ?? 'none'}` : 'none set'})`);
    }
    for (const [from, to] of [['app', V], ['vercel', A]]) {
      if (!reissued[from]) continue;
      const r = await ask(to.port, '/api/auth/session', { cookie: `${COOKIE}=${reissued[from]}` });
      let body = null;
      try { body = JSON.parse(r.body); } catch { /* */ }
      check(body?.user?.email === email, `the cookie ${from} set is accepted by ${to.name} (user ${body?.user?.email ?? 'none'})`);
    }

    console.log('app check: signed-out answers of the app paths (app box)');
    for (const [p, want] of [['/login', (s) => s > 0 && s < 500], ['/admin', (s) => s > 0 && s < 500], ['/api/auth/providers', (s) => s === 200],
      ['/api/admin/users', (s) => s === 401 || s === 403], ['/account', (s) => s > 0 && s < 500]]) {
      const r = await ask(A.port, p);
      check(want(r.status), `${p} answers ${r.status || r.error}`);
    }
    for (const p of ['/privacy', '/login']) {
      const r = await ask(A.port, p);
      if (p === '/privacy') check(r.status === 200, `/privacy answers ${r.status || r.error} (a page with no data, for its stylesheets)`);
      if (r.status === 200) {
        const hrefs = [...r.body.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
        const wrong = hrefs.filter((h) => !h.startsWith('/_app/_next/static/') || !fs.existsSync(path.join(APP, '.next/static', h.slice('/_app/_next/static/'.length).split('?')[0])));
        check(hrefs.length > 0 && !wrong.length, `${p} names ${hrefs.length} stylesheets under /_app/_next/static, all in the build${wrong.length ? ` (not: ${wrong.join(' ')})` : ''}`);
      }
    }

    console.log('app check: partner hosts on the app box (tenant-lockdown.md)');
    for (const route of TENANT_ROUTES) {
      const r = await ask(A.port, route.path, { host: route.host });
      const why = r.error || judgeTenant(route, r);
      check(!why, `${route.host.split('.')[0]} ${route.path} → ${r.status}${r.location ? ` ${r.location}` : ''}${why ? `: ${why}` : ''}`);
    }
    const t = await ask(A.port, '/api/auth/session', { host: 'bph.sourcelibrary.org', cookie: `${COOKIE}=${good}` });
    let tb = null;
    try { tb = JSON.parse(t.body); } catch { /* */ }
    check(tb?.user?.email === email && !tb?.user?.tenantRole, `bph: the shared cookie names the reader, with no tenant role (${tb?.user?.email ?? 'none'}, role ${tb?.user?.tenantRole ?? 'none'})`);
  } finally {
    for (const s of servers) { try { process.kill(-s.proc.pid, 'SIGTERM'); } catch {} }
    supabase.close();
    await mongod.stop();
  }
  if (bad.length) {
    for (const s of servers) console.error(`--- ${s.name} log (tail)\n${fs.readFileSync(s.log, 'utf8').split('\n').slice(-25).join('\n')}`);
    console.error(`app check: FAIL ${bad.length} problem(s)`);
    return 1;
  }
  console.log('app check: ok');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
}
