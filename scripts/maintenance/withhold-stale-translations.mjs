#!/usr/bin/env node
/**
 * PRIOR ART: `withdraw-fabricated-translation-4584.mjs` (hand-listed pages,
 * surgical `<lacuna>` replacement of invented SPANS) and
 * `quarantine-fabricated-ocr.mjs` (#4149, snapshot-then-`$unset` of a whole
 * field). Neither fits: the first is span-level on a translation that is mostly
 * right and needs a human-verified target list, the second removes text that
 * has no correct version. Here the whole page's English derives from a
 * transcription that was replaced, the set is 65k pages and GROWS with every
 * apply pass, so it has to be a re-derived predicate rather than a list. The
 * rule and the field move live in `scripts/lib/stale-translation.mjs`; read its
 * header first.
 *
 * Takes stale translations out of service (#4523).
 *
 * For each page where `staleTranslationReason()` holds:
 *   1. Snapshot `translation` to `page_revisions` under
 *      `withhold-stale-translation-4523`. Nothing is destroyed, and the
 *      withheld corpus stays countable — it is a labelled record of what the
 *      old model invented, which has research value of its own.
 *   2. Unset `translation`, leaving `translation_withheld` with the METADATA
 *      only — model, dates, length, hash, reason. The text is NOT kept on the
 *      page: the reader serialises the whole page document into its RSC flight
 *      payload, so a sibling field ships the withdrawn English inside the HTML
 *      of every affected page. `page_revisions` is never serialised.
 *   3. Withdraw featured quotes drawn from those pages, resync the book's page
 *      counters, and re-sync the Supabase `pages` mirror — each of those is a
 *      surface that does not read `pages.translation.data` and so is not
 *      covered by the removal.
 *
 * ACTUATION NOTE (CLAUDE.md: writing to a store an automated job reads).
 * Step 2 bumps `pages.updated_at`, and `embed-gemini.mjs --incremental` runs
 * every 4h on Hetzner selecting pages by that timestamp. It will therefore
 * re-embed these pages — correctly: `pageEmbeddingInput` falls back to OCR when
 * there is no translation and writes an EMPTY `translation` column, so the row
 * heals to the new Tibetan transcription and the English never comes back. That
 * work is paid, and it is bounded by the worker's own $5/day spend guard.
 *
 * Resumable: a page whose translation is already withheld no longer matches the
 * predicate, so re-running is a no-op over completed work. Progress is written
 * per book to the report file as it goes; interrupt and re-run freely.
 *
 * Default is DRY RUN. Run it on Hetzner (Atlas round-trips from a laptop make
 * this hours instead of minutes).
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/maintenance/withhold-stale-translations.mjs
 *   node --env-file=.env.production.local scripts/maintenance/withhold-stale-translations.mjs --apply
 *   … --book=<id>        one book only
 *   … --books-file=PATH   newline-separated book ids
 *   … --loop-arm          also withhold translations made from a LOOPING transcription
 *                         (#4765/#4850); needs --book/--books-file, see LOOP_ARM below
 *   … --unverified-script-arm  also withhold translations made from an unverified Gemini
 *                         read of Tibetan/Syriac script (#4523/#4883); needs
 *                         --book/--books-file, see UNVERIFIED_SCRIPT_ARM below
 *   … --cohort-script=tibetan  with the arm above: every listed book is in that script,
 *                         so any Gemini read of it is unverified (see COHORT_SCRIPT)
 *   … --illegible-arm     also withhold translations made from an ILLEGIBLE transcription
 *                         (#5305: no legible body, or the OCR says it could not read the
 *                         page); needs --book/--books-file, see ILLEGIBLE_ARM below
 *   … --blank-arm         also withhold English made before a re-read typed the page blank
 *                         (#5813: show-through translated as text); needs --book/--books-file
 *   … --by-eye-pages=100,101,102|all  withhold the named pages of ONE book because a person
 *                         opened the images and the English is not what is on the leaf (#6048);
 *                         needs --book, --evidence="…" and a pipeline hold on the book, see BY_EYE
 *   … --issue=N           with --by-eye-pages: the issue that carries the by-eye notes
 *   … --by-check=<method_id>:<run_id>  with --by-eye-pages: the pages were named by a lane's check against the image
 *                         (a recorded `wrong_page` finding, v3#627), not by a person. Reason `wrong_leaf_by_check`,
 *                         sweep `withhold-by-check`; human-edited English is never taken. Called by
 *                         scripts/lib/wrong-leaf-containment.mjs; see BY_CHECK
 *   … --limit=N           stop after N books (dry-run sizing)
 *   … --report=PATH
 *   … --skip-supabase-mirror   don't re-sync the Supabase `pages` mirror per book
 *   … --strip-only        only strip text left in `translation_withheld` (.data, .text) where a
 *                         snapshot backs it byte-for-byte; walks every book carrying a copy (v2#8518)
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { saveRevisionsBeforeOverwrite } from '../lib/page-revisions.mjs';
import { buildVisiblePageCountPipeline } from '../lib/page-counts.mjs';
import {
  STALE_CANDIDATE_FILTER, LOOP_CANDIDATE_FILTER, UNVERIFIED_SCRIPT_CANDIDATE_FILTER,
  WITHHOLD_REVISION_SOURCE, WITHHOLD_REASONS,
  staleTranslationReason, withholdUpdate, translationText, isPlaceholderTranslation,
} from '../lib/stale-translation.mjs';
import { isHeld } from '../lib/pipeline-hold.mjs';
import { splitAnnotations } from '../lib/annotation-layer.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { isHumanEditedField } from '../lib/page-text-writer.mjs';

const ARG = (n, d) => process.argv.find((a) => a.startsWith(`${n}=`))?.split('=').slice(1).join('=') ?? d;
const APPLY = process.argv.includes('--apply');
const ONLY_BOOK = ARG('--book', null);
const BOOKS_FILE = ARG('--books-file', null);
const LIMIT = Number(ARG('--limit', '0')) || 0;
const REPORT = ARG('--report', `scripts/output/withhold-stale-translations-${new Date().toISOString().slice(0, 10)}.jsonl`);
const SKIP_MIRROR = process.argv.includes('--skip-supabase-mirror');
const STRIP_ONLY = process.argv.includes('--strip-only');
/**
 * Arm 3 (#4765/#4850): also consider pages whose TRANSCRIPTION is a degeneration
 * loop. Opt-in and book-scoped, because unlike arms 1 and 2 the candidate set is
 * "every translated page" — see LOOP_CANDIDATE_FILTER. Drive the book list from
 * `scripts/audit/ocr-loop-corpus.mjs` output, e.g.
 *   jq -r 'select(.band=="loop" and .translated) | .book_id' loops.jsonl | sort -u > books.txt
 */
