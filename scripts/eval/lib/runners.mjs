/**
 * QA-Eval Model Runners
 *
 * Unified execution wrappers for Gemini and Claude models.
 * Handles key rotation, cost tracking, and normalizes output.
 */

import Anthropic from '@anthropic-ai/sdk';
import { logUsage } from '../../workers/lib/supabase-usage-logger.mjs';
import { execFileSync } from 'child_process';
// Prices come from the one shared table — this file used to carry its own copy,
// which is how `gemini-3.1-flash-lite` ended up costed 3.3x apart across lanes.
import { priceFor, noThinkingConfig } from '../../lib/model-pricing.mjs';


function calcCost(model, inputTokens, outputTokens) {
  const p = priceFor(model);
  return (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output;
}

// Mistral OCR is priced per page, not per token. OCR 4 (what -latest points
// at) is $4 / 1000 pages per mistral.ai/pricing, verified 2026-07-19.
const MISTRAL_OCR_USD_PER_PAGE = 0.004;

export function estimateCost(model, runsPerPage, sampleSize) {
  const calls = runsPerPage * sampleSize;
  if (isMistralOcrModel(resolveModel(model))) {
    return { calls, estimatedUsd: calls * MISTRAL_OCR_USD_PER_PAGE };
  }
  const p = priceFor(model);
  // Rough estimate: ~1500 input tokens (image), ~2000 output tokens per OCR call
  const inputPerCall = 1500;
  const outputPerCall = 2000;
  return {
    calls,
    estimatedUsd: calls * calcCost(model, inputPerCall, outputPerCall),
  };
}

// ── Gemini API key rotation ────────────────────────────────────────

let geminiKeys = [];
let geminiKeyIndex = 0;
const keyCooldowns = new Map(); // key → cooldown expiry timestamp

function loadGeminiKeys() {
  if (geminiKeys.length > 0) return;
  const keys = new Set();
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('GEMINI_API_KEY') && v) keys.add(v);
  }
  geminiKeys = [...keys];
  if (geminiKeys.length === 0) throw new Error('No GEMINI_API_KEY* env vars set');
}

function getNextGeminiKey() {
  loadGeminiKeys();
  const now = Date.now();
  // Try each key, skip those in cooldown
  for (let i = 0; i < geminiKeys.length; i++) {
    const idx = (geminiKeyIndex + i) % geminiKeys.length;
    const key = geminiKeys[idx];
    const cooldown = keyCooldowns.get(key);
    if (!cooldown || now > cooldown) {
      geminiKeyIndex = (idx + 1) % geminiKeys.length;
      return key;
    }
  }
  // All keys in cooldown — use the one that expires soonest
  geminiKeyIndex = (geminiKeyIndex + 1) % geminiKeys.length;
  return geminiKeys[geminiKeyIndex];
}

function reportGeminiRateLimit(key) {
  keyCooldowns.set(key, Date.now() + 60_000);
}

// ── Anthropic client (lazy init) ───────────────────────────────────

let anthropicClient = null;

function getAnthropic() {
  if (!anthropicClient) {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error('ANTHROPIC_API_KEY not set');
    anthropicClient = new Anthropic({ apiKey: key });
  }
  return anthropicClient;
}

// ── Run Gemini ─────────────────────────────────────────────────────

/**
 * `imageBuffer` may be a single Buffer or an ARRAY of Buffers. An array sends
 * several page images in one request, in order, after the prompt — used by the
 * page-grouping arm of the prompt ablation (#3444), since production OCR sends
 * one image per call and therefore has no cross-page context at all.
 */
