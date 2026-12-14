#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-8405/run.mjs is the study that chose the paired-fifths draw (#8405: 24 of 159
// books good on 5 pages were bad on 10 paired pages; preregistered bar 5%); its join rules, image fetch and text
// cleaning are imported. The call shape is the P5-opus arm of the #8478 call-shape test (scripts/eval/callshape-8478/
// run.mjs on PR #8495: batchPrompt / parseBatch for a pair). It is restated here because that PR is not merged and a
// standing check cannot import from an unmerged study; the prompt is byte-identical for a pair (tests pin the cut
// points). scripts/maintenance/judge-verdicts-to-book-checks.mjs maps route-judge verdicts to book_checks; the page
// mapping below follows it (fidelity <= 3 serious, <= 2 fix). scripts/lib/book-checks.mjs recordPageVerdicts() writes.
/**
 * paired-fifths-check v2: the standing Opus check of a book (scripts/eval/methods/paired-fifths-check.md).
 * For each book: the paired-fifths draw (scripts/lib/paired-fifths.mjs, seeded by the book id), then ONE Opus call per
 * pair of facing pages, with both scans, both transcriptions and both English pages, judging each page (transcription
 * and English) and the break between them. Five calls a book (v1 made fifteen). One book_checks row.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/paired-fifths-check.mjs \
 *        --books=<id,id,...> | --books-file=<file, one id a line>  [--apply] [--max-calls=N] [--concurrency=3] [--run-id=…]
 *        [--evidence-dir=DIR] [--judge=claude-p|agy-opus] [--reader-warning=false]
 *        [--pairs-only [--include-withdrawn] [--pair-cells=<cell,…>]]
 *
 * --judge (v3 #553): who reads. `claude-p` (the default) is `claude -p --model opus` on this box's Claude subscription,
 * behind the lane-judge pace guard. `agy-opus` is Claude Opus through agy's "Claude and GPT" pool (AGY_OPUS_MODEL), on
 * every agy account present on the box (the default login and each POOL_HOMES login), at most 2 calls at once an
 * account: the same prompt, the same two images in the call's workspace, the same parse. Before each book each
 * account's Claude group is read from /quota; an account under 10% of either bucket (agy-cli.mjs AGY_CLAUDE_FLOOR) takes
 * no more calls, and the run stops when none is left. The row records reader.via (claude-p | agy) and reader.pool (the
 * agy account). The call is tagged purpose 'judge', the one exception agy-cli.mjs and agy-guard.sh make for Claude.
 * --reader-warning=false writes rows that are kept for measurement but warn no reader (a calibration run).
 *
 * A books file whose lines are JSON objects ({"book_id": …, "stratum": "uniform", "cell": "Latin/print", "round": …})
 * carries how each BOOK was chosen into its row's frame (stratum, cell, round), so a rate can be read per stratum and
 * cell (the spare-lane round, scripts/audit/spare-paired-fifths.mjs). frame.selection stays `random`: the PAGES are
 * the seeded draw inside the book whatever chose the book. --evidence-dir writes the evidence file outside the repo
 * (a round run from the shared main checkout must leave no file in it).
 *
 * PRODUCTION PAIRS (v3 #1381, scripts/lib/production-pairs.json `judge`, both off by default). prefer_in_draw: a page
 * a lane paired (books.production_pairs) takes the place of its fifth's pair, so the check judges the live arm there.
 * enabled: each such page whose live text is still the stamped live arm, and whose challenger read is kept, gets one
 * more call (the same pair and prompt, the challenger's text in place of the served one; no arm is named); both arms go
 * to lane_judge_verdicts as test rows (test.evidence production-pairs), at most judge.weekly_cap challenger calls a
 * week. The book_checks row is not changed by it.
 *
 * --pairs-only (v3 #1549): the production pairs in a round of their own, for while the book-check rounds are paused.
 * Each waiting paired page (waitingPairPages: a drawn page whose served text still carries the live arm's stamp, whose
 * challenger read is kept, and that has no challenger verdict yet) is judged with its partner page (the draw's partner
 * rule: the next page, else the previous) in the same call shape: one call on the served text (the live arm) and one
 * with the challenger's text swapped in, as above. Nothing else of the book is drawn or judged, no book_checks row is
 * written and nothing is contained: the round writes lane_judge_verdicts test rows only, under the same weekly cap.
 * A live page the judge calls a wrong leaf is printed (LIVE WRONG LEAF) for a person to contain. Without --books it
 * judges every waiting page; with --books, the waiting pages of those books.
 *
 * Dry run by default: judges (Opus on the subscription, behind the lane-judge pace guard: weekly 85% or
 * ROUTE_JUDGE_WEEKLY_MAX, 5-hour 95%) and
 * prints the rows it would write. --apply writes them. Evidence: scripts/eval/results/paired-fifths-check/<run_id>.json,
 * written either way; commit it with the run. Re-running a run_id resumes from its evidence file and never doubles a row.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { recordPageVerdicts } from '../lib/book-checks.mjs';
import { contentHash } from '../lib/write-provenance.mjs';
import { pairedFifths, pairedReadingOrder, partnerIndex, PAIRED_FIFTHS_VERSION } from '../lib/paired-fifths.mjs';
import { loadPairsConfig, pairedPagesOf, preferPairedDraw, armVerdict, pairRowInput, pairTestId, pairWithdrawn, PAIR_FUNCTIONS } from '../lib/production-pairs.mjs';
import { experimentReads } from '../lib/candidate-reads.mjs';
import { words } from './route-judge-6740/defect-rate.mjs';
import { testRow, verdictQuery, COLLECTION as VERDICTS } from './lib/judge-rows.mjs';
import { eligiblePage, imageUrl, paceCheck, sha } from './confidence-7866/lib.mjs';
import { opusCall, judgePrompt } from './route-judge-6740/judge.mjs';
import { joinPrompt, imageFor, clean, PAGE_PROJECTION } from './paired-fifths-8405/run.mjs';
import { JUDGES, AGY_OPUS_MODEL, AGY_PER_ACCOUNT, agyAccounts, accountName, agyJudgeCall, AgyJudgePool } from '../lib/agy-opus-judge.mjs';
import { SEVERITY_V2, SEVERITY_RUBRIC_TEXT, isSureCritical } from '../lib/severity-rubric.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const APPLY = process.argv.includes('--apply');
const PAIRS_ONLY = process.argv.includes('--pairs-only');
// --include-withdrawn (v3 #2143, measurement only): judge the waiting pairs of challengers withdrawn from their cell too,
// so a retired challenger's drawn pairs can be completed for the record. No route reads them to decide (production-pairs.json
// decide: false, and a withdrawn challenger is off the menu). --pair-cells=<cell,…> keeps only the waiting pages of those cells.
const INCLUDE_WITHDRAWN = process.argv.includes('--include-withdrawn');
const PAIR_CELLS = arg('pair-cells') ? new Set(arg('pair-cells').split(',')) : null;
export const METHOD = Object.freeze({ id: 'paired-fifths-check', version: '3' });
/**
 * v3 (#656): the #8478 P5 prompt with the adopted severity rubric (critical / major / minor, and sure) in place of
 * cosmetic / misleads / wrong_text. Everything else in the prompt is byte for byte p5-8478, the prompt the P5-opus arm
 * was validated with (carry-over 10/10, wrong-leaf 10/10, planted English 8/10); batchPrompt(…, { prompt: 'p5-8478' })
 * still builds that one.
 */
