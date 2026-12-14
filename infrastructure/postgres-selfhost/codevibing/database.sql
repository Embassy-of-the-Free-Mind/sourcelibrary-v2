-- Inside the `codevibing` database, before the tables (v3 #2227). Superuser; idempotent.
-- PRIOR ART: ../fundraising/database.sql — same caller check; here a uid is a uuid and two tables refer to auth.users.
REVOKE ALL ON DATABASE codevibing FROM PUBLIC;
GRANT CONNECT ON DATABASE codevibing TO codevibing_authenticator;

-- What the copied tables and policies expect of Supabase. auth.users is empty there too: nobody ever signed in by it.
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
GRANT REFERENCES ON auth.users TO codevibing_owner;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
GRANT USAGE ON SCHEMA auth TO codevibing_owner;

-- The off switch: a key names its caller, and one that is not enabled here for its role is refused at its next request.
--   cut one off:  update private.api_callers set enabled = false where caller = '…';
CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
CREATE TABLE IF NOT EXISTS private.api_callers (
  caller text NOT NULL, role text NOT NULL CHECK (role ~ '^codevibing_(anon|service|learn|growth|face)$'),
  enabled boolean NOT NULL DEFAULT true, PRIMARY KEY (caller, role));
REVOKE ALL ON private.api_callers FROM PUBLIC;
INSERT INTO private.api_callers (caller, role) VALUES
  ('codevibing', 'codevibing_anon'), ('codevibing', 'codevibing_service'), ('learnvibecoding', 'codevibing_learn'),
  ('ai-growth', 'codevibing_growth'), ('face-jury', 'codevibing_face') ON CONFLICT DO NOTHING;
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
GRANT USAGE ON SCHEMA private TO codevibing_anon, codevibing_service, codevibing_learn, codevibing_growth, codevibing_face;
GRANT EXECUTE ON FUNCTION private.check_caller() TO codevibing_anon, codevibing_service, codevibing_learn, codevibing_growth, codevibing_face;

-- One row once the apps write here: load.sh then refuses to replace the tables.
CREATE TABLE IF NOT EXISTS private.live (one boolean PRIMARY KEY DEFAULT true CHECK (one), since timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON private.live FROM PUBLIC;
