// PRIOR ART: scripts/lib/pipeline-next-step.mjs (nextStep) — first match wins, so a book reports ONE missing
// thing, and a held book (42,705 of 71,375 live on 2026-11-21) reports only "held". scripts/lib/reader-state.mjs —
// pages, summary and chapters only, for readable books only. scripts/audit/record-completeness.mjs — provider,
// licence, thumbnail and categories, per provider, no pipeline parts. scripts/audit/scope-progress.mjs — every stage
// per book, but for one named scope at a time and no corpus totals. None says, for every live book at once, which
// of its parts are present and which are missing.
/**
 * book-completeness — every part of a live book, judged independently (not first-missing-wins).
 *
 * The question it answers: "which books are only partly done, and what does each lack?" nextStep() can't, by design:
 * it names the NEXT step, so a book missing its cover, summary and English shows only "translate", and a held book
 * shows only "held". This reads the same stored fields (one projection, no `pages` reads) and returns all gaps.
 *
 * Parts, in the order a reader meets them. Each is `have`, `missing`, `skipped` (a recorded skip reason satisfies
 * it, as in pipeline-status-truth.md) or `na`:
 *   scans        >= ARCHIVE_MIN of the page images on R2, or the text is already in hand (nextStep rule 4).
 *   text         a transcription: translation_state rung >= transcribed.
 *   english      readable in English (>= 90%), na for an English original. Missing when the text is missing too.
 *   catalogue    ai_metadata.enriched_at (language, English title, subjects, description) or a catalogue skip.
 *   summary      a summary, or a summary skip.
 *   chapters     a chapter list, or a chapters skip, or fewer than MIN_CHAPTER_PAGES pages: the lanes' own rule
 *                (enrich-batch-lane.mjs MIN_CHAPTER_PAGES; the orchestrator stamps it as a skip, the agy lane only
 *                filters on it, so 1,162 short books on 2026-11-22 had neither chapters nor a skip stamp).
 *   cover        a stored cover URL in any of the four cover fields (cover-fields.ts). No URL = typographic
 *                placeholder on every card. na for a text-only edition (ETCSL, ORAEC, Wikisource: no page images).
 *                `cover_external` (detail, not a gap): the URL is off our R2 host.
 *   subjects     categories[] non-empty: absent from every subject facet otherwise.
 *   author_link  author_id: no /author page link otherwise. na when the record names no author, or names no one
 *                ("Various (…)", "Anonymous", "Unknown").
 *   pictures     illustrations extracted (images_done_at) or skipped (no candidates). Reported apart from the
 *                core parts: reader-state.mjs does not require it, and few lanes write it.
 *
 * CORE_PARTS is what "partly done" means here; `pictures` is listed but kept out of the single-gap tables.
 */
import { isReadableInEnglish } from './page-counts.mjs';
import { ARCHIVE_MIN } from './pipeline-next-step.mjs';

export const PARTS = Object.freeze(['scans', 'text', 'english', 'catalogue', 'summary', 'chapters', 'cover', 'subjects', 'author_link', 'pictures']);
export const CORE_PARTS = Object.freeze(PARTS.filter((p) => p !== 'pictures'));

export const PART_LABELS = Object.freeze({
  scans: 'Page images on R2', text: 'Transcription', english: 'English (>= 90%)', catalogue: 'Catalogue details',
  summary: 'Summary', chapters: 'Chapter list', cover: 'Cover image', subjects: 'Subjects', author_link: 'Author link',
  pictures: 'Pictures extracted',
});

/** What fills each part, in one line, for the report and the admin page. */
export const PART_FILLED_BY = Object.freeze({
  scans: 'archive lanes (archive-bulk, archivers)',
  text: 'OCR lanes (cli-ocr-lane, GPU)',
  english: 'translation lanes (cli-translate-lane)',
  catalogue: 'catalogue-agy-lane / orchestrator 1.6',
  summary: 'enrich lanes (enrich-agy-lane)',
  chapters: 'enrich lanes (enrich-agy-lane)',
  cover: 'cover selection (orchestrator 8.9, backfill-missing-covers)',
  subjects: 'catalogue / categorisation',
  author_link: 'author thesaurus linking',
  pictures: 'image extraction',
});

/** Same value as scripts/workers/lib/enrich-batch-lane.mjs MIN_CHAPTER_PAGES (not imported: that module loads the Gemini/Supabase clients). */
export const MIN_CHAPTER_PAGES = 10;

const R2_HOST ='images.sourcelibrary.org';
const TEXT_RUNGS = new Set(['transcribed', 'translating', 'readable', 'complete']);

