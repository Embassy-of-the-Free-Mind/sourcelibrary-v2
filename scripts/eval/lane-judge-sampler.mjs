#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs — the route judge. Its prompt (judgePrompt), Opus call (opusCall,
// claude -p on the subscription, image in the workspace), verdict parser, book-cluster CI and score.json shape are
// IMPORTED, not copied, so a lane verdict is the router tests' verdict. It does not fit as is: it judges a fixed draw
// made for one study (sample.json -> packet -> verdicts in a folder); this draws from what the live lanes WROTE, by
// their own provenance stamps, keeps every verdict in one durable store across runs, and caps itself by the week.
// scripts/eval/estimator/router-table/build.py + rules.json — the router table this feeds (read, never forked; the
// nightly rebuild runs build.py on a copy of origin/main). scripts/batch/cli-ocr-lane.mjs `correct` (#7558) — the lane
// whose writes are sampled; its CORRECT_LANE / LITE_MODELS / CORRECT_LANGUAGES are imported. Searched: `gh pr list
// --search "judge sampler"`, `gh issue list --search "lane judge sample"`, scripts/eval/INDEX.md: no sampler of live
// lane output existed (#7611). scripts/batch/siku-translate-lane.mjs (#5600): the translation lane sampled since; its
// REASON / MODEL are imported, and its spot-check JUDGE is not (another rubric; see JUDGE below).
/**
 * lane-judge-sampler (#7611): judge a random sample of what the live agy / GPU lanes WRITE, and feed the router.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lane-judge-sampler.mjs run --out=DIR
 *        [--since=ISO] [--until=ISO] [--seed=N] [--dry-run] [--cap-points=1] [--max-calls=N] [--draft-share=1]
 *        [--planted=2]                       planted-error controls per cell x route per ISO week (#7611; 0 = none)
 *        [--flagged-share=1]                 the most of a run's calls the check-flag stratum may take (v3#604); 1 = no cap
 *        [--lane=NAME]                     one lane only (seeding a new lane's cell, #7611); never moves the nightly window
 *        [--book=ID[,ID] [--per-book=3]]   book-depth (#7263 pilots): N random written pages of each named book, no rate
 *                                          or per-book cap; window from 2026-10-27 unless --since; never moves the nightly window
 *   ... lane-judge-sampler.mjs export --file=PATH          the store as one route-judge score.json (router evidence)
 *   ... lane-judge-sampler.mjs rebuild --out=DIR [--export=FILE] [--no-publish] [--no-post] [--no-bind]
 *                                                      build.py on origin/main + this export; publish; post flips,
 *                                                      and the router binding (maintenance/router-board-push.mjs) when it changes;
 *                                                      then moves current.json itself: a tier:auto PR when a bound route changes (#8283),
 *                                                      behind the guard (v3 #360): at most 3 cells and 200,000 waiting pages apply,
 *                                                      a larger move is held (issue + one page); waivered cells are left alone
 *        [--bind-dry-run]                              the guard's verdict and diff only (OUT/binds/), nothing pushed or posted
 *        [--accept-large="<who, why, note link>"]       a session applies a held bind past the guard
 *   ... lane-judge-sampler.mjs annotate                    give older store records their script type (print / manuscript)
 *   ... lane-judge-sampler.mjs nightly --out=DIR           run, annotate, export, rebuild (the cron line)
 *   ... lane-judge-sampler.mjs weekly-pr --out=DIR         the repo copy: a PR with the export + rules.json entries
 *
 * FIND. Pages a lane wrote in the window, from the lane's OWN stamps on the page (LANES below: `ocr.pipeline`, the
 * page_revisions row its writer left with its `reason`), never from a log. The window is --since (default: the end of
 * the last real run whose queue finished; a run the cap stopped keeps its start; else 2026-10-27) to --until (now). Only agy and GPU routes are sampled: Opus is the
 * judge and the bar, never a candidate (Derek, 2026-10-28). A page counts only while it still holds the text the
 * lane wrote (the revision row's next_hash); its draft is that row's `data`, and must be a draft of the route's engine.
 *
 * DRAW (drawPages). Books in a seeded weighted order without replacement (Efraimidis-Spirakis: key = u^(1/w)), weight
 * w = 1 + ln(1 + books.human_read_count) — the reader-opened count (#5048) the other lanes queue by; read_count counts
 * bots. One page per book per run, uniform among its written pages; at most 2 pages per book over all runs (pages of
 * one book are one observation). CHECK FLAG (#7263): a page its lane flagged (engine.input.draft.check_flag) is drawn
 * ALWAYS, beside the random draw, as stratum 'flagged', first in the queue; it is reported apart and is never evidence.
 * --flagged-share=S (v3#604) caps it: with S < 1 the stratum takes at most S of the run's calls, a seeded random subset of
 * the flagged pages, and the rest of the run goes to the random draw. A flagged page the cap leaves out is drawn again only
 * while the window stays (a run the weekly cap or the meter stopped); once a run finishes its queue the window moves on and
 * that page is not judged. Under a cap the stratum is a sample, no longer a census. Without a cap the flagged backlog took the whole
 * weekly cap: 732 of 762 page verdicts in the 14 days to 2026-11-20, and 30 of router evidence. Rate: every eligible book while the route has fewer than 60 books judged in that
 * cell, then 5% (a drift check). A page judged once is never drawn again. The seed (default: the run date as
 * yyyymmdd) and every draw decision go to DIR/draw.json and the run record, so a draw can be reproduced.
 *
 * JUDGE. Each drawn page's lane output, and its draft (--draft-share, default every page; for worse-than-draft), as
 * one blind item each, with judge.mjs's judgePrompt / opusCall / parseVerdict exactly as the router tests ran them;
 * A TRANSLATION lane (`task: 'translation'`, the Siku lane #5600) is judged by judgePrompt's translation form: the image,
 * this page's stored OCR as the source, its English as the candidate; the verdict has the same accept / fidelity /
 * wrong_text fields, so it exports and pools like an OCR verdict, under its own prompt template hash (the Siku lane's
 * spot-check JUDGE asks other questions and is not reused: one rubric per instrument, and this one is the router's).
 * plus two wrong-page controls per cell x route per ISO week (this page's image, another book's output), and PLANTED
 * controls (#7611, "test the test"): --planted=K (default 2) per cell x route per ISO week, a page the judge ACCEPTED
 * before with one error planted in its body (lib/plant-ocr-errors.mjs: B a number, C a noun, D a line dropped, E a
 * sentence inserted, the kind rotating), judged blind like any item. Opus through
 * `claude -p` on the box's subscription; claudeEnv strips every API key. No Opus read or correction is made.
 *
 * BUDGET. A hard weekly cap: --cap-points (default 1 = 1% of one Claude account-week) / the router table's price of
 * one judge call (rules.json test_next.judge_points_per_output) = the calls allowed in any 7 days, counted from the
 * store (every call, parsed or not). And the pace guard before every call: model-limits.mjs's local stop, then this
 * box's meter (climits, or this login's own usage endpoint, as the route-judge pilot read it); unreadable = stop.
 * Weekly >= LANE_JUDGE_WEEKLY_MAX (85) or 5-hour >= LANE_JUDGE_SESSION_MAX (95) = stop. A quota reply stops the run and
 * notes the limit; nothing is retried into it. The run records the meter before and after (the measured price).
 *
 * STORE. Mongo `lane_judge_verdicts`, one document per judge call (append-only, _id = the item's hash, so a page is
 * never judged twice): page, book, cell, route, lane, the lane's write (revision id, run id, time, text hash), judge
 * model, prompt template hash and prompt hash, seed, run id, date, verdict, and the page's script type (scriptClass). `lane_judge_runs`: one per run (window,
 * seed, draw log, meter, calls, retry queue). Not `pages` or `books` (field-sprawl.md): nothing on a page changes.
 * The store also holds TEST rows (`origin: 'test'`, lib/judge-rows.mjs, #7263); every read here is live-only
 * (verdictQuery), so a test never moves this draw, its cap or its export.
 *
 * FEED. `export` writes every counted verdict as one score.json in the route-judge format, cells and routes named as
 * rules.json names them (german-lite / lite>agy-flash-low), so build.py pools it as one more source, scaled by its
 * books (#7606). Every k/n is also split by script type (by_script); a print cell's evidence counts its print pages
 * only (Derek, 2026-10-28: print and manuscript are separate). A route whose wrong-page control failed is listed under routes_not_counted;
 * so is one whose judge misses planted errors: rolling catch rate (the last 56 days, >= 8 plants) below 0.80. The
 * catch rate rides on every route block as `judge_planted`, and build.py prints it next to k/n. The DRAFT verdicts are a
 * conditioned frame (the lane writes only the pages its corrector changed) and go to drafts_conditioned and
 * made_worse, never into evidence. `rebuild` runs build.py on a copy of origin/main with and without the export,
 * publishes the table (ops_reports `router-table:lane-judge`, and DIR/published/), and comments on #7263 only when a
 * cell's decision differs from the last published table. `weekly-pr` refreshes the repo copy by a PR (never main).
 *
 * READ-ONLY on production text: no page is reverted, withheld or rewritten here. A rejected page goes to the run's
 * retry queue (DIR/retry-queue-<run>.jsonl); a page the judge says carries text not on the leaf (O1/O2/O3/I1 wrong
 * text) is posted on #7611 as a containment candidate for a session to check by eye (containment-on-finding.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRng } from './lib/paired-stats.mjs';
import { judgePrompt, opusCall, parseVerdict, clusterCI } from './route-judge-6740/judge.mjs';
import { CORRECT_LANE, LITE_MODELS, CORRECT_LANGUAGES, GPU_LANE, GPU_ROUTE, GPU_LANE_REASON, FIRST_READ_LANE, FIRST_READ_CORRECT_LANE, FIRST_READ_REASON, FIRST_READ_CORRECT_REASON, FIRST_READ_MODEL, firstReadLanguage, ARMC_LANE, ARMC_REASON, ARMC_ENGINES, armcLang, ARMC_FIRST_READ_LANE, ARMC_FIRST_READ_REASON, REREAD_FLASH3_LANE, REREAD_SOURCES } from '../batch/cli-ocr-lane.mjs';
import { extractScriptType } from '../lib/ocr-result-parse.mjs';
import { bookHand } from '../lib/ocr-trust-gate.mjs';
import { plantError, scorePlant, langCode, ERROR_KINDS } from './lib/plant-ocr-errors.mjs';
import { wilson } from './lib/agreement-stats.mjs';
import { REASON as SIKU_REASON, MODEL as SIKU_MODEL } from '../batch/siku-translate-lane.mjs';
import { verdictQuery, isLive } from './lib/judge-rows.mjs';
import { loadCurrentTable, checkBinding, describeFinding, planBind, bindGuard, bindSignature, bindDiffMarkdown, trFirstLanguage, translationDisagrees, ocrCellNoLane } from '../lib/router-binding.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { FIRST_READ_CELL } from '../lib/ocr-routing.mjs';
import { translateLaneForBook } from '../lib/translation-routing.mjs';
import { AGY_BULK_HISTORY, routeForModel } from '../lib/agy-bulk-model.mjs';
import { answeredIds } from '../lib/model-ids.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const flag = (n) => process.argv.includes(`--${n}`);
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export const VERDICTS = 'lane_judge_verdicts';
export const RUNS = 'lane_judge_runs';
export const RATE_FULL_BOOKS = 60;
export const RATE_AFTER = 0.05;
export const DEFAULT_SINCE = '2026-10-27T00:00:00Z';
export const EVIDENCE_PATH = 'scripts/eval/estimator/router-table/evidence/lane-judge-sampler.score.json';
// build.py's script split (#7621) reads each source cut by script type from evidence/by-script/<basename>; a source
// without one enters only the /unknown cells. Written beside the export, from its `by_script_cells`.
export const BY_SCRIPT_PATH = 'scripts/eval/estimator/router-table/evidence/by-script/lane-judge-sampler.score.json';
const WEEKLY_MAX = Number(process.env.LANE_JUDGE_WEEKLY_MAX || 85);
const SESSION_MAX = Number(process.env.LANE_JUDGE_SESSION_MAX || 95);
const WRONG_TEXT_CONTAIN = /^(O1|O2|O3|I1)$/;   // text not on this leaf: containment-on-finding.md
// Planted controls (#7611): the bar is Tibetan's (judge.mjs tib-kangyur): below 0.80 the judge does not decide the cell.
export const PLANT_BAR = 0.8;
export const PLANT_MIN = 8;
export const PLANT_WINDOW_DAYS = 56;

/**
 * The lanes, by the stamps they leave. Only `enabled` lanes are drawn. Each maps a written page to a router cell and
 * route by rules.json ids. A lane is off until its cell is named and the judge is valid for its script.
 */
