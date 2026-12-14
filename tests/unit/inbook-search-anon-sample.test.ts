/**
 * In-book search on the apex route is capped to the free sample for anonymous
 * callers (#1470). Signed-in callers, cron, trusted bots and partner rooms keep
 * full search.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const h = vi.hoisted(() => ({
  anon: true,
  finds: [] as Record<string, unknown>[],
  pagesPool: [] as Record<string, unknown>[],
}));

vi.mock('@/lib/metered-gate', () => ({ isAnonymousCaller: async () => h.anon }));
vi.mock('@/lib/book-access', () => ({ isBookReadable: async () => true }));
vi.mock('@/lib/search-event-log', () => ({ logSearchEvent: () => {} }));
vi.mock('@/lib/tenant-context', () => ({ resolveTenantId: async () => 't1' }));
vi.mock('@/lib/search/repeat-capture-hits', () => ({
  loadRepeatKeepers: async () => new Map(),
  foldRepeatHits: (pages: unknown[]) => pages,
  mongoFindPagesByIds: () => async () => [],
}));
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (name: string) => ({
      findOne: async () => ({ id: 'b1', visible: true, pages_count: 100 }),
      find: (filter: Record<string, unknown>) => {
        if (name === 'pages') h.finds.push(filter);
        return {
          sort: () => ({ limit: () => ({ toArray: async () => applyFilter(filter) }) }),
        };
      },
    }),
  }),
}));

// Evaluate just the sample clause the route adds, against a fake page pool.
function applyFilter(filter: Record<string, unknown>) {
  const and = (filter.$and as { $or: Record<string, unknown>[] }[] | undefined)?.[0]?.$or;
  return h.pagesPool.filter((p) => {
    if (!and) return true;
    return and.some((c) => {
      if ('seo_indexable' in c) return p.seo_indexable === true;
      const pn = c.page_number as unknown;
      if (pn === null) return p.page_number == null;
      const o = pn as { $lte?: number; $lt?: number };
      if (o.$lte !== undefined) return typeof p.page_number === 'number' && p.page_number <= o.$lte;
      if (o.$lt !== undefined) return typeof p.page_number === 'number' && p.page_number < o.$lt;
      return false;
    });
  });
}

import { GET } from '@/app/api/[tenant]/books/[id]/search/route';
import { filterToFreeSample, freeMaxPage } from '@/lib/free-preview';

const pg = (n: number, seo = false) => ({
  id: `p${n}`, page_number: n, seo_indexable: seo, translation: { data: `the word at ${n}` },
});

async function search() {
  const req = new Request('https://x.test/api/bph/books/b1/search?q=word') as never;
  const res = await GET(req, { params: Promise.resolve({ tenant: 'bph', id: 'b1' }) });
  return (await res.json()) as { results: { pageNumber: number }[] };
}

describe('tenant (partner room) in-book search stays open (free-preview.ts:30-31)', () => {
  beforeEach(() => {
    h.finds = [];
    h.pagesPool = [pg(1), pg(10), pg(11), pg(60), pg(100, true), pg(80)];
  });

  it('an anonymous caller still gets past-sample matches and no sample filter', async () => {
    h.anon = true;
    const nums = (await search()).results.map((r) => r.pageNumber).sort((a, b) => a - b);
    expect(nums).toEqual([1, 10, 11, 60, 80, 100]);
    expect(h.finds[0].$and).toBeUndefined();
  });
});

describe('filterToFreeSample (main route cap)', () => {
  const hits = [1, 10, 11, 35, 284].map((n) => ({ pageNumber: n }));
  it('drops past-sample hits, keeps in-sample and seo_indexable', () => {
    expect(filterToFreeSample(hits, 400, new Set()).map((h) => h.pageNumber)).toEqual([1, 10]);
    expect(filterToFreeSample(hits, 400, new Set([284])).map((h) => h.pageNumber)).toEqual([1, 10, 284]);
  });
  it('offset paging past the sample yields nothing once filtered first', () => {
    const filtered = filterToFreeSample(hits, 400, new Set());
    expect(filtered.slice(50, 100)).toEqual([]);
  });
});

describe('main route wiring', () => {
  const SRC = readFileSync(path.join(process.cwd(), 'src/app/api/books/[id]/search/route.ts'), 'utf8');
  it('filters the whole ranked pool before offset slices it, for anonymous non-tenant callers only', () => {
    const gate = SRC.indexOf('isAnonymousCaller(request)');
    const slice = SRC.indexOf('ranked.slice(offset');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(slice);
    expect(SRC).toMatch(/!tenantContext\.id && \(await isAnonymousCaller\(request\)\)/);
  });
});
