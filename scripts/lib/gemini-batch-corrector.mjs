/**
 * PRIOR ART: scripts/batch/bulk-reocr-local.mjs (uploadBatchFile / createBatchJob: the Batch-API OCR path by hand; a
 * script with top-level side effects, so it cannot be imported, and it writes pages through batch-collector.mjs, not
 * through cli-ocr.mjs apply's guards) and scripts/workers/batch-collector.mjs (extractResults: collects the pipeline's
 * batch_jobs rows and writes the pages itself). scripts/lib/gemini-script-client.mjs is the realtime door; this file
 * is its Batch twin for one request a page, used by the GPU-draft correction lanes (v3 #1962).
 *
 * gemini-batch-corrector: the paid Gemini API as the corrector of a GPU draft (v3 #1962, after #1915 round 2: on 60
 * random pages gemini-3.1-flash-lite behind the lane's guards wrote 42, and a blind Opus judge accepted all 42).
 *
 *   CORRECTOR_MODELS        the one model allowed here (flash-lite); anything else throws before a call
 *   correctorRequest(...)   the generateContent body for one page: the correction prompt, the page image inline,
 *                           temperature 0, thinking off (noThinkingConfig, as #1915 ran), output cap 16,000
 *   submitBatch(...)        JSONL of {key, request} lines → Files API → batchGenerateContent; returns the job name
 *   batchState(name)        JOB_STATE_* (the REST BATCH_STATE_* spellings folded to the SDK's)
 *   batchResults(name)      Map key → { text, finish, inputTokens, outputTokens, thinkingTokens } | { error }
 *
 * Metering is the caller's (scripts/batch/gpu-draft-api-correct.mjs): a placeholder row priced at submit with estimateBatchCostUsd, replaced by
 * the measured tokens at collect (completeBatchUsage), as spend-controls.md failure mode 4 requires.
 */
import { noThinkingConfig } from './model-pricing.mjs';
// usage-ok: metered by its one caller, scripts/batch/gpu-draft-api-correct.mjs: a placeholder row priced at submit (logUsage, estimateBatchCostUsd) replaced by the measured tokens at collect (completeBatchUsage)

export const CORRECTOR_MODELS = Object.freeze(['gemini-3.1-flash-lite']);
export const CORRECTOR_MAX_OUTPUT = 16000;
// Every paid corrector call and batch is metered under this endpoint: the lanes' spend envelope counts exactly it.
export const CORRECTOR_ENDPOINT = 'scripts/batch/gpu-draft-api-correct.mjs';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const UPLOAD = 'https://generativelanguage.googleapis.com/upload/v1beta/files';

export function assertCorrectorModel(model) {
  if (!CORRECTOR_MODELS.includes(model)) throw new Error(`gemini-batch-corrector: ${model} is not a corrector model (${CORRECTOR_MODELS.join(', ')} only, v3 #1962)`);
}

function apiKey() {
  const key = process.env.GEMINI_API_KEY_TIER3 || process.env.GEMINI_API_KEY_2 || process.env.GEMINI_API_KEY;
  if (!key) throw new Error('gemini-batch-corrector: no GEMINI_API_KEY in env');
  return key;
}

/** The generation settings every corrector request is sent with (recorded in each page's provenance). */
export function correctorGenerationConfig(model) {
  assertCorrectorModel(model);
  const think = noThinkingConfig(model);
  return { temperature: 0, maxOutputTokens: CORRECTOR_MAX_OUTPUT, ...(think && { thinkingConfig: think }) };
}

/** One page's request body: the prompt text, then the page image inline (as #1915 sent it). */
export function correctorRequest({ model, prompt, image }) {
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: Buffer.from(image).toString('base64') } }] }],
    generationConfig: correctorGenerationConfig(model),
  };
}

/** The text, finish reason and billed tokens of one generateContent response (thinking counted as output, as Google bills). */
export function readResponse(resp) {
  const parts = resp?.candidates?.[0]?.content?.parts || [];
  const u = resp?.usageMetadata || {};
  return {
    text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(''),
    finish: resp?.candidates?.[0]?.finishReason || (resp?.promptFeedback?.blockReason ? `blocked:${resp.promptFeedback.blockReason}` : 'unknown'),
    inputTokens: u.promptTokenCount || 0,
    outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
    thinkingTokens: u.thoughtsTokenCount || 0,
  };
}

