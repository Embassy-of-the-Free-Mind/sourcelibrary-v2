#!/usr/bin/env node
// PRIOR ART: scripts/audit/convergent-audit-weekly.sh with AUDIT_OPUS_ONLY=1 (the spare lane's round until #197: 80
// single pages, one Opus read each, a uniform 60 + risk 20 page draw) and scripts/audit/convergent-audit-pool.mjs (its
// pooled comment). This replaces them as the spare-lane round, not the Monday audit, which keeps running. The reads are
// scripts/eval/paired-fifths-check.mjs unchanged (the adopted book check, #8518); the risk stratum is
// scripts/maintenance/book-check-priority.mjs unchanged; the cells' print/manuscript rule is its formOf().
// scripts/eval/spot-check/served-draw.mjs draws served books stratified by lane, not by language x form, and runs on
// import. Nothing drew served BOOKS by language x form with a monthly floor per cell (v3#197).
/**
 * spare-paired-fifths: the spare lane's round (v3#197). Quota that would expire at the end of an account's week buys
 * paired-fifths checks (10 pages and 5 page breaks a book, 5 Opus calls) of two kinds of books:
 *
 *   uniform  served books the check can read (>= 10 pages and >= 80% of the book transcribed) drawn INSIDE language x print/manuscript cells, by a
 *            systematic sample over each cell's books sorted by year (v3#550). Cells get books by --alloc: `hybrid`
 *            (the default for every lane since 2026-11-20: a floor of 12 a cell over the last 30 days, the rest by
 *            Neyman, so the library-wide estimate tightens; equal books per cell gave a design effect of 4.1, v3#550)
 *            or `fewest` (the cell with the fewest uniform books this month first).
 *            Reported per cell, apart from risk.
 *   risk     the head of book-check-priority.mjs (reads x measured risk; its `priority` picks only), so findings go
 *            where repairs pay.
 *   pairs    (v3 #1381, off by default) books a lane gave a production pair (books.production_pairs.<fn>.drawn under the
 *            running experiment) that no pairs-stratum check has read, oldest assignment first; the check moves its
 *            draw onto the paired pages and judges the challenger arm (production-pairs.json judge). The count is
 *            judge.books_per_round, drawn only while judge.enabled or judge.prefer_in_draw. Reported apart, like risk.
 *
 * Every verdict is a book_checks row (method paired-fifths-check, frame.stratum / frame.cell / frame.round). The
 * Monday loop reads book_checks (scripts/eval/error-zoo/labels.mjs): a serious OCR finding on a served page becomes a
 * repair-queue row (needs-second-read until a Gemini read agrees, then queued for its cell's route). This writes no
 * page text and withholds nothing.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/spare-paired-fifths.mjs draw --run DIR \
 *        [--seed N] [--uniform 24] [--risk 16] [--alloc fewest|hybrid] [--pairs N] [--no-record]   (--no-record: no round record, no risk claim; for tests)
 *   node --env-file=… scripts/audit/spare-paired-fifths.mjs run --run DIR [--concurrency 5] [--max-calls N] [--dry]
 *   node --env-file=… scripts/audit/spare-paired-fifths.mjs pool [--label L] [--post [--issue N] [--repo O/R]] DIR [DIR …]
 *
 * The daily lane (v3#381, scripts/audit/paired-fifths-daily.sh on cloudlayer) runs the same draw and run every day
 * with --max-calls 200 and the 85% pace guard, and pools its week on v3#381.
 *
 * `run` resumes: the check skips calls already in its evidence file and never doubles a row. `pool` is read-only
 * except for the GitHub comment with --post.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mulberry32, pairedFifths } from '../lib/paired-fifths.mjs';
import { formOf } from '../maintenance/book-check-priority.mjs';
import { eraOf, eligibleBook, hybridAllocation, yearSorted, systematicPositions, attributeUnits, MIN_OCR_PAGES, MIN_OCR_SHARE, MONTH_FLOOR } from '../lib/quality-sample.mjs';
import { catalogYear } from '../lib/catalogue-year.mjs';
import { loadPairsConfig, PAIR_FUNCTIONS } from '../lib/production-pairs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const METHOD_ID = 'paired-fifths-check';
/** A language x form cell with fewer served books than this joins the `other` cell of its form (2026-11-13: 23 cells). */
export const CELL_MIN_BOOKS = 100;
/** A book checked by this method this recently is not drawn again: the draw is seeded by the book, so it would read the same pages. */
export const RECHECK_DAYS = 30;
/** Where the pooled comment goes: the standing QA thread the spare rounds have always posted to. */
export const POOL_REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v2';
export const POOL_ISSUE = 6420;
/** One record per round (v3#550): the cell populations frozen at draw time, and the round's planted controls. */
export const ROUNDS_COLLECTION = 'quality_sample_rounds';
const TRIES_PER_CELL = 25;
/**
 * A cell none of whose tried books could be paired in this many consecutive rounds (rounds that tried it, recorded in
 * the last LEAVE_WINDOW_DAYS) leaves the frame: it takes no slot, and the round record lists it as not covered (v3#811
 * item 2; measured: one cell tried 5,169 books in 33 rounds and paired none). Once its rounds age out of the window it
 * is tried again, so a cell the check learns to read comes back by itself.
 */
export const LEAVE_AFTER_ROUNDS = 5;
export const LEAVE_WINDOW_DAYS = 30;
/** A risk book claimed by a round drawn this recently is not drawn again (v3#811 item 4: 166 of 948 risk rows were repeats inside a day). */
export const RISK_CLAIM_HOURS = 24;
/**
 * The share of a round's uniform books read a second time, the same pages in a second call (v3#811 item 5): the
 * test-retest data. The second read is its own stratum, `uniform-repeat` (run id <round>-repeat, frame.repeat_of the
 * uniform run id), so every estimate that reads the uniform stratum counts the book once by construction.
 */
export const REPEAT_SHARE = 0.05;
export const REPEAT_STRATUM = 'uniform-repeat';

// ── pure parts (tests/unit/spare-paired-fifths.test.ts) ──
export const langOf = (b) => String(b.language ?? '').trim() || 'unknown';
const rawCell = (b) => `${langOf(b)}/${formOf(b)}`;
/**
 * The language x form cells with at least CELL_MIN_BOOKS books; the rest join other/<form>. A book with no language
 * is its own cell per form (unknown/<form>) at any size, never folded into other (v3#550 requirement 2).
 */
