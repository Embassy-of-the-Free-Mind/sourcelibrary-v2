// PRIOR ART: scripts/workers/last-hour-lane.mjs `run` (the same shape: a worklist, a gate on one login's own week, book
// claims, one run id, a ledger of pages read and not written; it corrects OCR in the final hour and never translates).
// scripts/batch/cli-translate-lane.mjs `run` (translates the books held for a CLI lane, but only with the engine the row
// names, and it releases the hold). scripts/batch/reader-request-check.mjs (an Opus check before the write, of
// transcriptions). This is last-hour-lane's `translate` mode, in its own file because that one is full.
/**
 * Leftover-week translation (v3 #633, widened in #1950): books whose own translation reader (agy) is suspended,
 * translated by Opus on Claude allowance that would expire. Run as `last-hour-lane.mjs translate --login=DIR`;
 * scheduled by spare-lane.py.
 *
 * WHICH BOOKS. Visible books whose routing row carries `leftover` (translation-routing.mjs: a reader that passed a blind
 * cell test for that language), and that are either held with CLI_TRANSLATE_HOLD (#633) or under no hold at all (#1950);
 * a book under any other hold is never taken, nor an unheld one in a loop quarantine, failed, or needs_attention for any
 * reason but low OCR coverage (bookState). One scan per work; none whose work has another edition already readable in
 * English. The daily `build` (cron on main, 05:35 UTC) writes them to ops_reports `last-hour-worklist:latest`.translate,
 * fewest pages first, so books get finished.
 *
 * ANOTHER LANE ON THE SAME BOOK. Each chunk claims its book in book_claims (book-claims.mjs) before reading, as the CLI
 * translate lanes, english-repair and the orchestrator do, and the writer (cli-translate.mjs apply) refuses a page whose
 * English or OCR changed since the read, so a lane that does not claim still cannot be overwritten.
 *
 * WHICH PAGES. What the finish lane would translate (finishPages: no English, not refused; never a page that has English),
 * less facing-edition leaves, less pages whose transcription is an unchecked Flash-Lite draft, and less pages not written
 * in the language the reader was tested on (pageLanguage: English prefaces, Greek facing text, stored plate descriptions).
 *
 * WHEN. One login at a time, from LEFTOVER_FROM_H to LEFTOVER_TO_H hours before its week resets (the final hour is the
 * OCR runner's), and only while the week is under LEFTOVER_STOP_PCT: two points under 90%, so a poll up to 45 minutes
 * old does not carry a run into the last 10%, which is Derek's reserve (#1952). THE RESERVE HOURS (Derek, 2026-12-12):
 * in the last RESERVE_H (2) hours before the reset, when login-watch.mjs sees nobody on the login (a rise of the week
 * bar the lanes' own logged pages do not explain), the bar is RESERVE_STOP_PCT (99%); seen or unknown, it stays 88%.
 * Asked again before every chunk, and every chunk is logged as the lane's use after its read
 * (pages answered). A run that starts in those hours
 * has a slot of its own (slotOf). One run per account per SLOT_H hours
 * across every box (the slot row in ops_reports), one model call at a time, and not while the 5-hour window is at 70%
 * or more, so a person using the login keeps it. A run's size follows what is left of the week (PACE, paceRun: from
 * RUN_MAX_PAGES to RUN_PACE_MAX_PAGES, never more than PPP_SAFETY of the measured room below the stop); its outcome row
 * carries the pages per point it measured. STOP_FILE stops it with the OCR runner.
 *
 * CHECKED BEFORE WRITING. The first time the lane takes a book, it reads CHECK_N pages, one from each third, and Opus
 * judges them against the page image (route-judge-6740 judgePrompt) before anything of the book is written. A page the judge rejects for wrong text is not
 * written. If STOP_REJECTS are rejected, nothing of the book is written and the lane does not take it again: such a book
 * mostly has a bad transcription. Verdicts go to book_checks (method leftover-opus-check), with no warning to readers.
 *
 * THE TRANSLATE BRAKE (quality-gate.mjs) is not asked, as in every subscription CLI lane (#7387): it stops the paid API
 * lanes. This lane has its own cell test, the OCR-first page rule and the check above.
 *
 * WHAT IT NEVER DOES. It does not place, lift or change a hold, or `visible`. No paid API, no agy: the notes step at
 * apply is off (its default engine is agy), so these pages have no notes until scripts/batch/notes-step.mjs --book=ID.
 *
 * UNDO. scripts/maintenance/revert-run.mjs --run-id <run id> --apply (the run id itself: cli-translate.mjs adds no suffix).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { RESERVE_H, RESERVE_STOP_PCT, stopPct, readPersonCheck, noteLaneUse } from '../lib/login-watch.mjs';

export const LEFTOVER_STOP_PCT = 88;
export const LEFTOVER_FROM_H = 48;
export const LEFTOVER_TO_H = 1;
export const SLOT_H = 3;
export const RUN_MAX_PAGES = 150;   // the floor of a run's size (and the size before #1950's pace)
export const RUN_PACE_MAX_PAGES = 600;  // the ceiling: measured 150 pages in ~22 min on 12-11, so 600 fit RUN_MAX_MIN
export const PPP_DEFAULT = 35;  // pages per point of the week before any run is measured (12-11: 147/146/146 pages over 3-5 points)
export const PPP_SAFETY = 0.8;  // a run plans at most this share of what its estimate says is left below the stop
export const RUN_MAX_MIN = 165;
export const CHECK_N = 3;
export const STOP_REJECTS = 2;
export const CHECK_METHOD = 'leftover-opus-check';
const H = 3600e3;

// ── pure parts (tests/unit/leftover-translate.test.ts) ──

/**
 * May this login translate now? limits as last-hour-lane limitsOf(); check: login-watch.mjs personCheck (is a person on
 * the login). In the last RESERVE_H hours, with nobody on the login, the bar is RESERVE_STOP_PCT instead of
 * LEFTOVER_STOP_PCT (Derek, 2026-12-12, #1950). → { ok, why, stop }.
 */
