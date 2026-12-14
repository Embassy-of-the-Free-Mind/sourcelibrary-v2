#!/usr/bin/env node
// PRIOR ART: the v3#199 recipe, run once by hand (four fix-* jobs + second-read-199): scripts/batch/ocr-convergence/
// correct.mjs (Opus corrects the stored OCR against the image, one page a call; used here unchanged, with the wrong-leaf
// instruction repair-627 wrote for #627 as --instruction-file), scripts/eval/route-judge-6740/results/second-read-199/
// sr.mjs (the blind agy Gemini second read, judgeAgy from scripts/eval/correction-pass-7818/lib.mjs, and its rel() rule,
// restated below) and `cli-ocr.mjs apply --by-eye` (the write, every guard on, with the Gemini verdict as the check).
// scripts/maintenance/wrong-leaf-fix-5021.mjs — the translate step and the withheld-marker lift are its (cli-translate.mjs
// read/apply one page a call, then $unset translation_withheld where the new English is newer); it re-translates only,
// from a fixed #5021 queue, and never corrects the OCR. None of these runs on its own: #199 was a one-off, and on
// 2026-11-16 the 28 `queued` repair-queue rows had no consumer (v3#627). This is the standing consumer.
/**
 * wrong-leaf-repair (v3#627 part 2) — repair the pages a check measured as not this leaf's text, or badly wrong, and
 * put their English back. Subscription only (claude -p Opus, agy Gemini); no paid API. Capped per run.
 *
 *   node --env-file=.env.production.local scripts/batch/wrong-leaf-repair.mjs run --out=DIR [--max-pages=30] [--apply]
 *        [--queue=FILE|latest] [--include-contain-627] [--concurrency=3]
 *   … pending                 how many pages wait (JSON on stdout; the spare lane asks this before starting a job)
 *   … release [--apply]       release every book held `wrong-leaf-auto` none of whose pages is still contained
 *
 * WHICH PAGES (`select`, the first step of run), in this order, at most --max-pages:
 *   1. contained: every page whose English is withheld `wrong_leaf_by_check` (contain on finding, part 1) in a book held
 *      `wrong-leaf-auto`. Books held `wrong-leaf-contain-627` are repair-627's hand repair and are left out unless
 *      --include-contain-627.
 *   2. queued: the latest repair-queue rows with status `queued` (scripts/eval/error-zoo/repair-queue.mjs), in queue order,
 *      but only a page whose newest book_checks note says it is worth repairing (repairReason): a wrong leaf, transcription
 *      fidelity ≤ 2, or a `wrong_text` defect. A page whose only serious defects are `misleads` stays out (Derek's note on
 *      #627, 2026-11-20: a blind re-grade found 3 of 51 `misleads` and 17 of 29 `wrong_text` change what the page says).
 *   Left out always: a human-edited OCR or English, text rewritten since the check, a book held for any other reason, a
 *   page the re-check put back (scripts/audit/repair-recheck.mjs: it waits for a person), and a page whose route cell the
 *   re-check stopped (worse ≥ better over 20 re-checked pages).
 *
 * WHAT EACH PAGE GETS (planFor / decide):
 *   - a transcription problem (wrong leaf, fidelity ≤ 2, wrong_text in the transcription): Opus corrects the stored OCR
 *     against the image (correct.mjs --per-call=1; a wrong-leaf page with the wrong-leaf instruction). A `corrected`
 *     answer is judged blind by agy gemini-3.8-flash-low against the image: the stored text once, the correction twice,
 *     in separate calls under shuffled order. It is written only when both calls accept the correction and the first
 *     rates it better than the stored text (sr.mjs rel()): a correction judged worse never reaches the page, so there is
 *     nothing to revert. The write is `cli-ocr.mjs apply` with every guard, the two Gemini verdicts as the by-eye row that
 *     lifts the 40% shared-words floor (second-read-199 wrote 71 pages this way), and --mark-stale.
 *     UNCHANGED on a wrong-leaf page means the transcription was right and the English was the wrong leaf: re-translate.
 *     CONTAIN, no answer, or a correction not accepted: the page is left as it is (a contained page stays withheld, and
 *     its book stays held: a person reads it).
 *   - an English-only problem (wrong_text in the English, the transcription fine): re-translate.
 *   Re-translation follows the live table (translateLaneForBook: Opus for a Pali row, else agy gemini-3.8-flash-low),
 *   one page a call, the page's own transcription only (--own-leaf: no neighbouring English, which is how a wrong-leaf
 *   English is usually made), written through translate-core's door (cli-translate.mjs apply). A withheld page whose
 *   new English was written has its withheld marker lifted (the old English stays in page_revisions) and its book
 *   recounted.
 *   Every page judged ends as one page of a `wrong-leaf-repair` book_checks row (scripts/eval/methods/wrong-leaf-repair.md),
 *   so the next queue reads the outcome. Then the release step.
 *
 * THE FLAG SOURCE (v3#930, `run --source=flags`; the spare lane's last-48-hour drain): instead of the queue, the pages
 * whose English a QA stream (spare-pf, pf-daily, qs-weekly: paired-fifths book_checks rows of the last FLAG_DAYS days)
 * flagged and repairReason calls worth repairing, worst first (bySeverity: wrong leaf, then fidelity <= 2, then
 * wrong_text; ties by count, then newest check), a whole book at a time, each book claimed in
 * book_claims so two boxes' waves never share one. Same steps per page; Opus UNCHANGED on a flagged page re-translates it.
 * Then the wave audit (auditWave): up to 10 written pages, English before against after, read blind by agy Gemini;
 * more than 2 of 10 worse reverts the whole wave and stops every box's waves (ops_reports `spare-fix:stop`, cleared by
 * hand), else each confirmed-worse page alone is put back. Run ids `spare-fix-<time>`; summary.json carries the audit,
 * Opus use per call_id and the account's weekly % before and after.
 *   … pending-flags           the flag pool and whether waves are stopped (JSON; the spare lane asks before a wave)
 *   … report --label=L [--post] [--issue=930] DIR...   one comment for an account-week's waves
 *
 * Undo: `revert-run.mjs --run-id <run>-ocr` (transcriptions) and `--run-id <run>` (English); DIR/ledger.jsonl lists every
 * page and what happened to it. Without --apply, run reads and judges but writes nothing (cli-ocr apply is a dry run).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WRONG_LEAF_AUTO_HOLD } from '../lib/hold-reasons.mjs';
import { TEXT_CHECK_FILTER } from '../lib/book-checks.mjs';
import { CONTAIN_REASON } from '../lib/wrong-leaf-containment.mjs';
import { uncheckedLite } from '../lib/ocr-first-gate.mjs';
// One direction only: repair-recheck.mjs imports nothing from here (a cycle through this file's top-level await deadlocks).
import { rel, enReader, routeCell, recheckBlocks, REPAIR_LANE } from '../audit/repair-recheck.mjs';
import { AGY_BULK_MODEL } from '../lib/agy-bulk-model.mjs';
import { answeredIds } from '../lib/model-ids.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const METHOD_ID = 'wrong-leaf-repair';
export const METHOD_VERSION = '1';
export const LANE = REPAIR_LANE;
export { rel };
export const AGY_MODEL = AGY_BULK_MODEL;
export const CONTAIN_627_HOLD = 'wrong-leaf-contain-627';
export const INSTRUCTION_FILE = path.join(ROOT, 'scripts/batch/wrong-leaf-repair.instruction.txt');
export const QUEUE_GLOB_DIR = '/mnt/HC_Volume_105839809/jobs/convergent-audit-6420/loop';

// ── pure decisions (tests/unit/wrong-leaf-repair-627.test.ts) ──

const fidelityOf = (note) => (typeof note?.fidelity === 'number' ? note.fidelity : Number(/fidelity (\d)/.exec(note?.verdict ?? '')?.[1] ?? NaN));
const TRANSCRIPTION_LAYERS = new Set(['transcription', 'ocr']);

/**
 * Is this page worth repairing, and which layer is wrong? From one book_checks row's page_notes entry and its
 * page_findings entry for the page. { why: 'wrong_leaf'|'fidelity'|'wrong_text', layer: 'ocr'|'english' } or null.
 * `misleads` alone is null (#627 inbox note, 2026-11-20).
 */
export function repairReason(note, finding) {
  if (finding?.wrong_page === true || /page break:[^;]*wrong_leaf/.test(note?.verdict ?? '') && fidelityOf(note) <= 2) return { why: 'wrong_leaf', layer: 'ocr' };
  if (fidelityOf(note) <= 2) return { why: 'fidelity', layer: 'ocr' };
  const wt = (note?.defects ?? []).filter((d) => d?.severity === 'wrong_text');
  if (!wt.length) return null;
  return { why: 'wrong_text', layer: wt.some((d) => TRANSCRIPTION_LAYERS.has(d.layer) || d.stage === 'ocr') ? 'ocr' : 'english' };
}

