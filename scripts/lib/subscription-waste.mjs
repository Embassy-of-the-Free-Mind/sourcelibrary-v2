// PRIOR ART: climits.py record_window_ends (github.com/JDerekLomas/claude-limits, on main as /root/tools/claude-limits;
// writes /root/.claude-limits/window-ends.jsonl) — it closes a window only when a later ok read shows the reset moved,
// skips null agy reads (so a blind window never closes and never reads as blind), keeps no confidence, no idle time and
// no weekly sum, and its agy reads are pools.json's hourly snapshot. climits `unused_at_reset_pct` is a forecast, not a
// record. scripts/lib/agy-pools.mjs parseQuota — the /quota parser, reused by the recorder. Nothing else in
// scripts/{lib,maintenance,audit} turns meter history into end-of-window records (v3 #1488).
/**
 * subscription-waste — what each paid allowance (Claude weekly limits, agy Gemini and agy Claude-group pools) had left
 * unused when its window reset, from a history of meter reads (v3 #1488).
 *
 * A history ROW is one read of one bucket:
 *   { t, meter: 'claude'|'agy', account, bucket, remaining_pct, resets_at, status: 'ok'|'blind', source, err? }
 * remaining_pct is 0..100 (Claude's meter is whole points used, so ±1); resets_at is the reset the meter itself
 * reported (null when it reported none). A blind row is a poll that could not read the meter (null reply, lost login,
 * stale poller): it is evidence of NOT KNOWING, never of 0 or 100.
 *
 * Rules (each one from a failure in the laptop history, #1488):
 * - A reset is the reported reset time MOVING forward by more than NEW_WINDOW_H, never a jump in the bar: agy's bar
 *   flaps when boxes publish cached reads out of order (the 11-23 reset appeared three times in an hour). A read whose
 *   reset is older than the current window's is such a flap and is skipped.
 * - agy windows end EARLY: a pool's stated reset_time is open + 7 d, but on 11-18, 11-21, 11-23 and 11-26 the pools
 *   reset days before it. A reset seen before the stated time is `early`, and the reading's age is measured to the first
 *   read of the new window (the reset happened somewhere in that gap).
 * - Confidence: `good` when the last read before the reset is at most GOOD_MIN old at the reset, `stale` up to
 *   BLIND_AFTER_H, `blind` beyond that or when the window has no ok read. A stale window whose last read was already
 *   exhausted (≤ 1 point left) is `good`: what it left can only have shrunk.
 * - Only rows WITHOUT a reported reset (backfilled Claude history; the old climits history kept none) fall back to the
 *   bar: a rise of BAR_RISE points to at least BAR_FRESH remaining. Those records say reset_basis 'bar-rise'.
 * - agy idle: a Gemini window opens on its first call. A pool at full with no window open (reset rolling forward, or
 *   1970) is idle; its hours are counted apart (idle_h), and a "window" that never left full is not a reset.
 */

export const GOOD_MIN = 15;
export const BLIND_AFTER_H = 24;
export const NEW_WINDOW_H = 6;
export const FULL_PCT = 99.9;
/** Two reads further apart than this: the time between them is blind, not idle and not covered. */
export const READ_GAP_H = 2;
export const BAR_RISE = 10;
export const BAR_FRESH = 85;
/** The buckets the weekly line reports; others (Claude weekly_scoped:*) are recorded but not summed. */
export const HEADLINE_BUCKETS = Object.freeze({ claude: ['weekly_all:all'], agy: ['gemini_week', 'claude_week'] });

const H = 3600e3;
const ms = (s) => { const v = s ? Date.parse(s) : NaN; return Number.isFinite(v) && v > Date.UTC(2000, 0, 1) ? v : null; };
const iso = (v) => (v == null ? null : new Date(v).toISOString());
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
export const seriesKey = (r) => `${r.meter}|${r.account}|${r.bucket}`;

/** Sort and split rows into series; drops rows with no time. */
export function seriesOf(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!ms(r.t)) continue;
    const k = seriesKey(r);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  for (const list of by.values()) list.sort((a, b) => ms(a.t) - ms(b.t));
  return by;
}

const okRow = (r) => r.status === 'ok' && typeof r.remaining_pct === 'number' && Number.isFinite(r.remaining_pct);

