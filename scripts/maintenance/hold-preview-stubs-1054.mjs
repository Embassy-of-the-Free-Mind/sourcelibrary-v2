#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/hold-pipeline-books.mjs — the generic hold CLI (`--ids FILE --reason …`); it holds a
 * list it is given and does not choose one. This script is the CHOOSER for #1054 and calls the same `holdBook()`
 * (scripts/lib/pipeline-hold.mjs), the only sanctioned writer of `held`. The v2#8181 / v2#8529 waves chose their sets
 * by hand in job scratch, so nothing re-runnable existed. scripts/maintenance/requeue-untranslated-complete.mjs and
 * reocr-launch-books.mjs move books back to a PAID pipeline status (archive_complete → Phase 2, dial $0, so nothing
 * would read them); scripts/audit/preview-stub-terminal.mjs counts, never writes.
 *
 * hold-preview-stubs-1054 — put the live books the pipeline finished on their 25-page preview back in the reading
 * queue (#1054, approved by Derek 2026-11-26), behind the existing hold `preview-stub-first-read-8181`.
 *
 * WHY A HOLD, NOT setPipelineStatus. A preview stub sits at `complete` (no lane reads it) or `archive_complete`
 * (only the orchestrator's paid Phase 2 reads it, and the dial is $0). The subscription lane that reads unread pages
 * is `cli-ocr-lane.mjs run --cohort=visible-unread`, and it reads a book only while it is held under one of
 * FIRST_READ_HOLDS (firstReadSkip: "not held: the pipeline owns it"). `preview-stub-first-read-8181` is that hold's
 * stub reason (scripts/lib/hold-reasons.mjs). `held` is written only by holdBook(), never by setPipelineStatus
 * (pipeline-status-truth.md § held), and the hold remembers the prior status so a release restores it.
 *
 * WHICH BOOKS (the #1054 shape, re-measured on the live rows):
 *   visible, pages_count > 25, stored pages_ocr = 25, pipeline_auto.status complete | archive_complete,
 *   no hold marker, not pipeline_auto.held, not an artwork record (resource_type);
 *   and on the pages themselves (buildVisiblePageCountPipeline, the recount's own predicate): still unread pages,
 *   i.e. real OCR'd pages < pages_count − pages_blank. A stored 25 whose real count has moved on is reported and left.
 * Then the first-read lane's own book rules, applied to the book as if held (firstReadSkip): a book the lane would
 * refuse (manuscript, unsplit spread, a non-print route) is LEFT where it is and counted by reason, because a held
 * book nobody reads is worse than a `complete` one: it also leaves every other lane. Likewise a book whose language
 * no scheduled first-read cron reads (SCHEDULED_LANGUAGES), and one the lane's page-level spread check
 * (spreadReason: not split_checked and no page with crop data) would skip.
 *
 * ORDER: most-read first (human_read_count), then processing_priority, then id. The order is the order of the waves
 * (--max), not of the lane, which keeps its own (byFirstReadOrder).
 *
 * THE SPREAD SCREEN (--screen). Most stubs were never split-checked and their pages carry no crop data, so the lane
 * would skip them page by page (spreadReason, #523). Phase 1.25 never revisits a `complete` book. --screen runs the
 * free aspect-ratio check the v2#8181 wave 2 used (backfill-split-check.mjs --campaign's: the MEDIAN width/height of
 * three interior pages at 25/50/75%, Phase 1.25's 1.2 threshold) on exactly those books. Median ≤ 1.2 sets
 * `pipeline_auto.split_checked: true` (an existing field; one sweep_log row each, action 'split-checked-by-ratio').
 * A wider median, or no image fetched, is left unchecked and reported: it needs a proper spread check, not this lane.
 * needs_splitting is NOT set here: these books already carry OCR (split-check-unread-7605.mjs sets it only on books
 * with none).
 *
 * Usage (dry run unless --apply):
 *   node --env-file=.env.production.local scripts/maintenance/hold-preview-stubs-1054.mjs [--out FILE.jsonl]
 *   ... --screen [--apply]          aspect-ratio screen of the unchecked stubs (run before the hold)
 *   ... --apply [--batch 500] [--max N]
 *     Holds in batches; after each batch re-reads the books and stops if the number now held under the reason is
 *     not the number holdBook reported. One sweep_log row per held book (sweep 'hold-preview-stubs-1054').
 *
 * ACTUATION: a held book is read by the hourly first-read crons (gex45 Latin; gex45/l7a/main German and French;
 * l7a English/Spanish/Italian/Russian) at their next run, on the agy subscription (no paid API). Release (to
 * `complete`, then translate) is by hand once read: hold-pipeline-books.mjs --release-held --reason
 * preview-stub-first-read-8181 --ids FILE --apply.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';
import { holdBook, HOLD_STATUS } from '../lib/pipeline-hold.mjs';
import { PREVIEW_STUB_FIRST_READ_HOLD } from '../lib/hold-reasons.mjs';
import { buildVisiblePageCountPipeline } from '../lib/page-counts.mjs';
import { firstReadSkip, firstReadLanguage, spreadReason } from '../batch/cli-ocr-lane.mjs';

export const SWEEP = 'hold-preview-stubs-1054';
export const ISSUE = 1054;
/** Languages a scheduled first-read cron reads (infrastructure/gex45-crontab, infrastructure/lanes.tsv, 2026-11-25). */
export const SCHEDULED_LANGUAGES = Object.freeze(['lat', 'deu', 'fra', 'eng', 'spa', 'ita', 'rus']);
export const PREVIEW_PAGES = 25;

export const HOLD = Object.freeze({
  reason: PREVIEW_STUB_FIRST_READ_HOLD,
  issue: ISSUE,
  release: 'first-read lane has read the unread pages; release to complete, then translate',
  release_when: { kind: 'issue', ref: ISSUE, note: 'release each book to its prior status once its unread pages are read (#1054)' },
  source: SWEEP,
});

/** The stored-counter shape of #1054. */
export const STUB_SELECTOR = Object.freeze({
  visible: true,
  pages_count: { $gt: PREVIEW_PAGES },
  pages_ocr: PREVIEW_PAGES,
  'pipeline_auto.status': { $in: ['complete', 'archive_complete'] },
  'pipeline_auto.hold': { $exists: false },
  'pipeline_auto.held': { $ne: true },
  resource_type: { $exists: false },
});

const PROJECTION = {
  id: 1, title: 1, language: 1, published: 1, visible: 1, pages_count: 1, pages_ocr: 1, pages_blank: 1,
  human_read_count: 1, processing_priority: 1, image_source: 1, needs_splitting: 1, split_completed: 1,
  content_type: 1, pipeline_auto: 1,
};

export const byReadersFirst = (a, b) => (b.human_read_count ?? 0) - (a.human_read_count ?? 0)
  || (b.processing_priority ?? 0) - (a.processing_priority ?? 0) || String(a.id).localeCompare(String(b.id));

/**
 * Why this stub is not held (a short key), or null to hold it. `real` = the live page counts
 * ({ total, with_ocr, blank, cropped }); `book` as projected.
 */
export function stubSkip(book, real) {
  const whole = Math.max(0, (real.total ?? 0) - (real.blank ?? 0));
  if (!(real.with_ocr < whole)) return 'no unread page (stored counter stale)';
  const asHeld = { ...book, pipeline_auto: { ...(book.pipeline_auto || {}), status: HOLD_STATUS, hold: { reason: HOLD.reason } } };
  const lane = firstReadSkip(asHeld);
  if (lane) return `first-read lane refuses: ${lane}`;
  const lang = firstReadLanguage(book);
  if (!SCHEDULED_LANGUAGES.includes(lang)) return `no scheduled first-read lane for ${lang ?? book.language ?? '?'}`;
  if (spreadReason(book, real.cropped ? [{ crop: true }] : [{}])) return SPREAD_SKIP;
  return null;
}
export const SPREAD_SKIP = 'possible unsplit spreads: not split_checked, no crop data';

async function liveCounts(db, id) {
  const [row] = await db.collection('pages').aggregate(buildVisiblePageCountPipeline(id)).toArray();
  const cropped = await db.collection('pages').findOne(
    { book_id: id, $or: [{ crop: { $exists: true, $ne: null } }, { cropped_photo: { $exists: true, $nin: [null, ''] } }, { split_from_spread: { $exists: true } }] },
    { projection: { _id: 1 } });
  return { total: row?.total ?? 0, with_ocr: row?.with_ocr ?? 0, blank: row?.blank ?? 0, cropped: !!cropped };
}

/** Phase 1.25's spread threshold (width / height), as backfill-split-check.mjs uses it. */
export const SPREAD_RATIO = 1.2;

/** The median width/height of the pages at 25/50/75% of the book, or null when no image could be read. */
async function medianInteriorRatio(db, bookId) {
  const [{ default: sharp }, { getPageSource }] = await Promise.all([import('sharp'), import('../lib/page-image-url.mjs')]);
  const pages = await db.collection('pages').find({ book_id: bookId, page_number: { $gt: 0 } }, { projection: { _id: 0, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).sort({ page_number: 1 }).toArray();
  const ratios = [];
  for (const f of [0.25, 0.5, 0.75]) {
    const p = pages[Math.floor(f * (pages.length - 1))], url = p && getPageSource(p);
    if (!url) continue;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) continue;
      const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
      if (meta.width && meta.height) ratios.push(meta.width / meta.height);
    } catch { /* one page missing is not a verdict */ }
  }
  if (!ratios.length) return null;
  ratios.sort((a, b) => a - b);
  return ratios[Math.floor(ratios.length / 2)];
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const APPLY = argv.includes('--apply');
  const BATCH = Number(arg('--batch', 500));
  const MAX = Number(arg('--max', Infinity));
  const OUT = arg('--out', null);
  const SCREEN = argv.includes('--screen');

  await withMongo(async (db) => {
    const B = db.collection('books');
    const books = (await B.find(STUB_SELECTOR, { projection: PROJECTION }).toArray()).sort(byReadersFirst);
    console.log(`#1054 stub shape (stored counters): ${books.length} books`);
    let done = 0;
    const rows = await pool(books, 8, async (b) => {
      const real = await liveCounts(db, b.id);
      if (++done % 1000 === 0) console.log(`  recounted ${done}/${books.length}`);
      return { b, real, skip: stubSkip(b, real) };
    });

    const tally = new Map();
    const lang = new Map();
    for (const r of rows) {
      const k = r.skip ?? 'HOLD';
      const t = tally.get(k) ?? { books: 0, unread: 0 };
      t.books++; t.unread += Math.max(0, r.real.total - r.real.blank - r.real.with_ocr);
      tally.set(k, t);
      if (!r.skip) { const l = firstReadLanguage(r.b) ?? '?'; const x = lang.get(l) ?? { books: 0, unread: 0, readers: 0 }; x.books++; x.unread += r.real.total - r.real.blank - r.real.with_ocr; x.readers += (r.b.human_read_count ?? 0) > 0 ? 1 : 0; lang.set(l, x); }
    }
    console.log('\nverdict                                                           books   unread pp');
    for (const [k, t] of [...tally].sort((a, b) => b[1].books - a[1].books)) console.log(`  ${k.padEnd(62)} ${String(t.books).padStart(6)} ${String(t.unread).padStart(10)}`);
    console.log('\nto hold, by language (books / unread pages / books with readers)');
    for (const [l, x] of [...lang].sort((a, b) => b[1].books - a[1].books)) console.log(`  ${l.padEnd(6)} ${String(x.books).padStart(6)} ${String(x.unread).padStart(9)} ${String(x.readers).padStart(6)}`);
    const byStatus = {};
    for (const r of rows.filter((x) => !x.skip)) byStatus[r.b.pipeline_auto?.status] = (byStatus[r.b.pipeline_auto?.status] ?? 0) + 1;
    console.log(`\nto hold, by prior status: ${JSON.stringify(byStatus)}`);

    if (OUT) {
      fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
      fs.writeFileSync(OUT, rows.map((r) => JSON.stringify({ book_id: r.b.id, status: r.b.pipeline_auto?.status, language: r.b.language, readers: r.b.human_read_count ?? 0, pages_count: r.b.pages_count, real_ocr: r.real.with_ocr, real_total: r.real.total, blank: r.real.blank, skip: r.skip })).join('\n') + '\n');
      console.log(`wrote ${OUT}`);
    }

    if (SCREEN) {
      const todo = rows.filter((r) => r.skip === SPREAD_SKIP);
      console.log(`\nSPREAD SCREEN: ${todo.length} unchecked stubs, median of 3 interior pages, ≤ ${SPREAD_RATIO} passes`);
      let n = 0;
      const res = await pool(todo, 6, async (r) => {
        const ratio = await medianInteriorRatio(db, r.b.id);
        if (++n % 250 === 0) console.log(`  screened ${n}/${todo.length}`);
        return { r, ratio, verdict: ratio == null ? 'no-image' : ratio <= SPREAD_RATIO ? 'single' : 'wide' };
      });
      const v = {};
      for (const x of res) v[x.verdict] = (v[x.verdict] ?? 0) + 1;
      console.log(`  verdicts: ${JSON.stringify(v)}`);
      for (const x of res.filter((y) => y.verdict === 'wide').slice(0, 30)) console.log(`  wide ${x.ratio.toFixed(2)} ${x.r.b.id} ${String(x.r.b.title).slice(0, 50)}`);
      if (OUT) fs.writeFileSync(OUT.replace(/\.jsonl$/, '') + '.screen.jsonl', res.map((x) => JSON.stringify({ book_id: x.r.b.id, ratio: x.ratio, verdict: x.verdict })).join('\n') + '\n');
      const pass = res.filter((x) => x.verdict === 'single');
      if (!APPLY) { console.log(`DRY RUN: would set split_checked on ${pass.length} books. --screen --apply to write.`); return; }
      const now = new Date();
      let modified = 0;
      for (let i = 0; i < pass.length; i += BATCH) {
        const ids = pass.slice(i, i + BATCH).map((x) => x.r.b.id);
        const u = await B.updateMany({ id: { $in: ids }, 'pipeline_auto.split_checked': { $ne: true }, needs_splitting: { $ne: true } }, { $set: { 'pipeline_auto.split_checked': true } });
        modified += u.modifiedCount;
        console.log(`  batch ${i / BATCH + 1}: split_checked set on ${u.modifiedCount}/${ids.length}`);
      }
      await recordSweepActions(db, pass.map((x) => ({ sweep: SWEEP, book_id: x.r.b.id, action: 'split-checked-by-ratio', detail: { median_ratio: Number(x.ratio.toFixed(3)), threshold: SPREAD_RATIO, at: now.toISOString() } })));
      console.log(`split_checked set on ${modified} books; ${pass.length} sweep rows. Re-run without --screen to hold.`);
      return;
    }

    const targets = rows.filter((r) => !r.skip).slice(0, MAX);
    if (!APPLY) { console.log(`\nDRY RUN: would hold ${targets.length} books under ${HOLD.reason} in batches of ${BATCH}. --apply to write.`); return; }

    let heldTotal = 0;
    for (let i = 0; i < targets.length; i += BATCH) {
      const batch = targets.slice(i, i + BATCH);
      const outcomes = {};
      const sweep = [];
      for (const r of batch) {
        const o = await holdBook(db, r.b.id, { ...HOLD, detail: { sweep: SWEEP, real_ocr: r.real.with_ocr, pages_count: r.real.total } });
        outcomes[o.outcome] = (outcomes[o.outcome] ?? 0) + 1;
        if (o.outcome === 'held') sweep.push({ sweep: SWEEP, book_id: r.b.id, action: 'held-for-first-read', detail: { from: o.from, reason: HOLD.reason, issue: ISSUE, real_ocr: r.real.with_ocr, pages_count: r.real.total, readers: r.b.human_read_count ?? 0 } });
      }
      if (sweep.length) await recordSweepActions(db, sweep);
      const verified = await B.countDocuments({ id: { $in: batch.map((r) => r.b.id) }, 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': HOLD.reason, 'pipeline_auto.hold.issue': ISSUE });
      heldTotal += outcomes.held ?? 0;
      console.log(`batch ${i / BATCH + 1}: ${JSON.stringify(outcomes)}; verified held under ${HOLD.reason} #${ISSUE}: ${verified}/${batch.length}`);
      if (verified !== (outcomes.held ?? 0) + (outcomes.already_held ?? 0)) { console.error('STOP: verified count does not match holdBook outcomes'); process.exitCode = 1; return; }
    }
    console.log(`\nheld ${heldTotal} books under ${HOLD.reason} (#${ISSUE}).`);
  }, { timeoutMs: 3 * 3600 * 1000 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
