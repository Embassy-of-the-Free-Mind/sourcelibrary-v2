-- Inside the `fundraising` database, before the tables (v3 #2227). Superuser; idempotent.
REVOKE ALL ON DATABASE fundraising FROM PUBLIC;
GRANT CONNECT ON DATABASE fundraising TO fundraising_authenticator;

-- The three helpers the row policies call. On Supabase they come with the platform.
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT auth.jwt() ->> 'role' $$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT auth.jwt() ->> 'email' $$;
GRANT USAGE ON SCHEMA auth TO fundraising_user, fundraising_service;

-- The off switch, as front/sql/callers.sql has for the library: a key names its caller, and a caller that is not
-- enabled here for that role is refused at its next request.
--   cut one off:  update private.api_callers set enabled = false where caller = '…';
CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
CREATE TABLE IF NOT EXISTS private.api_callers (
  caller text NOT NULL, role text NOT NULL CHECK (role IN ('fundraising_user', 'fundraising_service', 'blacksea_marks')),
  enabled boolean NOT NULL DEFAULT true, PRIMARY KEY (caller, role));
REVOKE ALL ON private.api_callers FROM PUBLIC;
INSERT INTO private.api_callers (caller, role) VALUES
  ('app', 'fundraising_user'), ('app', 'fundraising_service'), ('laptop', 'fundraising_service'),
  ('blacksea', 'blacksea_marks') ON CONFLICT DO NOTHING;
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
GRANT USAGE ON SCHEMA private TO fundraising_user, fundraising_service, blacksea_marks;
GRANT EXECUTE ON FUNCTION private.check_caller() TO fundraising_user, fundraising_service, blacksea_marks;

-- Which schemas an app writes to here: load.sh refuses to replace those.
CREATE TABLE IF NOT EXISTS private.live (schema_name text PRIMARY KEY, since timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON private.live FROM PUBLIC;