export function leftoverGate(limits, { now = Date.now(), starting = true, sessionMax = 70, check = null } = {}) {
  if (!limits) return { ok: false, why: 'no fresh usage reading for this login' };
  const left = (Date.parse(limits.resets_at || '') - now) / H;
  if (!Number.isFinite(left)) return { ok: false, why: 'weekly reset time unknown' };
  if (left > LEFTOVER_FROM_H) return { ok: false, why: `${left.toFixed(1)} h to reset: not yet the last ${LEFTOVER_FROM_H} h` };
  if (left <= LEFTOVER_TO_H) return { ok: false, why: `${left.toFixed(1)} h to reset: the final hour is not this mode's` };
  if (limits.week == null) return { ok: false, why: 'week used unknown' };
  const stop = stopPct({ hoursLeft: left, check, normal: LEFTOVER_STOP_PCT });
  const res = left <= RESERVE_H ? ` (reserve hours: ${check?.why ?? 'no person check'})` : '';
  if (limits.week >= stop) return { ok: false, stop, why: `week ${limits.week}% >= ${stop}%${stop === LEFTOVER_STOP_PCT ? ' (the last 10% is reserved, #1952)' : ''}${res}` };
  if ((limits.session ?? 0) >= sessionMax) return { ok: false, stop, why: `5-hour window ${limits.session}% >= ${sessionMax}%${starting ? ': someone is using this login' : ''}` };
  return { ok: true, stop, why: `week ${limits.week}% under ${stop}%, ${left.toFixed(1)} h to reset${res}` };
}

/** Wait for a lane-free window instead of ending? Only in the reserve hours, between 88% and 99%, when the check is
 * `unknown` because a lane chunk is in its window (#2318 read 3: the loop ran days before the reset too). */
export function reserveWait(limits, check, now = Date.now()) {
  if (!limits || limits.week == null || !check?.lane_ran || check.state !== 'unknown') return false;
  const left = (Date.parse(limits.resets_at || '') - now) / H;
  return Number.isFinite(left) && left <= RESERVE_H && left > LEFTOVER_TO_H && limits.week >= LEFTOVER_STOP_PCT && limits.week < RESERVE_STOP_PCT;
}

/**
 * PACE (v3 #1950): how many pages this run may take, from what is left of the week. A login that came into its last 48
 * hours with most of its week unused cannot reach the stop at RUN_MAX_PAGES a slot, so the run takes enough to reach it
 * over the slots that are left (at least RUN_MAX_PAGES, at most RUN_PACE_MAX_PAGES). And never more than PPP_SAFETY of
 * what its own estimate says is left below LEFTOVER_STOP_PCT: the usage reading can be 45 minutes old, so the run's
 * size, not the reading, is what keeps it out of the last 10%. `ppp`: pages per point of the week (pppEstimate).
 * → { pages, slots, want, cap, why }.
 */
export function paceRun({ week, hoursLeft, ppp = null, stop = LEFTOVER_STOP_PCT }) {
  const room = Math.max(0, stop - week);
  const slots = Math.max(1, Math.floor((hoursLeft - LEFTOVER_TO_H) / SLOT_H));
  // an account with no measured run of its own keeps the floor: its pages per point are not known (#2317 read)
  const known = ppp != null, p = known ? ppp : PPP_DEFAULT;
  const want = Math.ceil((room * p) / slots);
  const cap = Math.floor(room * p * PPP_SAFETY);
  const pages = Math.max(0, Math.min(known ? Math.max(want, RUN_MAX_PAGES) : RUN_MAX_PAGES, RUN_PACE_MAX_PAGES, cap));
  return { pages, slots, want, cap, why: `${room} points to ${stop}% at ~${p} pages a point${known ? ' (this account, measured)' : ' (not measured on this account: the floor)'} over ${slots} slot(s): ${want} a slot wanted, ${cap} at most this run → ${pages}` };
}

/**
 * Pages taken since the usage reading was made: the run's marks ({ at, taken } at each chunk's start, the first
 * { at: start, taken: 0 }) after `checkedAt`. A run goes on only while this is under RUN_MAX_PAGES (FRESH_PAGES): the
 * reading the 88% bar is asked of must be no older than the last 150 pages, whatever the run's size.
 */
export const FRESH_PAGES = RUN_MAX_PAGES;
export function pagesSinceReading(marks, taken, checkedAt) {
  const t = +new Date(checkedAt);
  const before = marks.filter((m) => +new Date(m.at) <= t).map((m) => m.taken);
  return before.length ? taken - Math.max(...before) : taken;
}

/**
 * Pages per point of the week, measured on the lane's own runs (outcome rows' history, any account): each run's pages
 * written over the points its account moved while it ran (week_end - week_start, recorded since #1950), or for older
 * rows, between the same account's consecutive runs less than SLOT_H + 1 hours apart. Whole-account movement, so a person
 * using the login at the same time makes it LOWER, which errs toward smaller runs. Lower median of the last 12, else
 * `fallback` (null: not measured). Asked per account: plans and limits differ between logins (#2317 read).
 */
export function pppEstimate(histories, fallback = null) {
  const v = [];
  for (const hist of histories) {
    const h = [...(hist || [])].sort((a, b) => +new Date(a.at) - +new Date(b.at));
    h.forEach((r, i) => {
      let d = r.week_start != null && r.week_end != null ? r.week_end - r.week_start : null;
      if (d == null && i > 0 && h[i - 1].week_pct != null && r.week_pct != null && +new Date(r.at) - +new Date(h[i - 1].at) < (SLOT_H + 1) * H) d = r.week_pct - h[i - 1].week_pct;
      if (d != null && d >= 1 && r.written > 0) v.push({ at: +new Date(r.at), ppp: r.written / d });
    });
  }
  const last = v.sort((a, b) => a.at - b.at).slice(-12).map((x) => x.ppp).sort((a, b) => a - b);
  return last.length ? Math.round(last[Math.floor((last.length - 1) / 2)]) : fallback;
}

