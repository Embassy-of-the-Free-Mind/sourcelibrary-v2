#!/usr/bin/env node
// PRIOR ART: scripts/analytics/spend-vs-output.mjs is the one reader of the lanes' files; since #1585 it also writes
// the calls each lane log ties to a book (`books` in its spend-vs-output:<box>:<day> rows). This script reads those
// rows, never the files. scripts/maintenance/pipeline-runway.mjs (#1577) prices the same rows by stage for a week and
// divides by the week's pages (the bottom-up figure shown beside this one); its priceRow() and LINES are reused here.
// scripts/lib/reader-state.mjs / page-counts.mjs isReadableInEnglish() is the one definition of "finished" used.
// The ops repo's one-off $4.69 (11-13) is all spend to date over readable books, not a per-book ledger.
/**
 * Cost per new book (v3 #1585): follow every book whose first metered pipeline call is at or after the cohort start,
 * price it from its own calls, and freeze its total when it becomes readable in English.
 *
 *   node --env-file=.env.production.local scripts/maintenance/book-cost-ledger.mjs [--apply] [--json] [--until=YYYY-MM-DD]
 *
 * COHORT: a book is in when (a) the earliest call any box's lane log ties to it (rows from LOOKBACK_START on) is at or
 *   after COHORT_START, and (b) none of its pages had OCR or English written before COHORT_START (so a book whose first
 *   read predates the rows, or came from a GPU or IA engine, is out). The import preview (ocr.source pipeline_preview, a
 *   few pages read at cataloguing, priced nowhere here) does not count as a first call; such books carry
 *   `preview_before_cohort`. Fixed 2026-12-02 15:00Z, before any book was seen.
 * COST: each book's attributed calls (all boxes, all days since LOOKBACK_START), priced as pipeline-runway prices them:
 *   fee x share of an account-week (agy at the newest runway row's rate, Claude at list $ over list $ per account-week).
 *   Stages pipeline-runway puts outside a book (preflight, other jobs and evals) are left out of a book's total.
 * OVERHEAD: every pipeline call since the cohort day that no log ties to a book is unattributed overhead; its share of
 *   the counted total is reported, and a "loaded" per-book figure spreads it in proportion to direct cost. Never dropped.
 * FINISHED: isReadableInEnglish(translation_state) (readable_in_english, #3402). The first run that sees it freezes the
 *   book: $ total, $ per 1,000 of its pages, days from first call to the last page written. Calls after the freeze are
 *   kept apart (`usd_after_finish`), not added to the frozen figure.
 *
 * WRITES (--apply only) ops_reports `book-cost-ledger:latest` (every cohort book) and `book-cost-ledger:<day>` (the
 * summary, no per-book list). Read by the "Cost per book" section of /admin/spend; nothing acts on them. No model call.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { priceRow, LINES, AGY_RATE, BOXES } from './pipeline-runway.mjs';
import { COSTS_FILE, FEE_WEEK_USD } from '../eval/model-prior.mjs';
import { isReadableInEnglish } from '../lib/page-counts.mjs';

export const REPORT_TYPE = 'book-cost-ledger';
export const COHORT_START = '2026-12-02T15:00:00.000Z';
/** Box-day rows read for a book's earliest call: a week before the cohort, so an older book is seen as older. */
export const LOOKBACK_START = '2026-11-25';
const OUTSIDE = new Set(LINES.filter((l) => l.side === 'outside').map((l) => l.key));
const lineKey = (stage) => (LINES.some((l) => l.key === stage) ? stage : 'other');

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const iso = (v) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

