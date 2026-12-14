// PRIOR ART: scripts/eval/estimator/planner/planner_v0.py — ranks cells by expected loss and names a challenger offline;
// it assigns no pages and no lane reads it. scripts/lib/paired-fifths.mjs — the seeded page draw (seedOf, mulberry32
// are imported from it) for judging SERVED text; it never asks for a second read. scripts/lib/candidate-reads.mjs keeps
// every read a reader makes; the challenger's read is kept there, never in a new store.
/**
 * PRODUCTION PAIRS (v3 #1381; the router paper's search step 6, V6). A new book's first read, and its first
 * translation, double as a fair test of two routes: a few seeded pages of the book are read by the live route AND by an
 * admitted challenger. Both reads are kept; the page serves the live read until the judge prefers the other.
 *
 * Config: scripts/lib/production-pairs.json (committed; the lanes read it from their checkout). `enabled: false` turns
 * everything here into a no-op, so a lane with the hooks behaves exactly as before.
 *
 * ASSIGNMENT, once per book and function, stored on the book (`books.production_pairs.<ocr|translation>`):
 *   - the cell and live route the lane is running, and the challenger the config admits for that cell (a challenger
 *     names the screening result that admitted it: `admitted_by`). No admitted challenger: no pairs, nothing stored.
 *   - the seed: seedOf(`<experiment>:<book id>:<function>`), so the draw can be recomputed from the book alone.
 *   - the weight (value of information, #1525): weight.max x q, where q (`open`) is read from the router table named by
 *     `weight.table`: 1 - max(P(d > m), P(d < -m)) for d = acc_challenger - acc_live and m the router's switch margin,
 *     from the table's own posterior draws (build.py open_vs_live). A challenger measured only against another route names
 *     that comparison (`q_from`: {cell, pair}, the table's open_paired). A pair the table has no posterior for is open
 *     (q = 1). `weight.max_by_function` caps a function below weight.max (empty since #1528; OCR goes back to 0 if its pairs stop carrying a live stamp).
 *     `weight.by_cell` (#1784) sets one cell's own max in place of both, so the pages each cell is judged on a week
 *     follow the pages waiting in it: a cell at its decision n drops to a maintenance rate, a small cell rises to
 *     weight.max. A cell's max never passes weight.max.
 *     The seeded coin decides whether this book is paired at all (`drawn`), so a settled pair spends little and still
 *     gets a canary now and then.
 *   - pages: about `share` of the pages the lane will read (its frame, `pagesOf`: the OCR lane's unread pages, the
 *     translation lane's untranslated ones), at least `min_pages` and at most `max_pages`, drawn by the seed from the
 *     frame's pages that lie in the BOOK's interior (`interior`, as fractions of the book's whole page list, `bookPagesOf`).
 *     A page outside the frame is read by neither arm (#1381). A page outside the book's interior is front or back
 *     matter, which the judge's partner rule cannot pair (#1570: 17 of 88 waiting pages on 2026-12-02, when the interior
 *     was the frame's and a translation frame was the book's first OCR'd chunk). A drawn book whose frame holds no
 *     interior page yet stores nothing (`deferred`), so a later chunk, with a later frame, draws; the coin is seeded, so
 *     the later call draws the same coin. A stored assignment is never redrawn.
 *   The write is compare-and-set on the absent sub-field: two lanes racing on one book store one assignment.
 *
 * PROVENANCE. The lane hands each child the pair through the environment (PAIR_ENV): the live arm's apply stamps
 * `engine.run.experiment` on the paired pages it writes (cli-ocr.mjs / cli-translate.mjs apply), and the challenger's
 * reader stamps `experiment` on the read it keeps (candidate-reads.mjs keepRead). The stamp is
 * { id, arm, seed, cell, live, challenger, admitted_by, page_id }. Evidence without it is not counted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedOf, mulberry32 } from './paired-fifths.mjs';
import { VISIBLE_PAGE_MATCH } from './page-counts.mjs';
import { engineSkipLine, enginesOrNull, challengerEngineName } from './engines.mjs';

export const PAIRS_CONFIG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'production-pairs.json');
export const PAIR_FUNCTIONS = Object.freeze(['ocr', 'translation']);
export const PAIR_ARMS = Object.freeze(['live', 'challenger']);
/** The environment variable a lane sets on a reader or applier child: the JSON of pairEnvValue(). */
export const PAIR_ENV = 'PRODUCTION_PAIR';
// cli-ocr (#1792): the agy page reader the first-read lane itself runs (`cli-ocr.mjs read`), for an agy-shaped OCR
// challenger (another pages-per-call on the same model). It keeps every read in candidate-reads, stamped like the others.
export const READERS = Object.freeze({ 'claude-ocr': 'scripts/batch/claude-ocr.mjs', 'claude-translate': 'scripts/batch/claude-translate.mjs', 'cli-ocr': 'scripts/batch/cli-ocr.mjs' });
const READER_FUNCTION = Object.freeze({ 'claude-ocr': 'ocr', 'claude-translate': 'translation', 'cli-ocr': 'ocr' });

