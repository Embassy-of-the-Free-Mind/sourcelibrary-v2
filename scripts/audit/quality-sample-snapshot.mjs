#!/usr/bin/env node
// PRIOR ART: scripts/audit/model-usage-snapshot.mjs is the ops_reports pattern copied (one fixed _id, read by a page,
// never a request-path aggregate). scripts/audit/spare-paired-fifths.mjs `pool` reads the same rows for one period's
// GitHub comment (summariseRow is imported, not restated) and keeps no series. scripts/eval/quality-dashboard/build.mjs
// writes ops_reports/quality-dashboard from instrument result FILES, not from book_checks. Nothing aggregated the
// uniform stratum over time (v3#550).
/**
 * quality-sample-snapshot (v3#550): the continuous quality sample as ONE ops_reports document, _id 'quality-sample',
 * read by /admin/quality/sample. Daily cron on l7a (infrastructure/l7a-crontab).
 *
 * Rows: book_checks of method paired-fifths-check in the uniform stratum (frame.stratum 'uniform'), one series per
 * method_version (a version bump starts a new line; rows never pool across versions). A row's outcome is the spare
 * lane's (summariseRow): serious = a serious finding on a page read (an English finding only where the English is
 * served); ocr and english split it by stage.
 *
 * Weights (scripts/lib/quality-sample.mjs): a book stands for N_c / n_c books of its cell, N_c the cell's served books
 * frozen at the draw (frame.cell_population), else the current count; era is frame.era, else computed now from the
 * catalogue. Both fallbacks are counted in `notes`, and the page says so.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/quality-sample-snapshot.mjs [--apply] [--json]
 *
 * Also (v3#811): a page-level rate beside the book-level one (pageLevel: books as clusters, weighted by cell and page
 * count), repeat-read agreement on fix from every paired-fifths read of the same pages within a version, the paired
 * comparison of books read on the same pages under two versions, and how much of the served text the frame reaches
 * (text_coverage, with the cells the draw took out of the frame as not covered).
 *
 * Read-only without --apply. With --apply it replaces the one ops_reports document, and a second one, _id
 * 'qa-streams' (v3#604: the week's Opus QA calls by stream, scripts/lib/qa-streams.mjs), read by the same page and
 * by `situation`. It rides this run so no new cron line is needed; a failure there is logged and does not stop the
 * sample's own write. Nothing else is written.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { qaStreamsWeek, formatStreams, REPORT_ID as STREAMS_REPORT_ID } from '../lib/qa-streams.mjs';
import { formOf } from '../maintenance/book-check-priority.mjs';
import { FORM_AUDIT_ID, APPROXIMATE_ABOVE } from './quality-sample-form-audit.mjs';
import { METHOD_ID, ROUNDS_COLLECTION, bigCells, cellOf, langOf, summariseRow } from './spare-paired-fifths.mjs';
import {
  eraOf, headline, tables, timeSeries, populationsFor, latestPerBook, controlTally, weightsFor, balance, eligibleBook,
  attributeUnits, pageFactor, periodOf, importAgeBand, modelGapFlags, pageLevel, repeatAgreement, versionPairs, textCoverage,
  INDICATIVE_BELOW, ERAS, MIN_OCR_PAGES, MIN_OCR_SHARE,
} from '../lib/quality-sample.mjs';
// The /about/models matcher (node strips the types), so a model here has the name it has there (#581).
const { engineFor, MODELS } = await import(new URL('../../src/data/public-models.ts', import.meta.url).href);

export const REPORT_ID = 'quality-sample';
const APPLY = process.argv.includes('--apply');
const DAY = 864e5;
const BOOK_PROJECTION = { _id: 0, id: 1, title: 1, language: 1, published: 1, year: 1, pages_ocr: 1, pages_count: 1, 'image_source.provider': 1, created_at: 1 };
/** The paired-arm issue drafted for the within-cell model gaps the first by-model table flagged (#581 item 4). */
export const PAIRED_ARM_ISSUE = 592;

const isBreak = (f) => !!f.wrong_page || (f.errors ?? []).some((e) => /^page break:/i.test(e.problem ?? ''));
/**
 * The pages of a row with a counted finding, and what kind: transcription (an OCR-stage error or a wrong leaf), English
 * (a translation error on a page whose English is served, as summariseRow counts it), break (a wrong leaf or a page-break
 * error). A page can carry more than one kind.
 */
