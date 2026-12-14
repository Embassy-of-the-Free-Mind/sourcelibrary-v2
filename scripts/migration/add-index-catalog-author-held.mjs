#!/usr/bin/env node
/**
 * Run the author-held migration (session port 5432, which allows DDL).
 *
 *   node --env-file=.env.production.local scripts/migration/add-index-catalog-author-held.mjs
 *
 * Idempotent. Until 2026-12 this discovered a Supabase pooler region by trial; the project was
 * left on 2026-11-28 (#943), so it now uses the one connection helper.
 */
import { readFileSync } from 'node:fs';
import { newPgClient, hasSupabaseDbUrl } from '../lib/pg-client.mjs';

if (!hasSupabaseDbUrl()) { console.error('Missing SUPABASE_DB_URL'); process.exit(1); }

const sql = readFileSync(new URL('./add-index-catalog-author-held.sql', import.meta.url), 'utf8');

const client = newPgClient({ direct: true, connectionTimeoutMillis: 4000 });
await client.connect();

try {
  await client.query(sql);
  console.log('Migration applied.');

  const r = await client.query(`
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_name = 'index_catalog_entries'
      AND column_name LIKE 'author_held%'
    ORDER BY column_name;
  `);
  console.log('New columns:');
  for (const row of r.rows) console.log(`  ${row.column_name}  ${row.data_type}`);
} catch (e) {
  console.error('Migration failed:', e.message);
  process.exit(1);
} finally {
  await client.end();
}
