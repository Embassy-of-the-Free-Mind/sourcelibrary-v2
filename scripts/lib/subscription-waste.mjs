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

// ── looking forward: what each Claude week will leave unused at the present pace (v3 #1488, 2026-12-12) ──
//
// Derek, 2026-12-12: "more awareness and more capacity to spend last minute". The records above look back; this looks
// ahead, one line per account: % left, hours to reset, recent pace, the forecast unused at reset beyond his reserve
// (#1952: the last 10% of a week is his), and the translation work lined up for the last-hour lane (#1950).

/** Derek's reserve: the last 10% of each week is his to release (#1952); unused inside it is not a loss. */
export const RESERVE_PCT = 10;
/** Alert when an account inside ALERT_STAGES_H[0] hours of its reset is forecast to lose more than this past the reserve. */
export const ALERT_LOSS_PTS = 15;
/** The two alerts per account per week: at 72 h, and at 24 h if still true. */
export const ALERT_STAGES_H = Object.freeze([72, 24]);
/** Pace = points used over the last PACE_LOOKBACK_H hours of the window (whole-point meter: a day is too short). */
export const PACE_LOOKBACK_H = 48;
/** Under this much reading in the window, the pace is unknown (said, never guessed). */
export const PACE_MIN_SPAN_H = 6;
/** A reading older than this is stale: the line says so and no alert is sent on it. */
export const STALE_READ_H = 3;

/**
 * Every Claude login Source Library pays for, with the short label the public topic may carry (climits' own labels)
 * and its plan. A Max 5x week is a quarter of a 20x week, so its points weigh 0.25 when losses are added or compared
 * with ALERT_LOSS_PTS (Derek's brief: "do not weigh its points like the 20x accounts"). `box: null` = no box holds the
 * login (security@, ops DECIDED 2026-12-08), so no box lane can spend it. An account here that the recorder has no
 * reading for is reported NOT MEASURED, never left out.
 */
export const CLAUDE_ACCOUNTS = Object.freeze([
  { account: 'team@sourcelibrary.org', label: 'SLt', plan: 'max20', weight: 1, box: 'l7a' },
  { account: 'account@example.com', label: 'GM', plan: 'max20', weight: 1, box: 'laptop' },
  { account: 'account@example.com', label: 'PP', plan: 'max20', weight: 1, box: 'cloudlayer' },
  { account: 'derek@sourcelibrary.org', label: 'SLd', plan: 'max20', weight: 1, box: 'gex45' },
  { account: 'account@example.com', label: 'ML', plan: 'max20', weight: 1, box: 'main' },
  { account: 'security@sourcelibrary.org', label: 'SEC', plan: 'max5', weight: 0.25, box: null },
]);
const accountInfo = (account) => CLAUDE_ACCOUNTS.find((a) => a.account === String(account).toLowerCase())
  // An account not in the table: two letters only, since the label goes to a topic that is not private.
  ?? { account, label: `new:${String(account).slice(0, 2)}`, plan: 'unknown', weight: 1, box: undefined };

const CLAUDE_WEEK = 'weekly_all:all';

/**
 * One account's forward line from its ok weekly_all rows (sorted by time, any windows), as of `now`.
 * Only rows read at or before `now` count (the replay asks the same question at past hours).
 */
export function forecastOf(list, { now = Date.now(), reserve = RESERVE_PCT } = {}) {
  let i = list.length - 1;
  while (i >= 0 && !(okRow(list[i]) && ms(list[i].t) <= now)) i--;
  if (i < 0) return { status: 'not-measured' };
  const last = list[i];
  const R = ms(last.resets_at);
  const read_age_h = (now - ms(last.t)) / H;
  if (R == null) return { status: 'no-reset', left_pct: last.remaining_pct, read_at: last.t, read_age_h: r1(read_age_h) };
  const hours_left = (R - now) / H;
  if (hours_left <= 0) return { status: 'reset-passed', resets_at: iso(R), read_at: last.t, read_age_h: r1(read_age_h) };
  // The anchor: the earliest ok read of THIS window inside the lookback.
  let anchor = last;
  for (let j = i - 1; j >= 0; j--) {
    const r = list[j];
    if (!okRow(r)) continue;
    const t = ms(r.t);
    if (ms(last.t) - t > PACE_LOOKBACK_H * H) break;
    const Rj = ms(r.resets_at);
    if (Rj != null && Math.abs(Rj - R) > NEW_WINDOW_H * H) break;
    anchor = r;
  }
  const span_h = (ms(last.t) - ms(anchor.t)) / H;
  const pace = span_h >= PACE_MIN_SPAN_H ? Math.max(0, (anchor.remaining_pct - last.remaining_pct) / span_h) : null;
  const left = last.remaining_pct;
  const forecast_left = Math.max(0, left - (pace ?? 0) * hours_left);
  return {
    status: read_age_h > STALE_READ_H ? 'stale' : 'ok',
    used_pct: r1(100 - left), left_pct: r1(left), resets_at: iso(R), hours_left: r1(hours_left),
    pace_pct_per_day: pace == null ? null : r1(pace * 24), pace_span_h: r1(span_h),
    forecast_left_pct: r1(forecast_left), forecast_lost_pct: r1(Math.max(0, forecast_left - reserve)),
    read_at: last.t, read_age_h: r1(read_age_h),
  };
}

