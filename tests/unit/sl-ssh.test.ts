/**
 * scripts/workers/sl-ssh.sh (v3 #2154): one way into every machine in infrastructure/machines.json, by name.
 *
 * Why: it is run on the night something is down, by a session that has never used it, so the routes must be
 * right before then. What must hold: every registry row resolves (by name and by alias); on main a Hetzner Cloud
 * box's address comes from the API by provider_id; off main every non-job box is reached by running the same
 * script on main, with the command arriving there intact; a connection failure is retried, a refusal is not;
 * a box main cannot reach as root is refused with the mesh hint, not tried.
 *
 * PRIOR ART: tests/unit/web-box-rollback.test.ts and box-logs.test.ts: the same shape (the script run with stub
 * commands first on PATH).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/workers/sl-ssh.sh');
const REG = JSON.parse(readFileSync(path.join(ROOT, 'infrastructure/machines.json'), 'utf8'));
const MAIN_IP = readFileSync(path.join(ROOT, 'scripts/workers/box.sh'), 'utf8').match(/\bmain=([\d.]+)/)![1];

let dir: string;
const stub = (name: string, body: string) => { const f = path.join(dir, 'bin', name); writeFileSync(f, `#!/bin/bash\n${body}\n`); chmodSync(f, 0o755); };
const calls = () => (existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : []);

function run(args: string[], { onMain = false, sshExit = 0 } = {}) {
  // hostname: "clawdbot" on main (or when the stubbed ssh runs the far side "on main").
  stub('hostname', `[ -n "\${STUB_ONMAIN:-}" ] && { echo clawdbot; exit; }; [ "$1" = -I ] && echo 10.9.9.9 || echo ${onMain ? 'clawdbot' : 'laptop'}`);
  stub('curl', `echo "curl $*" >> ${dir}/calls; echo '{"server":{"public_net":{"ipv4":{"ip":"192.0.2.7"}}}}'`);
  // ssh: record the target and the joined remote words, then run them "on the far side" the way sshd does.
  stub('ssh', [
    'a=(); while [ $# -gt 0 ]; do case "$1" in -o|-p|-L) shift 2;; -t|-n|-N) shift;; *) a+=("$1"); shift;; esac; done',
    `echo "ssh \${a[0]} :: \${a[*]:1}" >> ${dir}/calls`,
    `[ ${sshExit} -ne 0 ] && exit ${sshExit}`,
    `[ \${#a[@]} -gt 1 ] && STUB_ONMAIN=1 SL_SSH_MAIN_SCRIPT=${SCRIPT} bash -c "\${a[*]:1}"`,
  ].join('\n'));
  return spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8', input: '',
    env: { PATH: `${dir}/bin:/usr/bin:/bin`, HOME: dir, HCLOUD_TOKEN: 'test-token', SL_SSH_MAIN_SCRIPT: SCRIPT, SL_SSH_BACKOFF: '0' },
  });
}

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'sl-ssh-')); mkdirSync(path.join(dir, 'bin')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('sl-ssh.sh', () => {
  it('lists every registry row, with a route from the laptop', () => {
    const r = run(['list']);
    expect(r.status).toBe(0);
    for (const m of REG.machines) expect(r.stdout).toMatch(new RegExp(`^${m.name}\\s`, 'm'));
    expect(r.stdout).toMatch(/^sl-web-2\s.*via-main/m);
    expect(r.stdout).toMatch(/^gex45\s.*direct/m);
  });

  it('on main: a Hetzner Cloud box by its provider_id, the command passed as ssh would', () => {
    const r = run(['sl-web-3', 'echo', 'hi there'], { onMain: true });
    expect(r.status).toBe(0);
    const id = REG.machines.find((m: { name: string }) => m.name === 'sl-web-3').provider_id;
    expect(calls().some((c) => c.includes(`/v1/servers/${id}`))).toBe(true);
    expect(calls().some((c) => c.includes('test-token'))).toBe(false); // the token never in argv
    expect(calls()).toContain('ssh root@192.0.2.7 :: echo hi there');
    expect(r.stdout.trim()).toBe('hi there');
  });

  it('from the laptop: runs itself on main, and the command arrives intact', () => {
    const r = run(['sl-db-2', `echo "a  b" 'c$d' | wc -c`]);
    expect(r.status).toBe(0);
    const ssh = calls().filter((c) => c.startsWith('ssh'));
    expect(ssh[0]).toMatch(new RegExp(`^ssh root@${MAIN_IP.replace(/\./g, '\\.')} :: ${SCRIPT} sl-db-2 `));
    expect(ssh[1]).toBe(`ssh root@192.0.2.7 :: echo "a  b" 'c$d' | wc -c`);
    expect(r.stdout.trim()).toBe('9'); // "a  b c$d\n"
  });

  it('resolves aliases and provider names', () => {
    const r = run(['clawdbot', 'true'], { onMain: true });
    expect(r.status).toBe(0);
    expect(calls()).toEqual([]); // main, from main: local
  });

  it('refuses a box main has no root key for, with the mesh hint, without trying', () => {
    const r = run(['earthai-live', 'uptime'], { onMain: true });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/box\.sh cloudlayer/);
    expect(calls()).toEqual([]);
  });

  it('retries a connection failure three times, and a refusal not at all', () => {
    const r = run(['sl-pg-1', 'true'], { onMain: true, sshExit: 255 });
    expect(r.status).toBe(255);
    expect(calls().filter((c) => c.startsWith('ssh')).length).toBe(3);
    rmSync(path.join(dir, 'calls'));
    const r2 = run(['sl-pg-1', 'false'], { onMain: true, sshExit: 1 });
    expect(r2.status).toBe(1);
    expect(calls().filter((c) => c.startsWith('ssh')).length).toBe(1);
  });

  it('an unknown name exits 2', () => {
    expect(run(['no-such-box']).status).toBe(2);
  });
});
