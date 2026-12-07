/**
 * Reader-facing surfaces print a USTC number only when it is verified as the
 * edition we hold (#1685).
 *
 * A blind, seeded draw of 60 stored numbers (2026-12-03) found 18% pointing at
 * a different work and 17% at another printing of the same work. Isidore's
 * Etymologiae (Venice, Locatellus, 1493) was linked to De summo bono. So the
 * Cite menu, the bibliographic panel, OAI, IIIF and JSON-LD read one helper,
 * which trusts `edition_external_ids.ustc_scope: 'edition'` and nothing else.
 */
import { describe, it, expect } from 'vitest';
import { citableUstcId, citableUstcUrl } from '@/lib/ustc-citation';
import { generateCitations } from '@/lib/citation';
import type { Book } from '@/lib/types';

describe('citableUstcId', () => {
  it('returns the number when the stored scope is edition and the ids agree', () => {
    expect(citableUstcId({ ustc_id: '994160', edition_external_ids: { ustc: '994160', ustc_scope: 'edition' } })).toBe('994160');
  });

  it('accepts a numeric ustc_id (the field is stored as both)', () => {
    expect(citableUstcId({ ustc_id: 751824, edition_external_ids: { ustc: '751824', ustc_scope: 'edition' } })).toBe('751824');
  });

  it('withholds an unverified number', () => {
    expect(citableUstcId({ ustc_id: '766814', edition_external_ids: { ustc: '766814', ustc_scope: 'unverified' } })).toBeNull();
  });

  it('withholds a number with no recorded scope', () => {
    expect(citableUstcId({ ustc_id: '608142' })).toBeNull();
    expect(citableUstcId({ ustc_id: '608142', edition_external_ids: null })).toBeNull();
    expect(citableUstcId({ ustc_id: '608142', edition_external_ids: { ustc: '608142' } })).toBeNull();
  });

  it('withholds a number edited after it was verified', () => {
    // ustc_id is editable; the verification belongs to the number it was made for.
    expect(citableUstcId({ ustc_id: '766814', edition_external_ids: { ustc: '994160', ustc_scope: 'edition' } })).toBeNull();
  });

  it('returns null for missing, empty or malformed ids', () => {
    expect(citableUstcId(null)).toBeNull();
    expect(citableUstcId({})).toBeNull();
    expect(citableUstcId({ ustc_id: '', edition_external_ids: { ustc: '', ustc_scope: 'edition' } })).toBeNull();
    expect(citableUstcId({ ustc_id: 'USTC 1', edition_external_ids: { ustc: 'USTC 1', ustc_scope: 'edition' } })).toBeNull();
  });

  it('builds the edition URL only for a citable number', () => {
    expect(citableUstcUrl({ ustc_id: '994160', edition_external_ids: { ustc: '994160', ustc_scope: 'edition' } }))
      .toBe('https://www.ustc.ac.uk/editions/994160');
    expect(citableUstcUrl({ ustc_id: '994160' })).toBeNull();
  });
});

describe('generateCitations and USTC', () => {
  const base = {
    id: 'bk1', slug: 'etymologiae', title: 'Etymologiae', author: 'Isidorus Hispalensis',
    published: '1493', language: 'Latin', publisher: 'Bonetus Locatellus', place_published: 'Venice',
  } as unknown as Book;
  const cite = (book: Book) => generateCitations(book, 5, 'bk1', 'pg1', 'https://sourcelibrary.org');

  it('prints a verified number in the imprint and the BibTeX note', () => {
    const c = cite({ ...base, ustc_id: '994160', edition_external_ids: { ustc: '994160', ustc_scope: 'edition' } } as Book);
    expect(c.chicago).toContain('USTC 994160');
    expect(c.bibtex).toContain('USTC 994160');
  });

  it('prints no USTC number when it is unverified', () => {
    const c = cite({ ...base, ustc_id: '766814', edition_external_ids: { ustc: '766814', ustc_scope: 'unverified' } } as Book);
    for (const text of Object.values(c)) {
      if (typeof text === 'string') expect(text).not.toContain('USTC');
    }
  });
});