/**
 * The evidence for one page: the newest row (rows sorted newest first) that read it. A page whose OCR or English was
 * rewritten after that check is not judged on what it holds now. → { row, reason } | { skip }.
 */
export function evidenceFor(rows, page) {
  const row = rows.find((r) => (r.pages_read ?? []).includes(page.page_number));
  if (!row) return { skip: 'no book_checks row read this page' };
  const at = new Date(row.checked_at);
  for (const f of ['ocr', 'translation']) if (page[f]?.updated_at && new Date(page[f].updated_at) > at) return { skip: `${f} rewritten since the check` };
  const note = (row.page_notes ?? []).find((n) => n.page_number === page.page_number);
  const finding = (row.page_findings ?? []).find((n) => n.page_number === page.page_number);
  const reason = repairReason(note, finding);
  return reason ? { row, reason } : { skip: 'no wrong leaf, fidelity ≤ 2 or wrong_text on the newest check (misleads-only stays out)' };
}

/**
 * Which steps a selected page takes. An English-only finding is re-translated from the stored transcription, unless that
 * transcription is an unchecked flash-lite draft (ocr_lite): then Opus corrects it against the image first. Re-translating
 * on top of one is what ocr-first-gate.mjs refuses (#6865), and on 2026-11-27 one such page made cli-translate refuse
 * the wave's whole translation batch, so the two pages Opus had just corrected got no English either.
 */
export const planFor = (item) => (item.layer === 'english' && !item.ocr_lite ? 'translate' : item.why === 'wrong_leaf' ? 'correct-leaf' : 'correct');

/**
 * After the Opus answer and the Gemini verdicts: 'write' (the correction), 'translate' (the transcription stands; only the
 * English is redone), 'done' (nothing to change), or 'left' (nothing written; a contained page stays withheld).
 */
export function decide(item, { outcome, stored, corr, corr2 } = {}) {
  if (item.layer === 'english') return { step: 'translate' };
  if (outcome === 'unchanged') {
    if (item.contained || item.why === 'wrong_leaf') return { step: 'translate', why: 'Opus: the transcription is this leaf' };
    // A flagged English over a transcription Opus calls right: the English is what is wrong (v3#930).
    if (item.en_flag) return { step: 'translate', why: 'Opus: the transcription is right; the English was flagged' };
    return { step: 'done', why: 'Opus: the transcription is right' };
  }
  if (outcome !== 'corrected') return { step: 'left', why: outcome || 'no answer' };
  if (!stored || !corr || !corr2) return { step: 'left', why: 'second read incomplete' };
  if (!corr.accept || !corr2.accept) {
    // The flag source (v3#930) writes what #199 wrote: a correction a blind judge rates better than the stored text,
    // here in both calls. Not accepted means no by-eye row: every writer guard (the 40% shared-words floor) stays on.
    // A book sweep's hit (v3#930 level 2) is held to the same test: its detector measured the error on this page.
    if ((item.en_flag || item.sweep) && rel(corr, stored) === 'better' && rel(corr2, stored) === 'better') return { step: 'write', by_eye: false, why: 'better than the stored text in 2 of 2 blind reads, not accepted: written with every writer guard on' };
    return { step: 'left', why: 'second read did not accept the correction twice' };
  }
  const r = rel(corr, stored);
  return r === 'better' ? { step: 'write' } : { step: 'left', why: r === 'same' ? 'correction no better than the stored text' : 'correction worse than the stored text' };
}

/** The book_checks page verdict for a page whose final transcription the second read judged. */
export function pageVerdict(v) {
  if (!v) return null;
  const problem = (v.defects ?? []).map((d) => d?.what ?? d?.problem).find(Boolean);
  if (v.accept && Number(v.fidelity) >= 4) return { outcome: 'clean', page_verdict: 'show' };
  if (v.accept) return { outcome: 'minor', page_verdict: 'caveat' };
  return { outcome: 'serious', page_verdict: 'fix', errors: [{ stage: 'ocr', problem: String(problem || `second read: fidelity ${v.fidelity}, not accepted`).slice(0, 300) }] };
}

/**
 * The route cells this page could end in before it is repaired: a transcription repair may end as a re-translation
 * only (Opus: unchanged), so it is blocked by either cell; an English repair by its own.
 */
export function cellsFor(item, lane) {
  const en = enReader(lane?.engine ?? '');
  const enCell = routeCell({ lang: item.lang, ocrRewritten: false, en });
  return planFor(item) === 'translate' ? [enCell] : [routeCell({ lang: item.lang, ocrRewritten: true, en }), enCell];
}

/** May this book be worked on now? A repair hold of this lane is; repair-627's is only when asked. */
export function bookOpen(book, { includeContain627 = false } = {}) {
  const reason = book?.pipeline_auto?.hold?.reason;
  if (!book?.pipeline_auto?.hold) return true; // pipeline-hold.mjs isHeld: the marker, not the status
  return reason === WRONG_LEAF_AUTO_HOLD || (includeContain627 && reason === CONTAIN_627_HOLD);
}

// ── the flag source (v3#930): the English the QA streams flagged, repaired in the spare lane's last 48 hours ──

/** The QA streams whose flags the drain repairs (scripts/lib/qa-streams.mjs ids). */
export const FLAG_STREAMS = ['spare-pf', 'pf-daily', 'qs-weekly'];
/** Run ids of the flag source: the QA-streams report counts this lane's writes by this prefix. */
export const FLAG_RUN_PREFIX = 'spare-fix-';
export const FLAG_RUN_RE = /^spare-fix-/;
/** How far back a flag is still worth repairing (older flags are mostly on text rewritten since). */
export const FLAG_DAYS = 21;
/** A wave holds its books this long (book_claims), so two boxes' waves never take the same book. */
export const FLAG_LEASE_MS = 6 * 3600e3;
/** The wave audit: this many written pages re-read blind; more than AUDIT_WORSE_MAX in AUDIT_N worse stops the wave. */
export const AUDIT_N = 10;
export const AUDIT_WORSE_MAX = 2;
/** ops_reports document that stops every box's repair waves once a wave failed its audit (a person reads it first). */
export const STOP_REPORT_ID = 'spare-fix:stop';
/** The reasons written into page_revisions with each write of the flag source (its provenance). */
export const FLAG_WHY_OCR = 'v3#930 spare-lane repair: a paired-fifths QA check flagged this page\'s English as seriously wrong, over a misread transcription';
export const FLAG_WHY_EN = 'v3#930 spare-lane repair: a paired-fifths QA check flagged this page\'s English as seriously wrong';
/** A book sweep (v3#930 level 2, scripts/batch/book-sweep.mjs): run ids `spare-fix-sweep-*`, so the QA-streams line counts them. */
export const SWEEP_RUN_PREFIX = 'spare-fix-sweep-';
export const sweepWhy = ({ type, detector, evidence, source }) => source === 'census'
  ? `v2#5055 stored backlog (${type}): detector ${detector} found this page's English cut short against the rest of its book (${evidence})`
  : `v3#930 book sweep (${type}): a QA check found this error on ${evidence} of this book; detector ${detector} found it on this page`;
/** A sweep's run id names its book: two sweeps started in the same minute must not share one undo. */
export const sweepRunId = (bookId, now = new Date()) => `${SWEEP_RUN_PREFIX}${now.toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${String(bookId).slice(-8)}`;
/** The items a book sweep hands over (items.jsonl rows from book-sweep.mjs detect): one book, one error type. A census
 *  round (book-sweep.mjs census-run, v2#5055) takes pages of many books, each detected live on its own book, and names
 *  its own run id. */
export function sweepItems(rows) {
  const books = new Set(rows.map((r) => r.book_id)), types = new Set(rows.map((r) => r.sweep?.type));
  const census = rows.length > 0 && rows.every((r) => r.sweep?.source === 'census');
  if ((books.size > 1 && !census) || types.size > 1) throw new Error(`a sweep is one book and one error type; got ${books.size} books, ${types.size} types`);
  return rows.map((r) => ({ ...r, source: 'sweep', sweep: r.sweep, en_flag: false, contained: false }));
}

/** Did the check flag this page's English? A translation-stage error, or a wrong_text defect in the English layer. */
export function englishFlag(note, finding) {
  return (finding?.errors ?? []).some((e) => e?.stage === 'translation') || (note?.defects ?? []).some((d) => d?.layer === 'english' && d?.severity === 'wrong_text');
}

/**
 * rows: paired-fifths book_checks rows of the flag streams, NEWEST FIRST. One entry a book, from its newest row only (an
 * older row's flags were read on text the newer check already saw), newest book first, with the pages whose English is
 * flagged and which are worth repairing (repairReason): [{ book_id, checked_at, method_id, run_id, pages: [{ page_number, page_id,
 * why, layer }] }]. A book whose newest row has no such page is left out.
 */
