#!/usr/bin/env node
/**
 * PRIOR ART: scripts/batch/bulk-reocr-local.mjs — the Batch-API OCR path, but its results are
 * written by batch-collector.mjs with no second pass and no verdict beyond the write gate, and
 * the #3878 pilot measured that production settings (lite, temp 0.1) re-loop on 11/30 of these
 * pages. scripts/maintenance/apply-reocr-verdicts.mjs — the SERVE / MARK_UNRELIABLE write
 * shape copied here (revisions first, human-edit guard in the filter, unreadable flag keeps the
 * old text), but it applies an external engine's judged reads, not a Gemini re-read.
 * scripts/audit/ocr-loop-corpus.mjs — finds the loops; never writes.
 *
 * Re-read pages whose stored OCR is a degeneration loop (#3878).
 *
 * WHO RUNS IT: an operator on the Hetzner box, against named books, dry-run first.
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs plan    --run=R --book-ids-file=ids.txt
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs submit  --run=R --pass=1 --approved-usd=10
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs collect --run=R          (exit 3 = still running)
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs submit  --run=R --pass=2 --approved-usd=10
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs collect --run=R
 *   node --env-file=.env.production.local scripts/maintenance/reread-loop-pages.mjs apply   --run=R [--apply]
 *
 * THE LANE (measured on 30 looping pages, scripts/eval/experiments/2026-10-01-…-3878.md):
 *   pass 1  gemini-3.1-flash-lite, temperature 0.7 — loops least and costs least (it stops early)
 *   pass 2  gemini-3-flash-preview, temperature 0.1 — only for pages pass 1 did not get
 *   verdict scripts/lib/reread-verdict.mjs — loop, near-loop, declined, max-tokens, runaway,
 *           script-mismatch. Cascade accepted 20/30 in the pilot; by eye ≈ 19–20 were readings.
 *
 * WHAT apply WRITES (dry-run unless --apply):
 *   SERVE    a re-read that passed: old ocr snapshotted to page_revisions (reason below), new
 *            text with model, prompt, content_hash and an `ocr.reread` provenance block.
 *   MARK     both passes failed for a reason that means "not readable by Gemini" (loop,
 *            near-loop, declined, max-tokens, runaway): `ocr.unreadable` + reason. The old text is
 *            retained for provenance and is no longer served or counted.
 *   REVIEW   a pass failed ONLY on script-mismatch, or the page was selected only as a
 *            near-loop (a formulaic enumeration can be genuine): nothing written. The catalogue language may
 *            be the wrong one (a Hebrew-catalogued page read as Arabic twice in the pilot), and
 *            withholding on a guess would hide real text. Listed in the report.
 *   Human edits win (`ocr.edited_by`, `ocr.source: 'manual'`) — in the update filter.
 *
 * NEVER changes `pipeline_auto.status`. Never touches a page not named in the run's plan.
 * A SERVE write stamps `ocr.updated_at`, so any existing translation reads as stale
 * (scripts/lib/stale-translation.mjs: OCR newer than translation) and is flagged for
 * re-translation — paid work, inside the caller's envelope. This lane is NOT in
 * WITHHOLD_LANES, so the old translation stays visible until re-translated; on these pages it
 * was built on a loop and is usually already withheld by the loop arm (#4899). Usage is metered per book through logUsage, so getScopeSpendUsd sees it.
 *
 * THE CLI PATH (#1013: Flash no longer runs on the API, #7087, and the paid API carries no OCR model at all, so the
 * Batch passes above cannot run; looped pages had a detector and no lane). The same plan, verdict and decide, with the
 * reads made on the subscription CLIs and written by cli-ocr.mjs apply (its guards, page_revisions under its run id
 * for revert-run.mjs, the gemini-engine/1 block):
 *   plan    … --page-ids-file=F            (JSON array of page ids; their books are planned, only these pages kept)
 *   submit  --run=R --pass=1 --reader=agy  [--page-ids-file=F]  cli-ocr.mjs read --fresh into DIR/cli-p1-agy/
 *   submit  --run=R --pass=2 --reader=opus [--prompt-file=F]    claude-ocr.mjs --reread --per-call=1 into DIR/cli-p2-opus/
 *   collect --run=R                          judges every CLI read with rereadVerdict, as the Batch reads are
 *   leaf-check --run=R [--page-ids-file=F] [--limit=N]   one blind Opus call per accepted CLI read (claude -p, Read
 *           only, the page image and six tiles): is this transcription the text on this leaf? Three quoted places it
 *           found on the image, and any passage of a line or more it could not find. Writes DIR/leaf-check.jsonl in
 *           cli-ocr.mjs's --by-eye row shape (verdict read-matches-image only on yes + three places + nothing invented).
 *   leaf-check --run=R --controls=N   N wrong-page controls: an accepted read shown with another book's accepted page
 *           image; the judge must say not-this-leaf. Writes DIR/leaf-check-controls.jsonl, never used as write evidence.
 *   apply   --run=R [--apply] [--by-eye=F] [--no-mark] [--hold-back=F]
 * The reader is the page's route (.claude/docs/routing.md): agy for an untested cell; Opus with the #1005 candidate
 * prompt for glossed Latin print to 1520 (19/20 in #1010). Pass 2 is the other reader, for the pages pass 1 did not get.
 * A CLI read that did not come back (exit, quota, empty) is PENDING, never evidence of an unreadable page. A SERVE from a
 * CLI pass is handed to `cli-ocr.mjs apply --out=<pass dir> --only=<ids> --mark-stale=reread-loop-1013`; a stored loop
 * usually shares under 40% of its words with a real reading, so that floor refuses the page unless `--by-eye=F` carries
 * a check of exactly that read against the image (cli-ocr.mjs BY-EYE CHECK). Its refusals are listed in the report.
 * `--no-mark` writes no MARK (a pilot measures; it does not withhold). No CLI call is paid; the Batch path still
 * needs --approved-usd and assertApiOcrModel, which today refuses every model.
 *
 * Kill switch: touch scripts/output/reread-loop/STOP — submit and apply refuse to start.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { assertApiOcrModel } from '../lib/ocr-routing.mjs';
import { rereadVerdict, storedLoops, decide } from '../lib/reread-verdict.mjs';
import { getPageSource } from '../lib/page-image-url.mjs';
import { saveRevisionsBeforeOverwrite } from '../lib/page-revisions.mjs';
import { contentHash } from '../lib/translate-core.mjs';
import { batchJobProvenance, engineFromBatchJob, imageInput, ocrProvenance, codeVersion } from '../lib/write-provenance.mjs';
import { liftOcrTags } from '../lib/ocr-result-parse.mjs';
import { STALE_OCR_FIELDS } from '../lib/syriac-kraken-lane.mjs';
import { recountBook } from '../lib/page-counts.mjs';
import { loopVerdict } from '../lib/ocr-loop-guard.mjs';
import { isTruncatedCandidate } from '../lib/truncated-response.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { logUsage, calculateUsageCost } from '../workers/lib/supabase-usage-logger.mjs';
import { createThenDeleteInput } from '../lib/gemini-batch-input-file.mjs';

const ISSUE = 3878;
const REASON = 'reread-loop-3878';
const SWEEP = 'reread-loop-3878';
const CALL_SITE = 'scripts/maintenance/reread-loop-pages.mjs';
const CLI_ISSUE = 1013;
const CLI_REASON = `reread-loop-pages: the stored OCR is a repetition loop; re-read on the subscription CLI (#${CLI_ISSUE})`;
const CLI_READERS = {
  agy: (ids, out) => ['scripts/batch/cli-ocr.mjs', 'read', `--page-ids-file=${ids}`, `--out=${out}`, '--fresh', '--stop-on-quota', `--concurrency=${arg('concurrency', '3')}`, `--job=${arg('job', 'reread-loop')}`],
  opus: (ids, out) => ['scripts/batch/claude-ocr.mjs', `--page-ids-file=${ids}`, `--out=${out}`, '--reread', '--per-call=1', '--fresh', `--concurrency=${arg('concurrency', '2')}`, `--job=${arg('job', 'reread-loop')}`,
    ...(arg('prompt-file') ? [`--prompt-file=${arg('prompt-file')}`] : [])],
};
const cliDir = (pass, reader) => path.join(DIR, `cli-p${pass}-${reader}`);
const API = 'https://generativelanguage.googleapis.com/v1beta';
const PASSES = {
  1: { model: 'gemini-3.1-flash-lite', temperature: 0.7 },
  2: { model: 'gemini-3-flash-preview', temperature: 0.1 },
};
// 8,192 tokens is ~25K+ characters of Latin — at or past HALLUCINATION_LIMIT, which the verdict
// refuses anyway. A higher cap only bills a runaway: on the mini test two lite-0.7 pages ran to
// 43K and 59K characters (#5194 proposes the same cap for production OCR).
const MAX_OUTPUT_TOKENS = 8192;
// File-based jobs, bounded by bytes first and pages second (bulk-reocr-local.mjs defaults, #3974).
// An inline request carries only ~15 MB, and these pages' images are large enough that it held
// ONE page per job — the first production run submitted 138 single-page jobs before it was stopped.
const FILE_MAX_BYTES = 40 * 1024 * 1024;
const FILE_MAX_PAGES = 500;
// Long-edge cap for the page image sent. Some of these books' scans run to ~8 MB a page, which
// held 4–14 pages per 40 MB job and would have put ~16 GB on the shared 20 GB File API quota.
// The pilot's images averaged ~2 MB at their native size, so 3,000 px keeps the measured
// condition for ordinary pages (they are sent untouched) and shrinks only the giants. The
// pipeline itself sends 1,500 px (pipeline-orchestrator.mjs OCR_IMAGE_MAX_PX); this lane was
// measured larger, so it stays larger. Recorded on every page as engine.image_resized_to_px.
const IMAGE_MAX_PX = 3000;
/** Batch-rate cost per page measured on the pilot (#3878), × 1.5 headroom for the estimate. */
const EST_USD_PER_PAGE = { 1: 0.0046 * 1.5, 2: 0.0049 * 1.5 }; // pass 1 re-measured on the file-based mini test (runaways included)
const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY'].map(category => ({ category, threshold: 'BLOCK_NONE' }));
const HUMAN_GUARD = { 'ocr.edited_by': { $exists: false }, 'ocr.source': { $ne: 'manual' } };
const literal = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { $literal: v }]));
const ENSURE_OCR = { $set: { ocr: { $cond: { if: { $eq: [{ $type: '$ocr' }, 'object'] }, then: '$ocr', else: {} } } } };

