import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The MCP quote tools run /api/books/[id]/quote in-process as a trusted self-call.
// A caller with no key and no account must still meet the free-sample wall there:
// the first 20% of pages (cap 10) and any seo_indexable page are whole; past that,
// a ~300-character excerpt. Real quote route and real gate; only Mongo is faked.

type Doc = Record<string, unknown>;

const pages: Doc[] = Array.from({ length: 100 }, (_, i) => ({
  id: `pg${i + 1}`, book_id: 'g', page_number: i + 1,
  ocr: { data: `original ${i + 1} ` + 'o'.repeat(900) },
  translation: { data: `translation ${i + 1} ` + 'x'.repeat(900) },
  ...(i + 1 === 60 ? { seo_indexable: true } : {}),
}));
const books: Doc[] = [{ id: 'g', title: 'Library book', author: 'A', language: 'Latin', pages_count: 100, visible: true }];
function inRange(n: number, cond: { $gte?: number; $lte?: number } | undefined) {
  return !cond || ((cond.$gte === undefined || n >= cond.$gte) && (cond.$lte === undefined || n <= cond.$lte));
}
const fakeDb = {
  collection: (name: string) => ({
    findOne: async (f: Doc) => {
      if (name === 'books') return books.find((b) => b.id === f.id) ?? null;
      if (name === 'pages' && f.book_id === 'g') return pages.find((p) => p.page_number === f.page_number) ?? null;
      return null;
    },
    find: (f: Doc) => {
      const rows = name === 'pages'
        ? pages.filter((p) => p.book_id === f.book_id && inRange(p.page_number as number, f.page_number as never))
        : name === 'books' ? books : [];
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
vi.mock('@/lib/api-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-usage')>()),
  getPagesServedLast24h: vi.fn(async () => 0),
  logApiUsage: vi.fn(),
  writeApiUsage: vi.fn(async () => {}),
  writeReservationRow: vi.fn(async () => {}),
}));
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
  process.env.METERED_READER = '1';
  delete process.env.MCP_INPROCESS;
  delete process.env.BPH_BOT_GATE_ENFORCE;
  (await import('@/lib/mcp-inprocess')).clearInProcessCache();
});
afterEach(() => { process.env = { ...ENV }; });

type Q = { quote?: { translation?: string; truncated?: boolean }; context?: unknown; error?: unknown; truncated?: boolean };
async function call(name: string, args: Record<string, unknown>): Promise<Q> {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-forwarded-for': '198.51.100.7' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));
  const j = await res.json() as { result?: { content: Array<{ type: string; text: string }> }; error?: unknown };
  expect(j.error).toBeUndefined();
  const t = j.result!.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (process.env.DBG) console.log(t.replace(/x{20,}|o{20,}/g, "…"));
  return JSON.parse(t) as Q;
}
const tr = (q: Q) => q.quote?.translation ?? '';
const batch = async (pagesArg: number[]) => {
  const out = await call('get_quotes', { book_id: 'g', pages: pagesArg }) as unknown as { quotes?: Q[]; passages?: Q[]; results?: Q[] };
  return (out.quotes ?? out.passages ?? out.results ?? []) as Q[];
};

describe('MCP quote tools and the anonymous free-sample wall', () => {
  it('get_quote, anonymous, past the sample: an excerpt, not the page', async () => {
    const q = await call('get_quote', { book_id: 'g', page: 40 });
    expect(tr(q).length).toBeLessThan(400);
    expect(q.truncated).toBe(true);
  });
  it('get_quotes, anonymous, past the sample: every page an excerpt', async () => {
    const qs = await batch([40, 41, 42]);
    expect(qs).toHaveLength(3);
    for (const q of qs) { expect(tr(q).length).toBeLessThan(400); expect(q.truncated).toBe(true); }
  });
  it('anonymous, inside the sample: the whole page', async () => {
    expect(tr(await call('get_quote', { book_id: 'g', page: 5 })).length).toBeGreaterThan(800);
    for (const q of await batch([3, 4])) expect(tr(q).length).toBeGreaterThan(800);
  });
  it('anonymous, past the sample but seo_indexable: the whole page', async () => {
    expect(tr(await call('get_quote', { book_id: 'g', page: 60 })).length).toBeGreaterThan(800);
  });
  it('anonymous, last free page with context: the gated neighbour is left out', async () => {
    const q = await call('get_quote', { book_id: 'g', page: 10, context: true });
    expect(tr(q).length).toBeGreaterThan(800);
    expect(JSON.stringify(q.context ?? {})).not.toContain('translation 11 ');
  });
  it('signed-in caller, past the sample: unchanged, the whole page', async () => {
    CALLER.identity = { kind: 'session', userId: 'u1' };
    expect(tr(await call('get_quote', { book_id: 'g', page: 40 })).length).toBeGreaterThan(800);
    for (const q of await batch([40, 41])) expect(tr(q).length).toBeGreaterThan(800);
  });
  it('API-key caller, past the sample: unchanged, the whole page', async () => {
    CALLER.identity = { kind: 'apikey', keyId: 'k1' };
    expect(tr(await call('get_quote', { book_id: 'g', page: 40 })).length).toBeGreaterThan(800);
    for (const q of await batch([40, 41])) expect(tr(q).length).toBeGreaterThan(800);
  });
});

// get_book_text has the same gap: its sample flag used to wait for MCP_ACCOUNT_SIGNIN,
// which is off in production, so an anonymous range past the sample came back whole.
describe('MCP get_book_text and the anonymous free-sample wall, switch OFF', () => {
  type T = { pages?: Array<{ page_number: number }>; access?: string; truncated?: boolean };
  const text = async (args: Record<string, unknown>) => (await call('get_book_text', { book_id: 'g', content: 'translation', ...args })) as unknown as T;
  const nums = (t: T) => (t.pages ?? []).map((p) => p.page_number);
  beforeEach(() => { delete process.env.MCP_ACCOUNT_SIGNIN; });

  it('anonymous, a range past the sample: no page past 10 comes back', async () => {
    const t = await text({ from: 40, to: 45 });
    expect(nums(t).filter((n) => n > 10)).toEqual([]);
    expect(JSON.stringify(t)).not.toContain('translation 40 ');
  });
  it('anonymous, a range across the edge: only pages 1 to 10', async () => {
    expect(nums(await text({ from: 1, to: 50 }))).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });
  it('anonymous, a range inside the sample: unchanged', async () => {
    expect(nums(await text({ from: 2, to: 6 }))).toEqual([2, 3, 4, 5, 6]);
  });
  it('anonymous, an seo_indexable page past the sample: same as the route serves a signed-out reader', async () => {
    const t = await text({ from: 60, to: 60 });
    expect(JSON.stringify(t)).not.toContain('translation 40 ');
    expect(nums(t).filter((n) => n > 10 && n !== 60)).toEqual([]);
  });
  it('signed-in caller, past the sample: unchanged', async () => {
    CALLER.identity = { kind: 'session', userId: 'u1' };
    expect(nums(await text({ from: 40, to: 42 }))).toEqual([40, 41, 42]);
  });
  it('API-key caller, past the sample: unchanged', async () => {
    CALLER.identity = { kind: 'apikey', keyId: 'k1' };
    expect(nums(await text({ from: 40, to: 42 }))).toEqual([40, 41, 42]);
  });
});
