#!/usr/bin/env node
/**
 * Check the pages archive database after an export: row counts per table and
 * per book, and the date of the newest archived page.
 *
 * The archive is a separate small Postgres (eu-west-1) that holds the page
 * text exported from finished import jobs. Connects through the pooler in
 * session mode, so it works from any network.
 *
 * Usage:
 *   node scripts/migration/verify-pages-archive.mjs
 *   node scripts/migration/verify-pages-archive.mjs --books   (per-book page counts)
 *
 * PRIOR ART: scripts/migration/load-pages-copy.mjs — that one bulk-loads the main
 * pages table over COPY; it does not read the archive or report counts.
 */

import pg from 'pg';

const PGHOST = 'aws-0-eu-west-1.pooler.supabase.com';
const PGPORT = 5432;
const PGUSER = 'postgres.xqwhbqehghparypxakiz';
const PGPASSWORD = process.env.PGPASSWORD || 'MXEXVVvHM2snhV9DeXRczq';

const TABLES = ['pages_archive', 'import_jobs', 'users'];

async function main() {
  const client = new pg.Client({
    host: PGHOST,
    port: PGPORT, user: PGUSER, password: PGPASSWORD,
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20000,
  });
  await client.connect();

  for (const t of TABLES) {
    const { rows } = await client.query(`select count(*)::int as n from ${t}`);
    console.log(`${t.padEnd(16)} ${rows[0].n}`);
  }

  const { rows: newest } = await client.query('select max(archived_at) as at from pages_archive');
  console.log(`newest page      ${newest[0].at ? newest[0].at.toISOString() : '-'}`);

  if (process.argv.includes('--books')) {
    const { rows } = await client.query(
      'select book_code, count(*)::int as pages from pages_archive group by book_code order by book_code');
    for (const r of rows) console.log(`  ${r.book_code}  ${r.pages}`);
  }

  await client.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
