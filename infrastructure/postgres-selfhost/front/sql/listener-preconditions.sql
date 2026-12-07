-- The rest of the box login's way to the superuser, checked rather than written down (v3 #983, independent read).
-- PRIOR ART: sql/superuser-jobs-check.sql checks the pg_cron path; keys.py checks the definers a KEY may run. This
-- checks what the box login itself (sl_owner, and any role it can become) could make a superuser run. READ-ONLY.
-- front/listener.sh runs it after sql/owner-role.sql and refuses unless the last line is `RESULT: PASS`:
--
--   sudo -u postgres psql -X -At -d postgres -f front/sql/listener-preconditions.sql
--
--   1. no SECURITY DEFINER function owned by a superuser (outside the catalog) that sl_owner, or a role it can
--      become, may execute: it would run as the superuser, on arguments and a search_path the login chooses
--   2. no event trigger: one fires on the login's own DDL, with its owner's rights
--   3. nothing in `public` owned by a superuser (relations, functions, types; extension members aside): autovacuum,
--      ANALYZE and REFRESH run as the owner, and an index expression or matview body calling sl_owner's code would
--      run it as that superuser
--   4. no subscription with run_as_owner = true: its apply worker would fire the tables' triggers as its owner
\set ON_ERROR_STOP 1
\pset footer off
BEGIN TRANSACTION READ ONLY;
-- one statement, no temporary object: a replica (hot standby) can run it too
WITH pre (problem) AS (
SELECT 'definer ' || p.oid::regprocedure::text || ' (owner ' || pg_get_userbyid(p.proowner) || ')' AS problem
  FROM pg_proc p JOIN pg_roles o ON o.oid = p.proowner JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE p.prosecdef AND o.rolsuper AND n.nspname NOT IN ('pg_catalog', 'information_schema')
   AND p.oid IS DISTINCT FROM to_regprocedure('private.check_caller()')
   AND EXISTS (SELECT 1 FROM pg_roles k
                WHERE (k.oid = to_regrole('sl_owner') OR pg_has_role(to_regrole('sl_owner'), k.oid, 'MEMBER'))
                  AND has_function_privilege(k.oid, p.oid, 'EXECUTE'))
UNION ALL
SELECT 'event trigger ' || evtname || ' → ' || evtfoid::regprocedure::text || ' (owner ' || pg_get_userbyid(evtowner) || ')'
  FROM pg_event_trigger
UNION ALL
SELECT 'public ' || CASE c.relkind WHEN 'i' THEN 'index' WHEN 'S' THEN 'sequence' WHEN 'm' THEN 'matview' WHEN 'v' THEN 'view' ELSE 'table' END
       || ' ' || c.oid::regclass::text || ' owned by ' || pg_get_userbyid(c.relowner)
  FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
 WHERE c.relnamespace = 'public'::regnamespace AND r.rolsuper AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'i')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
UNION ALL
SELECT 'public function ' || p.oid::regprocedure::text || ' owned by ' || pg_get_userbyid(p.proowner)
  FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
 WHERE p.pronamespace = 'public'::regnamespace AND r.rolsuper
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
UNION ALL
SELECT 'public type ' || t.oid::regtype::text || ' owned by ' || pg_get_userbyid(t.typowner)
  FROM pg_type t JOIN pg_roles r ON r.oid = t.typowner
 WHERE t.typnamespace = 'public'::regnamespace AND r.rolsuper AND t.typtype IN ('e', 'd', 'r')
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
UNION ALL
SELECT 'subscription ' || subname || ' has run_as_owner = true' FROM pg_subscription WHERE subrunasowner
)
SELECT line FROM (
  SELECT 1 AS k, '  ' || problem AS line FROM pre
  UNION ALL
  SELECT 2, CASE WHEN count(*) = 0 THEN 'RESULT: PASS (no definer, event trigger, superuser-owned object in public or run_as_owner subscription)'
                 ELSE format('RESULT: FAIL: %s way(s) for the box login to reach the superuser, listed above', count(*)) END
    FROM pre) x
ORDER BY k, line;
ROLLBACK;