/** Value at quantile q of a sorted array (nearest rank). */
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** Sum a book's rows into { usd, by_stage, calls, tokens, first_at, last_at, unpriced_tokens }. */
export function priceBook(rows, opts) {
  const out = { usd: 0, calls: 0, tokens: 0, unpriced_tokens: 0, by_stage: {}, first_at: null, last_at: null };
  for (const r of rows) {
    if (OUTSIDE.has(lineKey(r.stage))) continue;
    const p = priceRow(r, opts);
    const s = (out.by_stage[lineKey(r.stage)] ??= { calls: 0, pages: 0, tokens: 0, usd: 0 });
    s.calls += r.calls || 0; s.pages += r.pages || 0; s.tokens += r.tokens || 0;
    out.calls += r.calls || 0; out.tokens += r.tokens || 0;
    if (p.usd == null) out.unpriced_tokens += r.tokens || 0;
    else { s.usd += p.usd; out.usd += p.usd; }
    if (r.first_at && (!out.first_at || r.first_at < out.first_at)) out.first_at = r.first_at;
    if (r.last_at && (!out.last_at || r.last_at > out.last_at)) out.last_at = r.last_at;
  }
  for (const s of Object.values(out.by_stage)) s.usd = r4(s.usd);
  out.usd = r4(out.usd);
  return out;
}

/** Summary of a list of finished books: n, median and p90 $, $ per 1,000 pages (pooled), median days. */
export function summarize(fin) {
  const usd = fin.map((b) => b.frozen.usd).filter((x) => x != null).sort((a, b) => a - b);
  const days = fin.map((b) => b.frozen.days).filter((x) => x != null).sort((a, b) => a - b);
  const pages = fin.reduce((t, b) => t + (b.pages || 0), 0);
  const total = usd.reduce((t, x) => t + x, 0);
  return {
    n: fin.length, usd_total: r2(total), pages,
    median_usd: r4(quantile(usd, 0.5)), p90_usd: r4(quantile(usd, 0.9)),
    per_1k_pages_usd: pages ? r4((total / pages) * 1000) : null,
    median_days: r2(quantile(days, 0.5)), p90_days: r2(quantile(days, 0.9)),
  };
}

/**
 * The ledger from plain inputs (no I/O). tokenDocs: spend-vs-output:<box>:<day> documents (with `books`);
 * info: Map book_id -> { title, language, pages_count, translation_state, visible, earliest_write, last_write,
 * ocr_model, translation_model }; prev: the previous `book-cost-ledger:latest` (frozen entries are kept).
 */
