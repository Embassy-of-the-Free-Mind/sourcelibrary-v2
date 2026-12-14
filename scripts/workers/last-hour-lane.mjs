#!/usr/bin/env node
// PRIOR ART: scripts/batch/wrong-leaf-repair.mjs (drives correct.mjs + `cli-ocr.mjs apply` under one CLI_RUN_ID; but
// every wave needs an agy second read and agy re-translation, so with agy down (#182) it writes nothing);
// scripts/workers/spare-lane.py (starts job SESSIONS, which it refuses in the final hour); scripts/batch/cli-ocr-lane.mjs
// (the agy lanes and their Latin claude fallback, not the Opus correction cells); scripts/batch/cli-translate-lane.mjs
// (`--engine=claude-opus-5-5`, the Pali row: already on main's cron every 2 h, so not repeated here). None feeds the
// router's Opus cells, and none runs on a named login without a job session.
/**
 * Last-hour lane (v3 #1950, child of #1409): page work that can start in the final hour before a Claude login's week
 * resets, with no agent session, so allowance that would expire becomes pages.
 *
 * WHAT IT READS. Only pages whose router cell binds an Opus CORRECTION route in the live table (router-binding.mjs
 * loadCurrentTable, the cell as error-zoo/repair-queue.mjs cellFor assigns it): `lite>opus` and `3flash>opus` (on
 * 2026-12-08: german-flash3/print, zh-lite/print, greek-lite/manuscript, sanskrit-lite/print, arabic-lite/print and
 * /manuscript). Opus corrects the stored draft against the image (ocr-convergence/correct.mjs, --per-call as the cell
 * row measured it), and `cli-ocr.mjs apply` writes a `corrected` answer only, with its guards (human edits, the 40%
 * shared-words floor, compare-and-set on the stored text, fitted editions). A cell that binds no Opus route is never
 * read. No agy, no paid API, no Fable.
 *
 * THE ENGLISH. A corrected page that has English gets `translation_stale` (--mark-stale=LANE): readers keep the English
 * they had, and the stale lane re-translates it when a translation route runs (every non-Pali route is agy, #182).
 *
 *   node --env-file=.env.production.local scripts/workers/last-hour-lane.mjs build [--books=2000]
 *       The worklist, Mongo only, no model (daily cron on main): books ranked by the priority queue
 *       (ops_reports priority-queue:ranks), then most read; a book is left out when another edition of its work_id is
 *       already readable in English (#1843 rule: one scan per work), when it is held, or hidden. Written to ops_reports
 *       `last-hour-worklist:latest`, which every box reads.
 *   node ... last-hour-lane.mjs plan [--login=DIR ...]
 *       Per login: hours to reset, allowance left, the gate's answer, and what a run would read.
 *   node ... last-hour-lane.mjs run --login=DIR (--minutes=N | --until=ISO) [--dry-run] [--max-pages=N] [--concurrency=4]
 *       The runner: chunks of pages (books claimed in book_claims, so two boxes or logins never share one), each read
 *       with CLAUDE_CONFIG_DIR=DIR and applied as soon as it is read, under ONE run id.
 *       Undo: scripts/maintenance/revert-run.mjs --run-id <run id>-ocr --apply, then
 *       scripts/maintenance/mark-stale-translations.mjs --book=<id> --apply per book (or wait for its daily run): the
 *       revert restores the OCR text only, and the sweep clears the run's translation_stale mark from the restored pages.
 *       Tested 2026-12-08 on 3 pages of the live test (text and hash equal the revision's prior; marks cleared).
 *       Not undone: picture boxes / lifted tags cli-ocr apply wrote beside the text.
 *
 *   node ... last-hour-lane.mjs translate --login=DIR [--until=ISO] [--max-pages=N, else paced] [--book=ID] [--dry-run]
 *       v3 #633/#1950: books held for the suspended agy translation lane, and unheld books on a row with a tested
 *       Opus `leftover` reader, by Opus, in the login's last 48 hours while its week is under 88%. Its own gate, stops and undo: leftover-translate.mjs. `build` writes its list too.
 *
 * STOPS of `run` (any one ends the run; nothing is called after it): the first usage-limit exit of correct.mjs (exit 3); the
 * login's week >= 99% or 5-hour window >= 70% (read before every chunk), or >= 88% while login-watch.mjs does not see
 * the login free of a person (Derek's reserve, #1952; spent in the last hours only when nobody is on it, #1950); the deadline (--minutes, --until, and never
 * past the login's reset); the STOP file (STOP_FILE). It does not START when the 5-hour window is above 70% (a person
 * or a reader request is using the login) or the week is at 99%. THE 5-HOUR BARS ARE INERT TODAY: the usage API has
 * sent no five-hour figure for these logins since 2026-11-01 (`five_hour: null`; the poll has no `session:all` row), so
 * a missing reading counts as 0% and what actually stops a run is the 99% week bar and exit 3. If the reading comes
 * back, both bars apply again with no change here. At the end it writes one outcome line ("left at reset
 * N%, pages written by kind") to stdout and to ops_reports `last-hour-lane:<email>`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundRoute } from '../lib/router-binding.mjs';
import { RESERVE_FROM_PCT, readPersonCheck, noteLaneUse } from '../lib/login-watch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const LANE = 'last-hour-opus-correct-1950';
export const WORKLIST_ID = 'last-hour-worklist:latest';
export const OUTCOME_PREFIX = 'last-hour-lane:';
export const STOP_FILE = '/root/claude-jobs/last-hour-lane.STOP';
export const WEEK_STOP_PCT = 99;
export const SESSION_START_MAX = 70;
export const READS = 'last_hour_reads';  // page ids read and not written: {_id: page_id, book_id, cell, run_id, at}
export const SESSION_STOP_PCT = 70;  // the start bar: a login a person uses is not drained past it (#1955 review)
export const CHUNK_PAGES = 24;
const LIMITS_FILE = '/root/.claude-limits/latest.json';
const POLL_LOCAL_MAX_S = 15 * 60;
const POLL_SHARED_MAX_S = 45 * 60;

const argv = process.argv.slice(2);
const arg = (n, d) => { const a = argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const args = (n) => argv.filter((x) => x.startsWith(`--${n}=`)).map((x) => x.slice(n.length + 3));
const flag = (n) => argv.includes(`--${n}`);

// ── pure parts (tests/unit/last-hour-lane.test.ts) ──

/** The draft engine a correction route corrects ('lite>opus' → 'lite', '3flash>opus' → 'flash3'), or null for any
 * route this lane does not run (an agy route, an Opus FIRST read, a held cell). */
