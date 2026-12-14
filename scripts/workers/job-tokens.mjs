#!/usr/bin/env node
// PRIOR ART: scripts/workers/claude-usage-ledger.mjs counts every transcript on a box into /admin/tokens, by session
//   and day, after the fact; it cannot see claudeCall() calls (no transcript) or agy calls, and it does not answer
//   "what did THIS job use?". This reads the same transcript lines with the same rule (assistant line, message.id,
//   usage, model not <synthetic>, once per id) for one job's folders only, and adds the job's two call logs.
/**
 * job-tokens.mjs — the token total of one claude-job (#1879), for its end record in the job ledger.
 *
 *   node scripts/workers/job-tokens.mjs --job <name> [--transcripts <dir>]… [--calls <claude-calls.jsonl>]
 *                                       [--agy-dir <dir>] [--since <ISO time>]
 *
 * Three sources, each by model:
 *   session  the job's own Claude Code session(s) and its subagents: every *.jsonl under each --transcripts folder
 *   calls    per-item `claude -p` calls made with claudeCall() inside the job ($JOB_SCRATCH/claude-calls.jsonl)
 *   agy      Gemini CLI calls whose usage row names this job (claude_job), from --agy-dir/<day>.jsonl since --since,
 *            keyed '<agy account>/<model>': each agy login has its own quota (the Claude login is the record's account)
 * Prints one JSON line. total_tokens adds every kind (input, output, cache reads and writes, thinking) unweighted:
 * the parts are kept so a reader can weight them. Subscription calls bill $0; tokens are what the weekly limit spends.
 * Never fails: a missing source is an empty one, and an unreadable line is skipped.
 */
import fs from 'node:fs';
import path from 'node:path';

const add = (o, k, v) => { if (typeof v === 'number' && v) o[k] = (o[k] || 0) + v; };

function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    // Follow a linked folder (link_transcripts moves a job's folder to the job disk and leaves a link).
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) { try { isDir = fs.statSync(p).isDirectory(); } catch { continue; } }
    if (isDir) walk(p, out); else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function lines(file) {
  let s = '';
  try { s = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of s.split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)); } catch { /* partial line */ } }
  return out;
}

/** The job's session transcripts, counted once per message id. */
export function sessionTokens(dirs) {
  const seen = new Set(), by = {};
  for (const f of [...new Set(dirs.flatMap((d) => walk(d)))]) {
    for (const d of lines(f)) {
      const m = d?.message, u = m?.usage;
      if (d?.type !== 'assistant' || !m?.id || !u || m.model === '<synthetic>' || seen.has(m.id)) continue;
      seen.add(m.id);
      const r = (by[m.model || 'unknown'] ??= {});
      add(r, 'requests', 1); add(r, 'input', u.input_tokens); add(r, 'output', u.output_tokens);
      add(r, 'cache_read', u.cache_read_input_tokens); add(r, 'cache_write', u.cache_creation_input_tokens);
    }
  }
  return by;
}

/**
 * claudeCall() rows (scripts/lib/claude-cli.mjs): {model, model_requested, ok, input, cache_read, cache_create, output}.
 * `model` is the exact id that answered (the same key the session transcripts use); rows written before 2026-12-08,
 * and calls that failed before answering, carry the alias ('haiku').
 */
export function callTokens(file) {
  const by = {};
  for (const d of file ? lines(file) : []) {
    const r = (by[d.model || 'unknown'] ??= {});
    add(r, 'calls', 1); add(r, 'input', d.input); add(r, 'output', d.output);
    add(r, 'cache_read', d.cache_read); add(r, 'cache_write', d.cache_create);
  }
  return by;
}

/** agy usage rows naming this job (scripts/lib/agy-cli.mjs logCallUsage), from day files on or after `since`. */
export function agyTokens(dir, job, since) {
  const by = {};
  if (!dir || !job) return by;
  const day0 = since ? String(since).slice(0, 10) : '';
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= day0); } catch { return by; }
  for (const f of files) {
    for (const d of lines(path.join(dir, f))) {
      if (d.claude_job !== job || d.not_called || (since && d.at < since)) continue;
      const r = (by[`${d.account || 'unknown'}/${d.model || 'unknown'}`] ??= {}), u = d.usage || {};
      add(r, 'calls', 1); add(r, 'input', u.input_tokens); add(r, 'output', u.output_tokens);
      add(r, 'thinking', u.thinking_tokens); add(r, 'cache_read', u.cache_read_tokens);
    }
  }
  return by;
}

const KINDS = ['input', 'output', 'cache_read', 'cache_write', 'thinking'];
export function jobTokens({ job, transcripts = [], calls, agyDir, since }) {
  const r = { session: sessionTokens(transcripts), calls: callTokens(calls), agy: agyTokens(agyDir, job, since) };
  let total = 0;
  for (const src of Object.values(r)) for (const m of Object.values(src)) for (const k of KINDS) total += m[k] || 0;
  return { ...r, total_tokens: total };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2), opt = { transcripts: [] };
  for (let i = 0; i < a.length; i++) {
    const k = a[i], v = a[i + 1];
    if (k === '--transcripts') { opt.transcripts.push(v); i++; }
    else if (k === '--calls') { opt.calls = v; i++; }
    else if (k === '--agy-dir') { opt.agyDir = v; i++; }
    else if (k === '--since') { opt.since = v; i++; }
    else if (k === '--job') { opt.job = v; i++; }
  }
  try { console.log(JSON.stringify(jobTokens(opt))); } catch { console.log('null'); }
}
