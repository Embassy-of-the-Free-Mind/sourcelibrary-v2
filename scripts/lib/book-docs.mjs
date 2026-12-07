/**
 * Whitelisted document constructors for `books` and `pages` inserts.
 *
 * WHY (issue #3969): the ~36 direct-import scripts each hand-roll their insert
 * literals, which is how one bug (`tenant_id: 'default'`) shipped 62 times and
 * how `books` accreted ~477 fields, ~140 of them written by a single sweep or
 * import and then abandoned. This is the CODE-LEVEL schema guard until the
 * DB-level $jsonSchema validator (issue #3969 Track A, needs a dbAdmin
 * credential) lands — and the right ergonomics even after it does: unknown
 * keys THROW at construction time, so the 478th field cannot ship silently.
 *
 * The whitelists are the measured union of every field the direct-import
 * scripts wrote as of 2026-08-13 (AST scan of the insertOne/insertMany
 * literals in scripts/import/*.mjs, scripts/import-*-artworks.mjs,
 * scripts/iiif-discovery/import-*.mjs — artwork importers insert into `books`
 * too, hence the artwork/museum fields), widened on 2026-08-14 by the 50
 * scripts that actually adopted the constructors: the first scan read only
 * top-level literal keys, so keys reached through a helper's `return {…}`, a
 * conditional spread, or a `.ts` importer were invisible until the call threw.
 * They describe what imports DO write, not what they SHOULD; known duplicate
 * families (pageCount vs pages_count, place_of_publication vs place_published,
 * image_full vs commons_full_url) are kept so existing scripts can adopt this
 * without churn, and get consolidated by #3969 Track B.
 *
 * Adding a field here is a deliberate, reviewed act — that is the point.
 * Retired fields (see RETIRED_FIELDS) are refused with a pointed message and
 * must never come back.
 *
 * Usage:
 *   import { makeBookDoc, makePageDoc } from '../lib/book-docs.mjs';
 *   const bookDoc = makeBookDoc({ _id: bookId, id: bookIdStr, slug, title, ... });
 *   await db.collection('books').insertOne(bookDoc);
 *
 * PREFER `insertBookIfNew()` from `scripts/lib/acquire-book.mjs` over a bare
 * insertOne: it calls this constructor AND runs the acquisition dedupe gate, so
 * a direct importer stops being a hole in the gate by default.
 */

/**
 * Fields retired from the schema — refused even though old dumps still show
 * them, with the incident that retired each.
 */
export const RETIRED_FIELDS = Object.freeze({
  tenant_id: 'retired by PR #2085 + PR #3983 — canonical tenant membership is tenantId (UUID), set by partner-assignment maintenance, never by imports',
  tenantId: 'set only by partner-assignment maintenance, never by imports (issue #3969 family 1)',
  pageCount: 'retired #3969 family 3 — canonical is pages_count. On 186 books this held a stale PRE-SPLIT count, about half the truth',
  page_count: 'retired #3969 family 3 — canonical is pages_count',
  hide_reason: 'orphan sweep column, writer lost to history — use hidden_reason, and record sweep verdicts as rows via scripts/lib/sweep-log.mjs (issue #3969 family 2)',
});

