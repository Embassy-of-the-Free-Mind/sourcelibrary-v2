/**
 * The web boxes' rollback (v3 #903 item b), against a fake box in a temp folder:
 *   infrastructure/web-box/deploy.sh        `sl-web-deploy --rollback | --resume | --status`, and the hold
 *   infrastructure/web-box/rollback-all.sh  main putting every box on one release
 *
 * Why: a rollback is run on the day a release is bad, by someone in a hurry, and it has never been needed
 * yet, so nothing else proves it works. What must hold: it switches to a release already built and restarts
 * every process; it never reaches for the network; the timer leaves a held box alone until --resume; a
 * release that is not built changes nothing; and across boxes it is all or nothing before the first roll.
 *
 * The scripts use GNU tools (flock, `cp --update=none`, `mv -T`), as the boxes and CI have: skipped elsewhere.
 *
 * PRIOR ART: tests/unit/box-logs.test.ts: the same shape (a shell script run with stub commands first on PATH).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, symlinkSync, readlinkSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const DEPLOY = path.join(ROOT, 'infrastructure/web-box/deploy.sh');
const ALL = path.join(ROOT, 'infrastructure/web-box/rollback-all.sh');
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);

let dir: string;
const stub = (name: string, body: string) => { const f = path.join(dir, 'bin', name); writeFileSync(f, `#!/bin/bash\n${body}\n`); chmodSync(f, 0o755); };
const calls = () => (existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : []);

/** A box holding three built releases, oldest A, live C. */
function makeBox(name = 'box', live = C, built = [A, B, C]) {
  const box = path.join(dir, name);
  mkdirSync(path.join(box, 'log'), { recursive: true });
  built.forEach((sha, i) => {
    const rel = path.join(box, 'releases', sha);
    mkdirSync(path.join(rel, '.next/static', `build-${sha.slice(0, 4)}`), { recursive: true });
    writeFileSync(path.join(rel, '.built'), '');
    const t = new Date(Date.UTC(2026, 11, 1, 7 + 6 * i));
    utimesSync(path.join(rel, '.built'), t, t);
  });
  symlinkSync(path.join(box, 'releases', live), path.join(box, 'current'));
  return box;
}
const deploy = (box: string, args: string[], extra: Record<string, string> = {}) =>
  spawnSync('bash', [DEPLOY, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, SL_WEB_ROOT: box, STUB_DIR: dir, ...extra } });