export function findingPages(r) {
  const served = new Set((r.exposure ?? []).filter((x) => x.exposure === 'served').map((x) => x.page_number));
  const out = [];
  for (const f of r.page_findings ?? []) {
    const kinds = [];
    if (f.wrong_page || (f.errors ?? []).some((e) => e.stage !== 'translation')) kinds.push('transcription');
    if (served.has(f.page_number) && (f.errors ?? []).some((e) => e.stage === 'translation')) kinds.push('english');
    if (isBreak(f)) kinds.push('break');
    // A break error alone on a page whose English is not served is not counted, as summariseRow does not count it.
    if (kinds.length && !(kinds.length === 1 && kinds[0] === 'break')) out.push({ page: f.page_number, kinds });
  }
  return out.sort((a, b) => a.page - b.page);
}

/**
 * The analysis cells (post-strata). Today's language × form cells over the ELIGIBLE frame, plus any raw cell a past round
 * drew as its own cell that has since fallen under the size floor: a book drawn uniformly inside that old cell is not a
 * uniform draw of today's other/<form>, so the old cell stays its own post-stratum (and leaves other/<form> as the
 * remainder, which its own past draws were uniform over). Returns the Set cellOf() takes.
 */
export function analysisCells(eligible, drawCells = []) {
  const big = bigCells(eligible);
  for (const c of drawCells) if (c && !c.startsWith('other/')) big.add(c);
  return big;
}

/**
 * One analysis row from a book_checks row, its book, the analysis cells and the round records. cell is the book's
 * cell TODAY (post-stratified); population is the round's frozen eligible count for that cell when the round recorded
 * one under the eligible frame and the cell has not changed, else null (current eligible count is used).
 */
export function sampleRow(r, book, big = null, rounds = new Map()) {
  const s = summariseRow(r);
  const drawCell = r.frame?.cell ?? null;
  const form = book ? formOf(book) : (String(drawCell ?? '').split('/').pop() || 'print');
  const cell = book && big ? cellOf(book, big) : drawCell;
  const rec = rounds.get(r.frame?.round);
  // A frozen count is used only for a named cell unchanged since the draw: the draw's other/<form> can hold cells the
  // analysis now carves out as their own post-strata, so its frozen count would be too big (Fable review, PR #562).
  const frozen = rec?.frame_def && drawCell === cell && !String(cell).startsWith('other/') ? Number(rec.cells?.[cell]?.eligible) : NaN;
  const pages = findingPages(r);
  // The page-level outcomes and what wrote each page (frame.page_provenance, #581), for the by-model analysis.
  // served: null when the row did not record what readers were shown (its pages count as unknown English, not as absent).
  const exposureRecorded = (r.exposure ?? []).some((x) => x.exposure && x.exposure !== 'unrecorded');
  const served = new Set((r.exposure ?? []).filter((x) => x.exposure === 'served').map((x) => x.page_number));
  const finding = new Map((r.page_findings ?? []).map((f) => [f.page_number, f]));
  const prov = new Map((r.frame?.page_provenance ?? []).map((e) => [e.page_number, e]));
  const judged = (r.pages_read ?? []).map((n) => {
    const f = finding.get(n);
    return { page: n, served: exposureRecorded ? served.has(n) : null, prov: prov.get(n) ?? null,
      // Only an OCR-stage error is the OCR model's. Another leaf's text (wrong_page) is an image or key fault, and an
      // 'other' error (a page break, say) belongs to neither model (Fable review, #581).
      ocr_err: !!f && (f.errors ?? []).some((e) => e.stage === 'ocr'), wrong_page: !!f?.wrong_page,
      en_err: !!f && (f.errors ?? []).some((e) => e.stage === 'translation') };
  });
  return {
    book_id: r.book_id, run_id: r.run_id, round: r.frame?.round ?? null, checked_at: r.checked_at,
    method_version: String(r.method_version), cell, draw_cell: drawCell,
    language: book ? langOf(book) : (String(drawCell ?? '').split('/')[0] || 'unknown'), form,
    era: r.frame?.era ?? (book ? eraOf(book) : 'no date'), era_from: r.frame?.era ? 'draw' : 'catalogue now',
    population: frozen > 0 ? frozen : null,
    in_frame_now: book ? eligibleBook(book) : false,
    title: String(book?.title ?? '').slice(0, 120), provider: book?.image_source?.provider ?? 'unknown', pages_count: Number(book?.pages_count) || 0,
    verdict: s.verdict,
    fix: s.verdict === 'fix', serious: s.serious_pages > 0, ocr: s.ocr_pages > 0, english: s.translation_pages > 0,
    break: pages.some((p) => p.kinds.includes('break')),
    finding_pages: pages,
    // The page-level rate (v3#811 item 6): pages read, and pages with a counted finding of each kind.
    pages_read_n: (r.pages_read ?? []).length,
    k: { any: pages.length, transcription: pages.filter((p) => p.kinds.includes('transcription')).length, english: pages.filter((p) => p.kinds.includes('english')).length },
    judged_pages: judged, imported_at: book?.created_at ?? null,
  };
}

