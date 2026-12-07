import { PromptReference } from "./prompt";
import { DeepZoomManifest } from "./book";
import { getPageSource } from "@/lib/page-image-url";

/**
 * The page number printed on the leaf (#4291), as `pages.printed_page` stores it: fitted per
 * book from the OCR's page numbers and running heads (scripts/lib/page-integrity.mjs,
 * fitPrintedPages). Absent where the book's own sequence does not vouch for one.
 */
export interface PrintedPage {
  /** "217", "xii", "12v", "12–13": a string, because folios and romans are not integers. */
  label: string;
  numbering?: 'arabic' | 'roman' | 'folio';
  /** Printed numbers per scan: 1 paginated, 0.5 rectos only (leaves), 2 two pages per scan. */
  rate?: number;
  method?: 'read' | 'interpolated';
}

export interface Page {
  id: string;
  tenantId?: string;
  book_id: string;
  page_number: number;
  /**
   * A later capture of a leaf this book already holds (#5056): the `id` of the
   * kept capture. The page keeps its number and id; reader lists, counters,
   * search, exports and lanes leave it out, and its URL redirects to the kept
   * page. See src/lib/reader-pages.ts.
   */
  repeat_of?: string;
  photo: string;
  thumbnail?: string;
  compressed_photo?: string;
  ocr?: OcrData;
  translation?: TranslationData;  // canonical English translation (pivot base for other languages)
  translation_es?: TranslationData;  // LEGACY Spanish field — superseded by translations.es; kept readable during migration (#2835)
  /**
   * Language-keyed content translations (ISO code → TranslationData), e.g.
   * { es: {...}, zh: {...} }. The general model that replaces per-language
   * fields like translation_es (#2835). English stays on `translation` as the
   * pivot base. Read via availableTranslations()/getTranslation() in
   * src/lib/page-translations.ts, which also folds in the legacy translation_es.
   */
  translations?: Record<string, TranslationData>;
  /**
   * Metadata for a translation taken out of service because it was made from a
   * transcription the page no longer serves (#4523). `translation` is unset, so
   * every surface that reads `translation.data` stops serving it at once rather
   * than each having to learn a filter, and the reader shows
   * `paneEmpty.translationWithheld` instead.
   *
   * **The text is NOT here.** It lives in `page_revisions` under
   * `withhold-stale-translation-4523`, because this whole document is
   * serialised into the reader's RSC flight payload — text left in a sibling
   * field ships inside the HTML of every affected page, unrendered but fully
   * scrapeable. The rule, the sweep and the restore path live in
   * `scripts/lib/stale-translation.mjs`.
   */
  translation_withheld?: WithheldTranslation;
  /**
   * The page number printed on the leaf (#4291), fitted per book; absent where the book's
   * own sequence does not vouch for one. Cite it with pageLocator (src/lib/citation.ts).
   */
  printed_page?: PrintedPage;
  summary?: SummaryData;
  modernized?: ModernizedData;  // Modernized text for reading dashboard
  /**
   * SERVED-ONLY, never stored (#7100): on an English edition's English leaf the
   * stored `translation` is withheld and, where it is only a light spelling
   * edit of the transcription, offered here instead — labelled "Modernized
   * spelling", off by default, never cited or exported. Attached by
   * `serveEnglishOriginalPage` (src/lib/english-original-text.ts).
   */
  modernized_spelling?: { data: string; overlap: number };
  transliteration?: TransliterationData;  // Romanized transliteration for non-Latin scripts
  created_at?: Date;
  updated_at?: Date;

  // Analytics
  read_count?: number;
  edit_count?: number;

  // Metadata harvested from translation output (<summary> and <keywords> tags)
  translation_summary?: string;    // 1-2 sentence page summary from translation
  translation_keywords?: string[]; // Key concepts/names/themes from translation

  // Semantic alignment: cosine similarity between OCR and translation embeddings
  semantic_alignment?: {
    score: number;           // 0-1 cosine similarity
    embedding_model: string;
    scored_at: Date;
  };

  // Span-level OCR↔translation alignment for reader trace mode (#3091).
  // Cached lazily; hash-invalidated when either text changes.
  // Canonical type: WordAlignmentData in src/lib/word-alignment.ts.
  word_alignment?: import('@/lib/word-alignment').WordAlignmentData;

