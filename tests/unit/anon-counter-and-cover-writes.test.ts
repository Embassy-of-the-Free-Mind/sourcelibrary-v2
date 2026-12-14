import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Three more routes that take a write with no sign-in (ops issue 31, the
 * "not looked at" item of the 2026-12-11 batch):
 *
 *   POST /api/views                    one counted view of a gallery image
 *   POST /api/books/[id]/ensure-cover  saves a first-view cover; may pay for one vision pass
 *   POST /api/review/invite-submit     one verdict from an emailed invitation
 *
 * The view counter's only limit lived in one server instance's memory. The
 * cover route served hidden books and let one caller start a paid vision pass
 * for every book that had not had one. The invitation route stored `passages`
 * of any size. The real route modules are exercised; the limiter, the session,
 * Mongo, Postgres and the vision call are faked.
 *
 * Negative controls, run by hand when this was written: without the
 * guardPublicSubmission call the view 429 case goes red; without the
 * isBookReadable line the hidden-book case goes red; without the allowance
 * check the vision case starts a pass; without the size check the oversized
 * passages are stored.
 */

let deny: string[] = [];
const limiterCalls: string[] = [];
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    checkRateLimitShared: vi.fn(async (config: { name: string }) => {
      limiterCalls.push(config.name);
      return deny.includes(config.name) ? { allowed: false as const, retryAfter: 900 } : { allowed: true as const };
    }),
  };
});

// Anonymous throughout: no session. The cron bearer is the one way past the hidden-book gate here.
vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  ROLE_LEVEL: { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 },
  auth: vi.fn(async () => null),
}));

const visionCalls: string[] = [];
vi.mock('@/lib/cover-selection', () => ({
  selectBestCover: vi.fn(async (_db: unknown, bookId: string) => {
    visionCalls.push(bookId);
    return { pageNumber: 1, confidence: 'high', rationale: 'title page' };
  }),
}));
vi.mock('@/lib/books-catalog', () => ({ mirrorBookToCatalog: vi.fn(async () => {}) }));

const rows: Array<Record<string, unknown>> = [];
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: {
    from: () => ({
      delete: () => { const q = { eq: () => q, then: (r: (v: unknown) => void) => r({ error: null }) }; return q; },
      insert: async (row: Record<string, unknown>) => { rows.push(row); return { error: null }; },
    }),
  },
}));
vi.mock('@/lib/review-invite-token', () => ({
  verifyInviteToken: (t: string) => (t === 'good' ? { itemId: 'page-1', invitee: 'inv-1' } : null),
}));

let book: Record<string, unknown> | null = null;
const writes: Array<{ collection: string; filter: Record<string, unknown>; update: Record<string, unknown> }> = [];
const pageQueries: unknown[] = [];
// An archived leaf with no page type and no text: the scorer cannot decide, so the route wants a vision pass.
const PAGE = { page_number: 1, archived_photo: 'https://images.sourcelibrary.org/books/book-1/pages/0001.jpg' };
vi.mock('@/lib/mongodb', () => {
  const db = {
    collection: (name: string) => ({
      findOne: async () => (name === 'books' ? book : null),
      find: (q: unknown) => {
        pageQueries.push(q);
        const c = { sort: () => c, limit: () => c, toArray: async () => [PAGE] };
        return c;
      },
      updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        writes.push({ collection: name, filter, update });
        return { matchedCount: 1, modifiedCount: 1 };
      },
    }),
  };
  return { getDb: async () => db, getReadDb: async () => db };
});

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let caller = 0;
/** A fresh address per call, so the route's own in-memory dedup never hides the case under test. */
async function post(
  load: () => Promise<Record<string, unknown>>,
  body: unknown,
  opts: { params?: Record<string, string>; headers?: Record<string, string> } = {},
) {
  const { NextRequest } = await import('next/server');
  const POST = (await load()).POST as (req: Request, ctx: unknown) => Promise<Response>;
  return POST(
    new NextRequest('https://sourcelibrary.org/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': BROWSER, 'cf-connecting-ip': `203.0.113.${++caller}`, 'x-forwarded-for': '172.68.1.1', ...opts.headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve(opts.params ?? {}) },
  );
}

beforeEach(() => {
  deny = [];
  limiterCalls.length = 0;
  visionCalls.length = 0;
  rows.length = 0;
  writes.length = 0;
  pageQueries.length = 0;
  book = null;
  vi.unstubAllEnvs();
  vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  vi.stubEnv('GEMINI_API_KEY', 'test-key');
});