const args = process.argv.slice(2);
const cmd = args[0];
const arg = (n, d = null) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const flag = (n) => args.includes(`--${n}`);
const RUN = arg('run');
if (!['plan', 'submit', 'collect', 'apply', 'leaf-check'].includes(cmd) || !RUN || !/^[a-z0-9-]+$/.test(RUN)) {
  console.error('usage: reread-loop-pages.mjs plan|submit|collect|apply --run=<kebab-name> [...] (see header)');
  process.exit(2);
}
const ROOT = path.resolve('scripts/output/reread-loop');
const DIR = path.join(ROOT, RUN);
const STATE = path.join(DIR, 'state.json');
fs.mkdirSync(DIR, { recursive: true });
const load = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const save = (s) => { fs.writeFileSync(STATE + '.tmp', JSON.stringify(s, null, 1)); fs.renameSync(STATE + '.tmp', STATE); };
const stopped = () => fs.existsSync(path.join(ROOT, 'STOP'));
const apiKey = () => process.env.GEMINI_API_KEY_TIER3 || process.env.GEMINI_API_KEY_2 || process.env.GEMINI_API_KEY;

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db('bookstore');
try {
  if (cmd === 'plan') await plan();
  else if (cmd === 'submit') await submit();
  else if (cmd === 'collect') process.exitCode = await collect();
  else if (cmd === 'leaf-check') process.exitCode = await leafCheck();
  else await apply();
} finally {
  await client.close();
}

