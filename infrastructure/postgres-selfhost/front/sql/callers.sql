-- The caller table and the per-request check PostgREST runs before every request (v3 #967).
-- PRIOR ART: none in this repo; Supabase's gateway does the same job with its own key table (`sb_` keys), which
-- our PostgREST cannot read. Applied by front/install.sh as the superuser; idempotent.
--
-- A key is a JWT (front/keys.py) whose claims name a caller ("web-prod", "web-preview", "web-box", "laptop", "pipeline"),
-- a role ("anon" = read key, "service_role" = write key) and a generation. PostgREST verifies the signature
-- and the expiry, switches to the role, then calls private.check_caller(), which refuses the request unless
-- the row (caller, role) exists, is enabled and carries the same generation. So:
--   cut one caller off      update private.api_callers set enabled = false where caller = '…';
--   cut only its write key  … where caller = '…' and role = 'service_role';
--   replace one leaked key  keys.py rotate <caller> (bumps gen: the old token stops at its next request)
--   cut everyone            rotate /etc/sl-postgres/jwt.secret and restart PostgREST
-- No restart is needed for the first three: the row is read inside every request's own transaction.
--
-- The schema is owned by the superuser and is not in PostgREST's db-schemas: no key can read or change it,
-- and neither can the box login role (sl_pipeline, front/sql/box-role.sql).

CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

CREATE TABLE IF NOT EXISTS private.api_callers (
  caller     text        NOT NULL CHECK (caller ~ '^[a-z][a-z0-9-]{1,40}$'),
  role       text        NOT NULL CHECK (role IN ('anon', 'service_role')),
  gen        integer     NOT NULL DEFAULT 1 CHECK (gen > 0),
  enabled    boolean     NOT NULL DEFAULT true,
  expires_at timestamptz,            -- the token's exp, recorded by keys.py so `keys.py list` can show it
  note       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller, role)
);
-- Explicit, not only FROM PUBLIC (#978 finding 7): a dump's default privileges (`ALTER DEFAULT PRIVILEGES FOR ROLE
-- postgres GRANT ALL ON TABLES TO anon, …` with no IN SCHEMA) apply to a table created in ANY schema, this one too.
-- Re-run on every install, so a grant added later by hand is taken away again. Only the owner (postgres) keeps rights.
REVOKE ALL ON private.api_callers FROM PUBLIC, anon, authenticated, service_role, authenticator;
DO $$
DECLARE r text;
BEGIN
  FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee)
             FROM pg_class c, aclexplode(c.relacl) a
            WHERE c.oid = 'private.api_callers'::regclass AND a.grantee <> 0 AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON private.api_callers FROM %I', r);
  END LOOP;
END $$;

-- Refuses with HTTP 401 (SQLSTATE PT401 is PostgREST's "answer with this status"). The message is the same for
-- every refusal so a prober learns nothing about which part failed. SECURITY DEFINER so the request roles need
-- no right on the table; search_path pinned so a request cannot shadow anything it calls.
CREATE OR REPLACE FUNCTION private.check_caller() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
BEGIN
  IF c IS NULL
     OR c->>'exp' IS NULL                    -- a key without an expiry is never accepted
     -- expired: PostgREST itself allows 30 s of clock skew; not here. CASE, so a non-number never reaches the cast.
     OR (CASE WHEN c->>'exp' ~ '^[0-9]{1,12}$' THEN (c->>'exp')::bigint <= extract(epoch FROM now()) ELSE true END)
     OR NOT EXISTS (
       SELECT 1 FROM private.api_callers a
        WHERE a.caller = c->>'caller'
          AND a.role = c->>'role'
          AND a.gen::text = c->>'gen'
          AND a.enabled)
  THEN
    RAISE SQLSTATE 'PT401' USING MESSAGE = 'key not accepted';
  END IF;
END
$$;
ALTER FUNCTION private.check_caller() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_caller() FROM PUBLIC;
-- USAGE on the schema only lets these roles name the function; they hold no right on the table.
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.check_caller() TO anon, authenticated, service_role;

-- PostgREST re-reads its schema cache; harmless when it is not running.
NOTIFY pgrst, 'reload schema';
