#!/usr/bin/env node
/**
 * The front's HTTP and SQL checks (v3 #967, #978), run by front/test/run.sh (which checks the installers themselves) against its scratch Postgres, PostgREST and Caddy.
 * Every request goes the way a caller's would: supabase-js 2.x (the app's client) or a bare fetch with the
 * headers the box scripts send, to the front's URL; SQL through scripts/lib/pg-client.mjs (the scripts' door).
 * Prints a markdown table; exit 1 if any check fails.
 *
 * PRIOR ART: bench/postgrest-parity.mjs (supabase-js shapes; run.sh runs it through the front as well).
 */
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { pgConfig } from '../../../../scripts/lib/pg-client.mjs';

const E = process.env;
const FRONT = E.FRONT_URL;
const secret = fs.readFileSync(E.JWT_SECRET_FILE, 'utf8').trim();
const readEnv = (f) => Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const keys = Object.fromEntries(['web-prod', 'web-preview', 'web-box', 'laptop', 'pipeline'].map((c) => [c, readEnv(`${E.KEYS_DIR}/${c}.env`)]));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims, key = secret) => {
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64(claims);
  return `${h}.${p}.${crypto.createHmac('sha256', key).update(`${h}.${p}`).digest('base64url')}`;
};
const now = () => Math.floor(Date.now() / 1000);
const claimsOf = (k) => JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString());
const keysPy = (...args) => execFileSync('python3', ['-I', new URL('../keys.py', import.meta.url).pathname, ...args], { encoding: 'utf8' });
const su = (sql) => execFileSync('bash', ['-c', `${E.SU_CMD} -At`], { input: sql, encoding: 'utf8' }).trim();

const rows = [];
let section = '';
function check(name, expected, got, pass) {
  rows.push({ section, name, expected, got: String(got), pass: Boolean(pass) });
}
async function req(path, { key, apikey, headers = {}, method = 'GET', body, base = FRONT } = {}) {
  const h = { ...headers };
  if (key) h.Authorization = `Bearer ${key}`;
  if (apikey) h.apikey = apikey;
  if (body) h['Content-Type'] = 'application/json';
  const r = await fetch(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, text, headers: r.headers };
}
const client = (key, url = FRONT) => createClient(url, key, { auth: { persistSession: false } });
const READ = keys['web-prod'].SUPABASE_ANON_KEY;
const WRITE = keys['web-prod'].SUPABASE_SERVICE_ROLE_KEY;

// ------------------------------------------------------------------------------------------------ the door
section = 'door';
{
  const r = await req('/rest/v1/books_catalog?select=id&limit=1');
  check('no key → 401', '401', `${r.status} ${r.text.slice(0, 60)}`, r.status === 401);
  const r2 = await req('/rest/v1/rpc/sleep_for', { method: 'POST', body: { seconds: 0 } });
  check('no key, RPC → 401', '401', r2.status, r2.status === 401);
  const r3 = await req('/rest/v1/books_catalog?select=id&limit=1', { apikey: READ });
  check('read key in `apikey` only (what some scripts send) → 200', '200', r3.status, r3.status === 200);
  const r4 = await req('/rest/v1/books_catalog?select=id&limit=1', { key: READ, apikey: READ });
  check('read key in both headers (what supabase-js sends) → 200', '200', r4.status, r4.status === 200);
  for (const p of ['/auth/v1/user', '/auth/v1/token?grant_type=password', '/storage/v1/object/list/x', '/realtime/v1/websocket',
    '/functions/v1/hello', '/graphql/v1', '/', '/pg/query', '/rest/v2/books_catalog']) {
    const r5 = await req(p, { key: WRITE, apikey: WRITE });
    check(`${p} with a valid write key → 404`, '404', r5.status, r5.status === 404);
  }
  const r6 = await req('/rest/v1/', { key: READ });
  check('/rest/v1/ (OpenAPI description) → not served', 'not 200', `${r6.status} ${r6.text.slice(0, 40)}`, r6.status !== 200 || !/swagger|openapi/i.test(r6.text));
  const r7 = await req('/rest/v1/api_callers?select=*', { key: WRITE, headers: { 'Accept-Profile': 'private' } });
  check('schema `private` (the caller table) with a write key → refused', '406', r7.status, r7.status === 406);
  const r8 = await req('/rest/v1/rpc/check_caller', { key: WRITE, method: 'POST', body: {} });
  check('private.check_caller as an RPC → not found', '404', r8.status, r8.status === 404);
  const r9 = await req('/books_catalog?select=id&limit=1', { base: E.PGRST_URL });
  // Through the tunnel the Host is the public name, not the loopback address (fetch cannot set Host: node:http can).
  const viaName = (key) => new Promise((ok, no) => {
    const u = new URL(`${FRONT}/rest/v1/books_catalog?select=id&limit=1`);
    const headers = { Host: 'pg-api.example.org', ...(key ? { Authorization: `Bearer ${key}` } : {}) };
    http.get({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }).on('error', no);
  });
  const h1 = await viaName();
  check('Host = a public name (as cloudflared sends), no key → 401', '401', h1, h1 === 401);
  const h2 = await viaName(READ);
  check('Host = a public name, read key → 200', '200', h2, h2 === 200);
  check('PostgREST itself, no key (second lock: no anon role) → 401', '401', r9.status, r9.status === 401);
}

