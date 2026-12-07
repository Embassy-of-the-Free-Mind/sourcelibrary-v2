import { describe, it, expect } from 'vitest';
import { spawn } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { judgeRestart, heldLocks, selectPageLines, reachedCommit, MIN_RESTART_INTERVAL_MS, BUSY_PAGE_AFTER_MS, REPAGE_HELD_MS } from '../../scripts/maintenance/stale-worker-restart.mjs';

/**
 * The drift alert said "check open batch runs and the lock it holds first" and paged a person
 * every six hours to do it (#6360). These pin the check that replaced the person: restart only
 * when every precondition holds, and hold (page) when any one fails or cannot be read.
 */

const now = new Date('2026-10-09T06:00:00Z');
const REPO = '/root/sourcelibrary';
const unit = { name: 'sl-clip-server.service', transient: false, workingDirectory: REPO, mainPid: 2056020, active: 'active', port: 3457, execStart: '{ path=/usr/bin/node ; argv[]=/usr/bin/node scripts/workers/clip-server.mjs ; }' };
const clear = { pid: 2056020, worker: 'clip-server', unit, repo: REPO, locks: [], openBatches: [], connections: 0, lastRestartAt: null, now };

describe('judgeRestart', () => {
  it('a systemd worker with no lock, no open batch and no live request is restarted', () => {
    expect(judgeRestart(clear)).toEqual({ action: 'restart', reasons: [], page: false });
  });

  it('a loop started by hand (no unit) is held and paged: how to restart it is not on record', () => {
    const r = judgeRestart({ ...clear, unit: null });
    expect(r.action).toBe('hold');
    expect(r.page).toBe(true);
    expect(r.reasons[0]).toMatch(/no systemd unit/);
  });

  it('a held lock, an open batch run, or an unreadable batch store each hold it', () => {
    expect(judgeRestart({ ...clear, locks: ['/tmp/sl-translate-chained.lock'] }).action).toBe('hold');
    expect(judgeRestart({ ...clear, openBatches: ['batch-1 JOB_STATE_RUNNING'] }).action).toBe('hold');
    const unknown = judgeRestart({ ...clear, openBatches: null });
    expect(unknown.action).toBe('hold');
    expect(unknown.reasons[0]).toMatch(/unknown/);
  });

  it('a cron-started worker (cgroup cron.service, MainPID crond) is held: restarting the unit would restart cron', () => {
    const cron = { name: 'cron.service', transient: false, workingDirectory: null, mainPid: 939, active: 'active', port: null, execStart: '{ path=/usr/sbin/cron ; argv[]=/usr/sbin/cron -f -P ; }' };
    const r = judgeRestart({ ...clear, pid: 3508026, worker: 'pipeline-orchestrator', unit: cron });
    expect(r.action).toBe('hold');
    expect(r.reasons[0]).toMatch(/not the main process of cron\.service/);
  });

  it('a worker that is a child of a wrapper unit, or a unit whose ExecStart names another script, is held', () => {
    expect(judgeRestart({ ...clear, pid: 4242 }).action).toBe('hold');
    expect(judgeRestart({ ...clear, worker: 'embedding-server' }).reasons[0]).toMatch(/does not name embedding-server\.mjs/);
  });

  it('a transient unit, or one running from another checkout, is held', () => {
    expect(judgeRestart({ ...clear, unit: { ...unit, transient: true } }).action).toBe('hold');
    expect(judgeRestart({ ...clear, unit: { ...unit, workingDirectory: '/root/sourcelibrary/.claude/worktrees/x' } }).action).toBe('hold');
  });

  it('restarted by this script less than 6 h ago and still stale → hold, never a restart loop', () => {
    const recent = new Date(now.getTime() - MIN_RESTART_INTERVAL_MS / 2).toISOString();
    expect(judgeRestart({ ...clear, lastRestartAt: recent }).action).toBe('hold');
    const old = new Date(now.getTime() - MIN_RESTART_INTERVAL_MS * 2).toISOString();
    expect(judgeRestart({ ...clear, lastRestartAt: old }).action).toBe('restart');
  });

  it('restarted less than 6 h ago onto the code it was restarted for, stale only because main moved since → waits unpaged (v3 #1794)', () => {
    const recent = new Date(now.getTime() - MIN_RESTART_INTERVAL_MS / 2).toISOString();
    expect(judgeRestart({ ...clear, lastRestartAt: recent, reachedLastRestart: true })).toMatchObject({ action: 'defer', page: false });
    expect(judgeRestart({ ...clear, lastRestartAt: recent, reachedLastRestart: false })).toMatchObject({ action: 'hold', page: true });
    const old = new Date(now.getTime() - MIN_RESTART_INTERVAL_MS * 2).toISOString();
    expect(judgeRestart({ ...clear, lastRestartAt: old, reachedLastRestart: true }).action).toBe('restart');
    // A real hold reason still wins over the quiet wait.
    expect(judgeRestart({ ...clear, lastRestartAt: recent, reachedLastRestart: true, locks: ['/tmp/x.lock'] }).action).toBe('hold');
  });

  it('busy serving a request defers without a page, and pages once stale past 24 h', () => {
    expect(judgeRestart({ ...clear, connections: 2, staleForMs: 3600_000 })).toMatchObject({ action: 'defer', page: false });
    expect(judgeRestart({ ...clear, connections: 2, staleForMs: BUSY_PAGE_AFTER_MS + 1 })).toMatchObject({ action: 'defer', page: true });
  });
});

