-- Run BEFORE replaying a plain Supabase dump (v3 #632).
-- pg_dump writes public.normalize_bph_text() before the public.immutable_unaccent() it calls (it cannot see
-- a dependency inside a function body). bph_works' generated *_norm columns inline normalize_bph_text at
-- CREATE TABLE, so without this the table, its five views and every grant/policy/index on it fail, and the
-- rows of the BPH catalogue are thrown away by the COPY. The dump's own CREATE FUNCTION then reports
-- "already exists", which is expected.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE FUNCTION public.immutable_unaccent(text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS $_$ SELECT public.unaccent('public.unaccent', $1) $_$;