const LOOP_ARM = process.argv.includes('--loop-arm');
/**
 * Arm 4 (#4523/#4883, Derek 2026-09-25): also withhold English made from a Gemini
 * read of Tibetan or Syriac script that no specialist lane has checked. Opt-in and
 * book-scoped for the same reason as the loop arm — nothing indexed marks these
 * pages. Drive it from the cohort lists (Tibetan re-OCR cohort, Syriac Kraken books).
 */
const UNVERIFIED_SCRIPT_ARM = process.argv.includes('--unverified-script-arm');
/**
 * `--cohort-script=tibetan`: assert that EVERY book in --books-file is written in that
 * script, so a Gemini read of any page is unverified whatever script it came out in
 * (see `isUnverifiedScriptOcr`). For the Tibetan re-OCR cohort only; never for the
 * Syriac books, which carry real Latin, Greek and Arabic pages.
 */
const COHORT_SCRIPT = ARG('--cohort-script', null);
/**
 * Arm 5 (#5305): also withhold English made from a page whose OCR read nothing or says it could
 * not read the page (illegible-source-gate.mjs). Opt-in and book-scoped like the loop arm — the
 * predicate reads `ocr.data`, nothing indexed marks these pages. NOT approved for a bulk run:
 * the #5305 report carries the corpus fire rate and the hand read; the go is Derek's.
 */