export function flaggedBooks(rows) {
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (seen.has(r.book_id)) continue;
    seen.add(r.book_id);
    const ids = new Map([...(r.frame?.page_provenance ?? []), ...(r.text_provenance ?? [])].filter((p) => p?.page_id).map((p) => [p.page_number, p.page_id]));
    const pages = [];
    for (const f of r.page_findings ?? []) {
      const note = (r.page_notes ?? []).find((n) => n.page_number === f.page_number);
      if (!englishFlag(note, f)) continue;
      const reason = repairReason(note, f);
      if (reason && ids.get(f.page_number)) pages.push({ page_number: f.page_number, page_id: ids.get(f.page_number), ...reason });
    }
    if (pages.length) out.push({ book_id: r.book_id, checked_at: r.checked_at, method_id: r.method_id, run_id: r.run_id, pages });
  }
  return out;
}

/**
 * How bad a flagged page is, for the order a wave takes books in (v3#930, Derek 2026-11-27: "are you sensitive to
 * severity?"). A wrong leaf serves another page's text; fidelity <= 2 is a transcription too far off to translate from;
 * a wrong_text defect changes what a passage says. Higher repairs first.
 */
export const SEVERITY_RANK = { wrong_leaf: 3, fidelity: 2, wrong_text: 1 };
/**
 * flaggedBooks' output in the order a wave takes it: the book's worst page first, then the book with more such pages,
 * then the newer check. A newest-first queue let a fresh wrong_text book wait ahead of an older wrong-leaf book.
 */
export function bySeverity(books) {
  const worst = (b) => Math.max(0, ...b.pages.map((p) => SEVERITY_RANK[p.why] ?? 0));
  const atWorst = (b) => b.pages.filter((p) => (SEVERITY_RANK[p.why] ?? 0) === worst(b)).length;
  return [...books].sort((a, b) => worst(b) - worst(a) || atWorst(b) - atWorst(a) || new Date(b.checked_at) - new Date(a.checked_at));
}

/** Has a repair of this lane already judged the page since the flag? (its book_checks rows, any order) */
export const attemptedSince = (repairRows, pageNumber, since) =>
  repairRows.some((r) => r.method_id === METHOD_ID && new Date(r.checked_at) > new Date(since) && (r.pages_read ?? []).includes(pageNumber));

/**
 * One audited page: the English after the wave against the English before it, by the #199 rule (rel). A single "worse"
 * call is mostly noise (second-read-199: 55 → 15 on a fresh call), so a worse needs a second pair of calls to agree.
 * → 'better' | 'same' | 'worse' | null (a verdict missing).
 */
export function auditRel(j = {}) {
  if (!j.before || !j.after) return null;
  const first = rel(j.after, j.before);
  if (first !== 'worse') return first;
  if (!j.before2 || !j.after2) return null;
  return rel(j.after2, j.before2) === 'worse' ? 'worse' : 'same';
}

/** Does the wave stand? More than AUDIT_WORSE_MAX worse in AUDIT_N audited (scaled for a smaller sample) stops it. */
export const waveStands = ({ worse = 0, n = 0 } = {}) => !n || worse * AUDIT_N <= AUDIT_WORSE_MAX * n;

/**
 * How many of a book's `size` pages a wave holding `have` of `max` takes: the whole book while it fits, and a first book
 * bigger than the wave is cut to it; otherwise 0 (the book waits for the next wave whole, one book chunk at a time).
 */
export const bookTake = (have, size, max) => (have >= max ? 0 : !have ? Math.min(size, max) : have + size <= max ? size : 0);

// ── runner ──

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const has = (n) => process.argv.includes(`--${n}`);
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export function latestQueue(dir = QUEUE_GLOB_DIR) {
  if (!fs.existsSync(dir)) return null;
  const days = fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(dir, d, 'repair-queue.json'))).sort();
  return days.length ? path.join(dir, days.at(-1), 'repair-queue.json') : null;
}

const PAGE_PROJ = { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'ocr.edited_by': 1, 'ocr.source': 1, 'ocr.model': 1, 'translation.data': 1, 'translation.updated_at': 1, 'translation.edited_by': 1, 'translation.source': 1, translation_withheld: 1 };

async function select(db, { max, queueFile, includeContain627 }) {
  const { isHumanEditedField } = await import('../lib/page-text-writer.mjs');
  const books = new Map();
  const bookOf = async (id) => {
    if (!books.has(id)) books.set(id, await db.collection('books').findOne({ id }, { projection: { _id: 0, id: 1, title: 1, language: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1, 'image_source.provider': 1, provider: 1 } }));
    return books.get(id);
  };
  const items = [], left = {};
  const skip = (why) => { left[why] = (left[why] || 0) + 1; };
  const human = (p) => isHumanEditedField(p.ocr) || isHumanEditedField(p.translation);
  // The re-check (scripts/audit/repair-recheck.mjs): a page it put back waits for a person; a stopped cell gets nothing.
  const { translateLaneForBook } = await import('../lib/translate-core.mjs');
  const blocks = await recheckBlocks(db);
  const enOf = new Map();
  const blocked = async (item) => {
    if (blocks.reverted.has(item.page_id)) return 'put back by the re-check: a person reads it';
    if (!blocks.stopped.size) return null;
    if (!enOf.has(item.book_id)) enOf.set(item.book_id, translateLaneForBook(await db.collection('books').findOne({ id: item.book_id })));
    const cell = cellsFor(item, enOf.get(item.book_id)).find((c) => blocks.stopped.has(c));
    return cell ? `route cell ${cell} stopped by the re-check` : null;
  };
  // 1. contained by a check (part 1)
  const heldIds = (await db.collection('books').find({ 'pipeline_auto.hold.reason': includeContain627 ? { $in: [WRONG_LEAF_AUTO_HOLD, CONTAIN_627_HOLD] } : WRONG_LEAF_AUTO_HOLD }, { projection: { _id: 0, id: 1 } }).toArray()).map((b) => b.id);
  const contained = heldIds.length ? await db.collection('pages').find({ book_id: { $in: heldIds }, 'translation_withheld.reason': CONTAIN_REASON }, { projection: PAGE_PROJ }).sort({ book_id: 1, page_number: 1 }).toArray() : [];
  for (const p of contained) {
    if (items.length >= max) break;
    if (human(p)) { skip('human-edited'); continue; }
    const b = await bookOf(p.book_id);
    const it = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: b?.language ?? 'unknown', source: 'contained', contained: true, why: 'wrong_leaf', layer: 'ocr' };
    const no = await blocked(it);
    if (no) { skip(no); continue; }
    items.push(it);
  }
  // 2. queued repair-queue rows with repair-worthy evidence
  const queue = queueFile && fs.existsSync(queueFile) ? JSON.parse(fs.readFileSync(queueFile, 'utf8')).rows.filter((r) => r.status === 'queued') : [];
  const rowsOf = new Map();
  for (const q of queue) {
    if (items.length >= max) break;
    if (items.some((i) => i.page_id === q.page_id)) continue;
    const b = await bookOf(q.book_id);
    if (!b) { skip('book not found'); continue; }
    if (!bookOpen(b, { includeContain627 })) { skip(`book held ${b.pipeline_auto?.hold?.reason ?? '?'}`); continue; }
    const p = await db.collection('pages').findOne({ id: q.page_id }, { projection: PAGE_PROJ });
    if (!p) { skip('page not found'); continue; }
    if (human(p)) { skip('human-edited'); continue; }
    if (p.translation_withheld) { skip('English withheld for another reason'); continue; }
    if (!rowsOf.has(q.book_id)) rowsOf.set(q.book_id, await db.collection('book_checks').find({ book_id: q.book_id, ...TEXT_CHECK_FILTER }, { projection: { _id: 0, method_id: 1, run_id: 1, checked_at: 1, pages_read: 1, page_notes: 1, page_findings: 1 } }).sort({ checked_at: -1 }).toArray());
    const ev = evidenceFor(rowsOf.get(q.book_id), p);
    if (ev.skip) { skip(ev.skip); continue; }
    const it = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: q.language ?? b.language ?? 'unknown', source: 'queued', contained: false, ...ev.reason, ocr_lite: uncheckedLite(p), evidence: `${ev.row.method_id} ${ev.row.run_id}`, queue_route: q.route ?? null };
    const no = await blocked(it);
    if (no) { skip(no); continue; }
    items.push(it);
  }
  return { items, left, queue: queueFile ?? null, queued_rows: queue.length };
}

/**
 * The flag source (v3#930): pages whose English a QA stream flagged and which are worth repairing, newest check first,
 * whole books at a time. Each book taken is claimed (book_claims, FLAG_LEASE_MS) so another box's wave skips it.
 * Without `holder` (pending, a dry count) nothing is claimed and the whole pool is counted.
 */
