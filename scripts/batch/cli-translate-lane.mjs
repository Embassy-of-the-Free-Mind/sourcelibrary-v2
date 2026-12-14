#!/usr/bin/env node
// PRIOR ART: scripts/batch/refused-pages.mjs — the scheduled `claude -p` job this copies (weekly-limit guard, exit-3
// stop, per-day output folder, a ledger of pages not to retry); it selects REFUSED OCR pages, not books held for a
// translation lane. scripts/batch/claude-translate.mjs and cli-translate.mjs (read + apply) — the readers and the writer
// this drives, unchanged. The OCR twin of the hold (CLI_FLASH_OCR_HOLD) has no runner yet (#7089). Nothing drained
// books held for a CLI translation lane, because nothing held them before #7075.
/**
 * cli-translate-lane — translate the books the pipeline held for a subscription CLI translation lane (#7075).
 *
 * WHO RUNS IT: cron on a Hetzner box whose `claude` (Opus rows) or `agy` (3.8 Flash rows) is signed in — or a session,
 * by hand. No paid API: Opus runs through `claude -p` (claude-translate.mjs), Gemini 3.8 Flash through `agy -p`
 * (cli-translate.mjs read), and cli-translate.mjs apply writes both through translate-core's door.
 *
 *   node --env-file=.env.production.local scripts/batch/cli-translate-lane.mjs count
 *   node --env-file=.env.production.local scripts/batch/cli-translate-lane.mjs run --out=DIR [--max-pages=60]
 *        [--engine=claude-opus-5-5|gemini-3.8-flash+agy-cli] [--max-weekly-pct=70] [--agy-home=auto|default|DIR] [--apply]
 *
 * WHICH BOOKS. Those held with reason CLI_TRANSLATE_HOLD.reason: the orchestrator's Phase 4 holds a book when
 * translateLaneForBook (the `channel: "cli"` rows of scripts/lib/translation-routing-table.json) names a CLI reader.
 * The lane is recomputed here from the table: a book whose row is gone or no longer cli is released at once, back to
 * the Batch lanes. Visible books first, then the oldest hold.
 *
 * WHICH PAGES. Untranslated only (no translation.data), translatable, not health-blocked, page_number > 0, and not a
 * leaf of a facing-page edition (#1256, dropFacingLeaves: in every mode, run, stale and finish). Retranslating
 * a page that has English is a separate decision (#7075).
 *
 * RELEASE. When a book has no untranslated page left, it is released to the status it was held at, and Phase 4 then
 * advances it as it does any book with nothing left to translate. A page the reader failed or the writer refused is
 * written to the ledger (DIR/../cli-translate-ledger.jsonl) and not tried again; a book with ledgered pages stays held
 * and `count` names it, for a person to look at.
 *
 * WHICH READER. Opus rows: claude-translate.mjs. agy rows: cli-translate.mjs read (one page, or a folio-marked pair, a
 * call), unless the row carries `per_call`; then claude-translate.mjs --cli=agy --per-call=N, the block reader the
 * row's adoption sample measured (#7263: Latin, German, Italian, French at 4 a call). Both are written by
 * cli-translate.mjs apply.
 *
 * WHICH AGY POOL (#7263). --agy-home=auto takes the agy login with the most Gemini weekly left whose quota floor is open
 * (cli-ocr-lane.mjs quotaFloor: over the other lanes' weekly reserve (agy-pools.mjs weeklyReserve, #7911), 5-hour bucket over --floor-5h, default 0.25), read once at
 * the start (scripts/lib/agy-pools.mjs); no pool open, no agy read this run. `default` or a DIR fixes the pool. The
 * readers run with that AGY_HOME and AGY_POOL_SHARED=1. Without the flag the readers inherit the environment, as before.
 *
 * STALE (#7263, Derek 2026-11-03): `stale --stale-lane=agy-reread-lite-7853 --row=latin-cli-agy4 --out=DIR [--per-call=1]
 * [--concurrency=6] [--book-chunk=40] [--max-pages=N] [--deadline-min=M] [--floor-5h=0.25] [--agy-home=auto|default|DIR] [--book=ID[,ID]] [--apply]`
 * re-translates pages whose OCR a lane rewrote and whose English therefore predates it: `ocr.pipeline` is the lane and
 * `translation_stale` is set, whichever writer set it (the daily sweep's ocr_newer keeps its marker and has no lane). This is
 * the decision the WHICH PAGES rule above leaves out, taken for the Latin re-read: V4 (PR #8000) measured the pair, wrong end
 * to end 7/30 against the stored English's 15/26. Only books the row serves. Same reader and writer as `run`; the door
 * snapshots the old English and clears the flag, and refuses a human-edited translation. A page the writer leaves goes to
 * DIR/../cli-retranslate-ledger.jsonl and is not retried. It stops at the pool's quota floor with every reserve
 * in LANE_RESERVES kept, including cli-translate's own: first translations keep theirs; and, a quality lane (#8482),
 * FINISH_RESERVE too while the finishing lanes have work (agy-pools.mjs FINISH FIRST). Order: cli-ocr-lane.mjs
 * byRereadPriority. --per-call defaults to 1; the gex45 line runs 4, the row's own number, since the #5021 anchor guard
 * (#8009) merged and its first live run was clean (2026-11-03: 117 pages in 40 calls, none refused; Opus: 10/10 on the right leaf).
 *
 * FINISH (#8482, Derek 2026-11-10: finish books first; agy-pools.mjs FINISH FIRST): `finish --out=DIR [--max-pages=N]
 * [--concurrency=6] [--book-chunk=40] [--deadline-min=M] [--floor-5h=0.25] [--agy-home=auto|default|DIR] [--book=ID[,ID]]
 * [--finish-only] [--frame=finish|first-read] [--apply]` translates the untranslated pages of IDLE visible books (status in IDLE_STATUSES, no hold,
 * never pipeline_auto.held, not English originals) whose row is an agy cli row, closest to done first (cli-ocr-lane.mjs
 * byFinishFirst: books >= 80% translated, then the share translated, then fewest pages left); --finish-only stops after
 * the >= 80% books. Nothing translated these books before: `run` reads only books Phase 4 held, and an idle book is in no
 * phase. Pages: UNTRANSLATED, plus a withheld page only when its English was withheld because its OCR was replaced
 * (stale_after_reocr: the new OCR is what is translated); any other withhold reason waits on an OCR repair. Same readers
 * and writer as `run` (the row's reader and per_call; cli-translate.mjs apply). Ledger DIR/../finish-ledger.jsonl, never retried.
 *   CLAIMS (#8550): each book is leased in `book_claims` (scripts/lib/book-claims.mjs) before it is read, renewed per
 * chunk and given back at the end, so two finish runs on different boxes never take one book; a book another live run
 * holds is skipped (`claimed_elsewhere` in the tally). A run that dies frees its books when the 60-minute lease ends.
 *   OCR-FIRST GATE, per page: a page whose OCR is an unchecked Flash-Lite draft (ocr-first-gate.mjs uncheckedLite)
 * waits, and the book's other pages are translated now. The correction lanes take those books first (cli-ocr-lane.mjs
 * latin-first `--finish-first` steps: their untranslated Flash-Lite pages, finish books first). A lite page still
 * there GATE_RELEASE_HOURS after the run first saw the book waiting (DIR/../finish-gate-waits.json) is one no correction
 * lane is reaching (outside its frame: front matter, short pages, a language with no correction lane), and is translated,
 * the release named in the write's --reason and the run's log, not silently.
 *   Each run stamps the finish queue (agy-pools.mjs writeFinishQueue, a file on this box, and shareFinishQueue, a copy in
 * Mongo ops_reports that the quality lanes on every box read, v3#70): open unless the run stopped on 'queue empty', so
 * the quality lanes keep FINISH_RESERVE while there is finishing work. It spends down to the other lanes' reserves (its
 * own key is cli-translate). The log ends with the books that crossed into readable or complete.
 *
 * HOW IT FAILS. A usage-limit reply makes the reader exit 3; the run stops and the next resumes. A reader that exits 2
 * (claude-translate's OCR-first gate: the book's OCR is mostly flash-lite and the row has no adoption.ocr_checked) skips
 * that book and says so. Without --apply it reads and dry-runs the writer, and releases and ledgers nothing.
 */