/** Union of `books` fields written by the direct-import scripts (2026-08-13). */
export const BOOK_FIELDS = Object.freeze([
  // identity
  '_id', 'id', 'slug',
  // core bibliographic
  'title', 'display_title', 'display_author', 'original_title',
  'author', 'language', 'original_language',
  // contributors[]: everyone who made the book, each { author_id, name, role,
  // source, method }, role a MARC relator code (#7787). `author`/`author_id`
  // stay the primary-author projection; the one writer is
  // scripts/lib/contributors.mjs writeContributors().
  'contributors',
  // languages[] + language_multi: the ONE multilingual-edition array
  // (invariants/language-fields.md). Written by normalize-language-tags.mjs on
  // 45K books; an importer that already knows an edition is facing-page
  // (Chimalpahin's Nahuatl/French) may set it at insert time.
  'languages', 'language_multi',
  // language_review: set when the caller's language and the SOURCE's disagree, so the record does
  // not auto-publish on an unreviewed value. src/app/api/import/ia/route.ts has written it at import
  // since #2185 (resolveLanguage -> `...(lang.language_review ? { language_review: true } : {})`);
  // the direct importers could not, because it was missing here, so the same conflict was silently
  // dropped on whichever door the book came through. ~1,519 live books carry it and a Sunday cron
  // (audit-language-mismatch.mjs --flag) refills the queue.
  'language_review',
  'published', 'year', 'original_work_year', 'date_earliest', 'date_latest',
  'publisher',
  'place_published', 'place_of_publication', // known duplicate family — #3969 Track B
  'categories', 'collections', 'curator_notes', 'description', 'faceted_tags',
  'notes', 'scholarly_notes',
  'normalized_title', 'normalized_author',
  'is_translation', 'text_role', 'text_source', 'translation_status',
  // Already written by the /api/import/* routes and pdf-direct.ts (applyTextRole stamps text_role_source);
  // listed so pdf-direct.ts can insert through insertBookIfNew (#4809). Not new fields: books-known-fields.json has all three.
  'text_role_source', 'curation_status', 'acquisition_batch',
  // #8321: a facing-page edition whose English leaves are the PUBLISHED translation (a Loeb) —
  // { source: 'published', series, translator?, year, pairing, detected_at, detector, pairs }.
  // Written by scripts/maintenance/loeb-facing-census.mjs; read by src/lib/facing-translation.ts.
  'facing_translation',
  'content_type', 'work_id', 'work_id_source',
  // script_type: 'handwritten' | 'printed', the form the catalogue states. The OCR router reads it
  // (ocr-routing.mjs: manuscript vs print cell) and it is otherwise empty in practice; an importer
  // that knows the form from the catalogue sets it at insert (#867, NIJL 写/刊). Not a new field:
  // books-known-fields.json lists it and the #845 imports carry it.
  'script_type',
  // provenance / source
  'ia_identifier', 'source_fingerprint', 'source_fingerprints',
  'image_source', 'contributing_library',
  'provider', 'held_by', 'current_location', 'attribution_note',
  'dublin_core', 'catalog_metadata', 'catalog_ids', 'field_provenance',
  // #8024: the append-only twin of field_provenance; an importer stamping at birth writes both
  // (catalogueStampsForInsert in scripts/lib/catalogue-fields.mjs).
  'field_provenance_history',
  'enrichment', 'linked_art', 'wikidata_id',
  'harvested_at', 'harvest_source', 'harvest_category',
  'metadata', 'metadata_quality', 'shelfmark', 'subject_geographic',
  'provenance_reference', 'acquisition_campaign',
  // pipeline / status
  'status', 'hidden', 'visible', 'pipeline_auto', 'pipeline_status',
  // production pairs (v3 #1381): the seeded pages a new book's first read and translation give to a challenger
  // route; written once per function by scripts/lib/production-pairs.mjs assignPairs(), never by an importer.
  'production_pairs',
  // publication state (#5340): spread initialPublication() from scripts/lib/publication.mjs
  // into a new book; never hand-write it, nor visible/hidden/hidden_reason (.claude/docs/publication-state.md)
  'publication', 'hidden_at',
  'processing_priority', 'processing_priority_breakdown',
  'needs_splitting', 'needs_splitting_reason',
  'archive_status', 'archive_completed_at', 'archive_metadata',
  // page accounting
  'pages_count',
  'page_count_source', 'pages_ocr', 'pages_translated', 'pages_archived',
  // the other two of the six counters; makeBookDoc() declares them at birth (#5328)
  'pages_translatable', 'pages_blank',
  // when recountBook() (scripts/lib/page-counts.mjs) last wrote all six counters (#5325)
  'page_counts_at',
  // #7343 lazy pages: { state: manifest_only|materializing|materialized, since, … }.
  // A manifest-only importer sets initialPagesState() from scripts/lib/pages-state.mjs
  // and writes NO page docs; materializePages() (scripts/lib/lazy-pages.mjs) is the
  // only other writer. Absent = the book's pages exist (every book before #7343).
  'pages_state',
  // NOT here, deliberately: `translation_state` — { rung, english_original,
  // translated, translatable, whole, ocr, exact, version, computed_at }, the
  // translation-state ladder (#5284, .claude/docs/translation-state.md). Its
  // ONLY writer is scripts/workers/sync-worker.mjs via computeTranslationState()
  // in scripts/lib/page-counts.mjs; an importer that set it at insert would be
  // a second writer. Registered in books-known-fields.json for the $set lint.
  // NOT here either: `pipeline_next` — { step, reason, in_flight, recheck_at, owner,
  // inputs: { rung, archived, verdict, hold, job }, version, computed_at }, the
  // book's next pipeline step or the reason it is blocked (#5477,
  // .claude/docs/pipeline-next-step.md). Derived, never imported: its writers are
  // sync-worker and stampNextStep() in scripts/lib/pipeline-next-step.mjs, one
  // rule. OBSERVE ONLY until each lane's cutover (#5469 step 5). Registered in
  // books-known-fields.json for the $set lint.
  // NOT here either: `book_class` — { class: printed|handwritten|mixed, script_family,
  // evidence: { source, pages: [{ page_id, answer }], family_source }, model, version, at },
  // what the book's writing IS: set in type/blocks, written by hand (including a
  // facsimile of handwriting), or both in substance (#5768). Not `page_class`: that
  // name is the eval dataset's per-PAGE covariate object (scripts/eval/dataset).
  // Derived from page images and the OCR's own tags by scripts/eval/book-class-5768.mjs,
  // never imported; read by OCR routing (#5737) and the translate-side OCR trust gate
  // (#5700). Registered in books-known-fields.json for the $set lint.
  // Two sub-keys, written only by a by-eye tag from the leaves (#254, scripts/eval/sa-script-tags-254/store.mjs,
  // version script-tags-254-v1, evidence.source by-eye-254): `script` (devanagari | sharada | newar | … | mixed | none |
  // unclear — the family stops at `indic`, and on #95 the Śāradā/Devanagari split decided whether the stored read was
  // usable) and `kind` (print | manuscript | lithograph | unclear — `class` has no lithograph). The value replaced is
  // kept in that book's sweep_log row (sweep script-tags-254, detail.previous).
  // NOT here either: `tradition` — string[], 0–2 of the 31 map labels in
  // src/lib/taxonomy/traditions.json (#4773): the tradition the WORK belongs to (a German
  // Bhagavad Gita is "Indian"). Derived from the book's metadata by
  // scripts/maintenance/tradition-4773.mjs (flash-lite, Batch), never imported; `[]`
  // means read and none discernible, absent means never read. Read by the search
  // diversity re-rank (src/lib/search/diversity.ts). One sweep_log row per write.
  // Registered in books-known-fields.json for the $set lint.
  // pages carrying a Spanish edition (translations.es / legacy translation_es);
  // synced by scripts/maintenance/sync-pages-translated-es.mjs, read by /es
  'pages_translated_es',
  // pages carrying a Chinese edition (translations.zh), written by the job that writes
  // the text (#7537, Flora Sinensis from the Latin); read by editionsForBook
  'pages_translated_zh',
  // language-keyed metadata glosses { es: { title } } — ONE map, never title_<lang>
  // columns; written by scripts/maintenance/localize-metadata.mjs (src/lib/localized.ts)
  'localized',
  // images / artwork (artwork docs live in `books` with resource_type set)
  'thumbnail', 'thumbnail_blob', 'resource_type', 'image_display',
  'image_full', 'image_source_url', 'image_thumb', 'archived_full_url',
  'image_width', 'image_height', 'full_width', 'full_height',
  'medium', 'dimensions', 'dimensions_display', 'department',
  'accession_number', 'micrio_id',
  'commons_assessment', 'commons_attribution_required', 'commons_categories',
  'commons_copyrighted', 'commons_credit', 'commons_description',
  'commons_full_url', 'commons_height', 'commons_license', 'commons_license_id',
  'commons_license_url', 'commons_mediatype', 'commons_page_title',
  'commons_restrictions', 'commons_sha1', 'commons_title', 'commons_upload_date',
  'commons_uploader', 'commons_url', 'commons_usage_terms', 'commons_width',
  // { <provider>: <identifier> } — the link to the artwork's provider record in `artwork_source_records`
  // ("<provider>:<identifier>", stage A of #1362). Not a new field: 23.6K artworks carried it before the lane.
  'source_ids',
  'met_object_id', 'met_classification', 'met_department', 'met_dimensions',
  'met_dynasty', 'met_medium', 'met_period', 'met_reign',
  'rijksmuseum_id',
  // ORAEC corpus imports
  'oraec_id', 'oraec_bibliography', 'oraec_object_type', 'oraec_origplace',
  'oraec_period', 'oraec_sentence_count',
  // ETCSL corpus imports (373 books, 2026-03; scripts/etcsl/import-etcsl-text.mjs, #4391)
  'etcsl_id', 'etcsl_category',
  // timestamps
  'created_at', 'updated_at',
]);

