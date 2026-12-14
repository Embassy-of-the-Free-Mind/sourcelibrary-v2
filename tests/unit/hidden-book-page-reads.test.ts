import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The pages API follows the hidden-book gate (ops #31).
 *
 * `/api/books/[id]/pages`, `/text`, `/quote` and the rest refuse a book an
 * editor hid (`visible: false`), but the routes that serve a page by its own id
 * did not look at the book at all: `/api/pages/[id]`, `/api/pages/batch`, their
 * `/api/[tenant]/…` twins, the hero mosaic and the gallery crop. Anyone holding
 * a page id could read a hidden book's text.
 *
 * These drive the real route modules over a small in-memory database. The
 * refusal cases are the point; each has a control on an open book, so a route
 * that refuses everything does not pass. Negative control, run by hand when
 * this was written: with the `withoutHiddenBookPages` call removed from a
 * route, its "refuses" case goes red (the page comes back).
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

const BOOKS = [
  { id: 'book-hidden', slug: 'hidden-slug', visible: false },
  { id: 'book-open', slug: 'open-slug', visible: true },
  { id: 'book-legacy', slug: 'legacy-slug' }, // never promoted: not hidden, by the gate's own rule
];
const PAGES = [
  { id: 'page-hidden', book_id: 'book-hidden', tenantId: 'room', page_number: 1, ocr: { data: 'hidden text' }, detected_images: [{ bbox: { x: 0, y: 0, width: 1, height: 1 } }] },
  { id: 'page-open', book_id: 'book-open', tenantId: 'room', page_number: 1, ocr: { data: 'open text' }, detected_images: [{ bbox: { x: 0, y: 0, width: 1, height: 1 } }] },
  { id: 'page-legacy', book_id: 'book-legacy', tenantId: 'room', page_number: 1, ocr: { data: 'legacy text' } },
];

type Row = Record<string, unknown>;
/** Just enough of a Mongo matcher for the queries these routes make. */
function matches(row: Row, q: Row): boolean {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return (v as Row[]).some((sub) => matches(row, sub));
    if (v && typeof v === 'object' && '$in' in (v as Row)) return ((v as Row).$in as unknown[]).includes(row[k] ?? null);
    if (v && typeof v === 'object') return true; // operators these tests do not depend on
    return row[k] === v;
  });
}
function collection(rows: Row[]) {
  const cursor = (found: Row[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ['sort', 'limit', 'skip', 'project']) c[m] = () => c;
    c.toArray = async () => found.map((r) => ({ ...r }));
    return c;
  };
  return {
    findOne: async (q: Row = {}) => {
      const r = rows.find((row) => matches(row, q));
      return r ? { ...r } : null;
    },
    find: (q: Row = {}) => cursor(rows.filter((row) => matches(row, q))),
    aggregate: () => cursor([]),
    countDocuments: async () => 0,
    updateOne: async () => ({ matchedCount: 0, modifiedCount: 0 }),
    insertOne: async () => ({ insertedId: 'x' }),
    createIndex: async () => {
      throw new Error('no index in tests');
    },
  };
}
const fakeDb = {
  collection: (name: string) => collection(name === 'books' ? BOOKS : name === 'pages' ? PAGES : []),
};
vi.mock('@/lib/mongodb', () => ({ getDb: async () => fakeDb, getReadDb: async () => fakeDb }));
vi.mock('@/lib/tenant-context', () => ({
  getTenantContextFromRequest: () => ({ id: undefined }),
  tenantExemptsReaderGate: () => false,
  resolveTenantId: async () => 'room',
}));
// What happens to a page AFTER the gate is not under test: let it through unchanged.
vi.mock('@/lib/tenant-page-scope', () => ({ findUntaggedPagesOfTenantBooks: async () => [] }));
vi.mock('@/lib/partner-access', () => ({ isScriptOnPartnerPages: async () => false, SURFACE_REFUSED_RESPONSE: 'refused' }));
vi.mock('@/lib/pages-api-meter', () => ({
  checkPagesApiBudget: async () => null,
  recordPagesApi: () => undefined,
  pagesWithText: () => 0,
  pagesApiOverBudgetBody: () => ({}),
}));
vi.mock('@/lib/metered-gate', () => ({ gatePagesForRequest: async (_db: unknown, _req: unknown, pages: unknown[]) => pages }));
vi.mock('@/lib/english-original-text', () => ({ serveEnglishOriginalPages: async (_db: unknown, pages: unknown[]) => pages }));
vi.mock('@/lib/reader-text-layer', () => ({
  takeReaderTextLayers: async (_db: unknown, pages: unknown[]) => ({ pages, layers: new Map() }),
  applyReaderTextLayer: (page: unknown) => page,
}));
vi.mock('@/lib/suspected-pool', () => ({ poolRefFor: async () => null }));
vi.mock('@/lib/hunt-payloads', () => ({ primeHuntPayloads: async () => undefined }));
vi.mock('@/lib/provenance', () => ({ markPageForReader: (page: unknown) => page, stripProvenanceMarks: (s: string) => s }));
vi.mock('@/lib/free-preview', () => ({ meteredReaderEnabled: () => false }));