// ------------------------------------------------------------------------------------------------ the caller table
section = 'caller table grants (finding 7)';
{
  // fixture.sql carries a GLOBAL default privilege (ALL on tables postgres creates anywhere → anon, …)
  const dflt = su("select count(*) from pg_default_acl where defaclrole = 'postgres'::regrole and defaclnamespace = 0 and defaclobjtype = 'r'");
  check('fixture: a global default grant to the API roles exists (what a dump may carry)', '1', dflt, dflt === '1');
  const acl = su("select relacl::text from pg_class where oid = 'private.api_callers'::regclass");
  check('private.api_callers ACL: the owner only', '{postgres=arwdDxtm/postgres}', acl, acl === '{postgres=arwdDxtm/postgres}');
  const any = su(`select string_agg(r || ':' || p, ' ') from unnest(array['anon','authenticated','service_role','authenticator','sl_owner','sl_pipeline','sl_cron','public']) r,
    unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
    where (r = 'public' or exists (select 1 from pg_roles where rolname = r)) and has_table_privilege(case when r = 'public' then 'anon' else r end, 'private.api_callers', p)`);
  check('no API role, box role or PUBLIC holds any right on it', 'none', any || 'none', !any);
}

// ------------------------------------------------------------------------------------------------ keys
section = 'keys';
{
  const base = { role: 'anon', caller: 'web-prod', gen: claimsOf(READ).gen, iat: now() };
  const cases = [
    ['signed with another secret', jwt({ ...base, exp: now() + 600 }, crypto.randomBytes(32).toString('hex'))],
    ['right secret, caller not in the table', jwt({ ...base, caller: 'stranger', exp: now() + 600 })],
    ['right secret, no exp claim', jwt({ ...base })],
    ['right secret, expired 10 s ago (inside PostgREST\'s 30 s skew)', jwt({ ...base, exp: now() - 10 })],
    ['right secret, expired an hour ago', jwt({ ...base, exp: now() - 3600 })],
    ['right secret, exp not a number', jwt({ ...base, exp: 'tomorrow' })],
    ['right secret, old generation', jwt({ ...base, gen: base.gen + 7, exp: now() + 600 })],
    ['right secret, role authenticated (no row)', jwt({ ...base, role: 'authenticated', exp: now() + 600 })],
    ['right secret, role postgres', jwt({ ...base, role: 'postgres', exp: now() + 600 })],
    ['alg none', `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...base, exp: now() + 600 })}.`],
    ['right secret, no caller claim', jwt({ role: 'anon', gen: base.gen, iat: now(), exp: now() + 600 })],
    ['right secret, caller claim null', jwt({ ...base, caller: null, exp: now() + 600 })],
  ];
  // Exact codes (ACCESS.md): 401 for every key that is not accepted; 403 only when the role named is one
  // PostgREST's login cannot switch to (e.g. postgres): PostgREST refuses before the caller check runs.
  for (const [name, k] of cases) {
    const want = name.endsWith('role postgres') ? 403 : 401;
    const r = await req('/rest/v1/books_catalog?select=id&limit=1', { key: k, apikey: k });
    check(`${name} → refused`, String(want), `${r.status}`, r.status === want);
  }
  const wb = keys['web-box'];
  const wbr = await req('/rest/v1/books_catalog?select=id&limit=1', { key: wb.SUPABASE_ANON_KEY, apikey: wb.SUPABASE_ANON_KEY });
  check('web-box: a read key that works, and no write key at all', 'read 200; no SUPABASE_SERVICE_ROLE_KEY; no service_role row',
    `read ${wbr.status}; file: ${Object.keys(wb).join(', ')}; rows: ${su("select string_agg(role, ',') from private.api_callers where caller = 'web-box'")}`,
    wbr.status === 200 && !wb.SUPABASE_SERVICE_ROLE_KEY && su("select string_agg(role, ',') from private.api_callers where caller = 'web-box'") === 'anon');
  const c = claimsOf(READ);
  const w = claimsOf(WRITE);
  check('minted read/write keys differ in role', 'anon / service_role', `${c.role} / ${w.role}`, c.role === 'anon' && w.role === 'service_role');
  check('expiry of a minted key', '365 days', `${Math.round((c.exp - c.iat) / 86400)} days`, Math.round((c.exp - c.iat) / 86400) === 365);
  check('keys.py mint printed nothing', 'silent', E.KEYS_SILENT === '1' ? 'silent' : 'printed', E.KEYS_SILENT === '1');
  check('settings files mode', '600', E.KEYS_MODES, E.KEYS_MODES === '600');
  const f = readEnv(`${E.KEYS_DIR}/pipeline.env`);
  check('settings file holds the three names supabase-js code reads', 'SUPABASE_URL, _ANON_KEY, _SERVICE_ROLE_KEY',
    Object.keys(f).join(', '), ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].every((k) => f[k]));
}

