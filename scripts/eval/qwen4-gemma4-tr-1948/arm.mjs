#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs (the Flash-Lite arm of the same 70 pages: its prompt
//   re-send, hash check, one-tag split and file layout are repeated here; it calls the Gemini API and runs on import).
//   scripts/eval/lib/runners.mjs runOpenRouterVision sends an image with every prompt; scripts/eval/zh-cascade-7202/
//   run-openrouter.mjs reads its own units.jsonl and runs on import. Neither takes a stored text prompt.
//
// v3#1948: one OpenRouter arm. Sends each page the byte-identical prompt its Hydrogen Low read was sent in #1476, one
// page a call, reasoning off, the maker's published sampling, one pinned endpoint with no fallback.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/qwen4-gemma4-tr-1948/arm.mjs \
//     --arm=gemma-4-31b --out=$JOB_SCRATCH/arms [--pages=id,id,id] [--cap=3] [--par=4]
// Writes OUT/<arm>/tr/<page_id>.txt + .meta.json, raw/, calls.jsonl (one row a call); OUT/ledger.jsonl across arms.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { splitBlockReply } from '../../batch/claude-translate.mjs';

export const ARMS = {
  'qwen4-35b': { model: 'qwen/qwen4-35b-a3b', endpoint: 'alibaba', provider: 'Alibaba', sampling: { temperature: 1, top_p: 0.95, top_k: 20 }, sampling_from: 'Qwen/Qwen4-35B-A3B generation_config.json' },
  'gemma-4-31b': { model: 'google/gemma-4-31b-it', endpoint: 'deepinfra/fp8', provider: 'DeepInfra', sampling: { temperature: 1, top_p: 0.95, top_k: 64 }, sampling_from: 'google/gemma-4-31B-it generation_config.json' },
  'gemma-4-26b': { model: 'google/gemma-4-26b-a4b-it', endpoint: 'coreweave/bf16', provider: 'CoreWeave', sampling: { temperature: 1, top_p: 0.95, top_k: 64 }, sampling_from: 'google/gemma-4-26B-A4B-it generation_config.json' },
  'qwen4-max': { model: 'qwen/qwen4-max', endpoint: 'alibaba', provider: 'Alibaba', sampling: {}, sampling_from: 'closed model, no published default: none sent (endpoint default)' },
};
const HY = '/root/jobs/gemini4-1476/arms/gemini-4-hydrogen-low/tr';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const ARM = arg('arm'), ROOT = arg('out'), CAP = Number(arg('cap', 3)), PAR = Number(arg('par', 4));
const ONLY = arg('pages') ? new Set(arg('pages').split(',')) : null;
const cfg = ARMS[ARM], KEY = process.env.OPENROUTER_API_KEY;
if (!cfg || !ROOT || !KEY) { console.error('--arm=<' + Object.keys(ARMS).join('|') + '> --out=DIR, OPENROUTER_API_KEY'); process.exit(2); }
const OUT = path.join(ROOT, ARM, 'tr'), LEDGER = path.join(ROOT, 'ledger.jsonl');
fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const spent = () => jl(LEDGER).reduce((s, r) => s + r.usd, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// As lite-arm.mjs: with one page a call, a reply with exactly one <translation> tag can only be that page.
function splitOne(reply, label) {
  const strict = splitBlockReply(reply, [label])?.get(label);
  if (strict) return { text: strict, tag_mismatch: false };
  const tags = String(reply).match(/<translation\s+page="\d+">/g) ?? [];
  if (tags.length !== 1) return { text: null, tag_mismatch: false };
  const t = splitBlockReply(String(reply).replace(/<translation\s+page="\d+">/, `<translation page="${label}">`), [label])?.get(label) ?? null;
  return { text: t, tag_mismatch: !!t };
}

async function send(prompt, maxTokens) {
  const body = { model: cfg.model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, ...cfg.sampling, reasoning: { enabled: false }, usage: { include: true }, provider: { order: [cfg.endpoint], allow_fallbacks: false } };
  let last = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(400_000) });
      const j = await r.json();
      if (r.ok && !j.error) return { j };
      const status = j.error?.code || r.status;
      last = `HTTP ${status}: ${JSON.stringify(j.error ?? j).slice(0, 400)}`;
      if (status !== 429 && status < 500) return { error: last };
    } catch (e) { last = String(e.message || e).slice(0, 300); }
    await sleep(8000 * (attempt + 1));
  }
  return { error: last };
}