export async function selectFlags(db, { max, days = FLAG_DAYS, holder = null, job = null, now = new Date() }) {
  const { isHumanEditedField } = await import('../lib/page-text-writer.mjs');
  const { streamOfCheck, QA_STREAMS } = await import('../lib/qa-streams.mjs');
  const { claimBook } = await import('../lib/book-claims.mjs');
  const streams = QA_STREAMS.filter((s) => FLAG_STREAMS.includes(s.id));
  const rows = await db.collection('book_checks').find({ method_id: { $in: [...new Set(streams.map((s) => s.method))] }, checked_at: { $gte: new Date(now.getTime() - days * 864e5) } },
    { projection: { _id: 0, book_id: 1, method_id: 1, run_id: 1, checked_at: 1, page_notes: 1, page_findings: 1, 'text_provenance.page_number': 1, 'text_provenance.page_id': 1, 'frame.page_provenance.page_number': 1, 'frame.page_provenance.page_id': 1 } })
    .sort({ checked_at: -1 }).toArray();
  const books = bySeverity(flaggedBooks(rows.filter((r) => streamOfCheck(r, streams))));
  const { blocked } = await blockCheck(db);
  const items = [], left = {}, by_stream = {};
  const skip = (why, n = 1) => { left[why] = (left[why] || 0) + n; };
  let pool = 0, poolBooks = 0, partial = false;
  for (const fb of books) {
    if (holder && items.length >= max) { partial = true; break; }
    const b = await db.collection('books').findOne({ id: fb.book_id }, { projection: { _id: 0, id: 1, language: 1, visible: 1, 'pipeline_auto.hold': 1 } });
    if (!b) { skip('book not found', fb.pages.length); continue; }
    if (!bookOpen(b)) { skip(`book held ${b.pipeline_auto?.hold?.reason ?? '?'}`, fb.pages.length); continue; }
    const pages = new Map((await db.collection('pages').find({ id: { $in: fb.pages.map((p) => p.page_id) } }, { projection: PAGE_PROJ }).toArray()).map((p) => [p.id, p]));
    const repairs = await db.collection('book_checks').find({ book_id: fb.book_id, method_id: METHOD_ID, checked_at: { $gt: new Date(fb.checked_at) } }, { projection: { _id: 0, method_id: 1, checked_at: 1, pages_read: 1 } }).toArray();
    const take = [];
    for (const fp of fb.pages) {
      const p = pages.get(fp.page_id);
      if (!p) { skip('page not found'); continue; }
      if (isHumanEditedField(p.ocr) || isHumanEditedField(p.translation)) { skip('human-edited'); continue; }
      if (p.translation_withheld) { skip('English withheld'); continue; }
      if (!p.translation?.data) { skip('no English now'); continue; }
      if (['ocr', 'translation'].some((f) => p[f]?.updated_at && new Date(p[f].updated_at) > new Date(fb.checked_at))) { skip('rewritten since the check'); continue; }
      if (attemptedSince(repairs, fp.page_number, fb.checked_at)) { skip('already judged by this lane since the check'); continue; }
      const it = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: b.language ?? 'unknown', source: 'flag', contained: false, en_flag: true, why: fp.why, layer: fp.layer, ocr_lite: uncheckedLite(p), evidence: `paired-fifths-check ${fb.run_id}`, flag_checked_at: fb.checked_at };
      const no = await blocked(it);
      if (no) { skip(no); continue; }
      take.push(it);
    }
    if (!take.length) continue;
    pool += take.length; poolBooks++;
    if (!holder) continue;
    const n = bookTake(items.length, take.length, max);
    if (!n) continue;
    const c = await claimBook(db, { bookId: fb.book_id, holder, job, leaseMs: FLAG_LEASE_MS });
    if (!c.ok) { skip('book claimed by another run', take.length); continue; }
    items.push(...take.slice(0, n));
    const s = streamOfCheck({ method_id: fb.method_id, run_id: fb.run_id }, streams)?.id ?? '?';
    by_stream[s] = (by_stream[s] || 0) + n;
  }
  // pool / books: the repairable pages and the books holding them; partial when a wave stopped scanning once it was full.
  return { items, left, pool, books: poolBooks, partial, by_stream, source: 'flags' };
}

/** The re-check's blocks (a page it put back, a stopped route cell), as a per-item test. */
export async function blockCheck(db) {
  const { translateLaneForBook } = await import('../lib/translate-core.mjs');
  const blocks = await recheckBlocks(db);
  const enOf = new Map();
  const blocked = async (item) => {
    if (blocks.reverted.has(item.page_id)) return 'put back by the re-check: a person reads it';
    if (!blocks.stopped.size) return null;
    if (!enOf.has(item.book_id)) enOf.set(item.book_id, translateLaneForBook(await db.collection('books').findOne({ id: item.book_id })));
    const cell = cellsFor(item, enOf.get(item.book_id)).find((c) => blocks.stopped.has(c));
    return cell ? `route cell ${cell} stopped by the re-check` : null;
  };
  return { blocks, blocked };
}

function spawnP(args, { env = process.env, log }) {
  return new Promise((resolve) => {
    const fd = fs.openSync(log, 'a');
    const c = spawn(process.execPath, ['--env-file=.env.production.local', ...args], { cwd: ROOT, env, stdio: ['ignore', fd, fd] });
    c.on('close', (code) => { fs.closeSync(fd); resolve(code); });
  });
}

/** The agy login to spend: most weekly left, over the other lanes' reserves, 5-hour bucket over a quarter. */
/**
 * A pool is open to the repair down to the OTHER lanes' reserves: the repair has its own share in LANE_RESERVES
 * (Derek 2026-11-27, v3#930), which every other lane leaves alone. It replaced a fixed 35% floor that stopped the
 * repair first whenever the pools ran low.
 */
export function poolOpenForRepair(r, { weeklyReserve, now = Date.now() }) {
  return (r.weekly ?? 0) >= weeklyReserve({ resetTime: r.weeklyReset, now, lane: LANE }) && (r.fiveHour ?? 0) >= 0.25;
}

async function pickHome() {
  const { readPools, choosePool, weeklyReserve } = await import('../lib/agy-pools.mjs');
  const p = choosePool(readPools(), (r) => ({ open: poolOpenForRepair(r, { weeklyReserve }) }));
  return p ? { home: p.home ?? null, name: p.home ? path.basename(p.home) : 'default' } : null;
}

async function judgeAll(OUT, work, { home, concurrency }) {
  const { judgeAgy } = await import('../eval/correction-pass-7818/lib.mjs');
  const f = path.join(OUT, 'judge.jsonl');
  // Only a verdict is done: a read that came back empty (agy exit 1, an unparsed reply) is asked again next run.
  const done = new Set(jsonl(f).filter((r) => r.verdict).map((r) => `${r.page_id}:${r.role}`));
  const jobs = [];
  for (const w of work) for (const role of ['stored', 'corr', 'corr2']) if (!done.has(`${w.page_id}:${role}`)) jobs.push({ w, role });
  for (let i = jobs.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [jobs[i], jobs[j]] = [jobs[j], jobs[i]]; }
  if (home) process.env.AGY_HOME = home;
  let quota = false;
  const one = async ({ w, role }) => {
    if (quota) return;
    const r = await judgeAgy({ lang: w.lang, text: role === 'stored' ? w.stored_text : w.corr_text }, fs.readFileSync(w.image));
    if (r.quota) { quota = true; return; }
    fs.appendFileSync(f, JSON.stringify({ page_id: w.page_id, role, verdict: r.verdict, calls: r.calls, model: r.model, prompt_sha: r.prompt_sha, at: new Date().toISOString() }) + '\n');
  };
  const q = [...jobs];
  await Promise.all(Array.from({ length: concurrency }, async () => { while (q.length && !quota) await one(q.shift()); }));
  const byPage = new Map();
  for (const r of jsonl(f)) (byPage.get(r.page_id) ?? byPage.set(r.page_id, {}).get(r.page_id))[r.role] = r.verdict;
  return { byPage, quota };
}

/**
 * Split one translation group by its transcription: a page whose OCR this run wrote, or that is not an unchecked
 * flash-lite draft, goes; a flash-lite page Opus answered UNCHANGED against the image goes and is named as checked;
 * any other flash-lite page is dropped (left) so it cannot make the gate refuse the whole batch.
 */
export function translationBatch(items) {
  const list = [], dropped = [], checked = [];
  for (const it of items) {
    if (!it.ocr_lite || it.ocr_written) list.push(it);
    else if (it.outcome === 'unchanged') { list.push(it); checked.push(it); }
    else dropped.push(it);
  }
  return { list, dropped, checked };
}

