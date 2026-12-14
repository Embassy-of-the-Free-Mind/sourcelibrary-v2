#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-ocr.mjs (the read stage: one .txt + .meta.json a page, the live OCR prompt, image url/bytes/sha256,
// nothing written to pages) and scripts/batch/bulk-reocr-local.mjs (Flash-Lite's production request: temperature 0.1, 16384 output
// tokens, thinking budget 0, safety BLOCK_NONE; it goes through the Batch API, which cannot take an eval's page list and return it
// the same hour). This is that request made in real time through scripts/lib/gemini-script-client.mjs, in claude-ocr.mjs's file layout, so
// score and packet read both arms alike. Not a new reader: the prompt, the image source and the config are the production ones.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/testset-stage3-1961/read-lite.mjs --out=DIR --page-ids-file=F [--cap-usd=6] [--concurrency=3]
// A paid call: the cost of every call is summed from the client's own token counts in DIR/cost.jsonl; the arm stops at --cap-usd (all runs of DIR together).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { callGemini } from '../../lib/gemini-script-client.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { liveOcrPrompt } from '../../lib/live-ocr-prompt.mjs';
import { readPageIdsFile } from '../../lib/ocr-targeting.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { ocrReadProblem } from '../../lib/cli-chatter.mjs';
import { keepRead, reuseHash } from '../../lib/candidate-reads.mjs';
import { MODEL_PRICING } from '../../lib/model-pricing.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const MODEL = 'gemini-3.1-flash-lite';
const OUT = path.resolve(arg('out')), CAP = Number(arg('cap-usd', 6)), CONC = Number(arg('concurrency', 3)), JOB = 'testset-stage3-1961';
fs.mkdirSync(OUT, { recursive: true });
const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY'].map((category) => ({ category, threshold: 'BLOCK_NONE' }));
const price = (MODEL_PRICING ?? {})[MODEL] ?? { input: 0.25, output: 1.5 };
const costLog = path.join(OUT, 'cost.jsonl');
const spent = () => (fs.existsSync(costLog) ? fs.readFileSync(costLog, 'utf8').split('\n').filter(Boolean).reduce((t, l) => t + JSON.parse(l).usd, 0) : 0);

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 }); await client.connect();
const db = client.db('bookstore');
const ids = readPageIdsFile(arg('page-ids-file'));
const pages = await db.collection('pages').find({ id: { $in: ids } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
const { base, ref } = await liveOcrPrompt(db);   // production's lite batch uses the auto-detect slot
await client.close();
const done = (p) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, `${p.id}.meta.json`), 'utf8')).exit === 0; } catch { return false; } };
const todo = pages.filter((p) => !done(p));
console.log(`${pages.length} pages, ${todo.length} to read; ${MODEL}; prompt ${ref.name} v${ref.version}; spent so far $${spent().toFixed(4)} of $${CAP}`);
const promptHash = contentHash(base);
fs.mkdirSync(path.join(OUT, 'prompts'), { recursive: true }); fs.writeFileSync(path.join(OUT, 'prompts', `${promptHash}.txt`), base);
let stop = null;
const one = async (p) => {
  if (stop) return;
  if (spent() >= CAP) { stop = `cap $${CAP} reached`; return; }
  const src = getPageSource(p);
  const t0 = new Date();
  const write = (text, meta) => {
    fs.writeFileSync(path.join(OUT, `${p.id}.txt`), text);
    fs.writeFileSync(path.join(OUT, `${p.id}.meta.json`), JSON.stringify({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, cli: 'gemini-api', read_site: 'scripts/eval/testset-stage3-1961/read-lite.mjs', model_requested: MODEL, prompt_sent_hash: promptHash, prompt_ref: ref, started_at: t0.toISOString(), finished_at: new Date().toISOString(), ...meta, chars: text.length, chatter: text ? ocrReadProblem(text) : null }, null, 1));
  };
  if (!src) return write('', { exit: 1, error_class: 'no usable image' });
  let buf, err;
  for (let i = 0; i < 5 && !buf; i++) { try { const r = await fetch(src); if (!r.ok) { err = `image HTTP ${r.status}`; break; } buf = Buffer.from(await r.arrayBuffer()); } catch (e) { err = String(e.message).slice(0, 80); await new Promise((r) => setTimeout(r, 2000 * (i + 1))); } }
  if (!buf) return write('', { exit: 1, error_class: err || 'image fetch failed', image_url: src });
  const sha = createHash('sha256').update(buf).digest('hex');
  let r, last;
  for (let a = 0; a < 6 && !r; a++) {
    try { r = await callGemini({ model: MODEL, prompt: base, imageParts: buf, endpoint: 'scripts/eval/testset-stage3-1961/read-lite.mjs', type: 'ocr', bookId: p.book_id, pageIds: [p.id], temperature: 0.1, maxOutputTokens: 16384, thinkingBudget: 0, safetySettings: SAFETY, triggeredBy: JOB }); }
    catch (e) { last = e; if (/\b(400|401|403)\b/.test(String(e.message)) && !/API key not valid/.test(String(e.message))) break; await new Promise((x) => setTimeout(x, 3000 * (a + 1))); }
  }
  if (!r) return write('', { exit: 1, error_class: `api: ${String(last?.message).slice(0, 200)}`, image_url: src, image_sha256: sha });
  const usd = (r.inputTokens * price.input + r.outputTokens * price.output) / 1e6;
  fs.appendFileSync(costLog, JSON.stringify({ page_id: p.id, in: r.inputTokens, out: r.outputTokens, thinking: r.thinkingTokens, usd }) + '\n');
  const served = r.raw?.modelVersion ?? null;
  const ok = r.text.trim() && r.finishReason === 'STOP';
  write(r.text.trim(), { model: served ?? MODEL, served_model: served, exit: ok ? 0 : 1, error_class: ok ? null : `finish_${r.finishReason}${r.text.trim() ? '' : '_empty'}`, finish_reason: r.finishReason, generation_config: r.generationConfig, image_url: src, image_bytes: buf.length, image_sha256: sha, call_usage: { input: r.inputTokens, output: r.outputTokens, thinking: r.thinkingTokens, list_cost_usd: usd } });
  if (ok) await keepRead({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, field: 'ocr', text: r.text.trim(), model: MODEL, prompt_hash: reuseHash({ field: 'ocr', prompt: promptHash, input: sha, variant: 'gemini-api-1page' }), job: JOB, meta: JSON.parse(fs.readFileSync(path.join(OUT, `${p.id}.meta.json`), 'utf8')), prompt_text: base, source_path: path.join(OUT, `${p.id}.txt`) });
  console.log(`  ${p.book_id} p.${p.page_number}: ${ok ? 'ok' : 'FAILED'} ${r.text.length} chars, $${usd.toFixed(4)}, served ${served}`);
};
const q = [...todo];
await Promise.all(Array.from({ length: CONC }, async () => { while (q.length && !stop) await one(q.shift()); }));
console.log(`total spent $${spent().toFixed(4)}${stop ? `; STOPPED: ${stop}` : ''}`);
if (stop) process.exit(3);