export const PROMPT_VERSION = 'p5-656';
export const PROMPT_VERSIONS = Object.freeze(['p5-8478', 'p5-656']);
const KIND = { carry_over: 'carry_over', duplicated: 'carry_over', wrong_leaf: 'wrong_leaf', dropped: 'omission' };
const STAGE = (layer) => (layer === 'english' ? 'translation' : 'ocr');
const SEVERE = ['misleads', 'wrong_text'];
/** Is a version's defect scale the #656 rubric (v3 and later)? v1 and v2 rows keep cosmetic / misleads / wrong_text. */
export const usesRubric = (version) => Number(version) >= 3;

// ── the P5 prompt (#8478 batchPrompt for one pair), cut from the existing judges, not restated ──
function between(s, from, to) {
  const i = s.indexOf(from), j = s.indexOf(to, i + 1);
  if (i < 0 || j < 0) throw new Error(`prompt block "${from}" … "${to}" not found: the source prompt changed`);
  return s.slice(i, j).trim();
}
/** The route-judge page questions (accept, fidelity, defects with the 44-class taxonomy, reader_note, markup rule). */
export const PAGE_QUESTIONS = between(judgePrompt({ task: 'ocr', lang: 'X', text: 'X' }, 'X'), 'Questions:', 'Answer with one JSON object only').replace(/^Questions:\s*/, '');
/** The join judge v1 rules (kinds, furniture, the per-defect fields), as the P5 arm was validated with. */
export const BREAK_RULES = between(joinPrompt('X', { ocr: 'X', tr: 'X' }, { ocr: 'X', tr: 'X' }), 'Judge the BREAK', 'PAGE A transcription:');
/** The p5-8478 severity sentence, and the v3 rubric that replaces it (scripts/lib/severity-rubric.mjs, #656). */
const OLD_SEVERITY = /  with a short verbatim quote of the offending span from the candidate and a severity: "cosmetic"[^\n]*\n/;
if (!OLD_SEVERITY.test(PAGE_QUESTIONS)) throw new Error('the route-judge severity sentence changed: re-cut PAGE_QUESTIONS_V3');
export const PAGE_QUESTIONS_V3 = PAGE_QUESTIONS.replace(OLD_SEVERITY, () => `  with a short verbatim quote of the offending span from the candidate, a severity ("critical", "major" or "minor") and "sure" (true or false), as follows.
${SEVERITY_RUBRIC_TEXT.replace(/^/gm, '  ')}
`);
const PAGE_EXTRA = `- en_accept: the same question for the page's ENGLISH translation (the page's statements, negations, names and numbers; style aside): true or false.
- Report defects in the ENGLISH too, with the same classes and severities, and give every defect a layer: "transcription" or "english".`;
const tag = (i) => `p${String(i + 1).padStart(2, '0')}`;
const PAGE_JSON = (t, v3) => `{"page": "${t}", "accept": true, "fidelity": 5, "en_accept": true, "defects": [{"layer": "transcription", "class": "O6", "quote": "...", ${v3 ? '"severity": "major", "sure": true' : '"severity": "misleads"'}, "what": "a few words"}], "reader_note": "..."}`;
const BREAK_JSON = (a, b) => `{"break": "${a}/${b}", "join": "clean|defect", "defects": [{"kind": "carry_over", "layer": "english", "page": "B", "quote": "...", "material": true}]}`;

/** pages: the pages in reading order, each { page_number, ocr, tr } (cleaned); consecutive pairs are the breaks. */
export function batchPrompt(lang, pages, { prompt = PROMPT_VERSION } = {}) {
  if (!PROMPT_VERSIONS.includes(prompt)) throw new Error(`unknown prompt version ${prompt}`);
  const v3 = prompt !== 'p5-8478';
  const n = pages.length, ts = pages.map((_, i) => tag(i));
  const pairs = []; for (let i = 0; i + 1 < n; i += 2) pairs.push([ts[i], ts[i + 1]]);
  const many = n > 2;
  const block = pages.map((p, i) => `=== ${tag(i)} (stored page ${p.page_number}) ===
TRANSCRIPTION:
<<<
${p.ocr}
>>>
ENGLISH:
<<<
${p.tr || '(none)'}
>>>`).join('\n\n');
  return `You are checking ${many ? `${n} pages` : 'two consecutive pages'} of a historical ${lang} book, for a library that publishes each page's transcription and English translation beside its scan. The scans are the only authority: read each leaf yourself, closely, line by line, and compare.

Open ${many ? 'every image' : 'both images'} with Read before you answer: ${ts.map((t) => `./${t}.jpg`).join(', ')}, in reading order.${many ? ` The pages come in ${pairs.length} pairs of consecutive pages (${pairs.map((p) => p.join('/')).join(', ')}); the pairs are from different parts of the book.` : ''}

PART 1, EACH PAGE. Judge each page's transcription (here called "the candidate") against its own scan, and its English against the scan and the transcription:
${v3 ? PAGE_QUESTIONS_V3 : PAGE_QUESTIONS}
${PAGE_EXTRA}

PART 2, EACH BREAK between the two pages of a pair (${pairs.map((p) => p.join('/')).join(', ')}). In each break, A is the first page of the pair and B the second.
${BREAK_RULES}

${block}

Answer with one JSON object only, one entry per page and one per break:
{"opened": [${ts.map((t) => `"${t}.jpg"`).join(', ')}], "pages": [${PAGE_JSON(ts[0], v3)}, ...], "breaks": [${BREAK_JSON(...pairs[0])}${many ? ', ...' : ''}], "note": "<one line>"}`;
}