async function translatePages(db, OUT, items, { env, apply, log, runId, why = "v3#627 repair: this page was found carrying another leaf's text or a badly wrong reading" }) {
  const { translateLaneForBook } = await import('../lib/translate-core.mjs');
  const groups = { opus: [], agy: [] };
  const lanes = new Map();
  for (const it of items) {
    if (!lanes.has(it.book_id)) lanes.set(it.book_id, translateLaneForBook(await db.collection('books').findOne({ id: it.book_id })));
    groups[lanes.get(it.book_id)?.engine === 'claude-opus-5-5' ? 'opus' : 'agy'].push(it);
  }
  let quota = false;
  for (const [reader, all] of Object.entries(groups)) {
    // A flash-lite transcription nobody checked must not reach a translation (ocr-first-gate.mjs, #6865), and one such page
    // must not hold back the batch: Opus confirming it against the image this run IS the check; any other is left out.
    const { list, dropped, checked } = translationBatch(all);
    for (const it of dropped) Object.assign(it, { step: 'left', result_why: 'its transcription is an unchecked flash-lite draft: correct it before translating' });
    if (!list.length || quota) continue;
    const dir = path.join(OUT, `tr-${reader}`), ids = path.join(OUT, `tr-${reader}-ids.json`);
    fs.writeFileSync(ids, JSON.stringify(list.map((i) => i.page_id)));
    const okLite = checked.length ? [`--ocr-checked=Opus read ${checked.length} flash-lite page(s) against the image in run ${runId} and found the transcription right (UNCHANGED)`] : [];
    const rc = await spawnP(reader === 'opus'
      ? ['scripts/batch/claude-translate.mjs', 'read', `--page-ids-file=${ids}`, `--out=${dir}`, '--model=opus', '--per-call=1', `--job=${LANE}`, ...okLite]
      : ['scripts/batch/cli-translate.mjs', 'read', `--page-ids-file=${ids}`, `--out=${dir}`, `--model=${AGY_MODEL}`, '--own-leaf', ...okLite], { env, log });
    if (rc === 3) { quota = true; continue; }
    await spawnP(['scripts/batch/cli-translate.mjs', 'apply', `--out=${dir}`, `--reason=${why}; re-translated one page a call from its own transcription (${reader === 'opus' ? 'Opus, claude -p' : `agy ${AGY_MODEL}`}), run ${runId}`, ...(apply ? ['--apply'] : [])], { env, log });
  }
  return { quota };
}

/**
 * May a withheld page's marker go although no English was written? Only when this run wrote its transcription and the
 * corrected page is one that takes no English (translate-core's skip types: blank, plate, ...). On 2026-11-27 three of
 * the first four contained pages repaired were leaves Opus read as BLANK against the image: the stored text had been
 * another leaf's, the right English is none, and the marker kept their books held out of every lane.
 */
export function liftWithoutEnglish(page, it, isTranslatablePage) {
  if (!it?.ocr_written || !page?.translation_withheld) return false;
  return isTranslatablePage(page).reason === 'skip-type';
}

/**
 * Lift the withheld marker where a new English was written after the withhold, or where the corrected page takes no
 * English (liftWithoutEnglish); recount the book.
 */
export async function liftWithheld(db, items, since) {
  const { recountBook } = await import('../lib/page-counts.mjs');
  const { recordSweepAction } = await import('../lib/sweep-log.mjs');
  const { isTranslatablePage } = await import('../lib/translate-core.mjs');
  const lifted = [];
  for (const it of items) {
    const p = await db.collection('pages').findOne({ id: it.page_id }, { projection: { ...PAGE_PROJ, page_type: 1 } });
    const wrote = p?.translation?.data && p.translation.updated_at && new Date(p.translation.updated_at) >= since;
    if (!wrote && p && liftWithoutEnglish(p, it, isTranslatablePage)) {
      const r = await db.collection('pages').updateOne({ id: p.id, page_type: p.page_type, 'translation_withheld.reason': p.translation_withheld.reason }, { $unset: { translation_withheld: '' } });
      if (r.modifiedCount) {
        it.no_english = p.page_type;
        lifted.push(it);
        await recordSweepAction(db, { sweep: LANE, book_id: p.book_id, action: 'lift-withheld-no-english', detail: { page_id: p.id, page_number: p.page_number, page_type: p.page_type, withheld_reason: p.translation_withheld.reason, issue: 627 } });
      }
      continue;
    }
    if (!wrote) continue;
    it.translated = true;
    if (!p.translation_withheld || new Date(p.translation.updated_at) <= new Date(p.translation_withheld.withheld_at)) continue;
    const r = await db.collection('pages').updateOne({ id: p.id, 'translation.updated_at': p.translation.updated_at, 'translation_withheld.reason': p.translation_withheld.reason }, { $unset: { translation_withheld: '' } });
    if (r.modifiedCount) {
      lifted.push(it);
      await recordSweepAction(db, { sweep: LANE, book_id: p.book_id, action: 'lift-withheld-after-repair', detail: { page_id: p.id, page_number: p.page_number, withheld_reason: p.translation_withheld.reason, issue: 627 } });
    }
  }
  for (const b of new Set(lifted.map((i) => i.book_id))) await recountBook(db, b, { reason: `${LANE}: repaired pages' English restored` });
  return lifted;
}

export async function releaseRepaired(db, { apply, bookIds = null }) {
  const { releaseBook } = await import('../lib/pipeline-hold.mjs');
  const held = await db.collection('books').find({ 'pipeline_auto.hold.reason': WRONG_LEAF_AUTO_HOLD, ...(bookIds ? { id: { $in: [...bookIds] } } : {}) }, { projection: { _id: 0, id: 1 } }).toArray();
  const out = { held: held.length, released: [], kept: 0 };
  for (const b of held) {
    if (await db.collection('pages').countDocuments({ book_id: b.id, 'translation_withheld.reason': CONTAIN_REASON })) { out.kept++; continue; }
    const r = await releaseBook(db, b.id, { reason: WRONG_LEAF_AUTO_HOLD, source: LANE, note: `v3#627: every page contained as ${CONTAIN_REASON} in this book was repaired and its English restored (${LANE})` }, { dryRun: !apply });
    if (['released', 'dry_run'].includes(r.outcome)) out.released.push(b.id);
  }
  return out;
}

async function record(db, OUT, items, judged, { runId, pool }) {
  const { recordPageVerdicts } = await import('../lib/book-checks.mjs');
  const verdicts = [];
  for (const it of items) {
    const v = it.final_verdict;
    const pv = pageVerdict(v);
    if (!pv) continue;
    const p = await db.collection('pages').findOne({ id: it.page_id }, { projection: { 'ocr.data': 1, 'translation.data': 1 } });
    verdicts.push({ page_id: it.page_id, ...pv, note: `${it.result}${it.result_why ? `: ${it.result_why}` : ''}`, verdict: `fidelity ${v.fidelity}; ${v.accept ? 'accepted' : 'not accepted'}`, defects: [], judged: { ocr: p?.ocr?.data ?? '', translation: p?.translation?.data ?? '' } });
  }
  if (!verdicts.length) return { inserted: 0 };
  return recordPageVerdicts(db, {
    method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: runId, checked_at: new Date(), selection: 'picked', stages: ['ocr'],
    reader: { kind: 'model', model: `agy ${AGY_MODEL}`, model_requested: AGY_MODEL, model_source: 'requested', image_opened: true, via: 'agy', ...(pool ? { pool } : {}) },
    evidence_path: path.join(OUT, 'ledger.jsonl'), reader_warning: false, exposure: 'live', verdicts,
    note: 'v3#627 standing repair: the transcription the page holds after the repair, judged blind against the image',
  }, { contain: false });
}

/** This box's Claude account and its weekly use, from the poll main publishes (ops_reports claude-limits:latest). */
async function limitsSnapshot(db) {
  try {
    const cfg = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
    const email = (JSON.parse(fs.readFileSync(fs.existsSync(cfg) ? cfg : path.join(os.homedir(), '.claude.json'), 'utf8')).oauthAccount?.emailAddress || '').toLowerCase();
    const doc = await db.collection('ops_reports').findOne({ _id: 'claude-limits:latest' });
    const w = (doc?.accounts ?? []).find((a) => a.email === email)?.limits?.find((l) => l.key === 'weekly_all:all');
    return { account: email || null, checked_at: doc?.checked_at ?? null, weekly_pct: w?.percent ?? null, resets_at: w?.resets_at ?? null };
  } catch (e) { return { error: String(e.message).slice(0, 120) }; }
}

/** Model use of one run: Opus correction calls by call_id (correct.mjs calls.jsonl), agy judge calls. */
export function usageOf(OUT) {
  const opus = { calls: 0, input: 0, output: 0, cache_read: 0, list_cost_usd: 0, call_ids: [] };
  for (const set of ['correct', 'correct-leaf']) {
    for (const c of jsonl(path.join(OUT, set, 'calls.jsonl'))) {
      opus.calls++; opus.call_ids.push(c.call_id);
      for (const k of ['input', 'output', 'cache_read', 'list_cost_usd']) opus[k] += Number(c.usage?.[k]) || 0;
    }
  }
  opus.list_cost_usd = Math.round(opus.list_cost_usd * 100) / 100;
  const agy = { judge_calls: jsonl(path.join(OUT, 'judge.jsonl')).reduce((a, r) => a + (r.calls || 1), 0), audit_calls: jsonl(path.join(OUT, 'audit.jsonl')).reduce((a, r) => a + (r.calls || 1), 0) };
  return { opus, agy };
}

