/**
 * The work-id class audit (#8325, #1689), on frozen Wikidata answers: an edition item fails, a work
 * passes, and a failing id that is not on the withheld list counts as exposed. This is the audit's
 * positive control: a run that reports 0 exposed must be able to report 1.
 */
import { describe, it, expect } from 'vitest';
import { kindOf, exposure } from '../../scripts/audit/work-id-qid-class.mjs';

const item = (p31: string[], extra: Record<string, unknown> = {}) => ({
  claims: { P31: p31.map((id) => ({ mainsnak: { datavalue: { value: { id } } } })) },
  ...extra,
});
const isWork = (q: string) => q === 'Q7725634'; // literary work
const isEdition = (q: string) => q === 'Q3331189'; // version, edition or translation

describe('kindOf', () => {
  it('passes a work', () => {
    expect(kindOf(item(['Q7725634']), isWork, isEdition)).toBeNull();
  });
  it('fails an edition item', () => {
    expect(kindOf(item(['Q3331189']), isWork, isEdition)).toBe('edition');
  });
  it('reports an item typed as both, without failing it', () => {
    expect(kindOf(item(['Q7725634', 'Q3331189']), isWork, isEdition)).toBe('mixed');
  });
  it('fails a person, an untyped item, a redirect and a deleted item', () => {
    expect(kindOf(item(['Q5']), isWork, isEdition)).toBe('not_a_work');
    expect(kindOf(item([]), isWork, isEdition)).toBe('no_p31');
    expect(kindOf(item(['Q7725634'], { redirects: { from: 'Q1', to: 'Q2' } }), isWork, isEdition)).toBe('redirected');
    expect(kindOf({ missing: '' }, isWork, isEdition)).toBe('missing');
  });
});

describe('exposure', () => {
  const withheld = [
    { qid: 'Q10', kind: 'edition', label: 'an edition' },
    { qid: 'Q11', kind: 'wrong_item', label: 'a wrong item' },
  ];

  it('is clean when every failing id is withheld', () => {
    const r = exposure([{ qid: 'Q10', kind: 'edition' }], withheld, ['Q10', 'Q11', 'Q20']);
    expect(r.exposed).toEqual([]);
    expect(r.stale).toEqual([]);
  });

  it('counts a failing id that is not on the list as exposed', () => {
    const r = exposure([{ qid: 'Q10', kind: 'edition' }, { qid: 'Q30', kind: 'no_p31' }], withheld, ['Q10', 'Q11', 'Q30']);
    expect(r.exposed.map((x: { qid: string }) => x.qid)).toEqual(['Q30']);
  });

  it('does not count a mixed id as exposed', () => {
    const r = exposure([{ qid: 'Q10', kind: 'edition' }, { qid: 'Q40', kind: 'mixed' }], withheld, ['Q10', 'Q11', 'Q40']);
    expect(r.exposed).toEqual([]);
  });

  it('calls a row stale when its id is re-keyed away or now passes', () => {
    // Q10 no longer fails; Q11 (a reader's finding) is no longer carried
    const r = exposure([], withheld, ['Q10']);
    expect(r.stale).toEqual([
      { qid: 'Q10', label: 'an edition', why: 'now passes the audit' },
      { qid: 'Q11', label: 'a wrong item', why: 'no book carries it' },
    ]);
  });

  it('keeps a reader-found wrong item withheld while books still carry it, though the audit passes it', () => {
    const r = exposure([], withheld, ['Q11']);
    expect(r.stale.map((x: { qid: string }) => x.qid)).toEqual(['Q10']);
  });
});
