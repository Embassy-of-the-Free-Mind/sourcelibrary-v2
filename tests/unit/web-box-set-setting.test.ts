/**
 * infrastructure/web-box/set-setting.mjs (#903 item c, #1559): one value to Vercel, every box and main's env file,
 * or nowhere; a dry run that reads names only; the value never printed.
 *
 * The boxes are a stub for ssh (SSH_BOX) that runs the tool's own remote command against a temp file per box, and
 * Vercel is a local HTTP server (VERCEL_API). Nothing here reaches a box or Vercel.
 */
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boxRefusal, makeEnvVerdict, vercelPlan, withSetting } from '../../infrastructure/web-box/set-setting.mjs';

const TOOL = path.resolve(__dirname, '../../infrastructure/web-box/set-setting.mjs');
const CANARY = 'canary-7f3e9b1d0c2a';

type Call = { method: string; url: string; body: string; auth?: string };
let tmp: string;
let server: http.Server;
let calls: Call[];
let entries: Array<Record<string, unknown>>;
let postStatus: number;

function boxFile(box: string) { return path.join(tmp, 'boxes', box, 'env'); }

beforeEach(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'set-setting-'));
  for (const b of ['sl-web-2', 'sl-web-3']) {
    mkdirSync(path.dirname(boxFile(b)), { recursive: true });
    writeFileSync(boxFile(b), 'MONGODB_DB=bookstore\nSUPABASE_URL=https://x.invalid\n');
  }
  writeFileSync(path.join(tmp, 'main.env'), 'MONGODB_DB=bookstore\n');
  // The ssh stub: the remote command, pointed at this box's temp file, run by bash with stdin passed through.
  // A box named in STUB_DOWN does not answer.
  writeFileSync(path.join(tmp, 'ssh.mjs'), `
    import { spawnSync } from 'node:child_process';
    const [box, cmd] = process.argv.slice(2);
    if ((process.env.STUB_DOWN || '').split(' ').includes(box)) { console.error('ssh: connect timed out'); process.exit(255); }
    const local = cmd.replaceAll('/etc/sl-web/env', ${JSON.stringify(path.join(tmp, 'boxes'))} + '/' + box + '/env').replace(' -g slweb', '');
    const r = spawnSync('bash', ['-c', local], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  `);
  calls = [];
  entries = [];
  postStatus = 200;
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify({ envs: entries }));
      if (req.method === 'POST' && postStatus !== 200) { res.statusCode = postStatus; return res.end(JSON.stringify({ error: { code: 'bad_value', message: `bad value ${JSON.parse(body).value}` } })); }
      return res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

function run(args: string[], { input, env = {} }: { input?: string; env?: Record<string, string> } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const port = (server.address() as AddressInfo).port;
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [TOOL, ...args, '--env-file', path.join(tmp, 'main.env')], {
      env: {
        PATH: process.env.PATH!, SSH_BOX: `${process.execPath} ${path.join(tmp, 'ssh.mjs')}`, SL_WEB_BOXES: 'sl-web-2 sl-web-3',
        VERCEL_API: `http://127.0.0.1:${port}`, VERCEL_TOKEN: 'test-token', VERCEL_PROJECT_ID: 'prj_test', VERCEL_ORG_ID: 'team_test', ...env,
      },
    }, (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, stdout, stderr }));
    child.stdin!.end(input ?? '');
  });
}

const writes = () => calls.filter((c) => c.method !== 'GET');

describe('set-setting dry run', () => {
  it('reads names on every target, writes nothing, reads no value', async () => {
    const before = [readFileSync(boxFile('sl-web-2'), 'utf8'), readFileSync(path.join(tmp, 'main.env'), 'utf8')];
    const r = await run(['SUPABASE_ANON_KEY'], { input: CANARY });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('dry run');
    expect(r.stdout).toMatch(/main\.env.*add SUPABASE_ANON_KEY/);
    expect(r.stdout).toMatch(/sl-web-2 \/etc\/sl-web\/env: add SUPABASE_ANON_KEY/);
    expect(r.stdout).toMatch(/sl-web-3 \/etc\/sl-web\/env: add SUPABASE_ANON_KEY/);
    expect(r.stdout).toMatch(/Vercel production\+preview: add SUPABASE_ANON_KEY/);
    expect(writes()).toEqual([]);
    expect([readFileSync(boxFile('sl-web-2'), 'utf8'), readFileSync(path.join(tmp, 'main.env'), 'utf8')]).toEqual(before);
    expect(r.stdout + r.stderr).not.toContain(CANARY);
  });

  // Main's .env.production.local holds the token as VERCEL_API_TOKEN: the first dry run there (2026-12-02) needed it.
  it('reads the Vercel token under the name main\'s env file holds it, and says so when neither name is set', async () => {
    const r = await run(['SUPABASE_ANON_KEY'], { env: { VERCEL_TOKEN: '', VERCEL_API_TOKEN: 'main-token' } });
    expect(r.code).toBe(0);
    expect(calls.map((c) => c.auth)).toEqual(['Bearer main-token']);
    const none = await run(['SUPABASE_ANON_KEY'], { env: { VERCEL_TOKEN: '' } });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('no VERCEL_TOKEN or VERCEL_API_TOKEN');
  });
});

