/**
 * scripts/lib/pg-client.mjs always sets TLS, and scripts/audit/pg-client-tls.mjs refuses a pg
 * client built without it (#508). No database is opened here: pgConfig() is pure and the clients
 * are built but never connected.
 */
import { describe, it, expect } from 'vitest';
import { pgConfig, newPgClient, newPgPool, PG_TLS, supabaseDbUrl, stripSslParams, hasSupabaseDbUrl } from '../../scripts/lib/pg-client.mjs';
import { scanSource, argsHaveTls } from '../../scripts/audit/pg-client-tls.mjs';

const URL6543 = 'postgresql://u:p@db.example.invalid:6543/postgres';
const env = { SUPABASE_DB_URL: URL6543 };

describe('pg-client helper', () => {
  it('sets TLS on every config', () => {
    expect(pgConfig({ env }).ssl).toBe(PG_TLS);
    expect(pgConfig({ connectionString: URL6543 }).ssl).toEqual({ rejectUnauthorized: false });
    expect(pgConfig({ host: 'h', user: 'u', password: 'p' }).ssl).toBe(PG_TLS);
    expect(Object.isFrozen(PG_TLS)).toBe(true);
  });

  it('throws when SUPABASE_DB_URL is unset, with no fallback', () => {
    expect(() => pgConfig({ env: {} })).toThrow(/SUPABASE_DB_URL is not set/);
    expect(() => supabaseDbUrl({ env: { SUPABASE_DB_URL: '  ' } })).toThrow();
    expect(hasSupabaseDbUrl({})).toBe(false);
    expect(hasSupabaseDbUrl(env)).toBe(true);
  });

  it('refuses a caller-supplied ssl option, even a truthy one', () => {
    expect(() => pgConfig({ env, ssl: false })).toThrow(/do not pass `ssl`/);
    expect(() => pgConfig({ env, ssl: { rejectUnauthorized: false } })).toThrow();
  });

  it('direct swaps the pooler port for the session port', () => {
    expect(pgConfig({ env, direct: true }).connectionString).toBe('postgresql://u:p@db.example.invalid:5432/postgres');
    expect(pgConfig({ connectionString: URL6543, direct: true }).connectionString).toContain(':5432/');
    expect(pgConfig({ env }).connectionString).toBe(URL6543);
  });

  it('drops sslmode so the URL cannot override the ssl option', () => {
    expect(stripSslParams(`${URL6543}?sslmode=disable`)).toBe(URL6543);
    expect(stripSslParams(`${URL6543}?application_name=x&sslmode=require&ssl=false`)).toBe(`${URL6543}?application_name=x`);
    expect(stripSslParams(URL6543)).toBe(URL6543);
    expect(stripSslParams(`${URL6543}?sslrootcert=/x.pem&uselibpqcompat=true`)).toBe(URL6543);
  });

  it('passes other options through and builds unconnected Client and Pool', async () => {
    expect(pgConfig({ env, max: 2, statement_timeout: 0 })).toMatchObject({ max: 2, statement_timeout: 0 });
    const c = newPgClient({ connectionString: URL6543 });
    expect(c.ssl).toEqual({ rejectUnauthorized: false });
    const p = newPgPool({ connectionString: URL6543, max: 1 });
    expect(p.options.ssl).toEqual({ rejectUnauthorized: false });
    await p.end();
  });
});

describe('pg-client-tls lint', () => {
  it('flags a pg client with no ssl', () => {
    const src = "import pg from 'pg';\nconst c = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL });\n";
    expect(scanSource(src)).toMatchObject({ constructs: 1, noTls: [2] });
  });

  it('flags aliased, pooled, createRequire and variable-config clients', () => {
    expect(scanSource("import pg from 'pg';\nconst { Client: PgClient } = pg;\nnew PgClient({ connectionString: u });").noTls).toEqual([3]);
    expect(scanSource("import pg from 'pg';\nnew pg.Pool({\n  connectionString: u,\n  max: 4,\n});").noTls).toEqual([2]);
    expect(scanSource("const { Client } = createRequire(import.meta.url)('pg');\nnew Client(cfg);").noTls).toEqual([2]);
    expect(scanSource("const { default: pg } = await import('pg');\nnew pg.Client(url);").noTls).toEqual([2]);
  });

  it('accepts inline TLS, refuses ssl: false', () => {
    expect(scanSource("import pg from 'pg';\nnew pg.Client({ connectionString: u, ssl: { rejectUnauthorized: false } });").noTls).toEqual([]);
    expect(argsHaveTls('{ connectionString: u, ssl: false }')).toBe(false);
    expect(argsHaveTls('{ ssl: undefined }')).toBe(false);
    expect(argsHaveTls('{ ssl: true }')).toBe(true);
    // an apostrophe in a comment must not hide the closing paren
    expect(scanSource("import pg from 'pg';\nnew pg.Client({ connectionString: u, // don't\n});\nnew pg.Client({ ssl: { rejectUnauthorized: false } });").noTls).toEqual([2]);
  });

  it('ignores files that do not load pg, and refuses the postgres package', () => {
    expect(scanSource("import { MongoClient } from 'mongodb';\nnew MongoClient(uri); new Client({});").constructs).toBe(0);
    expect(scanSource("import postgres from 'postgres';\nconst sql = postgres(url);").postgresJs).toBe(true);
  });
});
