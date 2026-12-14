import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import path from 'path';

/**
 * Every API route that writes names who may call it (ops #17).
 *
 * Part 1 is an inventory. It walks src/app/api/**\/route.ts (folders starting
 * with `_` are not routes) and, for every file exporting POST, PUT, PATCH or
 * DELETE, requires EITHER a recognised gate in the code (comments stripped, so
 * a comment mentioning withAuth does not count) OR an entry in ALLOWLIST with a
 * one-line reason. A new ungated write route turns it red. An entry whose route
 * has since gained a gate, or no longer exists, also turns it red, so the list
 * only shrinks honestly.
 *
 * A gate token in the file is necessary, not sufficient: it does not prove the
 * gate wraps every method. That is what part 2 is for, for the routes gated in
 * this change: it drives the REAL route modules through the REAL withAuth /
 * verifyCronAuth with only auth() and the database faked, and checks who is
 * refused.
 *
 * Negative controls run when this was written: removing an ALLOWLIST entry
 * turns "every write route carries a gate" red; removing `{ minRole: 'editor' }`
 * or the withAuth wrapper from a route below turns its refusal cases red.
 */

const repoRoot = path.resolve(__dirname, '..', '..');
const API_DIR = path.join(repoRoot, 'src/app/api');

// ── Part 1: inventory ────────────────────────────────────────────────────

/**
 * Write routes with no caller-identity gate, each with the reason. "public by
 * design" means anyone may call it; "open, tracked in ops #17" means it should
 * get a gate and has not yet.
 */
const ALLOWLIST: Record<string, string> = {
  'src/app/api/[tenant]/analytics/track/route.ts': 'public by design: analytics beacon (field caps tracked in ops #17)',
  'src/app/api/[tenant]/pages/[id]/ask/route.ts': 'public by design: reader question on a page, per-IP anonymous limit',
  'src/app/api/[tenant]/pages/[id]/modernize/route.ts': 'public by design: reader tool, per-IP anonymous limit',
  'src/app/api/[tenant]/pages/[id]/transliterate/route.ts': 'public by design: reader tool, per-IP anonymous limit',
  'src/app/api/[tenant]/pages/batch/route.ts': 'public by design: POST is a read of up to 20 pages, metered',
  'src/app/api/adopt/checkout/route.ts': 'public by design: starts a Stripe checkout; payment happens at Stripe',
  'src/app/api/analytics/broken-image/route.ts': 'public by design: analytics beacon (field caps tracked in ops #17)',
  'src/app/api/analytics/event/route.ts': 'public by design: analytics beacon',
  'src/app/api/analytics/not-found/route.ts': 'public by design: analytics beacon (field caps tracked in ops #17)',
  'src/app/api/analytics/track/route.ts': 'public by design: analytics beacon (field caps tracked in ops #17)',
  'src/app/api/annotations/[id]/upvote/route.ts': 'public by design: anonymous vote toggle, one vote per trusted network address',
  'src/app/api/auth/[...nextauth]/route.ts': 'public by design: the sign-in handlers themselves',
  'src/app/api/auth/code/route.ts': 'public by design: runs before sign-in (#1757); 404 with SIGNIN_CODE_MODE off, same-origin only, shared per-network and per-address limits before any lookup',
  'src/app/api/auth/code/status/route.ts': 'public by design: runs before sign-in (#1757); 404 with SIGNIN_CODE_MODE off, same-origin only, shared per-network limit',
  'src/app/api/auth/oidc/token/route.ts': 'public by design: OAuth token exchange; checks the client secret and code',
  'src/app/api/beta/subscribe/route.ts': 'public by design: signup form, per-IP limit (confirmation tracked in ops #17)',
  'src/app/api/books/[id]/ensure-cover/route.ts': 'public by design: first-view cover from the book\'s own pages; refuses a hidden book, one paid vision pass per book, five an hour per address',
  'src/app/api/catalog/bph/export/route.ts': 'public by design: read-only catalogue export (field review tracked in ops #17)',
  'src/app/api/check/[token]/route.ts': 'public by design: the token in the URL is the credential',
  'src/app/api/contribute/validate-key/route.ts': "public by design: tests the caller's own model key",
  'src/app/api/email/unsubscribe/route.ts': 'public by design: the signed token in the link is the credential, and it can only turn one account\'s newsletter off (#77)',
  'src/app/api/dataset/v1/request-key/route.ts': 'public by design: key request form, per-IP limit',
  'src/app/api/donate/route.ts': 'public by design: donation form, per-IP limit',
  'src/app/api/embassy/threads/[id]/podcast/ask/route.ts': 'public by design: retired, answers 410',
  'src/app/api/hunt/answer/route.ts': 'public by design: puzzle hunt answers, shared per-IP limit',
  'src/app/api/hunt/solvers/route.ts': 'public by design: puzzle hunt solver names, shared per-IP limit',
  'src/app/api/identify/route.ts': 'public by design: picture lookup for readers, per-IP limit (shared limit tracked in ops #17)',
  'src/app/api/input/route.ts': 'local dev tool: answers 404 in production',
  'src/app/api/pages/[id]/ask/route.ts': 'public by design: reader question on a page, per-IP anonymous limit',
  'src/app/api/pages/[id]/modernize/route.ts': 'public by design: reader tool, per-IP anonymous limit',
  'src/app/api/pages/[id]/transliterate/route.ts': 'public by design: reader tool, per-IP anonymous limit',
  'src/app/api/pages/batch/route.ts': 'public by design: POST is a read of up to 20 pages, metered',
  'src/app/api/passkeys/authenticate/options/route.ts': 'public by design: starts a passkey sign-in (#1763); 404 with PASSKEY_MODE off, shared per-network limit before any write',
  'src/app/api/passkeys/authenticate/verify/route.ts': 'public by design: finishes a passkey sign-in (#1763); 404 with PASSKEY_MODE off, shared per-network limit, single-use challenge bound to the browser, one answer for every refusal',
  'src/app/api/platform/auth/check/route.ts': 'public by design: runs before sign-in, shared per-IP limit',
  'src/app/api/podcast/events/route.ts': 'public by design: analytics beacon',
  'src/app/api/presence/route.ts': 'public by design: reader presence ping with a short TTL',
  'src/app/api/research-access/route.ts': 'public by design: access request form, per-IP limit',
  'src/app/api/search/ai-expand/route.ts': 'public by design: search suggestions for readers, bounded query, shared per-IP anonymous limit',
  'src/app/api/search/click/route.ts': 'public by design: analytics beacon',
  'src/app/api/terms/accept/route.ts': "public by design: sets the caller's own cookie",
  'src/app/api/track/route.ts': 'public by design: analytics beacon',
};

