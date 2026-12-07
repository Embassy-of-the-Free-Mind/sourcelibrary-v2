#!/usr/bin/env node
// PRIOR ART: scripts/batch/cli-translate-lane.mjs and cli-ocr-lane.mjs — the runners this copies (count/run, per-day
// output folder, ledger of pages not to retry, exit-3 stop) and whose readers it drives unchanged; they take books the
// pipeline HELD for a CLI lane, not books a reader asked for. scripts/lib/translation-request-eligibility.mjs — the
// read-side gates, reused (#4482). scripts/audit/nearly-finished-translations.mjs — ranks requested books, acts on
// none. scripts/maintenance/notify-addressed-feedback.mjs — the backstop mailer for rows addressed by hand; it keeps
// its own copy of the email template, so this lane imports the canonical one instead. The 2026-10-28 hand run
// (scratchpad/_tmp-treq-notify.mts, _tmp-treq-ids.mjs on main) is the reference this productises (#7599).
/**
 * reader-request-lane — answer readers' "request translation" rows on the subscription CLIs, and email them (#7599).
 *
 * WHO RUNS IT: cron on a Hetzner box whose `agy` (and, for Opus rows, `claude`) is signed in, or a session by hand.
 * No paid API: OCR goes through `agy -p` (cli-ocr.mjs read --stop-on-quota), translation through the book's CLI row
 * (cli-translate.mjs / claude-translate.mjs), and both write through their own apply step with every guard.
 * The pool is the caller's: set AGY_HOME on the cron line.
 *
 *   node --env-file=.env.production.local scripts/batch/reader-request-lane.mjs count [--since=2026-10-01]
 *   node --env-file=.env.production.local scripts/batch/reader-request-lane.mjs run --out=DIR [--max-pages=200]
 *        [--max-book-pages=800] [--apply]
 *
 * WHICH REQUESTS. Open `feedback` rows whose message is the site's "Translation requested for …" prompt, with a
 * /book/<id>/page/<id> URL. Each is judged by requestVerdict (dark or unresolvable → refuse; repeats → one per page;
 * a tail over --max-book-pages → a person) with two lane options: a page with no OCR is not refused (this lane OCRs
 * first), and a hold in LANE_HOLDS — holds that mean "waiting for a lane", never a containment — does not refuse.
 * The book stays held either way: the lane translates, it never releases (Derek's held books stay held).
 * A book held for the Siku lane (SIKU_LANE_HOLDS), while that lane runs, is judged the same way but not worked here: its verdict is `siku`, and
 * siku-translate-lane.mjs reads these verdicts and takes the book first, in its own reader with its own leaf lines and
 * pool (#7690). A page with no OCR is refused for such a book: that lane does not OCR. NOTIFY below answers the reader.
 * The pipeline pause and the spend dial govern paid Batch work; this lane spends subscription quota only, like
 * cli-translate-lane, so the brake is not read. Its gate is laneQuota('agy-flash-translate') and the readers' exit 3.
 *
 * WHAT IT DOES TO A BOOK. Requested pages first, then the rest of the book in page order (a scoped book: its scoped pages only, SCOPE), inside the run's page
 * budget:
 *   1. pages with no OCR → agy 3.8 Flash-low fresh read. #7517 measured a fresh Flash-low read on German below the
 *      lite>agy-flash-low route (16/30 accepted, 12 cut by Gemini's filter) but, with lite where it was cut, above
 *      lite alone (24/30 vs 21/30). Here a cut page is ledgered and stays unread, so the Batch lane reads it with lite
 *      later: the same composite. A spread book (cli-ocr-lane's spreadReason) waits for a person.
 *   2. untranslated pages → the book's cli row in translation-routing-table.json, else agy 3.8 Flash
 *      (CLI_TRANSLATE_LANES). The reader's OCR-first gate (exit 2: mostly flash-lite OCR, no ocr_checked on the row)
 *      is honoured, never overridden:
 *   3. on the gate, the book's Flash-Lite pages go to the re-read (#8395): `cli-ocr-lane.mjs correct --reread-per-call=4
 *      --book=ID --first=<requested>` (`--reread-languages=Latin` for Latin), in the day folder the gex45 latin-first cron
 *      uses (rereadOutDir under LATIN_FIRST_ROOT: one ledger, one set of claims, so no page is re-read twice on a box),
 *      on this run's pool (AGY_HOME) and behind the re-read's own quota floor: one chunk (REREAD_CHUNK) a book a run, or
 *      every requested page, and the pages it tried take the page budget. Then
 *      the pages that no longer rest on an unchecked Flash-Lite draft are translated, requested first. The rest wait,
 *      and the summary line names a book whose language the re-read does not serve (Latin, German and French print).
 *      Claims and the ledger are one box's: on another box the guard is the page's REREAD_LANE stamp and apply's
 *      "page rewritten since the read" check, which cost a duplicate read at worst, never a duplicate write.
 *
 * NOTIFY. With --apply, every open request whose page now has English (> 30 chars) is marked addressed exactly as
 * PATCH /api/feedback/[id] does (addressed_*, reply_message) and emailed through src/lib/feedback-reply-email.ts,
 * stamped reply_sent_at / reply_recipient. One email per reader per book; the reader's other rows on that book are
 * marked silently. The email says whether the whole book is now in English, whether the rest is underway (only when
 * this lane is working on it), and links up to two other editions of the work that are readable in English.
 * Reserved-domain addresses (RFC 2606/6761) are marked without an email.
 *
 * Writes DIR/summary.json and, when anything happened, one ntfy line to the alarm topic.
 *
 * SCOPE (#406). Two kinds of book are served for the asked pages only, each with NEIGHBOURS pages either side, in every
 * step: a book whose untranslated tail is over --max-book-pages (it used to go to a person, so an 849-page book's one page
 * waited on the whole tail), and a book held for anything but the CLI translation lane (READER OVERRIDE: Derek
 * 2026-11-16, a reader's request overrides a scans-only hold for the requested pages only; the hold stays). Since #406
 * the override covers every hold that waits for a lane or a decision (LANE_HOLDS, paddle-print-6101 among them) and a
 * Siku-lane hold while that lane is paused; never a containment, wrong-leaf or awaits-Derek hold. The re-read
 * gets `--reader-hold=<reason> --first=<scope> --first-only`, so the held book is in its frame for those pages.
 *
 * CANNOT SERVE (#406). A gate that can never pass for a request is a refusal with its reason, not `work` retried every
 * two hours: a page in a book the re-read cannot read (not visible). cannotServe() names it.
 * REFUSED ROUTE (#1346; FRESH READ, #406, before it). A requested page, print or handwritten, on an unchecked Flash-Lite
 * transcription in a language the re-read does not serve (Persian, Sanskrit, Chinese …) is read by its router cell's
 * route (refusedRoute: the cell's bound route when this lane runs it, else the untested route, agy then Opus), each
 * read checked against the image by Opus (reader-request-check.mjs; method reader-request-route-1346), and only a read
 * that passes is written, through cli-ocr.mjs apply --by-eye, then translated. Only the asked pages; the rest of the
 * book keeps its draft. A page no read passes keeps it too, and its reader gets "not yet" (WAITING names it). Before
 * #1346 a handwritten page was refused here for a person nobody assigned (2 to 15 days' wait).
 * A spread suspect (#523) stops the book's OCR only: pages that already have OCR are still translated.
 *
 * RETRY (#406). A requested page stamped `translation.health_blocked` for an output defect (RETRY_HEALTH: the last
 * model's English was refused as collapsed, runaway, …) is translated again on the book's CLI row; apply's door judges
 * the new English and stamps the page again if it fails, and the lane's ledger keeps it from a second try. Unrequested
 * stamped pages stay out, as do source-side stamps. Before this a Dutch request (p593, `collapsed`) was `work` every two
 * hours and no command ever ran: the selector dropped the page, and the tail counted it. The neighbour door's refusals
 * (neighbour-leak, absorbs-neighbour) are output-side and retried too.
 * RETRY DAILY (#406). A requested page the lane tried and did not write is tried again once RETRY_ASKED_HOURS have passed
 * (ledgerSkip), and that pass reads afresh (`--fresh`): the kept read is the one that was refused. Before this the ledger
 * kept it out for good (an Ambones request waited 118 h). Unrequested pages stay ledgered.
 *
 * NO SILENT BRANCH (#406). A `work` book that ends with no command, or with commands and nothing written, carries a
 * `note` naming each requested page's reason (askedWhy; silentOutcome is the backstop), printed and read by WAITING and
 * STALL.
 *
 * WAITING (#406). Every request open more than WAIT_HOURS whose page still has no English is named in one ntfy line
 * with what blocks it (waitingLines), a "not yet" reply marked, not hidden; the line goes at most once a day, and lists
 * every waiting request each time (waitingDue, DIR/../request-paged.json). The STALL page below
 * only fires when the whole lane emails no one; one reader answered hid six waiting (v2#8395, then #406).
 *
 * STALL (#8395). The lane emailed no one from 30 Oct to 8 Nov and nobody knew. When requests are open (Siku-lane rows
 * aside) and every run of the last STALL_DAYS (summary.json in DIR's siblings) emailed no one, it sends one high-priority
 * ntfy line naming each blocked book and its reason (blockers), at most once a day (DIR/../stall-paged.json).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { requestVerdict, repeatReasons, REQUEST_MESSAGE, parseRequestUrl } from '../lib/translation-request-eligibility.mjs';
// Moved to the lib (#8519) so cli-ocr-lane.mjs's REST YIELDS can read requests without importing this lane; re-exported.
export { REQUEST_MESSAGE, parseRequestUrl };
import { translateLaneForBook, isTranslatablePage, SKIP_TRANSLATION_PAGE_TYPES } from '../lib/translate-core.mjs';
import { CLI_TRANSLATE_LANES, CLI_TRANSLATE_HOLD, AGY_TRANSLATE_ENGINE } from '../lib/translation-routing.mjs';
import { CLI_FLASH_OCR_HOLD } from '../lib/ocr-routing.mjs';
import { SIKU_LANE_HOLDS } from '../lib/hold-reasons.mjs';
import { laneQuota } from '../lib/lane-quota.mjs';
import { isReadableInEnglish, VISIBLE_PAGE_MATCH } from '../lib/page-counts.mjs';
import { UNTRANSLATED, readerArgs } from './cli-translate-lane.mjs';
import { UNREAD, spreadReason, CORRECT_LANGUAGES, LATIN_FIRST_ROOT, rereadOutDir, readerImageSetWait } from './cli-ocr-lane.mjs';
import { uncheckedLite } from '../lib/ocr-first-gate.mjs';
import { HOLD_STATUS } from '../lib/pipeline-hold.mjs';
import { ntfyCurlSync } from '../lib/ntfy-send.mjs';
import { NEIGHBOUR_LEAK_REASON, ABSORBS_NEIGHBOUR_REASON } from '../lib/neighbour-guard.mjs';
import { loadCurrentTable, boundRoute } from '../lib/router-binding.mjs';
import { AGY_BULK_MODEL, AGY_BULK_HISTORY, AGY_FLASH_LOW, agyRouteStage, routeForModel } from '../lib/agy-bulk-model.mjs';
import { recordRouteChecks, METHOD_ID as ROUTE_CHECK_METHOD } from './reader-request-check.mjs';
import { bookImageSet, imageSetReadRefusal, imageSetWaitReason } from '../lib/image-set-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** OCR model for pages with none: the agy bulk model (#7517; 3.8 Flash low until 2026-12-01, Gemini 4 Hydrogen low since, v3 #1472). */
export const OCR_MODEL = AGY_BULK_MODEL;
/** Translation lane for a book with no cli row. */
export const DEFAULT_TRANSLATE_ENGINE = AGY_TRANSLATE_ENGINE;
/** A tail over this many pages goes to a person (--max-book-pages). */
export const BOOK_CEILING = 800;
/** `translation.data` longer than this counts as English (translation-request-eligibility's own test). */
const TRANSLATED_MIN_CHARS = 30;
/**
 * Holds that mean "this book waits for a lane or for demand", which a reader's request is. Anything else — every
 * containment, wrong-leaf, invented-text or awaits-Derek hold, and the Paddle lanes that own their books — stays
 * refused (the Siku lane's own holds become a `siku` verdict, judgeRequest). An allowlist, so a new hold reason is
 * refused until someone adds it here (#6122).
 */
