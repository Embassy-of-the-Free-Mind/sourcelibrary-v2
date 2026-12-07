-- Take the superuser out of scheduled jobs and off `public` (v3 #978, review finding 1).
-- PRIOR ART: sql/superuser-jobs-check.sql finds the jobs; sql/owner-role.sql makes sl_owner. This moves the jobs.
-- Run as the superuser on the primary, from this directory, after reading the check's output:
--
--   sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d postgres -f front/sql/superuser-jobs-fix.sql
--
-- What it does (idempotent):
--   1. sql/owner-role.sql: public's objects move from postgres to sl_owner (so the jobs can still reach them).
--   2. sl_cron: LOGIN (pg_cron refuses to run a job as a role without it), NO password, not a superuser, a member
--      of sl_owner (INHERIT: the owner's rights without SET ROLE). With no password it cannot sign in over the
--      network whatever pg_hba says (scram/md5 need one); pg_cron starts its jobs as background workers, which
--      need no sign-in. So cron.use_background_workers must be on: refused below otherwise.
--   3. Every pg_cron job run by a superuser whose command does not mention the `cron` schema runs as sl_cron from
--      now on (cron.alter_job). A job that cleans pg_cron's own tables (`cron.…`) needs the superuser: it is left
--      and listed, for a human to read; the check then still FAILs until it is rewritten or removed, or the
--      listener is installed with --accept-superuser-jobs and the reason recorded on the issue.
--   4. Every superuser's default search_path becomes pg_catalog only, so a superuser session (a hand-run psql, a
--      job left as postgres) never resolves an unqualified name to something sl_owner made in `public`. Hand-run
--      SQL as the superuser then names public objects in full (`public.books`), or sets search_path itself,
--      knowing it runs sl_owner's code with superuser rights.
\set ON_ERROR_STOP 1
\ir owner-role.sql
DO $$
DECLARE j record; r record; moved int := 0; left_ int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sl_cron') THEN
    CREATE ROLE sl_cron LOGIN INHERIT;
  END IF;
  ALTER ROLE sl_cron LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;
  GRANT sl_owner TO sl_cron;

  IF to_regclass('cron.job') IS NOT NULL THEN
    IF coalesce(current_setting('cron.use_background_workers', true), 'off') <> 'on' THEN
      RAISE EXCEPTION 'cron.use_background_workers is off: pg_cron would sign sl_cron in over libpq, and sl_cron has no password. Set cron.use_background_workers = on (and max_worker_processes room for the jobs) and restart Postgres, then run this again';
    END IF;
    FOR j IN SELECT c.jobid, c.jobname, c.command FROM cron.job c JOIN pg_roles s ON s.rolname = c.username
              WHERE s.rolsuper ORDER BY c.jobid
    LOOP
      IF j.command ~* '\mcron\.' THEN
        RAISE NOTICE 'superuser-jobs-fix: job % (%) left as the superuser: it names the cron schema: %', j.jobid, j.jobname, left(j.command, 120);
        left_ := left_ + 1;
      ELSE
        PERFORM cron.alter_job(job_id := j.jobid, username := 'sl_cron');
        moved := moved + 1;
      END IF;
    END LOOP;
  END IF;

  FOR r IN SELECT rolname FROM pg_roles WHERE rolsuper LOOP
    EXECUTE format('ALTER ROLE %I SET search_path = pg_catalog', r.rolname);
  END LOOP;
  RAISE NOTICE 'superuser-jobs-fix: % job(s) now run as sl_cron, % left as the superuser; superusers'' search_path = pg_catalog', moved, left_;
END $$;