// ------------------------------------------------------------------------------------------------ limits
section = 'limits';
{
  const s = client(READ);
  const a = await s.from('books_catalog').select('id');
  check('5,000-row select → 1,000 rows', '1000', a.data?.length ?? a.error?.message, a.data?.length === 1000);
  const b = await s.from('books_catalog').select('id').range(0, 4999);
  check('.range(0, 4999) → 1,000 rows', '1000', b.data?.length ?? b.error?.message, b.data?.length === 1000);
  const c = await s.from('books_catalog').select('id', { count: 'exact' });
  check("count: 'exact' still counts all", 'count 5000, rows 1000', `count ${c.count}, rows ${c.data?.length}`, c.count === 5000 && c.data?.length === 1000);
  const d = await s.from('books_catalog').select('id', { count: 'exact', head: true });
  check("count: 'exact', head: true", '5000', d.count, d.count === 5000);
  const e = await s.rpc('all_books').select('id');
  check('RPC returning 5,000 rows → 1,000', '1000', e.data?.length ?? e.error?.message, e.data?.length === 1000);
  const t0 = performance.now();
  const f = await s.rpc('sleep_for', { seconds: 4 });
  check('read key: a 4 s statement (anon timeout 3 s) is cancelled', '57014 at ~3 s', `${f.error?.code ?? 'ran'} at ${((performance.now() - t0) / 1000).toFixed(1)} s`, f.error?.code === '57014');
  const g = await s.rpc('sleep_for', { seconds: 1 });
  check('read key: a 1 s statement runs', 'ok', g.error?.code ?? 'ok', !g.error);
  const h = await client(WRITE).rpc('sleep_for', { seconds: 4 });
  check('write key: a 4 s statement runs (service_role runs under the 120 s session timeout)', 'ok', h.error?.code ?? 'ok', !h.error);
  const cfg = su("select string_agg(r.rolname || ':' || array_to_string(s.setconfig, ','), ' ' order by r.rolname) from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname in ('anon','authenticated','authenticator')");
  check('role settings (conf/roles.sql)', 'anon 3s, authenticated 8s, authenticator 120s + lock 8s', cfg,
    /anon:statement_timeout=3s/.test(cfg) && /authenticated:statement_timeout=8s/.test(cfg) && /authenticator:.*statement_timeout=120s/.test(cfg) && /lock_timeout=8s/.test(cfg));
}

