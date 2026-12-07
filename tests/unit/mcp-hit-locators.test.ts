import { describe, it, expect, vi, beforeEach } from 'vitest';

// #569: two research agents, given only the public MCP server, cited scan numbers as
// page numbers or spent one get_quote per hit to learn the printed one (Kepler's
// Harmonices mundi: scan 330 is printed p. 203). A search hit now carries the same
// `locator` get_quote returns. This pins that the three passage tools hand it over,
// that the read stays bounded, and that a failed read is SAID, not left as a missing field.

vi.mock('@/lib/api-auth', () => ({ withApiAuth: (h: (...a: unknown[]) => unknown) => (req: unknown) => h(req, {}, { tier: 'anonymous' }) }));
vi.mock('@/lib/mcp-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp-usage')>()),
  logMcpToolCall: vi.fn(),
  logMcpInitialize: vi.fn(),
}));
vi.mock('@/lib/api-usage', () => ({ getPagesServedLast24h: vi.fn(async () => 0), logApiUsage: vi.fn() }));

const KEPLER = '697d9ca2e930671f09614566';
const KIRCHER = '6952dac977f38f6761bc6cb0';

const { state } = vi.hoisted(() => ({
  state: { pages: [] as Record<string, unknown>[], filters: [] as unknown[], mongoFails: false },
}));
type Branch = { book_id: string; page_number: { $in: number[] } };
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      find: (filter: { $or: Branch[] }) => {
        if (state.mongoFails) throw new Error('mongo down');
        state.filters.push(filter);
        const rows = state.pages.filter((p) => filter.$or.some((b) => b.book_id === p.book_id && b.page_number.$in.includes(p.page_number as number)));
        return { toArray: async () => rows };
      },
    }),
  }),
}));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const keywordRoute = async () => json({
  query: 'q', total: 3,
  results: [
    { book_id: KEPLER, title: 'Harmonices mundi', author: 'Kepler', language: 'Latin', page_number: 330, snippet: 'let us see whether', snippet_type: 'translation', slug: 'kepler' },
    { book_id: KEPLER, title: 'Harmonices mundi', author: 'Kepler', language: 'Latin', page_number: 321, snippet: 'no harmonic proportions', snippet_type: 'translation', slug: 'kepler' },
    { book_id: KIRCHER, title: 'Musurgia', author: 'Kircher', language: 'Latin', page_number: 12, snippet: 'the world is a temple', snippet_type: 'translation', slug: 'kircher' },
  ],
});
const semanticRoute = async () => json({
  query: 'q', diversity: 'author',
  results: [
    { book_id: KEPLER, book_title: 'Harmonices mundi', book_author: 'Kepler', book_language: 'Latin', page_number: 330, snippet: 'let us see whether', snippet_type: 'translation', score: 0.79, slug: 'kepler' },
    { book_id: KIRCHER, book_title: 'Musurgia', book_author: 'Kircher', book_language: 'Latin', page_number: 12, snippet: 'the world is a temple', snippet_type: 'translation', score: 0.78, slug: 'kircher' },
  ],
});
vi.mock('@/app/api/search/route', () => ({ GET: Object.assign(keywordRoute, { handler: keywordRoute }) }));
vi.mock('@/app/api/search/semantic/route', () => ({ GET: semanticRoute }));
const bookSearchRoute = async () => json({
  query: 'q', total: 2, returned: 2, filters: { book_id: KEPLER },
  results: [
    { pageNumber: 330, matches: [{ field: 'translation', snippet: 'let us see whether' }], score: 0.9, found_by: 'both' },
    { pageNumber: 5, matches: [{ field: 'ocr', snippet: 'privilegium' }], score: 0.4, found_by: 'keyword' },
  ],
});
vi.mock('@/app/api/books/[id]/search/route', () => ({ GET: bookSearchRoute }));

async function call(name: string, args: Record<string, unknown>) {
  const { POST } = await import('@/app/api/mcp/route');
  const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));
  const body = await res.json();
  return JSON.parse(body.result.content[0].text);
}