/** Union of `pages` fields written by the direct-import scripts (2026-08-13). */
export const PAGE_FIELDS = Object.freeze([
  // identity
  '_id', 'id', 'book_id', 'page_number', 'page_label', 'part_title',
  'source_page', 'source_ref',
  // images
  'photo', 'photo_original', 'display_photo', 'archived_photo',
  'thumbnail', 'image_thumb', 'thumbnail_blob',
  'image_width', 'image_height', 'width', 'height',
  // What the source says native is, and how many tiles were stitched (#4406; written by
  // archive-acquired / archive-eap, and at materialize from the manifest ledger, #5448).
  'iiif_info', 'stitched_tiles',
  // #5876: where the page sits inside the scan (fractions of the display image).
  'page_frame',
  // #5122: what the page image IS, read before any OCR — { script, leaves, kind, medium, p, basis,
  // engine { probe, vlm, vlm_said }, image_sha256, run, at }. script/leaves only where a SigLIP2 probe and
  // Qwen3-VL agree, kind table|plate|prose on agreement or music VLM-only (never date-dense), medium
  // probe-only; an absent sub-field is an abstention (fall back to the catalogue). A routing hint, never a
  // gate. Written by scripts/maintenance/page-class-5122/write-page-class.mjs on a 9-page sample per book.
  'page_class',
  // text
  // `translation` sub-fields added by #5942 (decided 2026-10-10): `text` — the book's words, the
  // annotation-layer parser's output; `text_from` — { source: 'parser'|'model', parser_version,
  // data_hash, annotations } where data_hash is contentHash() of the stored `data` at parse time.
  // `data` stays the raw model output and is never rewritten for them. Read `text` only
  // through getTranslationText() (scripts/lib/translation-text.mjs, src/lib/translation-text.ts);
  // the notes go to the `page_annotations` collection, one doc per page and source.
  'ocr', 'summary', 'translation', 'transliteration',
  // ETCSL text editions: the composite lines and translation paragraph a page holds (#4391)
  'etcsl_line_range', 'etcsl_paragraph_id',
  // #4927: the materialised verdict that `translation` was made from a
  // transcription the page no longer holds — { reason, since, lane? }. Written
  // by the daily sweep (and by a re-OCR lane that stamps it itself), cleared by
  // every translation writer, never by a list. A fact about the page's current
  // state, not a job's action.
  'translation_stale',
  // #4291: the page number printed on the leaf ("217", "xii", "12v"), fitted per book
  // from the OCR's <page-num> / running heads by fitPrintedPages — { label, numbering,
  // rate, method, source?, run_len, fit_share, fitter, run, at }. Absent where the book's
  // own sequence does not vouch for it. Cited as "p. 217 [scan 219]".
  'printed_page',
  // #6173: a model-written abstract of the ideas on the page — an INDEX KEY for the
  // concept lane (Supabase `page_concepts`), never shown or quoted as the page.
  // { data, none, content_hash, source, run, prompt_version, model, updated_at,
  //   engine (gemini-engine/1, input.source_text_hash = the page text it was made from) }.
  // Written by scripts/batch/concept-abstracts.mjs.
  'concept_abstract',
  // pipeline
  'status', 'archive_metadata',
  // host record: the source's own catalogue entry for THIS page, verbatim, as
  // received (CONTENTdm item record, IIIF canvas metadata). Same field as on
  // books; a fact about the page, not a job's action (#4896, #3471).
  'catalog_metadata',
  // #5056: a later capture of a leaf the book already holds (the same spread uploaded or
  // photographed twice). `repeat_of` is the `id` of the kept capture; the page keeps its
  // page_number and id (shortlinks, citations), and no reader list, counter or lane sees it.
  // `repeat_of_meta` is its provenance: { by, at, issue, method, r, dice }. Written by
  // scripts/maintenance/hide-repeat-captures.mjs; unsetting both restores the page.
  'repeat_of', 'repeat_of_meta',
  // #7605: a leaf built hidden by split-book.mjs --stage while its spread stays live —
  // { run, leaf, frame_id, frame_ocr_hash, side, at, by, mode, issue, swapped_at? }. Its page_number is
  // leaf - 1,000,000 until scripts/maintenance/split-swap.mjs swaps it in (scripts/lib/split-stage.mjs).
  'staged_split',
  // timestamps
  'created_at', 'updated_at',
]);

