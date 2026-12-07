#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs (v3 #553) — the agy-opus judge this is moved out of, unchanged in
// behaviour: AGY_OPUS_MODEL, AGY_PER_ACCOUNT, agyAccounts, accountName, agyJudgeCall and the per-book account read
// (readAccounts / the worker split). scripts/lib/agy-cli.mjs keeps the gate itself (agyClaudeJudgeGate, AGY_CLAUDE_FLOOR,
// agyQuota) and agy-guard.sh the box-side rule; this file only spends what they allow. scripts/eval/agy-judge-calibration-553/
// and error-zoo/severity-v2-calibration.mjs each restated the account loop; they keep importing from paired-fifths-check.
/**
 * agy-opus-judge — judging on Claude Opus through agy's "Claude and GPT" allowance, on every agy account on the box
 * (v3 #553, #1490). One place for the account list, the 10% floor, the 2-calls-an-account cap, the judge call, and the
 * rule that a test runs wholly on one judge path.
 *
 * Judge calls only: every call is tagged purpose 'judge', the one exception agy-cli.mjs assertGeminiModel and
 * agy-guard.sh make for Claude, and only on an Opus model (AGY_JUDGE_MODEL). Nothing here writes text.
 *
 *   node scripts/lib/agy-opus-judge.mjs room       one JSON line: { open, judge, accounts: [{ account, ok, reason }] }
 *                                                  (spare-lane.py reads it; fresh /quota reads, no model turn)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyCall, agyQuota, agyClaudeJudgeGate, agyTosSuspended, installToolGate, installNarrowAgent, gateCalls } from './agy-cli.mjs';
import { POOL_HOMES } from './agy-pools.mjs';

/** Who reads: `claude -p --model opus` on the box's subscription, or Opus through agy. */
export const JUDGES = Object.freeze(['claude-p', 'agy-opus']);
/** The newest Opus agy listed on 2026-11-19 (`agy models`), at the effort tier nearest `claude -p --model opus`. */
export const AGY_OPUS_MODEL = process.env.AGY_OPUS_MODEL || 'claude-opus-5-5-high';
/** At most this many agy calls at once on one account (the #553 brief). */
export const AGY_PER_ACCOUNT = 2;
/** The agy accounts on this box: the default login ('') and each POOL_HOMES login that has a token here. */
export function agyAccounts(homes = POOL_HOMES, exists = fs.existsSync) {
  return ['', ...homes.filter((h) => exists(path.join(h, '.gemini/antigravity-cli/antigravity-oauth-token')))];
}
export const accountName = (home) => (home ? path.basename(home) : 'default');
/**
 * The gate read before a run and between its books/items: a FRESH /quota (not the 10-minute cache). An account
 * agy-guard holds as suspended by Google (ToS, v3 #182) is closed first: its /quota still answers, its calls do not.
 */
export const freshGate = (home, { suspended = agyTosSuspended } = {}) => {
  const since = suspended(home);
  if (since) return { ok: false, reason: `${home ? path.basename(home) : 'main'} suspended by Google (ToS) since ${since}; agy-guard refuses its calls (v3 #182)`, quota: null };
  return agyClaudeJudgeGate(home, { quota: agyQuota(home, { ttlMs: 0 }) });
};

/**
 * One judge call through agy on account `home`: the prompt byte for byte on stdin (it can pass the 128 KB argv cap),
 * the images in the call's own gated workspace, read_file the only tool offered. A reply from a call that did not open
 * EVERY named image is not a verdict (agy-cli.mjs imageNeverOpened, #5274: a blind read passes every text guard).
 * images: the file names in `ws` the prompt asks the judge to open (paired fifths: p01.jpg and p02.jpg; a one-page
 * judge: page.jpg). Returns { text, cls, model, usage, tool_calls, secs, via: 'agy', pool }.
 */
export async function agyJudgeCall(prompt, ws, home, { model = AGY_OPUS_MODEL, call = agyCall, images = ['p01.jpg', 'p02.jpg'] } = {}) {
  const log = installToolGate(ws, { task: 'ocr' });
  const agent = installNarrowAgent(ws, 'ocr');
  const args = ['-p', '', '--mode', 'plan', '--print-timeout', '600s', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, ...agent];
  const msg = JSON.stringify({ event: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } }) + '\n';
  const r = await call(args, ws, { input: msg, turns: 1, killAfterMs: 660_000, purpose: 'judge', agyHome: home });
  const tools = gateCalls(log);
  const opened = new Set(fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((x) => x.decision === 'allow' && x.path).map((x) => path.basename(x.path)) : []);
  const all = images.every((f) => opened.has(f));
  return { text: all ? r.text : '', cls: r.cls ?? (all ? null : 'image_not_opened'), model, usage: r.usage, tool_calls: tools, secs: r.secs, via: 'agy', pool: accountName(home) };
}

/**
 * The accounts a run may spend, and which are open. read() re-reads each account's Claude group (fresh) and returns the
 * open ones; an account that fell under its floor, or answered with a quota reply (off()), stays off for the run.
 * homes(conc): the worker list for one batch, AGY_PER_ACCOUNT workers on each open account, `conc` in all at most.
 */