/** Mongo $project for completenessOf(): booleans computed server-side so big fields never cross the wire. */
export const COMPLETENESS_PROJECTION = Object.freeze({
  _id: 0, id: 1, title: 1, display_title: 1, language: 1, content_type: 1, pages_count: 1, pages_archived: 1,
  translation_state: 1, author: 1, author_id: 1, read_count: 1, 'image_source.provider': 1,
  'pipeline_auto.hold.reason': 1, 'pipeline_auto.hold.issue': 1, 'pipeline_auto.status': 1,
  'pipeline_auto.summary_skipped_reason': 1, 'pipeline_auto.chapters_skipped_reason': 1,
  'pipeline_auto.catalogue_skipped_reason': 1, 'pipeline_auto.images_done_at': 1, 'pipeline_auto.images_skipped_reason': 1,
  'pipeline_next.step': 1, 'pipeline_next.reason': 1,
  _catalogued: { $ne: [{ $ifNull: ['$ai_metadata.enriched_at', null] }, null] },
  _has_summary: { $and: [{ $ne: [{ $ifNull: ['$summary', ''] }, ''] }, { $ne: ['$summary', false] }] },
  _chapters_n: { $cond: [{ $isArray: '$chapters' }, { $size: '$chapters' }, 0] },
  _subjects_n: { $cond: [{ $isArray: '$categories' }, { $size: '$categories' }, 0] },
  _cover: { $ifNull: ['$image_display', { $ifNull: ['$thumbnail', { $ifNull: ['$thumbnail_blob', '$image_thumb'] }] }] },
});

/**
 * Providers whose editions are transliterations with no page images (ETCSL Sumerian, ORAEC Egyptian, Wikisource):
 * no cover is correct for them, and inventing one would invent an artefact (backfill-missing-covers.mjs header).
 */
const TEXT_EDITION_PROVIDERS = new Set(['etcsl', 'oraec', 'wikisource']);