/** The canonical engine of a unit (src/data/public-models.ts, as /about/models), else the raw model id. */
export const engineOf = (lane, u) => engineFor(lane, u.model, u.source) ?? `model:${u.model}`;
/** The writer compared by model: the engine, split off as its own level when a correction pass touched the field. */
export const CORRECTED = '+corrected';
export const writerOf = (lane, u) => `${engineOf(lane, u)}${u.correction ? CORRECTED : ''}`;
const TOP_PROVIDERS = 6;

/**
 * The by-model, by-date and other page-factor comparisons of one window (#581 items 3–4). rows: latest per book, in the
 * frame; pop: the window's cell populations. Every comparison is inside a language × form cell (pageFactor).
 */
export function factorReport(rows, pop, { draws = 1000, seed = 581 } = {}) {
  const units = { ocr: [], translation: [] }, unknown = { ocr: 0, translation: 0 }, excluded = {};
  let rowsWithout = 0;
  for (const r of rows) {
    if (!(r.judged_pages ?? []).some((p) => p.prov)) { rowsWithout++; continue; }
    const a = attributeUnits(r, r.judged_pages);
    units.ocr.push(...a.ocr); units.translation.push(...a.translation);
    unknown.ocr += a.unknown.ocr; unknown.translation += a.unknown.translation;
    for (const [k, v] of Object.entries(a.excluded)) excluded[k] = (excluded[k] ?? 0) + v;
  }
  const opts = { draws, seed };
  const lanes = ['ocr', 'translation'];
  const run = (levelOf) => Object.fromEntries(lanes.map((l) => [l, pageFactor(units[l], pop, (u) => levelOf(l, u), opts)]));
  const by_model = run((l, u) => ({ level: writerOf(l, u), group: 'all' }));
  const by_date = Object.fromEntries(['month', 'quarter'].map((by) => [by, Object.fromEntries(lanes.map((l) => [l, pageFactor(units[l], pop,
    (u) => { const e = writerOf(l, u); return { level: `${e}|${periodOf(u.written_at, by)}`, group: e }; }, { ...opts, pairs: 'adjacent', order: (x) => x.split('|')[1] })]))]));
  // What the pipeline recorded for each model and period: prompt versions and pipeline labels, with their pages.
  const notes = Object.fromEntries(lanes.map((l) => {
    const m = {};
    for (const u of units[l]) for (const by of ['month', 'quarter']) {
      const k = `${by}:${writerOf(l, u)}|${periodOf(u.written_at, by)}`;
      const t = m[k] ?? (m[k] = { prompt_versions: {}, pipelines: {} });
      if (u.prompt_version) t.prompt_versions[u.prompt_version] = (t.prompt_versions[u.prompt_version] ?? 0) + 1;
      if (u.pipeline) t.pipelines[u.pipeline] = (t.pipelines[u.pipeline] ?? 0) + 1;
    }
    return [l, m];
  }));
  const provCount = {};
  for (const u of units.ocr) provCount[u.provider ?? 'unknown'] = (provCount[u.provider ?? 'unknown'] ?? 0) + 1;
  const topProv = new Set(Object.entries(provCount).sort((a, b) => b[1] - a[1]).slice(0, TOP_PROVIDERS).map(([p]) => p));
  const other = {
    correction: run((l, u) => (u.correction == null ? null : { level: u.correction ? 'correction pass' : 'no correction pass', group: 'all' })),
    provider: run((l, u) => ({ level: topProv.has(u.provider ?? 'unknown') ? (u.provider ?? 'unknown') : 'other libraries', group: 'all' })),
    script: run((l, u) => (u.script ? { level: u.script, group: 'all' } : null)),
    import_age: run((l, u) => ({ level: importAgeBand(u.imported_at, u.checked_at), group: 'all' })),
  };
  // The engines seen, with their /about/models name and the raw model ids behind them (pages).
  const engines = {};
  for (const l of lanes) for (const u of units[l]) {
    const base = engineOf(l, u), id = writerOf(l, u), baseName = MODELS.find((m) => m.id === base)?.name ?? u.model;
    const e = engines[id] ?? (engines[id] = { lane: l, name: id === base ? baseName : `${baseName}, then a correction pass`, models: {} });
    e.models[u.model] = (e.models[u.model] ?? 0) + 1;
  }
  return {
    coverage: { rows_without_provenance: rowsWithout, known: { ocr: units.ocr.length, translation: units.translation.length }, unknown, excluded },
    engines, by_model, by_date, notes, other, flags: modelGapFlags(by_model),
  };
}