export function bigCells(books, min = CELL_MIN_BOOKS) {
  const n = new Map();
  for (const b of books) n.set(rawCell(b), (n.get(rawCell(b)) ?? 0) + 1);
  return new Set([...n].filter(([c, k]) => k >= min || c.startsWith('unknown/')).map(([c]) => c));
}
/** The raw cells folded into other/<form>, with their books: the draw record lists them (v3#550 requirement 2). */
export function collapsedCells(books, big) {
  const n = {};
  for (const b of books) { const c = rawCell(b); if (!big.has(c)) n[c] = (n[c] ?? 0) + 1; }
  return Object.fromEntries(Object.entries(n).sort((a, b) => b[1] - a[1]));
}
export const cellOf = (b, big) => (big.has(rawCell(b)) ? rawCell(b) : `other/${formOf(b)}`);

/**
 * The cells to draw n uniform books from, one slot at a time to the cell with the fewest books so far this month
 * (tally) plus this round's; ties in a seeded order. A cell in `exhausted` takes no slot.
 */
export function allocate(cells, tally, n, rng, exhausted = new Set()) {
  const order = [...cells].sort();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const given = new Map();
  const out = [];
  for (let k = 0; k < n; k++) {
    let best = null;
    for (const c of order) {
      if (exhausted.has(c)) continue;
      const v = (tally[c] ?? 0) + (given.get(c) ?? 0);
      if (best === null || v < best.v) best = { c, v };
    }
    if (!best) break;
    given.set(best.c, (given.get(best.c) ?? 0) + 1);
    out.push(best.c);
  }
  return out;
}

/**
 * The row's judged pages as page outcomes credited to the engine that wrote them (v3 #1514 Part C), from the row's
 * frame.page_provenance (#581): attributeUnits() decides what counts (a transcription error is the OCR engine's; an
 * English error the translator's, on a served page whose transcription had none; another leaf's text is neither's).
 * Returns [{ task: 'ocr' | 'translation', engine, y }]; [] for a row written before page_provenance (#581).
 */
export function engineUnits(r) {
  const prov = new Map((r.frame?.page_provenance ?? []).map((e) => [e.page_number, e]));
  if (!prov.size) return [];
  const recorded = (r.exposure ?? []).some((x) => x.exposure && x.exposure !== 'unrecorded');
  const served = new Set((r.exposure ?? []).filter((x) => x.exposure === 'served').map((x) => x.page_number));
  const finding = new Map((r.page_findings ?? []).map((f) => [f.page_number, f]));
  const pages = (r.pages_read ?? []).map((n) => {
    const f = finding.get(n);
    return { page: n, served: recorded ? served.has(n) : null, prov: prov.get(n) ?? null, wrong_page: !!f?.wrong_page,
      ocr_err: !!f && (f.errors ?? []).some((e) => e.stage === 'ocr'), en_err: !!f && (f.errors ?? []).some((e) => e.stage === 'translation') };
  });
  const u = attributeUnits({ book_id: r.book_id, cell: r.frame?.cell ?? null, checked_at: r.checked_at ?? null }, pages);
  return [...u.ocr.map((x) => ({ task: 'ocr', engine: x.model, y: x.y })), ...u.translation.map((x) => ({ task: 'translation', engine: x.model, y: x.y }))];
}

/** An engine enters a cell's comparison with at least this many judged pages (v3 #1514 Part C). */
export const ENGINE_MIN_PAGES = 5;

/**
 * The by-engine lines of the pooled report (v3 #1514 Part C): inside each cell and task, the judged pages each engine
 * wrote and how many carry a serious error, for cells where at least two engines have ENGINE_MIN_PAGES pages (a
 * comparison is only made inside one cell). rows: summariseRow() output. Observational: what an engine was given to
 * read is not random, so a gap here goes to a paired test (#1514), never to a route change.
 */
export function engineLines(rows) {
  const t = new Map(); // cell|task → engine → { books:Set, n, k }
  for (const r of rows) for (const u of r.engines ?? []) {
    if (!u.engine) continue;
    const key = `${r.cell}|${u.task}`;
    if (!t.has(key)) t.set(key, new Map());
    const e = t.get(key).get(u.engine) ?? { books: new Set(), n: 0, k: 0 };
    e.books.add(r.book_id); e.n++; e.k += u.y;
    t.get(key).set(u.engine, e);
  }
  const out = [];
  for (const key of [...t.keys()].sort()) {
    const es = [...t.get(key)].filter(([, e]) => e.n >= ENGINE_MIN_PAGES).sort((a, b) => b[1].n - a[1].n);
    if (es.length < 2) continue;
    const [cell, task] = key.split('|');
    for (const [engine, e] of es) out.push({ cell, task, engine, books: e.books.size, pages: e.n, serious: e.k });
  }
  return out;
}

/**
 * A book_checks row's place in the report: stratum, cell, and what its pages found.
 * The check reads a page with no English as a serious translation error ("no English translation was supplied", T1).
 * That is a page not yet translated, not a wrong one, so here an English finding counts only on a page whose English
 * is served, and a book whose only findings are that ("untranslated_only") reads as show.
 */
export function summariseRow(r) {
  const served = new Set((r.exposure ?? []).filter((x) => x.exposure === 'served').map((x) => x.page_number));
  const ocrHit = (f) => f.wrong_page || (f.errors ?? []).some((e) => e.stage !== 'translation');
  const enHit = (f) => served.has(f.page_number) && (f.errors ?? []).some((e) => e.stage === 'translation');
  const all = r.page_findings ?? [];
  const pf = all.filter((f) => ocrHit(f) || enHit(f));
  const errs = pf.flatMap((f) => f.errors ?? []);
  const untranslatedOnly = all.length > 0 && pf.length === 0;
  return {
    book_id: r.book_id, run_id: r.run_id, stratum: r.frame?.stratum ?? 'unrecorded', cell: r.frame?.cell ?? null, version: r.method_version == null ? null : String(r.method_version),
    engines: engineUnits(r),
    verdict: untranslatedOnly ? 'show' : r.verdict, untranslated_only: untranslatedOnly,
    pages: (r.pages_read ?? []).length,
    serious_pages: pf.length,
    ocr_pages: pf.filter(ocrHit).length,
    translation_pages: pf.filter(enHit).length,
    break_findings: errs.filter((e) => /^page break:/.test(e.problem ?? '')).length,
    // Served pages with a serious OCR finding: the ones the Monday repair queue picks up.
    to_queue: pf.filter((f) => (f.wrong_page || (f.errors ?? []).some((e) => e.stage === 'ocr'))
      && (r.exposure ?? []).some((x) => x.page_number === f.page_number && x.exposure === 'served')).length,
  };
}