async function plan() {
  const file = arg('book-ids-file');
  const pageFile = arg('page-ids-file');
  if (!file === !pageFile) throw new Error('plan needs --book-ids-file or --page-ids-file');
  if (fs.existsSync(STATE)) throw new Error(`${STATE} exists — a run's plan is fixed once made; use a new --run`);
  // --page-ids-file (#1013): plan these pages only (the books they are in are walked, the rest of each book is not kept).
  const onlyPages = pageFile ? new Set(JSON.parse(fs.readFileSync(pageFile, 'utf8'))) : null;
  const ids = onlyPages
    ? (await db.collection('pages').distinct('book_id', { id: { $in: [...onlyPages] } }))
    : fs.readFileSync(file, 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
  const found = await db.collection('books').find({ id: { $in: ids } },
    { projection: { id: 1, title: 1, language: 1, hidden_reason: 1, 'pipeline_auto.hold': 1 } }).toArray();
  // A held book is not re-read (#1013): a hold stops paid and lane work, and its release names its own repair.
  const books = found.filter(b => !b.pipeline_auto?.hold);
  const pages = [];
  const skipped = { notFound: ids.length - found.length, heldBooks: found.length - books.length, humanEdited: 0, alreadyUnreadable: 0, noImage: 0 };
  for (const b of books) {
    const cur = db.collection('pages').find({ book_id: b.id },
      { projection: { id: 1, page_number: 1, photo: 1, display_photo: 1, archived_photo: 1, photo_original: 1, cropped_photo: 1, crop: 1, 'ocr.data': 1, 'ocr.edited_by': 1, 'ocr.source': 1, 'ocr.unreadable': 1 } }).batchSize(1000);
    for await (const p of cur) {
      if (onlyPages && !onlyPages.has(p.id)) continue;
      const why = storedLoops(p.ocr?.data);
      if (!why) continue;
      if (p.ocr?.edited_by || p.ocr?.source === 'manual') { skipped.humanEdited++; continue; }
      if (p.ocr?.unreadable === true) { skipped.alreadyUnreadable++; continue; }
      const url = getPageSource(p);
      if (!url) { skipped.noImage++; continue; }
      pages.push({ page_id: p.id, book_id: b.id, page_number: p.page_number, language: b.language || null, stored: why, url });
    }
  }
  const est = +(pages.length * EST_USD_PER_PAGE[1] + pages.length * 0.4 * EST_USD_PER_PAGE[2]).toFixed(2);
  save({ run: RUN, issue: ISSUE, created_at: new Date().toISOString(), books: books.map(b => ({ id: b.id, title: b.title, language: b.language, hidden_reason: b.hidden_reason ?? null, held: Boolean(b.pipeline_auto?.hold) })), pages, skipped, jobs: [], results: {} });
  console.log(`plan ${RUN}: ${books.length} books, ${pages.length} looping pages; skipped ${JSON.stringify(skipped)}`);
  console.log(`estimate: pass 1 $${(pages.length * EST_USD_PER_PAGE[1]).toFixed(2)}, pass 2 (≈40%) $${(pages.length * 0.4 * EST_USD_PER_PAGE[2]).toFixed(2)}, total ≈ $${est}`);
}

async function submit() {
  if (stopped()) throw new Error('STOP file present');
  const pass = Number(arg('pass'));
  const approved = Number(arg('approved-usd'));
  if (!PASSES[pass]) throw new Error('--pass=1|2');
  if (arg('reader')) return submitCli(pass, arg('reader'));
  // #7075: pass 2 is Flash, which no longer runs on the paid API; its pages go to the agy CLI lane.
  assertApiOcrModel(PASSES[pass].model, CALL_SITE);
  if (!(approved > 0)) throw new Error('submit needs --approved-usd (the ceiling this run may spend)');
  const s = load();
  // Resumable: a page already in one of this pass's jobs is not sent again.
  const sent = new Set(s.jobs.filter(j => j.pass === pass).flatMap(j => j.page_ids));
  let todo = s.pages.filter(p => !sent.has(p.page_id));
  if (pass === 2) {
    if (s.jobs.some(j => j.pass === 1 && !j.collected)) throw new Error('pass 1 not fully collected');
    todo = todo.filter(p => !s.results[p.page_id]?.[1]?.accept);
  }
  if (!todo.length) { console.log(`pass ${pass}: nothing left to submit`); return; }
  const est = todo.length * EST_USD_PER_PAGE[pass];
  const spent = s.jobs.reduce((t, j) => t + (j.cost_usd || 0), 0);
  if (spent + est > approved) throw new Error(`refusing: spent $${spent.toFixed(2)} + estimate $${est.toFixed(2)} > approved $${approved}`);
  const prompt = await db.collection('prompts').findOne({ type: 'ocr', is_default: true }, { sort: { version: -1 } });
  if (!prompt?.content) throw new Error('no default OCR prompt');
  const promptText = prompt.content
    .replace('{language_instruction}', '**Source language:** Detect the primary language from the text. Pages may contain multiple languages — transcribe all of them. Report the primary language in the <language> tag (e.g. <language>Latin</language>).')
    .replace('{language}', '');
  s.prompt = { id: prompt._id?.toString(), name: prompt.name, version: prompt.version, hash: contentHash(promptText) };
  const { model, temperature } = PASSES[pass];
  const generationConfig = { temperature, maxOutputTokens: MAX_OUTPUT_TOKENS, thinkingConfig: { thinkingBudget: 0 } };
  // The #4613 engine block, recorded at submit and completed per page at apply (as the collector does).
  const provenance = batchJobProvenance({
    call_site: CALL_SITE, model,
    prompt: { id: s.prompt.id, name: s.prompt.name, version: s.prompt.version, hash: s.prompt.hash, text: promptText },
    generationConfig, run: { code_version: await codeVersion(), host: os.hostname() }, image_resized_to_px: IMAGE_MAX_PX,
  });
  let chunk = [], bytes = 0, failed = 0;
  const flush = async () => {
    if (!chunk.length) return;
    const displayName = `${REASON}-${RUN}-p${pass}-${s.jobs.length}`;
    const fileName = await uploadJsonl(chunk.map(c => JSON.stringify(c.req)).join('\n'), displayName);
    // The input is deleted once create returns (#5544) — it no longer holds File API quota.
    const j = await createThenDeleteInput({ fileName, apiKey: apiKey(), create: async () => {
      const r = await fetch(`${API}/models/${model}:batchGenerateContent?key=${apiKey()}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batch: { display_name: displayName, input_config: { file_name: fileName } } }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(`batch create ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
      return body;
    } });
    s.jobs.push({ pass, model, temperature, provenance, job: j.name, page_ids: chunk.map(c => c.page_id), submitted_at: new Date().toISOString(), collected: false });
    save(s);
    console.log(`pass ${pass}: ${j.name} (${chunk.length} pages)`);
    chunk = []; bytes = 0;
  };
  for (const p of todo) {
    const r = await fetch(p.url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'Mozilla/5.0 (SourceLibrary reread-loop)' } }).catch(() => null);
    if (!r?.ok) { failed++; s.results[p.page_id] = { ...(s.results[p.page_id] || {}), [pass]: { accept: false, reasons: ['image-fetch-failed'] } }; continue; }
    const img = await capImage(Buffer.from(await r.arrayBuffer()), (r.headers.get('content-type') || 'image/jpeg').split(';')[0]);
    const data = img.buf.toString('base64');
    if (chunk.length && (chunk.length >= FILE_MAX_PAGES || bytes + data.length > FILE_MAX_BYTES)) await flush();
    chunk.push({ page_id: p.page_id, req: {
      request: {
        contents: [{ parts: [{ text: promptText }, { inlineData: { mimeType: img.mimeType, data } }] }],
        safetySettings: SAFETY,
        generationConfig,
      },
      // The JSONL shape bulk-reocr-local.mjs submits and batch-collector.mjs reads back.
      metadata: { key: p.page_id },
    } });
    bytes += data.length;
  }
  await flush();
  save(s);
  console.log(`pass ${pass}: submitted ${todo.length - failed} pages; ${failed} image fetches failed (recorded)`);
}

