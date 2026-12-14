#!/usr/bin/env node
/**
 * Daily snapshot: the library's progress for Derek's phone, once a day (08:00Z, ntfy, priority low).
 *
 * Who reads it: Derek, once a day, to see the library grow and to notice when it stops (v3#1657). A wrong figure
 * costs more than a missing one, so every line below was checked against a second count on 2026-12-03 (the table is
 * on PR for #1657), and a source that cannot be read prints as "not read", never as 0.
 *
 * The message, in order:
 *   1. Headline (the notification preview): yesterday, one UTC calendar day, the window the morning brief uses:
 *      books that became Complete, pages OCR'd, pages translated.
 *      - Complete: the change between the last two daily reader-state counts (ops_reports reader-states:<day>, v3#461),
 *        put on the day the work was done, as completeSeries() and the brief do.
 *      - Pages: the corpus report's per-day rows (ops_reports pipeline-now:corpus, the brief's source), summed over
 *        lanes; when that report does not yet cover all of yesterday, a direct count over the indexed
 *        ocr.updated_at / translation.updated_at for the same day. Both count every page whose text was written that
 *        day: first reads AND re-reads.
 *   2. The library today: live books (visible && pages_count > 0) by reader state, with the change since the
 *      previous count beside each; then the pages of the live books with each share; then the whole catalogue as one
 *      line that says what each part is.
 *   3. Readers: yesterday's signups (users.createdAt), how many have a verified email, and the account total.
 *   4. Money: metered Gemini spend for yesterday and the month so far, from the spend check's own daily rows
 *      (ops_reports spend-daily-<day>, checks.ledger.paid_usd: both gemini_usage stores, scripts/audit/spend-daily.mjs).
 *   5. Four more questions (v3#1683), at most one line each, every figure beside its 7-day average (the seven days
 *      before the one shown), each checked against a second count on 2026-12-03 (the table is on the PR for #1683):
 *      - Did people read it? Likely people and their page views yesterday (system_config.metrics_snapshot
 *        series.likelyDaily: the likely-human rule (LIKELY_HUMAN_METHOD) of scripts/lib/likely-human.mjs, written 05:45 by
 *        snapshot-metrics.mjs; read only when written after yesterday ended). A fingerprint is a browser on a network
 *        on one day, not a person. Then the three books with the most likely people yesterday, by a direct query over
 *        yesterday's analytics_pageviews with the same rule (~18K rows, indexed on timestamp).
 *      - Are readers' requests answered? Open feedback rows by the #1286 states (routed, waiting on Derek, new,
 *        untriaged; scripts/audit/feedback-untriaged.mjs, which reads the issue links with gh), rows closed yesterday
 *        (addressed_at) and how many of them were declined, and the age of the oldest open row. Counts only: never a
 *        reader's words, name or address.
 *      - Is the text good? The fixed 90-page panel scored against its AI-consensus key (ops_reports
 *        quality-history-<today>, served_text_stored, written 06:30 by the quality dashboard): pages that failed
 *        (empty, refused, or over 30 % character error) and the median error per stratum. Today's row, because it is
 *        a reading of the text as served this morning; "no panel check on <today>" when it is missing.
 *      - Can it keep going? Days of OCR ready: pages to OCR in live books that are not held (ops_reports
 *        pipeline-next-<today>, the rows pipeline-runway.mjs prices), divided by the pages OCR'd per day over the days
 *        of the last seven that the corpus report covers; then subscription use this week: the mean
 *        of the Claude accounts' weekly percent (ops_reports claude-limits:latest) and of the agy pools' (the freshest
 *        pipeline-now:<box> reading of each pool), each beside how much of its week has gone, because a weekly
 *        percent only rises until its reset.
 *   6. Not fine, only when something is not: failed crons (cron_runs, with the issue that owns each), site checks
 *      under 100 %, a DB grade other than healthy, a spend check that did not PASS, any source that could not be read,
 *      and the FRONT DOOR line when one of its three figures is out of range for yesterday (frontDoorOutOfRange()):
 *        - the share of beacon page views that are likely people (likelyDaily likelyPageviews / pageviews) is more
 *          than 0.15 below its median of the 14 days before (a fleet that runs JavaScript lowers it: 0.43 on
 *          2026-11-19, 0.92 on 2026-12-01);
 *        - 5xx answered to visitors at the edge (ops_reports edge-cache-<day> x5.requests) is over 3x its 14-day
 *          median and at least 1,000 (25K to 71K on the bad days of 2026-11-16..24; 166 to 2,236 on ordinary ones);
 *        - error reports from readers' browsers classed human (application_errors, traffic_class: 'human', by _id
 *          time) are over 3x their 14-day median and at least 500; judged only once 7 of the 14 days have such rows
 *          (the class was first written on 2026-11-24).
 *
 * Left out (v3#1683, named on the PR): days of translation ready (the stored queue counts pages not yet OCR'd and
 * did not agree with a direct count, 544,020 against 662,570); "pages withheld" (no stored report holds it; the only count walks 761K withheld
 * pages); a share of edge requests that are people (no edge instrument separates people: the `browser` class carries
 * fleets in stock browsers); visitor-cast (its report has not been written since 2026-11-13).
 *
 * Removed on 2026-12-03 (#1657): the Gemini line and "Batch jobs (24h)" summed batch_jobs, which has had no row since
 * 2026-11-11 (RETIRED_SOURCES); "Book records ... (hidden ones included)" was analytics_usage.canon.total_books, the
 * records WITH a page count (573K of 601K), and its Coverage % divided by 88M manifest leaves of catalogue records
 * nobody has fetched; needs_attention (no book entered it in 30 days); stale translations and DB timings (no
 * trend, nothing to act on here); "Archive failures (24h)" (counts every page with a failed fetch attempt, most of
 * them archived minutes later on a retry: not broken images); "the homepage figure" (the homepage counts at 05:15,
 * this at 07:00: they differ by a few books).
 *
 * Usage:
 *   node scripts/workers/daily-health-snapshot.mjs            # print + push
 *   node scripts/workers/daily-health-snapshot.mjs --dry-run  # print only (still counts reader states, stores nothing)
 *
 * Crontab (main, scripts/workers/crontab.production):
 *   0 8 * * * cd /root/sourcelibrary && bash -c "set -a; source .env.production.local; set +a; node scripts/workers/daily-health-snapshot.mjs" >> /var/log/sourcelibrary/daily-snapshot.log 2>&1
 */