export function correctionDraft(route) {
  const m = /^(lite|3flash)>opus$/.exec(String(route || ''));
  return m ? (m[1] === '3flash' ? 'flash3' : 'lite') : null;
}

/**
 * Is this stored model the draft the cell's route was measured on? 'lite': a Flash-Lite read. 'flash3': a Gemini 3
 * Flash read, NOT an agy bulk read (repair-queue files those under flash3 too, but 3flash>opus was measured on 3 Flash
 * drafts; an agy draft is another cell's question). `bulk`: AGY_BULK_HISTORY.
 */
export function draftMatches(draft, model, bulk = []) {
  const m = String(model || '').toLowerCase();
  if (!m) return false;
  if (draft === 'lite') return m.includes('flash-lite');
  if (draft === 'flash3') return /gemini-3(\.\d+)?-flash/.test(m) && !m.includes('lite') && !bulk.includes(m);
  return false;
}

/** The Opus correction cells of a table: Map(cell id → { route, draft, per_call }). */
export function opusCells(table) {
  const out = new Map();
  for (const [id, row] of table.rows) {
    const route = boundRoute(row);
    const draft = correctionDraft(route);
    if (!draft) continue;
    const perCall = (row.routes || []).find((r) => r.id === route)?.per_call ?? 1;
    out.set(id, { route, draft, per_call: Math.max(1, Math.min(10, Number(perCall) || 1)) });
  }
  return out;
}

/**
 * May a run start (or go on) on this login now? limits: { week, session, resets_at } (percentages; session null when
 * the 5-hour window is not running); check: login-watch.mjs personCheck. From RESERVE_FROM_PCT (88%) up, the week is
 * Derek's reserve: spent only while the check sees nobody on the login (Derek, 2026-12-12, #1950). → { ok, why }.
 */
export function gate(limits, { now = Date.now(), starting = true, check = null } = {}) {
  if (!limits) return { ok: false, why: 'no fresh usage reading for this login' };
  const reset = Date.parse(limits.resets_at || '');
  if (!Number.isFinite(reset)) return { ok: false, why: 'weekly reset time unknown' };
  if (reset <= now) return { ok: false, why: 'the week has reset (the reading is from before it)' };
  const w = limits.week ?? 0, s = limits.session ?? 0;
  if (w >= WEEK_STOP_PCT) return { ok: false, why: `week ${w}% >= ${WEEK_STOP_PCT}%` };
  if (w >= RESERVE_FROM_PCT && check?.state !== 'away') return { ok: false, why: `week ${w}% >= ${RESERVE_FROM_PCT}%, the reserve, and ${check ? check.why : 'no person check'}` };
  if (starting && s > SESSION_START_MAX) return { ok: false, why: `5-hour window ${s}% > ${SESSION_START_MAX}%: someone is using this login` };
  if (s >= SESSION_STOP_PCT) return { ok: false, why: `5-hour window ${s}% >= ${SESSION_STOP_PCT}%` };
  return { ok: true, why: `week ${w}%, 5-hour ${limits.session == null ? 'idle' : `${s}%`}, ${((reset - now) / 3600e3).toFixed(2)} h to reset` };
}

/** One login's limits out of a climits poll ({accounts:[{email, ok, limits:[{key, percent, resets_at}]}]}). */
export function limitsOf(poll, email) {
  const a = (poll?.accounts || []).find((x) => x.ok && String(x.email).toLowerCase() === String(email).toLowerCase());
  if (!a) return null;
  const get = (k) => (a.limits || []).find((l) => l.key === k);
  const w = get('weekly_all:all');
  if (!w) return null;
  return { email: a.email, week: w.percent ?? 0, resets_at: w.resets_at, session: get('session:all')?.percent ?? null,
    fable: get('weekly_scoped:Fable')?.percent ?? null, checked_at: a.checked_at || poll.checked_at };
}

