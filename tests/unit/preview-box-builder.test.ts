/**
 * The box preview builder (v3 #1988), against a fake box in a temp folder and a local "origin" repository:
 *   infrastructure/preview-box/builder.sh       `sl-preview-build`: fetch preview/**, reap, build, routes, index
 *   infrastructure/preview-box/preview-url.mjs  the slug and address `npm run preview` and the PR comment print
 *
 * Why: the builder runs unattended every minute on a box nobody watches, starts and stops processes, and writes the
 * proxy's routes. What must hold: the branches that exist at setup do not all build (--seed); a push builds and is
 * routed; a failed build is not retried until a new push and its address shows why; a deleted branch, an old
 * preview and one past KEEP are reaped; without the box's database login a preview is built but never started; and
 * the slug the builder names a preview by is the one the PR comment links to.
 *
 * The build, the process start and the health check are stubbed (SL_PREVIEW_BUILD_CMD, SL_PREVIEW_SYSTEMCTL,
 * SL_PREVIEW_HEALTH_CMD). GNU tools (flock, mv -T, sha1sum) as on the boxes and CI: skipped elsewhere.
 *
 * PRIOR ART: tests/unit/web-box-rollback.test.ts — the same shape for the reader boxes' deploy.sh.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
// @ts-expect-error -- plain .mjs script, no types
import { previewSlug, previewUrl } from '../../infrastructure/preview-box/preview-url.mjs';

const ROOT = path.resolve(__dirname, '../..');
const BUILDER = path.join(ROOT, 'infrastructure/preview-box/builder.sh');
const gnu = spawnSync('bash', ['-c', 'flock --version && mv --version && sha1sum --version'], { encoding: 'utf8' }).status === 0;

let dir: string;
const git = (...args: string[]) => {
  const r = spawnSync('git', args, { cwd: path.join(dir, 'work'), encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** A new commit on `branch`, pushed to origin; returns its sha. */
