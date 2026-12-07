import { describe, it, expect } from 'vitest';
import { yearFromRaw, displayYear, withDerivedYear } from '@/lib/bph-year';

describe('yearFromRaw', () => {
  it('takes the first four-digit year of a catalogued date', () => {
    expect(yearFromRaw('1578')).toBe(1578);
    expect(yearFromRaw('1903-1912')).toBe(1903);
    expect(yearFromRaw('[ca. 1670]')).toBe(1670);
    expect(yearFromRaw('1909-26')).toBe(1909);
    expect(yearFromRaw('n.d. (ca. 1950)')).toBe(1950);
  });

  it('gives null when there is no year to sort by', () => {
    expect(yearFromRaw('n.d.')).toBeNull();
    expect(yearFromRaw('[ca. 165-]')).toBeNull();
    expect(yearFromRaw(null)).toBeNull();
    expect(yearFromRaw('')).toBeNull();
  });
});

describe('displayYear', () => {
  it('shows the catalogued wording over the number', () => {
    expect(displayYear({ year: 1903, year_raw: '1903-1912' })).toBe('1903-1912');
    expect(displayYear({ year: 1737, year_raw: '[1737]' })).toBe('[1737]');
  });

  it('falls back to the number, and to null', () => {
    expect(displayYear({ year: 1578, year_raw: null })).toBe('1578');
    expect(displayYear({ year: 1578, year_raw: '  ' })).toBe('1578');
    expect(displayYear({ year: null, year_raw: null })).toBeNull();
  });
});

describe('withDerivedYear', () => {
  it('derives year from an edited year_raw (the editor form path)', () => {
    const out = withDerivedYear({ year_raw: { from: null, to: ' 1903-1912 ', source: 'title page' } });
    expect(out.year_raw.to).toBe('1903-1912');
    expect(out.year).toEqual({ from: null, to: 1903, source: 'derived from year_raw' });
  });

  it('clears year when the date becomes n.d. or empty', () => {
    expect(withDerivedYear({ year_raw: { from: null, to: 'n.d.' } }).year.to).toBeNull();
    const cleared = withDerivedYear({ year_raw: { from: null, to: '' } });
    expect(cleared.year_raw.to).toBeNull();
    expect(cleared.year.to).toBeNull();
  });

  it('follows a bare year edit into year_raw so the page does not show stale wording', () => {
    const out = withDerivedYear({ year: { from: null, to: 1650 } });
    expect(out.year_raw).toEqual({ from: null, to: '1650', source: 'derived from year' });
  });

  it('leaves a change that sets both, or neither, alone', () => {
    const both = { year: { from: null, to: 1650 }, year_raw: { from: null, to: '[1650]' } };
    expect(withDerivedYear(both)).toBe(both);
    const neither = { title: { from: null, to: 'X' } };
    expect(withDerivedYear(neither)).toBe(neither);
  });
});
