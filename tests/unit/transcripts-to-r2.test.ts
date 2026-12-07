// disk-steward.sh step 1i (#367; Derek 2026-11-21: "Yes, all boxes, with the backup kept as the second copy"):
// finished jobs' transcript folders, idle 16 days and already in a restic snapshot, are archived to R2 by the
// steward's verified routine. These tests hold the selection to its rules (only a DONE job's folder; never one
// written recently, held open, or missing from the backup) and run the steward end to end against a fake cold store:
// the archive is verified, the folder and the link step 1g left both go, and `restore` brings both back byte-identical.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PICK = path.resolve(__dirname, '../../scripts/workers/transcripts-to-r2.py');
const STEWARD = path.resolve(__dirname, '../../scripts/workers/disk-steward.sh');
const hasZstd = spawnSync('bash', ['-c', 'command -v zstd && command -v lsof'], { encoding: 'utf8' }).status === 0;

const tmps: string[] = [];
afterEach(() => {
  tmps.splice(0).forEach((t) => fs.rmSync(t, { recursive: true, force: true }));
});
const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? [p, ...walk(p)] : [p];
  });
const age = (dir: string, days: number) => {
  const t = new Date(Date.now() - days * 86400e3);
  for (const p of [...walk(dir), dir]) fs.lutimesSync(p, t, t);
};
const tree = (d: string) =>
  walk(d).sort().map((p) => {
    const st = fs.lstatSync(p), rel = path.relative(d, p);
    if (st.isSymbolicLink()) return `${rel} -> ${fs.readlinkSync(p)}`;
    if (st.isDirectory()) return `${rel}/`;
    return `${rel} ${st.size} ${fs.readFileSync(p).toString('base64')}`;
  });

const setup = () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'ttr-'));
  tmps.push(t);
  const root = path.join(t, 'root');
  const proj = path.join(root, '.claude', 'projects');
  const jobsDir = path.join(root, 'claude-jobs');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(jobsDir, { recursive: true });
  const job = (name: string, done: boolean) => {
    fs.writeFileSync(path.join(jobsDir, `${name}.brief.txt`), 'Lands: #1\n');
    if (done) fs.writeFileSync(path.join(jobsDir, `${name}.done`), '');
  };
  const mk = (name: string, days: number) => {
    const d = path.join(proj, name);
    fs.mkdirSync(path.join(d, 'sess', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(d, 'a.jsonl'), '{"type":"user"}\n'.repeat(500));
    fs.writeFileSync(path.join(d, 'sess', 'subagents', 'b.jsonl'), Buffer.alloc(70000, 7));
    age(d, days);
    return d;
  };
  // One restic snapshot, taken an hour ago, of the given paths.
  const snap = (paths: string[], hoursAgo = 1) => {
    const f = path.join(t, 'snaps.json');
    fs.writeFileSync(f, JSON.stringify([{ time: new Date(Date.now() - hoursAgo * 3600e3).toISOString(), paths }]));
    return f;
  };
  return { t, root, proj, jobsDir, job, mk, snap };
};
const pick = (s: ReturnType<typeof setup>, snaps: string, extra: string[] = []) => {
  const r = spawnSync('python3', [PICK, '--jobs-dir', s.jobsDir, '--min-mb', '0', '--snapshots-json', snaps,
    '--pointer-dir', path.join(s.root, 'claude-transcripts-in-r2'), '--verbose', ...extra, s.proj], { encoding: 'utf8' });
  return { rc: r.status, picked: r.stdout.trim().split('\n').filter(Boolean).map((l) => { const [h, ...rest] = l.split('\t'); const [n, kb, ...path] = h.split(' '); return [n, kb, path.join(' '), ...rest]; }), err: r.stderr };
};