beforeEach(() => {
  state.mongoFails = false;
  state.filters = [];
  state.pages = [
    { book_id: KEPLER, page_number: 330, printed_page: { label: '203', numbering: 'arabic', rate: 1 } },
    { book_id: KEPLER, page_number: 321, printed_page: { label: '194', numbering: 'arabic', rate: 1 } },
    { book_id: KEPLER, page_number: 5 },
    { book_id: KIRCHER, page_number: 12, printed_page: { label: '3v', numbering: 'folio', rate: 1 } },
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (/\/books\/[^/]+\/search/.test(u)) return bookSearchRoute();
    return u.includes('/search/semantic') ? semanticRoute() : keywordRoute();
  }));
});

describe('search hits carry the page reference to cite (#569)', () => {
  for (const tool of ['search_translations', 'search_concept']) {
    it(`${tool}: printed page with the scan in brackets, in one bounded read`, async () => {
      const out = await call(tool, { query: 'harmony tested against observation' });
      const kepler = out.passages.find((p: { page: number }) => p.page === 330);
      expect(kepler).toMatchObject({ page: 330, printed_page: '203', locator: 'p. 203 [scan 330]' });
      // The locator sits beside the scan index it corrects.
      const keys = Object.keys(kepler);
      expect(keys.indexOf('locator')).toBe(keys.indexOf('page') + 1);
      expect(out.passages.find((p: { page: number }) => p.page === 12)).toMatchObject({ locator: 'fol. 3v [scan 12]', printed_page: '3v' });
      // One query for the whole answer, one branch per book, each bounded by book_id + page_number.
      expect(state.filters).toHaveLength(1);
      const branches = (state.filters[0] as { $or: Branch[] }).$or;
      expect(branches.map((b) => b.book_id).sort()).toEqual([KEPLER, KIRCHER].sort());
      for (const b of branches) expect(b.page_number.$in.length).toBeGreaterThan(0);
      expect(out.tip).toMatch(/SCAN index/);
      expect(out).not.toHaveProperty('locators_unavailable');
    });

    it(`${tool}: when the read fails the hits carry no locator and the answer says so`, async () => {
      state.mongoFails = true;
      const out = await call(tool, { query: 'harmony tested against observation' });
      expect(out.passages.length).toBeGreaterThan(0);
      for (const p of out.passages) expect(p).not.toHaveProperty('locator');
      expect(out.locators_unavailable).toBe(true);
      expect(out.locators_note).toMatch(/scan index, not a page to cite/);
    });
  }

  it('search_within_book: locators by the book id the route resolved, and a real shortlink for a slug', async () => {
    const out = await call('search_within_book', { book_id: 'the-harmony-of-the-world-kepler', query: 'whether in actual fact' });
    expect(out.results[0]).toMatchObject({ page: 330, printed_page: '203', locator: 'p. 203 [scan 330]' });
    // No printed number recorded: the scan, exactly as get_quote's citation.locator reads.
    expect(out.results[1]).toMatchObject({ page: 5, locator: 'p. 5' });
    expect(out.results[1]).not.toHaveProperty('printed_page');
    expect((state.filters[0] as { $or: Branch[] }).$or).toEqual([{ book_id: KEPLER, page_number: { $in: [330, 5] } }]);
    expect(out.results[0].short_url).toMatch(/^https:\/\/sourcelibrary\.org\/q\//);
  });
});

describe('loadHitLocators', () => {
  it('asks nothing for no hits, and skips a hit with no usable page', async () => {
    const { loadHitLocators } = await import('@/lib/search/page-locators');
    expect(await loadHitLocators([])).toEqual({ ok: true, locators: new Map() });
    expect((await loadHitLocators([{ bookId: '', page: 3 }, { bookId: KEPLER, page: NaN }])).locators.size).toBe(0);
    expect(state.filters).toHaveLength(0);
  });

  it('a hit whose page row is missing gets no locator: the scan is not offered as "no printed number"', async () => {
    const { loadHitLocators, locatorKey } = await import('@/lib/search/page-locators');
    const out = await loadHitLocators([{ bookId: KEPLER, page: 999 }, { bookId: KEPLER, page: 5 }]);
    expect(out.ok).toBe(true);
    expect(out.locators.has(locatorKey(KEPLER, 999))).toBe(false);
    // A row that WAS read and has no printed number: the scan, as get_quote says.
    expect(out.locators.get(locatorKey(KEPLER, 5))).toEqual({ locator: 'p. 5' });
  });
});