function push(branch: string, content = String(Math.random())) {
  writeFileSync(path.join(dir, 'work', 'f.txt'), content);
  git('add', '.');
  git('commit', '-q', '-m', content);
  git('push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
  return git('rev-parse', 'HEAD');
}
const box = (p: string) => path.join(dir, 'box', p);
const read = (p: string) => (existsSync(box(p)) ? readFileSync(box(p), 'utf8').trim() : '');
const calls = () => (existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : []);
const builds = () => calls().filter((c) => c.startsWith('build '));
const routes = () => (existsSync(path.join(dir, 'routes.caddy')) ? readFileSync(path.join(dir, 'routes.caddy'), 'utf8') : '');

function run(args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync('bash', [BUILDER, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH!,
      HOME: dir,
      SL_PREVIEW_ROOT: path.join(dir, 'box'),
      SL_PREVIEW_REPO: path.join(dir, 'origin.git'),
      SL_PREVIEW_ROUTES: path.join(dir, 'routes.caddy'),
      SL_PREVIEW_ENV: path.join(dir, 'env'),
      SL_PREVIEW_SYSTEMCTL: path.join(dir, 'bin', 'systemctl'),
      SL_PREVIEW_AS: ' ',
      SL_PREVIEW_HEALTH_CMD: 'true',
      SL_PREVIEW_OWN_BUILD: `${path.join(dir, 'bin', 'own')} build`,
      SL_PREVIEW_OWN_RUN: `${path.join(dir, 'bin', 'own')} run`,
      SL_PREVIEW_KILL_BUILD: `${path.join(dir, 'bin', 'own')} kill`,
      SL_PREVIEW_BUILD_CMD: `echo "build $(basename $(dirname $PWD))" >> ${path.join(dir, 'calls')}`,
      ...env,
    },
  });
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'preview-builder-'));
  mkdirSync(path.join(dir, 'bin'));
  mkdirSync(path.join(dir, 'work'));
  writeFileSync(path.join(dir, 'bin', 'systemctl'), `#!/bin/bash\necho "systemctl $*" >> ${path.join(dir, 'calls')}\n`);
  chmodSync(path.join(dir, 'bin', 'systemctl'), 0o755);
  // `own kill` answers "nothing left to kill", as pkill does once the build's processes are gone.
  writeFileSync(path.join(dir, 'bin', 'own'), `#!/bin/bash\necho "own $*" >> ${path.join(dir, 'calls')}\n[ "$1" = kill ] && exit 1\nexit 0\n`);
  chmodSync(path.join(dir, 'bin', 'own'), 0o755);
  writeFileSync(path.join(dir, 'env'), 'MONGODB_URI=x\n');
  spawnSync('git', ['init', '-q', '--bare', path.join(dir, 'origin.git')]);
  git('init', '-q');
  git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!gnu)('sl-preview-build', () => {
  it('builds nothing that existed at setup (--seed), then builds and routes the next push', () => {
    push('preview/pr-1'); push('preview/old-thing');
    expect(run(['--seed']).status).toBe(0);
    expect(run().status).toBe(0);
    expect(builds()).toEqual([]);

    const sha = push('preview/pr-1');
    expect(run().status).toBe(0);
    expect(builds()).toEqual(['build pr-1']);
    expect(read('state/pr-1/live_sha')).toBe(sha);
    expect(read('state/pr-1/status')).toBe('live');
    expect(read('state/pr-1/port.env')).toBe('PORT=3201');
    expect(calls()).toContain('systemctl restart sl-preview@pr-1.service');
    expect(calls()).toContain('systemctl reload sl-preview-proxy.service');
    expect(routes()).toContain('host pr-1.preview.sourcelibrary.org');
    expect(routes()).toMatch(/header_regexp Cookie \(\^\|;\\s\*\)sl_preview=pr-1\(;\|\$\)/);
    expect(routes()).toContain('reverse_proxy localhost:3201 {');
    expect(routes()).toContain('header_down -Set-Cookie');
    expect(routes()).not.toContain('old-thing');
    // A preview never sees staff's credentials: stripped inside every proxied handle, before reverse_proxy.
    const handle = routes().split('handle @c')[1];
    for (const h of ['Cookie', 'Authorization', 'Cf-Access-Jwt-Assertion', 'Cf-Access-Authenticated-User-Email']) {
      expect(handle.indexOf(`request_header -${h}`)).toBeGreaterThan(-1);
      expect(handle.indexOf(`request_header -${h}`)).toBeLessThan(handle.indexOf('reverse_proxy'));
    }
    // Who owns what: the build user gets only the fresh commit folder; after the build its processes are killed and
    // the folder goes to the previews' user. Root's log of the build is never handed to anyone.
    const dirOf = box(`builds/pr-1/${sha}`);
    expect(calls().filter((c) => c.startsWith('own '))).toEqual([`own build ${dirOf}`, 'own kill', `own run ${dirOf}`]);
    expect(readFileSync(box('log/build-pr-1.log'), 'utf8')).toBe('');
    expect(read('www/index.html')).toContain('/_preview/pr-1');

    // Nothing new: no build, no reload.
    const before = calls().length;
    expect(run().status).toBe(0);
    expect(calls().length).toBe(before);
  });

  it('keeps a failed build out of the retry loop until a new push, and its address says so', () => {
    const bad = push('preview/broken');
    expect(run([], { SL_PREVIEW_BUILD_CMD: 'echo "compile error in X"; exit 1' }).status).toBe(0);
    expect(read('state/broken/status')).toBe(`failed: build at ${bad.slice(0, 7)}`);
    expect(read('www/status/broken.html')).toContain('compile error in X');
    expect(routes()).toContain('rewrite * /status/broken.html');
    expect(routes()).not.toContain('reverse_proxy');
    expect(calls().filter((c) => c.includes('restart'))).toEqual([]);

    run(); // same head: not built again
    expect(builds()).toEqual([]);
    push('preview/broken');
    run();
    expect(builds()).toEqual(['build broken']);
    expect(read('state/broken/status')).toBe('live');
    expect(existsSync(box('www/status/broken.html'))).toBe(false);
  });

  it('reaps a preview whose branch was deleted', () => {
    push('preview/pr-7');
    run();
    expect(read('state/pr-7/status')).toBe('live');
    git('push', '-q', 'origin', '--delete', 'preview/pr-7');
    run();
    expect(existsSync(box('state/pr-7'))).toBe(false);
    expect(existsSync(box('builds/pr-7'))).toBe(false);
    expect(calls()).toContain('systemctl disable --now sl-preview@pr-7.service');
    expect(routes()).not.toContain('pr-7');
  });

  it('keeps at most KEEP previews and does not rebuild the one it reaped until it moves', () => {
    push('preview/a');
    run();
    push('preview/b');
    // a was built first: with KEEP=1 it goes, and stays gone while its head is unchanged.
    writeFileSync(box('state/a/built_at'), '1000');
    run([], { SL_PREVIEW_KEEP: '1' });
    expect(existsSync(box('state/a'))).toBe(false);
    expect(read('state/b/status')).toBe('live');
    run([], { SL_PREVIEW_KEEP: '1' });
    expect(builds()).toEqual(['build a', 'build b']);
  });

  it('reaps a preview not rebuilt for MAX_DAYS', () => {
    push('preview/stale');
    run();
    writeFileSync(box('state/stale/built_at'), String(Math.floor(Date.now() / 1000) - 8 * 86400));
    run();
    expect(existsSync(box('state/stale'))).toBe(false);
  });

  it('builds but never starts a preview while the box has no database login, then serves it once it has', () => {
    rmSync(path.join(dir, 'env'));
    push('preview/pr-9');
    run();
    expect(read('state/pr-9/status')).toMatch(/^built, server off/);
    expect(calls().filter((c) => c.includes('restart'))).toEqual([]);
    expect(routes()).not.toContain('reverse_proxy');
    run();
    expect(builds()).toEqual(['build pr-9']);
    writeFileSync(path.join(dir, 'env'), 'MONGODB_URI=x\n');
    run();
    expect(builds()).toEqual(['build pr-9', 'build pr-9']);
    expect(read('state/pr-9/status')).toBe('live');
    expect(routes()).toContain('reverse_proxy localhost:3201 {');
  });

  it('names a preview by the same slug as preview-url.mjs', () => {
    const names = ['preview/pr-123', 'preview/Feat/AI_Search--x', `preview/${'a'.repeat(50)}`, 'preview/--',
      'preview/a.b.c-really-long-branch-name-for-the-thing-we-made', 'preview/worktree-vision-gift-table'];
    for (const n of names) {
      const r = spawnSync('bash', [BUILDER, '--slug', n], { encoding: 'utf8' });
      expect(r.stdout.trim()).toBe(previewSlug(n));
      expect(previewSlug(n)).toMatch(/^[a-z0-9-]{1,40}$/);
    }
    expect(previewUrl('preview/pr-12')).toBe('https://preview.sourcelibrary.org/_preview/pr-12');
  });
});