export function coverageOf(rows, current) {
  const total = Object.values(current).reduce((a, b) => a + b, 0);
  const read = [...new Set(rows.map((r) => r.cell))].reduce((a, c) => a + (current[c] ?? 0), 0);
  return total ? Math.round((1e4 * read) / total) / 1e4 : null;
}

/** The window's estimate, tables and balance. frameByCell: cell → [{ era, provider, pages }] (today's eligible books). */
export function windowReport(rowsIn, current, frameByCell = {}, opts = {}) {
  const rows = latestPerBook(rowsIn);
  if (!rows.length) return null;
  const pop = populationsFor(rows, current);
  const w = weightsFor(rows, pop);
  const cellsRead = [...new Set(rows.map((r) => r.cell))];
  const frame = cellsRead.flatMap((c) => frameByCell[c] ?? []);
  return {
    headline: { ...headline(rows, pop, opts), coverage: coverageOf(rows, current), page_level: pageLevel(rows, pop, opts) },
    ...tables(rows, pop, opts),
    balance: frame.length ? balance(frame, rows.map((r) => ({ era: r.era, provider: r.provider, pages: r.pages_count })), w) : [],
    ...(opts.factors ? { factors: factorReport(rows, pop, opts) } : {}),
  };
}

const pct = (x) => `${(100 * x).toFixed(0)}%`;
/**
 * The change between two windows (Fable review, PR #562 M7). Both windows are restricted to the cells BOTH read, so the
 * two estimates are of the same population; the difference is tested with SE = √(se₁² + se₂²) from each window's
 * bootstrap, at 95%. (Non-overlap of two 95% intervals is a test at about α = 0.006 and misses real changes.) Returns
 * null when either window is empty or they share no cell, else { cells, n_cur, n_prev, cur, prev, diff, half, changed }.
 */
export function changeTest(curRows, prevRows, current, { metric = 'fix', draws = 1000, seed = 550 } = {}) {
  const c0 = latestPerBook(curRows ?? []), p0 = latestPerBook(prevRows ?? []);
  const both = new Set(c0.map((r) => r.cell).filter((x) => p0.some((r) => r.cell === x)));
  const cr = c0.filter((r) => both.has(r.cell)), pr = p0.filter((r) => both.has(r.cell));
  if (!cr.length || !pr.length) return null;
  const hc = headline(cr, populationsFor(cr, current), { draws, seed })[metric];
  const hp = headline(pr, populationsFor(pr, current), { draws, seed })[metric];
  if (hc.est == null || hp.est == null || hc.se == null || hp.se == null) return null;
  const diff = hc.est - hp.est, half = 1.959964 * Math.sqrt(hc.se ** 2 + hp.se ** 2);
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  return { metric, cells: both.size, n_cur: cr.length, n_prev: pr.length, cur: r4(hc.est), prev: r4(hp.est), diff: r4(diff), half: r4(half), changed: Math.abs(diff) > half };
}

/** A plain line on what changed, only when the change test finds one. */
export function whatChanged(t) {
  if (!t?.changed) return null;
  const pts = (x) => `${Math.abs(100 * x).toFixed(0)} points`;
  return `Over the ${t.cells} cells read in both, the share of books with a page to fix ${t.diff > 0 ? 'rose' : 'fell'} from ${pct(t.prev)} (${t.n_prev} books) in the 8 weeks before to ${pct(t.cur)} (${t.n_cur} books) in the last 8 weeks: a change of ${pts(t.diff)}, ± ${pts(t.half)} at 95%.`;
}

