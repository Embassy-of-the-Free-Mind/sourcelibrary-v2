#!/usr/bin/env node
/**
 * PRIOR ART: scripts/batch/cli-ocr.mjs `read --gpu-draft --correct-prompt` (the same correction read through agy; a
 * subscription lane's file, which tests/unit/lanes-registry.test.ts forbids from naming a paid client, so the paid read
 * cannot live there) and scripts/batch/bulk-reocr-local.mjs (Batch-API OCR by hand; writes pages itself, not through
 * cli-ocr.mjs apply's guards). This file only READS: it writes the read files cli-ocr.mjs apply already reads.
 *
 * gpu-draft-api-correct: a GPU draft (LightOnOCR / PERO) corrected by gemini-3.1-flash-lite on the PAID Gemini API
 * (v3 #1962; #1915 round 2: on 60 random pages Flash-Lite behind the lane's guards wrote 42, a blind Opus judge accepted
 * all 42). Driven by `cli-ocr-lane.mjs armc --corrector=flash-lite-batch|flash-lite-api` (PAID CORRECTOR there).
 *
 *   read --engine=gemini-batch|gemini-api --model=gemini-3.1-flash-lite --out=DIR --page-ids-file=F
 *        --correct-prompt=TPL --lane=<ocr.pipeline> --gpu-draft=FILE --image-dir=DIR [--job=..] [--concurrency=N]
 *   batch-collect --out=DIR
 *
 * The read runs the gates cli-ocr.mjs read runs for this route: split before read (#7605), the image-set gate (v3#466),
 * a page with OCR is not this route's, a draft under 30 word characters is not sent, and the image sent must be the
 * bytes the draft was made from (sha256). The prompt is the template with the draft in its slot and no `@./file`
 * reference; the image goes inline; temperature 0, thinking off, output cap 16,000 (gemini-batch-corrector.mjs). No other
 * model is accepted, and agy is never called.
 *
 * gemini-api: each page now (callGemini, metered per call; a transient 429/5xx retried, a cut, wrapped or chattering
 * reply read once more). gemini-batch: the chunk is ONE Batch job (half price), metered at submit with a placeholder
 * priced by estimateBatchCostUsd and named in DIR/batch.json; `batch-collect` exits 4 while it runs (or its state is
 * unreadable), 5 if it died (placeholder zeroed, pages left unread), 0 once every answered page has its read files and
 * the placeholder has been REPLACED by the measured tokens (completeBatchUsage, spend-controls failure mode 4). A page
 * with no answer gets no meta, so the lane counts it NOT READ and tries it again.
 *
 * Files written into DIR, as cli-ocr.mjs read writes them for a correction: prompt-ref.json, correct-prompt-template.txt,
 * image-set.json, <id>.prompt.txt, <id>.draft.txt, <id>.raw.txt, <id>.txt, <id>.meta.json (api 'batch' | 'realtime',
 * generation_config, read_site = this file, call_id = the batch job). `cli-ocr.mjs apply` writes them with every guard.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { readPageIdsFile } from '../lib/ocr-targeting.mjs';
import { contentHash } from '../lib/write-provenance.mjs';
import { ocrReadProblem } from '../lib/cli-chatter.mjs';
import { unwrapRead } from '../lib/agy-cli.mjs';
import { checkWrittenText } from '../lib/write-text-guard.mjs';
import { keepRead, reuseHash } from '../lib/candidate-reads.mjs';
import { getPageSource } from '../lib/page-image-url.mjs';
import { recordLaneBooks, laneJob } from '../lib/lane-book-list.mjs';
import { unsplitReadRefusal } from '../lib/pipeline-hold.mjs';
import { bookImageSet, imageSetReadRefusal, imageSetWaitReason, imageSetRecord } from '../lib/image-set-gate.mjs';
import { assertCorrectorModel, correctorGenerationConfig, correctorRequest, submitBatch, batchState, batchResults, BATCH_DONE, BATCH_DEAD, CORRECTOR_MAX_OUTPUT, CORRECTOR_ENDPOINT } from '../lib/gemini-batch-corrector.mjs';
import { callGemini } from '../lib/gemini-script-client.mjs';
import { logUsage, completeBatchUsage, estimateBatchCostUsd } from '../workers/lib/supabase-usage-logger.mjs';

export const READ_SITE = 'scripts/batch/gpu-draft-api-correct.mjs';
export const LANE_NAME = 'flash-lite-gpu-correct';
const STAGE = process.argv[2];
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = arg('out') && path.resolve(arg('out'));
const JOB = arg('job') || 'gpu-draft-api-correct';
if (!['read', 'batch-collect'].includes(STAGE) || !OUT) { console.error('usage: gpu-draft-api-correct.mjs read|batch-collect --out=DIR ... (see the header)'); process.exit(2); }

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await client.connect();
const db = client.db('bookstore');
const done = async (code) => { await client.close(); process.exit(code); };

/** A reply into the read files apply reads: <id>.raw.txt, .txt, .meta.json; kept as a candidate read. */
async function writeRead(pre, raw, { calls, rereads, usage, finish, callId = null }) {
  const key = pre.page_id;
  const { text, problem: wrapper } = unwrapRead(raw);
  fs.writeFileSync(path.join(OUT, `${key}.raw.txt`), raw);
  fs.writeFileSync(path.join(OUT, `${key}.txt`), text);
  const meta = {
    ...pre, finished_at: new Date().toISOString(), exit: 0, error_class: null, chars: text.length, nudged: false, rereads, calls, usage, finish,
    ...(callId && { call_id: callId }),
    chatter: text ? ocrReadProblem(text, { header: false }) : null, write_guard: text ? checkWrittenText(text, { kind: 'ocr' }).verdict : null, wrapper,
  };
  fs.writeFileSync(path.join(OUT, `${key}.meta.json`), JSON.stringify(meta, null, 1));
  fs.rmSync(path.join(OUT, `${key}.pending.json`), { force: true });
  const unread = meta.chatter || meta.write_guard === 'truncated';
  if (!wrapper && !unread) await keepRead({ page_id: key, book_id: pre.book_id, page_number: pre.page_number, field: 'ocr', text, model: pre.model, prompt_hash: pre.reuse_key, job: JOB, meta, prompt_text: fs.readFileSync(path.join(OUT, pre.prompt_sent_file), 'utf8'), source_path: path.join(OUT, `${key}.txt`) });
  console.log(`  ${pre.page_number} ${wrapper ? `wrapper: ${wrapper}` : unread ? `not a read (${meta.chatter || 'truncated'})` : 'ok'} ${finish} ${text.length} chars`);
}

