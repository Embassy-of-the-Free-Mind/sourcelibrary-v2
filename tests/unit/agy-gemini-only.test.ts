/**
 * agy (the Gemini CLI) can also reach Claude models. Claude runs only through the Claude subscription (`claude -p`,
 * subagents), never through agy: Derek, 2026-10-14, after the #6721 dating run dated 6,452 books with claude-sonnet via agy.
 * Amended 2026-10-27 (#7545): Claude through agy once THAT account's Gemini weekly bucket reads 0, and only while its
 * Claude buckets hold 10%. Every place that launches agy must go through assertGeminiModel (scripts/lib/agy-cli.mjs).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { assertGeminiModel, agyClaudeGate, agyClaudeJudgeGate, agyQuota, parseAgyQuota } from '../../scripts/lib/agy-cli.mjs';
import { AGY_BULK_DEFAULT as BULK } from '../../scripts/lib/agy-bulk-model.mjs';
import os from 'os';
import { spawnSync } from 'child_process';

// The shape `agy -p "/quota" --output-format json` returns (agy 1.4, 2026-10-28), trimmed.
const quotaReply = (gemini: number, claudeWeekly = 1, claude5h = 1) => JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [
  { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: gemini }, { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9 }] },
  { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: claudeWeekly }, { id: '3p-5h', window: '5h', remaining_fraction: claude5h }] },
] } } });
const gateOn = (raw: string | null) => (home: string) => agyClaudeGate(home, { quota: raw == null ? null : parseAgyQuota(raw), held: null });

describe('agy runs Gemini models only', () => {
  it('refuses a Claude model and accepts a Gemini one', () => {
    const gate = gateOn(quotaReply(0.42));
    expect(() => assertGeminiModel(['-p', 'x', '--model', 'claude-sonnet-5-5-low'], { gate })).toThrow(/Gemini models only/);
    expect(() => assertGeminiModel(['-p', 'x'], { gate })).toThrow();
    expect(() => assertGeminiModel(['-p', 'x', '--model', 'gpt-oss-120b'], { gate: gateOn(quotaReply(0)) })).toThrow();
    expect(() => assertGeminiModel(['-p', 'x', '--model', 'gemini-3.8-flash-low'], { gate })).not.toThrow();
  });

  it('allows Claude only once the Gemini weekly bucket reads 0, and only while the Claude buckets hold 10%', () => {
    const args = ['-p', 'x', '--model', 'claude-opus-5-5-low'];
    expect(() => assertGeminiModel(args, { gate: gateOn(quotaReply(0)) })).not.toThrow();
    // A spent pool keeps a residue (0.00028 read on 2026-10-30, shown as 0%): that counts as empty.
    expect(() => assertGeminiModel(args, { gate: gateOn(quotaReply(0.00028)) })).not.toThrow();
    expect(() => assertGeminiModel(args, { gate: gateOn(quotaReply(0.006)) })).toThrow(/Gemini weekly/);
    expect(() => assertGeminiModel(args, { gate: gateOn(quotaReply(0, 0.09)) })).toThrow(/Claude weekly/);
    expect(() => assertGeminiModel(args, { gate: gateOn(quotaReply(0, 1, 0.05)) })).toThrow(/Claude h5/);
  });

  it('keeps an account held to one model (allowed-model) off Claude', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-held-'));
    fs.writeFileSync(path.join(home, 'allowed-model'), 'gemini-3.8-flash-low\n');
    expect(agyClaudeGate(home, { quota: parseAgyQuota(quotaReply(0)) })).toMatchObject({ ok: false, reason: expect.stringMatching(/held to gemini-3\.8-flash-low/) });
    fs.rmSync(path.join(home, 'allowed-model'));
    expect(agyClaudeGate(home, { quota: parseAgyQuota(quotaReply(0)) }).ok).toBe(true);
  });

  it('fails closed when the quota cannot be read', () => {
    const args = ['-p', 'x', '--model', 'claude-opus-5-5-low'];
    expect(() => assertGeminiModel(args, { gate: gateOn(null) })).toThrow(/unreadable/);
    expect(() => assertGeminiModel(args, { gate: gateOn('not json') })).toThrow(/unreadable/);
    expect(() => assertGeminiModel(args, { gate: gateOn(JSON.stringify({ command: { data: { groups: [] } } })) })).toThrow(/unreadable/);
    // No agy on PATH and no cache: agyQuota reads nothing, and the gate says no.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-quota-'));
    const PATH = process.env.PATH;
    process.env.PATH = dir;
    try { expect(agyQuota('/nonexistent/.agy-test', { dir })).toBeNull(); } finally { process.env.PATH = PATH; }
  });

  it('reads a fresh cache file and ignores a stale one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-quota-'));
    fs.writeFileSync(path.join(dir, '.agy-cache-test.json'), quotaReply(0, 0.8, 0.7));
    expect(agyQuota('/x/.agy-cache-test', { dir })).toEqual({ gemini: { weekly: 0, h5: 0.9, weeklyReset: null }, claude: { weekly: 0.8, h5: 0.7, weeklyReset: null } });
    const PATH = process.env.PATH;
    process.env.PATH = dir;
    try { expect(agyQuota('/x/.agy-cache-test', { dir, now: Date.now() + 11 * 60_000 })).toBeNull(); } finally { process.env.PATH = PATH; }
    // A cache dated in the future is not fresh either.
    fs.writeFileSync(path.join(dir, '.agy-cache-future.json'), quotaReply(0));
    fs.utimesSync(path.join(dir, '.agy-cache-future.json'), new Date(Date.now() + 86_400_000), new Date(Date.now() + 86_400_000));
    process.env.PATH = dir;
    try { expect(agyQuota('/x/.agy-cache-future', { dir })).toBeNull(); } finally { process.env.PATH = PATH; }
  });

  it('agy-guard.sh holds the same gate for ad-hoc calls', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guard-'));
    const fake = path.join(dir, 'agy');
    fs.writeFileSync(fake, '#!/bin/bash\nif [ "$2" = /quota ]; then cat "$FAKE_Q"; exit 0; fi\necho "RAN $*"\n', { mode: 0o755 });
    const guard = path.resolve(__dirname, '../../scripts/workers/agy-guard.sh');
    const run = (reply: string, model: string, agyHome = '') => {
      fs.rmSync(path.join(dir, 'quota'), { recursive: true, force: true });
      fs.writeFileSync(path.join(dir, 'q.json'), reply);
      return spawnSync('bash', [guard, '-p', 'hi', '--model', model], { encoding: 'utf8', env: { ...process.env, AGY_HOME: agyHome, FAKE_Q: path.join(dir, 'q.json'), AGY_REAL: fake, AGY_GUARD_DIR: path.join(dir, 'heavy'), AGY_QUOTA_CACHE: path.join(dir, 'quota') } });
    };
    const refused = run(quotaReply(0.42), 'claude-opus-5-5-low');
    expect(refused.status).toBe(75);
    expect(refused.stderr).toMatch(/refused \(config\).*Gemini weekly 42\.0% left/);
    expect(run(quotaReply(0), 'claude-opus-5-5-low').stdout).toMatch(/^RAN -p hi --model claude-opus-5-5-low/);
    expect(run(quotaReply(0, 1, 0.05), 'claude-opus-5-5-low').status).toBe(75);
    expect(run('not json', 'claude-opus-5-5-low').stderr).toMatch(/unreadable/);
    expect(run('not json', 'gemini-3.8-flash-low').stdout).toMatch(/^RAN/);
    // An account held to one model (allowed-model) runs that model only, even with its Gemini pool empty.
    const held = path.join(dir, '.agy-held');
    fs.mkdirSync(path.join(held, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(held, '.gemini/antigravity-cli/antigravity-oauth-token'), 'x');
    fs.writeFileSync(path.join(held, 'allowed-model'), 'gemini-3.8-flash-low\n');
    expect(run(quotaReply(0), 'claude-opus-5-5-low', held).stderr).toContain(`runs ${BULK} only`);
    fs.rmSync(path.join(held, 'allowed-model'));
    expect(run(quotaReply(0), 'claude-opus-5-5-low', held).stdout).toMatch(/^RAN/);
  });

  // v3 #553 (Derek 2026-11-19): quality JUDGING may run Claude Opus through agy at any time, on the Claude floor alone.
  // Only a call tagged purpose 'judge', and only an Opus model; everything else keeps the rules above.
  it('lets a judge-tagged Opus call through on the Claude floor alone, and nothing else', () => {
    const judgeGate = (raw: string | null) => (home: string) => agyClaudeJudgeGate(home, { quota: raw == null ? null : parseAgyQuota(raw) });
    const opus = ['-p', 'x', '--model', 'claude-opus-5-5-high'];
    const full = quotaReply(0.42);
    // Gemini pool far from empty: the judge call runs, the same call untagged is refused as before.
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(full), purpose: 'judge' })).not.toThrow();
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(full) })).toThrow(/Gemini weekly/);
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(full), purpose: 'translate' })).toThrow(/Gemini weekly/);
    // The tag opens Opus only: Sonnet and GPT keep the Gemini-empty rule.
    expect(() => assertGeminiModel(['-p', 'x', '--model', 'claude-sonnet-5-5-high'], { gate: gateOn(full), judgeGate: judgeGate(full), purpose: 'judge' })).toThrow(/Gemini weekly/);
    expect(() => assertGeminiModel(['-p', 'x', '--model', 'gpt-oss-120b-medium'], { gate: gateOn(full), judgeGate: judgeGate(full), purpose: 'judge' })).toThrow(/Gemini models only/);
    // The Claude floor holds, and an unreadable quota refuses.
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(quotaReply(0.42, 0.09)), purpose: 'judge' })).toThrow(/Claude weekly/);
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(quotaReply(0.42, 1, 0.05)), purpose: 'judge' })).toThrow(/Claude h5/);
    expect(() => assertGeminiModel(opus, { gate: gateOn(full), judgeGate: judgeGate(null), purpose: 'judge' })).toThrow(/unreadable/);
    // An account held to Flash low (allowed-model) holds its GEMINI pool; the judge gate reads the Claude pool only.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-held-'));
    fs.writeFileSync(path.join(home, 'allowed-model'), 'gemini-3.8-flash-low\n');
    expect(agyClaudeGate(home, { quota: parseAgyQuota(full) }).ok).toBe(false);
    expect(agyClaudeJudgeGate(home, { quota: parseAgyQuota(full) }).ok).toBe(true);
  });

  it('agy-guard.sh holds the same judge exception (AGY_PURPOSE=judge)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guard-judge-'));
    const fake = path.join(dir, 'agy');
    fs.writeFileSync(fake, '#!/bin/bash\nif [ "$2" = /quota ]; then cat "$FAKE_Q"; exit 0; fi\necho "RAN $*"\n', { mode: 0o755 });
    const guard = path.resolve(__dirname, '../../scripts/workers/agy-guard.sh');
    const run = (reply: string, model: string, purpose = '', agyHome = '') => {
      fs.rmSync(path.join(dir, 'quota'), { recursive: true, force: true });
      fs.writeFileSync(path.join(dir, 'q.json'), reply);
      return spawnSync('bash', [guard, '-p', 'hi', '--model', model], { encoding: 'utf8', env: { ...process.env, AGY_HOME: agyHome, AGY_PURPOSE: purpose, FAKE_Q: path.join(dir, 'q.json'), AGY_REAL: fake, AGY_GUARD_DIR: path.join(dir, 'heavy'), AGY_QUOTA_CACHE: path.join(dir, 'quota'), AGY_TOS_CHECK: '0', AGY_BOX_SLOTS: '0' } });
    };
    const full = quotaReply(0.42);
    expect(run(full, 'claude-opus-5-5-high', 'judge').stdout).toMatch(/^RAN -p hi --model claude-opus-5-5-high/);
    expect(run(full, 'claude-opus-5-5-high').status).toBe(75);
    expect(run(full, 'claude-opus-5-5-high', 'translate').status).toBe(75);
    expect(run(full, 'claude-sonnet-5-5-high', 'judge').status).toBe(75);
    expect(run(quotaReply(0.42, 0.05), 'claude-opus-5-5-high', 'judge').stderr).toMatch(/judge call .* refused .*Claude weekly under 10%/);
    expect(run(quotaReply(0.42, 1, 0.05), 'claude-opus-5-5-high', 'judge').status).toBe(75);
    expect(run('not json', 'claude-opus-5-5-high', 'judge').stderr).toMatch(/unreadable/);
    // A held account (allowed-model) runs a judge call on Opus, and still refuses an untagged one.
    const held = path.join(dir, '.agy-held');
    fs.mkdirSync(path.join(held, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(held, '.gemini/antigravity-cli/antigravity-oauth-token'), 'x');
    fs.writeFileSync(path.join(held, 'allowed-model'), 'gemini-3.8-flash-low\n');
    expect(run(full, 'claude-opus-5-5-high', 'judge', held).stdout).toMatch(/^RAN/);
    expect(run(full, 'claude-opus-5-5-high', '', held).stderr).toContain(`runs ${BULK} only`);
  });

  it('every script that spawns agy goes through the guard', () => {
    const root = path.resolve(__dirname, '../..');
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'results' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out); else if (/\.(mjs|js|ts|py)$/.test(e.name)) out.push(p);
      }
      return out;
    };
    const spawnsAgy = /spawn\(\s*['"]agy['"]|\[\s*['"]agy['"]\s*,\s*['"]-p['"]/;
    const offenders = walk(path.join(root, 'scripts'))
      .filter((f) => spawnsAgy.test(fs.readFileSync(f, 'utf8')))
      .filter((f) => !/assertGeminiModel|startswith\('gemini-'\)/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f));
    expect(offenders).toEqual([]);
  });
});

// v3 #1472: gemini-3.8-flash-low was withdrawn on 2026-12-01 and agy refuses an unknown --model even on /quota, which
// runs no model turn. The guard must read the meter for an account held to that model, under a model that exists.
describe('agy-guard: /quota reads the meter whatever model the caller or the hold names', () => {
  const guard = path.resolve(__dirname, '../../scripts/workers/agy-guard.sh');
  const setup = (): NodeJS.ProcessEnv => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guard-quota-'));
    fs.writeFileSync(path.join(d, 'agy'), '#!/bin/sh\necho "ARGS: $*"\n', { mode: 0o755 });
    const home = path.join(d, '.agy-held');
    fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'), 'x');
    fs.writeFileSync(path.join(home, 'allowed-model'), 'gemini-3.8-flash-low\n');
    return { ...process.env, AGY_REAL: path.join(d, 'agy'), AGY_GUARD_DIR: path.join(d, 'g'), AGY_TOKEN_KEEP: '0', AGY_TOS_CHECK: '0', AGY_BOX_SLOTS: '0', AGY_HOME: home };
  };
  const run = (args: string[], env: NodeJS.ProcessEnv) => spawnSync('bash', [guard, ...args], { encoding: 'utf8', env });

  it('replaces a named model with AGY_QUOTA_MODEL and skips the one-model hold', () => {
    const env = setup();
    const named = run(['-p', '/quota', '--output-format', 'json', '--model', 'gemini-3.8-flash-low'], env);
    expect(named.status).toBe(0);
    // the bulk model (gemini-4-hydrogen-low since v3 #1472; moved by the #1599 swap): a quota read names the model the lanes run
    expect(named.stdout.trim()).toBe(`ARGS: -p /quota --output-format json --model ${BULK}`);
    const bare = run(['-p', '/quota', '--output-format', 'json'], { ...env, AGY_QUOTA_MODEL: 'gemini-4-carbon-low' });
    expect(bare.stdout.trim()).toBe('ARGS: -p /quota --output-format json --model gemini-4-carbon-low');
  });

  it('still holds a real call to the allowed model; a withdrawn bulk model in the hold means the bulk model (#1599)', () => {
    const r = run(['-p', 'hello', '--model', 'gemini-4-neon-low'], setup());
    expect(r.status).toBe(75);
    expect(r.stderr).toContain(`runs ${BULK} only`);
    const bare = run(['-p', 'hello'], setup());
    expect([bare.status, bare.stdout.trim()]).toEqual([0, `ARGS: -p hello --model ${BULK}`]);
  });
});

// v3 #1472: Gemini 4 Hydrogen low is the bulk model. It runs with no reason given (FREE_GEMINI), a bare `agy -p` gets
// it, and an account held to it runs it; the other Gemini 4 models stay heavy.
describe('agy-guard: the bulk model is Gemini 4 Hydrogen low', () => {
  const guard = path.resolve(__dirname, '../../scripts/workers/agy-guard.sh');
  const setup = (allowed?: string): NodeJS.ProcessEnv => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guard-bulk-'));
    fs.writeFileSync(path.join(d, 'agy'), '#!/bin/sh\necho "ARGS: $*"\n', { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, AGY_REAL: path.join(d, 'agy'), AGY_GUARD_DIR: path.join(d, 'g'), AGY_TOKEN_KEEP: '0', AGY_TOS_CHECK: '0', AGY_BOX_SLOTS: '0', AGY_ALLOW_HEAVY: '', AGY_BULK_MODEL: '' };
    delete env.AGY_HOME; delete env.AGY_ALLOW_HEAVY; delete env.AGY_BULK_MODEL;
    if (allowed) {
      const home = path.join(d, '.agy-held');
      fs.mkdirSync(path.join(home, '.gemini/antigravity-cli'), { recursive: true });
      fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token'), 'x');
      fs.writeFileSync(path.join(home, 'allowed-model'), `${allowed}\n`);
      env.AGY_HOME = home;
    }
    return env;
  };
  const run = (args: string[], env: NodeJS.ProcessEnv) => spawnSync('bash', [guard, ...args], { encoding: 'utf8', env });

  it('runs Hydrogen low with no reason, and adds it to a call that names no model', () => {
    const named = run(['-p', 'hello', '--model', BULK], setup());
    expect([named.status, named.stdout.trim()]).toEqual([0, `ARGS: -p hello --model ${BULK}`]);
    const bare = run(['-p', 'hello'], setup());
    expect([bare.status, bare.stdout.trim()]).toEqual([0, `ARGS: -p hello --model ${BULK}`]);
  });
  it('the other Gemini 4 tiers still need AGY_ALLOW_HEAVY', () => {
    for (const m of ['gemini-4-neon-low', 'gemini-4-carbon-low', 'gemini-4-hydrogen-medium'].filter((x) => x !== BULK)) {
      const r = run(['-p', 'hello', '--model', m], setup());
      expect(r.status).toBe(75);
      expect(r.stderr).toMatch(/needs AGY_ALLOW_HEAVY/);
    }
  });
  it('an account held to Hydrogen low runs it, and refuses the withdrawn model', () => {
    expect(run(['-p', 'hello', '--model', BULK], setup(BULK)).status).toBe(0);
    const old = run(['-p', 'hello', '--model', 'gemini-3.8-flash-low'], setup(BULK));
    expect([old.status, old.stderr]).toEqual([75, expect.stringContaining(`runs ${BULK} only`)]);
  });
});
