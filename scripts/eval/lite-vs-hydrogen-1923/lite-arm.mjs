#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-translate.mjs (the read stage that made the Hydrogen Low arm in #1476; it calls agy or
//   claude -p, never the paid Gemini API, so it cannot run this arm) and scripts/eval/gemini4-1476/writers.sh (how that
//   arm was run). This script re-sends, byte for byte, the prompt each Hydrogen page was sent (saved by claude-translate
//   under DIR/prompts/<hash>.txt, hash checked against the meta), so both arms get the same source text, the same
//   page-before English and the same neighbour context. It splits the reply with claude-translate's own splitBlockReply.
//
// v3#1923 Part A: the gemini-3.1-flash-lite arm, on the paid API through scripts/lib/gemini-script-client.mjs
// (callGemini: thinking off by default, a gemini_usage row per call). Production translate-worker settings: thinking
// budget 0, BLOCK_NONE safety, the #3826 output cap, no temperature of its own (callGemini needs one: 1.0, the
// Gemini 3 default the worker gets by sending none).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs \
//     --hydrogen=/root/jobs/gemini4-1476/arms/gemini-4-hydrogen-low/tr --out=$JOB_SCRATCH/arms/flash-lite/tr [--max-usd=5]
// Writes OUT/<page_id>.txt + .meta.json (the layout judge-tr.mjs reads) and OUT/tokens.jsonl. Resumable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { callGemini } from '../../lib/gemini-script-client.mjs';
import { splitBlockReply } from '../../batch/claude-translate.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const HY = arg('hydrogen'), OUT = arg('out'), MAX_USD = Number(arg('max-usd', 5)), PAR = Number(arg('par', 4));
const MODEL = 'gemini-3.1-flash-lite';
const PRICE = { input: 0.25, output: 1.5 }; // scripts/lib/model-pricing.mjs, per 1M tokens
const SAFETY = ['HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT', 'DANGEROUS_CONTENT', 'CIVIC_INTEGRITY'].map((c) => ({ category: `HARM_CATEGORY_${c}`, threshold: 'BLOCK_NONE' }));
if (!HY || !OUT) { console.error('--hydrogen=DIR --out=DIR'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });


