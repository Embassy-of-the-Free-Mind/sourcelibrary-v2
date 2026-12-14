-- After the tables are in (v3 #2227): who may do what. Superuser in `slapps`; idempotent; run after every load.
-- PRIOR ART: ../codevibing/grants.sql. The policies that came from Supabase stay and decide ROWS (a policy `TO public`
-- there now applies to every role here); these grants decide TABLES. Supabase gave its public key every table in the
-- project; here each site gets its own tables and nothing else.
DO $$
DECLARE t text; s text; r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('albert\_%', 'slapps_albert'), ('sp\_%', 'slapps_sp'), ('yam\_%', 'slapps_yam'),
      ('blog_comments', 'slapps_sr_service'), ('bph_works', 'slapps_sr_service'), ('crowd_validations', 'slapps_sr_service'),
      ('esoteric_bibliography', 'slapps_sr_service'), ('istc_holdings', 'slapps_sr_service'), ('job_pages', 'slapps_sr_service'),
      ('latin_translations', 'slapps_sr_service'), ('match_validations', 'slapps_sr_service'), ('translation_jobs', 'slapps_sr_service'),
      ('generated_questions', 'slapps_quiz'), ('quiz_answers', 'slapps_quiz')) v(pat, role) LOOP
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE r.pat LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_albert_anon, slapps_quiz, slapps_sp, slapps_yam', t);
      IF r.role IN ('slapps_sr_service', 'slapps_sp') THEN   -- Supabase's service_role skipped row policies; this is that, for its own tables
        EXECUTE format('DROP POLICY IF EXISTS service_all ON public.%I', t);
        EXECUTE format('CREATE POLICY service_all ON public.%I TO %I USING (true) WITH CHECK (true)', t, r.role);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I', t, r.role);
      ELSIF r.role = 'slapps_quiz' THEN
        EXECUTE format('GRANT INSERT ON public.%I TO slapps_quiz', t);   -- its policies allow insert only, as on Supabase
      ELSIF r.role = 'slapps_yam' THEN   -- as Supabase's yam_marks: withdrawing a mark is an UPDATE, so no DELETE
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO slapps_yam', t);
      ELSE
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO %I', t, r.role);   -- its copied policy: all rows
      END IF;
      IF r.role = 'slapps_sr_service' THEN   -- the public key: what the copied policies allow it, as on Supabase
        IF t IN ('bph_works', 'latin_translations', 'esoteric_bibliography', 'istc_holdings') THEN
          EXECUTE format('GRANT SELECT ON public.%I TO slapps_sr_anon', t);   -- not latin_translations' old open write
        ELSE
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO slapps_sr_anon', t);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  FOR s IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC', s);
    EXECUTE format('GRANT USAGE ON SEQUENCE public.%I TO slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_quiz, slapps_sp, slapps_yam', s);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
-- The copied functions (tables.sh SITE_FUNCS): only the roles whose tables use them. pg_trgm and unaccent keep their
-- default (anyone may call them): bph_works' generated columns call unaccent on every write.
DO $$
DECLARE f regprocedure; ext boolean; nm name;
BEGIN
  FOR f, ext, nm IN SELECT p.oid::regprocedure, EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'), p.proname
                  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace LOOP
    IF ext THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', f);
    ELSIF nm LIKE 'sp\_%' THEN   -- SmartPaper's own (smartpaper.sql): its role only
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, slapps_sr_anon, slapps_sr_service, slapps_yam', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO slapps_sp', f);
    ELSE
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO slapps_sr_anon, slapps_sr_service, slapps_yam', f);
    END IF;
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO slapps_sr_anon, slapps_sr_service, slapps_albert, slapps_albert_anon, slapps_quiz, slapps_sp, slapps_yam;
NOTIFY pgrst, 'reload schema';
