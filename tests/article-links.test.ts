import { describe, it, expect } from 'vitest';
import { articlesForBook, rankRelated } from '@/lib/article-links';

const map = { a: ['x', 'y', 'z'], b: ['y'], c: ['q'], d: ['x', 'y'] };
const post = (slug: string, kind: string, date: string) => ({ slug, kind, date });

describe('articlesForBook', () => {
  it('finds articles by any ref (id, slug, old slug)', () => {
    expect(articlesForBook(['nope', 'y'], map)).toEqual(['a', 'b', 'd']);
    expect(articlesForBook(['q'], map)).toEqual(['c']);
  });
  it('returns nothing for no refs or no match', () => {
    expect(articlesForBook([undefined, null], map)).toEqual([]);
    expect(articlesForBook(['none'], map)).toEqual([]);
  });
});

describe('rankRelated', () => {
  const cur = post('a', 'k1', '1 January 2026');
  const cands = [
    post('c', 'k1', '3 March 2026'),
    post('b', 'k2', '2 February 2026'),
    post('d', 'k2', '1 February 2026'),
    post('a', 'k1', '1 January 2026'),
  ];
  it('puts more shared books first, then same kind, then newest; excludes itself', () => {
    expect(rankRelated(cur, cands, map).map((p) => p.slug)).toEqual(['d', 'b', 'c']);
  });
  it('without shared books falls back to same kind then newest', () => {
    expect(rankRelated(post('c', 'k1', '1 January 2026'), [post('b', 'k2', '5 May 2026'), post('d', 'k1', '1 February 2026')], map).map((p) => p.slug)).toEqual(['d', 'b']);
  });
});