import { VISIBLE_PAGE_MATCH } from '../lib/page-counts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { translateLaneForBook, CLI_TRANSLATE_HOLD, SKIP_TRANSLATION_PAGE_TYPES, facingEditionLeaf } from '../lib/translate-core.mjs';
import { pairChunk } from '../lib/production-pairs.mjs';
import { hasPublishedFacingTranslation } from '../lib/facing-translation.mjs';
import { releaseBook, HOLD_STATUS } from '../lib/pipeline-hold.mjs';
import { CLI_TRANSLATE_LANES, AGY_TRANSLATE_ENGINE, RETIRED_AGY_TRANSLATE_ENGINES } from '../lib/translation-routing.mjs';
import { laneQuota } from '../lib/lane-quota.mjs';
import { agyEnv, readPools, choosePool, poolName, quotaBuckets, readQuotaStdout, writeFinishQueue, shareFinishQueue, pullFinishQueue, finishQueueNote } from '../lib/agy-pools.mjs';
import { quotaFloor, parseAgyHome, byRereadPriority, byFinishFirst, isFinishBook, translatedShare, rungTracker, IDLE_STATUSES, FIRST_READ_HOLDS } from './cli-ocr-lane.mjs';
import { ocrFirstGate, uncheckedLite, NO_TEXT } from '../lib/ocr-first-gate.mjs';
import { WITHHOLD_REASONS } from '../lib/stale-translation.mjs';
import { claimBook, releaseAll as releaseClaims, holderId } from '../lib/book-claims.mjs';
import { stampGateRefusals, releaseStaleGateStamps, GATE_PROJECTION } from '../lib/translate-gate-stamp.mjs';
import { recountBook } from '../lib/page-counts.mjs';
import { queueRankOrder, readQueueRanks } from '../lib/priority-queue.mjs';
import { skipIfEngineUnavailable, engineUnavailable } from '../lib/engines.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

/** The pages this lane translates: the orchestrator's Phase 4 filter without the stale-translation branch. */
export const UNTRANSLATED = Object.freeze({
  ...VISIBLE_PAGE_MATCH,
  'ocr.data': { $exists: true, $nin: [null, ''] },
  page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES },
  'translation.health_blocked': { $exists: false },
  $or: [{ 'translation.data': { $exists: false } }, { 'translation.data': null }, { 'translation.data': '' }],
});

/**
 * A facing-page edition's leaves (#1256): `pages` without the ones no lane translates (translate-core
 * facingEditionLeaf: a flagged Loeb's original and English leaves). The readers skip them too (sameLanguageReason), but
 * a page the reader skips is ledgered and owed again a few days later, and a held book whose only untranslated pages
 * are these would never be released. One extra query, and only for a flagged book (`book.facing_translation`).
 */
export async function dropFacingLeaves(db, book, pages) {
  if (!hasPublishedFacingTranslation(book) || !pages.length) return pages;
  const ocr = new Map((await db.collection('pages').find({ id: { $in: pages.map((p) => p.id) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p]));
  return pages.filter((p) => !facingEditionLeaf(book, ocr.get(p.id) ?? p));
}

/** The two commands for one book's read, by engine: the reader's argv (after node). */
export function readerArgs(lane, { ids, dir, job, ocrChecked, fresh = false }) {
  const reader = path.join(ROOT, lane.reader);
  // `fresh`: call the model even when a kept read exists (a retry of a page whose kept read was refused, #406).
  const f = fresh ? ['--fresh'] : [];
  if (lane.engine === 'claude-opus-5-5') {
    return [reader, 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${lane.model}`, `--job=${job}`, ...(ocrChecked ? [`--ocr-checked=${ocrChecked}`] : []), ...f];
  }
  // A row's per_call (#7263): the block reader its adoption sample ran, Gemini through agy.
  if (lane.row?.per_call) {
    // A row's seam_pass (#8399): the seam pass after the reads; cli-translate.mjs apply writes its repairs under their own run id.
    const seam = lane.row.seam_pass ? ['--seam-pass=1', ...(lane.row.seam_pass === 'edit-before' ? ['--seam-edit-before=1'] : [])] : [];
    return [path.join(ROOT, 'scripts/batch/claude-translate.mjs'), 'read', '--cli=agy', `--per-call=${lane.row.per_call}`, ...seam, `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${lane.model}`, `--job=${job}`, ...(ocrChecked ? [`--ocr-checked=${ocrChecked}`] : []), ...f];
  }
  return [reader, 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${lane.model}`, ...(ocrChecked ? [`--ocr-checked=${ocrChecked}`] : []), ...f];
}

function run(args, base = process.env) {
  console.log(`$ node ${args.map((a) => path.relative(process.cwd(), a) || a).join(' ')}`);
  return spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...base, CLI_JOB_NAME: process.env.CLI_JOB_NAME || 'cli-translate-lane-7075' } }).status;
}

/**
 * The readers' OCR-first gate, asked before a book takes any of the run's page budget (#7263). A reader the gate stops
 * exits 2 having read nothing, but its pages had already been taken from the budget, and the lane holds books oldest
 * first: the Flash-Lite books Phase 4 holds first (most Latin books at ocr_complete; the armc correction is what lets
 * them through) would have spent the whole budget on refusals every run. ocr.data stays on the server: the gate needs
 * only whether a read says it has no text (NO_TEXT), so that is all the projection returns.
 */
export async function gateBeforeRead(db, take, ocrChecked) {
  return ocrFirstGate((await gatePages(db, take)).map(({ id: _id, ...p }) => p), ocrChecked);
}
/** The gate's view of `take`: [{ id, ocr: { model, edited_by, source, data } }], data only a NO_TEXT marker or ''. */
export async function gatePages(db, take) {
  const pages = await db.collection('pages').aggregate([
    { $match: { id: { $in: take.map((p) => p.id) } } },
    { $project: { _id: 0, id: 1, 'ocr.model': 1, 'ocr.edited_by': 1, 'ocr.source': 1,
      no_text: { $regexMatch: { input: { $ifNull: ['$ocr.data', ''] }, regex: NO_TEXT.source, options: 'i' } } } },
  ]).toArray();
  return pages.map((p) => ({ id: p.id, ocr: { ...p.ocr, data: p.no_text ? '<page-type>blank' : '' } }));
}

const readLedger = (f) => new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).page_id) : []);

// ── finish: what a run remembers between runs (#378) ──
/**
 * Days a finish-ledger entry keeps its page out of the run. The ledger was "never retried": 826 owed pages of the
 * finish books sat in it on 2026-11-15, most of them transient (not_read 209, exit_1 61, exit_3 48, timeout 7,
 * empty 8), and 198 books were blocked by nothing else. A page refused for good is stamped on the page
 * (translation.health_blocked) and leaves the selector by itself, so a weekly retry costs only the transient ones.
 */