// ------------------------------------------------------------------------------------------------ writes
section = 'writes';
{
  const s = client(READ);
  const a = await s.from('cron_runs').insert({ cron: 'front-test', status: 'x' });
  check('read key: insert into a table without a write policy → refused', 'error', a.error ? `${a.status} ${a.error.code}` : 'ACCEPTED', Boolean(a.error));
  const b = await s.from('books_catalog').insert({ id: 'zz-front-test', title: 'x' });
  check('read key: insert into a read-policy table → refused', 'error', b.error ? `${b.status} ${b.error.code}` : 'ACCEPTED', Boolean(b.error));
  const before = su("select title from books_catalog where id = 'b00001'");
  const c = await s.from('books_catalog').update({ title: 'changed by a read key' }).eq('id', 'b00001');
  const after = su("select title from books_catalog where id = 'b00001'");
  check('read key: update → no row changes (RLS, as on Supabase)', 'unchanged', `${c.status}; ${before === after ? 'unchanged' : 'CHANGED'}`, before === after);
  const d = await s.from('books_catalog').delete().eq('id', 'b00002');
  const left = su("select count(*) from books_catalog where id = 'b00002'");
  check('read key: delete → no row removed', '1 left', `${d.status}; ${left} left`, left === '1');
  const w = client(WRITE);
  const e = await w.from('cron_runs').insert({ cron: 'front-test', status: 'x' }).select('id');
  const f = e.data?.[0] ? await w.from('cron_runs').delete().eq('id', e.data[0].id) : { error: { message: 'no insert' } };
  check('write key: insert + delete', 'ok', `${e.error?.message ?? e.status}, ${f.error?.message ?? f.status}`, !e.error && !f.error);
}

section = 'read key vs. views and guarded tables';
{
  const s = client(READ);
  const p = await s.from('pages').update({ text: 'x' }).eq('id', 'pg1').select('id');
  const pi = await s.from('pages').insert({ id: 'pg-new', book_id: 'b00001', text: 'x' });
  check("read key on a table guarded by auth.role() = 'service_role' (as `pages`): update / insert", '0 rows / refused',
    `${p.data?.length ?? p.error?.code} rows / ${pi.error ? 'refused ' + pi.error.code : 'ACCEPTED'}`, (p.data?.length ?? 0) === 0 && Boolean(pi.error));
  const pw = await client(WRITE).from('pages').update({ text: 'page 1' }).eq('id', 'pg1').select('id');
  check('write key on the same table: update', '1 row', `${pw.data?.length ?? pw.error?.code} rows`, pw.data?.length === 1);
  // Supabase's grant on an auto-updatable view, put back for this one check, then the kit's revoke again
  su('grant insert, update, delete on ia_incunabula to anon');
  const d1 = await s.from('ia_incunabula').delete().eq('id', 'ia1').select('id');
  const gone = su("select count(*) from ia_items where id = 'ia1'");
  su('revoke insert, update, delete, truncate on ia_incunabula from anon, authenticated');
  check("with Supabase's grants: read key deletes a base row through an owner's-rights view", 'shows the exposure',
    `deleted ${d1.data?.length ?? d1.error?.code}; base row left: ${gone}`, gone === '0');
  const d2 = await s.from('ia_incunabula').delete().eq('id', 'ia2').select('id');
  const left = su("select count(*) from ia_items where id = 'ia2'");
  check('with sql/read-key-hardening.sql: the same delete is refused', 'refused, row kept', `${d2.error ? 'refused ' + d2.error.code : 'ACCEPTED'}; left: ${left}`, Boolean(d2.error) && left === '1');
  const v = await s.from('ia_incunabula').select('id');
  check('… and the view still reads', '>0 rows', v.data?.length ?? v.error?.code, (v.data?.length ?? 0) > 0);
  const rf = await s.rpc('refresh_index_catalog_works');
  const rfw = await client(WRITE).rpc('refresh_index_catalog_works');
  check('refresh_index_catalog_works(): read key refused, write key runs', 'refused / ok', `${rf.error ? 'refused ' + rf.error.code : 'RAN'} / ${rfw.error?.code ?? 'ok'}`, Boolean(rf.error) && !rfw.error);
}

