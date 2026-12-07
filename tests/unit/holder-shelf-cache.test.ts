// The shelf on a book landing page is one catalogue query per HOLDER, not per book (#929).
//
// Before this, every landing page sent its own exact-count query to the Supabase catalogue:
// 56,114 in 23.6 hours, 1,527 cut off by the database's time limit (v3 #916, 2026-11-26).
// These tests pin the three things the cache depends on: the key is the holder, a failed
// query is not stored, and the landing page reaches the catalogue only through the cache.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// A stand-in for Next's data cache with its real contract for this purpose: one stored value
// per key, and a call that throws stores nothing.
const store = new Map<string, unknown>();
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = keyParts.join('|');
    if (store.has(key)) return store.get(key);
    const value = await fn();
    store.set(key, value);
    return value;
  },
}));

// The catalogue: each query is recorded, and the next answer can be made to fail.
const queries: Array<{ filters: Record<string, unknown>; count: string | undefined }> = [];
let failNext = false;
function builder(count: string | undefined) {
  const filters: Record<string, unknown> = {};
  const b: Record<string, unknown> = {};
  for (const m of ['eq', 'gt', 'in', 'or', 'not', 'order', 'range', 'contains', 'gte', 'lte', 'ilike']) {
    b[m] = (col: string, val: unknown) => { if (m === 'eq' || m === 'in') filters[col] = val; return b; };
  }
  b.then = (resolve: (v: unknown) => void) => {
    queries.push({ filters, count });
    if (failNext) { failNext = false; return resolve({ data: null, count: null, error: { message: 'canceling statement due to statement timeout' } }); }
    // Rows as the mirror sends them: no card field; attachCardVariants() adds it from Mongo.
    return resolve({ data: [{ id: 'b1', slug: 'b1', title: 'One' }, { id: 'b2', slug: 'b2', title: 'Two' }], count: 41234, error: null });
  };
  return b;
}
// Mongo, for the cover lookup: b1 has a card, b2 is not in Mongo at all. Can be made to fail.
let mongoDown = false;
vi.mock('@/lib/mongodb', () => ({
  getReadDb: async () => {
    if (mongoDown) throw new Error('mongo unreachable');
    return { collection: () => ({ find: () => ({ maxTimeMS: () => ({ toArray: async () => [{ id: 'b1', image_card: 'https://images.sourcelibrary.org/b1/card.avif' }] }) }) }) };
  },
}));
vi.mock('@/lib/supabase', () => ({
  supabase: { from: () => ({ select: (_cols: string, o?: { count?: string }) => builder(o?.count) }) },
  supabaseAdmin: null,
  sanitizeFilterValue: (s: string) => s,
}));

const { holderShelf, holderShelfKey } = await import('@/lib/books-catalog');

beforeEach(() => { store.clear(); queries.length = 0; failNext = false; mongoDown = false; });

describe('holderShelfKey', () => {
  it('is the same for one holder whatever order its provider keys come in', () => {
    expect(holderShelfKey({ provider: ['ia', 'internet_archive'] })).toBe(holderShelfKey({ provider: ['internet_archive', 'ia'] }));
    expect(holderShelfKey({ provider: 'ia' })).toBe(holderShelfKey({ provider: ['ia'] }));
  });
  it('differs between holders, and between a provider and a holder of the same name', () => {
    expect(holderShelfKey({ provider: 'e-rara' })).not.toBe(holderShelfKey({ provider: 'ia' }));
    expect(holderShelfKey({ holder: 'ia' })).not.toBe(holderShelfKey({ provider: 'ia' }));
  });
});

describe('holderShelf', () => {
  it('asks the catalogue once for two books of the same holder', async () => {
    const first = await holderShelf({ provider: ['ia', 'internet_archive'] });
    const second = await holderShelf({ provider: ['internet_archive', 'ia'] });
    expect(queries).toHaveLength(1);
    expect(queries[0].count).toBe('exact');
    expect(first.total).toBe(41234);
    expect(second).toEqual(first);
  });

  it('asks again for another holder', async () => {
    await holderShelf({ provider: 'ia' });
    await holderShelf({ holder: 'Bibliotheca Philosophica Hermetica' });
    expect(queries).toHaveLength(2);
    expect(queries[1].filters.contributing_library).toBe('Bibliotheca Philosophica Hermetica');
  });

  it('does not store a failed query: it throws, and the next page asks again', async () => {
    failNext = true;
    await expect(holderShelf({ provider: 'ia' })).rejects.toThrow(/statement timeout/);
    expect(store.size).toBe(0);
    const again = await holderShelf({ provider: 'ia' });
    expect(again.total).toBe(41234);
    expect(queries).toHaveLength(2);
  });

  it('serves a shelf whose cover lookup failed, once, and does not store it', async () => {
    mongoDown = true;
    const degraded = await holderShelf({ provider: 'ia' });
    expect(degraded.books).toHaveLength(2);
    expect(degraded.books.every((b) => b.image_card === undefined)).toBe(true);
    expect(store.size).toBe(0);
    mongoDown = false;
    const whole = await holderShelf({ provider: 'ia' });
    expect(whole.books[0].image_card).toMatch(/card\.avif$/);
    expect(store.size).toBe(1);
    expect(queries).toHaveLength(2);
  });

  it('stores a shelf when one book is merely missing from Mongo', async () => {
    const shelf = await holderShelf({ provider: 'ia' });
    expect(shelf.books[1].image_card).toBeUndefined();
    expect(store.size).toBe(1);
  });
});

describe('the book landing page', () => {
  const page = fs.readFileSync(path.join(process.cwd(), 'src/app/book/[id]/page.tsx'), 'utf8');
  it('reaches the shelf only through the cache, with its guard outside', () => {
    expect(page).toMatch(/guard\(holderShelf\(shelfQuery\)/);
    expect(page).not.toMatch(/exactCount:\s*true/);
  });
});
