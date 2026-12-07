// claude-login-read.py (#945): the one per-box Claude login reader, run by box-rpc.sh `usage` (main's server poller)
// and by the laptop's climits. Reads with each login's own token, never prints it, and lets claude renew a near-expiry
// token itself (a stub `claude` here) instead of refreshing it.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const READER = path.resolve(__dirname, '../../scripts/workers/claude-login-read.py');
const RPC = path.resolve(__dirname, '../../scripts/workers/box-rpc.sh');
const TOKEN = 'sk-ant-oat-TEST-never-print-me';

const setup = (expiresInS: number, opts: { refresh?: boolean; stubRenews?: boolean } = {}) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'login-read-')));
  const home = path.join(dir, 'second', '.claude-x');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'X@Example.org' } }));
  const cred = path.join(home, '.credentials.json');
  fs.writeFileSync(cred, JSON.stringify({ claudeAiOauth: {
    accessToken: TOKEN, expiresAt: Date.now() + expiresInS * 1000,
    ...(opts.refresh === false ? {} : { refreshToken: 'rt-TEST-never-print-me' }) } }));
  const usage = path.join(dir, 'usage.json');
  fs.writeFileSync(usage, JSON.stringify({ limits: [{ kind: 'weekly_all', percent: 41 }] }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // Stub claude: `auth status` with CLAUDE_CONFIG_DIR set writes a fresh token, as Claude Code's own renewal would.
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
echo "$@" >> "${dir}/claude-calls"
${opts.stubRenews === false ? 'exit 1' : `python3 -c "import json,sys,time;p=sys.argv[1];d=json.load(open(p));d['claudeAiOauth']['expiresAt']=int(time.time()*1000)+8*3600*1000;json.dump(d,open(p,'w'))" "$CLAUDE_CONFIG_DIR/.credentials.json"`}
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_LOGIN_READ_PRIMARY: '',
    CLAUDE_LOGIN_READ_SECOND: path.join(dir, 'second', '.claude-*'), CLAUDE_LOGIN_READ_USAGE_URL: `file://${usage}`,
    CLAUDE_LOGIN_READ_AGY: path.join(dir, 'no-pools.json') };
  const run = (extra: Record<string, string> = {}) => spawnSync('python3', [READER], { encoding: 'utf8', env: { ...env, ...extra } });
  const calls = () => (fs.existsSync(path.join(dir, 'claude-calls')) ? fs.readFileSync(path.join(dir, 'claude-calls'), 'utf8') : '');
  return { dir, home, run, calls, env };
};

describe('claude-login-read.py', () => {
  it('a live login: LOGIN and USAGE, no renewal, never a token', () => {
    const { run, calls } = setup(4 * 3600);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^LOGIN \S+\.claude-x\/\.claude\.json x@example\.org$/m);
    expect(r.stdout).toMatch(/^USAGE x@example\.org \{"limits": \[\{"kind": "weekly_all", "percent": 41\}\]\}$/m);
    expect(r.stdout + r.stderr).not.toContain('never-print-me');
    expect(calls()).toBe('');
  });
  it('a token near expiry: claude renews it (auth status), then it is read', () => {
    const { run, calls } = setup(120);
    const r = run();
    expect(calls().trim()).toBe('auth status');
    expect(r.stdout).toMatch(/^RENEW \S+ 0$/m);
    expect(r.stdout).toMatch(/^USAGE x@example\.org /m);
    expect(r.stdout + r.stderr).not.toContain('never-print-me');
  });
  it('a lapsed token that claude could not renew is skipped, not read and not refreshed', () => {
    const { run } = setup(-3600, { stubRenews: false });
    const r = run();
    expect(r.stdout).toMatch(/^RENEW \S+ 1$/m);
    expect(r.stdout).not.toMatch(/^USAGE/m);
  });
  it('CLAUDE_LOGIN_READ_NO_RENEW=1 never runs claude', () => {
    const { run, calls } = setup(120);
    const r = run({ CLAUDE_LOGIN_READ_NO_RENEW: '1' });
    expect(calls()).toBe('');
    expect(r.stdout).toMatch(/^USAGE/m);  // still 2 min left: readable as it stands
  });
  it('a leftover name with no refresh token is not a login and is never renewed', () => {
    const { run, calls } = setup(120, { refresh: false });
    const r = run();
    expect(r.stdout).not.toMatch(/^LOGIN/m);
    expect(calls()).toBe('');
  });
  it('box-rpc.sh usage runs this reader', () => {
    const { dir, env } = setup(4 * 3600);
    const r = spawnSync('bash', [RPC], { encoding: 'utf8', env: { ...env, SSH_ORIGINAL_COMMAND: 'usage',
      SSH_CLIENT: '10.0.0.9 1 22', BOX_RPC_LOG: path.join(dir, 'rpc.log') } });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^USAGE x@example\.org /m);
    expect(r.stdout).not.toContain('never-print-me');
  });
});
