# The tables of each site in `slapps`, as they were named in the Supabase project `source-library` (v3 #2227).
# Sourced by load.sh. Tables a site's code names but that never existed there (ustc_enrichments, ia_latin_texts,
# digitizer_jobs, digitizer_pages) are left out: those calls failed on Supabase and fail the same way here.
declare -A SITE_TABLES=(
  [secondrenaissance]="blog_comments bph_works crowd_validations esoteric_bibliography istc_holdings job_pages latin_translations match_validations translation_jobs"
  [albert]="albert_book_index albert_book_members albert_books albert_chapter_summaries albert_chapter_verdicts albert_comments albert_documents albert_login_tokens albert_passage_notes albert_suggestion_log albert_users albert_versions"
  [quiz]="generated_questions quiz_answers"
  [smartpaper]="sp_assignments sp_classes sp_google_accounts sp_grades sp_migrations sp_pages sp_questions sp_responses sp_students sp_users"
  [yam]="yam_flags yam_sightings"
)
# Functions and types the tables need (pg_dump -t copies neither), per site.
declare -A SITE_FUNCS=( [secondrenaissance]="immutable_unaccent normalize_bph_text bph_works_search_tsv_update update_translation_job_timestamp" [yam]="yam_sightings_touch" )
declare -A SITE_TYPES=( [secondrenaissance]="bph_record_type" )
# Supabase role in a copied policy -> its role here.
declare -A SITE_ROLES=( [albert]="albert_app:slapps_albert" [quiz]="anon:slapps_quiz" [yam]="yam_marks:slapps_yam" )
