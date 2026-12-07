/**
 * A work page names its Wikidata WORK item (#1689) only when there is exactly one, and never one
 * on the withheld list (edition items, untyped items, redirects: scripts/audit/work-id-qid-class.mjs).
 */
import { describe, it, expect } from 'vitest';
import { workWikidataId, isWithheldWorkQid, wikidataItemUrl } from '@/lib/work-wikidata';
import withheld from '@/lib/work-qid-withheld.json';

describe('workWikidataId', () => {
  it('names the QID every edition shares', () => {
    expect(workWikidataId({ editionWorkIds: ['Q184742', 'Q184742'] })).toBe('Q184742');
  });

  it('names nothing for a local or legacy work id', () => {
    expect(workWikidataId({ editionWorkIds: ['local:a:agrippa:de-occulta-philosophia'] })).toBeNull();
    expect(workWikidataId({ editionWorkIds: ['turba-philosophorum'] })).toBeNull();
    expect(workWikidataId({ editionWorkIds: ['KR5a0001'] })).toBeNull();
  });

  it('names nothing when the editions on the page carry more than one work id', () => {
    expect(workWikidataId({ editionWorkIds: ['Q184742', 'Q861986'] })).toBeNull();
    expect(workWikidataId({ editionWorkIds: ['Q184742', 'local:a:ovid:metamorphoses'] })).toBeNull();
    expect(workWikidataId({ editionWorkIds: ['Q184742', undefined] })).toBeNull();
  });

  it('names nothing for a page with no editions', () => {
    expect(workWikidataId({ editionWorkIds: [] })).toBeNull();
  });

  it('reads a canon entry by its QIDs, ignoring its legacy and local ids', () => {
    expect(workWikidataId({ canonWorkIds: ['Q371884'], editionWorkIds: [] })).toBe('Q371884');
    expect(workWikidataId({ canonWorkIds: ['Q184742', 'ovid-metamorphoses', 'local:a:ovid:metamorphoses'], editionWorkIds: ['Q184742', 'ovid-metamorphoses'] })).toBe('Q184742');
    expect(workWikidataId({ canonWorkIds: ['plato-republic'], editionWorkIds: ['plato-republic'] })).toBeNull();
  });

  it('names nothing for a canon entry that lists two QIDs', () => {
    expect(workWikidataId({ canonWorkIds: ['Q184742', 'Q861986'], editionWorkIds: [] })).toBeNull();
  });

  it('withholds an id the audit fails, on a plain page and on a canon page', () => {
    // Q16547641 "The Iliad of Homer" is an edition item, and it is the canon Iliad entry's id
    expect(isWithheldWorkQid('Q16547641')).toBe(true);
    expect(workWikidataId({ editionWorkIds: ['Q16547641'] })).toBeNull();
    expect(workWikidataId({ canonWorkIds: ['Q16547641', 'homer-homer-iliad-odyssey'], editionWorkIds: [] })).toBeNull();
  });

  it('rejects a malformed id', () => {
    expect(workWikidataId({ editionWorkIds: ['Q184742 '] })).toBeNull();
    expect(workWikidataId({ editionWorkIds: ['https://www.wikidata.org/wiki/Q184742'] })).toBeNull();
  });
});

describe('work-qid-withheld.json', () => {
  it('holds one well-formed row per QID', () => {
    const rows: { qid: string; kind: string; label: string; why: string }[] = withheld.ids;
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.qid)).size).toBe(rows.length);
    for (const r of rows) {
      expect(r.qid).toMatch(/^Q\d+$/);
      expect(['edition', 'not_a_work', 'no_p31', 'redirected', 'missing', 'wrong_item']).toContain(r.kind);
      expect(r.why.length).toBeGreaterThan(0);
    }
  });
});

describe('wikidataItemUrl', () => {
  it('builds the item page URL', () => {
    expect(wikidataItemUrl('Q8275')).toBe('https://www.wikidata.org/wiki/Q8275');
  });
});
