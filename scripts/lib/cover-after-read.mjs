// PRIOR ART: pipeline-orchestrator.mjs Phase 8.9 (selectBestCoverPage) — the same scorer, but it selects books at
// `pipeline_auto.status: images_complete`, a state no subscription lane sets, so a book read by those lanes never
// reaches it (v3#466). scripts/maintenance/backfill-cover-selection.mjs — the same pick for `status: complete` books,
// a one-off with no step behind it. src/app/api/books/[id]/ensure-cover — the same scorer on first view, for books
// someone opens. scripts/lib/scanner-notice.mjs runScannerNoticeStep — the read-time walk this step copies.
/**
 * Cover after first read (v3#601, option B of v3#466): pick a book's cover from its first pages as soon as they have
 * been read, whichever lane read them, with the OCR-content scorer Phase 8.9 uses (scripts/lib/cover-scoring.mjs). No
 * model call.
 *
 * WHICH BOOKS. Books whose pages were read since the step's last run (the `ocr.updated_at` index, oldest first, place
 * kept in system_config `cover_after_read_step`), that have no cover stamp yet (`cover_page`, `cover_selected_at`, Phase 8.9's
 * `pipeline_auto.cover_selected_at` or `pipeline_auto.cover_skipped_reason`) and no hand-picked cover. Left out, and left unstamped so a later run can take
 * them:
 *  - a hold other than "published as scans" (the stored text may not belong to the leaf it sits on, so a title page
 *    found in the text proves nothing about the image beside it; same rule as the scanner-notice step);
 *  - e-rara books: most of their image sets were cut from e-rara's PDF one leaf behind the rows (v3#466), so the row
 *    whose text is the title page shows the leaf before it. The #466 re-cut moves their covers.
 *
 * WHAT IT WRITES. The best of the first 20 visible pages scoring at least 30 (Phase 8.9's bar), via buildCoverUpdate
 * (cover-write.mjs): cover_page, cover_selected_at, thumbnail fields and field_provenance.thumbnail, once the first
 * five shown leaves are read. Never a URL on a host the site cannot render: then nothing is written. Only a cover an
 * automatic writer set is replaced (AUTO_COVER_SOURCES). No page scoring 30: `pipeline_auto.cover_skipped_reason: 'no_page_scored'`, the skip
 * Phase 8.9's status check reads. One sweep_log row per book (sweep `cover-after-read-601`). The small grid cover is
 * then made by the nightly backfill-cover-cards.mjs, which reads image_card: null.
 *
 * A COVER ON A SCANNER PAGE (v3#1203). A cover that sits on one of the book's pages typed `digitizer-insert` (a Google
 * or Archive notice sheet, hidden or not) is no cover decision, whatever wrote it: such books are taken too, past the
 * stamp and cover-source rules (findScannerCovers, scanner-covers.mjs). Only a real pick replaces it, and only while the
 * cover is still that notice (the write is conditional on the current thumbnail); no skip stamp is written for them, so
 * the standing audit keeps showing a book the step could not fix. A scanner page is never picked, hidden or not.
 */
import { scorePageForCover } from './cover-scoring.mjs';
import { buildCoverUpdate, isRenderableCoverUrl } from './cover-write.mjs';
import { holdBlocksMark } from './scanner-notice.mjs';
import { findScannerCovers } from './scanner-covers.mjs';
import { recordSweepAction } from './sweep-log.mjs';

export const COVER_SWEEP = 'cover-after-read-601';
export const COVER_METHOD = 'cover-after-read';
export const COVER_MIN_SCORE = 30;
export const COVER_FRONT_PAGES = 20;
/** The first shown leaves that must be read before the step decides. */
export const COVER_FRONT_READ = 5;
/** Covers set by an automatic writer, which this step may replace (as Phase 8.9 does); any other source is left alone. */
export const AUTO_COVER_SOURCES = Object.freeze([null, 'auto', 'auto_upgrade', 'smart_ocr', 'pipeline-auto']);
export const ERARA_PROVIDERS = Object.freeze(['e-rara', 'erara']);
/** Pages a scanner added (notice sheets, colour cards): never a cover. */
export const SCANNER_PAGE_TYPE = 'digitizer-insert';
const STEP_CONFIG_ID = 'cover_after_read_step';
const STEP_MAX_BOOKS = 3000;
const STEP_MAX_LOOKBACK_MS = 72 * 3600_000;