/**
 * The judge's JSON for n pages, or null when it is not one entry a page and one a break with valid fields. Under the
 * rubric (v3) every page defect needs a severity of critical, major or minor; a `sure` that is not a boolean is read as
 * false (unsure), so a malformed flag can never make a finding count.
 */
export function parseBatch(t, n, { version, prompt } = {}) {
  // The scale follows the prompt asked when the caller names it (p5-8478 asks the old scale), else the version.
  version ??= prompt ? (prompt === 'p5-8478' ? '2' : '3') : METHOD.version;
  const m = String(t || '').match(/\{[\s\S]*\}/);
  try {
    const v = JSON.parse(m[0]);
    if (!Array.isArray(v.pages) || !Array.isArray(v.breaks) || v.pages.length !== n || v.breaks.length !== n / 2) return null;
    for (const p of v.pages) if (typeof p.accept !== 'boolean' || !(Number(p.fidelity) >= 1 && Number(p.fidelity) <= 5) || !Array.isArray(p.defects ?? [])) return null;
    if (usesRubric(version)) for (const p of v.pages) for (const d of p.defects ?? []) { if (!SEVERITY_V2.includes(d?.severity)) return null; if (typeof d.sure !== 'boolean') d.sure = false; }
    for (const b of v.breaks) if (!['clean', 'defect'].includes(b.join) || !Array.isArray(b.defects ?? [])) return null;
    return v;
  } catch { return null; }
}

/**
 * One page verdict for recordPageVerdicts, from the page judge and the failed break findings that name this page.
 * v2: a transcription defect counts when the page's fidelity is <= 3 (as judged-pages); an English defect counts on its
 * own, on the translation stage, since fidelity scores the transcription. v3 (#656): a defect counts when it is a SURE
 * CRITICAL, in either pane, whatever the fidelity; majors, minors and unsure criticals are kept in page_notes only.
 * The page's fix rule (fidelity <= 2 or a wrong leaf) is the same in both.
 */
export function pageVerdict(page, v, joinDefects, { version = METHOD.version } = {}) {
  const f = Number(v.fidelity);
  const rubric = usesRubric(version);
  // v3 stores the grade under the names the back-score writes onto older rows (severity_v2, severity_v2_sure), so one
  // reader reads both; the old `severity` field keeps its old scale only.
  const graded = (v.defects || []).map((d) => {
    if (!rubric) return d;
    const { severity, sure, ...rest } = d;
    return { ...rest, severity_v2: severity, severity_v2_sure: sure === true };
  });
  const severe = rubric ? graded.filter(isSureCritical) : graded.filter((d) => SEVERE.includes(d.severity));
  const err = (d) => ({ stage: STAGE(d.layer), ...(d.class ? { class: d.class } : {}), problem: String(d.what ?? d.quote ?? '').slice(0, 300) || 'no detail given' });
  const pageErrors = (rubric ? severe : [...(f <= 3 ? severe.filter((d) => d.layer !== 'english') : []), ...severe.filter((d) => d.layer === 'english')]).map(err);
  const joinErrors = joinDefects.map((d) => ({ stage: STAGE(d.layer), kind: KIND[d.kind], problem: `page break: ${d.kind} — "${String(d.quote ?? '').slice(0, 200)}"` }));
  const errors = [...pageErrors, ...joinErrors];
  const wrongLeaf = joinDefects.some((d) => d.kind === 'wrong_leaf') || (v.defects || []).some((d) => /^I1$/.test(d.class ?? ''));
  const serious = errors.length > 0 || wrongLeaf;
  const page_verdict = f <= 2 || wrongLeaf ? 'fix' : serious ? 'caveat' : 'show';
  const en = typeof v.en_accept === 'boolean' ? `; English ${v.en_accept ? 'accepted' : 'not accepted'}` : '';
  return {
    page_id: page.id, outcome: serious ? 'serious' : f >= 5 && v.en_accept !== false ? 'clean' : 'minor', page_verdict,
    verdict: `fidelity ${f}${en}${joinDefects.length ? `; page break: ${joinDefects.map((d) => d.kind).join(', ')}` : ''}`,
    note: [v.reader_note, ...joinDefects.map((d) => `Break: ${d.kind} (${d.layer}) "${String(d.quote ?? '').slice(0, 160)}"`)].filter(Boolean).join(' ').slice(0, 1500),
    ...(wrongLeaf ? { wrong_page: true } : {}),
    errors: serious && !errors.length ? [{ stage: 'other', kind: 'wrong_leaf', problem: 'another leaf\'s text' }] : errors,
    // The judge sometimes returns "quote": "" (or class ""); validatePageNotes refuses the whole row for that (#8518).
    defects: graded.map((d) => Object.fromEntries(Object.entries(d).filter(([k, x]) => !(['class', 'quote'].includes(k) && (typeof x !== 'string' || !x.trim()))))),
    judged: { ocr: page.ocr?.data ?? '', translation: page.translation?.data ?? '' },
  };
}

/** The page verdicts of one judged pair: [first, second], each with the material break defects that name it. */
export function pairVerdicts(pageA, pageB, v, opts = {}) {
  const brk = (v.breaks?.[0]?.defects ?? []).filter((d) => d.material === true && KIND[d.kind]);
  // The judge names each entry (p01, p02); trust the names over the order when both are given.
  const byTag = Object.fromEntries(v.pages.map((p) => [p.page, p]));
  const [first, second] = byTag.p01 && byTag.p02 ? [byTag.p01, byTag.p02] : v.pages;
  return [pageVerdict(pageA, first, brk.filter((d) => d.page === 'A'), opts), pageVerdict(pageB, second, brk.filter((d) => d.page === 'B'), opts)];
}

