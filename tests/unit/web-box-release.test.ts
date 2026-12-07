/**
 * The web boxes' release alarm (v3 #903 item d): scripts/audit/web-box-release.mjs.
 * What must hold: a normal release (a box a few minutes late) never pages; a box left on an old release for
 * 20 minutes pages once and clears once; a held box is reported as held, not as behind; an unreadable box
 * is never "ok".
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
// @ts-expect-error — plain .mjs script, no types
import { T, PROBE, judge, lastLine, mergePages, nextHead, pagesFor, parseStatus, readProbe, selfTest, unknownPage, whyNotMoving } from '../../scripts/audit/web-box-release.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const NOW = 1_800_000_000;
const min = (n: number) => NOW - n * 60;
type Facts = Record<string, unknown>;
const ok: Facts = { live: A, hold: null, built: [A, B], timerActive: true, running: false, exit: 0, result: 'success', lastExit: min(2), lastRunAgoMin: 2, lastFail: null, logMissing: false };

/** One box through a list of runs: returns every page title, in order. */
function run(steps: Array<{ f: Facts; head: { sha: string; since: number } | null; at: number }>) {
  let was: Record<string, unknown> = {};
  const titles: string[] = [];
  for (const s of steps) {
    const now = judge(s.f, s.head, was, s.at);
    const r = pagesFor('sl-web-2', was, now, s.f, s.head, s.at);
    titles.push(...r.pages.map((p: { title: string }) => p.title));
    was = r.state;
  }
  return { titles, was };
}