  // Metered reader (#4357): set by the server (free-preview.ts stripGatedPage)
  // on pages served to anonymous readers beyond the book's free sample — the
  // text fields are absent and the reader shows a sign-in pane instead of the
  // "not yet transcribed" empty state. Never stored on the pages collection.
  gated?: boolean;
  gate?: { free_pages: number; pages_count: number; sign_in_url: string };

  // SEO: demand-proven pages opened to indexing (#2688); always in the free
  // sample when the metered reader is on.
  seo_indexable?: boolean;

  // Page classification from OCR (title-page, frontispiece, toc, etc.)
  page_type?: string;

  // Script type detected by OCR (printed, handwritten, mixed)
  script_type?: 'printed' | 'handwritten' | 'mixed';

  // Number of text columns detected by OCR (2+ for multi-column pages)
  columns?: number;

  // CSS brightness override (1.0 = normal, <1 darker, >1 brighter)
  display_brightness?: number;

  // Detected illustrations/images on this page
  detected_images?: DetectedImage[];

  // Spread splitting (BPH two-page scans)
  split_from_spread?: boolean;  // true if this page was created by splitting a spread
  split_side?: 'left' | 'right' | 'single'; // which side of the spread this page came from
  split_position?: number;      // 0-1000 gutter position used for cropping
  split_source_page?: string;   // ID of original spread page (for right pages)

  // Image dimensions (populated during archiving)
  image_width?: number;         // Full-res image width in pixels
  image_height?: number;        // Full-res image height in pixels

  // Deep-zoom (issue #2411) — illustrated pages only.
  // `fullres_master`: native-res master harvested to R2, separate from archived_photo
  // (the display copy), so OCR/gallery/splitter stay undisturbed.
  // `deepzoom`: DZI tile-pyramid manifest, written LAST after tiles are verified — the
  // only field the reader branches on. See scripts/workers/deepzoom-{harvest,tile}-page*.mjs.
  fullres_master?: {
    url: string;
    width: number;
    height: number;
    source_url?: string;
    harvested_at?: Date;
  };
  deepzoom?: DeepZoomManifest;

  // Split/crop workflow (legacy — stale on split_from_spread pages)
  photo_original?: string;      // Original S3 URL before cropping
  cropped_photo?: string;       // Local path to cropped image
  archived_photo?: string;      // Full-res archived JPEG in R2
  enhanced_photo?: string;      // Contrast/brightness-enhanced copy of archived_photo in R2
  display_photo?: string;       // 1200px display-size JPEG in R2 (with provenance marks baked in)
  thumbnail_blob?: string;      // @deprecated Use image_thumb. Pre-generated 150px JPEG thumbnail in R2
  image_thumb?: string;          // 150px JPEG thumbnail in R2 (canonical field, replaces thumbnail_blob)
  crop?: CropData;              // Crop coordinates used
  split_from?: string;          // ID of parent page if this was split from another
  split_detection?: {           // Pixel analysis result
    isTwoPageSpread: boolean;
    confidence: 'high' | 'medium' | 'low';
    splitPosition: number;      // 0-1000 scale
    splitPositionPercent: number;
    hasTextAtSplit: boolean;
    textWarning?: string;
    metrics: {
      aspectRatio: number;
      gutterScore: number;
      maxDarkRunAtSplit: number;
      transitionsAtSplit: number;
      windowAvgDarkRun: number;
      windowAvgTransitions: number;
    };
    detected_at?: Date;
  };
}

// Processing metadata for reproducibility and cost tracking
export interface ProcessingMetadata {
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  processing_ms?: number;
  prompt_url?: string;   // GitHub URL to exact prompt version used (deprecated)
  prompt?: PromptReference;  // Reference to versioned prompt
}

/**
 * Where a stored `data` field came from — WHO produced the words.
 *
 * This was `'ai' | 'manual'` long after the writers had outgrown it: the batch
 * routes have written `'batch_api'` since early 2026 and `es-translate-worker`
 * `'ai-pivot-en'` since #2835. The union was not wrong about intent, it was
 * simply out of date with the data, which is the worse failure — a `.mjs` writer
 * is not type-checked, so nothing complained, and every reader that switched on
 * this type was reasoning about a field it did not fully know.
 *
 * Widened rather than narrowed on purpose. Readers must treat an unrecognised
 * value as "provenance we do not understand" and decline to characterise the
 * text, never as "AI" by default.
 */
