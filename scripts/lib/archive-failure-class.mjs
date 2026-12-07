/**
 * Classify a page-level `archived_photo: "failed:…"` marker.
 *
 * Why this matters more than it looks:
 *
 * Every archiver selects work with `archived_photo` missing/null/empty. Writing
 * a `failed:` STRING into that same field therefore makes the page invisible to
 * every future run — the write erases its own repair path (CLAUDE.md, Data
 * Protection). Nothing in the codebase clears these: `archive-auto-unblock.mjs`
 * only unsets book-level `archive_metadata.*`, never the page field. So a page
 * marked on a transient blip stays unarchived forever.
 *
 * Measured 2026-08-01: 14,123 pages carry a marker; a 3,000-page sample was
 * 93.5% `HTTP 403` (provider blocking — emphatically not a statement that the
 * page is absent), with a small genuinely-transient tail.
 *
 * The split below is the whole point of the module: clearing a PERMANENT marker
 * just re-queues work that will fail again and re-mark, burning provider
 * goodwill on a loop. Clearing a TRANSIENT one recovers a page that is still
 * there. When a reason is unrecognised we return UNKNOWN and callers must leave
 * it alone — an unclassified marker is not evidence of recoverability.
 */

/**
 * 403 is NOT retryable by default, despite looking like a transient block.
 *
 * It was classified transient on the reasoning that "403 means the provider
 * refused us, not that the page is absent." That reasoning is right about the
 * HTTP semantics and wrong about this corpus. 8,583 of 9,767 clearable markers
 * (88%) are Internet Archive, and a sample resolved to `naghammadilibrar00jame`
 * — Robinson's *Nag Hammadi Library in English* (1981), which IA reports as
 * `access-restricted-item: true`, collections `inlibrary` / `printdisabled`.
 *
 * That 403 is IA correctly refusing to serve an IN-COPYRIGHT book. Clearing it
 * re-queues a fetch that must never succeed — and if it ever did, we would be
 * mirroring copyrighted pages into R2. The failure is doing its job.
 *
 * So bare 403 is now UNKNOWN: reported, never auto-cleared. Genuine rate-limit
 * 403s do exist, so the ability to clear them is preserved behind an explicit
 * opt-in (`--include-403`) for a caller who has checked the specific population
 * — e.g. confirmed the books are public domain. The default must be the safe
 * one, because the cost of being wrong here is a rights problem, not a retry.
 */
const RIGHTS_SENSITIVE = [
  /HTTP 403/i,
];

/** Retryable: the source blocked, timed out, or the transfer broke mid-flight. */
const TRANSIENT = [
  /HTTP 429/i,          // explicit rate limit — a real "slow down", not a refusal
  /HTTP 5\d\d/,         // any 5xx
  /timeout/i,
  /terminated/i,
  /aborted/i,           // incl. "fetch aborted: stalled …" from the stall timeout
  /fetch failed/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up/i,
  /premature end of JPEG|VipsJpeg|Input buffer contains unsupported image format/i,
];

/** Permanent: the source is telling us this page does not exist. Never clear. */
const PERMANENT = [
  /HTTP 404/i,
  /HTTP 410/i,
  /source-not-found/i,
  /HTTP 401/i,          // needs credentials we do not have; retrying changes nothing
];

export const FAILURE_CLASS = {
  TRANSIENT: 'transient',
  PERMANENT: 'permanent',
  /** Reported and left alone. Includes 403 unless explicitly opted in. */
  UNKNOWN: 'unknown',
};

/**
 * @param {string|null|undefined} archivedPhoto the raw field value
 * @param {{ include403?: boolean }} [opts] `include403` opts a caller INTO
 *   treating 403 as transient. Only pass it after checking that the affected
 *   books are public domain — on this corpus 403 is dominated by IA
 *   `access-restricted-item` (in-copyright) material.
 * @returns {{ isMarker: boolean, class: string, reason: string|null }}
 */
export function classifyArchiveFailure(archivedPhoto, opts = {}) {
  if (typeof archivedPhoto !== 'string' || !archivedPhoto.startsWith('failed:')) {
    return { isMarker: false, class: null, reason: null };
  }
  const reason = archivedPhoto.slice('failed:'.length).trim();

  // Permanent wins on a tie: a marker naming both a 404 and a timeout is a page
  // we should not keep asking for.
  if (PERMANENT.some(re => re.test(reason))) {
    return { isMarker: true, class: FAILURE_CLASS.PERMANENT, reason };
  }
  // Rights-sensitive before transient: a 403 that also mentions a timeout is
  // still a refusal, and must not be swept in on the timeout.
  if (RIGHTS_SENSITIVE.some(re => re.test(reason))) {
    return {
      isMarker: true,
      class: opts.include403 ? FAILURE_CLASS.TRANSIENT : FAILURE_CLASS.UNKNOWN,
      reason,
    };
  }
  if (TRANSIENT.some(re => re.test(reason))) {
    return { isMarker: true, class: FAILURE_CLASS.TRANSIENT, reason };
  }
  return { isMarker: true, class: FAILURE_CLASS.UNKNOWN, reason };
}

/**
 * Group key for reporting — incidental digits collapsed so counts aggregate,
 * but HTTP status codes PRESERVED.
 *
 * Collapsing every digit reported `2438  HTTP N`, merging 403 (retryable) with
 * 404 (permanent) into one row — hiding the single distinction this whole
 * module exists to make, in the very output an operator reads before running
 * with --apply. Incidental counts ("gallica has only 45 pages") still collapse,
 * because those genuinely are noise.
 */
