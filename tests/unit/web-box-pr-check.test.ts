// The box-start check on every PR (#903 item a, #1559): the parts that decide what "box-shaped" means.
// The check itself runs in next-build.yml against a real build; this pins its environment and its CSS rule.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs, no types
import { boxEnv, cssProblems, judge, judgeTenant, ROUTES, TENANT_ROUTES } from '../../infrastructure/web-box/pr-check.mjs';

const MONGO = 'mongodb://127.0.0.1:45678/';

describe('boxEnv: make-env.mjs output with only the paths moved', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('carries nothing from the runner: no VERCEL_*, no CI variable, no production secret', () => {
    process.env.VERCEL_URL = 'leak.vercel.app';
    process.env.VERCEL_ENV = 'production';
    process.env.AUTH_SECRET = 'runner-auth-secret';
    process.env.GITHUB_TOKEN = 'runner-token';
    const env = boxEnv(MONGO, { guardLog: '/tmp/g.jsonl', home: '/tmp/h' });
    expect(Object.keys(env).filter((k) => /^VERCEL|^GITHUB|^CI$|^RUNNER/.test(k))).toEqual([]);
    expect(env.AUTH_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(env.AUTH_SECRET).not.toBe('runner-auth-secret');
  });

  it('is a box environment: asset prefix, client identity, guard preloaded from this checkout, write allowlist', () => {
    const env = boxEnv(MONGO, { guardLog: '/tmp/g.jsonl', home: '/tmp/h', app: '/x/app' });
    expect(env.SL_ASSET_PREFIX).toBe('/_box');
    expect(env.SL_BOX_CLIENT_IDENTITY).toBe('cloudflare');
    expect(env.NODE_ENV).toBe('production');
    const guard = path.resolve(__dirname, '../../infrastructure/web-box/guard.cjs');
    expect(env.NODE_OPTIONS).toContain(`--require ${guard}`);
    expect(env.NODE_OPTIONS).not.toContain('/etc/sl-web');
    expect(env.GUARD_MONGO_WRITES).toContain('bookstore.api_usage:insert');
    expect(env.GUARD_APP_DIR).toBe('/x/app');
    expect(env.GUARD_LOG).toBe('/tmp/g.jsonl');
    expect(env.MONGODB_URI).toBe(`${MONGO}?readPreference=secondaryPreferred`);
    expect(env.METERED_READER).toBe('1');
  });

  it('two runs get two different sign-in secrets', () => {
    expect(boxEnv(MONGO).AUTH_SECRET).not.toBe(boxEnv(MONGO).AUTH_SECRET);
  });
});