export const LANE_HOLDS = Object.freeze([
  CLI_FLASH_OCR_HOLD.reason,       // waiting for the agy OCR lane
  CLI_TRANSLATE_HOLD.reason,       // waiting for the CLI translation lane
  'scans-only-publish-7176',       // published as scans, processing waits for demand
  'scans-only-publish-7270',
  'acquisition-wave-2026-10-images-only',
  'acquisition-wave-2026-10b',
  'preview-stub-first-read-8181',  // marked complete on a 25-page sample, waiting for the first-read lane
  'paddle-print-6101',             // Paddle print OCR written, waiting for a decision on its translation (#6101; #406)
]);
// RFC 2606 / 6761 reserved names (notify-addressed-feedback.mjs): mail there cannot be delivered.
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|test|invalid|localhost)$/i;

/** The provenance suffix naming the feedback rows behind a write: "; from reader feedback <id>, <id>", or ''. */
export const feedbackNote = (ids) => (ids?.size ? `; from reader feedback ${[...ids].join(', ')}` : '');

/** The title as the request message quotes it, shortened the way the hand run did. */
export function requestTitle(message) {
  const full = String(message || '').match(/for "(.+?)" \(/)?.[1] ?? 'the book';
  return full.length > 80 ? full.split('. ')[0].slice(0, 120) : full;
}

/**
 * The reply sentence(s). `bookDone`: no untranslated page left. `underway`: this lane is translating the rest.
 * `editions`: [{ year, url }] of other editions readable in English. `alsoPages`: other requested page numbers
 * answered in the same email.
 */
export function replyText({ title, pageNumber, alsoPages = [], bookDone, underway, editions = [] }) {
  const parts = [`The page you asked about in "${title}" (page ${pageNumber}) now has an English translation.`];
  if (alsoPages.length) parts.push(`${alsoPages.length === 1 ? `Page ${alsoPages[0]}, which you also asked about, is` : `Pages ${alsoPages.join(', ')}, which you also asked about, are`} translated too.`);
  if (bookDone) parts.push('The whole book now has an English translation.');
  else if (underway) parts.push('We are transcribing and translating the rest of the book now.');
  if (!bookDone && editions.length) {
    const list = editions.map((e) => `${e.year ?? 'another edition'} (${e.url})`).join(' and ');
    parts.push(editions.length === 1 ? `Another edition of the same work is already readable in English: ${list}.` : `Other editions of the same work are already readable in English: ${list}.`);
  }
  return parts.join(' ');
}

function run(args, env) {
  console.log(`$ node ${args.map((a) => path.relative(process.cwd(), a) || a).join(' ')}`);
  return spawnSync(process.execPath, args, { stdio: 'inherit', env: { ...process.env, CLI_JOB_NAME: 'reader-request-lane-7599', AGY_JOB: 'reader-request-lane-7599', ...env } }).status;
}

/** Hours before a REQUESTED page the lane tried and did not write is tried again (RETRY DAILY, #406). */
export const RETRY_ASKED_HOURS = 24;
/**
 * The ledger's page ids not to try this run, and the requested ones it lets through again (`retry`). A page the lane
 * tried and did not write stays out, except a page in `asked` whose last try is RETRY_ASKED_HOURS old: a reader is
 * waiting on it, and the retry reads afresh (a kept read handed the same refused English back, #406 Ambones p16).
 */
export function ledgerSkip(rows, { asked = new Set(), now = Date.now() } = {}) {
  const last = new Map();
  // A `released` row (#406) cancels the page's earlier rows: a try that read nothing it could write, e.g. a book the
  // image-set gate held at the write. A later try is ledgered again as usual.
  for (const r of [...rows].sort((a, b) => String(a?.at ?? '').localeCompare(String(b?.at ?? '')))) {
    if (!r?.page_id) continue;
    if (r.outcome === 'released') last.delete(r.page_id);
    else last.set(r.page_id, r.at ?? '');
  }
  const skip = new Set(), retry = new Set();
  for (const [id, at] of last) {
    if (asked.has(id) && now - Date.parse(at || 0) >= RETRY_ASKED_HOURS * 3_600_000) retry.add(id);
    else skip.add(id);
  }
  return { skip, retry };
}
const ledgerRows = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const byIdOr_id = (id) => ({ $or: [{ id }, ...(ObjectId.isValid(id) && String(id).length === 24 ? [{ _id: new ObjectId(id) }] : [])] });
const BOOK_PROJECTION = { id: 1, title: 1, language: 1, visible: 1, hidden_reason: 1, pages_count: 1, publication: 1, image_source: 1, publisher: 1, work_id: 1, year: 1, needs_splitting: 1, pipeline_auto: 1, translation_state: 1 };

/**
 * `translation.health_blocked` reasons a reader's request retries (RETRY, #406): the stamp says the last model's ENGLISH
 * was refused (assessTranslationHealth: a collapsed, runaway, echoed … output), not that the page cannot be translated.
 * Another engine's read is judged by the same door at apply, which stamps the page again if it fails. A source-side
 * stamp (illegible_source, ocr_loop, truncated, translate_gate) is not retried: the same OCR would fail the same way.
 */
// The neighbour door's two refusals (neighbour-guard.mjs) judge the OUTPUT against its neighbours' English, so they are
// output-side too: a Krug request (p87, absorbs-neighbour) was read as a source-side stamp and never retried (#406).
export const RETRY_HEALTH = Object.freeze(['collapsed', 'runaway', 'echo', 'recited', 'stray-script', 'hidden-meta', 'reasoning-leak', 'leaf-seam', 'leaf-drift', NEIGHBOUR_LEAK_REASON, ABSORBS_NEIGHBOUR_REASON]);
/** No English on the page, whatever stamp it carries: what a translation pass must change (ledgerLeft, RETRY). */
const NO_ENGLISH = Object.freeze({ $or: [{ 'translation.data': { $exists: false } }, { 'translation.data': null }, { 'translation.data': '' }] });
/** The UNTRANSLATED match without its health-stamp clause, plus that clause relaxed for `retry` ids (RETRY_HEALTH). */
export function untranslatedMatch(bookId, retry = null) {
  const base = { ...UNTRANSLATED };
  delete base['translation.health_blocked'];
  const stamp = [{ 'translation.health_blocked': { $exists: false } }, ...(retry?.size ? [{ id: { $in: [...retry] }, 'translation.health_blocked': { $in: RETRY_HEALTH } }] : [])];
  return { book_id: bookId, ...base, $and: [{ $or: stamp }] };
}

/**
 * A book's untranslated pages that can be translated today (translate-core's page test): a blank or no-body page has
 * no English to wait for, so it neither takes the page budget nor keeps a book from being "done". `retry`: requested
 * page ids whose earlier English was refused (RETRY_HEALTH), taken again.
 */
async function translatablePages(db, bookId, { retry = null } = {}) {
  const pages = await db.collection('pages').find(untranslatedMatch(bookId, retry), { projection: { id: 1, page_number: 1, page_type: 1, ocr: 1, 'translation.health_blocked': 1 } }).sort({ page_number: 1 }).toArray();
  return pages.filter((p) => isTranslatablePage(p).ok).map((p) => ({ id: p.id, page_number: p.page_number, lite: uncheckedLite(p), ...(handwritten(p) && { handwritten: true }), ...(rereadRefuses(p) && { reread_refuses: rereadRefuses(p) }), ...(p.translation?.health_blocked && { retry: p.translation.health_blocked }) }));
}

/**
 * Why each requested page with no English is not among the pages a pass can take (NO SILENT BRANCH, #406): a book
 * listed as `work` that ends with no command says why, and the reason reaches the WAITING and STALL lines through
 * `note`. `pages`: the requested pages as stored; `ledger`: this lane's page ids not to retry; `scope`: inScope.
 * Pure; one clause a page, '' when every requested page has English.
 */
export function askedWhy(pages, { ledger = new Set(), inScope = () => true } = {}) {
  const why = (p) => {
    if ((p.translation?.data || '').trim()) return null;
    if (ledger.has(p.id)) return `tried by this lane in the last ${RETRY_ASKED_HOURS} h and not written (reader-request-ledger.jsonl: retried afresh after ${RETRY_ASKED_HOURS} h)`;
    if (!inScope(p)) return 'outside the pages this book is served on';
    if (!(typeof p.ocr?.data === 'string' && p.ocr.data)) return 'no OCR, and the OCR step did not take it';
    const t = isTranslatablePage(p);
    if (!t.ok) return `the translator will not take it (${t.reason})`;
    const hb = p.translation?.health_blocked;
    if (hb) return RETRY_HEALTH.includes(hb) ? `its earlier English was refused (${hb}) and the retry was not taken this run` : `the page is stamped health_blocked: ${hb} (a source-side refusal: the OCR needs a person)`;
    return 'translatable, but no pass took it';
  };
  return pages.map((p) => [p, why(p)]).filter(([, w]) => w).map(([p, w]) => `p${p.page_number}: ${w}`).join('; ');
}

/** Why the re-read cannot take this book's Flash-Lite pages, or null when it serves the book's language (#8395). */
export function rereadSkip(book) {
  const lang = String(book?.language || '');
  return /^Latin/.test(lang) || CORRECT_LANGUAGES.test(lang) ? null : `the re-read serves Latin, German and French print, not ${lang || 'a book with no language'}`;
}

/**
 * The re-read of one book's Flash-Lite pages (#8395), as the gex45 latin-first cron runs it (cli-ocr-lane.mjs RE-READ,
 * LATIN RE-READ): 4 pages a call, the same day folder under the same root (so its ledger and claims), the lane's pool
 * (AGY_HOME on the cron line) and its own quota floor. `first`: the requested page ids, read before the others.
 */
export function rereadArgs(book, { maxPages, first = [], date, apply, home = process.env.AGY_HOME, root = LATIN_FIRST_ROOT, deadlineMin = 60, readerHold = null, note = '' }) {
  return [path.join(HERE, 'cli-ocr-lane.mjs'), 'correct', '--reread-per-call=4', ...(/^Latin/.test(String(book.language || '')) ? ['--reread-languages=Latin'] : []),
    `--book=${book.id}`, ...(first.length ? [`--first=${first.join(',')}`] : []), ...(readerHold && first.length ? [`--reader-hold=${readerHold}`, '--first-only'] : []), `--out=${rereadOutDir(root, date)}`, `--max-pages=${maxPages}`,
    '--concurrency=1', '--book-chunk=40', `--deadline-min=${deadlineMin}`, `--agy-home=${home || 'default'}`, ...(note ? [`--reason-note=${note}`] : []), ...(apply ? ['--apply'] : [])];
}

/** Pages a book's re-read may take in one run: one re-read chunk, or every requested page, inside the run's budget. */
export const REREAD_CHUNK = 40;
/**
 * One chunk a book a run, so a book whose requested pages are not Flash-Lite (its gate tripped on the rest) cannot spend
 * the page budget another reader's lite pages wait on (#8395: 185 of 200 on such a book, 15 left for the next).
 */
export const rereadTake = ({ left, lite, requested = 0 }) => Math.max(0, Math.min(left, lite, Math.max(REREAD_CHUNK, requested)));

/** The re-read ledger's rows for one book since `since` (ISO): every page the re-read tried, with its outcome. */
export function rereadRows(file, bookId, since) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })
    .filter((r) => r.book_id === bookId && String(r.at) >= since);
}

