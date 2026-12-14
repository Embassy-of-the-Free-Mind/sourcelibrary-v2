import { describe, it, expect, vi, beforeEach } from 'vitest';

// #4307: get_quote, get_quotes and get_book_text used to fetch
// https://sourcelibrary.org/api/books/<id>/{quote,text} with no identity, so
// the route's page budget charged ONE anonymous pool shared by every MCP user,
// and a keyed caller was refused once strangers had spent it. They now run the
// route body in-process as the caller. These tests pin that the caller's
// identity and IP reach the route, and that nothing goes over the wire.

vi.mock('@/lib/api-auth', () => ({ withApiAuth: (h: (...a: unknown[]) => unknown) => (req: unknown) => h(req, {}, IDENTITY) }));
vi.mock('@/lib/mcp-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp-usage')>()),
  logMcpToolCall: vi.fn(),
  logMcpInitialize: vi.fn(),
}));
vi.mock('@/lib/api-usage', () => ({
  getPagesServedLast24h: vi.fn(async () => 0), logApiUsage: vi.fn(),
  // The page reservation (#855) the MCP route now takes before a quote tool runs.
  SEPARATE_BUDGET_ROUTES: ['image', 'pages_api'], freeKeyHolder: () => null,
  writeReservationRow: vi.fn(async () => {}), writeApiUsage: vi.fn(async () => {}),
  markPagesRecorded: vi.fn(), pagesRecorded: () => false,
}));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: (r: Request) => r.headers.get('x-forwarded-for') || 'unknown',
  peekRateLimit: () => ({ count: 0, limit: 60, remaining: 60, resetAt: 0 }),
}));

const IDENTITY = { kind: 'apikey', apiKeyId: 'k1', userId: 'u1', apiKeyTier: 'free' } as const;
const CALLER_IP = '198.51.100.7';

const routed: Array<{ route: string; id: string; url: string; xff: string | null; identity: unknown }> = [];

const { makeHandler } = vi.hoisted(() => ({
  makeHandler: (routeName: string, body: (url: URL) => { status: number; text: string; type: string }) =>
    async (req: Request, ctx: { params: Promise<{ id: string }> }, identity?: unknown) => {
      routed.push({ route: routeName, id: (await ctx.params).id, url: req.url, xff: req.headers.get('x-forwarded-for'), identity: identity ?? null });
      const b = body(new URL(req.url));
      return new Response(b.text, { status: b.status, headers: { 'Content-Type': b.type } });
    },
}));

vi.mock('@/app/api/books/[id]/quote/route', () => {
  const handler = makeHandler('quote', (u) => u.searchParams.get('page') === '999'
    ? { status: 429, text: JSON.stringify({ error: 'Daily page budget reached' }), type: 'application/json' }
    : {
      status: 200,
      type: 'application/json',
      text: JSON.stringify({
        citation_link: 'https://sourcelibrary.org/q/abc',
        // Page 330 breaks off mid-sentence, and the reader's next leaf is scan 333 (331 and 332 are repeat captures).
        quote: { translation: u.searchParams.get('page') === '330' ? `${'The planets move in their orbits by a harmony that the ancients only guessed at. '.repeat(4)}And the swiftest of them all, when it is nearest to the sun, moves with a motion that` : `Page ${u.searchParams.get('page')} text.`, original: 'Textus.', page: Number(u.searchParams.get('page')), book_id: 'b1' },
        citation: { locator: `p. ${u.searchParams.get('page')}`, short_url: 'https://sourcelibrary.org/q/abc' },
        ...(u.searchParams.get('page') === '330' && u.searchParams.get('include_context') === 'true'
          ? { context: { next_page: 'is greater than the others.', next_page_citation: { page: 333, locator: 'p. 205', short_url: 'https://sourcelibrary.org/q/def' } } }
          : {}),
      }),
    });
  return { GET: Object.assign(() => { throw new Error('the gated route must not run in-process'); }, { handler }) };
});
vi.mock('@/app/api/books/[id]/text/route', () => {
  const handler = makeHandler('text', (u) => u.searchParams.get('format') === 'plain'
    ? { status: 200, text: '[Page 1]\nPlain text.', type: 'text/plain' }
    : { status: 200, text: JSON.stringify({ book_id: 'b1', pages_returned: 1, truncated: false, pages: [{ page: 1, text: 'One.' }] }), type: 'application/json' });
  return { GET: Object.assign(() => { throw new Error('the gated route must not run in-process'); }, { handler }) };
});

const fetched: string[] = [];
vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
  fetched.push(String(input));
  return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
}));

beforeEach(async () => {
  routed.length = 0;
  fetched.length = 0;
  delete process.env.MCP_INPROCESS;
  (await import('@/lib/mcp-inprocess')).clearInProcessCache();
});