import { MongoClient } from 'mongodb';
import { ntfyFetch, ntfyUrl } from '../lib/ntfy-send.mjs';
import { readerStatesToday, readerStatesId, READER_STATES, READER_STATE_LABELS } from '../lib/reader-state.mjs';
import { NOT_ACQUIRED_HOLD_REASONS } from '../lib/hold-reasons.mjs';
import { CRAWLER_UA, LIKELY_HUMAN_METHOD, fingerprintSignals, isLikely } from '../lib/likely-human.mjs';
import { poolWindowFilter } from '../lib/suspected-pool.mjs';
import { bookAction, bookResolver } from '../lib/standard-metrics.mjs';

/**
 * Collections this message must not read: their writer has stopped, so a section fed by one prints the same figure
 * for ever (the Gemini line read $0.00 from 2026-11-11 to 2026-12-03 while the spend check showed $8 to $50 a day).
 * Pinned by tests/unit/daily-health-snapshot.test.ts.
 */
export const RETIRED_SOURCES = Object.freeze({
  batch_jobs: 'no row since 2026-11-11: the Gemini Batch recipe was retired; spend is in ops_reports spend-daily-<day>',
});

/**
 * The issue that owns a cron when it fails, so "not fine" names someone. A cron missing here prints "no owner issue";
 * add it when one is filed.
 */
export const CRON_OWNERS = Object.freeze({
  // Fails since 2026-12-01: it reads page masters straight from R2 (downloadFromR2), and masters began leaving R2.
  'display-backfill': '#1637',
});

