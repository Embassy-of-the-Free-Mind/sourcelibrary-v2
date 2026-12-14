#!/usr/bin/env node
// Write the app box's runtime environment (#1987) to stdout, as a systemd EnvironmentFile.
//
// PRIOR ART: infrastructure/web-box/make-env.mjs writes a reader box's env from a short ALLOWLIST, because a reader
// box must hold no write key at all. The app box is the opposite case: it serves sign-in, admin, keyed and write
// calls, so it needs what Vercel's functions have (OAuth client, email, payments, model keys, the cron secret the
// boxes' crons call it with). A hand-kept list of ~150 names would drift from the code the day after it was written,
// so the list is DERIVED: every `process.env.NAME` the app code (src/, next.config.ts) reads, minus a DENY list, with
// four values REPLACED by the app box's own:
//   MONGODB_URI                the `appbox` login (mongo-role.js): read bookstore, write the collections the app writes
//   SUPABASE_ANON_KEY,
//   SUPABASE_SERVICE_ROLE_KEY  the `app-box` caller's keys (keys.py; the write key's role is sl_app_box, pg-grants.sql)
//   AUTH_SECRET                production's: the session cookie must decode on both origins (README, "Sign-in")
// Production's own MONGODB_URI (readWrite on everything) and service_role key never reach the box: the script
// refuses a write key whose role is service_role and a Mongo URI that is not the appbox login.
//
// Run on main, where the production env file and a checkout live, and pipe straight to the box (nothing printed):
//   APP_MONGODB_URI=… APP_SUPABASE_ANON_KEY=… APP_SUPABASE_SERVICE_ROLE_KEY=… \
//     node --env-file=.env.production.local infrastructure/app-box/make-env.mjs \
//     | ssh root@<app box> 'install -m 0640 -g slapp /dev/stdin /etc/sl-app/env'
//   APP_SECRET=… node infrastructure/app-box/make-env.mjs --caddy | ssh root@<app box> 'install -m 0640 -g caddy /dev/stdin /etc/sl-app/caddy.env'
// It prints to stderr the NAMES it carried and left out, never a value.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Never carried: Vercel's own variables, production's full-power database logins, and build-host noise. */
export const DENY = [
  /^VERCEL/, /^NEXT_PUBLIC_VERCEL/, /^TURBO_/, /^NX_/,
  /^MONGODB_URI/, /^SUPABASE_DB_URL/, /^DATABASE_URL/, /^POSTGRES_/, /_DB_URL$/,
  /^NODE_ENV$/, /^PORT$/, /^HOSTNAME$/, /^PATH$/, /^HOME$/, /^NODE_OPTIONS$/, /^CI$/,
];
/** Set by this script, whatever the source environment says. */
const FIXED = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/srv/sl-app',
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  NEXT_PUBLIC_URL: 'https://sourcelibrary.org',
  AUTH_TRUST_HOST: 'true',
  // Auth.js reads AUTH_URL itself (no `process.env.AUTH_URL` in src/, so the derived list never carries it). Without it
  // the box builds every sign-in URL from the address Next is bound to: the first email sign-in through the box sent a
  // link to https://localhost:3301/... (#1987 dark run, 2026-12-11). Vercel production has the same value.
  AUTH_URL: 'https://sourcelibrary.org',
  SL_PUBLIC_ORIGIN: 'https://sourcelibrary.org',
  // The cookie Vercel sets (src/lib/auth.ts): same name, Domain=.sourcelibrary.org.
  SL_SHARED_SESSION_COOKIE: '1',
  // The app box's pages load CSS and JS from /_app/_next/static (its Caddy), never the reader boxes' /_box.
  SL_ASSET_PREFIX: '/_app',
  // Client identity from CF-Connecting-IP / CF-IPCountry, which Caddy sets from the Worker's headers only.
  SL_BOX_CLIENT_IDENTITY: 'cloudflare',
  NODE_OPTIONS: '--max-old-space-size=3584',
};