/** An author field that names no one to link: an anthology or an unattributed work ("Various (…)", "Anonymous"). */
const NO_PERSON_AUTHOR_RE = /^(various|anonym|anon\.?\b|unknown|unbekannt|anonyme|n\/a|\[?s\.n\.)/i;

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Every part of one book. `book` is a COMPLETENESS_PROJECTION row (or a full document: the `_` fields fall back
 * to the raw fields). Returns { parts: {part: state}, missing: [part], core_missing: [part], cover_external }.
 */
export function completenessOf(book) {
  const ts = book?.translation_state ?? {};
  const rung = ts.rung ?? null;
  const pa = book?.pipeline_auto ?? {};
  const english = ts.english_original === true;
  const hasText = TEXT_RUNGS.has(rung);
  const archived = book?.pages_count > 0 ? (book.pages_archived ?? 0) / book.pages_count : 0;

  const catalogued = '_catalogued' in (book ?? {}) ? !!book._catalogued : !!book?.ai_metadata?.enriched_at;
  const summary = '_has_summary' in (book ?? {}) ? !!book._has_summary : !!book?.summary;
  const chaptersN = '_chapters_n' in (book ?? {}) ? book._chapters_n : (Array.isArray(book?.chapters) ? book.chapters.length : 0);
  const subjectsN = '_subjects_n' in (book ?? {}) ? book._subjects_n : (Array.isArray(book?.categories) ? book.categories.length : 0);
  const cover = '_cover' in (book ?? {}) ? book._cover
    : (book?.image_display || book?.thumbnail || book?.thumbnail_blob || book?.image_thumb || null);
  const coverOk = nonEmpty(cover);

  const or = (have, skip) => (have ? 'have' : skip ? 'skipped' : 'missing');
  const parts = {
    scans: archived >= ARCHIVE_MIN || hasText ? 'have' : 'missing',
    text: hasText ? 'have' : 'missing',
    english: english ? 'na' : isReadableInEnglish(ts) ? 'have' : 'missing',
    catalogue: or(catalogued, pa.catalogue_skipped_reason),
    summary: or(summary, pa.summary_skipped_reason),
    chapters: or(chaptersN > 0, pa.chapters_skipped_reason || (book?.pages_count ?? 0) < MIN_CHAPTER_PAGES),
    cover: coverOk ? 'have' : TEXT_EDITION_PROVIDERS.has(book?.image_source?.provider) && !(book?.pages_archived > 0) ? 'na' : 'missing',
    subjects: subjectsN > 0 ? 'have' : 'missing',
    author_link: book?.author_id ? 'have' : nonEmpty(book?.author) && !NO_PERSON_AUTHOR_RE.test(book.author.trim()) ? 'missing' : 'na',
    pictures: or(!!pa.images_done_at, pa.images_skipped_reason),
  };
  const missing = PARTS.filter((p) => parts[p] === 'missing');
  return {
    parts,
    missing,
    core_missing: missing.filter((p) => p !== 'pictures'),
    cover_external: coverOk && !String(cover).includes(R2_HOST),
  };
}

/** Live text books: the canonical public filter, artworks out (they are pictures, not texts). */
export const LIVE_TEXT_MATCH = Object.freeze({ visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' } });

const SAMPLE_CAP = 300; // ids kept per list in the report row (16 MB doc limit; the CLI lists all)

/**
 * Scan the live text books and build the report. One aggregation over ~71K books; a few minutes.
 * `onBook(row, result)` sees every book (for --list / --out). Positive control: a book known to have a
 * summary must read summary=have, and one with a cover URL must read cover=have, else probe_broken.
 */
export async function buildCompletenessReport(db, { onBook = null, log = () => {} } = {}) {
  const started = Date.now();
  const empty = () => ({ books: 0, held: 0, free: 0, pages: 0 });
  const missingBy = Object.fromEntries(PARTS.map((p) => [p, empty()]));
  const onlyMissing = Object.fromEntries(CORE_PARTS.map((p) => [p, { ...empty(), sample: [] }]));
  const combos = new Map();
  const byGapCount = {};
  const holdReasons = {};
  let total = 0; let held = 0; let complete = 0; let coverExternal = 0;
  const control = { summary_have: null, cover_have: null };

  const cur = db.collection('books').aggregate(
    [{ $match: LIVE_TEXT_MATCH }, { $project: COMPLETENESS_PROJECTION }],
    { allowDiskUse: true, maxTimeMS: 20 * 60_000, batchSize: 2000 },
  );
  for await (const b of cur) {
    const r = completenessOf(b);
    total++;
    const isHeld = !!b.pipeline_auto?.hold;
    if (isHeld) { held++; const k = b.pipeline_auto.hold.reason || '(none)'; holdReasons[k] = (holdReasons[k] ?? 0) + 1; }
    if (r.cover_external) coverExternal++;
    for (const p of r.missing) {
      const m = missingBy[p];
      m.books++; m.pages += b.pages_count ?? 0; isHeld ? m.held++ : m.free++;
    }
    const n = r.core_missing.length;
    byGapCount[n] = (byGapCount[n] ?? 0) + 1;
    if (n === 0) complete++;
    if (n === 1) {
      const o = onlyMissing[r.core_missing[0]];
      o.books++; o.pages += b.pages_count ?? 0; isHeld ? o.held++ : o.free++;
      o.sample.push({ id: b.id, title: b.display_title || b.title || '', held: isHeld, reads: b.read_count ?? 0 });
    }
    if (n > 0) {
      const key = r.core_missing.join('+');
      const c = combos.get(key) ?? { key, books: 0, held: 0 };
      c.books++; if (isHeld) c.held++;
      combos.set(key, c);
    }
    if (control.summary_have === null && b._has_summary) control.summary_have = r.parts.summary === 'have';
    if (control.cover_have === null && nonEmpty(b._cover)) control.cover_have = r.parts.cover === 'have';
    if (onBook) onBook(b, r);
    if (total % 20000 === 0) log(`[book-completeness] ${total} books read`);
  }
  // Every single-gap book is collected (a few thousand at most), then the most-read SAMPLE_CAP kept: capping first
  // would keep whichever books the scan met first and call them the most-read.
  for (const o of Object.values(onlyMissing)) o.sample = o.sample.sort((a, b) => b.reads - a.reads).slice(0, SAMPLE_CAP);

  const probeOk = control.summary_have === true && control.cover_have === true && total > 0;
  return {
    _id: 'book-completeness:latest',
    type: 'book_completeness',
    generated_at: new Date(),
    generated_by: 'scripts/audit/book-completeness.mjs',
    duration_ms: Date.now() - started,
    status: probeOk ? 'ok' : 'probe_broken',
    controls: control,
    denominator: { rule: 'visible: true, pages_count > 0, not artwork', books: total, held },
    complete_core: complete,
    cover_external: coverExternal,
    parts: PARTS.map((p) => ({ part: p, label: PART_LABELS[p], filled_by: PART_FILLED_BY[p], core: p !== 'pictures', missing: missingBy[p] })),
    only_missing: CORE_PARTS.map((p) => ({ part: p, label: PART_LABELS[p], ...onlyMissing[p] })),
    gap_count: byGapCount,
    combos: [...combos.values()].sort((a, b) => b.books - a.books).slice(0, 40),
    hold_reasons: Object.entries(holdReasons).sort((a, b) => b[1] - a[1]).map(([reason, books]) => ({ reason, books })),
  };
}