describe('POST /api/views', () => {
  const load = () => import('@/app/api/views/route') as Promise<Record<string, unknown>>;
  const viewWrites = () => writes.filter((w) => w.collection === 'views');

  it('counts a reader\'s view (positive control)', async () => {
    const res = await post(load, { target_type: 'image', target_id: 'page1-0' });
    expect(res.status).toBe(200);
    expect(viewWrites()).toHaveLength(1);
    expect(viewWrites()[0].filter).toEqual({ target_type: 'image', target_id: 'page1-0' });
    expect(limiterCalls).toEqual(['view-count']);
  });

  it('answers 429 past the shared per-address limit, and counts nothing', async () => {
    deny = ['view-count'];
    const res = await post(load, { target_type: 'image', target_id: 'page1-1' });
    expect(res.status).toBe(429);
    expect(viewWrites()).toEqual([]);
  });

  it('drops an oversized body without counting or drawing on the limit', async () => {
    const res = await post(load, JSON.stringify({ target_type: 'image', target_id: 'page1-2', pad: 'x'.repeat(5000) }));
    expect(res.status).toBe(200);
    expect(viewWrites()).toEqual([]);
    expect(limiterCalls).toEqual([]);
  });

  it('drops a crawler before the limiter, so it costs no database write', async () => {
    const res = await post(load, { target_type: 'image', target_id: 'page1-3' }, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } });
    expect(res.status).toBe(200);
    expect(viewWrites()).toEqual([]);
    expect(limiterCalls).toEqual([]);
  });
});

describe('POST /api/books/[id]/ensure-cover', () => {
  const load = () => import('@/app/api/books/[id]/ensure-cover/route') as Promise<Record<string, unknown>>;
  const params = { id: 'book-1' };
  const bookWrites = () => writes.filter((w) => w.collection === 'books');

  it('answers 404 for a hidden book and reads no pages, writes nothing, pays for nothing', async () => {
    book = { id: 'book-1', title: 'T', visible: false };
    const res = await post(load, {}, { params });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, reason: 'book-not-found' });
    expect(pageQueries).toEqual([]);
    expect(bookWrites()).toEqual([]);
    expect(visionCalls).toEqual([]);
  });

  it('lets the pipeline\'s cron bearer through for a hidden book', async () => {
    book = { id: 'book-1', title: 'T', visible: false };
    const res = await post(load, {}, { params, headers: { authorization: 'Bearer test-cron-secret' } });
    expect(res.status).not.toBe(404);
    expect(pageQueries).toHaveLength(1);
  });

  it('saves a cover for a visible book, with one vision pass (positive control)', async () => {
    book = { id: 'book-1', title: 'T', visible: true };
    const res = await post(load, {}, { params });
    expect(await res.json()).toMatchObject({ ok: true, reason: 'cover-persisted' });
    expect(limiterCalls).toEqual(['ensure-cover-vision']);
    expect(visionCalls).toEqual(['book-1']);
  });

  it('past the address\'s vision allowance: 429, no pass claimed or paid for, no cover written', async () => {
    book = { id: 'book-1', title: 'T', visible: true };
    deny = ['ensure-cover-vision'];
    const res = await post(load, {}, { params });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect(bookWrites()).toEqual([]);
    expect(visionCalls).toEqual([]);
  });

  it('staff and the pipeline are not counted against the allowance', async () => {
    book = { id: 'book-1', title: 'T', visible: true };
    deny = ['ensure-cover-vision'];
    const res = await post(load, {}, { params, headers: { authorization: 'Bearer test-cron-secret' } });
    expect(await res.json()).toMatchObject({ ok: true, reason: 'cover-persisted' });
    expect(limiterCalls).toEqual([]);
    expect(visionCalls).toEqual(['book-1']);
  });

  it('a book that already had its pass draws on no allowance and still gets its cover', async () => {
    book = { id: 'book-1', title: 'T', visible: true, cover_vision_attempted_at: new Date('2026-09-01') };
    deny = ['ensure-cover-vision'];
    const res = await post(load, {}, { params });
    expect(res.status).toBe(200);
    expect(limiterCalls).toEqual([]);
  });
});

describe('POST /api/review/invite-submit', () => {
  const load = () => import('@/app/api/review/invite-submit/route') as Promise<Record<string, unknown>>;

  it('records a verdict with ordinary passages (positive control)', async () => {
    const passages = Array.from({ length: 20 }, () => ({ quote: 'q'.repeat(300), problem: 'p'.repeat(500) }));
    const res = await post(load, { token: 'good', note: 'Line 3 is dropped.', passages });
    expect(res.status).toBe(200);
    expect(rows).toHaveLength(1);
  });

  it('refuses oversized passages and stores nothing', async () => {
    const res = await post(load, { token: 'good', note: 'x', passages: [{ blob: 'x'.repeat(40_000) }] });
    expect(res.status).toBe(400);
    expect(rows).toEqual([]);
  });
});