export type ContentSource =
  /** Generated by a model, in the ordinary pipeline. */
  | 'ai'
  /** Written or corrected by a person. Never overwrite without asking. */
  | 'manual'
  /**
   * The Internet Archive's own OCR of the same leaf (`<id>_djvu.xml`), taken because it
   * agreed with our model's reading of the book's sample pages. Not model output; see
   * `OcrData.ia` for who read it and when.
   */
  | 'ia_djvu'
  /**
   * Read by a specialist open OCR model (Kraken) on our own CPU, because the general
   * model cannot read the script — Syriac, #4883. Machine output, but not Gemini's:
   * exclude from Gemini quality measurement. `OcrData.engine` says which model.
   */
  | 'kraken'
  /**
   * Read by one of BDRC's specialist Tibetan OCR models (the Yigdzin VLM, or the
   * tibetan-ocr-app ONNX line models) on our own hardware, because the general model
   * fabricated Sanskrit scripture on these pages (#4523). Machine output, but not
   * Gemini's: exclude from Gemini quality measurement. `OcrData.engine` says which
   * model and revision; `OcrData.verdict` says why the page was served or marked.
   */
  | 'bdrc'
  /**
   * Read by PaddleOCR-VL on a leased GPU — the Siku Quanshu manuscript cohort, where the
   * general model was catastrophic on one page in ten (#5547, #5600; scripts/lib/paddle-zh-lane.mjs
   * is the table). Machine output, but not Gemini's: exclude from Gemini quality measurement.
   * `OcrData.engine` says which model, stack and run, and what the lane's conversions dropped.
   */
  | 'paddle'
  /** Generated by a model through the Gemini batch API. */
  | 'batch_api'
  /**
   * Imported verbatim from a scholarly text corpus (ETCSL, ORAEC, …). The
   * transliteration — and, for ETCSL, the English translation too — is human
   * scholarly work, not machine output, and there is no page scan behind it.
   * See `src/lib/text-provenance.ts` for the corpus registry.
   */
  | 'corpus'
  /** A non-English edition pivoted by a model FROM our English translation. */
  | 'ai-pivot-en'
  /**
   * Not a translation of ours at all: the column of a bilingual leaf that is
   * already in this language, transcribed from the scan. The words belong to the
   * historical translator or scribe. See `SOURCE_COLUMN_NOTE` in
   * `src/lib/quote-text.ts` and `scripts/lib/source-column.mjs`.
   */
  | 'source-column';

