/**
 * web-origin-raise — raises the web-origin Worker's shares by itself, one step per clean day (#1554).
 *
 * PRIOR ART: scripts/audit/web-origin-fallbacks.mjs (the stop: judges every 5 minutes, pages, never changes a
 * share; its log is this job's evidence and its MAX_SHARE / MIN_FALLBACKS are this job's rule);
 * scripts/maintenance/model-swap.mjs (a box job that opens its own PR from a worktree: copied in shape).
 * Nothing raised a share before this: every raise was a person running wrangler from the laptop.
 *
 * Why: moving the anonymous traffic off Vercel (#1554) is a ladder of shares, each raised after a clean day at
 * the one before. Each raise waited on a session being open at the right hour; the 4 December batch waited four.
 *
 * The ladder: workers/web-origin/raise-ladder.json on origin/main. A step applies when every var it names is live
 * at its first value. `"paused": true` there stops every raise.
 *
 * A clean day (cleanDay()), all of:
 *   - the live Worker was deployed DAY_H (24) hours ago or more (Cloudflare's deployments list);
 *   - the stop ran through the whole day (at least MIN_RUNS runs, no gap over MAX_GAP_MIN) and every run was ok,
 *     on its announced level, on its own reading, and on the stop's own rule applied to every failed/sent pair the
 *     line prints (a single bad run prints the announced `ok`); the Vercel standby ok on every run;
 *   - neither web box had a minute at CPU_PEAK (30%: a step doubles a slice) of its cores or more, outside the RELEASE_SETTLE_MIN (25)
 *     minutes after a release (07, 13, 19 UTC: a box build pegs the CPU, measured 1,578 of 1,600 at 19:06 on
 *     7 Dec);
 *   - nothing on origin/main that the live Worker lacks, other than the step itself (undeployedChanges()): every
 *     [vars] value on main equals the live one; no commit since that deploy touched workers/web-origin/src; no
 *     commit since then changed a line of wrangler.toml that is neither a comment nor a [vars] value (routes,
 *     bindings). A deploy ships the whole Worker, and another change is a person's to ship. Commit times alone
 *     cannot say this: a share is deployed first and recorded on main by PR after (#1932 merged after its deploy).
 *
 * A raise is two halves, so nothing is deployed that is not on main:
 *   1. live == main, the next step's day is clean, no raise PR open → open a PR changing those lines of
 *      wrangler.toml (tier:auto: it merges itself when CI is green).
 *   2. main is exactly that step ahead of live (merged by a "web-origin raise:" commit), the day still clean, not
 *      in a release window → deploy a fresh origin/main tree with the token on this box, read every var back,
 *      comment on the issue, one default-priority ntfy with the undo. A failed deploy or read-back pages high.
 * Anything else (live off the ladder, main and live apart in another way) is logged and left to a person.
 *
 * Undo (a person, on main): `node scripts/maintenance/web-origin-raise.mjs --lower` deploys origin/main with the
 * last step's vars back at their first values and pauses this job on this box (state file) until `--resume`. Then
 * revert the raise on main by PR before `--resume`, or the job deploys main's value again.
 *
 * Usage, on main (needs /root/.cf-web-origin-token, /root/.hcloud.env, gh logged in):
 *   set -a; . ./.env.production.local; . /root/.hcloud.env; set +a; node scripts/maintenance/web-origin-raise.mjs [--dry-run] [--json]
 *   --dry-run  judge and print; no PR, no deploy, no page, no state write (WEB_ORIGIN_RAISE_LADDER_FILE: read the
 *              ladder from a file instead of origin/main, dry runs only).  --lower / --resume as above.
 * Exit: 0 (raised, waited or nothing to do), 1 (a deploy or read-back failed), 2 (could not read what it needs).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_SHARE, MIN_FALLBACKS } from '../audit/web-origin-fallbacks.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
export const SCRIPT = 'sourcelibrary-web-origin';
export const WORKER_DIR = 'workers/web-origin';
export const LADDER_PATH = `${WORKER_DIR}/raise-ladder.json`;
export const TOML_PATH = `${WORKER_DIR}/wrangler.toml`;
export const RAISE_PREFIX = 'web-origin raise:';
export const BRANCH_PREFIX = 'web-origin-raise/';
export const WRANGLER = 'wrangler@4.169.1';
export const DAY_H = 24;
export const RUN_EVERY_MIN = 5;
export const MIN_RUNS = 276; // of 288 in a day: twelve missed runs at most
export const MAX_GAP_MIN = 15;
// 30%, not 60%: every step doubles a slice (50 → 100, 25 → 50), so a box must have the room to double. Outside
// releases the boxes measured p99 about 9% (150 of 1,600) on 7-8 Dec.
export const CPU_PEAK = 0.3;
export const RELEASE_HOURS = [7, 13, 19];
export const RELEASE_SETTLE_MIN = 25;
export const RELEASE_LEAD_MIN = 10;
export const WEB_BOXES = ['sl-web-2', 'sl-web-3'];
const LOGS = ['/var/log/sourcelibrary/web-origin-fallbacks.log.1', '/var/log/sourcelibrary/web-origin-fallbacks.log'];
const TOKEN_FILE = process.env.WEB_ORIGIN_DEPLOY_TOKEN_FILE || '/root/.cf-web-origin-token';
const STATE_FILE = process.env.WEB_ORIGIN_RAISE_STATE || '/var/lib/sourcelibrary/web-origin-raise.json';

// ---------- pure ----------

/** One run of the stop from a log line, or null. Standby lines are their own kind. Pure. */
export function parseStopLine(line) {
  const m = line.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z) (standby: (?:TEST )?)?(\w+)(?: \(this run: (\w+)\))?: (.*)$/);
  if (!m) return null;
  return { at: Date.parse(m[1]), standby: Boolean(m[2]), level: m[3], observed: m[4] ?? m[3], summary: m[5] };
}

