// reap-worktrees.mjs keeps any worktree with "real uncommitted work". On 2026-11-26 it kept 16 on the
// laptop, and 13 held only scratch: an untracked `scratchpad/` or `__pycache__/` folders (#1178).
// These tests run the real script, `--apply` included, against a throwaway repo and worktrees in a temp
// dir. Every path the script touches comes from the git repo it is started in (its cwd), so nothing
// outside the temp dir is reachable. They hold the rules:
//   - `__pycache__/` is generated: a worktree holding only that is removed.
//   - an untracked `scratchpad/` is MOVED to <main>/.claude/worktree-rescue/<date>/<name>/scratchpad/
//     before the worktree is removed, and the file is there afterwards;
//   - if that destination already exists, nothing moves and the worktree is kept;
//   - a real modified file keeps the worktree (and its scratchpad stays put);
//   - a live process with its cwd inside keeps the worktree (occupancy comes first);
//   - the dry run (the default) says "would rescue" and touches nothing.
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REAPER = path.resolve(__dirname, '../../scripts/maintenance/reap-worktrees.mjs');
const hasLsof = spawnSync('bash', ['-c', 'command -v lsof'], { encoding: 'utf8' }).status === 0;

// A clean env for git: hooks and CI can export GIT_DIR / GIT_WORK_TREE, which would point every
// command below at the real repo instead of the throwaway one.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
Object.assign(env, {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
});
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

const tmps: string[] = [];
const kids: ChildProcess[] = [];
afterEach(() => {
  kids.splice(0).forEach((k) => k.kill('SIGKILL'));
  tmps.splice(0).forEach((t) => fs.rmSync(t, { recursive: true, force: true }));
});

function setup() {
  const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'reap-wt-')));
  tmps.push(t);
  const main = path.join(t, 'repo');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'tracked.txt'), 'original\n');
  // Tracked like the real repo's scripts/eval/, so git lists `?? scripts/eval/__pycache__/` rather
  // than collapsing a wholly untracked tree to `?? scripts/` (which the reaper rightly keeps).
  fs.mkdirSync(path.join(main, 'scripts', 'eval'), { recursive: true });
  fs.writeFileSync(path.join(main, 'scripts', 'eval', 'run.py'), 'print(1)\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const wtDir = path.join(main, '.claude', 'worktrees');
  fs.mkdirSync(wtDir, { recursive: true });
  const wt = (name: string) => {
    const p = path.join(wtDir, name);
    git(main, 'worktree', 'add', '-q', '-b', name, p);
    return p;
  };
  const write = (p: string, body: string) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  };
  const run = (...args: string[]) => {
    const r = spawnSync('node', [REAPER, ...args], { cwd: main, env, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const worktrees = () => git(main, 'worktree', 'list', '--porcelain');
  const rescueRoot = path.join(main, '.claude', 'worktree-rescue');
  return { t, main, wt, write, run, worktrees, rescueRoot };
}

describe('reap-worktrees: scratch is not work (#1178)', () => {
  it('rescues an untracked scratchpad/, then removes the worktree', () => {
    const s = setup();
    const scratch = s.wt('scratch-only');
    s.write(path.join(scratch, 'scratchpad', 'eval', 'out.jsonl'), '{"only":"copy"}\n');

    const r = s.run('--apply');
    expect(r.code, r.out).toBe(0);
    expect(s.worktrees()).not.toContain(scratch);
    expect(fs.existsSync(scratch)).toBe(false);
    const days = fs.readdirSync(s.rescueRoot);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const rescued = path.join(s.rescueRoot, days[0], 'scratch-only', 'scratchpad', 'eval', 'out.jsonl');
    expect(fs.readFileSync(rescued, 'utf8')).toBe('{"only":"copy"}\n');
    expect(r.out).toContain('rescued');
  });

  it('removes a worktree whose only untracked entries are __pycache__/ and *.pyc', () => {
    const s = setup();
    const py = s.wt('pycache-only');
    s.write(path.join(py, 'scripts', 'eval', '__pycache__', 'm.cpython-312.pyc'), 'x');
    s.write(path.join(py, 'scripts', 'stray.pyc'), 'x');

    const r = s.run('--apply');
    expect(r.code, r.out).toBe(0);
    expect(s.worktrees()).not.toContain(py);
    expect(fs.existsSync(s.rescueRoot)).toBe(false);
  });

  it('keeps a worktree with one real modified file, and leaves its scratchpad in place', () => {
    const s = setup();
    const real = s.wt('real-work');
    fs.writeFileSync(path.join(real, 'tracked.txt'), 'edited\n');
    s.write(path.join(real, 'scratchpad', 'note.md'), 'n\n');

    const r = s.run('--apply');
    expect(r.code, r.out).toBe(0);
    expect(s.worktrees()).toContain(real);
    expect(fs.readFileSync(path.join(real, 'tracked.txt'), 'utf8')).toBe('edited\n');
    expect(fs.existsSync(path.join(real, 'scratchpad', 'note.md'))).toBe(true);
    expect(fs.existsSync(s.rescueRoot)).toBe(false);
    expect(r.out).toContain('real-work');
  });

  it.skipIf(!hasLsof)('keeps a worktree a live process has its cwd in, scratchpad untouched', async () => {
    const s = setup();
    const busy = s.wt('in-use');
    s.write(path.join(busy, 'scratchpad', 'live.log'), 'appending\n');
    const kid = spawn('sleep', ['120'], { cwd: busy, stdio: 'ignore' });
    kids.push(kid);
    await new Promise((res) => kid.once('spawn', res));

    const r = s.run('--apply');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/in-use.*live process cwd inside/);
    expect(s.worktrees()).toContain(busy);
    expect(fs.readFileSync(path.join(busy, 'scratchpad', 'live.log'), 'utf8')).toBe('appending\n');
    expect(fs.existsSync(s.rescueRoot)).toBe(false);
  });

  it('keeps the worktree and moves nothing when the rescue destination already exists', () => {
    const s = setup();
    const wt = s.wt('dest-taken');
    s.write(path.join(wt, 'scratchpad', 'new.txt'), 'new\n');
    const day = new Date().toISOString().slice(0, 10);
    const taken = path.join(s.rescueRoot, day, 'dest-taken', 'scratchpad');
    s.write(path.join(taken, 'old.txt'), 'old\n');

    const r = s.run('--apply');
    expect(r.code, r.out).toBe(0);
    expect(s.worktrees()).toContain(wt);
    expect(fs.readFileSync(path.join(wt, 'scratchpad', 'new.txt'), 'utf8')).toBe('new\n');
    expect(fs.readdirSync(taken)).toEqual(['old.txt']);
    expect(r.out).toMatch(/dest-taken.*already exists/);
  });

  it('dry run (the default) says "would rescue" and changes nothing', () => {
    const s = setup();
    const wt = s.wt('dry');
    s.write(path.join(wt, 'scratchpad', 'a.txt'), 'a\n');

    const r = s.run();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/would rescue.*dry/i);
    expect(s.worktrees()).toContain(wt);
    expect(fs.existsSync(path.join(wt, 'scratchpad', 'a.txt'))).toBe(true);
    expect(fs.existsSync(s.rescueRoot)).toBe(false);
  });
});