export const FINISH_LEDGER_RETRY_DAYS = 7;
/** Pure: ledger lines (JSON strings) → the page ids whose LATEST entry is younger than `maxAgeDays`. */
export function freshLedger(lines, { now = Date.now(), maxAgeDays = FINISH_LEDGER_RETRY_DAYS } = {}) {
  const last = new Map();
  for (const l of lines) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (!j?.page_id) continue;
    const t = Date.parse(j.at ?? '');
    if (!last.has(j.page_id) || (Number.isFinite(t) && t > last.get(j.page_id))) last.set(j.page_id, Number.isFinite(t) ? t : -Infinity);
  }
  return new Set([...last].filter(([, t]) => now - t < maxAgeDays * 86400e3).map(([id]) => id));
}
const readFreshLedger = (f) => freshLedger(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : []);

/**
 * Hours a book the run found with nothing to translate is skipped by later runs, unless it changed. Each run walked
 * the frame closest-to-done first, one or two queries a book, and almost every >= 80% book has nothing the lane can
 * take: on 2026-11-15 the 11:40 run spent 14 minutes before its first chunk, and its last chunks ran into the cron's
 * `timeout 110m`. A book's `updated_at` moves whenever its counters or rung move (recountBook), so a book whose
 * pages changed is looked at again at once; the TTL bounds anything that changed without moving a counter.
 */
export const FINISH_EMPTY_TTL_H = 24;
/** Pure: skip `book` because a run found it empty, `entry` = { u: its updated_at then, at: ms }, and it is unchanged? */
export function emptySkip(book, entry, { now = Date.now(), ttlH = FINISH_EMPTY_TTL_H } = {}) {
  if (!entry || now - entry.at >= ttlH * 3600e3) return false;
  return entry.u === String(book?.updated_at ?? '');
}

async function heldBooks(db) {
  return db.collection('books').find(
    // The status first: it is indexed, and a held book carries both (pipeline-hold.mjs).
    { 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': CLI_TRANSLATE_HOLD.reason },
    // title, publisher and image_source.provider: a row's `unless` reads them (translation-routing.mjs).
    { projection: { id: 1, title: 1, publisher: 1, language: 1, visible: 1, image_source: 1, facing_translation: 1, 'pipeline_auto.hold': 1 } },
  ).sort({ visible: -1, 'pipeline_auto.hold.held_at': 1 }).toArray();
}

/** The pages `stale` re-translates in one book (header: STALE). */
export const staleLanePages = (bookId, lane) => ({
  book_id: bookId, ...VISIBLE_PAGE_MATCH, 'ocr.pipeline': lane, 'translation_stale.reason': { $exists: true },
  page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES }, 'translation.data': { $type: 'string' }, 'translation.health_blocked': { $exists: false },
  'translation.edited_by': { $exists: false }, 'translation.source': { $ne: 'manual' }, translation_withheld: { $ne: true },
});
/** A row's `per_call` for this run: the reader takes it from the row (readerArgs). */
export const laneWithPerCall = (lane, perCall) => ({ ...lane, row: { ...lane.row, per_call: perCall } });

/** The readers and writers a run has running, so a SIGTERM (the cron's `timeout`) can stop them with it. */
const CHILDREN = new Set();
function runAsync(args, env, tag, jobName = 'cli-retranslate-7263') {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, CLI_JOB_NAME: jobName, AGY_JOB: jobName } });
    CHILDREN.add(child);
    child.on('exit', () => CHILDREN.delete(child));
    const pipe = (src, dst) => { let buf = ''; src.on('data', (d) => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) dst.write(`${tag}${l}\n`); }); src.on('end', () => { if (buf) dst.write(`${tag}${buf}\n`); }); };
    pipe(child.stdout, process.stdout); pipe(child.stderr, process.stderr);
    child.on('close', resolve);
  });
}