/** Throws unless the config is whole. Returns it. */
export function validatePairsConfig(cfg) {
  const bad = (m) => { throw new Error(`production-pairs.json: ${m}`); };
  if (!cfg || typeof cfg !== 'object') bad('not an object');
  if (typeof cfg.enabled !== 'boolean') bad('`enabled` must be true or false');
  if (cfg.enabled && !(typeof cfg.enabled_at === 'string' && Number.isFinite(Date.parse(cfg.enabled_at)))) bad('`enabled_at` (an ISO time) is required while enabled: the weekly audit starts there');
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(String(cfg.experiment || ''))) bad('`experiment` must be a short id');
  if (!(cfg.share > 0 && cfg.share <= 0.2)) bad('`share` must be in (0, 0.2]');
  if (!(Number.isInteger(cfg.min_pages) && Number.isInteger(cfg.max_pages) && cfg.min_pages >= 1 && cfg.max_pages >= cfg.min_pages)) bad('min_pages / max_pages');
  const [lo, hi] = cfg.interior || [];
  if (!(lo >= 0 && hi <= 1 && lo < hi)) bad('`interior` must be [lo, hi] fractions with lo < hi');
  if (!(cfg.weight?.max >= 0 && cfg.weight.max <= 0.05)) bad('weight.max must be in [0, 0.05]');
  for (const [f, w] of Object.entries(cfg.weight?.max_by_function || {})) if (!PAIR_FUNCTIONS.includes(f) || !(w >= 0 && w <= cfg.weight.max)) bad(`weight.max_by_function.${f} must be a function with a weight in [0, weight.max]`);
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(String(cfg.weight?.table || ''))) bad('weight.table must name a router table (scripts/eval/estimator/router-table/<name>.json)');
  if (!(cfg.judge?.weekly_cap >= 0)) bad('judge.weekly_cap');
  if (cfg.judge?.books_per_round != null && !(Number.isInteger(cfg.judge.books_per_round) && cfg.judge.books_per_round >= 0)) bad('judge.books_per_round must be a whole number >= 0');
  const ids = new Set();
  for (const c of cfg.challengers || []) {
    if (!c.id || ids.has(c.id)) bad(`challenger id ${JSON.stringify(c.id)} missing or repeated`);
    ids.add(c.id);
    if (!PAIR_FUNCTIONS.includes(c.function)) bad(`${c.id}: function must be ${PAIR_FUNCTIONS.join(' or ')}`);
    if (!READERS[c.reader] || READER_FUNCTION[c.reader] !== c.function) bad(`${c.id}: reader ${c.reader} does not do ${c.function}`);
    if (!c.model || !c.route) bad(`${c.id}: model and route are required`);
    // A RETIRED challenger (#1792) admits no cell any more: every cell it had is in withdrawn_from. It stays in the file so
    // its stored assignments still resolve (pairWithdrawn keeps their pages from the judge; the export maps its route).
    const retired = Object.keys(c.withdrawn_from || {}).length > 0;
    if (c.function === 'ocr' && !(Array.isArray(c.cells) && (c.cells.length || retired))) bad(`${c.id}: an ocr challenger names its router cells`);
    if (c.function === 'translation' && !(Array.isArray(c.rows) && (c.rows.length || retired))) bad(`${c.id}: a translation challenger names its routing rows`);
    if (c.reader === 'cli-ocr' && c.cli !== 'agy') bad(`${c.id}: the cli-ocr reader is agy: set cli: "agy"`);
    if (c.q_from && !(typeof c.q_from.pair === 'string' && c.q_from.pair.includes('|'))) bad(`${c.id}: q_from.pair must name a table pair "<a>|<b>"`);
    // The slot is open to any engine, but only on a screening result: no admission, no pairs (#1381 scope correction).
    if (!(c.admitted_by?.issue && c.admitted_by?.file && c.admitted_by?.result)) bad(`${c.id}: admitted_by {issue, file, result} is required`);
    // A cell the challenger was withdrawn from on evidence (#1570) cannot be re-admitted by an edit alone: take it out
    // of withdrawn_from, with the new screening result, in the same change.
    for (const [k, w] of Object.entries(c.withdrawn_from || {})) {
      if ((c.function === 'ocr' ? c.cells : c.rows).includes(k)) bad(`${c.id}: ${k} is withdrawn (${w?.on}, #${w?.issue}) and admitted at once`);
      if (!(w?.on && w?.issue && w?.why)) bad(`${c.id}: withdrawn_from.${k} needs {on, issue, why}`);
    }
  }
  // #1784: a per-cell max, never above weight.max, and only for a cell some challenger is admitted to (a typo would
  // otherwise leave the cell at its function's default without a word).
  const admitted = new Set((cfg.challengers || []).flatMap((c) => (c.function === 'ocr' ? c.cells : c.rows) || []));
  for (const [k, w] of Object.entries(cfg.weight?.by_cell || {})) {
    if (k.startsWith('_')) continue;
    if (!admitted.has(k)) bad(`weight.by_cell.${k}: no challenger is admitted to that cell or row`);
    if (!(typeof w === 'number' && w >= 0 && w <= cfg.weight.max)) bad(`weight.by_cell.${k} must be a weight in [0, weight.max]`);
  }
  return cfg;
}