/** Every failed/sent pair a stop line prints ("1 of 519 box misses failed", "pages 0/192", "web3 1/219") that breaks the stop's own rule. Pure. */
export function badPairs(summary, { maxShare = MAX_SHARE, minFailed = MIN_FALLBACKS } = {}) {
  const bad = [];
  // not a status pair in a cause note ("Caddy answers 502/503 ×1")
  for (const m of summary.matchAll(/(\d+)(?: of |\/)(\d+)(?!\d|\s*×)/g)) {
    const failed = Number(m[1]), sent = Number(m[2]);
    if (failed >= minFailed && sent > 0 && failed / sent > maxShare) bad.push(m[0]);
  }
  return bad;
}

/** The stop's runs in [from, to] judged for a clean day. Pure. */
export function judgeStopLog(text, from, to) {
  const runs = [], standby = [], problems = [];
  for (const line of text.split('\n')) {
    const r = parseStopLine(line);
    if (!r || r.at < from || r.at > to) continue;
    (r.standby ? standby : runs).push(r);
  }
  runs.sort((a, b) => a.at - b.at);
  const iso = (t) => new Date(t).toISOString().slice(0, 16) + 'Z';
  for (const r of runs) {
    if (r.level !== 'ok') problems.push(`stop ${r.level} at ${iso(r.at)}`);
    else if (r.observed !== r.level) problems.push(`stop read ${r.observed} at ${iso(r.at)}`);
    else {
      const bad = badPairs(r.summary);
      if (bad.length) problems.push(`stop over 2% at ${iso(r.at)} (${bad.slice(0, 3).join(', ')})`);
    }
  }
  for (const s of standby) if (s.level !== 'ok' || s.observed !== 'ok') problems.push(`standby ${s.level}${s.observed !== s.level ? ` (this run: ${s.observed})` : ''} at ${iso(s.at)}`);
  if (runs.length < MIN_RUNS) problems.push(`only ${runs.length} runs of the stop in the day (at least ${MIN_RUNS})`);
  const edges = [from, ...runs.map((r) => r.at), to];
  let gap = 0, gapAt = from;
  for (let i = 1; i < edges.length; i++) if (edges[i] - edges[i - 1] > gap) { gap = edges[i] - edges[i - 1]; gapAt = edges[i - 1]; }
  if (gap > MAX_GAP_MIN * 60_000) problems.push(`no run of the stop for ${Math.round(gap / 60_000)} min from ${iso(gapAt)}`);
  // one line per kind is enough to read; the count says how many
  const kinds = new Map();
  for (const p of problems) { const k = p.replace(/ at .*/, ''); kinds.set(k, (kinds.get(k) ?? []).concat(p)); }
  const summary = [...kinds.values()].map((ps) => (ps.length > 1 ? `${ps[0]} (and ${ps.length - 1} more)` : ps[0]));
  return { runs: runs.length, standbyRuns: standby.length, problems: summary };
}

