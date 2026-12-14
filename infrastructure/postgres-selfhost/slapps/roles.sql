-- The slapps database's roles (v3 #2227). Superuser in `postgres`; idempotent. Roles are cluster-wide, so each has a
-- name of its own; none is granted anything in the library's database, `fundraising` or `codevibing`.
-- PRIOR ART: ../codevibing/roles.sql — same shape, other sites.
--   slapps_owner          owns the tables; no login
--   slapps_authenticator  PostgREST's login for this database only; no rights but switching to the roles below
--   slapps_sr_anon        secondrenaissance.ai's public key: what Supabase's `anon` could do there, minus writes to latin_translations
--   slapps_sr_service     secondrenaissance.ai's server key: its own tables
--   slapps_albert         Albert's server key (was the Supabase role albert_app); slapps_albert_anon: nothing (it only opened realtime)
--                         (caller albert-laptop: the same role, for the scripts and MCP server on Derek's laptop)
--   slapps_quiz           quiz-chatbot (was `anon`): insert answers and questions
--   slapps_sp             SmartPaper's server key: the sp_ tables
--   slapps_yam            yam-packet's sightings API (was the Supabase role yam_marks)
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['slapps_owner','slapps_sr_anon','slapps_sr_service','slapps_albert','slapps_albert_anon','slapps_quiz','slapps_sp','slapps_yam'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
    IF r <> 'slapps_owner' THEN EXECUTE format('ALTER ROLE %I SET statement_timeout = %L', r, '8s'); END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slapps_authenticator') THEN
    CREATE ROLE slapps_authenticator LOGIN NOINHERIT CONNECTION LIMIT 12;
  END IF;
END $$;
GRANT slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_albert_anon, slapps_quiz, slapps_sp, slapps_yam TO slapps_authenticator;
-- PostgREST hands every request's headers and body to Postgres as parameters: keep them out of the server log.
ALTER ROLE slapps_authenticator SET log_parameter_max_length = 0;
ALTER ROLE slapps_authenticator SET log_parameter_max_length_on_error = 0;
ALTER ROLE slapps_authenticator SET statement_timeout = '30s';