/**
 * The CLI path (#1013): read the pass's pages on a subscription CLI, synchronously, into DIR/cli-p<pass>-<reader>/.
 * Pass 2 takes only the pages no pass accepted. Resumable: the reader skips pages it already read in that folder.
 */
async function submitCli(pass, reader) {
  if (!CLI_READERS[reader]) throw new Error(`--reader=${Object.keys(CLI_READERS).join('|')}`);
  const s = load();
  const subset = arg('page-ids-file') ? new Set(JSON.parse(fs.readFileSync(arg('page-ids-file'), 'utf8'))) : null;
  let todo = s.pages.filter(p => !subset || subset.has(p.page_id));
  if (pass === 2) todo = todo.filter(p => !s.results[p.page_id]?.[1]?.accept);
  if (!todo.length) { console.log(`pass ${pass} (${reader}): nothing to read`); return; }
  const out = cliDir(pass, reader);
  fs.mkdirSync(out, { recursive: true });
  const idsFile = path.join(DIR, `cli-p${pass}-${reader}-ids.json`);
  fs.writeFileSync(idsFile, JSON.stringify(todo.map(p => p.page_id)));
  console.log(`pass ${pass}: ${todo.length} pages to ${reader} → ${out}`);
  const r = spawnSync(process.execPath, [...process.execArgv, ...CLI_READERS[reader](idsFile, out)], { stdio: 'inherit' });
  const row = { pass, reader, dir: path.relative(DIR, out), pages: todo.length, exit: r.status, at: new Date().toISOString() };
  // Re-read the state first: a reader runs for hours, and a second submit (the other reader) may have saved meanwhile.
  // Saving the copy loaded at the start dropped that submit's row (#1013 pilot: five Opus reads went missing).
  const now = load();
  now.cli = [...(now.cli || []).filter(c => c.dir !== row.dir), row];
  save(now);
  if (r.status) console.log(`${reader} reader exited ${r.status} (3 = quota: re-run the same submit to resume)`);
}