export async function runGemini(model, imageBuffer, prompt, opts = {}) {
  const { temperature = 0, maxTokens = 8000, thinking = false, mediaResolution, thinkingBudget } = opts;
  const apiKey = getNextGeminiKey();
  const buffers = Array.isArray(imageBuffer) ? imageBuffer : [imageBuffer];

  const genConfig = { temperature, maxOutputTokens: maxTokens };
  if (mediaResolution) {
    const resMap = { low: 'MEDIA_RESOLUTION_LOW', medium: 'MEDIA_RESOLUTION_MEDIUM', high: 'MEDIA_RESOLUTION_HIGH' };
    genConfig.mediaResolution = resMap[mediaResolution] || mediaResolution;
  }

  const body = {
    contents: [{
      parts: [
        { text: prompt },
        ...buffers.map(b => ({ inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } })),
      ],
    }],
    generationConfig: genConfig,
  };

  if (thinking) {
    // Gemini 3.x uses thinkingLevel; 2.5 uses thinkingBudget
    const isGemini3 = model.includes('gemini-3');
    body.generationConfig.thinkingConfig = isGemini3
      ? { thinkingLevel: 'HIGH' }
      : { thinkingBudget: 8192 };
  } else if (typeof thinkingBudget === 'number') {
    body.generationConfig.thinkingConfig = { thinkingBudget };
  } else if (thinkingBudget !== 'model-default' && noThinkingConfig(model)) {
    // `thinking: false` used to send NO thinkingConfig, which on Gemini 2.5+/3.x means thinking
    // ON, billed at the output rate — an arm labelled "no thinking" that thought (#4581, #4599).
    // Production runs a zero budget, so an eval that means to predict production must too.
    // To reproduce a pre-2026-09-21 run exactly, pass `thinkingBudget: 'model-default'`.
    body.generationConfig.thinkingConfig = noThinkingConfig(model);
  }

  const start = Date.now();
  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );

  if (resp.status === 429) {
    reportGeminiRateLimit(apiKey);
    throw new Error(`Rate limited on Gemini key (${apiKey.slice(0, 8)}...)`);
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const durationMs = Date.now() - start;

  // Thinking models return multiple parts: thought + text
  const parts = data.candidates?.[0]?.content?.parts || [];
  const textParts = parts.filter(p => p.text && !p.thought);
  const thoughtParts = parts.filter(p => p.thought);
  const text = textParts.map(p => p.text).join('') || parts[0]?.text || '';

  const usage = data.usageMetadata || {};
  const inputTokens = usage.promptTokenCount || 0;
  const outputTokens = usage.candidatesTokenCount || 0;
  const thinkingTokens = usage.thoughtsTokenCount || 0;

  // Every eval harness in scripts/eval reaches Gemini through this one function,
  // and until 2026-09-14 none of that spend reached a usage store (#4599). Paid
  // evals run on Hetzner, where the Supabase key is present, so they now land in
  // the same attribution table as the pipeline. The label says which harness:
  // pass `opts.endpoint`; unlabelled calls still record, as `eval/runner`.
  await logUsage({
    type: opts.usageType || 'other',
    mode: 'realtime',
    model,
    input_tokens: inputTokens,
    // Billed output = visible + reasoning. The eval tables keep the two apart
    // (outputTokens / thinkingTokens below); the MONEY never did, which is how
    // `costUsd` understated every thinking-on arm.
    output_tokens: outputTokens + thinkingTokens,
    status: 'success',
    duration_ms: durationMs,
    endpoint: opts.endpoint || 'eval/runner',
    triggered_by: 'manual',
  }).catch(() => {});

  return {
    servedModel: data.modelVersion ?? null,
    text,
    model,
    inputTokens,
    outputTokens,
    thinkingTokens,
    costUsd: calcCost(model, inputTokens, outputTokens + thinkingTokens),
    durationMs,
    finishReason: data.candidates?.[0]?.finishReason || 'unknown',
    ...(thinking && thoughtParts.length > 0 && { thoughtText: thoughtParts.map(p => p.thought || p.text).join('') }),
  };
}

// ── Run Claude ─────────────────────────────────────────────────────

// Fable 5 / Opus 4.7+ / Sonnet 5 reject sampling params (400) and have thinking
// always-on or adaptive — the temperature knob only exists on older models.
const NO_SAMPLING_RE = /claude-(fable|mythos)-|claude-opus-4-[78]|claude-opus-5|claude-sonnet-5/;

// Thinking on the 5.5 models (#6011): Opus 5.5 cannot disable thinking (a disabled config is a 400), so an
// OCR arm runs it at effort `low` and meters the thinking it bills; Sonnet 5.5 turns it off with
// `between_tools`. opts.effort overrides. No refusal fallback is ever requested: a fallback would let
// another model answer, and the arm would no longer be the model it is named after.
function claudeThinkingParams(model, opts) {
  if (/^claude-opus-5-5/.test(model)) return { output_config: { effort: opts.effort || 'low' } };
  if (/^claude-sonnet-5-5/.test(model)) return opts.effort ? { output_config: { effort: opts.effort } } : { thinking: { type: 'between_tools' } };
  return {};
}