/** Pages either side of a requested page that a scoped book is served with (SCOPE). */
export const NEIGHBOURS = 2;

/** The page ids a scoped book is served on: each requested page and NEIGHBOURS either side, by page number. */
export function scopeIds(pages, wanted, n = NEIGHBOURS) {
  const nums = pages.filter((p) => wanted.has(p.id)).map((p) => p.page_number);
  return new Set(pages.filter((p) => wanted.has(p.id) || nums.some((x) => Math.abs(p.page_number - x) <= n)).map((p) => p.id));
}

/** The hold the re-read must be told to admit for a reader's pages (READER OVERRIDE), or null when it is in frame anyway. */
export function readerHold(book) {
  const pa = book?.pipeline_auto;
  if (pa?.status !== HOLD_STATUS || !pa.hold?.reason) return null;
  return pa.hold.reason === CLI_TRANSLATE_HOLD.reason ? null : pa.hold.reason;
}

/**
 * Why this lane can never serve a request whose gates otherwise pass (CANNOT SERVE), or null. `lane`: the book's
 * translation lane (translateLaneForBook). Only a page that rests on an unchecked Flash-Lite transcription can be
 * stuck this way: the translation reader refuses it (the OCR-first gate) and only the re-read can lift it.
 */
export function cannotServe({ book, page, lane }) {
  if (!page || !uncheckedLite(page) || lane?.row?.adoption?.ocr_checked) return null;
  const skip = rereadSkip(book);
  // REFUSED ROUTE (#1346): a page the re-read does not serve, print or handwritten, is read by its cell's route and
  // checked against the image (workBook step 3, refusedRoute). Before #1346 a handwritten one was refused here and
  // waited for a person; a read that fails the check is still never written, so the reader gets "not yet" as before.
  if (!skip && !book.visible) return 'the page rests on an unchecked Flash-Lite transcription and the re-read reads visible books only';
  return null;
}

/** The stored read tags the page handwritten (or mixed): its cell is a manuscript cell (pageCell). */
export const handwritten = (page) => /<script>\s*(handwritten|mixed)/i.test(String(page?.ocr?.data || ''));

/**
 * Why the re-read (cli-ocr-lane.mjs correctablePages) never takes this page, or null: its stored read is tagged
 * handwritten, or is under 300 characters. Those two rules hold in every language the re-read serves, so a requested
 * page that meets one waits on the re-read for ever. Such a page goes to the REFUSED ROUTE instead (#406: Von zauberey
 * p5, a Latin manuscript leaf in a German book, ended "queue empty" every two hours and no line named it).
 */
export function rereadRefuses(page) {
  const text = String(page?.ocr?.data || '');
  if (/<script>\s*handwritten/i.test(text)) return 'the re-read takes no page its stored read tags handwritten';
  if ([...text].length < 300) return 'the re-read takes no page under 300 characters';
  return null;
}

/**
 * The router cell of a requested page on a Flash-Lite draft (REFUSED ROUTE): `<language>-lite/<script>`, the script from
 * the stored read's own tag (handwritten or mixed → manuscript, printed → print, else unknown), as the router table
 * names its cells (sanskrit-lite/manuscript, arabic-lite/print, …).
 */
