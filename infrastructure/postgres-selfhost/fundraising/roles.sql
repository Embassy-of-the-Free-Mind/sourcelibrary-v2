-- The fundraising database's roles (v3 #2227). Run as the superuser in `postgres`; idempotent. Roles are
-- cluster-wide, so they have names of their own: nothing that holds a key to the library's API (anon,
-- service_role, sl_pipeline) is a member of any of these, and none of these is granted anything in `postgres`.
--   fundraising_owner   owns the tables; no login
--   fundraising_authenticator  PostgREST's login for this database only; no rights but switching to the three below
--   fundraising_user    a signed-in member of the team; the row policies name it
--   fundraising_service the app's own server code and Derek's scripts: every table, by policy
--   blacksea_marks      the Black Sea map: select, insert and update on blacksea.marks, nothing else
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['fundraising_owner','fundraising_user','fundraising_service','blacksea_marks'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fundraising_authenticator') THEN
    CREATE ROLE fundraising_authenticator LOGIN NOINHERIT CONNECTION LIMIT 12;
  END IF;
END $$;
GRANT fundraising_user, fundraising_service, blacksea_marks TO fundraising_authenticator;
-- PostgREST hands every request's headers and body to Postgres as parameters: keep them out of the server log.
ALTER ROLE fundraising_authenticator SET log_parameter_max_length = 0;
ALTER ROLE fundraising_authenticator SET log_parameter_max_length_on_error = 0;
ALTER ROLE fundraising_authenticator SET statement_timeout = '30s';
ALTER ROLE fundraising_user SET statement_timeout = '8s';
ALTER ROLE blacksea_marks SET statement_timeout = '3s';
