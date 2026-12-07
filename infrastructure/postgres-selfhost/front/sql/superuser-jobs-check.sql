-- Which scheduled jobs run as a superuser, and what in `public` they call (v3 #978, review finding 1).
-- PRIOR ART: none; CUTOVER.md lists the 12 pg_cron jobs by id but not who runs them. READ-ONLY: one read-only
-- transaction, no object created. Run on sl-pg-1 before front/listener.sh (which runs it itself and refuses on FAIL):
--
--   sudo -u postgres psql -X -At -d postgres -f front/sql/superuser-jobs-check.sql
--
-- Why it matters: the box login acts as sl_owner, which owns (and may CREATE OR REPLACE) every function, table,
-- trigger and operator in `public`. A job that a superuser runs and that touches anything in `public` (a
-- function it calls, a trigger, a column default, an index expression or a check on a table it writes) runs
-- code sl_owner wrote, with superuser rights. So ANY job run by a superuser fails the check, active or not
-- (an inactive one is one `update cron.job set active = true` away); the lines below only show where it reaches.
-- The fix: sql/superuser-jobs-fix.sql (jobs run as sl_cron, a non-superuser member of sl_owner).
-- Last line: `RESULT: PASS …` or `RESULT: FAIL …`.
\set ON_ERROR_STOP 1
\pset footer off
BEGIN TRANSACTION READ ONLY;
SELECT to_regclass('cron.job') IS NOT NULL AS has_cron \gset
\if :has_cron
SELECT format('job %s %s user=%s superuser=%s active=%s: %s', j.jobid, coalesce(j.jobname, '-'), j.username,
              coalesce(r.rolsuper::text, 'no such role'), j.active, left(regexp_replace(j.command, '\s+', ' ', 'g'), 160))
  FROM cron.job j LEFT JOIN pg_roles r ON r.rolname = j.username ORDER BY j.jobid;
-- functions named in a superuser job's command (direct calls; what those call in turn is not traced)
WITH sj AS (SELECT j.jobid, j.command FROM cron.job j JOIN pg_roles r ON r.rolname = j.username WHERE r.rolsuper),
tok AS (SELECT DISTINCT sj.jobid, lower(m[1]) AS sch, lower(m[2]) AS name
          FROM sj, regexp_matches(sj.command, '(?:([A-Za-z_][A-Za-z0-9_$]*)\.)?([A-Za-z_][A-Za-z0-9_$]*)\s*\(', 'g') m)
SELECT format('  job %s calls %I.%I(%s), owner %s%s%s', t.jobid, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), pg_get_userbyid(p.proowner),
              CASE WHEN o.rolsuper THEN ' (superuser)' ELSE ' (NOT a superuser: its code runs as the job''s superuser)' END,
              CASE WHEN p.prosecdef THEN ', security definer' ELSE '' END)
  FROM tok t JOIN pg_proc p ON p.proname = t.name JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_roles o ON o.oid = p.proowner
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'cron')
   AND (t.sch IS NULL OR n.nspname = t.sch)
 ORDER BY 1;
-- relations a superuser job names, their owner, and the triggers on them (each runs as the job's user)
WITH sj AS (SELECT j.jobid, j.command FROM cron.job j JOIN pg_roles r ON r.rolname = j.username WHERE r.rolsuper),
tok AS (SELECT DISTINCT sj.jobid, lower(m[1]) AS sch, lower(m[2]) AS name
          FROM sj, regexp_matches(sj.command, '(?:([A-Za-z_][A-Za-z0-9_$]*)\.)?([A-Za-z_][A-Za-z0-9_$]*)', 'g') m)
SELECT format('  job %s names %s %I.%I, owner %s%s', t.jobid,
              CASE c.relkind WHEN 'm' THEN 'matview' WHEN 'v' THEN 'view' ELSE 'table' END, n.nspname, c.relname,
              pg_get_userbyid(c.relowner),
              coalesce('; triggers: ' || (SELECT string_agg(format('%s → %s (owner %s)', tg.tgname, tg.tgfoid::regprocedure,
                                                    pg_get_userbyid(tp.proowner)), ', ')
                                            FROM pg_trigger tg JOIN pg_proc tp ON tp.oid = tg.tgfoid
                                           WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal), ''))
  FROM tok t JOIN pg_class c ON c.relname = t.name AND c.relkind IN ('r', 'p', 'm', 'v', 'f')
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'cron') AND (t.sch IS NULL OR n.nspname = t.sch)
 ORDER BY 1;
SELECT format('superuser %s: search_path %s', r.rolname,
              coalesce((SELECT substring(array_to_string(s.setconfig, ',') from 'search_path=([^,]*)') FROM pg_db_role_setting s
                         WHERE s.setrole = r.oid AND s.setdatabase = 0 AND array_to_string(s.setconfig, ',') LIKE '%search_path=%'),
                       'the server default (public is on it: a hand session can run sl_owner''s code unawares)'))
  FROM pg_roles r WHERE r.rolsuper ORDER BY 1;
SELECT CASE WHEN count(*) FILTER (WHERE r.rolsuper) = 0
            THEN format('RESULT: PASS (%s pg_cron job(s), none run by a superuser)', count(*))
            ELSE format('RESULT: FAIL: %s of %s pg_cron job(s) run as a superuser (job %s). Fix: front/sql/superuser-jobs-fix.sql',
                        count(*) FILTER (WHERE r.rolsuper), count(*),
                        string_agg(j.jobid::text, ', ' ORDER BY j.jobid) FILTER (WHERE r.rolsuper)) END
  FROM cron.job j LEFT JOIN pg_roles r ON r.rolname = j.username;
\else
SELECT 'RESULT: PASS (pg_cron is not installed: no job runs on a schedule)';
\endif
ROLLBACK;