describe('transcripts-to-r2.py (disk-steward step 1i, #367)', () => {
  it('picks only a finished job\'s folder idle 16 days and in a snapshot taken after its last write', () => {
    const s = setup();
    s.job('alpha-1', true); s.job('beta-2', false); s.job('gamma', true); s.job('gamma-2', false);
    const done = s.mk('-root-worktrees-job-alpha-1', 20);
    s.mk('-root-worktrees-job-beta-2', 20);        // job not done
    s.mk('-root-jobs-gamma-2-w1', 20);             // longest name is gamma-2, not done: gamma must not claim it
    s.mk('-root-sourcelibrary', 40);               // an interactive session, no job
    s.mk('-root-worktrees-job-gamma', 5);          // done but written 5 d ago
    const r = pick(s, s.snap([s.proj]));
    expect(r.rc).toBe(0);
    expect(r.picked.map((p) => p[2])).toEqual([done]);
    const [, kb, real, ptr, link] = r.picked[0];
    expect(Number(kb)).toBeGreaterThan(0);
    expect(real).toBe(done);
    expect(ptr).toBe(path.join(s.root, 'claude-transcripts-in-r2', 'claude', '-root-worktrees-job-alpha-1.IN-R2.txt'));
    expect(link).toBe('-');
    expect(r.err).toMatch(/job beta-2 has no \.done/);
    expect(r.err).toMatch(/job gamma-2 has no \.done/);
    expect(r.err).toMatch(/written 5 d ago/);
  });

  it('keeps a folder the backup does not hold: no snapshot path covers it, or the snapshot is older than its last write', () => {
    const s = setup();
    s.job('alpha-1', true);
    s.mk('-root-worktrees-job-alpha-1', 20);
    expect(pick(s, s.snap(['/elsewhere'])).picked).toEqual([]);
    expect(pick(s, s.snap([s.proj], 21 * 24)).picked).toEqual([]);
    const none = pick(s, path.join(s.t, 'missing.json'));
    expect(none.picked).toEqual([]);
    expect(none.err).toMatch(/no second copy/);
  });

  it('keeps a folder in which a process holds a file open', () => {
    const s = setup();
    s.job('alpha-1', true);
    const d = s.mk('-root-worktrees-job-alpha-1', 20);
    const open = path.join(s.t, 'open.txt');
    fs.writeFileSync(open, path.join(d, 'a.jsonl') + '\n');
    const r = pick(s, s.snap([s.proj]), ['--open-list', open]);
    expect(r.picked).toEqual([]);
    expect(r.err).toMatch(/open files/);
  });

  it('takes a folder idle 2 days only once the usage ledger has counted every transcript in it (#367)', () => {
    const s = setup();
    s.job('alpha-1', true);
    const d = s.mk('-root-worktrees-job-alpha-1', 2);
    const files = [path.join(d, 'a.jsonl'), path.join(d, 'sess', 'subagents', 'b.jsonl')];
    const state = (offs: number[], extra = {}) => {
      const f = path.join(s.t, 'ledger-state.json');
      fs.writeFileSync(f, JSON.stringify({ covers_from: '2026-01-01', files: Object.fromEntries(files.map((p, i) => [p, { off: offs[i] }])), ...extra }));
      return ['--ledger-state', f];
    };
    const full = files.map((p) => fs.statSync(p).size);
    expect(pick(s, s.snap([s.proj])).picked).toEqual([]);                                  // no ledger: the 16-day rule
    const partial = pick(s, s.snap([s.proj]), state([full[0], full[1] - 1]));
    expect(partial.picked).toEqual([]);
    expect(partial.err).toMatch(/ledger has not counted it/);
    expect(pick(s, s.snap([s.proj]), state(full, { pending: 'run-1' })).picked).toEqual([]); // a run in progress
    expect(pick(s, s.snap([s.proj]), state(full)).picked.map((p) => p[2])).toEqual([d]);
    expect(pick(s, s.snap([s.proj], 72), state(full)).picked).toEqual([]);                  // and restic still must hold it
  });

  it('follows a link step 1g left to the real folder on the job disk, and reports the link', () => {
    const s = setup();
    s.job('alpha-1', true);
    const vol = path.join(s.t, 'vol', 'claude-projects', 'claude');
    fs.mkdirSync(vol, { recursive: true });
    const d = s.mk('-root-worktrees-job-alpha-1', 20);
    const real = path.join(vol, path.basename(d));
    fs.renameSync(d, real);
    fs.symlinkSync(real, d);
    expect(pick(s, s.snap([s.proj])).picked).toEqual([]);   // the backup must hold the REAL path
    const r = pick(s, s.snap([path.join(s.t, 'vol', 'claude-projects')]));
    expect(r.picked.map((p) => [p[2], p[4]])).toEqual([[real, d]]);
  });
});

// A cold store in a folder, speaking cold-r2.mjs's put/get/rm/put-json protocol.
const fakeCold = (dir: string) => {
  const f = path.join(dir, 'fake-cold.sh');
  fs.writeFileSync(f, `#!/bin/bash
store=${JSON.stringify(path.join(dir, 'store'))}; mkdir -p "$store"; cmd=$1; key=$2; o="$store/$(echo "$key" | tr / _)"
case "$cmd" in
  put) cat > "$o"; echo "{\\"key\\":\\"$key\\",\\"bytes\\":$(stat -c %s "$o"),\\"sha256\\":\\"$(sha256sum "$o" | cut -d' ' -f1)\\"}" ;;
  get) cat "$o"; [ "$3" = --sum-to ] && echo "{\\"bytes\\":$(stat -c %s "$o"),\\"sha256\\":\\"$(sha256sum "$o" | cut -d' ' -f1)\\"}" > "$4" ;;
  put-json) echo "$3" > "$o" ;;
  rm) rm -f "$o" ;;
esac
`);
  fs.chmodSync(f, 0o755);
  return f;
};