const REPO = path.resolve(HERE, '..', '..');
/** Repo-relative when the evidence is in the repo (committed with the run), else absolute (a spare round's scratch). */
export const evidencePath = (f) => { const r = path.relative(REPO, f); return r.startsWith('..') || path.isAbsolute(r) ? path.resolve(f) : r; };
const textHash = (p) => `${contentHash(p.ocr?.data ?? '')}:${contentHash(p.translation?.data ?? '')}`;

// ── who reads (v3 #553) ── the pool, floor and call live in scripts/lib/agy-opus-judge.mjs (#1490); re-exported for the
// scripts that import them from here (agy-judge-calibration-553/run.mjs, error-zoo/severity-v2-calibration.mjs).
export { JUDGES, AGY_OPUS_MODEL, AGY_PER_ACCOUNT, agyAccounts, accountName, agyJudgeCall };

/**
 * swap (v3 #1381): { page_number, field: 'ocr' | 'tr', text } puts a production pair's challenger text in place of the
 * served text of one page; everything else in the call is the same, and nothing in the prompt names an arm.
 */
async function judgePair(lang, a, b, { judge = 'claude-p', home = '', swap = null } = {}) {
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pfc-'));
  try {
    fs.writeFileSync(path.join(ws, 'p01.jpg'), await imageFor(a.id, imageUrl(a)));
    fs.writeFileSync(path.join(ws, 'p02.jpg'), await imageFor(b.id, imageUrl(b)));
    const prompt = batchPrompt(lang, [a, b].map((p) => {
      const t = { page_number: p.page_number, ocr: clean(p.ocr?.data), tr: clean(p.translation?.data) };
      return swap && swap.page_number === p.page_number ? { ...t, [swap.field]: clean(swap.text) } : t;
    }));
    const t0 = Date.now(), r = judge === 'agy-opus' ? await agyJudgeCall(prompt, ws, home) : await opusCall(prompt, ws, 'opus');
    return { verdict: r.cls === 'quota' ? null : parseBatch(r.text, 2), cls: r.cls, model: r.model, usage: r.usage, prompt_sha: sha(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000),
      ...(judge === 'agy-opus' && { via: 'agy', pool: accountName(home), tool_calls: r.tool_calls }) };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

/**
 * The row's reader from a book's calls: the model, and how it was reached (v3 #553). `via` is claude-p for a call
 * that recorded none (every call before #553). `pool` is the agy account, or `mixed` when the book's calls ran on
 * several (each call's own account stays in the evidence file). `calls` is the book's judge calls, counted in the
 * evidence file as they are made (rec.attempts), so a resumed book keeps the calls of its earlier attempts.
 */
export function readerOf(calls, { attempts } = {}) {
  const via = calls[0]?.via ?? 'claude-p';
  const pools = [...new Set(calls.map((c) => c.pool).filter(Boolean))];
  // calls (v3 #604): every judge call made for this book, failed and repeated ones too; never fewer than the verdicts kept.
  const n = attempts == null ? null : Math.max(Number(attempts) || 0, calls.length);
  return { kind: 'model', model: calls[0]?.model ?? 'claude-opus', image_opened: true, via, ...(via === 'agy' && pools.length ? { pool: pools.length === 1 ? pools[0] : 'mixed' } : {}), ...(n ? { calls: n } : {}) };
}

/**
 * How a book was chosen, from a JSON books-file line: only these keys reach the row's frame. era and cell_population
 * (v3#550) are the draw's post-stratum and its cell's served books at draw time, so a rate can be weighted later.
 */
export const BOOK_FRAME_KEYS = ['stratum', 'cell', 'round', 'era', 'cell_population', 'repeat_of'];
/** --books / --books-file text → [{ id, frame }]: plain ids (comma, space or newline separated) or JSON lines. */
export function parseBookList(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('{')) {
      const o = JSON.parse(t);
      if (!o.book_id) throw new Error(`books-file line without book_id: ${t.slice(0, 120)}`);
      out.push({ id: String(o.book_id), frame: Object.fromEntries(BOOK_FRAME_KEYS.filter((k) => o[k] != null).map((k) => [k, o[k]])) });
    } else for (const id of t.split(/[\s,]+/).filter(Boolean)) out.push({ id, frame: {} });
  }
  return out;
}