export interface OcrData extends ProcessingMetadata {
  language: string;
  model: string;
  data: string;
  /**
   * Set when `source === 'ia_djvu'`: the text is the Internet Archive's own OCR of the
   * same leaf, taken because it agreed with our model's reading of the book's sample
   * pages (scripts/import/ia-ocr-ingest.mjs). Not model output — exclude from any
   * Gemini quality measurement. The reader's provenance panel renders this block.
   */
  ia?: {
    item: string;                 // archive.org identifier
    engine: string | null;        // 'ABBYY FineReader 8.0' | 'Tesseract' | null when the item does not say
    module_version: string | null;
    converter: string | null;     // e.g. 'abbyy-to-hocr 1.1.11'
    ocr_date: Date | null;        // mtime of the item's _djvu.xml — when the Archive generated the text
    scandate: string | null;      // YYYYMMDD
    contributor: string | null;   // the scanning library
    detected_lang: string | null;
    item_url: string;
    /** Which run of scripts/import/ia-ocr-ingest.mjs copied it (#4613): `ia-ocr-ingest/<ISO>/<host>@<sha>`. */
    ingest_run?: string;
    /** Rights of the text (`iaTextLicence` in scripts/lib/ia-ocr-meta.mjs). The `ia_*` fields are what the item says. */
    licence?: {
      rule: 'ia-text-licence/1';
      status: 'publicdomain' | 'not_recorded';
      licence_url: string | null;
      basis: string;
      jurisdiction: 'US';
      publication_year: number | null;
      ia_rights: string | null;
      ia_licenseurl: string | null;
      ia_copyright_status: string | null;
      ia_access_restricted: boolean;
    };
  };
  agreement_ref?: {
    median: number; n: number; min_agreement: number; offset?: number; offset_share?: number;
    /** Digits gate (#5186): share of the reference pages' numbers the Archive printed identically; `ratio` null = too few to measure. */
    numeric?: { ratio: number | null; ref: number; matched: number; min: number; unreliable: boolean };
  };
  /** The book failed the IA digits gate (#5186) and this page prints numbers: do not quote a number from this text. */
  digits_unreliable?: true;
  /**
   * Set when a specialist open OCR model read the page, because the general model cannot
   * read its script — and, since #6740, on the Archive's own text (`source === 'ia_djvu'`,
   * built by `iaEngine` in scripts/lib/ia-ocr-meta.mjs). Describes the model that produced `data` — nothing else.
   * - `source === 'kraken'` (Syriac, #4883 — scripts/lib/syriac-kraken-lane.mjs is the table):
   *   `model_doi` is the Zenodo record of the weights; the Kraken-only fields are set.
   * - `source === 'bdrc'` (Tibetan, #4523/#4722 — scripts/maintenance/apply-reocr-verdicts.mjs
   *   is the table): the weights are cited by `model_url` at the pinned `revision`.
   * Either way the reading is reproducible and the provenance panel can cite it.
   */
  engine?: SpecialistEngine | GeminiEngine;
  /**
   * Why an adjudicated re-OCR page is served or marked unreadable (#4523): the evidence
   * the adjudicator weighed, copied onto the page so it does not live only in a report
   * file on a worker box. `judged_engine` names the read that was judged — on a MARK page
   * that read is NOT what `data` holds (`data` keeps the earlier text for provenance).
   */
  verdict?: OcrVerdict;
  /**
   * Set when `data` is an open e-text fitted to this scan rather than a reading of it
   * (#5571): the Esukhia Derge Tengyur/Kangyur (#5497), Sefaria (#5560). The reader shows
   * "Text: <name>, <license>" from it. Per page, because Sefaria licences vary per version.
   */
  text_source?: {
    name: string;
    url?: string | null;
    license: string;
    license_url?: string | null;
    version?: string | null;
    content_hash?: string;
  };
  /**
   * The edition the fitted text came from, in each lane's own words. CBETA (#5566) records
   * its licence only here (`licence`, `licence_url`); `pageTextSource()` normalises both.
   */
  text_edition?: {
    name?: string;
    repo?: string;
    commit?: string;
    work?: string;
    licence?: string;
    licence_url?: string;
    [key: string]: unknown;
  };
  source_url?: string;
  content_hash?: string;      // contentHash(data): SHA-256 truncated to 16 hex (64 bits) — scripts/lib/write-provenance.mjs
  /**
   * The registered lane that wrote `data` (#7301): a name from scripts/lib/lanes.mjs (`agy-flash-ocr`,
   * `claude-opus-ocr`, `paddle-zh`, `kraken-syriac`…), stamped from the registry at write time by the helper that
   * builds `engine`. Absent on pages written before 2026-10-26 and by writers that are not registered stamped lanes.
   * Not `pipeline`, which some lanes use for their own run/route id and the withhold sweep reads.
   */
  lane?: string;
  image_urls?: string[];
  updated_at?: Date;
  prompt_name?: string;
  prompt_version?: string;
  batch_job_id?: string;      // Which batch job produced this OCR (for traceability)
  // Source tracking
  source?: ContentSource;     // 'ai' = generated by AI, 'manual' = edited by user
  edited_by?: string;         // User name who made the edit
  edited_at?: Date;           // When the manual edit was made
  // Honest-unavailable state (#4523/#4534). Set when a transcription was
  // ATTEMPTED but the result is not reliably legible (e.g. a Tibetan page where
  // two independent specialist recognizers disagree — see the re-OCR
  // adjudication). The reader shows the scan as authoritative and an honest
  // "not reliably legible" notice INSTEAD of serving the untrustworthy text;
  // `data` is retained for provenance but never rendered. Distinct from an
  // empty `data` ("never transcribed") and from `recitation_blocked`.
  unreadable?: boolean;
  unreadable_reason?: string; // e.g. 'reocr_low_agreement', 'reocr_4523'
}

