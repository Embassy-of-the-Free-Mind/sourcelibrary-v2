-- A row count of one table, read as the superuser without running anybody's code (v3 #983 item 2).
-- PRIOR ART: backup/restore-drill.sh counted with a bare `select count(*) from public.page_translations`; whoever can
-- act as sl_owner (the box login) could have swapped that table for a view that calls a function, and the drill's
-- superuser would then run the function. Nothing in this repo pinned such a read. Run as the superuser:
--
--   psql -X -At -v ON_ERROR_STOP=1 -v rel=public.page_translations -f front/sql/plain-count.sql
--
-- Prints the count, or fails (exit 3) without reading the relation when it is not a plain table: a view, a
-- materialized view, a partitioned or foreign table, or a table with inheritance children. A count(*) over a plain
-- heap runs no user code: no trigger fires on a read, a superuser is exempt from row-level policies, and no column
-- is read. search_path is pg_catalog, so nothing named here resolves to an object in `public`; the lock holds the
-- relation by oid to the end, so it cannot be dropped, renamed or swapped between the check and the read.
\set ON_ERROR_STOP 1
\set QUIET 1
SET search_path = pg_catalog;
BEGIN TRANSACTION READ ONLY;
LOCK TABLE :rel IN ACCESS SHARE MODE;
SELECT (c.relkind = 'r' AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhparent = c.oid)) AS plain_table,
       c.relkind AS relkind
  FROM pg_class c WHERE c.oid = :'rel'::regclass \gset
\if :plain_table
SELECT count(*) FROM ONLY :rel;
ROLLBACK;
\else
\warn plain-count.sql: :rel is not a plain table (relkind :relkind, or it has inheritance children): not read
DO $$ BEGIN RAISE EXCEPTION 'plain-count.sql: not a plain table; nothing in it was run'; END $$;
\endif
