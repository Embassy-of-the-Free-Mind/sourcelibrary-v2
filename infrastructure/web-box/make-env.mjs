#!/usr/bin/env node
// Write the reader-origin box's runtime environment (#8384) to stdout, from an ALLOWLIST.
//
// PRIOR ART: the #8374 shadow run's run-env.mjs (job scratch, not in the repo) — the same
// allowlist, written as an EnvironmentFile for systemd instead of a spawn() env.
//
// Run where the production env file lives, and pipe straight to the box, so no value is
// ever printed or written on disk outside the box:
//
//   BOX_MONGODB_URI=… GUARD_MONGO_HOSTS=… node --env-file=.env.production.local infrastructure/web-box/make-env.mjs \
//     | ssh root@<box> 'install -m 0640 -g slweb /dev/stdin /etc/sl-web/env'
//
// (README, "Database": how the two values are built on main from the files there, without printing them.)
//
// Trap 4: reader pages need only Mongo (read, plus the page-view writes), Supabase (anon key, read) and an AUTH_SECRET
// to decode no session at all. No model, email, payment, storage-write or service-role key
// is copied, so a page that needs one fails loudly on the box instead of spending. One exception, gated on the
// spend meters being writable: AI_GATEWAY_API_KEY for question search's re-ranker (#1446, below).
// AUTH_SECRET is fresh, never production's: a signed-in reader is never sent here (the
// Worker sends only requests without a session cookie), and a stray cookie must not decode.
import { randomBytes } from 'node:crypto';

// Since #886 the box reads our own replica set over the private network with its own login, `webbox` (role
// slWebBox: read on bookstore, insert/createIndex on api_usage, insert/update on analytics_agent_requests,
// insert/update/createIndex on bot_reads (#917); created
// by infrastructure/mongo-selfhost/listener/users.js). Pass that URI as BOX_MONGODB_URI and the members' private
// addresses as GUARD_MONGO_HOSTS. There is no fallback to production's MONGODB_URI: that login can write anything.
// PROVENANCE_SECRET_KEY: the key src/lib/provenance.ts marks translated text with. Without it a box serves unmarked
// text (it degrades silently), so copies taken from a box page cannot be traced (#1314, Derek's yes 2026-11-29).
const need = ['BOX_MONGODB_URI', 'GUARD_MONGO_HOSTS', 'MONGODB_DB', 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'PROVENANCE_SECRET_KEY'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`make-env: missing ${missing.join(', ')} — refusing to write a partial env`);
  process.exit(1);
}

// A seed list (h1:port,h2:port) is not a WHATWG URL, so the URI is handled as a string.
const raw = process.env.BOX_MONGODB_URI;
const user = (raw.match(/^mongodb:\/\/([^:@/]+)[:@]/) || [])[1];
if (!user || (decodeURIComponent(user) !== 'webbox' && process.env.BOX_ALLOW_OTHER_USER !== '1')) {
  console.error('make-env: BOX_MONGODB_URI is not a mongodb:// URI for the webbox login — refusing (BOX_ALLOW_OTHER_USER=1 to override)');
  process.exit(1);
}
// secondaryPreferred: reads go to the visible secondary, and still answer from the primary when that secondary is
// down (the set has one visible secondary; the third member is hidden). `secondary` alone would fail every page
// while it is down.
const rp = process.env.BOX_READ_PREFERENCE || 'secondaryPreferred';
const [base, query = ''] = raw.split('?');
const params = query.split('&').filter((kv) => kv && !/^readPreference=/i.test(kv));
const mongoUri = `${base.includes('/', 'mongodb://'.length) ? base : `${base}/`}?${[...params, `readPreference=${rp}`].join('&')}`;

