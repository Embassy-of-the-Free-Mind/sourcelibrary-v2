-- Scratch tables shaped like ours, for front/test/run.sh only (v3 #967). Same names, column types and RPC
-- argument names as the shapes bench/postgrest-parity.mjs sends; Supabase's default grants (ALL to the API
-- roles, row-level security as the gate), so the front is tested against the permission model the dump carries.
-- PRIOR ART: none; the stage 0/1 tests ran against the real copy, which this test must not reach.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
SET search_path = public, extensions;

-- What a Supabase dump sets for objects postgres creates in public.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
-- A GLOBAL default (no IN SCHEMA), as a dump may carry: it applies to a table postgres creates in ANY schema,
-- private.api_callers included (#978 finding 7; sql/callers.sql must revoke it explicitly).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT ALL ON TABLES TO anon, authenticated, service_role;

CREATE TABLE books_catalog (
  id text PRIMARY KEY, slug text, title text, display_title text, author text, year int, language text,
  pages_count int, thumbnail text, collections text[], translation_rung text, visible boolean,
  english_original boolean, image_source_provider text);
INSERT INTO books_catalog
SELECT 'b' || lpad(i::text, 5, '0'), 'slug-' || i, CASE WHEN i % 7 = 0 THEN 'Alchemia ' ELSE 'Liber ' END || i,
       NULL, 'Author ' || (i % 50), 1450 + i % 350, (ARRAY['Latin','German','French','Italian'])[1 + i % 4],
       1 + i % 300, NULL, ARRAY[(ARRAY['alchemy','hermetica','kabbalah'])[1 + i % 3]],
       (ARRAY['readable','complete','transcribed','translating'])[1 + i % 4], true, i % 11 = 0,
       (ARRAY['internet_archive','bsb','gallica','ecodices'])[1 + i % 4]
  FROM generate_series(1, 5000) i;
ALTER TABLE books_catalog ENABLE ROW LEVEL SECURITY;
CREATE POLICY public_read ON books_catalog FOR SELECT USING (true);

CREATE TABLE cron_runs (id bigserial PRIMARY KEY, cron text, "timestamp" timestamptz, status text);
ALTER TABLE cron_runs ENABLE ROW LEVEL SECURITY;          -- no policy: only service_role (BYPASSRLS) writes
INSERT INTO cron_runs (cron, "timestamp", status) VALUES ('fixture', now(), 'ok');

CREATE TABLE ngram_series (corpus text, ngram text, counts jsonb, total_count int, book_count int,
  books_by_year jsonb, PRIMARY KEY (corpus, ngram));
INSERT INTO ngram_series VALUES ('all', 'lapis', '{"1500":3}', 3, 2, '{}'), ('all', 'mercurius', '{"1600":5}', 5, 4, '{}'),
  ('all', 'sulphur', '{"1550":1}', 1, 1, '{}');
ALTER TABLE ngram_series ENABLE ROW LEVEL SECURITY;
CREATE POLICY ngram_series_public_read ON ngram_series FOR SELECT USING (true);

CREATE TABLE index_catalogs (id serial PRIMARY KEY, collection_slug text);
INSERT INTO index_catalogs (collection_slug) SELECT 'coll-' || i FROM generate_series(1, 60) i;
CREATE TABLE page_concepts (page_id text PRIMARY KEY, book_id text);
INSERT INTO page_concepts SELECT 'p' || i, 'b' || lpad((1 + i % 100)::text, 5, '0') FROM generate_series(1, 20) i;
ALTER TABLE page_concepts ENABLE ROW LEVEL SECURITY;
CREATE POLICY page_concepts_read ON page_concepts FOR SELECT TO anon, authenticated USING (true);

-- deterministic pseudo-random vectors
CREATE FUNCTION fixture_vec(seed int, dims int) RETURNS float4[] LANGUAGE sql IMMUTABLE AS
$$ SELECT array_agg(sin(seed * 12.9898 + d * 78.233)::float4 ORDER BY d) FROM generate_series(1, dims) d $$;
CREATE TABLE book_embeddings (book_id text PRIMARY KEY, language text, year int, embedding vector(768));
INSERT INTO book_embeddings SELECT id, language, year, fixture_vec(year * 7 + length(id), 768)::vector
  FROM books_catalog ORDER BY id LIMIT 200;
CREATE TABLE page_translations (page_id text PRIMARY KEY, book_id text, language text, embedding vector(768));
INSERT INTO page_translations SELECT 'pt' || i, 'b' || lpad((1 + i % 50)::text, 5, '0'),
  (ARRAY['Latin','German'])[1 + i % 2], fixture_vec(i, 768)::vector FROM generate_series(1, 300) i;
CREATE TABLE artwork_embeddings (id text PRIMARY KEY, embedding halfvec(3072));
INSERT INTO artwork_embeddings SELECT 'a' || i, fixture_vec(i, 3072)::halfvec FROM generate_series(1, 40) i;
ALTER TABLE artwork_embeddings ENABLE ROW LEVEL SECURITY;
CREATE POLICY artwork_read ON artwork_embeddings FOR SELECT TO anon, authenticated, service_role USING (true);

CREATE FUNCTION match_books_semantic(query_embedding vector(768), match_threshold float, match_count int,
  filter_language text DEFAULT NULL, filter_year_min int DEFAULT NULL, filter_year_max int DEFAULT NULL)
RETURNS TABLE (book_id text, similarity float) LANGUAGE sql STABLE AS $$
  SELECT b.book_id, 1 - (b.embedding <=> query_embedding) FROM book_embeddings b
   WHERE (filter_language IS NULL OR b.language = filter_language)
     AND (filter_year_min IS NULL OR b.year >= filter_year_min) AND (filter_year_max IS NULL OR b.year <= filter_year_max)
   ORDER BY b.embedding <=> query_embedding, b.book_id LIMIT match_count $$;
CREATE FUNCTION match_pages_in_books(query_embedding vector(768), book_ids text[], match_threshold float, match_count int)
RETURNS TABLE (page_id text, book_id text, similarity float) LANGUAGE sql STABLE AS $$
  SELECT p.page_id, p.book_id, 1 - (p.embedding <=> query_embedding) FROM page_translations p
   WHERE p.book_id = ANY (book_ids) ORDER BY p.embedding <=> query_embedding, p.page_id LIMIT match_count $$;
CREATE FUNCTION match_semantic(query_embedding vector(768), match_threshold float, match_count int,
  filter_tenant_id text DEFAULT NULL, filter_language text DEFAULT NULL, filter_year_min int DEFAULT NULL,
  filter_year_max int DEFAULT NULL, filter_languages text[] DEFAULT NULL, filter_exclude_languages text[] DEFAULT NULL)
RETURNS TABLE (page_id text, book_id text, similarity float) LANGUAGE sql STABLE AS $$
  SELECT p.page_id, p.book_id, 1 - (p.embedding <=> query_embedding) FROM page_translations p
   WHERE (filter_languages IS NULL OR p.language = ANY (filter_languages))
     AND (filter_exclude_languages IS NULL OR NOT p.language = ANY (filter_exclude_languages))
   ORDER BY p.embedding <=> query_embedding, p.page_id LIMIT match_count $$;
CREATE FUNCTION match_gallery_text(query_embedding vector(768), match_threshold float, match_count int,
  filter_book_id text DEFAULT NULL)
RETURNS TABLE (id text, similarity float) LANGUAGE sql STABLE AS $$
  SELECT b.book_id, 1 - (b.embedding <=> query_embedding) FROM book_embeddings b
   WHERE filter_book_id IS NULL OR b.book_id = filter_book_id
   ORDER BY b.embedding <=> query_embedding, b.book_id LIMIT match_count $$;
CREATE FUNCTION match_artworks_semantic(query_embedding halfvec(3072), match_threshold float, match_count int,
  filter_genre text DEFAULT NULL, filter_period text DEFAULT NULL, filter_culture text DEFAULT NULL,
  filter_collection text DEFAULT NULL)
RETURNS TABLE (id text, similarity float) LANGUAGE sql STABLE AS $$
  SELECT a.id, 1 - (a.embedding <=> query_embedding) FROM artwork_embeddings a
   ORDER BY a.embedding <=> query_embedding, a.id LIMIT match_count $$;
-- the row cap on an RPC, and the role timeouts
CREATE FUNCTION all_books() RETURNS SETOF books_catalog LANGUAGE sql STABLE AS $$ SELECT * FROM books_catalog ORDER BY id $$;
CREATE FUNCTION sleep_for(seconds float) RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT pg_sleep(seconds)::text || 'slept' $$;

CREATE MATERIALIZED VIEW explore_stats AS SELECT language, count(*) AS n FROM books_catalog GROUP BY language;
ANALYZE;

-- Supabase's auth.role()/auth.uid() (they read the claims PostgREST sets), and a table guarded the way `pages` is.
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                         (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')), '')::uuid $$;
CREATE TABLE pages (id text PRIMARY KEY, book_id text, text text);
INSERT INTO pages SELECT 'pg' || i, 'b00001', 'page ' || i FROM generate_series(1, 10) i;
ALTER TABLE pages ENABLE ROW LEVEL SECURITY;
CREATE POLICY pages_read_all ON pages FOR SELECT USING (true);
CREATE POLICY pages_write_service ON pages FOR ALL USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- An auto-updatable view with the owner's rights over a read-only table: the shape of ia_incunabula and five others.
CREATE TABLE ia_items (id text PRIMARY KEY, year int, title text);
INSERT INTO ia_items SELECT 'ia' || i, 1450 + i, 'Incunable ' || i FROM generate_series(1, 30) i;
ALTER TABLE ia_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY ia_items_read ON ia_items FOR SELECT USING (true);
CREATE VIEW ia_incunabula AS SELECT id, year, title FROM ia_items WHERE year < 1501;
CREATE FUNCTION refresh_index_catalog_works() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ REFRESH MATERIALIZED VIEW explore_stats $$;
ANALYZE;