const pct = (k, n) => (n ? `${Math.round((100 * k) / n)}%` : '–');
/**
 * The pooled markdown: uniform by cell and population-weighted, risk apart. population: cell → readable books (the
 * draw's frame: served, >= 10 pages and >= 80% transcribed), the weights the daily snapshot uses. The library figure
 * is `fix`, as on the snapshot (quality-sample-snapshot.mjs).
 */
export function poolMarkdown(rows, { label, title = 'Spare-lane paired-fifths rounds', population = {}, rounds = 0, notes = [] } = {}) {
  // A book in two rounds counts once: its latest row.
  const byBook = new Map();
  for (const r of rows) byBook.set(`${r.stratum}|${r.book_id}`, r);
  const all = [...byBook.values()];
  const strata = ['uniform', 'risk', REPEAT_STRATUM, 'pairs'].map((s) => [s, all.filter((r) => r.stratum === s)]).filter(([s, rs]) => s === 'uniform' || s === 'risk' || rs.length);
  const line = (name, rs) => {
    const v = (x) => rs.filter((r) => r.verdict === x).length;
    const pages = rs.reduce((a, r) => a + r.pages, 0), ser = rs.reduce((a, r) => a + r.serious_pages, 0);
    return `| ${name} | ${rs.length} | ${v('show')} | ${v('caveat')} | ${v('fix')} | ${pages} | ${ser} (${pct(ser, pages)}) | ${rs.reduce((a, r) => a + r.ocr_pages, 0)} | ${rs.reduce((a, r) => a + r.translation_pages, 0)} | ${rs.reduce((a, r) => a + r.break_findings, 0)} |`;
  };
  const head = '| | books | show | caveat | fix | pages | serious pages | OCR | English | break findings |\n|---|---|---|---|---|---|---|---|---|---|';
  const versions = [...new Set(all.map((r) => r.version).filter(Boolean))].sort();
  const ver = versions.length ? versions.map((v) => `v${v}`).join(' and ') : 'version not recorded';
  const out = [`**${title}** (${label}): ${rounds} round(s), ${all.length} books. Opus, one reader, against the page images; a pair of facing pages a call (paired-fifths-check ${ver}, scripts/eval/methods/paired-fifths-check.md). Verdicts are book_checks rows; nothing was written to a page.`, '', head];
  for (const [s, rs] of strata) out.push(line(s, rs));
  const uni = strata[0][1];
  if (uni.length) {
    const cells = [...new Set(uni.map((r) => r.cell))].sort();
    out.push('', '**Uniform stratum by cell** (readable books drawn uniformly inside each language × print/manuscript cell; books go to cells by a monthly floor per cell and then by Neyman allocation, not in proportion to the cells, so the pooled row above is NOT the library rate):', '', head.replace('| |', '| cell |'));
    for (const c of cells) out.push(line(c, uni.filter((r) => r.cell === c)));
    // Library-wide, weighted by each cell's readable books (a cell read this period stands for itself only).
    let w = 0, fix = 0;
    for (const c of cells) {
      const rs = uni.filter((r) => r.cell === c), N = population[c];
      if (!N || !rs.length) continue;
      w += N; fix += (N * rs.filter((r) => r.verdict === 'fix').length) / rs.length;
    }
    const covered = Object.values(population).reduce((a, b) => a + b, 0);
    if (w) out.push('', `Weighted by readable books a cell: **${pct(fix, w)} of books have a page to fix**, over the ${cells.length} cells read (${Math.round((100 * w) / (covered || w))}% of readable books).${versions.length > 1 ? ' Rows of two method versions are counted together here; the daily snapshot keeps them apart.' : ''} One reader, a handful of books a cell: a period's figure, not the library estimate, which is the daily snapshot (/admin/quality/sample).`);
  }
  // By engine (v3 #1514 Part C): the uniform rows' pages credited to the engine that wrote them, inside each cell.
  const eng = engineLines(uni);
  if (eng.length) {
    out.push('', '**By engine, inside each cell** (uniform rows; a judged page is credited to the engine that wrote its transcription, or its served English; cells where two or more engines wrote at least ' + ENGINE_MIN_PAGES + ' judged pages). Observational: the engines did not read the same books, so a gap here asks for a paired test, not a route change.', '',
      '| cell | task | engine | books | pages | serious pages |', '|---|---|---|---|---|---|');
    for (const e of eng) out.push(`| ${e.cell} | ${e.task === 'ocr' ? 'transcription' : 'English'} | ${e.engine} | ${e.books} | ${e.pages} | ${e.serious} (${pct(e.serious, e.pages)}) |`);
  }
  const un = all.filter((r) => r.untranslated_only).length;
  if (un) out.push('', `${un} book(s) whose only findings are pages with no English yet are counted as show: the check grades a missing translation as a serious English error (T1), which is a gap, not a wrong text.`);
  const q = all.reduce((a, r) => a + r.to_queue, 0);
  out.push('', `**To repair:** ${q} served page(s) with a serious OCR finding. The Monday loop reads book_checks (labels.mjs → repair-queue.mjs): each waits as needs-second-read until a Gemini read agrees, then is queued for its cell's route.`);
  if (notes.length) out.push('', ...notes.map((n) => `- ${n}`));
  return out.join('\n');
}

/**
 * The cells that leave the frame (LEAVE_AFTER_ROUNDS): rounds is [{ _id, created_at, cells: { c: { tried, drawn } } }]
 * in any order. A cell counts only the rounds that tried at least one of its books; its last n such rounds must all have
 * drawn none. Returns { cell: { rounds, tried, last } }.
 */
export function cellsOutOfFrame(rounds, n = LEAVE_AFTER_ROUNDS) {
  const hist = {};
  for (const r of [...rounds].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))) {
    for (const [c, v] of Object.entries(r.cells ?? {})) if (v?.tried > 0) (hist[c] ??= []).push({ ...v, round: r._id });
  }
  const out = {};
  for (const [c, h] of Object.entries(hist)) {
    const last = h.slice(0, n);
    if (last.length >= n && last.every((v) => !(v.drawn > 0))) out[c] = { rounds: last.length, tried: last.reduce((a, v) => a + v.tried, 0), last: last[0].round };
  }
  return out;
}