/** Page ids in a correct.mjs out dir whose reader gave an answer (any outcome but `no-answer`, the failed call). */
export function answeredIds(reads) {
  const ids = new Set();
  for (const f of fs.readdirSync(reads).filter((x) => x.endsWith('.meta.json'))) {
    try { if (JSON.parse(fs.readFileSync(path.join(reads, f), 'utf8')).outcome !== 'no-answer') ids.add(f.replace(/\.meta\.json$/, '')); } catch { /* unreadable: not an answer */ }
  }
  return ids;
}

/** Page ids to shelve after a chunk: every page with a meta when at least one was answered, else none. */
export function shelveIds(reads) {
  if (!answeredIds(reads).size) return new Set();
  return new Set(fs.readdirSync(reads).filter((x) => x.endsWith('.meta.json')).map((f) => f.replace(/\.meta\.json$/, '')));
}

/** The deadline: the earliest of --until, now + --minutes, and the login's reset. */
export function deadline({ now = Date.now(), minutes = null, until = null, resetsAt = null }) {
  const c = [minutes != null ? now + Number(minutes) * 60e3 : null, until ? Date.parse(until) : null, resetsAt ? Date.parse(resetsAt) : null]
    .filter((x) => Number.isFinite(x));
  return c.length ? Math.min(...c) : null;
}

/** Book order: priority-queue rank first (index in ranks), unranked after by most read. */
/** Fragments and periodicals wait until the fuller books are done (#1950 worklist read): ten pages or fewer, a
 * periodical issue by its title, or a book that prints its own English beside the original. */
export const PERIODICAL_RE = /zeitung|blatt|bl[aä]tter|anzeiger|zeitschrift|journal|magazin|almanach/i;
export const PRINTED_ENGLISH_RE = /english translation|translated into english|with (an )?english/i;
export const deferred = (e) => (e.pages || 0) <= 10 || PERIODICAL_RE.test(e.title || '') || PRINTED_ENGLISH_RE.test(e.title || '');

/**
 * The worklist's order (#1950 worklist read, 2026-12-08). TWO PASSES: first every book's pages WITHOUT English
 * (correcting them costs nothing later and makes the first translation better), then the pages that have English
 * (correcting those marks their English stale, and while agy is out nothing re-translates it). Within a pass: the
 * fuller books before fragments and periodicals (`deferred`), then the most read, then the priority queue's rank
 * as the tie-break. Entries carry `only`: 'untranslated' | 'translated', which bookPages honours.
 */
export function rankBooks(books, rankIds = []) {
  const rank = new Map(rankIds.map((id, i) => [id, i]));
  const order = (a, b) => (deferred(a) - deferred(b)) || (b.read_count || 0) - (a.read_count || 0)
    || (rank.get(a.book_id) ?? Infinity) - (rank.get(b.book_id) ?? Infinity);
  const first = books.filter((e) => (e.pages || 0) > (e.en_pages || 0)).sort(order).map((e) => ({ ...e, only: 'untranslated' }));
  const then = books.filter((e) => (e.en_pages || 0) > 0).sort(order).map((e) => ({ ...e, only: 'translated' }));
  return [...first, ...then];
}

/** The outcome line the lane's log and the ops board carry after a reset. */
export function outcomeLine({ email, week, written, runId, why }) {
  const left = week == null ? '?' : Math.max(0, 100 - week);
  const by = Object.entries(written || {}).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  return `last-hour ${email}: left at reset ${left}%, pages written by kind: ${by}${runId ? ` (run ${runId})` : ''}${why ? `; ended: ${why}` : ''}`;
}

// ── logins and limits ──

/** Every Claude login on this box: [{ dir, email }]. The default (/root/.claude with /root/.claude.json) and each
 * /root/.claude-* holding .claude.json and .credentials.json; one dir per email (the first, sorted, whose sign-in can
 * still be renewed, as spare-lane.py box_logins). */
export function boxLogins(home = os.homedir()) {
  const live = (d) => { try { const e = JSON.parse(fs.readFileSync(path.join(d, '.credentials.json'), 'utf8')).claudeAiOauth?.refreshTokenExpiresAt; return !e || e > Date.now(); } catch { return false; } };
  const out = [];
  const read = (f) => { try { return (JSON.parse(fs.readFileSync(f, 'utf8')).oauthAccount?.emailAddress || '').toLowerCase() || null; } catch { return null; } };
  const def = read(path.join(home, '.claude.json'));
  if (def && live(path.join(home, '.claude'))) out.push({ dir: path.join(home, '.claude'), email: def });
  let names = [];
  try { names = fs.readdirSync(home).filter((n) => n.startsWith('.claude-')).sort(); } catch { /* none */ }
  for (const n of names) {
    const dir = path.join(home, n);
    if (!live(dir)) continue;
    const email = read(path.join(dir, '.claude.json'));
    if (email && !out.some((l) => l.email === email)) out.push({ dir, email });
  }
  return out;
}

