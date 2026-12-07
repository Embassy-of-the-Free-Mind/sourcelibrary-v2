// Pins the "one chunk ahead" rule of scripts/gpu/ocr-filler.sh (#663): while one filler chunk runs, exactly one
// more is queued; never two pending, never a chunk queued behind a hand-queued job. No card: nvidia-smi is a fake
// on PATH, the queue is a temp dir, gpu-queue.sh is a fake that records the add.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = path.resolve(__dirname, '../..');
const FILLER = path.join(REPO, 'scripts/gpu/ocr-filler.sh');
let dir: string;
const q = (...p: string[]) => path.join(dir, 'q', ...p);
const touch = (state: string, name: string) => fs.writeFileSync(q(state, name + '.sh'), '#!/bin/bash\n');

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filler-'));
  for (const d of ['pending', 'running', 'done', 'failed', 'held', 'ocr-filler']) fs.mkdirSync(q(d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin/nvidia-smi'), '#!/bin/bash\ncase "$*" in *compute-apps*) ;; *) echo 100;; esac\n', { mode: 0o755 });
  // fake queue: records the add into pending/ like the real one
  fs.writeFileSync(path.join(dir, 'bin/gpu-queue.sh'), `#!/bin/bash\ncp "$2" "${q('pending')}/$3.sh"\n`, { mode: 0o755 });
  const lane = path.join(dir, 'lane');
  fs.mkdirSync(path.join(lane, 'plan'), { recursive: true });
  fs.writeFileSync(path.join(lane, 'plan/b1.json'), JSON.stringify({ bid: 'b1', pages: [{ pn: 1 }, { pn: 2 }] }));
  fs.writeFileSync(path.join(dir, 'routes.tsv'), `on\tzt\tpaddle-zh\t663\t${lane}\thold\t3\tdown\n`);
});

function run() {
  const r = spawnSync('bash', [FILLER, 'run'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      OCR_FILLER_ROUTES: path.join(dir, 'routes.tsv'),
      GPU_QUEUE_DIR: q(), GPU_QUEUE_OUT: path.join(dir, 'out'),
      GPU_QUEUE_BIN: path.join(dir, 'bin/gpu-queue.sh'), GPU_LOCK: path.join(dir, 'gpu.lock'),
      OCR_FILLER_STATE: q('ocr-filler'), NTFY_TOPIC: 'http://127.0.0.1:9/x',
      // the script's own lock: the default /tmp/ocr-filler.lock is root's on gex45, where six of the test runners live
      OCR_FILLER_LOCK: path.join(dir, 'filler.lock'),
    },
  });
  return { out: r.stdout + r.stderr, pending: fs.readdirSync(q('pending')).sort(), running: fs.readdirSync(q('running')).sort() };
}

describe('ocr-filler one chunk ahead', () => {
  it('empty queue: queues chunk 1', () => {
    expect(run().pending).toEqual(['zy-ocr-zt-c001.sh']);
  });
  it('one filler chunk running, nothing pending: queues exactly one more', () => {
    touch('running', 'zy-ocr-zt-c001');
    const r = run();
    expect(r.pending).toEqual(['zy-ocr-zt-c002.sh']);
    expect(run().pending).toEqual(['zy-ocr-zt-c002.sh']); // a second tick adds nothing: never two pending
  });
  it('one running + one pending: queues nothing', () => {
    touch('running', 'zy-ocr-zt-c001'); touch('pending', 'zy-ocr-zt-c002');
    expect(run().pending).toEqual(['zy-ocr-zt-c002.sh']);
  });
  it('a hand-queued job running: queues nothing behind it (old rule)', () => {
    touch('running', '70-hand-job');
    expect(run().pending).toEqual([]);
  });
  it('a hand-queued job pending: queues nothing, and it sorts ahead of a filler chunk', () => {
    touch('running', 'zy-ocr-zt-c001'); touch('pending', '70-hand-job');
    expect(run().pending).toEqual(['70-hand-job.sh']);
    expect(['zy-ocr-zt-c002.sh', '70-hand-job.sh'].sort()[0]).toBe('70-hand-job.sh');
  });
});
