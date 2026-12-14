import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// /api/books/[id]/search asks the keyword page service for a LIVE book (#2049),
// and Atlas for everything else. The service holds only live books, and this
// route admits a hidden one for an editor, so a hidden book answered from the
// service would come back empty rather than wrong — the failure a caller cannot
// see. Fails if the service is asked for a book it does not hold, if a service
// failure loses the keyword leg instead of falling back, or if the served pages
// stop reaching the response.

const state = vi.hoisted(() => ({
  book: null as Record<string, unknown> | null,
  mode: 'serve' as 'off' | 'shadow' | 'serve',
  serveFails: false,
  aggregateCalls: 0,
  serveCalls: [] as Array<Record<string, unknown>>,
  logged: [] as Array<Record<string, unknown>>,
  /** The pages the service hands back; null = the two default pages. */
  served: null as Array<Record<string, unknown>> | null,
}));

const page = (n: number, text: string, score: number) => ({
  id: `p${n}`, book_id: 'bk', page_number: n, searchScore: score,
  translation: { data: text }, ocr: { data: '' },
  highlights: [{ path: 'translation.data', texts: [{ type: 'hit', value: 'mercury' }] }],
});
const ATLAS = [page(7, 'atlas found mercury here', 3)];
const SERVED = [page(12, 'the service found mercury', 9), page(30, 'mercury again', 4)];

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (name: string) => name === 'books'
      ? { findOne: async () => state.book }
      : {
        aggregate: () => { state.aggregateCalls++; return { toArray: async () => ATLAS }; },
        find: () => ({ limit: () => ({ toArray: async () => [] }), toArray: async () => [] }),
      },
  }),
}));
vi.mock('@/lib/keyword-search', () => ({
  keywordSearchMode: () => state.mode,
  serveKeywordPages: async (_db: unknown, params: Record<string, unknown>) => {
    state.serveCalls.push(params);
    if (state.serveFails) throw new Error('timeout after 1500 ms');
    const docs = state.served ?? SERVED;
    return {
      r: { main: docs.map((p) => ({ page_id: p.id, book_id: 'bk', page_number: p.page_number, score: p.searchScore, src: 'main' })), variants: [], counts: null, extra: [], ms: {} },
      docs,
      rollupDegraded: false,
    };
  },
}));
vi.mock('@/lib/semantic-search', () => ({ semanticPageSearchScoped: async () => [], lexicalPageSearchLang: async () => [] }));
vi.mock('@/lib/semantic-coverage', () => ({ semanticCoverage: async () => ({ status: 'full' }) }));
vi.mock('@/lib/search/name-variants', () => ({ expandPersonNames: async () => [] }));
vi.mock('@/lib/book-access', () => ({ isBookReadable: async () => true }));
vi.mock('@/lib/search-event-log', () => ({ logSearchEvent: (e: Record<string, unknown>) => state.logged.push(e) }));
// This test is about keyword-leg routing, not the sample wall, so it runs as a
// caller who sees the whole book; the anonymous free-sample clamp (#1470) is
// covered in inbook-search-anon-sample.test.ts.
vi.mock('@/lib/metered-gate', () => ({ isAnonymousCaller: async () => false }));

const LIVE = { id: 'bk', visible: true, pages_count: 40, pages_translated: 40 };

async function search(q = 'mercury') {
  const { GET } = await import('@/app/api/books/[id]/search/route');
  const res = await GET(new NextRequest(`https://sourcelibrary.org/api/books/bk/search?q=${encodeURIComponent(q)}`), { params: Promise.resolve({ id: 'bk' }) });
  return res.json() as Promise<{ results: Array<{ pageNumber: number; matches: Array<{ field: string; snippet: string }> }>; total: number; absent?: boolean }>;
}

beforeEach(() => {
  Object.assign(state, { book: LIVE, mode: 'serve', serveFails: false, aggregateCalls: 0, serveCalls: [], logged: [], served: null });
});