async function staleMain(arg) {
  const LANE = arg('stale-lane'), ROW = arg('row'), APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  if (!LANE || !ROW || !OUT) { console.error('stale needs --stale-lane --row --out'); process.exit(2); }
  const PER_CALL = Number(arg('per-call') || 1), CONCURRENCY = Number(arg('concurrency') || 1), CHUNK = Number(arg('book-chunk') || 40);
  if (![1, 2, 3, 4].includes(PER_CALL) || !(CONCURRENCY >= 1 && CONCURRENCY <= 8)) { console.error('--per-call 1 to 4, --concurrency 1 to 8'); process.exit(2); }
  const MAX = Number(arg('max-pages') || 200), DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const floor5h = Number(arg('floor-5h') ?? 0.25);
  const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
  // Connected before the pool is chosen (v3#70): the finishing lane may run on another box, and its stamp is then
  // only in Mongo (agy-pools.mjs THE STAMP IS IN TWO PLACES). The line names the stamp that decided and its box.
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  await pullFinishQueue(db);
  console.log(finishQueueNote());
  const want = parseAgyHome(arg('agy-home'));
  let home = want.home ?? null;
  if (want.auto) {
    const pools = readPools();
    for (const p of pools) console.log(`pool ${poolName(p)}: ${p.reading ? `weekly ${(100 * p.reading.weekly).toFixed(1)}%, 5h ${p.reading.fiveHour == null ? '-' : (100 * p.reading.fiveHour).toFixed(1) + '%'}` : 'NO READING'}${p.busy ? `, busy (pid ${p.busy})` : ''}`);
    // A quality lane (#8482): it keeps FINISH_RESERVE while the finishing lanes have work (agy-pools.mjs FINISH FIRST)
    const pick = choosePool(pools, (r) => { const f = quotaFloor(toBuckets(r), { floor5h, yieldToFinish: true }); return { open: f.ok, why: f.why }; });
    if (!pick) { console.log('stale: no agy pool has its floor open; nothing read'); await client.close(); return; }
    home = pick.home;
  } else if (home && !fs.existsSync(home)) { console.error(`--agy-home: ${home} does not exist`); await client.close(); process.exit(2); }
  const ENV = agyEnv(home), POOL = poolName({ home });
  const LEDGER = path.join(path.dirname(OUT), 'cli-retranslate-ledger.jsonl');
  const ledger = readLedger(LEDGER);
  const ids = await db.collection('pages').distinct('book_id', { 'translation_stale.reason': { $exists: true }, 'ocr.pipeline': LANE });
  const books = (await db.collection('books').find(
    { id: { $in: ids }, visible: true, 'pipeline_auto.held': { $ne: true } },
    { projection: { id: 1, title: 1, publisher: 1, language: 1, year: 1, published: 1, image_source: 1, facing_translation: 1, human_read_count: 1, pages_translated: 1 } },
  ).toArray()).map((b) => ({ ...b, lane: translateLaneForBook(b) })).filter((b) => b.lane.row?.id === ROW && (!arg('book') || arg('book').split(',').includes(b.id))).sort(byRereadPriority);
  console.log(`stale (${LANE} → row ${ROW}, ${PER_CALL} a call): pool ${POOL}; ${books.length} of ${ids.length} books with stale pages on this row; up to ${MAX} pages, ${CONCURRENCY} at a time${APPLY ? '' : ', DRY RUN'}`);
  let budget = MAX, bi = 0, stop = null;
  const tally = { written: 0, not_written: 0, books: 0 };
  const job = `cli-retranslate-${new Date().toISOString().slice(0, 10)}`;
  const worker = async () => {
    while (!stop) {
      // Keep the shared finish-first stamp current (asks Mongo at most every 10 minutes; v3#70). First in the loop:
      // from the checks below to `books[bi++]` nothing awaits, so no two workers take one book.
      await pullFinishQueue(db);
      if (stop) break;
      if (budget <= 0) { stop = 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop = 'deadline'; break; }
      if (bi >= books.length) { stop = 'queue empty'; break; }
      // Read twice, as readPool does: one failed /quota in a long run (2026-11-03 14:30) must not end the run for the hour
      const q = quotaFloor(quotaBuckets(readQuotaStdout(home)) ?? quotaBuckets(readQuotaStdout(home)), { floor5h, yieldToFinish: true });
      if (!q.ok) { stop = `quota floor: ${q.why}`; break; }
      const book = books[bi++];
      const open = await dropFacingLeaves(db, book, (await db.collection('pages').find(staleLanePages(book.id, LANE), { projection: { id: 1, page_number: 1 } }).sort({ page_number: 1 }).toArray()).filter((p) => !ledger.has(p.id)));
      if (!open.length) continue;
      const take = open.slice(0, Math.min(CHUNK, budget));
      budget -= take.length;
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const dir = path.join(OUT, book.id, String(Date.now()));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'page-ids.json');
      fs.writeFileSync(file, JSON.stringify(take.map((p) => p.id)));
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)}: ${take.length} of ${open.length} pages (weekly ${(100 * q.weekly).toFixed(1)}%, 5h ${(100 * q.five_h).toFixed(1)}%)`);
      const read = await runAsync(readerArgs(laneWithPerCall(book.lane, PER_CALL), { ids: file, dir, job, ocrChecked: book.lane.row.adoption?.ocr_checked }), ENV, tag);
      if (read === 3) { stop = 'usage limit'; break; }
      if (read !== 0) { console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
      const reason = `#7263 re-translation after the ${LANE} re-read: row ${book.lane.row.id}, ${book.lane.engine}, ${PER_CALL} a call (V4, PR #8000: wrong end to end 7/30 against the stored English's 15/26)`;
      const applied = await runAsync([path.join(HERE, 'cli-translate.mjs'), 'apply', `--out=${dir}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])], ENV, tag);
      if (!APPLY || applied !== 0) continue;
      tally.books++;
      const left = new Set((await db.collection('pages').find({ id: { $in: take.map((p) => p.id) }, 'translation_stale.reason': { $exists: true } }, { projection: { id: 1 } }).toArray()).map((p) => p.id));
      tally.written += take.length - left.size; tally.not_written += left.size;
      for (const p of take.filter((x) => left.has(x.id))) {
        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')); } catch { /* not read */ }
        fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, row: ROW, exit: meta?.exit ?? null, error_class: meta?.error_class ?? (meta ? 'not_written' : 'not_read'), at: new Date().toISOString() }) + '\n');
        ledger.add(p.id);
      }
      console.log(`${tag}  ${JSON.stringify(tally)}`);
      // The rest of this book next, ahead of lower priority books; only now, so no two workers hold one book.
      if (open.length > take.length) books.splice(bi, 0, book);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`\nstale run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${JSON.stringify(tally)}`);
  await client.close();
}

// ── finish (#8482, header: FINISH) ──
export const FINISH_JOB = 'cli-translate-finish-8482';
/** Hours a Flash-Lite page waits for a correction lane before the finish run translates it anyway (header: OCR-FIRST GATE). */
export const GATE_RELEASE_HOURS = 72;
export const FINISH_ENGINE = AGY_TRANSLATE_ENGINE;   // v3 #1472: Gemini 4 Hydrogen low since 2026-12-01
/** The idle visible books finish reads (the header's rules a query can carry; the row and the share are checked after). */
export const FINISH_BOOKS = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, 'translation_state.english_original': { $ne: true },
  'translation_state.rung': { $in: ['transcribing', 'transcribed', 'translating', 'readable'] },
  'pipeline_auto.status': { $in: IDLE_STATUSES }, 'pipeline_auto.hold': { $exists: false }, 'pipeline_auto.held': { $ne: true },
});
/**
 * FIRST-READ FRAME (#380, Derek 2026-11-15 "new books first": first reads AND their translation). `finish
 * --frame=first-read` translates the books held "published as scans" (cli-ocr-lane.mjs FIRST_READ_HOLDS), which the
 * first-read lanes read and which no translation lane took: `run` reads only CLI_TRANSLATE_HOLD books, the finish frame
 * only unheld ones. The hold STAYS (nothing here releases a book), so Phase 2/4's paid lanes still never select it.
 * Only pages whose OCR is not an unchecked Flash-Lite draft (the OCR-first gate never releases in this frame): the
 * English is made from a checked or non-lite read (agy first reads, GPU>agy, the finish lane's own rule). It does not stamp the finish queue (it is not finishing work). Same readers,
 * writer, claims and quota floor as `finish`; its own --out, so its own ledger. Book order: the priority queue's (ORDER below, #1765).
 */
export const FINISH_FRAMES = Object.freeze(['finish', 'first-read']);
/**
 * ORDER (#1765, Derek 2026-12-03 "prioritize renaissance latin first translations"). The first-read frame takes books in
 * the priority queue's order (`priority-queue:ranks`, which puts the Latin-first lead books of #1684 ahead in tier 2),
 * then the books the queue does not rank, closest to done first. With no ranks document, or one over QUEUE_MAX_AGE_H
 * (6 h) old, it keeps byFinishFirst and the log says so: the read lane's rule (cli-ocr-lane.mjs, v3#461). The finish
 * frame keeps byFinishFirst (it is finishing work, tier 1 by definition). Order only: which books and pages are taken
 * is unchanged. Pure: returns { books (a new sorted array), note (the log line, or null for the finish frame) }.
 */
export function frameOrder(books, { firstRead, ranks = null, now = Date.now() } = {}) {
  if (!firstRead) return { books: [...books].sort(byFinishFirst), note: null };
  const q = queueRankOrder(ranks, byFinishFirst, { now });
  if (!q.order) return { books: [...books].sort(byFinishFirst), note: `${q.note} (closest to done first)` };
  const sorted = [...books].sort(q.order);
  const ranked = sorted.filter((b) => q.rank.has(b.id)).length;
  return { books: sorted, note: `${q.note}; ${ranked} of ${sorted.length} books ranked${ranked < sorted.length ? ', the rest after them closest to done first' : ''}` };
}
export const FIRST_READ_TRANSLATE_BOOKS = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, 'translation_state.english_original': { $ne: true },
  'translation_state.rung': { $in: ['transcribing', 'transcribed', 'translating', 'readable'] },
  'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': { $in: FIRST_READ_HOLDS }, 'pipeline_auto.held': { $ne: true },
});
/**
 * HEALED WITHHOLDS (#378). A page whose English was withheld because its TRANSCRIPTION was bad (`source_loop`: the OCR
 * looped; `ocr_unreadable`) is repaired by a new read, and stale-translation.mjs calls these arms self-healing: "give
 * the page a transcription we trust and arms 2, 3 and 4 stop holding". But nothing translated such a page again: the
 * finish selector took a withheld page only for `stale_after_reocr`, so the re-read OCR sat there with no English and
 * the book stayed one page short for good. Measured 2026-12-02 over tier 1 of the priority queue: 769 `source_loop`
 * pages read again after the withhold (none of them loops now), among them the one owed page of Kabbala denudata,
 * Offenbarung göttlicher Mayestat, Ornithologiae, Magia Naturalis, Aldrovandi, Frontinus and Vitruvius at the queue's
 * head. Such a page is taken when its OCR was written after `translation_withheld.withheld_at`. If the new read loops
 * too, the translator's own pre-flight refuses it and the gate stamps it (translate-gate-stamp.mjs), as for any page.
 * The other reasons (invented_by_eye, wrong_leaf_by_check, leaked reasoning) judged the ENGLISH or the leaf, by eye or
 * by a check; their repair runs through a held book (containment-on-finding.md), never through this lane.
 */
export const HEALED_BY_REREAD = Object.freeze([WITHHOLD_REASONS.SOURCE_LOOP, WITHHOLD_REASONS.OCR_UNREADABLE]);
/** Pure twin of finishPages' withheld clause: may `finish` translate this page despite `translation_withheld`? */
export function withheldTranslatable(page) {
  const w = page?.translation_withheld;
  if (!w) return true;
  if (w.reason === WITHHOLD_REASONS.STALE_AFTER_REOCR) return true;
  if (!HEALED_BY_REREAD.includes(w.reason) || page?.ocr?.unreadable === true) return false;
  const ocrAt = page?.ocr?.updated_at instanceof Date ? page.ocr.updated_at.getTime() : NaN;
  const heldAt = w.withheld_at instanceof Date ? w.withheld_at.getTime() : NaN;
  return ocrAt > heldAt;
}
/** The pages `finish` translates in one book: UNTRANSLATED; a withheld page when its OCR was replaced (above). */
export const finishPages = (bookId) => ({
  book_id: bookId, ...UNTRANSLATED,
  $and: [{ $or: [
    { translation_withheld: { $exists: false } },
    { 'translation_withheld.reason': WITHHOLD_REASONS.STALE_AFTER_REOCR },
    { 'translation_withheld.reason': { $in: HEALED_BY_REREAD }, 'ocr.unreadable': { $ne: true }, $expr: { $gt: ['$ocr.updated_at', '$translation_withheld.withheld_at'] } },
  ] }],
});
/**
 * Split a chunk by the OCR-first gate (header: OCR-FIRST GATE): { now, wait, released } of page ids. `lite` is the set
 * of unchecked Flash-Lite page ids, `firstSeen` the ms the run first saw this book waiting (null: not before).
 */
export function gateSplit(take, lite, firstSeen, { now = Date.now(), releaseHours = GATE_RELEASE_HOURS } = {}) {
  const ids = take.map((p) => p.id);
  const litePages = ids.filter((id) => lite.has(id));
  const due = litePages.length > 0 && firstSeen != null && now - firstSeen >= releaseHours * 3600e3;
  return { now: ids.filter((id) => !lite.has(id)), wait: due ? [] : litePages, released: due ? litePages : [] };
}
export const gateReleaseNote = (firstSeen, n) => `OCR-first gate released (#8482): ${n} Flash-Lite page(s) no correction lane reached in ${GATE_RELEASE_HOURS} h (waiting since ${new Date(firstSeen).toISOString()})`;

async function finishMain(arg) {
  const APPLY = process.argv.includes('--apply'), FINISH_ONLY = process.argv.includes('--finish-only');
  const OUT = arg('out') && path.resolve(arg('out'));
  if (!OUT) { console.error('finish needs --out=DIR'); process.exit(2); }
  // --frame (header: FIRST-READ FRAME, #380): `finish` (default, as before) or `first-read`.
  const FRAME = arg('frame') || 'finish', FIRST_READ = FRAME === 'first-read';
  if (!FINISH_FRAMES.includes(FRAME)) { console.error(`--frame: ${FINISH_FRAMES.join(' or ')}`); process.exit(2); }
  const CONCURRENCY = Number(arg('concurrency') || 1), CHUNK = Number(arg('book-chunk') || 40);
  if (!(CONCURRENCY >= 1 && CONCURRENCY <= 8)) { console.error('--concurrency 1 to 8'); process.exit(2); }
  const MAX = Number(arg('max-pages') || 200), DEADLINE = arg('deadline-min') ? Date.now() + Number(arg('deadline-min')) * 60_000 : Infinity;
  const floor5h = Number(arg('floor-5h') ?? 0.25);
  const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
  // Connected before the pool is chosen (v3#70): the stamp below goes to Mongo as well as to this box's file, and the
  // "no pool open" stamp is written before any book is read.
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  // The finish queue's stamp: this box's file, then the shared copy the quality lanes on every box read (agy-pools.mjs
  // THE STAMP IS IN TWO PLACES). A dry run stamps neither.
  const stamp = async (pages, books) => { if (APPLY && !FIRST_READ) await shareFinishQueue(db, writeFinishQueue('cli-translate-finish', { books, pages })); };
  const want = parseAgyHome(arg('agy-home'));
  let home = want.home ?? null;
  if (want.auto) {
    const pools = readPools();
    for (const p of pools) console.log(`pool ${poolName(p)}: ${p.reading ? `weekly ${(100 * p.reading.weekly).toFixed(1)}%, 5h ${p.reading.fiveHour == null ? '-' : (100 * p.reading.fiveHour).toFixed(1) + '%'}` : 'NO READING'}${p.busy ? `, busy (pid ${p.busy})` : ''}`);
    const pick = choosePool(pools, (r) => { const f = quotaFloor(toBuckets(r), { floor5h, lane: 'cli-translate' }); return { open: f.ok, why: f.why }; });
    // No pool open is not an empty queue: the stamp stays open (1 page = "work waits"), so the quality lanes keep yielding.
    if (!pick) { console.log('finish: no agy pool has its floor open; nothing read'); await stamp(1, null); await client.close(); return; }
    home = pick.home;
  } else if (home && !fs.existsSync(home)) { console.error(`--agy-home: ${home} does not exist`); await client.close(); process.exit(2); }
  const ENV = agyEnv(home), POOL = poolName({ home });
  const LEDGER = path.join(path.dirname(OUT), 'finish-ledger.jsonl'), WAITS = path.join(path.dirname(OUT), 'finish-gate-waits.json');
  const EMPTY = path.join(path.dirname(OUT), 'finish-empty-books.json');
  // A box that has never run this lane has no dirname(OUT) yet; the gate-waits write below crashed main's first run (#70).
  if (APPLY) fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const waits = fs.existsSync(WAITS) ? JSON.parse(fs.readFileSync(WAITS, 'utf8')) : {};
  const ledger = readFreshLedger(LEDGER);
  let empty = {};
  try { empty = fs.existsSync(EMPTY) ? JSON.parse(fs.readFileSync(EMPTY, 'utf8')) : {}; } catch { empty = {}; }
  const saveEmpty = () => { if (APPLY) { try { fs.writeFileSync(EMPTY, JSON.stringify(empty)); } catch { /* a cache never fails the run */ } } };
  const ONLY = arg('book') ? new Set(arg('book').split(',')) : null;
  const order = frameOrder((await db.collection('books').find(FIRST_READ ? FIRST_READ_TRANSLATE_BOOKS : FINISH_BOOKS,
    { projection: { id: 1, title: 1, publisher: 1, language: 1, visible: 1, image_source: 1, facing_translation: 1, translation_state: 1, updated_at: 1, 'pipeline_auto.status': 1, ...(FIRST_READ && { 'pipeline_auto.hold.reason': 1 }) } },
  ).toArray()).filter((b) => (!ONLY || ONLY.has(b.id)) && (!FINISH_ONLY || isFinishBook(b)))
    .map((b) => ({ ...b, lane: translateLaneForBook(b) }))
    .filter((b) => b.lane.channel === 'cli' && b.lane.engine === FINISH_ENGINE),
  // header: ORDER (#1765). Only the first-read frame reads the ranks.
  { firstRead: FIRST_READ, ranks: FIRST_READ ? await readQueueRanks(db) : null });
  const all = order.books;
  const tier1 = all.filter(isFinishBook).length;
  let books = all.filter((b) => ONLY || !emptySkip(b, empty[b.id]));
  if (FIRST_READ) console.log(`finish --frame=first-read (#380): books held ${FIRST_READ_HOLDS.join(', ')}; the hold stays; unchecked Flash-Lite pages are never translated here`);
  if (order.note) console.log(order.note);
  console.log(`finish: pool ${POOL}; ${all.length} ${FIRST_READ ? 'held first-read' : 'idle'} visible books on an agy row (${tier1} >= 80% translated${FIRST_READ ? '' : ', first'})${FINISH_ONLY ? ', --finish-only' : ''}; ${all.length - books.length} found empty by an earlier run and unchanged, skipped (#378); up to ${MAX} pages, ${CONCURRENCY} at a time, ${CHUNK} a chunk${APPLY ? '' : ', DRY RUN'}`);
  // The finish queue's stamp goes out at the START too (#378): a run the cron's timeout kills never reached the stamp
  // at its end, so from 2026-11-14 08:45 every quality lane read the queue as closed and kept no finish reserve.
  // (stamp() writes nothing in the first-read frame.)
  if (books.length) await stamp(1, tier1);
  let budget = MAX, bi = 0, stop = null;
  const tally = { written: 0, not_written: 0, chunks: 0, lite_waiting: 0, lite_released: 0, claimed_elsewhere: 0, gate_stamped: 0, gate_released: 0 };
  const rungs = rungTracker(db);
  const job = `cli-tr-finish-${new Date().toISOString().slice(0, 10)}`;
  // A re-read OCR is the exit from a translate-gate stamp (translate-gate-stamp.mjs REVERSIBLE): the stamps on pages
  // whose OCR was written since the last run (an hour of overlap; 7 days the first time) are judged again.
  {
    const CURSOR = path.join(path.dirname(OUT), 'finish-gate-release-at.json');
    let since = new Date(Date.now() - 7 * 86400e3);
    try { const t = Date.parse(JSON.parse(fs.readFileSync(CURSOR, 'utf8')).at); if (Number.isFinite(t)) since = new Date(t - 3600e3); } catch { /* first run */ }
    const startedAt = new Date();
    const rel = await releaseStaleGateStamps(db, { since, apply: APPLY, lane: FINISH_JOB, run: job });
    tally.gate_released = rel.released.length;
    if (APPLY) for (const id of rel.books) await recountBook(db, id, { reason: 'cli-translate-lane finish: translate-gate stamps judged again on re-read OCR (#378)' });
    // A released stamp re-opens pages: a book an earlier run found empty is looked at again in this run.
    if (rel.books.length) { for (const id of rel.books) delete empty[id]; books = all.filter((b) => ONLY || !emptySkip(b, empty[b.id])); }
    if (APPLY) { try { fs.writeFileSync(CURSOR, JSON.stringify({ at: startedAt.toISOString() })); } catch { /* the next run looks back 7 days */ } }
    if (rel.released.length || rel.restamped.length) console.log(`translate-gate stamps on re-read OCR: ${rel.released.length} released, ${rel.restamped.length} still refused (re-stamped)${APPLY ? '' : ', DRY RUN'}`);
  }
  // #8550: a lease per book across boxes, so this run and another finish lane (another box's cron, a job's driver) never
  // read the same book at once. Taken before the read, renewed with each chunk of the book, given back at the end.
  const HOLDER = holderId(process.env.JOB_NAME || job);
  const LEASE_MS = 60 * 60_000;
  // The next book with pages it can translate now (most books near the end of a frame have none: health-blocked,
  // ledgered, or waiting on a correction), found before /quota is read, so an empty book costs one query, not a call.
  const nextChunk = async () => {
    while (bi < books.length) {
      // The walk itself can take minutes: the deadline is checked per book, not only per chunk (#378).
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; return null; }
      const book = books[bi++];
      const open = await dropFacingLeaves(db, book, (await db.collection('pages').find(finishPages(book.id), { projection: { id: 1, page_number: 1 } }).sort({ page_number: 1 }).toArray()).filter((p) => !ledger.has(p.id)));
      if (!open.length) { empty[book.id] = { u: String(book.updated_at ?? ''), at: Date.now() }; continue; }
      delete empty[book.id];
      const lite = new Set((await gatePages(db, open)).filter(uncheckedLite).map((p) => p.id));
      if (lite.size && waits[book.id] == null) { waits[book.id] = Date.now(); if (APPLY) fs.writeFileSync(WAITS, JSON.stringify(waits)); }
      const split = gateSplit(open, lite, waits[book.id] ?? null, { releaseHours: FIRST_READ ? Infinity : GATE_RELEASE_HOURS });
      tally.lite_waiting += split.wait.length;
      const ready = new Set([...split.now, ...split.released]);
      let pages = open.filter((p) => ready.has(p.id));
      if (!pages.length) continue;
      // UN-TRANSLATABLE PAGES (#378, translate-gate-stamp.mjs): the reader's own pre-flight refusals in the next chunk
      // are recorded on the page (no body: nothing owed; looped or unreadable OCR: a repair item), so they leave the
      // book's denominator instead of being asked again every run. Then the book is recounted: it may finish here.
      const judged = await db.collection('pages').find({ id: { $in: pages.slice(0, CHUNK).map((p) => p.id) } }, { projection: GATE_PROJECTION }).toArray();
      const g = await stampGateRefusals(db, judged, { apply: APPLY, lane: FINISH_JOB, run: job });
      if (g.stamped.length) {
        tally.gate_stamped += g.stamped.length;
        const kinds = g.stamped.reduce((m, x) => ({ ...m, [x.reason]: (m[x.reason] || 0) + 1 }), {});
        console.log(`  ${book.id}: ${g.stamped.length} page(s) the translator refuses before any call, recorded (${JSON.stringify(kinds)})${APPLY ? '' : ', DRY RUN'}`);
        if (APPLY) { await rungs.before(book.id); await recountBook(db, book.id, { reason: 'cli-translate-lane finish: translate-gate stamps (#378)' }); await rungs.after(book.id); }
        const gone = new Set(g.stamped.map((x) => x.id));
        pages = pages.filter((p) => !gone.has(p.id));
        if (!pages.length) continue;
      }
      const claim = await claimBook(db, { bookId: book.id, holder: HOLDER, job: process.env.JOB_NAME || job, leaseMs: LEASE_MS });
      if (!claim.ok) {
        tally.claimed_elsewhere++;
        console.log(`  ${book.id}: being translated by ${claim.by?.job ?? 'another run'} on ${claim.by?.box ?? '?'} (lease to ${claim.by?.until?.toISOString?.() ?? '?'}); skipped`);
        continue;
      }
      if (claim.degraded) console.log(`  claim store unreachable (${claim.error}); reading ${book.id} unclaimed, apply's English-changed guard (#8638) still holds`);
      return { book, open, split, pages };
    }
    return null;
  };
  const worker = async () => {
    while (!stop) {
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      if (Date.now() >= DEADLINE) { stop ??= 'deadline'; break; }
      const c = await nextChunk();
      if (!c) { stop ??= 'queue empty'; break; }
      const { book, open, split } = c;
      const q = quotaFloor(quotaBuckets(readQuotaStdout(home)) ?? quotaBuckets(readQuotaStdout(home)), { floor5h, lane: 'cli-translate' });
      if (!q.ok) { stop ??= `quota floor: ${q.why}`; break; }
      if (budget <= 0) { stop ??= 'page budget spent'; break; }
      const take = c.pages.slice(0, Math.min(CHUNK, budget));
      budget -= take.length;
      const released = take.filter((p) => split.released.includes(p.id)).length;
      tally.lite_released += released;
      const note = released ? gateReleaseNote(waits[book.id], released) : null;
      const tag = CONCURRENCY > 1 ? `[${book.id.slice(-6)}] ` : '';
      const dir = path.join(OUT, book.id, String(Date.now()));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'page-ids.json');
      fs.writeFileSync(file, JSON.stringify(take.map((p) => p.id)));
      await rungs.before(book.id);
      console.log(`\n${tag}${book.id} ${String(book.title || '').slice(0, 40)} (${book.language}, ${Math.floor(100 * translatedShare(book))}% translated): ${take.length} of ${open.length} pages${split.wait.length ? `; ${split.wait.length} Flash-Lite page(s) wait on a correction` : ''}${note ? `; ${note}` : ''} (weekly ${(100 * q.weekly).toFixed(1)}%, 5h ${(100 * q.five_h).toFixed(1)}%)`);
      tally.chunks++;
      const read = await runAsync(readerArgs(book.lane, { ids: file, dir, job, ocrChecked: note ?? book.lane.row.adoption?.ocr_checked }), ENV, tag, FINISH_JOB);
      if (read === 3) { stop ??= 'usage limit'; break; }
      if (read !== 0) { console.log(`${tag}  reader exited ${read}: chunk skipped this run`); continue; }
      // PRODUCTION PAIRS (v3 #1381, scripts/lib/production-pairs.mjs; off unless production-pairs.json enables it): in the
      // first-read frame only (a new book's first English), the chunk's seeded paired pages are translated again by the
      // row's admitted challenger, kept and never applied here; the live apply below stamps the same pages.
      const pair = FIRST_READ
        ? await pairChunk({ db, fn: 'translation', book, ctx: { cell: book.lane.row.id, live: `${book.lane.row.id}:${book.lane.engine}` }, chunkIds: take.map((p) => p.id), root: ROOT, dir, job, apply: APPLY, env: ENV, spawn: (argv, env) => runAsync(argv, env, tag, FINISH_JOB), log: (m) => console.log(`${tag}${m}`), ocrChecked: note ?? book.lane.row.adoption?.ocr_checked, pagesOf: async () => (await db.collection('pages').find(finishPages(book.id), { projection: { _id: 0, id: 1, page_number: 1 } }).toArray()) })
        : { env: ENV };
      const reason = FIRST_READ
        ? `#380 first-read translation: row ${book.lane.row.id}, ${book.lane.engine} (adopted on ${book.lane.row.adoption?.sample ?? 'the row'}); visible book held ${book.pipeline_auto?.hold?.reason} (the hold stays); pages whose OCR is not an unchecked Flash-Lite draft`
        : `#8482 finish lane: row ${book.lane.row.id}, ${book.lane.engine} (adopted on ${book.lane.row.adoption?.sample ?? 'the row'}); idle visible book, closest to done first${note ? `; ${note}` : ''}`;
      const applied = await runAsync([path.join(HERE, 'cli-translate.mjs'), 'apply', `--out=${dir}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])], pair.env, tag, FINISH_JOB);
      if (!APPLY || applied !== 0) continue;
      await rungs.after(book.id);
      const left = new Set((await db.collection('pages').find({ id: { $in: take.map((p) => p.id) }, ...UNTRANSLATED }, { projection: { id: 1 } }).toArray()).map((p) => p.id));
      tally.written += take.length - left.size; tally.not_written += left.size;
      for (const p of take.filter((x) => left.has(x.id))) {
        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')); } catch { /* not read */ }
        fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, row: book.lane.row.id, exit: meta?.exit ?? null, error_class: meta?.error_class ?? (meta ? 'not_written' : 'not_read'), at: new Date().toISOString() }) + '\n');
        ledger.add(p.id);
      }
      console.log(`${tag}  ${JSON.stringify(tally)}`);
      // The rest of this book next, ahead of books further from done; only now, so no two workers hold one book.
      if (c.pages.length > take.length) books.splice(bi, 0, book);
    }
  };
  // The run's last lines, once, whether it ends or is killed (#378): the cron's `timeout 110m` sends SIGTERM, and a run
  // killed mid-chunk had printed no `books finished` line and written no stamp (every run from 2026-11-14 09:40).
  let ended = null;
  const end = () => (ended ??= (async () => {
    saveEmpty();
    try { await releaseClaims(db, HOLDER); } catch { /* the lease ends by itself in an hour */ }
    console.log(`\nfinish run ended (pool ${POOL}): ${stop ?? 'done'}; ${MAX - budget} page(s) taken; ${JSON.stringify(tally)}`);
    console.log(rungs.summary('cli-translate finish'));
    // The finish queue's stamp (header): open unless this run ran out of books with pages it could translate now.
    await stamp(stop === 'queue empty' ? 0 : Math.max(1, budget < MAX ? MAX - budget : 1), tier1);
  })());
  const onSignal = (sig) => {
    stop ??= `killed (${sig})`;
    for (const c of CHILDREN) c.kill('SIGTERM');
    end().finally(() => client.close().finally(() => process.exit(143)));
  };
  process.once('SIGTERM', onSignal); process.once('SIGINT', onSignal);
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await end();
  process.off('SIGTERM', onSignal); process.off('SIGINT', onSignal);
  await client.close();
}

async function main() {
  const mode = process.argv[2];
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  // #2182 step 2: stale and finish read on agy; they end here when infrastructure/engines.json says agy cannot run.
  if (mode === 'stale' || mode === 'finish') skipIfEngineUnavailable('agy', `cli-translate-lane ${mode}`);
  if (mode === 'stale') return staleMain(arg);
  if (mode === 'finish') return finishMain(arg);
  if (!['count', 'run'].includes(mode)) { console.error('usage: cli-translate-lane.mjs stale --stale-lane=L --row=R --out=DIR ... | count | run --out=DIR [--max-pages=60] [--engine=E] [--max-weekly-pct=70] [--agy-home=auto|default|DIR] [--apply]'); process.exit(2); }
  // A crontab written before v3 #1472 names the retired agy engine id. The flag only SELECTS the agy rows (each row now
  // names AGY_TRANSLATE_ENGINE, and the writer records the model that ran), so it selects them still, and says so.
  let ENGINE = arg('engine') || null;
  if (RETIRED_AGY_TRANSLATE_ENGINES.includes(ENGINE)) {
    console.log(`--engine=${ENGINE} is retired (v3 #1472: 3.8 Flash low was withdrawn 2026-12-01); selecting the agy rows, ${AGY_TRANSLATE_ENGINE}. Update the crontab.`);
    ENGINE = AGY_TRANSLATE_ENGINE;
  }
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  const LEDGER = arg('ledger') || (OUT ? path.join(path.dirname(OUT), 'cli-translate-ledger.jsonl') : null);
  if (mode === 'run') {
    if (!OUT) { console.error('run needs --out=DIR'); process.exit(2); }
    // #2182 step 2: a run for the agy rows ends before its quota gate when the file says agy cannot run.
    if (ENGINE === AGY_TRANSLATE_ENGINE) skipIfEngineUnavailable(ENGINE, 'cli-translate-lane run');
    // A cron spends the box account's subscription: the lane's quota gate (lane-quota.mjs, #7301) idles it at its
    // share of the week (70% for Opus) and opens it in the last stretch, when the quota would otherwise be lost: Opus
    // to 95% in the last 24 h (its `endOfWeek`, #7448), agy at the shared 90% in the last 48 h.
    // --max-weekly-pct overrides the registered share.
    const agy = ENGINE === AGY_TRANSLATE_ENGINE;
    const q = laneQuota(agy ? 'agy-flash-translate' : 'claude-opus-translate', { model: agy ? CLI_TRANSLATE_LANES[ENGINE].model : null, maxWeeklyPct: arg('max-weekly-pct') ?? null });
    if (!q.open) { console.log(`skip: lane ${q.lane} idles (${q.state}): ${q.why}`); return; }
    console.log(`quota: lane ${q.lane} ${q.state}: ${q.why}`);
  }
  // --agy-home (#7263): which agy login the agy readers spend; null = inherit the environment (as before the flag).
  let AGY_ENV = null;
  if (mode === 'run' && arg('agy-home')) {
    const want = parseAgyHome(arg('agy-home'));
    let home = want.home ?? null;
    if (want.auto) {
      const floor5h = Number(arg('floor-5h') ?? 0.25);
      const pools = readPools();
      for (const p of pools) console.log(`pool ${poolName(p)}: ${p.reading ? `weekly ${(100 * p.reading.weekly).toFixed(1)}%, 5h ${p.reading.fiveHour == null ? '-' : (100 * p.reading.fiveHour).toFixed(1) + '%'}` : 'NO READING'}${p.busy ? `, busy (pid ${p.busy})` : ''}`);
      const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
      const pick = choosePool(pools, (r) => { const f = quotaFloor(toBuckets(r), { floor5h, lane: 'cli-translate' }); return { open: f.ok, why: f.why }; });
      if (!pick) { console.log('skip: no agy pool has its floor open; nothing read'); return; }
      home = pick.home;
    } else if (home && !fs.existsSync(home)) { console.error(`--agy-home: ${home} does not exist`); process.exit(2); }
    AGY_ENV = agyEnv(home);
    console.log(`agy pool: ${poolName({ home })}`);
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const ledger = LEDGER ? readLedger(LEDGER) : new Set();

  const books = await heldBooks(db);
  const plan = [];
  for (const book of books) {
    const lane = translateLaneForBook(book);
    const pages = await dropFacingLeaves(db, book, await db.collection('pages').find({ book_id: book.id, ...UNTRANSLATED }, { projection: { id: 1, page_number: 1 } }).sort({ page_number: 1 }).toArray());
    plan.push({ book, lane, pages, open: pages.filter((p) => !ledger.has(p.id)) });
  }
  const tally = {};
  for (const r of plan) {
    const k = r.lane.channel === 'cli' ? `${r.lane.engine} (${r.lane.row.id})` : 'no longer cli: release';
    tally[k] ??= { books: 0, pages: 0, ledgered: 0, visible: 0 };
    tally[k].books++; tally[k].pages += r.open.length; tally[k].ledgered += r.pages.length - r.open.length; tally[k].visible += r.book.visible ? 1 : 0;
  }
  console.log(`books held for a CLI translation lane (${CLI_TRANSLATE_HOLD.reason}): ${books.length}`);
  for (const [k, t] of Object.entries(tally)) console.log(`  ${k.padEnd(48)} ${String(t.books).padStart(4)} books (${t.visible} visible) · ${String(t.pages).padStart(6)} pages to translate · ${t.ledgered} ledgered`);
  for (const r of plan.filter((x) => x.open.length === 0 && x.pages.length > 0)) console.log(`  stuck: ${r.book.id} ${String(r.book.title || '').slice(0, 50)} — ${r.pages.length} ledgered page(s) only; look at ${LEDGER ?? 'the ledger'}`);
  if (mode === 'count') { await client.close(); return; }

  const MAX = Number(arg('max-pages') || 60);
  const job = `cli-tr-${new Date().toISOString().slice(0, 10)}`;
  let budget = MAX;
  const gated = { books: 0, pages: 0 };
  const rungs = rungTracker(db);
  for (const r of plan) {
    const { book, lane } = r;
    const label = `${book.id} ${String(book.title || '').slice(0, 40)}`;
    if (lane.channel !== 'cli') {
      console.log(`\n${label}: its row is no longer a cli row; releasing to the Batch lanes`);
      if (APPLY) console.log(`  ${JSON.stringify(await releaseBook(db, book.id, { note: 'translation-routing-table no longer routes this book to a CLI lane', source: 'cli-translate-lane' }))}`);
      continue;
    }
    if (ENGINE && lane.engine !== ENGINE) continue;
    // #2182 step 2: a run with no --engine takes every CLI row; a row whose engine infrastructure/engines.json marks
    // unavailable is passed over (its books wait on that row; no other engine takes them)
    if (!ENGINE && engineUnavailable(lane.engine)) { console.log(`\n${label}: engine ${lane.engine} is unavailable in infrastructure/engines.json; the book waits on its row`); continue; }
    if (r.pages.length === 0) {
      console.log(`\n${label}: nothing left to translate; releasing`);
      if (APPLY) console.log(`  ${JSON.stringify(await releaseBook(db, book.id, { note: `every untranslated page written by the ${lane.engine} lane (#7075)`, source: 'cli-translate-lane' }))}`);
      continue;
    }
    if (budget <= 0 || r.open.length === 0) continue;
    const take = r.open.slice(0, budget);
    const gate = await gateBeforeRead(db, take, lane.row.adoption?.ocr_checked);
    if (!gate.ok) { gated.books++; gated.pages += take.length; continue; }
    budget -= take.length;
    const dir = path.join(OUT, book.id);
    fs.mkdirSync(dir, { recursive: true });
    const ids = path.join(dir, 'page-ids.json');
    fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
    console.log(`\n${label}: ${take.length} of ${r.open.length} pages on ${lane.engine} (row ${lane.row.id})`);
    await rungs.before(book.id);
    const read = run(readerArgs(lane, { ids, dir, job, ocrChecked: lane.row.adoption?.ocr_checked }), lane.engine !== 'claude-opus-5-5' && AGY_ENV ? AGY_ENV : process.env);
    if (read === 3) { console.log('usage limit reached: stopping; the next run resumes'); break; }
    if (read === 2) budget += take.length;   // refused before any call (its gate, or its arguments): nothing was read
    if (read !== 0) { console.log(`  reader exited ${read}: book skipped this run`); continue; }
    const reason = `#7075 CLI translation lane: row ${lane.row.id}, ${lane.engine} (adopted on ${lane.row.adoption.sample})`;
    const applied = run([path.join(HERE, 'cli-translate.mjs'), 'apply', `--out=${dir}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])]);
    if (!APPLY || applied !== 0) continue;
    await rungs.after(book.id);
    // What this run tried and could not write goes to the ledger, so it is not read again every run.
    const left = new Set((await db.collection('pages').find({ id: { $in: take.map((p) => p.id) }, ...UNTRANSLATED }, { projection: { id: 1 } }).toArray()).map((p) => p.id));
    for (const p of take.filter((x) => left.has(x.id))) {
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, `${p.id}.meta.json`), 'utf8')); } catch { /* not read */ }
      fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, engine: lane.engine, exit: meta?.exit ?? null, error_class: meta?.error_class ?? (meta ? 'not_written' : 'not_read'), at: new Date().toISOString() }) + '\n');
    }
    if (left.size) console.log(`  ${left.size} page(s) not written: ledgered, not retried`);
    const remaining = await db.collection('pages').countDocuments({ book_id: book.id, ...UNTRANSLATED });
    if (remaining === 0) console.log(`  released: ${JSON.stringify(await releaseBook(db, book.id, { note: `every untranslated page written by the ${lane.engine} lane (#7075)`, source: 'cli-translate-lane' }))}`);
  }
  if (gated.books) console.log(`\nOCR-first gate: ${gated.books} book(s), ${gated.pages} page(s) wait on a Flash-Lite transcription (the OCR correction lanes, cli-ocr-lane.mjs); none took budget`);
  console.log(rungs.summary(`cli-translate run${ENGINE ? ` ${ENGINE}` : ''}`));
  await client.close();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
