-- Way back for pg-search-settings-1176.sql (v3 #1176): the two function bodies as they were on sl-pg-1 on 2026-11-27,
-- verbatim from pg_get_functiondef (match_clip_text at ivfflat.probes 1 by default, match_semantic_untranslated at
-- hnsw.ef_search 400). Our Postgres only; never run on Supabase (it already has these bodies).
--
-- Apply (on sl-pg-1, as root):
--   cd /opt/sl-postgres/src/postgres-selfhost && bash front/owner-psql.sh -v ON_ERROR_STOP=1 -1 -f <this file>

CREATE OR REPLACE FUNCTION public.match_clip_text(query_embedding vector, match_threshold double precision DEFAULT 0.20, match_count integer DEFAULT 30)
 RETURNS TABLE(id text, source_type text, book_id text, image_url text, title text, author text, resource_type text, thumbnail_url text, similarity double precision)
 LANGUAGE plpgsql
AS $function$
BEGIN RETURN QUERY
  SELECT c.id, c.source_type, c.book_id, c.image_url,
         c.title, c.author, c.resource_type, c.thumbnail_url,
         1 - (c.embedding <=> query_embedding) AS similarity
  FROM clip_embeddings c
  WHERE 1 - (c.embedding <=> query_embedding) > match_threshold
  ORDER BY c.embedding <=> query_embedding
  LIMIT match_count;
END; $function$;

CREATE OR REPLACE FUNCTION public.match_semantic_untranslated(query_embedding vector, match_threshold double precision DEFAULT 0.0, match_count integer DEFAULT 10)
 RETURNS TABLE(page_id text, book_id text, page_number integer, book_title text, book_author text, book_language text, book_year integer, similarity double precision)
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- 400, not 100: on the built 2.0M-row index the 40 #5729 gold queries hit
  -- 15/40 at 100, 18 at 200, 19 at 300, 20 at 400 and 20 at 1000 (the plateau),
  -- warm median ≈ 0.4 s at 400 (2026-10-13, job supabase-index-5729).
  PERFORM set_config('hnsw.ef_search', '400', true);
  RETURN QUERY
  SELECT s.page_id, s.book_id, s.page_number, s.book_title, s.book_author,
         s.book_language, s.book_year, 1 - s.dist AS similarity
  FROM (
    SELECT p.page_id, p.book_id, p.page_number, p.book_title, p.book_author,
           p.book_language, p.book_year, p.embedding <=> query_embedding AS dist
    FROM page_translations p
    WHERE p.embedding IS NOT NULL AND coalesce(p.translation, '') = ''
    ORDER BY p.embedding <=> query_embedding
    LIMIT match_count
  ) s
  WHERE 1 - s.dist > match_threshold
  ORDER BY s.dist;
END;
$function$;