import { sourceFingerprints } from './source-fingerprints.mjs';
import { initialPageCounters, PAGE_COUNTERS } from './page-counts.mjs';
import { foldBareLanguageCode } from './language-normalize.mjs';

const BOOK_FIELD_SET = new Set(BOOK_FIELDS);
const PAGE_FIELD_SET = new Set(PAGE_FIELDS);

function makeDoc(fields, allowed, label) {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new TypeError(`${label}: expected a plain object of fields, got ${Object.prototype.toString.call(fields)}`);
  }
  const keys = Object.keys(fields);
  const retired = keys.filter((k) => k in RETIRED_FIELDS);
  if (retired.length > 0) {
    throw new Error(
      `${label}: retired field(s) refused: ${retired.map((k) => `${k} (${RETIRED_FIELDS[k]})`).join('; ')}`
    );
  }
  const unknown = keys.filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    throw new Error(
      `${label}: unknown field(s): ${unknown.join(', ')}. ` +
        'New fields are a deliberate act (issue #3969) — add them to the whitelist in scripts/lib/book-docs.mjs, ' +
        'or record per-book sweep actions as rows via scripts/lib/sweep-log.mjs instead.'
    );
  }
  const doc = { ...fields };
  const now = new Date();
  if (doc.created_at === undefined) doc.created_at = now;
  if (doc.updated_at === undefined) doc.updated_at = now;
  return doc;
}