async function one(m) {
  const prompt = fs.readFileSync(path.join(HY, m.prompt_sent_file), 'utf8');
  const sha = crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16);
  if (sha !== m.prompt_sent_hash) throw new Error(`prompt hash mismatch on ${m.page_id}`);
  const label = Number([...prompt.matchAll(/^--- Page (\d+) ---$/gm)].pop()?.[1] ?? m.page_number);
  const ocrChars = (prompt.split(`--- Page ${label} ---`)[1] ?? '').length;
  const maxTokens = Math.min(32768, Math.max(4096, Math.ceil(ocrChars) + 1200));
  let res = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (spent() >= CAP) { console.log(`STOP: ledger $${spent().toFixed(4)} >= cap $${CAP}`); process.exit(3); }
    const t0 = Date.now();
    const { j, error } = await send(prompt, maxTokens);
    if (error) { console.log(`  ${m.page_id} TRANSPORT ${error}`); fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify({ page_id: m.page_id, attempt, error, usd: 0, at: new Date().toISOString() }) + '\n'); return; } // not a read: rerun picks it up
    const c = j.choices?.[0] ?? {}, u = j.usage ?? {};
    const raw = c.message?.content ?? '';
    const usd = typeof u.cost === 'number' ? u.cost : null;
    if (usd == null) throw new Error('no usage.cost in the reply; stop');
    const call = { page_id: m.page_id, attempt, generation_id: j.id, model: j.model, provider: j.provider ?? null, finish: c.finish_reason ?? null, native_finish: c.native_finish_reason ?? null,
      input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0, cached: u.prompt_tokens_details?.cached_tokens ?? 0, usd, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() };
    const cut = c.finish_reason !== 'stop';
    const { text, tag_mismatch } = splitOne(raw, label);
    const failure = !raw.trim() ? 'empty' : cut ? `cut (${c.finish_reason})` : !text ? 'did not split to one <translation> tag' : null;
    fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify({ ...call, failure }) + '\n');
    fs.appendFileSync(LEDGER, JSON.stringify({ arm: ARM, page_id: m.page_id, usd, at: call.at }) + '\n');
    fs.writeFileSync(path.join(OUT, 'raw', `${m.page_id}.${attempt}.txt`), raw);
    res = { call, raw, text, tag_mismatch, failure, attempt };
    if (call.provider !== cfg.provider) { console.log(`STOP: served by ${call.provider}, pinned ${cfg.provider}`); process.exit(4); }
    if (!failure) break;
  }
  // A reply with prose in it that the strict split refuses twice is judged from the reply with the tags taken off
  // (`lenient`, as #1923's two Flash-Lite pages) and counted as a failure in the headline.
  const stripped = res.raw.replace(/<\/?translation[^>]*>/g, '').trim();
  const lenient = !!res.failure && !!stripped;
  const out = res.failure ? stripped : res.text;
  if (out) fs.writeFileSync(path.join(OUT, `${m.page_id}.txt`), out);
  const meta = { page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, model: cfg.model, endpoint: cfg.endpoint, provider: res.call.provider, sampling: cfg.sampling, sampling_from: cfg.sampling_from, max_tokens: maxTokens,
    prompt_sent_hash: m.prompt_sent_hash, prompt_hash_checked: sha, ocr_hash: m.ocr_hash, page_label: label, tag_mismatch: res.tag_mismatch, attempts: res.attempt, finish_reason: res.call.finish, failure: res.failure, lenient, exit: out ? 0 : 1 };
  fs.writeFileSync(path.join(OUT, `${m.page_id}.meta.json`), JSON.stringify(meta, null, 1));
  console.log(`  ${m.page_id}: ${res.failure ?? 'ok'} ${res.call.provider} in=${res.call.input} out=${res.call.output} think=${res.call.reasoning} $${res.call.usd.toFixed(6)} ${res.call.secs}s`);
}

const metas = fs.readdirSync(HY).filter((f) => f.endsWith('.meta.json')).map((f) => JSON.parse(fs.readFileSync(path.join(HY, f), 'utf8')));
const todo = metas.filter((m) => (!ONLY || ONLY.has(m.page_id)) && !fs.existsSync(path.join(OUT, `${m.page_id}.meta.json`)));
console.log(`${ARM}: ${todo.length} to call; ledger $${spent().toFixed(4)} of cap $${CAP}`);
let i = 0;
await Promise.all(Array.from({ length: PAR }, async () => { while (i < todo.length) await one(todo[i++]); }));
console.log(`${ARM} done; ledger $${spent().toFixed(4)}`);
