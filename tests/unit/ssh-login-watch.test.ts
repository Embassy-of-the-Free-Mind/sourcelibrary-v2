// ssh-login-watch.sh (#2343): which SSH logins page, which are learned, which are only counted.
import { describe, it, expect } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/ssh-login-watch.sh');
const RPC = path.resolve(__dirname, '../../scripts/workers/box-rpc.sh');

const keypair = (dir: string, name: string) => {
  const f = path.join(dir, name);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', f]);
  const pub = fs.readFileSync(`${f}.pub`, 'utf8').trim();
  const fp = execFileSync('ssh-keygen', ['-lf', `${f}.pub`], { encoding: 'utf8' }).split(' ')[1];
  return { pub, fp };
};
const line = (fp: string, ip: string, method = 'publickey', user = 'root') =>
  `2026-12-13T10:00:00+0000 box sshd[1]: Accepted ${method} for ${user} from ${ip} port 5555 ssh2${method === 'publickey' ? `: ED25519 ${fp}` : ''}`;

const setup = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slw-')));
  const laptop = keypair(dir, 'laptop');
  const mesh = keypair(dir, 'mesh@other');
  const stranger = keypair(dir, 'stranger');
  const ak = path.join(dir, 'authorized_keys');
  fs.writeFileSync(ak, `${laptop.pub}\nrestrict,from="5.6.7.8",command="/root/bin/box-rpc.sh" ${mesh.pub}\n`);
  // journal stub: the 14-day history that init learns from
  const journal = path.join(dir, 'journal.sh');
  fs.writeFileSync(journal, `#!/bin/bash\ncat <<'X'\n${line(laptop.fp, '77.164.1.1')}\n${line(mesh.fp, '5.6.7.8')}\nX\n`, { mode: 0o755 });
  const boxsh = path.join(dir, 'box.sh');
  // stand-in for box.sh: same BOXES table shape; records "<box> <verb> <stdin>" for each call by name
  const calls = path.join(dir, 'calls');
  fs.writeFileSync(boxsh, `#!/bin/bash\nBOXES="testbox=1.1.1.1 peer1=2.2.2.2 peer2=3.3.3.3"\n[ "$1" = self ] && { echo testbox; exit 0; }\n[ -n "$SLOW_BOX" ] && sleep 0.5\necho "$1 $2 $(cat)" >> ${calls}\n`, { mode: 0o755 });
  const env = { ...process.env, SSH_WATCH_STATE: path.join(dir, 'state'), SSH_WATCH_LOGDIR: path.join(dir, 'logs'),
    SSH_WATCH_BOXSH: boxsh, SSH_WATCH_KEYFILES: ak, SSH_WATCH_JOURNAL: journal, SSH_WATCH_NOPAGE: '1' };
  const run = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env });
  const runSlow = (...args: string[]) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { ...env, SLOW_BOX: '1' }, stdio: 'ignore' }); // like systemd: done when the process exits, not when its pipes close
  expect(run('init').stdout).toMatch(/2 keys \(1 unpinned\), 2 key\+network pairs/);
  const copies = () => { try { return fs.readFileSync(calls, 'utf8'); } catch { return ''; } };
  return { dir, ak, laptop, mesh, stranger, run, runSlow, copies };
};

