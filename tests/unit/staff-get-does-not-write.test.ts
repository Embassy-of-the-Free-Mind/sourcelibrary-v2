import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';

/**
 * A staff GET never writes (ops #31).
 *
 * Four staff routes wrote to the database on GET when a query flag was set
 * (`?fix=true` cleared OCR text; `?backfill=true`, `?update=true` and the
 * default of check-needs-split stored results). A browser sends a GET for any
 * link or image a page hands it, with the session cookie attached, so a write
 * behind a GET can be triggered by a page a signed-in admin merely opens. The
 * write now needs a POST. A fifth route, the streaming index build, ran model
 * work and stored the result on GET; it is POST only.
 *
 * The real route modules run as a signed-in admin over a database that
 * answers every read with one small book and counts every write. Each route
 * has the control that matters: the same flag on POST does write, so "no
 * writes on GET" is not a route that simply never reached its write.
 * Negative control, run by hand when this was written: with the routes at
 * their previous version, every "GET … writes nothing" case goes red.
 */

vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  ROLE_LEVEL: { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 },
  auth: vi.fn(async () => ({
    user: { id: 'u1', email: 'admin@example.com', role: 'admin' },
    expires: new Date(Date.now() + 3600_000).toISOString(),
  })),
}));

const writes: string[] = [];
const BOOK = { id: 'book-1', title: 'A book', pages_count: 20 };
const PAGE = { id: 'page-10', book_id: 'book-1', page_number: 10, photo: 'https://img.example/p10.jpg', crop: { xStart: 0, xEnd: 0.5 }, ocr: { data: 'text' } };

function collection(name: string) {
  const rows = name === 'books' ? [BOOK] : name === 'pages' ? [PAGE] : [];
  const cursor = (found: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ['project', 'sort', 'skip', 'limit']) c[m] = () => c;
    c.toArray = async () => found.map((r) => ({ ...(r as object) }));
    return c;
  };
  const write = (op: string) => async () => {
    writes.push(`${name}.${op}`);
    return { matchedCount: 1, modifiedCount: 1, insertedId: 'x' };
  };
  const asksForSplitPages = (q: Record<string, unknown> = {}) => 'crop' in q;
  return {
    find: () => cursor(rows),
    findOne: async () => (rows[0] ? { ...rows[0] } : null),
    // audit-ocr-prompts: three pages with OCR, one on the rich prompt, none stamped with a version.
    aggregate: () => cursor([{ total: 3, with_ocr: 3, rich_pages: 1, has_prompt_version: 0 }]),
    // "Does this book already have split pages?" No, so the checks carry on.
    countDocuments: async (q?: Record<string, unknown>) => (asksForSplitPages(q) ? 0 : 20),
    distinct: async (_field: string, q?: Record<string, unknown>) => (asksForSplitPages(q) ? [] : ['book-1']),
    updateOne: write('updateOne'),
    updateMany: write('updateMany'),
    bulkWrite: write('bulkWrite'),
    insertOne: write('insertOne'),
    deleteOne: write('deleteOne'),
    deleteMany: write('deleteMany'),
  };
}
vi.mock('@/lib/mongodb', () => {
  const db = { collection };
  return { getDb: async () => db, getReadDb: async () => db };
});

// A real image, twice as wide as tall: a two-page spread to both detectors.
let spread: Buffer;
vi.mock('@/lib/api-client', () => ({ images: { fetchBuffer: async () => spread } }));

beforeEach(async () => {
  writes.length = 0;
  vi.unstubAllEnvs();
  vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
  spread ??= await sharp({ create: { width: 400, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer();
});

type Handler = (req: Request, ctx: unknown) => Promise<Response>;
async function call(load: () => Promise<Record<string, unknown>>, method: 'GET' | 'POST', query: string) {
  const { NextRequest } = await import('next/server');
  const handler = (await load())[method] as Handler;
  const res = await handler(new NextRequest(`https://sourcelibrary.org/api/x${query}`, { method }), { params: Promise.resolve({ id: 'book-1' }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const FLAGGED: Array<{ name: string; flag: string; load: () => Promise<Record<string, unknown>> }> = [
  { name: '/api/admin/check-split-ocr', flag: '?fix=true', load: () => import('@/app/api/admin/check-split-ocr/route') },
  { name: '/api/admin/audit-ocr-prompts', flag: '?backfill=true', load: () => import('@/app/api/admin/audit-ocr-prompts/route') },
  { name: '/api/admin/aspect-ratio-audit', flag: '?update=true', load: () => import('@/app/api/admin/aspect-ratio-audit/route') },
];

describe.each(FLAGGED)('$name', ({ flag, load }) => {
  it(`GET ${flag} writes nothing`, async () => {
    const res = await call(load, 'GET', flag);
    expect(res.status).toBe(200);
    expect(writes).toEqual([]);
  });

  it(`POST ${flag} does the write`, async () => {
    const res = await call(load, 'POST', flag);
    expect(res.status).toBe(200);
    expect(writes.length).toBeGreaterThan(0);
  });

  it('POST without the flag writes nothing', async () => {
    const res = await call(load, 'POST', '');
    expect(res.status).toBe(200);
    expect(writes).toEqual([]);
  });
});

describe('/api/books/[id]/check-needs-split', () => {
  const load = () => import('@/app/api/books/[id]/check-needs-split/route');

  it('GET reports and writes nothing', async () => {
    const res = await call(load, 'GET', '');
    expect(res.status).toBe(200);
    expect(res.body.needs_splitting).toBe(true);
    expect(res.body.updated).toBe(false);
    expect(writes).toEqual([]);
  });

  it('POST stores the result on the book', async () => {
    const res = await call(load, 'POST', '');
    expect(res.body.updated).toBe(true);
    expect(writes).toEqual(['books.updateOne']);
  });

  it('POST ?dryRun=true writes nothing', async () => {
    const res = await call(load, 'POST', '?dryRun=true');
    expect(res.body.updated).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe('/api/books/[id]/index/stream', () => {
  it('has no GET handler: the build starts on POST only', async () => {
    const mod = (await import('@/app/api/books/[id]/index/stream/route')) as Record<string, unknown>;
    expect(mod.GET).toBeUndefined();
    expect(typeof mod.POST).toBe('function');
  });
});