export function pageCell(book, page) {
  const lang = String(book?.language || '').split(/[\s,;/(]+/)[0].toLowerCase() || 'unknown';
  const script = handwritten(page) ? 'manuscript' : /<script>\s*print/i.test(String(page?.ocr?.data || '')) ? 'print' : 'unknown';
  return `${lang}-lite/${script}`;
}

/** The route ids this lane can run: a fresh agy read, an Opus read (REFUSED ROUTE). A cell bound to agy-flash-low is
 * read by the agy bulk model and the route it records names that model (routeForModel, v3 #1472). */
export const RUNNABLE_ROUTES = Object.freeze({
  // every agy stage any bulk model has had (agy-flash-low, agy-h4-low, the swapped-in model's: v3 #1599), so a cell a
  // later build binds to the live model's stage is still one this lane runs
  ...Object.fromEntries([AGY_FLASH_LOW, ...AGY_BULK_HISTORY].map((m) => [agyRouteStage(m), ['agy']])),
  opus: ['opus'],
});
/** The doctrine route an UNTESTED cell gets (.claude/docs/routing.md): agy, then Opus where agy's read fails the check. */
export const UNTESTED_READERS = Object.freeze(['agy', 'opus']);

/**
 * REFUSED ROUTE (#1346): which route serves a requested page the lane refused before (a Flash-Lite draft in a language
 * the re-read does not serve). The cell's bound route when it is one this lane runs as measured (RUNNABLE_ROUTES);
 * otherwise (no cell, a cell that binds nothing, or one that binds a route this lane cannot run, such as `lite`, the
 * draft the gate refuses) the doctrine route: an agy read, then an Opus read when agy's fails. Every read is checked
 * against the image by Opus (reader-request-check.mjs) before it is written. Pure; `table` is loadCurrentTable().
 * Returns { cell, route, readers, bound, why }.
 */
export function refusedRoute({ book, page, table }) {
  const cell = pageCell(book, page);
  const row = table?.rows?.get(cell) ?? null;
  const bound = row ? boundRoute(row) : null;
  if (bound && RUNNABLE_ROUTES[bound]) return { cell, route: `${routeForModel(bound, OCR_MODEL)}>opus-check`, readers: [...RUNNABLE_ROUTES[bound]], bound, why: `cell ${cell} binds ${bound}` };
  const why = !row ? `no cell ${cell} in the router table` : !bound ? `cell ${cell} is ${String(row.decision || 'undecided').split(' (')[0]}` : `cell ${cell} binds ${bound}, which this lane does not run`;
  return { cell, route: routeForModel('agy-flash-low>opus-check>opus>opus-check', OCR_MODEL), readers: [...UNTESTED_READERS], bound, why: `${why}: the untested route` };
}

/**
 * One request's verdict with this lane's options. A Siku-held book the gates would pass becomes `siku`, never `auto`.
 * A tail over the ceiling is served on the requested pages (`scope: 'requested'`), not sent to a person (SCOPE), and a
 * request the lane can never serve is refused with the reason (CANNOT SERVE).
 */
export function judgeRequest({ book, page, tail, repeat, ceiling, sikuPaused = null }) {
  const hold = book?.pipeline_auto?.hold?.reason;
  // A Siku-held book waits for that lane only while it runs. Paused, it is a hold that waits for a decision, and the
  // READER OVERRIDE serves the asked pages here (#406: a 景岳全書 request waited 339 h behind a lane paused since 10-30).
  const siku = SIKU_LANE_HOLDS.includes(hold) && !sikuPaused;
  const verdict = requestVerdict({ book, page, tail, repeat, ceiling: Infinity, holdAllowed: SIKU_LANE_HOLDS.includes(hold) || LANE_HOLDS.includes(hold), ocrPending: !siku });
  if (siku && verdict.verdict === 'auto') return { ...verdict, verdict: 'siku', reason: `waits at the front of the Siku lane (#7690)${sikuPaused ? `, which is paused (${sikuPaused})` : ''}` };
  if (verdict.verdict !== 'auto') return verdict;
  const routed = translateLaneForBook(book);
  const never = cannotServe({ book, page, lane: routed.channel === 'cli' ? routed : null });
  if (never) return { verdict: 'refuse', reason: `lane cannot serve: ${never}`, pages: 0 };
  return tail > ceiling ? { ...verdict, scope: 'requested', reason: `book tail ${tail} pages > ceiling ${ceiling}: the requested pages only` } : verdict;
}

/** The Siku lane's pause file on its cron's default state dir (siku-translate-lane.mjs STATE_DIR; PAUSE / RESUME). */
export const SIKU_STOP = '/mnt/HC_Volume_105839809/siku-lane-5600/STOP';
const sikuPausedWhy = () => { try { return `STOP: ${fs.readFileSync(SIKU_STOP, 'utf8').split('\n')[0].slice(0, 120)}`; } catch { return null; } };

/** Every open request, resolved and judged. */
export async function judgeRequests(db, { ceiling = BOOK_CEILING, since = null } = {}) {
  const sikuPaused = sikuPausedWhy();
  const filter = since ? { message: REQUEST_MESSAGE, created_at: { $gte: since } } : { addressed: { $ne: true }, message: REQUEST_MESSAGE };
  const rows = await db.collection('feedback').find(filter).sort({ created_at: 1 }).toArray();
  const reqs = rows.map((row) => ({ row, ...(parseRequestUrl(row.page) ?? {}), at: row.created_at, email: row.email, ip_hash: row.ip_hash }));
  const repeats = repeatReasons(reqs.map((r) => ({ bookRef: r.bookRef, pageId: r.pageId, at: r.at, email: r.email, ip_hash: r.ip_hash })));
  const books = new Map(), tails = new Map();
  for (const [i, r] of reqs.entries()) {
    r.repeat = repeats.get(i);
    if (!r.bookRef) { r.verdict = { verdict: 'refuse', reason: 'no /book/…/page/… URL', pages: 0 }; continue; }
    if (!books.has(r.bookRef)) books.set(r.bookRef, await db.collection('books').findOne(byIdOr_id(r.bookRef), { projection: BOOK_PROJECTION }));
    r.book = books.get(r.bookRef);
    r.page = r.book ? await db.collection('pages').findOne({ book_id: r.book.id, ...byIdOr_id(r.pageId) }, { projection: { id: 1, page_number: 1, page_type: 1, ocr: 1, 'translation.data': 1 } }) : null;
    if (r.book && !tails.has(r.book.id)) {
      tails.set(r.book.id, await db.collection('pages').countDocuments({ book_id: r.book.id, ...VISIBLE_PAGE_MATCH, page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES }, $or: [{ 'translation.data': { $exists: false } }, { 'translation.data': null }, { 'translation.data': '' }] }));
    }
    r.verdict = judgeRequest({ book: r.book, page: r.page, tail: r.book ? tails.get(r.book.id) : 0, repeat: r.repeat, ceiling, sikuPaused });
  }
  return reqs;
}

/** Other editions of the work that a reader can already read in English (at most two, earliest first). */
async function englishEditions(db, book) {
  if (!book.work_id) return [];
  const others = await db.collection('books').find({ work_id: book.work_id, id: { $ne: book.id }, visible: true, pages_count: { $gt: 0 } }, { projection: { id: 1, year: 1, translation_state: 1 } }).toArray();
  return others.filter((b) => isReadableInEnglish(b.translation_state)).sort((a, b) => String(a.year ?? '').localeCompare(String(b.year ?? '')))
    .slice(0, 2).map((b) => ({ year: b.year ?? null, url: `https://sourcelibrary.org/book/${b.id}` }));
}

/** Requested pages first, then the rest in page order. */
export const requestedFirst = (pages, wanted) => [...pages.filter((p) => wanted.has(p.id)), ...pages.filter((p) => !wanted.has(p.id))];

/**
 * NO SILENT BRANCH (#406): a `work` book that ends with nothing to run gets a note naming each requested page's reason
 * (askedWhy), printed and carried to WAITING and STALL. A book whose requested pages all have English needs none.
 */
async function explain(out, { db, book, w, ledger, inScope, label, step }) {
  const asked = await db.collection('pages').find({ book_id: book.id, id: { $in: [...w.wanted] } }, { projection: { id: 1, page_number: 1, page_type: 1, ocr: 1, 'translation.data': 1, 'translation.health_blocked': 1 } }).sort({ page_number: 1 }).toArray();
  const why = askedWhy(asked, { ledger, inScope });
  if (out.note) return out;
  // Every requested page has English (another lane got there): nothing waits, and NOTIFY answers the reader.
  if (!why) { out.done_already = true; return out; }
  out.note = `${step}, no command run: ${why}`;
  console.log(`\n${label}: ${out.note}`);
  return out;
}

/** The slug of a cell id for a folder name. */
const cellDir = (cell) => cell.replace(/[^a-z0-9]+/gi, '-');

/**
 * REFUSED ROUTE (#1346): run each page's route (refusedRoute) on `pages` (requested pages only). Per reader in the
 * route: read the pages still waiting (agy: cli-ocr.mjs read --fresh on OCR_MODEL; opus: claude-ocr.mjs --reread
 * --fresh), check each read against its image (reader-request-check.mjs), move every read that failed out of the folder,
 * and apply the rest with their by-eye rows (cli-ocr.mjs apply --by-eye: every other guard stands). A page no read
 * passes keeps its draft and is named in out.note. Each page's last check is recorded in book_checks
 * (reader-request-route-1346). 'stop' when the lane must stop (quota, a tool's failure, a dry run), else 'done'.
 */