/** Which alert stage is due for a forward line (72, 24 or null). An unknown pace or a stale read is never alerted on. */
export function alertStageOf(f, { weight = 1, lossPts = ALERT_LOSS_PTS } = {}) {
  if (!f || f.status !== 'ok' || f.pace_pct_per_day == null) return null;
  if ((f.forecast_lost_pct || 0) * weight <= lossPts) return null;
  const due = ALERT_STAGES_H.filter((h) => f.hours_left <= h);
  return due.length ? Math.min(...due) : null;
}

/**
 * The alerts to send now, given what was already sent. sent: { [account|reset-day]: [stages] }. A stage is sent once;
 * the 24 h stage covers the 72 h one when both are due (a single message), so a week gets at most two.
 * Returns { send: [{ key, stage, line }], sent } (sent updated).
 */
export function alertsDue(lines, sent = {}, { now = Date.now() } = {}) {
  const next = JSON.parse(JSON.stringify(sent || {}));
  const send = [];
  for (const l of lines) {
    if (!l.alert_stage) continue;
    // The meter's reset time drifts by seconds to minutes between reads: the same week is any key of this account
    // within NEW_WINDOW_H of it (as the records treat a reset), never a new week because the hour changed.
    const R = Date.parse(l.resets_at);
    const key = Object.keys(next).find((k) => k.split('|')[0] === l.account && Math.abs(Date.parse(k.split('|')[1]) - R) <= NEW_WINDOW_H * H)
      ?? `${l.account}|${new Date(R).toISOString()}`;
    const had = next[key] || [];
    if (had.includes(l.alert_stage) || had.some((s) => s < l.alert_stage)) continue;
    next[key] = [...had, l.alert_stage, ...ALERT_STAGES_H.filter((h) => h > l.alert_stage && !had.includes(h))];
    send.push({ key, stage: l.alert_stage, line: l });
  }
  // Forget weeks more than 10 days past their reset.
  for (const k of Object.keys(next)) { const R = Date.parse(k.split('|')[1]); if (!Number.isFinite(R) || now - R > 10 * 24 * H) delete next[k]; }
  return { send, sent: next };
}

/**
 * Why the week will go unused, in Derek's words: the first that holds.
 * ctx: { translate_pages, worklist_age_h, last_hour: { line } | null }.
 */
export function causeOf(l, ctx = {}) {
  if (l.box === null) return 'no box holds this login, so no lane can spend it';
  if (ctx.translate_pages == null) return 'translation work list unreadable';
  if (ctx.worklist_age_h != null && ctx.worklist_age_h > 36) return `translation work list is stale (${Math.round(ctx.worklist_age_h)} h old)`;
  if (!ctx.translate_pages) return 'no translation work lined up';
  if (l.used_pct >= 90 - 0.5) return 'at the 90% box cap; the rest is the reserve';
  return `work is lined up but the lanes run below pace (${l.pace_pct_per_day ?? '?'} pts/day)`;
}

/** What happens next without anyone acting. */
export function doingOf(l, ctx = {}) {
  if (l.box === null) return 'nothing runs on it; only a laptop session can spend it';
  const pages = ctx.translate_pages ? `${Number(ctx.translate_pages).toLocaleString('en-US')} pages lined up` : 'nothing lined up';
  return `the last-hour lane (#1950) spends the final hour (${pages}); drain-week.sh on <account> releases the reserve (#1952)`;
}