// ------------------------------------------------------------------------------------------------ cut-off
section = 'cut-off';
{
  const prev = keys['web-preview'].SUPABASE_ANON_KEY;
  const ok0 = (await req('/rest/v1/books_catalog?select=id&limit=1', { key: prev, apikey: prev })).status;
  keysPy('disable', 'web-preview');
  const t0 = performance.now();
  const r1 = await req('/rest/v1/books_catalog?select=id&limit=1', { key: prev, apikey: prev });
  const ms = Math.round(performance.now() - t0);
  const other = (await req('/rest/v1/books_catalog?select=id&limit=1', { key: READ, apikey: READ })).status;
  check('`keys.py disable web-preview` → its next request refused, no restart', '200 then 401', `${ok0} then ${r1.status} (${ms} ms after the update)`, ok0 === 200 && r1.status === 401);
  check('… web-prod untouched', '200', other, other === 200);
  keysPy('enable', 'web-preview');
  const r2 = (await req('/rest/v1/books_catalog?select=id&limit=1', { key: prev, apikey: prev })).status;
  check('`keys.py enable web-preview` → served again', '200', r2, r2 === 200);

  keysPy('disable', 'laptop', '--role', 'service_role');
  const lr = await client(keys.laptop.SUPABASE_ANON_KEY).from('books_catalog').select('id').limit(1);
  const lw = await client(keys.laptop.SUPABASE_SERVICE_ROLE_KEY).from('cron_runs').select('id').limit(1);
  check('disable only laptop\'s write key → its read key still works', 'read 200, write 401', `read ${lr.status}, write ${lw.status}`, lr.status === 200 && lw.status === 401);
  keysPy('enable', 'laptop');

  const old = keys.pipeline.SUPABASE_SERVICE_ROLE_KEY;
  keysPy('rotate', 'pipeline', '--url', FRONT, '--out', E.KEYS_DIR);
  const fresh = readEnv(`${E.KEYS_DIR}/pipeline.env`).SUPABASE_SERVICE_ROLE_KEY;
  const o = (await req('/rest/v1/cron_runs?select=id&limit=1', { key: old, apikey: old })).status;
  const n = (await req('/rest/v1/cron_runs?select=id&limit=1', { key: fresh, apikey: fresh })).status;
  check('`keys.py rotate pipeline` → old key refused, new key served', 'old 401, new 200', `old ${o}, new ${n}`, o === 401 && n === 200);
  const list = keysPy('list');
  check('`keys.py list` shows no key', 'no JWT in output', /eyJ/.test(list) ? 'LEAKED' : `${list.trim().split('\n').length} rows`, !/eyJ/.test(list));
}

// ------------------------------------------------------------------------------------------------ logs
section = 'logs';
{
  const all = Object.values(keys).flatMap((k) => [k.SUPABASE_ANON_KEY, k.SUPABASE_SERVICE_ROLE_KEY]).filter(Boolean);
  const sig = (k) => k.split('.')[2];
  for (const f of ['sl-pg-front.log', 'caddy.log', 'postgrest.log']) {
    const p = `${E.S}/log/${f}`;
    const txt = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    const leaked = all.filter((k) => txt.includes(sig(k))).length;
    check(`${f}: no key in the log (${txt.split('\n').length - 1} lines)`, '0 keys', `${leaked} keys`, leaked === 0 && (f !== 'sl-pg-front.log' || txt.length > 0));
  }
}

// ------------------------------------------------------------------------------------------------ SQL listener
section = 'sql listener';
const pw = fs.readFileSync(E.PIPELINE_PW_FILE, 'utf8').trim();
const url = (host, db = 'postgres', p = pw) => `postgresql://sl_pipeline:${encodeURIComponent(p)}@${host}:${E.PG_PORT}/${db}`;
async function tryConnect(cfg) {
  const c = new pg.Client({ ...cfg, connectionTimeoutMillis: 5000 });
  try { await c.connect(); const r = await c.query('select 1'); await c.end(); return r.rows.length ? 'connected' : '?'; }
  catch (e) { try { await c.end(); } catch {} return `refused: ${(e.code ?? '')} ${e.message.slice(0, 70)}`; }
}
const box = new pg.Client(pgConfig({ connectionString: url('127.0.0.1') }));
await box.connect();
{
  const who = (await box.query('select session_user, current_user, pg_backend_pid() as pid')).rows[0];
  // pg_stat_ssl hides another role's row from sl_owner, so the superuser reads it
  who.ssl = su(`select ssl from pg_stat_ssl where pid = ${Number(who.pid)}`) === 't';
  check('sl_pipeline from a listed address, TLS (pg-client.mjs) → in', 'session sl_pipeline, acting as sl_owner, ssl', `${who.session_user}, ${who.current_user}, ssl=${who.ssl}`,
    who.session_user === 'sl_pipeline' && who.current_user === 'sl_owner' && who.ssl === true);
  const noTls = await tryConnect({ connectionString: url('127.0.0.1'), ssl: false });
  check('sl_pipeline without TLS → refused', 'refused', noTls, noTls.startsWith('refused'));
  const v6 = await tryConnect({ ...pgConfig({ connectionString: url('[::1]') }) });
  check('sl_pipeline from an address not in the list (::1) → refused', 'refused', v6, v6.startsWith('refused'));
  const bad = await tryConnect({ ...pgConfig({ connectionString: url('127.0.0.1', 'postgres', 'wrong-password') }) });
  check('wrong password → refused', 'refused', bad, bad.startsWith('refused'));
  const otherDb = await tryConnect({ ...pgConfig({ connectionString: url('127.0.0.1', 'template1') }) });
  check('another database → refused', 'refused', otherDb, otherDb.startsWith('refused'));
  const sup = await tryConnect({ ...pgConfig({ connectionString: `postgresql://postgres:x@127.0.0.1:${E.PG_PORT}/postgres` }) });
  check('the superuser over TCP → refused', 'refused', sup, sup.startsWith('refused'));
}