// ── batch-collect: the chunk's Batch job, once it has finished, into read files ──
if (STAGE === 'batch-collect') {
  const bf = path.join(OUT, 'batch.json');
  if (!fs.existsSync(bf)) { console.error(`${bf}: no batch to collect`); await done(2); }
  const b = JSON.parse(fs.readFileSync(bf, 'utf8'));
  if (b.collected_at) { console.log(`batch ${b.name} collected ${b.collected_at}`); await done(0); }
  let st;
  try { st = await batchState(b.name); } catch (e) { console.log(`batch ${b.name}: state unreadable (${e.message}); try again later`); await done(4); }
  if (BATCH_DEAD.includes(st.state)) {
    // Nothing was billed for a job that never ran: the placeholder is zeroed, the pages stay unread and are tried again.
    await completeBatchUsage({ type: 'ocr', mode: 'batch', model: b.model, page_count: b.keys.length, input_tokens: 0, output_tokens: 0, cost_usd: 0, status: 'failed', error_message: st.state, batch_job_id: b.name, endpoint: CORRECTOR_ENDPOINT, insertIfMissing: false }, db);
    for (const k of b.keys) fs.rmSync(path.join(OUT, `${k}.pending.json`), { force: true });
    fs.renameSync(bf, path.join(OUT, `batch-dead-${Date.now()}.json`));
    console.log(`batch ${b.name}: ${st.state}; ${b.keys.length} page(s) left unread`);
    await done(5);
  }
  if (!BATCH_DONE.includes(st.state)) { console.log(`batch ${b.name}: ${st.state} (submitted ${b.submitted_at})`); await done(4); }
  const res = await batchResults(st.job);
  let inT = 0, outT = 0, thT = 0, answered = 0;
  const missing = [];
  for (const k of b.keys) {
    const r = res.get(k);
    if (r && !r.error) { inT += r.inputTokens; outT += r.outputTokens; thT += r.thinkingTokens; }
    const preFile = path.join(OUT, `${k}.pending.json`);
    if (!r || r.error || !r.text || !fs.existsSync(preFile)) { missing.push(`${k}: ${r?.error ?? (r ? `no text (${r.finish})` : 'no answer')}`); fs.rmSync(preFile, { force: true }); continue; }
    await writeRead(JSON.parse(fs.readFileSync(preFile, 'utf8')), r.text, { calls: 1, rereads: 0, usage: [{ input_tokens: r.inputTokens, output_tokens: r.outputTokens, thinking_tokens: r.thinkingTokens, finish: r.finish }], finish: r.finish, callId: b.name });
    answered++;
  }
  // The submit-time estimate is REPLACED by the measured tokens at the batch rate (never added to it).
  const how = await completeBatchUsage({ type: 'ocr', mode: 'batch', model: b.model, page_count: b.keys.length, input_tokens: inT, output_tokens: outT, status: 'success', batch_job_id: b.name, endpoint: CORRECTOR_ENDPOINT, triggered_by: b.job }, db);
  fs.writeFileSync(bf, JSON.stringify({ ...b, collected_at: new Date().toISOString(), answered, missing, tokens: { input: inT, output: outT, thinking: thT }, usage_row: how }, null, 1));
  console.log(`batch ${b.name}: ${answered}/${b.keys.length} answered; ${inT} in / ${outT} out tokens (${thT} thinking); usage ${how}${missing.length ? `; unanswered: ${missing.slice(0, 5).join('; ')}` : ''}`);
  await done(0);
}

