/**
 * The image half of the USTC imprint check (#1842): parsing the reader's answers, comparing what is printed with a
 * record, and the leaf-count tie-break. Cases are from the #1804 gate.
 */
import { describe, it, expect } from 'vitest';
import {
  lastJson, sheetLeaves, sheetLeaves2, namedLeaves, cleanRead, fieldState, yearState, combine,
  imageAllowsEdition, imageAllowsLoose, sidesFromPagination, countFit, leafTieBreak, labelRecords,
} from '../../scripts/catalog-coverage/ustc-image-check.mjs';

describe('parsing the reader', () => {
  it('takes the LAST JSON object when the model corrects itself', () => {
    const text = '{"title":96,"colophon":96,"why":"x"}\n\nCorrection: the title leaf is not clear.\n\n{"title":2,"colophon":96,"why":"y"}';
    expect(lastJson(text)).toEqual({ title: 2, colophon: 96, why: 'y' });
  });
  it('handles nested objects and returns null on prose', () => {
    expect(lastJson('ok {"records":{"A":{"place":"agrees"}}} done')).toEqual({ records: { A: { place: 'agrees' } } });
    expect(lastJson('no json here')).toBeNull();
  });
  it('first sheet = first 8 and last 4 leaves; second sheet = leaves 9-16 and the 8 before the last 4', () => {
    const nums = Array.from({ length: 30 }, (_, i) => i + 1);
    expect(sheetLeaves(nums)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 27, 28, 29, 30]);
    expect(sheetLeaves2(nums)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 19, 20, 21, 22, 23, 24, 25, 26]);
    expect(sheetLeaves([1, 2, 3])).toEqual([1, 2, 3]);
    expect(sheetLeaves2([1, 2, 3])).toEqual([]);
  });
  it('a short book: the second sheet never repeats a leaf of the first', () => {
    const nums = Array.from({ length: 14 }, (_, i) => i + 1);
    const first = new Set(sheetLeaves(nums));
    expect(sheetLeaves2(nums).some((n) => first.has(n))).toBe(false);
  });
  it('named leaves must be leaves of the book', () => {
    expect(namedLeaves({ title: 2, colophon: 96 }, [1, 2, 3])).toEqual([2]);
    expect(namedLeaves({ title: '5', colophon: 5 }, [5])).toEqual([5]);
    expect(namedLeaves(null, [1])).toEqual([]);
  });
});

describe('what counts as an imprint', () => {
  it('a privilege naming Geneva and Chauvin is not an imprint (#1804 third check)', () => {
    const r = cleanRead({ leaf_kind: 'privilege', printed_imprint: true, place: 'Geneue', printer: 'Artus Chauvin', date: '1560' });
    expect(r?.counts).toBe(false);
    expect(r?.place).toBeNull();
  });
  it('a title page that prints no imprint still counts, with its fields empty', () => {
    const r = cleanRead({ leaf_kind: 'title_page', printed_imprint: false, place: 'Hagenoae', printer: 'Secerius', title_words: 'Opus' });
    expect(r).toMatchObject({ counts: true, place: null, printer: null, title_words: 'Opus' });
  });
  it('an unknown kind is "other" and does not count', () => {
    expect(cleanRead({ leaf_kind: 'spine', place: 'Basel' })?.counts).toBe(false);
  });
});

describe('comparing the printed words with a record', () => {
  it('"agrees" stands only when the matched words are in the transcription', () => {
    expect(fieldState('agrees', 'Zürych', 'Getruckt zu Zürych')).toBe('agrees');
    expect(fieldState('agrees', 'Zürich', 'Basileae')).toBe('not_printed');
    expect(fieldState('agrees', null, 'Zürych')).toBe('not_printed');
    expect(fieldState('differs', null, 'Basileae')).toBe('differs');
    expect(fieldState('differs', null, null)).toBe('not_printed');
  });
  it('the year is compared in code', () => {
    expect(yearState('M. D. XCII', 1592)).toBe('agrees');
    expect(yearState('Anno M. DC. LI.', 1650)).toBe('differs');
    expect(yearState(null, 1650)).toBe('not_printed');
  });
  it('combine: title page first, colophon fills the gaps, a differing leaf wins', () => {
    const reads = [
      { leaf: 2, read: { counts: true, leaf_kind: 'title_page', place: null, printer: 'ALDVS', date: null } },
      { leaf: 516, read: { counts: true, leaf_kind: 'colophon', place: 'Venetiis', printer: 'in aedibus Aldi', date: 'M.D.XIIII' } },
    ];
    const cmp = { 2: { printer: 'agrees', matched: { printer: 'ALDVS' }, title: 'same' }, 516: { place: 'agrees', printer: 'agrees', matched: { place: 'Venetiis', printer: 'Aldi' } } };
    const ic = combine(reads, cmp, { year: 1514 });
    expect(ic).toMatchObject({ leaf: 2, place: 'agrees', printer: 'agrees', year: 'agrees', title: 'same', printer_text: 'ALDVS' });
    expect(combine(reads, cmp, { year: 1515 }).year).toBe('differs');
  });
  it('a title page calling the work another is not overruled by a colophon (Redman bound first, #1842)', () => {
    const reads = [
      { leaf: 5, read: { counts: true, leaf_kind: 'title_page', place: 'ANTVERPIAE', printer: 'Withagius', date: 'M. D. LV.' } },
      { leaf: 60, read: { counts: true, leaf_kind: 'colophon', place: 'Antverpiae', printer: 'Withagius', date: null } },
    ];
    const cmp = { 5: { place: 'agrees', printer: 'agrees', matched: { place: 'ANTVERPIAE', printer: 'Withagius' }, title: 'other' }, 60: { place: 'agrees', printer: 'agrees', matched: { place: 'Antverpiae', printer: 'Withagius' }, title: 'same' } };
    expect(combine(reads, cmp, { year: 1555 }).title).toBe('other');
  });
});