const WRITE_EXPORT =
  /export\s+(?:async\s+)?(?:function|const|let)\s+(?:POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(?:POST|PUT|PATCH|DELETE)\b[^}]*\}/;

// Gates recognised as naming a caller: session/role wrappers, the cron secret,
// API-key and editor-key checks, signed tokens and webhook signatures, and the
// shared public-submission guard, and passkeySession (src/lib/passkey-route.ts:
// the signed Auth.js session cookie, read with getToken so the routes also see
// when the sign-in happened, #1763).
const GATE =
  /\b(?:with(?:Admin|Superadmin|Editor|Contributor|Curator|InnerCircle)?Auth|verifyCronAuth|requireAuth|requireRole|requireEditor|requireAdmin|requireSuperAdmin|requireInnerCircle|getSession|withApiAuth|requireApiAccess|authenticateEditor|isRevalidateAuthorized|guardPublicSubmission|verifyInviteToken|constructEvent|timingSafeEqual|passkeySession)\s*\(|\bauth\(\s*\)|\bCRON_SECRET\b/;

/** Strip block and line comments so a gate named in a comment does not count. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

function exportsWrite(src: string): boolean {
  return WRITE_EXPORT.test(stripComments(src));
}

function hasGate(src: string): boolean {
  return GATE.test(stripComments(src));
}

function walkRoutes(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!name.startsWith('_')) walkRoutes(full, out);
    } else if (/^route\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe('API write routes name their callers', () => {
  const routes = walkRoutes(API_DIR).map((f) => ({
    rel: path.relative(repoRoot, f).split(path.sep).join('/'),
    src: readFileSync(f, 'utf8'),
  }));
  const writes = routes.filter((r) => exportsWrite(r.src));

  it('every write route carries a gate or a reasoned allowlist entry', () => {
    const offenders = writes
      .filter((r) => !hasGate(r.src) && !(r.rel in ALLOWLIST))
      .map((r) => r.rel);
    // A route listed here was added (or lost its gate) without a gate. Wrap its
    // handlers with withAuth(handler, { minRole: '…' }) or verifyCronAuth, or,
    // if anyone may call it, add it to ALLOWLIST with the reason.
    expect(offenders).toEqual([]);
  });

  it('every allowlist entry is a live write route that still has no gate', () => {
    const byRel = new Map(routes.map((r) => [r.rel, r]));
    const stale = Object.keys(ALLOWLIST).filter((rel) => {
      const r = byRel.get(rel);
      return !r || !exportsWrite(r.src) || hasGate(r.src);
    });
    // Remove these entries: the route is gone, no longer writes, or now has a gate.
    expect(stale).toEqual([]);
  });

  it('every allowlist entry gives its reason', () => {
    const bad = Object.entries(ALLOWLIST)
      .filter(([, why]) => !/^(public by design: .{8,}|open, tracked in ops #17|local dev tool: .{8,})/.test(why))
      .map(([rel]) => rel);
    expect(bad).toEqual([]);
  });

  it('the scan sees the routes it guards (positive control)', () => {
    expect(routes.length).toBeGreaterThan(500);
    expect(writes.length).toBeGreaterThan(300);
    for (const rel of [
      'src/app/api/gallery/curate/route.ts',
      'src/app/api/gallery/collections/route.ts',
      'src/app/api/books/[id]/build-index/route.ts',
      'src/app/api/social/posts/refresh-metrics/route.ts',
      'src/app/api/gallery/image/[id]/route.ts',
    ]) {
      const r = routes.find((x) => x.rel === rel);
      expect(r, rel).toBeDefined();
      expect(exportsWrite(r!.src), rel).toBe(true);
      expect(hasGate(r!.src), rel).toBe(true);
    }
  });

  it('the detector reads code, not comments', () => {
    expect(exportsWrite('export async function POST() {}')).toBe(true);
    expect(exportsWrite('export const DELETE = withAuth(h);')).toBe(true);
    expect(exportsWrite('export { handler as PATCH };')).toBe(true);
    expect(exportsWrite('export async function GET() {}')).toBe(false);
    expect(exportsWrite('// export async function POST() {}')).toBe(false);
    expect(hasGate("export const POST = withAuth(h, { minRole: 'editor' });")).toBe(true);
    expect(hasGate('const e = verifyCronAuth(request);')).toBe(true);
    expect(hasGate('// TODO: wrap in withAuth(handler)\nexport async function POST() {}')).toBe(false);
    expect(hasGate("/* uses getSession() */ export async function POST() {}")).toBe(false);
    expect(hasGate("import { withAuth } from '@/lib/auth-helpers';\nexport async function POST() {}")).toBe(false);
  });
});