/** The risk books claimed by rounds other than `self` (round records with risk_books). */
export function claimedRiskBooks(rounds, self = null) {
  return new Set(rounds.filter((r) => r._id !== self).flatMap((r) => r.risk_books ?? []));
}

/**
 * Of my risk books, the ones an EARLIER round also claims (two draws a few seconds apart both pass the read-side
 * check): the earlier claim wins, ties by name. me: { _id, created_at, risk_books }.
 */
export function lostClaims(me, others) {
  const t = new Date(me.created_at).getTime(), mine = new Set(me.risk_books ?? []), lost = new Set();
  for (const o of others) {
    if (o._id === me._id) continue;
    const to = new Date(o.created_at).getTime();
    if (!(to < t || (to === t && String(o._id) < String(me._id)))) continue;
    for (const b of o.risk_books ?? []) if (mine.has(b)) lost.add(b);
  }
  return lost;
}

/** The uniform books read twice: round(share x drawn), at least one when 10 or more were drawn, seeded. */
export function repeatPicks(uniform, rng, share = REPEAT_SHARE) {
  const k = Math.min(uniform.length, Math.max(uniform.length >= 10 ? 1 : 0, Math.round(share * uniform.length)));
  const idx = [...uniform.keys()];
  for (let a = idx.length - 1; a > 0; a--) { const b = Math.floor(rng() * (a + 1)); [idx[a], idx[b]] = [idx[b], idx[a]]; }
  return idx.slice(0, k).sort((a, b) => a - b).map((i) => uniform[i]);
}

// ── Mongo parts ──
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes(`--${n}`);
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** Counts per cell for `fewest` allocation: allocate() one slot at a time, a cell leaving once it has no book left. */
export function fewestCounts(cells, tally, U, seed) {
  const n = Object.fromEntries(Object.keys(cells).map((c) => [c, 0]));
  for (let k = 0; k < U; k++) {
    const full = new Set(Object.keys(cells).filter((c) => n[c] >= cells[c].avail));
    const [c] = allocate(Object.keys(cells), Object.fromEntries(Object.keys(cells).map((h) => [h, (tally[h] ?? 0) + n[h]])), 1, mulberry32(seed + k), full);
    if (!c) break;
    n[c]++;
  }
  return n;
}

/**
 * The draw (v3#550 Stratification requirements). Frame: served books the check can read (pages_ocr >= MIN_OCR_PAGES),
 * counted per cell at draw time. Strata: language x form (bigCells; unknown its own cell; collapsed cells recorded).
 * Allocation: `hybrid` (default, every lane: the 30-day floor, then Neyman) or `fewest` (the cell with the fewest
 * books this month first). Inside a cell: a systematic sample with a random start over the cell's
 * books sorted by catalogue year (undated last); a book the check cannot pair is replaced by the next one in that order,
 * inside its own interval, and counted. Only a uniform-stratum check on the current method version in the last
 * RECHECK_DAYS excludes a book (v3#811). A cell out of the frame (cellsOutOfFrame) takes no slot. The risk stratum skips
 * books another round claimed in the last RISK_CLAIM_HOURS, and REPEAT_SHARE of the uniform books are read twice.
 */