// Claude through OpenRouter (CLAUDE_ROUTE=openrouter), for a box whose ANTHROPIC_API_KEY is unusable.
// Same model, provider pinned to Anthropic with no provider fallback; OpenRouter's billed usage.cost wins.
const OPENROUTER_CLAUDE = { 'claude-opus-5-5': 'anthropic/claude-opus-5.5', 'claude-sonnet-5-5': 'anthropic/claude-sonnet-5.5' };
async function runClaudeOpenRouter(model, imageBuffer, prompt, opts = {}) {
  const { maxTokens = 8000 } = opts;
  const orModel = OPENROUTER_CLAUDE[model];
  if (!orModel) throw new Error(`no OpenRouter id for ${model}`);
  if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY not set');
  // OpenRouter refuses to disable reasoning on either 5.5 model ("Reasoning is mandatory for this endpoint",
  // 2026-10-06), so both run adaptive thinking at effort `low` there; the thinking tokens are metered.
  const reasoning = { effort: opts.effort || 'low' };
  const start = Date.now();
  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({
      model: orModel, max_tokens: maxTokens, reasoning, usage: { include: true },
      provider: { order: ['anthropic'], allow_fallbacks: false },
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBuffer.toString('base64')}` } }] }],
    }),
  });
  if (!resp.ok) throw new Error(`OpenRouter ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const data = await resp.json();
  if (data.error) throw new Error(`OpenRouter error: ${JSON.stringify(data.error).slice(0, 200)}`);
  const ch = data.choices?.[0] || {};
  const u = data.usage || {};
  const inputTokens = u.prompt_tokens || 0, outputTokens = u.completion_tokens || 0;
  const native = ch.native_finish_reason || ch.finish_reason || 'unknown';
  return {
    servedModel: data.model ?? null,
    servedProvider: data.provider ?? null,
    text: ch.message?.content || '', model, inputTokens, outputTokens,
    thinkingTokens: u.completion_tokens_details?.reasoning_tokens || 0,
    costUsd: typeof u.cost === 'number' ? u.cost : calcCost(model, inputTokens, outputTokens),
    durationMs: Date.now() - start,
    finishReason: native === 'refusal' || ch.finish_reason === 'content_filter' ? 'refusal' : native,
    route: `openrouter:${data.provider || 'anthropic'}`,
  };
}

// Any other OpenRouter vision model, named `openrouter/<vendor>/<id>` (#6011 pennies test). Reasoning is asked OFF
// (`reasoning: { enabled: false }`) unless opts.effort is given; whether the endpoint honoured that is visible in
// thinkingTokens and in the `reasoning` field each result carries. opts.provider pins one endpoint with no fallback
// (endpoints of one model differ in price, quantisation and image resizing); OpenRouter's billed usage.cost wins.
export function isOpenRouterModel(model) {
  return model.startsWith('openrouter/');
}
async function runOpenRouterVision(model, imageBuffer, prompt, opts = {}) {
  const { maxTokens = 8000, temperature = 0 } = opts;
  if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY not set');
  const reasoning = opts.effort ? { effort: opts.effort } : { enabled: false };
  const start = Date.now();
  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({
      model: model.slice('openrouter/'.length), max_tokens: maxTokens, temperature, reasoning, usage: { include: true },
      ...(opts.provider ? { provider: { order: [opts.provider], allow_fallbacks: false } } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBuffer.toString('base64')}` } }] }],
    }),
  });
  if (!resp.ok) throw new Error(`OpenRouter ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  const data = await resp.json();
  if (data.error) throw new Error(`OpenRouter error: ${JSON.stringify(data.error).slice(0, 200)}`);
  const ch = data.choices?.[0] || {};
  const u = data.usage || {};
  const native = ch.native_finish_reason || ch.finish_reason || 'unknown';
  return {
    servedModel: data.model ?? null,
    servedProvider: data.provider ?? null,
    text: ch.message?.content || '', model, inputTokens: u.prompt_tokens || 0, outputTokens: u.completion_tokens || 0,
    thinkingTokens: u.completion_tokens_details?.reasoning_tokens || 0,
    costUsd: typeof u.cost === 'number' ? u.cost : 0,
    durationMs: Date.now() - start,
    finishReason: native === 'refusal' || ch.finish_reason === 'content_filter' ? 'refusal' : native,
    route: `openrouter:${data.provider || 'unknown'}`, reasoning, temperature,
  };
}

export async function runClaude(model, imageBuffer, prompt, opts = {}) {
  const { temperature = 0, maxTokens = 8000 } = opts;
  if (process.env.CLAUDE_ROUTE === 'openrouter') return runClaudeOpenRouter(model, imageBuffer, prompt, opts);
  const client = getAnthropic();
  const b64 = imageBuffer.toString('base64');

  const start = Date.now();
  const resp = await client.messages.create({
    model,
    max_tokens: maxTokens,
    ...(NO_SAMPLING_RE.test(model) ? {} : { temperature }),
    ...claudeThinkingParams(model, opts),
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
      ],
    }],
  });

  const durationMs = Date.now() - start;
  // Thinking-capable models may lead with a thinking block — take the text blocks.
  const text = resp.content.filter(b => b.type === 'text').map(b => b.text).join('') || '';
  const inputTokens = resp.usage?.input_tokens || 0;
  const outputTokens = resp.usage?.output_tokens || 0;

  return {
    servedModel: resp.model ?? null,
    text,
    model,
    inputTokens,
    outputTokens,
    costUsd: calcCost(model, inputTokens, outputTokens),
    durationMs,
    finishReason: resp.stop_reason || 'unknown',
  };
}

