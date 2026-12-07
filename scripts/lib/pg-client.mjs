/**
 * One door for a script's own Postgres connection (#508): every `pg` Client or Pool a script
 * builds comes from here, and every one of them speaks TLS.
 *
 * PRIOR ART: scripts/lib/translation-text-repair.mjs and scripts/lib/withdraw-page-vectors.mjs
 * read SUPABASE_DB_URL, but each builds its own client inline for one job; neither is a helper to
 * extend, so both now call this one. scripts/workers/vector-search/lib.mjs has a pgClient() too,
 * but it is deployed as a standalone copy (README there) and cannot import scripts/lib.
 *
 * WHY. The database cannot be told to refuse plain-text connections while any lane still opens
 * one: on 2026-11-18, 21 files built a client with no TLS setting at all. A client built here
 * always carries `ssl`, and scripts/audit/pg-client-tls.mjs (CI, `static` job) refuses a new
 * client built anywhere else.
 *
 * TLS today is `{ rejectUnauthorized: false }` — encrypted, certificate not verified — the same
 * setting the existing call sites used. Verifying the provider's certificate is a later PR and
 * changes PG_TLS here, in one place.
 *
 * The connection string comes from SUPABASE_DB_URL unless the caller passes its own. If it is
 * unset the call throws: there is no fallback address or password. Any `sslmode`/`ssl` parameter
 * in the string is dropped, because node-postgres lets a parsed `sslmode` silently override the
 * `ssl` option; TLS is decided here, not by whichever URL a box happens to hold.
 *
 * USAGE
 *   import { newPgClient, newPgPool } from '../lib/pg-client.mjs';
 *   const c = newPgClient();                    // SUPABASE_DB_URL, TLS on
 *   const c = newPgClient({ direct: true });    // session port 5432 instead of the 6543 pooler (DDL)
 *   const p = newPgPool({ max: 4 });            // any pg option except `ssl`
 *   if (!hasSupabaseDbUrl()) skip();            // optional lanes check before calling
 */
import { createRequire } from 'node:module';

/** The one TLS setting. Frozen so a caller cannot weaken it in place. */
export const PG_TLS = Object.freeze({ rejectUnauthorized: false });

const require = createRequire(import.meta.url);
let pgModule = null;
function loadPg() {
  if (!pgModule) pgModule = require('pg');
  return pgModule;
}

/** True when SUPABASE_DB_URL holds something. For lanes where Postgres is optional. */
export function hasSupabaseDbUrl(env = process.env) {
  return Boolean((env.SUPABASE_DB_URL || '').trim());
}

/** SUPABASE_DB_URL, trimmed. Throws when unset. `direct` swaps the 6543 pooler port for 5432. */
export function supabaseDbUrl({ direct = false, env = process.env } = {}) {
  const url = (env.SUPABASE_DB_URL || '').trim();
  if (!url) throw new Error('SUPABASE_DB_URL is not set: run with node --env-file=<env file> on a box that has it');
  return direct ? url.replace(':6543/', ':5432/') : url;
}

/** Drop ssl* (sslmode, sslcert, sslrootcert…) and uselibpqcompat query parameters: each one parsed
 * from the URL replaces the `ssl` option below, so TLS would be decided by the URL, not here. */
export function stripSslParams(connectionString) {
  const q = connectionString.indexOf('?');
  if (q < 0) return connectionString;
  const kept = connectionString.slice(q + 1).split('&').filter((kv) => kv && !/^(ssl[a-z]*|uselibpqcompat)=/i.test(kv));
  return connectionString.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '');
}

/**
 * The config object for `new pg.Client()` / `new pg.Pool()`, with TLS forced on.
 * `opts` takes any pg option except `ssl`, plus `direct` (see supabaseDbUrl). Without a
 * `connectionString` or `host`, SUPABASE_DB_URL is used.
 */
export function pgConfig(opts = {}) {
  const { direct = false, env, ...rest } = opts;
  if ('ssl' in rest) throw new Error('pg-client: do not pass `ssl`; TLS is set by scripts/lib/pg-client.mjs (#508)');
  const cfg = { ...rest };
  if (cfg.connectionString) {
    cfg.connectionString = stripSslParams(direct ? cfg.connectionString.replace(':6543/', ':5432/') : cfg.connectionString);
  } else if (!cfg.host) {
    cfg.connectionString = stripSslParams(supabaseDbUrl({ direct, env }));
  }
  cfg.ssl = PG_TLS;
  return cfg;
}

/** A `pg.Client` with TLS on. Not connected: call `await c.connect()`. */
export function newPgClient(opts = {}) {
  const pg = loadPg();
  return new pg.Client(pgConfig(opts));
}

/** A `pg.Pool` with TLS on. */
export function newPgPool(opts = {}) {
  const pg = loadPg();
  return new pg.Pool(pgConfig(opts));
}
