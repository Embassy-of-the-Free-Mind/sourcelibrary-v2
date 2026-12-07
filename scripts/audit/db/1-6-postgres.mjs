#!/usr/bin/env node
/**
 * 1-6-postgres.mjs — Postgres (Supabase) for the database audit, v3 #704 sections 1, 2, 3 and 6.
 *
 * PRIOR ART: infrastructure/postgres-selfhost/bench/bench.mjs (PR #690) — times the app's query shapes on
 *   Supabase against the rehearsal copy; it reads no catalogue. scripts/maintenance/ensure-indexes.mjs —
 *   MongoDB only. Nothing in scripts/ read pg_stat_user_indexes, pg_stat_statements or cron.job_run_details.
 *
 * Reads, all catalogue and statistics views, no table rows (the personal-data tables are sized, never read):
 *   Supabase: pg_class sizes per table (heap, TOAST, indexes), pg_stat_user_tables (live/dead rows, vacuum),
 *     pg_stat_user_indexes (scans since the statistics reset), pg_stat_statements (top shapes by total time and
 *     by calls), cron.job + cron.job_run_details (what the 12 scheduled jobs are, how long they run, failures),
 *     settings that size memory, and the vector indexes.
 *   Rehearsal copy on sl-web-1 (restored 2026-11-20 from the 2026-11-18 dump, so it has no bloat): the same
 *     sizes. Supabase minus rehearsal, table by table, is bloat plus three days of growth.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/1-6-postgres.mjs [--out DIR] [--no-rehearsal]
 * Writes DIR/1-6-postgres.json.
 */
import { supabaseClient, rehearsalQuery, closeAll, writeJson, table, GB, MB, OUT_DIR } from './lib/targets.mjs';

const SIZES = `
  select n.nspname as schema, c.relname as name, c.reltuples::bigint as est_rows,
         pg_relation_size(c.oid) as heap_bytes,
         coalesce(pg_total_relation_size(c.reltoastrelid), 0) as toast_bytes,
         pg_indexes_size(c.oid) as index_bytes,
         pg_total_relation_size(c.oid) as total_bytes
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'm', 'p') and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
  order by pg_total_relation_size(c.oid) desc`;

const sb = await supabaseClient();
const q = async (sql) => (await sb.query(sql)).rows;
const out = { measured_at: new Date().toISOString() };

out.database_bytes = (await q('select pg_database_size(current_database()) as b'))[0].b;
out.settings = await q(`select name, setting, reset_val, unit from pg_settings where name in ('shared_buffers','effective_cache_size','work_mem','maintenance_work_mem','max_connections','max_wal_size','statement_timeout','idle_in_transaction_session_timeout','autovacuum','track_io_timing')`);
out.stats_reset = (await q('select stats_reset from pg_stat_database where datname = current_database()'))[0]?.stats_reset;
out.tables = await q(SIZES);
const tstat = await q(`select schemaname as schema, relname as name, n_live_tup, n_dead_tup, seq_scan, seq_tup_read, idx_scan, n_tup_ins, n_tup_upd, n_tup_del, n_tup_hot_upd, last_autovacuum, last_autoanalyze, last_analyze from pg_stat_user_tables`);
const tkey = (r) => `${r.schema}.${r.name}`;
const tmap = new Map(tstat.map((r) => [tkey(r), r]));
for (const t of out.tables) Object.assign(t, tmap.get(tkey(t)) || {});

out.indexes = await q(`
  select s.schemaname as schema, s.relname as table, s.indexrelname as index, s.idx_scan, s.idx_tup_read,
         pg_relation_size(s.indexrelid) as bytes, i.indisunique as unique, i.indisprimary as primary,
         am.amname as method, pg_get_indexdef(s.indexrelid) as def
  from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid
  join pg_class ic on ic.oid = s.indexrelid join pg_am am on am.oid = ic.relam
  order by pg_relation_size(s.indexrelid) desc`);
// prefix-redundant btree indexes: same table, column list a strict prefix of another index's
const colsOf = (def) => (def.match(/USING btree \(([^)]*)\)/) || [])[1]?.split(',').map((s) => s.trim()) || null;
for (const a of out.indexes) {
  const ca = a.method === 'btree' && !/ WHERE /.test(a.def) ? colsOf(a.def) : null;
  if (!ca || a.unique) continue;
  const b = out.indexes.find((x) => x !== a && x.table === a.table && x.schema === a.schema && x.method === 'btree' && !/ WHERE /.test(x.def) && (colsOf(x.def) || []).length > ca.length && ca.every((c, i) => colsOf(x.def)[i] === c));
  if (b) a.prefix_of = b.index;
}

