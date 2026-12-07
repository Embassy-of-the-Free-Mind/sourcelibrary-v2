/**
 * A book's `sameAs` names the same EDITION elsewhere (#1653): its USTC record and its Wikidata edition
 * item. Artwork records also carry `wikidata_id`, unchecked (#1344), so the Wikidata URI is emitted only
 * for a book with pages, and only for a well-formed Q id.
 */
import { describe, it, expect } from 'vitest';
import { editionSameAs } from '@/components/seo/SchemaOrgMetadata';

describe('editionSameAs', () => {
  it('lists USTC and the Wikidata edition item for a book with pages', () => {
    expect(editionSameAs({
      ustc_id: '676383',
      edition_external_ids: { ustc: '676383', ustc_scope: 'edition' },
      wikidata_id: 'Q51462438',
      pages_count: 19,
    })).toEqual([
      'https://www.ustc.ac.uk/editions/676383',
      'https://www.wikidata.org/wiki/Q51462438',
    ]);
  });

  it('leaves out a USTC number not verified as this edition (#1685)', () => {
    expect(editionSameAs({
      ustc_id: '676383',
      edition_external_ids: { ustc: '676383', ustc_scope: 'unverified' },
      pages_count: 19,
    })).toEqual([]);
    expect(editionSameAs({ ustc_id: '676383', pages_count: 19 })).toEqual([]);
  });

  it('leaves out the Wikidata id of a record with no pages (an artwork)', () => {
    expect(editionSameAs({ wikidata_id: 'Q3665579', pages_count: 0 })).toEqual([]);
  });

  it('leaves out a malformed id', () => {
    expect(editionSameAs({ wikidata_id: 'Q51462438 ', pages_count: 5 })).toEqual([]);
    expect(editionSameAs({ wikidata_id: 'https://www.wikidata.org/wiki/Q1', pages_count: 5 })).toEqual([]);
  });

  it('is empty when there is nothing to join on', () => {
    expect(editionSameAs({ pages_count: 10 })).toEqual([]);
  });
});
