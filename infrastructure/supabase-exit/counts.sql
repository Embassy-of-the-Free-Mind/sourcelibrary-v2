-- One row per table: schema.table, count(*). Run with psql -At -F <tab>. Same query on the live and the restored side.
select format('select %L, count(*) from %I.%I', n.nspname||'.'||c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r','m') and n.nspname <> 'information_schema' and n.nspname not like 'pg\_%'
order by n.nspname, c.relname
\gexec