async function draw(run) {
  const { withMongo } = await import('../lib/mongo.mjs');
  const { eligiblePage } = await import('../eval/confidence-7866/lib.mjs');
  const { PAGE_PROJECTION } = await import('../eval/paired-fifths-8405/run.mjs');
  const { METHOD } = await import('../eval/paired-fifths-check.mjs');
  const seed = Number(arg('seed', Date.now() % 1e9)), U = Number(arg('uniform', 24)), R = Number(arg('risk', 16));
  const PP = loadPairsConfig();
  const P = PP.judge?.enabled || PP.judge?.prefer_in_draw ? Number(arg('pairs', PP.judge?.books_per_round ?? 0)) : 0;
  const ALLOC = arg('alloc', 'hybrid');
  if (!['fewest', 'hybrid'].includes(ALLOC)) throw new Error(`--alloc must be fewest or hybrid, not ${ALLOC}`);
  const name = path.basename(run);
  // A re-run of a round's brief resumes: the draw is kept, so the books (and the run ids) stay the same.
  if (fs.existsSync(path.join(run, 'draw.json'))) { console.log(`draw ${name}: kept (draw.json exists)`); return; }
  fs.mkdirSync(run, { recursive: true });
  const rng = mulberry32(seed);
  const now = new Date();
  const out = {
    name, seed, created_at: now.toISOString(), method: METHOD_ID, method_version: METHOD.version,
    run_ids: { uniform: `${name}-uniform`, [REPEAT_STRATUM]: `${name}-repeat`, risk: `${name}-risk`, pairs: `${name}-pairs` },
    frame_def: `served, pages_ocr >= ${MIN_OCR_PAGES} and >= ${MIN_OCR_SHARE * 100}% of pages_count`, allocation: ALLOC, cells: {}, collapsed_cells: {},
    left_frame: {}, uniform: [], [REPEAT_STRATUM]: [], risk: [], pairs: [],
  };
  let claimed = new Set();
  await withMongo(async (db) => {
    const served = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1, title: 1, language: 1, published: 1, year: 1, pages_ocr: 1, pages_count: 1, 'image_source.provider': 1 } }).toArray();
    const frame = served.filter((b) => b.id && eligibleBook(b));
    const big = bigCells(frame);
    out.collapsed_cells = collapsedCells(frame, big);
    const byCell = new Map();
    for (const b of frame) { const c = cellOf(b, big); if (!byCell.has(c)) byCell.set(c, []); byCell.get(c).push(b); }
    const servedBy = {};
    for (const b of served) if (b.id) { const c = cellOf(b, big); servedBy[c] = (servedBy[c] ?? 0) + 1; }
    // Requirement 5: only the uniform stratum's own recent reads exclude a book; a risk-stratum read or repair does not.
    // Both the exclusion and the floor count the CURRENT method version only (v3#811 item 1): counting older rows made
    // every cell read as full when the version changed, so the new series reached only the big cells. A book last read
    // on an older version may be drawn again: the draw inside a book is seeded by its id, so it is read on the same
    // pages, a paired old-to-new comparison.
    const current = { method_id: METHOD_ID, method_version: METHOD.version, 'frame.stratum': 'uniform' };
    const since = new Date(Date.now() - RECHECK_DAYS * 864e5);
    const recent = new Set(await db.collection('book_checks').distinct('book_id', { ...current, checked_at: { $gte: since } }));
    // The floor counts the last 30 days, not the calendar month (Fable review, PR #562 M3: a calendar month makes every
    // round in its first days spend all its books on equal floor deficits).
    const monthStart = new Date(now.getTime() - 30 * 864e5);
    const tally = {};
    for (const r of await db.collection('book_checks').aggregate([{ $match: { ...current, checked_at: { $gte: monthStart } } }, { $group: { _id: '$frame.cell', n: { $sum: 1 } } }]).toArray()) tally[r._id] = r.n;
    // Recent round records: the cells that leave the frame (item 2) and the risk books already claimed (item 4).
    const roundsRecent = await db.collection(ROUNDS_COLLECTION).find({ created_at: { $gte: new Date(now.getTime() - LEAVE_WINDOW_DAYS * 864e5) } }, { projection: { _id: 1, created_at: 1, cells: 1, risk_books: 1, pairs_books: 1 } }).toArray();
    out.left_frame = cellsOutOfFrame(roundsRecent.filter((r) => r._id !== name));
    claimed = claimedRiskBooks(roundsRecent.filter((r) => new Date(r.created_at) >= new Date(now.getTime() - RISK_CLAIM_HOURS * 36e5)), name);
    // The pairs stratum (v3 #1381): paired books no pairs-stratum check has read, and no other round drew in the last
    // RISK_CLAIM_HOURS (a round that drew a book and never read it frees it the next day, as risk claims do).
    if (P > 0) {
      const exp = PP.experiment;
      const cands = await db.collection('books').find({ $or: PAIR_FUNCTIONS.map((fn) => ({ [`production_pairs.${fn}.experiment`]: exp, [`production_pairs.${fn}.drawn`]: true })), pages_ocr: { $gte: MIN_OCR_PAGES } },
        { projection: { _id: 0, id: 1, title: 1, language: 1, production_pairs: 1 } }).toArray();
      const read = new Set(await db.collection('book_checks').distinct('book_id', { method_id: METHOD_ID, 'frame.stratum': 'pairs', book_id: { $in: cands.map((b) => b.id) } }));
      // Ready: every paired page of every drawn function carries the live arm's stamp. A book still in its first read
      // (or not yet translated) waits; checking it now would judge no pair and the `read` exclusion would drop it for good.
      const stamped = new Set();
      for (const fn of PAIR_FUNCTIONS) {
        const ids = cands.flatMap((b) => (b.production_pairs?.[fn]?.experiment === exp && b.production_pairs[fn].drawn ? b.production_pairs[fn].pages ?? [] : []));
        for (let i = 0; i < ids.length; i += 5000)
          for (const pg of await db.collection('pages').find({ id: { $in: ids.slice(i, i + 5000) }, [`${fn}.engine.run.experiment.id`]: exp, [`${fn}.engine.run.experiment.arm`]: 'live' }, { projection: { _id: 0, id: 1 } }).toArray()) stamped.add(`${fn}|${pg.id}`);
      }
      const elsewhere = new Set(roundsRecent.filter((r) => r._id !== name && new Date(r.created_at) >= new Date(now.getTime() - RISK_CLAIM_HOURS * 36e5)).flatMap((r) => r.pairs_books ?? []));
      out.pairs = pickPairBooks(cands, { exp, exclude: new Set([...read, ...elsewhere]), ready: (fn, id) => stamped.has(`${fn}|${id}`), n: P }).map((b) => ({ ...b, round: name }));
    }
    // S_h for Neyman: the cell's uniform rows of the last 8 weeks (the headline outcome, verdict fix), by the book's cell today.
    const recentRows = {};
    if (ALLOC === 'hybrid') {
      const cellById = new Map(frame.map((b) => [b.id, cellOf(b, big)]));
      for (const r of await db.collection('book_checks').find({ method_id: METHOD_ID, 'frame.stratum': 'uniform', checked_at: { $gte: new Date(Date.now() - 56 * 864e5) } }, { projection: { _id: 0, book_id: 1, frame: 1, page_findings: 1, exposure: 1, pages_read: 1, verdict: 1 } }).toArray()) {
        const c = cellById.get(r.book_id) ?? r.frame?.cell; if (!c) continue;
        const t = recentRows[c] ?? (recentRows[c] = { k: 0, n: 0 }); t.n++; if (summariseRow(r).verdict === 'fix') t.k++;
      }
    }
    // A cell out of the frame offers no book: it takes no slot and its books are not tried.
    const avail = new Map([...byCell].map(([c, bs]) => [c, out.left_frame[c] ? [] : bs.filter((b) => !recent.has(b.id))]));
    for (const [c, bs] of byCell) {
      out.cells[c] = { eligible: bs.length, served: servedBy[c] ?? 0, month_before: tally[c] ?? 0, excluded_recent: out.left_frame[c] ? 0 : bs.length - avail.get(c).length, avail: avail.get(c).length, alloc: 0, drawn: 0, tried: 0, not_drawable: 0, ...(out.left_frame[c] ? { left_frame: true } : {}), ...(recentRows[c] ? { recent_8w: recentRows[c] } : {}) };
    }
    const cellsIn = Object.fromEntries(Object.entries(out.cells).filter(([, v]) => !v.left_frame).map(([c, v]) => [c, { N: v.eligible, avail: v.avail }]));
    const counts = ALLOC === 'hybrid'
      ? hybridAllocation({ cells: cellsIn, month: tally, recent: recentRows, U, floor: MONTH_FLOOR, rng: mulberry32(seed + 1) }).n
      : fewestCounts(cellsIn, tally, U, seed);
    const drawable = async (id) => {
      const all = await db.collection('pages').find({ book_id: id }, { projection: PAGE_PROJECTION }).sort({ page_number: 1 }).toArray();
      return pairedFifths(all.map((p) => ({ page_number: p.page_number, eligible: eligiblePage(p) })), id).length >= 4;
    };
    // Each cell's books in year order once; `next` marks how far a pass has used them.
    const order = new Map(Object.keys(out.cells).map((c) => [c, yearSorted(avail.get(c).slice().sort((x, y) => (x.id < y.id ? -1 : 1)), (b) => catalogYear(b, now), mulberry32(seed + c.length * 7919 + out.cells[c].eligible))]));
    const tried = new Map(Object.keys(out.cells).map((c) => [c, new Set()]));
    const pass = async (want, k) => {
      for (const c of Object.keys(want).sort()) {
        const n = want[c] ?? 0, cs = out.cells[c];
        if (!n) continue;
        cs.alloc += n;
        // A later pass samples systematically over the books no earlier pass touched, in the same year order.
        const left = order.get(c).filter((b) => !tried.get(c).has(b.id));
        const pos = systematicPositions(left.length, n, mulberry32(seed + 31 * cs.eligible + k));
        for (let i = 0; i < pos.length; i++) {
          // The slot's interval: its own position up to the next one. Substitutes stay inside it, so the date balance holds.
          const end = i + 1 < pos.length ? pos[i + 1] : left.length;
          let got = null;
          // The systematic position first; then substitutes in a seeded random order inside the interval (Fable review,
          // PR #562: walking forward gave the book after a run of unpairable ones that run's probability).
          const rest = [];
          for (let j = pos[i] + 1; j < end; j++) rest.push(j);
          const rr = mulberry32(seed + 7 * pos[i] + k);
          for (let a = rest.length - 1; a > 0; a--) { const b = Math.floor(rr() * (a + 1)); [rest[a], rest[b]] = [rest[b], rest[a]]; }
          for (const j of [pos[i], ...rest].slice(0, TRIES_PER_CELL)) {
            cs.tried++; tried.get(c).add(left[j].id);
            if (await drawable(left[j].id)) { got = left[j]; break; }
            cs.not_drawable++;
          }
          if (!got) continue;
          cs.drawn++;
          // era and cell_population (the cell's ELIGIBLE books at draw time) reach the row's frame (v3#550).
          out.uniform.push({ book_id: got.id, stratum: 'uniform', cell: c, round: name, era: eraOf(got, now), cell_population: cs.eligible, language: got.language ?? null, title: String(got.title ?? '').slice(0, 80) });
        }
      }
    };
    await pass(counts, 1);
    // A cell that came up short (its books cannot be paired) gives its slots to the others, by the same rule (2 more passes).
    for (let k = 2; k <= 3 && out.uniform.length < U; k++) {
      const short = new Set(Object.entries(out.cells).filter(([, v]) => v.drawn < v.alloc).map(([c]) => c));
      const more = Object.fromEntries(Object.entries(out.cells).filter(([c, v]) => !short.has(c) && !v.left_frame).map(([c, v]) => [c, { N: v.eligible, avail: v.avail - tried.get(c).size }]));
      if (!Object.keys(more).length) break;
      const tallyNow = Object.fromEntries(Object.entries(out.cells).map(([c, v]) => [c, (tally[c] ?? 0) + v.drawn]));
      const left = U - out.uniform.length;
      await pass(ALLOC === 'hybrid' ? hybridAllocation({ cells: more, month: tallyNow, recent: recentRows, U: left, floor: MONTH_FLOOR, rng: mulberry32(seed + k) }).n : fewestCounts(more, tallyNow, left, seed + 1000 * k), k);
    }
    for (const v of Object.values(out.cells)) v.skip_rate = v.tried ? Math.round((1e3 * v.not_drawable) / v.tried) / 1e3 : null;
    out.exhausted_cells = Object.entries(out.cells).filter(([, v]) => v.drawn < v.alloc).map(([c]) => c);
    out.excluded_recent = Object.values(out.cells).reduce((a, v) => a + v.excluded_recent, 0);
    out.not_drawable = Object.values(out.cells).reduce((a, v) => a + v.not_drawable, 0);
    // Not covered: the frame books of the cells that left it, on the round record for the snapshot to report.
    out.left_frame_books = Object.keys(out.left_frame).reduce((a, c) => a + (out.cells[c]?.eligible ?? 0), 0);
  }, { noTimeout: true });
  // The deliberate repeat (item 5): the same books, the same pages (the draw inside a book is seeded by its id), a
  // second call under the repeat run id.
  out[REPEAT_STRATUM] = repeatPicks(out.uniform, mulberry32(seed + 5)).map((b) => ({ ...b, stratum: REPEAT_STRATUM, repeat_of: out.run_ids.uniform }));
  // The risk stratum: book-check-priority.mjs's own queue (it skips any book checked in 30 days), priority picks only.
  if (R > 0) {
    const qf = path.join(run, 'risk-queue.jsonl');
    // The queue skips books with a finished row, not books another round has drawn and not yet read: ask for enough to
    // pass over the claimed ones.
    const r = spawnSync('node', ['scripts/maintenance/book-check-priority.mjs', `--limit=${R * 2 + Math.min(claimed.size, 10 * R)}`, `--seed=${seed}`, `--out=${qf}`], { cwd: ROOT, encoding: 'utf8', env: process.env, timeout: 1800e3 });
    if (r.status !== 0) out.risk_error = (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(-400);
    else {
      const taken = new Set([...out.uniform, ...out.pairs].map((b) => b.book_id));
      for (const l of fs.readFileSync(qf, 'utf8').split('\n').filter(Boolean)) {
        const q = JSON.parse(l);
        if (q.stratum !== 'priority' || taken.has(q.book_id) || out.risk.length >= R) continue;
        if (claimed.has(q.book_id)) { out.risk_claimed_skipped = (out.risk_claimed_skipped ?? 0) + 1; continue; }
        out.risk.push({ book_id: q.book_id, stratum: 'risk', cell: null, round: name, language: q.language ?? null, title: String(q.title ?? '').slice(0, 80), risk: q.risk, risk_basis: q.risk_basis, reads: q.reads });
      }
    }
  }
  // The run reads the books in this file's order; shuffled (seeded), so a round cut short by its call cap loses books
  // at random, not one cell's latest and undated ones (Fable review, PR #562).
  {
    const rr = mulberry32(seed + 99);
    for (let a = out.uniform.length - 1; a > 0; a--) { const b = Math.floor(rr() * (a + 1)); [out.uniform[a], out.uniform[b]] = [out.uniform[b], out.uniform[a]]; }
  }
  // The record (with the round's risk claims) goes in before the book files are written: a claim an earlier round
  // made in the same minute wins, and this round drops that book.
  if (!flag('no-record')) await recordRound(out);
  for (const s of STRATA) fs.writeFileSync(path.join(run, `${fileOf(s)}.jsonl`), out[s].map((b) => JSON.stringify({ book_id: b.book_id, stratum: b.stratum, ...(b.cell ? { cell: b.cell } : {}), round: b.round, ...(b.era ? { era: b.era } : {}), ...(b.cell_population ? { cell_population: b.cell_population } : {}), ...(b.repeat_of ? { repeat_of: b.repeat_of } : {}) })).join('\n') + (out[s].length ? '\n' : ''));
  fs.writeFileSync(path.join(run, 'draw.json'), JSON.stringify(out, null, 1) + '\n');
  const left = Object.keys(out.left_frame);
  console.log(`draw ${name}: uniform ${out.uniform.length}/${U} over ${new Set(out.uniform.map((b) => b.cell)).size} cells (${out[REPEAT_STRATUM].length} read twice), risk ${out.risk.length}/${R}${P > 0 ? `, pairs ${out.pairs.length}/${P}` : ''}${out.risk_claimed_skipped ? ` (${out.risk_claimed_skipped} claimed by another round skipped)` : ''}${out.risk_error ? ` (risk draw failed: ${out.risk_error})` : ''}${left.length ? `; out of the frame: ${left.join(', ')} (${out.left_frame_books} books)` : ''}; seed ${seed}`);
  if (out.uniform.length + out.risk.length + out.pairs.length === 0) process.exitCode = 1;
}