const ILLEGIBLE_ARM = process.argv.includes('--illegible-arm');
/**
 * Arm 6 (#5813): also withhold English made BEFORE a re-read typed the page `blank` (show-through
 * only) — it translates bleed-through from the facing leaf. Book-scoped like arm 5.
 */
const BLANK_ARM = process.argv.includes('--blank-arm');
/**
 * BY EYE (#6048): withhold named pages of one book because a person read them against the image.
 * Unlike every arm above this is a verdict, not a predicate — a fluent English page built on a
 * recited or guessed transcription carries no marker — so it takes a page list (or `all`, when
 * the read is wrong throughout) and a sentence of evidence, which goes to `sweep_log` with the
 * page numbers. It refuses a book that is not held: the translate lanes read a withheld page as
 * an untranslated one, and without the hold they would pay to translate the same transcription
 * again (`pipeline-status-truth.md`). Undo with `restore-withheld-translation.mjs`.
 */
const BY_EYE_RAW = ARG('--by-eye-pages', null);
const BY_EYE_ALL = BY_EYE_RAW === 'all';
const BY_EYE = BY_EYE_RAW === null || BY_EYE_ALL ? null
  : new Set(BY_EYE_RAW.split(',').map((n) => n.trim()).filter(Boolean).map(Number));
const EVIDENCE = ARG('--evidence', null);
/**
 * BY CHECK (v3#627): the same page-list path, but the verdict is a lane's recorded check, not a person's eye. A
 * separate reason so a count of what PEOPLE contained stays one, and a restore can undo one cause alone
 * (`restore-withheld-translation.mjs --reason=wrong_leaf_by_check`). The hold is still required.
 */
const BY_CHECK = ARG('--by-check', null);
if (BY_CHECK !== null && (BY_EYE_RAW === null || BY_EYE_RAW === 'all' || !/^[a-z0-9-]+:\S+$/.test(BY_CHECK))) {
  console.error('--by-check=<method_id>:<run_id> needs --by-eye-pages with a list of page numbers (never `all`).');
  process.exit(2);
}
const NAMED_REASON = BY_CHECK ? WITHHOLD_REASONS.WRONG_LEAF_BY_CHECK : WITHHOLD_REASONS.INVENTED_BY_EYE;
const ISSUE = Number(ARG('--issue', '0')) || null;
if (BY_EYE_RAW !== null) {
  const bad = BY_EYE && (!BY_EYE.size || [...BY_EYE].some((n) => !Number.isInteger(n)));
  // Front matter is numbered below 1 (Curiositez p.-128, #7447), so any integer is a page number.
  if (!ONLY_BOOK || !EVIDENCE || bad) {
    console.error('--by-eye-pages needs --book=<id>, --evidence="what the image shows", and a list of page numbers or `all`.');
    process.exit(2);
  }
}
// A placeholder (`[Blank page]`) is not English anyone invented; `all` leaves it where it is.
const byEyeNamed = (p) => (BY_EYE_ALL || (BY_EYE !== null && BY_EYE.has(p.page_number))) && !isPlaceholderTranslation(p.translation)
  // A check's finding never takes English a person wrote or corrected (containment-on-finding.md).
  && !(BY_CHECK && isHumanEditedField(p.translation));