function confidenceOf(ageMin, lastRemaining, hasRead) {
  if (!hasRead || ageMin == null) return 'blind';
  if (ageMin <= GOOD_MIN) return 'good';
  if (ageMin > BLIND_AFTER_H * 60) return 'blind';
  return lastRemaining <= 1 ? 'good' : 'stale';
}

/**
 * One series → { ends: [end-of-window records], open: current window or null, idle: [[from,to]], blind: [[from,to]],
 * flaps }. `now` closes a window whose stated reset has passed with no later read (as stale or blind).
 */
export function windowsOfSeries(list, { now = Date.now() } = {}) {
  const ends = [], idle = [], blind = [];
  let flaps = 0, cur = null, prevEnd = null, prev = null;
  const head = list[0] || {};
  const meter = head.meter;
  const open = (r, t, R) => ({ R, first_t: t, last_ok_t: t, last: r.remaining_pct, min: r.remaining_pct, floor: r.floor_pct || 0, reads: 1, sources: new Set([r.source]) });
  const close = (c, { nextT = null, basis, nextR = null }) => {
    // agy: a window that never left full was never opened; nothing was there to waste (its hours are idle).
    if (meter === 'agy' && c.min >= FULL_PCT) return;
    const scheduled = c.R != null && (nextT == null || nextT >= c.R);
    // An early reset seen after a gap: the next window's reported reset (open + 7 d) says when it opened, so the old
    // one had ended by then (never before its own last read).
    const nextOpen = nextR != null ? nextR - 7 * 24 * H : null;
    const end = scheduled ? c.R : nextOpen != null && nextOpen < nextT ? Math.max(nextOpen, c.last_ok_t) : nextT;
    const ageMin = (end - c.last_ok_t) / 60e3;
    const startReported = c.R != null ? c.R - 7 * 24 * H : null;
    let start = startReported ?? prevEnd ?? c.first_t;
    if (prevEnd != null && start < prevEnd) start = prevEnd;
    if (start > c.first_t) start = c.first_t;
    const conf = confidenceOf(ageMin, c.last, true);
    const days = (end - start) / (24 * H);
    // A capped login (agy-pools weeklyFloor, v3 #1536) leaves its floor unspent on purpose: that share is not waste.
    const unused = Math.max(0, c.last - (c.floor || 0));
    ends.push({
      meter, account: head.account, bucket: head.bucket,
      window_start: iso(start), window_end: iso(end), window_days: r1(days),
      stated_reset: iso(c.R), reset_kind: basis === 'bar-rise' ? 'bar-rise' : scheduled ? 'scheduled' : 'early',
      reset_basis: basis, reset_seen_at: iso(nextT),
      unused_pct: unused, unused_pm: meter === 'claude' ? 1 : 0.1, ...(c.floor ? { floor_pct: c.floor, left_pct: c.last } : {}),
      last_read_at: iso(c.last_ok_t), read_age_min: Math.round(ageMin),
      confidence: conf, reads: c.reads, sources: [...c.sources].sort(),
      unused_account_weeks: days > 0 ? Math.round((unused / 100) * (days / 7) * 1000) / 1000 : null,
    });
    prevEnd = end;
  };

  for (const r of list) {
    const t = ms(r.t);
    // Coverage between consecutive reads of this series.
    if (prev) {
      const pt = ms(prev.t);
      const gap = t - pt;
      if (gap > READ_GAP_H * H || !okRow(prev)) blind.push([pt, t]);
      else if (meter === 'agy' && okRow(r) && prev.remaining_pct >= FULL_PCT && r.remaining_pct >= FULL_PCT) idle.push([pt, t]);
    }
    prev = r;
    if (!okRow(r)) continue;
    const R = ms(r.resets_at);
    if (!cur) { cur = open(r, t, R); continue; }
    // The bar is a fallback only while the window has no reported reset (backfilled Claude rows), including the first
    // reported read after them.
    const barRise = meter === 'claude' && cur.R == null && r.remaining_pct - cur.last >= BAR_RISE && r.remaining_pct >= BAR_FRESH;
    if (barRise) {
      close(cur, { nextT: t, basis: 'bar-rise' });
      cur = open(r, t, R);
      continue;
    }
    if (R != null) {
      if (cur.R != null && R > cur.R + NEW_WINDOW_H * H) {
        close(cur, { nextT: t, basis: 'reported', nextR: R });
        cur = open(r, t, R);
        continue;
      }
      if (cur.R != null && R < cur.R - NEW_WINDOW_H * H) { flaps++; continue; }
      if (cur.R == null && meter === 'agy') {
        // From idle (no reset reported) to an opened window: the idle "window" is not a reset.
        if (cur.min >= FULL_PCT) { cur = open(r, t, R); continue; }
      }
      cur.R = R;
    } else if (meter === 'agy' && r.remaining_pct >= FULL_PCT && cur.min < FULL_PCT) {
      // agy reports no reset (1970) and is full: the open window ended and none has opened since.
      close(cur, { nextT: t, basis: 'reported' });
      cur = open(r, t, null);
      continue;
    }
    cur.last_ok_t = t; cur.last = r.remaining_pct; cur.min = Math.min(cur.min, r.remaining_pct); cur.floor = r.floor_pct || 0; cur.reads++; cur.sources.add(r.source);
  }
  // Blind since the last read up to now.
  if (prev && now - ms(prev.t) > READ_GAP_H * H) blind.push([ms(prev.t), now]);
  else if (prev && !okRow(prev)) blind.push([ms(prev.t), now]);
  let openWin = null;
  if (cur && cur.R != null && now > cur.R) close(cur, { nextT: null, basis: 'reported' });
  else if (cur) {
    openWin = { meter, account: head.account, bucket: head.bucket, stated_reset: iso(cur.R), remaining_pct: cur.last,
      last_read_at: iso(cur.last_ok_t), idle: meter === 'agy' && cur.min >= FULL_PCT };
  }
  return { ends, open: openWin, idle: merge(idle), blind: merge(blind), flaps };
}

