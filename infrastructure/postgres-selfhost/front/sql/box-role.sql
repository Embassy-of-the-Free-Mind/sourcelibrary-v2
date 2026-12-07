-- The SQL login for the job boxes (v3 #967; CUTOVER.md "A SQL listener for the boxes"; split by #978).
-- PRIOR ART: sql/owner-role.sql makes sl_owner, the owner of `public`; this adds the one login role a box script
-- uses. Applied by front/listener.sh as the superuser, after owner-role.sql; idempotent. The password is set by
-- listener.sh from a SCRAM verifier on stdin (lib.sh set_password), never here and never in plain text.
--
--   sl_pipeline  LOGIN, a member of sl_owner, and every session starts as sl_owner (`SET role` below), so a table a
--                script creates is owned by sl_owner and picks up the same default grants as before.
-- What sl_pipeline cannot do that Supabase's `postgres` could, and what it can reach: front/ACCESS.md, "The box login".

DO $$
BEGIN
  IF to_regrole('sl_owner') IS NULL THEN
    RAISE EXCEPTION 'sl_owner missing: apply sql/owner-role.sql first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sl_pipeline') THEN
    CREATE ROLE sl_pipeline LOGIN INHERIT CONNECTION LIMIT 80;
  END IF;
END $$;
ALTER ROLE sl_pipeline LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 80;
GRANT sl_owner TO sl_pipeline;
-- Every session of sl_pipeline runs as sl_owner (current_user = sl_owner, session_user = sl_pipeline).
ALTER ROLE sl_pipeline SET role = 'sl_owner';