// ── read ──
const ENGINE = arg('engine');
const MODEL = arg('model');
const TPL = arg('correct-prompt');
const LANE = arg('lane');
const GPU_DRAFT = arg('gpu-draft');
const IMAGE_DIR = arg('image-dir');
if (!['gemini-api', 'gemini-batch'].includes(ENGINE)) { console.error('--engine must be gemini-api or gemini-batch'); await done(2); }
try { assertCorrectorModel(MODEL); } catch (e) { console.error(e.message); await done(2); }
if (!TPL || !LANE || !GPU_DRAFT || !IMAGE_DIR) { console.error('read needs --correct-prompt, --lane, --gpu-draft and --image-dir (see the header)'); await done(2); }
const ids = readPageIdsFile(arg('page-ids-file'));
fs.mkdirSync(OUT, { recursive: true });
const base = fs.readFileSync(TPL, 'utf8');
if (!base.includes('{draft}')) { console.error(`${TPL} has no {draft} slot`); await done(2); }
// The same ref cli-ocr.mjs read writes for a correction, so apply records the same prompt identity.
const ref = { id: `correct:${path.basename(TPL)}`, name: `correction prompt ${path.basename(TPL)}`, version: contentHash(base), lane: LANE };
fs.writeFileSync(path.join(OUT, 'correct-prompt-template.txt'), base);
fs.writeFileSync(path.join(OUT, 'prompt-ref.json'), JSON.stringify(ref));
const version = `${ENGINE} (no CLI)`;
const found = await db.collection('pages').find({ id: { $in: ids } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, split_from_pecha: 1, crop: 1, photo: 1, enhanced_photo: 1, photo_original: 1, 'ocr.data': 1 } }).toArray();
// Split before read (#7605).
const spreadBooks = new Map((await db.collection('books').find({ id: { $in: [...new Set(found.map((p) => p.book_id))] } }, { projection: { id: 1, needs_splitting: 1, split_completed: 1 } }).toArray()).map((b) => [b.id, b]));
const split = found.filter((p) => { const why = unsplitReadRefusal(spreadBooks.get(p.book_id), p); if (why) console.log(`  ${p.book_id} p.${p.page_number} not read: ${why}`); return !why; });
// The image-set gate (v3#466), its verdicts kept beside the reads as cli-ocr.mjs keeps them.
const setFile = path.join(OUT, 'image-set.json');
const imageSets = fs.existsSync(setFile) ? JSON.parse(fs.readFileSync(setFile, 'utf8')) : {};
for (const id of new Set(split.map((p) => p.book_id))) {
  const v = await bookImageSet(db, id, imageSets);
  const why = imageSetReadRefusal(v);
  if (why) console.log(`  ${id} not read: ${why} (${JSON.stringify(v.writers)})`);
  const wait = imageSetWaitReason(v);
  if (wait) console.log(`  ${id} not read this run: ${wait}`);
}
fs.writeFileSync(setFile, JSON.stringify(imageSets));
const imageSetOf = (p) => imageSetRecord(imageSets[p.book_id]);
const pages = split.filter((p) => !imageSetReadRefusal(imageSets[p.book_id]) && !imageSetWaitReason(imageSets[p.book_id]));
// Route C (#7263): the draft is a GPU engine's read of a page with no OCR.
const drafts = JSON.parse(fs.readFileSync(GPU_DRAFT, 'utf8'));
const eng = drafts._engine;
if (!eng?.name || !eng?.model) { console.error(`${GPU_DRAFT} has no _engine block`); await done(2); }
for (const p of pages) {
  const d = drafts[p.id];
  if (p.ocr?.data?.trim()) { console.log(`  ${p.page_number} has OCR: the GPU-draft route is for unread pages; skipped`); p.draft = null; continue; }
  if (!d?.text || d.text.replace(/[^\p{L}\p{N}]/gu, '').length < 30) { console.log(`  ${p.page_number} GPU draft under 30 word characters; skipped`); p.draft = null; continue; }
  p.draft = { data: d.text, model: `${eng.name}/${eng.model}`, gpu: { engine: eng, image_sha256: d.image_sha256, regions: d.regions, lines: d.lines } };
}
const CONCURRENCY = Math.max(1, Math.min(8, Number(arg('concurrency') || 2)));
console.log(`${pages.length} of ${ids.length} page ids found; model ${MODEL}; ${version}; thinking off (v3 #1962)`);
await recordLaneBooks(db, { lane: LANE_NAME, ...laneJob(JOB), pages });
// What a correction read records of the draft it was sent (apply checks it against the GPU draft file), as cli-ocr.mjs.
const draftMeta = (p) => ({ source: 'gpu', file: `${p.id}.draft.txt`, ...p.draft.gpu, model: p.draft.model, pipeline: null, content_hash: contentHash(p.draft.data), text_hash: contentHash(p.draft.data), updated_at: null });
const batchLines = [];