export function buildLedger({ tokenDocs, info, prev = null, until, now = new Date(), records, agyRate = AGY_RATE, fee = FEE_WEEK_USD, boxes = BOXES, cohortStart = COHORT_START }) {
  const opts = { records, agyRate, fee };
  const cohortDay = cohortStart.slice(0, 10);
  const rowsBy = new Map();
  let attributedUsd = 0, totalUsd = 0, cohortAttributedUsd = 0;
  const coverage = boxes.map((box) => ({ box, days: 0, days_with_books: 0, days_missing: [] }));
  const covOf = (box) => coverage.find((c) => c.box === box);
  const days = [];
  for (let d = cohortDay; d <= until; d = addDays(d, 1)) days.push(d);
  for (const box of boxes) {
    const c = covOf(box);
    for (const d of days) {
      const doc = tokenDocs.find((x) => x.box === box && x.day === d);
      if (!doc) { c.days_missing.push(d); continue; }
      c.days++;
      if (Array.isArray(doc.books)) c.days_with_books++;
      else c.days_missing.push(`${d} (no book rows)`);
    }
  }
  for (const doc of tokenDocs) {
    for (const b of doc.books || []) { const l = rowsBy.get(b.book_id) ?? []; l.push({ ...b, day: doc.day, box: doc.box }); rowsBy.set(b.book_id, l); }
    if (doc.day < cohortDay || doc.day > until) continue;
    // The overhead window: every pipeline call counted on the box-days since the cohort day, against the part of it
    // a lane log ties to a book. Days before the cohort day only tell a book's earliest call.
    for (const r of doc.rows || []) { if (OUTSIDE.has(lineKey(r.stage))) continue; const p = priceRow(r, opts); if (p.usd != null) totalUsd += p.usd; }
    for (const b of doc.books || []) { if (OUTSIDE.has(lineKey(b.stage))) continue; const p = priceRow(b, opts); if (p.usd != null) attributedUsd += p.usd; }
  }

  const prevBooks = new Map((prev?.books || []).map((b) => [b.book_id, b]));
  const books = [];
  for (const [id, rows] of rowsBy) {
    const pipelineRows = rows.filter((r) => !OUTSIDE.has(lineKey(r.stage)));
    if (!pipelineRows.length) continue;
    const firstAt = pipelineRows.map((r) => r.first_at).filter(Boolean).sort()[0] || null;
    const old = prevBooks.get(id);
    const inf = info.get(id);
    if (!old) {
      if (!firstAt || firstAt < cohortStart) continue;
      if (!inf) continue; // not in books (deleted or a test id): not a book a reader can finish
      if (inf.earliest_write && iso(inf.earliest_write) < cohortStart) continue;
    }
    const cur = priceBook(rows, opts);
    cohortAttributedUsd += rows.filter((r) => r.day >= cohortDay).reduce((t, r) => t + (OUTSIDE.has(lineKey(r.stage)) ? 0 : (priceRow(r, opts).usd || 0)), 0);
    const entry = {
      book_id: id, title: inf?.title ?? old?.title ?? null, language: inf?.language ?? old?.language ?? null,
      english_original: inf?.translation_state?.english_original ?? old?.english_original ?? null,
      pages: inf?.pages_count ?? old?.pages ?? null, visible: inf?.visible ?? old?.visible ?? null,
      route: inf ? `${inf.ocr_model || 'no OCR yet'} → ${inf.translation_state?.english_original ? 'English original' : inf.translation_model || 'no English yet'}` : old?.route ?? null,
      ocr_metered: !!(cur.by_stage['ocr:first'] || cur.by_stage['ocr:lane'] || cur.by_stage['ocr:other'] || cur.by_stage['ocr:reread']),
      rung: inf?.translation_state?.rung ?? old?.rung ?? null,
      preview_before_cohort: inf ? !!(inf.preview_at && inf.preview_at < cohortStart) : old?.preview_before_cohort ?? null,
      first_call_at: old?.first_call_at ?? firstAt, last_call_at: cur.last_at,
      boxes: [...new Set(rows.map((r) => r.box))].sort(),
      calls: cur.calls, tokens: cur.tokens, usd: cur.usd, by_stage: cur.by_stage, unpriced_tokens: cur.unpriced_tokens,
      frozen: old?.frozen ?? null, usd_after_finish: null,
    };
    if (!entry.frozen && inf && isReadableInEnglish(inf.translation_state || {})) {
      const fin = iso(inf.last_write) || now.toISOString();
      entry.frozen = {
        at: now.toISOString(), finished_at: fin, usd: cur.usd, pages: entry.pages,
        per_1k_pages_usd: entry.pages ? r4((cur.usd / entry.pages) * 1000) : null,
        days: r2((Date.parse(fin) - Date.parse(entry.first_call_at)) / 864e5),
        by_stage: cur.by_stage, ocr_metered: entry.ocr_metered, route: entry.route,
      };
    }
    if (entry.frozen) entry.usd_after_finish = r4(Math.max(0, cur.usd - entry.frozen.usd));
    books.push(entry);
  }
  // A frozen book with no rows in this read (its box-days fell out of the window) keeps its frozen entry.
  for (const [id, old] of prevBooks) if (!books.some((b) => b.book_id === id)) books.push(old);

  const fin = books.filter((b) => b.frozen);
  const metered = fin.filter((b) => b.frozen.ocr_metered);
  const group = (key) => {
    const m = new Map();
    for (const b of metered) { const k = key(b) || '?'; const l = m.get(k) ?? []; l.push(b); m.set(k, l); }
    return [...m].map(([k, l]) => ({ key: k, ...summarize(l) })).sort((a, b) => b.n - a.n);
  };
  const unattributed = Math.max(0, totalUsd - attributedUsd);
  const loadFactor = attributedUsd > 0 ? totalUsd / attributedUsd : null;
  const s = summarize(metered);
  return {
    _id: `${REPORT_TYPE}:latest`, type: REPORT_TYPE, issue: 1585, until,
    cohort: { start: cohortStart, rule: 'earliest call a lane log ties to the book (rows from ' + LOOKBACK_START + ') at or after the start, and no page with OCR or English written before it (the import preview aside)' },
    finished_rule: 'readable_in_english (isReadableInEnglish of translation_state); frozen the first run that sees it',
    prices: { fee_week_usd: fee, agy: { ...agyRate, usd_per_mtok: r4(agyRate.share_per_mtok * fee) }, claude_source: 'route-costs.json price_records (as pipeline-runway.mjs)' },
    coverage,
    complete: coverage.every((c) => c.days_missing.length === 0),
    counts: {
      cohort: books.length, finished: fin.length, finished_ocr_metered: metered.length, finished_ocr_unmetered: fin.length - metered.length,
      in_progress: books.length - fin.length,
      in_progress_usd: r2(books.filter((b) => !b.frozen).reduce((t, b) => t + (b.usd || 0), 0)),
    },
    summary: { ...s, loaded_median_usd: loadFactor && s.median_usd != null ? r4(s.median_usd * loadFactor) : null, loaded_per_1k_pages_usd: loadFactor && s.per_1k_pages_usd != null ? r4(s.per_1k_pages_usd * loadFactor) : null },
    summary_ocr_unmetered: summarize(fin.filter((b) => !b.frozen.ocr_metered)),
    by_language: group((b) => b.language),
    by_route: group((b) => b.frozen.route),
    overhead: {
      since: cohortDay, counted_usd: r2(totalUsd), attributed_usd: r2(attributedUsd), cohort_usd: r2(cohortAttributedUsd),
      older_books_usd: r2(Math.max(0, attributedUsd - cohortAttributedUsd)), unattributed_usd: r2(unattributed),
      unattributed_share: totalUsd > 0 ? r4(unattributed / totalUsd) : null, load_factor: r4(loadFactor),
      note: 'Pipeline calls (every stage but preflight and other jobs) on the box-days since the cohort day. Unattributed = calls no lane log ties to a book (Claude transcripts, judges, split detection, lanes without per-book logs). Loaded = direct x counted / attributed.',
    },
    books: books.sort((a, b) => String(a.first_call_at).localeCompare(String(b.first_call_at))),
  };
}

