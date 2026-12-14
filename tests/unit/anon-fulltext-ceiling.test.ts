import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// v3 #1470 round 5: a global daily ceiling on anonymous full text, summed over ALL
// addresses. Every per-address allowance multiplies by the size of a scraper's address
// pool; this is the one number that does not. Through the REAL /text route (get_book_text
// runs it in-process), the REAL quote route, and the REAL count over a fake api_usage.
// Pinned: under the ceiling nothing changes; at it an anonymous caller keeps the free
// sample (pages 1-10 of 100) and is told why, on every door covered; accounts and keys
// are never asked; ten addresses each far under their own allowance still stop together.

type Doc = Record<string, unknown>;
const pages: Doc[] = Array.from({ length: 100 }, (_, i) => ({ book_id: 'g', page_number: i + 1, ocr: { data: `g original ${i + 1}` }, translation: { data: `g page ${i + 1}` } }));
const books: Doc[] = [{ id: 'g', title: 'Library book', author: 'A', language: 'Latin', pages_count: 100, visible: true }];
const usage: Doc[] = [];

function inRange(n: number, cond: { $gte?: number; $lte?: number } | undefined) {
  return !cond || ((cond.$gte === undefined || n >= cond.$gte) && (cond.$lte === undefined || n <= cond.$lte));
}
// Just enough of Mongo's matcher for the api_usage reads: equality, $ne, $nin, $in, $gte, $or.
function matches(row: Doc, f: Doc): boolean {
  return Object.entries(f).every(([k, v]) => {
    if (k === '$or') return (v as Doc[]).some((sub) => matches(row, sub));
    const x = row[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const c = v as Record<string, unknown>;
      if ('$ne' in c) return x !== c.$ne;
      if ('$nin' in c) return !(c.$nin as unknown[]).includes(x);
      if ('$in' in c) return (c.$in as unknown[]).includes(x);
      if ('$gte' in c) return (x as Date) >= (c.$gte as Date);
    }
    return x === v;
  });
}
const fakeDb = {
  collection: (name: string) => ({
    createIndex: async () => 'ok',
    insertOne: async (d: Doc) => { if (name === 'api_usage') usage.push(d); return {}; },
    aggregate: (stages: Array<{ $match?: Doc }>) => ({
      toArray: async () => {
        if (name !== 'api_usage') return [];
        const total = usage.filter((r) => matches(r, stages[0].$match!)).reduce((n, r) => n + (r.pages_served as number), 0);
        return total ? [{ _id: null, total }] : [];
      },
    }),
    findOne: async (f: Doc) => {
      if (name === 'books') return books.find((b) => b.id === f.id) ?? null;
      if (name === 'pages') return pages.find((p) => p.book_id === f.book_id && p.page_number === f.page_number) ?? null;
      return null;
    },
    find: (f: Doc) => {
      const rows = name === 'pages' ? pages.filter((p) => p.book_id === f.book_id && inRange(p.page_number as number, f.page_number as never)) : [];
      const c = { project: () => c, sort: () => c, limit: () => c, toArray: async () => [...rows].sort((x, y) => (x.page_number as number) - (y.page_number as number)) };
      return c;
    },
  }),
};

const CALLER = vi.hoisted(() => ({ identity: { kind: 'anon' } as Record<string, unknown> }));
vi.mock('@/lib/api-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-auth')>()),
  withApiAuth: (h: (...a: unknown[]) => unknown) => Object.assign((req: unknown, ctx: unknown) => h(req, ctx, CALLER.identity), { handler: h }),
}));
vi.mock('@/lib/mongodb', () => ({ getDb: async () => fakeDb, getReadDb: async () => fakeDb, default: Promise.resolve({ db: () => fakeDb }) }));
vi.mock('@/lib/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/auth-helpers', () => ({ isInnerCircle: async () => false, withAuth: (h: unknown) => h, withAdminAuth: (h: unknown) => h }));
vi.mock('@/lib/bot-reads', () => ({ logBotRead: () => {} }));
vi.mock('@/lib/suspected-pool', () => ({ poolRefFor: async () => undefined }));
vi.mock('@/lib/mcp-usage', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/mcp-usage')>()), logMcpToolCall: vi.fn(), logMcpInitialize: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: (r: Request) => r.headers.get('x-forwarded-for') || 'unknown',
  peekRateLimit: () => ({ count: 0, limit: 60, remaining: 60, resetAt: 0 }),
  checkRateLimit: () => ({ allowed: true }),
}));
vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));