/**
 * A specialist open model that read the page because the general model cannot read its
 * script (Kraken for Syriac, #4883; BDRC's Tibetan models, #4523/#4722). The table for each
 * is the lane that writes it; the reading is reproducible and the provenance panel can
 * cite the weights.
 */
export interface SpecialistEngine {
    name: string;                 // 'kraken' | 'Yigdzin'
    version: string;              // '7.1' | 'v1'
    model: string;                // 'sophro-mhiro' | 'BDRC/tibetan-ocr' | …
    model_label: string;
    model_doi?: string;           // '10.5281/zenodo.17406773' (Kraken)
    model_url?: string;           // weights at the exact revision run (Hugging Face tree URL)
    revision?: string;            // model repository commit that was run
    revision_source?: string;     // how `revision` is known: 'logged' | 'inferred: …' (never store an inference as observed)
    licence: string;
    route?: 'manuscript' | 'print';
    segmenter?: string;
    direction?: string;
    base_dir?: string;
    read_mode?: 'page' | 'leaf';  // whole capture, or each leaf of a two-leaf capture separately
    decode?: Record<string, unknown>; // preprocessing + decoding settings of the run
    run: string;                  // lane id + date
    issue: number;
    secs?: number | null;         // CPU seconds this page took
    /** What the engine read: our image (`image_url`), or for the Archive's text the `_djvu.xml` leaf (`source_url`, `leaf`). */
    input?: Record<string, unknown>;
    /** The Archive's text only (`iaEngine`, scripts/lib/ia-ocr-meta.mjs): its hOCR converter, and an explicit no-prompt marker. */
    converter?: string;
    prompt?: { status: 'n/a' | 'not_recorded'; reason: string };
}

/**
 * What a GEMINI call sent and got back, on every page it wrote (#4613). Built only by
 * `geminiEngine()` in src/lib/write-provenance.ts / scripts/lib/write-provenance.mjs — never
 * assembled by hand — so that a writer cannot store a partial record. `call_site` names the
 * writer (`source: 'ai'` names nothing). `prompt.sent_hash` is the hash of the exact text
 * sent; `prompt.hash` is the stored template's. `generation` is what the request carried,
 * with model defaults filled in and NAMED in `defaulted`. `input` is the image (OCR) or the
 * `source_text_hash` of the OCR text translated (translation). A value the writer could not
 * know is the explicit `not_recorded` marker, never absent.
 */
export interface GeminiEngine {
  schema: 'gemini-engine/1';
  name: 'gemini';
  model: string;
  model_version: string | null;
  model_version_source: string;
  api: 'realtime' | 'batch' | 'cli';
  /** The subscription CLI that made the read; present when `api` is 'cli'. */
  cli?: { name: string; version: string };
  call_site: string;
  prompt: { id: string | null; name: string | null; version: string; hash: string | null; sent_hash: string; sent_chars: number | null };
  generation: {
    temperature: number | null; top_p: number | null; top_k: number | null; max_output_tokens: number | null;
    thinking_budget: number | null; thinking_level?: string; thinking?: string | null; media_resolution: string;
    sent: Record<string, unknown>; defaulted: string[]; defaults_source: string;
  } | { status: 'not_recorded'; reason: string };
  run: { code_version: string; host: string; at: Date; job_id?: string; batch_job_id?: string; submitted_at?: Date | null; collected_by?: string; collected_at?: Date; [k: string]: unknown };
  input:
    | { image_url: string; image_mime?: string; image_bytes?: number; resized_to_px?: number }
    | { source_field: string; source_text_hash: string; source_text_chars: number; source_updated_at?: Date; context?: Record<string, unknown> }
    | { status: 'not_recorded'; reason: string };
  recorded_by: string;
}