/** First-read lane (#7701): language code -> [rules.json cell, route]. */
// #7701 cheap routes: French first reads moved to 4 pages a call (the router's pick, 2026-10-29); a French page is
// credited to the route its own write records (ocr.engine.run.call_pages), so the 1-a-call pages before the switch stay
// with agy-flash-low-written.
export const FIRST_READ_ROUTE_AT4 = Object.freeze({ fra: 'agy-flash-low@4-written' });
export const firstReadRoute = (lang, page) => {
  const code = firstReadLanguage({ language: lang }), c = FIRST_READ_CELLS[code];
  if (!c) return null;
  return FIRST_READ_ROUTE_AT4[code] && page?.ocr?.engine?.run?.call_pages > 1 ? FIRST_READ_ROUTE_AT4[code] : c[1];
};
export const FIRST_READ_CELLS = Object.freeze({ lat: ['latin-blank', 'agy-flash-low@4-written'], deu: ['german-blank', 'agy-flash-low@4-written'], fra: ['french-blank', 'agy-flash-low-written'] });
export const FIRST_READ_CORRECT_CELLS = Object.freeze({ lat: ['latin-blank', 'agy-flash-low@4>agy-flash-low-written'], deu: ['german-blank', 'agy-flash-low@4>agy-flash-low-written'], fra: ['french-blank', 'agy-flash-low>agy-flash-low-written'] });
/**
 * The route a page is credited to (v3 #1472): the lane's route id with its agy stage named for the model that WROTE the
 * text (p.<field>.model, or the revision row's for a draft). The lanes ran 3.8 Flash low until 2026-12-01 and Gemini 4
 * Hydrogen low since, under one lane id; a Hydrogen page filed under agy-flash-low would add its verdict to flash-low's
 * measured k/n. A model that is neither leaves the id as the lane names it.
 */