const CRON = { authorization: 'Bearer test-cron-secret' };

async function getPage(mod: Promise<Record<string, unknown>>, id: string, headers: Record<string, string> = {}) {
  const { NextRequest } = await import('next/server');
  const GET = (await mod).GET as (req: Request, ctx: unknown) => Promise<Response>;
  return GET(new NextRequest(`https://sourcelibrary.org/api/pages/${id}`, { headers }), { params: Promise.resolve({ id, tenant: 'room' }) });
}
async function postBatch(mod: Promise<Record<string, unknown>>, ids: string[], headers: Record<string, string> = {}) {
  const { NextRequest } = await import('next/server');
  const POST = (await mod).POST as (req: Request, ctx: unknown) => Promise<Response>;
  const res = await POST(
    new NextRequest('https://sourcelibrary.org/api/pages/batch', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ ids }) }),
    { params: Promise.resolve({ tenant: 'room' }) },
  );
  const body = (await res.json()) as { pages?: Array<{ id: string }> };
  return { status: res.status, ids: (body.pages ?? []).map((p) => p.id).sort() };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  vi.stubEnv('PLATFORM_ADMIN_EMAILS', '');
  currentRole = null;
});

describe('withoutHiddenBookPages', () => {
  it('drops a hidden book\'s pages for an outsider and keeps the rest', async () => {
    const { withoutHiddenBookPages } = await import('@/lib/book-access');
    const kept = await withoutHiddenBookPages(fakeDb as never, PAGES, new Request('https://sourcelibrary.org/'));
    expect(kept.map((p) => p.id)).toEqual(['page-open', 'page-legacy']);
  });

  it('keeps them for the pipeline and for an editor', async () => {
    const { withoutHiddenBookPages } = await import('@/lib/book-access');
    expect(await withoutHiddenBookPages(fakeDb as never, PAGES, new Request('https://sourcelibrary.org/', { headers: CRON }))).toHaveLength(3);
    currentRole = 'editor';
    expect(await withoutHiddenBookPages(fakeDb as never, PAGES, new Request('https://sourcelibrary.org/'))).toHaveLength(3);
  });

  it('does not ask who the caller is when no page belongs to a hidden book', async () => {
    const { withoutHiddenBookPages } = await import('@/lib/book-access');
    const { auth } = await import('@/lib/auth');
    vi.mocked(auth).mockClear();
    const open = PAGES.filter((p) => p.book_id !== 'book-hidden');
    expect(await withoutHiddenBookPages(fakeDb as never, open, new Request('https://sourcelibrary.org/'))).toBe(open);
    expect(auth).not.toHaveBeenCalled();
  });
});