/** The 3-hour slot a run belongs to: one run per account per slot. A run that starts in the reserve hours has a slot of
 * its own, `reserve-<reset hour>` (as spare-lane.py's key), so a slot spent earlier does not leave the reserve unused. */
export const slotOf = (now = Date.now(), resetsAt = null) => {
  const r = Date.parse(resetsAt || '');
  if (Number.isFinite(r) && r - now <= RESERVE_H * H && r > now) return `reserve-${new Date(r + 30 * 60e3).toISOString().slice(0, 13)}`;
  return new Date(Math.floor(now / (SLOT_H * H)) * SLOT_H * H).toISOString().slice(0, 13);
};

/** One entry per work (the one with the most English already, then the most read), none whose work reads in English elsewhere. */
export function onePerWork(entries, readable = new Map()) {
  const skipped = { other_edition_readable: 0, second_scan: 0 }, seen = new Set(), books = [];
  const order = [...entries].sort((a, b) => (b.translated || 0) - (a.translated || 0) || (b.read_count || 0) - (a.read_count || 0) || String(a.book_id).localeCompare(String(b.book_id)));
  for (const e of order) {
    if (e.work_id && [...(readable.get(e.work_id) ?? [])].some((id) => id !== e.book_id)) { skipped.other_edition_readable++; continue; }
    if (e.work_id && seen.has(e.work_id)) { skipped.second_scan++; continue; }
    if (e.work_id) seen.add(e.work_id);
    books.push(e);
  }
  return { books: books.sort((a, b) => a.pages - b.pages || String(a.book_id).localeCompare(String(b.book_id))), skipped };
}

/** Is this judged page kept out? Wrong text the judge would not publish, or another leaf's text. */
export function rejected(v) {
  const d = v?.defects || [];
  return d.some((x) => x.class === 'I1') || (v?.accept === false && d.some((x) => x.severity === 'wrong_text'));
}

/**
 * The pages to check, out of a book's open pages ({ id, chars }) in page order: one from each third, by a hash of the
 * id, a page with a real body first choice. They are read and judged before the rest of the book is.
 */
export function checkDraw(pages, n = CHECK_N) {
  if (pages.length <= n) return [...pages];
  const h = (id) => createHash('sha256').update(`leftover-633|${id}`).digest('hex');
  const part = (k) => pages.slice(Math.floor((k * pages.length) / n), Math.floor(((k + 1) * pages.length) / n));
  return Array.from({ length: n }, (_, k) => part(k)).map((l) => [...l].sort((a, b) => ((b.chars >= 400) - (a.chars >= 400)) || h(a.id).localeCompare(h(b.id)))[0]);
}

/** May the check speak for the book? Every usable read judged, and enough of them that STOP_REJECTS could be reached. */
export const enoughChecked = ({ drawn, usable, judged }) => judged >= usable && judged >= Math.min(STOP_REJECTS, drawn);

/** One judge verdict as a recordPageVerdicts() page (the paired-arm-stored-english rule). */
export function checkRow({ page_id, verdict: v, ocr, text }) {
  const bad = (v.defects || []).filter((d) => d.severity === 'wrong_text' || d.severity === 'misleads');
  const wrongPage = (v.defects || []).some((d) => d.class === 'I1');
  return { page_id, note: `${rejected(v) ? 'not written: ' : ''}${String(v.reader_note || '')}`,
    outcome: bad.length || wrongPage ? 'serious' : (v.defects || []).length ? 'minor' : 'clean',
    page_verdict: wrongPage || bad.some((d) => d.severity === 'wrong_text') ? 'fix' : bad.length ? 'caveat' : 'show',
    verdict: v.accept ? 'accepted' : 'not accepted', ...(wrongPage ? { wrong_page: true } : {}),
    errors: bad.map((d) => ({ stage: 'translation', ...(d.class ? { class: d.class } : {}), problem: `${d.severity}: ${d.what ?? ''} «${String(d.quote ?? '').slice(0, 200)}»`.slice(0, 600) })),
    defects: v.defects || [], judged: { ocr, translation: text } };
}

/**
 * Pipeline states an UNHELD book is not taken in (v3 #1950): a translation loop quarantine, and a failed book (its
 * failure is not read here). `needs_attention` is taken only for the one reason that says nothing about the text there
 * is: "Very low OCR coverage" (most pages have no transcription yet; the ones that do are translated, after the check).
 */
export const UNHELD_SKIP_STATUS = Object.freeze(['loop_quarantine_hold', 'failed']);
export const ATTENTION_OK = /^Very low OCR coverage/;

/**
 * May the lane take this book, by its pipeline state? → { ok, kind: 'held'|'unheld', why }. `cliHoldReason`: the reason
 * of CLI_TRANSLATE_HOLD. A book held for the suspended CLI lane is taken (v3 #633); a book under ANY other hold never is
 * (no hold is lifted, placed or read past); an unheld book is taken unless its state is one of the above (v3 #1950).
 */
export function bookState(book, cliHoldReason, holdStatus = 'held') {
  const p = book?.pipeline_auto ?? {};
  if (p.hold) return p.hold.reason === cliHoldReason && p.status === holdStatus ? { ok: true, kind: 'held' } : { ok: false, why: `under another hold (${p.hold.reason ?? '?'})` };
  if (p.status === holdStatus) return { ok: false, why: 'status held with no hold record' };
  if (UNHELD_SKIP_STATUS.includes(p.status)) return { ok: false, why: `pipeline status ${p.status}` };
  if (p.status === 'needs_attention' && !ATTENTION_OK.test(String(p.error ?? p.attention_reason ?? ''))) return { ok: false, why: `needs_attention: ${String(p.error ?? p.attention_reason ?? '?').slice(0, 60)}` };
  return { ok: true, kind: 'unheld' };
}

/**
 * Function words that occur in one of these languages and not (commonly) in the others, so a count says which language
 * a transcription is written in. Shared words (et, est, de, in, non, qui, per, la) are left out on purpose.
 */
