-- Digital copy elsewhere: a link a cataloguer pastes on a BPH record when a
-- digitized copy lives at another library's site (Google Books, Gallica, MDZ,
-- e-rara…). José Bouman, 2026-11-19: "A digital copy exists. Can we add this
-- ourselves?"
--
-- Edited through the catalogue editor (applyWorkRevision), so every change has
-- a bph_works_revisions row. The URL is checked in src/lib/bph-digital-copy.ts
-- (http/https only); the column is plain TEXT.
--
-- Not sl_external_book_id: that names a scan imported INTO Source Library and
-- is set by scripts. Internet Archive copies already have ia_identifier.
--
-- Additive and safe to re-run. The column starts NULL on every row, and
-- concat_ws() skips NULLs, so adding it to the `identifiers` hash group leaves
-- every existing fingerprint unchanged: the next integrity scan flags nothing.
-- No row is written, so no revision rows are owed
-- (.claude/docs/bph-catalogue-disaster-recovery.md).
--
-- ORDER MATTERS while bph_works is copied to our own Postgres by logical
-- replication (#632). Logical replication does not carry DDL, and a subscriber
-- that lacks a published column stops applying at the next change to this
-- table (the 6-hourly sl_book_id sync is enough). So:
--   1. run this file on the SUBSCRIBER first (an extra column there is harmless);
--   2. then on the publisher (Supabase);
--   3. then merge the code. Until step 2 the catalogue edit form falls back to
--      a select without several newer columns, so the code must not ship first.
-- After the switch (#943) there is one database and one run.
--
--   psql "$DATABASE_URL" -f scripts/migration/add-bph-digital-copy-url.sql
-- Undo: ALTER TABLE bph_works DROP COLUMN digital_copy_url; then re-run the
-- function below without its last identifiers line (publisher first, then
-- subscriber).

BEGIN;

ALTER TABLE public.bph_works ADD COLUMN IF NOT EXISTS digital_copy_url TEXT;

-- The integrity monitor's fingerprint. This is the LIVE definition (read from
-- production 2026-11-25; last changed by add-bph-soft-delete-and-ubn-change.sql)
-- with r.digital_copy_url appended to the identifiers group. The first version
-- of this file copied the function from add-bph-integrity-monitor.sql, which
-- was four columns behind: it would have stopped the monitor seeing deletes
-- and UBN changes. tests/unit/bph-row-hashes-definition.test.ts now holds
-- add-bph-integrity-monitor.sql to the newest definition.
CREATE OR REPLACE FUNCTION public.bph_row_hashes(r bph_works)
 RETURNS TABLE(biblio text, location text, notes text, identifiers text, automation text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT
    md5(concat_ws('|',
      r.title, r.parallel_title, r.uniform_title, r.full_title,
      r.series_title, r.volume_title, r.journal_title, r.volume_number,
      r.author, r.variant_author, r.pseudonym, r.author_canonical_name,
      r.editor, r.variant_editor, r.compiler, r.scribe,
      r.statement_of_responsibility, r.author_entity_id, r.author_viaf_id,
      r.author_wikidata_qid, r.contributors::text,
      r.place, r.printer, r.publisher, r.variant_printer, r.variant_publisher,
      r.impressum_original, r.edition_note, r.ms_date, r.origin,
      r.year, r.year_raw, r.language, r.detected_language, r.script,
      r.keywords, r.record_type, r.object_size, r.object_size_cm,
      r.bibliographic_format, r.binding, r.bound_with, r.physical_description,
      r.pagination, r.characterization, r.iconography,
      r.illumination_illustration, r.number_of_copies, r.thumbnail
    )),
    md5(concat_ws('|',
      r.shelf_mark, r.state_shelf_mark, r.present_location, r.location,
      r.provenance, r.collection, r.cross_listed_with_uuid
    )),
    md5(concat_ws('|',
      r.bibliography, r.remarks, r.annotation, r.contents,
      r.internal_remarks, r.exhibition_history, r.field_provenance::text
    )),
    md5(concat_ws('|',
      r.ubn, r.ustc_sn::text, r.ia_identifier, r.ia_url, r.picturae_barcode,
      r.icn_registration_number, r.uuid::text,
      r.deleted_at::text, r.deleted_by, r.deleted_reason,
      NULLIF(r.previous_ubns::text, '{}'),
      r.digital_copy_url
    )),
    -- Columns owned by automation. Changes confined here are expected churn:
    -- the 6-hourly sl_book_id sync, IA matching, first-translation derivation,
    -- Memorix file bookkeeping, and the acquisition/workflow fields.
    md5(concat_ws('|',
      r.sl_book_id, r.sl_book_slug,
      r.sl_external_book_id, r.sl_external_slug, r.sl_external_source,
      r.is_first_translation::text,
      r.ia_match_confidence::text, r.ia_match_method, r.ia_title_similarity::text,
      r.ia_author_match::text, r.ia_year_match::text, r.ia_matched_at::text,
      r.ia_match_validated::text, r.ia_match_is_same_work::text,
      r.ia_match_is_same_edition::text, r.ia_match_validated_by,
      r.ia_match_validation_notes, r.ia_match_validated_at::text,
      r.memorix_file_count::text, r.memorix_files::text,
      r.memorix_total_file_bytes::text, r.memorix_modified_time::text,
      r.memorix_raw::text, r.file_count::text,
      r.modified_time::text, r.modified_by_username, r.modified_by_email,
      r.status, r.work_status, r.fully_approved, r.delivered_to_customer,
      r.publish_scan, r.acquisition_date, r.acquisition_source, r.price,
      r.created_at::text
    ))
$function$;

COMMIT;

-- PostgREST caches the schema; without this the API cannot see the new column.
NOTIFY pgrst, 'reload schema';