describe('heldLocks (live /proc)', () => {
  it('finds a lock held by the flock(1) wrapper around a worker, by path; none for a bare process', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'swr-'));
    const lock = path.join(dir, 'worker.lock');
    const wrapped = spawn('flock', ['-n', lock, 'sleep', '30'], { stdio: 'ignore' });
    const bare = spawn('sleep', ['30'], { stdio: 'ignore' });
    try {
      // the child of flock is the "worker"; wait until it exists
      let child: number | null = null;
      for (let i = 0; i < 50 && !child; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const { spawnSync } = await import('child_process');
        // pgrep exits 1 while flock has no child yet (a loaded runner takes longer than 100 ms to fork it).
        // spawnSync, not execFileSync: that one throws on exit 1, which ended the wait on its first miss.
        const out = (spawnSync('pgrep', ['-P', String(wrapped.pid)], { encoding: 'utf8' }).stdout || '').trim();
        child = out ? Number(out.split('\n')[0]) : null;
      }
      expect(child).toBeTruthy();
      expect(heldLocks(child!)).toContain(lock);
      // Negative control: a process outside the wrapper does not inherit its lock. (Not `toEqual([])`:
      // a test runner's own ancestors may hold unrelated locks inside the same cgroup.)
      expect(heldLocks(bare.pid!)).not.toContain(lock);
    } finally {
      wrapped.kill(); bare.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('selectPageLines', () => {
  const held = (w: string, pid: number) => `${w} pid=${pid} — held: not the main process of cron.service (MainPID 939)`;
  const A = held('embed-gemini', 2629492);
  const B = held('mirror-changelog', 3891638);
  const H = 3600 * 1000;

  it('replays 2026-10-11: archive-bulk coming and going no longer re-pages the same two held pids', () => {
    const t0 = Date.parse('2026-10-11T10:17:00Z');
    const runs: [number, string[]][] = [
      [0, [A, held('archive-bulk', 2669553), B]], [1, [A, B]], [2, [A, B]], [3, [A, B]], [4, [A, B]],
      [5, [A, held('archive-bulk', 2825928), B]], [6, [A, B]], [7, [A, B]], [8, [A, B]],
    ];
    let sent: Record<string, number> = {};
    const pages: string[][] = [];
    for (const [h, lines] of runs) {
      const r = selectPageLines(lines, sent, t0 + h * H);
      if (r.fresh.length) { pages.push(r.fresh); for (const l of r.fresh) r.sent[l.split(' — ')[0]] = t0 + h * H; }
      sent = r.sent;
    }
    // Before: four pages, each naming both pids. After: the first page, then only the new archive-bulk pid.
    expect(pages).toEqual([[A, held('archive-bulk', 2669553), B], [held('archive-bulk', 2825928)]]);
  });

  it('a held pid pages again after a day; a new pid for the same worker pages at once', () => {
    const t = Date.parse('2026-10-11T10:00:00Z');
    const sent = { 'embed-gemini pid=2629492': t };
    expect(selectPageLines([A], sent, t + REPAGE_HELD_MS - 1).fresh).toEqual([]);
    expect(selectPageLines([A], sent, t + REPAGE_HELD_MS).fresh).toEqual([A]);
    expect(selectPageLines([held('embed-gemini', 1)], sent, t + H).fresh).toHaveLength(1);
  });

  it('a failed restart re-pages after 6 h, and the old per-set state reads as nothing sent', () => {
    const t = Date.parse('2026-10-11T10:00:00Z');
    const F = 'clip-server (sl-clip-server.service) — restart FAILED: unit inactive';
    const sent = { 'clip-server (sl-clip-server.service)': t };
    expect(selectPageLines([F], sent, t + 5 * H).fresh).toEqual([]);
    expect(selectPageLines([F], sent, t + 6 * H).fresh).toEqual([F]);
    expect(selectPageLines([A, B], undefined, t).fresh).toEqual([A, B]);
  });
});

/**
 * 2026-12-03: the embedding server was restarted for 354d5fc28 and loaded it, then another puller moved the
 * checkout to 904937355 inside the 20 s check, and the restart paged as FAILED (v3 #1794). The check now asks
 * whether the new pid loaded at least the HEAD it was restarted for. Pinned on a real throwaway repo.
 */
describe('reachedCommit', () => {
  const git = (cwd: string, ...a: string[]) => new Promise<string>((res, rej) => {
    const p = spawn('git', ['-C', cwd, ...a]); let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (c) => (c === 0 ? res(out.trim()) : rej(new Error(`git ${a.join(' ')} exited ${c}`))));
  });

  it('true for the same commit or a later one, false for an earlier one, null when it cannot say', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'reached-'));
    try {
      await git(dir, 'init', '-q');
      await git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'a');
      const a = await git(dir, 'rev-parse', 'HEAD');
      await git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'b');
      const b = await git(dir, 'rev-parse', 'HEAD');
      expect(await reachedCommit(dir, a, a)).toBe(true);
      expect(await reachedCommit(dir, b, a)).toBe(true);
      expect(await reachedCommit(dir, a, b)).toBe(false);
      expect(await reachedCommit(dir, null, a)).toBe(null);
      expect(await reachedCommit(dir, a, null)).toBe(null);
      expect(await reachedCommit(dir, a, 'f'.repeat(40))).toBe(null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