let cached = null;
/** The committed config, validated (cached per process). `file` for tests. */
export function loadPairsConfig(file = PAIRS_CONFIG_PATH) {
  if (file === PAIRS_CONFIG_PATH && cached) return cached;
  const cfg = validatePairsConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (file === PAIRS_CONFIG_PATH) cached = cfg;
  return cfg;
}

/** The admitted challenger for a lane's cell (ocr: router cell id; translation: routing row id), or null. */
export function challengerFor(cfg, fn, key) {
  if (!key) return null;
  return (cfg.challengers || []).find((c) => c.function === fn && (fn === 'ocr' ? c.cells : c.rows).includes(key)) ?? null;
}

/**
 * Is this stored assignment's challenger withdrawn from its cell (`withdrawn_from`, #1570)? Then its pages are not
 * judged: the judge's calls would go to a challenger already shown worse there. The pages and reads stay as they are.
 */
export function pairWithdrawn(cfg, assignment) {
  const ch = (cfg?.challengers || []).find((c) => c.id === assignment?.challenger?.id);
  return !!(ch && assignment?.cell && ch.withdrawn_from?.[assignment.cell]);
}

/** The seed of one book's draw for one function. */
export const pairSeed = (experiment, bookId, fn) => seedOf(`${experiment}:${bookId}:${fn}`);

/** How many pages of an n-page book are paired: share of n, clamped to [min, max], never more than the interior holds. */
export function pairCount(n, { share, min_pages, max_pages }, interiorSize = n) {
  return Math.max(0, Math.min(interiorSize, max_pages, Math.max(min_pages, Math.round(share * n))));
}

/** The ids of a book's interior pages: `interior` fractions of its whole page list ([{ id, page_number }], any order). */
export function interiorIds(bookPages, cfg) {
  const sorted = [...bookPages].filter((p) => p?.id).sort((a, b) => a.page_number - b.page_number);
  const n = sorted.length;
  const lo = Math.floor(cfg.interior[0] * n), hi = Math.ceil(cfg.interior[1] * n);
  return new Set(sorted.slice(lo, Math.max(lo + 1, hi)).map((p) => p.id));
}

/**
 * The paired pages: `pages` is the frame ([{ id, page_number }], any order). Pure: the same pages and seed give the same
 * ids. Interior only (front and back matter are not where routes differ, and the judge cannot pair them): the BOOK's
 * interior when `bookInterior` (interiorIds of the whole book) is given, else the frame's own. May be empty when the
 * frame holds no page of the book's interior.
 */
export function drawPairPages(pages, seed, cfg, bookInterior = null) {
  const sorted = [...pages].filter((p) => p?.id).sort((a, b) => a.page_number - b.page_number);
  const n = sorted.length;
  const inside = bookInterior ?? interiorIds(sorted, cfg);
  const interior = sorted.filter((p) => inside.has(p.id));
  const k = pairCount(n, cfg, interior.length);
  const rng = mulberry32(seed);
  const pool = [...interior];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, k).sort((a, b) => a.page_number - b.page_number).map((p) => p.id);
}

/** The value-of-information weight of a cell: max x q, q in [0, 1] (1 = the two routes may be level or their order is unknown);
 * max is weight.by_cell[cell] when set (#1784), else weight.max_by_function[fn], else weight.max. */
export const cellMax = (cfg, fn = null, cell = null) => {
  const own = cell != null && !String(cell).startsWith('_') ? cfg.weight.by_cell?.[cell] : undefined;
  return Number.isFinite(own) ? own : (cfg.weight.max_by_function?.[fn] ?? cfg.weight.max);
};
export const cellWeight = (cfg, open, fn = null, cell = null) => cellMax(cfg, fn, cell) * Math.min(1, Math.max(0, Number.isFinite(open) ? open : 1));