/** Judge every CLI read in the run's pass folders with the same verdict as a Batch read. */
function collectCli(s) {
  const byId = new Map(s.pages.map(p => [p.page_id, p]));
  // A read the leaf check found is not this leaf's text, or carries a passage the leaf does not, is not accepted, even
  // where the shared-words floor would let it through (it compares with the loop, not the page).
  const lcFile = path.join(DIR, 'leaf-check.jsonl');
  const checked = new Map(fs.existsSync(lcFile) ? fs.readFileSync(lcFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(r => r.verdict !== 'no-answer').map(r => [`${r.page_id}:${r.read_sha256}`, r.verdict]) : []);
  const shaOf = (t) => createHash('sha256').update(t).digest('hex');
  for (const c of s.cli || []) {
    const dir = path.join(DIR, c.dir);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.meta.json'))) {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const p = byId.get(m.page_id);
      if (!p) continue;
      const text = fs.existsSync(path.join(dir, `${m.page_id}.txt`)) ? fs.readFileSync(path.join(dir, `${m.page_id}.txt`), 'utf8') : '';
      // A read that did not come back (exit, empty) is not a reading that failed: PENDING in decide(), never MARK. A reply
      // cut or wrapped in chatter (cli-ocr's `wrapper`, most often Gemini's recitation filter) is a failed read of this
      // route: `cut`, which sends the page to the other reader but is not itself a sign the page cannot be read.
      let v = m.exit !== 0 || !text.trim() ? { accept: false, reasons: [`cli-failed:${m.exit !== 0 ? `exit ${m.exit}` : 'empty'}`] }
        : m.wrapper ? { accept: false, reasons: ['cut'] }
        : rereadVerdict(text, { language: p.language, truncated: false });
      const lc = checked.get(`${p.page_id}:${shaOf(text.trim())}`);
      if (v.accept && lc && lc !== 'read-matches-image') v = { ...v, accept: false, reasons: [`leaf-check:${lc}`] };
      s.results[p.page_id] = { ...(s.results[p.page_id] || {}), [c.pass]: { ...v, reader: c.reader, model: m.model, dir: c.dir, cli: m.cli } };
    }
    const n = s.pages.filter(p => s.results[p.page_id]?.[c.pass]?.dir === c.dir);
    console.log(`collected ${c.dir}: ${n.filter(p => s.results[p.page_id][c.pass].accept).length}/${n.length} accepted`);
  }
}

/** Shrink an image whose long edge exceeds IMAGE_MAX_PX; anything smaller is sent byte-for-byte. */
async function capImage(buf, mimeType) {
  try {
    const sharp = (await import('sharp')).default;
    const meta = await sharp(buf).metadata();
    if (Math.max(meta.width || 0, meta.height || 0) <= IMAGE_MAX_PX) return { buf, mimeType };
    const out = await sharp(buf).resize({ width: IMAGE_MAX_PX, height: IMAGE_MAX_PX, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    return { buf: out, mimeType: 'image/jpeg' };
  } catch {
    return { buf, mimeType }; // unreadable by sharp: send as fetched, as the pipeline does
  }
}

/** Upload a JSONL body to the File API (resumable protocol); returns the file name. */
async function uploadJsonl(body, displayName) {
  const start = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${apiKey()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(Buffer.byteLength(body)), 'X-Goog-Upload-Header-Content-Type': 'text/plain',
    },
    body: JSON.stringify({ file: { displayName } }),
  });
  if (!start.ok) throw new Error(`upload start ${start.status}: ${await start.text()}`);
  const url = start.headers.get('X-Goog-Upload-URL');
  if (!url) throw new Error('no upload URL returned');
  for (let attempt = 1; ; attempt++) {
    const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'text/plain', 'X-Goog-Upload-Command': 'upload, finalize', 'X-Goog-Upload-Offset': '0' }, body }).catch(e => ({ ok: false, status: e.message }));
    if (put.ok) { const info = await put.json(); if (!info.file?.name) throw new Error('upload returned no file name'); return info.file.name; }
    if (attempt >= 3) throw new Error(`upload PUT failed: ${put.status}`);
    await new Promise(r => setTimeout(r, 30000));
  }
}

/** @returns {Promise<number>} 0 when every job is collected, 3 while any is still running */
async function collect() {
  const s = load();
  collectCli(s);
  save(s);
  const byId = new Map(s.pages.map(p => [p.page_id, p]));
  let pending = 0;
  for (const j of s.jobs) {
    if (j.collected) continue;
    const r = await (await fetch(`${API}/${j.job}?key=${apiKey()}`)).json();
    const state = r.metadata?.state || r.state || 'UNKNOWN';
    if (/FAILED|CANCELLED|EXPIRED/.test(state)) {
      for (const id of j.page_ids) s.results[id] = { ...(s.results[id] || {}), [j.pass]: { accept: false, reasons: [`job-${state}`] } };
      j.collected = true; j.state = state; save(s); continue;
    }
    if (!/SUCCEEDED/.test(state)) { pending++; continue; }
    let resp = r.response?.inlinedResponses?.inlinedResponses || r.response?.inlinedResponses || [];
    const outFile = r.response?.responsesFile || r.dest?.fileName;
    if (outFile) {
      const f = await fetch(`${API}/${outFile}:download?alt=media&key=${apiKey()}`);
      if (!f.ok) { console.log(`${j.job}: results file not downloadable yet (${f.status})`); pending++; continue; }
      resp = (await f.text()).trim().split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
    }
    const usageByBook = new Map();
    const textDir = path.join(DIR, `pass${j.pass}`);
    fs.mkdirSync(textDir, { recursive: true });
    for (const x of resp) {
      const id = x.key ?? x.metadata?.key; const p = byId.get(id);
      if (!p) continue;
      const c = x.response?.candidates?.[0];
      const text = c?.content?.parts?.map(q => q.text || '').join('') || '';
      fs.writeFileSync(path.join(textDir, `${id}.txt`), text);
      const v = rereadVerdict(text, { language: p.language, truncated: isTruncatedCandidate(c) });
      s.results[id] = { ...(s.results[id] || {}), [j.pass]: { ...v, finish: c?.finishReason ?? null, model: j.model, temperature: j.temperature, job: j.job } };
      const u = x.response?.usageMetadata || {};
      const b = usageByBook.get(p.book_id) || { in: 0, out: 0, pages: 0 };
      b.in += u.promptTokenCount || 0; b.out += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0); b.pages++;
      usageByBook.set(p.book_id, b);
    }
    let cost = 0;
    for (const [book_id, b] of usageByBook) {
      const usd = calculateUsageCost(j.model, b.in, b.out, true);
      await logUsage({ type: 'ocr', mode: 'batch', model: j.model, book_id, page_count: b.pages, input_tokens: b.in, output_tokens: b.out,
        cost_usd: usd, batch_job_id: j.job, endpoint: CALL_SITE, triggered_by: 'manual', prompt_version: s.prompt?.version ?? null }, db);
      cost += usd;
    }
    j.collected = true; j.state = state; j.cost_usd = +cost.toFixed(4); save(s);
    const acc = j.page_ids.filter(id => s.results[id]?.[j.pass]?.accept).length;
    console.log(`collected ${j.job}: ${acc}/${j.page_ids.length} accepted, $${cost.toFixed(4)}`);
  }
  if (pending) console.log(`${pending} job(s) still running`);
  return pending ? 3 : 0;
}