if (COHORT_SCRIPT && !UNVERIFIED_SCRIPT_ARM) {
  console.error('--cohort-script only means something with --unverified-script-arm.');
  process.exit(2);
}
const CANDIDATE_FILTER = {
  $or: [
    STALE_CANDIDATE_FILTER,
    ...(LOOP_ARM ? [LOOP_CANDIDATE_FILTER] : []),
    ...(UNVERIFIED_SCRIPT_ARM ? [UNVERIFIED_SCRIPT_CANDIDATE_FILTER] : []),
    ...(ILLEGIBLE_ARM ? [LOOP_CANDIDATE_FILTER] : []),  // same shape: every translated page with OCR
    ...(BLANK_ARM ? [LOOP_CANDIDATE_FILTER] : []),
    ...(BY_EYE_ALL ? [{ translation: { $exists: true } }] : []),
    ...(BY_EYE ? [{ page_number: { $in: [...BY_EYE] }, translation: { $exists: true } }] : []),
  ],
};
for (const [on, flag, filter] of [[LOOP_ARM, '--loop-arm', 'LOOP_CANDIDATE_FILTER'],
  [UNVERIFIED_SCRIPT_ARM, '--unverified-script-arm', 'UNVERIFIED_SCRIPT_CANDIDATE_FILTER'],
  [ILLEGIBLE_ARM, '--illegible-arm', 'LOOP_CANDIDATE_FILTER'], [BLANK_ARM, '--blank-arm', 'LOOP_CANDIDATE_FILTER']]) {
  if (on && !ONLY_BOOK && !BOOKS_FILE) {
    console.error(`${flag} needs --book or --books-file: nothing indexed narrows its candidate set (see ${filter}).`);
    process.exit(2);
  }
}
const BATCH = 250;

const mongo = new MongoClient(process.env.MONGODB_URI);
await mongo.connect();
const db = mongo.db('bookstore');
const pages = db.collection('pages');

if (BY_EYE_RAW !== null) {
  const held = await db.collection('books').findOne({ id: ONLY_BOOK }, { projection: { pipeline_auto: 1 } });
  if (!isHeld(held)) {
    console.error(`--by-eye-pages: ${ONLY_BOOK} is not held. Hold it first (scripts/maintenance/hold-pipeline-books.mjs --ids … --reason … --release …), or the translate lanes will re-translate the withheld pages.`);
    await mongo.close();
    process.exit(2);
  }
}

fs.mkdirSync(REPORT.replace(/\/[^/]+$/, ''), { recursive: true });
const report = fs.createWriteStream(REPORT, { flags: 'a' });
const rec = (r) => report.write(`${JSON.stringify({ ...r, at: new Date().toISOString() })}\n`);

/**
 * Which books to walk. Never a frozen id list committed to the repo — either
 * the caller names one book, or we ask the database which books currently hold
 * a candidate page. The set grows with every apply pass; asking is the only way
 * to keep up with it.
 */
let bookIds;
if (ONLY_BOOK) {
  bookIds = [ONLY_BOOK];
} else if (BOOKS_FILE) {
  bookIds = fs.readFileSync(BOOKS_FILE, 'utf8').trim().split('\n').map((s) => s.trim()).filter(Boolean);
} else if (STRIP_ONLY) {
  bookIds = []; // --strip-only finds its own books (those carrying a copy), below
} else {
  process.stdout.write('finding candidate books … ');
  bookIds = await pages.distinct('book_id', STALE_CANDIDATE_FILTER);
  console.log(`${bookIds.length}`);
}
if (LIMIT) bookIds = bookIds.slice(0, LIMIT);

/**
 * A featured quote is page text PROMOTED to the book page and displayed as the
 * book's own words. `books.reading_summary.quotes` does not read
 * `pages.translation.data`, so the field move leaves it serving — and on these
 * books it is serving English drawn from a transcription that is gone. Measured
 * mid-sweep: 618 quotes across 42 of the 196 books, and every one that could be
 * traced to a page already withheld matched the withheld text. Exactly the
 * #4584 shape (an invented funerary formula promoted to a featured quote), one
 * derivation further out.
 *
 * Moved, not deleted: `reading_summary.quotes_withheld` keeps them, so the
 * removal is as recoverable as the translation it came from.
 */