const SINGLE: Array<[string, () => Promise<Record<string, unknown>>]> = [
  ['GET /api/pages/[id]', () => import('@/app/api/pages/[id]/route')],
  ['GET /api/[tenant]/pages/[id]', () => import('@/app/api/[tenant]/pages/[id]/route')],
];
describe.each(SINGLE)('%s', (_name, load) => {
  it('refuses a hidden book\'s page to an anonymous caller and to a signed-in reader', async () => {
    expect((await getPage(load(), 'page-hidden')).status).toBe(404);
    currentRole = 'reader';
    expect((await getPage(load(), 'page-hidden')).status).toBe(404);
  });

  it('serves an open book\'s page, and a never-promoted book\'s page', async () => {
    for (const id of ['page-open', 'page-legacy']) {
      const res = await getPage(load(), id);
      expect(res.status, id).toBe(200);
      expect(((await res.json()) as { id: string }).id).toBe(id);
    }
  });

  it('serves the hidden page to the pipeline and to an editor', async () => {
    expect((await getPage(load(), 'page-hidden', CRON)).status).toBe(200);
    currentRole = 'editor';
    expect((await getPage(load(), 'page-hidden')).status).toBe(200);
  });
});

const BATCH: Array<[string, () => Promise<Record<string, unknown>>]> = [
  ['POST /api/pages/batch', () => import('@/app/api/pages/batch/route')],
  ['POST /api/[tenant]/pages/batch', () => import('@/app/api/[tenant]/pages/batch/route')],
];
describe.each(BATCH)('%s', (_name, load) => {
  const ALL = ['page-hidden', 'page-open', 'page-legacy'];

  it('leaves a hidden book\'s pages out for an anonymous caller', async () => {
    expect(await postBatch(load(), ALL)).toEqual({ status: 200, ids: ['page-legacy', 'page-open'] });
  });

  it('returns them all to the pipeline', async () => {
    expect(await postBatch(load(), ALL, CRON)).toEqual({ status: 200, ids: ['page-hidden', 'page-legacy', 'page-open'] });
  });
});

describe('GET /api/books/[id]/hero-mosaic', () => {
  async function mosaic(id: string, headers: Record<string, string> = {}) {
    const { NextRequest } = await import('next/server');
    const { GET } = await import('@/app/api/books/[id]/hero-mosaic/route');
    return GET(new NextRequest(`https://sourcelibrary.org/api/books/${id}/hero-mosaic`, { headers }), { params: Promise.resolve({ id }) });
  }

  it('refuses a hidden book, by id and by slug, without a public cache header', async () => {
    for (const id of ['book-hidden', 'hidden-slug']) {
      const res = await mosaic(id);
      expect(res.status, id).toBe(404);
      expect(await res.json()).toEqual({ error: 'Book not found' });
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
  });

  it('gets past the gate for an open book (no pages here, so: no mosaic, cached)', async () => {
    const res = await mosaic('book-open');
    expect(await res.json()).toEqual({ error: 'No mosaic' });
    expect(res.headers.get('cache-control')).toContain('public');
  });

  it('gets past the gate for an editor on a hidden book, and that answer is not cached for others', async () => {
    currentRole = 'editor';
    const res = await mosaic('book-hidden');
    expect(await res.json()).toEqual({ error: 'No mosaic' });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('GET /api/gallery-crop/[id]', () => {
  async function crop(id: string, headers: Record<string, string> = {}) {
    const { NextRequest } = await import('next/server');
    const { GET } = await import('@/app/api/gallery-crop/[id]/route');
    const res = await GET(new NextRequest(`https://sourcelibrary.org/api/gallery-crop/${id}`, { headers }), { params: Promise.resolve({ id }) });
    return { status: res.status, text: await res.text() };
  }

  it('refuses a hidden book\'s plate to everyone, an editor and the pipeline included', async () => {
    expect(await crop('page-hidden-0')).toEqual({ status: 404, text: 'not found' });
    expect(await crop('page-hidden-0', CRON)).toEqual({ status: 404, text: 'not found' });
    currentRole = 'editor';
    expect(await crop('page-hidden-0')).toEqual({ status: 404, text: 'not found' });
  });

  it('gets past the gate for an open book (the page here has no image, which is a different 404)', async () => {
    expect(await crop('page-open-0')).toEqual({ status: 404, text: 'no absolute image' });
  });
});