import { ANON_CEILING_MESSAGE, anonFulltextCeiling, anonFulltextCeilingReached } from '@/lib/api-budget';
import { resetAnonPagesCache } from '@/lib/api-usage';

const ENV = { ...process.env };
beforeEach(async () => {
  usage.length = 0;
  resetAnonPagesCache();
  CALLER.identity = { kind: 'anon' };
  process.env.ANON_FULLTEXT_DAILY_CEILING = '1000';
  delete process.env.MCP_ACCOUNT_SIGNIN;
  delete process.env.MCP_INPROCESS;
  delete process.env.METERED_READER;
  (await import('@/lib/mcp-inprocess')).clearInProcessCache();
});
afterEach(() => { process.env = { ...ENV }; });

/** Today's anonymous rows from `addresses` different addresses, `each` pages apiece (under any one address's 500). */
function spend(addresses: number, each: number) {
  for (let i = 0; i < addresses; i++) {
    usage.push({ ts: new Date(), identity_kind: 'anon', route: 'mcp:get_book_text', pages_served: each, ip_hash: `addr-${i}`, reservation: false });
  }
}

async function getBookText(args: Record<string, unknown>) {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-forwarded-for': '198.51.100.7' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_book_text', arguments: args } }),
  }));
  const j = await res.json() as { result?: { content: Array<{ type: string; text: string }> }; error?: unknown };
  expect(j.error).toBeUndefined();
  return JSON.parse(j.result!.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')) as { pages?: Array<{ page_number: number }>; anonymous_allowance_used_up?: string };
}
const numbers = (j: { pages?: Array<{ page_number: number }> }) => (j.pages ?? []).map((p) => p.page_number);

async function quote(page: number) {
  const { GET } = await import('@/app/api/books/[id]/quote/route');
  const { NextRequest } = await import('next/server');
  const req = new NextRequest(`https://sourcelibrary.org/api/books/g/quote?page=${page}`, { headers: { 'x-forwarded-for': '198.51.100.7' } });
  const res = await (GET as unknown as { handler: (r: unknown, c: unknown, i: unknown) => Promise<Response> }).handler(req, { params: Promise.resolve({ id: 'g' }) }, CALLER.identity);
  return { status: res.status, body: await res.json() as { error?: string } };
}

describe('the ceiling number', () => {
  it('is 20,000 by default, and 0 or unset means the default (as the Librarian ceiling)', () => {
    delete process.env.ANON_FULLTEXT_DAILY_CEILING;
    expect(anonFulltextCeiling()).toBe(20000);
    process.env.ANON_FULLTEXT_DAILY_CEILING = '0';
    expect(anonFulltextCeiling()).toBe(20000);
    process.env.ANON_FULLTEXT_DAILY_CEILING = '1000';
    expect(anonFulltextCeiling()).toBe(1000);
  });
});

