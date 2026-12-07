// disk-steward.sh step 3 (#1586): lanes that write straight under $SCRATCH/sl (main's cli-ocr-lane held 41 GB on a
// root disk at 91% on 2026-12-02) keep day folders that no rule reached. Their idle day folders are now candidates,
// like jobs/<lane>/<date>; the lane folder, the checkout beside it and a day folder written today are not, and a day
// folder under $SCRATCH/sl/jobs is listed once. Dry run only: nothing is archived or removed.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STEWARD = path.resolve(__dirname, '../../scripts/workers/disk-steward.sh');
// The steward is a Linux tool (flock, GNU find/df): the CI runners have them, a Mac does not.
const linuxTools = spawnSync('bash', ['-c', 'command -v flock && df --output=pcent / && find / -maxdepth 0 -printf x'], { encoding: 'utf8' }).status === 0;
const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach((t) => fs.rmSync(t, { recursive: true, force: true }));
});

const folder = (dir: string, days: number) => {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'p.txt');
  fs.writeFileSync(f, Buffer.alloc(2 * 1048576, 120));
  const t = new Date(Date.now() - days * 86400e3);
  fs.utimesSync(f, t, t);
  fs.utimesSync(dir, t, t);
};

describe.skipIf(!linuxTools)('disk-steward.sh: day folders of lanes under $SCRATCH/sl (#1586)', () => {
  it('lists idle lane day folders once, and never the lane folder, the checkout or a fresh day', () => {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'sld-'));
    tmps.push(t);
    const sl = path.join(t, 'scratch', 'sl');
    folder(path.join(sl, 'cli-ocr-lane', '2026-11-01'), 30);
    folder(path.join(sl, 'cli-ocr-lane', '2026-12-02'), 0);
    fs.writeFileSync(path.join(sl, 'cli-ocr-lane', 'ledger.jsonl'), '{}\n');
    folder(path.join(sl, 'reader-request-lane', '2026-11-02'), 30);
    folder(path.join(sl, 'sourcelibrary', 'scripts'), 30);
    folder(path.join(sl, 'jobs', 'some-lane', '2026-11-03'), 30);
    const root = path.join(t, 'root');
    fs.mkdirSync(root, { recursive: true });
    const env = {
      ...process.env,
      DISK_STEWARD_ROOT: root, DISK_STEWARD_SL: path.join(t, 'no-sl'), DISK_STEWARD_VOL: path.join(t, 'no-vol'),
      DISK_STEWARD_TMP: path.join(t, 'tmp'), DISK_STEWARD_RUNNER_HOME: path.join(t, 'none'),
      DISK_STEWARD_RUNNER_USER: 'no-such-user-1586', HF_HUB_CACHE: path.join(t, 'none'),
      DISK_STEWARD_STATE: path.join(t, 'state'), DISK_STEWARD_LOCK: path.join(t, 'lock'),
      DISK_STEWARD_TRANSCRIPT_DEST: path.join(t, 'none'), DISK_STEWARD_MIN_MB: '1', DISK_STEWARD_TOP: '',
      DISK_STEWARD_SCRATCH: path.join(t, 'scratch'), DISK_STEWARD_COLD: '/bin/false',
    };
    fs.mkdirSync(env.DISK_STEWARD_TMP, { recursive: true });
    const r = spawnSync('bash', [STEWARD, '--band', '0'], { encoding: 'utf8', env });
    const out = r.stdout + r.stderr;
    expect(r.status, out).toBe(0);
    const would = [...out.matchAll(/would archive (\/\S+)/g)].map((m) => path.relative(sl, m[1])).sort();
    expect(would, out).toEqual([
      'cli-ocr-lane/2026-11-01',
      'jobs/some-lane',
      'jobs/some-lane/2026-11-03',
      'reader-request-lane/2026-11-02',
    ]);
  });
});