try {
  out.pg_stat_statements_info = (await q('select dealloc, stats_reset from pg_stat_statements_info'))[0];
  const st = `select queryid::text, calls, round(total_exec_time)::bigint as total_ms, round(mean_exec_time::numeric, 1) as mean_ms, round(max_exec_time)::bigint as max_ms, rows, shared_blks_read, shared_blks_hit, left(regexp_replace(query, '\\s+', ' ', 'g'), 1500) as query, r.rolname as role from pg_stat_statements s left join pg_roles r on r.oid = s.userid where s.dbid = (select oid from pg_database where datname = current_database())`;
  out.statements_by_total = await q(`${st} order by total_exec_time desc limit 40`);
  out.statements_by_calls = await q(`${st} order by calls desc limit 25`);
  // the relation each statement is about: the first public table, view or function it reads or writes
  out.statements_by_relation = await q(`select coalesce((regexp_match(query, '(?:FROM|INTO|UPDATE|JOIN)\\s+"?public"?\\."?([a-z_0-9]+)'))[1], (regexp_match(query, '(?:FROM|INTO|UPDATE|VIEW CONCURRENTLY)\\s+(?:public\\.)?([a-z_0-9]+)'))[1], 'other') as relation, r.rolname as role, count(*)::int as shapes, sum(calls)::bigint as calls, round(sum(total_exec_time))::bigint as total_ms, sum(shared_blks_read)::bigint as blks_read from pg_stat_statements s left join pg_roles r on r.oid = s.userid group by 1, 2 order by 5 desc limit 40`);
  // every shape, small columns only: two snapshots hours apart give the CURRENT rate (--diff an earlier file)
  writeJson(`pgss-${out.measured_at.replace(/[:.]/g, '')}.json`, { measured_at: out.measured_at, rows: await q(`select queryid::text as id, calls::bigint, round(total_exec_time)::bigint as total_ms, rows::bigint, r.rolname as role, left(regexp_replace(query, '\\s+', ' ', 'g'), 400) as query from pg_stat_statements s left join pg_roles r on r.oid = s.userid`) });
  out.statements_total = (await q(`select count(*)::int as shapes, sum(calls)::bigint as calls, round(sum(total_exec_time))::bigint as total_ms from pg_stat_statements`))[0];
} catch (e) { out.pg_stat_statements_error = e.message; }

try {
  out.cron_jobs = await q(`select jobid, jobname, schedule, active, left(regexp_replace(command, '\\s+', ' ', 'g'), 240) as command from cron.job order by jobid`);
  out.cron_runs_7d = await q(`select jobid, count(*)::int as runs, sum((status <> 'succeeded')::int)::int as failed,
      round(avg(extract(epoch from end_time - start_time))::numeric, 2) as avg_s, round(max(extract(epoch from end_time - start_time))::numeric, 1) as max_s,
      max(start_time) as last_start, (array_agg(left(return_message, 160) order by start_time desc) filter (where status <> 'succeeded'))[1] as last_error
    from cron.job_run_details where start_time > now() - interval '7 days' group by jobid order by jobid`);
  out.cron_run_details_rows = (await q('select count(*)::bigint as n, pg_total_relation_size(\'cron.job_run_details\') as bytes, min(start_time) as oldest from cron.job_run_details'))[0];
} catch (e) { out.cron_error = e.message; }

out.cache_hit = (await q(`select round(100.0 * sum(heap_blks_hit) / nullif(sum(heap_blks_hit + heap_blks_read), 0), 2) as heap_hit_pct, round(100.0 * sum(idx_blks_hit) / nullif(sum(idx_blks_hit + idx_blks_read), 0), 2) as idx_hit_pct from pg_statio_user_tables`))[0];
out.connections = await q(`select usename, application_name, state, count(*)::int from pg_stat_activity where datname = current_database() group by 1, 2, 3 order by 4 desc limit 20`);

if (!process.argv.includes('--no-rehearsal')) {
  try {
    out.rehearsal = { database_bytes: (await rehearsalQuery('select pg_database_size(\'postgres\') as b'))[0].b, tables: await rehearsalQuery(SIZES), indexes: await rehearsalQuery(`select schemaname as schema, relname as table, indexrelname as index, pg_relation_size(indexrelid) as bytes from pg_stat_user_indexes`) };
  } catch (e) { out.rehearsal = { error: e.message.slice(0, 200) }; }
}

