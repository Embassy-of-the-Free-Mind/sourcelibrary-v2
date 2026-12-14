import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// #1699, end to end through the REAL /text route: get_book_text on /api/mcp runs
// /api/books/[id]/text in-process, so the free-sample clamp, its `sample`
// signal and its plain header are the route's own, not a stub's. Only Mongo is
// faked. Pinned here (#1707 review):
//  - an anonymous connector call gets pages 1..10 of a 100-page book, as JSON
//    and as plain text, with the one sign-in line;
//  - a chapter wholly inside the sample is served whole and NOT truncated;
//  - a chapter past the sample gets the sample answer, not the crawler text;
//  - a connector account token reads the whole range of an ordinary book, but
//    on a partner-protected book gets what an anonymous connector call gets.

type Doc = Record<string, unknown>;
const PARTNER = 'tenant-partner';

const pages: Doc[] = [
  ...Array.from({ length: 100 }, (_, i) => ({ book_id: 'g', page_number: i + 1, ocr: { data: `g original ${i + 1}` }, translation: { data: `g page ${i + 1}` } })),
  ...Array.from({ length: 100 }, (_, i) => ({ book_id: 'p', page_number: i + 1, ocr: { data: `p original ${i + 1}` }, translation: { data: `p page ${i + 1}` } })),
];
const CHAPTERS = [
  { title: 'Inside', pageNumber: 3, endPage: 5 },
  { title: 'Past', pageNumber: 40, endPage: 60 },
  { title: 'Straddling', pageNumber: 8, endPage: 14 },
];
const books: Doc[] = [
  { id: 'g', title: 'Library book', author: 'A', language: 'Latin', pages_count: 100, visible: true, chapters: CHAPTERS },
  { id: 'p', title: 'Partner book', author: 'B', language: 'Latin', pages_count: 100, visible: true, tenantId: PARTNER, chapters: CHAPTERS },
];
function inRange(n: number, cond: { $gte?: number; $lte?: number } | undefined) {
  return !cond || ((cond.$gte === undefined || n >= cond.$gte) && (cond.$lte === undefined || n <= cond.$lte));
}
const fakeDb = {
  collection: (name: string) => ({
    findOne: async (f: Doc) => {
      if (name === 'tenants') return { id: PARTNER, slug: f.slug };
      if (name === 'books') return books.find((b) => b.id === f.id) ?? null;
      return null;
    },
    find: (f: Doc) => {
      const rows = name === 'pages'
        ? pages.filter((p) => p.book_id === f.book_id && inRange(p.page_number as number, f.page_number as never))
        : [];
      const c = {
        project: () => c, sort: () => c, limit: () => c,
        toArray: async () => [...rows].sort((x, y) => (x.page_number as number) - (y.page_number as number)),
      };
      return c;
    },
  }),
};

const CALLER = vi.hoisted(() => ({ identity: { kind: 'anon' } as Record<string, unknown> }));
vi.mock('@/lib/api-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-auth')>()),
  withApiAuth: (h: (...a: unknown[]) => unknown) => Object.assign(
    (req: unknown, ctx: unknown) => h(req, ctx, CALLER.identity),
    { handler: h },
  ),
}));
vi.mock('@/lib/mongodb', () => ({ getDb: async () => fakeDb, getReadDb: async () => fakeDb, default: Promise.resolve({ db: () => fakeDb }) }));
vi.mock('@/lib/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/auth-helpers', () => ({ isInnerCircle: async () => false, withAuth: (h: unknown) => h, withAdminAuth: (h: unknown) => h }));
vi.mock('@/lib/api-budget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-budget')>()),
  checkPageBudget: async () => ({ allowed: true, limit: -1, used: 0, remaining: 0, tier: 'anon' }),
  bulkBudgetExceededBody: () => ({}),
}));
vi.mock('@/lib/bot-reads', () => ({ logBotRead: () => {} }));
vi.mock('@/lib/suspected-pool', () => ({ poolRefFor: async () => undefined }));
vi.mock('@/lib/mcp-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp-usage')>()),
  logMcpToolCall: vi.fn(),
  logMcpInitialize: vi.fn(),
}));
vi.mock('@/lib/api-usage', () => ({ getPagesServedLast24h: vi.fn(async () => 0), getAnonPagesServedToday: vi.fn(async () => 0), logApiUsage: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: (r: Request) => r.headers.get('x-forwarded-for') || 'unknown',
  peekRateLimit: () => ({ count: 0, limit: 60, remaining: 60, resetAt: 0 }),
  checkRateLimit: () => ({ allowed: true }),
}));
vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));

import { mcpAccountIdentity } from '@/lib/api-limits';
import { sampleMessage } from '@/lib/mcp-book-sample';

const ENV = { ...process.env };
beforeEach(async () => {
  CALLER.identity = { kind: 'anon' };
  process.env.MCP_ACCOUNT_SIGNIN = '1';
  delete process.env.MCP_INPROCESS;
  delete process.env.BPH_BOT_GATE_ENFORCE;
  delete process.env.METERED_READER;
  delete process.env.TRACED_COPIES;
  (await import('@/lib/mcp-inprocess')).clearInProcessCache();
});
afterEach(() => { process.env = { ...ENV }; });

