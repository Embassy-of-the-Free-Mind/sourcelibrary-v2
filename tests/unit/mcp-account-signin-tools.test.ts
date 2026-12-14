import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// #1699 at the tool: with MCP_ACCOUNT_SIGNIN=1 an anonymous get_book_text asks
// /text for the sample and says how to read the rest; search and quotes are
// byte-for-byte what they were; a signed-in account reads the whole book. With
// the switch off, every answer is unchanged.

const CALLER = vi.hoisted(() => ({ identity: { kind: 'anon' } as Record<string, unknown> }));
vi.mock('@/lib/api-auth', () => ({
  withApiAuth: (h: (...a: unknown[]) => unknown) => (req: unknown) => h(req, {}, CALLER.identity),
}));
vi.mock('@/lib/mcp-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp-usage')>()),
  logMcpToolCall: vi.fn(),
  logMcpInitialize: vi.fn(),
}));
const { logApiUsage } = vi.hoisted(() => ({ logApiUsage: vi.fn() }));
vi.mock('@/lib/api-usage', () => ({ getPagesServedLast24h: vi.fn(async () => 0), logApiUsage }));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: (r: Request) => r.headers.get('x-forwarded-for') || 'unknown',
  peekRateLimit: () => ({ count: 0, limit: 60, remaining: 60, resetAt: 0 }),
}));

import { sampleMessage } from '@/lib/mcp-book-sample';

const routed: Array<{ route: string; url: string; identity: unknown }> = [];

vi.mock('@/app/api/books/[id]/quote/route', () => {
  const handler = async (req: Request, _ctx: unknown, identity?: unknown) => {
    routed.push({ route: 'quote', url: req.url, identity });
    return new Response(JSON.stringify({
      quote: { translation: 'Quoted.', page: 12, book_id: 'b1' },
      citation: { locator: 'p. 12', short_url: 'https://sourcelibrary.org/q/abc' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { GET: Object.assign(() => { throw new Error('gated'); }, { handler }) };
});
vi.mock('@/app/api/books/[id]/text/route', () => {
  const handler = async (req: Request, _ctx: unknown, identity?: unknown) => {
    routed.push({ route: 'text', url: req.url, identity });
    const u = new URL(req.url);
    const sample = u.searchParams.get('sample') === '1';
    const from = Number(u.searchParams.get('from') || 1);
    const to = Math.min(Number(u.searchParams.get('to') || 412), sample ? 10 : 412);
    const pages = [];
    for (let n = from; n <= to; n++) pages.push({ page_number: n, translation: `Page ${n}.` });
    if (u.searchParams.get('format') === 'plain') {
      const head = ['# Book', ...(sample ? ['# Free sample: pages 1–10 of 412'] : []), ''];
      return new Response([...head, ...pages.map((p) => `--- Page ${p.page_number} ---\n${p.translation}`)].join('\n'),
        { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    return new Response(JSON.stringify({
      book: { id: 'b1', slug: 'b1' }, total_pages: 412, pages_returned: pages.length, pages,
      ...(sample ? { bot_access: { truncated: true, pages_accessible: 10, pages_total: 412, full_access: 'Install' } } : {}),
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { GET: Object.assign(() => { throw new Error('gated'); }, { handler }) };
});

vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));

const ENV = { ...process.env };
beforeEach(async () => {
  routed.length = 0;
  logApiUsage.mockClear();
  CALLER.identity = { kind: 'anon' };
  delete process.env.MCP_ACCOUNT_SIGNIN;
  delete process.env.MCP_INPROCESS;
  (await import('@/lib/mcp-inprocess')).clearInProcessCache();
});
afterEach(() => { process.env = { ...ENV }; });

async function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-forwarded-for': '198.51.100.7' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  return res.json();
}
async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  const j = await rpc('tools/call', { name, arguments: args }) as { result: { content: Array<{ type: string; text: string }> } };
  return j.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
}
const textUrl = () => new URL(routed.filter((r) => r.route === 'text').at(-1)!.url);

describe('switch off: byte for byte as before', () => {
  it('get_book_text holds an anonymous caller to the sample, but leaves the answer unreshaped', async () => {
    const out = JSON.parse(await callTool('get_book_text', { book_id: 'b1', from: 1, to: 50 }));
    // The wall no longer waits for the switch (the trusted self-call served whole books);
    // the sign-in wording and `access: "sample"` still do.
    expect(textUrl().searchParams.get('sample')).toBe('1');
    expect(out.pages_returned).toBe(10);
    expect(out.access).toBeUndefined();
  });

  it('tools/list is TOOLS as is', async () => {
    const off = JSON.stringify(await rpc('tools/list', {}));
    process.env.MCP_ACCOUNT_SIGNIN = '1';
    const on = JSON.stringify(await rpc('tools/list', {}));
    expect(on).not.toBe(off);
    expect(off).not.toContain('WITHOUT AN ACCOUNT');
    expect(on).toContain('WITHOUT AN ACCOUNT');
  });
});

describe('switch on', () => {
  beforeEach(() => { process.env.MCP_ACCOUNT_SIGNIN = '1'; });

  it('anonymous get_quote is unchanged', async () => {
    const on = await callTool('get_quote', { book_id: 'b1', page: 12 });
    delete process.env.MCP_ACCOUNT_SIGNIN;
    const off = await callTool('get_quote', { book_id: 'b1', page: 12 });
    expect(on).toBe(off);
    expect(routed.every((r) => !new URL(r.url).searchParams.has('sample'))).toBe(true);
  });

  it('anonymous get_book_text returns the sample and the one line, as an ordinary result', async () => {
    const raw = await callTool('get_book_text', { book_id: 'b1', from: 1, to: 50 });
    const out = JSON.parse(raw);
    expect(textUrl().searchParams.get('sample')).toBe('1');
    expect(out.pages_returned).toBe(10);
    expect(out.access).toBe('sample');
    expect(out.truncated).toBe(true);
    expect(out.truncation_note).toContain('This is the free sample of this book (pages 1–10 of 412)');
    expect(out.truncation_note).toContain('https://sourcelibrary.org/auth/signin');
    expect(raw).not.toContain('from=11');
    expect(out.bot_access).toBeUndefined();
    expect(out.error).toBeUndefined();
  });

  it('anonymous plain get_book_text ends with the line', async () => {
    const out = await callTool('get_book_text', { book_id: 'b1', format: 'plain' });
    expect(out).toContain('--- Page 10 ---');
    expect(out).not.toContain('--- Page 11 ---');
    expect(out.trimEnd().endsWith(sampleMessage(10, 412))).toBe(true);
  });

  it('an assistant fetcher is anonymous too', async () => {
    CALLER.identity = { kind: 'anon', assistantFetcher: 'anthropic' };
    await callTool('get_book_text', { book_id: 'b1', from: 1, to: 50 });
    expect(textUrl().searchParams.get('sample')).toBe('1');
  });

  it('a signed-in account reads the whole range, charged to its own pool', async () => {
    CALLER.identity = { kind: 'session', userId: 'user-42' };
    const out = JSON.parse(await callTool('get_book_text', { book_id: 'b1', from: 1, to: 50 }));
    expect(textUrl().searchParams.get('sample')).toBeNull();
    expect(out.pages_returned).toBe(50);
    expect(out.access).toBeUndefined();
    expect(routed.at(-1)!.identity).toEqual({ kind: 'session', userId: 'user-42' });
    expect(logApiUsage).toHaveBeenCalledWith(expect.objectContaining({
      identity: { kind: 'session', userId: 'user-42' }, route: 'mcp:get_book_text', pagesServed: 50,
    }));
  });
});