const WORDS = {
  latin: 'quod quae sed enim vel aut nec sunt ab quam hoc etiam atque autem eius esse sic tamen inter sive seu ac ita quia nam cum ad ex ut quoque ergo igitur sicut quibus eorum illa ille ipse',
  english: 'the and of to is that with which this was are be by from for his it were have not their they',
  french: 'le les des du une que dans pour sur pas au aux avec ce il sont cette leur nous par cela ces mais tout être été',
  german: 'der die das und ist nicht mit ein eine zu den dem sich auf von dass wird auch',
  italian: 'il della che di nel delle gli sono una del alla questo come',
  // not translated by the lane: here so a Danish or Dutch page in a book labelled German is not read as German (#2322 read)
  danish: 'og af paa på ikke hvad hvor eller efter samt meget hans hendes deres blev udi vore skulle kunde',
  dutch: 'het een van zijn niet ook wordt hij uit wat deze dit maar geen hebben werd naar zoo zij',
};
const WORD_SETS = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));

/**
 * The language a page's transcription is written in, or null when there is too little running text to say (#1950: the
 * `language` label is the book's, and a "Latin" book holds English prefaces, Greek facing text, and stored descriptions
 * of plates written in English). Greek by script (half the letters or more); the others by WORDS, the winner needing at
 * least 3 hits and twice the runner-up.
 */
export function pageLanguage(text) {
  const t = String(text || '').replace(/<[^>]*>/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters && (t.match(/[Ͱ-Ͽἀ-῿]/g) || []).length / letters >= 0.5) return 'greek';
  const n = Object.fromEntries(Object.keys(WORD_SETS).map((k) => [k, 0]));
  for (const w of t.toLowerCase().normalize('NFC').replace(/ſ/g, 's').match(/\p{L}+/gu) || []) for (const k in WORD_SETS) if (WORD_SETS[k].has(w)) n[k]++;
  const [[a, x], [, y]] = Object.entries(n).sort((p, q) => q[1] - p[1]);
  return x >= 3 && x >= 2 * y ? a : null;
}

/** The language the row's reader was tested on, from the book's first language label ('Latin; Greek' → 'latin'). */
export const rowLanguage = (book) => String(book?.language || '').toLowerCase().match(/\p{L}+/u)?.[0] ?? null;

// ── data ──

const holdConsts = async () => {
  const { CLI_TRANSLATE_HOLD } = await import('../lib/translation-routing.mjs');
  const { HOLD_STATUS } = await import('../lib/pipeline-hold.mjs');
  return { reason: CLI_TRANSLATE_HOLD.reason, status: HOLD_STATUS };
};
/** The Mongo side of bookState(): visible books held for the CLI lane, or with no hold at all. */
const CANDIDATES = async () => {
  const { reason, status } = await holdConsts();
  return { visible: true, pages_count: { $gt: 0 }, $or: [
    { 'pipeline_auto.status': status, 'pipeline_auto.hold.reason': reason },
    { 'pipeline_auto.hold': null, 'pipeline_auto.status': { $nin: [status, ...UNHELD_SKIP_STATUS] } },
  ] };
};
const BOOK = { _id: 0, id: 1, title: 1, publisher: 1, language: 1, visible: 1, image_source: 1, facing_translation: 1, work_id: 1, read_count: 1, human_read_count: 1, pages_translated: 1, needs_splitting: 1, split_completed: 1, pipeline_auto: 1 };

/** The book's `leftover` reader, or null: hidden, under another hold or state (bookState), unsplit, or a row with no
 * tested reader. Asked at the build, before each chunk's read and again before its write. */
async function leftoverBook(db, bookId) {
  const { translateLaneForBook } = await import('../lib/translate-core.mjs');
  const { isUnsplitSpread } = await import('../lib/pipeline-hold.mjs');
  const { reason, status } = await holdConsts();
  const book = await db.collection('books').findOne({ id: bookId, ...(await CANDIDATES()) }, { projection: BOOK });
  if (!book || isUnsplitSpread(book)) return null;
  const st = bookState(book, reason, status);
  if (!st.ok) return null;
  const row = translateLaneForBook(book).row;
  return row?.leftover ? { book, row, leftover: row.leftover, kind: st.kind } : null;
}

/**
 * Of `books`, the ids with at least one page the finish lane would translate whose transcription is not a Flash-Lite
 * draft (or was edited by a person): a cheap first pass over thousands of unheld books, so openPages() runs only on
 * the few hundred that can have work. openPages() is still the rule.
 */
async function withOpenPages(db, ids) {
  const { finishPages } = await import('../batch/cli-translate-lane.mjs');
  const out = new Set();
  for (let i = 0; i < ids.length; i += 300) {
    const agg = await db.collection('pages').aggregate([
      { $match: { ...finishPages({ $in: ids.slice(i, i + 300) }), $nor: [{ 'ocr.model': /flash-lite/i, 'ocr.edited_by': null, 'ocr.source': { $ne: 'manual' } }] } },
      { $group: { _id: '$book_id' } },
    ], { allowDiskUse: true }).toArray();
    for (const r of agg) out.add(r._id);
  }
  return out;
}

/** The pages of one book this mode may translate now, in page order (header: WHICH PAGES). */
async function openPages(db, book, reads) {
  const { finishPages, dropFacingLeaves, gatePages } = await import('../batch/cli-translate-lane.mjs');
  const { uncheckedLite } = await import('../lib/ocr-first-gate.mjs');
  const want = rowLanguage(book);
  const found = (await db.collection('pages').find(finishPages(book.id), { projection: { _id: 0, id: 1, page_number: 1, 'ocr.updated_at': 1, 'ocr.data': 1 } }).sort({ page_number: 1 }).toArray())
    // only a page written in the language the reader was tested on (#1950; pageLanguage)
    .filter((p) => pageLanguage(p.ocr?.data) === want)
    .map(({ ocr, ...p }) => ({ ...p, ocr: { updated_at: ocr?.updated_at }, chars: String(ocr?.data ?? '').length }));
  const pages = await dropFacingLeaves(db, book, found);
  if (!pages.length) return [];
  const lite = new Set((await gatePages(db, pages)).filter(uncheckedLite).map((p) => p.id));
  // a page read here and not written waits until its transcription is replaced
  const tried = new Map((await db.collection(reads).find({ book_id: book.id, kind: 'translate' }, { projection: { page_id: 1, at: 1 } }).toArray()).map((r) => [r.page_id, +r.at]));
  return pages.filter((p) => !lite.has(p.id) && !(tried.has(p.id) && !(+(p.ocr?.updated_at ?? 0) > tried.get(p.id))));
}

