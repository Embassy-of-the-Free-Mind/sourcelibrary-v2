// PRIOR ART: scripts/batch/cli-ocr.mjs write stage (one image = one page, so it cannot write a spread read as two
// leaves) and scripts/workers/paddle-zh-guarded-lane.mjs (first-OCR writer for a GPU route: fresh re-read before each
// write, empty-prior compare-and-set, sweep_log before and after, recount, book_events). This file is the same writer
// shape for the Korean hanmun print release, reading leaves.mjs's assembled.jsonl.
//
// Korean hanmun print release (#845, job kor-release-845): the first OCR of the in-scope books, on the route
// typed-gt-845 measured (PR #995): PaddleOCR-VL-1.6 draft of each leaf (the spread cut at its fold, frame.mjs) >
// agy gemini-3.8-flash-low correction (cli-ocr --gpu-draft), the two leaves joined right then left.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/workers/kor-print-845/write.mjs \
//     --root DIR --books books.json --exclude skip.txt [--book <id>] [--report FILE] [--apply]
// Dry run unless --apply.
//
// APPLY, per book: sweep_log `first_ocr_start`; each page re-read just before its write and written through
// writePageText only while it has NO text (expect_prior_hash null; a page with text, a human edit, or a page of
// another book is refused); the header tags lifted onto the page; recountBook; sweep_log `first_ocr`; one book_events
// row. Every page carries ocr.engine (the agy read: CLI version, model, prompt template hash) with input.draft (the
// Paddle run: weights sha256, stack versions), input.leaves (crop box and sha256 of each leaf), input.route and
// input.evidence (typed-gt-845, PR #995) and input.label 'machine-draft'. One run_id per invocation:
// scripts/maintenance/revert-run.mjs --run-id <run> undoes it.
// It does NOT lift the hold or change visibility: those are separate steps (hold-pipeline-books.mjs release).
import fs from 'node:fs';
import path from 'node:path';
import { withMongo } from '../../lib/mongo.mjs';
import { writePageText, newRunId } from '../../lib/page-text-writer.mjs';
import { recountBook } from '../../lib/page-counts.mjs';
import { recordSweepAction } from '../../lib/sweep-log.mjs';
import { geminiEngine, imageInput, ocrProvenance, notRecorded, codeVersion, host, contentHash } from '../../lib/write-provenance.mjs';
import { liftOcrTags } from '../../lib/ocr-result-parse.mjs';
import { loopVerdict } from '../../lib/ocr-loop-guard.mjs';

const argv = process.argv.slice(2);
const arg = (k, d = null) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const ROOT = arg('--root');
const BOOKS = arg('--books');
const EXCLUDE = arg('--exclude');
const ONLY = arg('--book');
const REPORT = arg('--report');
const APPLY = argv.includes('--apply');
const PROMPT_FILE = arg('--prompt', 'scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt');

export const CALL_SITE = 'scripts/workers/kor-print-845/write.mjs';
export const LANE = 'kor-print-845';
export const ISSUE = 845;
export const ROUTE = 'PaddleOCR-VL-1.6-0.9B (one leaf, spread cut at its fold) > agy gemini-3.8-flash-low correction of the draft';
export const EVIDENCE = {
  name: 'typed-gt-845', pr: 995, issue: 845,
  file: 'scripts/eval/experiments/2026-11-25-typed-gt-845.md',
  summary: 'CER median 1.8% (folded) against typed editions on 13 edition-matched Korean print pages; edition floor ~1.4%; 0 invented lines',
  release: 'Derek approved the release 2026-11-25',
};
const REASON = 'Korean hanmun print release on the typed-gt-845 route (#845)';

export function draftEngine(run) {
  return { name: 'paddleocr-vl', model: 'PaddleOCR-VL-1.6-0.9B', run: run.run, host: run.host, gpu: run.gpu,
    weights_sha256: run.weights_sha256, vllm_version: run.vllm_version, paddle_version: run.paddle_version,
    paddleocr_version: run.paddleocr_version, paddlex_version: run.paddlex_version, backend: run.backend,
    backend_config: run.backend_config, max_width: run.max_width, layout: run.layout, runner: run.runner, started_at: run.started_at };
}

/** The `ocr` object for one assembled page. Pure. */
export function ocrFor(row, { run, promptText, codeVer, runId, now }) {
  const first = row.leaves[0].read;
  const engine = geminiEngine({
    call_site: CALL_SITE, api: 'cli', cli: { name: 'agy', version: first.cli_version }, model: first.model,
    // The template (the draft and image differ per leaf; each leaf's sent hash is in input.leaves[].read).
    prompt: { id: path.basename(PROMPT_FILE), name: 'agy correction of a GPU draft (cli-ocr --gpu-draft, #7567)', version: path.basename(PROMPT_FILE, '.txt'), hash: contentHash(promptText), text: promptText },
    generationConfig: notRecorded('agy -p exposes no temperature, output cap or thinking setting; the model id names the tier'),
    run: { job_id: runId, code_version: codeVer, host: host(), at: now, reason: REASON, issue: ISSUE },
    input: {
      ...imageInput({ url: row.src, mime: 'image/jpeg' }),
      route: ROUTE, evidence: EVIDENCE, label: 'machine-draft',
      crop: { method: 'kor-print-845/frame.mjs foldBand: a spread cut at its fold, no overlap; NDL colour ruler cropped; long side <= 3600 px; JPEG q92', spread: row.spread, cut: row.cut, ...row.prep },
      draft: draftEngine(run),
      leaves: row.leaves,
    },
  });
  return { data: row.text, language: 'Classical Chinese', model: first.model, source: 'ai', updated_at: now, pipeline: LANE, ...ocrProvenance(row.text, engine) };
}