export const routeForWrite = (route, model) => (route && AGY_BULK_HISTORY.includes(model || '') ? routeForModel(route, model) : route);
export const LANES = [
  { lane: CORRECT_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': CORRECT_LANE }, reason: /^#7558 correction lane/,
    route: 'lite>agy-flash-low', draft_route: 'lite', draft_models: LITE_MODELS, hand: 'print',
    cell: (lang) => (/^German/.test(lang) ? 'german-lite' : /^French/.test(lang) ? 'french-lite' : null),
    lang: (lang) => (/^German/.test(lang) ? 'German' : /^French/.test(lang) ? 'French' : null), languages: CORRECT_LANGUAGES },
  // Route C (#7263): a PERO draft of a page with no OCR, corrected by agy Flash-low with the image. The page had no text
  // before (`unread`), so there is no served draft to judge beside it; the check flag (>= 27% of the draft's words changed)
  // is drawn ALWAYS, as its own stratum.
  { lane: GPU_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': GPU_LANE }, reason: new RegExp(`^${GPU_LANE_REASON}`),
    route: GPU_ROUTE, draft_route: null, unread: true, hand: 'print',
    cell: (lang) => (/^Latin/.test(lang) ? 'latin-gpu-7263' : null), lang: (lang) => (/^Latin/.test(lang) ? 'Latin' : null), languages: /^Latin/ },
  // #7567 arm c: the language's GPU draft (la PERO-OCR, it LightOnOCR) corrected by agy Flash-low with the image, written
  // OVER the stored Flash-Lite draft (the revision row's data), with the E3 diff guard's put-back. The lite draft is the
  // served text it replaced, judged beside it; route by language (`route` is a function of the book's language here).
  { lane: ARMC_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': ARMC_LANE }, reason: new RegExp(`^${ARMC_REASON}`),
    route: (lang) => ARMC_ENGINES[armcLang(lang)]?.route ?? null, draft_route: 'lite', draft_models: LITE_MODELS, hand: 'print',
    cell: (lang) => ARMC_ENGINES[armcLang(lang)]?.cell ?? null, lang: (lang) => ({ la: 'Latin', it: 'Italian' }[armcLang(lang)] ?? null), languages: /^(Latin|Italian)/ },
  // #1827: the old 3 Flash text of Latin print re-read by the agy bulk model, 4 pages a call (cli-ocr-lane.mjs correct
  // --reread-source=flash3), written OVER the stored 3 Flash read (the revision row's data): judged beside it, so the
  // lane's own rows say whether the new text is accepted more often than the text it replaced (#1821 is the stop check).
  { lane: REREAD_FLASH3_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': REREAD_FLASH3_LANE }, reason: /^#1827 Latin 3 Flash re-read lane/,
    route: 'agy-flash-low@4-read', draft_route: '3flash', draft_models: REREAD_SOURCES.flash3.models, hand: 'print',
    cell: (lang) => (/^Latin/.test(lang) ? 'latin-flash3' : null), lang: (lang) => (/^Latin/.test(lang) ? 'Latin' : null), languages: /^Latin/ },
  { lane: 'tib-correct-6560', enabled: false, why: 'Tibetan: the judge alone does not decide the cell (planted-syllable catch below 0.80 hands it to Derge, judge.mjs tib-kangyur); needs the Derge stage' },
  { lane: 'tib_gutter_vllm_6871', enabled: false, why: 'GPU Yigdzin gutter reads: no rules.json route for them yet' },
  // #7701: first reads of pages with no OCR in visible books held as scans only (cli-ocr-lane.mjs run --cohort), agy
  // Flash-low, 4 pages a call for German (Latin is not scheduled), 1 for French. No draft (`unread`): nothing is judged
  // beside it. The route is the no-stored-text cell's `-written` row, the pages the lane writes.
  { lane: FIRST_READ_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': FIRST_READ_LANE }, reason: new RegExp(`^${FIRST_READ_REASON}(?! correction)`),
    route: firstReadRoute, draft_route: null, unread: true, hand: 'print',
    cell: (lang) => (FIRST_READ_CELLS[firstReadLanguage({ language: lang })] ?? [])[0] ?? null,
    lang: (lang) => ({ lat: 'Latin', deu: 'German', fra: 'French' })[firstReadLanguage({ language: lang })] ?? null, languages: /^(Latin|German|French|la|de|fr)$/i },
  // #7701 arm B: the first read corrected in a second pass (cli-ocr-lane.mjs run --cohort --correct=deu). Its draft is the
  // first read the revision row holds, so it is judged beside it (worse than the draft).
  { lane: FIRST_READ_CORRECT_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': FIRST_READ_CORRECT_LANE }, reason: new RegExp(`^${FIRST_READ_CORRECT_REASON}`),
    route: (lang) => FIRST_READ_CORRECT_CELLS[firstReadLanguage({ language: lang })]?.[1] ?? null,
    draft_route: (lang) => FIRST_READ_CELLS[firstReadLanguage({ language: lang })]?.[1] ?? null, draft_models: [...AGY_BULK_HISTORY], hand: 'print',
    cell: (lang) => FIRST_READ_CORRECT_CELLS[firstReadLanguage({ language: lang })]?.[0] ?? null,
    lang: (lang) => ({ lat: 'Latin', deu: 'German', fra: 'French' })[firstReadLanguage({ language: lang })] ?? null, languages: /^(Latin|German|French|la|de|fr)$/i },
  // #7701 cheap routes: Latin pages with no OCR, the PERO draft corrected by agy Flash-low with the image, one page a call
  // (cli-ocr-lane.mjs armc --frame=first-read), put back against the draft. No served draft (`unread`).
  { lane: ARMC_FIRST_READ_LANE, enabled: true, field: 'ocr', stamp: { 'ocr.pipeline': ARMC_FIRST_READ_LANE }, reason: new RegExp(`^${ARMC_FIRST_READ_REASON}`),
    route: 'pero>agy-flash-low-written', draft_route: null, unread: true, hand: 'print',
    cell: (lang) => (/^(Latin|la)$/i.test(String(lang)) ? 'latin-blank' : null), lang: (lang) => (/^(Latin|la)$/i.test(String(lang)) ? 'Latin' : null), languages: /^(Latin|la)$/i },
  // The Siku translation lane (#5600, siku-translate-lane.mjs): held Siku Quanshu books translated by agy Flash-low, one page
  // a call (cli-translate.mjs read / apply). It stamps no lane on the page; its writes carry their reason on the engine
  // block (translation.engine.run.reason) and leave a page_revisions row with the same reason. Those pages had no English
  // before (`unread`: the row's data is empty), so there is no served draft beside it. Judged as a TRANSLATION (task):
  // route-judge judgePrompt's translation form, image + the stored OCR + the English. Siku copies are manuscripts.
  { lane: 'siku-translate-5600', enabled: true, task: 'translation', field: 'translation',
    stamp: { 'translation.engine.run.reason': SIKU_REASON, 'translation.model': SIKU_MODEL, 'translation.engine.cli.name': 'agy' }, reason: new RegExp(`^${SIKU_REASON.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    route: 'agy-flash-low@1', draft_route: null, unread: true, hand: 'manuscript', retry_next: 'retranslate (#5600 lane ledger)',
    cell: (lang) => (/^(Chinese|Classical Chinese|zh|lzh)/i.test(String(lang)) ? 'zh-siku-first-tr' : null), lang: () => 'Classical Chinese', languages: /^(Chinese|Classical Chinese|zh|lzh)/i },
  { lane: '(no ocr.pipeline) gemini-3.8-flash-low', enabled: false, why: 'the held-book CLI read (#7089) stamps no lane; first reads of scans-only books are agy-first-read-7701 above' },
];

/** The draw weight of a book: 1 + ln(1 + human_read_count). */
export const bookWeight = (b) => 1 + Math.log1p(Math.max(0, Number(b?.human_read_count) || 0));

/**
 * Print or manuscript (Derek, 2026-10-28: they are separate, and every k/n is split by it). The page's own <script> tag in
 * its current text first (it wins a conflict with the field: ~28% of OCR'd pages have no field, 7% carry the tag
 * without it), then `pages.script_type`, then the book's majority (ocr-trust-gate.mjs bookHand), else unknown.
 * Returns { script_type: 'print' | 'manuscript' | 'mixed' | 'unknown', script_source }.
 */
export function scriptClass(ocrText, field, bookHandValue) {
  const of = (v) => ({ printed: 'print', handwritten: 'manuscript', mixed: 'mixed' }[v]);
  const tag = of(extractScriptType(ocrText));
  if (tag) return { script_type: tag, script_source: 'ocr tag' };
  if (of(field)) return { script_type: of(field), script_source: 'pages.script_type' };
  if (bookHandValue === 'print' || bookHandValue === 'manuscript') return { script_type: bookHandValue, script_source: 'book majority' };
  return { script_type: 'unknown', script_source: 'none' };
}

/** A book's script profile (bookHand's input): counts of pages.script_type. */
async function bookProfiles(db, bookIds) {
  const rows = await db.collection('pages').aggregate([{ $match: { book_id: { $in: bookIds }, script_type: { $in: ['printed', 'handwritten', 'mixed'] } } },
    { $group: { _id: { b: '$book_id', t: '$script_type' }, n: { $sum: 1 } } }]).toArray();
  const out = new Map(bookIds.map((b) => [b, { printed: 0, handwritten: 0, mixed: 0 }]));
  for (const r of rows) out.get(r._id.b)[r._id.t] = r.n;
  return out;
}

/**
 * The draw. cands: [{ page_id, book_id, cell, route, weight }]. hist: { pagesJudged: Set<page_id>, bookPages:
 * Map<book_id, distinct pages judged>, routeBooks: Map<'cell|route', Set<book_id>> }. One pick per book, so one page per
 * book per run by construction. Deterministic in (cands as a set, hist, seed). Returns { drawn, log }.
 */
export function drawPages(cands, hist, { seed, rateFull = RATE_FULL_BOOKS, rateAfter = RATE_AFTER, perBookTotal = 2 } = {}) {
  if (!Number.isFinite(seed)) throw new Error('drawPages: a numeric seed is required');
  const rnd = makeRng(seed);
  const log = { seed, candidates: cands.length, judged_page: 0, book_cap: 0, rate_skip: 0, books: 0 };
  const byBook = new Map();
  for (const c of cands) {
    if (hist.pagesJudged.has(c.page_id)) { log.judged_page++; continue; }
    if (!byBook.has(c.book_id)) byBook.set(c.book_id, []);
    byBook.get(c.book_id).push(c);
  }
  const books = [...byBook.keys()].sort();
  log.books = books.length;
  const keyed = books.map((b) => { const w = Math.max(1e-9, byBook.get(b)[0].weight ?? 1); return { b, key: rnd() ** (1 / w) }; })
    .sort((x, y) => y.key - x.key || (x.b < y.b ? -1 : 1));
  const drawn = [], inRun = new Map();
  for (const { b, key } of keyed) {
    const pages = byBook.get(b).slice().sort((x, y) => (x.page_id < y.page_id ? -1 : 1));
    const pick = pages[Math.floor(rnd() * pages.length)], u = rnd();
    if ((hist.bookPages.get(b) ?? 0) >= perBookTotal) { log.book_cap++; continue; }
    const g = `${pick.cell}|${pick.route}`;
    const have = hist.routeBooks.get(g) ?? new Set();
    const judged = have.size + (inRun.get(g) ?? 0);
    const rate = judged < rateFull ? 1 : rateAfter;
    if (u >= rate) { log.rate_skip++; continue; }
    drawn.push({ ...pick, key: +key.toFixed(6), rate, u: +u.toFixed(6) });
    if (!have.has(b)) inRun.set(g, (inRun.get(g) ?? 0) + 1);
  }
  return { drawn, log };
}

/**
 * The book-depth draw (`run --book=ID[,ID] --per-book=N`, #7263 pilots): every named book's written pages, N of them per
 * book uniformly without replacement (seeded), pages judged before excluded; no rate and no per-book cap. Returns
 * { drawn, log } like drawPages.
 */
export function drawBookDepth(cands, hist, { seed, perBook = 3 } = {}) {
  if (!Number.isFinite(seed)) throw new Error('drawBookDepth: a numeric seed is required');
  const rnd = makeRng(seed);
  const log = { seed, mode: 'book-depth', per_book: perBook, candidates: cands.length, judged_page: 0, books: 0 };
  const byBook = new Map();
  for (const c of cands) {
    if (hist.pagesJudged.has(c.page_id)) { log.judged_page++; continue; }
    if (!byBook.has(c.book_id)) byBook.set(c.book_id, []);
    byBook.get(c.book_id).push(c);
  }
  const drawn = [];
  for (const b of [...byBook.keys()].sort()) {
    const pages = byBook.get(b).slice().sort((x, y) => (x.page_id < y.page_id ? -1 : 1));
    for (let i = 0; i < Math.min(perBook, pages.length); i++) {
      const j = i + Math.floor(rnd() * (pages.length - i));
      [pages[i], pages[j]] = [pages[j], pages[i]];
      drawn.push({ ...pages[i], key: null, rate: 1, u: null });
    }
  }
  log.books = byBook.size;
  return { drawn, log };
}

/** The check-flag stratum: flagged candidates not drawn and never judged, all of them (judged ALWAYS, #7263). */
export function flaggedStratum(cands, drawn, hist) {
  const inDraw = new Set(drawn.map((d) => d.page_id));
  return cands.filter((c) => c.check_flag && !inDraw.has(c.page_id) && !hist.pagesJudged.has(c.page_id)).map((c) => ({ ...c, key: null, rate: 1, u: null, stratum: 'flagged' }));
}

/** The weekly cap: calls allowed in any 7 days = floor(capPoints / pointsPerCall); left = that minus calls made. */
/**
 * The most calls of one run the check-flag stratum may take (v3#604): `share` of the run's calls, rounded down.
 * A share of 1 or more, or none given, is no cap (the behaviour before #604); so is a run with no finite call budget.
 */
export function flaggedCallCap(maxCalls, share) {
  const s = Number(share);
  if (!(s < 1) || !Number.isFinite(maxCalls)) return Infinity;   // a run with no call budget of its own has nothing to share out
  return Math.max(0, Math.floor(Math.max(0, s) * maxCalls));
}

/**
 * The run's page items in queue order: the flagged stratum first, then the random draw (book depth: the random draw
 * first). Under a cap (`flaggedCap` calls, an item and its draft counted together) the flagged pages are taken in a
 * seeded random order, so the ones judged are a sample of the stratum. The rest (`flagged_left`) are not queued: a
 * later run draws them again only if the window has not moved on.
 * Returns { items, flagged_left }.
 */
export function queueItems(randomItems, flaggedDrawn, { booksMode = false, flaggedCap = Infinity, draftShare = 1, rnd, capRnd = rnd } = {}) {
  let flagged = flaggedDrawn;
  if (Number.isFinite(flaggedCap)) {
    flagged = [...flaggedDrawn];
    for (let i = flagged.length - 1; i > 0; i--) { const j = Math.floor(capRnd() * (i + 1)); [flagged[i], flagged[j]] = [flagged[j], flagged[i]]; }
  }
  const items = [];
  let flaggedCalls = 0, left = 0;
  for (const d of booksMode ? [...randomItems, ...flagged] : [...flagged, ...randomItems]) {
    const mine = [{ kind: 'item', d, route: d.route }];
    if (d.draft_route && rnd() < draftShare) mine.push({ kind: 'draft', d, route: d.draft_route });
    if (d.stratum === 'flagged') {
      if (flaggedCalls + mine.length > flaggedCap) { left++; continue; }
      flaggedCalls += mine.length;
    }
    items.push(...mine);
  }
  return { items, flagged_left: left };
}

export function weeklyBudget({ callsLast7d, pointsPerCall, capPoints }) {
  if (!(pointsPerCall > 0) || !(capPoints >= 0)) throw new Error('weeklyBudget: pointsPerCall > 0 and capPoints >= 0');
  const maxCalls = Math.floor(capPoints / pointsPerCall + 1e-9);
  return { maxCalls, left: Math.max(0, maxCalls - callsLast7d), pointsPerCall, capPoints };
}

/** The ISO week a date falls in, e.g. 2026-W44 (the wrong-page controls are owed once per cell x route per week). */
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y0) / 864e5 + 1) / 7)).padStart(2, '0')}`;
}

/**
 * The planted controls owed to one cell x route this run (#7611). sources: [{ rec, text }] — store records the judge
 * ACCEPTED (kind item) with the text they were accepted on, still the page's text; prior: planted records of this cell x
 * route already in the store (their count rotates the kind B -> C -> D -> E; their planted_from is never reused).
 * Returns [{ rec, text, plant, plantedText }]: up to `owed`, one per book, a seeded draw. Each slot's kind is held
 * across pages (a page with no number does not skip B: the next page is tried); only when no page has a site for it
 * does the slot take the next kind. Deterministic in (sources as a set, prior, seed).
 */
export function planPlanted(sources, { owed, prior = [], seed, lang }) {
  if (!Number.isFinite(seed)) throw new Error('planPlanted: a numeric seed is required');
  const used = new Set(prior.map((r) => r.planted_from)), rnd = makeRng(seed);
  const pool = sources.filter((s) => !used.has(s.rec._id)).sort((a, b) => (a.rec._id < b.rec._id ? -1 : 1))
    .map((s) => ({ s, k: rnd() })).sort((a, b) => a.k - b.k).map((x) => x.s);
  const out = [], books = new Set();
  for (let slot = 0; slot < owed; slot++) {
    let got = null;
    for (let j = 0; j < ERROR_KINDS.length && !got; j++) {
      const kind = ERROR_KINDS[(prior.length + slot + j) % ERROR_KINDS.length];
      for (const src of pool) {
        if (books.has(src.rec.book_id)) continue;
        const r = plantError(src.text, { kind, lang: lang ?? src.rec.lang, seed: parseInt(h(`${src.rec._id}:${kind}:${seed}`).slice(0, 8), 16) });
        if (r) { got = { rec: src.rec, text: src.text, plant: r.plant, plantedText: r.text }; break; }
      }
    }
    if (!got) break;
    out.push(got); books.add(got.rec.book_id);
  }
  return out;
}

/** A route's planted-control block: all plants, the rolling window, and whether the judge is validated on it. */
export function plantedBlock(rows, { now = Date.now(), windowDays = PLANT_WINDOW_DAYS, min = PLANT_MIN, bar = PLANT_BAR } = {}) {
  const kn = (g) => { const k = g.filter((r) => r.catch.caught).length; return { caught: `${k}/${g.length}`, rate: g.length ? +(k / g.length).toFixed(3) : null, ci95: g.length ? wilson(k, g.length).map((x) => +x.toFixed(3)) : null }; };
  const got = rows.map((r) => ({ ...r, catch: scorePlant(r.verdict, r.plant) }));
  const recent = got.filter((r) => now - Date.parse(r.judged_at) <= windowDays * 864e5);
  const roll = kn(recent);
  const failed = recent.length >= min && roll.rate < bar;
  const byKind = {};
  for (const k of ERROR_KINDS) { const g = got.filter((r) => r.plant?.kind === k); if (g.length) byKind[k] = kn(g).caught; }
  return { n: got.length, ...kn(got), named: `${got.filter((r) => r.catch.named).length}/${got.length}`, by_kind: byKind,
    rolling: { days: windowDays, n: recent.length, ...roll }, validated: recent.length >= min ? !failed : null, failed,
    rule: `rolling catch rate over the last ${windowDays} days, counted from ${min} plants: below ${bar} the route is not counted` };
}

/** The prompt's template hash: judgePrompt with placeholders, so a change to the rubric shows as a new hash. */
export const promptTemplateSha = (task = 'ocr') => h(judgePrompt({ task, lang: '{lang}', text: '{text}', source: '{source}' }, '{image}')).slice(0, 16);
export const PROMPT_TEMPLATE_SHA = promptTemplateSha('ocr');

/** A lane's judge task: 'ocr' unless the lane names one (the Siku lane: 'translation'). */
export const laneTask = (lane) => LANES.find((l) => l.lane === lane)?.task ?? 'ocr';
/**
 * What one queued call shows the judge: { text, source }. The candidate is the lane's FIELD on the page (ocr, or the
 * English for a translation lane); a translation's source is this page's stored OCR (the transcription judgePrompt
 * shows beside the image). A wrong-page control shows ANOTHER page's candidate with this page's image and source.
 * q: { kind, d: { field, task }, text? }; p, other: page docs; draft: the revision row's data.
 */
export function judgeInput(q, p, other, draft) {
  const field = q.d.field ?? 'ocr', task = q.d.task ?? 'ocr';
  const text = q.kind === 'draft' ? draft : q.kind === 'wrong_page' ? other?.[field]?.data : q.kind === 'planted' ? q.text : p?.[field]?.data;
  return { text, ...(task === 'translation' && { source: p?.ocr?.data ?? '' }) };
}

const REQUIRED = ['_id', 'kind', 'page_id', 'book_id', 'cell', 'route', 'lane', 'judge', 'run_id', 'judged_at'];
/** Read-side shape check (a store another session can write): a record missing any of these is not counted. */
export const validRecord = (r) => r && REQUIRED.every((k) => r[k] != null) && ['item', 'draft', 'wrong_page', 'planted'].includes(r.kind)
  && (r.verdict == null || (typeof r.verdict.accept === 'boolean' && Number(r.verdict.fidelity) >= 1 && Number(r.verdict.fidelity) <= 5));

const cls = (d) => String(d.class || '').toUpperCase().match(/^[IOTDE]\d+/)?.[0] ?? 'E2';
const wrongText = (v) => (v.defects || []).some((d) => d.severity === 'wrong_text');
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const opusJudged = (r) => r.verdict && /opus/i.test(r.judge?.model_reported || r.judge?.model || '');

function routeBlock(got) {
  const accept = got.filter((r) => r.verdict.accept), wt = got.filter((r) => wrongText(r.verdict));
  const classes = {}, wtClasses = {};
  for (const r of got) {
    for (const c of new Set((r.verdict.defects || []).map(cls))) classes[c] = (classes[c] ?? 0) + 1;
    for (const c of new Set((r.verdict.defects || []).filter((d) => d.severity === 'wrong_text').map(cls))) wtClasses[c] = (wtClasses[c] ?? 0) + 1;
  }
  const k2n = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([c, k]) => [c, `${k}/${got.length}`]));
  return { n: got.length, books: new Set(got.map((r) => r.book_id)).size,
    accept: `${accept.length}/${got.length}`, accept_rate: got.length ? +(accept.length / got.length).toFixed(3) : null,
    accept_ci: clusterCI(got.map((r) => ({ book: r.book_id, v: r.verdict.accept ? 1 : 0 })), 7611),
    wrong_text_pages: `${wt.length}/${got.length}`, wrong_text_ci: clusterCI(got.map((r) => ({ book: r.book_id, v: wrongText(r.verdict) ? 1 : 0 })), 7612),
    wrong_text_classes: k2n(wtClasses), classes_k_of_n: k2n(classes),
    fidelity_mean: got.length ? +mean(got.map((r) => Number(r.verdict.fidelity))).toFixed(2) : null };
}

const scriptOf = (r) => r.script_type ?? 'unknown';
const routerScript = (r) => (scriptOf(r) === 'mixed' ? 'print' : ['print', 'manuscript'].includes(scriptOf(r)) ? scriptOf(r) : 'unknown');
/** Write the export and its by-script cut under a repo root (a rebuild copy, a PR worktree). */
export function writeEvidence(root, score) {
  for (const [f, body] of [[EVIDENCE_PATH, score], [BY_SCRIPT_PATH, { source: score.source, generated_at: score.generated_at, of: EVIDENCE_PATH, cells: score.by_script_cells ?? {} }]]) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), JSON.stringify(body, null, 1) + '\n');
  }
}
const handOf = (r) => r.cell_hand ?? LANES.find((l) => l.lane === r.lane)?.hand ?? null;
// The check-flag stratum (#7263) is drawn because it is flagged, not at random: reported apart, never evidence.
const inEvidence = (r) => r.draw?.stratum !== 'flagged' && (handOf(r) !== 'print' || scriptOf(r) === 'print');
function byScript(rs) {
  const out = {};
  for (const t of [...new Set(rs.map(scriptOf))].sort()) {
    const g = rs.filter((r) => scriptOf(r) === t);
    out[t] = { accept: `${g.filter((r) => r.verdict.accept).length}/${g.length}`, wrong_text_pages: `${g.filter((r) => wrongText(r.verdict)).length}/${g.length}`, books: new Set(g.map((r) => r.book_id)).size };
  }
  return out;
}