/**
 * The wave audit (v3#930): up to AUDIT_N pages whose English the wave wrote, each read blind by agy Gemini (outside the
 * Claude family) against the image: the text before the wave and the text after it, in separate calls, in random order,
 * each with its own transcription. A worse is re-asked once (auditRel). More than AUDIT_WORSE_MAX worse in AUDIT_N: the
 * whole wave is reverted (both run ids) and every box's waves stop (ops_reports STOP_REPORT_ID). Otherwise each
 * confirmed-worse page alone is put back.
 */
async function auditWave(db, OUT, items, { runId, home, concurrency, say }) {
  const { judgeAgy } = await import('../eval/correction-pass-7818/lib.mjs');
  const { fetchImage, beforeText } = await import('../audit/repair-recheck.mjs');
  const { revertRun } = await import('../lib/page-text-writer.mjs');
  const { recountBook } = await import('../lib/page-counts.mjs');
  const written = items.filter((i) => i.translated);
  const sf = path.join(OUT, 'audit-sample.json');
  let sample = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : [];
  // An empty sample is redrawn: a run that wrote nothing (a dead second read, #930) must not leave a rerun that does
  // write with no audit at all.
  if (!sample.length) {
    sample = written.map((i) => i.page_id);
    for (let i = sample.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [sample[i], sample[j]] = [sample[j], sample[i]]; }
    sample = sample.slice(0, AUDIT_N);
    fs.writeFileSync(sf, JSON.stringify(sample));
  }
  const f = path.join(OUT, 'audit.jsonl');
  const have = new Map();
  for (const r of jsonl(f)) if (r.verdict) (have.get(r.page_id) ?? have.set(r.page_id, {}).get(r.page_id))[r.role] = r.verdict;
  if (home) process.env.AGY_HOME = home;
  let quota = false;
  const one = async (id) => {
    const it = items.find((i) => i.page_id === id);
    const p = await db.collection('pages').findOne({ id });
    const revs = await db.collection('page_revisions').find({ page_id: id }, { projection: { _id: 0, run_id: 1, field: 1, data: 1, created_at: 1 } }).sort({ created_at: -1 }).toArray();
    const en0 = beforeText(revs.filter((r) => r.field === 'translation'), runId);
    const ocr0 = it?.ocr_written ? beforeText(revs.filter((r) => r.field === 'ocr'), `${runId}-ocr`) : p?.ocr?.data;
    if (!p?.translation?.data || !en0) { fs.appendFileSync(f, JSON.stringify({ page_id: id, skip: !en0 ? 'no English before the wave' : 'no English now' }) + '\n'); return; }
    const texts = { before: { source: ocr0 ?? '', text: en0 }, after: { source: p.ocr?.data ?? '', text: p.translation.data } };
    const img = path.join(OUT, 'audit-img', `${id}.jpg`);
    fs.mkdirSync(path.dirname(img), { recursive: true });
    if (!fs.existsSync(img)) await fetchImage(p, img);
    const buf = fs.readFileSync(img);
    const j = have.get(id) ?? {};
    const ask = async (roles) => {
      for (const role of crypto.randomInt(2) ? roles : [...roles].reverse()) {
        if (j[role] || quota) continue;
        const r = await judgeAgy({ task: 'translation', lang: it?.lang ?? 'unknown', ...texts[role.replace(/2$/, '')] }, buf);
        if (r.quota) { quota = true; return; }
        fs.appendFileSync(f, JSON.stringify({ page_id: id, role, verdict: r.verdict, calls: r.calls, model: r.model, prompt_sha: r.prompt_sha, at: new Date().toISOString() }) + '\n');
        if (r.verdict) j[role] = r.verdict;
      }
    };
    await ask(['before', 'after']);
    if (j.before && j.after && rel(j.after, j.before) === 'worse') await ask(['before2', 'after2']);
    have.set(id, j);
  };
  const q = [...sample];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (q.length && !quota) { const id = q.shift(); try { await one(id); } catch (e) { fs.appendFileSync(f, JSON.stringify({ page_id: id, skip: String(e.message).slice(0, 200) }) + '\n'); } }
  }));
  const by = { better: 0, same: 0, worse: 0 }, worsePages = [];
  for (const id of sample) {
    const r = auditRel(have.get(id));
    const it = items.find((i) => i.page_id === id);
    if (it) it.audit = r;
    if (r) by[r]++;
    if (r === 'worse') worsePages.push(id);
  }
  const n = by.better + by.same + by.worse;
  const stands = waveStands({ worse: by.worse, n });
  const out = { sampled: sample.length, judged: n, ...by, stands, quota, reverted: [] };
  if (!stands || worsePages.length) {
    const pageIds = stands ? new Set(worsePages) : null;   // null: the whole wave
    for (const id of [`${runId}-ocr`, runId]) {
      const r = await revertRun(db, id, { apply: true, ...(pageIds && { pageIds }) });
      out.reverted.push({ run_id: id, restorable: r.restorable, changed: r.changed?.length ?? 0 });
    }
    const books = new Set(items.filter((i) => !pageIds || pageIds.has(i.page_id)).map((i) => i.book_id));
    for (const b of books) await recountBook(db, b, { reason: `${LANE}: v3#930 wave audit put pages back` });
    for (const it of items) if (!pageIds || pageIds.has(it.page_id)) it.reverted = true;
  }
  if (!stands) {
    await db.collection('ops_reports').updateOne({ _id: STOP_REPORT_ID }, { $set: { at: new Date(), run_id: runId, why: `wave audit: ${by.worse} of ${n} worse (line: more than ${AUDIT_WORSE_MAX} in ${AUDIT_N})`, out_dir: OUT, host: os.hostname() }, $unset: { cleared_at: '' } }, { upsert: true });
    say(`audit: ${by.worse} of ${n} worse — the wave is reverted and repair waves are stopped on every box (${STOP_REPORT_ID})`);
  } else say(`audit: ${JSON.stringify(by)} of ${n} judged; the wave stands${worsePages.length ? `, ${worsePages.length} worse page(s) put back` : ''}`);
  fs.writeFileSync(path.join(OUT, 'audit-summary.json'), JSON.stringify(out, null, 1));
  return out;
}

/** CONTAIN rows go under their own run id: book_checks keeps one row per (run, book), and record() has already
 * written this run's row for any book that also had pages corrected, so the same run id dropped them as "already" (#930). */
export const containRunId = (runId) => `${runId}-contain`;

/** Who answered CONTAIN, from correct.mjs's per-page meta (#1965). With no id there, the alias asked for, said to be so. */
export function containReader(list) {
  const model = answeredIds(list.map((i) => i.contain_model));
  return model ? { model, model_requested: 'opus' } : { model: 'opus', model_requested: 'opus', model_source: 'requested' };
}

/** Opus's CONTAIN answers (the page is not this leaf, or not text), recorded so the next wave does not ask again. */
export async function recordContain(db, OUT, items, { runId }) {
  const list = items.filter((i) => i.outcome === 'contain');
  if (!list.length) return { inserted: 0 };
  const { recordPageVerdicts } = await import('../lib/book-checks.mjs');
  const verdicts = [];
  for (const it of list) {
    const p = await db.collection('pages').findOne({ id: it.page_id }, { projection: { 'ocr.data': 1, 'translation.data': 1 } });
    verdicts.push({ page_id: it.page_id, outcome: 'serious', page_verdict: 'fix', errors: [{ stage: 'ocr', problem: `Opus correction answered CONTAIN: ${String(it.contain_reason ?? 'no reason given').slice(0, 260)}` }], note: 'CONTAIN: nothing written', verdict: 'Opus: CONTAIN', defects: [], judged: { ocr: p?.ocr?.data ?? '', translation: p?.translation?.data ?? '' } });
  }
  return recordPageVerdicts(db, {
    method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: containRunId(runId), checked_at: new Date(), selection: 'picked', stages: ['ocr'],
    reader: { kind: 'model', ...containReader(list), image_opened: true, via: 'claude-p' },
    evidence_path: path.join(OUT, 'ledger.jsonl'), reader_warning: false, exposure: 'live', verdicts,
    note: 'v3#930 spare-lane repair: Opus, asked to correct a flagged page against its image, answered that the stored text is not this leaf; nothing was written',
  }, { contain: false });
}