// ── I/O ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Per-book facts from Mongo: the books row and, from its pages, the earliest and latest write and the main engines. */
async function bookInfo(db, ids) {
  const info = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    const bs = await db.collection('books').find({ id: { $in: batch } }, { projection: { _id: 0, id: 1, title: 1, language: 1, pages_count: 1, translation_state: 1, visible: 1 } }).toArray();
    for (const b of bs) info.set(b.id, { ...b, title: String(b.title || '').slice(0, 120) });
    const agg = await db.collection('pages').aggregate([
      { $match: { book_id: { $in: batch } } },
      { $group: {
        _id: '$book_id',
        // The import preview (a few pages read when a book is catalogued, ocr.source pipeline_preview) is not the
        // book's first pipeline call: it is kept apart, and the entry says the book had one.
        ocr_min: { $min: { $cond: [{ $eq: ['$ocr.source', 'pipeline_preview'] }, null, '$ocr.updated_at'] } }, tr_min: { $min: '$translation.updated_at' },
        preview_min: { $min: { $cond: [{ $eq: ['$ocr.source', 'pipeline_preview'] }, '$ocr.updated_at', null] } },
        ocr_max: { $max: '$ocr.updated_at' }, tr_max: { $max: '$translation.updated_at' },
        ocr_models: { $push: '$ocr.model' }, tr_models: { $push: '$translation.model' },
      } },
    ], { maxTimeMS: 300000 }).toArray();
    const top = (l) => { const c = new Map(); for (const m of l || []) if (m) c.set(m, (c.get(m) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; };
    for (const a of agg) {
      const b = info.get(a._id);
      if (!b) continue;
      const mins = [a.ocr_min, a.tr_min].filter(Boolean).map((d) => new Date(d).getTime());
      const maxs = [a.ocr_max, a.tr_max].filter(Boolean).map((d) => new Date(d).getTime());
      b.earliest_write = mins.length ? new Date(Math.min(...mins)).toISOString() : null;
      b.last_write = maxs.length ? new Date(Math.max(...maxs)).toISOString() : null;
      b.ocr_model = top(a.ocr_models); b.translation_model = top(a.tr_models);
      b.preview_at = a.preview_min ? new Date(a.preview_min).toISOString() : null;
    }
  }
  return info;
}

async function main() {
  const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
  const flag = (n) => process.argv.includes(`--${n}`);
  const until = arg('until', new Date().toISOString().slice(0, 10));
  const records = JSON.parse(fs.readFileSync(COSTS_FILE, 'utf8')).price_records;
  const { withMongo } = await import('../lib/mongo.mjs');
  await withMongo(async (db) => {
    const ops = db.collection('ops_reports');
    const ids = [];
    for (const b of BOXES) for (let d = LOOKBACK_START; d <= until; d = addDays(d, 1)) ids.push(`spend-vs-output:${b}:${d}`);
    const tokenDocs = await ops.find({ _id: { $in: ids } }).toArray();
    const prev = await ops.findOne({ _id: `${REPORT_TYPE}:latest` });
    // The agy rate of the newest weekly runway row, so this figure and the bottom-up one beside it use one price.
    const runway = await ops.find({ type: 'pipeline-runway' }, { projection: { 'prices.agy': 1 } }).sort({ 'window.until': -1 }).limit(1).next();
    const agyRate = runway?.prices?.agy?.share_per_mtok ? runway.prices.agy : AGY_RATE;
    // Candidates: books with a pipeline call at or after the cohort start, plus every book already in the ledger.
    const cand = new Set((prev?.books || []).map((b) => b.book_id));
    for (const d of tokenDocs) for (const b of d.books || []) if (b.first_at && b.first_at >= COHORT_START && !OUTSIDE.has(lineKey(b.stage))) cand.add(b.book_id);
    const info = await bookInfo(db, [...cand]);
    const rep = buildLedger({ tokenDocs, info, prev, until, records, agyRate });
    rep.generated_at = new Date();
    rep.generated_by = 'scripts/maintenance/book-cost-ledger.mjs';

    const c = rep.counts, s = rep.summary, o = rep.overhead;
    console.log(`[book-cost-ledger] until ${until}: ${tokenDocs.length} box-day rows read, ${cand.size} candidates`);
    for (const x of rep.coverage) console.log(`  coverage ${x.box}: ${x.days} days, ${x.days_with_books} with book rows${x.days_missing.length ? ` (missing ${x.days_missing.join(', ')})` : ''}`);
    console.log(`  cohort ${c.cohort} books: ${c.finished} finished (${c.finished_ocr_metered} with metered OCR), ${c.in_progress} in progress ($${c.in_progress_usd} so far)`);
    if (s.n) console.log(`  finished: median $${s.median_usd}, p90 $${s.p90_usd}, $${s.per_1k_pages_usd} per 1,000 pages, median ${s.median_days} days; loaded median $${s.loaded_median_usd}`);
    console.log(`  overhead since ${o.since}: counted $${o.counted_usd}, tied to a book $${o.attributed_usd} (cohort $${o.cohort_usd}, older $${o.older_books_usd}), unattributed $${o.unattributed_usd} (${Math.round((o.unattributed_share || 0) * 100)}%)`);
    if (flag('json')) console.log(JSON.stringify(rep, null, 1));
    if (flag('apply')) {
      await ops.replaceOne({ _id: rep._id }, rep, { upsert: true });
      const { books: _b, ...summary } = rep;
      void _b;
      const dayId = `${REPORT_TYPE}:${until}`;
      await ops.replaceOne({ _id: dayId }, { ...summary, _id: dayId, type: `${REPORT_TYPE}-day` }, { upsert: true });
      console.log(`[book-cost-ledger] wrote ops_reports ${rep._id} (${rep.books.length} books) and ${dayId}`);
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