/** The report for rows of one method version. current = cell → eligible books now. rounds = quality_sample_rounds docs. */
export function seriesReport(version, allRows, current, rounds = [], now = new Date(), frameByCell = {}) {
  // The estimates are for today's frame: a book read earlier that is no longer in it (hidden, or a partial transcription
  // drawn before the frame required 80% of pages) is listed with the books but left out of every figure, and counted.
  const all = allRows.filter((r) => r.in_frame_now !== false);
  const rows = latestPerBook(all);
  if (!rows.length) return null;
  const byRound = new Map();
  for (const r of all) { const k = r.round ?? 'unrecorded'; if (!byRound.has(k)) byRound.set(k, []); byRound.get(k).push(r); }
  const rec = new Map(rounds.map((d) => [d._id, d]));
  const roundRows = [...byRound].map(([round, rs]) => {
    const d = rec.get(round);
    const tally = d?.controls?.tally ?? controlTally(d?.controls?.items);
    return {
      round, box: d?.box ?? null, first: new Date(Math.min(...rs.map((r) => +new Date(r.checked_at)))).toISOString(),
      last: new Date(Math.max(...rs.map((r) => +new Date(r.checked_at)))).toISOString(),
      books: rs.length, fix: rs.filter((r) => r.fix).length, serious: rs.filter((r) => r.serious).length,
      controls: Object.keys(tally).length ? tally : null,
      allocation: d?.allocation ?? null, frame_def: d?.frame_def ?? null,
      excluded_recent: d?.excluded_recent ?? null, not_drawable: d?.not_drawable ?? null,
      collapsed_cells: d?.collapsed_cells ? Object.keys(d.collapsed_cells).length : null,
    };
  }).sort((a, b) => (a.first < b.first ? -1 : 1));
  const t = now.getTime(), monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const since = (from, to = Infinity) => all.filter((r) => { const x = +new Date(r.checked_at); return x >= from && x < to; });
  const windows = {
    w8: windowReport(since(t - 56 * DAY), current, frameByCell),
    month: windowReport(since(monthStart), current, frameByCell),
    // The page-factor comparisons (#581) are made over all time only: they need every book a cell has.
    all: windowReport(all, current, frameByCell, { factors: true }),
  };
  const prevRows = latestPerBook(since(t - 112 * DAY, t - 56 * DAY));
  const previous_w8 = prevRows.length ? headline(prevRows, populationsFor(prevRows, current)) : null;
  const change = changeTest(since(t - 56 * DAY), prevRows, current);
  return {
    method_id: METHOD_ID, method_version: version,
    books: rows.length, rows: all.length,
    first: new Date(Math.min(...all.map((r) => +new Date(r.checked_at)))).toISOString(),
    last: new Date(Math.max(...all.map((r) => +new Date(r.checked_at)))).toISOString(),
    windows, previous_w8, change,
    what_changed: whatChanged(change),
    ...timeSeries(all, current, { now }),
    rounds: roundRows,
    // Every book behind the figures (latest read), so a number can be traced to the page where the finding is.
    book_rows: latestPerBook(allRows).map((r) => ({
      book_id: r.book_id, title: r.title, language: r.language, cell: r.cell, form: r.form, era: r.era,
      verdict: r.verdict, fix: r.fix, serious: r.serious, in_frame_now: r.in_frame_now !== false, checked_at: new Date(r.checked_at).toISOString(), finding_pages: r.finding_pages,
    })).sort((a, b) => (a.checked_at < b.checked_at ? 1 : -1)),
    provenance: {
      era_from_draw: rows.filter((r) => r.era_from === 'draw').length,
      era_from_catalogue_now: rows.filter((r) => r.era_from !== 'draw').length,
      population_from_draw: rows.filter((r) => r.population).length,
      population_current: rows.filter((r) => !r.population).length,
      outside_frame_now: latestPerBook(allRows).filter((r) => r.in_frame_now === false).length,
      post_stratified: rows.filter((r) => r.draw_cell && r.draw_cell !== r.cell).length,
    },
  };
}