/** True while a release may be building on the boxes: RELEASE_LEAD_MIN before to RELEASE_SETTLE_MIN after 07, 13, 19 UTC. Pure. */
export function inReleaseWindow(t) {
  const d = new Date(t);
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  return RELEASE_HOURS.some((h) => min >= h * 60 - RELEASE_LEAD_MIN && min < h * 60 + RELEASE_SETTLE_MIN);
}

/** CPU samples ([unixSeconds, percentOfOneCore]) at or over the peak, outside release windows. Pure. */
export function cpuPeaks(values, cores, { peak = CPU_PEAK } = {}) {
  const line = cores * 100 * peak;
  return values.filter(([t, v]) => Number(v) >= line && !inReleaseWindow(Number(t) * 1000));
}

/** The step to raise next, from live values: { step, index } | { done: true } | { off: reason }. Pure. */
export function nextStep(ladder, live) {
  const steps = ladder.steps ?? [];
  const at = (step, k) => Object.entries(step.set).every(([v, pair]) => live[v] === pair[k]);
  const i = steps.findIndex((s) => at(s, 0));
  if (i >= 0) return { step: steps[i], index: i };
  if (steps.length && at(steps[steps.length - 1], 1)) return { done: true };
  return { off: `live ${Object.keys(Object.assign({}, ...steps.map((s) => s.set))).map((v) => `${v}=${live[v] ?? '(unset)'}`).join(' ')} matches no step of the ladder` };
}

/** `NAME = "value"` lines of a wrangler.toml [vars] table. Pure. */
export function tomlVars(text) {
  const out = {};
  let inVars = false;
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) { inVars = h[1].trim() === 'vars'; continue; }
    const m = inVars && line.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*"([^"]*)"\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** wrangler.toml with each var of `set` moved from its first to its second value, a dated comment above each line. Throws unless each line is there exactly once at its first value. Pure. */
export function tomlRaise(text, set, { at, note }) {
  let out = text;
  for (const [name, [from, to]] of Object.entries(set)) {
    const line = `${name} = "${from}"`;
    const n = out.split('\n').filter((l) => l === line).length;
    if (n !== 1) throw new Error(`wrangler.toml has ${n} lines "${line}", expected 1`);
    out = out.replace(`\n${line}\n`, `\n# "${to}" since ${at} (scripts/maintenance/web-origin-raise.mjs, ${note}). Back: \`node scripts/maintenance/web-origin-raise.mjs --lower\` on main.\n${name} = "${to}"\n`);
  }
  return out;
}

/** Whether main is exactly one ladder step ahead of live: { step } or null. Pure. */
export function pendingDeploy(ladder, live, main) {
  const names = new Set((ladder.steps ?? []).flatMap((s) => Object.keys(s.set)));
  for (const step of ladder.steps ?? []) {
    const inStep = (v) => v in step.set;
    if (!Object.entries(step.set).every(([v, [from, to]]) => live[v] === from && main[v] === to)) continue;
    if ([...names].every((v) => inStep(v) || live[v] === main[v])) return { step };
  }
  return null;
}

/** The whole verdict for a clean day. Pure. */
export function cleanDay({ now, lastDeployAt, stop, peaks, undeployed }) {
  const reasons = [];
  const ageH = (now - lastDeployAt) / 3_600_000;
  if (!(ageH >= DAY_H)) reasons.push(`the live Worker was deployed ${ageH.toFixed(1)} h ago (a day is ${DAY_H} h)`);
  reasons.push(...stop.problems);
  for (const [box, list] of Object.entries(peaks)) if (list.length) {
    const top = list.reduce((a, b) => (Number(b[1]) > Number(a[1]) ? b : a));
    reasons.push(`${box} CPU at or over ${CPU_PEAK * 100}% in ${list.length} minute(s), highest ${Math.round(top[1])} at ${new Date(top[0] * 1000).toISOString().slice(0, 16)}Z`);
  }
  if (undeployed.length) reasons.push(`not yet deployed on main: ${undeployed.slice(0, 3).join('; ')}`);
  return { clean: reasons.length === 0, reasons };
}