describe('web-box-release', () => {
  it('passes its own self-test', () => {
    expect(selfTest()).toBe(true);
  });

  it('reads `sl-web-deploy --status` as deploy.sh prints it', () => {
    const text = `live: ${A}\nhold: none\nbuilt: ${A} ${B} \n`;
    expect(parseStatus(text)).toEqual({ live: A, hold: null, built: [A, B] });
    expect(parseStatus(`live: ${B}\nhold: ${B} since 2026-12-01T23:24:56Z (rolled back from ${A})\nbuilt: ${A} ${B}\n`).hold).toContain('rolled back from');
    // The lines the test reads are the lines deploy.sh writes.
    const deploy = readFileSync('infrastructure/web-box/deploy.sh', 'utf8');
    for (const k of ['live', 'hold', 'built']) expect(deploy).toContain(`echo "${k}: `);
  });

  it('calls a box unreadable when the status has no live line, never ok', () => {
    expect(readProbe({ now: NOW, status: '', timer: {}, service: {} }).unreadable).toMatch(/no live line/);
    expect(readProbe({ now: NOW, status: 'usage: sl-web-deploy', timer: {}, service: {} }).unreadable).toBeTruthy();
  });

  it('reads systemd times and the last failure from the probe', () => {
    const f = readProbe({
      now: NOW,
      status: `live: ${A}\nhold: none\nbuilt: ${A}\n`,
      timer: { ActiveState: 'active', LastTriggerUSec: `@${min(3)}` },
      service: { ActiveState: 'inactive', Result: 'exit-code', ExecMainStatus: '1', ExecMainExitTimestamp: `@${min(2)}` },
      last_fail: { at: '2026-12-02T07:05:00Z', what: `BUILD FAILED for ${B}` },
    });
    expect(f.timerActive).toBe(true);
    expect(f.exit).toBe(1);
    expect(Math.round(f.lastRunAgoMin)).toBe(2);
    expect(whyNotMoving(f)).toContain('BUILD FAILED');
  });

  it('stays quiet through a normal release: the box is a few minutes late, then on it', () => {
    const head = { sha: B, since: min(0) };
    const { titles } = run([
      { f: ok, head: { sha: A, since: min(300) }, at: NOW },
      { f: ok, head, at: NOW }, // release just moved; the box is still on A
      { f: ok, head, at: NOW + 5 * 60 },
      { f: { ...ok, live: B }, head, at: NOW + 10 * 60 },
    ]);
    expect(titles).toEqual([]);
  });

  it('pages once when a box is 20 minutes behind, and once when it has caught up', () => {
    const head = { sha: B, since: NOW };
    const failing = { ...ok, exit: 1, result: 'exit-code', lastFail: { at: '2026-12-02T07:05:00Z', what: `BUILD FAILED for ${B}` } };
    const steps = [0, 5, 10, 15, 20, 25, 30].map((m) => ({ f: failing, head, at: NOW + m * 60 }));
    const { titles, was } = run([...steps, { f: { ...ok, live: B }, head, at: NOW + 35 * 60 }]);
    expect(titles).toEqual(['sl-web-2: behind release', 'sl-web-2: on release again']);
    expect(was.behind).toBe(false);
  });

  it('says why in the page, from the box', () => {
    const head = { sha: B, since: min(25) };
    const f = { ...ok, exit: 1, result: 'exit-code', lastFail: { at: '2026-12-02T07:05:00Z', what: `BUILD FAILED for ${B}` } };
    const r = pagesFor('sl-web-3', {}, judge(f, head, {}, NOW), f, head, NOW);
    expect(r.pages[0].priority).toBe('high');
    expect(r.pages[0].body).toContain(`BUILD FAILED for ${B}`);
    expect(r.pages[0].body).toContain('aaaaaaaa');
    expect(r.pages[0].body).toContain('bbbbbbbb');
  });

  it('a failing build is ONE page (behind), never also "cannot follow"', () => {
    const head = { sha: B, since: NOW };
    const failing = { ...ok, exit: 1, result: 'exit-code' };
    const { titles } = run([0, 5, 10, 15, 20, 25, 30, 35, 40].map((m) => ({ f: failing, head, at: NOW + m * 60 })));
    expect(titles).toEqual(['sl-web-2: behind release']);
  });

  it('stays behind when release moves again before the box catches up', () => {
    const { titles } = run([
      { f: ok, head: { sha: B, since: min(25) }, at: NOW },
      { f: ok, head: { sha: 'c'.repeat(40), since: NOW + 60 }, at: NOW + 5 * 60 },
      { f: ok, head: { sha: 'c'.repeat(40), since: NOW + 60 }, at: NOW + 10 * 60 },
    ]);
    expect(titles).toEqual(['sl-web-2: behind release']);
  });

  it('a held box is held, not behind; one reminder after a day; resume gets 20 fresh minutes', () => {
    const head = { sha: B, since: min(600) };
    const heldF = { ...ok, hold: `${A} since 2026-12-01T23:24:56Z (rolled back from ${B})` };
    const { titles } = run([
      { f: heldF, head, at: NOW },
      { f: heldF, head, at: NOW + 3600 },
      { f: heldF, head, at: NOW + 24 * 3600 + 60 },
      { f: heldF, head, at: NOW + 30 * 3600 },
      { f: ok, head, at: NOW + 31 * 3600 }, // resumed; the box is still on A for a few minutes
      { f: ok, head, at: NOW + 31 * 3600 + 5 * 60 },
      { f: { ...ok, live: B }, head, at: NOW + 31 * 3600 + 10 * 60 },
    ]);
    expect(titles).toEqual(['sl-web-2: held on an older release', `sl-web-2: still held after ${T.holdRemindH} h`, 'sl-web-2: hold ended']);
  });

  it('a hold on a box that was behind clears "behind" and says it is held', () => {
    const head = { sha: B, since: min(25) };
    const { titles } = run([
      { f: ok, head, at: NOW },
      { f: { ...ok, hold: `${A} since x` }, head, at: NOW + 300 },
    ]);
    expect(titles).toEqual(['sl-web-2: behind release', 'sl-web-2: on release again', 'sl-web-2: held on an older release']);
  });

  it('a dead timer on a box that is on release pages after three runs, and clears after three', () => {
    const head = { sha: A, since: min(600) };
    const dead = { ...ok, timerActive: false, lastRunAgoMin: 40 };
    const { titles } = run([
      ...[0, 5, 10, 15].map((m) => ({ f: dead, head, at: NOW + m * 60 })),
      ...[20, 25, 30, 35].map((m) => ({ f: ok, head, at: NOW + m * 60 })),
    ]);
    expect(titles).toEqual(['sl-web-2: cannot follow the next release', 'sl-web-2: following release again']);
  });

  it('one failed deploy run is not a page', () => {
    const head = { sha: A, since: min(600) };
    const { titles } = run([
      { f: { ...ok, exit: 128, result: 'exit-code' }, head, at: NOW },
      { f: ok, head, at: NOW + 300 },
      { f: ok, head, at: NOW + 600 },
    ]);
    expect(titles).toEqual([]);
  });

  it('a run in progress is not "no deploy run for N min"', () => {
    const f = { ...ok, running: true, lastRunAgoMin: 40 };
    expect(judge(f, { sha: A, since: min(600) }, {}, NOW).rawStuck).toBe(false);
  });

  it('with release unreadable, behind keeps its last state', () => {
    expect(judge(ok, null, { behind: true }, NOW).behind).toBe(true);
    expect(judge(ok, null, {}, NOW).behind).toBe(false);
  });

  it('the first sight of a commit starts the clock; the same commit keeps it', () => {
    const h = nextHead(null, A, NOW);
    expect(h).toEqual({ sha: A, since: NOW });
    expect(nextHead(h, A, NOW + 999)).toBe(h);
    expect(nextHead(h, B, NOW + 999)).toEqual({ sha: B, since: NOW + 999 });
    expect(nextHead(h, null, NOW + 999)).toBe(h);
  });

  it('pages once for an unreadable box, on the third run', () => {
    expect(unknownPage('sl-web-2', 1, 'timed out')).toBeNull();
    expect(unknownPage('sl-web-2', 2, 'timed out')).toBeNull();
    expect(unknownPage('sl-web-2', T.unknownRuns, 'timed out')?.priority).toBe('high');
    expect(unknownPage('sl-web-2', T.unknownRuns + 1, 'timed out')).toBeNull();
  });

  it('never puts a remote\'s credentials or a box address in a page', () => {
    // git prints the remote URL in its errors; a password can hold an @.
    const e = { stderr: "warning: x\nfatal: unable to access 'https://x-access-token:gh@p_SECRET@github.com/org/repo.git/': The requested URL returned error: 503" };
    const why = lastLine(e);
    expect(why).not.toContain('SECRET');
    expect(why).not.toContain('x-access-token');
    expect(why).toContain('://<redacted>@github.com/org/repo.git');
    expect(lastLine({ message: 'ssh: connect to host 10.1.2.3 port 22: Connection timed out' }, '10.1.2.3')).toBe('ssh: connect to host <addr> port 22: Connection timed out');
  });

  it('with release unreadable, a stuck page does not claim nothing is late', () => {
    const dead = { ...ok, timerActive: false };
    let was: Record<string, unknown> = {};
    let last: Array<{ lead: string }> = [];
    for (let i = 0; i < 3; i++) {
      const r = pagesFor('sl-web-2', was, judge(dead, null, was, NOW + i * 300), dead, null, NOW + i * 300);
      was = r.state; last = r.pages;
    }
    expect(last).toHaveLength(1);
    expect(last[0].lead).toContain('release is unreadable');
    expect(last[0].lead).not.toContain('nothing is late');
  });

  it('two boxes behind in one run are one page naming both', () => {
    const head = { sha: B, since: min(25) };
    const p2 = pagesFor('sl-web-2', {}, judge(ok, head, {}, NOW), ok, head, NOW).pages;
    const p3 = pagesFor('sl-web-3', {}, judge(ok, head, {}, NOW), ok, head, NOW).pages;
    const merged = mergePages([...p2, ...p3]);
    expect(merged).toHaveLength(1);
    expect(merged[0].title).toBe('sl-web-2, sl-web-3: behind release');
    expect(merged[0].body).toContain('sl-web-3 serves');
  });

  it('marks a --test-head page as a test', () => {
    const head = { sha: B, since: min(25) };
    const r = pagesFor('sl-web-2', {}, judge(ok, head, {}, NOW), ok, head, NOW, true);
    expect(r.pages[0].body.startsWith('TEST')).toBe(true);
  });

  it('the probe is valid Python and copies out only deploy.sh\'s own lines', () => {
    const py = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: PROBE, encoding: 'utf8' });
    if (py.error) return; // no python3 on this machine
    expect(py.stderr).toBe('');
    expect(py.status).toBe(0);
    // The three failure lines the probe looks for are lines deploy.sh writes.
    const deploy = readFileSync('infrastructure/web-box/deploy.sh', 'utf8');
    expect(deploy).toContain('BUILD FAILED for $SHA');
    expect(deploy).toContain('did not come up on $1');
    expect(deploy).toContain('log "live $1 on ports $PORTS"');
  });

  it('loads under plain node and refuses --test-head on the real state file', () => {
    // BEHIND_MIN=0 is how the alarm is fired on purpose: the self-test must still pass with it (it runs first).
    const r = spawnSync('node', ['scripts/audit/web-box-release.mjs', '--test-head', A], { encoding: 'utf8', env: { ...process.env, WEB_BOX_RELEASE_STATE: '', WEB_BOX_RELEASE_BEHIND_MIN: '0' } });
    expect(r.status).toBe(2);
    expect(r.stderr).not.toContain('SELF-TEST');
    expect(r.stderr).toContain('refuses the real state file');
  });
});
