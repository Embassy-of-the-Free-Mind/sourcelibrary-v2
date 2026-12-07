/**
 * What a `holdings_screen` stamp on a harvest entry allows (#1348). Shared by the screen
 * (src/lib/harvest-screen.ts, which writes stamps) and the bulk importer
 * (scripts/import/iiif-direct-import.mjs, which reads them), so the two cannot disagree.
 *
 * PRIOR ART: src/lib/harvest-screen.ts holds the decision rules; this file holds only the
 * stamp contract, in .mjs because the importer runs under plain node.
 */

/** Bump when a decision rule in src/lib/harvest-screen.ts changes. */
export const SCREEN_RULES_VERSION = 2; // 2: author-blind folded-title tier (#1348)

/** A stamp older than this is screened again: holdings change daily. */
export const SCREEN_MAX_AGE_DAYS = 14;

/**
 * @param {{ holdings_screen?: { decision: string, reason: string, screened_at: string, match?: { url: string } | null } }} entry
 * @param {{ acceptReview?: boolean, unscreenedReason?: string | null, now?: Date }} [opts]
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
export function importPermission(entry, opts = {}) {
  const s = entry.holdings_screen;
  if (!s) {
    return opts.unscreenedReason
      ? { ok: true }
      : { ok: false, why: 'not screened: run scripts/import/screen-candidates.ts on the file first' };
  }
  const ageDays = ((opts.now ?? new Date()).getTime() - Date.parse(s.screened_at)) / 86_400_000;
  if (!(ageDays <= SCREEN_MAX_AGE_DAYS)) {
    return { ok: false, why: `screened ${Math.floor(ageDays)} days ago (limit ${SCREEN_MAX_AGE_DAYS}): screen again` };
  }
  if (s.decision === 'import') return { ok: true };
  if (s.decision === 'review' && opts.acceptReview) return { ok: true };
  return { ok: false, why: `screen said ${s.decision} (${s.reason}${s.match ? `: ${s.match.url}` : ''})` };
}