/**
 * Hand each CLI pass folder's accepted reads to cli-ocr.mjs apply (the writer for CLI reads), and fold its outcome
 * per page into the report: written, or the guard that refused it.
 */
function applyCli(s, cliServe, write, report) {
  const out = { written: 0, refused: 0, runs: [] };
  const byDir = new Map();
  for (const x of cliServe) { const d = s.results[x.p.page_id][x.d.pass].dir; if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(x.p.page_id); }
  for (const [d, all] of byDir) {
    const dir = path.join(DIR, d);
    // A page an earlier apply of this folder wrote is not handed over again (it would only be refused as rewritten).
    const earlier = new Map();
    for (const f of fs.readdirSync(dir).filter(f => /^apply-summary-cli-ocr-.*\.json$/.test(f))) {
      const sum = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const id of sum.written_page_ids || []) earlier.set(id, sum.run);
    }
    for (const row of report) if (earlier.has(row.page_id) && all.includes(row.page_id)) row.cli = `written earlier (${earlier.get(row.page_id)})`;
    const ids = all.filter(id => !earlier.has(id));
    out.earlier = (out.earlier || 0) + all.length - ids.length;
    if (!ids.length) continue;
    const only = path.join(DIR, `${d}-serve-ids.json`);
    fs.writeFileSync(only, JSON.stringify(ids));
    const before = new Set(fs.readdirSync(dir).filter(f => f.startsWith('apply-summary-')));
    const r = spawnSync(process.execPath, [...process.execArgv, 'scripts/batch/cli-ocr.mjs', 'apply', `--out=${dir}`, `--only=${only}`,
      `--reason=${CLI_REASON}`, '--mark-stale=reread-loop-1013', ...(arg('by-eye') ? [`--by-eye=${path.resolve(arg('by-eye'))}`] : []), ...(write ? ['--apply'] : [])], { stdio: 'inherit' });
    if (r.status) throw new Error(`cli-ocr.mjs apply exited ${r.status} on ${d}`);
    const file = fs.readdirSync(dir).filter(f => f.startsWith('apply-summary-') && (!write ? f === 'apply-summary-dry.json' : !before.has(f))).sort().pop();
    const sum = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    // A dry run lists no written ids: a page it did not skip is one it would write.
    const done = new Set(write ? (sum.written_page_ids || []) : ids.filter(id => !(id in (sum.skipped_pages || {}))));
    for (const row of report) if (ids.includes(row.page_id)) {
      row.cli = done.has(row.page_id) ? (write ? 'written' : 'would write') : `refused: ${sum.skipped_pages?.[row.page_id] ?? 'not in the summary'}`;
    }
    out.written += done.size; out.refused += ids.length - done.size; out.runs.push({ dir: d, run: sum.run ?? null, written: done.size, of: ids.length });
  }
  return out;
}

function LEAF_PROMPT(text, files) {
  return `You are checking a candidate transcription of ONE page image for a library that publishes the transcription beside the image. The image is the only authority. Open every file with the Read tool and read the page yourself.

Files:
${files.map(([f, d]) => `- ${f}: ${d}`).join('\n')}

CANDIDATE TRANSCRIPTION (between the lines):
------
${text}
------

Answer three questions.
1. Is this transcription the text of THIS page (not another page, not an invented or recited text, not a summary)?
2. Quote three short places (4-10 words each, as the transcription writes them) from the beginning, middle and end of the transcription that you can see printed or written on the image, and say where on the page each is.
3. Is there any passage of a full line or more in the transcription that is NOT on the image (invented, repeated, or from elsewhere)? Quote its start if so.

Reply with JSON only, no other text:
{"same_leaf": true|false, "places": [{"quote": "...", "where": "..."}, ...], "invented_passage": null | "start of the passage", "note": "one sentence"}`;
}

/**
 * leaf-check (#1013): the by-check evidence cli-ocr.mjs apply asks for when a re-read shares under 40% of its words with
 * the loop it replaces. Opus through claude -p on the subscription (never the API key), one read per call, blind to the
 * reader. Resumable: a page already in leaf-check.jsonl with a verdict is not asked again.
 */