/**
 * The pairs stratum's books (v3 #1381): candidates are books with a drawn assignment under experiment `exp` for any
 * function; those in `exclude` (already read in the stratum, or drawn by another recent round) are skipped, and so is
 * a book any of whose paired pages is not `ready(fn, page_id)` (read and live-stamped) yet; the oldest
 * assignment goes first, so no paired book waits behind newer ones. Returns up to n draw entries.
 */
export function pickPairBooks(cands, { exp, exclude = new Set(), ready = () => true, n }) {
  const fns = (b) => PAIR_FUNCTIONS.filter((fn) => b.production_pairs?.[fn]?.experiment === exp && b.production_pairs[fn].drawn);
  const isReady = (b) => fns(b).every((fn) => (b.production_pairs[fn].pages ?? []).length && b.production_pairs[fn].pages.every((id) => ready(fn, id)));
  const at = (b) => Math.min(...PAIR_FUNCTIONS.map((fn) => b.production_pairs?.[fn]).filter((a) => a?.experiment === exp && a.drawn).map((a) => new Date(a.at).getTime() || 0));
  return cands.filter((b) => b.id && !exclude.has(b.id) && Number.isFinite(at(b)) && isReady(b))
    .sort((a, b) => at(a) - at(b) || String(a.id).localeCompare(String(b.id))).slice(0, Math.max(0, n))
    .map((b) => ({ book_id: b.id, stratum: 'pairs', cell: null, language: b.language ?? null, title: String(b.title ?? '').slice(0, 80),
      functions: fns(b) }));
}

