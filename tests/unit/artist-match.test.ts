import { describe, it, expect } from 'vitest';
import {
  artistAuthorRegex,
  artistAuthorFilter,
  reversedArtistAuthorFilter,
  casePrefixBounds,
} from '@/lib/artist-match';

// The prefix ranges exist only so the author index can bound the query
// (#1498). The /i regex still decides the match, so the one thing that can go
// wrong is a range set that misses a casing the regex accepts: that author's
// works would silently drop off the page. These cases pin that coverage.
function inBounds(bounds: RegExp[], s: string) {
  return bounds.some(b => b.test(s));
}

function filterMatches(filter: ReturnType<typeof artistAuthorFilter>, author: string) {
  if (!filter) return false;
  const [prefix, full] = filter.$and as Array<{ author: any }>;
  const re = new RegExp(full.author.$regex, `${full.author.$options}u`);
  return inBounds(prefix.author.$in, author) && re.test(author);
}

describe('artistAuthorFilter', () => {
  it('keeps the same regex as artistAuthorRegex', () => {
    const f = artistAuthorFilter('Albrecht-Dürer')!;
    expect((f.$and[1] as any).author).toEqual(artistAuthorRegex('Albrecht-Dürer'));
  });

  it('matches every casing the regex matches', () => {
    for (const [slug, author] of [
      ['albrecht-durer', 'Albrecht Durer'],
      ['LEONARDO-DA-VINCI', 'Leonardo da Vinci'],
      ['Leonardo-da-Vinci', 'LEONARDO DA VINCI'],
      ['Abbas-Al-Musavi', 'Abbas Al-Musavi'],
      ['ägidius-sadeler', 'Ägidius Sadeler'],
      ['J.-B.-Oudry', 'j. b. oudry'],
      ['sabinus', 'ſabinus'],         // long s folds to s
      ['kircher', 'Kircher'],         // Kelvin sign folds to k
      ['σωκράτης', 'ΣΩΚΡΆΤΗΣ'],
    ]) {
      expect(filterMatches(artistAuthorFilter(slug), author), `${slug} vs ${author}`).toBe(true);
    }
  });

  it('does not match a different name', () => {
    expect(filterMatches(artistAuthorFilter('William-Blake'), 'William Blakeley')).toBe(false);
    expect(filterMatches(artistAuthorFilter('William-Blake'), 'Wilhelm Blake')).toBe(false);
  });

  it('returns null for placeholders', () => {
    expect(artistAuthorFilter('Various')).toBeNull();
    expect(artistAuthorFilter('')).toBeNull();
  });

  it('bounds the reversed form on the surname', () => {
    const f = reversedArtistAuthorFilter('Albrecht-Dürer');
    expect(filterMatches(f, 'Dürer, Albrecht')).toBe(true);
    expect(filterMatches(f, 'DÜRER, ALBRECHT')).toBe(true);
    expect(reversedArtistAuthorFilter('Raphael')).toBeNull();
  });
});

describe('casePrefixBounds', () => {
  it('covers each casing of the first three characters only', () => {
    const b = casePrefixBounds('Goltzius');
    expect(b.length).toBe(8);
    for (const s of ['Goltzius', 'GOLTZIUS', 'gOl', 'goL']) expect(inBounds(b, s)).toBe(true);
    expect(inBounds(b, 'Gold')).toBe(true); // a range, not a match: the regex decides
    expect(inBounds(b, 'Gal')).toBe(false);
  });

  it('escapes regex metacharacters in the prefix', () => {
    const b = casePrefixBounds('(F.');
    expect(inBounds(b, '(F.x')).toBe(true);
    expect(inBounds(b, 'aFbx')).toBe(false);
  });
});