// what the box login can and cannot do (each in its own transaction, rolled back unless it must commit)
section = 'box login can';
async function can(name, sql, { tx = true, expect = true } = {}) {
  let res;
  try {
    if (tx) await box.query('begin');
    for (const s of [].concat(sql)) res = await box.query(s);
    if (tx) await box.query('rollback');
    check(name, expect ? 'allowed' : 'refused', expect ? `allowed${res?.rows?.[0] ? ' ' + JSON.stringify(res.rows[0]).slice(0, 50) : ''}` : 'ALLOWED', expect);
  } catch (e) {
    if (tx) await box.query('rollback').catch(() => {});
    check(name, expect ? 'allowed' : 'refused', `refused: ${e.code} ${e.message.slice(0, 60)}`, !expect);
  }
}
await can('read every row of an RLS table (owner)', 'select count(*) from books_catalog');
await can('read a table with RLS and no policy at all', 'select count(*) from cron_runs');
await can('insert, update, delete', ["insert into cron_runs (cron, status) values ('t', 't')", "update books_catalog set title = title where id = 'b00003'", "delete from cron_runs where cron = 't'"]);
await can('SET statement_timeout = 0, maintenance_work_mem', ['set statement_timeout = 0', "set maintenance_work_mem = '256MB'"]);
await can('CREATE TABLE, ALTER, CREATE INDEX, CREATE POLICY, TRUNCATE, DROP', ['create table front_t (id int primary key, v text)', 'alter table front_t add column w int',
  'create index on front_t (v)', 'alter table front_t enable row level security', 'create policy p on front_t for select using (true)', 'truncate front_t', 'drop table front_t']);
await can('ALTER TABLE on a table from the dump', 'alter table books_catalog add column front_x int');
await can('CREATE OR REPLACE FUNCTION over one from the dump', "create or replace function sleep_for(seconds float) returns text language sql volatile as $$ select pg_sleep(seconds)::text || 'slept' $$");
await can('REFRESH MATERIALIZED VIEW', 'refresh materialized view explore_stats', { tx: false });
await can('CREATE INDEX CONCURRENTLY (outside a transaction)', ['create index concurrently front_ix on books_catalog (author)', 'drop index concurrently front_ix'], { tx: false });
await can('NOTIFY pgrst (reload the API schema)', "notify pgrst, 'reload schema'", { tx: false });
await can('CREATE TEMP TABLE', 'create temp table q (v int)');
{
  await box.query('create table front_new (id int primary key, note text)');
  const own = (await box.query("select pg_get_userbyid(relowner) as o, relacl::text as acl from pg_class where relname = 'front_new'")).rows[0];
  check('a table a script creates is owned by sl_owner, with the dump\'s default grants', 'sl_owner; anon, authenticated, service_role', `${own.o}; ${own.acl}`,
    own.o === 'sl_owner' && /anon=/.test(own.acl) && /service_role=/.test(own.acl));
  await box.query("notify pgrst, 'reload schema'");
  await new Promise((r) => setTimeout(r, 1500));
  const vis = await client(READ).from('front_new').select('id');
  check('… and the API serves it after the schema reload', '200', vis.status, vis.status === 200);
  await box.query('drop table front_new');
}