async function withdrawQuotesOnWithheldPages(bookId, withheldPageNumbers) {
  if (!withheldPageNumbers.size) return;
  const book = await db.collection('books').findOne({ id: bookId }, { projection: { reading_summary: 1 } });
  const quotes = book?.reading_summary?.quotes;
  if (!Array.isArray(quotes) || !quotes.length) return;
  const drop = quotes.filter((q) => q && withheldPageNumbers.has(q.page));
  if (!drop.length) return;
  const keep = quotes.filter((q) => !(q && withheldPageNumbers.has(q.page)));
  if (!APPLY) {
    T.quotesWithdrawn += drop.length;
    rec({ book: bookId, status: 'dry-run-quotes', would_drop: drop.length, kept: keep.length });
    return;
  }
  await db.collection('books').updateOne({ id: bookId }, {
    $set: { 'reading_summary.quotes': keep, updated_at: new Date() },
    $push: { 'reading_summary.quotes_withheld': { $each: drop } },
  });
  T.quotesWithdrawn += drop.length;
  rec({ book: bookId, status: 'quotes-withdrawn', dropped: drop.length, kept: keep.length });
}

/**
 * Strip text from any withheld object that still carries it — once, and only
 * once, its `page_revisions` snapshot is confirmed byte-for-byte.
 *
 * The first version of the withhold MOVED the text into
 * `pages.translation_withheld.data`. That is not out of service: the reader
 * serialises the whole page document into its RSC flight payload, so the
 * withdrawn English shipped inside the HTML of every affected reader page —
 * unrendered, fully scrapeable, and invisible to any probe that reads the
 * rendered pane. The text belongs in `page_revisions`, which is never
 * serialised to a client.
 *
 * Runs on every sweep, so a page written by an older copy of this script heals
 * on the next pass instead of waiting for someone to notice.
 */
async function stripTextFromWithheldObjects(bookId) {
  // Two copies to strip: `data` (the first version of the withhold moved it)
  // and `text`, the annotation-layer parser's copy of the same words (#5942),
  // which withholdUpdate kept until v2#8518 found it on 470 withheld pages.
  const carrying = await pages.find(
    { book_id: bookId, $or: [{ 'translation_withheld.data': { $type: 'string' } }, { 'translation_withheld.text': { $type: 'string' } }] },
    { projection: { id: 1, 'translation_withheld.data': 1, 'translation_withheld.text': 1 } },
  ).toArray();
  if (!carrying.length) return;
  const ids = carrying.map((p) => p.id);
  const revs = await db.collection('page_revisions')
    .find({ page_id: { $in: ids }, field: 'translation', reason: WITHHOLD_REVISION_SOURCE },
      { projection: { page_id: 1, data: 1 } })
    .toArray();
  const byPage = new Map();
  for (const r of revs) if (typeof r.data === 'string') (byPage.get(r.page_id) || byPage.set(r.page_id, []).get(r.page_id)).push(r.data);
  const ops = [];
  for (const p of carrying) {
    const snaps = byPage.get(p.id) || [];
    const w = p.translation_withheld;
    const $unset = {}; const $set = {};
    // Byte-for-byte. A snapshot that does not match is not a snapshot OF this
    // text, and dropping the field would then be the one destructive act this
    // whole mechanism exists to avoid.
    if (typeof w.data === 'string') {
      if (snaps.includes(w.data)) { $unset['translation_withheld.data'] = ''; $set['translation_withheld.chars'] = w.data.length; }
      else { T.stripSkipped++; rec({ book: bookId, page_id: p.id, status: 'strip-skipped-no-matching-snapshot', field: 'data' }); }
    }
    // `text` is derived from a `data`: it is backed when a snapshot parses to exactly it.
    if (typeof w.text === 'string') {
      if (snaps.some((s) => splitAnnotations(s).text === w.text)) $unset['translation_withheld.text'] = '';
      else { T.stripSkipped++; rec({ book: bookId, page_id: p.id, status: 'strip-skipped-no-matching-snapshot', field: 'text' }); }
    }
    if (!Object.keys($unset).length) continue;
    ops.push({ updateOne: { filter: { id: p.id }, update: { $unset, ...(Object.keys($set).length ? { $set } : {}) } } });
  }
  if (!ops.length) return;
  if (!APPLY) { T.stripped += ops.length; rec({ book: bookId, status: 'dry-run-strip', would_strip: ops.length }); return; }
  const res = await pages.bulkWrite(ops, { ordered: false });
  T.stripped += res.modifiedCount;
  rec({ book: bookId, status: 'stripped-withheld-text', stripped: res.modifiedCount, skipped: carrying.length - ops.length });
}

