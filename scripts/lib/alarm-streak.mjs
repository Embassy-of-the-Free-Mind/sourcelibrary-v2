/**
 * Hysteresis for a detector that pages on a transition: bad is announced only after RAISE_RUNS
 * consecutive bad readings, and cleared only after CLEAR_RUNS consecutive good ones. Pure; the caller
 * keeps `{ bad, pending }` in its own state file.
 *
 * PRIOR ART: scripts/audit/search-probe.mjs (SLOW_STREAK/ERROR_STREAK, history-based, raise side only) and
 * scripts/audit/web-box-errors.mjs judge() (threshold hysteresis, one run to flip). Neither counts runs
 * on the clear side, which is where the 5-15 minute page/all-clear flapping came from. Not a change to
 * scripts/lib/ntfy-send.mjs or any sender; it only decides WHEN a caller's own page is sent.
 */

/**
 * Consecutive runs before a detector pages, and before it sends its all-clear. The detectors run every
 * 5 minutes, so 3 runs is 15 minutes: one bad window is not an outage. Reason: ntfy noise, Derek,
 * 2026-11-30 (about 100 pushes a day; web-origin, web-box-errors and the search probe each paged and
 * cleared every 5-15 minutes on a single bad reading).
 */
export const ALARM_STREAK = 3;

/**
 * state: { bad: boolean, pending: number } as announced last run; pending counts the consecutive readings
 * that disagree with `bad`. observedBad: this run's reading. hard: a reading too big to wait for (a real
 * outage), which flips to bad at once. Returns the new { bad, pending, changed }.
 */
export function streak(state, observedBad, { hard = false, raiseRuns = ALARM_STREAK, clearRuns = ALARM_STREAK } = {}) {
  const bad = !!state?.bad;
  if (observedBad === bad) return { bad, pending: 0, changed: false };
  if (!bad && hard) return { bad: true, pending: 0, changed: true };
  const pending = (Number(state?.pending) || 0) + 1;
  if (pending >= (bad ? clearRuns : raiseRuns)) return { bad: !bad, pending: 0, changed: true };
  return { bad, pending, changed: false };
}