/** One comment for an account-week's repair waves (v3#930): pages written, the audits, the points. */
export function reportMarkdown(summaries, { label = '' } = {}) {
  const sum = (f) => summaries.reduce((a, s) => a + (Number(f(s)) || 0), 0);
  const res = (k) => sum((s) => s.by_result?.[k]);
  const audits = summaries.map((s) => s.audit).filter(Boolean);
  const pts = summaries.map((s) => [s.limits?.start?.weekly_pct, s.limits?.end?.weekly_pct]).filter(([a, b]) => a != null && b != null);
  const L = [`**Spare-lane repair waves${label ? `, ${label}` : ''}** (v3#930): ${summaries.length} wave(s), ${sum((s) => s.pages)} flagged pages in ${sum((s) => s.books)} books.`, '',
    '| | pages |', '|---|---:|',
    `| transcription corrected (Opus; a blind Gemini read accepted it twice, or rated it better twice) and English re-translated | ${res('corrected+translated')} |`,
    `| English re-translated only | ${res('translated')} |`,
    `| left as it was (correction not accepted, or no better) | ${res('left')} |`,
    `| Opus answered CONTAIN (recorded, nothing written) | ${sum((s) => s.contain_rows)} |`,
    `| written but English not (quota, guard) | ${res('corrected, English not written') + res('English not written')} |`, '',
    `**Wave audits** (up to ${AUDIT_N} written pages a wave, English before against after, blind agy Gemini, a worse confirmed by a second pair of calls): ${sum((s) => s.audit?.better)} better / ${sum((s) => s.audit?.same)} same / ${sum((s) => s.audit?.worse)} worse of ${sum((s) => s.audit?.judged)} judged; ${audits.filter((a) => !a.stands).length} wave(s) failed the line and were reverted.`,
    `**Model use:** ${sum((s) => s.usage?.opus?.calls)} Opus correction calls (by call_id in each run's calls.jsonl), ${sum((s) => s.usage?.agy?.judge_calls) + sum((s) => s.usage?.agy?.audit_calls)} agy judge calls.`,
    `**Points:** the account's weekly use moved ${pts.map(([a, b]) => `${a}→${b}%`).join(', ') || 'unknown'} across the waves (shared with anything else the account ran meanwhile).`, '',
    'Undo, per wave:', '```', ...summaries.flatMap((s) => (s.undo ?? []).map((u) => `node --env-file=.env.production.local scripts/maintenance/${u} --apply`)), '```'];
  return L.join('\n');
}

