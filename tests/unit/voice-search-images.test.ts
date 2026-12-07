import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// v3#511: /api/embassy/voice-search hung for 60 s+ on any query CLIP had no
// gallery match for ("debasement", a nonsense word), so the voice Librarian's
// search tool timed out for readers. Two causes, one test each:
//
//  1. the route carried its own copy of the gallery search, which still fell
//     back to a multi-token lookahead $regex — an unindexed scan of ~200K rows.
//     The text Librarian had already moved to the $text index; the copy had not.
//  2. nothing bounded the picture search, so a slow one held the passages back.

type Filter = Record<string, unknown>;
const galleryFinds: Array<{ filter: Filter; maxTimeMS?: number }> = [];
let imageSearch: () => Promise<unknown> = async () => ({ images: [], clipUnavailable: false });

function cursor(rows: unknown[], record?: { maxTimeMS?: number }) {
  const c = {
    sort: () => c,
    limit: () => c,
    project: () => c,
    maxTimeMS: (ms: number) => { if (record) record.maxTimeMS = ms; return c; },
    toArray: async () => rows,
  };
  return c;
}

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => ({
    collection: (name: string) => ({
      find: (filter: Filter) => {
        if (name !== 'gallery_images') return cursor([]);
        const record: { filter: Filter; maxTimeMS?: number } = { filter };
        galleryFinds.push(record);
        return cursor([], record);
      },
    }),
  })),
}));

vi.mock('@/lib/tenant-search-scope', () => ({
  GLOBAL_SCOPE: { kind: 'global' },
  matchClip: vi.fn(async () => ({ rows: [] })),
}));

vi.mock('@/lib/search/librarian-search', () => ({
  hybridSearch: vi.fn(async () => ({
    passages: [{
      book_id: 'b1', bookTitle: 'De moneta', bookAuthor: 'Nicole Oresme', bookSlug: 'de-moneta',
      page_number: 12, text: 'On the debasement of coin.',
    }],
    books: [],
  })),
}));

vi.mock('@/lib/log-ai-usage', () => ({ logAiUsage: vi.fn() }));

beforeEach(() => {
  galleryFinds.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@/lib/embassy/image-search');
  vi.resetModules();
});

describe('gallery image search (shared by the text and voice Librarian)', () => {
  it('uses the $text index with a time limit, never a regex scan, when CLIP has no match', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('CLIP unreachable'); }));
    const { executeSearchImages } = await import('@/lib/embassy/image-search');

    const { images, clipUnavailable } = await executeSearchImages('debasement of coinage');

    expect(images).toEqual([]);
    expect(clipUnavailable).toBe(true);
    expect(galleryFinds).toHaveLength(1);
    const [{ filter, maxTimeMS }] = galleryFinds;
    expect(filter.$text).toEqual({ $search: 'debasement coinage' });
    expect(JSON.stringify(filter)).not.toContain('$regex');
    expect(maxTimeMS).toBeGreaterThan(0);
  });
});

describe('GET /api/embassy/voice-search', () => {
  it('answers with the passages when the picture search never returns', async () => {
    vi.doMock('@/lib/embassy/image-search', () => ({ executeSearchImages: () => imageSearch() }));
    imageSearch = () => new Promise(() => {});
    vi.useFakeTimers();
    const { GET } = await import('@/app/api/embassy/voice-search/route');

    const pending = GET(new NextRequest('https://sourcelibrary.org/api/embassy/voice-search?q=debasement&limit=3'));
    // Well inside the voice client's 13 s abort.
    await vi.advanceTimersByTimeAsync(6000);
    const body = await (await pending).json();

    expect(body.found).toBe(1);
    expect(body.sources[0]).toMatchObject({ title: 'De moneta', pageNumber: 12 });
    expect(body.images).toEqual([]);
  });

  it('shows the page scan for each picture found', async () => {
    vi.doMock('@/lib/embassy/image-search', () => ({ executeSearchImages: () => imageSearch() }));
    imageSearch = async () => ({
      clipUnavailable: false,
      images: [{
        id: 'p1-0', imageUrl: 'https://images.example/crop-thumb.jpg', pageImageUrl: 'https://images.example/page.jpg',
        description: 'A mint at work', bookTitle: 'De moneta', bookAuthor: 'Nicole Oresme', bookSlug: 'de-moneta', pageNumber: 3,
      }],
    });
    const { GET } = await import('@/app/api/embassy/voice-search/route');

    const res = await GET(new NextRequest('https://sourcelibrary.org/api/embassy/voice-search?q=mint'));
    const body = await res.json();

    expect(body.images).toEqual([expect.objectContaining({
      imageUrl: 'https://images.example/page.jpg', bookSlug: 'de-moneta', pageNumber: 3,
    })]);
  });
});