export function stepText(step) {
  return Object.entries(step.set).map(([v, [from, to]]) => `${v} ${from} → ${to}`).join(', ');
}

// ---------- reads ----------

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, ...opts });
const git = (...a) => { const r = sh('git', a); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr.trim()}`); return r.stdout; };

async function cf(pathname, token, account) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${SCRIPT}${pathname}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.success) throw new Error(`Cloudflare ${pathname}: HTTP ${r.status} ${JSON.stringify(j.errors ?? '').slice(0, 200)}`);
  return j.result;
}

async function liveWorker(token, account) {
  const [settings, deps] = await Promise.all([cf('/settings', token, account), cf('/deployments', token, account)]);
  const vars = Object.fromEntries(settings.bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text]));
  const last = deps.deployments?.[0];
  if (!last) throw new Error('Cloudflare lists no deployment');
  return {
    vars, lastDeployAt: Date.parse(last.created_on), version: last.versions?.[0]?.version_id,
    // a rollback or a dashboard deploy can put OLDER code live with a NEWER date: then commit times say nothing
    plainDeploy: last.source === 'wrangler' && last.annotations?.['workers/triggered_by'] === 'deployment' && last.versions?.length === 1,
    how: `${last.source ?? '?'}/${last.annotations?.['workers/triggered_by'] ?? '?'}${last.versions?.length > 1 ? ', split across versions' : ''}`,
  };
}

async function boxPeaks(now) {
  const tok = process.env.HCLOUD_TOKEN;
  if (!tok) throw new Error('HCLOUD_TOKEN not set (/root/.hcloud.env)');
  const get = async (u) => { const r = await fetch(`https://api.hetzner.cloud/v1${u}`, { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error(`Hetzner ${u.split('?')[0]}: HTTP ${r.status}`); return r.json(); };
  const out = {};
  for (const name of WEB_BOXES) {
    const s = (await get(`/servers?name=${name}`)).servers?.[0];
    if (!s) throw new Error(`Hetzner lists no server ${name}`);
    const values = [];
    // four 6-hour reads: a day in one read comes back averaged to ~3 minutes, which hides a one-minute peak
    for (let k = 4; k > 0; k--) {
      const start = new Date(now - k * 6 * 3_600_000).toISOString(), end = new Date(now - (k - 1) * 6 * 3_600_000).toISOString();
      const j = await get(`/servers/${s.id}/metrics?type=cpu&start=${start}&end=${end}&step=60`);
      values.push(...(j.metrics?.time_series?.cpu?.values ?? []));
    }
    if (values.length < 1000) throw new Error(`Hetzner gave ${values.length} CPU minutes for ${name}, expected about 1,440`);
    out[name] = cpuPeaks(values, s.server_type.cores);
  }
  return out;
}

/** Changed lines of a wrangler.toml diff that are neither comments, blanks nor `NAME = "value"` lines. Pure. */
export function structuralTomlLines(diff) {
  return diff.split('\n')
    .filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l))
    .map((l) => l.slice(1).trim())
    .filter((l) => l && !l.startsWith('#') && !/^[A-Z_][A-Z0-9_]*\s*=\s*"[^"]*"$/.test(l));
}

/** [vars] on main that differ from live, leaving out `skip` (the step being deployed). Pure. */
export function varsDrift(main, live, skip = []) {
  return [...new Set([...Object.keys(main), ...Object.keys(live)])]
    .filter((v) => !skip.includes(v) && main[v] !== live[v])
    .map((v) => `${v} is "${main[v] ?? '(unset)'}" on main, "${live[v] ?? '(unset)'}" live`);
}

