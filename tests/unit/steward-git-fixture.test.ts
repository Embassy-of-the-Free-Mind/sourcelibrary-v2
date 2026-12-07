// disk-steward.sh step 3 (#367): a `git init` with no commit and no remote (a test's fixture repo in a finished job's
// tmp/) does not hold the job folder as "uncommitted work"; a checkout with commits and uncommitted changes still does.
// Dry run only: nothing is archived or removed.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STEWARD = path.resolve(__dirname, '../../scripts/workers/disk-steward.sh');
// The steward is a Linux tool (flock, GNU find/df): the CI runners have them, a Mac does not.
const linuxTools = spawnSync('bash', ['-c', 'command -v flock && command -v git && df --output=pcent / && find / -maxdepth 0 -printf x'], { encoding: 'utf8' }).status === 0;
const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach((t) => fs.rmSync(t, { recursive: true, force: true }));
});

const git = (dir: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
};

describe.skipIf(!linuxTools)('disk-steward.sh: a no-commit git fixture does not hold a job folder (#367)', () => {
  it('archives the job with a fixture repo, keeps the job with real uncommitted work', () => {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'sgf-'));
    tmps.push(t);
    const root = path.join(t, 'root');
    const jobs = path.join(root, 'jobs');
    // Finished job: big output plus a fixture repo with staged files and no commit.
    const done = path.join(jobs, 'finished-job');
    fs.mkdirSync(path.join(done, 'tmp', 'mfw-x'), { recursive: true });
    fs.writeFileSync(path.join(done, 'out.bin'), Buffer.alloc(2 * 1048576, 120));
    git(path.join(done, 'tmp', 'mfw-x'), 'init', '-q');
    fs.writeFileSync(path.join(done, 'tmp', 'mfw-x', 'bad.mjs'), 'x\n');
    git(path.join(done, 'tmp', 'mfw-x'), 'add', 'bad.mjs');
    // Job with a real checkout: one commit, then an uncommitted change.
    const busy = path.join(jobs, 'busy-job');
    fs.mkdirSync(busy, { recursive: true });
    fs.writeFileSync(path.join(busy, 'out.bin'), Buffer.alloc(2 * 1048576, 120));
    git(busy, 'init', '-q');
    fs.writeFileSync(path.join(busy, 'a.txt'), 'a\n');
    git(busy, 'add', 'a.txt');
    git(busy, 'commit', '-qm', 'a');
    fs.writeFileSync(path.join(busy, 'a.txt'), 'changed\n');
    // Both idle a month (git wrote its files just now).
    spawnSync('bash', ['-c', `find "${jobs}" -exec touch -h -d '30 days ago' {} +`]);
    const env = {
      ...process.env,
      DISK_STEWARD_ROOT: root, DISK_STEWARD_SL: path.join(t, 'no-sl'), DISK_STEWARD_VOL: path.join(t, 'no-vol'),
      DISK_STEWARD_TMP: path.join(t, 'tmp'), DISK_STEWARD_RUNNER_HOME: path.join(t, 'none'),
      DISK_STEWARD_RUNNER_USER: 'no-such-user-367', HF_HUB_CACHE: path.join(t, 'none'),
      DISK_STEWARD_STATE: path.join(t, 'state'), DISK_STEWARD_LOCK: path.join(t, 'lock'),
      DISK_STEWARD_TRANSCRIPT_DEST: path.join(t, 'none'), DISK_STEWARD_MIN_MB: '1', DISK_STEWARD_TOP: '',
      DISK_STEWARD_SCRATCH: path.join(t, 'no-scratch'), DISK_STEWARD_COLD: '/bin/false',
    };
    fs.mkdirSync(env.DISK_STEWARD_TMP, { recursive: true });
    const r = spawnSync('bash', [STEWARD, '--band', '0'], { encoding: 'utf8', env });
    const out = r.stdout + r.stderr;
    expect(r.status, out).toBe(0);
    expect(out).toMatch(new RegExp(`would archive ${done.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `));
    expect(out).toMatch(new RegExp(`keep ${busy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} .*uncommitted work`));
  });
});
