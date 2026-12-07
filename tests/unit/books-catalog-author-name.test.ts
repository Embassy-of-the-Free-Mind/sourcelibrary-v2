import { describe, it, expect, vi, beforeEach } from 'vitest';

// The unified lane's second catalogue query (#1755): the readable books of the
// author a query names. Pinned here: it asks only for readable books, matches
// whole words of the author field, honours every filter the main query
// honours (search-filters-and-lanes.md), and never puts a reader's raw input
// into a regex.

const calls = vi.hoisted(() => ({ log: [] as string[] }));

vi.mock('@/lib/supabase', () => {
  const builder = () => {
    const b: any = {};
    for (const m of ['select', 'eq', 'gt', 'gte', 'lte', 'contains', 'ilike', 'or', 'filter', 'order', 'limit']) {
      b[m] = (...args: unknown[]) => { calls.log.push(`${m}:${args.map(a => JSON.stringify(a)).join(',')}`); return b; };
    }
    b.then = (resolve: any, reject: any) => Promise.resolve({ data: [{ id: 'x' }], error: null }).then(resolve, reject);
    return b;
  };
  return {
    supabase: { from: () => builder() },
    supabaseAdmin: { from: () => builder() },
    sanitizeFilterValue: (v: string) => v.replace(/[,()]/g, ''),
  };
});

beforeEach(() => { calls.log = []; });

describe('authorNameWords', () => {
  it.each([
    ['alberti', ['alberti']],
    ['Leon Battista Alberti', ['Leon', 'Battista', 'Alberti']],
    ['Böhme', ['Böhme']],
    // Quoted: a phrase search, not a name.
    ['"alberti"', []],
    // Anything that is not letters would reach a regex.
    ['alb.*', []],
    ['a', []],
    ['de re aedificatoria libri decem', []],
    // A particle alone, or an ordinary English word an author also bears.
    ['de', []],
    ['law', []],
  ])('%s → %j', async (q, expected) => {
    const { authorNameWords } = await import('@/lib/books-catalog');
    expect(authorNameWords(q)).toEqual(expected);
  });
});

describe('searchReadableBooksByAuthorName', () => {
  it('asks for readable books whose author bears each word whole', async () => {
    const { searchReadableBooksByAuthorName } = await import('@/lib/books-catalog');
    await searchReadableBooksByAuthorName('Leon Alberti', { limit: 12 });
    expect(calls.log).toContain('eq:"visible",true');
    expect(calls.log.some(c => c.startsWith('or:') && c.includes('translation_rung.in.'))).toBe(true);
    expect(calls.log).toContain('filter:"author","imatch","\\\\mLeon\\\\M"');
    expect(calls.log).toContain('filter:"author","imatch","\\\\mAlberti\\\\M"');
    expect(calls.log).toContain('limit:12');
  });

  it('honours the lane filters', async () => {
    const { searchReadableBooksByAuthorName } = await import('@/lib/books-catalog');
    await searchReadableBooksByAuthorName('alberti', { language: 'Latin', yearMin: 1400, yearMax: 1600 });
    expect(calls.log).toContain('eq:"language","Latin"');
    expect(calls.log).toContain('gte:"year",1400');
    expect(calls.log).toContain('lte:"year",1600');
    // The artwork gate (NON_ARTWORK_FILTERS) rides on every catalogue query.
    expect(calls.log.some(c => c.includes('content_type.is.null'))).toBe(true);
  });

  it('a query that is not a name asks nothing', async () => {
    const { searchReadableBooksByAuthorName } = await import('@/lib/books-catalog');
    expect(await searchReadableBooksByAuthorName('"alberti"')).toEqual([]);
    expect(calls.log).toEqual([]);
  });
});
