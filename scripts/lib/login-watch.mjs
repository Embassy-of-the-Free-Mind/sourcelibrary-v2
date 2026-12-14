// PRIOR ART: scripts/workers/box.sh push-limits (burn_pct_per_h over 3 h: a pace, not "is a person on it now", and it
// cannot subtract what the lanes spent); scripts/lib/subscription-waste.mjs forecastOf (48 h pace for the forecast);
// the 5-hour `session:all` bar in last-hour-lane.mjs gate (the usage API has sent no five-hour figure since
// 2026-11-01, so it is inert). None says whether a PERSON is using a login apart from the boxes' lanes.
/**
 * Is a person using this Claude login right now? (v3 #1950, Derek 2026-12-12: "if it gets within 2 hours and I'm not
 * using it, use it up".) In the last RESERVE_H hours before a login's weekly reset, the leftover lanes may spend the
 * 10% reserve (up to RESERVE_STOP_PCT) only when this says `away`. `using` and `unknown` keep the reserve.
 *
 * THE SIGNAL. The usage meter is account-wide: a laptop session, the phone, Remote Control and claude.ai all move it,
 * and so do the boxes. The boxes' leftover lanes log every chunk they read here (noteLaneUse: pages, and the pages per
 * point that turn them into points). Over the last WATCH_MIN minutes of readings, a rise of the week bar that the lanes'
 * pages do not explain is a person (`using`): one whole point when no lane ran in the window (MARGIN_IDLE_PTS). If any lane
 * chunk was logged in the window, light use cannot be told from the lanes' own (an estimate), so below MARGIN_PTS the
 * check says `unknown` and the reserve is kept (LANE_WINDOW_UNKNOWN).
 *
 * THE READINGS. climits on main reads every account every 5 min; claude-limits-share.mjs `push` keeps the last
 * SERIES_KEEP_H hours of each account's week bar in ops_reports `claude-limits:latest`.series (nextSeries), so every
 * box sees the same history.
 *
 * WHAT IT CANNOT SEE (said in the #1950 report). Light use: the bar moves in whole points, so a session that costs
 * under one point in WATCH_MIN minutes reads `away` (control 2026-12-12: this job's own working session moved the
 * bar 26% -> 27% in 40 min; under the first margin of 2 it read `away`). A 1-point rise can also be a rounding step
 * of very little use: that reads `using`, the safe side. Work by a box JOB on the same login (claude-job.sh, a
 * spare-lane session) is not logged as lane use, so it reads `using`: the reserve is kept, the safe side. The lanes'
 * own points are explained at 49 pages a point (the high end of 29-49 measured on 12-11), and only for pages actually
 * read, so they are never overstated; a person working while a lane runs is seen once they add MARGIN_PTS above that. The
 * price: a lane whose true rate is lower than 49 can read as a person on its own, and then the reserve is kept.
 */

export const RESERVE_H = 2;               // the hours before a reset in which the reserve may be spent
export const RESERVE_STOP_PCT = 99;       // the bar while nobody is on the login
export const RESERVE_FROM_PCT = 88;       // where the reserve starts (leftover-translate LEFTOVER_STOP_PCT; #1952)
export const WATCH_MIN = 40;              // the rise is measured over at least this many minutes of readings
export const WATCH_MAX_MIN = 75;          // ...and from a reading no older than this
export const READING_MAX_AGE_MIN = 15;    // the newest reading must be this fresh
export const MARGIN_PTS = 2;              // unexplained points that mean a person while a lane ran in the window (its own points are an estimate)
export const MARGIN_IDLE_PTS = 1;         // ...and while no lane ran: any whole point is a person (control 2026-12-12: a working session moved 1 point in 40 min)
// While a lane ran in the window, light use (under MARGIN_PTS) cannot be seen, so the check says `unknown`, not `away`
// (Derek: 'if use cannot be determined, the reserve stays'; #2318 read). Reserve spending then waits for a lane-free
// window. false = trust `away` with a lane running too (a DECISION for Derek, #1950).
export const LANE_WINDOW_UNKNOWN = true;
export const SERIES_KEEP_H = 3;
export const LANE_USE_PREFIX = 'login-lane-use:';
export const EXPLAIN_PPP = 49;            // pages a point at least, to explain lane pages: the HIGH end measured on 12-11 (29-49), so the
                                          // lanes' own points are never overstated and cannot hide a person (#2318 read); a lane's own
                                          // lower figure is not used. Erring the other way reads a lane as a person: the reserve is kept.
const M = 60e3;
const ms = (t) => +new Date(t);

/** The shared series after one more poll: { email: [{ t, week }] }, the last SERIES_KEEP_H hours, one row per reading. */
export function nextSeries(prev = {}, accounts = [], now = Date.now()) {
  const out = {};
  const keep = (rows) => rows.filter((r) => now - ms(r.t) <= SERIES_KEEP_H * 60 * M);
  for (const [email, rows] of Object.entries(prev || {})) out[email] = keep(rows || []);
  for (const a of accounts || []) {
    if (!a?.ok || !a.email) continue;
    const w = (a.limits || []).find((l) => l.key === 'weekly_all:all');
    if (!w || typeof w.percent !== 'number' || !a.checked_at) continue;
    const email = String(a.email).toLowerCase(), rows = out[email] || [];
    if (rows.some((r) => r.t === a.checked_at)) continue;
    out[email] = keep([...rows, { t: a.checked_at, week: w.percent, resets_at: w.resets_at || null }]).sort((x, y) => ms(x.t) - ms(y.t));
  }
  return out;
}