/** Books with any of these have a cover decision already. */
export const NO_COVER_STAMP = Object.freeze({
  cover_page: { $exists: false },
  cover_selected_at: { $exists: false },
  'pipeline_auto.cover_selected_at': { $exists: false },
  'pipeline_auto.cover_skipped_reason': { $exists: false },
  thumbnail_source: { $in: AUTO_COVER_SOURCES },
});

const BOOK_PROJECTION = { _id: 0, id: 1, title: 1, author: 1, thumbnail: 1, thumbnail_source: 1, cover_page: 1, pipeline_auto: 1, 'image_source.provider': 1 };
const PAGE_PROJECTION = {
  _id: 0, id: 1, page_number: 1, page_type: 1, hidden: 1,
  cropped_photo: 1, archived_photo: 1, photo: 1, enhanced_photo: 1, photo_original: 1, split_from_spread: 1, crop: 1,
  image_thumb: 1, thumbnail_blob: 1, 'ocr.data': 1, detected_images: 1,
};

/**
 * Pure: why this book is left for later, or null when the step may pick its cover. A cover on a scanner page
 * (`onScannerPage`) is no decision, so its source does not protect it; e-rara and holds still apply.
 */
export function coverStepExclusion(book, { onScannerPage = false } = {}) {
  if (!onScannerPage && !AUTO_COVER_SOURCES.includes(book?.thumbnail_source ?? null)) return `cover-source-${book.thumbnail_source}`;
  if (ERARA_PROVIDERS.includes(book?.image_source?.provider)) return 'erara-leaf-offset-466';
  if (holdBlocksMark(book)) return 'held';
  return null;
}

/** Pure: the cover write for a book, from its first pages. */
export function planCover(book, pages) {
  const hasText = (p) => typeof p.ocr?.data === 'string' && p.ocr.data.trim() !== '';
  const shown = pages.filter((p) => p.hidden !== true && p.page_type !== SCANNER_PAGE_TYPE);
  // The decision is final (the book leaves the selection), so it waits until the front leaves are read: a title
  // page read after page 12 would otherwise never be considered.
  if (!shown.length || shown.slice(0, COVER_FRONT_READ).some((p) => !hasText(p))) return { action: 'unread' };
  const usable = shown.filter(hasText);
  const scored = usable.map((p) => ({ page: p, ...scorePageForCover(p, { bookTitle: book.title, bookAuthor: book.author }) }))
    .sort((a, b) => b.score - a.score || a.page.page_number - b.page.page_number);
  const best = scored[0];
  if (best.score < COVER_MIN_SCORE) return { action: 'skip', reason: 'no_page_scored', best_score: best.score };
  const update = buildCoverUpdate(best.page, {
    source: 'smart_ocr', actor: 'pipeline', method: COVER_METHOD,
    confidence: Math.min(best.score / 100, 1), detail: `${best.reason} (score: ${best.score})`,
  });
  if (!update) return { action: 'skip', reason: 'no_page_image', best_score: best.score };
  // The page's scan is not on R2: a cover the site cannot render is never written, and a cover_page naming a page
  // the stored image is not would say the book has a cover it does not show. Nothing is written; once the scans
  // are archived, ensure-cover (on open) or the backlog pass takes the book.
  if (!isRenderableCoverUrl(update.image_display)) return { action: 'not_archived', page: best.page.page_number, score: best.score };
  return { action: 'cover', page: best.page.page_number, score: best.score, reason: best.reason, set: update };
}

/** Pick (or record no pick for) one book's cover. */
export async function coverAfterRead(db, book, { apply = false, now = new Date(), onScannerPage = false } = {}) {
  const excluded = coverStepExclusion(book, { onScannerPage });
  if (excluded) return { action: 'excluded', reason: excluded };
  const pages = await db.collection('pages')
    .find({ book_id: book.id, page_number: { $gte: 1, $lte: COVER_FRONT_PAGES } }, { projection: PAGE_PROJECTION })
    .sort({ page_number: 1 }).toArray();
  const plan = planCover(book, pages);
  if (!apply || plan.action === 'unread' || plan.action === 'not_archived') return plan;
  // A scanner-page cover is replaced only by a real pick; a skip stamp would hide the book from a later run.
  if (onScannerPage && plan.action === 'skip') return plan;
  // The filter repeats the no-stamp rule, so a cover written meanwhile (a hand pick, ensure-cover) is never replaced;
  // for a scanner-page cover it is the notice itself that must still be there.
  const filter = onScannerPage ? { id: book.id, thumbnail: book.thumbnail } : { id: book.id, ...NO_COVER_STAMP };
  const set = plan.action === 'skip'
    ? { 'pipeline_auto.cover_skipped_reason': plan.reason, updated_at: now }
    : { ...plan.set, updated_at: now };
  const res = await db.collection('books').updateOne(filter, { $set: set });
  if (res.modifiedCount) {
    await recordSweepAction(db, {
      sweep: COVER_SWEEP, book_id: book.id, action: plan.action === 'skip' ? 'cover-skipped' : 'cover-selected',
      detail: { ...(onScannerPage ? { prior_cover_on_scanner_page: true, prior_cover_page: book.cover_page ?? null } : {}), page: plan.page ?? null, score: plan.score ?? plan.best_score ?? null, reason: plan.reason ?? null, prior_thumbnail: book.thumbnail ?? null, prior_source: book.thumbnail_source ?? null },
    }).catch(() => {});
  }
  return { ...plan, written: res.modifiedCount === 1 };
}