const readOne = async (p) => {
  const key = p.id;
  if (!p.draft) return;
  if (fs.existsSync(path.join(OUT, `${key}.meta.json`)) && fs.readFileSync(path.join(OUT, `${key}.txt`), 'utf8').length > 5) { console.log(`  ${p.page_number} already read`); return; }
  const local = path.join(IMAGE_DIR, `${p.id}.jpg`);
  if (!fs.existsSync(local)) { console.log(`  ${p.page_number} not in --image-dir; skipped`); return; }
  const buf = fs.readFileSync(local);
  const imageSha = createHash('sha256').update(buf).digest('hex');
  // The corrector must see the image the draft was made from, or its "the image is the authority" is about another scan.
  if (imageSha !== p.draft.gpu.image_sha256) { console.log(`  ${p.page_number} the GPU draft was made from other image bytes; skipped`); return; }
  fs.writeFileSync(path.join(OUT, `${key}.draft.txt`), p.draft.data);
  const sent = base.split('{draft}').join(p.draft.data);
  fs.writeFileSync(path.join(OUT, `${key}.prompt.txt`), sent);
  const t0 = new Date();
  const pre = {
    page_id: p.id, book_id: p.book_id, page_number: p.page_number, cli: ENGINE, cli_version: version, api: ENGINE === 'gemini-batch' ? 'batch' : 'realtime', model: MODEL,
    generation_config: correctorGenerationConfig(MODEL), endpoint: CORRECTOR_ENDPOINT, read_site: READ_SITE, started_at: t0.toISOString(),
    image_url: getPageSource(p), image_bytes: buf.length, image_sha256: imageSha, ...(imageSetOf(p) && { image_set: imageSetOf(p) }),
    prompt_sent_chars: sent.length, prompt_sent_hash: contentHash(sent), reuse_key: reuseHash({ field: 'ocr', prompt: contentHash(sent), input: imageSha, variant: `correct:${LANE}` }),
    mode: 'correct', lane: LANE, prompt_sent_file: `${key}.prompt.txt`, draft: draftMeta(p),
  };
  if (ENGINE === 'gemini-batch') {
    fs.writeFileSync(path.join(OUT, `${key}.pending.json`), JSON.stringify(pre, null, 1));
    batchLines.push({ key, book_id: p.book_id, request: correctorRequest({ model: MODEL, prompt: sent, image: buf }) });
    console.log(`  ${p.page_number} queued for the batch`);
    return;
  }
  // Realtime: a transient 429/5xx is retried; a cut, wrapped or chattering reply is read once more.
  let r = null, rereads = 0, calls = 0, transient = 0;
  const usage = [];
  for (;;) {
    try {
      r = await callGemini({ model: MODEL, prompt: sent, imageParts: [{ mimeType: 'image/jpeg', data: buf }], endpoint: CORRECTOR_ENDPOINT, type: 'ocr', maxOutputTokens: CORRECTOR_MAX_OUTPUT, bookId: p.book_id, pageIds: [p.id], promptVersion: ref.version, triggeredBy: JOB });
    } catch (e) {
      if (/Gemini (429|5\d\d)/.test(e.message) && transient++ < 6) { await new Promise((ok) => setTimeout(ok, 5000 * transient)); continue; }
      console.log(`  ${p.page_number} API error, left unread: ${String(e.message).slice(0, 200)}`);
      return;
    }
    calls++; usage.push({ input_tokens: r.inputTokens, output_tokens: r.outputTokens, thinking_tokens: r.thinkingTokens, finish: r.finishReason });
    const u = unwrapRead(r.text);
    if ((u.problem || ocrReadProblem(u.text, { header: false }) || checkWrittenText(u.text, { kind: 'ocr' }).verdict === 'truncated') && rereads === 0) { rereads++; continue; }
    break;
  }
  await writeRead(pre, r.text, { calls, rereads, usage, finish: r.finishReason });
};