async function leafCheck() {
  const { opusCall } = await import('../eval/route-judge-6740/judge.mjs');
  const { tiles } = await import('../eval/talmud-print-736/tiles.mjs');
  const sha = (t) => createHash('sha256').update(t).digest('hex');
  const s = load();
  const subset = arg('page-ids-file') ? new Set(JSON.parse(fs.readFileSync(arg('page-ids-file'), 'utf8'))) : null;
  const file = path.join(DIR, 'leaf-check.jsonl');
  const have = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.verdict !== 'no-answer').map(r => `${r.page_id}:${r.read_sha256}`) : []);
  const todo = [];
  for (const p of s.pages) {
    if (subset && !subset.has(p.page_id)) continue;
    const d = decide(s.results[p.page_id], p.stored);
    const r = d.action === 'SERVE' && s.results[p.page_id][d.pass];
    if (!r?.dir) continue;
    const dir = path.join(DIR, r.dir);
    const text = fs.readFileSync(path.join(dir, `${p.page_id}.txt`), 'utf8').trim();
    if (!have.has(`${p.page_id}:${sha(text)}`)) todo.push({ p, dir, text, meta: JSON.parse(fs.readFileSync(path.join(dir, `${p.page_id}.meta.json`), 'utf8')) });
  }
  if (arg('controls')) return leafControls(s, Number(arg('controls')));
  const limit = Number(arg('limit', String(todo.length)));
  console.log(`leaf-check: ${todo.length} accepted CLI reads without a check; asking ${Math.min(limit, todo.length)}`);
  let n = 0, quota = false;
  const one = async ({ p, text, meta }) => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-check-'));
    try {
      const res = await fetch(meta.image_url || p.url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) return;
      const buf = Buffer.from(await res.arrayBuffer());
      const sameBytes = !meta.image_sha256 || sha(buf) === meta.image_sha256;
      const { files } = await tiles(buf, ws);
      const out = await opusCall(LEAF_PROMPT(text, files), ws);
      if (out.cls === 'quota') { quota = true; return; }
      let j = null; try { j = JSON.parse(out.text.replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { /* not JSON */ }
      const ok = j?.same_leaf === true && (j.places || []).length >= 3 && !j.invented_passage;
      const verdict = !j ? 'no-answer' : ok ? 'read-matches-image' : j.same_leaf === false ? 'not-this-leaf' : j.invented_passage ? 'invented-passage' : 'too-few-places';
      fs.appendFileSync(file, JSON.stringify({ page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, read_sha256: sha(text), verdict,
        checked_by: `blind Opus leaf check (${out.model ?? 'opus'}, claude -p, page + 6 tiles; ${CALL_SITE} leaf-check, #${CLI_ISSUE})`, at: new Date().toISOString(),
        note: j ? JSON.stringify({ places: j.places, invented_passage: j.invented_passage, note: j.note }) : String(out.text).slice(0, 300),
        image_same_bytes_as_read: sameBytes, reader_model: meta.model }) + '\n');
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const queue = todo.slice(0, limit);
  await Promise.all(Array.from({ length: Number(arg('concurrency', '2')) }, async () => {
    while (queue.length && !quota) {
      const t = queue.shift();
      // One page that cannot be tiled or fetched is left unchecked (no row, so a re-run asks again); the run goes on.
      try { await one(t); } catch (e) { console.log(`  ${t.p.page_id} not checked: ${String(e.message).slice(0, 120)}`); }
      n++;
    }
  }));
  const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const t = {}; for (const r of rows) t[r.verdict] = (t[r.verdict] || 0) + 1;
  console.log(`leaf-check: ${n} asked${quota ? ', stopped on the Claude usage limit (re-run to resume)' : ''}; all rows ${JSON.stringify(t)} → ${file}`);
  return quota ? 3 : 0;
}

/**
 * leaf-check --controls=N (#1013): wrong-page controls for the judge (paired-arm-judge R3). N accepted reads are each
 * shown with the image of an accepted page from ANOTHER book; a judge that reads the image must answer not-this-leaf.
 * Rows go to leaf-check-controls.jsonl, which nothing uses as evidence for a write.
 */
async function leafControls(s, n) {
  const { opusCall } = await import('../eval/route-judge-6740/judge.mjs');
  const { tiles } = await import('../eval/talmud-print-736/tiles.mjs');
  const file = path.join(DIR, 'leaf-check-controls.jsonl');
  const lc = path.join(DIR, 'leaf-check.jsonl');
  const ok = (fs.existsSync(lc) ? fs.readFileSync(lc, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [])
    .filter(r => r.verdict === 'read-matches-image');
  const byId = new Map(s.pages.map(p => [p.page_id, p]));
  const pool = ok.filter(r => byId.has(r.page_id)).sort((a, b) => a.page_id.localeCompare(b.page_id));
  const pairs = [];
  for (let i = 0; i < pool.length && pairs.length < n; i += 2) {
    const img = pool.slice(i + 1).find(r => r.book_id !== pool[i].book_id);
    if (img) pairs.push([pool[i], img]);
  }
  for (const [txt, img] of pairs) {
    const tp = byId.get(txt.page_id), d = decide(s.results[tp.page_id], tp.stored), r = s.results[tp.page_id][d.pass];
    if (!r?.dir) continue;
    const text = fs.readFileSync(path.join(DIR, r.dir, `${tp.page_id}.txt`), 'utf8').trim();
    const ip = byId.get(img.page_id), ir = s.results[ip.page_id][decide(s.results[ip.page_id], ip.stored).pass];
    const meta = JSON.parse(fs.readFileSync(path.join(DIR, ir.dir, `${ip.page_id}.meta.json`), 'utf8'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-ctl-'));
    try {
      const res = await fetch(meta.image_url || ip.url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) continue;
      const { files } = await tiles(Buffer.from(await res.arrayBuffer()), ws);
      const out = await opusCall(LEAF_PROMPT(text, files), ws);
      if (out.cls === 'quota') { console.log('leaf-check controls: stopped on the Claude usage limit'); return 3; }
      let j = null; try { j = JSON.parse(out.text.replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { /* not JSON */ }
      const accepted = j?.same_leaf === true && (j.places || []).length >= 3 && !j.invented_passage;
      fs.appendFileSync(file, JSON.stringify({ kind: 'wrong_page', text_page_id: tp.page_id, image_page_id: ip.page_id,
        text_book_id: tp.book_id, image_book_id: ip.book_id, judge_accepted: !j ? null : accepted, same_leaf: j?.same_leaf ?? null,
        note: j?.note ?? String(out.text).slice(0, 300), at: new Date().toISOString() }) + '\n');
      console.log(`  control ${tp.page_id} text on ${ip.page_id} image: ${!j ? 'no answer' : accepted ? 'ACCEPTED (judge failed)' : 'rejected'}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  }
  return 0;
}

async function apply() {
  const write = flag('apply');
  if (write && stopped()) throw new Error('STOP file present');
  const s = load();
  const byBook = new Map();
  for (const p of s.pages) { if (!byBook.has(p.book_id)) byBook.set(p.book_id, []); byBook.get(p.book_id).push(p); }
  const totals = { SERVE: 0, MARK: 0, REVIEW: 0, PENDING: 0, raced: 0 };
  const report = [];
  const cliServe = [];
  // --hold-back=F: page ids a by-eye check kept out of this write (a JSON array), e.g. a parallel-passage recitation the
  // leaf check cannot see (#1013: a Hebrew Bible leaf of Exodus 28 read with the wording of Exodus 39). They stay REVIEW.
  const held = new Set(arg('hold-back') ? JSON.parse(fs.readFileSync(arg('hold-back'), 'utf8')) : []);
  for (const [bookId, pages] of byBook) {
    const plan = pages.map(p => ({ p, d: decide(s.results[p.page_id], p.stored) }));
    for (const { p, d } of plan) report.push({ book: bookId, page: p.page_number, page_id: p.page_id, ...d });
    // CLI reads are written by cli-ocr.mjs apply after this loop, not here.
    for (const x of plan) if (x.d.action === 'SERVE' && s.results[x.p.page_id][x.d.pass].dir) {
      if (held.has(x.p.page_id)) { x.d = { action: 'REVIEW', reasons: ['held back by a by-eye check (--hold-back)'] }; report.find(r => r.page_id === x.p.page_id).action = 'REVIEW'; continue; }
      cliServe.push(x);
    }
    const serve = plan.filter(x => x.d.action === 'SERVE' && !s.results[x.p.page_id][x.d.pass].dir);
    const mark = flag('no-mark') ? [] : plan.filter(x => x.d.action === 'MARK');
    for (const x of plan) if (x.d.action === 'REVIEW' || x.d.action === 'PENDING') totals[x.d.action]++;
    if (!write) { totals.SERVE += serve.length; totals.MARK += mark.length; continue; }
    if (!serve.length && !mark.length) continue;
    const now = new Date();
    if (serve.length) {
      const ids = serve.map(x => x.p.page_id);
      const n = await saveRevisionsBeforeOverwrite(db, ids, 'ocr', { reason: REASON, keepMeta: true });
      if (n !== ids.length) { console.error(`ABORT ${bookId}: revisions ${n} != ${ids.length}`); continue; }
    }
    let served = 0, marked = 0;
    for (const { p, d } of serve) {
      const r = s.results[p.page_id][d.pass];
      const text = fs.readFileSync(path.join(DIR, `pass${d.pass}`, `${p.page_id}.txt`), 'utf8');
      // The write boundary's own screen (#4850), re-run on the exact bytes about to be stored.
      if (loopVerdict(text).refuse) { totals.raced++; continue; }
      const job = s.jobs.find(j => j.job === r.job);
      const prov = ocrProvenance(text, engineFromBatchJob(job, { batch_job_id: r.job, input: imageInput({ url: p.url }), collected_by: CALL_SITE, now }));
      const set = {
        'ocr.data': text, 'ocr.model': r.model, 'ocr.updated_at': now, 'ocr.language': p.language,
        'ocr.has_warning': /<warning[\s>]/i.test(text),
        // A narrower provenance label than 'batch_api', as the collector allows, so the
        // measurement stack can segment this lane's pages (.claude/docs/data-provenance.md).
        'ocr.source': REASON, 'ocr.source_url': p.url,
        'ocr.prompt_id': s.prompt?.id ?? null, 'ocr.prompt_version': s.prompt?.version ?? null, 'ocr.prompt_hash': s.prompt?.hash ?? null,
        'ocr.prompt_name': s.prompt?.name ?? null, 'ocr.batch_job_id': r.job, 'ocr.pipeline': REASON,
        'ocr.content_hash': prov.content_hash, 'ocr.engine': prov.engine,
        ...liftOcrTags(text), // page_type, columns, script_type — whichever parsed
        'ocr.reread': { issue: ISSUE, run: RUN, pass: d.pass, temperature: r.temperature, replaced: p.stored, verdict: { reasons: r.reasons, script: r.script }, at: now, by: CALL_SITE },
        updated_at: now,
      };
      const unset = STALE_OCR_FIELDS.filter(f => !(f in set));
      const res = await db.collection('pages').updateOne({ id: p.page_id, ...HUMAN_GUARD }, [ENSURE_OCR, { $set: literal(set) }, { $unset: unset }]);
      if (res.modifiedCount === 1) served++; else totals.raced++;
    }
    for (const { p, d } of mark) {
      const set = { 'ocr.unreadable': true, 'ocr.unreadable_reason': REASON,
        'ocr.reread': { issue: ISSUE, run: RUN, outcome: 'unreadable', reasons: d.reasons, at: now, by: CALL_SITE }, updated_at: now };
      const res = await db.collection('pages').updateOne({ id: p.page_id, ...HUMAN_GUARD }, [ENSURE_OCR, { $set: literal(set) }]);
      if (res.modifiedCount === 1) marked++; else totals.raced++;
    }
    totals.SERVE += served; totals.MARK += marked;
    const recount = await recountBook(db, bookId, { reason: CALL_SITE, now });
    await recordSweepAction(db, { sweep: SWEEP, book_id: bookId, action: 'reread-loop-pages',
      detail: { issue: ISSUE, run: RUN, served, marked, pages_ocr_after: recount.after?.pages_ocr ?? null } });
  }
  if (cliServe.length) totals.cli = applyCli(s, cliServe, write, report);
  fs.writeFileSync(path.join(DIR, write ? 'apply-report.json' : 'dry-run-report.json'), JSON.stringify({ totals, report }, null, 1));
  console.log(`${write ? 'APPLIED' : 'dry-run'} ${RUN}: ${JSON.stringify(totals)} → ${path.join(DIR, write ? 'apply-report.json' : 'dry-run-report.json')}`);
}