async function uploadJsonl(body, displayName) {
  const key = apiKey();
  const start = await fetch(`${UPLOAD}?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(Buffer.byteLength(body)), 'X-Goog-Upload-Header-Content-Type': 'application/jsonl' },
    body: JSON.stringify({ file: { display_name: displayName } }),
  });
  if (!start.ok) throw new Error(`upload start ${start.status}: ${(await start.text()).slice(0, 300)}`);
  const url = start.headers.get('x-goog-upload-url');
  if (!url) throw new Error('upload start returned no upload URL');
  let last;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/jsonl', 'X-Goog-Upload-Command': 'upload, finalize', 'X-Goog-Upload-Offset': '0' }, body });
      if (put.ok) { const j = await put.json(); if (j.file?.name) return j.file.name; last = `no file name in ${JSON.stringify(j).slice(0, 200)}`; }
      else last = `upload ${put.status}: ${(await put.text()).slice(0, 300)}`;
    } catch (e) { last = e.message; }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 30_000));
  }
  throw new Error(`upload failed: ${last}`);
}

/** Submit one batch: lines = [{ key, request }]. Returns { name, file }. */
export async function submitBatch({ model, lines, displayName }) {
  assertCorrectorModel(model);
  if (!lines.length) throw new Error('submitBatch: no lines');
  const file = await uploadJsonl(lines.map((l) => JSON.stringify(l)).join('\n') + '\n', displayName);
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${BASE}/models/${model}:batchGenerateContent?key=${apiKey()}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch: { display_name: displayName, input_config: { file_name: file } } }),
    });
    if (r.ok) { const j = await r.json(); return { name: j.name, file }; }
    const t = await r.text();
    if ((r.status === 429 || r.status >= 500) && attempt < 2) { await new Promise((ok) => setTimeout(ok, 60_000 * (attempt + 1))); continue; }
    throw new Error(`batch create ${r.status}: ${t.slice(0, 300)}`);
  }
  throw new Error('batch create: retries spent');
}

async function getBatch(name) {
  const r = await fetch(`${BASE}/${name}?key=${apiKey()}`);
  if (!r.ok) throw new Error(`batch get ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const foldState = (s) => String(s || 'UNKNOWN').replace(/^BATCH_STATE_/, 'JOB_STATE_');
export const BATCH_DONE = Object.freeze(['JOB_STATE_SUCCEEDED']);
export const BATCH_DEAD = Object.freeze(['JOB_STATE_FAILED', 'JOB_STATE_CANCELLED', 'JOB_STATE_EXPIRED']);

/** { state, job } — state JOB_STATE_PENDING | RUNNING | SUCCEEDED | FAILED | CANCELLED | EXPIRED. */
export async function batchState(name) {
  const job = await getBatch(name);
  return { state: foldState(job.metadata?.state ?? job.state), job };
}

/** Map key → readResponse(...) or { error } for a succeeded job. */
export async function batchResults(job) {
  const fileName = job.response?.responsesFile ?? job.metadata?.output?.responsesFile ?? job.dest?.fileName ?? job.dest?.file_name;
  let rows;
  if (fileName) {
    const r = await fetch(`${BASE}/${fileName}:download?alt=media&key=${apiKey()}`);
    if (!r.ok) throw new Error(`results download ${r.status}: ${(await r.text()).slice(0, 300)}`);
    rows = (await r.text()).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  } else {
    rows = job.response?.inlinedResponses?.inlinedResponses ?? job.dest?.inlinedResponses ?? [];
  }
  const out = new Map();
  for (const row of rows) {
    const key = row.key ?? row.metadata?.key;
    if (!key) continue;
    out.set(key, row.error ? { error: JSON.stringify(row.error).slice(0, 300) } : readResponse(row.response));
  }
  return out;
}
