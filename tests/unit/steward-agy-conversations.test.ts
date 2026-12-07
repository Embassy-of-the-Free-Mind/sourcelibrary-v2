// disk-steward.sh step 1a (#868): agy conversations/ and brain/ entries are kept for AGY_CONV_KEEP_HOURS (default 2 since #1586; 6 before),
// not for days. On 2026-11-24 gex45's three agy logins wrote about 3 GB of conversations an hour and the old
// three-day limit let the root disk reach 91% before one entry was old enough to remove.
//
// The CI runners are job boxes, so this test runs a real maintenance script on one
// (.claude/docs/invariants/tests-that-are-not-guards.md, last section). Every path the --agy-only steps touch hangs
// off DISK_STEWARD_ROOT, which is a temp dir here; a dry run goes first, and --apply runs only when the dry run
// counts exactly the entries this test planted.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STEWARD = path.resolve(__dirname, '../../scripts/workers/disk-steward.sh');
const HOUR = 3600e3;

function setup() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-agy-868-'));
  const root = path.join(t, 'root');
  // Two logins, as on the boxes: root's own and one extra agy home.
  const homes = [path.join(root, '.gemini', 'antigravity-cli'), path.join(root, '.agy-extra', '.gemini', 'antigravity-cli')];
  const plant = (home: string, sub: string, name: string, ageHours: number, dir: boolean) => {
    const p = path.join(home, sub, name);
    if (dir) { fs.mkdirSync(path.join(p, '.user_uploaded'), { recursive: true }); fs.writeFileSync(path.join(p, '.user_uploaded', 'page.jpg'), 'x'); }
    else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); }
    const when = new Date(Date.now() - ageHours * HOUR);
    fs.utimesSync(p, when, when);
    return p;
  };
  const entries: Record<string, string[]> = { old: [], recent: [] };
  for (const home of homes) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'conversation_summaries.db'), 'small'); // under AGY_HISTORY_MAX_MB: no rotation
    entries.old.push(plant(home, 'conversations', 'old-30h.db', 30, false), plant(home, 'conversations', 'old-7h.db', 7, false), plant(home, 'brain', 'old-7h', 7, true));
    entries.recent.push(plant(home, 'conversations', 'recent-90m.db', 1.5, false), plant(home, 'conversations', 'recent-now.db', 0, false), plant(home, 'brain', 'recent-1h', 1, true));
  }
  const env = {
    ...process.env,
    DISK_STEWARD_ROOT: root, DISK_STEWARD_SL: path.join(t, 'no-sl'), DISK_STEWARD_VOL: path.join(t, 'no-vol'),
    DISK_STEWARD_SCRATCH: path.join(t, 'no-scratch'), DISK_STEWARD_LOCK: path.join(t, 'lock'),
    DISK_STEWARD_STATE: path.join(t, 'state'), DISK_STEWARD_TMP: path.join(t, 'tmp'),
  };
  delete (env as Record<string, string | undefined>).AGY_CONV_KEEP_HOURS;
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync('bash', [STEWARD, ...args, '--agy-only'], { encoding: 'utf8', env: { ...env, ...extra } });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  return { t, entries, run };
}

const present = (ps: string[]) => ps.filter((p) => fs.existsSync(p));
const counted = (out: string, verb: string) => [...out.matchAll(new RegExp(`${verb} (\\d+) \\S+ agy (?:conversations|brain) entries`, 'g'))].reduce((s, m) => s + Number(m[1]), 0);

// The steward uses GNU stat, df and find; it runs on the Linux boxes only.
describe.skipIf(process.platform !== 'linux')('disk-steward.sh keeps agy conversations for hours, not days (#868)', () => {
  it('removes entries older than two hours in every login and keeps the newer ones', () => {
    const s = setup();
    const dry = s.run([]);
    expect(dry.status, dry.out).toBe(0);
    expect(counted(dry.out, 'would remove'), dry.out).toBe(s.entries.old.length);
    expect(present(s.entries.old).length).toBe(s.entries.old.length); // a dry run removes nothing

    const r = s.run(['--apply']);
    expect(r.status, r.out).toBe(0);
    expect(counted(r.out, 'removed'), r.out).toBe(s.entries.old.length);
    expect(r.out).toContain('entries older than 2 hours');
    expect(present(s.entries.old)).toEqual([]);
    expect(present(s.entries.recent)).toEqual(s.entries.recent);
    fs.rmSync(s.t, { recursive: true, force: true });
  });

  it('follows AGY_CONV_KEEP_HOURS', () => {
    const s = setup();
    const r = s.run(['--apply'], { AGY_CONV_KEEP_HOURS: '24' });
    expect(r.status, r.out).toBe(0);
    // Only the 30-hour conversation in each login is past a 24-hour limit.
    expect(counted(r.out, 'removed'), r.out).toBe(2);
    expect(present(s.entries.old).map((p) => path.basename(p)).sort()).toEqual(['old-7h', 'old-7h', 'old-7h.db', 'old-7h.db']);
    expect(present(s.entries.recent)).toEqual(s.entries.recent);
    fs.rmSync(s.t, { recursive: true, force: true });
  });

  it('falls back to six hours on a zero or a typo, which would otherwise remove conversations still being written', () => {
    for (const bad of ['0', 'six', '']) {
      const s = setup();
      const r = s.run(['--apply'], { AGY_CONV_KEEP_HOURS: bad });
      expect(r.status, r.out).toBe(0);
      expect(present(s.entries.recent), `AGY_CONV_KEEP_HOURS=${JSON.stringify(bad)}: ${r.out}`).toEqual(s.entries.recent);
      expect(present(s.entries.old)).toEqual([]);
      fs.rmSync(s.t, { recursive: true, force: true });
    }
  });
});