export async function serveRefused(db, pages, { book, dir, out, exec, job, APPLY, fromFeedback, label, imageSet = bookImageSet }) {
  // The image-set gate (v3#466) is asked first: cli-ocr.mjs apply refuses a book it holds, so an Opus read made before
  // would be spent for nothing, and the page would be ledgered as tried (#406: Von zauberey p5, an e-rara book while
  // e-rara's stop was latched on this box). A held book is not read and not ledgered; the reason is named.
  // A check that fails is not a hold: cli-ocr.mjs read and apply ask the gate again and refuse on their own.
  const gate = await imageSet(db, book.id).catch((e) => { console.log(`\n${label}: image-set check failed (${e.message}); the reader and apply ask it again`); return null; });
  const held = imageSetReadRefusal(gate) ?? imageSetWaitReason(gate);
  if (held) {
    out.refused_note = `refused route: not read, ${held}`;
    console.log(`\n${label}: REFUSED ROUTE not run for p${pages.map((p) => p.page_number).join(', p')}: ${held}`);
    return 'held';
  }
  const table = loadCurrentTable();
  const stored = await db.collection('pages').find({ id: { $in: pages.map((p) => p.id) } }, { projection: { id: 1, page_number: 1, ocr: 1 } }).toArray();
  const groups = new Map();
  for (const p of stored) {
    const r = refusedRoute({ book, page: p, table });
    if (!groups.has(r.route + r.cell)) groups.set(r.route + r.cell, { ...r, pages: [] });
    groups.get(r.route + r.cell).pages.push(p);
  }
  out.refused_routes = [];
  const unserved = [];
  for (const g of groups.values()) {
    console.log(`\n${label}: REFUSED ROUTE ${g.route} for p${g.pages.map((p) => p.page_number).join(', p')} (${g.why}; table ${table.name})`);
    const last = new Map();   // page id → { check, text, written }
    let pending = g.pages;
    const since = new Date();
    for (const [i, reader] of g.readers.entries()) {
      if (!pending.length) break;
      const sub = path.join(dir, 'refused', `${cellDir(g.cell)}-${i + 1}-${reader}`);
      fs.mkdirSync(sub, { recursive: true });
      const ids = path.join(sub, 'page-ids.json');
      fs.writeFileSync(ids, JSON.stringify(pending.map((p) => p.id)));
      const read = reader === 'agy'
        ? exec([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${sub}`, `--model=${OCR_MODEL}`, `--job=${job}`, '--stop-on-quota', '--fresh'])
        : exec([path.join(HERE, 'claude-ocr.mjs'), `--out=${sub}`, `--page-ids-file=${ids}`, '--model=opus', '--reread', '--fresh', '--per-call=1', '--concurrency=1', `--job=${job}`]);
      if (read === 3) { out.stopped = 'quota'; return 'stop'; }
      if (read !== 0) { out.note = `refused route: ${reader} reader exited ${read}`; return 'stop'; }
      const checked = exec([path.join(HERE, 'reader-request-check.mjs'), `--out=${sub}`]);
      if (checked === 3) { out.stopped = 'quota'; return 'stop'; }
      if (checked !== 0) { out.note = `refused route: the check exited ${checked}`; return 'stop'; }
      const checks = JSON.parse(fs.readFileSync(path.join(sub, 'checks.json'), 'utf8'));
      const passed = new Set(checks.filter((c) => c.pass).map((c) => c.page_id));
      // A failed read must not reach apply: a by-eye row saying "does not match" lifts nothing, but apply only asks for
      // one when the read shares under 40% of the stored words, so the read itself leaves the folder.
      const rejected = path.join(sub, 'rejected');
      for (const f of fs.readdirSync(sub).filter((x) => /\.(txt|meta\.json)$/.test(x))) {
        const id = f.replace(/\.(meta\.json|raw\.txt|txt)$/, '');
        if (!passed.has(id) && pending.some((p) => p.id === id)) { fs.mkdirSync(rejected, { recursive: true }); fs.renameSync(path.join(sub, f), path.join(rejected, f)); }
      }
      for (const c of checks) last.set(c.page_id, { check: c, text: readText(rejected, sub, c.page_id), written: false });
      if (passed.size) {
        const reason = `#1346 reader-request lane: refused-page route ${g.route} (cell ${g.cell}: ${g.why}), ${reader} read checked against the image by Opus (${ROUTE_CHECK_METHOD})${fromFeedback}`;
        const applied = exec([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${sub}`, `--by-eye=${path.join(sub, 'by-eye.jsonl')}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])]);
        if (!APPLY) { out.note = 'dry run: refused-route read checked, not written, so nothing to translate yet'; return 'stop'; }
        if (applied !== 0) { out.note = `refused route: apply exited ${applied}`; return 'stop'; }
      }
      const now = new Map((await db.collection('pages').find({ id: { $in: pending.map((p) => p.id) } }, { projection: { id: 1, ocr: 1 } }).toArray()).map((p) => [p.id, p]));
      for (const p of pending) {
        const o = now.get(p.id)?.ocr;
        if (o?.updated_at && new Date(o.updated_at) >= since && !/flash-lite/i.test(String(o.model || '')) && last.has(p.id)) last.set(p.id, { ...last.get(p.id), written: true, text: o.data });
      }
      pending = pending.filter((p) => !last.get(p.id)?.written);
    }
    const rows = g.pages.filter((p) => last.has(p.id)).map((p) => ({ page_id: p.id, ...last.get(p.id) }));
    const rec = await recordRouteChecks(db, rows, { runId: `${job}-${book.id}`, route: g.route, cell: g.cell, evidencePath: path.join(dir, 'refused'), apply: APPLY });
    if (rec?.failed?.length) console.log(`  book_checks: ${rec.failed.length} verdict(s) not recorded: ${JSON.stringify(rec.failed).slice(0, 300)}`);
    out.refused_routes.push({ cell: g.cell, route: g.route, pages: g.pages.length, written: rows.filter((r) => r.written).length });
    for (const p of pending) unserved.push(`p${p.page_number} (${g.cell}: ${last.get(p.id)?.check?.why ?? 'no read'})`);
  }
  // Named through lite_waiting (the page stays on its draft), which the OCR-first-gate note below carries to WAITING.
  if (unserved.length) out.refused_note = `refused route: no read passed the check against the image for ${unserved.join('; ')}`;
  return 'done';
}

/** The text of a checked read, wherever it now lies (the read folder, or its rejected/ subfolder). */
function readText(rejected, sub, id) {
  for (const d of [sub, rejected]) { try { return fs.readFileSync(path.join(d, `${id}.txt`), 'utf8'); } catch { /* not here */ } }
  return '';
}