/** The env var names the app code reads. */
export function namesReadByApp(root = ROOT) {
  const out = execFileSync('git', ['grep', '-hoE', String.raw`process\.env(\.[A-Z][A-Z0-9_]*|\[['"][A-Z][A-Z0-9_]*['"]\])`, '--', 'src', 'next.config.ts', 'instrumentation.ts'],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const names = new Set(out.split('\n').map((l) => (l.match(/[A-Z][A-Z0-9_]*/) || [])[0]).filter(Boolean));
  // `const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID } = process.env;` (src/lib/shelf.ts, src/lib/storage.ts)
  let destructured = '';
  try {
    destructured = execFileSync('git', ['grep', '-hoE', String.raw`\{[A-Za-z0-9_,: \t]+\}\s*=\s*process\.env\b`, '--', 'src', 'next.config.ts'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { /* no match: exit 1 */ }
  for (const m of destructured.matchAll(/\b([A-Z][A-Z0-9_]+)\b/g)) names.add(m[1]);
  return [...names].sort();
}

function jwtRole(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')).role ?? null; } catch { return null; }
}

/**
 * The env file's entries from a source environment. Throws with every problem at once (names only).
 * @returns {{ env: Record<string,string>, carried: string[], missing: string[], denied: string[] }}
 */
export function buildEnv(src, names) {
  const problems = [];
  for (const k of ['APP_MONGODB_URI', 'APP_SUPABASE_ANON_KEY', 'APP_SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL', 'MONGODB_DB', 'AUTH_SECRET']) {
    if (!src[k]) problems.push(`${k} is missing or empty`);
  }
  const user = (String(src.APP_MONGODB_URI || '').match(/^mongodb(?:\+srv)?:\/\/([^:@/]+)[:@]/) || [])[1];
  if (src.APP_MONGODB_URI && decodeURIComponent(user || '') !== 'appbox') problems.push('APP_MONGODB_URI is not a URI for the appbox login (mongo-role.js)');
  if (src.APP_SUPABASE_SERVICE_ROLE_KEY && jwtRole(src.APP_SUPABASE_SERVICE_ROLE_KEY) !== 'sl_app_box') {
    problems.push(`APP_SUPABASE_SERVICE_ROLE_KEY's role is ${JSON.stringify(jwtRole(src.APP_SUPABASE_SERVICE_ROLE_KEY))}, not sl_app_box (keys.py mint --callers app-box)`);
  }
  if (src.APP_SUPABASE_ANON_KEY && jwtRole(src.APP_SUPABASE_ANON_KEY) !== 'anon') problems.push('APP_SUPABASE_ANON_KEY is not an anon key');
  if (src.AUTH_SECRET && src.AUTH_SECRET.length < 32) problems.push('AUTH_SECRET is shorter than 32 characters: not production\'s');

  const env = {};
  const carried = [];
  const missing = [];
  const denied = [];
  for (const k of names) {
    if (k in FIXED || ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'AUTH_SECRET', 'SUPABASE_URL', 'MONGODB_DB'].includes(k)) continue;
    if (DENY.some((re) => re.test(k))) { denied.push(k); continue; }
    const v = src[k];
    if (v === undefined) { missing.push(k); continue; }
    // Set but empty: a "sensitive" Vercel variable pulled as empty. Carrying it would turn a feature off silently.
    if (v === '') { problems.push(`${k} is set but empty (unreadable): pull production's env first`); continue; }
    // A trailing newline is an artifact of how the value was pasted into Vercel (ZENODO_ACCESS_TOKEN, 2026-12-11);
    // an EnvironmentFile line cannot hold it. Cut it; a newline inside a value still refuses below.
    env[k] = v.replace(/[\r\n]+$/, '');
    carried.push(k);
  }
  if (problems.length) throw new Error(`make-env (app box): refusing to write an env:\n  ${problems.join('\n  ')}`);

  const [base, query = ''] = src.APP_MONGODB_URI.split('?');
  // Writes go to the primary; reads the app makes on the primary too, as on Vercel (no readPreference override).
  Object.assign(env, FIXED, {
    MONGODB_URI: query ? `${base}?${query}` : base,
    MONGODB_DB: src.MONGODB_DB,
    SUPABASE_URL: src.SUPABASE_URL,
    SUPABASE_ANON_KEY: src.APP_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: src.APP_SUPABASE_SERVICE_ROLE_KEY,
    AUTH_SECRET: src.AUTH_SECRET,
  });
  for (const [k, v] of Object.entries(env)) if (/[\n\r]/.test(v)) throw new Error(`make-env (app box): ${k} has a newline`);
  return { env, carried, missing, denied };
}

export function buildCaddyEnv(src) {
  if (!src.APP_SECRET || src.APP_SECRET.length < 32) throw new Error('make-env (app box): APP_SECRET (the Worker\'s APP_SECRET) is missing or shorter than 32 characters');
  return { SL_APP_SITE: src.APP_SITE || 'app1.sourcelibrary.org:8443', SL_APP_TLS: 'internal', SL_APP_SECRET: src.APP_SECRET };
}

function main() {
  try {
    if (process.argv.includes('--caddy')) {
      for (const [k, v] of Object.entries(buildCaddyEnv(process.env))) process.stdout.write(`${k}=${v}\n`);
      return;
    }
    const { env, carried, missing, denied } = buildEnv(process.env, namesReadByApp());
    console.error(`make-env (app box): carried ${carried.length} names the app reads; not set here (the code default applies): ${missing.join(' ') || 'none'}; denied: ${denied.join(' ') || 'none'}`);
    for (const [k, v] of Object.entries(env)) process.stdout.write(`${k}=${v}\n`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