/** The strata a round reads, in the order `run` reads them, and the books file of each. */
export const STRATA = ['uniform', REPEAT_STRATUM, 'pairs', 'risk'];
const fileOf = (s) => (s === REPEAT_STRATUM ? 'repeat' : s);

/**
 * The round's record in Mongo (v3#550): a draw.json lives on a box's scratch and is reaped; the snapshot
 * (quality-sample-snapshot.mjs) reads this instead. Insert-once: a re-drawn round keeps its first record. A failed
 * write is reported and does not stop the round.
 */
export function roundRecord(d, host = process.env.HOSTNAME || '') {
  const keep = ['eligible', 'served', 'excluded_recent', 'alloc', 'drawn', 'tried', 'not_drawable', 'skip_rate', 'left_frame'];
  return {
    _id: d.name, method: d.method, method_version: d.method_version ?? null, created_at: new Date(d.created_at), seed: d.seed, run_ids: d.run_ids, box: host || null,
    frame_def: d.frame_def ?? null, allocation: d.allocation ?? null,
    cells: Object.fromEntries(Object.entries(d.cells).map(([c, v]) => [c, Object.fromEntries(keep.filter((k) => v[k] != null).map((k) => [k, v[k]]))])),
    collapsed_cells: d.collapsed_cells ?? {},
    uniform: d.uniform.length, risk: d.risk.length, pairs: (d.pairs ?? []).length, exhausted_cells: d.exhausted_cells ?? [],
    excluded_recent: d.excluded_recent ?? null, not_drawable: d.not_drawable ?? null,
    // v3#811: the cells out of the frame (not covered), the uniform books read twice, the risk books this round claims.
    left_frame: d.left_frame ?? {}, left_frame_books: d.left_frame_books ?? 0,
    repeat_books: (d[REPEAT_STRATUM] ?? []).map((b) => b.book_id), risk_books: d.risk.map((b) => b.book_id),
    pairs_books: (d.pairs ?? []).map((b) => b.book_id),
  };
}
async function recordRound(d) {
  try {
    const { withMongo } = await import('../lib/mongo.mjs');
    const os = await import('node:os');
    await withMongo(async (db) => {
      const { _id, ...rec } = roundRecord(d, os.hostname());
      await db.collection(ROUNDS_COLLECTION).updateOne({ _id }, { $setOnInsert: rec }, { upsert: true });
      if (!rec.risk_books.length) return;
      // A round drawn in the same minute passed the same read-side check: the earlier claim keeps the book.
      const me = await db.collection(ROUNDS_COLLECTION).findOne({ _id }, { projection: { _id: 1, created_at: 1, risk_books: 1, seed: 1 } });
      // A record left by an earlier draw under this name (insert-once kept it) is not this draw's claim: leave it alone.
      if (me?.seed !== d.seed) { console.error(`round record ${_id} is an earlier draw's (seed ${me?.seed}); this draw's risk books are not claimed`); return; }
      const others = await db.collection(ROUNDS_COLLECTION).find({ _id: { $ne: _id }, risk_books: { $in: me.risk_books ?? [] }, created_at: { $gte: new Date(new Date(me.created_at).getTime() - RISK_CLAIM_HOURS * 36e5) } }, { projection: { _id: 1, created_at: 1, risk_books: 1 } }).toArray();
      const lost = lostClaims(me, others);
      if (!lost.size) return;
      d.risk = d.risk.filter((b) => !lost.has(b.book_id));
      d.risk_claimed_skipped = (d.risk_claimed_skipped ?? 0) + lost.size;
      await db.collection(ROUNDS_COLLECTION).updateOne({ _id }, { $set: { risk_books: d.risk.map((b) => b.book_id), risk: d.risk.length } });
    });
  } catch (e) { console.error(`round record not written (${e.message}); the draw stands, but its risk books are not claimed`); }
}