/** The artwork reading rule of src/lib/artwork-record.ts isArtworkRecord(): an explicit book/text label wins. */
function isArtworkDoc(doc) {
  if (doc.content_type && doc.content_type !== 'artwork') return false;
  return doc.content_type === 'artwork' || !!doc.resource_type;
}

/**
 * Null when an artwork row carries what artworkBirth() writes, else the reason: a `source_ids` entry, a title stamp
 * naming that record ("<provider>:<identifier>") and a rule version, a stamp on any author/published value, and the
 * append-only history twin.
 */
export function artworkBirthProblem(doc) {
  const ids = doc.source_ids && typeof doc.source_ids === 'object'
    ? Object.entries(doc.source_ids).filter(([, v]) => v != null && v !== '') : [];
  if (!ids.length) return 'no source_ids.<provider> naming its provider record';
  const rids = new Set(ids.map(([p, v]) => `${p}:${v}`));
  const t = doc.field_provenance?.title;
  if (!t || !rids.has(t.record_id) || !t.rule_version) return 'no field_provenance.title stamp naming its source record and rule version';
  for (const name of ['author', 'published']) {
    if (doc[name] != null && doc[name] !== '' && !doc.field_provenance?.[name]) return `field ${name} has a value but no field_provenance stamp`;
  }
  if (!doc.field_provenance_history?.title) return 'no field_provenance_history.title';
  return null;
}