/** The email a login dir is signed in as. */
export function loginEmail(dir, home = os.homedir()) {
  const f = path.resolve(dir) === path.join(home, '.claude') ? path.join(home, '.claude.json') : path.join(dir, '.claude.json');
  try { return (JSON.parse(fs.readFileSync(f, 'utf8')).oauthAccount?.emailAddress || '').toLowerCase() || null; } catch { return null; }
}

/** The freshest climits poll this box can see: its own file (main), else the one main publishes to ops_reports. */
export async function readPoll(db) {
  try {
    const p = JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8'));
    if ((Date.now() - Date.parse(p.checked_at)) / 1000 <= POLL_LOCAL_MAX_S) return p;
  } catch { /* not main */ }
  const p = await db.collection('ops_reports').findOne({ _id: 'claude-limits:latest' });
  return p && (Date.now() - Date.parse(p.checked_at)) / 1000 <= POLL_SHARED_MAX_S ? p : null;
}

// ── build ──

async function build(db) {
  const { loadCurrentTable } = await import('../lib/router-binding.mjs');
  const { cellFor } = await import('../eval/error-zoo/repair-queue.mjs');
  const { AGY_BULK_HISTORY } = await import('../lib/agy-bulk-model.mjs');
  const table = loadCurrentTable();
  const cells = opusCells(table);
  const langs = { german: ['German'], zh: ['Chinese', 'Classical Chinese'], chinese: ['Chinese', 'Classical Chinese'], greek: ['Greek', 'Ancient Greek'], sanskrit: ['Sanskrit'], arabic: ['Arabic'], latin: ['Latin'], french: ['French'], italian: ['Italian'], hebrew: ['Hebrew'], korean: ['Korean'], spanish: ['Spanish'], russian: ['Russian'] };
  const languages = [...new Set([...cells.keys()].flatMap((c) => langs[c.split('-')[0]] || []))];
  const books = await db.collection('books').find({ language: { $in: languages }, visible: true, pages_count: { $gt: 0 }, 'pipeline_auto.hold': { $exists: false } },
    { projection: { _id: 0, id: 1, language: 1, title: 1, published: 1, image_source: 1, work_id: 1, read_count: 1, human_read_count: 1, needs_splitting: 1, split_completed: 1 } }).toArray();
  const byId = new Map(books.map((b) => [b.id, b]));
  const per = new Map();
  const ids = books.map((b) => b.id);
  for (let i = 0; i < ids.length; i += 400) {
    const agg = await db.collection('pages').aggregate([
      { $match: { book_id: { $in: ids.slice(i, i + 400) }, page_number: { $gt: 0 }, 'ocr.data': { $nin: [null, ''] } } },
      { $project: { book_id: 1, m: '$ocr.model', en: { $cond: [{ $eq: [{ $type: '$translation.data' }, 'string'] }, { $gt: [{ $strLenCP: '$translation.data' }, 0] }, false] } } },
      { $group: { _id: { b: '$book_id', m: '$m', en: '$en' }, n: { $sum: 1 } } },
    ], { allowDiskUse: true }).toArray();
    for (const r of agg) {
      const b = byId.get(r._id.b);
      const { cell } = cellFor(b.language, r._id.m, null, b, table);
      const c = cells.get(cell);
      if (!c || !draftMatches(c.draft, r._id.m, AGY_BULK_HISTORY)) continue;
      const e = per.get(b.id) ?? { book_id: b.id, cell, lang: b.language, pages: 0, en_pages: 0, read_count: b.human_read_count ?? b.read_count ?? 0, work_id: b.work_id ?? null, title: String(b.title || '').slice(0, 120) };
      e.pages += r.n; if (r._id.en) e.en_pages += r.n;
      per.set(b.id, e);
    }
  }
  // One scan per work (#1843): leave a book out when ANOTHER edition of its work is already readable in English.
  const works = [...new Set([...per.values()].map((e) => e.work_id).filter(Boolean))];
  const readable = new Map();
  for (let i = 0; i < works.length; i += 1000) {
    for (const b of await db.collection('books').find({ work_id: { $in: works.slice(i, i + 1000) }, visible: true, 'translation_state.rung': { $in: ['readable', 'complete'] } }, { projection: { _id: 0, id: 1, work_id: 1 } }).toArray()) {
      if (!readable.has(b.work_id)) readable.set(b.work_id, new Set());
      readable.get(b.work_id).add(b.id);
    }
  }
  const skipped = { other_edition_readable: 0, unsplit_spread: 0 };
  const kept = [...per.values()].filter((e) => {
    const b = byId.get(e.book_id);
    if (b.needs_splitting === true && b.split_completed !== true) { skipped.unsplit_spread++; return false; }
    const r = e.work_id && readable.get(e.work_id);
    if (r && [...r].some((id) => id !== e.book_id)) { skipped.other_edition_readable++; return false; }
    return true;
  });
  const ranks = (await db.collection('ops_reports').findOne({ _id: 'priority-queue:ranks' }, { projection: { ids: 1 } }))?.ids || [];
  const ranked = rankBooks(kept, ranks);
  const max = Number(arg('books', 5000));  // entries: a book can appear once per pass
  const byCell = {};
  for (const e of kept) { const c = (byCell[e.cell] ??= { books: 0, pages: 0, en_pages: 0 }); c.books++; c.pages += e.pages; c.en_pages += e.en_pages; }
  // v3 #633: the held books a leftover Claude week may translate (leftover-translate.mjs). Its failure keeps the last list.
  let translate;
  try { const { buildTranslate } = await import('./leftover-translate.mjs'); translate = { built_at: new Date(), ...(await buildTranslate(db, { reads: READS })) }; }
  catch (e) {
    console.error(`translate worklist not built, the previous one stays: ${e?.stack || e}`);
    translate = (await db.collection('ops_reports').findOne({ _id: WORKLIST_ID }, { projection: { translate: 1 } }))?.translate ?? null;
  }
  const doc = { _id: WORKLIST_ID, type: 'last-hour-worklist', issue: 1950, built_at: new Date(), table: table.name,
    cells: Object.fromEntries([...cells].map(([id, c]) => [id, { ...c, ...(byCell[id] || { books: 0, pages: 0, en_pages: 0 }) }])),
    skipped, books: ranked.slice(0, max).map(({ work_id, ...e }) => e), total_books: ranked.length,
    untranslated_entries: ranked.filter((e) => e.only === 'untranslated').length, translate };
  await db.collection('ops_reports').replaceOne({ _id: WORKLIST_ID }, doc, { upsert: true });
  console.log(`worklist: ${ranked.length} books in ${cells.size} Opus cells (kept ${doc.books.length}); ${JSON.stringify(doc.cells)}; skipped ${JSON.stringify(skipped)}`);
  if (translate) console.log(`translate worklist (#633, #1950): ${translate.books.length} books (${translate.held ?? '?'} held for the CLI lane, ${translate.pages_held ?? '?'} pages; ${translate.unheld ?? 0} unheld, ${translate.pages_unheld ?? 0} pages), ${translate.pages} pages; skipped ${JSON.stringify(translate.skipped)}`);
  return doc;
}