describe.skipIf(!hasZstd)('disk-steward.sh archives a finished transcript and restores it (#367)', () => {
  it('moves (1g), archives (1i + 3) with the link removed, then restore brings folder and link back', () => {
    const s = setup();
    s.job('alpha-1', true);
    const d = s.mk('-root-worktrees-job-alpha-1', 20);
    const before = tree(d);
    // A job scratch folder whose name holds a space rides the same list: its line has no pointer/link fields.
    const spaced = path.join(s.root, 'jobs', 'old scratch');
    fs.mkdirSync(spaced, { recursive: true });
    fs.writeFileSync(path.join(spaced, 'f.txt'), Buffer.alloc(2 * 1048576, 120));
    const old = new Date(Date.now() - 40 * 86400e3);
    fs.utimesSync(path.join(spaced, 'f.txt'), old, old); fs.utimesSync(spaced, old, old);
    const volDest = path.join(s.t, 'vol', 'claude-projects');
    const env = {
      ...process.env,
      DISK_STEWARD_ROOT: s.root, DISK_STEWARD_SL: path.join(s.t, 'no-sl'), DISK_STEWARD_VOL: path.join(s.t, 'no-vol'),
      DISK_STEWARD_TMP: path.join(s.t, 'tmp'), DISK_STEWARD_RUNNER_HOME: path.join(s.t, 'none'),
      DISK_STEWARD_RUNNER_USER: 'no-such-user-367', HF_HUB_CACHE: path.join(s.t, 'none'),
      DISK_STEWARD_STATE: path.join(s.t, 'state'), DISK_STEWARD_LOCK: path.join(s.t, 'lock'),
      DISK_STEWARD_TRANSCRIPT_DEST: volDest, DISK_STEWARD_TRANSCRIPT_R2_MIN_MB: '0', DISK_STEWARD_MIN_MB: '1',
      DISK_STEWARD_SNAPSHOTS_JSON: s.snap([volDest]), DISK_STEWARD_COLD: fakeCold(s.t), DISK_STEWARD_TOP: '',
      DISK_STEWARD_SCRATCH: path.join(s.t, 'no-scratch'),
    };
    fs.mkdirSync(env.DISK_STEWARD_TMP, { recursive: true });
    // The runners are real job boxes (cloudlayer's job disk is /data/scratch). On 2026-11-21 this test, before
    // DISK_STEWARD_SCRATCH existed, copied 5 real job folders there into the fake store and tried to remove them;
    // only their root ownership kept them (#367).
    // So a dry run goes first, and --apply runs only if every folder it would touch is inside the test's temp dir.
    const dry = spawnSync('bash', [STEWARD, '--band', '0'], { encoding: 'utf8', env });
    const touched = [...(dry.stdout + dry.stderr).matchAll(/would (?:archive|move) (\/\S+)/g)].map((m) => m[1]);
    expect(touched.length, dry.stdout + dry.stderr).toBeGreaterThan(0);
    expect(touched.filter((p) => !p.startsWith(s.t + '/')), 'the steward would touch a folder outside the test').toEqual([]);
    const r = spawnSync('bash', [STEWARD, '--apply', '--band', '0'], { encoding: 'utf8', env });
    const out = r.stdout + r.stderr;
    expect(r.status, out).toBe(0);
    const done = [...out.matchAll(/(?:archived|moved) (\/\S+)/g)].map((m) => m[1]);
    expect(done.filter((p) => !p.startsWith(s.t + '/'))).toEqual([]);
    const real = path.join(volDest, 'claude', path.basename(d));
    expect(out).toMatch(/archived .*-root-worktrees-job-alpha-1/);
    expect(fs.existsSync(real)).toBe(false);
    expect(() => fs.lstatSync(d)).toThrow(); // the link 1g left is gone with the folder
    const ptr = path.join(s.root, 'claude-transcripts-in-r2', 'claude', path.basename(d) + '.IN-R2.txt');
    const ptrText = fs.readFileSync(ptr, 'utf8');
    expect(ptrText).toContain(`path=${real}`);
    expect(ptrText).toContain(`link=${d}`);
    expect(out).toMatch(/archived .*jobs\/old scratch /);
    expect(fs.existsSync(path.join(s.root, 'jobs', 'old scratch.IN-R2.txt'))).toBe(true);
    expect(fs.readdirSync(path.join(s.t, 'store')).length).toBe(4); // two archives and their manifests

    const back = spawnSync('bash', [STEWARD, 'restore', ptr], { encoding: 'utf8', env });
    expect(back.status, back.stdout + back.stderr).toBe(0);
    expect(fs.lstatSync(d).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(d)).toBe(real);
    expect(tree(real).filter((l) => !l.startsWith('.restored-from-cold'))).toEqual(before);
    expect(fs.existsSync(ptr)).toBe(false); // renamed .RESTORED-<date>.txt
  });
});