async function main() {
  const list = parseBookList(arg('books') ?? (arg('books-file') ? fs.readFileSync(arg('books-file'), 'utf8') : ''));
  let ids = list.map((b) => b.id);
  const bookFrame = new Map(list.map((b) => [b.id, b.frame]));
  // PRODUCTION PAIRS (v3 #1381; scripts/lib/production-pairs.json `judge`): both off until the switch-on PR.
  const PP = loadPairsConfig();
  // --pairs-only (v3 #1549): the waiting paired pages, by book; without --books, every book that has one.
  let waiting = null;
  if (PAIRS_ONLY) {
    if (!PP.judge?.enabled) { console.error('--pairs-only: production-pairs.json judge.enabled is false'); process.exit(2); }
    let w;
    await withMongo(async (db) => { w = await waitingPairPages(db, PP, { includeWithdrawn: INCLUDE_WITHDRAWN }); }, { noTimeout: true }); // the default arms a 300s exit for the whole process
    if (PAIR_CELLS) w.pages = w.pages.filter((x) => PAIR_CELLS.has(x.cell));
    waiting = new Map();
    for (const x of w.pages) (waiting.get(x.book_id) ?? waiting.set(x.book_id, new Set()).get(x.book_id)).add(`${x.fn}|${x.page_id}`);
    console.log(`pairs-only: ${w.pages.length} waiting paired page(s) in ${waiting.size} book(s); not waiting ${JSON.stringify(w.skipped)}`);
    ids = ids.length ? ids.filter((id) => waiting.has(id)) : [...waiting.keys()];
    if (!ids.length) { console.log('pairs-only: nothing waiting'); return; }
  }
  if (!ids.length) { console.error('usage: --books=<id,...> | --books-file=<file> [--apply] | --pairs-only'); process.exit(2); }
  const runId = arg('run-id') ?? `${PAIRS_ONLY ? 'pp-round' : 'pfc-p5'}-${new Date().toISOString().slice(0, 10)}-${sha(ids.join(',')).slice(0, 8)}`;
  const evDir = path.resolve(arg('evidence-dir') ?? path.join(HERE, 'results', 'paired-fifths-check'));
  const evFile = path.join(evDir, `${runId}.json`);
  const ev = fs.existsSync(evFile) ? JSON.parse(fs.readFileSync(evFile, 'utf8')) : { run_id: runId, method: METHOD, draw: PAIRED_FIFTHS_VERSION, prompt_version: PROMPT_VERSION, books: {} };
  if (String(ev.method?.version) !== METHOD.version) { console.error(`${evFile} is a v${ev.method?.version} run; v${METHOD.version} cannot resume it — pick another --run-id`); process.exit(2); }
  const save = () => { fs.mkdirSync(evDir, { recursive: true }); fs.writeFileSync(evFile, JSON.stringify(ev, null, 1) + '\n'); };
  const limits = await import('../lib/model-limits.mjs');
  const state = {};
  const maxCalls = Number(arg('max-calls') ?? Infinity);
  const JUDGE = arg('judge') ?? 'claude-p';
  if (!JUDGES.includes(JUDGE)) { console.error(`--judge must be one of ${JUDGES.join(', ')}`); process.exit(2); }
  const READER_WARNING = arg('reader-warning') !== 'false';
  const conc = Math.max(1, Math.min(5, Number(arg('concurrency') || 3)));
  // agy: each account's Claude group, re-read from /quota before every book (fresh, not the 10-min cache).
  const pool = new AgyJudgePool({ accounts: JUDGE === 'agy-opus' ? agyAccounts() : [] });
  // The meter, before and after (v3 #1570): the daily round's cost is read from these two lines in its log.
  const meter = (when) => console.log(`meter ${when}: ${meterLine(JUDGE, limits, JUDGE === 'agy-opus' ? pool : null)}`);
  if (PAIRS_ONLY) meter('before');
  let calls = 0, stop = null;
  const report = { books: ids.length, judged: 0, written: 0, already: 0, failed: [], verdicts: { show: 0, caveat: 0, fix: 0 }, pairs: { judged: 0, rows: 0, skipped: {}, live_wrong_leaf: [] } };

  await withMongo(async (db) => {
    for (const bookId of ids) {
      if (stop) break;
      // --pairs-only: the weekly cap is read before a book's live calls are spent, not only before its challenger calls
      if (PAIRS_ONLY && (await pairCallsThisWeek(db, PP.experiment)) >= PP.judge.weekly_cap) { stop = `production pairs: weekly cap ${PP.judge.weekly_cap}`; break; }
      const meta = await db.collection('books').findOne({ $or: [{ id: bookId }, { _id: bookId }] }, { projection: { id: 1, language: 1, production_pairs: 1 } });
      if (!meta) { report.failed.push({ book: bookId, error: 'book not found' }); continue; }
      const all = await db.collection('pages').find({ book_id: bookId }, { projection: PAGE_PROJECTION }).sort({ page_number: 1 }).toArray();
      const byNum = new Map(all.map((p) => [p.page_number, p]));
      const elig = all.map((p) => ({ page_number: p.page_number, eligible: eligiblePage(p) }));
      const drawn = pairedFifths(elig, bookId);
      // prefer_in_draw (v3 #1381): a page that carries a production pair takes the place of its fifth's pair, so the
      // check judges the live arm's text there; the pages stay a seeded random draw (the paired pages are one).
      const paired = (PP.judge?.prefer_in_draw || PP.judge?.enabled ? pairedPagesOf(meta, all) : [])
        .filter((x) => INCLUDE_WITHDRAWN || !pairWithdrawn(PP, x.assignment))   // a challenger withdrawn from the cell is not judged there (#1570)
        .filter((x) => !PAIRS_ONLY || waiting.get(bookId)?.has(`${x.fn}|${x.page_id}`));
      const pairs = PAIRS_ONLY ? pairsAround(elig, paired.map((x) => x.page_number), partnerIndex)
        : PP.judge?.prefer_in_draw && paired.length ? preferPairedDraw(drawn, elig, paired.map((x) => x.page_number), partnerIndex) : drawn;
      if (PAIRS_ONLY ? !pairs.length : pairs.length < 4) { report.failed.push({ book: bookId, error: `only ${pairs.length} pairs drawable` }); continue; }
      const rec = ev.books[bookId] ?? (ev.books[bookId] = { lang: meta.language ?? 'unknown', pairs, calls: {} });
      // One call per pair still to judge, up to --concurrency at once; stop cleanly on the pace guard or the call cap.
      const todo = pairs.filter((p) => !rec.calls[`${p.first}/${p.second}`]);
      // claude-p: `conc` workers on this box's subscription. agy-opus: AGY_PER_ACCOUNT workers on each open account,
      // `conc` in all at most.
      let homes = [null];
      if (JUDGE === 'agy-opus' && todo.length) {
        if (!pool.read().length) { stop = 'agy: every account under its Claude floor'; break; }
        homes = pool.homes(conc);
      } else homes = Array(conc).fill(null);
      await Promise.all(homes.map(async (home) => {
        while (!stop && todo.length) {
          if (calls >= maxCalls) { stop = `call cap ${maxCalls}`; break; }
          const why = JUDGE === 'agy-opus' ? null : await paceCheck(limits, state);
          if (why) { stop = `pace: ${why}`; break; }
          const p = todo.shift(); // another worker may have taken the last pair while this one awaited the meter
          if (!p) break;
          const key = `${p.first}/${p.second}`;
          calls++;
          // Every call made under this run id, failed ones too, across resumes: a daily cap counts these (v3#381).
          ev.attempts = (ev.attempts ?? 0) + 1;
          rec.attempts = (rec.attempts ?? 0) + 1;   // per book, for the row's reader.calls (v3#604)
          try {
            const a = byNum.get(p.first), b = byNum.get(p.second);
            const r = await judgePair(rec.lang, a, b, { judge: JUDGE, home: home ?? '' });
            if (r.cls === 'quota') {
              // agy: that account stops; the pair goes back for another account. claude-p: the run stops.
              if (JUDGE === 'agy-opus') { todo.unshift(p); if (!pool.off(home)) stop = 'quota on every agy account'; break; }
              stop = 'quota'; break;
            }
            if (r.verdict) rec.calls[key] = { verdict: r.verdict, hashes: [textHash(a), textHash(b)], model: r.model, usage: r.usage, prompt_sha: r.prompt_sha, secs: r.secs, ...(r.via && { via: r.via, pool: r.pool, tool_calls: r.tool_calls }) };
            else report.failed.push({ book: bookId, item: key, error: `no verdict (${r.cls ?? 'unparseable'})` });
          } catch (e) { report.failed.push({ book: bookId, item: key, error: e.message }); }
          save();
        }
      }));
      if (stop || pairs.some((p) => !rec.calls[`${p.first}/${p.second}`])) continue;
      report.judged++;
      if (PAIRS_ONLY) {
        // No book_checks row and no containment (v3 #1549): the round measures routes. A live page judged a wrong leaf
        // is printed for a person, by the same rule pageVerdict uses (an I1 defect or a material wrong_leaf break).
        for (const p of pairs) for (const v of pairVerdicts(byNum.get(p.first), byNum.get(p.second), rec.calls[`${p.first}/${p.second}`].verdict))
          if (v.wrong_page && paired.some((x) => x.page_id === v.page_id)) { report.pairs.live_wrong_leaf.push({ book: bookId, page_id: v.page_id }); console.log(`  LIVE WRONG LEAF? ${bookId} ${v.page_id}: ${v.note.slice(0, 200)}`); }
      } else {
      // A page whose text changed since it was judged is left out: the row then covers what was judged.
      const verdicts = [];
      for (const p of pairs) {
        const c = rec.calls[`${p.first}/${p.second}`], a = byNum.get(p.first), b = byNum.get(p.second);
        const [va, vb] = pairVerdicts(a, b, c.verdict);
        if (c.hashes[0] === textHash(a)) verdicts.push(va);
        if (c.hashes[1] === textHash(b)) verdicts.push(vb);
      }
      const out = await recordPageVerdicts(db, {
        method_id: METHOD.id, method_version: METHOD.version, run_id: runId, checked_at: new Date(),
        selection: 'random', stages: ['ocr', 'translation'],
        reader: readerOf(Object.values(rec.calls), { attempts: rec.attempts ?? 0 }),
        evidence_path: evidencePath(evFile),
        reader_warning: READER_WARNING,
        frame: { draw: PAIRED_FIFTHS_VERSION, pairs: pairs.length, call_shape: 'P5', prompt_version: PROMPT_VERSION, ...(pairs.some((p) => p.prefer) && { prefer: 'production-pairs', preferred_pairs: pairs.filter((p) => p.prefer).length }), ...bookFrame.get(bookId) },
        note: `${verdicts.length} pages (two facing pages from each fifth of the book) and their ${pairs.length} page breaks, one reading per pair, transcription and English read against the page images.`,
        verdicts,
      }, { apply: APPLY });
      report.written += out.inserted; report.already += out.already; report.failed.push(...out.failed);
      const vd = out.rows[0]?.verdict;
      if (vd) report.verdicts[vd] = (report.verdicts[vd] ?? 0) + 1;
      console.log(JSON.stringify({ book: bookId, verdict: vd, findings: out.rows[0]?.page_findings?.length }));
      // v3#627: wrong-page findings on served pages are contained by the recorder (method contain_wrong_leaf: true).
      for (const c of out.containment?.contained ?? []) console.log(`  ${APPLY ? 'CONTAINED' : 'would contain'} ${c.book_id} pp.${c.pages.join(',')} (hold: ${c.hold}${c.withheld != null ? `, withheld ${c.withheld}` : ''})`);
      for (const f of out.containment?.failed ?? []) { console.log(`  CONTAINMENT FAILED ${JSON.stringify(f)}`); report.failed.push({ book: bookId, error: `containment: ${f.error}` }); }
      }
      if (PP.judge?.enabled && paired.length) {
        const r = await judgeProductionPairs({ db, meta, pairs, paired, byNum, rec, runId, evFile, cfg: PP, judge: JUDGE, home: pool.live()[0] ?? '',
          budget: () => (stop ? stop : calls >= maxCalls ? `call cap ${maxCalls}` : null), before: async () => (JUDGE === 'agy-opus' ? null : paceCheck(limits, state)),
          counted: () => { calls++; ev.attempts = (ev.attempts ?? 0) + 1; rec.attempts = (rec.attempts ?? 0) + 1; }, save });
        report.pairs.judged += r.judged; report.pairs.rows += r.rows;
        for (const [k, n] of Object.entries(r.skipped)) report.pairs.skipped[k] = (report.pairs.skipped[k] ?? 0) + n;
        if (r.stop) stop = r.stop;
      }
    }
  }, { noTimeout: true }); // a run judges many books; the 300s default killed v1 after one (#8478)
  save();
  console.log(`${APPLY ? 'APPLY' : 'dry run'} ${runId}: ${report.judged}/${report.books} books fully judged, ${calls} calls; written ${report.written}, already ${report.already}; verdicts ${JSON.stringify(report.verdicts)}; failed ${report.failed.length}${stop ? `; stopped: ${stop}` : ''}`);
  if (PP.judge?.enabled) console.log(`production pairs (v3 #1381): ${report.pairs.judged} challenger arms judged, ${report.pairs.rows} rows ${APPLY ? 'written' : 'would be written'}; skipped ${JSON.stringify(report.pairs.skipped)}${report.pairs.live_wrong_leaf.length ? `; live pages judged a wrong leaf ${report.pairs.live_wrong_leaf.length}` : ''}`);
  for (const f of report.failed) console.log(`  FAILED ${JSON.stringify(f)}`);
  if (PAIRS_ONLY) meter(`after (${calls} calls)`);
  if (report.failed.length) process.exitCode = 1;
}

