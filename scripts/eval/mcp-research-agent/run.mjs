#!/usr/bin/env node
/**
 * A repeatable research-agent run on the MCP server (#594 §1). Each question in questions.json runs once
 * through `claude -p` on the subscription (never the API), in an empty directory, with ONLY the
 * Source Library MCP server (--strict-mcp-config) and the file, shell and web tools denied, recorded as
 * stream-json so every tool call is kept. Then score.mjs scores the answers by machine and writes one
 * result JSON under scripts/eval/results/mcp-research-agent/<date>/.
 *
 * Usage (repo root, one command):
 *   node scripts/eval/mcp-research-agent/run.mjs [--endpoint URL] [--only q1-hylomorphism,q2-…]
 *        [--model sonnet] [--concurrency 2] [--max-turns 60] [--timeout-min 20] [--raw DIR]
 *        [--anonymous] [--no-score]
 * --endpoint takes a preview's /api/mcp to test a change before release (default production).
 * Raw transcripts go to --raw (default $JOB_SCRATCH or $TMPDIR, under mcp-research-agent/<stamp>); they
 * are not committed. Stops launching new questions once a run reports a usage limit.
 * Exit 1 if any run failed or any quote could not be checked (see score.mjs).
 *
 * PRIOR ART: scripts/eval/mcp-trigger-8154/run.mjs — the same claude -p shape, but it serves a stub
 * shim (shim.mjs) to ask only WHETHER a tool is called, caps turns at 4 and keeps no answer, so it cannot
 * score a quote; this points at the live server, keeps the whole transcript and hands it to score.mjs.
 */
import { spawn, execFileSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_ENDPOINT, parseStream, scoreDir, serverVersion } from './score.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ENDPOINT = flag('--endpoint', DEFAULT_ENDPOINT);
const MODEL = flag('--model', 'sonnet');
const CONCURRENCY = Number(flag('--concurrency', 2));
const MAX_TURNS = flag('--max-turns', '60');
const TIMEOUT_MS = Number(flag('--timeout-min', 20)) * 60_000;
const ONLY = flag('--only', '')?.split(',').filter(Boolean);
const KEY_FILE = '/root/.sl-internal-key';
const DENY = 'Bash,Edit,Write,Read,Glob,Grep,WebSearch,WebFetch,Agent,Task,TodoWrite,NotebookEdit';

const started = new Date();
const stamp = started.toISOString().replace(/[:.]/g, '').slice(0, 15);
const RAW = resolve(flag('--raw', join(process.env.JOB_SCRATCH || tmpdir(), 'mcp-research-agent', stamp)));
const EMPTY = join(RAW, 'empty');
mkdirSync(EMPTY, { recursive: true });

const Q = JSON.parse(readFileSync(join(HERE, 'questions.json'), 'utf8'));
const questions = Q.questions.filter((q) => !ONLY?.length || ONLY.includes(q.id));
if (!questions.length) { console.error(`no question matches --only ${ONLY}`); process.exit(2); }

// Fail before spending anything if the server does not answer.
const version = await serverVersion(ENDPOINT).catch((e) => { console.error(`MCP initialize failed at ${ENDPOINT}: ${e.message}`); process.exit(1); });
const claudeVersion = (() => { try { return execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim(); } catch { return null; } })();

// The internal key lifts the anonymous page budget on our own host; a real outside agent is anonymous.
const useKey = !args.includes('--anonymous') && existsSync(KEY_FILE) && /sourcelibrary\.org$/.test(new URL(ENDPOINT).hostname);
const mcpConfig = join(RAW, 'mcp.json');
writeFileSync(mcpConfig, JSON.stringify({
  mcpServers: {
    'source-library': {
      type: 'http', url: ENDPOINT,
      ...(useKey ? { headers: { Authorization: `Bearer ${readFileSync(KEY_FILE, 'utf8').trim()}` } } : {}),
    },
  },
}));
chmodSync(mcpConfig, 0o600);

const meta = {
  started_at: started.toISOString(), endpoint: ENDPOINT, server_version: version, model: MODEL,
  claude_version: claudeVersion, auth: useKey ? 'internal-key' : 'anonymous', max_turns: Number(MAX_TURNS),
  jobs: questions.map((q) => ({ qid: q.id, question: q.question })),
};
const saveMeta = () => writeFileSync(join(RAW, 'meta.json'), JSON.stringify(meta, null, 2));
saveMeta();
console.log(`server ${version} at ${ENDPOINT} · ${questions.length} questions · model ${MODEL} · raw ${RAW}`);

let stopped = null;
const runOne = (q, job) => new Promise((done) => {
  if (stopped) { job.skipped = stopped; return done(); }
  const prompt = `${q.question}\n\n${Q.format}`;
  const child = spawn('claude', [
    '-p', prompt, '--model', MODEL, '--output-format', 'stream-json', '--verbose', '--max-turns', MAX_TURNS,
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    // bypassPermissions is refused as root; in print mode a tool not on --allowedTools is denied.
    '--setting-sources', '', '--allowedTools', 'mcp__source-library', '--disallowedTools', DENY,
  ], { cwd: EMPTY, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const t0 = Date.now();
  const timer = setTimeout(() => { job.timed_out = true; child.kill('SIGTERM'); }, TIMEOUT_MS);
  child.on('close', (code) => {
    clearTimeout(timer);
    writeFileSync(join(RAW, `${q.id}.jsonl`), out);
    if (err.trim()) writeFileSync(join(RAW, `${q.id}.stderr.txt`), err);
    job.exit_code = code;
    job.wall_s = Math.round((Date.now() - t0) / 1000);
    const s = parseStream(out);
    if (s.limitHit || /usage limit|limit reached/i.test(err)) stopped = `usage limit hit on ${q.id}`;
    console.log(`${q.id}: exit ${code} · ${job.wall_s}s · ${s.toolCalls.length} tool calls · answer ${s.answer.length} chars${stopped ? ` · ${stopped}` : ''}`);
    saveMeta();
    done();
  });
});

let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < questions.length) { const i = next++; await runOne(questions[i], meta.jobs[i]); }
}));
rmSync(mcpConfig, { force: true }); // carries the key
saveMeta();

if (args.includes('--no-score')) {
  console.log(`runs done; score with: node scripts/eval/mcp-research-agent/score.mjs ${RAW}`);
  process.exit(stopped ? 1 : 0);
}
const { failed } = await scoreDir(RAW, { endpoint: ENDPOINT });
process.exit(failed || stopped ? 1 : 0);
