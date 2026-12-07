// #1344: Commons camera timestamps and Wikidata QS strings were stored as the date of museum artworks.
import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs script lib, no types
import { cleanArtworkDate, commonsCreationDate, wikidataTimeToDate } from '../../scripts/lib/artwork-date.mjs';

describe('cleanArtworkDate', () => {
  it('drops a camera/server timestamp', () => {
    expect(cleanArtworkDate('2022-02-25 05:43:23')).toEqual({ kind: 'camera', published: null, year: null });
    expect(cleanArtworkDate('Taken on 19 September 2012, 19:48:53').kind).toBe('camera');
  });

  it('splits a Wikidata QS string into its human text and year', () => {
    expect(cleanArtworkDate('16th centurydate QS:P571,+1550-00-00T00:00:00Z/7')).toEqual({ kind: 'qs', published: '16th century', year: 1550 });
    expect(cleanArtworkDate('1717 AD (1121 AH) (Ottoman Empireera QS:P2348,Q12560)')).toEqual({ kind: 'qs', published: '1717 AD (1121 AH) (Ottoman Empire)', year: 1717 });
    expect(cleanArtworkDate('before 1932date QS:P,+1932-00-00T00:00:00Z/7,P1326,+1932-00-00T00:00:00Z/9').published).toBe('before 1932');
  });

  it('treats a digital-era Commons year as the photograph, but keeps it from a museum', () => {
    expect(cleanArtworkDate('2006-05', { fromCommons: true }).kind).toBe('camera');
    expect(cleanArtworkDate('1931-04', { fromCommons: false })).toEqual({ kind: 'ok', published: '1931-04', year: 1931 });
    expect(cleanArtworkDate('1901-01-01', { fromCommons: true }).year).toBe(1901);
  });

  it('keeps ordinary dates', () => {
    expect(cleanArtworkDate('c. 1517-20')).toEqual({ kind: 'ok', published: 'c. 1517-20', year: 1517 });
    expect(cleanArtworkDate('').kind).toBe('empty');
  });
});

describe('commonsCreationDate', () => {
  it('never falls back to the file timestamp', () => {
    expect(commonsCreationDate({ DateTime: { value: '2015-02-05 20:01:04' } }).published).toBeNull();
  });
});

describe('wikidataTimeToDate', () => {
  it('formats by precision', () => {
    expect(wikidataTimeToDate('+1511-00-00T00:00:00Z', 9)).toEqual({ published: '1511', year: 1511 });
    expect(wikidataTimeToDate('+1590-00-00T00:00:00Z', 8)).toEqual({ published: '1590s', year: 1590 });
    expect(wikidataTimeToDate('+1550-00-00T00:00:00Z', 7)).toEqual({ published: '16th century', year: 1550 });
    expect(wikidataTimeToDate('-0440-00-00T00:00:00Z', 9)).toEqual({ published: '440 BCE', year: -440 });
  });
});