function merge(iv) {
  const out = [];
  for (const [a, b] of iv.sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

const hoursIn = (iv, from, to) => iv.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0) / H;

/** All series → { ends, open, idle_h, blind_h } with idle/blind as intervals (ms) per series key. */
export function analyse(rows, { now = Date.now() } = {}) {
  const ends = [], open = [], idle = {}, blind = {};
  let flaps = 0;
  for (const [k, list] of seriesOf(rows)) {
    const w = windowsOfSeries(list, { now });
    ends.push(...w.ends);
    if (w.open) open.push(w.open);
    idle[k] = w.idle; blind[k] = w.blind; flaps += w.flaps;
  }
  ends.sort((a, b) => Date.parse(a.window_end) - Date.parse(b.window_end));
  return { ends, open, idle, blind, flaps };
}

/**
 * Fees → dollars per account-day per meter. fees: the private plan-fee file (sourcelibrary-ops
 * costs/subscription/plan-fees.json: claude_month_usd_per_account, agy_month_usd). The agy Claude-group bucket is part
 * of the same agy plan, so it gets no dollars of its own (they would count the fee twice).
 */
export function usdPerDay(fees, meter, bucket) {
  if (!fees) return null;
  if (meter === 'claude') return fees.claude_month_usd_per_account ? (fees.claude_month_usd_per_account * 12) / 365 : null;
  if (meter === 'agy' && bucket === 'gemini_week') return fees.agy_month_usd ? (fees.agy_month_usd * 12) / 365 : null;
  return null;
}

/** derek@sourcelibrary.org → derek@sourcelibrary (two accounts share a local part). */
const short = (a) => String(a || '').replace(/\.(com|org|net)$/, '');

/**
 * The week [from, to): per meter/account/bucket (headline buckets only), the GOOD windows summed (account-weeks and
 * dollars), stale and blind windows listed apart and never summed, agy idle hours with no window, blind hours.
 */
export function weekly(an, { from, to, fees = null }) {
  const inWeek = an.ends.filter((e) => { const t = Date.parse(e.window_end); return t >= from && t < to; });
  const groups = new Map();
  const g = (meter, account, bucket) => {
    const k = `${meter}|${account}|${bucket}`;
    if (!groups.has(k)) groups.set(k, { meter, account, bucket, good: [], not_summed: [], unused_account_weeks: 0, unused_usd: null, idle_h: 0, idle_usd: null, blind_h: 0 });
    return groups.get(k);
  };
  for (const e of inWeek) {
    if (!(HEADLINE_BUCKETS[e.meter] || []).includes(e.bucket)) continue;
    const x = g(e.meter, e.account, e.bucket);
    if (e.confidence === 'good') {
      x.good.push(e);
      x.unused_account_weeks += e.unused_account_weeks || 0;
    } else x.not_summed.push(e);
  }
  for (const [k, iv] of Object.entries(an.blind)) {
    const [meter, account, bucket] = k.split('|');
    if (!(HEADLINE_BUCKETS[meter] || []).includes(bucket)) continue;
    const h = hoursIn(iv, from, to);
    if (h > 0) g(meter, account, bucket).blind_h = r1(h);
  }
  for (const [k, iv] of Object.entries(an.idle)) {
    const [meter, account, bucket] = k.split('|');
    if (!(HEADLINE_BUCKETS[meter] || []).includes(bucket)) continue;
    const h = hoursIn(iv, from, to);
    if (h > 0) g(meter, account, bucket).idle_h = r1(h);
  }
  const rows = [...groups.values()].sort((a, b) => (a.meter + a.bucket + a.account).localeCompare(b.meter + b.bucket + b.account));
  for (const x of rows) {
    const d = usdPerDay(fees, x.meter, x.bucket);
    x.unused_account_weeks = Math.round(x.unused_account_weeks * 1000) / 1000;
    if (d != null) {
      // Cents per row; whole dollars only in the printed line, so rounding does not compound over accounts.
      x.unused_usd = Math.round(x.unused_account_weeks * 7 * d * 100) / 100;
      x.idle_usd = x.idle_h ? Math.round((x.idle_h / 24) * d * 100) / 100 : 0;
    }
  }
  const tot = (meter, bucket, f) => Math.round(rows.filter((x) => x.meter === meter && x.bucket === bucket).reduce((s, x) => s + (x[f] || 0), 0) * 1000) / 1000;
  const totals = {
    claude: { unused_account_weeks: tot('claude', 'weekly_all:all', 'unused_account_weeks'), unused_usd: fees ? tot('claude', 'weekly_all:all', 'unused_usd') : null },
    agy_gemini: { unused_account_weeks: tot('agy', 'gemini_week', 'unused_account_weeks'), unused_usd: fees ? tot('agy', 'gemini_week', 'unused_usd') : null,
      idle_h: r1(tot('agy', 'gemini_week', 'idle_h')), idle_usd: fees ? tot('agy', 'gemini_week', 'idle_usd') : null },
    agy_claude: { unused_account_weeks: tot('agy', 'claude_week', 'unused_account_weeks') },
  };
  return { from: iso(from), to: iso(to), rows, totals, line: weeklyLine(rows, totals, { from, to, fees }) };
}

const pct = (e) => `${Math.round(e.unused_pct)}%${e.meter === 'claude' ? '±1' : ''}`;
const day = (s) => s.slice(5, 10);
const usd = (v) => (v == null ? '' : ` ($${Math.round(v).toLocaleString('en-US')})`);

/** One text block: the summed (good) figures first, then what is NOT summed and why. */
export function weeklyLine(rows, totals, { from, to, fees }) {
  const L = [];
  L.push(`Unused subscription capacity, ${iso(from).slice(0, 10)} to ${iso(to).slice(0, 10)} (windows that reset in the week; summed only where the last read was ≤${GOOD_MIN} min before the reset or the allowance was spent):`);
  const part = (meter, bucket, label, unit) => {
    const xs = rows.filter((x) => x.meter === meter && x.bucket === bucket);
    if (!xs.length) return;
    const t = totals[meter === 'claude' ? 'claude' : bucket === 'gemini_week' ? 'agy_gemini' : 'agy_claude'];
    const each = xs.filter((x) => x.good.length).map((x) => `${short(x.account)} ${x.good.map((e) => `${pct(e)} (${day(e.window_end)})`).join(', ')}`);
    L.push(`- ${label}: ${t.unused_account_weeks} ${unit}${usd(t.unused_usd)}${each.length ? ` — ${each.join('; ')}` : ' — no window measured well enough to sum'}`);
  };
  part('claude', 'weekly_all:all', 'Claude (weekly, all models)', 'account-weeks unused');
  part('agy', 'gemini_week', 'agy Gemini', 'plan-weeks unused');
  part('agy', 'claude_week', 'agy Claude group (same plan, no extra fee)', 'plan-weeks unused');
  const idle = rows.filter((x) => x.meter === 'agy' && x.bucket === 'gemini_week' && x.idle_h > 0);
  if (idle.length) L.push(`- agy Gemini idle with no window open: ${idle.map((x) => `${short(x.account)} ${Math.round(x.idle_h)} h`).join(', ')}${usd(totals.agy_gemini.idle_usd)}`);
  const ns = rows.flatMap((x) => x.not_summed);
  if (ns.length) L.push(`- NOT summed (${ns.length}): ${ns.map((e) => `${e.meter === 'agy' ? 'agy ' : ''}${short(e.account)}${e.bucket === 'claude_week' ? ' Claude-group' : ''} ${e.confidence} ≤${pct(e)} (${day(e.window_end)}, last read ${fmtAge(e.read_age_min)} before)`).join('; ')}`);
  const bl = rows.filter((x) => x.blind_h >= 1);
  if (bl.length) L.push(`- Meter blind (no read): ${bl.map((x) => `${x.meter === 'agy' ? `agy ${x.bucket === 'claude_week' ? 'Claude-group ' : ''}` : ''}${short(x.account)} ${Math.round(x.blind_h)} h`).join(', ')}`);
  if (!fees) L.push('- Dollars not shown: plan-fee file not found.');
  return L.join('\n');
}

const fmtAge = (m) => (m == null ? '?' : m < 90 ? `${m} min` : `${Math.round(m / 60)} h`);

// ── row builders (recorder and backfill) ──

/** climits latest.json → rows (ok rows per weekly limit; a failed account → one blind row per known bucket). */
export function rowsFromClimitsLatest(latest, { source = 'box', now = Date.now(), staleMin = 15 } = {}) {
  const out = [];
  const pollerStale = !ms(latest?.checked_at) || now - ms(latest.checked_at) > staleMin * 60e3;
  for (const a of latest?.accounts || []) {
    const t = a.checked_at || latest.checked_at;
    if (pollerStale || !a.ok) {
      out.push({ t: iso(now), meter: 'claude', account: a.email, bucket: 'weekly_all:all', remaining_pct: null, resets_at: null,
        status: 'blind', source, err: pollerStale ? `climits latest.json not refreshed since ${latest?.checked_at}` : String(a.error || 'read failed').slice(0, 160) });
      continue;
    }
    for (const l of a.limits || []) {
      if (!String(l.key || '').startsWith('weekly')) continue;
      out.push({ t, meter: 'claude', account: a.email, bucket: l.key,
        remaining_pct: typeof l.percent === 'number' ? 100 - l.percent : null, resets_at: l.resets_at || null,
        status: typeof l.percent === 'number' ? 'ok' : 'blind', source, ...(a.via ? { via: a.via } : {}) });
    }
  }
  return out;
}

/** An old climits history.jsonl row ({t, email, limits}) → rows without a reset (bar-rise fallback applies). */
export function rowsFromClimitsHistory(h, { source }) {
  return Object.entries(h.limits || {}).filter(([k]) => k.startsWith('weekly')).map(([k, used]) => ({
    t: h.t, meter: 'claude', account: h.email, bucket: k, remaining_pct: typeof used === 'number' ? 100 - used : null,
    resets_at: null, status: typeof used === 'number' ? 'ok' : 'blind', source,
  }));
}

/**
 * Which Google account each agy login dir holds, oldest holder first (climits AGY_POOL_ACCOUNTS; JOB-HOSTS.md "agy
 * accounts"). A login dir can change hands: `until` is when a holder's login was replaced. The default login was
 * dereklomas@ until 2026-12-01 23:51Z, when the new Ultra account dereklomasme@ took it and dereklomas@ moved to
 * .agy-derek (#1536). A table without dates filed the new account's readings under dereklomas@, and the report read
 * the later reset time as a week that ended with 71% unused (#1540). Every dir in agy-pools POOL_HOMES needs a row
 * here (tests/unit/subscription-waste.test.ts).
 */
export const AGY_ACCOUNT_HISTORY = Object.freeze({
  default: [{ account: 'account@example.com', until: '2026-12-01T23:51:00Z' }, { account: 'account@example.com' }],
  '.agy-james': [{ account: 'account@example.com' }],
  '.agy-milo': [{ account: 'account@example.com' }],
  '.agy-derek': [{ account: 'account@example.com' }],
});
/** Today's holder of each login dir. */
export const AGY_ACCOUNTS = Object.freeze(Object.fromEntries(Object.entries(AGY_ACCOUNT_HISTORY).map(([pool, h]) => [pool, h.at(-1).account])));
/** The account a login dir held at time `t` (ISO string or ms; an unreadable time means now), or null for an unknown dir. */
export function agyAccountAt(pool, t) {
  const at = typeof t === 'number' ? t : (ms(t) ?? Date.now());
  const holders = AGY_ACCOUNT_HISTORY[pool];
  return holders ? (holders.find((h) => !h.until || at < Date.parse(h.until)) ?? holders.at(-1)).account : null;
}
const agyAccount = (pool, account, t) => agyAccountAt(pool, t) || (account && !account.endsWith('@') ? account : null) || `${pool}`;
const resetOrNull = (s) => (ms(s) ? s : null);

/**
 * An agy history row ({t, pools:[{pool, account, weekly, weekly_reset, claude?, generated_at}]}) → rows. The read time
 * is the pool's generated_at (when /quota was asked), not when the snapshot was copied; null weekly → blind.
 */
export function rowsFromAgyHistory(h, { source }) {
  const out = [];
  for (const p of h.pools || []) {
    const t = p.generated_at || h.t;
    const account = agyAccount(p.pool, p.account, t);
    const w = typeof p.weekly === 'number' ? p.weekly : null;
    out.push({ t, meter: 'agy', account, bucket: 'gemini_week', remaining_pct: w == null ? null : Math.round(w * 1000) / 10,
      resets_at: resetOrNull(p.weekly_reset), status: w == null ? 'blind' : 'ok', source });
    const c = p.claude;
    if (c && typeof c.weekly === 'number') {
      out.push({ t, meter: 'agy', account, bucket: 'claude_week', remaining_pct: Math.round(c.weekly * 1000) / 10,
        resets_at: resetOrNull(c.weeklyReset), status: 'ok', source });
    }
  }
  return out;
}

/** One /quota read of one home (agy-pools parseQuota shape, or null) → rows. */
export function rowsFromQuota(q, { t, pool, source = 'box', err = null, floorPct = 0 }) {
  const fl = floorPct ? { floor_pct: floorPct } : {};
  const account = agyAccount(pool, null, t);
  if (!q) {
    return ['gemini_week', 'claude_week'].map((bucket) => ({ t, meter: 'agy', account, bucket, remaining_pct: null, resets_at: null, status: 'blind', source, pool, err: err || 'unreadable /quota reply' }));
  }
  const rows = [{ t, meter: 'agy', account, bucket: 'gemini_week', remaining_pct: Math.round(q.weekly * 1000) / 10, resets_at: resetOrNull(q.weeklyReset), status: 'ok', source, pool, ...fl }];
  if (q.claude && typeof q.claude.weekly === 'number') {
    rows.push({ t, meter: 'agy', account, bucket: 'claude_week', remaining_pct: Math.round(q.claude.weekly * 1000) / 10, resets_at: resetOrNull(q.claude.weeklyReset), status: 'ok', source, pool, ...fl });
  } else rows.push({ t, meter: 'agy', account, bucket: 'claude_week', remaining_pct: null, resets_at: null, status: 'blind', source, pool, err: 'no Claude-group bucket in reply' });
  return rows;
}

/**
 * The #1476 tell: two homes that return the same in-window reset to the second are one account read twice (a reader
 * that set AGY_HOME on the real binary reads root's login for every pool). Marks every such row blind.
 */
export function markSameAccountReads(rows) {
  const seen = new Map();
  for (const r of rows) {
    if (r.meter !== 'agy' || r.bucket !== 'gemini_week' || r.status !== 'ok' || !r.resets_at || r.remaining_pct >= FULL_PCT) continue;
    const k = r.resets_at;
    if (!seen.has(k)) seen.set(k, []);
    seen.get(k).push(r);
  }
  const bad = new Set();
  for (const list of seen.values()) if (new Set(list.map((r) => r.account)).size > 1) for (const r of list) bad.add(r.account);
  return rows.map((r) => (r.meter === 'agy' && bad.has(r.account) && r.status === 'ok'
    ? { ...r, status: 'blind', err: 'same reset as another home: one account read twice? (#1476)', remaining_seen: r.remaining_pct, remaining_pct: null }
    : r));
}
