// The book page starts the related rail's five catalogue queries from the catalogue row, before
// getBook's Mongo reads, and keeps them only when the full book asks with the same inputs (#929:
// measured 2026-11-28, the batch waited 110-125 ms on reads it does not need). The rail a reader
// sees must be the one the full book asks for. The "Banned by the Index" chip's request is started
// beside the batch instead of after it, and the chip gets that same request.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
}));

type Opts = Record<string, unknown>;
const asked: Opts[] = [];
let failing = false;
const kindOf = (o: Opts) => (o.authorPrefix || o.authorAnyPrefix) ? 'author' : o.yearMin != null ? 'era' : o.category ? 'category' : o.collection ? 'collection' : 'language';
// Varied candidates, so the order depends on every scoring rule.
const candidates = (kind: string) => [
  { id: `${kind}-a`, author: 'Michael Maier', categories: ['alchemy', 'emblems'], collections: ['c1'], language: 'Latin', year: 1618, place_published: 'Oppenheim: de Bry', read_count: 5 },
  { id: `${kind}-b`, author: 'Someone Else', categories: ['medicine'], collections: ['c2'], language: 'Latin', year: 1700, place_published: 'Leiden', read_count: 50 },
  { id: `${kind}-c`, author: 'Other', categories: ['alchemy'], collections: [], language: 'German', year: 1590, place_published: 'Oppenheim', read_count: 9 },
  { id: `${kind}-d`, author: 'Other', categories: [], collections: [], language: 'Latin', year: 1500, place_published: null, read_count: 1, thumbnail: 'archive.org/x' },
  { id: 'seed', author: 'Michael Maier', categories: ['alchemy'], collections: [], language: 'Latin', year: 1617, place_published: null, read_count: 0 },
].map((b) => ({ slug: b.id, title: b.id, thumbnail: 'https://images.sourcelibrary.org/x.jpg', image_card: null, ...b }));
vi.mock('@/lib/books-catalog', () => ({
  browseBooks: async (o: Opts) => {
    asked.push(o);
    if (failing) throw new Error('books_catalog query failed: canceling statement due to statement timeout');
    return { total: 5, books: candidates(kindOf(o)) };
  },
}));

const { getRelatedBooks, relatedPoolInputs, relatedPoolsKey, relatedYearOf, scoreRelated, startRelatedPools } = await import('@/lib/related-books');

const renderable = (u?: string | null) => /images\.sourcelibrary\.org/.test(String(u || ''));
const seed = {
  id: 'seed', author: 'Michael Maier', categories: ['alchemy'], collections: ['c1'],
  language: 'Latin', year: 1617, place: 'Oppenheim',
};

beforeEach(() => { asked.length = 0; failing = false; });

describe('early related pools', () => {
  it('are used, and nothing is asked again, when the full book gives the same inputs', async () => {
    const key = relatedPoolsKey(relatedPoolInputs(seed));
    const pools = startRelatedPools(relatedPoolInputs(seed));
    expect(asked.length).toBe(5);
    await getRelatedBooks(seed, renderable, 12, { key, pools });
    expect(asked.length).toBe(5);
  });

  it('are asked again when the full book gives other inputs', async () => {
    const early = relatedPoolInputs({ ...seed, language: 'German' });
    const pools = startRelatedPools(early);
    asked.length = 0;
    await getRelatedBooks(seed, renderable, 12, { key: relatedPoolsKey(early), pools });
    expect(asked.map(kindOf).sort()).toEqual(['author', 'category', 'collection', 'era', 'language']);
    expect(asked.find((o) => kindOf(o) === 'language')).toMatchObject({ language: 'Latin' });
  });

  it('give the same rail as asking after the full book', async () => {
    const fresh = await getRelatedBooks(seed, renderable, 12);
    const key = relatedPoolsKey(relatedPoolInputs(seed));
    const viaEarly = await getRelatedBooks(seed, renderable, 12, { key, pools: startRelatedPools(relatedPoolInputs(seed)) });
    expect(viaEarly.map((b) => b.id)).toEqual(fresh.map((b) => b.id));
    // Scoring itself: same author first, the seed and an unrenderable cover left out.
    expect(fresh[0].author).toBe('Michael Maier');
    expect(fresh.map((b) => b.id)).not.toContain('seed');
    expect(fresh.some((b) => b.id.endsWith('-d'))).toBe(false);
  });

  it('rank with the full seed (place, collections), not only the pool inputs', async () => {
    const pools = await startRelatedPools(relatedPoolInputs(seed));
    // Same pools; only the seed's place differs, and the place is not a pool input.
    const after = (place: string | null) => scoreRelated({ ...seed, place }, pools, renderable, 12).map((b) => b.id).slice(5, 7);
    expect(after('Leiden')).toEqual(['author-b', 'category-b']);
    expect(after(null)).toEqual(['author-c', 'category-c']);
  });

  it('key on what the queries are asked with', () => {
    const k = (over: Record<string, unknown>) => relatedPoolsKey(relatedPoolInputs({ ...seed, ...over }));
    expect(k({})).toBe(k({ author: '  Michael Maier ', categories: ['alchemy', 'other'], collections: ['c1', 'x'] }));
    expect(k({ author: 'Anonymous' })).toBe(k({ author: null }));
    expect(k({ year: 0 })).toBe(k({ year: null }));
    expect(k({ language: 'German' })).not.toBe(k({}));
    expect(k({ year: 1618 })).not.toBe(k({}));
    expect(relatedYearOf({ published: 'Oppenheim, 1618', year: 1600 })).toBe(1618);
    expect(relatedYearOf({ published: 's.d.', year: 1600 })).toBe(1600);
    expect(relatedYearOf({})).toBeNull();
  });

  it('never reject: a failed query is an empty pool', async () => {
    failing = true;
    const pools = await startRelatedPools(relatedPoolInputs(seed));
    expect(pools).toEqual({ byAuthor: [], byCategory: [], byEra: [], byCollection: [], byLanguage: [] });
  });
});

describe('the book page', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/book/[id]/page.tsx'), 'utf8');

  it('starts the pools from the catalogue row before rendering BookInfo, and BookInfo hands them on', () => {
    const page = src.slice(src.indexOf('export default async function BookDetailPage'));
    const start = page.indexOf('relatedPoolsFor(earlyBook');
    expect(start).toBeGreaterThan(-1);
    expect(start).toBeLessThan(page.indexOf('<BookInfo '));
    expect(src).toMatch(/renderableCover, 12, relatedPoolsFor\(book as unknown as Record<string, unknown>\)\)/);
  });

  it('starts the Index chip request before the batch it used to wait for', () => {
    const info = src.slice(src.indexOf('async function BookInfo('));
    const prefetch = info.indexOf('getIndexCatalogStatusOnce(');
    expect(prefetch).toBeGreaterThan(-1);
    expect(prefetch).toBeLessThan(info.indexOf('await Promise.all([\n      summaryEntitiesP'));
  });
});
