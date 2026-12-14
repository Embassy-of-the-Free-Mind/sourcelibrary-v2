-- The codevibing database's roles (v3 #2227). Superuser in `postgres`; idempotent. Roles are cluster-wide, so each has
-- a name of its own; none is granted anything in the library's database or in `fundraising`.
-- PRIOR ART: ../fundraising/roles.sql — same shape, other app: its roles must never reach these tables, nor these its.
--   codevibing_owner          owns the tables; no login
--   codevibing_authenticator  PostgREST's login for this database only; no rights but switching to the roles below
--   codevibing_anon           codevibing.com's reads       codevibing_service  its server-side writes: the cv_ tables
--   codevibing_learn          learnvibecoding.vercel.app: physics and team sessions
--   codevibing_growth         the ai-growth site: submitted stories, projects and quiz items
--   codevibing_face           face-jury: one table, insert and rate
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['codevibing_owner','codevibing_anon','codevibing_service','codevibing_learn','codevibing_growth','codevibing_face'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
    IF r <> 'codevibing_owner' THEN EXECUTE format('ALTER ROLE %I SET statement_timeout = %L', r, '8s'); END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codevibing_authenticator') THEN
    CREATE ROLE codevibing_authenticator LOGIN NOINHERIT CONNECTION LIMIT 12;
  END IF;
END $$;
GRANT codevibing_anon, codevibing_service, codevibing_learn, codevibing_growth, codevibing_face TO codevibing_authenticator;
-- PostgREST hands every request's headers and body to Postgres as parameters: keep them out of the server log.
ALTER ROLE codevibing_authenticator SET log_parameter_max_length = 0;
ALTER ROLE codevibing_authenticator SET log_parameter_max_length_on_error = 0;
ALTER ROLE codevibing_authenticator SET statement_timeout = '30s';