const DAY_MS = 864e5;
const n0 = (n) => (n == null || Number.isNaN(Number(n)) ? '?' : Number(n).toLocaleString('en-US'));
const signed = (n) => (n == null ? '' : n > 0 ? `+${n0(n)}` : n < 0 ? `−${n0(-n)}` : '0');
const share = (a, b) => (a != null && b ? `${Math.round((a / b) * 100)}%` : '?');
const usd = (n) => (n == null ? '?' : `$${Number(n).toFixed(2)}`);
const md = (day) => String(day).slice(5);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The UTC day before `today` (YYYY-MM-DD). */
export const dayBefore = (today) => new Date(Date.parse(`${today}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

/** Pages per day from the corpus report's rows, for `day`, only when the report was written after that day ended. */
export function corpusPagesOn(corpus, day) {
  if (!corpus?.generated_at) return null;
  const gen = String(corpus.generated_at instanceof Date ? corpus.generated_at.toISOString() : corpus.generated_at).slice(0, 10);
  if (gen <= day) return null; // the report's own day is partial
  const sum = (rows) => (Array.isArray(rows) ? rows.filter((r) => r.day === day).reduce((a, r) => a + (r.pages || 0), 0) : null);
  const ocr = sum(corpus.ocr_per_day), translated = sum(corpus.translated_per_day);
  return ocr == null || translated == null ? null : { ocr, translated };
}

/** Month so far from spend-daily rows: the rows of `day`'s month up to and including `day`. */
export function monthToDate(rows, day) {
  const month = day.slice(0, 7);
  const inMonth = (rows ?? []).filter((r) => r.day?.startsWith(month) && r.day <= day && r.checks?.ledger?.paid_usd != null);
  return {
    month: MONTHS[Number(month.slice(5)) - 1],
    usd: Math.round(inMonth.reduce((a, r) => a + r.checks.ledger.paid_usd, 0) * 100) / 100,
    days: inMonth.length,
    of: Number(day.slice(8)),
  };
}

/** The `n` UTC days before `day`, oldest first. */
export const daysBefore = (day, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${day}T00:00:00Z`) - (n - i) * DAY_MS).toISOString().slice(0, 10));
/** Mean of the finite values, or null when there are none. */
export const mean = (xs) => { const v = (xs ?? []).filter((x) => Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const medianOf = (xs) => { const v = (xs ?? []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const avgText = (x, digits = 0) => (x == null ? 'no 7-day avg' : `avg ${digits ? Number(x).toFixed(digits) : n0(Math.round(x))}`);
const pct0 = (x) => (x == null ? '?' : `${Math.round(x * 100)}%`);

/**
 * Front door (v3#1683): which of its three figures are out of range for `fd.day`, judged against the 14 days before.
 * The rule is written in the header; each series is { day: value } and a day with no value is left out of the median.
 * Returns the reasons, empty when all three are in range or cannot be judged.
 */
export function frontDoorOutOfRange(fd) {
  if (!fd?.day) return [];
  const prior = daysBefore(fd.day, 14);
  const out = [];
  const series = (s) => prior.map((d) => s?.[d]).filter((x) => Number.isFinite(x));
  const people = fd.peopleShare?.[fd.day], peopleMed = medianOf(series(fd.peopleShare));
  if (Number.isFinite(people) && peopleMed != null && people < peopleMed - 0.15) out.push('people');
  const x5 = fd.x5?.[fd.day], x5Med = medianOf(series(fd.x5));
  if (Number.isFinite(x5) && x5Med != null && x5 >= 1000 && x5 > 3 * x5Med) out.push('x5');
  const errDays = series(fd.readerErrors).filter((x) => x > 0);
  const err = fd.readerErrors?.[fd.day], errMed = medianOf(errDays);
  if (Number.isFinite(err) && errDays.length >= 7 && err >= 500 && err > 3 * errMed) out.push('errors');
  return out;
}

/** The share of a week gone at `now`, for a window that resets at `resetsAt` (a weekly window: 7 days before it). */
export const weekGone = (resetsAt, now) => {
  const t = Date.parse(resetsAt);
  if (!Number.isFinite(t)) return null;
  return Math.min(1, Math.max(0, 1 - (t - now.getTime()) / (7 * DAY_MS)));
};

const isoOf = (t) => (t instanceof Date ? t.toISOString() : t == null ? null : String(t));

/**
 * Yesterday's likely people and page views from the stored metrics snapshot, with the 7-day averages. Throws (the
 * line then prints "not read") when the snapshot was not written after `y` ended or holds another method.
 */
export function readersFromSnapshot(doc, y) {
  if (!doc) throw new Error('no metrics_snapshot');
  if (doc.likely?.method !== LIKELY_HUMAN_METHOD) throw new Error(`metrics_snapshot method ${doc.likely?.method ?? 'none'}, not ${LIKELY_HUMAN_METHOD}`);
  const gen = isoOf(doc.generatedAt);
  if (!gen || gen.slice(0, 10) <= y) throw new Error(`metrics_snapshot last written ${gen ? gen.slice(0, 16).replace('T', ' ') : 'never'}`);
  const by = new Map((doc.series?.likelyDaily ?? []).map((r) => [r.date, r]));
  const row = by.get(y);
  if (!row) throw new Error(`no likely-human row for ${y}`);
  const prior = daysBefore(y, 7).map((d) => by.get(d)).filter(Boolean);
  return {
    day: y, people: row.likely, pages: row.likelyPageviews,
    avg7: prior.length === 7 ? { people: mean(prior.map((r) => r.likely)), pages: mean(prior.map((r) => r.likelyPageviews)) } : null,
  };
}

/** Short stratum names for the panel line. */
const STRATUM_SHORT = { 'latin-print': 'Latin', 'zh-manuscript': 'Chinese MS', 'english-print': 'English' };

/** The panel line's facts from quality-history rows: `day`'s row, and the mean failures of the 7 rows before it. */
export function qualityFrom(rows, day) {
  const by = new Map((rows ?? []).map((r) => [r.day, r.served_text_stored]));
  const failedOf = (s) => (s?.strata ? Object.values(s.strata).reduce((a, x) => a + (x?.failures?.k ?? 0), 0) : null);
  const s = by.get(day);
  if (!s?.strata) return { missing: day };
  const prior = daysBefore(day, 7).map((d) => failedOf(by.get(d))).filter((x) => x != null);
  return {
    day, failed: failedOf(s), n: Object.values(s.strata).reduce((a, x) => a + (x?.n ?? 0), 0),
    avg7: prior.length === 7 ? mean(prior) : null,
    medians: Object.fromEntries(Object.entries(s.strata).map(([k, x]) => [STRATUM_SHORT[k] ?? k, x?.median_cer_text ?? null])),
  };
}

/**
 * Days of OCR ready from pipeline_next_daily rows (pages still to OCR in live books, every step but `blocked`, which is
 * the held part) and the corpus report's pages OCR'd per day over the days of the last seven that it covers (at least
 * three). Translation is not given: its queue in these rows counts pages not yet OCR'd and did not agree with a direct
 * count (544,020 against 662,570 on 2026-12-03, v3#1683).
 */
export function runwayFrom(nextRows, corpus, day) {
  const by = new Map((nextRows ?? []).map((r) => [r.day, r]));
  const ready = (r) => (r?.steps ? r.steps.filter((s) => s.step !== 'blocked').reduce((a, s) => a + (s.live?.ocr_pages || 0), 0) : null);
  const now = ready(by.get(day));
  if (now == null) return { missing: day };
  const since = String(isoOf(corpus?.since) ?? '').slice(0, 10);
  const gen = String(isoOf(corpus?.generated_at) ?? '').slice(0, 10);
  const window = daysBefore(day, 7).filter((d) => d >= since && d < gen);
  const pace = window.length >= 3 && Array.isArray(corpus?.ocr_per_day)
    ? corpus.ocr_per_day.filter((r) => window.includes(r.day)).reduce((a, r) => a + (r.pages || 0), 0) / window.length : null;
  const prior = daysBefore(day, 7).map((d) => ready(by.get(d))).filter((x) => x != null);
  const div = (a, b) => (a != null && b ? a / b : null);
  return {
    day, readyOcr: now, ocrPace: pace, paceDays: window.length,
    ocrDays: div(now, pace), ocrDaysAvg7: prior.length === 7 ? div(mean(prior), pace) : null,
  };
}

/** A reading older than this is not this morning's. */
const SUBS_MAX_AGE_MS = 6 * 3600e3;

/** Claude: the mean weekly percent of the accounts that read, and the mean share of their weeks gone. */
export function claudeFrom(limits, now) {
  const at = Date.parse(limits?.checked_at);
  if (!Number.isFinite(at) || now.getTime() - at > SUBS_MAX_AGE_MS) throw new Error(`claude-limits last read ${limits?.checked_at ?? 'never'}`);
  const ok = (limits.accounts ?? []).filter((a) => a.ok).map((a) => a.limits?.find((l) => l.key === 'weekly_all:all')).filter((l) => Number.isFinite(l?.percent));
  if (!ok.length) throw new Error('no Claude account read');
  return { used: mean(ok.map((l) => l.percent / 100)), gone: mean(ok.map((l) => weekGone(l.resets_at, now))), accounts: ok.length, of: (limits.accounts ?? []).length };
}

/** agy: the freshest reading of each pool across the boxes' pipeline-now reports; used = 1 - weekly left. */
export function agyFrom(boxDocs, now) {
  const fresh = new Map();
  for (const d of boxDocs ?? []) {
    const at = Date.parse(isoOf(d.generated_at));
    if (!Number.isFinite(at) || now.getTime() - at > SUBS_MAX_AGE_MS) continue;
    for (const p of d.agy_pools ?? []) {
      if (!Number.isFinite(p?.weekly)) continue;
      const prev = fresh.get(p.pool);
      if (!prev || at > prev.at) fresh.set(p.pool, { at, used: 1 - p.weekly, gone: weekGone(p.weekly_reset, now) });
    }
  }
  if (!fresh.size) throw new Error('no agy pool read in 6 h');
  const pools = [...fresh.values()];
  return { used: mean(pools.map((p) => p.used)), gone: mean(pools.map((p) => p.gone)), pools: pools.length };
}

/**
 * The message, from facts already read. Pure (the tests feed it fixtures). Every fact may be missing or carry
 * { error }: it then prints as not read, and "Not fine" says which.
 */
export function composeSnapshot(f) {
  const L = [];
  const notFine = [];
  const unread = (what, x) => { if (x?.error) notFine.push(`could not read ${what}: ${clip(String(x.error), 80)}`); };
  const y = f.yesterday;

  // ── 1. headline: one UTC day, yesterday
  const rs = f.readerStates?.error ? null : f.readerStates;
  const prev = f.readerStatesPrev?.error ? null : f.readerStatesPrev;
  const complete = rs?.change && rs.change.from_day === y ? rs.change.net : null;
  const pages = f.pagesYesterday?.error ? null : f.pagesYesterday;
  const head = [];
  if (complete != null) head.push(`${signed(complete)} books complete`);
  head.push(`${n0(pages?.ocr)} pages OCR'd`, `${n0(pages?.translated)} translated`);
  L.push(`${md(y)}: ${head.join(' · ')}`);
  unread('pages per day', f.pagesYesterday);

  // ── 2. the library today
  L.push('');
  if (rs?.states) {
    const delta = (k) => (prev?.states ? ` (${signed((rs.states[k]?.books ?? 0) - (prev.states[k]?.books ?? 0))})` : '');
    L.push(`📚 ${n0(rs.total)} live books (counted ${md(rs.day)}${prev?.states ? `; change since ${md(prev.day)}` : ''})`);
    for (const k of [...READER_STATES].reverse()) L.push(`  ${READER_STATE_LABELS[k]}: ${n0(rs.states[k]?.books)}${delta(k)}`);
    const readable = (s) => (s?.readable?.books ?? 0) + (s?.complete?.books ?? 0);
    L.push(`  Readable in English or complete: ${n0(readable(rs.states))}${prev?.states ? ` (${signed(readable(rs.states) - readable(prev.states))})` : ''}`);
    const held = READER_STATES.reduce((a, k) => a + (rs.states[k]?.held ?? 0), 0);
    L.push(`  Held out of every lane: ${n0(held)} of them`);
  } else {
    L.push('📚 Live books: reader states not counted');
    notFine.push(`reader states not counted${f.readerStates?.error ? `: ${clip(String(f.readerStates.error), 80)}` : ''}`);
  }
  const live = f.catalogue?.error ? null : f.catalogue?.live;
  if (live) {
    L.push(`  Pages: ${n0(live.pages)} · OCR'd ${n0(live.ocr)} (${share(live.ocr, live.pages)}) · in English ${n0(live.translated)} (${share(live.translated, live.pages)})`);
  }
  const c = f.catalogue?.error ? null : f.catalogue;
  if (c) {
    L.push(`🗂 Whole catalogue: ${n0(c.records)} records = ${n0(c.live.books)} live · ${n0(c.hidden.books)} hidden with pages · ${n0(c.notFetched.books)} listed, not yet fetched · ${n0(c.noPages)} without pages (mostly artworks)`);
    L.push(`  Across all of them: ${n0(c.allOcr)} pages OCR'd, ${n0(c.allTranslated)} in English`);
  }
  unread('the catalogue', f.catalogue);

  // ── 2b. four more questions (v3#1683): read, requests, text, keep going. A missing fact adds no line.
  if (['readers', 'topBooks', 'feedback', 'quality', 'runway', 'subs'].some((k) => k in f)) L.push('');
  if ('readers' in f) {
    const r = f.readers?.error ? null : f.readers;
    L.push(r ? `👀 Read ${md(r.day)}: ${n0(r.people)} likely people (${avgText(r.avg7?.people)}) · ${n0(r.pages)} page views (${avgText(r.avg7?.pages)})` : '👀 Readers: not read');
    unread('readers', f.readers);
  }
  if ('topBooks' in f) {
    const t = f.topBooks?.error ? null : f.topBooks;
    if (t?.books?.length) L.push(`  Most read ${md(t.day)} (likely people): ${t.books.map((b) => `${clip(String(b.title ?? '?'), 34)} ${n0(b.people)}`).join(' · ')}`);
    else if (!t) L.push('  Most read: not read');
    unread('most read books', f.topBooks);
  }
  if ('feedback' in f) {
    const fb = f.feedback?.error ? null : f.feedback;
    if (fb) {
      const c = fb.counts;
      const states = c ? ` = ${n0(c.routed)} routed · ${n0(c.waiting)} waiting on you · ${n0(c.new)} new · ${n0(c.untriaged)} untriaged` : ' (states not read)';
      const oldest = fb.oldest ? ` · oldest open ${Math.floor((Date.parse(`${f.today}T00:00:00Z`) - Date.parse(fb.oldest)) / DAY_MS)} days` : '';
      L.push(`✉️ Requests: ${n0(fb.open)} open${states} · closed ${md(y)}: ${n0(fb.closed)} (${avgText(fb.closedAvg7, 1)}), ${n0(fb.declined)} declined${oldest}`);
      if (fb.statesError) notFine.push(`could not read feedback states: ${clip(String(fb.statesError), 80)}`);
    } else L.push('✉️ Requests: not read');
    unread('feedback', f.feedback);
  }
  if ('quality' in f) {
    const q = f.quality?.error ? null : f.quality;
    if (q?.missing) L.push(`🔎 Text panel: no panel check on ${md(q.missing)}`);
    else if (q) {
      const meds = Object.entries(q.medians ?? {}).map(([k, v]) => `${k} ${v == null ? '?' : `${(v * 100).toFixed(1)}%`}`).join(', ');
      L.push(`🔎 Text panel ${md(q.day)}, ${n0(q.n)} fixed pages vs an AI key: ${n0(q.failed)} failed (${avgText(q.avg7, 1)}; empty, refused or >30% error) · median error ${meds}`);
    } else L.push('🔎 Text panel: not read');
    unread('the text panel', f.quality);
  }
  if ('runway' in f || 'subs' in f) {
    const rw = f.runway?.error ? null : f.runway;
    const days = (x) => (x == null ? '?' : x < 10 ? x.toFixed(1) : n0(Math.round(x)));
    const parts = [];
    if (rw?.missing) parts.push(`no queue count on ${md(rw.missing)}`);
    else if (rw) parts.push(`OCR ready: ${days(rw.ocrDays)} days at last week's pace (${rw.ocrDaysAvg7 == null ? 'no 7-day avg' : `avg ${days(rw.ocrDaysAvg7)}`})`);
    else parts.push('OCR ready: not read');
    const sub = (name, s) => (s?.error || !s ? `${name} not read` : `${name} ${pct0(s.used)} (${pct0(s.gone)} of week gone)`);
    if ('subs' in f) parts.push(`week used: ${sub('Claude', f.subs?.claude)}, ${sub('agy', f.subs?.agy)}`);
    L.push(`⏳ ${parts.join(' · ')}`);
    unread('the work queue', f.runway);
    unread('Claude limits', f.subs?.claude);
    unread('agy pools', f.subs?.agy);
  }

  // ── 3. readers
  L.push('');
  const s = f.signups?.error ? null : f.signups;
  L.push(s ? `👥 Signups ${md(y)}: ${n0(s.day)}, ${n0(s.verified)} with a verified email · ${n0(s.total)} accounts` : '👥 Signups: not read');
  unread('signups', f.signups);

  // ── 4. money
  const sp = f.spend?.error ? null : f.spend;
  const row = sp?.rows?.find((r) => r.day === y);
  if (row?.checks?.ledger?.paid_usd != null) {
    const m = monthToDate(sp.rows, y);
    const gap = m.days < m.of ? `, ${m.days} of ${m.of} days recorded` : '';
    L.push(`💶 Gemini, metered: ${usd(row.checks.ledger.paid_usd)} on ${md(y)} · ${usd(m.usd)} in ${m.month} so far${gap}`);
    if (row.status && row.status !== 'PASS') {
      const why = String(row.line ?? '').split(' · ').slice(1).join(' · ');
      notFine.push(`spend check ${row.status} on ${md(y)}${why ? `: ${clip(why, 140)}` : ''} (v2#5743, /admin/work)`);
    }
  } else {
    L.push(`💶 Gemini spend: no spend check row for ${md(y)}`);
    if (!f.spend?.error) notFine.push(`no spend check row for ${md(y)} (scripts/audit/spend-daily.mjs, 07:00Z)`);
  }
  unread('spend', f.spend);

  // ── 5. not fine
  if (f.crons?.error) unread('cron runs', f.crons);
  for (const cr of f.crons?.failed ?? []) {
    notFine.push(`${cr.cron}: ${n0(cr.failed)} of ${n0(cr.runs)} runs failed in 24 h (${CRON_OWNERS[cr.cron] ?? 'no owner issue'})`);
  }
  if (f.uptime?.error) unread('site checks', f.uptime);
  else if (f.uptime && !f.uptime.endpoints?.length) notFine.push('site checks: none recorded in 24 h (uptime-monitor)');
  for (const e of f.uptime?.endpoints ?? []) if (e.ok < e.total) notFine.push(`site ${e.endpoint}: ${n0(e.ok)} of ${n0(e.total)} checks OK in 24 h`);
  if (f.db?.error) unread('DB health', f.db);
  else if (f.db && f.db.grade !== 'healthy') notFine.push(`DB grade ${f.db.grade ?? 'unknown'} (measured ${f.db.measuredAt ?? '?'})`);
  // Front door (v3#1683): one line, only when a figure is out of its 14-day range (rule in the header).
  if (f.frontDoor?.error) unread('front door', f.frontDoor);
  else if (f.frontDoor && frontDoorOutOfRange(f.frontDoor).length) {
    const fd = f.frontDoor, d = fd.day, prior = daysBefore(d, 14);
    const med = (s, min = -Infinity) => medianOf(prior.map((x) => s?.[x]).filter((v) => Number.isFinite(v) && v > min));
    const v = (s, fmt) => (Number.isFinite(s?.[d]) ? fmt(s[d]) : 'not read');
    notFine.push(`front door ${md(d)}: likely people ${v(fd.peopleShare, pct0)} of page views (14-day median ${pct0(med(fd.peopleShare))}) · `
      + `5xx to visitors ${v(fd.x5, n0)} (median ${n0(med(fd.x5))}) · reader error reports ${v(fd.readerErrors, n0)} (median ${n0(med(fd.readerErrors, 0))})`);
  }

  L.push('');
  if (notFine.length) {
    L.push('⚠️ Not fine');
    for (const x of notFine) L.push(`  ${x}`);
  } else {
    L.push('✓ Crons, site checks, DB and the spend check: all fine');
  }
  return L.join('\n');
}

// ─────────────────────────────────────────────────────────────── reads

const settle = async (fn) => { try { return await fn(); } catch (e) { return { error: e?.message ?? String(e) }; } };

async function readFacts(db, now, { dryRun }) {
  const today = now.toISOString().slice(0, 10);
  const y = dayBefore(today);
  const dayStart = new Date(`${y}T00:00:00Z`), dayEnd = new Date(`${today}T00:00:00Z`);
  const since24 = new Date(now.getTime() - DAY_MS);
  const ops = db.collection('ops_reports');

  const readerStates = await settle(() => readerStatesToday(db, { now, write: !dryRun }));
  const prevDay = readerStates?.change?.from_day ?? y;
  const readerStatesPrev = await settle(() => ops.findOne({ _id: readerStatesId(prevDay) }));

  // Yesterday's pages: the brief's source first; a direct indexed count when it does not cover the whole day.
  const pagesYesterday = await settle(async () => {
    const corpus = await ops.findOne({ _id: 'pipeline-now:corpus' }, { projection: { generated_at: 1, ocr_per_day: 1, translated_per_day: 1 } });
    const fromCorpus = corpusPagesOn(corpus, y);
    if (fromCorpus) return { ...fromCorpus, source: 'corpus report' };
    const count = (field) => db.collection('pages').countDocuments(
      { [`${field}.updated_at`]: { $gte: dayStart, $lt: dayEnd } }, { hint: { [`${field}.updated_at`]: -1 }, maxTimeMS: 120_000 });
    return { ocr: await count('ocr'), translated: await count('translation'), source: 'direct count' };
  });

  // The whole catalogue in one pass over the books with a page count (~3 s); records with none by subtraction.
  const catalogue = await settle(async () => {
    const records = await db.collection('books').countDocuments({}, { maxTimeMS: 120_000 });
    const groups = await db.collection('books').aggregate([
      { $match: { pages_count: { $gt: 0 } } },
      { $group: {
        _id: { live: { $eq: ['$visible', true] }, notFetched: { $in: [{ $ifNull: ['$pipeline_auto.hold.reason', null] }, [...NOT_ACQUIRED_HOLD_REASONS]] } },
        books: { $sum: 1 }, pages: { $sum: '$pages_count' }, ocr: { $sum: '$pages_ocr' }, translated: { $sum: '$pages_translated' },
      } },
    ], { maxTimeMS: 120_000 }).toArray();
    const add = (pick) => groups.filter((g) => pick(g._id)).reduce((a, g) => ({
      books: a.books + g.books, pages: a.pages + g.pages, ocr: a.ocr + (g.ocr || 0), translated: a.translated + (g.translated || 0),
    }), { books: 0, pages: 0, ocr: 0, translated: 0 });
    const live = add((k) => k.live); // a live book counts as live whatever its hold says
    const notFetched = add((k) => !k.live && k.notFetched);
    const hidden = add((k) => !k.live && !k.notFetched);
    const all = add(() => true);
    return { records, live, hidden, notFetched, noPages: records - all.books, allOcr: all.ocr, allTranslated: all.translated };
  });

  const signups = await settle(async () => {
    const users = db.collection('users');
    const inDay = { $or: [{ createdAt: { $gte: dayStart, $lt: dayEnd } }, { created_at: { $gte: dayStart, $lt: dayEnd } }] };
    return {
      day: await users.countDocuments(inDay),
      verified: await users.countDocuments({ ...inDay, emailVerified: { $nin: [null, false] } }),
      total: await users.countDocuments({}),
    };
  });

  const spend = await settle(async () => ({
    rows: await ops.find({ type: 'spend_daily', day: { $gte: `${y.slice(0, 7)}-01`, $lte: y } },
      { projection: { day: 1, status: 1, line: 1, 'checks.ledger.paid_usd': 1 } }).sort({ day: 1 }).toArray(),
  }));

  const crons = await settle(async () => {
    const rows = await db.collection('cron_runs').aggregate([
      { $match: { timestamp: { $gte: since24 } } },
      { $group: { _id: '$cron', runs: { $sum: 1 },
        failed: { $sum: { $cond: [{ $or: [{ $in: ['$status', ['failed', 'partial_failure']] }, { $eq: ['$failed', true] }] }, 1, 0] } } } },
      { $match: { failed: { $gt: 0 } } },
      { $sort: { failed: -1 } },
    ], { maxTimeMS: 60_000 }).toArray();
    return { failed: rows.map((r) => ({ cron: r._id, runs: r.runs, failed: r.failed })) };
  });

  const uptime = await settle(async () => ({
    endpoints: (await db.collection('uptime_checks').aggregate([
      { $match: { checked_at: { $gte: since24 } } },
      { $group: { _id: '$endpoint', total: { $sum: 1 }, ok: { $sum: { $cond: ['$ok', 1, 0] } } } },
      { $sort: { _id: 1 } },
    ], { maxTimeMS: 60_000 }).toArray()).map((e) => ({ endpoint: e._id, total: e.total, ok: e.ok })),
  }));

  const db_ = await settle(async () => {
    const h = (await db.collection('system_config').findOne({ _id: 'adaptive_limits' }, { projection: { health: 1 } }))?.health;
    const at = h?.measured_at ? new Date(h.measured_at) : null;
    // A grade older than two hours is not today's grade.
    const stale = !at || now.getTime() - at.getTime() > 2 * 3600e3;
    return { grade: stale ? `not measured since ${at ? at.toISOString().slice(0, 16).replace('T', ' ') : 'ever'}` : h.grade, measuredAt: at ? `${at.toISOString().slice(11, 16)} UTC` : null };
  });

  // ── v3#1683: read, requests, text, keep going, front door. Stored reports first; the two direct reads are small.
  const metricsSnap = await settle(() => db.collection('system_config').findOne({ _id: 'metrics_snapshot' },
    { projection: { generatedAt: 1, 'likely.method': 1, 'series.likelyDaily': 1 } }));
  const readers = metricsSnap?.error ? metricsSnap : await settle(() => readersFromSnapshot(metricsSnap, y));

  // The books with the most likely people yesterday: the likely-human rule over yesterday's page views (~18K rows).
  const topBooks = await settle(async () => {
    const notPool = await poolWindowFilter(db);
    const fps = await db.collection('analytics_pageviews').aggregate([
      { $match: { timestamp: { $gte: dayStart, $lt: dayEnd }, userAgent: { $exists: true, $not: CRAWLER_UA }, ...notPool } },
      { $group: { _id: { ip: '$ip', ua: { $substr: ['$userAgent', 0, 60] } }, ...fingerprintSignals, paths: { $addToSet: '$path' } } },
      { $match: { $expr: isLikely } },
      { $project: { _id: 0, paths: 1 } },
    ], { maxTimeMS: 90_000, allowDiskUse: true }).toArray();
    const keysOf = (paths) => [...new Set(paths.map((p) => bookAction(p)?.key).filter(Boolean))];
    const allKeys = [...new Set(fps.flatMap((f) => keysOf(f.paths)))];
    const canon = await bookResolver(db)(allKeys);
    const people = new Map();
    for (const f of fps) for (const id of new Set(keysOf(f.paths).map((k) => canon.get(k)).filter(Boolean))) people.set(id, (people.get(id) || 0) + 1);
    const top = [...people.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3); // ties: by id, so a rerun names the same books
    const { ObjectId } = await import('mongodb');
    const oids = top.map(([id]) => (/^[a-f0-9]{24}$/i.test(id) ? new ObjectId(id) : null)).filter(Boolean);
    const metas = await db.collection('books').find({ $or: [{ id: { $in: top.map(([id]) => id) } }, { _id: { $in: oids } }] }, { projection: { id: 1, title: 1 } }).toArray();
    const titleOf = (id) => metas.find((m) => String(m.id || m._id) === id)?.title ?? id;
    return { day: y, books: top.map(([id, n]) => ({ id, title: titleOf(id), people: n })) };
  });

  const feedback = await settle(async () => {
    const fb = db.collection('feedback');
    const open = { addressed: { $ne: true } };
    const closedIn = (s, e) => ({ addressed: true, addressed_at: { $gte: s, $lt: e } });
    const declined = { $or: [{ disposition: 'declined' }, { addressed_action: { $regex: '^declined', $options: 'i' } }] };
    const closedOn = (d) => { const s = new Date(`${d}T00:00:00Z`); return fb.countDocuments(closedIn(s, new Date(s.getTime() + DAY_MS)), { maxTimeMS: 30_000 }); };
    const prior = [];
    for (const d of daysBefore(y, 7)) prior.push(await closedOn(d));
    const oldest = await fb.find(open, { projection: { created_at: 1 } }).sort({ created_at: 1 }).limit(1).next();
    // The #1286 states need the issue links (gh); without them the line keeps its counts and says the states are not read.
    let counts = null, statesError = null;
    try {
      const { measureFeedbackTriage } = await import('../audit/feedback-untriaged.mjs');
      counts = (await measureFeedbackTriage(db)).counts;
    } catch (e) { statesError = e?.message ?? String(e); }
    return {
      open: await fb.countDocuments(open, { maxTimeMS: 30_000 }), counts, statesError,
      closed: await fb.countDocuments(closedIn(dayStart, dayEnd), { maxTimeMS: 30_000 }),
      declined: await fb.countDocuments({ ...closedIn(dayStart, dayEnd), ...declined }, { maxTimeMS: 30_000 }),
      closedAvg7: mean(prior), oldest: oldest?.created_at ? isoOf(oldest.created_at) : null,
    };
  });

  const quality = await settle(async () => qualityFrom(await ops.find(
    { _id: { $in: [today, ...daysBefore(today, 7)].map((d) => `quality-history-${d}`) } },
    { projection: { day: 1, 'served_text_stored.strata': 1 } }).toArray(), today));

  const runway = await settle(async () => runwayFrom(
    await ops.find({ type: 'pipeline_next_daily', day: { $in: [today, ...daysBefore(today, 7)] } }, { projection: { day: 1, 'steps.step': 1, 'steps.live': 1 } }).toArray(),
    await ops.findOne({ _id: 'pipeline-now:corpus' }, { projection: { since: 1, generated_at: 1, ocr_per_day: 1, translated_per_day: 1 } }),
    today));

  const subs = {
    claude: await settle(async () => claudeFrom(await ops.findOne({ _id: 'claude-limits:latest' }), now)),
    agy: await settle(async () => agyFrom(await ops.find({ _id: { $regex: '^pipeline-now:' } }, { projection: { generated_at: 1, agy_pools: 1 } }).toArray(), now)),
  };

  // Front door: three daily series over the 15 days to yesterday (rule in the header, frontDoorOutOfRange()).
  const frontDoor = await settle(async () => {
    const days = [...daysBefore(y, 14), y];
    const peopleShare = {};
    for (const r of metricsSnap?.series?.likelyDaily ?? []) if (days.includes(r.date) && r.pageviews > 0) peopleShare[r.date] = r.likelyPageviews / r.pageviews;
    const x5 = {};
    for (const r of await ops.find({ type: 'edge_cache_daily', day: { $in: days } }, { projection: { day: 1, 'x5.requests': 1 } }).toArray()) {
      if (Number.isFinite(r.x5?.requests)) x5[r.day] = r.x5.requests;
    }
    const { ObjectId } = await import('mongodb');
    const oid = (d) => ObjectId.createFromTime(Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000));
    const readerErrors = Object.fromEntries(days.map((d) => [d, 0]));
    for (const r of await db.collection('application_errors').aggregate([
      { $match: { _id: { $gte: oid(days[0]), $lt: oid(today) }, traffic_class: 'human' } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: { $toDate: '$_id' } } }, n: { $sum: 1 } } },
    ], { maxTimeMS: 60_000 }).toArray()) readerErrors[r._id] = r.n;
    return { day: y, peopleShare, x5, readerErrors };
  });

  return { today, yesterday: y, readerStates, readerStatesPrev, pagesYesterday, catalogue, signups, spend, crons, uptime, db: db_,
    readers, topBooks, feedback, quality, runway, subs, frontDoor };
}