/**
 * series: one account's [{ t, week, resets_at }]; events: the lanes' [{ at, pages, ppp }] on that account.
 * → { state: 'away' | 'using' | 'unknown', why, rise, explained, from, to }.
 */
export function personCheck({ series = [], events = [], now = Date.now() } = {}) {
  const rows = [...series].filter((r) => Number.isFinite(ms(r.t)) && typeof r.week === 'number').sort((a, b) => ms(a.t) - ms(b.t));
  const last = rows.at(-1);
  if (!last) return { state: 'unknown', why: 'no readings of this login kept' };
  if (now - ms(last.t) > READING_MAX_AGE_MIN * M) return { state: 'unknown', why: `newest reading ${Math.round((now - ms(last.t)) / M)} min old` };
  const base = [...rows].reverse().find((r) => ms(last.t) - ms(r.t) >= WATCH_MIN * M);
  if (!base || ms(last.t) - ms(base.t) > WATCH_MAX_MIN * M) return { state: 'unknown', why: `no reading ${WATCH_MIN}-${WATCH_MAX_MIN} min before the newest` };
  const span = rows.filter((r) => ms(r.t) >= ms(base.t));
  if (span.some((r, i) => i && r.week < span[i - 1].week)) return { state: 'unknown', why: 'the week reset inside the window' };
  const rise = last.week - base.week;
  const inWin = events.filter((e) => (e.pages || 0) > 0 && ms(e.at) > ms(base.t) && ms(e.at) <= ms(last.t));
  const explained = inWin
    .reduce((s, e) => s + (e.pages || 0) / Math.max(e.ppp > 0 ? e.ppp : 0, EXPLAIN_PPP), 0);
  const un = rise - explained;
  // ANY logged chunk in the window counts as a lane run (a 24-page chunk explains only 0.49 points; #2318 read 2)
  // ...and so does a chunk logged after the newest reading (its points are not in the bar yet; #2318 read 4)
  const laneRan = inWin.length > 0 || events.some((e) => (e.pages || 0) > 0 && ms(e.at) > ms(last.t) && ms(e.at) <= now);
  const margin = laneRan ? MARGIN_PTS : MARGIN_IDLE_PTS;
  const mins = Math.round((ms(last.t) - ms(base.t)) / M);
  const said = `week ${base.week}% -> ${last.week}% in ${mins} min, ${explained.toFixed(1)} of it the lanes' pages (a person at ${margin}+ unexplained)`;
  const state = un >= margin ? 'using' : laneRan && LANE_WINDOW_UNKNOWN ? 'unknown' : 'away';
  const why = state === 'using' ? `someone is using this login: ${said}` : state === 'unknown' ? `a lane ran in the window, so light use cannot be seen: ${said}` : `nobody seen on this login: ${said}`;
  return { state, why, lane_ran: laneRan, rise, explained: Math.round(explained * 10) / 10, margin, from: base.t, to: last.t };
}

/** The week bar a leftover lane stops at: RESERVE_STOP_PCT in the last RESERVE_H hours when nobody is on the login. */
export function stopPct({ hoursLeft, check, normal = 88 }) {
  return hoursLeft <= RESERVE_H && hoursLeft > 0 && check?.state === 'away' ? RESERVE_STOP_PCT : normal;
}

/** Log a lane's chunk on a login (logged after the read: pages answered, and pages per point to turn them into points). */
export async function noteLaneUse(db, email, { pages, ppp = null, lane, runId, at = new Date() }) {
  if (!pages) return;
  const cut = new Date(Date.now() - SERIES_KEEP_H * 60 * M);
  const id = LANE_USE_PREFIX + String(email).toLowerCase();
  await db.collection('ops_reports').updateOne({ _id: id }, { $push: { events: { $each: [{ at, pages, ppp, lane, run_id: runId }], $slice: -200 } } }, { upsert: true });
  await db.collection('ops_reports').updateOne({ _id: id }, { $pull: { events: { at: { $lt: cut } } } });
}

/** The check for one login, from Mongo. */
export async function readPersonCheck(db, email, now = Date.now()) {
  const e = String(email).toLowerCase();
  const [lim, use] = await Promise.all([
    db.collection('ops_reports').findOne({ _id: 'claude-limits:latest' }, { projection: { series: 1 } }),
    db.collection('ops_reports').findOne({ _id: LANE_USE_PREFIX + e }),
  ]);
  const series = seriesFor(lim?.series, e);
  return personCheck({ series, events: use?.events || [], now });
}

/** Mongo field names cannot hold dots safely: the series is stored as [{ email, rows }]. */
export const packSeries = (s) => Object.entries(s || {}).map(([email, rows]) => ({ email, rows }));
export const unpackSeries = (a) => Object.fromEntries((Array.isArray(a) ? a : []).map((x) => [x.email, x.rows || []]));
export const seriesFor = (stored, email) => unpackSeries(stored)[String(email).toLowerCase()] || [];