const diffFrom = process.argv.includes('--diff') ? process.argv[process.argv.indexOf('--diff') + 1] : null;
if (diffFrom) {
  const { readFileSync, readdirSync } = await import('node:fs');
  const before = JSON.parse(readFileSync(diffFrom, 'utf8'));
  const nowFile = readdirSync(OUT_DIR).filter((f) => f.startsWith('pgss-')).sort().pop();
  const after = JSON.parse(readFileSync(`${OUT_DIR}/${nowFile}`, 'utf8'));
  const hours = (Date.parse(after.measured_at) - Date.parse(before.measured_at)) / 3.6e6;
  const b = new Map(before.rows.map((r) => [`${r.id}:${r.role}`, r]));
  const d = after.rows.map((r) => { const o = b.get(`${r.id}:${r.role}`) || { calls: 0, total_ms: 0 }; return { ...r, d_calls: Number(r.calls) - Number(o.calls), d_ms: Number(r.total_ms) - Number(o.total_ms) }; }).filter((r) => r.d_calls > 0).sort((x, y) => y.d_ms - x.d_ms);
  const rel = (q) => (q.match(/(?:FROM|INTO|UPDATE|JOIN)\s+"?public"?\."?([a-z_0-9]+)/) || q.match(/(?:FROM|INTO|UPDATE|CONCURRENTLY)\s+(?:public\.)?([a-z_0-9]+)/) || [])[1] || 'other';
  const byRel = Object.values(d.reduce((m, r) => { const k = `${rel(r.query)}|${r.role}`; m[k] = m[k] || { relation: rel(r.query), role: r.role, calls: 0, ms: 0 }; m[k].calls += r.d_calls; m[k].ms += r.d_ms; return m; }, {})).sort((x, y) => y.ms - x.ms);
  out.current_rate = { from: before.measured_at, to: after.measured_at, hours: Math.round(hours * 100) / 100, db_seconds_per_hour: Math.round(d.reduce((s, r) => s + r.d_ms, 0) / 1000 / hours), by_relation: byRel.slice(0, 25).map((r) => ({ ...r, calls_per_h: Math.round(r.calls / hours), db_s_per_h: Math.round(r.ms / 1000 / hours), mean_ms: Math.round(r.ms / r.calls) })), top: d.slice(0, 30).map((r) => ({ role: r.role, calls_per_h: Math.round(r.d_calls / hours), db_s_per_h: Math.round(r.d_ms / 1000 / hours), mean_ms: Math.round(r.d_ms / r.d_calls), query: r.query.slice(0, 300) })) };
  console.log(`\nCurrent rate over ${out.current_rate.hours} h: ${out.current_rate.db_seconds_per_hour} DB-seconds per hour`);
  console.log(table(out.current_rate.by_relation.map((r) => ({ relation: r.relation, role: r.role, calls_per_h: r.calls_per_h, db_s_per_h: r.db_s_per_h, mean_ms: r.mean_ms }))));
}
const file = writeJson('1-6-postgres.json', out);
const rmap = new Map((out.rehearsal?.tables || []).map((t) => [tkey(t), t]));
console.log(`Supabase database ${GB(out.database_bytes)} GB; rehearsal copy ${GB(out.rehearsal?.database_bytes)} GB; statistics since ${out.stats_reset}`);
console.log(table(out.tables.slice(0, 30).map((t) => ({ table: tkey(t), rows: Number(t.n_live_tup ?? t.est_rows), total_GB: GB(Number(t.total_bytes)), heap_GB: GB(Number(t.heap_bytes)), toast_GB: GB(Number(t.toast_bytes)), index_GB: GB(Number(t.index_bytes)), dead_pct: t.n_live_tup ? Math.round((100 * t.n_dead_tup) / (Number(t.n_live_tup) + Number(t.n_dead_tup))) : null, rehearsal_GB: GB(Number(rmap.get(tkey(t))?.total_bytes)), seq_scans: Number(t.seq_scan) }))));
const unused = out.indexes.filter((i) => Number(i.idx_scan) === 0 && !i.unique && !i.primary);
console.log(`\nIndexes never scanned since ${out.stats_reset} (not unique/primary): ${unused.length}, ${GB(unused.reduce((s, i) => s + Number(i.bytes), 0))} GB`);
console.log(table(unused.slice(0, 20).map((i) => ({ index: i.index, table: i.table, MB: MB(Number(i.bytes)), method: i.method }))));
console.log('\nTop statements by total time:');
console.log(table((out.statements_by_total || []).slice(0, 15).map((s) => ({ calls: Number(s.calls), total_s: Math.round(Number(s.total_ms) / 1000), mean_ms: Number(s.mean_ms), role: s.role, query: s.query.slice(0, 90) }))));
console.log('\npg_cron jobs, last 7 days:');
const runs = new Map((out.cron_runs_7d || []).map((r) => [r.jobid, r]));
console.log(table((out.cron_jobs || []).map((j) => ({ id: Number(j.jobid), name: j.jobname, schedule: j.schedule, active: j.active, runs: runs.get(j.jobid)?.runs, failed: runs.get(j.jobid)?.failed, avg_s: Number(runs.get(j.jobid)?.avg_s), max_s: Number(runs.get(j.jobid)?.max_s), command: j.command.slice(0, 60) }))));
console.log(`\nwrote ${file}`);
await closeAll();
