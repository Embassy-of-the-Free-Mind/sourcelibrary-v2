import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// #594: a hidden repeat capture came back as a search hit. Kepler, Harmonices
// mundi (697d9ca2e930671f09614566): scans 331-332 are a second capture of
// 329-330 (`repeat_of`), the reader hides them, and search_within_book
// returned scan 332 (semantic lane, 0.66) beside scan 330 (keyword lane) for
// "Perihelion of Mercury" on 2026-11-20. Fails if a repeat is served under its
// own scan number, if the kept leaf is served twice, or if the words of the
// hidden capture are served as the kept leaf's snippet.

const BOOK = '697d9ca2e930671f09614566';
const KEPT_330 = '697df340c776463d9d7c721b';
const REPEAT_332 = '697df3be10b870c33cafd79e';

const PAGES = [
  { id: '697df340c776463d9d7c721a', book_id: BOOK, page_number: 329, page_type: 'text', translation: { data: 'Kepler argues that the heavens follow the laws of harmony.' }, ocr: { data: '202 HARMONICIS LIB. V.' } },
  { id: KEPT_330, book_id: BOOK, page_number: 330, page_type: 'text', translation: { data: 'Second, by continuous doubling or contrary halving of the motions, we shall reduce everything within the system of a single Octave, because of the Identical-sounding nature of all octaves. Perihelion of Mercury, seventh sub-double.' }, ocr: { data: '203 HARMONICIS LIB. V. CAPVT V.' } },
  { id: '697df3be10b870c33cafd79d', book_id: BOOK, page_number: 331, page_type: 'text', repeat_of: '697df340c776463d9d7c721a', translation: { data: 'Kepler argues the heavens keep the laws of harmony.' }, ocr: { data: '202 HARMONICIS LIB. V.' } },
  { id: REPEAT_332, book_id: BOOK, page_number: 332, page_type: 'text', repeat_of: KEPT_330, translation: { data: 'Second, by continuous doubling or contrary halving of the motions, we shall reduce everything within the system of a single Octave, because of the "identity of sound" of all Octaves.' }, ocr: { data: '203 HARMONICIS LIB. V. CAPVT V.' } },
];

const state = vi.hoisted(() => ({ keyword: [] as any[], semantic: [] as any[], conceptEnglish: [] as any[] }));

function cursor(rows: any[]) {
  const c: any = { project: () => c, limit: () => c, sort: () => c, maxTimeMS: () => c, toArray: async () => rows };
  return c;
}
const byIds = (filter: any) => PAGES.filter((p) => filter?.id?.$in?.includes(p.id));
// The tenant route reads its hits by regex over the book's pages.
const byRegex = (filter: any) => PAGES.filter((p) => filter.book_id === p.book_id
  && (filter.$or as any[]).some((c) => { const [path, { $regex }] = Object.entries(c)[0] as [string, any]; return $regex.test(path === 'ocr.data' ? p.ocr.data : p.translation.data); }));
const db = {
  collection: (name: string) => name === 'books'
    ? {
      findOne: async () => ({ id: BOOK, visible: true, pages_translated: 400 }),
      find: (filter: any) => cursor((filter?.id?.$in ?? []).map((id: string) => ({ id, slug: 'kepler', visible: true, pages_count: 400 }))),
    }
    : { aggregate: () => cursor(state.keyword), find: (filter: any) => cursor(filter?.$or ? byRegex(filter) : byIds(filter)) },
};