export function failureReasonKey(archivedPhoto) {
  const { reason } = classifyArchiveFailure(archivedPhoto);
  if (!reason) return null;
  return reason
    .split(/(HTTP \d{3})/)
    .map(part => (/^HTTP \d{3}$/.test(part) ? part : part.replace(/\d+/g, 'N')))
    .join('')
    .slice(0, 60);
}

/**
 * A fetch the provider refused for quota or load, rather than a failure of the page (#7228).
 *
 * `archive-ocr.mjs` counts failures per page in `archive_metadata.failure_count` and never fetches
 * a page again at 3. A quota refusal says nothing about the page, so it must not be counted: on
 * 2026-10-23, 11,533 pages in 1,654 BSB books had been abandoned that way, against 12 for real
 * 404s (#7176). BSB rations IIIF at ~25K requests a day and answers past it with HTTP 429, and
 * sometimes with a 1×1 JPEG at 200 OK.
 */
export const THROTTLE_STATUSES = Object.freeze([429, 503]);

/** An Error marked `throttled`, so callers record it without counting it against the page. */
export function throttledError(reason) {
  const err = new Error(`${reason} (throttled)`);
  err.throttled = true;
  return err;
}

/** A real page scan is never this small; BSB's over-quota answer is 1×1. */
export const QUOTA_PLACEHOLDER_MAX_PX = 8;

/** Are these the dimensions of an over-quota placeholder rather than a page? Unknown size → false. */
export function isQuotaPlaceholderSize(width, height) {
  return Boolean(width && height && width <= QUOTA_PLACEHOLDER_MAX_PX && height <= QUOTA_PLACEHOLDER_MAX_PX);
}

/**
 * Throw a throttled error if `buffer` is an over-quota placeholder rather than a page.
 * `readSize(buffer)` returns `{ width, height }` (sharp's `metadata`), passed in so this file stays
 * free of image dependencies. An unreadable image is not judged here (the caller's decode decides).
 *
 * Every archiver that can reach BSB/MDZ must call this before it stores bytes as `archived_photo`:
 * before #7254 only archive-ocr.mjs did, and 1,535 pages on 593 BSB books (310 visible) were found
 * on 2026-10-25 holding a 457-byte 1×1 JPEG as their master — 435 of them written by an archiver
 * that does not stamp `archive_metadata.archived_at` (archive-acquired.ts) (#5448).
 */
export async function assertNotQuotaPlaceholder(buffer, readSize) {
  let size;
  try { size = await readSize(buffer); } catch { return; }
  if (isQuotaPlaceholderSize(size?.width, size?.height)) throw throttledError('HTTP 429 over-quota placeholder image');
}

/**
 * The `last_failure_reason` of a page capped by quota refusals rather than real failures. The
 * one-time re-queue (`scripts/maintenance/requeue-throttled-archive-pages-7228.mjs`) re-queues only
 * a page whose LAST recorded failure matches; a page whose last failure is a 404 stays capped.
 */
export const THROTTLED_FAILURE_REASON = /^(HTTP (429|503)\b|over-quota placeholder)/;

/** Days a page capped by TRANSIENT failures waits before archive-ocr asks for it again (#1061). */
export const TRANSIENT_RETRY_DAYS = 7;

const reSource = (res) => res.map(re => `(?:${re.source})`).join('|');

/**
 * The archive-ocr page-selector clause for a page whose failure_count reached the cap on failures that
 * say "not now" rather than "not there" (#1061).
 *
 * archive-ocr stops fetching a page at failure_count 3 and #7228 kept only 429/503 out of the count.
 * A stall, a timeout or a 5xx still counted, and nothing ever lifted the cap. The page then stayed
 * unarchived for good, and its book stayed at `archiving` with no alarm, because Phase 1 promotes a
 * book only when no archivable page is left. In the August 2026 iiif.archive.org outage, 7,574 pages
 * in 220 IA books were capped this way ("fetch aborted: stalled — no data for 60s"), the 125
 * Patrologia Graeca volumes among them; corpus-wide it was 10,256 of 12,202 capped pages.
 *
 * This clause lets such a page be fetched again once `retryDays` have passed since its LAST failure.
 * A retry that fails stamps a fresh last_failure_at, so a page that keeps failing is asked about once
 * a week, not every run. It is eligible only when the reason is transient by the same lists
 * classifyArchiveFailure() uses: permanent (404/410/401), a 403 (rights-sensitive, see above) and an
 * unrecognised reason stay capped.
 */
export function transientRetryClause(now = new Date(), retryDays = TRANSIENT_RETRY_DAYS) {
  return {
    'archive_metadata.failure_count': { $gte: 3 },
    'archive_metadata.last_failure_at': { $lt: new Date(now.getTime() - retryDays * 86400_000) },
    $and: [
      { 'archive_metadata.last_failure_reason': { $regex: new RegExp(reSource(TRANSIENT), 'i') } },
      { 'archive_metadata.last_failure_reason': { $not: new RegExp(reSource([...PERMANENT, ...RIGHTS_SENSITIVE]), 'i') } },
    ],
  };
}

/** Pure mirror of transientRetryClause for one page (tests, reports). */
export function isTransientRetryDue(page, now = new Date(), retryDays = TRANSIENT_RETRY_DAYS) {
  const am = page?.archive_metadata ?? {};
  if ((am.failure_count ?? 0) < 3) return false;
  const at = am.last_failure_at ? new Date(am.last_failure_at).getTime() : NaN;
  if (!(at < now.getTime() - retryDays * 86400_000)) return false;
  return classifyArchiveFailure(`failed:${am.last_failure_reason ?? ''}`).class === FAILURE_CLASS.TRANSIENT;
}