const env = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/srv/sl-web',
  NODE_ENV: 'production',
  NEXT_TELEMETRY_DISABLED: '1',
  MONGODB_URI: mongoUri,
  MONGODB_DB: process.env.MONGODB_DB,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
  PROVENANCE_SECRET_KEY: process.env.PROVENANCE_SECRET_KEY,
  NEXT_PUBLIC_URL: 'https://sourcelibrary.org',
  AUTH_SECRET: randomBytes(32).toString('hex'),
  AUTH_TRUST_HOST: 'true',
  // #8383: absolute redirects from the public origin, not the bind address.
  SL_PUBLIC_ORIGIN: 'https://sourcelibrary.org',
  // Trap 1: the box's pages load CSS and JS from /_box/_next/static (Caddy).
  SL_ASSET_PREFIX: '/_box',
  // Trap 2: client identity from CF-Connecting-IP / CF-IPCountry, which Caddy sets from the
  // Worker's headers and nothing else.
  SL_BOX_CLIENT_IDENTITY: 'cloudflare',
  NODE_OPTIONS: '--require /etc/sl-web/guard.cjs --max-old-space-size=4096',
  // The guard lets through exactly the writes the webbox role allows that a reader render makes, and refuses the
  // rest (guard.cjs, #886): the page-view row in api_usage, its indexes, the agent-request upsert, and the crawler-read
  // upsert in bot_reads with its indexes (#917). Wire commands, not role actions: an upsert is one `update` command,
  // so `insert` on bot_reads stays refused here although the role must allow it for the upsert.
  // tests/web-box-guard-writes.test.ts checks this list against the role (users.js) and the code that writes.
  GUARD_MONGO_WRITES: process.env.BOX_GUARD_MONGO_WRITES
    || 'bookstore.api_usage:insert,createIndexes;bookstore.analytics_agent_requests:update;bookstore.bot_reads:update,createIndexes',
  // Our own set's members (private addresses, comma-separated): the guard refuses any other database host.
  GUARD_MONGO_HOSTS: process.env.GUARD_MONGO_HOSTS,
  GUARD_LOG: '/srv/sl-web/log/guard.jsonl',
  GUARD_STATS: '/srv/sl-web/log/stats/mongo',
  GUARD_APP_DIR: '/srv/sl-web/current',
};

// The guard's read list (#1609), off unless asked for: BOX_GUARD_MONGO_READS="$(node infrastructure/web-box/
// read-scope.mjs --guard)" makes the guard refuse a read outside the collections the webbox role grants `find` on;
// with BOX_GUARD_MONGO_READS_MODE=log it only logs them (README, "Database: read scope"). Not a secret: collection
// names, all in the public registry.
if (process.env.BOX_GUARD_MONGO_READS) {
  env.GUARD_MONGO_READS = process.env.BOX_GUARD_MONGO_READS;
  if (process.env.BOX_GUARD_MONGO_READS_MODE === 'log') env.GUARD_MONGO_READS_MODE = 'log';
}

// Reader policy (#886; #904 review 909-1): the switches that decide what an anonymous reader gets must match
// production, or a box serves what Vercel withholds (METERED_READER unset = the whole text past the free sample).
// There is NO default here. A default is a copy of production on the day it was written, and it goes on being
// written after production changes, with no signal. Each value must come from the environment this runs in (pull
// production's env first; README, "Reader policy"), and a missing, empty (a "sensitive" Vercel variable pulls as
// empty) or malformed value stops the script before anything reaches the box.
const READER_POLICY = {
  METERED_READER: { // the free sample, then a sign-in (src/lib/free-preview.ts)
    ok: (v) => v === '1' || (v === '0' && process.env.BOX_ALLOW_UNMETERED === '1'),
    want: "'1' ('0' only with BOX_ALLOW_UNMETERED=1: it serves the whole text past the free sample)",
  },
  API_AUTH_ENFORCE: { ok: (v) => v === '0' || v === '1', want: "'0' or '1'" }, // src/lib/api-auth.ts
  API_ANON_LIMIT_PER_HOUR: { ok: (v) => /^[1-9][0-9]*$/.test(v), want: 'a positive integer' }, // src/lib/api-auth.ts
  AUTHOR_THESAURUS_READPATH: { ok: (v) => ['0', '1', 'true', 'false'].includes(v), want: "'0', '1', 'true' or 'false'" },
};
// Unset on production (Vercel API, 2026-11-24), so the code's default IS production's value and the box writes
// nothing. If production ever sets one, the pulled env carries it and it is copied; set but empty (unreadable) stops.
const READER_POLICY_IF_SET = [
  'READ_PAGE_BUDGET', // src/lib/read-budget.ts
  'API_ANON_PAGES_PER_DAY', 'API_ASSISTANT_PAGES_PER_DAY', 'API_SESSION_PAGES_PER_DAY', // src/lib/api-budget.ts
  'IMAGE_GATE_ENFORCE', 'IMAGE_ANON_PAGES_PER_DAY', 'IMAGE_SESSION_PAGES_PER_DAY', // src/lib/image-gate.ts
  'API_ASSISTANT_LIMIT_PER_HOUR', 'API_SESSION_LIMIT_PER_HOUR', // src/lib/api-auth.ts
];
// Rendering, not gating: which entity records a landing page shows (src/lib/canonical-entities.ts). It is a
// "sensitive" Vercel variable, so its value cannot be read back; copied when readable, else the code default
// (off), with a note. It never decides whether text is served.
const RENDER_IF_READABLE = ['CANONICAL_ENTITIES_READPATH'];