// Server-side twin of `translationText(p.translation) !== ''`: the legacy bare string, or the
// object's `data`. $cond guards each $strLenBytes, which throws on a non-string.
const nonEmptyString = (path) => ({ $cond: [{ $eq: [{ $type: path }, 'string'] }, { $gt: [{ $strLenBytes: path }, 0] }, false] });
const HAS_TRANSLATION_TEXT = { $or: [nonEmptyString('$translation'), nonEmptyString('$translation.data')] };

const T = {
  books: 0, booksChanged: 0, pendingBooks: 0, candidates: 0, stale: 0, withheld: 0,
  quotesWithdrawn: 0, stripped: 0, stripSkipped: 0, keptOtherScript: 0,
  revisions: 0, chars: 0, byReason: {}, countersResynced: 0, mirrorSynced: 0, aborted: 0,
};

// --strip-only: heal every withheld object that still carries text, and nothing
// else. The hourly run only strips inside the books it walks (stale candidates),
// so by-eye and loop withholds written by an older withholdUpdate never heal.
if (STRIP_ONLY) {
  // Every withheld object carries a reason; the hint keeps this off a collection scan of `pages`.
  const carryingBooks = ONLY_BOOK || BOOKS_FILE ? bookIds : (await pages.aggregate([
    { $match: { 'translation_withheld.reason': { $exists: true },
      $or: [{ 'translation_withheld.data': { $type: 'string' } }, { 'translation_withheld.text': { $type: 'string' } }] } },
    { $group: { _id: '$book_id' } },
  ], { hint: { 'translation_withheld.reason': 1, book_id: 1 } }).toArray()).map((r) => r._id);
  for (const bookId of carryingBooks) { T.books++; await stripTextFromWithheldObjects(bookId); }
  console.log(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', strip_only: true, books: T.books, stripped: T.stripped, stripSkipped: T.stripSkipped }, null, 2));
  rec({ status: 'run-summary', mode: APPLY ? 'apply' : 'dry-run', strip_only: true, ...T });
  await new Promise((r) => report.end(r)); // flush the report before exiting
  await mongo.close();
  process.exit(0);
}

for (const bookId of bookIds) {
  T.books++;
  const candidates = await pages.aggregate([
    { $match: { book_id: bookId, ...CANDIDATE_FILTER } },
    { $project: { id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, translation: 1, translation_withheld: 1 } },
    // A page with no translation text cannot be a target: staleTranslationReason() returns
    // before it reads the OCR, and nothing else here touches `ocr.data` for it. Most
    // candidates are already-withheld pages in exactly that state, and shipping their OCR
    // every hour was ~2.3 GB of a ~5.3 GB run (measured 2026-10-07, #5189). Pages that DO
    // carry English keep their full OCR: the loop arm reads it.
    { $set: { 'ocr.data': { $cond: [HAS_TRANSLATION_TEXT, '$ocr.data', '$$REMOVE'] } } },
  ]).toArray();
  T.candidates += candidates.length;

  const targets = [];
  // Pages already withheld count for the quote sweep below even when there is
  // nothing left to withhold — a re-run must still be able to clean up quotes
  // the first run missed, and on a re-run `targets` is empty by design.
  const withheldPageNumbers = new Set();
  const keptOther = [];
  for (const p of candidates) {
    if (p.translation_withheld?.reason) withheldPageNumbers.add(p.page_number);
    const reason = (byEyeNamed(p) && translationText(p.translation) ? NAMED_REASON : null)
      ?? staleTranslationReason(p, { unverifiedScriptArm: UNVERIFIED_SCRIPT_ARM, cohortScript: COHORT_SCRIPT, illegibleArm: ILLEGIBLE_ARM, blankArm: BLANK_ARM });
    if (!reason) {
      // Arm 4 keeps the English on other-script pages of the same books (Latin,
      // Hebrew, Arabic in a Syriac book). Count them, so the report shows what
      // the script rule spared as well as what it took.
      if (UNVERIFIED_SCRIPT_ARM && !p.ocr?.pipeline && String(p.ocr?.model || '').startsWith('gemini')
        && translationText(p.translation)) {
        T.keptOtherScript++;
        keptOther.push(p.page_number);
      }
      continue;
    }
    targets.push({ page: p, reason });
    withheldPageNumbers.add(p.page_number);
  }
  if (!targets.length && !withheldPageNumbers.size) continue;
  if (targets.length) T.pendingBooks++;

  T.stale += targets.length;
  for (const { reason } of targets) T.byReason[reason] = (T.byReason[reason] || 0) + 1;
  const chars = targets.reduce((n, t) => n + translationText(t.page.translation).length, 0);
  T.chars += chars;

  if (!APPLY) {
    // Page numbers by reason, and the kept other-script pages, so a by-eye check
    // can sample exactly what the dry run would take and what it would spare.
    const byReason = {};
    for (const t of targets) (byReason[t.reason] ||= []).push(t.page.page_number);
    rec({ book: bookId, status: 'dry-run', stale: targets.length, chars, pages_by_reason: byReason,
      ...(UNVERIFIED_SCRIPT_ARM ? { kept_other_script: keptOther } : {}) });
    await withdrawQuotesOnWithheldPages(bookId, withheldPageNumbers);
    await stripTextFromWithheldObjects(bookId);
    continue;
  }

  if (!targets.length) {
    await withdrawQuotesOnWithheldPages(bookId, withheldPageNumbers);
    await stripTextFromWithheldObjects(bookId);
    continue;
  }

  // Snapshot FIRST, in batches, and refuse the book if the snapshot is short.
  // A withhold that loses its revision row is the one thing here that is not
  // reversible, so a mismatch stops this book rather than trading text for
  // throughput. (Pages whose translation is a marker string are skipped by
  // saveRevisionsBeforeOverwrite by design — those are counted and excluded
  // from the expectation below.)
  const revisionable = targets.filter((t) => translationText(t.page.translation).length > 0);
  let saved = 0;
  for (let i = 0; i < revisionable.length; i += BATCH) {
    const slice = revisionable.slice(i, i + BATCH).map((t) => t.page.id);
    saved += await saveRevisionsBeforeOverwrite(db, slice, 'translation', { reason: WITHHOLD_REVISION_SOURCE });
  }
  if (saved !== revisionable.length) {
    T.aborted++;
    rec({ book: bookId, status: 'ABORT-revision-mismatch', want: revisionable.length, got: saved });
    console.error(`ABORT ${bookId}: revisions ${saved} != ${revisionable.length} — nothing withheld for this book`);
    continue;
  }
  T.revisions += saved;

  const now = new Date();
  for (let i = 0; i < targets.length; i += BATCH) {
    const ops = [];
    for (const { page, reason } of targets.slice(i, i + BATCH)) {
      const update = withholdUpdate(page, reason, now);
      if (!update) continue;
      // Pin the write to the state we judged: if another writer retranslated
      // this page since we read it, the filter misses and we leave it alone
      // rather than withhold a translation that is now fresh.
      // Two shapes: the object and the legacy bare string. Pin on whichever
      // this page actually has — `'translation.data': undefined` on a
      // string-shaped page matches nothing, and the write would silently skip.
      const pin = typeof page.translation === 'string'
        ? { translation: page.translation }
        : { 'translation.data': page.translation.data };
      ops.push({ updateOne: { filter: { id: page.id, ...pin }, update } });
    }
    if (!ops.length) continue;
    const res = await pages.bulkWrite(ops, { ordered: false });
    T.withheld += res.modifiedCount;
    if (res.modifiedCount !== ops.length) {
      rec({ book: bookId, status: 'partial-batch', wanted: ops.length, modified: res.modifiedCount });
    }
  }

  // pages_translated feeds the card count and the readable bar, so it is a
  // surface. Same pipeline `recount-page-stats.mjs` uses — one definition of
  // the counters, not a second one that can disagree with it.
  try {
    const [counts] = await db.collection('pages').aggregate(buildVisiblePageCountPipeline(bookId)).toArray();
    if (counts) {
      await db.collection('books').updateOne({ id: bookId }, {
        $set: {
          pages_count: counts.total,
          pages_ocr: counts.with_ocr,
          pages_translated: counts.with_translation,
          pages_translatable: counts.translatable,
          updated_at: new Date(),
        },
      });
      T.countersResynced++;
    }
  } catch (e) {
    rec({ book: bookId, status: 'counter-resync-failed', error: e.message?.slice(0, 120) });
  }

  await withdrawQuotesOnWithheldPages(bookId, withheldPageNumbers);
  await stripTextFromWithheldObjects(bookId);

  // The Supabase `pages` mirror holds its own copy of the text in
  // `translation_data`, and its 5-minute sync worker selects by
  // `translation.updated_at` — a field this write REMOVES. So the mirror would
  // keep the withheld English indefinitely, and nothing would report it. Re-sync
  // the book explicitly, through the worker that owns the row shape rather than
  // a second flattener that can drift from it.
  if (!SKIP_MIRROR) {
    try {
      execFileSync(process.execPath, ['scripts/workers/sync-pages-content.mjs', `--book=${bookId}`], {
        stdio: 'pipe', timeout: 300000, env: process.env,
      });
      T.mirrorSynced++;
    } catch (e) {
      rec({ book: bookId, status: 'supabase-pages-mirror-sync-failed', error: String(e.message).slice(0, 160) });
    }
  }

  if (BY_EYE_RAW !== null) {
    const byEyePages = targets.filter((t) => t.reason === NAMED_REASON).map((t) => t.page.page_number).sort((a, b) => a - b);
    if (byEyePages.length) {
      await recordSweepAction(db, {
        sweep: BY_CHECK ? 'withhold-by-check' : 'withhold-by-eye', book_id: bookId, action: BY_CHECK ? 'translation-withheld-by-check' : 'translation-withheld-by-eye',
        detail: { pages: byEyePages, requested: BY_EYE_RAW, evidence: EVIDENCE, issue: ISSUE, revision_source: WITHHOLD_REVISION_SOURCE, ...(BY_CHECK ? { check: BY_CHECK } : {}) },
      });
    }
  }

  T.booksChanged++;
  rec({ book: bookId, status: 'applied', stale: targets.length, chars });
  if (T.booksChanged % 10 === 0) console.log(`  ${T.booksChanged} books, ${T.withheld} pages withheld`);
}

console.log(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', ...T }, null, 2));
rec({ status: 'run-summary', mode: APPLY ? 'apply' : 'dry-run', ...T });
report.end();
await mongo.close();