vi.mock('@/lib/mongodb', () => ({ getDb: async () => db }));
vi.mock('@/lib/atlas-search', () => ({ buildPageSearchStage: () => ({ $search: {} }), NON_CONTENT_PAGE_TYPES: [] }));
vi.mock('@/lib/search/name-variants', () => ({ expandPersonNames: async () => [] }));
vi.mock('@/lib/semantic-search', () => ({
  semanticPageSearchScoped: async () => state.semantic,
  lexicalPageSearchLang: async () => [],
  getQueryEmbedding: async () => [0],
  semanticPageSearchGlobal: async () => state.conceptEnglish,
  semanticConceptSearch: async () => [],
  semanticPageSearchUntranslated: async () => ({ rows: [], state: 'off' }),
}));
vi.mock('@/lib/search/diversity-facets', () => ({
  loadBookFacets: async (ids: string[]) => ({ ok: true, facets: new Map(ids.map((id) => [id, { live: true, slug: 'kepler' }])) }),
}));
vi.mock('@/lib/tenant-context', () => ({ getTenantContextFromRequest: () => ({}), resolveTenantId: async () => 'bph' }));
vi.mock('@/lib/book-access', () => ({ isBookReadable: async () => true }));
vi.mock('@/lib/search-event-log', () => ({ logSearchEvent: () => {} }));
// Repeat-capture leaf resolution is about which page is served, not the sample
// wall, so the apex cases here run as a caller who sees the whole book; the
// anonymous free-sample clamp (#1470) is covered in inbook-search-anon-sample.test.ts.
vi.mock('@/lib/metered-gate', () => ({ isAnonymousCaller: async () => false }));
vi.mock('@/lib/semantic-coverage', () => ({ semanticCoverage: async () => ({ status: 'full' }) }));

async function search(q: string) {
  const { GET } = await import('@/app/api/books/[id]/search/route');
  const res = await GET(new NextRequest(`http://localhost/api/books/${BOOK}/search?q=${encodeURIComponent(q)}`), { params: Promise.resolve({ id: BOOK }) });
  return res.json();
}

const atlasDoc = (p: (typeof PAGES)[number], hit: string, searchScore: number) => ({
  id: p.id, book_id: BOOK, page_number: p.page_number, repeat_of: (p as { repeat_of?: string }).repeat_of,
  translation: p.translation, ocr: p.ocr, searchScore,
  highlights: [{ path: 'translation.data', texts: [{ type: 'hit', value: hit }] }],
});
const vectorRow = (p: (typeof PAGES)[number], score: number) => ({
  page_id: p.id, book_id: BOOK, page_number: p.page_number, score,
  snippet: p.translation.data, snippet_type: 'translation',
  book_title: 'Harmonices mundi', book_author: 'Kepler', book_language: 'Latin', book_year: 1619,
});

beforeEach(() => { state.keyword = []; state.semantic = []; state.conceptEnglish = []; });

// A translator's note in the kept leaf (#638): its words are never served as the page's.
const NOTE = '<note>Kepler means the seventh halving of the period.</note>';
const KEPT_TEXT = PAGES[1].translation.data;
const withNote = () => { PAGES[1].translation.data = `${KEPT_TEXT} ${NOTE}`; };
afterEach(() => { PAGES[1].translation.data = KEPT_TEXT; });

describe('search_within_book: a hidden repeat capture answers as the kept leaf (#594)', () => {
  it('the production case: scan 332 by meaning, scan 330 by keyword, served as scan 330 once', async () => {
    state.keyword = [atlasDoc(PAGES[1], 'Perihelion', 10)];
    state.semantic = [vectorRow(PAGES[3], 0.66)];
    const body = await search('Perihelion of Mercury');
    expect(body.results.map((r: any) => r.pageNumber)).toEqual([330]);
    expect(body.results[0].pageId).toBe(KEPT_330);
    expect(body.results[0].found_by).toBe('both');
    expect(body.results[0].similarity).toBe(0.66);
    expect(JSON.stringify(body)).not.toContain(REPEAT_332);
  });

  it('a repeat found by meaning alone comes back as the kept leaf, with the kept leaf\'s words', async () => {
    state.semantic = [vectorRow(PAGES[3], 0.66)];
    const body = await search('harmony of the octave');
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ pageNumber: 330, pageId: KEPT_330, found_by: 'semantic' });
    const snippet = body.results[0].matches[0].snippet as string;
    expect(snippet).toContain('Identical-sounding');
    expect(snippet).not.toContain('identity of sound');
  });

  it('words printed only on the hidden capture still find the kept leaf, never the repeat', async () => {
    state.keyword = [atlasDoc(PAGES[3], 'identity', 8)];
    const body = await search('identity of sound');
    expect(body.results.map((r: any) => [r.pageNumber, r.pageId])).toEqual([[330, KEPT_330]]);
    // The snippet is cut from scan 330's own text, which does not print those words.
    expect(body.results[0].matches[0].snippet).not.toContain('identity of sound');
    expect(body.results[0].matches[0].snippet).toContain('continuous doubling');
  });

  it('a repeat ranked above its keeper lends it the rank, and the keeper is served once', async () => {
    state.keyword = [atlasDoc(PAGES[3], 'Octave', 20), atlasDoc(PAGES[0], 'harmony', 15), atlasDoc(PAGES[1], 'Octave', 5)];
    const body = await search('Octave');
    expect(body.results.map((r: any) => r.pageNumber)).toEqual([330, 329]);
  });
});

