/**
 * What the pipeline still does for free while the spend dial is closed (#1078).
 *
 * PRIOR ART: scripts/workers/pipeline-orchestrator.mjs Phase 1.25 and Phase 2 — the two phases this serves. Before
 * #1078 Phase 2 asked the dial once, around the WHOLE phase, so routeBookToCliOcrLane (a hold, no spend) never ran at
 * a $0 dial; and Phase 1.25 left every book it could not resolve unmarked "to retry next cycle", so ~92 such books
 * refilled its 100-book window every cycle and it marked 0 books in every cycle on record (15 rotated logs).
 * scripts/workers/lib/ocr-preview-eligibility.mjs — the shape followed here (pure partitions the orchestrator calls).
 * scripts/maintenance/hold-preview-stubs-1054.mjs / split-check-unread-7605.mjs — one-off sweeps over the same two
 * gaps; neither changes what the next cycle does.
 *
 * TWO RULES, one per phase:
 *
 *  1. Phase 2 at a closed dial routes, it does not submit. A book whose router lane is the agy CLI lane is held for
 *     that lane (CLI_FLASH_OCR_HOLD, scripts/lib/ocr-routing.mjs): no paid call. A book whose lane is the paid API (or
 *     a RECITATION retry, which carries a flash-lite override) gets nothing and is COUNTED as waiting on the dial, with
 *     a stamp, so it does not sit at the head of the next cycle's window.
 *
 *  2. A book Phase 1.25 cannot resolve leaves the window. Every path out of the split check either marks the book or
 *     stamps `pipeline_auto.split_check_wait` { reason, at, next_at, failures }, and the window skips a book until its
 *     next_at. An image that will not fetch is retried with a growing gap and parked at needs_attention after
 *     SPLIT_FETCH_MAX_FAILURES. A wide book is confirmed by agy on the subscription (scripts/lib/spread-leaf-count.mjs;
 *     Derek 2026-11-26: everything on this lane runs on agy), never on the paid API, so it never waits on the dial; when
 *     agy cannot answer it waits a few hours (agy_unavailable) and is never marked split_checked unlooked-at.
 *
 * A retried gate is a silent refusal: a book that is retried forever at the head of a fixed window starves the
 * books behind it, and nothing fails. Hence the stamp, the count, and scripts/audit/pipeline-next-step-audit.mjs's
 * flow checks (split marks and CLI holds by date).
 */

export const WAITING_ON_DIAL = 'waiting_on_dial';

// ── Phase 1.25 ───────────────────────────────────────────────────────────────

/** Image fetch failures (or unreadable answers) before a book is parked for a human: 4 over ~21 h is not a blip. */
export const SPLIT_FETCH_MAX_FAILURES = 4;
/** Hours to the next try after the Nth failure: 3, 6, 12, 24 … capped at a week. */
export const splitRetryHours = (failures) => Math.min(168, 3 * 2 ** Math.max(0, failures - 1));
/**
 * Waits that are not the BOOK's failure, so they never park it: the hours to its next look.
 *   agy_unavailable  agy did not answer this cycle (quota, not installed, timeout): every later wide book of the cycle
 *                    waits too, so one dead CLI does not hold the window
 *   agy_budget       more wide books this cycle than SPLIT_AGY_MAX_PER_CYCLE confirms
 *   waiting_on_dial  a check with no free route (none on this path since the agy confirm, Derek 2026-11-26)
 */
export const NON_FAILING_WAIT_HOURS = Object.freeze({ agy_unavailable: 3, agy_budget: 1, [WAITING_ON_DIAL]: 7 * 24 });
/** agy spread confirms per Phase 1.25 cycle (~16 s each, SPLIT_AGY_CONCURRENCY at a time: about a minute of the main loop). */
export const SPLIT_AGY_MAX_PER_CYCLE = 12;
export const SPLIT_AGY_CONCURRENCY = 3;

/** Window filter: a book stamped with a next_at in the future is not a candidate this cycle. */
export function splitWindowFilter(now = new Date()) {
  return { $or: [{ 'pipeline_auto.split_check_wait.next_at': { $exists: false } }, { 'pipeline_auto.split_check_wait.next_at': { $lte: now } }] };
}

/**
 * The write for a book the split check could not resolve this cycle.
 * reason: 'image_fetch_failed' | 'check_error' (count toward parking) | a NON_FAILING_WAIT_HOURS key (does not).
 * A failing reason after a non-failing one starts the count again.
 * @returns {{ $set: object, park: boolean, failures: number, nextAt: Date }}
 */
export function splitCheckWaitUpdate(book, reason, { now = new Date(), detail = null } = {}) {
  const prev = book?.pipeline_auto?.split_check_wait ?? {};
  const failing = !Object.hasOwn(NON_FAILING_WAIT_HOURS, reason);
  const failures = failing ? (Object.hasOwn(NON_FAILING_WAIT_HOURS, prev.reason ?? '') ? 0 : (prev.failures ?? 0)) + 1 : 0;
  const hours = failing ? splitRetryHours(failures) : NON_FAILING_WAIT_HOURS[reason];
  const nextAt = new Date(now.getTime() + hours * 3600e3);
  const park = failing && failures >= SPLIT_FETCH_MAX_FAILURES;
  return {
    $set: { 'pipeline_auto.split_check_wait': { reason, at: now, next_at: nextAt, failures, ...(detail ? { detail: String(detail).slice(0, 160) } : {}) } },
    park, failures, nextAt,
  };
}