section = 'box login cannot';
await can('CREATE EXTENSION (not installed: pg_trgm)', 'create extension pg_trgm', { expect: false });
await can('ALTER SYSTEM', "alter system set work_mem = '1GB'", { tx: false, expect: false });
await can('COPY from a server file', "copy books_catalog (id) from '/etc/hostname'", { expect: false });
await can('read the caller table', 'select * from private.api_callers', { expect: false });
await can('re-enable a caller', "update private.api_callers set enabled = true", { expect: false });
await can('SET ROLE postgres', 'set role postgres', { expect: false });
await can('SET ROLE service_role', 'set role service_role', { expect: false });
await can('CREATE ROLE', 'create role front_x', { tx: false, expect: false });
await can('CREATE DATABASE', 'create database front_x', { tx: false, expect: false });
await can('CREATE SCHEMA', 'create schema front_x', { expect: false });
await can('terminate another role\'s session', "select pg_terminate_backend(pid) from pg_stat_activity where usename = 'authenticator' limit 1", { expect: false });
await can('CREATE PUBLICATION', 'create publication front_p for table books_catalog', { expect: false });
await can('ALTER ROLE sl_pipeline SUPERUSER', 'alter role sl_pipeline superuser', { tx: false, expect: false });
await can('change a pg_cron job (cron.alter_job to postgres)', "select cron.alter_job(job_id := (select jobid from cron.job limit 1), username := 'postgres')", { expect: false });
await box.end();

// ------------------------------------------------------------------------------------------------ cost
section = 'cost';
async function timeMany(url, key, n) {
  const ms = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const r = await fetch(`${url}/books_catalog?select=id&id=eq.b${String(1 + (i % 5000)).padStart(5, '0')}`, { headers: { Authorization: `Bearer ${key}` } });
    await r.arrayBuffer();
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  return { p50: ms[Math.floor(n * 0.5)], p90: ms[Math.floor(n * 0.9)], mean: ms.reduce((a, b) => a + b, 0) / n };
}
{
  const N = 1500;
  await timeMany(E.PGRST_URL, READ, 200); await timeMany(E.PGRST_BARE_URL, READ, 200);   // warm both pools
  const withCheck = [], bare = [];
  for (let round = 0; round < 3; round++) {    // interleaved, so drift on the box hits both alike
    withCheck.push(await timeMany(E.PGRST_URL, READ, N / 3));
    bare.push(await timeMany(E.PGRST_BARE_URL, READ, N / 3));
  }
  const avg = (xs, k) => xs.reduce((a, x) => a + x[k], 0) / xs.length;
  const w50 = avg(withCheck, 'p50'), b50 = avg(bare, 'p50'), w90 = avg(withCheck, 'p90'), b90 = avg(bare, 'p90');
  check(`per-request check over HTTP (${N} requests each, PostgREST direct, one-row select)`, 'measured',
    `p50 ${w50.toFixed(2)} vs ${b50.toFixed(2)} ms (+${(w50 - b50).toFixed(2)}); p90 ${w90.toFixed(2)} vs ${b90.toFixed(2)} ms`, true);
  const us = execFileSync('bash', ['-c', `${E.SU_CMD} -At 2>&1`], { input: `select set_config('request.jwt.claims', '${JSON.stringify(claimsOf(READ))}', false);
    do $$ declare t0 timestamptz := clock_timestamp(); begin
      for i in 1..20000 loop perform private.check_caller(); end loop;
      raise notice 'us %', round((extract(epoch from clock_timestamp() - t0) * 1e6 / 20000)::numeric, 1); end $$;`, encoding: 'utf8' }).match(/us ([\d.]+)/)?.[1];
  check('private.check_caller() inside Postgres (20,000 calls)', 'measured', `${us} µs per call`, Boolean(us));
  const viaFront = await timeMany(`${FRONT}/rest/v1`, READ, 500);
  const direct = await timeMany(E.PGRST_URL, READ, 500);
  check('Caddy hop (500 requests, front vs PostgREST direct)', 'measured', `p50 ${viaFront.p50.toFixed(2)} vs ${direct.p50.toFixed(2)} ms (+${(viaFront.p50 - direct.p50).toFixed(2)})`, true);
}

// ------------------------------------------------------------------------------------------------ report
let lastSection = '';
console.log('\n| | check | expected | got |\n|---|---|---|---|');
for (const r of rows) {
  if (r.section !== lastSection) { console.log(`| | **${r.section}** | | |`); lastSection = r.section; }
  console.log(`| ${r.pass ? 'pass' : '**FAIL**'} | ${r.name} | ${r.expected} | ${r.got.replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
}
const failed = rows.filter((r) => !r.pass).length;
console.log(`\nchecks: ${rows.length - failed}/${rows.length} pass`);
fs.writeFileSync(`${E.S}/checks.json`, JSON.stringify(rows, null, 1));
process.exit(failed ? 1 : 0);