/**
 * One line: which login the judge runs on and its meter (v3 #1570). claude-p: the Claude login a `claude` child uses
 * (CLAUDE_CONFIG_DIR or ~/.claude.json) and the climits poll's session and week for it (a poll is ~5 min old at most;
 * its time is printed so a reading after the round can be told from one before it). agy-opus: each pool account's
 * Claude group, read now. Never throws.
 */
export function meterLine(judge, limits, pool = null, env = process.env) {
  try {
    if (judge === 'agy-opus') { const live = pool?.read() ?? []; return `agy-opus, ${live.length} account(s) open: ${live.map((h) => accountName(h)).join(', ') || 'none'}`; }
    let login = null;
    try { login = JSON.parse(fs.readFileSync(limits.claudeLoginFiles(env).account, 'utf8')).oauthAccount?.emailAddress ?? null; } catch { /* no login file */ }
    const u = limits.claudeUsage();
    const where = env.CLAUDE_CONFIG_DIR ? ` (CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR})` : '';
    if (!u) return `claude-p on ${login ?? 'an unknown login'}${where}; meter unread (no climits poll in 30 min, or no row for this login)`;
    return `claude-p on ${u.email}${where}: week ${u.weekly}% used (resets ${u.weeklyReset}), 5-hour ${u.session}% (resets ${u.sessionReset}); poll ${u.checked_at}`;
  } catch (e) { return `unreadable (${e?.message || e})`; }
}

