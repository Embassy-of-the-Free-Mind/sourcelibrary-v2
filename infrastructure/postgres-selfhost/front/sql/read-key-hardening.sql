-- Narrow what the read key (role anon) can change, beyond what Supabase allows today (v3 #967; ACCESS.md).
-- PRIOR ART: none; the dump replays Supabase's grants as they are. Applied by front/install.sh; idempotent.
--
-- Read from Supabase 2026-11-25 (read-only): every public table has row-level security, but views do not, and
-- Supabase grants ALL on every relation to anon. Six views are auto-updatable and run with their owner's rights
-- (security_invoker off; on Supabase the owner, postgres, has BYPASSRLS): bph_early_modern, bph_works_with_ia,
-- ia_early_modern, ia_incunabula, latin_incunabula, translation_job_progress. A request with the read key can
-- UPDATE or DELETE base-table rows through them, past the tables' read-only policies. No code writes through
-- a view (git grep 2026-11-25). Reads stay as they are.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT format('%I.%I', n.nspname, c.relname) AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON %s FROM anon, authenticated', r.name);
  END LOOP;
END $$;

-- refresh_index_catalog_works() is SECURITY DEFINER and anon may run it: a read key could start a matview
-- refresh at will. Its one caller (scripts/refresh-index-catalog-matview.mjs) sends the write key when it has one.
DO $$ BEGIN
  IF to_regprocedure('public.refresh_index_catalog_works()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.refresh_index_catalog_works() FROM anon, authenticated, PUBLIC;
  END IF;
END $$;
