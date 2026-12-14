-- Inside the `slapps` database, before the tables (v3 #2227). Superuser; idempotent.
-- PRIOR ART: ../codevibing/database.sql — same caller check and auth stand-in.
REVOKE ALL ON DATABASE slapps FROM PUBLIC;
GRANT CONNECT ON DATABASE slapps TO slapps_authenticator;
-- bph_works' search indexes use these, as on Supabase (where they sat in public too).
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;

-- What the copied tables and policies expect of Supabase. translation_jobs refers to auth.users; nobody ever had an
-- account there (the project's only auth users were SmartPaper's), so it is an empty stand-in.
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
GRANT REFERENCES ON auth.users TO slapps_owner;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
GRANT USAGE ON SCHEMA auth TO slapps_owner, slapps_sr_anon, slapps_sr_service;
GRANT EXECUTE ON FUNCTION auth.uid() TO slapps_owner, slapps_sr_anon, slapps_sr_service;

-- The off switch: a key names its caller, and one that is not enabled here for its role is refused at its next request.
--   cut one off:  update private.api_callers set enabled = false where caller = '…';
CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
CREATE TABLE IF NOT EXISTS private.api_callers (
  caller text NOT NULL, role text NOT NULL CHECK (role ~ '^slapps_(sr_anon|sr_service|albert|albert_anon|quiz|sp|yam)$'),
  enabled boolean NOT NULL DEFAULT true, PRIMARY KEY (caller, role));
REVOKE ALL ON private.api_callers FROM PUBLIC;
INSERT INTO private.api_callers (caller, role) VALUES
  ('secondrenaissance', 'slapps_sr_anon'), ('secondrenaissance', 'slapps_sr_service'), ('albert', 'slapps_albert'),
  ('albert', 'slapps_albert_anon'), ('albert-laptop', 'slapps_albert'), ('quiz-chatbot', 'slapps_quiz'), ('smartpaper', 'slapps_sp'), ('yam-packet', 'slapps_yam')
  ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION private.check_caller() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
BEGIN
  IF c IS NULL
     OR (CASE WHEN c->>'exp' ~ '^[0-9]{1,12}$' THEN (c->>'exp')::bigint <= extract(epoch FROM now()) ELSE true END)
     OR NOT EXISTS (SELECT 1 FROM private.api_callers a
                     WHERE a.caller = c->>'caller' AND a.role = c->>'role' AND a.enabled)
  THEN RAISE SQLSTATE 'PT401' USING MESSAGE = 'key not accepted'; END IF;
END $$;
REVOKE ALL ON FUNCTION private.check_caller() FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_albert_anon, slapps_quiz, slapps_sp, slapps_yam;
GRANT EXECUTE ON FUNCTION private.check_caller() TO slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_albert_anon, slapps_quiz, slapps_sp, slapps_yam;

-- One row per site once it writes here: load.sh then refuses to replace that site's tables.
CREATE TABLE IF NOT EXISTS private.live (site text PRIMARY KEY, since timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON private.live FROM PUBLIC;
