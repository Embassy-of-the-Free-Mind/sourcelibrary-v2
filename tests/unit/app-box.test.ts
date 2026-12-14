/**
 * The app box (#1987): what it may write, what its env carries, the Access policy it is put behind, and the stop's
 * new kind. Pure checks; the build-and-start check is infrastructure/app-box/app-check.mjs.
 *
 * Why each matters:
 *   - the Mongo role and the Postgres grants are generated from one list (write-scope.json). Edited by hand, one of
 *     them drifts and the box either cannot write what the app writes or can write what it does not.
 *   - make-env.mjs must never carry production's full-power logins, or a VERCEL_* variable (the app would take a
 *     Vercel code path), and must refuse a "sensitive" variable pulled as empty (a feature silently off).
 *   - keys.py: adding the app-box caller must not give any other caller the new role by default.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import path from 'path';
// @ts-expect-error: .mjs without types
import { renderBlock, withBlock, scopeFromRefs, GRANT_FILES } from '../../infrastructure/app-box/write-scope.mjs';
// @ts-expect-error: .mjs without types
import { buildEnv, buildCaddyEnv, namesReadByApp } from '../../infrastructure/app-box/make-env.mjs';
// @ts-expect-error: .mjs without types
import { policyEmails, staffEmails, staffLeftOut, appBody, policyBody, DESTINATIONS } from '../../infrastructure/app-box/access-apply.mjs';
// @ts-expect-error: .mjs without types
import { assess, failedRow } from '../../scripts/audit/web-origin-fallbacks.mjs';
// @ts-expect-error: .mjs without types
import { probeHeaders } from '../../scripts/uptime-monitor.mjs';

const ROOT = path.resolve(__dirname, '../..');
const scope = JSON.parse(readFileSync(path.join(ROOT, 'infrastructure/app-box/write-scope.json'), 'utf8'));
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

describe('write scope: one list, two grants', () => {
  it('mongo-role.js and pg-grants.sql hold exactly the generated block for write-scope.json', () => {
    for (const [kind, file] of Object.entries(GRANT_FILES as Record<string, string>)) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${path.basename(file)}: run infrastructure/app-box/write-scope.mjs --write`).toContain(renderBlock(kind, scope));
      expect(withBlock(text, kind, scope)).toBe(text);
    }
  });

  it('holds the sign-in collections and nothing from scripts or _archived', () => {
    for (const c of ['users', 'accounts', 'verification_tokens', 'memberships', 'api_keys']) expect(scope.mongo).toHaveProperty(c);
    for (const files of Object.values(scope.mongo) as string[][]) {
      for (const f of files) expect(f.startsWith('src/') || f.startsWith('@auth/')).toBe(true);
      expect(files.some((f) => f.includes('/_archived/'))).toBe(false);
    }
  });

  it('scopeFromRefs keeps only live src/ writers', () => {
    const s = scopeFromRefs({
      mongo: { a: { writes: ['src/x.ts'] }, b: { writes: ['scripts/y.mjs'] }, c: { writes: ['src/app/_archived/z.ts'] } },
      postgres: { t: { writes: ['src/lib/t.ts'] } },
    });
    // The Auth.js adapter's four and the sign-in stores the registry does not list (write-scope.mjs UNREGISTERED).
    expect(Object.keys(s.mongo)).toEqual(['a', 'accounts', 'passkey_challenges', 'passkeys', 'sessions', 'signin_codes', 'users', 'verification_tokens']);
    expect(Object.keys(s.postgres)).toEqual(['t']);
  });

  it('the Postgres role writes only the listed tables and cannot log in', () => {
    const sql = readFileSync(GRANT_FILES.postgres, 'utf8');
    expect(sql).toMatch(/CREATE ROLE sl_app_box NOLOGIN/);
    const writes = [...sql.matchAll(/GRANT INSERT, UPDATE, DELETE ON public\.(\w+) TO sl_app_box/g)].map((m) => m[1]);
    expect(writes).toEqual(Object.keys(scope.postgres));
    expect(sql).not.toMatch(/GRANT (ALL|TRUNCATE)/);
  });

  it('the Mongo role grants no drop, rename or admin action', () => {
    const js = readFileSync(GRANT_FILES.mongo, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    expect(js).toMatch(/actions: \['insert', 'update', 'remove', 'createIndex'\]/);
    expect(js).not.toMatch(/dropCollection|renameCollection|readWrite|dbAdmin/);
    expect(js).toMatch(/authenticationRestrictions/);
  });
});

describe('make-env (app box)', () => {
  const src = {
    APP_MONGODB_URI: 'mongodb://appbox:pw@10.0.0.2:27017,10.0.0.3:27017/?replicaSet=rs0&authSource=admin',
    APP_SUPABASE_ANON_KEY: jwt({ role: 'anon' }),
    APP_SUPABASE_SERVICE_ROLE_KEY: jwt({ role: 'sl_app_box' }),
    SUPABASE_URL: 'https://pg.example',
    MONGODB_DB: 'bookstore',
    AUTH_SECRET: 'x'.repeat(40),
    MONGODB_URI: 'mongodb+srv://web:production@atlas/',
    SUPABASE_SERVICE_ROLE_KEY: jwt({ role: 'service_role' }),
    VERCEL_ENV: 'production',
    RESEND_API_KEY: 're_x',
  };
  const names = ['MONGODB_URI', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_ENV', 'VERCEL_URL', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY', 'AUTH_SECRET'];

  it('replaces the database logins with the app box own and carries what the app reads', () => {
    const { env, carried, missing, denied } = buildEnv(src, names);
    expect(env.MONGODB_URI).toMatch(/^mongodb:\/\/appbox:/);
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe(src.APP_SUPABASE_SERVICE_ROLE_KEY);
    expect(env.AUTH_SECRET).toBe(src.AUTH_SECRET);
    expect(env.SL_SHARED_SESSION_COOKIE).toBe('1');
    expect(env.SL_ASSET_PREFIX).toBe('/_app');
    expect(env.RESEND_API_KEY).toBe('re_x');
    expect(carried).toEqual(['RESEND_API_KEY']);
    expect(missing).toEqual(['STRIPE_SECRET_KEY']);
    expect(denied).toEqual(['MONGODB_URI', 'VERCEL_ENV', 'VERCEL_URL']);
    expect(Object.keys(env).filter((k) => k.startsWith('VERCEL'))).toEqual([]);
    expect(Object.values(env)).not.toContain(src.MONGODB_URI);
    expect(Object.values(env)).not.toContain(src.SUPABASE_SERVICE_ROLE_KEY);
  });

  it('refuses production\'s service_role key, another Mongo login, and a value pulled as empty', () => {
    expect(() => buildEnv({ ...src, APP_SUPABASE_SERVICE_ROLE_KEY: jwt({ role: 'service_role' }) }, names)).toThrow(/not sl_app_box/);
    expect(() => buildEnv({ ...src, APP_MONGODB_URI: 'mongodb://web:pw@h/' }, names)).toThrow(/appbox login/);
    expect(() => buildEnv({ ...src, STRIPE_SECRET_KEY: '' }, names)).toThrow(/STRIPE_SECRET_KEY is set but empty/);
    expect(() => buildEnv({ ...src, AUTH_SECRET: 'short' }, names)).toThrow(/AUTH_SECRET/);
  });

  it('reads the names from the app code, destructuring included', () => {
    const n = namesReadByApp(ROOT);
    for (const k of ['AUTH_SECRET', 'RESEND_API_KEY', 'R2_SECRET_ACCESS_KEY', 'CRON_SECRET']) expect(n).toContain(k);
  });

  it('caddy env: refuses a short secret', () => {
    expect(() => buildCaddyEnv({ APP_SECRET: 'x' })).toThrow();
    expect(buildCaddyEnv({ APP_SECRET: 'y'.repeat(40) })).toMatchObject({ SL_APP_TLS: 'internal' });
  });
});

describe('keys.py: the app-box caller', () => {
  it('app-box gets anon and sl_app_box; every other caller keeps anon and service_role', () => {
    const py = String.raw`
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('keys', sys.argv[1]); k = importlib.util.module_from_spec(spec); spec.loader.exec_module(k)
print(json.dumps({c: k.CALLER_ROLES.get(c, k.DEFAULT_ROLES) for c in k.CALLERS + ['app-box']} | {'_in_callers': 'app-box' in k.CALLERS, '_var': k.ROLES['sl_app_box']}))`;
    const r = spawnSync('python3', ['-I', '-c', py, path.join(ROOT, 'infrastructure/postgres-selfhost/front/keys.py')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout);
    expect(got['app-box']).toEqual(['anon', 'sl_app_box']);
    expect(got['web-prod']).toEqual(['anon', 'service_role']);
    expect(got.pipeline).toEqual(['anon', 'service_role']);
    expect(got['web-box']).toEqual(['anon']);
    expect(got._in_callers).toBe(false);
    expect(got._var).toBe('SUPABASE_SERVICE_ROLE_KEY');
  });
});

describe('access-apply', () => {
  it('protects /admin and /platform with the staff list, and refuses a malformed list', () => {
    expect(DESTINATIONS).toEqual(['sourcelibrary.org/admin', 'sourcelibrary.org/platform']);
    expect(staffEmails(' A@x.org, b@y.org ,a@x.org')).toEqual(['a@x.org', 'b@y.org']);
    expect(() => staffEmails('a@x.org,not-an-email')).toThrow(/not an email/);
    expect(policyBody(['a@x.org'])).toMatchObject({ decision: 'allow', include: [{ email: { email: 'a@x.org' } }] });
    const app = appBody('pol', ['idp']);
    expect(app.destinations.map((d: { uri: string }) => d.uri)).toEqual(DESTINATIONS);
    expect(app.policies).toEqual([{ id: 'pol', precedence: 1 }]);
  });
  it('names the membership superadmins the env list would lock out', () => {
    expect(staffLeftOut(['a@x.org'], ['A@x.org ', 'b@y.org', 'b@y.org'])).toEqual(['b@y.org']);
    expect(staffLeftOut(['a@x.org'], ['a@x.org', '', null])).toEqual(['(no email)', '(no email)']);
    expect(staffLeftOut(['a@x.org', 'b@y.org'], ['b@y.org'])).toEqual([]);
  });
  it('builds the policy from memberships and the env list, so no superadmin is left out', () => {
    const rows = ['A@x.org ', 'b@y.org', null];
    expect(policyEmails('a@x.org,c@z.org', rows)).toEqual(['a@x.org', 'c@z.org', 'b@y.org']);
    expect(policyEmails(undefined, rows)).toEqual(['a@x.org', 'b@y.org']);
    expect(staffLeftOut(policyEmails('', rows), rows)).toEqual(['(no email)']);
  });
});

describe('the stop: kind app (#1987)', () => {
  const row = (o: Record<string, unknown>) => ({ n: 1, percent: 0, ...o });
  it('a 4xx from the app box is the route answer, not a failure', () => {
    expect(failedRow(row({ kind: 'app', outcome: 'box', status: 403 }))).toBe(false);
    expect(failedRow(row({ kind: 'app', outcome: 'fallback', status: 200 }))).toBe(true);
  });
  it('the app box failing alone says APP_PERCENT, and stays out of the per-box lines', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row({ kind: 'app', outcome: i < 20 ? 'fallback' : 'box', reason: 'bucket', box: 'app1', status: 200, errors: 'app1:timeout' }));
    const v = assess(rows);
    expect(v.level).toBe('fail');
    expect(v.appOnly).toBe(true);
    expect(v.apiOnly).toBe(false);
    expect(v.boxes).toEqual({});
    expect(v.summary).toMatch(/APP_PERCENT to 0/);
  });
});

describe('uptime probe: the operator pass', () => {
  const pass = 'a'.repeat(64);
  it('is sent only by an endpoint that asks, only to our host', () => {
    expect(probeHeaders({ operatorPass: true }, 'https://sourcelibrary.org/_app/healthz', { SL_EDGE_OPERATOR_PASS: pass })['X-SL-Operator-Pass']).toBe(pass);
    expect(probeHeaders({}, 'https://sourcelibrary.org/', { SL_EDGE_OPERATOR_PASS: pass })['X-SL-Operator-Pass']).toBeUndefined();
    expect(probeHeaders({ operatorPass: true }, 'https://example.com/', { SL_EDGE_OPERATOR_PASS: pass })['X-SL-Operator-Pass']).toBeUndefined();
  });
});
