#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/meter.mjs reads /quota before and after a fixed BENCH batch on one idle pool;
// it cannot see production, where many lanes share three pools and pick one per chunk (scripts/lib/agy-pools.mjs).
// scripts/lib/agy-cli.mjs logCallUsage writes /root/agy-quota/usage/<date>.jsonl (job, model, tokens) but not the
// agy home a call ran on, and the agy CLI prunes its own per-home logs after about two days. This samples both
// before they go: the pools' /quota, and one line per CLI invocation per home (v3 #1514 Part B).
/**
 * meter (v3 #1514 Part B): what a Gemini 4 Hydrogen Low call costs on the production pools.
 *
 *   node --env-file=… scripts/eval/hydrogen-pf-1514/meter.mjs sample --out=DIR [--every=1200] [--until=ISO]
 *       Every --every seconds: /quota of each agy home (HOME set to the named home, through agy-guard's AGY_HOME; the
 *       default login with HOME=/root), appended to DIR/quota.jsonl; and every CLI log file not seen before, per home,
 *       summarised to DIR/cli-calls.jsonl {home, file, start, model, conversation, bytes}. A file with no
 *       conversation is a /quota read (it spends nothing).
 *   node --env-file=… scripts/eval/hydrogen-pf-1514/meter.mjs report --out=DIR --from=ISO --to=ISO [--usage-dir=/root/agy-quota/usage]
 *       Calls per home (and per task, by joining each call to the usage log's row by start time and model) against
 *       each home's weekly /quota movement over the window: share of a week per call.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseQuota } from '../../lib/agy-pools.mjs';
import { POOL_HOMES } from '../../lib/agy-pools.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
export const HOMES = Object.freeze(['default', ...POOL_HOMES.map((h) => path.basename(h))]);
const homeDir = (h) => (h === 'default' ? '/root' : `/root/${h}`);
const logDir = (h) => path.join(homeDir(h), '.gemini', 'antigravity-cli', 'log');
const MODEL = 'gemini-4-hydrogen-low';

/** /quota of one home: through agy-guard, which exports HOME=AGY_HOME (agy itself ignores AGY_HOME, #1476). */
export function readQuota(h) {
  const env = { ...process.env };
  if (h === 'default') { delete env.AGY_HOME; env.HOME = '/root'; } else env.AGY_HOME = homeDir(h);
  const r = spawnSync('agy', ['-p', '/quota', '--output-format', 'json', '--model', MODEL], { encoding: 'utf8', timeout: 90_000, env, cwd: '/tmp' });
  return parseQuota(r.stdout);
}

/** cli-YYYYMMDD_HHMMSS.log → ISO start (the CLI names its log by local time; this box runs UTC). */
export const fileStart = (f) => { const m = f.match(/cli-(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)\.log$/); return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null; };

/** One CLI log → { model, conversation }: a generation call opens a conversation; a /quota read does not. */
export function summariseLog(text) {
  const model = text.match(/model="([^"]+)"/)?.[1] ?? text.match(/Resolving model (\S+)/)?.[1] ?? null;
  // "Creating new cascade trajectory" opens a generation call (2026-12-01: 11:40-12:05Z it matched the usage log; the
  // conversation-detail line missed about one call in nine).
  // The call's workspace names the lane that made it (/root/jobs/cli-ocr-reread/... is the correct lane, and so on).
  const workspace = text.match(/workspaceDirs=\[([^\]\s]+)/)?.[1] ?? null;
  return { model, conversation: /Creating new cascade trajectory|Streaming conversation [0-9a-f]{8}-/.test(text), workspace };
}

function sampleOnce(out, seen) {
  const at = new Date().toISOString();
  for (const h of HOMES) {
    const q = readQuota(h);
    fs.appendFileSync(path.join(out, 'quota.jsonl'), JSON.stringify({ at, home: h, ...(q ?? { error: 'no reply' }) }) + '\n');
  }
  let n = 0;
  for (const h of HOMES) {
    let files = [];
    try { files = fs.readdirSync(logDir(h)).filter((f) => f.endsWith('.log')); } catch { continue; }
    // The newest few may still be running: summarise a file once it has not changed for 10 minutes.
    for (const f of files) {
      const k = `${h}/${f}`;
      if (seen.has(k)) continue;
      const p = path.join(logDir(h), f);
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (Date.now() - st.mtimeMs < 600e3) continue;
      const s = summariseLog(fs.readFileSync(p, 'utf8'));
      fs.appendFileSync(path.join(out, 'cli-calls.jsonl'), JSON.stringify({ home: h, file: f, start: fileStart(f), end: new Date(st.mtimeMs).toISOString(), ...s, bytes: st.size }) + '\n');
      seen.add(k); n++;
    }
  }
  console.log(`${at} sampled: ${n} new CLI logs`);
}