// ── Run Mistral OCR ────────────────────────────────────────────────

// Dedicated document-OCR endpoint, not a chat model: the prompt is ignored,
// there are no sampling knobs, and output is markdown per page.
function getMistralKey() {
  const key = process.env.MISTRAL_API_KEY;
  if (!key) throw new Error('MISTRAL_API_KEY not set');
  return key;
}

export async function runMistralOcr(model, imageBuffer, _prompt, _opts = {}) {
  const key = getMistralKey();
  const b64 = imageBuffer.toString('base64');

  const start = Date.now();
  const resp = await fetch('https://api.mistral.ai/v1/ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      document: { type: 'image_url', image_url: `data:image/jpeg;base64,${b64}` },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Mistral OCR ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const durationMs = Date.now() - start;
  const text = (data.pages || []).map(p => p.markdown || '').join('\n\n');
  const pagesProcessed = data.usage_info?.pages_processed ?? (data.pages?.length || 1);

  return {
    servedModel: data.model ?? null,
    text,
    model,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: pagesProcessed * MISTRAL_OCR_USD_PER_PAGE,
    durationMs,
    // The OCR endpoint has no refusal: an empty page is empty (#6011 prereg), not a refusal.
    finishReason: text.trim() ? 'stop' : 'empty',
  };
}

// ── Run Mistral chat (vision) ──────────────────────────────────────

// mistral-medium / mistral-small vision models via chat completions — these
// DO take our OCR prompt, so they compare apples-to-apples with Gemini/Claude
// (unlike the dedicated OCR endpoint above, which ignores the prompt and has
// no <language>/<page-type> tag contract).
export async function runMistralChat(model, imageBuffer, prompt, opts = {}) {
  const { temperature = 0, maxTokens = 8000 } = opts;
  const b64 = imageBuffer.toString('base64');

  const start = Date.now();
  const resp = await fetch('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getMistralKey()}` },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: `data:image/jpeg;base64,${b64}` },
        ],
      }],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Mistral ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const durationMs = Date.now() - start;
  const text = data.choices?.[0]?.message?.content || '';
  const inputTokens = data.usage?.prompt_tokens || 0;
  const outputTokens = data.usage?.completion_tokens || 0;

  return {
    servedModel: data.model ?? null,
    text,
    model,
    inputTokens,
    outputTokens,
    costUsd: calcCost(model, inputTokens, outputTokens),
    durationMs,
    finishReason: data.choices?.[0]?.finish_reason || 'unknown',
  };
}

// ── Run via MuleRouter (OpenAI-compatible multi-provider router) ───

// Routes Qwen/DeepSeek/GLM/Kimi/Grok/GPT models through api.mulerouter.ai.
// Needs MULEROUTER_API_KEY (kept in secret-lover, global scope — not in
// .env.production.local). Usage tokens come back OpenAI-style; cost falls
// back to PRICING.default until per-model router prices are confirmed.
const MULE_MODEL_RE = /^(qwen|deepseek|glm|kimi|grok|gpt)-?/;