// ── run ──

/** The next pages of a book to correct: live pages on the cell's draft, not human-edited, not blank, in page order. */
async function bookPages(db, entry, cells, bulk, limit) {
  const { isHumanEditedField } = await import('../lib/page-text-writer.mjs');
  const { VISIBLE_PAGE_MATCH } = await import('../lib/page-counts.mjs');
  const c = cells.get(entry.cell);
  if (!c) return [];
  const book = await db.collection('books').findOne({ id: entry.book_id }, { projection: { _id: 0, id: 1, visible: 1, 'pipeline_auto.hold': 1 } });
  if (!book?.visible || book.pipeline_auto?.hold) return [];  // held or hidden since the build: never read
  // a page this lane read and did not write (the floor refused it, unchanged, contain) is not read again (#1955 review)
  const done = new Set((await db.collection(READS).find({ book_id: entry.book_id }, { projection: { _id: 1 } }).toArray()).map((r) => r._id));
  const pages = await db.collection('pages').find({ book_id: entry.book_id, ...VISIBLE_PAGE_MATCH, 'ocr.data': { $nin: [null, ''] }, page_type: { $ne: 'blank' } },
    { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.model': 1, 'ocr.human_edited': 1, 'ocr.edited_by': 1, 'ocr.source': 1, 'ocr.data': 1, 'translation.data': 1 } }).sort({ page_number: 1 }).toArray();
  const hasEn = (p) => typeof p.translation?.data === 'string' && p.translation.data.trim().length > 0;
  const pass = (p) => (entry.only === 'untranslated' ? !hasEn(p) : entry.only === 'translated' ? hasEn(p) : true);
  return pages.filter((p) => pass(p) && !done.has(p.id) && draftMatches(c.draft, p.ocr?.model, bulk) && !isHumanEditedField(p.ocr) && String(p.ocr?.data || '').trim().length >= 80)
    .slice(0, limit).map((p) => ({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: entry.lang, cell: entry.cell, per_call: c.per_call }));
}

/** Book ids among `ids` that are held or hidden now (pipeline-status-truth.md: re-check per book before read AND apply). */
async function unreadable(db, ids) {
  const ok = new Set((await db.collection('books').find({ id: { $in: ids }, visible: true, 'pipeline_auto.hold': { $in: [null, false] } }, { projection: { _id: 0, id: 1 } }).toArray()).map((b) => b.id));
  return new Set(ids.filter((id) => !ok.has(id)));
}

const spawnP = (cmd, a, { env, log }) => new Promise((resolve) => {
  const ch = spawn(cmd, a, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (d) => fs.appendFileSync(log, d);
  ch.stdout.on('data', w); ch.stderr.on('data', w);
  ch.on('close', (code, sig) => resolve(code ?? (sig ? 143 : 1)));
  spawnP.current = ch;
});

async function run(db) {
  const dir = arg('login');
  if (!dir) { console.error('--login=DIR is required (a Claude config dir, e.g. /root/.claude or /root/.claude-teamacct)'); process.exit(2); }
  const email = loginEmail(dir);
  if (!email) { console.error(`${dir}: no signed-in Claude login there`); process.exit(2); }
  const dry = flag('dry-run');
  const say = (s) => console.log(`${new Date().toISOString().slice(0, 16)}Z last-hour ${email}: ${s}`);
  const poll = await readPoll(db);
  let lim = limitsOf(poll, email);
  let check = await readPersonCheck(db, email).catch((e) => ({ state: 'unknown', why: `person check failed: ${e.message}` }));
  const g = gate(lim, { check });
  const end = deadline({ minutes: arg('minutes') ?? null, until: arg('until') ?? null, resetsAt: lim?.resets_at });
  if (!end) { console.error('--minutes=N or --until=ISO is required'); process.exit(2); }
  if (!g.ok) { say(`not started: ${g.why}`); await outcome(db, { email, lim, written: {}, runId: null, why: `not started: ${g.why}`, dry }); return; }
  const { loadCurrentTable } = await import('../lib/router-binding.mjs');
  const { AGY_BULK_HISTORY } = await import('../lib/agy-bulk-model.mjs');
  const cells = opusCells(loadCurrentTable());
  const wl = await db.collection('ops_reports').findOne({ _id: WORKLIST_ID });
  if (!wl?.books?.length) { say('not started: no worklist (last-hour-lane.mjs build)'); return; }
  // The OCR quality brake (quality-gate.mjs, R7): a NO-GO gate on `ocr` stops this lane's enrolment like any other's.
  const { enrolBrake } = await import('../lib/quality-gate.mjs');
  const brake = await enrolBrake(db, 'ocr', { log: say });
  if (brake.paused) { await outcome(db, { email, lim, written: {}, runId: null, why: `not started: ocr enrolment paused (gate ${brake.gate_id})`, dry }); return; }
  const box = (process.env.BOX_NAME || os.hostname()).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const runId = arg('run-id', `last-hour-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${box}-${email.split('@')[0].replace(/[^a-z0-9]+/g, '')}`);
  const base = arg('out', path.join(process.env.LAST_HOUR_BASE || '/mnt/HC_Volume_105839809/jobs/last-hour-lane', runId));
  const maxPages = Number(arg('max-pages', Infinity));
  const conc = Math.max(1, Math.min(8, Number(arg('concurrency', 4))));
  say(`${dry ? 'DRY RUN ' : ''}run ${runId}: ${g.why}; until ${new Date(end).toISOString().slice(0, 16)}Z; concurrency ${conc}; worklist ${wl.books.length} books built ${new Date(wl.built_at).toISOString().slice(0, 16)}Z on table ${wl.table}; out ${base}`);
  // ONE runner per account per reset across every box (#1955 review: derek@ is signed in on several boxes). A scheduled
  // run (--until) claims `email|reset`; a second box's runner finds the claim and does not start. A hand run (--minutes)
  // claims nothing: a person runs it, once.
  if (!dry && arg('until') && lim?.resets_at) {
    // rounded to the nearest hour (reset + 30 min, as spare-lane's key): the poll reports 10:59:59.9 and 11:00:00.9 for one reset
    const key = `${OUTCOME_PREFIX}claim:${email}|${new Date(Date.parse(lim.resets_at) + 30 * 60e3).toISOString().slice(0, 13)}`;
    try { await db.collection('ops_reports').insertOne({ _id: key, host: os.hostname(), run_id: runId, at: new Date() }); }
    catch (e) {
      if (e?.code !== 11000) throw e;
      const other = await db.collection('ops_reports').findOne({ _id: key });
      say(`not started: this account's last hour is already claimed by ${other?.host} (${other?.run_id})`); return;
    }
  }
  const { claimBook, releaseAll } = await import('../lib/book-claims.mjs');
  const holder = `${os.hostname()}:${runId}`;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.resolve(dir), CLI_RUN_ID: runId, JOB_NAME: runId, CANDIDATE_READS: process.env.CANDIDATE_READS ?? 'on' };
  if (path.resolve(dir) === path.join(os.homedir(), '.claude')) delete env.CLAUDE_CONFIG_DIR;  // the default login reads ~/.claude.json
  const written = { 'opus-correct': 0 };
  let why = 'deadline', taken = 0, chunkN = 0, cursor = 0, failed = 0;
  const queue = [];
  if (!dry) fs.mkdirSync(base, { recursive: true });
  const timer = setInterval(() => { if (Date.now() >= end && spawnP.current && !spawnP.current.killed && spawnP.current.spawnargs.some((a) => a.includes('correct.mjs'))) spawnP.current.kill('SIGTERM'); }, 15e3);
  try {
    while (Date.now() < end - 60e3 && taken < maxPages) {
      if (fs.existsSync(STOP_FILE)) { why = `STOP file ${STOP_FILE}`; break; }
      if (chunkN) {
        lim = limitsOf(await readPoll(db), email) ?? lim;
        check = await readPersonCheck(db, email).catch((e) => ({ state: 'unknown', why: `person check failed: ${e.message}` }));
        const gg = gate(lim, { starting: false, check });
        if (!gg.ok) { why = gg.why; break; }
      }
      // fill the chunk: books in worklist order, each claimed for this run
      const chunk = [];
      while (chunk.length < Math.min(CHUNK_PAGES, maxPages - taken)) {
        if (!queue.length) {
          const e = wl.books[cursor++];
          if (!e) break;
          const pages = await bookPages(db, e, cells, AGY_BULK_HISTORY, 400);
          if (!pages.length) continue;
          if (!dry) { const c = await claimBook(db, { bookId: e.book_id, holder, job: runId, leaseMs: 90 * 60e3 }); if (!c.ok) continue; }
          queue.push(...pages);
        }
        chunk.push(queue.shift());
      }
      if (!chunk.length) { why = 'worklist exhausted'; break; }
      const heldNow = await unreadable(db, [...new Set(chunk.map((p) => p.book_id))]);
      if (heldNow.size) { say(`held or hidden since queued, not read: ${[...heldNow].join(', ')}`); chunk.splice(0, chunk.length, ...chunk.filter((p) => !heldNow.has(p.book_id))); for (let i = queue.length - 1; i >= 0; i--) if (heldNow.has(queue[i].book_id)) queue.splice(i, 1); if (!chunk.length) continue; }
      chunkN++; taken += chunk.length;
      const cdir = path.join(base, `chunk-${String(chunkN).padStart(3, '0')}`);
      const byCell = chunk.reduce((a, p) => ((a[p.cell] = (a[p.cell] || 0) + 1), a), {});
      say(`chunk ${chunkN}: ${chunk.length} page(s) in ${new Set(chunk.map((p) => p.book_id)).size} book(s) ${JSON.stringify(byCell)}`);
      if (dry) { for (const p of chunk.slice(0, 5)) say(`  would correct ${p.cell} ${p.book_id} p${p.page_number}`); if (chunkN >= 2) { why = 'dry run: two chunks shown'; break; } continue; }
      fs.mkdirSync(cdir, { recursive: true });
      fs.writeFileSync(path.join(cdir, 'manifest.jsonl'), chunk.map((p) => JSON.stringify({ page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, lang: p.lang })).join('\n') + '\n');
      const log = path.join(cdir, 'run.log');
      const perCall = Math.min(...chunk.map((p) => p.per_call));
      const rc = await spawnP('node', ['--no-warnings', 'scripts/batch/ocr-convergence/correct.mjs', `--set-dir=${cdir}`, '--model=opus', `--per-call=${perCall}`, `--concurrency=${conc}`, `--job=${LANE}`], { env, log });
      // apply whatever was read, also after a limit or the deadline: it calls no model
      const reads = path.join(cdir, 'reads');
      // what the reader ANSWERED (any outcome but `no-answer`, the failed call). It is logged as the lane's own use (never
      // pages sent: a failed call must not hide a person; login-watch.mjs, #2318 read)
      const answeredSet = fs.existsSync(reads) ? answeredIds(reads) : new Set();
      const answered = answeredSet.size;
      await noteLaneUse(db, email, { pages: answered, lane: 'last-hour-ocr', runId }).catch((err) => say(`lane use not logged: ${err.message}`));
      if (fs.existsSync(reads)) {
        const heldAtApply = await unreadable(db, [...new Set(chunk.map((p) => p.book_id))]);
        const only = path.join(cdir, 'apply-only.json');
        fs.writeFileSync(only, JSON.stringify(chunk.filter((p) => !heldAtApply.has(p.book_id)).map((p) => p.page_id)));
        if (heldAtApply.size) say(`held or hidden during the read, not applied: ${[...heldAtApply].join(', ')}`);
        const arc = await spawnP('node', ['--no-warnings', 'scripts/batch/cli-ocr.mjs', 'apply', `--out=${reads}`, `--only=${only}`, `--mark-stale=${LANE}`,
          `--reason=v3 #1950 last-hour lane: Opus corrected the stored draft against the image, the route the live router table binds for its cell (${Object.keys(byCell).join(', ')}); run ${runId}`, '--apply'], { env, log });
        written['opus-correct'] = await db.collection('page_revisions').countDocuments({ run_id: `${runId}-ocr`, field: 'ocr' });
        // every page of the chunk that has a read and was not written is recorded, so no later run reads it again
        const wrote = new Set((await db.collection('page_revisions').find({ run_id: `${runId}-ocr`, field: 'ocr', page_id: { $in: chunk.map((p) => p.page_id) } }, { projection: { _id: 0, page_id: 1 } }).toArray()).map((r) => r.page_id));
        // only a page the reader ANSWERED (unchanged, contain, or a correction the apply refused) is shelved, plus the
        // no-answer pages of a chunk where other pages were answered (then the reader works and the page is the problem;
        // #2319 read). A chunk with no answer at all shelves nothing: on 12-10 an expired sign-in failed all 2,952 pages
        // and shelved every one (#1950).
        const readIds = shelveIds(reads);
        const notWritten = chunk.filter((p) => readIds.has(p.page_id) && !wrote.has(p.page_id) && !heldAtApply.has(p.book_id));
        // only after a clean apply: a crashed apply (or a Mongo hiccup) leaves its pages to be read again, not shelved
        if (arc !== 0) say(`apply exited ${arc}: this chunk's unwritten pages are not recorded, so a later run reads them again (${log})`);
        else if (notWritten.length) await db.collection(READS).bulkWrite(notWritten.map((p) => ({ updateOne: { filter: { _id: p.page_id }, update: { $setOnInsert: { book_id: p.book_id, cell: p.cell, run_id: runId, at: new Date() } }, upsert: true } })), { ordered: false });
      }
      if (rc === 3) { why = 'usage limit reached (correct.mjs exit 3)'; break; }
      // a reader that fails outright twice running (no env, no CLI, a crash, an expired sign-in that fails every page and
      // still writes a no-answer meta for each) ends the run: it is not a page problem
      failed = answered === 0 ? failed + 1 : 0;
      if (failed >= 2) { why = `two chunks running gave no answer (correct.mjs exit ${rc}; ${log})`; break; }
      if (Date.now() >= end - 60e3) { why = 'deadline'; break; }
    }
    if (why === 'deadline' && taken >= maxPages) why = `--max-pages=${maxPages} reached`;
  } finally {
    clearInterval(timer);
    if (!dry) await releaseAll(db, holder).catch(() => {});
  }
  lim = limitsOf(await readPoll(db), email) ?? lim;
  await outcome(db, { email, lim, written, runId, why, dry, undo: `node --env-file=.env.production.local scripts/maintenance/revert-run.mjs --run-id ${runId}-ocr --apply; then mark-stale-translations.mjs --book=<id> --apply per book` });
}

async function outcome(db, { email, lim, written, runId, why, dry, undo = null }) {
  const line = outcomeLine({ email, week: lim?.week ?? null, written, runId, why });
  console.log(line);
  if (dry) return;
  const rec = { at: new Date(), email, week_pct: lim?.week ?? null, resets_at: lim?.resets_at ?? null, written, run_id: runId, ended: why, host: os.hostname(), undo, line };
  await db.collection('ops_reports').updateOne({ _id: OUTCOME_PREFIX + email }, { $set: { type: 'last-hour-lane', issue: 1950, last: rec }, $push: { history: { $each: [rec], $slice: -30 } } }, { upsert: true });
}

// ── plan ──

async function plan(db) {
  const poll = await readPoll(db);
  const wl = await db.collection('ops_reports').findOne({ _id: WORKLIST_ID }, { projection: { books: { $slice: 5 }, cells: 1, built_at: 1, table: 1, total_books: 1, skipped: 1 } });
  const logins = args('login').length ? args('login').map((d) => ({ dir: d, email: loginEmail(d) })) : boxLogins();
  console.log(`box ${os.hostname()}: poll ${poll ? `${poll.checked_at}` : 'none fresh'}; worklist ${wl ? `${wl.total_books} books, built ${new Date(wl.built_at).toISOString().slice(0, 16)}Z on ${wl.table}` : 'NOT BUILT'}`);
  if (wl) console.log(`  by cell: ${Object.entries(wl.cells).map(([c, v]) => `${c} ${v.pages}pp/${v.books}b (${v.en_pages} with English)`).join(' · ')}`);
  for (const l of logins) {
    const lim = limitsOf(poll, l.email);
    const g = gate(lim);
    const h = lim ? ((Date.parse(lim.resets_at) - Date.now()) / 3600e3).toFixed(1) : '?';
    console.log(`  ${l.dir}  ${l.email}: ${h} h to reset · week used ${lim?.week ?? '?'}% (left ${lim ? 100 - lim.week : '?'}%) · 5-hour ${lim?.session ?? 'idle'} · Fable ${lim?.fable ?? '?'}% (not spent here: #233 gated) · gate ${g.ok ? 'OPEN' : `closed (${g.why})`}`);
    console.log(`     would read: opus-correct from ${wl?.books?.length ? wl.books.map((b) => `${b.cell} ${b.book_id} (${b.pages}pp)`).slice(0, 3).join(', ') + ' …' : 'nothing (no worklist)'}; pali-translate: main's cli-translate-lane cron (0 books held 2026-12-08); repair waves, reader requests, other translation: agy-routed, not read (#182)`);
  }
}

async function main() {
  const cmd = argv[0];
  if (!['build', 'run', 'plan', 'translate'].includes(cmd)) { console.error('usage: last-hour-lane.mjs build | plan [--login=DIR] | run --login=DIR (--minutes=N|--until=ISO) [--dry-run] | translate --login=DIR [--until=ISO] [--max-pages=N] [--dry-run] (see the header)'); process.exit(2); }
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  try {
    const db = client.db('bookstore');
    if (cmd === 'build') await build(db);
    else if (cmd === 'plan') await plan(db);
    else if (cmd === 'translate') {
      if (!arg('login')) { console.error('translate needs --login=DIR'); process.exitCode = 2; return; }
      const { runTranslate } = await import('./leftover-translate.mjs');
      // no --max-pages: the run sizes itself from what is left of the week (leftover-translate.mjs PACE)
      await runTranslate(db, { dir: arg('login'), until: arg('until') ?? null, dry: flag('dry-run'), maxPages: arg('max-pages') != null ? Number(arg('max-pages')) : null, onlyBook: arg('book') ?? null, out: arg('out') ?? null },
        { readPoll, limitsOf, loginEmail, spawnP, WORKLIST_ID, OUTCOME_PREFIX, STOP_FILE, READS, CHUNK_PAGES });
    }
    else await run(db);
  } finally { await client.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
