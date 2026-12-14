-- SmartPaper's two tables that Supabase used to provide as services (v3 #2227). Run in `slapps` as superuser; idempotent.
-- PRIOR ART: the fundraising app's sl_login_tokens (../fundraising) — that one holds links; SmartPaper signs in by a
-- six-digit code, so it needs an attempt counter. grants.sql gives both to slapps_sp by the sp_ prefix; run it after.
--   sp_scan_files   the scanned pages, which lived in the Supabase storage bucket `smartpaper-scans` (217 objects,
--                   50 MB on 2026-12-12). Keyed by the bucket path the app stores in sp_pages.image_path.
--   sp_login_codes  sign-in codes, which Supabase Auth sent and checked. Only a hash of each code is kept.
-- load.sh smartpaper never drops these (not in tables.sh), so a reload of the site keeps the scans.
CREATE TABLE IF NOT EXISTS public.sp_scan_files (
  path         text PRIMARY KEY,
  content_type text NOT NULL DEFAULT 'image/jpeg',
  bytes        integer NOT NULL,
  sha256       text NOT NULL,
  data         bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (bytes = length(data))
);
CREATE TABLE IF NOT EXISTS public.sp_login_codes (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS sp_login_codes_email_idx ON public.sp_login_codes (email, created_at DESC);
ALTER TABLE public.sp_scan_files OWNER TO slapps_owner;
ALTER TABLE public.sp_login_codes OWNER TO slapps_owner;
-- Check a sign-in code and use it up in one locked step, so parallel guesses cannot get past the five-try limit.
-- True only for the newest live code of that address, matching hash, fewer than 5 wrong tries; marks it used.
CREATE OR REPLACE FUNCTION public.sp_use_login_code(p_email text, p_hash text) RETURNS boolean
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c record;
BEGIN
  SELECT id, code_hash, attempts INTO c FROM public.sp_login_codes
   WHERE email = p_email AND used_at IS NULL AND expires_at > now()
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR c.attempts >= 5 THEN RETURN false; END IF;
  IF c.code_hash <> p_hash THEN
    UPDATE public.sp_login_codes SET attempts = attempts + 1 WHERE id = c.id;
    RETURN false;
  END IF;
  UPDATE public.sp_login_codes SET used_at = now() WHERE id = c.id;
  RETURN true;
END $$;
ALTER FUNCTION public.sp_use_login_code(text, text) OWNER TO slapps_owner;