async function sample() {
  const out = path.resolve(arg('out'));
  fs.mkdirSync(out, { recursive: true });
  const every = Number(arg('every', 1200)) * 1000, until = Date.parse(arg('until', '2099-01-01'));
  const seen = new Set();
  try { for (const l of fs.readFileSync(path.join(out, 'cli-calls.jsonl'), 'utf8').split('\n')) if (l) { const r = JSON.parse(l); seen.add(`${r.home}/${r.file}`); } } catch {}
  while (Date.now() < until) {
    try { sampleOnce(out, seen); } catch (e) { console.error(`sample failed: ${e.message}`); }
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Task of a call, from the lane directory its workspace sits in (/root/jobs/<lane>/...). */
export function taskOfWorkspace(ws = '') {
  // claude-translate seals its workspace under /tmp/claude-translate-sealed/<basename of --out>/; agy-cli.mjs under
  // /tmp/agy-<task>-XXXXXX. This eval's own translations are the --out=.../partA/tr run.
  const sealed = ws.match(/^\/tmp\/claude-translate-sealed\/([^/]+)/)?.[1];
  if (sealed) return sealed === 'tr' ? 'eval' : 'translate';
  const tmpTask = ws.match(/^\/tmp\/agy-([a-z]+)-/)?.[1];
  if (tmpTask) return /translat/.test(tmpTask) ? 'translate' : /ocr|image|read/.test(tmpTask) ? 'ocr' : 'enrich';
  const lane = ws.match(/^\/root\/jobs\/([^/]+)/)?.[1] ?? '';
  if (!lane) return 'unknown';
  // The production lanes' directories; any other /root/jobs/<job>/ is an eval or a one-off job.
  if (!/^(english-repair|cli-|picture-derive|catalog)/.test(lane)) return 'eval';
  if (/reread|correct/.test(lane)) return 'correct';
  if (/translat|english/.test(lane)) return 'translate';
  if (/ocr/.test(lane)) return 'ocr';
  if (/catalog|enrich|picture|topic|metadata|summary|chapter|place/.test(lane)) return 'enrich';
  return `other:${lane}`;
}

/** Task of a usage-log job name. */
export function taskOf(job = '') {
  if (/correct/.test(job)) return 'correct';
  if (/ocr|first-read|reread|read-lane/.test(job)) return 'ocr';
  if (/translat|english|siku/.test(job)) return 'translate';
  if (/catalog|enrich|picture|topic|metadata|summary|chapter|place/.test(job)) return 'enrich';
  return 'other';
}

function report() {
  const out = path.resolve(arg('out'));
  const from = arg('from'), to = arg('to');
  const rows = (f) => { try { return fs.readFileSync(path.join(out, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const calls = rows('cli-calls.jsonl').filter((c) => c.conversation && c.start >= from && c.start < to);
  const quota = rows('quota.jsonl').filter((q) => q.weekly != null);
  // Usage rows in the window (job, model, start = at - secs), for the task split.
  const udir = arg('usage-dir', '/root/agy-quota/usage');
  const usage = [];
  for (const f of fs.readdirSync(udir).filter((f) => f.endsWith('.jsonl'))) for (const l of fs.readFileSync(path.join(udir, f), 'utf8').split('\n')) {
    if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (r.not_called) continue;
    const start = new Date(Date.parse(r.at) - (r.secs ?? 0) * 1000).toISOString();
    if (start >= from && start < to) usage.push({ ...r, start, used: false });
  }
  usage.sort((a, b) => a.start.localeCompare(b.start));
  // Join: same model, start within 3 s; nearest unused usage row wins.
  for (const c of calls) {
    const t = Date.parse(c.start);
    let best = null;
    for (const u of usage) {
      if (u.used || u.model !== c.model) continue;
      const d = Math.abs(Date.parse(u.start) - t);
      if (d <= 3000 && (!best || d < best.d)) best = { u, d };
    }
    if (best) { best.u.used = true; c.job = best.u.job; c.usage = best.u.usage; }
    c.task = c.workspace ? taskOfWorkspace(c.workspace) : c.job ? taskOf(c.job) : 'unjoined';
  }
  const res = { from, to, homes: {} };
  for (const h of HOMES) {
    const qs = quota.filter((q) => q.home === h && q.at >= from && q.at <= to).sort((a, b) => a.at.localeCompare(b.at));
    const first = qs[0], last = qs[qs.length - 1];
    // Calls are counted between the first and the last /quota read, the span the movement covers.
    const cs = calls.filter((c) => c.home === h && first && c.start >= first.at && c.start < last.at);
    // A weekly window that reset inside the span cannot be read as one movement.
    const sameWindow = first && last && first.weeklyReset === last.weeklyReset;
    const used = sameWindow ? first.weekly - last.weekly : null;
    const byModel = {}, byTask = {};
    for (const c of cs) { byModel[c.model] = (byModel[c.model] ?? 0) + 1; if (c.model === MODEL) byTask[c.task] = (byTask[c.task] ?? 0) + 1; }
    const hyd = byModel[MODEL] ?? 0;
    res.homes[h] = { calls: cs.length, by_model: byModel, hydrogen_by_task: byTask, quota_first: first ?? null, quota_last: last ?? null, weekly_used: used,
      share_per_call: used != null && cs.length ? used / cs.length : null, hydrogen_only: hyd === cs.length,
      tokens: cs.filter((c) => c.usage).reduce((a, c) => ({ n: a.n + 1, in: a.in + (c.usage.input_tokens ?? 0), out: a.out + (c.usage.output_tokens ?? 0), think: a.think + (c.usage.thinking_tokens ?? 0) }), { n: 0, in: 0, out: 0, think: 0 }) };
  }
  console.log(JSON.stringify(res, null, 1));
}

const cmd = process.argv[2];
if (cmd === 'sample') await sample();
else if (cmd === 'report') report();
else { console.error('usage: meter.mjs sample --out=DIR [--every=S] [--until=ISO] | report --out=DIR --from=ISO --to=ISO'); process.exit(2); }