// One page a call: a reply with exactly one <translation> tag can only be that page. Flash-Lite often numbers the tag
// with the printed page number (<page-num>) instead of the label asked for; that is counted (tag_mismatch) and the
// text accepted, since strict numbering exists to stop cross-page attribution in a block, which one page cannot have.
function splitOne(reply, label) {
  const strict = splitBlockReply(reply, [label])?.get(label);
  if (strict) return { text: strict, tag_mismatch: false };
  const tags = String(reply).match(/<translation\s+page="\d+">/g) ?? [];
  if (tags.length !== 1) return { text: null, tag_mismatch: false };
  const fixed = String(reply).replace(/<translation\s+page="\d+">/, `<translation page="${label}">`);
  const t = splitBlockReply(fixed, [label])?.get(label) ?? null;
  return { text: t, tag_mismatch: !!t };
}
if (process.argv.includes('--resplit')) {
  // Re-split stored replies (raw/<page_id>.txt) with the page label from the prompt; no call is made.
  for (const f of fs.readdirSync(OUT).filter((x) => x.endsWith('.meta.json'))) {
    const meta = JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
    const hm = JSON.parse(fs.readFileSync(path.join(HY, f), 'utf8'));
    const prompt = fs.readFileSync(path.join(HY, hm.prompt_sent_file), 'utf8');
    const label = Number([...prompt.matchAll(/^--- Page (\d+) ---$/gm)].pop()?.[1]);
    const { text, tag_mismatch } = splitOne(fs.readFileSync(path.join(OUT, 'raw', `${meta.page_id}.txt`), 'utf8'), label);
    if (text) fs.writeFileSync(path.join(OUT, `${meta.page_id}.txt`), text);
    Object.assign(meta, { page_label: label, tag_mismatch, exit: text ? 0 : 1, error: text ? null : 'reply did not split to one <translation> tag', resplit_at: new Date().toISOString() });
    fs.writeFileSync(path.join(OUT, f), JSON.stringify(meta, null, 1));
    console.log(`${meta.page_id} label=${label} exit=${meta.exit}`);
  }
  process.exit(0);
}
const metas = fs.readdirSync(HY).filter((f) => f.endsWith('.meta.json')).map((f) => JSON.parse(fs.readFileSync(path.join(HY, f), 'utf8')));
const tokFile = path.join(OUT, 'tokens.jsonl');
const prior = fs.existsSync(tokFile) ? fs.readFileSync(tokFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
let spent = prior.reduce((s, r) => s + r.list_usd, 0);
const todo = metas.filter((m) => !fs.existsSync(path.join(OUT, `${m.page_id}.meta.json`)) || JSON.parse(fs.readFileSync(path.join(OUT, `${m.page_id}.meta.json`), 'utf8')).exit !== 0);
console.log(`${todo.length} of ${metas.length} to call; spent so far $${spent.toFixed(4)}`);

async function one(m) {
  const prompt = fs.readFileSync(path.join(HY, m.prompt_sent_file), 'utf8');
  const sha = crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16);
  if (sha !== m.prompt_sent_hash) throw new Error(`prompt hash mismatch on ${m.page_id}`);
  // The prompt labels the page by its block number (claude-translate meta context.block), not always page_number.
  const label = Number([...prompt.matchAll(/^--- Page (\d+) ---$/gm)].pop()?.[1] ?? m.page_number);
  const ocrChars = (prompt.split(`--- Page ${label} ---`)[1] ?? '').length;
  const maxOutputTokens = Math.min(32768, Math.max(4096, Math.ceil(ocrChars) + 1200));
  const t0 = Date.now();
  let r, err = null;
  try {
    r = await callGemini({ model: MODEL, prompt, endpoint: 'scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs', type: 'eval', temperature: 1, maxOutputTokens, safetySettings: SAFETY, bookId: m.book_id, pageIds: [m.page_id], triggeredBy: 'job:lite-vs-hydrogen-tr-1923' });
  } catch (e) { err = String(e.message || e).slice(0, 300); }
  const u = r?.raw?.usageMetadata ?? {};
  const tok = { input: u.promptTokenCount ?? 0, output: u.candidatesTokenCount ?? 0, thinking: u.thoughtsTokenCount ?? 0, cached: u.cachedContentTokenCount ?? 0, total: u.totalTokenCount ?? 0 };
  const list_usd = (tok.input * PRICE.input + (tok.output + tok.thinking) * PRICE.output) / 1e6;
  spent += list_usd;
  const { text, tag_mismatch } = r ? splitOne(r.text, label) : { text: null, tag_mismatch: false };
  fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
  if (r) fs.writeFileSync(path.join(OUT, 'raw', `${m.page_id}.txt`), r.text);
  if (text) fs.writeFileSync(path.join(OUT, `${m.page_id}.txt`), text);
  const meta = { page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, model: MODEL, read_site: 'scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs', prompt_sent_hash: m.prompt_sent_hash, prompt_from: 'gemini-4-hydrogen-low #1476 read (identical bytes)', ocr_hash: m.ocr_hash, page_label: label, tag_mismatch, generationConfig: r?.generationConfig ?? null, finish_reason: r?.finishReason ?? null, call_usage: tok, exit: text ? 0 : 1, error: err ?? (r && !text ? 'reply did not split to one <translation> tag' : null), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() };
  fs.writeFileSync(path.join(OUT, `${m.page_id}.meta.json`), JSON.stringify(meta, null, 1));
  fs.appendFileSync(tokFile, JSON.stringify({ page_id: m.page_id, model: MODEL, ...tok, finish_reason: meta.finish_reason, exit: meta.exit, list_usd, at: meta.at }) + '\n');
  console.log(`  ${m.page_id}: exit=${meta.exit} in=${tok.input} out=${tok.output} think=${tok.thinking} ${meta.finish_reason ?? err}`);
}

let i = 0;
await Promise.all(Array.from({ length: PAR }, async () => {
  while (i < todo.length) {
    if (spent > MAX_USD) { console.error(`STOP: list spend $${spent.toFixed(4)} passed $${MAX_USD}`); process.exitCode = 3; return; }
    await one(todo[i++]);
  }
}));
console.log(`done; list spend $${spent.toFixed(4)}`);