const hrs = (h) => (h == null ? '?' : h >= 48 ? `${r1(h / 24)}d` : `${Math.round(h)}h`);
const whenZ = (s) => { const d = new Date(s); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${String(d.getUTCHours()).padStart(2, '0')}Z`; };

/**
 * Every known account's forward line. rows: history rows (any meters); known: extra account emails climits reads
 * (main's poll and the laptop's share); ctx: causeOf's. Lines carry labels only, never addresses, in `text`.
 */
export function forwardLines(rows, { now = Date.now(), known = [], ctx = {} } = {}) {
  return forwardLinesOf(claudeWeekSeries(rows), { now, known, ctx });
}

/** Claude weekly_all rows by account (lower case), sorted by read time. */
export function claudeWeekSeries(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.meter !== 'claude' || r.bucket !== CLAUDE_WEEK || !ms(r.t)) continue;
    const a = String(r.account).toLowerCase();
    if (!by.has(a)) by.set(a, []);
    by.get(a).push(r);
  }
  for (const list of by.values()) list.sort((a, b) => ms(a.t) - ms(b.t));
  return by;
}

/** forwardLines over series already grouped by claudeWeekSeries (the replay builds them once). */
export function forwardLinesOf(by, { now = Date.now(), known = [], ctx = {} } = {}) {
  const accounts = [...new Set([...CLAUDE_ACCOUNTS.map((a) => a.account), ...known.map((k) => String(k).toLowerCase()), ...by.keys()])];
  const lines = accounts.map((account) => {
    const info = accountInfo(account);
    const f = forecastOf(by.get(account) || [], { now });
    const l = { account, label: info.label, plan: info.plan, weight: info.weight, box: info.box, ...f };
    l.alert_stage = alertStageOf(l, { weight: info.weight });
    l.lost_20x_pts = l.forecast_lost_pct == null ? null : r1(l.forecast_lost_pct * info.weight);
    l.text = forwardText(l, ctx);
    if (l.alert_stage) { l.cause = causeOf(l, ctx); l.doing = doingOf(l, ctx); }
    return l;
  });
  const order = { ok: 0, stale: 1, 'no-reset': 2, 'reset-passed': 2, 'not-measured': 3 };
  lines.sort((a, b) => (order[a.status] - order[b.status]) || ((a.hours_left ?? 1e9) - (b.hours_left ?? 1e9)));
  return lines;
}

/** One account in one phone-width line. */
export function forwardText(l, ctx = {}) {
  const plan = l.plan === 'max5' ? ' (5x)' : '';
  if (l.status === 'not-measured') return `${l.label}${plan} NOT MEASURED: no reading in the meter history${l.box === null ? '; no box holds its login' : ''}`;
  if (l.status === 'no-reset') return `${l.label}${plan} ${Math.round(l.left_pct)}% left, reset time unknown (read ${hrs(l.read_age_h)} ago)`;
  if (l.status === 'reset-passed') return `${l.label}${plan} reset at ${whenZ(l.resets_at)}, no reading since (read ${hrs(l.read_age_h)} ago)`;
  const pace = l.pace_pct_per_day == null ? 'pace unknown (under 6 h read)' : `pace ${l.pace_pct_per_day}/day`;
  const lost = l.pace_pct_per_day == null ? `${Math.round(l.left_pct)} left if idle` : l.forecast_lost_pct > 0
    ? `~${Math.round(l.forecast_lost_pct)} pts lost past the reserve${l.weight !== 1 ? ` (=${l.lost_20x_pts} of a 20x)` : ''}`
    : 'on course';
  return `${l.label}${plan} ${Math.round(l.left_pct)}% left, resets ${whenZ(l.resets_at)} (${hrs(l.hours_left)}), ${pace} → ${lost}${l.status === 'stale' ? ` [STALE: read ${hrs(l.read_age_h)} ago]` : ''}`;
}

/** The block for situation, the brief and the waste report: a head line, then one line per account. */
export function forwardBlock(lines, ctx = {}) {
  const lost = lines.filter((l) => l.status === 'ok' && l.pace_pct_per_day != null && (l.lost_20x_pts || 0) > 0);
  const sum = lost.reduce((s, l) => s + l.lost_20x_pts, 0);
  const nm = lines.filter((l) => l.status === 'not-measured').map((l) => l.label);
  const work = ctx.translate_pages == null ? 'translation lined up: unreadable'
    : `translation lined up: ${Number(ctx.translate_pages).toLocaleString('en-US')} pages${ctx.worklist_age_h != null ? ` (list ${Math.round(ctx.worklist_age_h)} h old)` : ''}`;
  const head = `Claude weeks ahead: ${lost.length ? `~${r1(sum / 100)} account-weeks forecast lost past the ${RESERVE_PCT}% reserve (${lost.map((l) => l.label).join(', ')})` : 'none forecast lost past the reserve'}${nm.length ? `; NOT MEASURED: ${nm.join(', ')}` : ''}; ${work}`;
  return [head, ...lines.map((l) => `  ${l.text}`)].join('\n');
}

/** The phone alert for one account (labels only: the topic is not private). */
export function alertMessage(a, { test = false } = {}) {
  const l = a.line;
  const title = `${test ? 'TEST ' : ''}Claude ${l.label}: ~${Math.round(l.forecast_lost_pct)} pts of the week will go unused (${a.stage} h alert)`;
  const body = [
    `${l.label}${l.plan === 'max5' ? ' (Max 5x)' : ''}: ${Math.round(l.left_pct)}% left, resets ${whenZ(l.resets_at)} in ${hrs(l.hours_left)}; pace ${l.pace_pct_per_day}/day over the last ${hrs(l.pace_span_h)}.`,
    `Forecast: ${Math.round(l.forecast_left_pct)}% unused at reset, ${Math.round(l.forecast_lost_pct)} past your ${RESERVE_PCT}% reserve.`,
    `Cause: ${l.cause}.`,
    `Being done: ${l.doing}.`,
    test ? 'TEST of the expiry alert (v3 #1488): nothing to do.' : 'At most two of these per account per week (72 h, 24 h). v3 #1488',
  ].join('\n');
  return { title, body };
}

/**
 * Replay the alert rule over stored history: step through [from, to) every `stepH` hours, build the forward lines
 * from the rows read by then, send what alertsDue would have sent, and set each alert beside what the window actually
 * left (analyse's end-of-window records). Rows with no reported reset (the backfill) take the reset the records found
 * (a week's reset time is fixed in advance, so this is knowable, not hindsight).
 */
export function replayAlerts(rows, { from, to, stepH = 1 } = {}) {
  const claude = rows.filter((r) => r.meter === 'claude' && r.bucket === CLAUDE_WEEK);
  const ends = analyse(claude, { now: to }).ends;
  const endsBy = new Map();
  for (const e of ends) { const a = String(e.account).toLowerCase(); if (!endsBy.has(a)) endsBy.set(a, []); endsBy.get(a).push(e); }
  const filled = claude.map((r) => {
    if (r.resets_at || !okRow(r)) return r;
    const e = (endsBy.get(String(r.account).toLowerCase()) || []).find((x) => Date.parse(x.window_end) > ms(r.t));
    return e ? { ...r, resets_at: e.window_end, resets_inferred: true } : r;
  });
  let sent = {};
  const fired = [];
  const by = claudeWeekSeries(filled);
  for (let t = from; t < to; t += stepH * H) {
    const lines = forwardLinesOf(by, { now: t, known: [] }).filter((l) => l.status !== 'not-measured');
    const d = alertsDue(lines, sent, { now: t });
    sent = d.sent;
    for (const a of d.send) fired.push({ at: iso(t), account: a.line.account, label: a.line.label, stage: a.stage, resets_at: a.line.resets_at, forecast_lost_pct: a.line.forecast_lost_pct, left_pct: a.line.left_pct, pace_pct_per_day: a.line.pace_pct_per_day });
  }
  // Each window that ended in [from, to): what it left, and whether an alert came before it.
  const windows = ends.filter((e) => { const x = Date.parse(e.window_end); return x >= from && x < to; }).map((e) => {
    const end = Date.parse(e.window_end);
    const al = fired.filter((f) => f.account === String(e.account).toLowerCase() && Math.abs(Date.parse(f.resets_at) - end) <= NEW_WINDOW_H * H);
    return { account: e.account, label: accountInfo(e.account).label, window_end: e.window_end, unused_pct: e.unused_pct, lost_pct: Math.max(0, e.unused_pct - RESERVE_PCT), confidence: e.confidence, alerts: al.map((f) => `${f.stage}h@${f.at.slice(5, 13)}`) };
  });
  return { from: iso(from), to: iso(to), fired, windows };
}