/**
 * Calls already made under a round's run ids, failed ones included: paired-fifths-check counts them in its evidence
 * file (`attempts`). An evidence file from before that counter counts its stored calls, the floor of what was made.
 */
export function callsMade(evidence) {
  return evidence.reduce((a, ev) => a + (ev.attempts ?? Object.values(ev.books ?? {}).reduce((k, b) => k + Object.keys(b.calls ?? {}).length, 0)), 0);
}

function runRound(run) {
  const d = readJson(path.join(run, 'draw.json'));
  let failed = 0;
  // --max-calls caps the whole round, across both strata and every resume (the daily lane's 200, v3#381).
  const cap = arg('max-calls') === undefined ? Infinity : Number(arg('max-calls'));
  const evidence = () => Object.values(d.run_ids).map((id) => path.join(run, 'evidence', `${id}.json`)).filter((f) => fs.existsSync(f)).map(readJson);
  // Uniform first: it is the measurement; its repeat second (a few calls); risk last.
  for (const s of STRATA) {
    if (!d[s]?.length || !d.run_ids[s]) continue;
    const left = cap - callsMade(evidence());
    if (left <= 0) { console.log(`== ${s}: not started, the round's cap of ${cap} calls is spent`); continue; }
    const args = ['scripts/eval/paired-fifths-check.mjs', `--books-file=${path.join(run, `${fileOf(s)}.jsonl`)}`, `--run-id=${d.run_ids[s]}`,
      `--evidence-dir=${path.join(run, 'evidence')}`, `--concurrency=${arg('concurrency', 5)}`, ...(Number.isFinite(left) ? [`--max-calls=${left}`] : []), ...(flag('dry') ? [] : ['--apply'])];
    console.log(`== ${new Date().toISOString()} ${s}: ${d[s].length} books, run ${d.run_ids[s]}`);
    // The drain runs to 99% of the week: the lane, not the check, decides when to stop (spare-lane.py decide()).
    const r = spawnSync('node', args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ROUTE_JUDGE_WEEKLY_MAX: process.env.ROUTE_JUDGE_WEEKLY_MAX || '99' } });
    if (r.status !== 0) { failed++; console.log(`== ${s} ended with exit ${r.status}: a re-run resumes from the evidence file`); }
  }
  console.log(`== ${new Date().toISOString()} round ${d.name} done${failed ? ` (${failed} stratum run(s) with failures)` : ''}`);
}

async function pool(runs) {
  const { withMongo } = await import('../lib/mongo.mjs');
  const draws = [];
  for (const R of runs) { try { draws.push(readJson(path.join(R, 'draw.json'))); } catch { console.error(`skip ${R}: no draw.json`); } }
  if (!draws.length) { console.error('no round has a draw'); process.exit(3); }
  const runIds = draws.flatMap((d) => Object.values(d.run_ids));
  let rows = [];
  await withMongo(async (db) => {
    rows = await db.collection('book_checks').find({ method_id: METHOD_ID, run_id: { $in: runIds } },
      { projection: { _id: 0, book_id: 1, run_id: 1, method_version: 1, frame: 1, verdict: 1, pages_read: 1, page_findings: 1, exposure: 1, checked_at: 1 } }).sort({ checked_at: 1 }).toArray();
  });
  const population = {};
  for (const d of draws) for (const [c, v] of Object.entries(d.cells ?? {})) population[c] = v.eligible ?? v.served;
  const drawn = draws.reduce((a, d) => a + STRATA.reduce((k, s) => k + (d[s]?.length ?? 0), 0), 0);
  const notes = [];
  if (rows.length < drawn) notes.push(`${drawn - rows.length} of ${drawn} drawn books have no row: a round stopped (quota, the lane's stop) before their five calls, or a call failed.`);
  const dry = [...new Set(draws.flatMap((d) => d.exhausted_cells ?? []))];
  if (dry.length) notes.push(`Cells that ran out of drawable books: ${dry.join(', ')}.`);
  const outOfFrame = [...new Set(draws.flatMap((d) => Object.keys(d.left_frame ?? {})))];
  if (outOfFrame.length) notes.push(`Out of the frame, not covered (no book the check could pair in ${LEAVE_AFTER_ROUNDS} rounds in a row): ${outOfFrame.join(', ')}.`);
  const md = poolMarkdown(rows.map(summariseRow), { label: arg('label', 'spare lane'), ...(arg('title') ? { title: arg('title') } : {}), population, rounds: draws.length, notes });
  console.log(md);
  if (flag('post')) {
    const r = spawnSync('gh', ['issue', 'comment', String(arg('issue', POOL_ISSUE)), '-R', arg('repo', POOL_REPO), '--body-file', '-'], { input: md, encoding: 'utf8' });
    if (r.status !== 0) { console.error(`post failed: ${r.stderr}`); process.exit(1); }
    console.log(r.stdout.trim());
  }
}

async function main() {
  const cmd = process.argv[2];
  const run = arg('run');
  if (cmd === 'draw' && run) return draw(path.resolve(run));
  if (cmd === 'run' && run) return runRound(path.resolve(run));
  if (cmd === 'pool') {
    const runs = process.argv.slice(3).filter((a, i, all) => !a.startsWith('--') && !['--label', '--title', '--issue', '--repo'].includes(all[i - 1]));
    if (runs.length) return pool(runs);
  }
  console.error('usage: spare-paired-fifths.mjs draw --run DIR [--seed N] [--uniform 24] [--risk 16] [--alloc fewest|hybrid] | run --run DIR [--concurrency 5] [--max-calls N] [--dry] | pool [--label L] [--post [--issue N] [--repo OWNER/NAME]] DIR…');
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