/** The evidence an adjudicated re-OCR page was served or marked on (#4523). */
export interface OcrVerdict {
    verdict: 'SERVE' | 'MARK_UNRELIABLE';
    rule: string;                 // 'agree_wood' | 'agree_uchan' | 'derge' | 'lex' | 'solo' | 'loop' | 'none'
    agree_wood: number | null;    // served text's syllables corroborated by the Woodblock read, in order
    agree_uchan: number | null;
    align: number | null;         // Derge e-text identity, window 2
    align_src: string | null;     // 'stored' | 'w2' | 'noparallel'
    dharani: number | null;       // share of transliterated-Sanskrit syllables
    valid: number | null;         // share of well-formed / Derge-attested syllables
    judged_engine: string;        // ocr.model of the judged read, e.g. 'bdrc-yigdzin-v1'
    run: string;                  // adjudication run id
    issue: number;
    at: Date;
}

export interface TranslationData extends ProcessingMetadata {
  language: string;
  model: string;
  data: string;
  content_hash?: string;      // contentHash(data): SHA-256 truncated to 16 hex (64 bits) — scripts/lib/write-provenance.mjs
  /** What produced this translation, and from which OCR text (`input.source_text_hash`) — #4613. */
  engine?: GeminiEngine;
  /** The registered lane that wrote it (#7301), e.g. `claude-opus-translate`; see `OcrData.lane`. */
  lane?: string;
  updated_at?: Date;
  prompt_name?: string;
  prompt_version?: string;
  batch_job_id?: string;      // Which batch job produced this translation (for traceability)
  source_language?: string;   // ISO language of the source text (e.g. 'de' for German ORAEC)
  german_source?: string;     // Original German scholarly translation (ORAEC Egyptian texts)
  // Source tracking
  source?: ContentSource;     // 'ai' = generated by AI, 'manual' = edited by user
  edited_by?: string;         // User name who made the edit
  edited_at?: Date;           // When the manual edit was made
  /**
   * SERVED-ONLY, never stored (#7965): set when the reader's `data` was composed from the notes layer
   * (`translation.text` + the newest current `page_annotations` doc) rather than read from the stored raw
   * output. Names the annotations doc. An editor must load the stored `data` (`/api/pages/[id]?full=true`)
   * before editing; see src/lib/reader-text-layer.ts.
   */
  layer?: { source: string; run_id: string };
}

/**
 * Why a translation was withheld. Values are produced by
 * `WITHHOLD_REASONS` in `scripts/lib/stale-translation.mjs` — that module owns
 * the rule; this is the reading half of the same contract.
 */
export type WithheldTranslationReason =
  | 'stale_after_reocr' | 'ocr_unreadable' | 'source_loop' | 'unverified_script_ocr'
  | 'illegible_source' | 'invented_by_eye' | 'blank_source' | 'wrong_leaf_by_check';

export interface WithheldTranslation extends Omit<TranslationData, 'data'> {
  reason: WithheldTranslationReason;
  withheld_at: Date;
  /** Length of the withdrawn text. The text itself is in `page_revisions`. */
  chars: number;
  data?: never;
}

export interface SummaryData extends ProcessingMetadata {
  data: string;
  model: string;
  updated_at?: Date;
  prompt_name?: string;
  // Source tracking
  source?: ContentSource;
  edited_by?: string;
  edited_at?: Date;
}

// ============================================
// PAGE SNAPSHOTS (backup before re-processing)
// ============================================

/**
 * Snapshot of page content before AI re-processing.
 * Created automatically when re-processing a page that has manual edits.
 * Allows restoring manually-edited content if AI output is worse.
 */
export interface PageSnapshot {
  id: string;
  _id?: string;
  page_id: string;
  book_id: string;

  // What triggered the snapshot
  snapshot_type: 'pre_ocr' | 'pre_translate' | 'pre_summary' | 'manual_backup';

  // The content that was saved
  ocr_data?: string;
  translation_data?: string;
  summary_data?: string;

  // Who had edited this content
  ocr_edited_by?: string;
  translation_edited_by?: string;

  // When the snapshot was created
  created_at: Date;

  // What job triggered this (if any)
  triggered_by_job_id?: string;

  // Whether this snapshot has been restored
  restored_at?: Date;
  restored_by?: string;
}