// ── Part 2: the routes gated in this change refuse the right callers ─────

const ROLE_LEVEL = { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 };
let currentRole: string | null = null;

vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  ROLE_LEVEL,
  auth: vi.fn(async () =>
    currentRole
      ? {
          user: { id: 'u1', name: 'Test User', email: 'user@example.com', role: currentRole },
          expires: new Date(Date.now() + 3600_000).toISOString(),
        }
      : null,
  ),
}));

// Nothing is found and nothing is written, so an admitted handler ends on its
// own terms. The rate limiter's index creation fails here, which sends it to
// its in-memory fallback.
function fakeCursor() {
  const c: Record<string, unknown> = {};
  for (const m of ['sort', 'limit', 'skip', 'project']) c[m] = () => c;
  c.toArray = async () => [];
  return c;
}
const fakeCollection = {
  findOne: async () => null,
  find: () => fakeCursor(),
  aggregate: () => fakeCursor(),
  countDocuments: async () => 0,
  updateOne: async () => ({ matchedCount: 0, modifiedCount: 0 }),
  updateMany: async () => ({ matchedCount: 0, modifiedCount: 0 }),
  insertOne: async () => ({ insertedId: 'x' }),
  bulkWrite: async () => ({}),
  createIndex: async () => {
    throw new Error('no index in tests');
  },
};
vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => ({ collection: () => fakeCollection })),
  getReadDb: vi.fn(async () => ({ collection: () => fakeCollection })),
}));
vi.mock('@/lib/abuse-log', () => ({ recordRateLimitDenial: () => undefined }));
vi.mock('@/lib/twitter', () => ({ isTwitterConfigured: () => false, getTweetMetricsBatch: async () => [] }));
vi.mock('@/lib/gallery-image-gen', () => ({ generateGalleryImages: async () => ({}) }));

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Handler = (req: Request, ctx: unknown) => Promise<Response>;

async function invoke(
  load: () => Promise<Record<string, unknown>>,
  method: Method,
  opts: { params?: Record<string, string>; body?: unknown; headers?: Record<string, string>; url?: string } = {},
): Promise<Response | 'threw'> {
  const mod = await load();
  const handler = mod[method] as Handler;
  const { NextRequest } = await import('next/server');
  const req = new NextRequest(opts.url ?? 'https://sourcelibrary.org/api/probe', {
    method,
    headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) },
    body: method === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
  });
  try {
    return await handler(req, { params: Promise.resolve(opts.params ?? {}) });
  } catch {
    // A handler that throws on the faked database was admitted by its gate.
    return 'threw';
  }
}

