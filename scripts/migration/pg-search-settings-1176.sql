-- Two search functions, one setting each, on OUR Postgres only (sl-pg-1, which sl-pg-2 replicates). v3 #1176, part of #1147 / #943.
--
-- NOT FOR SUPABASE. Decided by the session that owns #943 (default taken, reversible): on Supabase match_clip_text
-- already takes about 1.2 s at one probe under the anon key's 3 s limit, so four probes there risks timeouts for
-- readers today, on a database we are leaving. The logical copy (sl_from_supabase) does not carry function changes,
-- so until the switch these two bodies differ from Supabase's on purpose (CUTOVER.md says so).
--
-- What changes, and why (measured in #1147, 26 Nov 2026, against an exact ranking on our side):
--   match_clip_text: the body now sets ivfflat.probes 4 (transaction-local) before its query. clip_embeddings has an
--     IVFFlat index (lists 32) that our copy rebuilt with other centroids; at probes 1 our recall@10 was 0.750 against
--     Supabase's 0.890; probes 4 gave 0.990 at p50 209 ms.
--   match_semantic_untranslated: hnsw.ef_search 400 -> 1000 (pgvector's maximum). Our parallel-built partial graph
--     recalled 0.854 against Supabase's 0.935 at 400; 1000 gave 0.940 at p50 23 ms. The comment above that line in the
--     body still explains the old 400; it is left as it was so that exactly one line differs.
--
-- Each body is pg_get_functiondef from sl-pg-1 on 2026-11-27 with ONE line changed. Owner (sl_owner), grants and
-- signature are unchanged by CREATE OR REPLACE. No index, no restart, no other function.
--
-- Apply (on sl-pg-1, as root, as the owner of public, never the superuser):
--   cd /opt/sl-postgres/src/postgres-selfhost && bash front/owner-psql.sh -v ON_ERROR_STOP=1 -1 -f <this file>
-- Way back: the same command with pg-search-settings-1176.rollback.sql (the two bodies as they were).
-- Verify: select proname, md5(pg_get_functiondef(oid)) from pg_proc where proname in
--   ('match_clip_text','match_semantic_untranslated') on sl-pg-1 and on sl-pg-2, and
--   node infrastructure/postgres-selfhost/bench/search-parity.mjs run --only=match_clip_text,match_semantic_untranslated

CREATE OR REPLACE FUNCTION public.match_clip_text(query_embedding vector, match_threshold double precision DEFAULT 0.20, match_count integer DEFAULT 30)
 RETURNS TABLE(id text, source_type text, book_id text, image_url text, title text, author text, resource_type text, thumbnail_url text, similarity double precision)
 LANGUAGE plpgsql
AS $function$
BEGIN PERFORM set_config('ivfflat.probes', '4', true); RETURN QUERY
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
  PERFORM set_config('hnsw.ef_search', '1000', true);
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
