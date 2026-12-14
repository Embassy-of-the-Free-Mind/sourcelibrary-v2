import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Two catalogue lookups take their bounds from the request (ops #31).
 *
 * GET /api/ustc/search put the reader's query, unescaped, into a MongoDB
 * `$regex` and into a PostgREST `or=(…)` filter, where `,` `.` `(` `)` are
 * filter syntax: `q=x,id.gt.0` added a condition of its own (measured on the
 * live table 2026-12-11: PostgREST tried to read `0*` as a bigint).
 * GET /api/catalog/search passed `limit` straight to MongoDB, where 0 means
 * "no limit".
 *
 * The real routes are driven; the database and the outbound fetch are faked
 * and what reaches them is inspected.
 */

// Both routes are curators only; these cases are about what a curator's query becomes, so
// the caller is an editor throughout. Who gets in is pinned in api-write-route-gates.test.ts.
vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  ROLE_LEVEL: { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 },
  auth: vi.fn(async () => ({ user: { id: 'u1', email: 'editor@example.com', role: 'editor' }, expires: new Date(Date.now() + 3600_000).toISOString() })),
}));

const mongoFinds: Array<Record<string, unknown>> = [];
const mongoFindOptions: Array<Record<string, unknown> | undefined> = [];
const mongoLimits: number[] = [];
vi.mock('@/lib/mongodb', () => {
  const db = {
    collection: () => ({
      find: (q: Record<string, unknown>, options?: Record<string, unknown>) => {
        mongoFinds.push(q);
        mongoFindOptions.push(options);
        const c = { limit: (n: number) => { mongoLimits.push(n); return c; }, toArray: async () => [] };
        return c;
      },
    }),
  };
  return { getDb: async () => db, getReadDb: async () => db };
});
vi.mock('@/lib/supabase', () => ({ SUPABASE_URL: 'https://pg.example', SUPABASE_ANON_KEY: 'anon' }));

const fetched: URL[] = [];
beforeEach(() => {
  mongoFinds.length = 0;
  mongoFindOptions.length = 0;
  mongoLimits.length = 0;
  fetched.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (u: string) => { fetched.push(new URL(u)); return new Response('[]', { status: 200 }); }));
});

let caller = 0;
/** A fresh address per call, so the per-address limit is only met where a test means to. */
async function get(load: () => Promise<Record<string, unknown>>, path: string, ip = `203.0.113.${++caller}`) {
  const { NextRequest } = await import('next/server');
  const GET = (await load()).GET as (req: Request) => Promise<Response>;
  return GET(new NextRequest(`https://sourcelibrary.org${path}`, { headers: { 'x-forwarded-for': ip } }));
}

describe('GET /api/ustc/search', () => {
  const load = () => import('@/app/api/ustc/search/route') as Promise<Record<string, unknown>>;
  const orFilter = () => fetched[0].searchParams.get('or') ?? '';
  const regexes = () => JSON.stringify(mongoFinds[0]);

  it('sends an ordinary query as a quoted contains-match on the three columns', async () => {
    await get(load, '/api/ustc/search?q=de%20natura');
    expect(orFilter()).toBe('(std_title.ilike."*de natura*",english_title.ilike."*de natura*",original_author.ilike."*de natura*")');
  });

  it('keeps filter syntax in a query inside the quotes', async () => {
    await get(load, `/api/ustc/search?q=${encodeURIComponent('x,id.gt.0) or (a')}`);
    expect(orFilter()).toBe('(std_title.ilike."*x,id.gt.0) or (a*",english_title.ilike."*x,id.gt.0) or (a*",original_author.ilike."*x,id.gt.0) or (a*")');
  });

  it('drops the characters that would close the quotes or add wildcards', async () => {
    await get(load, `/api/ustc/search?q=${encodeURIComponent('a"b\\c*d%e')}`);
    expect(orFilter()).toContain('"*a b c d e*"');
    expect(orFilter().match(/"/g)).toHaveLength(6);
  });

  it('matches a reader\'s word as text in MongoDB, not as a pattern', async () => {
    await get(load, `/api/ustc/search?q=${encodeURIComponent('(a+)+$ .*')}`);
    expect(regexes()).toContain(JSON.stringify('\\(a\\+\\)\\+\\$'));
    expect(regexes()).toContain(JSON.stringify('\\.\\*'));
  });

  it('cuts a long query to 100 characters and 8 words', async () => {
    await get(load, `/api/ustc/search?q=${encodeURIComponent(Array.from({ length: 40 }, (_, i) => `w${i}`).join(' '))}`);
    expect((mongoFinds[0].$and as unknown[]).length).toBe(8);
    expect(orFilter().length).toBeLessThan(3 * 140);
  });

  it('answers 429 to one address past its per-minute limit, and looks nothing up', async () => {
    const { API_LIMITS } = await import('@/lib/api-limits');
    for (let i = 0; i < API_LIMITS.publicReads.ustcSearchPerMinute; i++) {
      expect((await get(load, '/api/ustc/search?q=paracelsus', '198.51.100.50')).status).toBe(200);
    }
    mongoFinds.length = 0;
    fetched.length = 0;
    const res = await get(load, '/api/ustc/search?q=paracelsus', '198.51.100.50');
    expect(res.status).toBe(429);
    expect(mongoFinds).toEqual([]);
    expect(fetched).toEqual([]);
    // Another address is unaffected.
    expect((await get(load, '/api/ustc/search?q=paracelsus', '198.51.100.51')).status).toBe(200);
  });
});

describe('GET /api/catalog/search', () => {
  const load = () => import('@/app/api/catalog/search/route') as Promise<Record<string, unknown>>;

  it.each([
    ['', 20],
    ['&limit=10', 10],
    ['&limit=0', 1],
    ['&limit=-5', 1],
    ['&limit=1000000', 50],
    ['&limit=abc', 20],
  ])('limit "%s" reaches MongoDB as %i', async (param, expected) => {
    await get(load, `/api/catalog/search?q=alchemy${param}`);
    expect(mongoLimits).toEqual([expected]);
  });

  it('cuts a long query to 100 characters and 8 words', async () => {
    await get(load, `/api/catalog/search?q=${encodeURIComponent(Array.from({ length: 40 }, (_, i) => `w${i}`).join(' '))}`);
    expect((mongoFinds[0].$and as unknown[]).length).toBe(8);
  });

  it('gives the scan a time limit', async () => {
    await get(load, '/api/catalog/search?q=alchemy');
    expect(mongoFindOptions[0]?.maxTimeMS).toBeGreaterThan(0);
    expect(mongoFindOptions[0]?.maxTimeMS).toBeLessThanOrEqual(10_000);
  });
});