/** Run over a list of books; returns a tally by action. */
export async function coverBooks(db, books, { apply = false, now = new Date(), onScannerPage = false } = {}) {
  const tally = { books: books.length, cover: 0, skip: 0, not_archived: 0, unread: 0, excluded: 0, written: 0, by_exclusion: {} };
  for (const book of books) {
    const r = await coverAfterRead(db, book, { apply, now, onScannerPage });
    tally[r.action] = (tally[r.action] || 0) + 1;
    if (r.action === 'excluded') tally.by_exclusion[r.reason] = (tally.by_exclusion[r.reason] || 0) + 1;
    if (r.written) tally.written++;
  }
  return tally;
}

/**
 * The pipeline step (sync-worker, every two hours): every book whose pages were read since the last run and that has
 * no cover stamp. Walks the read-time index oldest first and keeps its place, so a long backlog takes several runs.
 */
export async function runCoverAfterReadStep(db, { dryRun = false, now = new Date(), maxBooks = STEP_MAX_BOOKS } = {}) {
  const config = db.collection('system_config');
  const stored = await config.findOne({ _id: STEP_CONFIG_ID });
  const floor = new Date(now.getTime() - STEP_MAX_LOOKBACK_MS);
  const since = stored?.since instanceof Date && stored.since > floor ? stored.since : floor;

  const ids = new Set();
  let reached = now;
  const cursor = db.collection('pages')
    .find({ 'ocr.updated_at': { $gte: since, $lte: now } }, { projection: { _id: 0, book_id: 1, 'ocr.updated_at': 1 } })
    .sort({ 'ocr.updated_at': 1 }).batchSize(2000).maxTimeMS(300000);
  for await (const page of cursor) {
    if (!ids.has(page.book_id) && ids.size >= maxBooks) { reached = page.ocr.updated_at; break; }
    ids.add(page.book_id);
  }
  const books = await db.collection('books')
    .find({ id: { $in: [...ids] }, visible: true, pages_count: { $gt: 0 }, ...NO_COVER_STAMP }, { projection: BOOK_PROJECTION }).toArray();
  const tally = await coverBooks(db, books, { apply: !dryRun, now });
  const scanner = await coverBooks(db, await scannerCoverBooks(db), { apply: !dryRun, now, onScannerPage: true });
  if (!dryRun) await config.updateOne({ _id: STEP_CONFIG_ID }, { $set: { since: reached, updated_at: now, last: { ...tally, scanner_covers: scanner } } }, { upsert: true });
  return { ...tally, read: ids.size, since, reached, scanner_covers: scanner };
}

/** The books a backlog pass takes: live, with text, no cover stamp. */
export async function coverBacklogBooks(db, { limit = 0 } = {}) {
  return db.collection('books')
    .find({ visible: true, pages_count: { $gt: 0 }, 'translation_state.ocr': { $gt: 0 }, ...NO_COVER_STAMP }, { projection: BOOK_PROJECTION })
    .limit(limit).toArray();
}

/** Live books whose cover is one of their scanner pages (v3#1203): the step re-picks these whatever wrote the cover. */
export async function scannerCoverBooks(db) {
  const { findings } = await findScannerCovers(db);
  const ids = findings.filter((f) => f.why === 'scanner-page').map((f) => f.book_id);
  if (!ids.length) return [];
  return db.collection('books').find({ id: { $in: ids }, visible: true, pages_count: { $gt: 0 } }, { projection: BOOK_PROJECTION }).toArray();
}
