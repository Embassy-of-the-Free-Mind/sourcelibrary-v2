-- After the tables are in (v3 #2227): who may do what. Superuser in `codevibing`; idempotent.
-- The policies that came from Supabase stay and decide ROWS for everyone but the service roles; these grants decide
-- TABLES. Supabase gave its public key every table; here each site gets the ones its code uses.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, codevibing_anon, codevibing_service, codevibing_learn, codevibing_growth, codevibing_face', t);
    IF t LIKE 'cv\_%' THEN
      EXECUTE format('DROP POLICY IF EXISTS service_all ON public.%I', t);
      EXECUTE format('CREATE POLICY service_all ON public.%I TO codevibing_service USING (true) WITH CHECK (true)', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO codevibing_service', t);
      IF t <> 'cv_users' THEN EXECUTE format('GRANT SELECT ON public.%I TO codevibing_anon', t); END IF;   -- e-mails and key hashes
    END IF;
  END LOOP;
END $$;
DROP POLICY IF EXISTS face_all ON public.face_jury_submissions;
CREATE POLICY face_all ON public.face_jury_submissions TO codevibing_face USING (true) WITH CHECK (true);
REVOKE ALL ON SCHEMA public, codevibing FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO codevibing_anon, codevibing_service, codevibing_learn, codevibing_growth, codevibing_face;
GRANT SELECT ON public.cv_users_public TO codevibing_anon, codevibing_service;   -- the view without e-mail or key hash
-- No policy allows learnvibecoding's deletes, so they remove nothing, as on Supabase; without the grant they would fail.
GRANT SELECT, INSERT, UPDATE ON public.physics_sessions, public.physics_learners TO codevibing_learn;
GRANT SELECT, INSERT, DELETE ON public.teams, public.team_members, public.progress_events TO codevibing_learn;
GRANT SELECT, INSERT ON public.failure_stories, public.project_showcases, public.quiz_submissions TO codevibing_growth;
GRANT SELECT, INSERT, UPDATE ON public.face_jury_submissions TO codevibing_face;
NOTIFY pgrst, 'reload schema';