const policyErrors = [];
for (const [k, { ok, want }] of Object.entries(READER_POLICY)) {
  const v = process.env[k];
  if (v === undefined) policyErrors.push(`${k} is missing`);
  else if (v === '') policyErrors.push(`${k} is empty (unreadable: a "sensitive" variable, or a stale pull)`);
  else if (!ok(v)) policyErrors.push(`${k}=${v} is not ${want}`);
  else env[k] = v;
}
for (const k of READER_POLICY_IF_SET) {
  const v = process.env[k];
  if (v === '') policyErrors.push(`${k} is set but empty (unreadable) — production sets it, so its value must be known`);
  else if (v !== undefined) env[k] = v;
}
if (policyErrors.length) {
  console.error(`make-env: reader policy — refusing to write an env that may serve what production withholds:\n  ${policyErrors.join('\n  ')}\n`
    + 'Pull production\'s variables first (README, "Reader policy"): there is no default.');
  process.exit(1);
}
for (const k of RENDER_IF_READABLE) {
  if (process.env[k]) env[k] = process.env[k];
  else console.error(`make-env: note: ${k} not readable here; the box uses the code default (rendering only, not gating)`);
}
// AI_GATEWAY_API_KEY (#1446): question search's re-ranker (/api/search, the Librarian's find_passages) authenticates
// to Vercel AI Gateway with it where there is no Vercel OIDC token, as on a box. Its spend caps are counted in
// Mongo: the month's dollars in ai_usage, the day's searches in rate_limits. A box that cannot write both would
// spend without being counted (the rate limit drops to a per-process count, the month's meter never moves), so the
// key is copied only when GUARD_MONGO_WRITES allows both writes; otherwise it is left out, with a note, and the box
// serves searches in search order, unranked. The webbox role must allow the same writes (users.js).
// Wire commands, as guard.cjs matches them: logAiUsage inserts; checkRateLimitShared creates its TTL index and
// counts with findOneAndUpdate (findAndModify on the wire).
const GATEWAY_METER_WRITES = [[`${env.MONGODB_DB}.ai_usage`, 'insert'], [`${env.MONGODB_DB}.rate_limits`, 'findandmodify'],
  [`${env.MONGODB_DB}.rate_limits`, 'createindexes']];
if (process.env.AI_GATEWAY_API_KEY) {
  const allowed = new Map(env.GUARD_MONGO_WRITES.split(';').map((p) => p.trim()).filter(Boolean)
    .map((p) => [p.split(':')[0].trim(), new Set((p.split(':')[1] || '').split(',').map((c) => c.trim().toLowerCase()))]));
  const unmetered = GATEWAY_METER_WRITES.filter(([ns, cmd]) => !allowed.get(ns)?.has(cmd)).map(([ns, cmd]) => `${ns}:${cmd}`);
  if (unmetered.length) console.error(`make-env: note: AI_GATEWAY_API_KEY left out — GUARD_MONGO_WRITES lacks ${unmetered.join(', ')}, so the re-ranker's spend would not be counted`);
  else env.AI_GATEWAY_API_KEY = process.env.AI_GATEWAY_API_KEY;
}

// Not secret: shown so the operator sees what the box will gate with.
console.error(`make-env: reader policy ${[...Object.keys(READER_POLICY), ...READER_POLICY_IF_SET].filter((k) => k in env).map((k) => `${k}=${env[k]}`).join(' ')}`);

for (const [k, v] of Object.entries(env)) {
  if (/[\n\r]/.test(v)) { console.error(`make-env: ${k} has a newline`); process.exit(1); }
  process.stdout.write(`${k}=${v}\n`);
}