export function isMuleModel(model) {
  return MULE_MODEL_RE.test(model);
}

export async function runMuleRouter(model, imageBuffer, prompt, opts = {}) {
  const key = process.env.MULEROUTER_API_KEY;
  if (!key) throw new Error('MULEROUTER_API_KEY not set');
  const { temperature = 0, maxTokens = 8000 } = opts;
  const b64 = imageBuffer.toString('base64');

  const start = Date.now();
  // NB: the documented /v1/chat/completions alias 404s on the current
  // deployment — only the vendor-scoped path works (all models, all vendors).
  const resp = await fetch('https://api.mulerouter.ai/vendors/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
        ],
      }],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`MuleRouter ${resp.status}: ${errText.slice(0, 200)}`);
  }

  const data = await resp.json();
  const durationMs = Date.now() - start;
  const text = data.choices?.[0]?.message?.content || '';
  const inputTokens = data.usage?.prompt_tokens || 0;
  const outputTokens = data.usage?.completion_tokens || 0;

  return {
    servedModel: data.model ?? null,
    text,
    model,
    inputTokens,
    outputTokens,
    costUsd: calcCost(model, inputTokens, outputTokens),
    durationMs,
    finishReason: data.choices?.[0]?.finish_reason || 'unknown',
  };
}

// ── Run via Scaleway Generative APIs ───────────────────────────────

// OpenAI-compatible serverless inference (EU-hosted). Model IDs are prefixed
// `scw:` to disambiguate from the same open models served elsewhere (e.g.
// gemma-3-27b-it exists on both Google's API and Scaleway); the prefix is
// kept in the recorded model name so observations distinguish the serving
// provider. Needs SCALEWAY_SECRET_KEY (secret-lover, makemode project).
export function isScalewayModel(model) {
  return model.startsWith('scw:');
}

export async function runScaleway(model, imageBuffer, prompt, opts = {}) {
  const key = process.env.SCALEWAY_SECRET_KEY;
  if (!key) throw new Error('SCALEWAY_SECRET_KEY not set');
  // Scaleway hard-caps max_completion_tokens at 8192 (400s above it).
  const { temperature = 0 } = opts;
  const maxTokens = Math.min(opts.maxTokens ?? 8000, 8192);
  // Scaleway 400s on large base64 data URIs — pass the remote source URL
  // when available (absent only on width-resized arms, which stay inline).
  const image = opts.imageUrl || `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;

  const start = Date.now();
  const resp = await fetch('https://api.scaleway.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: model.slice(4),
      temperature,
      max_tokens: maxTokens,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: image } },
        ],
      }],
    }),
  });
  if (!resp.ok) throw new Error(`Scaleway ${resp.status}: ${(await resp.text()).slice(0, 200)}`);

  const data = await resp.json();
  const durationMs = Date.now() - start;
  const text = data.choices?.[0]?.message?.content || '';
  const inputTokens = data.usage?.prompt_tokens || 0;
  const outputTokens = data.usage?.completion_tokens || 0;

  return {
    servedModel: data.model ?? null,
    text,
    model,
    inputTokens,
    outputTokens,
    costUsd: calcCost(model, inputTokens, outputTokens),
    durationMs,
    finishReason: data.choices?.[0]?.finish_reason || 'unknown',
  };
}

// ── Run DeepSeek-OCR via Replicate ─────────────────────────────────

// Community cog port (lucataco/deepseek-ocr) of DeepSeek-OCR — a dedicated
// OCR model like Mistral-OCR: the prompt is ignored. Billed per GPU-second,
// so costUsd is estimated from wall time. Prefers opts.imageUrl (full-res
// source) over uploading the buffer as a data URI.
const REPLICATE_DEEPSEEK_OCR_VERSION = 'cb3b474fbfc56b1664c8c7841550bccecbe7b74c30e45ce938ffca1180b4dff5';
const REPLICATE_L40S_USD_PER_SEC = 0.000975;

export function isReplicateOcrModel(model) {
  return model === 'deepseek-ocr-replicate';
}

export async function runReplicateDeepSeekOcr(_model, imageBuffer, _prompt, opts = {}) {
  const key = process.env.REPLICATE_API_TOKEN;
  if (!key) throw new Error('REPLICATE_API_TOKEN not set');
  const image = opts.imageUrl || `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;

  const start = Date.now();
  const resp = await fetch('https://api.replicate.com/v1/predictions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, Prefer: 'wait=60' },
    body: JSON.stringify({
      version: REPLICATE_DEEPSEEK_OCR_VERSION,
      input: { image, task_type: 'Free OCR', resolution_size: 'Gundam (Recommended)' },
    }),
  });
  if (!resp.ok) throw new Error(`Replicate ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  let pred = await resp.json();

  // Cold starts overrun the sync wait — poll until terminal.
  const deadline = Date.now() + 8 * 60 * 1000;
  while (!['succeeded', 'failed', 'canceled'].includes(pred.status)) {
    if (Date.now() > deadline) throw new Error(`Replicate prediction ${pred.id} timed out (${pred.status})`);
    await new Promise(r => setTimeout(r, 3000));
    const poll = await fetch(`https://api.replicate.com/v1/predictions/${pred.id}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    pred = await poll.json();
  }
  if (pred.status !== 'succeeded') throw new Error(`Replicate ${pred.status}: ${String(pred.error).slice(0, 200)}`);

  const durationMs = Date.now() - start;
  const text = Array.isArray(pred.output) ? pred.output.join('') : (pred.output || '');
  const predictSec = pred.metrics?.predict_time ?? durationMs / 1000;

  return {
    text,
    model: 'deepseek-ocr-replicate',
    inputTokens: 0,
    outputTokens: 0,
    costUsd: predictSec * REPLICATE_L40S_USD_PER_SEC,
    durationMs,
    finishReason: text.trim() ? 'stop' : 'refusal',
  };
}