describe('under the ceiling, nothing changes', () => {
  it('get_book_text returns the free sample (the MCP wall caps it), but no ceiling message', async () => {
    // The anonymous MCP sample wall (#2126) caps get_book_text to the free sample
    // regardless of the ceiling, so the ceiling's only effect here is the message:
    // under it there is none, at it (below) the pages are the same 10 but the
    // allowance line appears.
    spend(5, 100); // 500 of 1,000
    const out = await getBookText({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(out.anonymous_allowance_used_up).toBeUndefined();
  });

  it('get_quote on a page past the sample is quoted, not refused', async () => {
    spend(5, 100);
    expect((await quote(50)).status).not.toBe(429);
  });
});

describe('at the ceiling, an anonymous caller keeps the free sample only', () => {
  it('get_book_text: pages 1-10 of 100, and the message', async () => {
    spend(10, 100); // exactly 1,000
    const out = await getBookText({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(out.anonymous_allowance_used_up).toBe(ANON_CEILING_MESSAGE);
    expect(JSON.stringify(out)).not.toMatch(/claude mcp add|Install the MCP server/);
  });

  it('get_quote past the sample is withheld with the message; a page inside the sample is still quoted', async () => {
    spend(10, 100);
    const past = await quote(50);
    expect(past.status).toBe(429);
    expect(past.body.error).toBe(ANON_CEILING_MESSAGE);
    expect((await quote(5)).status).not.toBe(429);
  });

  it('the message says the shared allowance is used up, that signing in is free and continues, and has no exclamation mark', () => {
    expect(ANON_CEILING_MESSAGE).toMatch(/shared allowance/);
    expect(ANON_CEILING_MESSAGE).toMatch(/Signing in \(free\)/);
    expect(ANON_CEILING_MESSAGE).not.toContain('!');
  });
});

describe('many addresses, each under its own allowance, stop together', () => {
  it('ten addresses at 99 pages each (every one far under 500) are below 1,000; the tenth address taking one more reaches it', async () => {
    spend(10, 99); // 990
    expect(await anonFulltextCeilingReached({ kind: 'anon' })).toBe(false);
    spend(1, 10); // 1,000 across 11 addresses, none past 99
    resetAnonPagesCache();
    expect(await anonFulltextCeilingReached({ kind: 'anon' })).toBe(true);
    const out = await getBookText({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toHaveLength(10);
  });

  it('pages given back (a negative reservation row) and a dead call\'s hold do not count', async () => {
    spend(9, 100); // 900
    usage.push({ ts: new Date(), identity_kind: 'anon', route: 'books.text', pages_served: 100, reservation: true, ip_hash: 'x' });
    usage.push({ ts: new Date(), identity_kind: 'anon', route: 'books.text', pages_served: -100, reservation: true, ip_hash: 'x' });
    usage.push({ ts: new Date(Date.now() - 600_000), identity_kind: 'anon', route: 'books.text', pages_served: 500, reservation: true, ip_hash: 'y' });
    expect(await anonFulltextCeilingReached({ kind: 'anon' })).toBe(false);
  });

  it('signed-in and API-key rows are not anonymous pages', async () => {
    usage.push({ ts: new Date(), identity_kind: 'session', route: 'mcp:get_book_text', pages_served: 5000, user_id: 'u', ip_hash: 'z' });
    usage.push({ ts: new Date(), identity_kind: 'apikey', route: 'books.text', pages_served: 5000, api_key_id: 'k', ip_hash: 'z' });
    expect(await anonFulltextCeilingReached({ kind: 'anon' })).toBe(false);
  });
});

describe('at the ceiling, accounts and keys are untouched', () => {
  it('a signed-in caller reads the whole range', async () => {
    spend(10, 100);
    CALLER.identity = { kind: 'session', userId: 'user-42' };
    const out = await getBookText({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toHaveLength(50);
    expect(out.anonymous_allowance_used_up).toBeUndefined();
    expect(await anonFulltextCeilingReached({ kind: 'session', userId: 'user-42' })).toBe(false);
  });

  it('an API-key caller reads the whole range and quotes past the sample', async () => {
    spend(10, 100);
    CALLER.identity = { kind: 'apikey', apiKeyId: 'k1', apiKeyTier: 'full' };
    const out = await getBookText({ book_id: 'g', from: 1, to: 50, content: 'translation' });
    expect(numbers(out)).toHaveLength(50);
    expect((await quote(50)).status).not.toBe(429);
  });
});