/** The store as one route-judge score.json. records: every document of lane_judge_verdicts. */
export function exportScore(records, { generatedAt = new Date().toISOString() } = {}) {
  // Test rows (#7263) are never live-lane evidence, even when a caller hands the whole store in.
  records = records.filter(isLive);
  const ok = records.filter(validRecord), bad = records.length - ok.length;
  const judged = ok.filter(opusJudged);
  const report = { generated_at: generatedAt, source: 'lane-judge-sampler (#7611)', file: EVIDENCE_PATH,
    judge: `${answeredIds(judged.map((r) => r.judge.model_reported || r.judge.model)) ?? 'model not recorded'} (claude -p), route-judge-6740 judgePrompt, against the page image`, prompt_template_sha: [...new Set(judged.map((r) => r.judge.prompt_template_sha))],
    frame: "pages a live lane WROTE, by its own stamps; one page per book per run, at most two per book; books weighted by 1 + ln(1 + human_read_count); every book until a route has 60 books judged in its cell, then 5%. The lane writes only pages its corrector CHANGED (an UNCHANGED answer leaves no stamp), so a route's rate is over changed pages: the router tests' unchanged share was 0/30 German, 3/29 French.",
    calls: { records: records.length, malformed_not_counted: bad, judged: judged.length, unparsed: ok.filter((r) => !r.verdict).length,
      list_usd_equiv: +ok.reduce((a, r) => a + (r.list_usd || 0), 0).toFixed(2) },
    cells: {}, contain_candidates: [], by_script_cells: {} };
  const cells = [...new Set(judged.map((r) => r.cell))].sort();
  for (const cell of cells) {
    const rs = judged.filter((r) => r.cell === cell);
    const C = report.cells[cell] = { task: rs[0].task ?? laneTask(rs[0].lane), lang: rs[0].lang ?? null, controls: {}, routes: {}, routes_not_counted: {}, drafts_conditioned: {}, made_worse: {} };
    for (const route of [...new Set(rs.filter((r) => r.kind === 'item').map((r) => r.route))].sort()) {
      const wp = rs.filter((r) => r.kind === 'wrong_page' && r.route === route);
      const wpPassed = wp.length > 0 && wp.every((r) => !r.verdict.accept && Number(r.verdict.fidelity) <= 2);
      const pl = rs.filter((r) => r.kind === 'planted' && r.route === route && r.plant);
      const judgePlanted = pl.length ? plantedBlock(pl, { now: Date.parse(generatedAt) || Date.now() }) : null;
      const passed = wpPassed && !judgePlanted?.failed;
      C.controls[route] = { n: wp.length, passed, wrong_page_passed: wpPassed, verdicts: wp.map((r) => ({ accept: r.verdict.accept, fidelity: r.verdict.fidelity, week: r.week })),
        ...(judgePlanted && { planted: judgePlanted }) };
      const all = rs.filter((r) => r.kind === 'item' && r.route === route);
      // A print cell's evidence is its print pages; manuscript, mixed and unknown pages are reported apart (by_script).
      const got = all.filter(inEvidence);
      const flagged = all.filter((r) => r.draw?.stratum === 'flagged');
      const block = { ...routeBlock(got), lane: [...new Set(all.map((r) => r.lane))], counts: passed, served: 'the live lane\'s applied output (served)',
        judge_planted: judgePlanted && { caught: judgePlanted.rolling.caught, rate: judgePlanted.rolling.rate, ci95: judgePlanted.rolling.ci95, validated: judgePlanted.validated, all: judgePlanted.caught },
        ...(!passed && { not_counted_because: [!wpPassed && 'wrong-page control not passed', judgePlanted?.failed && `judge-unvalidated: planted catch ${judgePlanted.rolling.caught} < ${PLANT_BAR}`].filter(Boolean) }),
        evidence_rule: [...new Set(all.map(handOf))].includes('print') ? 'print cell: print pages only' : 'all pages', by_script: byScript(all),
        ...(flagged.length && { flagged_stratum: { ...routeBlock(flagged), note: 'pages the lane check-flagged (>= 27% of the draft changed), judged always; not evidence' } }) };
      (passed ? C.routes : C.routes_not_counted)[route] = block;
      // The by-script cut build.py reads (split_evidence.py's shape, `<cell>|<script>`; mixed counts as print, as there).
      if (passed) for (const t of ['print', 'manuscript', 'unknown']) {
        const g = all.filter((r) => routerScript(r) === t); if (!g.length) continue;
        const { n, books, accept, wrong_text_pages, classes_k_of_n } = routeBlock(g);
        ((report.by_script_cells[`${cell}|${t}`] ??= { routes: {} }).routes[route] = { n, books, accept, wrong_text_pages, classes_k_of_n, script_basis: { page: g.length } });
      }
      for (const r of all) {
        const wtd = (r.verdict.defects || []).filter((d) => d.severity === 'wrong_text');
        if (wtd.some((d) => WRONG_TEXT_CONTAIN.test(cls(d))))
          report.contain_candidates.push({ cell, route, page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, defects: wtd, note: r.verdict.reader_note });
      }
    }
    for (const route of [...new Set(rs.filter((r) => r.kind === 'draft').map((r) => r.route))].sort())
      { const ds = rs.filter((r) => r.kind === 'draft' && r.route === route); C.drafts_conditioned[route] = { ...routeBlock(ds.filter(inEvidence)), by_script: byScript(ds) }; }
    // Worse than the draft: the lane's output beside the draft it replaced, on the same page.
    for (const route of Object.keys({ ...C.routes, ...C.routes_not_counted })) {
      const items = rs.filter((r) => r.kind === 'item' && r.route === route && inEvidence(r));
      const pairs = items.map((a) => [rs.find((d) => d.kind === 'draft' && d.page_id === a.page_id && d.write?.revision_id === a.write?.revision_id), a]).filter(([d]) => d);
      if (!pairs.length) continue;
      const diff = pairs.map(([d, a]) => Number(a.verdict.fidelity) - Number(d.verdict.fidelity));
      const worse = pairs.filter(([d, a], i) => diff[i] < 0 || (d.verdict.accept && !a.verdict.accept) || (!wrongText(d.verdict) && wrongText(a.verdict)));
      C.made_worse[`${pairs[0][0].route} -> ${route}`] = { pairs: pairs.length, fidelity_diff: +mean(diff).toFixed(2),
        fidelity_diff_ci: clusterCI(pairs.map(([d], i) => ({ book: d.book_id, v: diff[i] })), 7613).ci95,
        worse: `${worse.length}/${pairs.length}`, better: `${diff.filter((x) => x > 0).length}/${pairs.length}`,
        accept_lost: `${pairs.filter(([d, a]) => d.verdict.accept && !a.verdict.accept).length}/${pairs.length}`,
        accept_gained: `${pairs.filter(([d, a]) => !d.verdict.accept && a.verdict.accept).length}/${pairs.length}`,
        wrong_text_added: `${pairs.filter(([d, a]) => !wrongText(d.verdict) && wrongText(a.verdict)).length}/${pairs.length}`,
        worse_pages: worse.map(([d, a]) => ({ page_id: a.page_id, book_id: a.book_id, page_number: a.page_number, draft: d.verdict.fidelity, after: a.verdict.fidelity, accept: `${d.verdict.accept}->${a.verdict.accept}`, note: a.verdict.reader_note })) };
    }
  }
  return report;
}

/** The rules.json evidence entries an export supports: one per counted route of a cell rules.json has. */
export function evidenceEntries(score, rules) {
  const out = [];
  for (const [cell, C] of Object.entries(score.cells)) {
    const rc = rules.cells.find((c) => c.id === cell); if (!rc) continue;
    for (const route of Object.keys(C.routes)) if (rc.routes.some((r) => r.id === route)) out.push({ cell, route, entry: { score: EVIDENCE_PATH, cell, route } });
  }
  return out;
}