/**
 * --pairs-only (v3 #1549): the pairs the round judges, one around each paired page in page order: the page and its
 * partner by the draw's own rule (`partner`, paired-fifths partnerIndex: the next eligible page, else the previous). A
 * paired page already inside an earlier pair is judged there; an ineligible one, or one with no free partner, is left
 * out. Pure. `pages`: the book's pages sorted, each { page_number, eligible }; `nums`: the paired page numbers.
 */
export function pairsAround(pages, nums, partner) {
  const idx = new Map(pages.map((p, i) => [p.page_number, i]));
  const out = [], used = new Set();
  for (const n of [...new Set(nums)].sort((a, b) => a - b)) {
    const i = idx.get(n);
    if (i == null || !pages[i].eligible) continue;
    if (used.has(i)) continue;
    const j = partner(pages, i, new Set([...used, i]));
    if (j < 0) continue;
    used.add(i); used.add(j);
    const lo = Math.min(i, j), hi = Math.max(i, j);
    out.push({ anchor: n, partner: pages[j].page_number, first: pages[lo].page_number, second: pages[hi].page_number, prefer: 'production-pair' });
  }
  return out;
}

/**
 * The paired pages waiting for a verdict (v3 #1549): every page of a drawn assignment under cfg.experiment whose served
 * text still carries the live arm's stamp for that function, whose challenger read is kept (candidate-reads), and that
 * has no challenger row in lane_judge_verdicts yet, and whose challenger is not withdrawn from its cell (#1570). Resolves { pages: [{ book_id, fn, page_id, cell, challenger, at }],
 * skipped: { <reason>: n } } for the pages left out. `reads` for tests.
 */
export async function waitingPairPages(db, cfg, { reads = experimentReads, includeWithdrawn = false } = {}) {
  const exp = cfg.experiment;
  const books = await db.collection('books').find({ $or: PAIR_FUNCTIONS.map((fn) => ({ [`production_pairs.${fn}.experiment`]: exp, [`production_pairs.${fn}.drawn`]: true })) },
    { projection: { _id: 0, id: 1, production_pairs: 1 } }).toArray();
  const pages = [], skipped = {};
  const skip = (k, n = 1) => { skipped[k] = (skipped[k] ?? 0) + n; };
  for (const fn of PAIR_FUNCTIONS) {
    const want = books.flatMap((b) => { const a = b.production_pairs?.[fn]; return a?.experiment === exp && a.drawn ? (a.pages ?? []).map((id) => ({ b, a, id })) : []; });
    const ids = want.map((w) => w.id), live = new Set(), judged = new Set();
    for (let i = 0; i < ids.length; i += 2000) {
      const part = ids.slice(i, i + 2000);
      for (const p of await db.collection('pages').find({ id: { $in: part }, [`${fn}.engine.run.experiment.id`]: exp }, { projection: { _id: 0, id: 1, [`${fn}.engine.run.experiment`]: 1 } }).toArray()) {
        const s = p[fn]?.engine?.run?.experiment;
        if (s?.arm === 'live' && s.page_id === p.id) live.add(p.id);
      }
      for (const id of await db.collection(VERDICTS).distinct('page_id', verdictQuery({ 'test.id': pairTestId(exp, fn), 'test.arm': 'challenger', page_id: { $in: part } }, { tests: 'only' }))) judged.add(id);
    }
    const byBook = new Map();
    for (const w of want) {
      if (!includeWithdrawn && pairWithdrawn(cfg, w.a)) { skip(`${fn}: challenger withdrawn from the cell`); continue; }
      if (judged.has(w.id)) { skip('judged'); continue; }
      if (!live.has(w.id)) { skip(`${fn}: served text is not the live arm`); continue; }
      (byBook.get(w.b.id) ?? byBook.set(w.b.id, []).get(w.b.id)).push(w);
    }
    for (const [bookId, ws] of byBook) {
      const have = new Set((await reads(bookId, fn, ws.map((w) => w.id), exp, 'challenger')).map((r) => r.page_id));
      for (const w of ws) {
        if (!have.has(w.id)) { skip(`${fn}: no challenger read`); continue; }
        pages.push({ book_id: bookId, fn, page_id: w.id, cell: w.a.cell, challenger: w.a.challenger?.route ?? null, at: w.a.at });
      }
    }
  }
  return { pages, skipped };
}

/** Challenger judge calls of an experiment in the last 7 days (its challenger rows; one row per judged page and arm). */
export async function pairCallsThisWeek(db, experiment, now = new Date()) {
  const since = new Date(now.getTime() - 7 * 864e5);
  // tests: 'only' — these are the production-pair test rows, counted for their own weekly cap
  return db.collection(VERDICTS).countDocuments(verdictQuery({ 'test.id': { $in: PAIR_FUNCTIONS.map((fn) => pairTestId(experiment, fn)) }, 'test.arm': 'challenger', 'test.judged_at': { $gte: since } }, { tests: 'only' }));
}