type RoleCase = {
  name: string;
  method: Method;
  minRole: 'editor' | 'admin';
  load: () => Promise<Record<string, unknown>>;
  params?: Record<string, string>;
  body?: unknown;
};

const ROLE_CASES: RoleCase[] = [
  { name: 'POST /api/gallery/curate', method: 'POST', minRole: 'editor', load: () => import('@/app/api/gallery/curate/route'), body: { upvoteIds: ['p1-0'] } },
  { name: 'PATCH /api/gallery/curate', method: 'PATCH', minRole: 'editor', load: () => import('@/app/api/gallery/curate/route'), body: { bookId: 'b1', galleryExclude: true } },
  { name: 'POST /api/gallery/collections', method: 'POST', minRole: 'editor', load: () => import('@/app/api/gallery/collections/route'), body: { title: 't', description: 'd' } },
  { name: 'GET /api/books/status', method: 'GET', minRole: 'editor', load: () => import('@/app/api/books/status/route') },
  { name: 'POST /api/books/[id]/build-index', method: 'POST', minRole: 'editor', load: () => import('@/app/api/books/[id]/build-index/route'), params: { id: 'book-1' } },
  { name: 'POST /api/books/[id]/semantic-alignment', method: 'POST', minRole: 'admin', load: () => import('@/app/api/books/[id]/semantic-alignment/route'), params: { id: 'book-1' } },
  { name: 'POST /api/books/[id]/quality-score', method: 'POST', minRole: 'admin', load: () => import('@/app/api/books/[id]/quality-score/route'), params: { id: 'book-1' } },
  { name: 'POST /api/books/[id]/processing-priority', method: 'POST', minRole: 'admin', load: () => import('@/app/api/books/[id]/processing-priority/route'), params: { id: 'book-1' } },
  { name: 'POST /api/social/posts/refresh-metrics', method: 'POST', minRole: 'admin', load: () => import('@/app/api/social/posts/refresh-metrics/route') },
  { name: 'POST /api/import/ia/check', method: 'POST', minRole: 'editor', load: () => import('@/app/api/import/ia/check/route'), body: { identifiers: ['not an identifier'] } },
  { name: 'GET /api/import/ia/check', method: 'GET', minRole: 'editor', load: () => import('@/app/api/import/ia/check/route') },
  { name: 'GET /api/ustc/search', method: 'GET', minRole: 'editor', load: () => import('@/app/api/ustc/search/route') },
  { name: 'GET /api/catalog/search', method: 'GET', minRole: 'editor', load: () => import('@/app/api/catalog/search/route') },
  { name: 'PATCH /api/gallery/image/[id]', method: 'PATCH', minRole: 'editor', load: () => import('@/app/api/gallery/image/[id]/route'), params: { id: 'page1-0' }, body: { featured: true } },
];

const BELOW: Record<'editor' | 'admin', string[]> = {
  editor: ['reader', 'contributor'],
  admin: ['reader', 'contributor', 'editor'],
};

describe('routes gated in this change refuse callers below their role', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    // PLATFORM_ADMIN_EMAILS would promote the test user; a CRON_SECRET is set
    // but never sent, so the bearer bypass is not exercised by accident.
    vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  });

  for (const c of ROLE_CASES) {
    it(`${c.name} refuses an anonymous caller`, async () => {
      currentRole = null;
      const res = await invoke(c.load, c.method, { params: c.params, body: c.body });
      expect(res).not.toBe('threw');
      expect((res as Response).status).toBe(401);
    });

    for (const role of BELOW[c.minRole]) {
      it(`${c.name} refuses a signed-in ${role}`, async () => {
        currentRole = role;
        const res = await invoke(c.load, c.method, { params: c.params, body: c.body });
        expect(res).not.toBe('threw');
        expect((res as Response).status).toBe(403);
      });
    }

    it(`${c.name} admits a ${c.minRole}`, async () => {
      currentRole = c.minRole;
      const res = await invoke(c.load, c.method, { params: c.params, body: c.body });
      if (res === 'threw') return;
      expect(res.status).not.toBe(401);
      expect(await res.json().catch(() => ({}))).not.toEqual({ error: 'Forbidden - Insufficient role' });
    });

    it(`${c.name} admits the pipeline's CRON_SECRET bearer`, async () => {
      currentRole = null;
      const res = await invoke(c.load, c.method, {
        params: c.params,
        body: c.body,
        headers: { authorization: 'Bearer test-cron-secret' },
      });
      if (res === 'threw') return;
      expect(res.status).not.toBe(401);
      expect(res.status).not.toBe(403);
    });
  }
});