const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

async function main() {
  if (!ROOT || !BOOKS) { console.error('usage: write.mjs --root DIR --books books.json [--exclude skip.txt] [--book id] [--report F] [--apply]'); process.exit(2); }
  const books = JSON.parse(fs.readFileSync(BOOKS, 'utf8'));
  const excluded = new Set(EXCLUDE ? fs.readFileSync(EXCLUDE, 'utf8').split(/\s+/).filter(Boolean) : []);
  const scope = new Set((books.books || books).map((b) => b.bid).filter((b) => !excluded.has(b)));
  const runs = fs.readdirSync(path.join(ROOT, 'runs')).filter((f) => f.endsWith('.json')).sort();
  const run = JSON.parse(fs.readFileSync(path.join(ROOT, 'runs', runs.at(-1)), 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(run.weights_sha256 || '')) throw new Error('GPU run record has no weights sha256: refusing (provenance)');
  const promptText = fs.readFileSync(PROMPT_FILE, 'utf8');
  const rows = readJsonl(path.join(ROOT, 'assembled.jsonl')).filter((r) => r.write && scope.has(r.bid) && (!ONLY || r.bid === ONLY));
  const byBook = new Map();
  for (const r of rows) (byBook.get(r.bid) || byBook.set(r.bid, []).get(r.bid)).push(r);
  const codeVer = await codeVersion();
  const runId = newRunId('kor-print-845');
  const now = new Date();
  const T = { run: runId, apply: APPLY, books: byBook.size, planned: rows.length, written: 0, refused: {} };
  const report = [];
  await withMongo(async (db) => {
    const P = db.collection('pages');
    for (const [bid, list] of byBook) {
      const book = await db.collection('books').findOne({ id: bid }, { projection: { id: 1, title: 1, pipeline_auto: 1 } });
      if (!book) { T.refused.book_missing = (T.refused.book_missing || 0) + list.length; continue; }
      if (APPLY) await recordSweepAction(db, { sweep: LANE, book_id: bid, action: 'first_ocr_start', detail: { issue: ISSUE, write_run: runId, gpu_run: run.run, planned: list.length } });
      const nums = [];
      for (const r of list) {
        const fresh = await P.findOne({ id: r.pid }, { projection: { id: 1, book_id: 1, page_number: 1, ocr: 1 } });
        const why = !fresh ? 'page_gone' : fresh.book_id !== bid ? 'wrong_book' : fresh.page_number !== r.pn ? 'page_number_moved' : fresh.ocr?.data ? 'already_has_text' : null;
        if (why) { T.refused[why] = (T.refused[why] || 0) + 1; report.push({ bid, pid: r.pid, pn: r.pn, status: why }); continue; }
        const loop = loopVerdict(r.text); // #4850: a degeneration loop is never stored
        if (loop.refuse) { const k = `loop_${loop.reason}`; T.refused[k] = (T.refused[k] || 0) + 1; report.push({ bid, pid: r.pid, pn: r.pn, status: k }); continue; }
        const ocr = { ...ocrFor(r, { run, promptText, codeVer, runId, now }), updated_at: now }; // #4927: the text clock, stamped with the write
        if (!APPLY) { T.written++; report.push({ bid, pid: r.pid, pn: r.pn, status: 'would_write', chars: r.text.length }); continue; }
        const w = await writePageText(db, r.pid, 'ocr', ocr, { by: `${CALL_SITE} (agy ${ocr.model} over PaddleOCR-VL-1.6)`, reason: REASON, run_id: runId, revision_source: LANE, expect_prior_hash: null, now });
        report.push({ bid, pid: r.pid, pn: r.pn, status: w.status });
        if (w.status !== 'written') { T.refused[`write_${w.status}`] = (T.refused[`write_${w.status}`] || 0) + 1; continue; }
        const tags = liftOcrTags(r.text);
        if (Object.keys(tags).length) await P.updateOne({ id: r.pid, 'ocr.data': r.text }, { $set: tags });
        nums.push(r.pn); T.written++;
      }
      if (!APPLY) { console.log(`${bid} would write ${list.length} | ${String(book.title).slice(0, 40)}`); continue; }
      const { after } = await recountBook(db, bid, { reason: LANE, now });
      await recordSweepAction(db, { sweep: LANE, book_id: bid, action: 'first_ocr', detail: { issue: ISSUE, write_run: runId, gpu_run: run.run, pages_written: nums.length, route: ROUTE, evidence: EVIDENCE.name } });
      await db.collection('book_events').insertOne({ book_id: bid, type: 'ocr_first_read', at: now, source: LANE, details: { issue: ISSUE, run: runId, gpu_run: run.run, route: ROUTE, evidence: EVIDENCE, pages: nums.length, page_numbers: nums.sort((a, b) => a - b), pages_ocr_after: after?.pages_ocr ?? null } });
      console.log(`${bid} wrote ${nums.length}/${list.length} | ${String(book.title).slice(0, 40)}`);
    }
  });
  if (REPORT) fs.writeFileSync(REPORT, report.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(JSON.stringify(T));
}

const MAIN = import.meta.url === `file://${path.resolve(process.argv[1] || '')}`;
if (MAIN) main().catch((e) => { console.error(e); process.exit(1); });