export async function workBook(db, w, { OUT, LEDGER, APPLY, budget, job }) {
  const { book } = w;
  const label = `${book.id} ${String(book.title || '').slice(0, 40)}`;
  // Every write names the feedback rows that asked for it (Derek 2026-11-16: mark what reader feedback changed; no names).
  const fromFeedback = feedbackNote(w.feedback);
  const dir = path.join(OUT, book.id);
  const { skip: ledger, retry: retryLedger } = ledgerSkip(ledgerRows(LEDGER), { asked: w.wanted });
  if (retryLedger.size) console.log(`\n${label}: retry ${retryLedger.size} requested page(s) tried over ${RETRY_ASKED_HOURS} h ago and not written, read afresh`);
  const out = { book: book.id, ocr: 0, translated: 0, stopped: null, note: null, reader_hold: readerHold(book), ran: 0 };
  const exec = (args, env) => { out.ran++; return run(args, env); };
  // SCOPE: a scoped book's pages are the requested ones and their neighbours, in every step: a tail over the ceiling,
  // or a book held out of the lanes (READER OVERRIDE: the request overrides the hold for the asked pages only).
  const scope = w.scope === 'requested' || out.reader_hold ? scopeIds(await db.collection('pages').find({ book_id: book.id }, { projection: { id: 1, page_number: 1 } }).toArray(), w.wanted) : null;
  const inScope = (p) => !scope || scope.has(p.id);
  const ledgerLeft = async (take, filter, stage) => {
    const left = new Set((await db.collection('pages').find({ id: { $in: take.map((p) => p.id) }, ...filter }, { projection: { id: 1 } }).toArray()).map((p) => p.id));
    for (const p of take.filter((x) => left.has(x.id))) {
      let meta = null;
      try { meta = JSON.parse(fs.readFileSync(path.join(dir, stage, `${p.id}.meta.json`), 'utf8')); } catch { /* not read */ }
      fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: book.id, page_number: p.page_number, stage, exit: meta?.exit ?? null, error_class: meta?.error_class ?? (meta ? 'not_written' : stage === 'refused' ? 'no_read_passed_check' : 'not_read'), at: new Date().toISOString() }) + '\n');
    }
    if (left.size) console.log(`  ${left.size} ${stage} page(s) not written: ledgered, not retried`);
    return take.length - left.size;
  };

  // 1. OCR what has none.
  const unread = (await db.collection('pages').find({ book_id: book.id, ...UNREAD }, { projection: { id: 1, page_number: 1, crop: 1, cropped_photo: 1, split_from_spread: 1 } }).sort({ page_number: 1 }).toArray()).filter((p) => !ledger.has(p.id) && inScope(p));
  // A spread suspect stops the OCR, not the translation of pages already read (#406: a title page waited on it).
  const spread = unread.length ? spreadReason(book, unread) : null;
  if (spread) { out.note = `OCR waits for a person: ${spread}`; console.log(`\n${label}: ${out.note}`); }
  if (unread.length && !spread) {
    // Keep budget for requested pages that are read already and wait for English only (#406: an already-read title page
    // waited while the OCR of the book's other 167 pages spent the run).
    const readAsked = (await translatablePages(db, book.id)).filter((p) => w.wanted.has(p.id) && !ledger.has(p.id)).length;
    const take = requestedFirst(unread, w.wanted).slice(0, Math.max(0, budget.left - readAsked));
    if (!take.length && !readAsked) { out.stopped = 'page budget spent'; return out; }
    if (take.length) {
      budget.left -= take.length;
      const sub = path.join(dir, 'ocr');
      fs.mkdirSync(sub, { recursive: true });
      const ids = path.join(sub, 'page-ids.json');
      fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
      console.log(`\n${label}: OCR ${take.length} of ${unread.length} unread page(s) on ${OCR_MODEL}`);
      const read = exec([path.join(HERE, 'cli-ocr.mjs'), 'read', `--page-ids-file=${ids}`, `--out=${sub}`, `--model=${OCR_MODEL}`, `--job=${job}`, '--stop-on-quota']);
      if (read === 3) { out.stopped = 'quota'; return out; }
      if (read !== 0) { out.note = `OCR reader exited ${read}`; return out; }
      const applied = exec([path.join(HERE, 'cli-ocr.mjs'), 'apply', `--out=${sub}`, `--reason=#7599 reader-request lane: a reader asked for this book; fresh ${OCR_MODEL} read through agy (#7517)${fromFeedback}`, ...(APPLY ? ['--apply'] : [])]);
      if (!APPLY || applied !== 0) { out.note = APPLY ? `OCR apply exited ${applied}` : 'dry run: OCR not written, so nothing to translate yet'; return out; }
      out.ocr = await ledgerLeft(take, UNREAD, 'ocr');
    }
  }

  // 2. Translate what has no English: the requested pages whose earlier English was refused too (RETRY_HEALTH).
  const untranslated = (await translatablePages(db, book.id, { retry: w.wanted })).filter((p) => !ledger.has(p.id) && inScope(p));
  if (!untranslated.length) return explain(out, { db, book, w, ledger, inScope, label, step: 'nothing to translate' });
  const retried = untranslated.filter((p) => p.retry);
  if (retried.length) console.log(`\n${label}: retry ${retried.length} requested page(s) whose earlier English was refused (${retried.map((p) => `p${p.page_number} ${p.retry}`).join(', ')})`);
  const routed = translateLaneForBook(book);
  const lane = routed.channel === 'cli' ? routed : { engine: DEFAULT_TRANSLATE_ENGINE, ...CLI_TRANSLATE_LANES[DEFAULT_TRANSLATE_ENGINE], row: null };
  // One translation pass over `pages`: 'gate' when the reader's OCR-first gate refused it (the budget is given back),
  // 'done' when it was written, 'stop' otherwise (out says why).
  const translate = async (pages, sub) => {
    const take = requestedFirst(pages, w.wanted).slice(0, budget.left);
    if (!take.length) { out.stopped = 'page budget spent'; return 'stop'; }
    budget.left -= take.length;
    fs.mkdirSync(sub, { recursive: true });
    const ids = path.join(sub, 'page-ids.json');
    fs.writeFileSync(ids, JSON.stringify(take.map((p) => p.id)));
    console.log(`\n${label}: translate ${take.length} of ${pages.length} page(s) on ${lane.engine}${lane.row ? ` (row ${lane.row.id})` : ' (no cli row: default)'}`);
    const read = exec(readerArgs(lane, { ids, dir: sub, job, ocrChecked: lane.row?.adoption?.ocr_checked, fresh: take.some((p) => retryLedger.has(p.id)) }));
    if (read === 3) { out.stopped = 'quota'; return 'stop'; }
    if (read === 2) { budget.left += take.length; return 'gate'; }
    if (read !== 0) { out.note = `translation reader exited ${read}`; return 'stop'; }
    const reason = `#7599 reader-request lane: a reader asked for this book; ${lane.engine}${lane.row ? ` (row ${lane.row.id})` : ' (no cli row)'}${fromFeedback}`;
    const applied = exec([path.join(HERE, 'cli-translate.mjs'), 'apply', `--out=${sub}`, `--reason=${reason}`, ...(APPLY ? ['--apply'] : [])]);
    if (!APPLY || applied !== 0) { out.note = APPLY ? `translation apply exited ${applied}` : 'dry run: nothing written'; return 'stop'; }
    out.translated += await ledgerLeft(take, NO_ENGLISH, 'tr');
    return 'done';
  };
  if (await translate(untranslated, path.join(dir, 'tr')) !== 'gate') return out;

  // 3. The OCR-first gate (#8395): re-read the book's Flash-Lite pages, the requested ones first, on the re-read lane
  // (cli-ocr-lane.mjs correct --reread-per-call=4), then translate the pages that no longer rest on a Flash-Lite draft.
  // A page the re-read does not take (front or back matter, short, manuscript, a language it does not serve) keeps its
  // draft and waits; it is never translated over the gate.
  out.reread = 0;
  out.reread_skip = rereadSkip(book);
  const lite = untranslated.filter((p) => p.lite);
  // READER OVERRIDE: a book held out of the re-read's frame is re-read on its scoped pages only (`untranslated` is scoped).
  const override = out.reader_hold;
  if (!out.reread_skip && lite.length && budget.left > 0) {
    const first = lite.filter((p) => !p.reread_refuses && (override ? true : w.wanted.has(p.id))).map((p) => p.id);
    const n = override ? Math.min(budget.left, first.length) : rereadTake({ left: budget.left, lite: lite.length, requested: first.length });
    const date = new Date().toISOString().slice(0, 10);
    const since = new Date().toISOString();
    console.log(`\n${label}: OCR-first gate: re-read up to ${n} of ${lite.length} Flash-Lite page(s), requested first`);
    const code = n > 0 ? exec(rereadArgs(book, { maxPages: n, first, date, apply: APPLY, readerHold: override, note: fromFeedback.replace(/^; /, '') })) : 0;
    const rows = rereadRows(path.join(path.dirname(rereadOutDir(LATIN_FIRST_ROOT, date)), 'reread-ledger.jsonl'), book.id, since);
    out.reread = rows.filter((r) => r.outcome === 'written').length;
    // The re-read ledgers every page it tried, written or not; a dry run ledgers nothing, so count what it was allowed.
    budget.left -= APPLY ? rows.length : n;
    if (code !== 0) out.reread_note = `re-read exited ${code}`;
    // The reader held the book back (image-set gate, a latched source stop): the pages wait, unledgered, and the line says why (#406).
    const wait = n > 0 ? readerImageSetWait(path.join(rereadOutDir(LATIN_FIRST_ROOT, date), book.id), book.id) : null;
    if (wait) out.reread_note = `re-read held back: ${wait}`;
  }
  // REFUSED ROUTE (#1346, before it FRESH READ #406): the re-read does not serve this language, so each ASKED page on a
  // Flash-Lite draft, print or handwritten, is read by its cell's route (refusedRoute), every read checked against the
  // image by Opus, and only a read that passes is written, through cli-ocr.mjs apply and its guards. The page then no
  // longer rests on Flash-Lite and is translated below. The rest of the book keeps its draft and waits.
  // A language the re-read serves still has pages it never takes (rereadRefuses): an asked one goes the same way (#406).
  const refusedTake = lite.filter((p) => w.wanted.has(p.id) && (out.reread_skip || p.reread_refuses)).slice(0, budget.left);
  const refusedWhy = [...new Set(refusedTake.map((p) => (out.reread_skip ? null : p.reread_refuses)).filter(Boolean))];
  if (refusedWhy.length) console.log(`\n${label}: requested p${refusedTake.map((p) => p.page_number).join(', p')} not re-read (${refusedWhy.join('; ')}): the refused-page route`);
  if (refusedTake.length) {
    budget.left -= refusedTake.length;
    const served = await serveRefused(db, refusedTake, { book, dir, out, exec, job, APPLY, fromFeedback, label });
    if (served === 'stop') return out;
    if (served === 'held') budget.left += refusedTake.length;   // nothing read: the budget goes back, nothing is ledgered
    else out.ocr += await ledgerLeft(refusedTake, { 'ocr.model': { $regex: /flash-lite/i } }, 'refused');
  }
  const after = (await translatablePages(db, book.id, { retry: w.wanted })).filter((p) => !ledger.has(p.id) && inScope(p));
  const waiting = after.filter((p) => p.lite);
  const waitingAsked = waiting.filter((p) => w.wanted.has(p.id)).map((p) => p.page_number);
  if (waiting.length) {
    out.lite_waiting = `${waiting.length} page(s) still on Flash-Lite OCR${waitingAsked.length ? ` (requested p${waitingAsked.join(', p')})` : ''}: ${out.refused_note ?? out.reread_skip ?? out.reread_note ?? 'outside the re-read\'s frame or not reached this run'}`;
  }
  const ready = after.filter((p) => !p.lite);
  if (!ready.length) { out.note = `OCR-first gate: ${out.lite_waiting ?? 'nothing left to translate'}`; return out; }
  if (await translate(ready, path.join(dir, 'tr-after-reread')) === 'gate') out.note = 'OCR-first gate held after the re-read';
  else if (waitingAsked.length && !out.note) out.note = `OCR-first gate: ${out.lite_waiting}`;
  return out;
}

