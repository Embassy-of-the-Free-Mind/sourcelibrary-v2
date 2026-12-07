/**
 * PRIOR ART: scripts/maintenance/withhold-stale-translations.mjs --by-eye-pages (the withhold itself: snapshot to
 * page_revisions, sweep_log row, counters, quotes, the Supabase mirror; reused here by running it, not copied) and
 * scripts/lib/pipeline-hold.mjs holdBook() (the hold). Both are run by hand after a person reads the page
 * (containment-on-finding.md). Nothing ran them when a LANE's check recorded a wrong leaf: on 2026-11-20, 521 such pages
 * in 164 books were still served, some for weeks (v3#627). This is the step that runs them.
 *
 * Contain on finding (v3#627 part 1). When a check whose method declares `contain_wrong_leaf: true` records a
 * `wrong_page` verdict through recordPageVerdicts(), the same step:
 *   1. holds the book (reason `wrong-leaf-auto`, released by the repair lane when every page contained for this reason
 *      in the book has been repaired: re-read against the image, second-read, translated, restored);
 *   2. withholds the English of those pages only (`withhold-stale-translations.mjs --by-eye-pages=… --by-check=…`,
 *      reason `wrong_leaf_by_check`; undo with `restore-withheld-translation.mjs --book=<id> --reason=wrong_leaf_by_check`).
 * A page is contained only when its English is served, the text is the text that was judged (OCR and English
 * byte-equal to the verdict's `judged`), and no person wrote or corrected either field. One finding suffices: an Opus
 * re-read of 20 such pages against the image confirmed 19 (15 wholly, 4 in part; #627).
 *
 * Why the whole book is held: no page-level marker exists that the translate lanes skip (they read a withheld page as
 * an untranslated one and would pay to translate the same wrong transcription again). The repair queue does not defer a
 * book held for this reason (hold-reasons.mjs REPAIR_HOLD_REASONS): the hold waits for the repair.
 */
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { holdBook } from './pipeline-hold.mjs';
import { WRONG_LEAF_AUTO_HOLD } from './hold-reasons.mjs';
import { translationText, isPlaceholderTranslation, WITHHOLD_REASONS } from './stale-translation.mjs';
import { isHumanEditedField } from './page-text-writer.mjs';

export const CONTAIN_REASON = WITHHOLD_REASONS.WRONG_LEAF_BY_CHECK;
export const CONTAIN_ISSUE = 627;
/** The repair lane's release step (v3#627 part 2). */
export const RELEASE_TEST = 'scripts/batch/wrong-leaf-repair.mjs release';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The hold a containment places: the release condition is the repair, which the repair lane tests and lifts. */
export function containHold({ method_id, run_id, pages }) {
  return {
    reason: WRONG_LEAF_AUTO_HOLD, issue: CONTAIN_ISSUE,
    release: `every page whose English was withheld as ${CONTAIN_REASON} in this book is re-read against its image, passes a second read, is translated and restored`,
    release_when: { kind: 'test', ref: RELEASE_TEST },
    detail: { method_id, run_id, pages }, source: 'wrong-leaf-containment',
  };
}

/**
 * Which wrong-page verdicts to contain. `pagesById` holds each page as it is now (ocr.data, translation incl.
 * source/edited_by); `exposureOf(book_id, page_number)` the exposure the row recorded. Pure.
 * Returns { byBook: Map(book_id → [{ page_id, page_number, note }]), skipped: [{ page_id, why }] }.
 */
export function containmentTargets(verdicts, pagesById, exposureOf = () => 'served') {
  const byBook = new Map(), skipped = [];
  for (const v of verdicts) {
    if (v?.wrong_page !== true) continue;
    const page = pagesById.get(v.page_id);
    const skip = (why) => skipped.push({ page_id: v.page_id, why });
    if (!page) { skip('no page record'); continue; }
    const english = translationText(page.translation);
    if (!english || isPlaceholderTranslation(page.translation)) { skip('no English served'); continue; }
    if (exposureOf(page.book_id, page.page_number) !== 'served') { skip(`exposure ${exposureOf(page.book_id, page.page_number)}`); continue; }
    if (!v.judged) { skip('no judged text: cannot tell the page is unchanged'); continue; }
    if ((v.judged.ocr ?? '') !== (page.ocr?.data ?? '') || (v.judged.translation ?? '') !== english) { skip('text changed since the judgment'); continue; }
    if (isHumanEditedField(page.translation) || isHumanEditedField(page.ocr)) { skip('human-edited text'); continue; }
    if (!byBook.has(page.book_id)) byBook.set(page.book_id, []);
    byBook.get(page.book_id).push({ page_id: page.id, page_number: page.page_number, note: String(v.note ?? '').slice(0, 300) });
  }
  return { byBook, skipped };
}

/** The withhold, run as the tool itself so the snapshot, counters, quotes and mirror stay one implementation. */
export function runWithhold({ book_id, pages, check, evidence, apply }) {
  const report = path.join(process.env.TMPDIR || os.tmpdir(), `wrong-leaf-containment-${book_id}-${Date.now()}.jsonl`);
  const args = ['scripts/maintenance/withhold-stale-translations.mjs', `--book=${book_id}`, `--by-eye-pages=${pages.join(',')}`,
    `--by-check=${check}`, `--evidence=${evidence}`, `--issue=${CONTAIN_ISSUE}`, `--report=${report}`, ...(apply ? ['--apply'] : [])];
  const out = execFileSync(process.execPath, args, { cwd: REPO, env: process.env, stdio: 'pipe', timeout: 600_000 }).toString();
  const summary = out.match(/\{[\s\S]*\}\s*$/)?.[0];
  return { report, ...(summary ? { summary: JSON.parse(summary) } : {}) };
}

/**
 * Contain the wrong-page verdicts of one recorded run. Never throws for one book: failures come back in `failed`.
 * With { apply: false } nothing is written (the hold is a dry run; the withhold runs as its own dry run).
 * Returns { contained: [{ book_id, pages, hold }], skipped, failed }.
 */
export async function containWrongLeaf(db, { method_id, run_id, verdicts, pagesById, exposureOf }, { apply = true, withhold = runWithhold, hold = holdBook } = {}) {
  const { byBook, skipped } = containmentTargets(verdicts, pagesById, exposureOf);
  const out = { contained: [], skipped, failed: [] };
  for (const [book_id, targets] of byBook) {
    const pages = targets.map((t) => t.page_number).sort((a, b) => a - b);
    try {
      const h = await hold(db, book_id, containHold({ method_id, run_id, pages }), { dryRun: !apply });
      if (h.outcome === 'not_found') { out.failed.push({ book_id, error: 'book not found' }); continue; }
      // held_other_reason: the book is already out of the lanes, so the withhold is safe; that hold's owner releases it.
      const evidence = `${method_id} ${run_id} recorded wrong_page: ${targets.map((t) => `p.${t.page_number}${t.note ? ` ${t.note}` : ''}`).join(' | ')}`.slice(0, 1500);
      // A dry run places no hold, and the withhold tool refuses an unheld book: report what would be withheld instead.
      const w = apply ? await withhold({ book_id, pages, check: `${method_id}:${run_id}`, evidence, apply }) : null;
      out.contained.push({ book_id, pages, hold: h.outcome, ...(w?.summary ? { withheld: w.summary.withheld ?? null } : {}) });
    } catch (e) { out.failed.push({ book_id, error: String(e?.message ?? e).slice(0, 300) }); }
  }
  return out;
}