async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-forwarded-for': CALLER_IP },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));
  return res.text();
}

const apiFetches = () => fetched.filter((u) => u.startsWith('https://sourcelibrary.org/api/books/'));

describe('text tools run in-process as the caller (#4307)', () => {
  it('get_quote reaches the quote route with the caller identity and IP, not over HTTP', async () => {
    const out = await callTool('get_quote', { book_id: 'b1', page: 12 });
    expect(out).toContain('Page 12 text.');
    expect(routed).toEqual([expect.objectContaining({ route: 'quote', id: 'b1', xff: CALLER_IP, identity: IDENTITY })]);
    expect(apiFetches()).toEqual([]);
  });

  it('get_quote does not guess the next leaf\'s number, and names it once the context holds it (v3#594)', async () => {
    const alone = JSON.stringify(JSON.parse(await callTool('get_quote', { book_id: 'b1', page: 330 })));
    expect(alone).toContain('continues on the next leaf');
    expect(alone).not.toContain('p.331');
    const withContext = JSON.stringify(JSON.parse(await callTool('get_quote', { book_id: 'b1', page: 330, context: true })));
    expect(withContext).toContain('continues on p.333 (context.next_page)');
    expect(withContext).not.toContain('p.331');
  });

  it('get_quotes sends every page in-process as the caller', async () => {
    await callTool('get_quotes', { book_id: 'b1', pages: [3, 4] });
    expect(routed.map((r) => [r.route, new URL(r.url).searchParams.get('page'), r.identity])).toEqual([
      ['quote', '3', IDENTITY],
      ['quote', '4', IDENTITY],
    ]);
    expect(apiFetches()).toEqual([]);
  });

  it('get_book_text json and plain both run in-process as the caller', async () => {
    await callTool('get_book_text', { book_id: 'b1', from: 1, to: 1 });
    const plain = await callTool('get_book_text', { book_id: 'b1', from: 1, to: 1, format: 'plain' });
    expect(plain).toContain('Plain text.');
    expect(routed.map((r) => [r.route, r.identity])).toEqual([['text', IDENTITY], ['text', IDENTITY]]);
    expect(apiFetches()).toEqual([]);
  });

  it('a 429 from the route still classifies as rate_limited', async () => {
    const out = await callTool('get_quote', { book_id: 'b1', page: 999 });
    expect(out).toContain('rate_limited');
  });

  it('MCP_INPROCESS=0 sends the quote back over HTTP', async () => {
    process.env.MCP_INPROCESS = '0';
    await callTool('get_quote', { book_id: 'b1', page: 5 });
    expect(routed).toEqual([]);
    expect(apiFetches()).toEqual([expect.stringContaining('/api/books/b1/quote?page=5')]);
  });
});

// #828: a key limited to collections is checked by the route body, as that caller.
describe('a key limited to collections never shares a call (#828)', () => {
  const SCOPED = { kind: 'apikey', apiKeyId: 'k2', userId: 'u2', apiKeyTier: 'domain', apiKeyCollections: ['stoicism'] } as const;
  const params = () => new URLSearchParams({ from: '1', to: '1' });

  it('a scoped key and another caller asking for the same URL at once each reach the route', async () => {
    const { mcpApiGetText } = await import('@/lib/mcp-inprocess');
    await Promise.all([
      mcpApiGetText('/books/b1/text', params(), { identity: IDENTITY, ip: CALLER_IP }),
      mcpApiGetText('/books/b1/text', params(), { identity: SCOPED, ip: CALLER_IP }),
      mcpApiGetText('/books/b1/text', params(), { identity: IDENTITY, ip: CALLER_IP }),
    ]);
    // The two unscoped calls share one run; the scoped key gets its own, as itself.
    expect(routed.map((r) => r.identity)).toEqual(expect.arrayContaining([IDENTITY, SCOPED]));
    expect(routed).toHaveLength(2);
  });

  it('with the in-process path switched off, the text routes refuse a scoped key instead of serving it unchecked over HTTP', async () => {
    process.env.MCP_INPROCESS = '0';
    const { mcpApiGetText } = await import('@/lib/mcp-inprocess');
    for (const path of ['/books/b1/text', '/books/b1/quote']) {
      await expect(mcpApiGetText(path, params(), { identity: SCOPED, ip: CALLER_IP })).rejects.toThrow(/API 403: .*out_of_scope/);
    }
    expect(apiFetches()).toEqual([]);
    // An unscoped caller still goes over HTTP, as before.
    await mcpApiGetText('/books/b1/text', params(), { identity: IDENTITY, ip: CALLER_IP });
    expect(apiFetches()).toHaveLength(1);
  });
});