describe('ssh-login-watch', () => {
  it('a known key from a known network is quiet', () => {
    const { laptop, run } = setup();
    const r = run('test-line', line(laptop.fp, '77.164.200.3'));
    expect(r.stdout.trim()).toBe('ok-known-net');
  });
  it('the laptop key from a new network pages once, then the network is known', () => {
    const { laptop, run } = setup();
    const first = run('test-line', line(laptop.fp, '187.13.13.208'));
    expect(first.stdout).toMatch(/PAGE: testbox: laptop from a new network/);
    expect(first.stdout).toMatch(/new-net/);
    expect(first.stdout).not.toMatch(/187\.13\.13\.208/); // the page names the /16, not the address
    expect(run('test-line', line(laptop.fp, '187.13.99.1')).stdout.trim()).toBe('ok-known-net');
  });
  it('a key that was never allowed pages with its address', () => {
    const { stranger, run } = setup();
    const r = run('test-line', line(stranger.fp, '203.0.113.9'));
    expect(r.stdout).toMatch(/PAGE: testbox: login by an unknown key .*203\.0\.113\.9/);
    expect(r.stdout).toMatch(/unknown-key/);
  });
  it('a password login always pages', () => {
    const { run } = setup();
    expect(run('test-line', line('', '198.51.100.7', 'password', 'xfer')).stdout).toMatch(/PAGE: testbox: password login as xfer[\s\S]*password/);
  });
  it('a pinned mesh key is counted, not copied, and pages if it shows up elsewhere', () => {
    const { mesh, run, dir } = setup();
    expect(run('test-line', line(mesh.fp, '5.6.7.8')).stdout.trim()).toBe('ok-pinned');
    expect(fs.readFileSync(path.join(dir, 'state', 'pinned-count'), 'utf8')).toMatch(/mesh@other/);
    expect(run('test-line', line(mesh.fp, '9.9.9.9')).stdout).toMatch(/PAGE: testbox: pinned key from a new address[\s\S]*pin-moved/);
  });
  it('check pages when an authorized_keys file gains a key', () => {
    const { ak, stranger, run } = setup();
    fs.appendFileSync(ak, `${stranger.pub}\n`);
    expect(run('check').stdout).toMatch(/PAGE: testbox: a new key can log in as root/);
  });
  it('check has delivered its heartbeat to every peer by the time it exits (systemd kills what a oneshot leaves behind)', () => {
    const { runSlow, copies } = setup();
    runSlow('check');
    const c = copies(); // read at once: a copy still running when check returned would be killed on a real box
    expect(c).toMatch(/^peer1 login-note .*testbox heartbeat watch=/m);
    expect(c).toMatch(/^peer2 login-note .*testbox heartbeat watch=/m);
  });
  it('copies go to each other box by name through login-note, never to this box, and mesh logins are not copied', async () => {
    const { laptop, mesh, run, copies } = setup();
    run('test-line', line(laptop.fp, '77.164.200.3'));
    await new Promise((r) => setTimeout(r, 300)); // copies run in the background
    const c = copies();
    expect(c).toMatch(/^peer1 login-note .*login publickey user=root from=77\.164\.200\.3/m);
    expect(c).toMatch(/^peer2 login-note /m);
    expect(c).not.toMatch(/^testbox /m);
    const before = copies().length;
    run('test-line', line(mesh.fp, '5.6.7.8'));
    await new Promise((r) => setTimeout(r, 300));
    expect(copies().length).toBe(before);
  });
  it('a stranger cannot forge an accepted login through the username sshd logs before authentication', () => {
    const { run } = setup();
    for (const forged of [
      '2026-12-13T10:00:00+0000 box sshd[7]: Invalid user Accepted password for root from 1.2.3.4 port 1 ssh2 from 203.0.113.5 port 4444',
      '2026-12-13T10:00:00+0000 box sshd[7]: Connection closed by invalid user x sshd[1]: Accepted password for root from 1.2.3.4 port 1 ssh2 203.0.113.5 port 4444 [preauth]',
      '2026-12-13T10:00:00+0000 box sshd[7]: Failed password for invalid user Accepted password for root from 1.2.3.4 port 22 ssh2',
    ]) {
      const r = run('test-line', forged);
      expect([forged, r.stdout]).toEqual([forged, '']);
    }
  });
  it('a page for the same key and network goes out once a day', () => {
    const { stranger, run } = setup();
    expect(run('test-line', line(stranger.fp, '203.0.113.9')).stdout).toMatch(/PAGE/);
    expect(run('test-line', line(stranger.fp, '203.0.113.9')).stdout).not.toMatch(/PAGE/);
  });
});

describe('box-rpc login-note', () => {
  it('appends lines to a file named for the caller, never anything else', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rpc-ln-')));
    const call = (input: string, from = '10.0.0.9') => spawnSync('bash', [RPC], { input, encoding: 'utf8',
      env: { ...process.env, SSH_ORIGINAL_COMMAND: 'login-note', SSH_CLIENT: `${from} 1 22`, BOX_RPC_LOG: path.join(dir, 'rpc.log'), BOX_RPC_LOGIN_DIR: dir } });
    expect(call('one\ntwo\n').stdout).toMatch(/^ok 2/);
    expect(call('three\n').stdout).toMatch(/^ok 1/);
    const got = fs.readFileSync(path.join(dir, 'from-10.0.0.9.log'), 'utf8').trim().split('\n');
    expect(got.map((l) => l.split(' ').slice(1).join(' '))).toEqual(['one', 'two', 'three']);
    const many = Array.from({ length: 300 }, (_, i) => `l${i}`).join('\n');
    expect(call(many, '10.0.0.8').stdout).toMatch(/^ok 200/);
  });
});
