// The related-books rail asks the catalogue for five pools of candidates. Three of them are the
// same for every book that shares the signal (subject, collection, language) and are stored a day
// per value; two are the book's own (author, era) and are asked each time (#929).
//
// Measured 2026-11-25/26: the three shared pools were 126,088 catalogue queries in 23.6 hours and
// the language pool had 3,101 of the day's 10,872 catalogue timeouts (v3 #916).
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Next's data cache, as far as this needs: one stored value per key; a throw stores nothing.
// With `nextServer` off it refuses to run, in the words Next uses outside a server.
const store = new Map<string, unknown>();
let nextServer = true;
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    if (!nextServer) throw new Error(`Invariant: incrementalCache missing in unstable_cache ${fn.toString()}`);
    const key = keyParts.join('|');
    if (store.has(key)) return store.get(key);
    const value = await fn();
    store.set(key, value);
    return value;
  },
}));

// The catalogue lib: every query recorded by its options; a named pool can fail, or come back
// without card covers (what browseBooks returns when its Mongo cover lookup failed).
type Opts = Record<string, unknown>;
const asked: Opts[] = [];
let failing: (o: Opts) => boolean = () => false;
let coversDown = false;
const kindOf = (o: Opts) => (o.authorPrefix || o.authorAnyPrefix) ? 'author' : o.yearMin != null ? 'era' : o.category ? 'category' : o.collection ? 'collection' : 'language';
vi.mock('@/lib/books-catalog', () => ({
  browseBooks: async (o: Opts) => {
    asked.push(o);
    if (failing(o)) throw new Error('books_catalog query failed: canceling statement due to statement timeout');
    const kind = kindOf(o);
    return {
      total: 2,
      books: [1, 2].map((n) => ({
        id: `${kind}-${n}`, slug: `${kind}-${n}`, title: `${kind} ${n}`, thumbnail: 'https://images.sourcelibrary.org/x.jpg',
        author: `Someone Else ${kind} ${n}`, language: 'Latin', year: 1600, categories: ['alchemy'], collections: ['c1'],
        ...(coversDown ? {} : { image_card: null }),
      })),
    };
  },
}));

const { getRelatedBooks, sharedPool } = await import('@/lib/related-books');

const seed = (id: string, over: Record<string, unknown> = {}) => ({
  id, author: `Author of ${id}`, categories: ['alchemy'], collections: ['c1'], language: 'Latin', year: 1600 + Number(id.slice(1)), place: null, ...over,
});
const count = (kind: string) => asked.filter((o) => kindOf(o) === kind).length;

beforeEach(() => { store.clear(); asked.length = 0; failing = () => false; coversDown = false; nextServer = true; });

describe('getRelatedBooks', () => {
  it('asks for the shared pools once for two books that share subject, collection and language', async () => {
    const first = await getRelatedBooks(seed('b1'), () => true);
    const second = await getRelatedBooks(seed('b2'), () => true);
    expect(count('category')).toBe(1);
    expect(count('collection')).toBe(1);
    expect(count('language')).toBe(1);
    // The book's own pools are asked for each book.
    expect(count('author')).toBe(2);
    expect(count('era')).toBe(2);
    expect(first.length).toBeGreaterThan(0);
    expect(second.map((b) => b.id).sort()).toEqual(first.map((b) => b.id).sort());
  });

  it('asks again for a book in another language, and only for that pool', async () => {
    await getRelatedBooks(seed('b1'), () => true);
    await getRelatedBooks(seed('b2', { language: 'German' }), () => true);
    expect(count('language')).toBe(2);
    expect(count('category')).toBe(1);
  });

  it('keeps the query options the pools had before they were stored, plus work_id for one copy per work (#1911)', async () => {
    await getRelatedBooks(seed('b1'), () => true);
    expect(asked.find((o) => kindOf(o) === 'category')).toEqual({ category: 'alchemy', sort: 'popular', limit: 40, withWorkId: true });
    expect(asked.find((o) => kindOf(o) === 'collection')).toEqual({ collection: 'c1', sort: 'popular', limit: 20, withWorkId: true });
    expect(asked.find((o) => kindOf(o) === 'language')).toEqual({ language: 'Latin', sort: 'popular', limit: 20, withWorkId: true });
  });

  it('does not store a failed pool: that render goes without it, the next one asks again', async () => {
    failing = (o) => kindOf(o) === 'language';
    const without = await getRelatedBooks(seed('b1'), () => true);
    expect(without.some((b) => b.id.startsWith('language-'))).toBe(false);
    expect(without.length).toBeGreaterThan(0);
    expect([...store.keys()].some((k) => k.includes('language'))).toBe(false);

    failing = () => false;
    const withIt = await getRelatedBooks(seed('b2'), () => true);
    expect(count('language')).toBe(2);
    expect(withIt.some((b) => b.id.startsWith('language-'))).toBe(true);
  });
});

describe('sharedPool', () => {
  it('serves rows whose cover lookup failed, once, and does not store them', async () => {
    coversDown = true;
    const degraded = await sharedPool({ language: 'Latin' }, 20);
    expect(degraded.books).toHaveLength(2);
    expect(store.size).toBe(0);
    coversDown = false;
    await sharedPool({ language: 'Latin' }, 20);
    expect(store.size).toBe(1);
    expect(count('language')).toBe(2);
  });

  it('asks the catalogue directly where there is no Next server (the pick-up email script)', async () => {
    nextServer = false;
    const related = await getRelatedBooks(seed('b1'), () => true);
    expect(related.some((b) => b.id.startsWith('language-'))).toBe(true);
    expect(related.some((b) => b.id.startsWith('category-'))).toBe(true);
    expect(count('language')).toBe(1);
    expect(store.size).toBe(0);
  });

  it('keeps pools of different size apart', async () => {
    await sharedPool({ language: 'Latin' }, 20);
    await sharedPool({ language: 'Latin' }, 40);
    expect(count('language')).toBe(2);
  });
});