describe('the rule', () => {
  const ok = { place: 'agrees', printer: 'agrees', year: 'agrees', title: 'same' };
  it('printer with place or year, nothing differing', () => {
    expect(imageAllowsEdition(ok)).toBe(true);
    expect(imageAllowsEdition({ ...ok, place: 'not_printed' })).toBe(true);
    expect(imageAllowsEdition({ ...ok, place: 'not_printed', year: 'not_printed' })).toBe(false);
    expect(imageAllowsEdition({ ...ok, printer: 'not_printed' })).toBe(false);
    expect(imageAllowsEdition({ ...ok, year: 'differs' })).toBe(false);
  });
  it('another work by the same printer in the same year is refused (12 of 13 gate decoys)', () => {
    expect(imageAllowsEdition({ ...ok, title: 'other' })).toBe(false);
    expect(imageAllowsLoose({ ...ok, title: 'other' })).toBe(false);
    expect(imageAllowsEdition({ ...ok, title: 'unknown' })).toBe(true);
  });
  it('the loose rule takes a place alone', () => {
    expect(imageAllowsLoose({ place: 'agrees', printer: 'not_printed', year: 'not_printed', title: 'unknown' })).toBe(true);
  });
});

describe('leaf count', () => {
  it('reads USTC paginations as printed sides', () => {
    expect(sidesFromPagination('ff. [8] 474 [10]')).toBe(984);
    expect(sidesFromPagination('pp. [8] 30 [2]')).toBe(40);
    expect(sidesFromPagination('pp. 1073 [23]')).toBe(1096);
    expect(sidesFromPagination('pp. xvi, 200')).toBe(216);
    expect(sidesFromPagination('pp. [16] 101 (= 110) [18]')).toBe(144);
    expect(sidesFromPagination('pp. 397 [=794].')).toBe(794);
    expect(sidesFromPagination(null)).toBeNull();
    expect(sidesFromPagination('sig. A-Z8')).toBeNull();
  });
  it('positive control: 37 images pick the Oxford quarto 3094344 over the Amsterdam reprint 3093907', () => {
    const t = leafTieBreak(37, [{ sn: 3094344, pagination: 'pp. [8] 30 [2]' }, { sn: 3093907, pagination: 'pp. [10] 73 [1]' }]);
    expect(t.sn).toBe(3094344);
  });
  it('positive control: 985 images pick 4285 (ff. [8] 474 [10]) over 731 (pp. 1073 [23])', () => {
    const t = leafTieBreak(985, [{ sn: 4285, pagination: 'ff. [8] 474 [10]' }, { sn: 731, pagination: 'pp. 1073 [23]' }]);
    expect(t.sn).toBe(4285);
  });
  it('the openings reading fails both controls, so the count is of sides', () => {
    expect(leafTieBreak(37, [{ sn: 1, pagination: 'pp. [8] 30 [2]' }, { sn: 2, pagination: 'pp. [10] 73 [1]' }], 'openings').sn).not.toBe(1);
  });
  it('no decision when a candidate has no count or several fit', () => {
    expect(leafTieBreak(40, [{ sn: 1, pagination: 'pp. 40' }, { sn: 2, pagination: null }]).why).toBe('no_count');
    expect(leafTieBreak(40, [{ sn: 1, pagination: 'pp. 40' }, { sn: 2, pagination: 'ff. [20]' }]).why).toBe('several_fit');
    expect(countFit(0, 'pp. 40')).toBeNull();
  });
});

describe('the comparer is not told which record was chosen', () => {
  it('labels are a fixed shuffle by book, not the judge order', () => {
    const recs = [{ sn: 10 }, { sn: 20 }, { sn: 30 }];
    const a = labelRecords('book-1', recs), b = labelRecords('book-1', [...recs].reverse());
    expect(a.map((r) => r.sn)).toEqual(b.map((r) => r.sn));
    expect(a.map((r) => r.label)).toEqual(['A', 'B', 'C']);
  });
});