// Modernized text for reading dashboard
export interface ModernizedData {
  data: string;
  model: string;
  updated_at?: Date;
  prompt_name?: string;
  source_translation_hash?: string;  // Hash of translation.data to detect changes
  // Which text this modernization was built FROM (#4958). A translated book modernizes
  // its translation; an English edition has no translation and modernizes its
  // transcription. The two keep separate hashes so a re-OCR or a re-translation
  // invalidates only its own, and so neither is ever served in place of the other.
  source?: 'translation' | 'ocr';
  source_ocr_hash?: string;          // Hash of ocr.data, for the English lane
}

// Romanized transliteration for non-Latin scripts
export interface TransliterationData {
  data: string;
  model: string;
  updated_at?: Date;
  source_ocr_hash?: string;    // Hash of ocr.data to detect changes
  script?: string;             // Source script: 'greek', 'hebrew', 'arabic', 'cyrillic', etc.
}

// Crop coordinates for split pages (0-1000 scale)
export interface CropData {
  xStart: number;
  xEnd: number;
  yStart?: number;
  yEnd?: number;
}

// Detected illustration/image on a page (from OCR or vision model)
export type DetectionStatus = 'pending' | 'approved' | 'rejected';

// Structured metadata for indexing/search
export interface ImageMetadata {
  subjects?: string[];          // Topics: "alchemy", "transformation", "nature"
  figures?: string[];           // People/beings: "old man", "serpent", "Mercury"
  symbols?: string[];           // Symbols: "ouroboros", "philosophical egg", "athanor"
  style?: string;               // Art style: "Northern European Renaissance"
  technique?: string;           // Production: "woodcut", "engraving with crosshatching"
  condition?: string;           // Physical state: "good", "fair", "poor"
  iconclass?: string[];         // Iconclass codes: ["49E39", "25F23(LION)"] — Western art iconography
  cit?: string[];               // Chinese Iconography Thesaurus codes: ["4.3", "1.7.2"]
}

export interface DetectedImage {
  id?: string;                  // Unique ID for this detection
  description: string;          // What the image depicts (brief)
  type?: 'woodcut' | 'diagram' | 'chart' | 'illustration' | 'symbol' | 'table' | 'map' | 'decorative' | 'emblem' | 'engraving' | 'portrait' | 'frontispiece' | 'musical_score' | 'exlibris' | 'bookplate' | 'unknown';
  // Bounding box (0-1 normalized coordinates, for future extraction)
  bbox?: {
    x: number;      // Left edge (0-1)
    y: number;      // Top edge (0-1)
    width: number;  // Width (0-1)
    height: number; // Height (0-1)
  };
  rotation?: 0 | 90 | 180 | 270;  // Rotation in degrees (clockwise)
  extracted_url?: string;       // Full-size cropped+rotated JPEG in R2
  thumbnail_url?: string;       // 300px gallery grid thumbnail in R2
  detected_at?: Date;
  detection_source: 'ocr_tag' | 'vision_model' | 'manual';
  model?: 'gemini' | 'mistral' | 'grounding-dino';
  confidence?: number;
  status?: DetectionStatus;     // Review status: pending (default), approved, rejected
  reviewed_at?: Date;
  reviewed_by?: string;
  // Gallery curation
  gallery_quality?: number;     // 0-1 score: how gallery-worthy is this image?
  gallery_rationale?: string;   // Why it scored high/low (visual appeal, historical significance, etc.)
  featured?: boolean;           // Manually marked as gallery-worthy
  // Rich metadata for indexing and display
  metadata?: ImageMetadata;     // Structured tags for search/filtering
  museum_description?: string;  // 2-3 sentence museum-style label
  job_id?: string;              // Processing job that produced this detection
  dhash?: string;               // 64-bit perceptual hash for duplicate detection
}

/**
 * Get the best available source image URL for a page.
 *
 * Delegates to the canonical {@link getPageSource} (`@/lib/page-image-url`,
 * issue #1727), which prefers the cropped half for split pages (old-era
 * `cropped_photo` or new-era `sp…` `photo`) and drops the dead `enhanced_photo`
 * field. Returns '' on a miss to preserve this helper's string contract.
 */
export function pageImageUrl(page: Partial<Page>): string {
  return getPageSource(page) ?? '';
}