describe('cron routes refuse a caller without the cron secret', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  });

  const CRON_ROUTES: Array<[string, () => Promise<Record<string, unknown>>]> = [
    ['/api/cron/collection-health', () => import('@/app/api/cron/collection-health/route')],
    ['/api/cron/daily-pipeline-report', () => import('@/app/api/cron/daily-pipeline-report/route')],
    ['/api/cron/enrich-entities', () => import('@/app/api/cron/enrich-entities/route')],
    ['/api/cron/warm', () => import('@/app/api/cron/warm/route')],
  ];

  for (const [name, load] of CRON_ROUTES) {
    it(`GET ${name} without a bearer is 401`, async () => {
      const res = await invoke(load, 'GET');
      expect(res).not.toBe('threw');
      expect((res as Response).status).toBe(401);
    });

    it(`GET ${name} with a wrong bearer is 401`, async () => {
      const res = await invoke(load, 'GET', { headers: { authorization: 'Bearer not-the-secret' } });
      expect(res).not.toBe('threw');
      expect((res as Response).status).toBe(401);
    });
  }
});

// Every route under /api/cron names a caller check. The warm route went without one from the day the
// others were fixed until a weekly audit read it: a list of routes to test cannot notice the one left off it.
describe('every /api/cron route checks its caller', () => {
  const root = path.join(process.cwd(), 'src/app/api/cron');
  const routes: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const f = path.join(dir, name);
      if (name === '_archived') continue; // not served
      if (statSync(f).isDirectory()) walk(f);
      else if (name === 'route.ts') routes.push(f);
    }
  };
  walk(root);

  it('finds the cron routes', () => {
    expect(routes.length).toBeGreaterThan(10);
  });

  it.each(routes.map((f) => [path.relative(process.cwd(), f), f]))('%s', (_rel, f) => {
    const src = stripComments(readFileSync(f as string, 'utf8')); // a comment naming the check does not count
    expect(/\b(verifyCronAuth|hasCronAuth|withAuth|withAdminAuth|withSuperadminAuth)\s*\(/.test(src)).toBe(true);
  });
});

describe('pre-sign-in checks are limited per IP', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
  });

  it('POST /api/platform/auth/check answers ten a minute, then 429', async () => {
    const load = () => import('@/app/api/platform/auth/check/route');
    const headers = { 'x-forwarded-for': '203.0.113.17' };
    for (let i = 0; i < 10; i++) {
      const res = (await invoke(load, 'POST', { headers, body: { email: `a${i}@example.com` } })) as Response;
      expect(res.status).toBe(403); // no platform account: the check itself ran
    }
    const res = (await invoke(load, 'POST', { headers, body: { email: 'b@example.com' } })) as Response;
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });

  it('GET /api/tenants/[id]/pending-invite answers ten a minute, then 429', async () => {
    const load = () => import('@/app/api/tenants/[id]/pending-invite/route');
    const headers = { 'x-forwarded-for': '203.0.113.18' };
    const url = 'https://sourcelibrary.org/api/tenants/t1/pending-invite?email=a%40example.com';
    for (let i = 0; i < 10; i++) {
      const res = (await invoke(load, 'GET', { headers, url, params: { id: 't1' } })) as Response;
      expect(res.status).toBe(404); // no invite: the check itself ran
    }
    const res = (await invoke(load, 'GET', { headers, url, params: { id: 't1' } })) as Response;
    expect(res.status).toBe(429);
  });
});

describe('/api/input is a local dev tool', () => {
  beforeEach(() => vi.unstubAllEnvs());

  for (const method of ['GET', 'POST', 'DELETE'] as const) {
    it(`${method} answers 404 in production`, async () => {
      vi.stubEnv('NODE_ENV', 'production');
      const res = (await invoke(() => import('@/app/api/input/route'), method, { body: { a: 1 } })) as Response;
      expect(res.status).toBe(404);
    });
  }

  it('does not touch input.json in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const file = path.join(process.cwd(), 'input.json');
    const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
    await invoke(() => import('@/app/api/input/route'), 'DELETE');
    const after = existsSync(file) ? readFileSync(file, 'utf8') : null;
    expect(after).toBe(before);
  });
});
