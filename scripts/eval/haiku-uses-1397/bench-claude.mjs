#!/usr/bin/env node
// v3#1397 part B: a Claude model on the subscription CLI (`claude -p`, never the API) over a sealed bench laid out by
// benchmark-seal / deepseek-vision-224/build-bench.mjs: <root>/<stratum>/<slug>.jpg -> <root>/<stratum>/out/<engine>/<slug>.txt
// and <engine>/_meter.jsonl in benchmark-run-api.mjs's row shape, so benchmark-score.mjs scores it unchanged.
// The request is the panel's GENERIC prompt (benchmark-run-api.mjs), one page a call. The page is a file in an empty
// folder that the model opens with the Read tool (claude-ocr.mjs's sealed-folder shape). The reply is written through
// cli-chatter.mjs extractTranscription (the one extractor every CLI arm on the charts goes through, #6523); the raw reply
// goes to <engine>/_raw.jsonl.
// PRIOR ART: scripts/eval/benchmark-run-api.mjs (API engines only: no subscription CLI route), scripts/batch/claude-ocr.mjs
//   (claude -p on live pages, production prompt, page ids not bench slugs), ocr-pareto-6293's agy runner (agy only).
//   node scripts/eval/haiku-uses-1397/bench-claude.mjs --root=BENCH [--model=haiku] [--engine=claude-haiku-5-5+claude-cli]
//        [--concurrency=6] [--stratum=a,b] [--limit=N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { claudeSubscriptionEnv } from '../../lib/claude-cli-env.mjs';
import { extractTranscription } from '../../lib/cli-chatter.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const ROOT = arg('root');
const MODEL = arg('model', 'haiku');
const ENGINE = arg('engine', 'claude-haiku-5-5+claude-cli');
const CONC = Number(arg('concurrency', 6));
const ONLY = arg('stratum')?.split(',');
const LIMIT = Number(arg('limit', Infinity));
const STOP = arg('stop-file', path.join(ROOT, 'bench-claude.stop'));
const GENERIC_PROMPT = 'Transcribe ALL text visible in this image using the appropriate Unicode script. '
  + 'Output ONLY the raw text. No commentary, no translation, no labels, no markdown.';
const PROMPT = `${GENERIC_PROMPT}\n\nThe image is the file page.jpg in this folder. Open it with the Read tool.`;

function call(dir) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn('claude', ['-p', PROMPT, '--model', MODEL, '--restricted', '--tools', 'Read', '--allowedTools', 'Read',
      '--strict-mcp-config', '--no-session-persistence', '--setting-sources', 'local', '--disable-slash-commands', '--output-format', 'json'],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: claudeSubscriptionEnv() });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 300e3);
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      let j = {}; try { j = JSON.parse(out); } catch { /* not JSON */ }
      const text = String(j.result ?? '');
      const limit = /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage|rate limit/i.test(`${j.is_error ? text : ''} ${err}`);
      resolve({ text, code, limit, isError: !!j.is_error, err: err.slice(0, 300), usage: j.usage ?? null, cost: j.total_cost_usd ?? null, model: Object.keys(j.modelUsage || {})[0] ?? null, ms: Date.now() - t0 });
    });
  });
}

const todo = [];
for (const st of fs.readdirSync(ROOT).filter((d) => fs.existsSync(path.join(ROOT, d, 'manifest.json')))) {
  if (ONLY && !ONLY.includes(st)) continue;
  const outDir = path.join(ROOT, st, 'out', ENGINE);
  fs.mkdirSync(outDir, { recursive: true });
  for (const { slug } of JSON.parse(fs.readFileSync(path.join(ROOT, st, 'manifest.json'), 'utf8')).pages) {
    if (!fs.existsSync(path.join(outDir, `${slug}.txt`))) todo.push({ st, slug, outDir });
  }
}
const work = todo.slice(0, LIMIT);
console.log(`${todo.length} pages to read with ${MODEL} as ${ENGINE}; this run ${work.length}, ${CONC} at once`);
let done = 0, stop = null;
async function worker() {
  while (work.length && !stop) {
    if (fs.existsSync(STOP)) { stop = 'stop file'; break; }
    const { st, slug, outDir } = work.shift();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bc-'));
    fs.copyFileSync(path.join(ROOT, st, `${slug}.jpg`), path.join(dir, 'page.jpg'));
    const r = await call(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    if (r.limit) { stop = `limit reply: ${(r.text || r.err).slice(0, 160)}`; break; }   // never retried (brief)
    const failed = r.code !== 0 || r.isError;
    const ext = failed ? { text: '' } : extractTranscription(r.text);
    fs.appendFileSync(path.join(outDir, '_raw.jsonl'), JSON.stringify({ slug, text: r.text, steps: ext.steps ?? null }) + '\n');
    fs.writeFileSync(path.join(outDir, `${slug}.txt`), ext.text ?? '');
    fs.appendFileSync(path.join(outDir, '_meter.jsonl'), JSON.stringify({ slug, engine: ENGINE, route: 'claude-cli:subscription', model: r.model,
      finishReason: failed ? 'error' : 'end_turn', inputTokens: r.usage?.input_tokens ?? null, cacheWrite: r.usage?.cache_creation_input_tokens ?? null,
      cacheRead: r.usage?.cache_read_input_tokens ?? null, outputTokens: r.usage?.output_tokens ?? null,
      thinkingTokens: r.usage?.output_tokens_details?.thinking_tokens ?? null, listUsd: r.cost, durationMs: r.ms, secs: Math.round(r.ms / 100) / 10,
      chars: (ext.text ?? '').length, error: failed ? (r.err || r.text).slice(0, 200) : null, at: new Date().toISOString() }) + '\n');
    done++;
    if (done % 25 === 0) console.log(`  ${done} read`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`read ${done}${stop ? `; STOPPED: ${stop}` : ''}`);
if (stop) process.exitCode = 3;
