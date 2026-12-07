-- The owner role for everything in `public` (v3 #967; split from box-role.sql by #978).
-- PRIOR ART: conf/roles.sql makes the NOLOGIN stubs a Supabase dump needs; this adds the owner the dump's objects
-- move to. Applied as the superuser by front/listener.sh and by sql/superuser-jobs-fix.sql; idempotent.
--
-- On Supabase `postgres` owns every public object and is NOT a superuser. On our box `postgres` IS the superuser.
--   sl_owner  NOLOGIN, NOSUPERUSER, owns every object in `public` that `postgres` owned (the dump's owner). Exactly
--             the rights Supabase's `postgres` had over those objects: DDL, indexes, REFRESH, TRUNCATE, policies.
-- Nobody logs in as sl_owner. The box login (sql/box-role.sql) and pg_cron's job role (sql/superuser-jobs-fix.sql)
-- are members of it. Because sl_owner can then replace any public function, a superuser must never run code in
-- `public` unawares: sql/superuser-jobs-check.sql and ACCESS.md, "The box login".

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sl_owner') THEN
    CREATE ROLE sl_owner NOLOGIN NOINHERIT;
  END IF;
END $$;
ALTER ROLE sl_owner NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOLOGIN;

GRANT CONNECT, TEMPORARY ON DATABASE postgres TO sl_owner;
GRANT USAGE, CREATE ON SCHEMA public TO sl_owner;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    GRANT USAGE ON SCHEMA extensions TO sl_owner;
  END IF;
END $$;

-- Ownership: every relation, function and type in `public` owned by postgres moves to sl_owner. Objects that
-- belong to an extension (pgvector's types and operators, pg_trgm's functions) stay with the extension.
-- ALTER TABLE … OWNER also moves the table's indexes and its owned sequences.
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT c.oid, c.relkind, format('%I.%I', n.nspname, c.relname) AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relowner = 'postgres'::regrole
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
       -- a sequence owned by a table moves with the table
       AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                AND d.objid = c.oid AND d.deptype IN ('a', 'i') AND d.refclassid = 'pg_class'::regclass))
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO sl_owner',
      CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE'
                     WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.name);
    n := n + 1;
  END LOOP;
  FOR r IN
    SELECT p.oid::regprocedure AS sig, p.prokind
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proowner = 'postgres'::regrole
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO sl_owner', CASE r.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END, r.sig);
    n := n + 1;
  END LOOP;
  FOR r IN
    SELECT t.oid::regtype AS name
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typowner = 'postgres'::regrole
       AND t.typtype IN ('e', 'd', 'c', 'r') AND (t.typtype <> 'c' OR (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER TYPE %s OWNER TO sl_owner', r.name);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'owner-role: % objects moved to sl_owner', n;
END $$;

-- Default grants: whatever the dump set for objects postgres creates in `public` (Supabase grants ALL on new
-- tables, sequences and functions to anon, authenticated and service_role, and relies on row-level security),
-- the same for objects sl_owner creates. Copied from pg_default_acl, so it follows the dump rather than a list.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT d.defaclobjtype AS t, a.grantee::regrole::text AS grantee, a.privilege_type AS priv
      FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 'public'::regnamespace
       AND a.grantee <> 0 AND a.grantee <> 'postgres'::regrole
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE sl_owner IN SCHEMA public GRANT %s ON %s TO %I', r.priv,
      CASE r.t WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' END,
      r.grantee);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