/**
 * PRODUCTION PAIRS (v3 #1381): after a book's check, each judged paired page whose live text still carries the live
 * arm's stamp and whose challenger read is kept gets ONE more call: the same pair, the same prompt, the challenger's
 * transcription (ocr) or English (translation) in place of the served one. The judge sees one text a call and no arm
 * name. Both arms go to lane_judge_verdicts as test rows (test.evidence production-pairs), scored on the arm's own
 * layer. The book_checks row above is untouched: it judged the served text only, and the challenger's text is not
 * served. Capped at judge.weekly_cap challenger calls a week. Rows are written with --apply only.
 */
async function judgeProductionPairs({ db, meta, pairs, paired, byNum, rec, runId, evFile, cfg, judge, home, budget, before, counted, save }) {
  const out = { judged: 0, rows: 0, skipped: {}, stop: null };
  const skip = (k) => { out.skipped[k] = (out.skipped[k] ?? 0) + 1; };
  const inPair = new Map(pairs.flatMap((p) => [[p.first, p], [p.second, p]]));
  const ids = paired.map((x) => x.page_id);
  const stamps = new Map((await db.collection('pages').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, 'ocr.engine.run.experiment': 1, 'translation.engine.run.experiment': 1 } }).toArray()).map((p) => [p.id, p]));
  let week = await pairCallsThisWeek(db, cfg.experiment);
  const rows = [];
  for (const x of paired) {
    const pr = inPair.get(x.page_number);
    if (!pr) { skip('not in the draw'); continue; }
    const main = rec.calls[`${pr.first}/${pr.second}`];
    const page = byNum.get(x.page_number);
    const field = x.fn === 'ocr' ? 'ocr' : 'translation';
    const stamp = stamps.get(x.page_id)?.[field]?.engine?.run?.experiment;
    if (!main || !page) { skip('pair not judged'); continue; }
    // the live arm is the text the lane stamped: a page rewritten since has no live arm left
    if (stamp?.id !== x.assignment.experiment || stamp?.arm !== 'live' || stamp?.page_id !== x.page_id) { skip('served text is not the live arm'); continue; }
    const tag = pr.first === x.page_number ? 'p01' : 'p02';
    if (main.hashes[tag === 'p01' ? 0 : 1] !== `${contentHash(page.ocr?.data ?? '')}:${contentHash(page.translation?.data ?? '')}`) { skip('text changed since judged'); continue; }
    const [ch] = await experimentReads(meta.id, field, [x.page_id], x.assignment.experiment, 'challenger');
    if (!ch) { skip('no challenger read'); continue; }
    const key = `${pr.first}/${pr.second}#pp:${x.fn}:${x.page_id}`;
    if (!rec.calls[key]) {
      const why = budget() ?? (week >= cfg.judge.weekly_cap ? `production pairs: weekly cap ${cfg.judge.weekly_cap}` : null) ?? await before();
      if (why) { out.stop = why.startsWith('production pairs') ? null : why; skip(why.startsWith('production pairs') ? 'weekly cap' : 'stopped'); if (out.stop) break; continue; }
      counted(); week++;
      try {
        const r = await judgePair(rec.lang, byNum.get(pr.first), byNum.get(pr.second), { judge, home, swap: { page_number: x.page_number, field: x.fn === 'ocr' ? 'ocr' : 'tr', text: ch.text } });
        if (r.cls === 'quota') { out.stop = 'quota'; break; }
        if (!r.verdict) { skip(`no verdict (${r.cls ?? 'unparseable'})`); continue; }
        rec.calls[key] = { verdict: r.verdict, swapped: { page: tag, fn: x.fn, read_key: ch.key, text_hash: contentHash(ch.text) }, model: r.model, usage: r.usage, prompt_sha: r.prompt_sha, secs: r.secs, at: new Date().toISOString(), ...(r.via && { via: r.via, pool: r.pool }) };
        save();
      } catch (e) { skip(`error: ${e.message}`); continue; }
    }
    const c = rec.calls[key];
    const entry = (v) => { const byTag = Object.fromEntries(v.pages.map((p) => [p.page, p])); return byTag[tag] ?? v.pages[tag === 'p01' ? 0 : 1]; };
    const lv = armVerdict(entry(main.verdict), x.fn), cv = armVerdict(entry(c.verdict), x.fn);
    if (!lv || !cv) { skip('no verdict for the layer'); continue; }
    out.judged++;
    const judgeOf = (call) => ({ instrument: `paired-fifths-check@${METHOD.version}:${PROMPT_VERSION}`, model: call.model ?? null, prompt_sha: call.prompt_sha ?? null });
    const base = { book: meta, page, fn: x.fn, stamp, runId, record: evidencePath(evFile) };
    // words of the text each arm was judged on: a translation pair is rated in defects per 1,000 words (#1381 scope)
    const liveText = field === 'ocr' ? page.ocr?.data : page.translation?.data;
    rows.push({ ...testRow(pairRowInput({ ...base, arm: 'live', verdict: lv, textHash: contentHash(liveText), judge: judgeOf(main), judgedAt: new Date(main.at ?? Date.now()) })), experiment: stamp, words: words(liveText) });
    rows.push({ ...testRow(pairRowInput({ ...base, arm: 'challenger', verdict: cv, textHash: c.swapped.text_hash, judge: judgeOf(c), judgedAt: new Date(c.at), model: ch.model })), experiment: { ...stamp, arm: 'challenger', read_key: ch.key }, words: words(ch.text) });
  }
  if (rows.length && APPLY) {
    try { out.rows = (await db.collection(VERDICTS).insertMany(rows, { ordered: false })).insertedCount; }
    catch (e) { out.rows = e?.result?.insertedCount ?? e?.insertedCount ?? 0; if (!(e?.writeErrors ?? []).every((w) => w.code === 11000)) throw e; }
  } else out.rows = rows.length;
  for (const r of rows) console.log(`  pair ${r.experiment.id} ${r.task} ${r.page_id} ${r.test.arm} (${r.route}): accept ${r.verdict.accept}, ${r.verdict.defects.length} defect(s)`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