export class AgyJudgePool {
  constructor({ accounts = agyAccounts(), gate = freshGate, log = (s) => console.log(s), perAccount = AGY_PER_ACCOUNT } = {}) {
    this.accounts = accounts; this.gate = gate; this.log = log; this.perAccount = perAccount;
    this.open = new Map();
  }
  read() {
    for (const h of this.accounts) {
      if (this.open.get(h) === false) continue; // once under its floor, an account stays off for this run
      const g = this.gate(h);
      this.open.set(h, g.ok);
      this.log(`  agy ${accountName(h)}: ${g.reason}`);
    }
    return this.live();
  }
  live() { return this.accounts.filter((h) => this.open.get(h)); }
  off(home, why = 'quota reply') { this.open.set(home, false); this.log(`  agy ${accountName(home)}: ${why}, account off for this run`); return this.live().length > 0; }
  homes(conc) { const live = this.live(); return Array.from({ length: Math.min(conc, this.perAccount * live.length) }, (_, i) => live[i % live.length]); }
}

/**
 * SPEND DOWN, NOT SPEND FIRST (Derek 2026-12-02, replacing #1490's "whenever agy has room"): a NEW test may start on an
 * account's Claude group only in the last AGY_JUDGE_WINDOW_H hours of that group's week, when what is left would be lost
 * at the reset, or when the group has no week running (it reports the epoch: unused since its last reset, so a test
 * starts its clock). Earlier in the week a test is judged by `claude -p` on the Claude subscriptions. On 2026-12-01
 * route tests opened all three weeks at once and spent 15-46% of each on day one. A test already running keeps its
 * judge to the end (lockJudge; AgyJudgePool keeps only the floor), so this decides starts, not calls.
 */
export const AGY_JUDGE_WINDOW_H = 48;
export function judgeWindow(quota, now = Date.now()) {
  const t = Date.parse(quota?.claude?.weeklyReset ?? '');
  if (!Number.isFinite(t) || t < 86400e3) return { ok: true, reason: 'no Claude week running' };
  const h = (t - now) / 3600e3;
  return h <= AGY_JUDGE_WINDOW_H ? { ok: true, reason: `Claude week resets in ${h.toFixed(0)} h` }
    : { ok: false, reason: `Claude week resets in ${(h / 24).toFixed(1)} d (agy-opus only in its last ${AGY_JUDGE_WINDOW_H} h)` };
}

/**
 * Is there room for an agy-opus judge on this box right now? { open, judge, accounts } — open when ANY account's
 * Claude group holds the floor on both buckets AND is in its spend-down window (judgeWindow). Fails closed: an
 * unreadable quota is not room. judge is the path a test started now takes: agy-opus when open, else claude-p.
 */
export function agyJudgeRoom({ accounts = agyAccounts(), gate = freshGate, now = Date.now() } = {}) {
  const rows = accounts.map((h) => {
    const g = gate(h);
    const w = g.ok ? judgeWindow(g.quota, now) : { ok: false, reason: '' };
    return { account: accountName(h), ok: !!g.ok && w.ok, reason: w.reason ? `${g.reason}; ${w.reason}` : g.reason };
  });
  const open = rows.some((r) => r.ok);
  return { open, judge: open ? 'agy-opus' : 'claude-p', accounts: rows };
}

/**
 * One judge per test (#1490): a test's directory remembers the judge path its first call took, in judge-path.json, and a
 * later run (a resume, a second batch) on another path is refused: a test's arms, or a page's before and after, are
 * compared inside one reader. Returns the path in force. `want` null/undefined takes the stored path, else claude-p.
 */
export const JUDGE_LOCK = 'judge-path.json';
export function lockJudge(dir, want, { now = new Date() } = {}) {
  const f = path.join(dir, JUDGE_LOCK);
  let have = null;
  try { have = JSON.parse(fs.readFileSync(f, 'utf8')).judge ?? null; } catch { /* first run */ }
  if (want != null && !JUDGES.includes(want)) throw new Error(`--judge must be one of ${JUDGES.join(', ')}`);
  if (have && want && have !== want) throw new Error(`${f}: this test is judged by ${have} (a directory with verdicts from before the lock counts as claude-p); one judge per test (#1490), so it cannot continue on ${want}. Start a new test directory, or resume with --judge=${have}.`);
  if (have) return have;
  const judge = want ?? 'claude-p';
  fs.mkdirSync(dir, { recursive: true });
  // Created exclusively: of two runs started on one directory at once, the second reads the first one's path.
  try { fs.writeFileSync(f, JSON.stringify({ judge, model: judge === 'agy-opus' ? AGY_OPUS_MODEL : 'opus', at: now.toISOString() }) + '\n', { flag: 'wx' }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; return lockJudge(dir, want, { now }); }
  return judge;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd !== 'room') { console.error('usage: agy-opus-judge.mjs room'); process.exit(2); }
  console.log(JSON.stringify(agyJudgeRoom()));
}