/**
 * Build a `books` insert doc, throwing if any key is not on the whitelist.
 * Fills created_at/updated_at with the current time when absent.
 * @param {object} fields
 * @returns {object} the validated doc (a shallow copy)
 */
export function makeBookDoc(fields) {
  const doc = makeDoc(fields, BOOK_FIELD_SET, 'makeBookDoc');
  // An artwork is born with its provider record and its stamps (#1362, the artwork lane). The date bug of #1344
  // ran for months because nothing said `published` came from a Commons file timestamp, and the same mapping was
  // wrong in two importers: a rule broken twice becomes a constructor that throws.
  if (isArtworkDoc(doc)) {
    const problem = artworkBirthProblem(doc);
    if (problem) {
      throw new Error(
        `makeBookDoc: artwork row refused: ${problem}. Build it with artworkBirth() and insert it with insertArtwork() ` +
          'from scripts/lib/artwork-import.mjs, which store the provider record (stage A) and stamp each field from it (stage B, #1362).'
      );
    }
  }
  // Stamp the tier-1 fingerprint SET here rather than in each importer. This is
  // the one line every adopted direct importer already runs through, so the
  // field cannot be forgotten by a caller that never heard of dedup. Pure
  // computation — no DB, no network. A caller that supplied its own set keeps it.
  if (doc.source_fingerprints === undefined) {
    const fps = sourceFingerprints(doc);
    if (fps.length > 0) doc.source_fingerprints = fps;
  }
  // A bare language code is spelled out at birth (v2#8628). Importers handed a
  // catalogue's `de` / `ger` / `la` straight through, and 5,089 books stored a
  // code that every view counting "German" or "Latin" missed. Spelling only:
  // a placeholder (`und`), a code the vocabulary does not know and any name or
  // compound label pass through unchanged (foldBareLanguageCode).
  for (const f of ['language', 'original_language']) {
    if (typeof doc[f] === 'string') doc[f] = foldBareLanguageCode(doc[f]);
  }
  if (Array.isArray(doc.languages)) {
    doc.languages = [...new Set(doc.languages.map((l) => foldBareLanguageCode(l)))];
  }
  // Declare what the record IS at birth (#5292c). A record with no
  // `resource_type` is already read as a text by every artwork check
  // (isArtworkRecord in src/lib/artwork-record.ts), so 'book' only makes that
  // explicit; leaving it null let 29,656 live books depend on the reading rule
  // instead of the field. Artwork importers set `resource_type` (and usually
  // content_type 'artwork') and are untouched; an explicit caller value wins.
  if (doc.content_type == null && doc.resource_type == null) {
    doc.content_type = 'book';
  }
  // Declare all six page counters at birth (#5328, .claude/docs/page-counts.md).
  // Importers set pages_count and left pages_translatable missing, one of the two
  // sources of the 10,282 live books without it. Every page of a new book is
  // pending, so the whole book is the honest denominator until the first
  // recountBook(). A counter the caller set explicitly wins; a doc with no
  // numeric pages_count is left alone (nothing to declare from).
  if (typeof doc.pages_count === 'number') {
    const initial = initialPageCounters(doc.pages_count);
    for (const c of PAGE_COUNTERS) if (doc[c] === undefined) doc[c] = initial[c];
  }
  return doc;
}

/**
 * Build a `pages` insert doc, throwing if any key is not on the whitelist.
 * Fills created_at/updated_at with the current time when absent.
 * @param {object} fields
 * @returns {object} the validated doc (a shallow copy)
 */
export function makePageDoc(fields) {
  return makeDoc(fields, PAGE_FIELD_SET, 'makePageDoc');
}