describe('within-book keyword leg: the service for a live book, Atlas otherwise (#2049)', () => {
  it('a live book is answered by the service, scoped to that one book, and Atlas is not asked', async () => {
    const body = await search();
    expect(state.serveCalls).toHaveLength(1);
    expect(state.serveCalls[0]).toMatchObject({ query: 'mercury', bookIds: ['bk'], rollup: null });
    expect(state.aggregateCalls).toBe(0);
    expect(body.results.map((r) => r.pageNumber)).toEqual([12, 30]);
    expect((state.logged[0].filters as Record<string, unknown>).keyword_lane).toBe('served');
  });

  it('a hidden book never reaches the service (it holds none), and Atlas answers', async () => {
    state.book = { ...LIVE, visible: false };
    const body = await search();
    expect(state.serveCalls).toHaveLength(0);
    expect(state.aggregateCalls).toBe(1);
    expect(body.results.map((r) => r.pageNumber)).toEqual([7]);
  });

  it.each([
    ['flagged hidden', { hidden: true }],
    ['with no pages', { pages_count: 0 }],
  ])('a book %s stays on Atlas', async (_label, patch) => {
    state.book = { ...LIVE, ...patch };
    await search();
    expect(state.serveCalls).toHaveLength(0);
    expect(state.aggregateCalls).toBe(1);
  });

  it('a service failure falls back to Atlas: the keyword leg is never lost', async () => {
    state.serveFails = true;
    const body = await search();
    expect(state.serveCalls).toHaveLength(1);
    expect(state.aggregateCalls).toBe(1);
    expect(body.results.map((r) => r.pageNumber)).toEqual([7]);
    expect((state.logged[0].filters as Record<string, unknown>).keyword_lane).toBe('fallback');
  });

  it('with the service off (shadow or unset), Atlas exactly as before', async () => {
    for (const mode of ['off', 'shadow'] as const) {
      state.mode = mode;
      await search();
    }
    expect(state.serveCalls).toHaveLength(0);
    expect(state.aggregateCalls).toBe(2);
    expect(state.logged.every((e) => !('keyword_lane' in (e.filters as Record<string, unknown>)))).toBe(true);
  });
});

// An English book's stored "translation" is a model's rewording of the English page and is
// never served (#7100). The service's pages carry one highlight, the translation's whenever
// the word is there, so every hit in an English book named withheld text and the page was
// dropped: on production, 26 November 2026, "atlantis" in New Atlantis listed nothing while
// 111 pages print it. Fails if a page whose TRANSCRIPTION prints the word is not listed, if
// it is quoted from the rewording, or if a hit only in the rewording comes back.
describe('an English book: the page is found in its transcription, not lost with the withheld rewording (#1117)', () => {
  const ENGLISH = { ...LIVE, language: 'English', translation_state: { english_original: true } };
  const leaf = (n: number, ocr: string, rewording: string, hit: string) => ({
    id: `p${n}`, book_id: 'bk', page_number: n, searchScore: 5,
    ocr: { data: `<language>english</language>\n${ocr}` },
    translation: { data: rewording },
    // What synthesizeHighlights makes for this page: the translation first.
    highlights: [{ path: 'translation.data', texts: [{ type: 'hit', value: hit }] }],
  });

  it('lists the page, quoting the transcription', async () => {
    state.book = ENGLISH;
    state.served = [leaf(9, 'We sailed from Peru, and came at length to the island of Atlantis, as we call it.', 'We set out from Peru and finally reached the island of Atlantis.', 'Atlantis')];
    const body = await search('atlantis');
    expect(body.results.map((r) => r.pageNumber)).toEqual([9]);
    expect(body.results[0].matches.every((m) => m.field === 'ocr')).toBe(true);
    expect(body.results[0].matches[0].snippet).toContain('came at length to the island of Atlantis');
    expect(body.absent).toBeUndefined();
  });

  it('a word only in the rewording is still not on the page', async () => {
    state.book = ENGLISH;
    state.served = [leaf(9, 'We sailed from Peru, and came at length to a great island.', 'We set out from Peru and finally reached Atlantis.', 'Atlantis')];
    const body = await search('atlantis');
    expect(body.results).toEqual([]);
  });

  it('a page found by another spelling of a name is quoted where the transcription prints that spelling', async () => {
    state.book = ENGLISH;
    state.served = [leaf(9, 'The furnace of Drebelius kept an even heat.', 'The furnace of Drebelius maintained a steady heat.', 'Drebelius')];
    const body = await search('Drebbel');
    expect(body.results.map((r) => r.pageNumber)).toEqual([9]);
    expect(body.results[0].matches[0].field).toBe('ocr');
    expect(body.results[0].matches[0].snippet).toContain('furnace of Drebelius kept');
  });

  it('a book in another language keeps its translation hit', async () => {
    state.book = { ...LIVE, language: 'Latin', translation_state: { english_original: false } };
    state.served = [{ ...leaf(9, 'Navigavimus e Peruvia ad insulam.', 'We sailed from Peru to the island of Atlantis.', 'Atlantis'), ocr: { data: '<language>latin</language>\nNavigavimus e Peruvia ad insulam.' } }];
    const body = await search('atlantis');
    expect(body.results.map((r) => r.pageNumber)).toEqual([9]);
    expect(body.results[0].matches[0].field).toBe('translation');
  });
});