async function callTool(args: Record<string, unknown>): Promise<string> {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-forwarded-for': '198.51.100.7' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_book_text', arguments: args } }),
  }));
  const j = await res.json() as { result?: { content: Array<{ type: string; text: string }> }; error?: unknown };
  expect(j.error).toBeUndefined();
  return j.result!.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}
type Json = { pages?: Array<{ page_number: number }>; truncated?: boolean; truncation_note?: string; access?: string; bot_access?: unknown; sample?: unknown; message?: string; mcp_install?: unknown; error?: string };
const json = async (args: Record<string, unknown>) => JSON.parse(await callTool(args)) as Json;
const numbers = (j: Json) => (j.pages ?? []).map((p) => p.page_number);
const plainPages = (t: string) => [...t.matchAll(/^--- Page (\d+) ---$/gm)].map((m) => Number(m[1]));

describe('real /text clamp, anonymous connector call', () => {
  it('JSON range: pages 1–10 of 100, the one line, no crawler fields', async () => {
    const out = await json({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(out.access).toBe('sample');
    expect(out.truncated).toBe(true);
    expect(out.truncation_note).toBe(sampleMessage(10, 100));
    expect(out.bot_access).toBeUndefined();
    expect(out.sample).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('from=11');
  });

  it('JSON range wholly inside the sample: served whole, not truncated, no line', async () => {
    const out = await json({ book_id: 'g', from: 2, to: 6, content: 'translation' });
    expect(numbers(out)).toEqual([2, 3, 4, 5, 6]);
    expect(out.truncated).toBe(false);
    expect(out.truncation_note).toBeUndefined();
  });

  it('format plain: pages 1–10 and the line last', async () => {
    const out = await callTool({ book_id: 'g', format: 'plain', content: 'translation' });
    expect(plainPages(out)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(out).toContain('# Free sample: pages 1–10 of 100');
    expect(out.trimEnd().endsWith(sampleMessage(10, 100))).toBe(true);
  });

  it('a chapter inside the sample: whole, not truncated, no line (JSON and plain)', async () => {
    const out = await json({ book_id: 'g', chapter: 0, content: 'translation' });
    expect(numbers(out)).toEqual([3, 4, 5]);
    expect(out.truncated).not.toBe(true);
    expect(out.truncation_note).toBeUndefined();
    const plain = await callTool({ book_id: 'g', chapter: 0, format: 'plain', content: 'translation' });
    expect(plainPages(plain)).toEqual([3, 4, 5]);
    expect(plain).not.toContain('Free sample');
    expect(plain).not.toContain(sampleMessage(10, 100));
  });

  it('a chapter straddling the end of the sample: cut at 10, truncated, the line', async () => {
    const out = await json({ book_id: 'g', chapter: 2, content: 'translation' });
    expect(numbers(out)).toEqual([8, 9, 10]);
    expect(out.truncated).toBe(true);
    expect(out.truncation_note).toBe(sampleMessage(10, 100));
  });

  it('a chapter past the sample: the sample answer, never the crawler text (JSON and plain)', async () => {
    for (const format of ['json', 'plain']) {
      const out = await json({ book_id: 'g', chapter: 1, format });
      expect(out.access).toBe('sample');
      expect(out.truncated).toBe(true);
      expect(out.message).toBe(sampleMessage(10, 100));
      expect(out.mcp_install).toBeUndefined();
      expect(JSON.stringify(out)).not.toMatch(/claude mcp add|Install the MCP server/);
    }
  });
});

describe('real /text, connector account token', () => {
  it('reads the whole range of an ordinary book', async () => {
    CALLER.identity = mcpAccountIdentity('user-42') as unknown as Record<string, unknown>;
    const out = await json({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toHaveLength(50);
    expect(out.access).toBeUndefined();
  });

  it('on a partner-protected book gets exactly what an anonymous connector call gets, not the whole range', async () => {
    const ask = { book_id: 'p', from: 1, to: 50, content: 'translation' };
    CALLER.identity = mcpAccountIdentity('user-42') as unknown as Record<string, unknown>;
    const acct = await json(ask);
    expect(numbers(acct).length).toBeLessThan(50);
    // The anonymous connector call is held to the free sample whether or not the
    // sign-in switch is on, so it can never read more than the account token does.
    delete process.env.MCP_ACCOUNT_SIGNIN;
    CALLER.identity = { kind: 'anon' };
    const anon = await json(ask);
    expect(numbers(anon)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(numbers(anon).length).toBeLessThanOrEqual(numbers(acct).length);
    // A signed-in reader on the site (a cookie session, not the token) keeps the whole book.
    CALLER.identity = { kind: 'session', userId: 'user-42' };
    expect(numbers(await json(ask))).toHaveLength(50);
  });
});
