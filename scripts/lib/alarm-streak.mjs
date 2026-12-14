/**
 * Hysteresis for a detector that pages on a transition: bad is announced only after RAISE_RUNS
 * consecutive bad readings, and cleared only after CLEAR_RUNS consecutive good ones. Pure; the caller
 * keeps `{ bad, pending }` in its own state file.
 *
 * PRIOR ART: scripts/audit/search-probe.mjs (SLOW_STREAK/ERROR_STREAK, history-based, raise side only) and
 * scripts/audit/web-box-errors.mjs judge() (threshold hysteresis, one run to flip). Neither counts runs
 * on the clear side, which is where the 5-15 minute page/all-clear flapping came from. streak() only decides
 * WHEN a caller's own page is sent. The second half (#1431, "an alarm pages once") holds the repeat marker the shared
 * senders (scripts/lib/ntfy-send.mjs, scripts/lib/ntfy.sh) append when a sender says its alarm is a repeat.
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

// ── An alarm pages once (#1431, #1654; Derek 2026-12-11) ───────────────────────────────────────────────────────
// Since #2191 only the wake classes (reader-down, database-down, security-canary) reach the alarm topic with sound.
// One can still sound again and again while it keeps firing: the uptime probe repeats "Source Library DOWN" every
// hour, watch-members.sh "database alarms: not running" every REPEAT_H hours. Derek's rule: the first firing sounds;
// a repeat of the same alarm, while it keeps firing, goes out at min (in the app's list, no sound) with a marker
// line; after it clears, the next firing sounds again.
//
// The SENDER says what a repeat is, from its own state (uptime-monitor: the endpoint's own checks since its last OK;
// watch-members.sh: its state file, removed on clear), and hands the helper `repeatSince` (node) or
// NTFY_REPEAT_SINCE (shell). The helper infers nothing from titles or topic history: an earlier version did, and a
// second endpoint failing under the same title, or a lost all-clear, would have been read as a repeat. No
// repeatSince, or one that does not parse, sends exactly as given. Kill switch: NTFY_PAGE_ONCE=0.

/** An alarm that fired this far back (and within the window too) is STANDING (#368 item 5). Shared with situation.mjs. */
export const STANDING_HOURS = 48;

/** One alarm across its firings: the title before ": " (what follows names the job or the count), digits folded. */
export const alarmKey = (title) => String(title || '').split(': ')[0].replace(/\d+/g, '#').trim() || '(untitled)';

/** The line appended to a repeat's body. Machine-read by parseRepeatMarker (situation.mjs's brief). */
export const REPEAT_MARK = '— page-once (#1431):';
const MARK_RE = /— page-once \(#1431\): repeat[^\n]*?standing since (\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?Z)/;

/** { since: seconds } from a message body that carries the repeat marker, or null. */
export function parseRepeatMarker(message) {
  const m = String(message || '').match(MARK_RE);
  if (!m) return null;
  const since = Date.parse(m[1]) / 1000;
  return Number.isFinite(since) ? { since } : null;
}

/** Is this Priority header value high (4)? 5 / urgent / max is never touched; neither is anything lower. */
export const isHighPriority = (p) => /^\s*(4|high)\s*$/i.test(String(p ?? ''));

/** Is the page-once rule switched on? */
export const pageOnceEnabled = (env = process.env) => String(env.NTFY_PAGE_ONCE ?? '1') !== '0';

/** A repeatSince value (Date, ISO string, epoch seconds or ms) as ms, or null when it is absent or does not parse. */
export function repeatSinceMs(v) {
  if (v == null || v === '' || v === false) return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e11 ? n * 1000 : n; }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** The marker line for a repeat standing since `sinceMs`, sent at min instead of `was`. */
export function repeatMarker(sinceMs, was, now = Date.now()) {
  const h = Math.max(0, (now - sinceMs) / 3_600_000);
  const age = h >= 48 ? `${Math.floor(h / 24)} d` : h < 1 ? 'under 1 h' : `${Math.round(h)} h`;
  return `${REPEAT_MARK} repeat, standing since ${new Date(sinceMs).toISOString().slice(0, 16)}Z (${age}), was ${String(was).trim()}; quiet while it keeps firing, sounds again after it clears`;
}
