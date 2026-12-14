import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';

/**
 * A hidden book's hero mosaic is never written to storage (ops issue 31).
 *
 * The mosaic is forty of a book's page scans in one image. Once stored it is
 * served from a public address made from the book's id, outside every gate on
 * the route that built it. So when staff open a hidden book, the route hands
 * them the image and stores nothing; an open book is stored and redirected to,
 * as before.
 *
 * The real route runs here with real image composition. Only the database, the
 * session, the page-image fetch and the storage write are faked. The open-book
 * case is the positive control: the same pages DO reach storage, so the
 * hidden-book cases cannot pass because nothing was ever composed. Negative
 * control, run by hand when this was written: with the `if (seen.hidden)`
 * return removed from the route, both hidden-book cases go red (the file is
 * stored and the book record gets its address).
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

type Row = Record<string, unknown>;
const BOOKS: Row[] = [
  { id: 'book-hidden', slug: 'hidden-slug', visible: false },
  { id: 'book-open', slug: 'open-slug', visible: true },
];
const PAGE_COUNT = 12;
const pageUrl = (bookId: string, n: number) => `https://images.sourcelibrary.org/thumbnails/${bookId}/${n}.jpg`;
const PAGES: Row[] = BOOKS.flatMap((b) =>
  Array.from({ length: PAGE_COUNT }, (_, i) => ({ book_id: b.id, page_number: i + 1, image_thumb: pageUrl(b.id as string, i + 1) })),
);

const bookUpdates: Array<{ filter: Row; set: Row }> = [];
function collection(name: string) {
  const rows = name === 'books' ? BOOKS : name === 'pages' ? PAGES : [];
  const cursor = (found: Row[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ['sort', 'limit', 'skip', 'project']) c[m] = () => c;
    c.toArray = async () => found.map((r) => ({ ...r }));
    return c;
  };
  return {
    findOne: async (q: Row) => {
      const ids = ((q.$or as Row[]) ?? []).flatMap((o) => Object.values(o));
      const r = rows.find((row) => ids.includes(row.id) || ids.includes(row.slug));
      return r ? { ...r } : null;
    },
    find: (q: Row) => cursor(rows.filter((row) => row.book_id === q.book_id)),
    updateOne: async (filter: Row, update: { $set: Row }) => {
      if (name === 'books') bookUpdates.push({ filter, set: update.$set });
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
}
vi.mock('@/lib/mongodb', () => ({ getDb: async () => ({ collection }), getReadDb: async () => ({ collection }) }));

const stored: Array<{ key: string; bytes: number }> = [];
vi.mock('@/lib/storage', () => ({
  storagePut: vi.fn(async (key: string, body: Buffer) => {
    stored.push({ key, bytes: body.length });
    return { url: `https://images.sourcelibrary.org/${key}` };
  }),
}));

// Each page is a different flat colour, so the route's same-bytes check keeps all twelve.
const fetched: string[] = [];
vi.mock('@/lib/api-client/images', () => ({
  images: {
    fetchBuffer: vi.fn(async (url: string) => {
      fetched.push(url);
      const n = Number(/(\d+)\.jpg$/.exec(url)?.[1] ?? 0);
      return sharp({ create: { width: 200, height: 300, channels: 3, background: { r: n * 20, g: 255 - n * 20, b: 90 } } }).jpeg().toBuffer();
    }),
  },
}));

const CRON = { authorization: 'Bearer test-cron-secret' };

async function mosaic(id: string, headers: Record<string, string> = {}) {
  const { NextRequest } = await import('next/server');
  const { GET } = await import('@/app/api/books/[id]/hero-mosaic/route');
  return GET(new NextRequest(`https://sourcelibrary.org/api/books/${id}/hero-mosaic`, { headers }), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
  currentRole = null;
  stored.length = 0;
  fetched.length = 0;
  bookUpdates.length = 0;
});

describe('GET /api/books/[id]/hero-mosaic, storage', () => {
  it('stores an open book\'s mosaic under the book\'s id and redirects to it (positive control)', async () => {
    const res = await mosaic('book-open');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^https:\/\/images\.sourcelibrary\.org\/hero-mosaic\/book-open-v\d+\.avif$/);
    expect(stored).toHaveLength(1);
    expect(stored[0].key).toMatch(/^hero-mosaic\/book-open-v\d+\.avif$/);
    expect(stored[0].bytes).toBeGreaterThan(100);
    expect(fetched).toHaveLength(PAGE_COUNT);
    expect(bookUpdates).toHaveLength(1);
    expect(bookUpdates[0].set.hero_mosaic_url).toBe(res.headers.get('location'));
  });

  it('gives an editor a hidden book\'s mosaic as the image itself, and stores nothing', async () => {
    currentRole = 'editor';
    const res = await mosaic('book-hidden');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/avif');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('location')).toBeNull();
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect(meta.width).toBeGreaterThan(500); // a real grid of the twelve pages, not a placeholder
    expect(fetched).toHaveLength(PAGE_COUNT);
    expect(stored).toEqual([]);
    expect(bookUpdates).toEqual([]);
  });

  it('does the same for the pipeline', async () => {
    const res = await mosaic('book-hidden', CRON);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/avif');
    expect(stored).toEqual([]);
    expect(bookUpdates).toEqual([]);
  });

  it('still refuses a hidden book to an anonymous caller, before any page is fetched', async () => {
    const res = await mosaic('book-hidden');
    expect(res.status).toBe(404);
    expect(fetched).toEqual([]);
    expect(stored).toEqual([]);
  });
});