async function run(db) {
  const OUT = path.resolve(arg('out', path.join(process.env.JOB_SCRATCH || '/tmp', 'wrong-leaf-repair')));
  const apply = has('apply'), max = Number(arg('max-pages', 30)), concurrency = Math.max(1, Math.min(4, Number(arg('concurrency', 3))));
  fs.mkdirSync(OUT, { recursive: true });
  // One run id per DIR, kept across a resumed run, so one revert-run.mjs undoes the whole round.
  const idFile = path.join(OUT, 'run-id');
  const sweep = arg('source', 'queue') === 'sweep';
  // A sweep runs with everything the flag source has: claims, the stop row, the wave audit, usage and limits.
  const flags = arg('source', 'queue') === 'flags' || sweep;
  const sweepRows = sweep && !fs.existsSync(path.join(OUT, 'items.jsonl')) ? sweepItems(jsonl(path.resolve(arg('items')))) : null;
  const sweepFirst = sweep ? (sweepRows?.[0] ?? jsonl(path.join(OUT, 'items.jsonl'))[0]) : null;
  const sweepInfo = sweepFirst?.sweep ?? null;
  const whyOcr = sweep ? sweepWhy(sweepInfo) : FLAG_WHY_OCR, whyEn = sweep ? sweepWhy(sweepInfo) : FLAG_WHY_EN;
  const runId = fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8').trim() : arg('run-id', sweep ? sweepRunId(sweepFirst?.book_id) : `${flags ? FLAG_RUN_PREFIX : 'wrong-leaf-repair-'}${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`);
  fs.writeFileSync(idFile, runId);
  const lock = path.join(OUT, '.lock');
  if (fs.existsSync(lock)) { const pid = Number(fs.readFileSync(lock, 'utf8')); try { process.kill(pid, 0); console.error(`another run (pid ${pid}) holds ${lock}`); process.exit(2); } catch { /* stale */ } }
  fs.writeFileSync(lock, String(process.pid));
  const log = path.join(OUT, 'run.log');
  const say = (s) => { console.log(s); fs.appendFileSync(log, s + '\n'); };
  // The flag source's book claims: one holder per run directory, so a resumed run keeps (renews) its own books.
  const holder = `${os.hostname()}:${runId}`;
  const { claimBook, releaseAll } = await import('../lib/book-claims.mjs');
  const limits0 = flags ? await limitsSnapshot(db) : null;
  try {
    if (flags && apply) {
      const stop = await db.collection('ops_reports').findOne({ _id: STOP_REPORT_ID });
      if (stop && !stop.cleared_at) { say(`stopped: repair waves are stopped since ${stop.at} (${stop.why}); clear ops_reports ${STOP_REPORT_ID} after a person has read ${stop.run_id}`); return; }
    }
    // 1. select (kept across a re-run: the same pages are finished, not redrawn)
    const sel = fs.existsSync(path.join(OUT, 'items.jsonl')) ? { items: jsonl(path.join(OUT, 'items.jsonl')) }
      : sweep ? { items: sweepRows.slice(0, max), left: sweepRows.length > max ? { 'over --max-pages': sweepRows.length - max } : {} }
      : flags ? await selectFlags(db, { max, holder, job: process.env.JOB_NAME || runId })
        : await select(db, { max, queueFile: arg('queue', 'latest') === 'latest' ? latestQueue() : arg('queue'), includeContain627: has('include-contain-627') });
    if (sel.left) { fs.writeFileSync(path.join(OUT, 'items.jsonl'), sel.items.map((i) => JSON.stringify(i)).join('\n') + (sel.items.length ? '\n' : '')); fs.writeFileSync(path.join(OUT, 'select.json'), JSON.stringify({ ...sel, items: sel.items.length }, null, 1)); }
    const items = sel.items;
    if (flags && (!sel.left || sweep)) for (const b of new Set(items.map((i) => i.book_id))) {
      const c = await claimBook(db, { bookId: b, holder, job: runId, leaseMs: FLAG_LEASE_MS });
      if (sweep && !c.ok) { say(`stopped: book ${b} is claimed by another run`); return; }
    }
    say(`${runId}: ${items.length} page(s): ${JSON.stringify(Object.fromEntries(['contained', 'queued', 'flag', 'sweep'].map((s) => [s, items.filter((i) => i.source === s).length])))}${sel.left ? `; left out ${JSON.stringify(sel.left)}` : ''}${sel.pool != null ? `; flag pool ${sel.partial ? 'scanned so far ' : ''}${sel.pool} page(s) in ${sel.books} book(s)` : ''}`);
    if (!items.length) return;
    const pick = await pickHome();
    if (!pick) { say('stopped: no agy pool open'); return; }
    const env = { ...process.env, ...(pick.home ? { AGY_HOME: pick.home } : {}), TRANSLATE_FOLIO_MARKERS_CLI: '0', AGY_JOB: LANE, CLI_RUN_ID: runId };
    // 2. Opus correction, one page a call
    const sets = { 'correct-leaf': items.filter((i) => planFor(i) === 'correct-leaf'), correct: items.filter((i) => planFor(i) === 'correct') };
    const { claudeBlocked } = await import('../lib/model-limits.mjs');
    for (const [set, list] of Object.entries(sets)) {
      if (!list.length) continue;
      const blocked = claudeBlocked();
      if (blocked) { say(`stopped before the Opus correction: ${blocked.reason}`); break; }
      const dir = path.join(OUT, set);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'manifest.jsonl'), list.map((i) => JSON.stringify({ page_id: i.page_id, book_id: i.book_id, page_number: i.page_number, lang: i.lang })).join('\n') + '\n');
      const rc = await spawnP(['scripts/batch/ocr-convergence/correct.mjs', `--set-dir=${dir}`, '--model=opus', '--per-call=1', `--concurrency=${concurrency}`, `--job=${LANE}`, ...(set === 'correct-leaf' ? [`--instruction-file=${INSTRUCTION_FILE}`] : [])], { env, log });
      if (rc === 3) say(`correct.mjs ${set}: usage limit; the pages not answered are left for the next run`);
    }
    const metaOf = (it) => { const f = path.join(OUT, planFor(it), 'reads', `${it.page_id}.meta.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
    // 3. blind second read of every correction, and of the text it would replace
    const work = [];
    for (const it of items) {
      const m = planFor(it) === 'translate' ? null : metaOf(it);
      it.outcome = m?.outcome ?? (planFor(it) === 'translate' ? null : 'no-answer');
      if (it.outcome !== 'corrected') continue;
      const reads = path.join(OUT, planFor(it), 'reads');
      const image = path.join(reads, `ws-${it.page_id}`, `${it.page_id}.jpg`);
      const stored = path.join(OUT, planFor(it), 'stored', `${it.page_id}.txt`);
      if (!fs.existsSync(image) || !fs.existsSync(stored)) { it.outcome = 'no-answer'; continue; }
      work.push({ ...it, image, stored_text: fs.readFileSync(stored, 'utf8'), corr_text: fs.readFileSync(path.join(reads, `${it.page_id}.txt`), 'utf8') });
    }
    const { byPage, quota } = work.length ? await judgeAll(OUT, work, { home: pick.home, concurrency }) : { byPage: new Map(), quota: false };
    if (quota) say('second read: agy quota reached; pages without both verdicts are left for the next run');
    // 4. decide, and write the accepted corrections
    const toWrite = { 'correct-leaf': [], correct: [] };
    for (const it of items) {
      const j = byPage.get(it.page_id) ?? {};
      const d = decide(it, { outcome: it.outcome, stored: j.stored, corr: j.corr, corr2: j.corr2 });
      Object.assign(it, { step: d.step, result_why: d.why ?? null });
      if (d.step === 'write') {
        const w = work.find((x) => x.page_id === it.page_id);
        toWrite[planFor(it)].push({ page_id: it.page_id, by_eye: d.by_eye !== false, read_sha256: sha256(w.corr_text), verdict: 'read-matches-image', checked_by: `agy ${AGY_MODEL}, blind second read, ${d.by_eye === false ? 'rated better than the stored text in 2 of 2 calls, not accepted' : 'accepted in 2 of 2 calls and rated better than the stored text'} (${LANE})`, at: new Date().toISOString(), note: `fidelity ${j.corr.fidelity}/${j.corr2.fidelity} vs stored ${j.stored.fidelity}` });
      }
      it.final_verdict = d.step === 'write' ? j.corr : (it.outcome === 'corrected' || it.outcome === 'unchanged') ? j.stored ?? null : null;
    }
    for (const [set, rows] of Object.entries(toWrite)) {
      if (!rows.length) continue;
      const dir = path.join(OUT, set);
      // Accepted corrections and the flag source's better-twice-not-accepted ones are applied apart, so each page's
      // page_revisions reason says which test it passed.
      for (const accepted of [true, false]) {
        const group = rows.filter((r) => r.by_eye === accepted);
        if (!group.length) continue;
        const tag = accepted ? '' : '-guarded';
        const eye = accepted ? group.map(({ by_eye, ...r }) => r) : [];
        fs.writeFileSync(path.join(dir, `by-eye${tag}.jsonl`), eye.map((r) => JSON.stringify(r)).join('\n') + (eye.length ? '\n' : ''));
        fs.writeFileSync(path.join(dir, `only${tag}.json`), JSON.stringify(group.map((r) => r.page_id)));
        const test = accepted ? 'a blind Gemini second read accepted the correction twice and rated it better than the stored text'
          : 'a blind Gemini second read rated the correction better than the stored text twice but did not accept it; written with every writer guard on';
        await spawnP(['scripts/batch/cli-ocr.mjs', 'apply', `--out=${path.join(dir, 'reads')}`, `--only=${path.join(dir, `only${tag}.json`)}`, `--by-eye=${path.join(dir, `by-eye${tag}.jsonl`)}`, `--mark-stale=${LANE}`,
          `--reason=${flags ? whyOcr : "v3#627 repair: a check found this page not carrying its own leaf's text, or badly misread"}; Opus corrected it against the image and ${test}`, ...(apply ? ['--apply'] : [])], { env, log });
      }
    }
    // which corrections are on the page now: the writer leaves a page_revisions row under the run id for each one
    // (cli-ocr.mjs may splice tags or put-backs into the text, so the text itself is not compared)
    for (const it of items.filter((i) => i.step === 'write')) {
      it.ocr_written = apply && !!(await db.collection('page_revisions').findOne({ run_id: `${runId}-ocr`, page_id: it.page_id, field: 'ocr' }, { projection: { _id: 1 } }));
      if (apply && !it.ocr_written) Object.assign(it, { step: 'left', result_why: 'refused by the cli-ocr.mjs apply guards (run.log)', final_verdict: byPage.get(it.page_id)?.stored ?? null });
    }
    // 5. translate, per the live table, then lift the withheld markers
    const tr = items.filter((i) => i.step === 'translate' || (i.step === 'write' && i.ocr_written));
    const t0 = new Date();
    if (apply && tr.length) {
      const { quota: tq } = await translatePages(db, OUT, tr, { env, apply, log, runId, ...(flags && { why: whyEn }) });
      if (tq) say('translation: quota reached; the rest is left for the next run');
      await liftWithheld(db, tr, t0);
    }
    for (const it of items) it.result = it.step === 'write' ? (it.translated ? 'corrected+translated' : it.no_english ? `corrected (${it.no_english}: no English needed)` : apply ? 'corrected, English not written' : 'would correct') : it.step === 'translate' ? (it.translated ? 'translated' : apply ? 'English not written' : 'would translate') : it.step;
    // 5b. the wave audit (flag source): a blind Gemini re-read of written English, before against after; the revert line
    const audit = flags && apply ? await auditWave(db, OUT, items, { runId, home: pick.home, concurrency, say }) : null;
    // 6. record, 7. release
    for (const it of items) if (it.outcome === 'contain') { const m = metaOf(it); it.contain_reason = m?.reason ?? null; it.contain_model = m?.model && m.model !== m.model_requested ? m.model : null; }
    const rec = apply ? await record(db, OUT, items, byPage, { runId, pool: pick.name }) : { inserted: 0, dry_run: true };
    if (apply && flags) rec.contain_rows = (await recordContain(db, OUT, items, { runId })).inserted ?? 0;
    const rel = await releaseRepaired(db, { apply, bookIds: new Set(items.map((i) => i.book_id)) });
    fs.writeFileSync(path.join(OUT, 'ledger.jsonl'), items.map(({ final_verdict, ...i }) => JSON.stringify({ ...i, final: final_verdict ? { fidelity: final_verdict.fidelity, accept: final_verdict.accept } : null })).join('\n') + '\n');
    const by = {}; for (const i of items) by[i.result] = (by[i.result] || 0) + 1;
    const summary = { run_id: runId, apply, source: sweep ? 'sweep' : flags ? 'flags' : 'queue', ...(sweep && { sweep: sweepInfo }), pool: pick.name, pages: items.length, by_result: by, book_checks_rows: rec.inserted ?? 0, holds_released: rel.released.length, holds_kept: rel.kept, undo: [`revert-run.mjs --run-id ${runId}-ocr`, `revert-run.mjs --run-id ${runId}`],
      ...(flags && { books: new Set(items.map((i) => i.book_id)).size, contain_rows: rec.contain_rows ?? 0, audit, usage: usageOf(OUT), limits: { start: limits0, end: await limitsSnapshot(db) } }) };
    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
    say(`== ${runId} done: ${JSON.stringify(summary)}`);
  } finally {
    if (flags) await releaseAll(db, holder);
    fs.rmSync(lock, { force: true });
  }
}

async function main() {
  const cmd = process.argv[2];
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  try {
    if (cmd === 'run') await run(db);
    else if (cmd === 'pending') {
      const sel = await select(db, { max: Number(arg('max-pages', 1000)), queueFile: arg('queue', 'latest') === 'latest' ? latestQueue() : arg('queue'), includeContain627: has('include-contain-627') });
      console.log(JSON.stringify({ pages: sel.items.length, contained: sel.items.filter((i) => i.contained).length, queued: sel.items.filter((i) => !i.contained).length, queue: sel.queue, left_out: sel.left }));
    } else if (cmd === 'pending-flags') {
      const sel = await selectFlags(db, { max: Number(arg('max-pages', 80)) });
      const stop = await db.collection('ops_reports').findOne({ _id: STOP_REPORT_ID });
      console.log(JSON.stringify({ pages: sel.pool, books: sel.books, stopped: stop && !stop.cleared_at ? { at: stop.at, why: stop.why, run_id: stop.run_id } : null, left_out: sel.left }));
    } else if (cmd === 'report') {
      const dirs = process.argv.slice(3).filter((a) => !a.startsWith('--'));
      const summaries = dirs.map((d) => path.join(d, 'summary.json')).filter((f) => fs.existsSync(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
      if (!summaries.length) { console.error('report: no wave has a summary.json'); process.exitCode = 4; return; }
      const md = reportMarkdown(summaries, { label: arg('label', '') });
      if (has('post')) {
        const tmp = path.join(os.tmpdir(), `spare-fix-report-${process.pid}.md`);
        fs.writeFileSync(tmp, md);
        const { spawnSync } = await import('node:child_process');
        const r = spawnSync('gh', ['issue', 'comment', String(arg('issue', '930')), '-R', 'Embassy-of-the-Free-Mind/sourcelibrary-v3', '--body-file', tmp], { encoding: 'utf8' });
        fs.rmSync(tmp, { force: true });
        if (r.status) { console.error(r.stderr); process.exitCode = 1; } else console.log(r.stdout.trim());
      } else console.log(md);
    } else if (cmd === 'release') console.log(JSON.stringify(await releaseRepaired(db, { apply: has('apply') })));
    else { console.error('usage: wrong-leaf-repair.mjs run|pending|pending-flags|report|release (see the header)'); process.exitCode = 2; }
  } finally { await client.close(); }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
