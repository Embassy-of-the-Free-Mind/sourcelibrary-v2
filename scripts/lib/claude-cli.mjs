// PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs claude() and scripts/lib/feedback-quarantine.mjs — the same
// stripped call, each written inline for one script; this is that call once, for every per-item loop (#1863).
// scripts/lib/agy-cli.mjs is the Gemini CLI, not Claude.
//
// claudeCall(): one clean `claude -p` call on the subscription, for scripts that call the model once per item
// (a judge, a screen, a per-page read). Measured 2026-12-04 (#1804): a bare `claude -p` run from the repo carries
// about 43,400 tokens of session preamble (default system prompt, every tool definition, CLAUDE.md, MCP) around a
// 6-8K prompt; this call carries about 570. Over the USTC judge's 20,000+ calls that preamble was most of the input.
//
// What makes it clean:
//   - run from a fresh empty folder (no project CLAUDE.md), `--setting-sources ""` (no user/project settings, hooks
//     or global CLAUDE.md), `--strict-mcp-config` (no MCP servers), `--no-session-persistence`;
//   - a one-line system prompt in place of Claude Code's own;
//   - no tools unless asked: `tools: ['Read']` for a call that opens page images, with `addDirs` naming their folder;
//   - ANTHROPIC_API_KEY removed from the env, so the call can only go to the subscription, never the paid API.
// Each call can append its usage to a JSONL file (`usageLog`, or CLAUDE_CLI_USAGE_LOG, or inside a claude-job
// $JOB_SCRATCH/claude-calls.jsonl, #1879), so a pilot of 50 items gives
// the per-call figure a brief's `Cost:` line needs (scripts/workers/JOB-HOSTS.md).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_SYSTEM = 'You are a careful assistant. Answer exactly as asked.';

/** The CLI arguments for one clean call (exported for tests and for scripts that must spawn it themselves). */
export function claudeCliArgs({ model = 'sonnet', system = DEFAULT_SYSTEM, tools = [], addDirs = [], extraArgs = [] } = {}) {
  const args = ['-p', '--model', model, '--output-format', 'json',
    '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', system];
  if (tools.length) args.push('--tools', tools.join(','), '--allowedTools', ...tools);
  else args.push('--tools', '');
  for (const d of addDirs) args.push('--add-dir', d);
  return [...args, ...extraArgs];
}

// Inside a claude-job (#1879) the calls are logged without being asked, to the job's scratch folder, so the job's end
// record can carry its token total: these calls run with --no-session-persistence and leave no transcript to count.
export const defaultUsageLog = (env = process.env) => env.CLAUDE_CLI_USAGE_LOG || (env.JOB_SCRATCH ? path.join(env.JOB_SCRATCH, 'claude-calls.jsonl') : undefined);

let SHARED_EMPTY = null;
const emptyDir = () => (SHARED_EMPTY && fs.existsSync(SHARED_EMPTY) ? SHARED_EMPTY : (SHARED_EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-'))));

/**
 * One call. Resolves (never rejects) to
 *   { ok, text, usage: {input, cache_read, cache_create, output}, costUsd, ms, error }
 * `text` is the reply ('' when the call failed); `costUsd` is the CLI's list-price figure, not a charge.
 */
export function claudeCall(prompt, opts = {}) {
  const { timeoutMs = 300_000, cwd, usageLog = defaultUsageLog(), label = '', bin = process.env.CLAUDE_BIN || 'claude' } = opts;
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // subscription only
  const t0 = Date.now();
  return new Promise((resolve) => {
    let out = '', err = '';
    let p;
    try {
      p = spawn(bin, claudeCliArgs(opts), { stdio: ['pipe', 'pipe', 'pipe'], env, cwd: cwd || emptyDir() });
    } catch (e) {
      resolve({ ok: false, text: '', usage: null, costUsd: null, ms: 0, error: String(e) });
      return;
    }
    const timer = setTimeout(() => p.kill('SIGTERM'), timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { err += String(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      let e = null;
      try { e = JSON.parse(out); } catch { /* not an envelope */ }
      const u = e?.usage || {};
      const usage = e ? { input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_create: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 } : null;
      const ok = !!e && !e.is_error && typeof e.result === 'string';
      const r = { ok, text: ok ? e.result : '', usage, costUsd: e?.total_cost_usd ?? null, ms: Date.now() - t0,
        error: ok ? null : (e?.result || err.trim().slice(-300) || `exit ${code}`) };
      if (usageLog) {
        try { fs.appendFileSync(usageLog, JSON.stringify({ ts: new Date().toISOString(), job: process.env.JOB_NAME || null, label, model: opts.model || 'sonnet', ok, ms: r.ms, ...usage, cost_usd: r.costUsd }) + '\n'); } catch { /* best effort */ }
      }
      resolve(r);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(prompt);
  });
}

/** Run `fn` over `items` with at most `n` in flight; results in input order. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