/**
 * The backstop of NO SILENT BRANCH (#406): a worked book that wrote, re-read and stopped on nothing, with no note, gets
 * one; null otherwise. A new early return in workBook can then be quiet only in its own words, never in the log.
 */
export function silentOutcome(res) {
  if (res.done_already || res.note || res.stopped || res.lite_waiting || res.reread_note || res.ocr || res.translated || res.reread) return null;
  return res.ran ? `ran ${res.ran} command(s) and wrote no page, with no reason recorded (the commands' output is above)`
    : 'worked, but no command ran and no reason was recorded: a branch of workBook returned without a note (#406)';
}

/**
 * May the reply say the rest of the book is underway? Only for a book this lane is still working on: it did something
 * this run, no gate stopped it, and it is not a held book served on the asked pages only (READER OVERRIDE): no lane
 * translates the rest of that one (#406: a reader of a scans-only book was told the rest was underway).
 */
export const underway = (b) => !b.note && !b.reader_hold && !!(b.ocr || b.translated || b.stopped);

/** Days of runs that emailed no one, with requests open, before the lane pages (#8395). */
export const STALL_DAYS = 3;
const DAY_MS = 86_400_000;

/**
 * Should this run page that the lane is stuck (#8395)? `summaries`: earlier runs' summary.json ({ at, notify }) plus this
 * one. Pages when requests are open, the lane has run for STALL_DAYS (a run at least that old is on disk), every run since
 * then emailed no one, and it has not paged in the last day (`lastPagedAt`).
 */
export function stalled({ summaries, open, now = Date.now(), lastPagedAt = null }) {
  if (!open) return false;
  if (lastPagedAt && now - Date.parse(lastPagedAt) < DAY_MS) return false;
  const since = now - STALL_DAYS * DAY_MS;
  const at = (s) => Date.parse(s?.at);
  if (!summaries.some((s) => at(s) <= since)) return false;
  return summaries.filter((s) => at(s) > since).every((s) => !(s.notify?.emailed > 0));
}

/**
 * The closing line's blockers (#406): every worked book that wrote no page for its readers, each with what stopped it.
 * Before, the line named only books the re-read does not serve, so a run that wrote nothing for three readers named one.
 */
export function closingBlockers(books) {
  return books.filter((b) => !b.done_already && !((b.ocr ?? 0) + (b.translated ?? 0) + (b.reread ?? 0)))
    .map((b) => `${String(b.title ?? b.book).slice(0, 40)}: ${b.note ?? b.lite_waiting ?? b.reread_note ?? (b.stopped ? `stopped: ${b.stopped}` : null) ?? b.reread_skip ?? 'no page written and no reason recorded'}`);
}

/** Each blocked book once, with its reason: a book this run stopped on, and a request the gates sent to a person. */
export function blockers(summary, reqs) {
  const out = new Map();
  for (const b of summary.books) {
    const why = b.note ?? b.lite_waiting ?? (b.stopped && b.stopped !== 'page budget spent' ? `stopped: ${b.stopped}` : null);
    if (why) out.set(b.book, `${b.title.slice(0, 50)} — ${why}${b.reread_skip && !why.includes(b.reread_skip) ? ` (${b.reread_skip})` : ''}`);
  }
  for (const r of reqs) {
    const id = r.book?.id ?? r.bookRef ?? String(r.row._id);
    if (['human', 'refuse'].includes(r.verdict.verdict) && !out.has(id)) out.set(id, `${String(r.book?.title || r.row.page || '').slice(0, 50)} — ${r.verdict.verdict}: ${r.verdict.reason}`);
  }
  return [...out.values()];
}

/** Hours a request may wait with no English before it is named (WAITING, #406). */
export const WAIT_HOURS = 24;

/**
 * The requests to name (WAITING): every one open over WAIT_HOURS whose page still has no English (`translated` false),
 * each with its blocker: the verdict's reason, else what this run's work on the book said, else "no page written yet".
 * A request a person answered "not yet" stays on the list, marked, because it is still unserved. All of them, every time
 * the line is sent: on 2026-11-26 the line named 1 of 9 requests past 24 h, because answered rows were dropped and each
 * row was paged once a day on its own clock, so a run named only the rows that came due (#406). The caller sends the
 * line at most once a day (waitingDue).
 */
export function waitingLines({ reqs, summary, now = Date.now() }) {
  const byBook = new Map((summary?.books ?? []).map((b) => [b.book, b]));
  const out = [];
  for (const r of reqs) {
    const id = String(r.row._id);
    if (r.translated || r.verdict?.verdict === 'done') continue;
    if (!r.at || now - new Date(r.at).getTime() < WAIT_HOURS * 3_600_000) continue;
    const b = r.book ? byBook.get(r.book.id) : null;
    const work = b && (b.note ?? b.lite_waiting ?? b.reread_note ?? (b.stopped ? `stopped: ${b.stopped}` : null));
    const blocker = r.verdict?.verdict !== 'auto' ? `${r.verdict.verdict}: ${r.verdict.reason}` : work ?? (b ? 'worked this run, no page written yet' : 'not reached this run');
    const hours = Math.floor((now - new Date(r.at).getTime()) / 3_600_000);
    const told = r.row.reply_sent_at ? ` [reader told "not yet" ${new Date(r.row.reply_sent_at).toISOString().slice(0, 10)}]` : r.row.reply_draft ? ' [reply drafted]' : '';
    out.push({ id, hours, line: `${id} ${String(r.book?.title || r.row.page || '').slice(0, 40)} p${r.page?.page_number ?? '?'} (${hours} h) — ${blocker}${told}` });
  }
  return out.sort((a, b) => b.hours - a.hours);
}

/**
 * Send the WAITING line this run? Yes when requests wait and it was last sent a day ago or more. `paged`: the
 * request-paged.json state, `{ at }`, or the per-request map `{ <id>: ISO }` an earlier version kept (its latest entry).
 */
export function waitingDue({ waiting, paged = {}, now = Date.now() }) {
  if (!waiting.length) return false;
  const last = paged.at ?? Object.values(paged).filter((v) => typeof v === 'string').sort().at(-1);
  return !last || now - Date.parse(last) >= DAY_MS;
}

/** Earlier runs' summaries in the lane's folder (one subfolder a run), the last few days only. */
function readSummaries(parent, now = Date.now()) {
  if (!fs.existsSync(parent)) return [];
  return fs.readdirSync(parent, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => {
    const f = path.join(parent, d.name, 'summary.json');
    try { return fs.statSync(f).mtimeMs > now - (STALL_DAYS + 2) * DAY_MS ? [JSON.parse(fs.readFileSync(f, 'utf8'))] : []; } catch { return []; }
  });
}

/**
 * Has this reader already had the answer? A reply sent after the page got its English (or with no date on that English)
 * has; a reply sent BEFORE it was a "not yet", and the reader still gets the lane's mail (#406: two readers told "not
 * yet" on 11-19 were marked answered on 11-26 and never told their page was in English).
 */
export function alreadyTold(row, page) {
  if (!row?.reply_sent_at) return false;
  const english = page?.translation?.updated_at ? new Date(page.translation.updated_at).getTime() : NaN;
  return !(new Date(row.reply_sent_at).getTime() < english);
}

/** Mark and email every open request whose page now has English. */
async function notify(db, { underwayBooks, APPLY }) {
  const { sendFeedbackReplyEmail } = await import('../../src/lib/feedback-reply-email.ts');
  const rows = await db.collection('feedback').find({ addressed: { $ne: true }, message: REQUEST_MESSAGE }).sort({ created_at: 1 }).toArray();
  const ready = [];
  for (const row of rows) {
    const ref = parseRequestUrl(row.page);
    if (!ref) continue;
    const book = await db.collection('books').findOne(byIdOr_id(ref.bookRef), { projection: { id: 1, work_id: 1, title: 1 } });
    const page = book && await db.collection('pages').findOne({ book_id: book.id, ...byIdOr_id(ref.pageId) }, { projection: { id: 1, page_number: 1, 'translation.data': 1, 'translation.updated_at': 1 } });
    if (!page || (page.translation?.data || '').trim().length <= TRANSLATED_MIN_CHARS) continue;
    ready.push({ row, ref, book, page });
  }
  // One email per reader per book: the earliest row carries it, the rest are marked silently.
  const groups = new Map();
  for (const r of ready) {
    const key = `${String(r.row.email || r.row.ip_hash || r.row._id).toLowerCase()}|${r.book.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const tally = { emailed: 0, silent: 0, failed: 0, ready: ready.length };
  for (const group of groups.values()) {
    const [first, ...rest] = group;
    const left = await db.collection('pages').countDocuments({ book_id: first.book.id, ...UNREAD }) + (await translatablePages(db, first.book.id)).length;
    const reply = replyText({
      title: requestTitle(first.row.message), pageNumber: first.page.page_number,
      alsoPages: [...new Set(rest.map((r) => r.page.page_number).filter((n) => n !== first.page.page_number))],
      bookDone: left === 0, underway: underwayBooks.has(first.book.id), editions: await englishEditions(db, first.book),
    });
    const link = `https://sourcelibrary.org/book/${first.ref.bookRef}/page/${first.ref.pageId}`;
    const email = String(first.row.email || '').trim();
    const deliverable = email.includes('@') && !RESERVED_DOMAIN.test(email.split('@')[1]);
    console.log(`${first.row._id} ${deliverable ? `→ ${email}` : '(no deliverable address)'}  p${first.page.page_number} ${requestTitle(first.row.message).slice(0, 50)}${rest.length ? ` (+${rest.length} silent)` : ''}\n   ${reply}`);
    if (!APPLY) continue;
    const base = { addressed: true, read: true, addressed_at: new Date(), addressed_by: 'reader-request-lane-7599', addressed_link: link };
    await db.collection('feedback').updateOne({ _id: first.row._id }, { $set: { ...base, addressed_action: `Translated by the reader-request lane (#7599). ${reply}`.slice(0, 1000), reply_message: reply.slice(0, 1000) } });
    for (const r of rest) {
      await db.collection('feedback').updateOne({ _id: r.row._id }, { $set: { ...base, addressed_link: `https://sourcelibrary.org/book/${r.ref.bookRef}/page/${r.ref.pageId}`, addressed_action: 'Translated (answered in the email for this reader\'s other request on the same book).' } });
      tally.silent++;
    }
    if (!deliverable || alreadyTold(first.row, first.page)) { tally.silent++; continue; }
    const ok = await sendFeedbackReplyEmail({ to: email, name: first.row.name, originalMessage: first.row.message, replyBody: reply, link });
    if (ok) { await db.collection('feedback').updateOne({ _id: first.row._id }, { $set: { reply_sent_at: new Date(), reply_recipient: email } }); tally.emailed++; } else tally.failed++;
  }
  return tally;
}

