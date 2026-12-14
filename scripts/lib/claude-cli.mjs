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

// Effort is pinned on every call and recorded with it (#2151): scripts/lib/claude-effort.mjs.
import { claudeEffort, effortOf, hasEffort, checkEffort } from './claude-effort.mjs';
export { CLAUDE_EFFORT_LEVELS, CLAUDE_EFFORT_DEFAULT, claudeEffort, effortOf, effortArgs } from './claude-effort.mjs';

/** The CLI arguments for one clean call (exported for tests and for scripts that must spawn it themselves). */
export function claudeCliArgs({ model = 'sonnet', effort, system = DEFAULT_SYSTEM, tools = [], addDirs = [], extraArgs = [] } = {}) {
  const args = ['-p', '--model', model, ...(hasEffort(extraArgs) ? [] : ['--effort', effort ? checkEffort(effort) : claudeEffort()]), '--output-format', 'json',
    '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', system];
  if (tools.length) args.push('--tools', tools.join(','), '--allowedTools', ...tools);
  else args.push('--tools', '');
  for (const d of addDirs) args.push('--add-dir', d);
  return [...args, ...extraArgs];
}

// Inside a claude-job (#1879) the calls are logged without being asked, to the job's scratch folder, so the job's end
// record can carry its token total: these calls run with --no-session-persistence and leave no transcript to count.
export const defaultUsageLog = (env = process.env) => env.CLAUDE_CLI_USAGE_LOG || (env.JOB_SCRATCH ? path.join(env.JOB_SCRATCH, 'claude-calls.jsonl') : undefined);

/**
 * The exact model id that answered, from the CLI envelope's `modelUsage` (keyed by resolved id): `--model haiku` is an
 * alias the CLI resolves, and which version it resolves to changes when a new one ships. With more than one key (the
 * CLI can run a small side call on another model) it is the one that wrote the most output. null when there is none.
 */
export function resolvedModel(modelUsage) {
  let best = null, most = -1;
  for (const [id, u] of Object.entries(modelUsage || {})) {
    const out = u?.outputTokens ?? 0;
    if (out > most) { best = id; most = out; }
  }
  return best;
}

let SHARED_EMPTY = null;
const emptyDir = () => (SHARED_EMPTY && fs.existsSync(SHARED_EMPTY) ? SHARED_EMPTY : (SHARED_EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-'))));

/**
 * One call. Resolves (never rejects) to
 *   { ok, text, usage: {input, cache_read, cache_create, output}, costUsd, ms, model, effort, error }
 * `text` is the reply ('' when the call failed); `costUsd` is the CLI's list-price figure, not a charge.
 */
export function claudeCall(prompt, opts = {}) {
  const { timeoutMs = 300_000, cwd, usageLog = defaultUsageLog(), label = '', bin = process.env.CLAUDE_BIN || 'claude' } = opts;
  // `opts.env`: a caller under `--env-file` passes claudeSubscriptionEnv() (claude-cli-env.mjs) so the child gets an
  // allowlist, not every production variable (#636). Without it, the parent's env minus the API key, as before.
  const env = { ...(opts.env || process.env) };
  delete env.ANTHROPIC_API_KEY; // subscription only
  const t0 = Date.now();
  let args;
  try { args = claudeCliArgs(opts); } catch (e) { return Promise.resolve({ ok: false, text: '', usage: null, costUsd: null, ms: 0, effort: null, error: String(e) }); }
  const effort = effortOf(args);
  return new Promise((resolve) => {
    let out = '', err = '';
    let p;
    try {
      p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env, cwd: cwd || emptyDir() });
    } catch (e) {
      resolve({ ok: false, text: '', usage: null, costUsd: null, ms: 0, effort, error: String(e) });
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
      const usage = e ? { input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_create: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, thinking: u.output_tokens_details?.thinking_tokens ?? null } : null;
      const ok = !!e && !e.is_error && typeof e.result === 'string';
      // The model that answered (the CLI resolves an alias like 'haiku'), for provenance.
      const model = resolvedModel(e?.modelUsage);
      const requested = opts.model || 'sonnet';
      const r = { ok, text: ok ? e.result : '', usage, costUsd: e?.total_cost_usd ?? null, ms: Date.now() - t0, model, effort,
        error: ok ? null : (e?.result || err.trim().slice(-300) || `exit ${code}`) };
      if (usageLog) {
        // `model` is the exact id that answered and `model_requested` the alias asked for, as the page writers record
        // them (scripts/batch/claude-translate.mjs). Until 2026-12-08 this row kept only the alias, so a judge's log
        // could not say which version judged. A call that failed before answering has no resolved id: the alias stands.
        try { fs.appendFileSync(usageLog, JSON.stringify({ ts: new Date().toISOString(), job: process.env.JOB_NAME || null, label, model: model || requested, model_requested: requested, effort, ok, ms: r.ms, ...usage, cost_usd: r.costUsd }) + '\n'); } catch { /* best effort */ }
      }
      resolve(r);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(prompt);
  });
}

/**
 * A reply that means the subscription's limit, not a failed call. The same pattern scripts/batch/claude-ocr.mjs and
 * claude-translate.mjs each hold inline (they spawn the CLI themselves); a caller that sees it stops its run.
 */
export const CLAUDE_USAGE_LIMIT = /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage|rate.?limit|\b429\b|resets? (?:at )?\d/i;

/**
 * A text-only task whose prompt asks for its answer between <<<BEGIN>>> / <<<END>>> markers: the Claude twin of
 * agy-cli.mjs gatedTextCall, with the SAME result fields a lane reads ({ answer, problem, cls, usage, calls }), so a
 * step written for one CLI can be handed the other (#2166: the notes step could only call agy). One clean call
 * (claudeCall: empty folder, no tools, subscription only, an allowlisted env), tried again while it fails or comes back
 * empty, never after a usage-limit reply.
 *   cls      null when the model answered; 'quota' on a usage limit (the caller stops); 'error' or 'empty' otherwise.
 *   answer   the text between the markers; `problem` says why the reply is not a clean one (agy-cli.mjs unwrapRead).
 *   model    the exact id that answered (the CLI resolves an alias), for provenance; `effort` and `cost_usd` beside it.
 * `call` is claudeCall unless a test passes its own.
 */
export async function claudeGatedTextCall(prompt, { model = 'sonnet', attempts = 2, label = '', env, effort, timeoutMs, call = claudeCall } = {}) {
  const { unwrapRead } = await import('./agy-cli.mjs');
  const childEnv = env ?? (await import('./claude-cli-env.mjs')).claudeSubscriptionEnv();
  let r, calls = 0;
  while (calls < attempts) {
    r = await call(prompt, { model, label, env: childEnv, ...(effort && { effort }), ...(timeoutMs && { timeoutMs }) });
    calls++;
    if (r.ok && r.text.trim()) break;
    if (CLAUDE_USAGE_LIMIT.test(r.error || '')) return { answer: '', problem: null, cls: 'quota', err: r.error, usage: r.usage ?? null, calls, model: r.model ?? null, effort: r.effort ?? null };
  }
  if (!r.ok || !r.text.trim()) return { answer: '', problem: null, cls: r.ok ? 'empty' : 'error', err: r.error ?? null, usage: r.usage ?? null, calls, model: r.model ?? null, effort: r.effort ?? null };
  const { text: answer, problem } = unwrapRead(r.text);
  return { answer, problem, cls: null, usage: r.usage ?? null, calls, model: r.model ?? null, effort: r.effort ?? null, cost_usd: r.costUsd ?? null, secs: r.ms / 1000 };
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