const liveOf = (box: string) => path.basename(readlinkSync(path.join(box, 'current')));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'web-box-rollback-'));
  mkdirSync(path.join(dir, 'bin'));
  stub('systemctl', 'echo "systemctl $*" >> "$STUB_DIR/calls"');
  // The health check: 200 unless the test says otherwise.
  stub('curl', 'echo "curl" >> "$STUB_DIR/calls"; printf %s "${STUB_HTTP:-200}"');
  stub('sleep', 'exit 0');
  // `runuser -u slweb -- cmd…` runs cmd as this user; a git call would be the network.
  stub('runuser', 'while [ "$1" != "--" ]; do shift; done; shift; echo "as_web $1" >> "$STUB_DIR/calls"; exec "$@"');
  stub('git', 'echo "git $*" >> "$STUB_DIR/calls"; exit 1');
  stub('install', 'mkdir -p "${@: -1}"');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform !== 'linux')('sl-web-deploy --rollback', () => {
  it('switches to the newest built release before the live one, restarts every process, and holds', () => {
    const box = makeBox();
    const r = deploy(box, ['--rollback']);
    expect(r.status, r.stderr).toBe(0);
    expect(liveOf(box)).toBe(B);
    expect(calls().filter((c) => c.startsWith('systemctl restart'))).toEqual([3101, 3102, 3103, 3104].map((p) => `systemctl restart sl-web@${p}`));
    expect(readFileSync(path.join(box, 'HOLD'), 'utf8')).toContain(`${B} since`);
    // The previous release's CSS and JS are in the folder Caddy serves.
    expect(existsSync(path.join(box, 'static/_next/static', `build-${B.slice(0, 4)}`))).toBe(true);
    expect(readFileSync(path.join(box, 'log/deploy.log'), 'utf8')).toMatch(new RegExp(`rollback ${C} -> ${B}`));
  });

  it('the app box runs the same script with its own units, ports and user (infrastructure/app-box/deploy.env, #1987)', () => {
    const box = makeBox();
    const knobs: Record<string, string> = {};
    for (const line of readFileSync(path.join(ROOT, 'infrastructure/app-box/deploy.env'), 'utf8').split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && m[1] !== 'SL_WEB_ROOT') knobs[m[1]] = m[2];
    }
    expect(knobs).toMatchObject({ SL_WEB_UNIT: 'sl-app', SL_WEB_USER: 'slapp', SL_WEB_PORTS: '3301 3302' });
    stub('runuser', 'echo "runuser $2" >> "$STUB_DIR/calls"; while [ "$1" != "--" ]; do shift; done; shift; exec "$@"');
    const r = deploy(box, ['--rollback'], knobs);
    expect(r.status, r.stderr).toBe(0);
    expect(calls().filter((c) => c.startsWith('systemctl restart'))).toEqual(['systemctl restart sl-app@3301', 'systemctl restart sl-app@3302']);
    expect(calls().filter((c) => c.startsWith('runuser')).every((c) => c === 'runuser slapp')).toBe(true);
  });

  it('never reaches for the network: no git call at all', () => {
    const box = makeBox();
    deploy(box, ['--rollback']);
    expect(calls().filter((c) => c.startsWith('git') || c === 'as_web git')).toEqual([]);
  });

  it('the timer leaves a held box alone, and follows release again after --resume', () => {
    const box = makeBox();
    deploy(box, ['--rollback']);
    writeFileSync(path.join(dir, 'calls'), '');
    const held = deploy(box, []);
    expect(held.status).toBe(0);
    expect(held.stderr).toContain('held:');
    expect(calls()).toEqual([]); // no fetch, no restart
    expect(liveOf(box)).toBe(B);

    expect(deploy(box, ['--resume']).status).toBe(0);
    expect(existsSync(path.join(box, 'HOLD'))).toBe(false);
    // Positive control: with the hold gone the same timer run goes on to git (which the stub fails).
    deploy(box, []);
    expect(calls().some((c) => c === 'as_web git')).toBe(true);
  });

  it('goes to a named release, and refuses one this box has not built without changing anything', () => {
    const box = makeBox();
    expect(deploy(box, ['--rollback', A]).status).toBe(0);
    expect(liveOf(box)).toBe(A);

    const box2 = makeBox('box2');
    const r = deploy(box2, ['--rollback', 'd'.repeat(40)]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('is not built on this box');
    expect(liveOf(box2)).toBe(C);
    expect(existsSync(path.join(box2, 'HOLD'))).toBe(false);
  });

  it('says so when there is nothing to go back to', () => {
    const box = makeBox('one', C, [C]);
    const r = deploy(box, ['--rollback']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('nothing to roll back to');
    expect(liveOf(box)).toBe(C);
  });

  it('stops at a process that does not come up, fails, and keeps the hold', () => {
    const box = makeBox();
    const r = deploy(box, ['--rollback'], { STUB_HTTP: '502' });
    expect(r.status).toBe(1);
    expect(calls().filter((c) => c.startsWith('systemctl restart'))).toEqual(['systemctl restart sl-web@3101']);
    expect(existsSync(path.join(box, 'HOLD'))).toBe(true);
    expect(readFileSync(path.join(box, 'log/deploy.log'), 'utf8')).toContain('port 3101 did not come up');
  });

  it('a failed copy of the static files stops before anything is switched or restarted', () => {
    const box = makeBox();
    // The release folder exists and is marked built, but its static files are gone.
    rmSync(path.join(box, 'releases', B, '.next'), { recursive: true });
    const r = deploy(box, ['--rollback']);
    expect(r.status).toBe(1);
    expect(liveOf(box)).toBe(C);
    expect(calls().filter((c) => c.startsWith('systemctl'))).toEqual([]);
    expect(readFileSync(path.join(box, 'log/deploy.log'), 'utf8')).toContain('nothing switched');
  });

  it('--status names the live release, the hold and what is built, newest first', () => {
    const box = makeBox();
    const before = deploy(box, ['--status']).stdout;
    expect(before).toContain(`live: ${C}`);
    expect(before).toContain('hold: none');
    expect(before).toContain(`built: ${C} ${B} ${A}`);
    deploy(box, ['--rollback']);
    expect(deploy(box, ['--status']).stdout).toMatch(new RegExp(`hold: ${B} since .* \\(rolled back from ${C}\\)`));
  });
});

describe.skipIf(process.platform !== 'linux')('rollback-all.sh (main, every box)', () => {
  // The ssh hop becomes: run the box's command against that box's folder.
  const all = (args: string[]) => {
    stub('fakessh', `box="$1"; shift; set -- $*; [ "$1" = sl-web-deploy ] && shift; SL_WEB_ROOT="$STUB_DIR/$box" exec bash ${DEPLOY} "$@"`);
    return spawnSync('bash', [ALL, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, STUB_DIR: dir, SSH_BOX: 'fakessh', SL_WEB_BOXES: 'w2 w3', HCLOUD_TOKEN: 'x' } });
  };

  it('puts every box on the same previous release and holds each', () => {
    const w2 = makeBox('w2'), w3 = makeBox('w3');
    const r = all(['rollback']);
    expect(r.status, r.stderr).toBe(0);
    expect([liveOf(w2), liveOf(w3)]).toEqual([B, B]);
    expect(existsSync(path.join(w2, 'HOLD')) && existsSync(path.join(w3, 'HOLD'))).toBe(true);
    expect(r.stdout).toContain('Vercel was not touched');
  });

  it('changes no box when one box has not built the release', () => {
    const w2 = makeBox('w2'), w3 = makeBox('w3', C, [A, C]); // w3 never built B
    const r = all(['rollback']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('w3 has not built');
    expect([liveOf(w2), liveOf(w3)]).toEqual([C, C]);
    expect(existsSync(path.join(w2, 'HOLD'))).toBe(false);
  });

  it('resume takes the hold off every box', () => {
    const w2 = makeBox('w2'), w3 = makeBox('w3');
    all(['rollback']);
    expect(all(['resume']).status).toBe(0);
    expect(existsSync(path.join(w2, 'HOLD')) || existsSync(path.join(w3, 'HOLD'))).toBe(false);
  });
});