async function main() {
  const now = new Date();
  await withMongo(async (db) => {
    const checks = await db.collection('book_checks').find({ method_id: METHOD_ID, 'frame.stratum': 'uniform' },
      { projection: { _id: 0, book_id: 1, run_id: 1, method_version: 1, frame: 1, verdict: 1, pages_read: 1, page_findings: 1, exposure: 1, checked_at: 1 } }).toArray();
    const served = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: BOOK_PROJECTION }).toArray();
    const eligible = served.filter((b) => b.id && eligibleBook(b));
    const big = analysisCells(eligible, checks.map((r) => r.frame?.cell));
    const current = {}, frameByCell = {};
    for (const b of eligible) {
      const c = cellOf(b, big); current[c] = (current[c] ?? 0) + 1;
      (frameByCell[c] ??= []).push({ era: eraOf(b, now), provider: b.image_source?.provider ?? 'unknown', pages: Number(b.pages_count) || 0 });
    }
    const ids = [...new Set(checks.map((r) => r.book_id))];
    const meta = new Map();
    for (let i = 0; i < ids.length; i += 1000) {
      for (const b of await db.collection('books').find({ id: { $in: ids.slice(i, i + 1000) } }, { projection: BOOK_PROJECTION }).toArray()) meta.set(b.id, b);
    }
    const rounds = await db.collection(ROUNDS_COLLECTION).find({ method: METHOD_ID }).toArray();
    // Every paired-fifths read, any stratum (v3#811 items 7 and 9): repeat reads of the same pages, within a version and
    // across versions. Only the fields the comparison needs.
    const allReads = (await db.collection('book_checks').find({ method_id: METHOD_ID },
      { projection: { _id: 0, book_id: 1, run_id: 1, method_version: 1, 'frame.stratum': 1, verdict: 1, pages_read: 1, page_findings: 1, exposure: 1, checked_at: 1 } }).toArray())
      .map((r) => ({ book_id: r.book_id, method_version: String(r.method_version), pages_read: r.pages_read ?? [], checked_at: r.checked_at, stratum: r.frame?.stratum ?? null, fix: summariseRow(r).verdict === 'fix' }));
    // The cells out of the frame (v3#811 item 2): as the latest round that recorded them says.
    const latestRound = [...rounds].filter((d) => d.left_frame).sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
    const outCells = new Set(Object.keys(latestRound?.left_frame ?? {}));
    const roundMap = new Map(rounds.map((d) => [d._id, d]));
    const rows = checks.map((r) => sampleRow(r, meta.get(r.book_id), big, roundMap));
    const versions = [...new Set(rows.map((r) => r.method_version))].sort((a, b) => Number(b) - Number(a));
    const series = versions.map((v) => seriesReport(v, rows.filter((r) => r.method_version === v), current, rounds, now, frameByCell)).filter(Boolean);
    const formAudit = await db.collection('ops_reports').findOne({ _id: FORM_AUDIT_ID });
    const byAsc = [...versions].sort((a, b) => Number(a) - Number(b));
    const version_pairs = byAsc.slice(1).map((to, i) => {
      const from = byAsc[i];
      const all = versionPairs(allReads, from, to);
      return all ? { ...all, uniform: versionPairs(allReads.filter((r) => r.stratum === 'uniform'), from, to) } : null;
    }).filter(Boolean);
    const report = {
      _id: REPORT_ID, generated_at: now, generated_by: 'scripts/audit/quality-sample-snapshot.mjs',
      method_id: METHOD_ID, indicative_below: INDICATIVE_BELOW, eras: ERAS, paired_arm_issue: PAIRED_ARM_ISSUE,
      frame_def: `served (visible, pages_count > 0), pages_ocr >= ${MIN_OCR_PAGES} and >= ${MIN_OCR_SHARE * 100}% of pages_count`,
      population: { as_of: now.toISOString(), served_books: served.length, eligible_books: eligible.length, cells: current },
      method_changes: series.map((s) => ({ method_version: s.method_version, first: s.first })).sort((a, b) => (a.first < b.first ? -1 : 1)),
      // v3#811: how much served text the frame reaches (item 8), repeat reads (item 7), the same pages across versions (item 9).
      text_coverage: textCoverage(served, outCells, (b) => cellOf(b, big)),
      repeat_reads: repeatAgreement(allReads),
      version_pairs,
      form_audit: formAudit ? {
        generated_at: formAudit.generated_at, method: formAudit.method ?? null, n: formAudit.n, misclassified: formAudit.misclassified, unclear: formAudit.unclear ?? 0,
        rate: formAudit.weighted?.rate ?? formAudit.rate, weighted: !!formAudit.weighted, by_label: formAudit.weighted?.by_label ?? formAudit.by_label ?? null,
        top_cells: (formAudit.weighted?.by_cell ?? []).slice(0, 3),
        approximate: formAudit.weighted?.approximate ?? formAudit.rate > APPROXIMATE_ABOVE,
      } : null,
      series,
    };
    const cur = series[0];
    console.log(`${checks.length} uniform rows; series ${versions.join(', ') || 'none'}; frame ${eligible.length} of ${served.length} served`);
    if (cur?.windows.all) {
      const A = cur.windows.all, h = A.headline.fix, f = (x) => (x == null ? '–' : `${(100 * x).toFixed(1)}%`);
      console.log(`v${cur.method_version}: ${cur.books} books (${cur.rows} rows), ${A.headline.cells_read} cells, deff ${A.headline.deff}; weighted fix ${f(h.est)} [${f(h.ci?.[0])}–${f(h.ci?.[1])}], ${h.k} books; any severe defect ${f(A.headline.serious.est)}`);
      console.log(`  provenance ${JSON.stringify(cur.provenance)}`);
      const P = A.headline.page_level;
      console.log(`  page level: ${f(P.any.est)} [${f(P.any.ci?.[0])}–${f(P.any.ci?.[1])}] of pages carry a counted finding (${P.any.pages_hit} of ${P.pages_read} read, ${P.books} books); transcription ${f(P.transcription.est)}`);
      for (const l of A.languages) console.log(`  ${l.language.padEnd(16)} n=${String(l.n).padStart(3)} ${f(l.fix.est)} [${f(l.fix.ci?.[0])}–${f(l.fix.ci?.[1])}]${l.indicative ? ' indicative' : ''}`);
      for (const b of A.balance) console.log(`  balance ${b.dim}: max diff ${f(b.max_diff)}`);
      console.log(`  what changed: ${cur.what_changed ?? '(no change outside the intervals)'}`);
      const F = A.factors;
      console.log(`  by model: pages known ${JSON.stringify(F.coverage.known)}, unknown ${JSON.stringify(F.coverage.unknown)}, rows without provenance ${F.coverage.rows_without_provenance}`);
      for (const fl of F.flags) console.log(`  FLAG ${fl.lane} ${fl.cell}: ${fl.a} ${f(fl.est_a)} (${fl.books_a} books) vs ${fl.b} ${f(fl.est_b)} (${fl.books_b} books), diff ${f(fl.diff)} [${f(fl.ci[0])}, ${f(fl.ci[1])}]`);
    }
    const T = report.text_coverage;
    console.log(`text coverage: the frame holds ${(100 * T.share).toFixed(1)}% of ${T.served_text_pages} served transcribed pages; ${T.partial_books} partly transcribed books (${T.partial_pages} pages) in no draw; out of the frame ${T.left_frame.cells.join(', ') || 'none'} (${T.left_frame.books} books)`);
    for (const [v, a] of Object.entries(report.repeat_reads)) console.log(`repeat reads v${v}: ${a.pairs} pairs (${a.deliberate} deliberate), agree ${a.agree} (${(100 * a.agreement).toFixed(1)}%), kappa ${a.kappa}, fix→not ${a.fix_to_not}, not→fix ${a.not_to_fix}`);
    for (const p of version_pairs) console.log(`v${p.from}→v${p.to}: ${p.pairs} pairs on the same pages, agree ${(100 * p.agreement).toFixed(1)}%, shift ${(100 * p.shift).toFixed(1)} points [${(100 * p.ci[0]).toFixed(1)}, ${(100 * p.ci[1]).toFixed(1)}]; uniform ${p.uniform?.pairs ?? 0}`);
    console.log(`document ${(JSON.stringify(report).length / 1024).toFixed(0)} KB`);
    if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 1));
    if (APPLY) {
      await db.collection('ops_reports').replaceOne({ _id: REPORT_ID }, report, { upsert: true });
      console.log(`ops_reports/${REPORT_ID} written`);
    } else console.log('dry run — pass --apply to write ops_reports');
    // QA calls by stream, last 7 days (v3#604): its own small document.
    try {
      const streams = await qaStreamsWeek(db, { now });
      console.log(formatStreams(streams).join('\n'));
      if (APPLY) { await db.collection('ops_reports').replaceOne({ _id: STREAMS_REPORT_ID }, streams, { upsert: true }); console.log(`ops_reports/${STREAMS_REPORT_ID} written`); }
    } catch (e) { console.error(`qa-streams: not written (${e.message})`); process.exitCode = 1; }
  }, { noTimeout: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
