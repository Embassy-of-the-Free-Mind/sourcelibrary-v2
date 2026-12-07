// The book page starts the "Banned by the Index" lookup beside the related-books batch, and the
// chip, rendered after that batch, must get the same request rather than ask again (#929).
import { describe, it, expect, vi, beforeEach } from 'vitest';

// React's cache() as a server render has it: one answer per argument list.
vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>();
  const cache = <A extends unknown[], R>(fn: (...a: A) => R) => {
    const memo = new Map<string, R>();
    return (...a: A) => {
      const k = JSON.stringify(a);
      if (!memo.has(k)) memo.set(k, fn(...a));
      return memo.get(k)!;
    };
  };
  return { ...actual, cache };
});

const calls: { col: string; value: unknown }[] = [];
vi.mock('@/lib/supabase', () => {
  const q = (col: string, value: unknown) => {
    calls.push({ col, value });
    const rows = col === 'sl_book_id' ? [{ index_id: 'i1', scope: 'single_work', condemnation_year: 1620, sl_book_id: 'b1' }] : [];
    const p = Promise.resolve({ data: rows });
    return Object.assign(p, { limit: () => p });
  };
  return {
    supabase: { from: () => ({ select: () => ({ in: (c: string, v: unknown) => q(c, v), eq: (c: string, v: unknown) => q(c, v) }) }) },
  };
});

const { getIndexCatalogStatusOnce } = await import('@/lib/index-catalog-status');

beforeEach(() => { calls.length = 0; });

describe('getIndexCatalogStatusOnce', () => {
  it('asks once for the page and the chip', async () => {
    const objectId = { toString: () => 'oid1' };
    const early = getIndexCatalogStatusOnce([objectId, 'b1'], 'author-1');
    const chip = getIndexCatalogStatusOnce([objectId, 'b1'], 'author-1');
    expect(chip).toBe(early);
    expect(calls).toEqual([
      { col: 'sl_book_id', value: ['oid1', 'b1'] },
      { col: 'author_entity_id', value: 'author-1' },
    ]);
    expect((await chip)?.workBanned).toBe(true);
  });

  it('asks the same queries as before: no ids left out, empties dropped', async () => {
    await getIndexCatalogStatusOnce([undefined, 'b2', null, 'b2'], undefined);
    expect(calls).toEqual([{ col: 'sl_book_id', value: ['b2'] }]);
  });
});