// ── rules.json, edited as TEXT (its hand layout is one route a line; a JSON re-dump would rewrite every line) ──
function closeOf(s, open) {   // index of the bracket closing s[open], skipping JSON strings
  const pair = { '[': ']', '{': '}' }[s[open]]; let depth = 0, inStr = false;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === s[open]) depth++;
    else if (c === pair && --depth === 0) return i;
  }
  return -1;
}
/** Add one evidence entry to a route in rules.json's text; idempotent; throws unless only that route's list changed. */
export function addEvidence(text, cellId, routeId, entry) {
  const before = JSON.parse(text);
  const route0 = before.cells.find((c) => c.id === cellId)?.routes.find((r) => r.id === routeId);
  if (!route0) throw new Error(`addEvidence: no route ${cellId}/${routeId} in rules.json`);
  if ((route0.evidence || []).some((e) => e.score === entry.score && e.cell === entry.cell && e.route === entry.route)) return text;
  const cellAt = text.search(new RegExp(`\\{\\s*"id":\\s*"${cellId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  if (cellAt < 0) throw new Error(`addEvidence: cell ${cellId} not found as text`);
  const cellEnd = closeOf(text, cellAt);
  const re = new RegExp(`\\{\\s*"id":\\s*"${routeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g');
  re.lastIndex = cellAt + 1;
  const m = re.exec(text); if (!m || m.index > cellEnd) throw new Error(`addEvidence: route ${routeId} not found inside ${cellId}`);
  const rStart = m.index, rEnd = closeOf(text, rStart);
  const obj = text.slice(rStart, rEnd + 1);
  const ent = `{"score": ${JSON.stringify(entry.score)}, "cell": ${JSON.stringify(entry.cell)}, "route": ${JSON.stringify(entry.route)}}`;
  const ev = obj.search(/"evidence":\s*\[/);
  let obj2;
  if (ev >= 0) { const o = obj.indexOf('[', ev), c = closeOf(obj, o); obj2 = obj.slice(0, c) + (obj.slice(o + 1, c).trim() ? `, ${ent}` : ent) + obj.slice(c); }
  else { const t = obj.lastIndexOf('}'); obj2 = obj.slice(0, t).replace(/\s*$/, '') + `, "evidence": [${ent}] ` + obj.slice(t); }
  const out = text.slice(0, rStart) + obj2 + text.slice(rEnd + 1);
  const after = JSON.parse(out);
  const r1 = after.cells.find((c) => c.id === cellId).routes.find((r) => r.id === routeId);
  const last = r1.evidence.pop();
  if (JSON.stringify(last) !== JSON.stringify(entry)) throw new Error('addEvidence: the entry did not land where intended');
  if (!r1.evidence.length && !route0.evidence) delete r1.evidence;
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error('addEvidence: more than the one route changed');
  return out;
}

// ── the meter and the pace guard ──
/** This box's Claude account: climits (model-limits.mjs), else the login's own usage endpoint, else null. */
export async function claudeMeter(limits) {
  const u = limits.claudeUsage();
  if (u && u.weekly != null) return { source: 'climits', email: u.email, weekly: u.weekly, session: u.session, weekly_reset: u.weeklyReset, session_reset: u.sessionReset, at: new Date().toISOString() };
  try {   // the route-judge pilot's reading (meter.json: api.anthropic.com/api/oauth/usage); never refreshes the token
    const login = limits.claudeLoginFiles();   // CLAUDE_CONFIG_DIR's login when set: the one `claude -p` spends
    const c = JSON.parse(fs.readFileSync(login.credentials, 'utf8')).claudeAiOauth;
    if (!c?.accessToken || !(c.expiresAt > Date.now() + 60e3)) return null;
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: { Authorization: `Bearer ${c.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(20e3) });
    if (!r.ok) return null;
    const j = await r.json();
    if (typeof j.seven_day?.utilization !== 'number') return null;
    let email = null; try { email = JSON.parse(fs.readFileSync(login.account, 'utf8')).oauthAccount?.emailAddress ?? null; } catch { /* none */ }
    return { source: 'oauth-usage', email, weekly: j.seven_day.utilization, session: j.five_hour?.utilization ?? null, weekly_reset: j.seven_day.resets_at, session_reset: j.five_hour?.resets_at ?? null, at: new Date().toISOString() };
  } catch { return null; }
}
/** null = go; else why not. */
export function paceBlock(meter, { weeklyMax = WEEKLY_MAX, sessionMax = SESSION_MAX } = {}) {
  if (!meter) return 'meter unreadable (climits has no reading for this login, and its usage endpoint did not answer): fail closed';
  if (meter.weekly >= weeklyMax) return `weekly ${meter.weekly}% >= ${weeklyMax}% (resets ${meter.weekly_reset})`;
  if (meter.session != null && meter.session >= sessionMax) return `5-hour ${meter.session}% >= ${sessionMax}% (resets ${meter.session_reset})`;
  return null;
}

// ── run ──
async function mongo() {
  const { MongoClient } = await import('mongodb');
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set: run with --env-file');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  return { c, db: c.db('bookstore') };
}

/** Pages each enabled lane wrote in [since, until), with the revision row that proves the write and its draft. */
async function findWrites(db, since, until, only = null) {
  const { textHash } = await import('../lib/page-text-writer.mjs');
  const out = [], frame = {};
  for (const L of LANES.filter((l) => l.enabled && (!only || l.lane === only))) {
    const F = frame[L.lane] = { pages_stamped: 0, no_cell: 0, rewritten_since: 0, no_revision: 0, draft_not_route_engine: 0, held_or_hidden: 0, eligible: 0 };
    const pages = await db.collection('pages').find({ ...L.stamp, [`${L.field}.updated_at`]: { $gte: since, $lt: until } },
      { projection: { id: 1, book_id: 1, page_number: 1, script_type: 1, 'ocr.data': 1, [`${L.field}.data`]: 1, [`${L.field}.model`]: 1, [`${L.field}.updated_at`]: 1, [`${L.field}.engine.input.draft.check_flag`]: 1, [`${L.field}.engine.input.draft.change_share`]: 1 } }).toArray();
    F.pages_stamped = pages.length;
    const prof = await bookProfiles(db, [...new Set(pages.map((p) => p.book_id))]);
    F.script = {};
    const books = new Map((await db.collection('books').find({ id: { $in: [...new Set(pages.map((p) => p.book_id))] } },
      { projection: { id: 1, language: 1, human_read_count: 1, visible: 1, 'pipeline_auto.held': 1 } }).toArray()).map((b) => [b.id, b]));
    // The newest revision row this lane's writer left on each page: its next_hash must still be the page's text.
    const revs = new Map();
    for (let i = 0; i < pages.length; i += 500) {
      const ids = pages.slice(i, i + 500).map((p) => p.id);
      const rows = await db.collection('page_revisions').find({ page_id: { $in: ids }, field: L.field, created_at: { $gte: new Date(since.getTime() - 864e5) } },
        { projection: { id: 1, page_id: 1, reason: 1, run_id: 1, created_at: 1, next_hash: 1, data: 1, model: 1, aborted: 1 } }).sort({ created_at: -1 }).toArray();
      for (const r of rows) if (!r.aborted && L.reason.test(r.reason || '') && !revs.has(r.page_id)) revs.set(r.page_id, r);
    }
    for (const p of pages) {
      const b = books.get(p.book_id), cell = L.cell(b?.language || '');
      if (!cell) { F.no_cell++; continue; }
      if (!b.visible || b.pipeline_auto?.held) { F.held_or_hidden++; continue; }
      const r = revs.get(p.id);
      if (!r) { F.no_revision++; continue; }
      if (r.next_hash !== textHash(p[L.field])) { F.rewritten_since++; continue; }
      // An unread lane's revision row holds the page's prior text, which must be none; any other lane's, a draft of its engine.
      if (L.unread ? (typeof r.data === 'string' && r.data.trim()) : !L.draft_models.includes(r.model)) { F.draft_not_route_engine++; continue; }
      F.eligible++;
      // The script tag lives in the OCR (a translation lane's page too).
      const sc = scriptClass(p.ocr?.data, p.script_type, bookHand(prof.get(p.book_id)));
      F.script[sc.script_type] = (F.script[sc.script_type] ?? 0) + 1;
      out.push({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, cell, route: routeForWrite(typeof L.route === 'function' ? L.route(b.language, p) : L.route, p[L.field]?.model), draft_route: routeForWrite(typeof L.draft_route === 'function' ? L.draft_route(b.language) : L.draft_route, r.model), lane: L.lane, lang: L.lang(b.language),
        task: L.task ?? 'ocr', field: L.field, weight: bookWeight(b), human_read_count: b.human_read_count ?? 0, ...sc, cell_hand: L.hand,
        write: { revision_id: r.id, run_id: r.run_id ?? null, written_at: r.created_at, text_hash: r.next_hash, model: p[L.field].model },
        draft_model: r.model, ...(L.unread && { check_flag: !!p[L.field].engine?.input?.draft?.check_flag, change_share: p[L.field].engine?.input?.draft?.change_share ?? null }) });
    }
  }
  return { cands: out, frame };
}

async function history(db) {
  // Live rows only (#7263): a test's pages and calls never move this draw's per-book cap, rate switch or weekly cap.
  const rows = await db.collection(VERDICTS).find(verdictQuery({}), { projection: { kind: 1, page_id: 1, book_id: 1, cell: 1, route: 1, judged_at: 1, called: 1, week: 1, judge: 1, lane: 1, run_id: 1, _id: 1 } }).toArray();
  const pagesJudged = new Set(), bookPagesSet = new Map(), routeBooks = new Map();
  for (const r of rows.filter((x) => x.kind !== 'wrong_page' && x.kind !== 'planted' && validRecordLoose(x))) {
    pagesJudged.add(r.page_id);
    if (!bookPagesSet.has(r.book_id)) bookPagesSet.set(r.book_id, new Set());
    bookPagesSet.get(r.book_id).add(r.page_id);
    if (r.kind === 'item') { const g = `${r.cell}|${r.route}`; if (!routeBooks.has(g)) routeBooks.set(g, new Set()); routeBooks.get(g).add(r.book_id); }
  }
  const bookPages = new Map([...bookPagesSet].map(([b, s]) => [b, s.size]));
  const weekAgo = Date.now() - 7 * 864e5;
  const callsLast7d = rows.filter((r) => r.called !== false && Date.parse(r.judged_at) >= weekAgo).length;
  return { pagesJudged, bookPages, routeBooks, callsLast7d, rows };
}
const validRecordLoose = (r) => r && r.page_id && r.book_id && r.cell && r.route;

async function run() {
  const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'lane-judge-sampler'));
  fs.mkdirSync(OUT, { recursive: true });
  const DRY = flag('dry-run');
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/eval/estimator/router-table/rules.json'), 'utf8'));
  const ppc = Number(rules.test_next?.judge_points_per_output);
  const capPoints = Number(arg('cap-points') ?? 1);
  const draftShare = Number(arg('draft-share') ?? 1);
  const limits = await import('../lib/model-limits.mjs');
  const { c, db } = await mongo();
  try {
    // The window starts where the last real run's finished queue left it: a run the cap or the meter stopped leaves
    // its start in place, so the pages it did not reach are drawn from again.
    // --book=ID[,ID] (#7263): the book-depth mode, a pilot's books judged N pages each; it never moves the nightly window.
    const BOOKS = arg('book') ? new Set(arg('book').split(',').filter(Boolean)) : null;
    const PER_BOOK = Number(arg('per-book') ?? 3);
    // --lane=NAME (#7611): one lane only (seeding a new lane's cell); like book depth, it never moves the nightly window.
    const LANE = arg('lane') || null;
    if (LANE && !LANES.some((l) => l.enabled && l.lane === LANE)) throw new Error(`--lane=${LANE}: no enabled lane of that name`);
    const MODE = BOOKS ? 'book-depth' : LANE ? 'lane' : 'nightly';
    const last = await db.collection(RUNS).find({ dry_run: false, mode: { $nin: ['book-depth', 'lane'] } }).sort({ at: -1 }).limit(1).next();
    const since = new Date(arg('since') || (BOOKS || LANE ? DEFAULT_SINCE : last?.next_since) || DEFAULT_SINCE), until = new Date(arg('until') || Date.now());
    const today = until.toISOString().slice(0, 10);
    const seed = Number(arg('seed') ?? today.replace(/-/g, ''));
    const runId = `lane-judge-${until.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}${BOOKS ? '-books' : ''}${LANE ? '-lane' : ''}${DRY ? '-dry' : ''}`;
    const found = await findWrites(db, since, until, LANE);
    const { frame } = found;
    const cands = BOOKS ? found.cands.filter((c) => BOOKS.has(c.book_id)) : found.cands;
    const hist = await history(db);
    const { drawn: random, log } = BOOKS ? drawBookDepth(cands, hist, { seed, perBook: PER_BOOK }) : drawPages(cands, hist, { seed });
    const flaggedDrawn = flaggedStratum(cands, random, hist);
    const drawn = [...random.map((d) => ({ ...d, stratum: 'random' })), ...flaggedDrawn];
    log.flagged = flaggedDrawn.length;
    const budget = weeklyBudget({ callsLast7d: hist.callsLast7d, pointsPerCall: ppc, capPoints });
    const maxCalls = Math.min(budget.left, Number(arg('max-calls') ?? Infinity));
    const rnd = makeRng(seed ^ 0x7611);
    // Items in draw order: the lane's output, then its draft (the draft share is seeded per page).
    const week = isoWeek(until);
    // The flagged stratum first (judged always, or up to --flagged-share of the run's calls, v3#604), then the random
    // draw in draw order. Book depth (a pilot) puts the random draw first instead: the pilot's decision rests on it, and
    // a meter stop must not leave it half judged; it takes no cap.
    const flaggedShare = Number(arg('flagged-share') ?? 1);
    const flaggedCap = BOOKS ? Infinity : flaggedCallCap(maxCalls, flaggedShare);
    const randomItems = drawn.filter((x) => x.stratum !== 'flagged');
    const { items, flagged_left: flaggedLeft } = queueItems(randomItems, flaggedDrawn, { booksMode: !!BOOKS, flaggedCap, draftShare, rnd, capRnd: makeRng(seed ^ 0x604) });
    if (Number.isFinite(flaggedCap)) { log.flagged_cap_calls = flaggedCap; log.flagged_left = flaggedLeft; }
    // Wrong-page controls: two per cell x route per ISO week, first in line (a route whose control fails does not count).
    const controls = [];
    for (const g of [...new Set(drawn.map((d) => `${d.cell}|${d.route}`))]) {
      const [cell, route] = g.split('|');
      const owed = 2 - hist.rows.filter((r) => r.kind === 'wrong_page' && r.cell === cell && r.route === route && r.week === week).length;
      const mine = drawn.filter((d) => d.cell === cell && d.route === route && d.stratum !== 'flagged');
      for (let i = 0; i < owed && mine.length >= 3; i++) {
        const d = mine[i], other = mine.find((o, j) => j > i && o.book_id !== d.book_id);
        if (other) controls.push({ kind: 'wrong_page', d, other, route });
      }
    }
    // Planted controls (#7611): K per cell x route per ISO week, on pages the judge ACCEPTED before, still holding that
    // text; one error each in the body, the kind rotating B -> E. Judged blind beside the items; scored in the export.
    const planted = [];
    const PER_WEEK = Number(arg('planted') ?? 2);
    if (PER_WEEK > 0) {
      for (const g of [...new Set(drawn.map((d) => `${d.cell}|${d.route}`))]) {   // every cell x route judged this run, flagged-only ones too
        const [cell, route] = g.split('|');
        // A language the planter has no bank for (it plants la / de / fr) gets no planted control, and says so.
        const lang = drawn.find((d) => `${d.cell}|${d.route}` === g)?.lang;
        if (drawn.find((d) => `${d.cell}|${d.route}` === g)?.task === 'translation') { console.log(`  planted: the planter plants OCR errors, not translation errors (${g}); none owed`); continue; }
        if (!langCode(lang)) { console.log(`  planted: no planter for ${lang} (${g}); none owed`); continue; }
        const prior = await db.collection(VERDICTS).find(verdictQuery({ kind: 'planted', cell, route }), { projection: { planted_from: 1, week: 1 } }).toArray();
        const owed = PER_WEEK - prior.filter((r) => r.week === week).length;
        if (owed <= 0) continue;
        const accepted = await db.collection(VERDICTS).find(verdictQuery({ kind: 'item', cell, route, 'verdict.accept': true, 'draw.stratum': { $ne: 'flagged' } })).toArray();
        const ok = accepted.filter((r) => validRecord(r) && inEvidence(r));
        const texts = new Map((await db.collection('pages').find({ id: { $in: ok.map((r) => r.page_id) } }, { projection: { id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p.ocr?.data]));
        const sources = ok.map((rec) => ({ rec, text: texts.get(rec.page_id) })).filter((x) => typeof x.text === 'string' && h(x.text.trim()).slice(0, 16) === x.rec.text_hash);
        for (const x of planPlanted(sources, { owed, prior, lang, seed: seed ^ 0x7611 ^ parseInt(h(g).slice(0, 6), 16) })) {
          const r = x.rec;
          planted.push({ kind: 'planted', route, text: x.plantedText, plant: x.plant, from: r._id,
            d: { page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, cell, route, lane: r.lane, lang: r.lang, task: 'ocr', field: 'ocr', script_type: r.script_type, script_source: r.script_source,
              cell_hand: r.cell_hand, write: r.write, draft_model: r.draft_model, key: null, rate: null, u: null, human_read_count: r.draw?.human_read_count ?? null, stratum: 'planted' } });
        }
      }
    }
    const queue = [...controls, ...planted, ...items];
    const drawFile = path.join(OUT, `draw-${runId}.json`);
    fs.writeFileSync(drawFile, JSON.stringify({ run_id: runId, since, until, seed, frame, log, budget, max_calls: maxCalls, draft_share: draftShare, prompt_template_sha: PROMPT_TEMPLATE_SHA,
      mode: MODE, lane: LANE, books: BOOKS ? [...BOOKS] : null, per_book: BOOKS ? PER_BOOK : null,
      drawn: drawn.map(({ page_id, book_id, page_number, cell, route, key, rate, u, human_read_count, write, stratum, check_flag, change_share }) => ({ page_id, book_id, page_number, cell, route, key, rate, u, human_read_count, revision_id: write.revision_id, stratum, check_flag, change_share })),
      queue: queue.map((q) => ({ kind: q.kind, page_id: q.d.page_id, route: q.route, other: q.other?.page_id, ...(q.plant && { plant: q.plant, planted_from: q.from }) })) }, null, 1));
    const tally = {}; for (const d of drawn) tally[`${d.cell}/${d.route}`] = (tally[`${d.cell}/${d.route}`] ?? 0) + 1;
    console.log(`window ${since.toISOString()} .. ${until.toISOString()}  seed ${seed}  run ${runId}`);
    console.log(`frame ${JSON.stringify(frame)}`);
    console.log(`draw ${JSON.stringify(log)} -> ${drawn.length} pages ${JSON.stringify(tally)}; queue ${queue.length} calls (${controls.length} wrong-page controls, ${planted.length} planted)`);
    console.log(`budget: ${budget.maxCalls} calls / 7 days (${capPoints} pt / ${ppc} pt a call); ${hist.callsLast7d} made; ${maxCalls} this run`);
    const meter0 = await claudeMeter(limits);
    console.log(`meter: ${meter0 ? `${meter0.source} ${meter0.email ?? ''} weekly ${meter0.weekly}% 5h ${meter0.session}%` : 'unreadable'}`);
    if (DRY) { console.log(`dry run: nothing judged, nothing stored; draw in ${drawFile}`); return { runId, drawn, queue, frame }; }

    const { getPageSource } = await import('../lib/page-image-url.mjs');
    const pageDocs = new Map((await db.collection('pages').find({ id: { $in: [...new Set(queue.flatMap((q) => [q.d.page_id, q.other?.page_id].filter(Boolean)))] } },
      { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1, crop: 1, 'ocr.data': 1, 'translation.data': 1 } }).toArray()).map((p) => [p.id, p]));
    const drafts = new Map((await db.collection('page_revisions').find({ id: { $in: drawn.map((d) => d.write.revision_id) } }, { projection: { id: 1, data: 1 } }).toArray()).map((r) => [r.id, typeof r.data === 'string' ? r.data : null]));
    let calls = 0, stop = null, meterAt = 0, meter = meter0;
    const retry = [];
    for (const q of queue) {
      if (calls >= maxCalls) { stop = `weekly cap: ${budget.maxCalls} calls in 7 days`; break; }
      if (Date.now() - meterAt > 5 * 60e3) { meter = await claudeMeter(limits); meterAt = Date.now(); }
      const local = limits.claudeBlocked({ weeklyMax: WEEKLY_MAX, sessionMax: SESSION_MAX });
      const why = local ? `${local.reason} (until ${local.until})` : paceBlock(meter);
      if (why) { stop = why; break; }
      const p = pageDocs.get(q.d.page_id);
      const task = q.d.task ?? 'ocr', field = q.d.field ?? 'ocr';
      const { text, source } = judgeInput(q, p, q.other && pageDocs.get(q.other.page_id), q.kind === 'draft' ? drafts.get(q.d.write.revision_id) : null);
      const imageUrl = p && getPageSource(p);
      if (!text?.trim() || !imageUrl || (task === 'translation' && !source?.trim())) { console.log(`  skip ${q.kind} ${q.d.page_id}: ${!imageUrl ? 'no image' : !text?.trim() ? 'no text' : 'no source OCR'}`); continue; }
      if (q.kind === 'item' && (await import('../lib/page-text-writer.mjs')).textHash(p[field]) !== q.d.write.text_hash) { console.log(`  skip ${q.d.page_id}: rewritten since the draw`); continue; }
      const _id = `lj${h(`${q.kind}:${q.d.cell}:${q.route}:${q.d.page_id}:${q.other?.page_id ?? ''}:${h(text.trim())}`).slice(0, 16)}`;
      // all origins: an _id dedupe before insert (test ids are prefixed ljt), not a read of evidence.
      if (await db.collection(VERDICTS).findOne({ _id }, { projection: { _id: 1 } })) continue;
      const it = { id: _id, task, lang: q.d.lang, image_url: imageUrl, text, ...(source != null && { source }) };
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lj-opus-'));
      let res;
      try {
        const img = await fetch(imageUrl);
        if (!img.ok) { console.log(`  skip ${q.d.page_id}: image HTTP ${img.status}`); continue; }
        fs.writeFileSync(path.join(ws, 'page.jpg'), Buffer.from(await img.arrayBuffer()));
        const prompt = judgePrompt(it, 'the file ./page.jpg in your working directory (open it with Read before you answer)');
        const t0 = Date.now(); calls++;
        res = await opusCall(prompt, ws);
        if (res.cls === 'quota') { limits.noteLimitHit('claude', { reason: res.text.slice(0, 200) }); stop = 'quota reply from claude -p'; break; }
        const v = parseVerdict(res.text);
        const doc = { _id, kind: q.kind, page_id: q.d.page_id, book_id: q.d.book_id, page_number: q.d.page_number, cell: q.d.cell, route: q.route, lane: q.d.lane, lang: q.d.lang, task,
          other_page_id: q.other?.page_id, script_type: q.d.script_type, script_source: q.d.script_source, cell_hand: q.d.cell_hand, write: q.d.write, draft_model: q.d.draft_model, image_url: imageUrl, text_hash: h(text.trim()).slice(0, 16),
          ...(source != null && { source_hash: h(source.trim()).slice(0, 16) }),
          judge: { by: 'claude -p --model opus', model_reported: res.model, prompt_template_sha: promptTemplateSha(task), prompt_sha: h(prompt).slice(0, 16), instrument: 'route-judge-6740 judgePrompt' },
          verdict: v, raw: v ? undefined : String(res.text).slice(0, 500), cls: res.cls, usage: res.usage, list_usd: res.cost, secs: Math.round((Date.now() - t0) / 1000),
          ...(q.kind === 'planted' && { plant: q.plant, planted_from: q.from, catch: v ? scorePlant(v, q.plant) : null }),
          seed, run_id: runId, week, draw: { key: q.d.key, rate: q.d.rate, u: q.d.u, human_read_count: q.d.human_read_count, stratum: q.d.stratum ?? 'random', ...(BOOKS && { mode: 'book-depth' }), ...(q.d.check_flag != null && { check_flag: q.d.check_flag, change_share: q.d.change_share }) }, called: true, judged_at: new Date().toISOString() };
        await db.collection(VERDICTS).insertOne(doc);
        console.log(`  ${q.kind} ${q.d.cell}/${q.route} ${q.d.book_id}:${q.d.page_number}: ${v ? `accept=${v.accept} ${v.fidelity} (${(v.defects || []).length} defects)` : `unparsed ${res.cls ?? ''}`}`);
        if (q.kind === 'item' && v && (!v.accept || wrongText(v))) retry.push({ page_id: q.d.page_id, book_id: q.d.book_id, page_number: q.d.page_number, cell: q.d.cell, route: q.route, accept: v.accept, fidelity: v.fidelity,
          defects: (v.defects || []).map((d) => ({ class: cls(d), severity: d.severity, quote: String(d.quote || '').slice(0, 120) })), next: LANES.find((l) => l.lane === q.d.lane)?.retry_next ?? 'GPU draft > agy (#7611 retry queue)' });
      } finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
    const meter1 = await claudeMeter(limits);
    if (retry.length) fs.writeFileSync(path.join(OUT, `retry-queue-${runId}.jsonl`), retry.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const runDoc = { _id: runId, dry_run: false, mode: MODE, ...(LANE && { lane: LANE }), ...(BOOKS && { books: [...BOOKS], per_book: PER_BOOK }), since, until, seed, frame, draw_log: log, drawn: drawn.length, queue: queue.length, calls, stop, budget, cap_points: capPoints,
      draft_share: draftShare, flagged_share: flaggedShare, meter_before: meter0, meter_after: meter1, prompt_template_sha: PROMPT_TEMPLATE_SHA, retry_queue: retry, host: os.hostname(), at: new Date().toISOString() };
    runDoc.next_since = stop ? since : until;
    await db.collection(RUNS).insertOne(runDoc);
    console.log(`judged ${calls} calls; ${stop ? `STOPPED: ${stop}` : 'queue done'}; ${retry.length} rejected -> retry queue`);
    return { runId, calls, stop, retry };
  } finally { await c.close(); }
}

/** Fill script_type / cell_hand on store records that lack them (records from before the rule; idempotent). */
async function annotate() {
  const { c, db } = await mongo();
  try {
    const todo = await db.collection(VERDICTS).find(verdictQuery({ script_type: { $exists: false } }), { projection: { _id: 1, page_id: 1, book_id: 1, lane: 1 } }).toArray();
    if (!todo.length) { console.log('annotate: nothing to do'); return 0; }
    const pages = new Map((await db.collection('pages').find({ id: { $in: [...new Set(todo.map((r) => r.page_id))] } }, { projection: { id: 1, script_type: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p]));
    const prof = await bookProfiles(db, [...new Set(todo.map((r) => r.book_id))]);
    for (const r of todo) {
      const p = pages.get(r.page_id), sc = scriptClass(p?.ocr?.data, p?.script_type, bookHand(prof.get(r.book_id)));
      await db.collection(VERDICTS).updateOne({ _id: r._id, script_type: { $exists: false } }, { $set: { ...sc, cell_hand: LANES.find((l) => l.lane === r.lane)?.hand ?? null, script_annotated_at: new Date().toISOString() } });
    }
    console.log(`annotate: ${todo.length} records given a script type`);
    return todo.length;
  } finally { await c.close(); }
}

async function readStore() {
  const { c, db } = await mongo();
  try { return { records: await db.collection(VERDICTS).find(verdictQuery({})).toArray(), runs: await db.collection(RUNS).find({ dry_run: false }).sort({ at: 1 }).toArray() }; } finally { await c.close(); }
}

async function doExport(file, root) {
  const { records, runs } = await readStore();
  const score = exportScore(records);
  // The measured price: the meter's movement over the runs that judged (integer percents, the account is shared).
  const judgedRuns = runs.filter((r) => r.calls > 0 && r.meter_before?.weekly != null && r.meter_after?.weekly != null && r.meter_before.email === r.meter_after.email);
  const pts = judgedRuns.reduce((a, r) => a + Math.max(0, r.meter_after.weekly - r.meter_before.weekly), 0), n = judgedRuns.reduce((a, r) => a + r.calls, 0);
  score.meter = { runs: judgedRuns.length, calls: n, weekly_points_delta: pts, points_per_call: n ? +(pts / n).toPrecision(3) : null,
    note: 'upper bound: integer meter, and the account is shared with the box\'s other sessions' };
  if (file) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(file, JSON.stringify(score, null, 1) + '\n'); }
  if (root) writeEvidence(root, score);
  for (const [cell, C] of Object.entries(score.cells)) for (const [route, x] of Object.entries({ ...C.routes, ...C.routes_not_counted }))
    console.log(`${cell}/${route}: ${x.counts ? 'counts' : 'control not passed'} accept ${x.accept} [${x.accept_ci.ci95?.join(', ')}] by ${x.accept_ci.unit} wrong_text ${x.wrong_text_pages} books ${x.books}`);
  return score;
}

const sh = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts }); if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${r.stderr || r.stdout}`); return r.stdout; };
const REPO = () => process.env.SL_REPO || '/data/scratch/sl/sourcelibrary';

/** The repo paths build.py opens: the table's own folder, its inputs, the script split's, and every evidence source but ours. */
export function rebuildInputs(rules, RT = 'scripts/eval/estimator/router-table') {
  const ss = rules.script_split?.on ? [rules.script_split.waiting].filter(Boolean) : [];
  // defect-rate.py and the 2026-10-30 inventory: route-evidence.mjs export rebuilds defect-rates.json in this copy
  return [...new Set([RT, 'scripts/eval/estimator/ocr', 'scripts/eval/estimator/chain', 'scripts/eval/route-judge-6740/defect-rate.py', 'scripts/eval/route-judge-6740/results/defect-rate-2026-10-30', ...Object.values(rules.inputs), ...ss,
    ...rules.cells.flatMap((c) => c.routes.flatMap((r) => (r.evidence || []).map((e) => e.score))),
    // every other file rules.json names (typed_edition sources since #1015, and whatever a later block adds): the copy
    // must hold all of build.py's inputs, or the nightly fails before the bind (v3 #360: typed-gt-845 was missing)
    ...repoPaths(rules)])]
    .filter((p) => p !== EVIDENCE_PATH && p !== BY_SCRIPT_PATH);
}

/** Every string value in obj that names a repo path under scripts/ (rules.json's inputs, wherever they sit). */
export function repoPaths(obj, out = []) {
  if (Array.isArray(obj)) for (const v of obj) repoPaths(v, out);
  else if (obj && typeof obj === 'object') for (const v of Object.values(obj)) repoPaths(v, out);
  else if (typeof obj === 'string' && /^scripts\/[\w./@+-]+$/.test(obj)) out.push(obj);
  return out;
}

/** build.py on a copy of origin/main, before and after the export; publish; comment on #7263 when a decision flips. */
async function rebuild() {
  const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'lane-judge-sampler'));
  const stamp = new Date().toISOString().slice(0, 10), dir = path.join(OUT, 'rebuild', stamp);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  // a nightly leaves one copy of the build inputs a day: keep the last 7 (v3 #360, the bind's own cron line)
  for (const d of fs.readdirSync(path.dirname(dir)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(0, -7)) fs.rmSync(path.join(path.dirname(dir), d), { recursive: true, force: true });
  const ref = arg('ref') || 'origin/main', RT = 'scripts/eval/estimator/router-table';
  sh('git', ['-C', REPO(), 'fetch', '-q', 'origin', 'main']);
  const rulesText = sh('git', ['-C', REPO(), 'show', `${ref}:${RT}/rules.json`]);
  const rules = JSON.parse(rulesText);
  // only paths present at the ref: rules.json also names records (experiment .md files) that a later PR may move,
  // and one missing path would fail git archive and with it the whole nightly
  const atRef = sh('git', ['-C', REPO(), 'ls-tree', '-r', '--name-only', ref, '--', ...rebuildInputs(rules, RT)]).split('\n').filter(Boolean);
  const need = rebuildInputs(rules, RT).filter((p) => atRef.some((f) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`)));
  const gone = rebuildInputs(rules, RT).filter((p) => !need.includes(p));
  if (gone.length) console.log(`rebuild: not at ${ref}, not copied: ${gone.join(', ')}`);
  const tar = spawnSync('git', ['-C', REPO(), 'archive', '--format=tar', ref, ...need], { maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error(`git archive: ${tar.stderr}`);
  sh('tar', ['-x', '-C', dir], { input: tar.stdout, encoding: undefined });
  // --export=FILE: a given score.json instead of the store (a replay, or a test of the feed)
  const score = arg('export') ? JSON.parse(fs.readFileSync(arg('export'), 'utf8')) : await doExport(null, dir);
  if (arg('export')) writeEvidence(dir, score);
  // #8283: the one decision input. QA verdicts into the store (additive), the store into this copy's defect-rates.json
  const evidence = path.join(REPO(), 'scripts/eval/route-evidence.mjs');
  if (!flag('no-publish') && !arg('export')) sh('node', [evidence, 'ingest', '--apply'], { cwd: REPO() });   // a replay or a test writes nothing
  sh('node', [evidence, 'export', `--out=${path.join(dir, 'route-evidence')}`], { cwd: REPO(), env: { ...process.env, ROUTE_EVIDENCE_CWD: dir } });
  const py = (name, extra = []) => sh('python3', [`${RT}/build.py`, '--name', name, ...extra], { cwd: dir });
  py('baseline');
  let text = rulesText; const added = [];
  for (const { cell, route, entry } of evidenceEntries(score, rules)) { text = addEvidence(text, cell, route, entry); added.push(`${cell}/${route}`); }
  fs.writeFileSync(path.join(dir, RT, 'rules.json'), text);
  py('lane-judge', ['--before', `${RT}/baseline.json`]);
  // V3 for each cell's real n (#8283): rows[].v3, which the bind below gates on, and a section in the .md
  sh('python3', [`${RT}/v3_sim.py`, `${RT}/lane-judge.json`, '--reps', '1000', '--procs', '4', '--annotate'], { cwd: dir });
  const table = JSON.parse(fs.readFileSync(path.join(dir, RT, 'lane-judge.json'), 'utf8'));
  const md = fs.readFileSync(path.join(dir, RT, 'lane-judge.md'), 'utf8');
  const decisions = Object.fromEntries(table.rows.map((r) => [r.id, `${r.decision} ${r.route}`]));
  const pubDir = path.join(OUT, 'published'); fs.mkdirSync(pubDir, { recursive: true });
  const prevFile = path.join(pubDir, 'latest.json');
  const prev = fs.existsSync(prevFile) ? JSON.parse(fs.readFileSync(prevFile, 'utf8')).decisions
    : Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, RT, 'baseline.json'), 'utf8')).rows.map((r) => [r.id, `${r.decision} ${r.route}`]));
  const flips = Object.keys(decisions).filter((k) => prev[k] && prev[k] !== decisions[k]).map((k) => ({ cell: k, before: prev[k], after: decisions[k] }));
  const sha = sh('git', ['-C', REPO(), 'rev-parse', '--short', ref]).trim();
  const pub = { _id: 'router-table:lane-judge', as_of: new Date().toISOString(), main_sha: sha, evidence_added: added, decisions, flips,
    lane_evidence: Object.fromEntries(Object.entries(score.cells).map(([c, C]) => [c, Object.fromEntries(Object.entries(C.routes).map(([r, x]) => [r, { accept: x.accept, wrong_text: x.wrong_text_pages, books: x.books, ci: x.accept_ci.ci95 }]))])),
    rows: table.rows.map((r) => ({ id: r.id, decision: r.decision, route: r.route, before: r.before, routes: r.routes.map((x) => ({ id: x.id, k: x.k, n: x.n, wrong: x.wrong, mean: x.mean, ci90: x.ci90 })) })), table_md: md };
  fs.writeFileSync(path.join(pubDir, `${stamp}.json`), JSON.stringify(pub, null, 1));
  fs.writeFileSync(prevFile, JSON.stringify(pub, null, 1));
  if (!flag('no-publish')) { const { c, db } = await mongo(); try { await db.collection('ops_reports').replaceOne({ _id: pub._id }, pub, { upsert: true }); } finally { await c.close(); } }
  console.log(`rebuilt on ${ref} ${sha}: evidence added ${added.join(', ') || 'none'}; flips ${flips.length}`);
  // Router binding (#7263, router-optimization-paper.md build step 5): has each decided cell of current.json shipped?
  // Posted when its drift changes (a cell newly unshipped, mismatched, waived or fixed), with the flips or alone.
  let binding = null;
  const bindingFile = path.join(pubDir, 'binding-posted.json');
  try {
    const d = await import('../maintenance/router-board-push.mjs');
    const r = d.driftFromRepo();
    const last = fs.existsSync(bindingFile) ? JSON.parse(fs.readFileSync(bindingFile, 'utf8')).signature : null;
    if (r.signature !== last) binding = { md: d.driftMarkdown(r), signature: r.signature };
    console.log(`router binding: ${JSON.stringify(r.tally)}${binding ? ' (changed)' : ''}`);
  } catch (e) { console.log(`router binding: not run (${e.message})`); }
  if ((flips.length || binding) && !flag('no-post')) {
    const body = [...(flips.length ? [`**Router table, lane-judge sampler nightly (#7611)**: ${flips.length} cell decision(s) changed with the judged lane output (build.py on main ${sha}).`, '',
      '| cell | before | after | lane evidence |', '|---|---|---|---|',
      ...flips.map((f) => `| ${f.cell} | ${f.before} | ${f.after} | ${Object.entries(pub.lane_evidence[f.cell] ?? {}).map(([r, x]) => `${r} ${x.accept} (wrong text ${x.wrong_text}, ${x.books} books)`).join('; ') || 'none (other evidence moved)'} |`), '',
      'Published: ops_reports `router-table:lane-judge`. A bound route that changed moves through the auto-bind PR, if V3 and the judge gate pass it (#8283).'] : []),
    ...(binding ? [...(flips.length ? ['', '---', ''] : []), binding.md] : [])].join('\n');
    sh('gh', ['issue', 'comment', '7263', '--repo', 'Embassy-of-the-Free-Mind/sourcelibrary-v2', '--body', body]);
    if (binding) fs.writeFileSync(bindingFile, JSON.stringify({ at: new Date().toISOString(), signature: binding.signature }));
  }
  // New containment candidates go on #7611, once each.
  const seenFile = path.join(OUT, 'contain-posted.json'), seen = new Set(fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, 'utf8')) : []);
  const fresh = score.contain_candidates.filter((x) => !seen.has(`${x.page_id}:${x.route}`));
  if (fresh.length && !flag('no-post')) {
    const body = [`**Containment candidates from the lane-judge sampler** (the judge says these served pages carry text not on the leaf; check by eye before containing, containment-on-finding.md):`, '',
      '| book:page | cell / route | defects |', '|---|---|---|',
      ...fresh.map((x) => `| ${x.book_id}:${x.page_number} | ${x.cell} / ${x.route} | ${x.defects.map((d) => `${cls(d)} "${String(d.quote || '').slice(0, 80).replace(/[|\n]/g, ' ')}"`).join('; ')} |`)].join('\n');
    sh('gh', ['issue', 'comment', '7611', '--repo', 'Embassy-of-the-Free-Mind/sourcelibrary-v2', '--body', body]);
    for (const x of fresh) seen.add(`${x.page_id}:${x.route}`);
    fs.writeFileSync(seenFile, JSON.stringify([...seen]));
  }
  // --bind-dry-run: the guard's verdict and diff on this rebuild, written to OUT/binds/ only (no push, page, issue or record)
  if (!flag('no-bind') && (flag('bind-dry-run') || (!flag('no-publish') && !arg('export')))) await autoBind({ OUT, dir, RT, ref, table, stamp, sha });
  return { flips, added, sha };
}

/** The auto-bind PR's body: the diff, what stayed and why, the lanes the move leaves behind, the way back (#8283). */
export function bindPrBody({ plan, mismatches, sha, name }) {
  const cell = (m) => `| ${m.cell} | ${m.from ?? 'nothing bound'} | ${m.to ?? 'nothing bound'} |`;
  return [`The nightly rebuild (\`lane-judge-sampler.mjs rebuild\`, build.py on main ${sha} and the evidence store) binds \`${name}\`. Moving \`current.json\` is the decision; a cell moves only when it passes V3 and the judge-validity gate (#8283).`, '',
    `**Moved: ${plan.moved.length} cell(s)**`, '', '| cell | runs now | runs after | decision | pages waiting |', '|---|---|---|---|---|',
    ...plan.moved.map((m) => `${cell(m)} ${m.decision.replace(/\|/g, '/').slice(0, 120)} | ${m.pages_waiting.toLocaleString('en-US')} |`), '',
    `**Not moved: ${plan.blocked.length} cell(s)**, pinned where they run`, ...(plan.blocked.length ? ['', '| cell | runs now | would run | why |', '|---|---|---|---|', ...plan.blocked.map((m) => `${cell(m)} ${m.why} |`)] : []), '',
    `**Lanes whose flags no longer match: ${mismatches.length}** (they page, and keep running until their flags change)`, ...mismatches.map((f) => `- ${describeFinding(f)}`), '',
    'Rollback: revert this PR; auto-bind then pauses until current.json is next moved by hand. Every paid read is kept. Waivers still expire on their dates.', '',
    'Part of #8283', '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)'].join('\n');
}

export const BIND_REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
export const HELD_ISSUE_TITLE = 'Router: the nightly bind is held for a session (#360 guard)';
export const BIND_RECORD_TYPE = 'router-bind';

/** The how-to a held bind's issue carries: who lifts it, and the two ways (v3 #360). */
export const HELD_HOW = (OUT) => ['**Who lifts a held bind:** a session, with a note on this issue saying what it checked and why. Either',
  `- apply it: \`node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lane-judge-sampler.mjs rebuild --out=${OUT} --no-post --accept-large="<who, why, link to the note>"\` (the same bind, past the size guard, as a tier:auto PR), or`,
  '- move the cells you agree with by hand in `current.json` (`cells` pins), and leave the rest: the next nightly then holds only what is left.',
  'A hand block (the `blocked` label on an open `router-bind/nightly` PR) is lifted the same way: by a session, with a note on #360.'].join('\n');

/** One ops_reports record per bind (applied, held, hand-blocked or nothing to bind), shown on /admin/router. */
export function bindRecord({ name, stamp, sha, plan, guard, outcome, pr = null, issue = null, accepted = null, now = new Date() }) {
  return { _id: `${BIND_RECORD_TYPE}:${stamp}`, type: BIND_RECORD_TYPE, generated_at: now, name, main_sha: sha, outcome, pr, issue, accepted,
    cells: guard.cells, pages: guard.pages, limits: guard.limits, over: guard.over,
    moved: plan.moved.map(({ cell, from, to, kn_from, kn_to, pages_waiting, decision }) => ({ cell, from, to, kn_from, kn_to, pages_waiting, decision: String(decision || '').slice(0, 160) })),
    waived: plan.blocked.filter((b) => b.waived).map((b) => ({ cell: b.cell, until: b.waived })),
    not_moved: plan.blocked.filter((b) => !b.waived).map((b) => ({ cell: b.cell, why: String(b.why).slice(0, 160) })) };
}

async function saveBindRecord(rec) {
  const { c, db } = await mongo();
  try { await db.collection('ops_reports').replaceOne({ _id: rec._id }, rec, { upsert: true }); } finally { await c.close(); }
}

const ghRepo = ['--repo', BIND_REPO];
function heldIssue({ create, body }) {
  const found = sh('gh', ['issue', 'list', ...ghRepo, '--state', 'open', '--search', `in:title "${HELD_ISSUE_TITLE}"`, '--json', 'number,title', '--jq', `[.[] | select(.title == "${HELD_ISSUE_TITLE}")][0].number // empty`]).trim();
  if (found) { sh('gh', ['issue', 'comment', found, ...ghRepo, '--body', body]); return Number(found); }
  if (!create) return null;
  const url = sh('gh', ['issue', 'create', ...ghRepo, '--title', HELD_ISSUE_TITLE, '--body', body]).trim();
  return Number(url.split('/').pop());
}

/**
 * The nightly bind (#8283) behind the guard (v3 #360). planBind gives the moves; bindGuard applies them by a tier:auto PR
 * when they are at most 3 cells and 200,000 waiting pages, and otherwise holds: the live table stays, the diff goes to
 * OUT/binds/, to one open issue (HELD_ISSUE_TITLE), and to ntfy once per distinct diff. --bind-dry-run prints and writes
 * the diff only. --accept-large="<note>" is a session lifting a held bind. Every run's outcome is an ops_reports record.
 */
async function autoBind({ OUT, dir, RT, ref, table, stamp, sha }) {
  const dry = flag('bind-dry-run'), accepted = arg('accept-large') || null;
  const last = sh('git', ['-C', REPO(), 'log', '-1', '--format=%s', ref, '--', `${RT}/current.json`]).trim();
  if (/^Revert\b/.test(last)) { console.log(`auto-bind: paused, the last move of current.json is a revert (${last})`); return null; }
  const translations = JSON.parse(sh('git', ['-C', REPO(), 'show', `${ref}:scripts/lib/translation-routing-table.json`]));
  const refuse = (row) => { const language = trFirstLanguage(row.id); return ocrCellNoLane(row, Object.values(FIRST_READ_CELL)) || (language && translationDisagrees(row, translateLaneForBook(translations, { language }))); };
  const name = `${stamp}-nightly`, plan = planBind(loadCurrentTable(path.join(dir, RT)), table, { name, today: stamp, refuse });
  const guard = bindGuard(plan), diff = bindDiffMarkdown(plan, guard, { name, sha }), signature = bindSignature(plan);
  const bindsDir = path.join(OUT, 'binds'); fs.mkdirSync(bindsDir, { recursive: true });
  const base = path.join(bindsDir, `${name}${dry ? '.dry' : ''}`);
  fs.writeFileSync(`${base}.md`, diff + '\n');
  fs.writeFileSync(`${base}.json`, JSON.stringify({ name, sha, guard, signature, moved: plan.moved, blocked: plan.blocked }, null, 1));
  console.log(`auto-bind: ${guard.verdict.toUpperCase()}: ${guard.cells} cell(s), ${guard.pages} pages waiting; ${plan.blocked.length} not moved (${plan.blocked.filter((b) => b.waived).length} left to waivers). Diff: ${base}.md`);
  if (dry) { console.log(diff); return { guard, plan, diff }; }
  const heldFile = path.join(OUT, 'bind-held.json');
  const held = fs.existsSync(heldFile) ? JSON.parse(fs.readFileSync(heldFile, 'utf8')) : null;
  const record = (outcome, extra = {}) => saveBindRecord(bindRecord({ name, stamp, sha, plan, guard, outcome, accepted, ...extra }));

  if (guard.verdict === 'hold' && !accepted) {
    let issue = held?.issue ?? null;
    if (held?.signature !== signature) {   // a new diff: one comment and one page; the same diff tomorrow stays quiet
      issue = heldIssue({ create: true, body: [diff, '', HELD_HOW(OUT), '', 'Filed by `lane-judge-sampler.mjs rebuild` (the nightly bind guard, #360). It closes itself when a bind applies or nothing is left to bind.'].join('\n') });
      try {
        await ntfyPost(null, { method: 'POST', headers: { Title: `Router nightly bind held: ${guard.cells} cells, ${guard.pages.toLocaleString('en-US')} pages`, Priority: 'default', Tags: 'twisted_rightwards_arrows' },
          body: `${guard.over.join('; ')}. The live table is unchanged; a session decides. https://github.com/${BIND_REPO}/issues/${issue}` });
      } catch { /* the issue carries it */ }
      fs.writeFileSync(heldFile, JSON.stringify({ at: new Date().toISOString(), name, signature, issue }));
    }
    await record('held', { issue });
    console.log(`auto-bind: HELD (${guard.over.join('; ')}); issue #${issue}`);
    return null;
  }
  const closeHeld = (why) => {
    if (!held?.issue) return;
    try { sh('gh', ['issue', 'close', String(held.issue), ...ghRepo, '--comment', `${why} (${name}, main ${sha}).`]); } catch (e) { console.log(`auto-bind: could not close #${held.issue}: ${e.message}`); }
    fs.rmSync(heldFile, { force: true });
  };
  if (guard.verdict === 'none') { closeHeld('Nothing is left to bind: the live table already runs what the build binds'); await record('none'); return null; }

  const branch = 'router-bind/nightly';
  const open = JSON.parse(sh('gh', ['pr', 'list', ...ghRepo, '--head', branch, '--state', 'open', '--json', 'number,labels']) || '[]')[0];
  if (open?.labels?.some((l) => l.name === 'blocked')) {   // a hand block stays until a session lifts it, with a note on #360
    await record('hand-blocked', { pr: open.number });
    console.log(`auto-bind: #${open.number} carries a hand-applied \`blocked\`; not pushed`);
    return null;
  }
  const pushed = await inMainWorktree(OUT, branch, async (wt) => {
    for (const ext of ['json', 'md']) fs.copyFileSync(path.join(dir, RT, `lane-judge.${ext}`), path.join(wt, RT, `${name}.${ext}`));
    fs.writeFileSync(path.join(wt, RT, 'current.json'), JSON.stringify(plan.pointer, null, 1) + '\n');
    sh('node', ['scripts/maintenance/router-routing-rows.mjs', '--write'], { cwd: wt });
    const { servedByCrontab, defaultCrontabs } = await import('../maintenance/router-board-push.mjs');
    const served = defaultCrontabs(wt).flatMap((f) => servedByCrontab(fs.readFileSync(path.join(wt, f), 'utf8')));
    const mismatches = checkBinding(loadCurrentTable(path.join(wt, RT)), served, { today: stamp }).filter((f) => f.status === 'mismatch');
    sh('git', ['-C', wt, 'add', RT, 'scripts/lib/ocr-routing-table.json', 'scripts/lib/translation-routing-table.json', '.claude/docs/routing.md', 'scripts/eval/ocr-routing/README.md']);
    sh('git', ['-C', wt, 'commit', '-s', '-q', '-m', `router(#8283): bind ${name}\n\n${plan.moved.length} cell(s) move, ${guard.pages} pages waiting; made by lane-judge-sampler.mjs rebuild${accepted ? ` past the #360 guard (accepted: ${accepted})` : ' within the #360 guard'}.`]);
    sh('git', ['-C', wt, 'push', '-q', '-f', '-u', 'origin', branch]);
    const body = [diff, ...(accepted ? ['', `**Past the size guard by a session:** ${accepted}`] : []), '', '---', '', bindPrBody({ plan, mismatches, sha, name })].join('\n');
    if (open) { sh('gh', ['pr', 'edit', String(open.number), ...ghRepo, '--title', `router(#8283): bind ${name}`, '--body', body]); return open.number; }
    const url = sh('gh', ['pr', 'create', ...ghRepo, '--base', 'main', '--head', branch, '--label', 'tier:auto', '--title', `router(#8283): bind ${name}`, '--body', body]).trim();
    return Number(url.split('/').pop());
  });
  await record('applied', { pr: pushed });
  if (accepted) closeHeld(`A session applied the held bind past the guard as PR #${pushed}: ${accepted}`);
  else closeHeld(`The bind is within the guard and applies by itself as PR #${pushed}`);
  console.log(`auto-bind: APPLIED as #${pushed} (tier:auto)`);
  return branch;
}

/** fn(wt) on a fresh worktree of origin/main at branch `branch`, with the file the pre-commit hook needs; removed after. */
async function inMainWorktree(OUT, branch, fn) {
  const wt = path.join(OUT, 'pr-worktree');
  sh('git', ['-C', REPO(), 'fetch', '-q', 'origin', 'main']);
  if (fs.existsSync(wt)) sh('git', ['-C', REPO(), 'worktree', 'remove', '--force', wt]);
  sh('git', ['-C', REPO(), 'worktree', 'add', '-q', '-B', branch, wt, 'origin/main']);
  try {
    for (const f of ['src/lib/vendor/lamejs-bundle.js']) if (fs.existsSync(path.join(REPO(), f))) { fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true }); fs.copyFileSync(path.join(REPO(), f), path.join(wt, f)); }
    return await fn(wt);
  } finally { sh('git', ['-C', REPO(), 'worktree', 'remove', '--force', wt]); }
}

/** The repo copy: a PR (never main) with the export and the rules.json entries. */
async function weeklyPr() {
  const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'lane-judge-sampler'));
  const stamp = new Date().toISOString().slice(0, 10), branch = `lane-judge/weekly-${stamp}`;
  const RT = 'scripts/eval/estimator/router-table';
  return inMainWorktree(OUT, branch, async (wt) => {
    const score = await doExport(null, wt);
    const rf = path.join(wt, RT, 'rules.json');
    let text = fs.readFileSync(rf, 'utf8'); const rules = JSON.parse(text), added = [];
    for (const { cell, route, entry } of evidenceEntries(score, rules)) { const t2 = addEvidence(text, cell, route, entry); if (t2 !== text) added.push(`${cell}/${route}`); text = t2; }
    fs.writeFileSync(rf, text);
    const changed = sh('git', ['-C', wt, 'status', '--porcelain', '--', EVIDENCE_PATH, BY_SCRIPT_PATH, `${RT}/rules.json`]).trim();
    if (!changed) { console.log('weekly-pr: no change against main'); return null; }
    sh('git', ['-C', wt, 'add', EVIDENCE_PATH, BY_SCRIPT_PATH, `${RT}/rules.json`]);
    sh('git', ['-C', wt, 'commit', '-s', '-q', '-m', `eval(#7611): lane-judge sampler weekly snapshot ${stamp}\n\nThe store's verdicts as router evidence (${EVIDENCE_PATH})${added.length ? `; rules.json entries added: ${added.join(', ')}` : ''}.`]);
    sh('git', ['-C', wt, 'push', '-q', '-f', '-u', 'origin', branch]);
    const lines = Object.entries(score.cells).flatMap(([c, C]) => Object.entries(C.routes).map(([r, x]) => `| ${c} | ${r} | ${x.accept} | ${x.accept_ci.ci95?.join('–') ?? ''} | ${x.wrong_text_pages} | ${x.books} |`));
    const body = [`Weekly snapshot of the lane-judge sampler store (#7611): the export as \`${EVIDENCE_PATH}\`${added.length ? ` and new rules.json evidence entries (${added.join(', ')})` : ''}. Made by \`lane-judge-sampler.mjs weekly-pr\`; the box rebuilds the table nightly either way (ops_reports \`router-table:lane-judge\`).`, '',
      '| cell | route | accepted | 95% CI (by book) | wrong text | books |', '|---|---|---|---|---|---|', ...lines, '',
      'Out of scope: the routing tables (the nightly auto-bind moves them, #8283); no page text changes.', '', 'Part of #7611', '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)'].join('\n');
    const existing = sh('gh', ['pr', 'list', '--repo', 'Embassy-of-the-Free-Mind/sourcelibrary-v3', '--head', branch, '--json', 'number', '--jq', '.[0].number']).trim();
    if (!existing) sh('gh', ['pr', 'create', '--repo', 'Embassy-of-the-Free-Mind/sourcelibrary-v3', '--base', 'main', '--head', branch, '--title', `eval(#7611): lane-judge sampler weekly snapshot ${stamp}`, '--body', body]);
    console.log(`weekly-pr: ${existing ? `updated #${existing}` : 'opened'} ${branch}`);
    return branch;
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const STAGE = process.argv[2];
  const stages = {
    run, export: () => doExport(arg('file') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'lane-judge-sampler', 'lane-judge.score.json')),
    rebuild, annotate, 'weekly-pr': weeklyPr,
    nightly: async () => { const r = await run(); await annotate(); await rebuild(); return r; },
  };
  if (!stages[STAGE]) { console.error(`stages: ${Object.keys(stages).join(' | ')}`); process.exit(2); }
  await stages[STAGE]();
}