describe('set-setting --apply', () => {
  it('writes one value to the env file, both boxes and Vercel, and never prints it', async () => {
    const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: `${CANARY}\n` });
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(readFileSync(path.join(tmp, 'main.env'), 'utf8')).toBe(`MONGODB_DB=bookstore\nSUPABASE_ANON_KEY=${CANARY}\n`);
    for (const b of ['sl-web-2', 'sl-web-3']) {
      expect(readFileSync(boxFile(b), 'utf8')).toBe(`MONGODB_DB=bookstore\nSUPABASE_URL=https://x.invalid\nSUPABASE_ANON_KEY=${CANARY}\n`);
      // The previous file is kept beside it.
      expect(readdirSync(path.dirname(boxFile(b))).some((f) => f.startsWith('env.before-set-SUPABASE_ANON_KEY-'))).toBe(true);
    }
    expect(writes()).toHaveLength(1);
    expect(writes()[0].method).toBe('POST');
    expect(JSON.parse(writes()[0].body)).toEqual({ key: 'SUPABASE_ANON_KEY', value: CANARY, type: 'encrypted', target: ['production', 'preview'] });
    expect(r.stdout + r.stderr).not.toContain(CANARY);
  });

  it('replaces an existing line and an existing Vercel entry in place', async () => {
    writeFileSync(boxFile('sl-web-2'), 'SUPABASE_ANON_KEY=old\nMONGODB_DB=bookstore\n');
    entries = [{ key: 'SUPABASE_ANON_KEY', target: ['production', 'preview'], type: 'encrypted', id: 'env_1' }];
    const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: CANARY });
    expect(r.code).toBe(0);
    expect(readFileSync(boxFile('sl-web-2'), 'utf8')).toBe(`MONGODB_DB=bookstore\nSUPABASE_ANON_KEY=${CANARY}\n`);
    expect(writes().map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual(['PATCH /v9/projects/prj_test/env/env_1']);
  });

  it('writes nothing anywhere when one box cannot be read', async () => {
    const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: CANARY, env: { STUB_DOWN: 'sl-web-3' } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('nothing was written anywhere');
    expect(readFileSync(boxFile('sl-web-2'), 'utf8')).not.toContain('SUPABASE_ANON_KEY');
    expect(readFileSync(path.join(tmp, 'main.env'), 'utf8')).not.toContain('SUPABASE_ANON_KEY');
    expect(writes()).toEqual([]);
  });

  it('prints no error body that echoes the value, and says which targets have it', async () => {
    postStatus = 400;
    const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: CANARY });
    expect(r.code).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(CANARY);
    expect(r.stderr).toContain('HTTP 400 bad_value');
    expect(r.stderr).toMatch(/has the new value: .*main\.env, sl-web-2, sl-web-3/);
  });

  it('keeps the env file\'s mode', async () => {
    chmodSync(path.join(tmp, 'main.env'), 0o640);
    expect((await run(['SUPABASE_ANON_KEY', '--apply'], { input: CANARY })).code).toBe(0);
    expect(statSync(path.join(tmp, 'main.env')).mode & 0o777).toBe(0o640);
    expect(readdirSync(tmp).filter((f) => f.includes('set-setting.'))).toEqual([]);
  });

  it('refuses a value the env-file readers would read differently, before reading any target', async () => {
    for (const v of ['a#b', ' lead', 'trail ', 'back\\slash', 'q"uote', 'd$ollar']) {
      const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: v });
      expect(r.code, v).toBe(1);
      expect(r.stderr, v).toContain('refused');
    }
    expect(calls).toEqual([]);
  });

  it('refuses an empty value', async () => {
    const r = await run(['SUPABASE_ANON_KEY', '--apply'], { input: '' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('empty');
  });
});