async function main() {
  const mode = process.argv[2];
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  if (!['count', 'run'].includes(mode)) { console.error('usage: reader-request-lane.mjs count | run --out=DIR [--max-pages=200] [--max-book-pages=800] [--apply]'); process.exit(2); }
  const APPLY = process.argv.includes('--apply');
  const OUT = arg('out') && path.resolve(arg('out'));
  const CEILING = Number(arg('max-book-pages') || BOOK_CEILING);
  if (mode === 'run' && !OUT) { console.error('run needs --out=DIR'); process.exit(2); }
  const LEDGER = OUT ? path.join(path.dirname(OUT), 'reader-request-ledger.jsonl') : null;

  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  // count --since=ISO judges every request since then, answered or not: a positive control for the gates, read only.
  const SINCE = mode === 'count' && arg('since') ? new Date(arg('since')) : null;
  const reqs = await judgeRequests(db, { ceiling: CEILING, since: SINCE });
  const by = {};
  for (const r of reqs) (by[r.verdict.verdict] ??= []).push(r);
  console.log(`open translation requests: ${reqs.length} — ${Object.entries(by).map(([k, v]) => `${k} ${v.length}`).join(' · ') || 'none'}`);
  for (const r of reqs.filter((x) => x.verdict.verdict !== 'auto')) {
    console.log(`  ${r.verdict.verdict.padEnd(6)} ${r.row._id} ${String(r.book?.title || r.row.page || '').slice(0, 50)} p${r.page?.page_number ?? '?'} — ${r.verdict.reason ?? ''}`);
  }
  // Books to work: one entry per book, visible first, then the oldest request.
  const work = new Map();
  for (const r of by.auto ?? []) {
    if (!work.has(r.book.id)) work.set(r.book.id, { book: r.book, wanted: new Set(), feedback: new Set(), first: r.at, pages: r.verdict.pages, scope: r.verdict.scope ?? null });
    work.get(r.book.id).wanted.add(r.page.id);
    work.get(r.book.id).feedback.add(String(r.row._id));
  }
  const queue = [...work.values()].sort((a, b) => (b.book.visible ? 1 : 0) - (a.book.visible ? 1 : 0) || new Date(a.first) - new Date(b.first));
  for (const w of queue) console.log(`  work   ${w.book.id} ${String(w.book.title || '').slice(0, 50)} — ${w.pages} page(s) without English, ${w.wanted.size} requested${w.scope ? ` (${w.scope} pages only: tail over the ceiling)` : ''}`);
  if (mode === 'count') { await client.close(); return; }

  const summary = { at: new Date().toISOString(), apply: APPLY, requests: reqs.length, verdicts: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])), books: [], notify: null, stopped: null };
  fs.mkdirSync(OUT, { recursive: true });
  if (queue.length) {
    const q = laneQuota('agy-flash-translate', { model: OCR_MODEL });
    if (!q.open) { summary.stopped = `quota: ${q.why}`; console.log(`skip work: lane ${q.lane} idles (${q.state}): ${q.why}`); }
    const budget = { left: Number(arg('max-pages') || 200) };
    const job = `reader-req-${new Date().toISOString().slice(0, 10)}`;
    for (const w of q.open ? queue : []) {
      const res = await workBook(db, w, { OUT, LEDGER, APPLY, budget, job });
      const silent = silentOutcome(res);
      if (silent) { res.note = silent; console.log(`\n${w.book.id} ${String(w.book.title || '').slice(0, 40)}: ${silent}`); }
      summary.books.push({ ...res, title: String(w.book.title || '').slice(0, 80), requested: w.wanted.size });
      if (res.stopped) { summary.stopped = res.stopped; break; }
    }
  }
  const underwayBooks = new Set(summary.books.filter(underway).map((b) => b.book));
  summary.notify = await notify(db, { underwayBooks, APPLY });
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  const pages = summary.books.reduce((s, b) => s + b.ocr + b.translated, 0);
  const reread = summary.books.reduce((s, b) => s + (b.reread ?? 0), 0);
  const unserved = closingBlockers(summary.books);
  const line = `reader requests: ${reqs.length} open (${Object.entries(summary.verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}); ${summary.books.length} book(s) worked, ${pages} page(s) written${reread ? `, ${reread} re-read past the OCR-first gate` : ''}; ${summary.notify.emailed} emailed${summary.notify.failed ? `, ${summary.notify.failed} email FAILED` : ''}${summary.stopped ? `; stopped: ${summary.stopped}` : ''}${unserved.length ? `; wrote nothing for: ${unserved.join('; ')}` : ''}`;
  console.log(`\n${line}`);
  if (APPLY && (pages || reread || summary.notify.ready || summary.notify.failed)) {
    ntfyCurlSync({ headers: { Title: 'Reader-request lane' }, body: `${line} — ${OUT}/summary.json`, stdio: 'ignore' });
  }
  // A request that waits over WAIT_HOURS with no English is named, with its blocker, once a day each (WAITING, #406).
  const WAITED = path.join(path.dirname(OUT), 'request-paged.json');
  let waited = {};
  try { waited = JSON.parse(fs.readFileSync(WAITED, 'utf8')); } catch { /* never paged */ }
  const englished = new Set((await db.collection('pages').find({ id: { $in: reqs.map((r) => r.page?.id).filter(Boolean) } }, { projection: { id: 1, 'translation.data': 1 } }).toArray())
    .filter((p) => (p.translation?.data || '').trim().length > TRANSLATED_MIN_CHARS).map((p) => p.id));
  const waiting = waitingLines({ reqs: reqs.map((r) => ({ ...r, translated: englished.has(r.page?.id) })), summary });
  summary.waiting = { count: waiting.length, oldest_hours: waiting[0]?.hours ?? null };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  if (waiting.length) {
    console.log(`waiting over ${WAIT_HOURS} h:\n  ${waiting.map((x) => x.line).join('\n  ')}`);
    if (APPLY && waitingDue({ waiting, paged: waited })) {
      ntfyCurlSync({ headers: { Title: 'Reader requests waiting', Tags: 'hourglass' }, body: `${waiting.length} reader request(s) open > ${WAIT_HOURS} h with no English (oldest ${waiting[0].hours} h):\n${waiting.map((x) => x.line).join('\n')}`, stdio: 'ignore' });
      fs.writeFileSync(WAITED, JSON.stringify({ at: new Date().toISOString(), count: waiting.length }, null, 1));
    }
  }
  // A lane that answers no one for days pages once a day, naming what blocks each book (#8395). Siku-lane rows are that lane's.
  const PAGED = path.join(path.dirname(OUT), 'stall-paged.json');
  let lastPagedAt = null;
  try { lastPagedAt = JSON.parse(fs.readFileSync(PAGED, 'utf8')).at; } catch { /* never paged */ }
  const open = reqs.filter((r) => r.verdict.verdict !== 'siku').length;
  if (APPLY && stalled({ summaries: readSummaries(path.dirname(OUT)), open, lastPagedAt })) {
    const stall = `reader-request lane: ${open} open request(s), nobody emailed in ${STALL_DAYS} days. Blocked: ${blockers(summary, reqs).join(' | ') || 'no book named a reason'} — ${OUT}/summary.json`;
    console.log(stall);
    ntfyCurlSync({ headers: { Title: 'Reader-request lane stalled', Priority: 'high', Tags: 'hourglass' }, body: stall, stdio: 'ignore' });
    fs.writeFileSync(PAGED, JSON.stringify({ at: new Date().toISOString(), line: stall }));
  }
  await client.close();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