/**
 * The update that marks a book split-checked: the flag, WHEN (split_checked_at, which the audit's flow check reads),
 * and the wait stamp cleared. `extra` adds the phase's own fields (needs_splitting, split_ar).
 */
export function splitCheckedUpdate(now = new Date(), extra = {}) {
  return {
    $set: { ...extra, 'pipeline_auto.split_checked': true, 'pipeline_auto.split_checked_at': now, 'pipeline_auto.last_updated': now },
    $unset: { 'pipeline_auto.split_check_wait': '' },
  };
}

// ── Phase 2 ──────────────────────────────────────────────────────────────────

/** Books per cycle the closed-dial pass looks at (Phase 2 runs every 2 min in the main loop and every 10 in its own). */
export const CLOSED_DIAL_ROUTE_LIMIT = 200;
/**
 * The CLI lane's queue cap, in unread pages on held, split-checked books (the pages the lane can read). The lane
 * (scripts/batch/cli-ocr-lane.mjs on main, every 2 h, at most 2,400 pages a run = 28,800 a day) plans EVERY held book on
 * each run (one page query per book), so an unbounded queue costs each run more Mongo reads without reading a page
 * faster. 150K pages is about five days of lane work; the router's order (processing_priority, then visible) decides
 * which books fill it.
 */
export const CLI_QUEUE_CAP_PAGES = 150_000;
/** A book stamped waiting on the dial (or skipped) leaves the window for this long. */
export const OCR_ROUTE_RETRY_HOURS = 24;

/** Window filter for the closed-dial Phase 2 pass. */
export function ocrRouteWindowFilter(now = new Date()) {
  return { $or: [{ 'pipeline_auto.ocr_route_wait.next_at': { $exists: false } }, { 'pipeline_auto.ocr_route_wait.next_at': { $lte: now } }] };
}

/** Unread pages a book would bring to the lane, by its counters (never negative). */
export const unreadEstimate = (book) => Math.max(0, (book?.pages_count ?? 0) - (book?.pages_ocr ?? 0));

/**
 * Which books the closed-dial pass may hand to the CLI lane, and which wait on the dial (and why).
 * @param {object[]} books candidates (archive_complete, split_checked, deduped, not an unsplit spread)
 * @param {{ laneFor: (book) => { channel: 'api'|'cli', model: string } }} deps
 */
export function planClosedDialOcr(books, { laneFor }) {
  const cli = [], paid = [];
  for (const book of books) {
    if (book.pipeline_auto?.recitation_retry === true || book.pipeline_auto?.recitation_retry_lite === true) {
      paid.push({ book, why: 'RECITATION retry (flash-lite override on the paid API)' }); continue;
    }
    const lane = laneFor(book);
    if (lane.channel !== 'cli') { paid.push({ book, why: `routed to ${lane.model} on the paid API` }); continue; }
    cli.push({ book, model: lane.model });
  }
  return { cli, paid };
}

/**
 * Run the closed-dial Phase 2 pass over `books`. Spends nothing: `routeFree(book, model)` is the orchestrator's
 * submitOcrDirectly(..., { cliOnly: true }), which places the CLI hold or advances a finished book, and returns before
 * any paid path. Books waiting on the dial and books the route skipped get `pipeline_auto.ocr_route_wait`; a book
 * whose submit lease another worker holds ('busy') is counted as skipped but not stamped, since the race is transient.
 *
 * @returns {Promise<{ held: string[], advanced: string[], waitingOnDial: {id,why}[], skipped: {id,why}[], deferred: number, queuedPages: number }>}
 */
export async function runClosedDialOcrPass(db, books, { laneFor, routeFree, queuedPages = 0, capPages = CLI_QUEUE_CAP_PAGES, now = new Date(), dryRun = false, log = () => {} }) {
  const { cli, paid } = planClosedDialOcr(books, { laneFor });
  const out = { held: [], advanced: [], waitingOnDial: [], skipped: [], deferred: 0, queuedPages };
  const nextAt = new Date(now.getTime() + OCR_ROUTE_RETRY_HOURS * 3600e3);
  const stamp = async (id, reason, why) => {
    if (dryRun) return;
    await db.collection('books').updateOne({ id, 'pipeline_auto.status': 'archive_complete' },
      { $set: { 'pipeline_auto.ocr_route_wait': { reason, why: String(why).slice(0, 160), at: now, next_at: nextAt } } });
  };
  for (const { book, why } of paid) {
    out.waitingOnDial.push({ id: book.id, why });
    await stamp(book.id, WAITING_ON_DIAL, why);
  }
  for (const { book, model } of cli) {
    const est = unreadEstimate(book);
    if (out.queuedPages >= capPages) { out.deferred++; continue; }
    const r = await routeFree(book, model);
    if (r?.outcome === 'held' || r?.outcome === 'dry_run') { out.held.push(book.id); out.queuedPages += est; }
    else if (r?.outcome === 'advanced') out.advanced.push(book.id);
    else if (r?.outcome === 'busy') out.skipped.push({ id: book.id, why: r.why ?? 'lease held by another worker' }); // transient: no stamp, next cycle sees it
    else if (r?.outcome === WAITING_ON_DIAL) { out.waitingOnDial.push({ id: book.id, why: r.why }); await stamp(book.id, WAITING_ON_DIAL, r.why); }
    else { out.skipped.push({ id: book.id, why: r?.why ?? 'unknown' }); await stamp(book.id, 'skipped', r?.why ?? 'unknown'); }
    log(book, r);
  }
  return out;
}
