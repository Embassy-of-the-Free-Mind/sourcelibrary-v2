/**
 * who-took (#2223): the pure parts of the tracer. The Mongo read is replayed by hand against the
 * #2037 ring (see the PR); these pin the arithmetic that turns takes into a ranking.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs
import { bookRefFromLine, bookRefFromPath, groupByAddress, holderLabel, matchScore, rankHolders } from '../../scripts/audit/who-took.mjs';

const take = (whole = false, pages = 10) => ({ pages, whole });
const takes = (obj: Record<string, string[]>) => new Map(Object.entries(obj).map(([h, ids]) => [h, new Map(ids.map((id) => [id, take()]))]));

describe('who-took', () => {
  it('reads the book out of every door whose path names one', () => {
    expect(bookRefFromPath('/api/books/some-slug/text')).toBe('some-slug');
    expect(bookRefFromPath('/api/bph/books/697d9ca23ae651930d9afc0d/quote')).toBe('697d9ca23ae651930d9afc0d');
    expect(bookRefFromPath('/book/works-and-days-hesiod/read')).toBe('works-and-days-hesiod');
    expect(bookRefFromPath('/api/books/a%20b/text')).toBe('a b');
    // The connector and the reader's page routes name no book: the tracer must not invent one.
    expect(bookRefFromPath('/api/mcp')).toBeNull();
    expect(bookRefFromPath('/api/pages/697d9ca23ae651930d9afc0d')).toBeNull();
  });

  it('reads an id, a slug or a book URL from an input line', () => {
    expect(bookRefFromLine('https://sourcelibrary.org/book/some-slug?page=3')).toBe('some-slug');
    expect(bookRefFromLine('697d9ca23ae651930d9afc0d, Title of the book')).toBe('697d9ca23ae651930d9afc0d');
    expect(bookRefFromLine('# a comment')).toBeNull();
    expect(bookRefFromLine('   ')).toBeNull();
  });

  it('ranks the holder whose takes ARE the found set above one who took everything', () => {
    const found = new Set(['a', 'b', 'c', 'd']);
    const all = Array.from({ length: 400 }, (_, i) => `x${i}`);
    const ranked = rankHolders(found, takes({
      'account:partner': ['a', 'b', 'c', 'd', ...all], // of_found 1, of_own 0.01
      'account:taker': ['a', 'b', 'c'],                // of_found 0.75, of_own 1
      'account:reader': ['z'],                         // none of it: not listed
    }));
    expect(ranked.map((r) => r.holder)).toEqual(['account:taker', 'account:partner']);
    expect(ranked[0]).toMatchObject({ covered: 3, own: 3, of_found: 0.75, of_own: 1 });
    expect(matchScore(ranked[0])).toBeGreaterThan(matchScore(ranked[1]) * 10);
  });

  it('counts whole books only among the found ones', () => {
    const found = new Set(['a', 'b']);
    const t = new Map([['account:h', new Map([['a', take(true)], ['b', take(false)], ['c', take(true)]])]]);
    expect(rankHolders(found, t)[0]).toMatchObject({ covered: 2, whole: 1, own: 3 });
  });

  it('groups holders that share an address, through a chain, and leaves the rest alone', () => {
    const groups = groupByAddress(new Map([
      ['account:1', new Set(['ip-a'])],
      ['account:2', new Set(['ip-a', 'ip-b'])],
      ['account:3', new Set(['ip-b'])],
      ['account:4', new Set(['ip-z'])],
      ['account:5', new Set()],
    ]));
    expect(groups).toHaveLength(1);
    expect([...groups[0]].sort()).toEqual(['account:1', 'account:2', 'account:3']);
  });

  it('never prints an address that sits in user_id unless names were asked for', () => {
    expect(holderLabel('account:697d9ca23ae651930d9afc0d')).toBe('account:697d9ca23ae651930d9afc0d');
    const masked = holderLabel('account:someone@example.org');
    expect(masked).toMatch(/^account:~[0-9a-f]{10}$/);
    expect(masked).not.toContain('example');
    expect(holderLabel('account:someone@example.org', true)).toBe('account:someone@example.org');
    const unpooled = ['key', 'k1'].join(':'); // a key whose account is unknown keeps its own label
    expect(holderLabel(unpooled)).toBe(unpooled);
  });
});
