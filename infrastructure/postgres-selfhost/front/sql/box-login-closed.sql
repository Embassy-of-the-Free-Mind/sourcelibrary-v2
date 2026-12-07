-- Is any box login open? Run by the superuser-only scripts that run code in `public` (v3 #983 item 2).
-- PRIOR ART: sql/superuser-jobs-check.sql asks the same question of pg_cron's jobs; this asks it of the scripts a
-- person starts by hand as the superuser (the copy and restore steps: live-copy/post-copy.sh, live-copy/fresh-schema.sh,
-- restore/post-data.sh, live-copy/equality.py on the superuser path). READ-ONLY.
--
--   sudo -u postgres psql -X -At -d postgres -f front/sql/box-login-closed.sql     exit 0 = closed, exit 3 = open
--
-- Those scripts replay a dump's post-data, build indexes, refresh views and read every table as the superuser. Code
-- in `public` (a trigger, a check, a default, a view's function) then runs with superuser rights. That is safe only
-- while nobody else can change that code: no role that may log in with a password, is not a superuser and is a
-- member of sl_owner (the box login sl_pipeline, front/sql/box-role.sql). To run such a step with the listener
-- installed, close the login for its duration (`ALTER ROLE sl_pipeline NOLOGIN`, then `SELECT pg_terminate_backend(pid)
-- FROM pg_stat_activity WHERE usename = 'sl_pipeline'`), or uninstall the listener; open it again afterwards.
-- It sees whether a login is open NOW, not where code came from: code planted while it was open stays, and a dump
-- taken after the login was misused replays it as the superuser. Restore from a dump taken before (ACCESS.md).
\set ON_ERROR_STOP 1
\set QUIET 1
SELECT count(*) = 0 AS closed, coalesce(string_agg(a.rolname, ', ' ORDER BY a.rolname), '') AS who
  FROM pg_authid a
 WHERE a.rolcanlogin AND NOT a.rolsuper AND a.rolpassword IS NOT NULL
   AND coalesce(pg_has_role(a.oid, to_regrole('sl_owner'), 'MEMBER'), false) \gset
\if :closed
SELECT 'BOX LOGIN: closed (no password login can act as sl_owner)';
\else
\warn box-login-closed.sql: open: :who can log in and act as sl_owner, so it can change code this superuser step would run
DO $$ BEGIN RAISE EXCEPTION 'box login open: close it for this step (front/sql/box-login-closed.sql, header)'; END $$;
\endif