// ── Unified runner ─────────────────────────────────────────────────

const MODEL_ALIASES = {
  'flash': 'gemini-3-flash-preview',
  'flash-lite': 'gemini-3.1-flash-lite',
  'lite': 'gemini-3.1-flash-lite',
  'lite35': 'gemini-3.5-flash-lite',
  'flash36': 'gemini-3.6-flash',
  'pro': 'gemini-3.1-pro-preview',
  'fable': 'claude-fable-5',
  'opus48': 'claude-opus-4-8',
  'sonnet5': 'claude-sonnet-5',
  'opus': 'claude-opus-4-6',
  'sonnet': 'claude-sonnet-4-6',
  'haiku': 'claude-haiku-4-5-20251001',
  'mistral-ocr': 'mistral-ocr-latest',
  'mistral': 'mistral-medium-latest',
  'mistral-medium': 'mistral-medium-latest',
  'mistral-small': 'mistral-small-latest',
};

export function resolveModel(nameOrAlias) {
  return MODEL_ALIASES[nameOrAlias] || nameOrAlias;
}

export function isClaudeModel(model) {
  return model.startsWith('claude-');
}

export function isMistralOcrModel(model) {
  return model.startsWith('mistral-ocr');
}

export function isMistralModel(model) {
  return model.startsWith('mistral-') || model.startsWith('pixtral-');
}

export async function runModel(model, imageBuffer, prompt, opts = {}) {
  const resolved = resolveModel(model);
  if (isClaudeModel(resolved)) return runClaude(resolved, imageBuffer, prompt, opts);
  if (isOpenRouterModel(resolved)) return runOpenRouterVision(resolved, imageBuffer, prompt, opts);
  if (isGoogleVisionModel(resolved)) return runGoogleVision(Array.isArray(imageBuffer) ? imageBuffer[0] : imageBuffer, opts);
  if (isMistralOcrModel(resolved)) return runMistralOcr(resolved, imageBuffer, prompt, opts);
  if (isMistralModel(resolved)) return runMistralChat(resolved, imageBuffer, prompt, opts);
  if (isReplicateOcrModel(resolved)) return runReplicateDeepSeekOcr(resolved, imageBuffer, prompt, opts);
  if (isScalewayModel(resolved)) return runScaleway(resolved, imageBuffer, prompt, opts);
  if (isMuleModel(resolved)) return runMuleRouter(resolved, imageBuffer, prompt, opts);
  return runGemini(resolved, imageBuffer, prompt, opts);
}