export const ROUTER_TABLE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'eval', 'estimator', 'router-table');
const tables = new Map();
/** The router table the weight reads (weight.table), cached per process. */
export function loadPairsTable(cfg, dir = ROUTER_TABLE_DIR) {
  const file = path.join(dir, `${cfg.weight.table}.json`);
  if (!tables.has(file)) tables.set(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  return tables.get(file);
}

/**
 * q for a lane's cell, pure: the table row's open_vs_live for the challenger's table route. OCR keys are table cell ids;
 * a translation routing row names its cell in `table_cells`. No row, or no posterior for the pair: 1 (nothing is known).
 */
export function cellOpen(cfg, fn, key, table) {
  const ch = challengerFor(cfg, fn, key);
  if (!ch) return null;
  const rowOf = (id) => (id ? (table?.rows || []).find((r) => r.id === id) : null);
  // q_from.cell absent (#1792): the lane's own table cell, so one challenger names one pair across all its cells.
  const own = fn === 'ocr' ? key : cfg.table_cells?.[key];
  const q = ch.q_from ? rowOf(ch.q_from.cell ?? own)?.open_paired?.[ch.q_from.pair]
    : rowOf(own)?.open_vs_live?.[ch.table_route ?? ch.route];
  return Number.isFinite(q) ? q : 1;
}

/** The seeded coin: is this book paired at all, at this weight? Independent of the page draw. */
export const bookDrawn = (seed, weight) => mulberry32(seed ^ 0x5bd1e995)() < weight;

/**
 * The assignment for one book and function, or null (off, or no admitted challenger). Pure.
 *   ctx: { cell, live, open }  — the cell key (router cell / routing row), the live route id, q from cellOpen (absent: 1)
 *   pages: the lane's read frame [{ id, page_number }] at the time of the first assignment (pagesOf in pairChunk)
 */
export function planPairs(cfg, fn, book, ctx, pages, now = new Date(), bookInterior = null) {
  if (!cfg?.enabled || !book?.id) return null;
  const ch = challengerFor(cfg, fn, ctx?.cell);
  if (!ch) return null;
  const seed = pairSeed(cfg.experiment, book.id, fn);
  const open = Number.isFinite(ctx.open) ? ctx.open : 1;
  const weight = cellWeight(cfg, open, fn, ctx.cell);
  const drawn = bookDrawn(seed, weight);
  return {
    experiment: cfg.experiment, seed, cell: ctx.cell, live: ctx.live ?? null, open, table: cfg.weight.table, weight, drawn,
    challenger: { id: ch.id, route: ch.route, reader: ch.reader, model: ch.model, ...(ch.cli ? { cli: ch.cli } : {}), per_call: ch.per_call ?? 1, admitted_by: ch.admitted_by },
    pages: drawn ? drawPairPages(pages, seed, cfg, bookInterior) : [],
    of_pages: pages.length, at: now,
  };
}

/**
 * The book's assignment for `fn`: the stored one if any, else planned now and stored (compare-and-set on the absent
 * field, so a racing lane's assignment wins and is returned). `apply: false` plans without writing (a dry run).
 * Returns null when pairing is off or no challenger is admitted for the cell. A book whose stored assignment names
 * another experiment keeps it: an experiment is not re-drawn under a running book.
 * `bookPagesOf()` resolves the book's whole page list; it is asked only for a drawn book with nothing stored. When given,
 * pages are drawn from the book's interior, and a drawn book whose frame holds none of it gets `{ deferred: true }`,
 * stored nowhere, so a later call (a later chunk) draws (#1570).
 */
export async function assignPairs(db, cfg, fn, book, ctx, pages, { apply = true, now = new Date(), bookPagesOf = null } = {}) {
  if (!cfg?.enabled) return null;
  if (!PAIR_FUNCTIONS.includes(fn)) throw new Error(`assignPairs: function ${fn}`);
  const field = `production_pairs.${fn}`;
  const stored = book?.production_pairs?.[fn] ?? (await db.collection('books').findOne({ id: book.id }, { projection: { [field]: 1 } }))?.production_pairs?.[fn];
  if (stored) return stored;
  let plan = planPairs(cfg, fn, book, ctx, pages, now);
  if (plan?.drawn && bookPagesOf) {
    const inside = interiorIds(await bookPagesOf(), cfg);
    plan = planPairs(cfg, fn, book, ctx, pages, now, inside);
    if (!plan.pages.length) return { ...plan, deferred: true, book_pages: inside.size };
  }
  if (!plan || !apply) return plan;
  const r = await db.collection('books').updateOne({ id: book.id, [field]: { $exists: false } }, { $set: { [field]: plan } });
  if (r.modifiedCount === 1) return plan;
  return (await db.collection('books').findOne({ id: book.id }, { projection: { [field]: 1 } }))?.production_pairs?.[fn] ?? null;
}

/** The paired pages of an assignment that are in `ids` (a chunk the lane is about to read). */
export const pairedIn = (assignment, ids) => {
  const want = new Set(assignment?.drawn ? assignment.pages : []);
  return ids.filter((id) => want.has(id));
};

/** The value the lane puts in PAIR_ENV for one arm and the pages it covers. */
export function pairEnvValue(assignment, arm, pageIds) {
  if (!PAIR_ARMS.includes(arm)) throw new Error(`pairEnvValue: arm ${arm}`);
  return JSON.stringify({
    id: assignment.experiment, arm, seed: assignment.seed, cell: assignment.cell, live: assignment.live,
    challenger: assignment.challenger.route, admitted_by: assignment.challenger.admitted_by, pages: pageIds,
  });
}

/** The child environment for one arm, or `env` unchanged when there is nothing to stamp. */
export function pairChildEnv(env, assignment, arm, pageIds) {
  if (!assignment?.drawn || !pageIds?.length) return env;
  return { ...env, [PAIR_ENV]: pairEnvValue(assignment, arm, pageIds) };
}

/**
 * The provenance stamp for one page from the environment a lane set, or null. Never throws: a malformed value
 * stamps nothing (and the evidence is then not counted, which is the safe side).
 */
export function pairStampFor(pageId, env = process.env) {
  const raw = env?.[PAIR_ENV];
  if (!raw || !pageId) return null;
  try {
    const v = JSON.parse(raw);
    if (!v?.id || !PAIR_ARMS.includes(v.arm) || !Array.isArray(v.pages) || !v.pages.includes(pageId)) return null;
    return { id: v.id, arm: v.arm, seed: v.seed, cell: v.cell, live: v.live, challenger: v.challenger, admitted_by: v.admitted_by ?? null, page_id: pageId };
  } catch { return null; }
}

/** The reader argv (after node) for the challenger's read of `idsFile` into `dir`. `root` is the repo root. */
export function challengerReaderArgs(assignment, { root, idsFile, dir, job, ocrChecked = null }) {
  const ch = assignment?.challenger;
  const script = READERS[ch?.reader];
  if (!script) throw new Error(`challengerReaderArgs: no reader for challenger ${JSON.stringify(ch?.id)}`);
  // claude-ocr.mjs reads pages with no OCR only (the lane calls it before the live arm is applied); claude-translate.mjs
  // takes a `read` stage. Both keep every read in candidate-reads and refuse a spent login (model-limits.mjs).
  // cli-ocr.mjs read (#1792): reads only the named pages, keeps each read, and with --stop-on-quota exits 3 on a spent
  // agy pool instead of sleeping inside the lane's chunk; the live arm is applied either way.
  // --fresh as below: never the live arm's kept read.
  if (ch.reader === 'cli-ocr') {
    return [path.join(root, script), 'read', `--page-ids-file=${idsFile}`, `--out=${dir}`, `--model=${ch.model}`, `--per-call=${ch.per_call ?? 1}`, `--job=${job}`, '--stop-on-quota', '--fresh'];
  }
  return [
    path.join(root, script), ...(ch.reader === 'claude-translate' ? ['read'] : []), `--page-ids-file=${idsFile}`, `--out=${dir}`,
    `--model=${ch.model}`, `--per-call=${ch.per_call ?? 1}`, `--job=${job}`, ...(ch.cli ? [`--cli=${ch.cli}`] : []),
    // The live read's OCR-first gate note, so the challenger translates exactly the pages the live arm may (#6865).
    ...(ch.reader === 'claude-translate' && ocrChecked ? [`--ocr-checked=${ocrChecked}`] : []),
    // --fresh (#1792): the challenger always calls. Its reuse key need not name pages per call (claude-translate's does
    // not), so a same-model challenger would otherwise be handed the live arm's kept read and the pair would tie itself.
    '--fresh',
  ];
}

/** Is the Claude login this box's children use open for a challenger read, by the config's headroom? */
export async function claudeOpen(cfg) {
  const { claudeBlocked } = await import('./model-limits.mjs');
  const b = claudeBlocked({ weeklyMax: cfg.claude_weekly_max ?? 85, sessionMax: cfg.claude_session_max ?? 90 });
  return b ? { ok: false, why: b.reason || `blocked until ${b.until}` } : { ok: true };
}


/**
 * THE LANE HOOK, one call per chunk, after the live read and before its apply:
 *   1. the book's assignment (stored once; planned only on a dry run),
 *   2. the challenger's read of the chunk's paired pages into DIR/pair-<fn> (kept in candidate-reads with the stamp),
 *      only when the Claude login has headroom (claudeOpen) — a closed login skips the challenger, never the chunk,
 *   3. the environment for the live arm's apply, which stamps the same pages.
 * `pagesOf()` resolves the pages the lane will read in this book (the frame the pairs are drawn from); without it
 * nothing is paired. `bookPagesOf()` resolves the book's whole page list, whose interior the pages are drawn from
 * (default: the book's numbered pages, VISIBLE_PAGE_MATCH, from `db`). `spawn(argv, env)` is the lane's child runner and resolves the exit code. Never throws: pairing is measurement, so any
 * failure here is logged and the chunk goes on exactly as without pairs. Resolves { env, paired, note }.
 */
export async function pairChunk({ db, cfg = null, fn, book, ctx, chunkIds, root, dir, job, apply, env, spawn, log = console.log, ocrChecked = null, pagesOf = null, bookPagesOf = null, engines = undefined }) {
  try {
    cfg ??= loadPairsConfig();
    if (!cfg.enabled) return { env, paired: [], note: null };
    if (!challengerFor(cfg, fn, ctx?.cell)) return { env, paired: [], note: null };
    const q = ctx.open ?? cellOpen(cfg, fn, ctx.cell, loadPairsTable(cfg));
    // The frame is the pages this lane will read (pagesOf), never the whole book: a page drawn from outside it is read
    // by neither arm, so the pair never gets its live stamp (#1381: 74 of 76 paired OCR pages already had text).
    if (!pagesOf) { log(`  pairs: skipped for ${book?.id}: the lane named no read frame (pagesOf)`); return { env, paired: [], note: 'no frame' }; }
    const pages = await pagesOf();
    bookPagesOf ??= async () => db.collection('pages').find({ book_id: book.id, ...VISIBLE_PAGE_MATCH }, { projection: { _id: 0, id: 1, page_number: 1 } }).toArray();
    const a = await assignPairs(db, cfg, fn, book, { ...ctx, open: q }, pages, { apply, bookPagesOf });
    if (!a) return { env, paired: [], note: null };
    // A book assigned before its challenger was withdrawn from the cell keeps that assignment (never redrawn), so a later
    // chunk would read the withdrawn challenger again for pages the judge skips (#1792): no challenger read, no stamp.
    if (pairWithdrawn(cfg, a)) return { env, paired: [], note: `pairs: ${a.cell} challenger ${a.challenger?.route} withdrawn from the cell; this book stays unpaired` };
    if (a.deferred) return { env, paired: [], note: `pairs: ${a.cell} book drawn, but none of the ${pages.length} page(s) in its frame is in the book's interior yet: a later chunk draws` };
    const paired = pairedIn(a, chunkIds);
    if (!paired.length) return { env, paired, note: a.drawn ? null : `pairs: ${a.cell} weight ${a.weight}, this book not drawn` };
    // #2182: a challenger whose engine infrastructure/engines.json marks unavailable is not read, probed or metered; the
    // lane reads these pages on its live route as when the challenger's CLI is closed
    const off = engineSkipLine(engines === undefined ? enginesOrNull().table : engines, challengerEngineName(a.challenger), `pairs ${a.cell} challenger ${a.challenger.route}`);
    if (off) { log(`  ${off.replace(/ Exit 0\.$/, ` ${paired.length} paired page(s) read on the live route only.`)}`); return { env, paired: [], note: 'engine unavailable' }; }
    const open = await claudeOpen(cfg);
    if (a.challenger.cli !== 'agy' && !open.ok) {
      log(`  pairs: ${paired.length} paired page(s); challenger ${a.challenger.route} skipped: ${open.why}`);
      return { env, paired: [], note: 'claude closed' };
    }
    const pdir = path.join(dir, `pair-${fn}`);
    fs.mkdirSync(pdir, { recursive: true });
    const idsFile = path.join(pdir, `page-ids-${Date.now()}.json`);
    fs.writeFileSync(idsFile, JSON.stringify(paired));
    const argv = challengerReaderArgs(a, { root, idsFile, dir: pdir, job: `${a.experiment}-${job}`, ocrChecked });
    log(`  pairs: ${paired.length} of ${a.pages.length} paired page(s) in this chunk; challenger ${a.challenger.route} (admitted by #${a.challenger.admitted_by.issue}) against ${a.live}`);
    const code = await spawn(argv, pairChildEnv(env, a, 'challenger', paired));
    if (code !== 0) log(`  pairs: challenger reader exited ${code}; the live arm is applied as usual`);
    // The live arm is stamped whether or not the challenger read landed: a page with only a live stamp is a pair the
    // judge step will find one-armed and skip, and the weekly audit counts it.
    return { env: pairChildEnv(env, a, 'live', paired), paired, note: `challenger exit ${code}` };
  } catch (e) {
    log(`  pairs: skipped for ${book?.id}: ${e?.message || e}`);
    return { env, paired: [], note: 'error' };
  }
}

// ── JUDGING (the paired-fifths book check judges both arms; scripts/eval/paired-fifths-check.mjs) ─────────────────

/** test.evidence on every judged pair row: route-evidence.mjs keeps these rows out of the deciding rows (its own file). */
export const PAIRS_EVIDENCE = 'production-pairs';
/** The test id of an experiment's judged pairs for one function, in lane_judge_verdicts. */
export const pairTestId = (experiment, fn) => `pp:${experiment}:${fn}`;
/** The judge layer each function's arm is scored on: a transcription pair by its transcription, a translation pair by its English. */
export const ARM_LAYER = Object.freeze({ ocr: 'transcription', translation: 'english' });

/**
 * The book's paired pages with a drawn assignment, [{ fn, page_id, page_number, assignment }], page order. `pages` is
 * any list of the book's pages with id and page_number. A page paired for both functions is listed once a function.
 */
export function pairedPagesOf(book, pages) {
  const num = new Map(pages.map((p) => [p.id, p.page_number]));
  const out = [];
  for (const fn of PAIR_FUNCTIONS) {
    const a = book?.production_pairs?.[fn];
    if (!a?.drawn) continue;
    for (const id of a.pages || []) if (num.has(id)) out.push({ fn, page_id: id, page_number: num.get(id), assignment: a });
  }
  return out.sort((x, y) => x.page_number - y.page_number);
}

/**
 * The paired-fifths draw with each paired page moved into it (judge.prefer_in_draw): a paired page that the check can
 * read replaces the pair of its own fifth, with the same partner rule (the next page, else the previous). Pure.
 *   pairs: pairedFifths() output; pages: the book's pages sorted, each { page_number, eligible }; nums: paired page numbers.
 * A fifth takes one paired page at most (the first in page order); the others stay where the draw put them. Each pair
 * moved in carries `prefer: 'production-pair'`, so the evidence file shows which pairs the preference chose.
 */
export function preferPairedDraw(pairs, pages, nums, partner) {
  const idx = new Map(pages.map((p, i) => [p.page_number, i]));
  const out = pairs.map((p) => ({ ...p }));
  const taken = new Set();
  for (const n of [...new Set(nums)].sort((a, b) => a - b)) {
    const i = idx.get(n);
    if (i == null || !pages[i].eligible) continue;
    if (out.some((p) => p.first === n || p.second === n)) continue;   // already drawn
    const fifth = Math.min(5, Math.floor((i * 5) / pages.length) + 1);
    if (taken.has(fifth)) continue;
    const k = out.findIndex((p) => p.fifth === fifth);
    const used = new Set(out.filter((_, j) => j !== k).flatMap((p) => [idx.get(p.first), idx.get(p.second)]));
    used.add(i);
    const j = partner(pages, i, used);
    if (j < 0) continue;
    const lo = Math.min(i, j), hi = Math.max(i, j);
    const moved = { fifth, anchor: n, partner: pages[j].page_number, first: pages[lo].page_number, second: pages[hi].page_number, prefer: 'production-pair' };
    if (k >= 0) out[k] = moved; else out.push(moved);
    taken.add(fifth);
  }
  return out.sort((a, b) => a.fifth - b.fifth);
}

const SEV_OLD = ['cosmetic', 'misleads', 'wrong_text'];
/**
 * One arm's verdict on the route judge's scale, from a paired-fifths page entry (p5-656): the defects of the arm's own
 * layer only (transcription for ocr, english for translation), each rubric grade mapped as route-evidence qaVerdicts
 * maps it (a sure critical is wrong_text, a minor cosmetic, the rest misleads). accept is the layer's own accept.
 * Null when the entry has no accept for that layer.
 */
export function armVerdict(entry, fn) {
  const layer = ARM_LAYER[fn];
  const accept = fn === 'translation' ? entry?.en_accept : entry?.accept;
  if (typeof accept !== 'boolean') return null;
  const defects = (entry.defects || []).filter((d) => (d.layer ?? 'transcription') === layer).map((d) => {
    if (SEV_OLD.includes(d.severity)) return d;
    const sev = d.severity === 'critical' && d.sure === true ? 'wrong_text' : d.severity === 'minor' ? 'cosmetic' : 'misleads';
    return { ...d, severity: sev, severity_v2: d.severity, severity_v2_sure: d.sure === true, severity_from: 'severity_v2' };
  });
  return { accept, fidelity: fn === 'ocr' ? Number(entry.fidelity) || null : null, defects, reader_note: entry.reader_note ?? null };
}

/**
 * The testRow inputs (scripts/eval/lib/judge-rows.mjs) for one judged arm of one paired page. `stamp` is the page's
 * pair stamp (pairStampFor shape); the row's route is the arm's route, its cell the assignment's cell.
 */
export function pairRowInput({ book, page, fn, arm, stamp, verdict, textHash, judge, runId, record, judgedAt, model = null }) {
  return {
    kind: 'item', book_id: book.id, page_id: page.id, page_number: page.page_number, selection: 'random',
    cell: stamp.cell, route: arm === 'live' ? stamp.live : stamp.challenger, lang: book.language ?? null, task: fn,
    // the function is in the test id: a page paired for both functions gives four rows, and judge-rows' _id keys on it
    test: { id: pairTestId(stamp.id, fn), issue: 1381, record, arm, evidence: PAIRS_EVIDENCE, stratum: stamp.cell, verdict_id: `${runId}:${page.id}:${fn}:${arm}` },
    settings: { model },
    judge, verdict, text_hash: textHash, judged_at: judgedAt,
    outcome: verdict ? { accept: verdict.accept, wrong_text: verdict.defects.some((d) => d.severity === 'wrong_text'), mapped_by: `paired-fifths page entry, ${ARM_LAYER[fn]} layer (a sure critical is wrong_text, #656)` } : null,
    router: { cell: stamp.cell, route: arm === 'live' ? stamp.live : stamp.challenger, basis: PAIRS_EVIDENCE },
  };
}

// ── EVIDENCE (scripts/eval/route-evidence.mjs export) ──────────────────────────────────────────────────────────────

/**
 * The router table's names for one judged pair (#1792; #1784 step 5 item 2): the table cell (a translation routing row
 * through `table_cells`), the live arm's table route (`table_live`, keyed by the lane's live id without its `<row>:`
 * prefix) and the challenger's (`table_route`, else its route). A name the config does not give is null: the pair then
 * stays in the lane's terms and is listed under `unmapped`, so a missing mapping shows instead of passing as evidence.
 */
export function tableTerms(cfg, fn, cell, liveRoute, challengerRoute) {
  const ch = (cfg?.challengers || []).find((c) => c.route === challengerRoute);
  const live = String(liveRoute ?? '').replace(/^[^:]*:/, '');
  return {
    cell: fn === 'translation' ? cfg?.table_cells?.[cell] ?? null : cell ?? null,
    live: cfg?.table_live?.[live] ?? null,
    challenger: ch ? ch.table_route ?? ch.route : null,
  };
}

const per1k = (k, w) => (w > 0 ? Math.round((k / w) * 1e6) / 1e3 : null);
/**
 * The judged pairs as paired evidence: the score-file shape build.py reads for a cell's `paired` entry (#7701),
 * cells[<cell>].paired['<live>|<challenger>'] = { routes, fn, n, books, both, a_only, b_only, neither, a, b }, where a is
 * the live arm and b the challenger, both/a_only/b_only/neither count the pages by which arm the judge accepted, and a / b
 * carry each arm's defects per 1,000 judged words (cosmetic, misleads, wrong_text) and words. A page counts only when
 * both arms were judged; the newest row of an arm wins. `rows` are lane_judge_verdicts test rows of test.evidence
 * PAIRS_EVIDENCE. Pure.
 */
export function pairedEvidence(rows, { decide = false, now = new Date(), cfg = null } = {}) {
  const pages = new Map();
  for (const r of rows) {
    if (r?.test?.evidence !== PAIRS_EVIDENCE || !PAIR_ARMS.includes(r.test.arm) || typeof r.verdict?.accept !== 'boolean') continue;
    const k = `${r.test.id}|${r.page_id}`;
    const p = pages.get(k) ?? { cell: r.cell, fn: r.task, book_id: r.book_id, arms: {} };
    const prev = p.arms[r.test.arm];
    if (!prev || String(r.test.judged_at ?? '') > String(prev.test.judged_at ?? '')) p.arms[r.test.arm] = r;
    pages.set(k, p);
  }
  const cells = {}, one = { pages: 0 }, unmapped = {};
  const arm = () => ({ route: null, pages: 0, words: 0, cosmetic: 0, misleads: 0, wrong_text: 0 });
  for (const p of pages.values()) {
    const { live, challenger } = p.arms;
    if (!live || !challenger) { one.pages++; continue; }
    // In the table's terms when the config names all three (cfg given, #1792), else the lane's, listed under `unmapped`.
    const t = cfg ? tableTerms(cfg, p.fn, p.cell, live.route, challenger.route) : null;
    const mapped = !!(t?.cell && t.live && t.challenger);
    if (cfg && !mapped) { const u = `${p.cell} ${live.route}|${challenger.route}`; unmapped[u] = (unmapped[u] ?? 0) + 1; }
    const [cellKey, aRoute, bRoute] = mapped ? [t.cell, t.live, t.challenger] : [p.cell, live.route, challenger.route];
    const key = `${aRoute}|${bRoute}`;
    const cc = (cells[cellKey] ??= { fn: p.fn, ...(mapped ? { lane_cells: [] } : {}), paired: {} });
    if (mapped && !cc.lane_cells.includes(p.cell)) cc.lane_cells.push(p.cell);
    const c = (cc.paired[key] ??= { routes: [aRoute, bRoute], ...(mapped ? { lane_routes: [] } : {}), fn: p.fn, n: 0, books: new Set(), both: 0, a_only: 0, b_only: 0, neither: 0, a: arm(), b: arm() });
    if (mapped && !c.lane_routes.some(([x, y]) => x === live.route && y === challenger.route)) c.lane_routes.push([live.route, challenger.route]);
    c.n++; c.books.add(p.book_id);
    const [A, B] = [live.verdict.accept, challenger.verdict.accept];
    c[A && B ? 'both' : A ? 'a_only' : B ? 'b_only' : 'neither']++;
    for (const [x, r] of [[c.a, live], [c.b, challenger]]) {
      x.route = x === c.a ? aRoute : bRoute; x.pages++; x.words += Number(r.words) || 0;
      for (const d of r.verdict.defects || []) if (['cosmetic', 'misleads', 'wrong_text'].includes(d.severity)) x[d.severity]++;
    }
  }
  for (const c of Object.values(cells)) for (const v of Object.values(c.paired)) {
    v.books = v.books.size;
    for (const x of [v.a, v.b]) x.per_1k = { cosmetic: per1k(x.cosmetic, x.words), misleads: per1k(x.misleads, x.words), wrong_text: per1k(x.wrong_text, x.words) };
  }
  return {
    _about: 'Production pairs (v3 #1381): pages of new books read by the live route AND an admitted challenger, each arm judged by the paired-fifths book check (Opus, image open, no arm named). PAIRED evidence in the score-file shape build.py reads for a cell `paired` entry (a = live, b = challenger). decide: false for the first month: no route changes from it until it reproduces a decided cell\'s known answer.',
    generated_at: now.toISOString(), decide, pages_one_armed: one.pages, ...(cfg ? { terms: 'table', unmapped } : {}), cells,
  };
}