describe('search_concept: a hidden repeat capture answers as the kept leaf (#594)', () => {
  it('scan 332 becomes scan 330, with scan 330\'s English, and is not doubled', async () => {
    const { conceptPageSearch } = await import('@/lib/search/concept-search');
    state.conceptEnglish = [vectorRow(PAGES[3], 0.66), vectorRow(PAGES[1], 0.65), vectorRow(PAGES[0], 0.6)];
    const out = await conceptPageSearch('harmony of the octave', 10, { scope: { kind: 'global' }, diversity: 'off' } as any);
    expect(out.rows.map((r) => [r.page_number, r.page_id])).toEqual([[330, KEPT_330], [329, PAGES[0].id]]);
    expect(out.rows[0].snippet).toContain('Identical-sounding');
  });
});

describe('a translator\'s note in the kept leaf is not served as its words (#594, #638)', () => {
  it('search_within_book, a repeat found by meaning', async () => {
    withNote();
    state.semantic = [vectorRow(PAGES[3], 0.66)];
    const body = await search('harmony of the octave');
    expect(body.results[0]).toMatchObject({ pageNumber: 330, pageId: KEPT_330 });
    expect(JSON.stringify(body.results[0].matches)).not.toContain('seventh halving');
    expect(JSON.stringify(body.results[0].matches)).not.toContain('<note');
  });

  it('search_concept', async () => {
    withNote();
    const { conceptPageSearch } = await import('@/lib/search/concept-search');
    state.conceptEnglish = [vectorRow(PAGES[3], 0.66)];
    const out = await conceptPageSearch('harmony of the octave', 10, { scope: { kind: 'global' }, diversity: 'off' } as any);
    expect(out.rows[0].page_id).toBe(KEPT_330);
    expect(out.rows[0].snippet).not.toContain('seventh halving');
  });

  it('tenant book search: words only on the hidden capture, the kept leaf\'s opening stands in', async () => {
    withNote();
    const { GET } = await import('@/app/api/[tenant]/books/[id]/search/route');
    const res = await GET(new NextRequest(`http://localhost/api/bph/books/${BOOK}/search?q=identity%20of%20sound`), { params: Promise.resolve({ tenant: 'bph', id: BOOK }) });
    const body = await res.json();
    expect(body.results.map((r: any) => [r.pageNumber, r.pageId])).toEqual([[330, KEPT_330]]);
    const words = JSON.stringify(body.results[0].matches);
    expect(words).toContain('continuous doubling');
    expect(words).not.toContain('identity of sound');
    expect(words).not.toContain('seventh halving');
  });
});

describe('foldRepeatHits / loadRepeatKeepers', () => {
  it('reads nothing when no hit is a repeat', async () => {
    const { loadRepeatKeepers } = await import('@/lib/search/repeat-capture-hits');
    const find = vi.fn(async () => []);
    expect((await loadRepeatKeepers(find, [PAGES[0], PAGES[1]])).size).toBe(0);
    expect(find).not.toHaveBeenCalled();
  });

  it('a repeat whose keeper is missing stays a hit (the reader renders it at its own URL)', async () => {
    const { loadRepeatKeepers } = await import('@/lib/search/repeat-capture-hits');
    const orphan = { ...PAGES[3], repeat_of: 'gone' };
    expect((await loadRepeatKeepers(async () => [], [orphan])).size).toBe(0);
  });
});
