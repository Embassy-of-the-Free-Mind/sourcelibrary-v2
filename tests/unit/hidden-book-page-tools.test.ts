import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The page tools follow the hidden-book gate (ops #31, found by the independent read of #2222).
 *
 * `/api/pages/[id]/modernize` and `/transliterate` (and their `/api/[tenant]/…` twins) load a
 * page by its own id and hand back its text, rewritten. #2222 gated the pages API itself and
 * left these: anyone holding a page id of a book an editor hid could read that book through
 * them, a stored rewrite with no limit at all.
 *
 * These drive the real route modules over a small in-memory database. Every refusal has a
 * control on an open book, and staff still get in, so a route that refuses everything fails.
 * Negative control, run and restored: with the four routes at `main`, every "refuses" case
 * goes red (the hidden page's text comes back).
 */

const ROLE_LEVEL = { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 };
let currentRole: string | null = null;

vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  ROLE_LEVEL,
  auth: vi.fn(async () =>
    currentRole
      ? { user: { id: 'u1', email: 'user@example.com', role: currentRole }, expires: new Date(Date.now() + 3600_000).toISOString() }
      : null,
  ),
}));

const STORED = { data: 'STORED REWRITE OF THE PAGE', script: 'Greek', model: 'm', source: 'ocr', source_hash: 'h', source_ocr_hash: 'h' };
const BOOKS = [
  { id: 'book-hidden', visible: false, language: 'Greek', tenantId: 'room' },
  { id: 'book-open', visible: true, language: 'Greek', tenantId: 'room' },
];
const PAGES = ['hidden', 'open'].map((k) => ({
  id: `page-${k}`, book_id: `book-${k}`, tenantId: 'room', page_number: 1,
  ocr: { data: 'ὁ ἄνθρωπος', language: 'Greek' },
  transliteration: STORED, modernization: STORED, modernized: STORED,
}));

type Row = Record<string, unknown>;
function matches(row: Row, q: Row): boolean {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return (v as Row[]).some((sub) => matches(row, sub));
    if (v && typeof v === 'object') return true;
    return row[k] === v;
  });
}
const fakeDb = {
  collection: (name: string) => {
    const rows: Row[] = name === 'books' ? BOOKS : name === 'pages' ? PAGES : [];
    return {
      findOne: async (q: Row = {}) => {
        const r = rows.find((row) => matches(row, q));
        return r ? { ...r } : null;
      },
      updateOne: async () => ({ matchedCount: 1, modifiedCount: 1 }),
      insertOne: async () => ({ insertedId: 'x' }),
    };
  },
};
vi.mock('@/lib/mongodb', () => ({ getDb: vi.fn(async () => fakeDb) }));

const { modelCalls } = vi.hoisted(() => ({ modelCalls: [] as string[] }));
vi.mock('@/lib/ai', () => ({
  performTransliteration: vi.fn(async (text: string) => {
    modelCalls.push(text);
    return { text: 'ho anthropos', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0 } };
  }),
}));
vi.mock('@/lib/modernize-page', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return {
    ...real,
    modernizePageText: vi.fn(async (...a: unknown[]) => { modelCalls.push(String(a[0])); return { text: 'modern', usage: {} }; }),
  };
});
vi.mock('@/lib/anon-gate', () => ({
  SIGNIN_URL: 'https://sourcelibrary.org/auth/signin',
  anonActionGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock('@/lib/metered-gate', () => ({
  pageGateForRequest: vi.fn(async () => null),
  meteredSignInResponse: vi.fn(() => new Response(null, { status: 401 })),
}));
vi.mock('@/lib/gemini-logger', () => ({ logGeminiCall: vi.fn(async () => undefined) }));
vi.mock('@/lib/tenant-context', () => ({ resolveTenantId: vi.fn(async () => 'room') }));

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Case = { name: string; method: 'GET' | 'POST'; load: () => Promise<Record<string, unknown>>; tenant: boolean };

const CASES: Case[] = [
  { name: 'POST /api/pages/[id]/modernize', method: 'POST', tenant: false, load: () => import('@/app/api/pages/[id]/modernize/route') },
  { name: 'GET /api/pages/[id]/modernize', method: 'GET', tenant: false, load: () => import('@/app/api/pages/[id]/modernize/route') },
  { name: 'POST /api/pages/[id]/transliterate', method: 'POST', tenant: false, load: () => import('@/app/api/pages/[id]/transliterate/route') },
  { name: 'GET /api/pages/[id]/transliterate', method: 'GET', tenant: false, load: () => import('@/app/api/pages/[id]/transliterate/route') },
  { name: 'POST /api/[tenant]/pages/[id]/modernize', method: 'POST', tenant: true, load: () => import('@/app/api/[tenant]/pages/[id]/modernize/route') },
  { name: 'POST /api/[tenant]/pages/[id]/transliterate', method: 'POST', tenant: true, load: () => import('@/app/api/[tenant]/pages/[id]/transliterate/route') },
  { name: 'GET /api/[tenant]/pages/[id]/transliterate', method: 'GET', tenant: true, load: () => import('@/app/api/[tenant]/pages/[id]/transliterate/route') },
];

async function call(c: Case, pageId: string, headers: Record<string, string> = {}): Promise<Response> {
  const mod = await c.load();
  const handler = mod[c.method] as Handler;
  const req = new Request(`https://sourcelibrary.org/api/pages/${pageId}/tool`, {
    method: c.method,
    headers: { 'content-type': 'application/json', ...headers },
    body: c.method === 'POST' ? '{}' : undefined,
  });
  return handler(req, { params: Promise.resolve(c.tenant ? { tenant: 'room', id: pageId } : { id: pageId }) });
}

beforeEach(() => {
  currentRole = null;
  modelCalls.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
  vi.stubEnv('CRON_SECRET', 'test-cron-secret');
});

describe.each(CASES)('$name', (c) => {
  it('refuses a hidden book\'s page to an anonymous caller, with no text and no model call', async () => {
    const res = await call(c, 'page-hidden');
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toBe(JSON.stringify({ error: 'Page not found' }));
    expect(modelCalls).toHaveLength(0);
  });

  it('refuses it to a signed-in reader as well', async () => {
    currentRole = 'reader';
    const res = await call(c, 'page-hidden');
    expect(res.status).toBe(404);
    expect(modelCalls).toHaveLength(0);
  });

  it('still serves an open book\'s page to an anonymous caller', async () => {
    const res = await call(c, 'page-open');
    expect(res.status).not.toBe(404);
    expect(res.status).toBeLessThan(500);
  });

  it('lets an editor through on the hidden book', async () => {
    currentRole = 'editor';
    const res = await call(c, 'page-hidden');
    expect(res.status).not.toBe(404);
    expect(res.status).toBeLessThan(500);
  });

  it('lets the cron secret through on the hidden book', async () => {
    const res = await call(c, 'page-hidden', { authorization: 'Bearer test-cron-secret' });
    expect(res.status).not.toBe(404);
    expect(res.status).toBeLessThan(500);
  });
});