// ── Google Cloud Vision (classical OCR, non-generative) ───────────
//
// DOCUMENT_TEXT_DETECTION over the REST endpoint. This is NOT a language model:
// it cannot recite, so it is a non-generative comparator for the memorization-
// subsidy design (see tesseract-baseline.mjs) and a candidate budget lane at
// $1.50/1K pages. Unlike every VLM runner here it returns a CONFIDENCE (per
// block) and the engine's own language detection.
//
// Auth, in order: GOOGLE_VISION_API_KEY (an API key restricted to Vision), else
// GOOGLE_CLOUD_ACCESS_TOKEN, else `gcloud auth print-access-token` (cached for
// the process). Token auth needs GOOGLE_CLOUD_PROJECT for billing attribution
// (x-goog-user-project). Never write a key into this file.
//
// Billing unit: one image = one unit (first 1,000 units/month free, then $1.50/1K).
let _gcloudToken = null;
function getGoogleAccessToken() {
  if (process.env.GOOGLE_CLOUD_ACCESS_TOKEN) return process.env.GOOGLE_CLOUD_ACCESS_TOKEN;
  if (_gcloudToken) return _gcloudToken;
  _gcloudToken = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim();
  return _gcloudToken;
}

export function isGoogleVisionModel(model) {
  return model === 'google-vision' || model.startsWith('google-vision@');
}

/**
 * @param {Buffer} imageBuffer  JPEG/PNG bytes (Vision sniffs the type)
 * @param {{languageHints?: string[], feature?: 'DOCUMENT_TEXT_DETECTION'|'TEXT_DETECTION', timeoutMs?: number}} opts
 * @returns {{text, detectedLanguages, blockConfidences, meanConfidence, minConfidence,
 *            blocks, pages, elapsed, units, cost, error}}
 */
export async function runGoogleVision(imageBuffer, opts = {}) {
  const { languageHints = [], feature = 'DOCUMENT_TEXT_DETECTION', timeoutMs = 60000 } = opts;
  const req = {
    image: { content: imageBuffer.toString('base64') },
    features: [{ type: feature }],
  };
  if (languageHints.length) req.imageContext = { languageHints };

  const headers = { 'Content-Type': 'application/json' };
  let url = 'https://vision.googleapis.com/v1/images:annotate';
  if (process.env.GOOGLE_VISION_API_KEY) {
    url += `?key=${process.env.GOOGLE_VISION_API_KEY}`;
  } else {
    headers.Authorization = `Bearer ${getGoogleAccessToken()}`;
    if (process.env.GOOGLE_CLOUD_PROJECT) headers['x-goog-user-project'] = process.env.GOOGLE_CLOUD_PROJECT;
  }

  const start = Date.now();
  const resp = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify({ requests: [req] }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const elapsed = Date.now() - start;
  if (resp.status === 401 && !process.env.GOOGLE_VISION_API_KEY && !opts._retried) {
    // gcloud access tokens live ~1h; a run longer than that sees 401 on the cached
    // token (measured: 91 rows of a 2h sweep). Refresh once and retry.
    _gcloudToken = null;
    return runGoogleVision(imageBuffer, { ...opts, _retried: true });
  }
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`Vision HTTP ${resp.status}: ${body.slice(0, 300)}`);
  }
  const data = await resp.json();
  const r = data.responses?.[0] || {};
  const fta = r.fullTextAnnotation;
  const pages = fta?.pages || [];
  const blockConfidences = [];
  const detectedLanguages = [];
  for (const p of pages) {
    for (const dl of p.property?.detectedLanguages || []) {
      detectedLanguages.push({ languageCode: dl.languageCode, confidence: dl.confidence ?? null });
    }
    for (const b of p.blocks || []) if (typeof b.confidence === 'number') blockConfidences.push(+b.confidence.toFixed(3));
  }
  const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  return {
    model: 'google-vision',
    text: fta?.text || '',
    detectedLanguages,
    blockConfidences,
    meanConfidence: mean(blockConfidences) == null ? null : +mean(blockConfidences).toFixed(3),
    minConfidence: blockConfidences.length ? Math.min(...blockConfidences) : null,
    blocks: blockConfidences.length,
    pages: pages.length,
    elapsed,
    units: 1,
    cost: 0.0015, // list price per unit above the free tier; the free tier is not modelled
    error: r.error ? `${r.error.code}: ${r.error.message}` : null,
    inputTokens: 0, outputTokens: 0,
  };
}

// ── Image fetching helper ──────────────────────────────────────────

export async function fetchImage(url, timeoutMs = 30000) {
  const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw new Error(`Failed to fetch image: ${resp.status} ${url}`);
  return Buffer.from(await resp.arrayBuffer());
}