const queue = [...pages];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length) await readOne(queue.shift()); }));
if (ENGINE === 'gemini-batch' && batchLines.length) {
  // One Batch job for the chunk, priced at submit so every ceiling sees it while it runs (spend-controls mode 4).
  const est = estimateBatchCostUsd({ type: 'ocr', model: MODEL, pageCount: batchLines.length });
  let job;
  try { job = await submitBatch({ model: MODEL, lines: batchLines.map(({ key, request }) => ({ key, request })), displayName: `${LANE}-${JOB}-${Date.now()}`.slice(0, 120) }); }
  catch (e) { console.error(`batch submit failed: ${e.message}; the pages stay unread`); for (const l of batchLines) fs.rmSync(path.join(OUT, `${l.key}.pending.json`), { force: true }); await done(1); }
  const books = [...new Set(batchLines.map((l) => l.book_id))];
  await logUsage({ type: 'ocr', mode: 'batch', model: MODEL, book_id: books.length === 1 ? books[0] : null, page_ids: batchLines.map((l) => l.key), input_tokens: 0, output_tokens: 0, cost_usd: est, status: 'submitted', batch_job_id: job.name, endpoint: CORRECTOR_ENDPOINT, triggered_by: JOB, prompt_version: ref.version }, db);
  fs.writeFileSync(path.join(OUT, 'batch.json'), JSON.stringify({ name: job.name, file: job.file, model: MODEL, lane: LANE, job: JOB, keys: batchLines.map((l) => l.key), books, est_usd: est, submitted_at: new Date().toISOString() }, null, 1));
  console.log(`batch ${job.name}: ${batchLines.length} page(s) submitted, estimated $${est.toFixed(4)}`);
}
await done(0);