function undeployedChanges(lastDeployAt, mainVars, liveVars, skip) {
  const since = `--since=${new Date(lastDeployAt - 3_600_000).toISOString()}`;
  const after = (l) => Date.parse(l.split(' ')[1]) > lastDeployAt;
  const fmt = (l) => { const [h, , ...s] = l.split(' '); return `${h} ${s.join(' ')}`; };
  const commits = (p) => git('log', '--format=%h %cI %s', since, 'origin/main', '--', p).split('\n').filter(Boolean).filter(after);
  const out = varsDrift(mainVars, liveVars, skip);
  for (const l of commits(`${WORKER_DIR}/src`)) out.push(`Worker code: ${fmt(l)}`);
  for (const l of commits(TOML_PATH)) {
    const lines = structuralTomlLines(git('show', '--format=', l.split(' ')[0], '--', TOML_PATH));
    if (lines.length) out.push(`wrangler.toml: ${fmt(l)} (${lines.slice(0, 2).join(' | ')})`);
  }
  return out;
}

const readState = () => { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } };
const writeState = (s) => { mkdirSync(path.dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(s, null, 1) + '\n'); };

// ---------- acts ----------

function openRaisePr(ladder, step, evidence, now) {
  const at = new Date(now).toISOString().slice(0, 16) + 'Z';
  const branch = `${BRANCH_PREFIX}${at.replace(/[:]/g, '').toLowerCase()}`;
  const wt = path.join(tmpdir(), `web-origin-raise-pr-${process.pid}`);
  git('worktree', 'add', '-q', '-b', branch, wt, 'origin/main');
  try {
    const g = (...a) => { const r = sh('git', a, { cwd: wt }); if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr.trim()}`); };
    const file = path.join(wt, TOML_PATH);
    writeFileSync(file, tomlRaise(readFileSync(file, 'utf8'), step.set, { at, note: `#${ladder.issue}, after a clean day` }));
    const title = `${RAISE_PREFIX} ${step.name} (${stepText(step)}) (#${ladder.issue})`;
    g('add', TOML_PATH);
    g('commit', '-q', '-s', '-m', `${title}\n\n${evidence}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`);
    g('push', '-q', 'origin', `HEAD:${branch}`);
    const body = [
      `The next step of \`${LADDER_PATH}\`, opened by \`scripts/maintenance/web-origin-raise.mjs\` on main after a clean day.`, '',
      `**Change:** ${stepText(step)}. Merging changes nothing live: the job's next hourly run deploys origin/main once this has merged and the day is still clean, then comments on #${ladder.issue}.`, '',
      '### The clean day', '', evidence, '',
      '### Out of scope', '', 'Any other Worker change; the crawler families home, search and library (each needs its own parity run).', '',
      `**To stop it:** add the \`blocked\` label, or set \`"paused": true\` in \`${LADDER_PATH}\`. Undo after deploy: \`node scripts/maintenance/web-origin-raise.mjs --lower\` on main.`, '',
      `Part of #${ladder.issue}`, '', '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    ].join('\n');
    const bf = path.join(wt, '.pr-body.md');
    writeFileSync(bf, body);
    const pr = sh('gh', ['pr', 'create', '--repo', REPO, '--base', 'main', '--head', branch, '--title', title, '--body-file', bf], { cwd: wt });
    if (pr.status !== 0) {
      sh('git', ['push', '-q', 'origin', '--delete', branch], { cwd: wt }); // no branch left behind each hour
      throw new Error(`gh pr create: ${pr.stderr.trim()}`);
    }
    return pr.stdout.trim();
  } finally {
    sh('git', ['worktree', 'remove', '--force', wt]);
    sh('git', ['branch', '-D', branch]);
  }
}

/** This job's PRs that are open, or were closed unmerged in the last CLOSED_WAIT_D days (a person said no: wait). */
export const CLOSED_WAIT_D = 7;
function raisePrs(now) {
  const r = sh('gh', ['pr', 'list', '--repo', REPO, '--state', 'all', '--limit', '20', '--search', `"${RAISE_PREFIX}" in:title`, '--json', 'number,title,url,state,closedAt']);
  if (r.status !== 0) throw new Error(`gh pr list: ${r.stderr.trim()}`);
  const mine = JSON.parse(r.stdout).filter((p) => p.title.startsWith(RAISE_PREFIX));
  return {
    open: mine.filter((p) => p.state === 'OPEN'),
    refused: mine.filter((p) => p.state === 'CLOSED' && now - Date.parse(p.closedAt) < CLOSED_WAIT_D * 86_400_000),
  };
}

/** Deploy a fresh origin/main tree, with optional var overrides written into its wrangler.toml. */
function deployMain(token, account, { set = null, message }) {
  const wt = path.join(tmpdir(), `web-origin-raise-deploy-${process.pid}`);
  git('worktree', 'add', '-q', '--detach', wt, 'origin/main');
  try {
    if (set) {
      const file = path.join(wt, TOML_PATH);
      let text = readFileSync(file, 'utf8');
      for (const [name, value] of Object.entries(set)) {
        const re = new RegExp(`^${name} = "[^"]*"$`, 'm');
        if (!re.test(text)) throw new Error(`wrangler.toml has no line ${name} = "…"`);
        text = text.replace(re, `${name} = "${value}"`);
      }
      writeFileSync(file, text);
    }
    const r = sh('npx', ['--yes', WRANGLER, 'deploy', '--message', message.slice(0, 100)], {
      // only what wrangler needs: never the production env file's secrets
      cwd: path.join(wt, WORKER_DIR), env: { PATH: process.env.PATH, HOME: process.env.HOME, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_SEND_METRICS: 'false', CI: '1' }, timeout: 300_000,
    });
    if (r.status !== 0) throw new Error(`wrangler deploy exit ${r.status}: ${(r.stderr || r.stdout).trim().split('\n').slice(-5).join(' | ')}`);
    return (r.stdout.match(/Current Version ID: (\S+)/) ?? [])[1] ?? '(version not printed)';
  } finally {
    sh('git', ['worktree', 'remove', '--force', wt]);
  }
}

async function readBack(token, account, want) {
  for (let i = 0; i < 6; i++) {
    const { vars } = await liveWorker(token, account);
    const wrong = Object.entries(want).filter(([v, x]) => vars[v] !== x).map(([v, x]) => `${v}=${vars[v]} (want ${x})`);
    if (!wrong.length) return [];
    if (i === 5) return wrong;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  return [];
}

const page = (title, body, priority = 'default') =>
  ntfyPost(null, { headers: { Title: title, Priority: priority, Tags: 'web-origin,raise' }, body }).catch((e) => console.error(`ntfy failed: ${e.message}`));

const comment = (issue, body) => {
  const r = sh('gh', ['issue', 'comment', String(issue), '--repo', REPO, '--body', `${body}\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)`]);
  if (r.status !== 0) console.error(`gh issue comment: ${r.stderr.trim()}`);
};

// ---------- main ----------

async function main() {
  const args = new Set(process.argv.slice(2));
  const dry = args.has('--dry-run');
  const now = Date.now();
  const say = (what, extra = {}) => {
    console.log(args.has('--json') ? JSON.stringify({ at: new Date(now).toISOString(), what, ...extra }) : `${new Date(now).toISOString()} ${what}${extra.reasons?.length ? ': ' + extra.reasons.join('; ') : ''}`);
  };

  const account = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.R2_ACCOUNT_ID;
  if (!account || !existsSync(TOKEN_FILE)) { say(`cannot run: ${!account ? 'no CLOUDFLARE_ACCOUNT_ID / R2_ACCOUNT_ID' : `no token at ${TOKEN_FILE}`}`); return 2; }
  const token = readFileSync(TOKEN_FILE, 'utf8').trim();
  const state = readState();

  if (args.has('--resume')) { writeState({ ...state, paused: null, resumedAt: new Date(now).toISOString() }); say('resumed'); return 0; }

  git('fetch', '-q', 'origin', 'main');
  // WEB_ORIGIN_RAISE_LADDER_FILE: a ladder from a file, for a --dry-run before the ladder is on main; never acted on
  const ladderFile = dry ? process.env.WEB_ORIGIN_RAISE_LADDER_FILE : null;
  const ladder = JSON.parse(ladderFile ? readFileSync(ladderFile, 'utf8') : git('show', `origin/main:${LADDER_PATH}`));
  const main = tomlVars(git('show', `origin/main:${TOML_PATH}`));
  const live = await liveWorker(token, account);

  if (args.has('--lower')) {
    // the last step whose second values are live: put its first values back
    const last = [...ladder.steps].reverse().find((s) => Object.entries(s.set).every(([v, [, to]]) => live.vars[v] === to));
    if (!last) { say('lower: no ladder step is live at its raised value; nothing to lower'); return 2; }
    const want = Object.fromEntries(Object.entries(last.set).map(([v, [from]]) => [v, from]));
    // a lower ships the whole of origin/main: say what else that carries
    const also = undeployedChanges(live.lastDeployAt, main, live.vars, Object.keys(last.set));
    say(`lower also ships, from origin/main: ${also.length ? also.join('; ') : 'nothing else'}`);
    if (dry) { say(`lower (dry run): would deploy origin/main with ${JSON.stringify(want)} and pause`); return 0; }
    writeState({ ...state, paused: { at: new Date(now).toISOString(), why: `lowered ${last.name}` } });
    const version = deployMain(token, account, { set: want, message: `${RAISE_PREFIX} lowered ${last.name} by hand` });
    const wrong = await readBack(token, account, want);
    say(`lowered ${stepText(last)} back (version ${version}); paused on this box until --resume${wrong.length ? `; READ-BACK WRONG: ${wrong.join(', ')}` : ''}`);
    comment(ladder.issue, `**Lowered by hand:** ${Object.entries(last.set).map(([v, [from, to]]) => `${v} ${to} → ${from}`).join(', ')} (Worker version \`${version}\`). The raise job is paused on main until \`--resume\`; revert the raise on main by PR first.`);
    return wrong.length ? 1 : 0;
  }

  if (ladder.paused) { say(`paused by ${LADDER_PATH}`); return 0; }
  if (state.paused) { say(`paused on this box since ${state.paused.at} (${state.paused.why}); --resume to go on`); return 0; }

  const pending = pendingDeploy(ladder, live.vars, main);
  const sameOnLadder = ladder.steps.flatMap((s) => Object.keys(s.set)).every((v) => live.vars[v] === main[v]);
  if (!pending && !sameOnLadder) { say('main and live differ outside one ladder step: left to a person', { live: live.vars, main }); return 0; }

  if (!live.plainDeploy) { say(`the live deployment is not a plain wrangler deploy (${live.how}): a rollback can put older code live with a newer date, so left to a person`); return 0; }
  if (pending) {
    // main is a step ahead only by this job's own merged PR, never by another PR that edited the line
    const lastToml = git('log', '-1', '--format=%s', 'origin/main', '--', TOML_PATH).trim();
    if (!lastToml.startsWith(RAISE_PREFIX)) { say(`main is a step ahead of live, but its last wrangler.toml commit is not a raise ("${lastToml.slice(0, 80)}"): left to a person`); return 0; }
  }

  const next = pending ? { step: pending.step } : nextStep(ladder, live.vars);
  if (next.done) { say('ladder done: every step is live'); return 0; }
  if (next.off) { say(next.off); return 0; }

  // the clean day
  const logText = LOGS.filter(existsSync).map((f) => readFileSync(f, 'utf8')).join('\n');
  const stop = judgeStopLog(logText, now - DAY_H * 3_600_000, now);
  const peaks = await boxPeaks(now);
  const undeployed = undeployedChanges(live.lastDeployAt, main, live.vars, pending ? Object.keys(pending.step.set) : []);
  const verdict = cleanDay({ now, lastDeployAt: live.lastDeployAt, stop, peaks, undeployed });
  const evidence = [
    `- Live Worker version \`${live.version}\`, deployed ${new Date(live.lastDeployAt).toISOString().slice(0, 16)}Z.`,
    `- The stop, ${new Date(now - DAY_H * 3_600_000).toISOString().slice(0, 16)}Z to ${new Date(now).toISOString().slice(0, 16)}Z: ${stop.runs} runs and ${stop.standbyRuns} standby readings, ${stop.problems.length ? stop.problems.join('; ') : 'every one ok, and no failed/sent pair over 2% with 3 or more failed'}.`,
    `- Web box CPU, 60-second minutes outside the ${RELEASE_SETTLE_MIN} minutes after a release: ${Object.entries(peaks).map(([b, l]) => `${b} ${l.length} at or over ${CPU_PEAK * 100}%`).join(', ')}.`,
    `- On main and not live: ${undeployed.length ? undeployed.join('; ') : 'nothing (every var, the Worker code and the rest of wrangler.toml)'}${pending ? ', apart from this step' : ''}.`,
  ].join('\n');

  if (!verdict.clean) { say(`${pending ? 'deploy' : 'raise'} waits (${next.step.name})`, { reasons: verdict.reasons }); return 0; }

  if (!pending) {
    const prs = raisePrs(now);
    if (prs.open.length) { say(`raise PR already open: ${prs.open.map((p) => p.url).join(' ')}`); return 0; }
    if (prs.refused.length) { say(`a raise PR was closed unmerged within ${CLOSED_WAIT_D} days (${prs.refused[0].url}): waiting`); return 0; }
    if (dry) { say(`would open the raise PR: ${stepText(next.step)}`); console.log(evidence); return 0; }
    const url = openRaisePr(ladder, next.step, evidence, now);
    say(`opened ${url} (${stepText(next.step)})`);
    writeState({ ...state, lastPr: { at: new Date(now).toISOString(), url, step: next.step.name } });
    return 0;
  }

  if (inReleaseWindow(now)) { say(`deploy waits: a release may be building (${next.step.name})`); return 0; }
  if (dry) { say(`would deploy origin/main: ${stepText(next.step)}`); console.log(evidence); return 0; }
  const want = Object.fromEntries(Object.entries(next.step.set).map(([v, [, to]]) => [v, to]));
  let version;
  try {
    version = deployMain(token, account, { message: `${RAISE_PREFIX} ${next.step.name}` });
  } catch (e) {
    // paused, so a broken deploy pages once, not every hour
    writeState({ ...state, paused: { at: new Date(now).toISOString(), why: `deploy failed: ${e.message.slice(0, 200)}` } });
    say(`DEPLOY FAILED, paused: ${e.message}`);
    await page('web-origin raise: deploy failed', `${stepText(next.step)} did not deploy: ${e.message}. Read the live settings before assuming nothing changed. The job is paused on main until --resume.`, 'high');
    return 1;
  }
  let wrong;
  try {
    wrong = await readBack(token, account, want);
  } catch (e) {
    // deployed, then could not read: a raise nobody was told of. Announce it and pause.
    wrong = [`could not read the live settings back: ${e.message.slice(0, 200)}`];
  }
  writeState({ ...state, lastDeploy: { at: new Date(now).toISOString(), version, step: next.step.name, wrong },
    ...(wrong.length ? { paused: { at: new Date(now).toISOString(), why: `read-back wrong: ${wrong.join(', ')}` } } : {}) });
  if (wrong.length) {
    say(`deployed ${version} but READ-BACK WRONG, paused: ${wrong.join(', ')}`);
    await page('web-origin raise: read-back wrong', `Deployed ${version} for ${stepText(next.step)}, but the live settings read ${wrong.join(', ')}. Check the Worker; undo with --lower on main. The job is paused on main until --resume.`, 'high');
    return 1;
  }
  say(`raised ${stepText(next.step)} (version ${version})`);
  comment(ladder.issue, [
    `**Raised by the job, ${new Date(now).toISOString().slice(0, 16)}Z:** ${stepText(next.step)}. Worker version \`${version}\`, deployed from origin/main; every var read back exact.`, '',
    evidence, '',
    `Next: the following step of \`${LADDER_PATH}\` after another clean day. Undo: \`node scripts/maintenance/web-origin-raise.mjs --lower\` on main (also pauses the job), then revert the line on main by PR.`,
  ].join('\n'));
  await page(`web-origin raised: ${next.step.name}`, `${stepText(next.step)}, version ${version}, after a clean day (#${ladder.issue}). Undo on main: node scripts/maintenance/web-origin-raise.mjs --lower`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`${new Date().toISOString()} web-origin-raise could not run: ${e.message}`);
    process.exit(2);
  });
}
