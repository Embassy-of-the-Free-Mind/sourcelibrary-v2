-- After the tables are in (v3 #2227): who may do what. Superuser in `fundraising`; idempotent. The policies that came
-- from Supabase decide which ROWS fundraising_user sees; the grants here decide which TABLES.
-- Sign-in links (they replace Supabase Auth): one row per link, its hash only, single use, 15 minutes.
CREATE TABLE IF NOT EXISTS public.sl_login_tokens (
  token_hash text PRIMARY KEY, email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes', used_at timestamptz);
ALTER TABLE public.sl_login_tokens OWNER TO fundraising_owner;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'blacksea') AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', r.nspname, r.relname);
    IF r.nspname = 'public' THEN
      EXECUTE format('DROP POLICY IF EXISTS service_all ON public.%I', r.relname);
      EXECUTE format('CREATE POLICY service_all ON public.%I TO fundraising_service USING (true) WITH CHECK (true)', r.relname);
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, fundraising_user, fundraising_service, blacksea_marks;
GRANT USAGE ON SCHEMA public TO fundraising_user, fundraising_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fundraising_user, fundraising_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fundraising_user, fundraising_service;
-- Server-side only: a browser session has no business with the mailbox credential or the sign-in links. (On Supabase
-- the first had row-level security and no policy; here the right itself is missing.)
REVOKE ALL ON public.sl_gmail_tokens, public.sl_login_tokens FROM fundraising_user;
REVOKE ALL ON ALL TABLES IN SCHEMA blacksea FROM PUBLIC;
REVOKE ALL ON SCHEMA blacksea FROM PUBLIC;
GRANT USAGE ON SCHEMA blacksea TO blacksea_marks;
GRANT SELECT, INSERT, UPDATE ON blacksea.marks TO blacksea_marks;   -- no DELETE: withdrawing a mark is an UPDATE
NOTIFY pgrst, 'reload schema';