describe('what reaches the boxes is what make-env.mjs carries', () => {
  it('refuses a name make-env would drop (a key the boxes must not hold), unless --vercel-only', async () => {
    const r = await run(['STRIPE_SECRET_KEY']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('not copied to the boxes');
    expect(calls).toEqual([]);
    const v = await run(['STRIPE_SECRET_KEY', '--vercel-only']);
    expect(v.code).toBe(0);
    expect(v.stdout).toContain('boxes: none (--vercel-only)');
    expect(v.stdout).not.toContain('sl-web-2');
  });

  it('refuses a name make-env writes itself, even when the real value equals make-env\'s constant', async () => {
    const r = await run(['SL_ASSET_PREFIX', '--apply'], { input: '/_box' });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('written by make-env.mjs itself');
    expect(calls).toEqual([]);
  });

  it('refuses --vercel-only for a name make-env carries: the boxes would keep the old value', async () => {
    expect((await run(['METERED_READER', '--vercel-only'])).stderr).toContain('would leave them on the old value');
    expect((await run(['SUPABASE_ANON_KEY', '--vercel-only'])).stderr).toContain('would leave them on the old value');
  });

  it('checks a reader-policy switch with the real value on --apply', async () => {
    expect((await run(['METERED_READER', '--apply'], { input: '2' })).stderr).toContain('refuses this value');
    expect(writes()).toEqual([]);
    const ok = await run(['METERED_READER', '--apply'], { input: '1' });
    expect(ok.code).toBe(0);
    expect(readFileSync(boxFile('sl-web-3'), 'utf8')).toContain('METERED_READER=1\n');
  });

  it('refuses a name make-env writes itself, and Vercel\'s own names', async () => {
    expect((await run(['AUTH_SECRET'])).stderr).toContain('written by make-env.mjs itself');
    expect((await run(['VERCEL_URL'])).stderr).toContain("Vercel's own");
  });

  it('asks make-env itself: copied, dropped, own, and a reader-policy switch checked with the real value', () => {
    expect(makeEnvVerdict('SUPABASE_ANON_KEY', 'x1')).toBe('copies');
    expect(makeEnvVerdict('STRIPE_SECRET_KEY', 'x1')).toBe('drops');
    expect(makeEnvVerdict('AUTH_SECRET', 'x1')).toBe('own');
    expect(makeEnvVerdict('METERED_READER', 'x1')).toBe('refuses');
    expect(makeEnvVerdict('METERED_READER', '1')).toBe('copies');
    expect(boxRefusal('METERED_READER', 'refuses', { apply: false })).toBeNull();
    expect(boxRefusal('METERED_READER', 'refuses', { apply: true })).toContain('refuses this value');
  });
});

describe('vercelPlan and withSetting', () => {
  const o = { name: 'K', targets: ['production', 'preview'], sensitive: false };
  it('adds the environments no entry covers, patches the ones that do', () => {
    expect(vercelPlan([{ key: 'K', target: ['production'], type: 'encrypted', id: 'a' }], o).steps).toEqual([
      { op: 'replace', id: 'a', targets: ['production'], type: 'encrypted' },
      { op: 'add', targets: ['preview'], type: 'encrypted' },
    ]);
  });
  it('refuses an entry that also covers an environment not asked for, or a type change', () => {
    expect(vercelPlan([{ key: 'K', target: ['production', 'development'], type: 'encrypted', id: 'a' }], o).refuse).toContain('development');
    expect(vercelPlan([{ key: 'K', target: ['production'], type: 'encrypted', id: 'a' }], { ...o, sensitive: true }).refuse).toContain('sensitive');
  });
  it('leaves branch-scoped preview entries alone', () => {
    const p = vercelPlan([{ key: 'K', target: ['preview'], type: 'encrypted', id: 'b', gitBranch: 'feat/x' }], o);
    expect(p.branchScoped).toBe(1);
    expect(p.steps).toEqual([{ op: 'add', targets: ['production', 'preview'], type: 'encrypted' }]);
  });
  it('replaces the line, keeps the rest, ends with a newline', () => {
    expect(withSetting('A=1\nK=old\nB=2\n', 'K', 'new')).toBe('A=1\nB=2\nK=new\n');
    expect(withSetting('', 'K', 'v')).toBe('K=v\n');
    expect(existsSync(TOOL)).toBe(true);
  });
});