/** The worklist's `translate` part (called by last-hour-lane build; no model call). */
export async function buildTranslate(db, { reads }) {
  const { translateLaneForBook } = await import('../lib/translate-core.mjs');
  const { reason, status } = await holdConsts();
  // every visible book held for the CLI lane or unheld, on a row with a tested leftover reader, in an allowed state
  const all = (await db.collection('books').find(await CANDIDATES(), { projection: BOOK }).toArray())
    .filter((b) => translateLaneForBook(b).row?.leftover && bookState(b, reason, status).ok);
  const open = await withOpenPages(db, all.map((b) => b.id));
  const skipped = { no_page_ready: all.length - open.size, no_tested_reader: 0, stopped: 0 };
  const entries = [];
  for (const b of all.filter((x) => open.has(x.id))) {
    const lb = await leftoverBook(db, b.id);
    if (!lb) { skipped.no_tested_reader++; continue; }
    if (await db.collection('book_checks').findOne({ book_id: b.id, method_id: CHECK_METHOD, 'frame.lane_stopped': true }, { projection: { _id: 1 } })) { skipped.stopped++; continue; }
    const pages = (await openPages(db, b, reads)).length;
    if (!pages) { skipped.no_page_ready++; continue; }
    entries.push({ book_id: b.id, row: lb.row.id, engine: lb.leftover.engine, kind: lb.kind, lang: String(b.language || '').slice(0, 40), pages, translated: b.pages_translated ?? 0, read_count: b.human_read_count ?? b.read_count ?? 0, work_id: b.work_id ?? null, title: String(b.title || '').slice(0, 120) });
  }
  const works = entries.map((e) => e.work_id).filter(Boolean), readable = new Map();
  for (let i = 0; i < works.length; i += 1000) {
    for (const b of await db.collection('books').find({ work_id: { $in: works.slice(i, i + 1000) }, visible: true, 'translation_state.rung': { $in: ['readable', 'complete'] } }, { projection: { _id: 0, id: 1, work_id: 1 } }).toArray()) readable.set(b.work_id, (readable.get(b.work_id) ?? new Set()).add(b.id));
  }
  const one = onePerWork(entries, readable);
  const by = (k) => one.books.filter((e) => e.kind === k);
  return { issue: 633, widened: 1950, candidates: all.length, held: by('held').length, unheld: by('unheld').length,
    pages_held: by('held').reduce((n, e) => n + e.pages, 0), pages_unheld: by('unheld').reduce((n, e) => n + e.pages, 0),
    books: one.books, pages: one.books.reduce((n, e) => n + e.pages, 0), skipped: { ...skipped, ...one.skipped } };
}

// ── the check ──

