/**
 * The after-states table's flags (v3#2273). MARKER TO CHECK: the record title's marker rests on
 * one string test (`isEnglishBook`), so a row is flagged where `books.language` is empty, mixed,
 * or a kind of English. The generator's own copy of that test must agree with the builder's.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs maintenance script, no types
import { markerToCheck, isEnglishBook as tableIsEnglish, flagsFor } from '../../scripts/maintenance/repair-zenodo-records-2181.after-states.mjs';
import { isEnglishBook } from '@/lib/translation-pane-state';

describe('MARKER TO CHECK (v3#2273)', () => {
  it('flags empty, mixed and kinds of English; passes one plain language', () => {
    for (const l of ['', '  ', null, undefined]) expect(markerToCheck(l), String(l)).toBe('language empty');
    for (const l of ['English/Latin', 'Latin/English', 'German/Latin', 'Welsh/English', 'Latin, Greek', 'Latin and Greek']) expect(markerToCheck(l), l).toBe('more than one language');
    for (const l of ['Middle English', 'Early Modern English', 'English (modernized)']) expect(markerToCheck(l), l).toBe('a kind of English');
    for (const l of ['Latin', 'German', 'English', 'english']) expect(markerToCheck(l), l).toBeNull();
  });

  it("the table's marker test is the builder's", () => {
    for (const l of ['', 'English', 'english', 'English/Latin', 'Latin/English', 'Middle English', 'Early Modern English', 'Latin']) {
      expect(tableIsEnglish(l), l).toBe(isEnglishBook(l));
    }
  });

  it('names the language and the marker the row gets', () => {
    const e = { id: '1', files: ['x.pdf'], before: { title: 'T', creators: [] }, after: { title: 'T [English translation by Source Library]', creators: [] } };
    expect(flagsFor(e, { language: 'Latin/English' })).toContain('MARKER TO CHECK (more than one language: "Latin/English" → [English translation by Source Library])');
    expect(flagsFor(e, { language: 'Latin' }).some((f: string) => f.startsWith('MARKER'))).toBe(false);
  });
});

describe('flags carried over from the first table', () => {
  it('every un-inverted creator is named, and a lost inversion is found by its words', () => {
    const p = (name: string) => ({ person_or_org: { name, type: 'personal', family_name: name } });
    const e = {
      id: '1', files: ['joachim-of-fiore-scholarly-v1.0.0.pdf'],
      before: { title: 'English Translation of Joachim', creators: [p('Fiore, Joachim of'), p('Marsico, Anselmus of')] },
      after: { title: 'Joachim of Fiore [English translation by Source Library]', creators: [p('Joachim of Fiore'), p('Anselmus of Marsico')] },
    };
    const flags = flagsFor(e, { language: 'Latin' });
    expect(flags).toContain('NAME NOT INVERTED: Joachim of Fiore, Anselmus of Marsico');
    expect(flags).toContain('INVERSION LOST (was Family, Given): Joachim of Fiore, Anselmus of Marsico');
    expect(flags.some((f: string) => f.startsWith('TITLE ≠ FILE NAME'))).toBe(false);
  });
});
