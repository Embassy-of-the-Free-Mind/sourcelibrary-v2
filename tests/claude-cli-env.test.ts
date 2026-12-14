// The Claude readers spawn `claude -p` on page images and page text, which can carry text written to steer the model.
// Their child env must be an allowlist: no production setting (MONGODB_URI, R2/Gemini keys) and no API key (#636).
// The reader tests run the real claudeCall() of claude-ocr.mjs / claude-translate.mjs against a fake `claude` on PATH
// that prints the env it was given, so a call site that goes back to `{ ...process.env }` fails here.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

vi.mock('../scripts/lib/model-limits.mjs', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  claudeBlocked: () => null, // the box's meter must not decide whether the test calls the fake CLI
  noteLimitHit: () => {},
}));

// @ts-expect-error -- plain .mjs helper, no types
import { claudeSubscriptionEnv, CLAUDE_CHILD_ENV_ALLOW } from '../scripts/lib/claude-cli-env.mjs';

const SENTINELS = { MONGODB_URI: 'mongodb://sentinel-636', GEMINI_API_KEY: 'sentinel-636', R2_SECRET_ACCESS_KEY: 'sentinel-636', ANTHROPIC_API_KEY: 'sentinel-636', CLAUDE_CODE_USE_BEDROCK: '1' };

describe('claudeSubscriptionEnv', () => {
  it('passes the pace guard switches and drops the main-session marker', () => {
    const env = claudeSubscriptionEnv({ PATH: '/bin', CLAUDE_PACE_OFF: '1', PACE_MAX_SLOTS: '4', CLAUDE_PACE_AGENT: '1' });
    expect(env).toEqual({ PATH: '/bin', CLAUDE_PACE_OFF: '1', PACE_MAX_SLOTS: '4' });
  });

  it('keeps only the allowlisted names', () => {
    const env = claudeSubscriptionEnv({ ...SENTINELS, PATH: '/bin', HOME: '/root', USER: 'derek', CLAUDE_CONFIG_DIR: '/root/.claude-milo', TMPDIR: '/scratch', LANG: 'C.UTF-8', SOME_OTHER: 'x' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/root', USER: 'derek', CLAUDE_CONFIG_DIR: '/root/.claude-milo', TMPDIR: '/scratch', LANG: 'C.UTF-8' });
    expect(env).not.toHaveProperty('MONGODB_URI');
  });
  it('adds named extras, but refuses a name that would leave the subscription', () => {
    expect(claudeSubscriptionEnv({ PATH: '/bin', MONGODB_URI: 'x' }, { DISABLE_AUTOUPDATER: '1' })).toEqual({ PATH: '/bin', DISABLE_AUTOUPDATER: '1' });
    expect(() => claudeSubscriptionEnv({ PATH: '/bin' }, { ANTHROPIC_API_KEY: 'k' })).toThrow(/subscription/);
  });
});

describe('the reader child env (real claudeCall, fake claude on PATH)', () => {
  let bin: string; let cwd: string; const saved: Record<string, string | undefined> = {};
  beforeAll(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-cwd-'));
    // Prints the env it received as the reply, in the --output-format json shape claudeCall parses.
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>{});setTimeout(()=>{process.stdout.write(JSON.stringify({result: JSON.stringify(Object.keys(process.env)), modelUsage: {}}));process.exit(0);},50);\n`, { mode: 0o755 });
    for (const k of [...Object.keys(SENTINELS), 'PATH']) saved[k] = process.env[k];
    Object.assign(process.env, SENTINELS, { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(bin, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true });
  });

  const check = (r: { text: string; cls: string | null }) => {
    expect(r.cls).toBeNull();
    const keys: string[] = JSON.parse(r.text);
    for (const k of Object.keys(SENTINELS)) expect(keys).not.toContain(k);
    // A spawned process may add a few names of its own (the OS loader); none of the parent's other names may pass.
    const leaked = keys.filter((k) => !CLAUDE_CHILD_ENV_ALLOW.includes(k) && k in process.env && !['_', 'PWD', 'SHLVL', '__CF_USER_TEXT_ENCODING'].includes(k)); // the last is set by macOS in every process
    expect(leaked).toEqual([]);
  };

  it('claude-ocr.mjs claudeCall (shared with claude-ocr-two-read, split-text-sides)', async () => {
    // @ts-expect-error -- plain .mjs script
    const { claudeCall } = await import('../scripts/batch/claude-ocr.mjs');
    check(await claudeCall('transcribe', 'opus', cwd));
  });
  it('claude-translate.mjs claudeCall', async () => {
    // @ts-expect-error -- plain .mjs script
    const { claudeCall } = await import('../scripts/batch/claude-translate.mjs');
    check(await claudeCall('translate', 'opus', cwd, { readImages: true }));
  });
});

// Absence guard: the old denylist strip (copied per script) must not come back beside the shared helper.
describe('no reader script keeps its own env denylist', () => {
  it('scripts/{batch,audit,maintenance,workers,lib} hold no copy of the strip', () => {
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-l', '-E', 'OPENROUTER/\\.test\\(k\\)\\) delete', '--', 'scripts/batch', 'scripts/audit', 'scripts/maintenance', 'scripts/workers', 'scripts/lib'], { encoding: 'utf8', cwd: path.resolve(__dirname, '..') }).trim();
    } catch (e) { if ((e as { status?: number }).status !== 1) throw e; } // git grep exits 1 when nothing matches
    expect(out.split('\n').filter(Boolean)).toEqual([]);
  });
});
