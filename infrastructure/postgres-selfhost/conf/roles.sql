-- Roles a Supabase dump refers to (OWNER TO, GRANT, CREATE POLICY ... TO). NOLOGIN stubs so the dump's
-- ownership and grants replay; only authenticator logs in (PostgREST), with a password set by install.sh.
-- anon / authenticated / service_role are the three roles PostgREST switches to from the request's JWT.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','supabase_admin','supabase_auth_admin',
    'supabase_storage_admin','supabase_realtime_admin','supabase_functions_admin','supabase_replication_admin',
    'supabase_read_only_user','supabase_etl_admin','dashboard_user','pgbouncer','pgsodium_keyholder',
    'pgsodium_keyiduser','pgsodium_keymaker','authenticator',
    -- the app's own roles granted to in the dump (found missing by the 2026-11-20 rehearsal)
    'albert_app','yam_marks']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END $$;
ALTER ROLE authenticator NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
ALTER ROLE service_role BYPASSRLS;
-- The timeouts Supabase applies (read from Supabase 2026-11-24, CUTOVER.md "Limits to match Supabase"; v3 #967).
-- authenticator's hold for the whole PostgREST session, so service_role (which sets none) runs under 120 s;
-- PostgREST applies anon's and authenticated's own statement_timeout when it switches to them. The 3 s on anon
-- is load-bearing: the search code falls back when it fires (.claude/docs/embeddings.md).
ALTER ROLE anon SET statement_timeout = '3s';
ALTER ROLE authenticated SET statement_timeout = '8s';
ALTER ROLE authenticator SET statement_timeout = '120s';
ALTER ROLE authenticator SET lock_timeout = '8s';
-- PostgREST passes each request's headers (Authorization: the caller's key) and claims as bind parameters of its
-- set_config statement. Any statement the server logs (log_min_duration_statement = 2000 in 10-tuning.conf, or a
-- log_statement turned up by hand) would print them in full. With 0, a logged statement of PostgREST's sessions
-- carries no parameter values (#978, found by the front's test with log_statement = all).
ALTER ROLE authenticator SET log_parameter_max_length = 0;
-- Supabase also preloads `safeupdate` (UPDATE/DELETE without WHERE refused) for authenticator. Not here: PGDG has
-- no pg-safeupdate package for noble (amd64 or arm64; Packages index read 2026-11-25), and a
-- session_preload_libraries entry naming a missing library refuses every PostgREST connection.