describe('cssProblems: a box page must load the box build\'s own CSS', () => {
  let dir: string;
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  function staticDir() {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-check-css-'));
    fs.mkdirSync(path.join(dir, 'chunks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'chunks', 'a1.css'), 'body{}');
    return dir;
  }

  it('passes a stylesheet under /_box that is in the build', () => {
    const r = cssProblems('<link rel="stylesheet" href="/_box/_next/static/chunks/a1.css" data-precedence="next"/>', staticDir());
    expect(r.hrefs).toEqual(['/_box/_next/static/chunks/a1.css']);
    expect(r.problems).toEqual([]);
  });

  it('refuses a stylesheet without the prefix (Vercel\'s path) and one missing from the build', () => {
    const r = cssProblems('<link rel="stylesheet" href="/_next/static/chunks/a1.css"/><link rel="stylesheet" href="/_box/_next/static/chunks/gone.css"/>', staticDir());
    expect(r.problems).toHaveLength(2);
    expect(r.problems[0]).toMatch(/not under \/_box/);
    expect(r.problems[1]).toMatch(/not in this build/);
  });
});

describe('judge and the route list', () => {
  it('ok is 200 only, missing is 404 only, up is anything below 500 that answered', () => {
    expect([200, 404, 500].map((s) => judge('ok', s))).toEqual([true, false, false]);
    expect([200, 404, 500].map((s) => judge('missing', s))).toEqual([false, true, false]);
    expect([0, 200, 307, 404, 500, 503].map((s) => judge('up', s))).toEqual([false, true, true, true, false, false]);
  });

  it('asks deploy.sh\'s readiness probe and a missing book', () => {
    const paths = ROUTES.map((r: { path: string }) => r.path);
    expect(paths).toContain('/favicon.ico');
    expect(ROUTES.find((r: { path: string; want: string }) => r.path.startsWith('/book/'))?.want).toBe('missing');
  });
});

describe('partner hosts (#1603)', () => {
  const bph = 'bph.sourcelibrary.org';
  type T = { host: string; path: string; status: number | 'up'; location?: string };

  it('passes a refusal home on the same host, and a 404 for a global-only surface', () => {
    expect(judgeTenant({ host: bph, path: '/book/x', status: 307, location: '/' }, { status: 307, location: '/' })).toBeNull();
    expect(judgeTenant({ host: bph, path: '/book/x', status: 307, location: '/' }, { status: 307, location: `https://${bph}/` })).toBeNull();
    expect(judgeTenant({ host: bph, path: '/encyclopedia', status: 404 }, { status: 404, location: null })).toBeNull();
  });

  it('fails a page that renders where it must be refused, the way a lost lockdown answers', () => {
    expect(judgeTenant({ host: bph, path: '/book/x', status: 307, location: '/' }, { status: 200, location: null })).toMatch(/answered 200/);
    expect(judgeTenant({ host: bph, path: '/encyclopedia', status: 404 }, { status: 200, location: null })).toMatch(/wanted 404/);
  });

  it('fails any redirect off the partner host, whatever its status (tenant-lockdown.md invariant 1)', () => {
    expect(judgeTenant({ host: bph, path: '/es', status: 308, location: '/' }, { status: 308, location: 'https://sourcelibrary.org/' })).toMatch(/off the partner host/);
    expect(judgeTenant({ host: bph, path: '/', status: 'up' }, { status: 307, location: 'https://sourcelibrary.org/' })).toMatch(/off the partner host/);
    // the bind address a plain `next start` would leak (#8374)
    expect(judgeTenant({ host: bph, path: '/', status: 'up' }, { status: 307, location: 'http://localhost:3101/' })).toMatch(/off the partner host/);
  });

  it('fails a 5xx where the page only has to come up', () => {
    expect(judgeTenant({ host: bph, path: '/', status: 'up' }, { status: 500, location: null })).toMatch(/below 500/);
    expect(judgeTenant({ host: bph, path: '/', status: 'up' }, { status: 0, location: null })).toMatch(/below 500/);
  });

  it('asks both partner rooms: a foreign book refused, a corpus-wide surface closed, the locale door', () => {
    for (const host of [bph, 'bhutan.sourcelibrary.org']) {
      const rows = (TENANT_ROUTES as T[]).filter((r) => r.host === host);
      expect(rows.some((r) => r.path.startsWith('/book/') && r.status === 307 && r.location === '/')).toBe(true);
      expect(rows.some((r) => r.status === 404)).toBe(true);
      expect(rows.some((r) => r.path === '/es' && r.status === 308)).toBe(true);
    }
  });

  it('asks /how-it-works for a 200 on the main host and a 404 on a partner host', () => {
    expect(ROUTES.find((r: { path: string; want: string }) => r.path === '/how-it-works')?.want).toBe('ok');
    expect((TENANT_ROUTES as T[]).find((r) => r.path === '/how-it-works')?.status).toBe(404);
  });

  it('seeds the /how-it-works page the route asks for', () => {
    const fx = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../infrastructure/web-box/pr-check-fixtures.json'), 'utf8'));
    const page = fs.readFileSync(path.resolve(__dirname, '../../src/app/how-it-works/page.tsx'), 'utf8');
    const bookId = page.match(/const BOOK_ID = '([^']+)'/)?.[1];
    const pageNo = Number(page.match(/const PAGE = (\d+)/)?.[1]);
    const book = fx.books.find((b: { id: string }) => b.id === bookId);
    expect(book, 'pr-check-fixtures.json has no book for /how-it-works BOOK_ID: copy it in (see _about)').toBeTruthy();
    expect(fx.pages.some((p: { book_id: string; page_number: number }) => p.book_id === bookId && p.page_number === pageNo)).toBe(true);
  });
});