/** Judge reads against their page images. → { verdicts: [{ page_id, verdict, ocr, text, model }], limit }. */
async function judgeReads(db, reads, { env, dir, lang }) {
  const { judgePrompt, parseVerdict } = await import('../eval/route-judge-6740/judge.mjs');
  const { claudeCall, CLAUDE_USAGE_LIMIT } = await import('../lib/claude-cli.mjs');
  const { getPageSource } = await import('../lib/page-image-url.mjs');
  const verdicts = []; let limit = false;
  for (const r of reads) {
    const page = await db.collection('pages').findOne({ id: r.page_id }, { projection: { _id: 0, id: 1, ocr: 1, photo: 1, archived_photo: 1, enhanced_photo: 1, cropped_photo: 1, split_from_spread: 1, photo_original: 1 } });
    const ocr = page?.ocr?.data ?? '';
    for (let t = 0; t < 2 && !limit; t++) {
      const ws = fs.mkdtempSync(path.join(dir, 'ws-'));
      try {
        const img = await fetch(getPageSource(page));
        if (!img.ok) throw new Error(`image HTTP ${img.status}`);
        fs.writeFileSync(path.join(ws, 'page.jpg'), Buffer.from(await img.arrayBuffer()));
        const c = await claudeCall(judgePrompt({ task: 'translation', lang, source: ocr, text: r.text }, 'the file ./page.jpg in your working directory (open it with Read before you answer)'),
          { model: 'opus', tools: ['Read'], cwd: ws, addDirs: [ws], timeoutMs: 600_000, label: `leftover-check:${r.page_id}`, env });
        if (!c.ok && CLAUDE_USAGE_LIMIT.test(c.error || '')) { limit = true; break; }
        const verdict = c.ok ? parseVerdict(c.text) : null;
        fs.appendFileSync(path.join(dir, 'verdicts.jsonl'), JSON.stringify({ page_id: r.page_id, verdict, model: c.model, error: c.error, usage: c.usage }) + '\n');
        if (verdict) { verdicts.push({ page_id: r.page_id, verdict, ocr, text: r.text, model: c.model }); break; }
      } catch (e) { fs.appendFileSync(path.join(dir, 'verdicts.jsonl'), JSON.stringify({ page_id: r.page_id, verdict: null, error: String(e.message) }) + '\n'); }
      finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
    if (limit) break;
  }
  return { verdicts, limit };
}

// ── run ──

/** One run on one login. `h`: last-hour-lane's helpers ({ readPoll, limitsOf, loginEmail, spawnP, WORKLIST_ID, OUTCOME_PREFIX, STOP_FILE, READS, CHUNK_PAGES }). */
export async function runTranslate(db, { dir, until = null, dry = false, maxPages = null, onlyBook = null, out = null }, h) {
  const email = h.loginEmail(dir);
  if (!email) { console.error(`${dir}: no signed-in Claude login there`); process.exitCode = 2; return; }
  const say = (s) => console.log(`${new Date().toISOString().slice(0, 16)}Z leftover-translate ${email}: ${s}`);
  let lim = h.limitsOf(await h.readPoll(db), email);
  let check = await readPersonCheck(db, email).catch((err) => ({ state: 'unknown', why: `person check failed: ${err.message}` }));
  const g = leftoverGate(lim, { check });
  if (!g.ok) { say(`not started: ${g.why}`); if (!dry) return; say('DRY RUN goes on to show what it would read'); }
  if (fs.existsSync(h.STOP_FILE)) { say(`not started: STOP file ${h.STOP_FILE}`); return; }
  const wl = (await db.collection('ops_reports').findOne({ _id: h.WORKLIST_ID }, { projection: { translate: 1, built_at: 1 } }));
  const list = (wl?.translate?.books ?? []).filter((e) => !onlyBook || e.book_id === onlyBook);
  if (!list.length) { say('not started: no book on the worklist has a page ready'); return; }

  // PACE: the run's size from what is left of the week (paceRun), unless --max-pages names it
  const own = await db.collection('ops_reports').findOne({ _id: `${h.OUTCOME_PREFIX}translate:${email}` }, { projection: { history: 1 } });
  const ppp = pppEstimate([own?.history ?? []]), weekStart = lim?.week ?? null;
  const pace = paceRun({ week: weekStart ?? LEFTOVER_STOP_PCT, hoursLeft: (Date.parse(lim?.resets_at || '') - Date.now()) / H || 0, ppp, stop: g.stop ?? LEFTOVER_STOP_PCT });
  if (maxPages == null) maxPages = pace.pages;
  say(`pace: ${pace.why}${maxPages !== pace.pages ? `; --max-pages=${maxPages} given` : ''}`);
  if (maxPages <= 0) { say('not started: nothing left below the stop by the run\'s own estimate'); if (!dry) return; maxPages = RUN_MAX_PAGES; }
  const now = Date.now(), box = (process.env.BOX_NAME || os.hostname()).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const end = Math.min(...[now + RUN_MAX_MIN * 60e3, Date.parse(until || ''), Date.parse(lim?.resets_at || '') - LEFTOVER_TO_H * H].filter(Number.isFinite));
  const runId = `leftover-translate-${new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${box}-${email.split('@')[0].replace(/[^a-z0-9]+/g, '')}`;
  const base = out || path.join(process.env.LAST_HOUR_BASE || '/mnt/HC_Volume_105839809/jobs/last-hour-lane', runId);
  if (!dry) {
    const key = `${h.OUTCOME_PREFIX}claim:translate:${email}`, slot = slotOf(now, lim?.resets_at);
    // a run of an earlier slot that is still going (its claim newer than RUN_MAX_MIN, no outcome row for it yet) keeps the
    // account: the reserve slot never puts a second run beside it
    const prev = await db.collection('ops_reports').findOne({ _id: key });
    if (prev && prev.slot !== slot && now - +new Date(prev.at) < RUN_MAX_MIN * 60e3) {
      const o = await db.collection('ops_reports').findOne({ _id: `${h.OUTCOME_PREFIX}translate:${email}` }, { projection: { 'last.run_id': 1 } });
      if (o?.last?.run_id !== prev.run_id) { say(`not started: run ${prev.run_id} (slot ${prev.slot}) is still going on this account`); return; }
    }
    try { await db.collection('ops_reports').updateOne({ _id: key, slot: { $ne: slot } }, { $set: { slot, host: os.hostname(), run_id: runId, at: new Date() } }, { upsert: true }); }
    catch (e) { if (e?.code !== 11000) throw e; say(`not started: this account's ${SLOT_H}-hour slot ${slot} is already taken`); return; }
    fs.mkdirSync(base, { recursive: true });
  }
  say(`${dry ? 'DRY RUN ' : ''}run ${runId}: ${g.why}; until ${new Date(end).toISOString().slice(0, 16)}Z; at most ${maxPages} pages; ${list.length} books on the worklist; out ${base}`);

  const { CLI_TRANSLATE_LANES } = await import('../lib/translation-routing.mjs');
  const { claimBook, releaseAll } = await import('../lib/book-claims.mjs');
  const { claudeSubscriptionEnv } = await import('../lib/claude-cli-env.mjs');
  const { recordPageVerdicts, readMethod } = await import('../lib/book-checks.mjs');
  const holder = `${os.hostname()}:${runId}`;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.resolve(dir), CLI_RUN_ID: runId, JOB_NAME: runId, CLI_JOB_NAME: 'leftover-translate-633', CANDIDATE_READS: process.env.CANDIDATE_READS ?? 'on', NOTES_STEP: 'off' };
  if (path.resolve(dir) === path.join(os.homedir(), '.claude')) delete env.CLAUDE_CONFIG_DIR;
  const judgeEnv = claudeSubscriptionEnv(env);
  const t = { read: 0, written: 0, rejected: 0, checked: 0, books_stopped: [], books: [] };
  let why = null, taken = 0, failed = 0;
  /** Why the run must end now, or null. */
  const marks = [{ at: new Date(), taken: 0 }];
  const over = async () => {
    if (fs.existsSync(h.STOP_FILE)) return `STOP file ${h.STOP_FILE}`;
    if (Date.now() >= end - 60e3) return 'deadline';
    if (taken >= maxPages) return `${maxPages} pages taken`;
    const l = h.limitsOf(await h.readPoll(db), email);
    if (l) lim = l;
    check = await readPersonCheck(db, email).catch((err) => ({ state: 'unknown', why: `person check failed: ${err.message}` }));
    let gg = leftoverGate(l, { starting: false, check });
    // in the reserve hours, past 88%: the run's own chunks hide light use, so it waits for a lane-free window (about
    // 40 min after its last chunk) and asks again, rather than spending the reserve on a guess (login-watch.mjs)
    while (!gg.ok && !dry && reserveWait(lim, check) && Date.now() < end - 6 * 60e3 && !fs.existsSync(h.STOP_FILE)) {
      say(`reserve: ${check.why}; waiting 5 min for a lane-free window`);
      await new Promise((r) => setTimeout(r, 5 * 60e3));
      const l2 = h.limitsOf(await h.readPoll(db), email);
      if (l2) lim = l2;
      check = await readPersonCheck(db, email).catch((err) => ({ state: 'unknown', why: `person check failed: ${err.message}` }));
      gg = leftoverGate(l2, { starting: false, check });
    }
    if (!gg.ok && !dry) return gg.why;
    // the 88% bar is only as good as its reading: no more than FRESH_PAGES taken since it was made (polled every 5 min)
    const since = l ? pagesSinceReading(marks, taken, l.checked_at) : taken;
    if (!dry && since >= FRESH_PAGES) return `${since} pages taken since the last usage reading (${l?.checked_at ?? 'none'})`;
    marks.push({ at: new Date(), taken });
    return null;
  };
  try {
    for (const e of list) {
      if ((why = await over())) break;
      const first = await leftoverBook(db, e.book_id);
      if (!first) { say(`${e.book_id}: now hidden, under another hold or state, or no tested reader; skipped`); continue; }
      const prior = await db.collection('book_checks').find({ book_id: e.book_id, method_id: CHECK_METHOD }, { projection: { 'frame.lane_stopped': 1 } }).toArray();
      if (prior.some((p) => p.frame?.lane_stopped)) continue;
      let checked = prior.length > 0;
      const pages = await openPages(db, first.book, h.READS);
      if (!pages.length) continue;
      if (dry) { const n = Math.min(pages.length, maxPages - taken); taken += n; say(`  would read ${n} of ${pages.length} pages of ${e.book_id} (p.${pages[0].page_number} first) with ${first.leftover.engine}, ${first.leftover.per_call} a call${checked ? '' : `; ${Math.min(CHECK_N, n)} checked first`}: ${e.title}`); continue; }
      let book = { pages: 0, written: 0 };
      // the check pages are the first chunk by themselves, then the rest in page order
      const probe = checked ? [] : checkDraw(pages), ids = new Set(probe.map((p) => p.id));
      const queue = [...probe, ...pages.filter((p) => !ids.has(p.id))];
      for (let i = 0; i < queue.length;) {
        if ((why = await over())) break;
        const claim = await claimBook(db, { bookId: e.book_id, holder, job: runId, leaseMs: 90 * 60e3 });
        if (!claim.ok) { say(`${e.book_id}: being translated elsewhere; skipped`); break; }
        const chunk = queue.slice(i, i + (checked ? Math.min(h.CHUNK_PAGES, maxPages - taken) : probe.length)); i += chunk.length; taken += chunk.length; book.pages += chunk.length;
        const cdir = path.join(base, e.book_id, `${checked ? 'chunk' : 'check'}-${chunk[0].page_number}`), reads = path.join(cdir, 'reads'), log = path.join(cdir, 'run.log');
        fs.mkdirSync(reads, { recursive: true });
        fs.writeFileSync(path.join(cdir, 'page-ids.json'), JSON.stringify(chunk.map((p) => p.id)));
        const rc = await h.spawnP('node', ['--no-warnings', 'scripts/batch/claude-translate.mjs', 'read', `--model=${CLI_TRANSLATE_LANES[first.leftover.engine].model}`, `--per-call=${first.leftover.per_call}`, `--page-ids-file=${path.join(cdir, 'page-ids.json')}`, `--out=${reads}`, '--job=leftover-translate-633'], { env, log });
        const metas = fs.readdirSync(reads).filter((f) => f.endsWith('.meta.json')).map((f) => JSON.parse(fs.readFileSync(path.join(reads, f), 'utf8')));
        const usable = metas.filter((m) => m.exit === 0 && !m.error_class).map((m) => ({ page_id: m.page_id, text: fs.readFileSync(path.join(reads, `${m.page_id}.txt`), 'utf8').trim() })).map((m) => ({ ...m, chars: m.text.length })).filter((m) => m.chars > 5);
        t.read += usable.length;
        // the pages actually read are logged as the lane's own use, so the person check does not count them as a person's;
        // only pages read, never pages sent, so a failed call cannot hide a person (login-watch.mjs; #2318 read)
        await noteLaneUse(db, email, { pages: usable.length, ppp, lane: 'leftover-translate', runId }).catch((err) => say(`lane use not logged: ${err.message}`));
        // Nothing usable in a whole chunk is the login or the reader, not the pages (an expired sign-in fails every page
        // and still exits 0). Leave the book; twice running ends the run.
        if (!usable.length) {
          failed++;
          why = rc === 3 ? 'usage limit reached' : failed >= 2 ? `two chunks running gave no usable read (exit ${rc}; ${log})` : null;
          say(`${e.book_id}: no usable read in ${chunk.length} pages (exit ${rc}; ${log}); nothing written`);
          break;
        }
        let verdicts = [], bad = new Set();
        if (!checked) {
          const j = await judgeReads(db, usable, { env: judgeEnv, dir: cdir, lang: first.book.language });
          verdicts = j.verdicts;
          // not every drawn page judged: nothing is written. The reads are kept (candidate-reads), so a later run pays only the check.
          if (j.limit) { why = 'usage limit reached during the check; that chunk is not written'; break; }
          if (!enoughChecked({ drawn: chunk.length, usable: usable.length, judged: verdicts.length })) { say(`${e.book_id}: ${verdicts.length} of ${chunk.length} drawn pages read and judged; nothing written, a later run tries again`); break; }
          checked = true; t.checked += verdicts.length;
          bad = new Set(verdicts.filter((v) => rejected(v.verdict)).map((v) => v.page_id)); t.rejected += bad.size;
        }
        const stopBook = bad.size >= STOP_REJECTS;
        // still visible, and held for this lane or unheld? re-checked before the write, as before the read
        const still = stopBook ? null : await leftoverBook(db, e.book_id);
        if (bad.size) { const aside = path.join(cdir, 'rejected'); fs.mkdirSync(aside, { recursive: true }); for (const id of bad) for (const x of ['.txt', '.meta.json']) fs.renameSync(path.join(reads, id + x), path.join(aside, id + x)); }
        let arc = null;
        if (still) {
          arc = await h.spawnP('node', ['--no-warnings', 'scripts/batch/cli-translate.mjs', 'apply', `--out=${reads}`,
            `--reason=v3 #633/#1950 leftover week: row ${first.row.id}, whose own reader is suspended (${still.kind === 'held' ? 'book held for it; the hold stays' : 'book not held'}); ${first.leftover.engine} at ${first.leftover.per_call} a call passed the cell test ${first.leftover.sample}`, '--apply'], { env, log });
        } else if (!stopBook) say(`${e.book_id}: hold, state or visibility changed during the read; not written`);
        const wrote = new Set((await db.collection('page_revisions').find({ run_id: runId, field: 'translation', page_id: { $in: chunk.map((p) => p.id) } }, { projection: { _id: 0, page_id: 1 } }).toArray()).map((r) => r.page_id));
        t.written += wrote.size; book.written += wrote.size;
        if (verdicts.length) {
          const r = await recordPageVerdicts(db, { method_id: CHECK_METHOD, method_version: readMethod(CHECK_METHOD).version, run_id: runId, checked_at: new Date(), selection: 'random', stages: ['translation'],
            reader: { kind: 'model', model: verdicts[0].model ?? 'claude -p --model opus', image_opened: true }, evidence_path: `box:${os.hostname()}:${cdir}/verdicts.jsonl`, reader_warning: false,
            note: `Leftover-week Opus translation, checked before writing: ${bad.size} of ${verdicts.length} not written${stopBook ? '; the book was stopped' : ''}`,
            frame: { lane: 'leftover-translate-633', row: first.row.id, engine: first.leftover.engine, lane_stopped: stopBook }, verdicts: verdicts.map(checkRow) });
          for (const f of r.failed) say(`${e.book_id}: check not recorded: ${f.error}`);
          if (stopBook && r.failed.length) why = 'a stopped book could not be recorded';
        }
        if (stopBook) { t.books_stopped.push(e.book_id); say(`${e.book_id}: ${bad.size} of ${verdicts.length} checked pages had wrong text; nothing written, book left for an OCR repair: ${e.title}`); break; }
        // an apply that says it worked and wrote none of several good reads is a fault, not the pages': do not shelve them
        if (arc === 0 && !wrote.size && usable.length - bad.size >= 2) {
          failed++;
          if (failed >= 2) why = `two chunks running were read and none of their pages written (${log})`;
          say(`${e.book_id}: ${usable.length - bad.size} good reads and no page written (${log}); book left for now`);
          break;
        }
        failed = 0;
        // a read the writer refused is not read again until its transcription changes; a crashed apply records nothing
        if (arc === 0) {
          const shelf = chunk.filter((p) => (bad.has(p.id) || metas.some((m) => m.page_id === p.id)) && !wrote.has(p.id));
          if (shelf.length) await db.collection(h.READS).bulkWrite(shelf.map((p) => ({ updateOne: { filter: { _id: `translate:${p.id}` }, update: { $set: { kind: 'translate', page_id: p.id, book_id: e.book_id, run_id: runId, at: new Date() } }, upsert: true } })), { ordered: false });
        } else if (arc != null) say(`${e.book_id}: apply exited ${arc} (${log})`);
        say(`${e.book_id} p.${chunk[0].page_number}-${chunk.at(-1).page_number}: ${wrote.size} of ${chunk.length} written${verdicts.length ? `, ${verdicts.length} checked, ${bad.size} rejected` : ''}`);
        if (rc === 3) { why = 'usage limit reached'; break; }
        if (why || !still) break;
      }
      if (book.pages) t.books.push({ book_id: e.book_id, ...book });
      if (why) break;
    }
  } finally { if (!dry) await releaseAll(db, holder).catch(() => {}); }
  // pages per point: this run's pages over the points its account moved (whole account: rough, and low if a person used it)
  // the week at the end from a reading made after the run's last page (the poll runs every 5 min; wait up to 8), so the
  // run's pages are all inside the points it moved (#2317 read: an older reading overstates pages per point)
  let fresh = false;
  if (!dry && t.written) {
    const stopAt = Date.now();
    for (let k = 0; k < 16 && !fresh; k++) {
      const l = h.limitsOf(await h.readPoll(db), email);
      if (l && +new Date(l.checked_at) > stopAt) { lim = l; fresh = true; } else await new Promise((r) => setTimeout(r, 30e3));
    }
  }
  const weekEnd = lim?.week ?? null, moved = fresh && weekStart != null && weekEnd != null ? weekEnd - weekStart : null;
  const pppRun = moved >= 1 && t.written ? Math.round(t.written / moved) : null;
  const line = `leftover-translate ${email}: ${t.written} pages written in ${t.books.length} books, ${t.read} read, ${t.checked} checked, ${t.rejected} rejected, ${t.books_stopped.length} books stopped (run ${runId}); ended: ${why ?? 'worklist done'}; week ${weekStart ?? '?'}% → ${weekEnd ?? '?'}%; pages per point ${pppRun ?? `n/a (moved ${moved ?? 'unknown: no reading after the run'})`} this run, ${ppp ?? 'not yet measured'} planned; size ${maxPages}`;
  console.log(line);
  if (dry) return;
  const rec = { at: new Date(), email, week_pct: weekEnd, week_start: weekStart, week_end: weekEnd, ppp_run: pppRun, ppp_planned: ppp, max_pages: maxPages, pace: pace.why, stop_pct: g.stop ?? LEFTOVER_STOP_PCT, person_check: check ? { state: check.state, why: check.why } : null, resets_at: lim?.resets_at ?? null, run_id: runId, ...t, ended: why ?? 'worklist done', host: os.hostname(), undo: `node --env-file=.env.production.local scripts/maintenance/revert-run.mjs --run-id ${runId} --apply`, line };
  await db.collection('ops_reports').updateOne({ _id: `${h.OUTCOME_PREFIX}translate:${email}` }, { $set: { type: 'leftover-translate', issue: 633, last: rec }, $push: { history: { $each: [rec], $slice: -40 } } }, { upsert: true });
}