async function pushNtfy(title, message) {
  try {
    await ntfyFetch(ntfyUrl(), {
      method: 'POST',
      headers: {
        Title: title,
        Priority: 'low', // silent tier (#6181): routine; the 07:23 Amsterdam brief (situation.mjs --brief --send) is the one morning message with sound (#1431)
        Tags: 'chart_with_upwards_trend',
      },
      body: message,
    }, { wake: 'summary' }); // on the alarm topic, silent (#1431)
    console.log('[snapshot] ntfy push sent');
  } catch (err) {
    console.error(`[snapshot] ntfy push failed: ${err.message}`);
  }
}

async function run() {
  const dryRun = process.argv.includes('--dry-run');
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not set'); process.exit(1); }
  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 15_000 });
  try {
    await client.connect();
    const now = new Date();
    const facts = await readFacts(client.db('bookstore'), now, { dryRun });
    const message = composeSnapshot(facts);
    // Title must be ASCII (HTTP header constraint): emoji belong in the body / Tags.
    const title = `Daily snapshot - ${facts.today}`;
    console.log(`\n${title}\n${'─'.repeat(40)}\n${message}\n${'─'.repeat(40)}`);
    if (facts.pagesYesterday?.source) console.log(`[snapshot] pages from the ${facts.pagesYesterday.source}`);
    if (dryRun) console.log('[snapshot] --dry-run: not pushing to ntfy');
    else await pushNtfy(title, message);
  } catch (err) {
    console.error('[snapshot] Fatal:', err);
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => {});
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) run();