describe('the preview box reads production and writes nothing (#1988)', () => {
  const usersSrc = readFileSync(path.join(ROOT, 'infrastructure/mongo-selfhost/listener/users.js'), 'utf8');
  const userJs = readFileSync(path.join(ROOT, 'infrastructure/preview-box/previewbox-user.js'), 'utf8');

  it('previewbox-user.js: find on users.js\'s reader list, no other action, pinned, needs its password file', () => {
    const roleLine = userJs.match(/^const previewBoxRolePrivileges = .*$/m)![0];
    const block = usersSrc.match(new RegExp(userJs.match(/\.match\((\/.*\/)\);/)![1].slice(1, -1)))!;
    const reads = new Function(`return ${block[1]};`)();
    const privs = new Function('reads', `${roleLine}; return previewBoxRolePrivileges;`)(reads);
    expect(reads.length).toBeGreaterThan(10);
    expect(privs.map((p: { resource: { collection: string } }) => p.resource.collection)).toEqual([...reads].sort());
    for (const p of privs) expect(p.actions).toEqual(['find']);
    expect(userJs).toMatch(/createRole\(\{ role: 'slPreviewBox', roles: \[\], privileges: previewBoxRolePrivileges \}\)/);
    expect(userJs).toMatch(/authenticationRestrictions: \[\{ serverAddress: servers \}\]/);
    expect(userJs).toMatch(/if \(!fs\.existsSync\(pwFile\)\) throw/);
    // It touches its own role and user only: no other role or user is written.
    expect(userJs.match(/(create|update)(Role|User)\('?([A-Za-z]+)?/g)!.join(' ')).not.toMatch(/slWebBox|webbox/);
  });

  it('users.js does not create the preview login (running it must not be how previewbox appears)', () => {
    expect(usersSrc).not.toMatch(/previewbox|slPreviewBox/);
  });

  const base: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    PREVIEW_MONGODB_URI: 'mongodb://previewbox:pw@10.0.0.2:27017/?replicaSet=rs0&authSource=admin',
    GUARD_MONGO_HOSTS: '10.0.0.2', MONGODB_DB: 'bookstore', SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon', PROVENANCE_SECRET_KEY: 'k', AI_GATEWAY_API_KEY: 'gw',
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1',
  };
  const makeEnv = (env: Record<string, string>) =>
    spawnSync(process.execPath, [path.join(ROOT, 'infrastructure/preview-box/make-env.mjs')], { env, encoding: 'utf8' });

  it('make-env: the previewbox login, every Mongo write refused, no spending key, its own origin and assets', () => {
    const r = makeEnv(base);
    expect(r.status).toBe(0);
    const env = Object.fromEntries(r.stdout.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    expect(env.MONGODB_URI).toMatch(/^mongodb:\/\/previewbox:/);
    expect(env.GUARD_MONGO_WRITES).toBe('');
    expect(env).not.toHaveProperty('AI_GATEWAY_API_KEY');
    expect(env).not.toHaveProperty('SL_ASSET_PREFIX');
    expect(env.NODE_OPTIONS).toContain('--require /etc/sl-preview/guard.cjs');
    expect(env.SL_PUBLIC_ORIGIN).toBe('https://preview.sourcelibrary.org');
    expect(env.METERED_READER).toBe('1');
    expect(env).not.toHaveProperty('PROVENANCE_SECRET_KEY');
  });

  it('make-env refuses the webbox login, production\'s, and a missing reader policy', () => {
    expect(makeEnv({ ...base, PREVIEW_MONGODB_URI: 'mongodb://webbox:pw@10.0.0.2:27017/' }).status).toBe(1);
    expect(makeEnv({ ...base, PREVIEW_MONGODB_URI: 'mongodb+srv://web:pw@cluster/' }).status).toBe(1);
    const { METERED_READER: _m, ...noPolicy } = base;
    expect(makeEnv(noPolicy).status).toBe(1);
  });
});
