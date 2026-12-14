/**
 * The wider USTC candidate search (v3 #1829): each of the four measured additions finds what the
 * narrow search missed, and the page facts come from stored OCR or an earlier judge's quotes only.
 */
import { describe, it, expect } from 'vitest';
import {
  yearsOf, stems, surStems, buildWideIndex, proposeWide, factsFromCheck, parseFacts, leafWords, titleLeaf,
} from '../../scripts/catalog-coverage/ustc-wide-search.mjs';

const ed = (sn: number, o: Record<string, unknown>) => ({ sn, author_1: null, title: '', imprint: '', place: null, printer_1: null, year: 1600, format: null, pagination: null, language_1: 'Latin', work_cluster_id: null, ...o });
// Filler editions so that title words are rare (idf > 4 needs a corpus of more than ~55 editions per word).
const filler = Array.from({ length: 400 }, (_, i) => ed(9_000_000 + i, { author_1: `Filler${i}, Anon`, title: `Varia ${i} commentarius generalis`, year: 1500 + (i % 200) }));
const sns = (r: Array<{ sn: number }>) => r.map((c) => c.sn);

describe('yearsOf: an edition is filed under the years its imprint brackets', () => {
  it('reads [=YYYY] and YYYY [YYYY]', () => {
    expect(yearsOf(ed(1, { year: 1535, imprint: 'Basel, Froben, 1535 [=1635]' })).sort()).toEqual([1535, 1635]);
    expect(yearsOf(ed(1, { year: 1551, imprint: 'Lyon, Rouillé, 1551 [1552]' })).sort()).toEqual([1551, 1552]);
    expect(yearsOf(ed(1, { year: 1600, imprint: 'Paris, s.n., 1600' }))).toEqual([1600]);
  });
});

describe('name stems', () => {
  it('cuts every name word to five letters, either order', () => {
    expect(stems('Quintilian')).toContain('quint');
    expect(surStems('Quintilianus, Marcus Fabius')).toEqual(['quint']);
    expect(surStems('Basilius (Caesariensis)')).toEqual(['basil']);
    expect(stems('Martin Luther')).toEqual(expect.arrayContaining(['marti', 'luthe']));
  });
});

describe('proposeWide', () => {
  const E = [
    ...filler,
    // Quintilian, 1641: our record has the English name form and a title USTC words differently.
    ed(851768, { author_1: 'Quintilianus, Marcus Fabius', title: 'Institutionum oratoriarum libri duodecim', imprint: 'Lugduni Batavorum, Hackius, 1641', place: 'Leiden', printer_1: 'Hack, Franciscus', year: 1641 }),
    // Two same-year printings of one work: the page's printer must put Elzevir first.
    ed(1001, { author_1: 'Grotius, Hugo', title: 'De iure belli ac pacis libri tres', imprint: 'Amsterdam, Blaeu, 1634', place: 'Amsterdam', printer_1: 'Blaeu, Willem', year: 1634 }),
    ed(1002, { author_1: 'Grotius, Hugo', title: 'De iure belli ac pacis libri tres', imprint: 'Lugduni Batavorum, ex officina Elzeviriana, 1634', place: 'Leiden', printer_1: 'Elzevier, Bonaventura', year: 1634 }),
    // Catalogued under a bracketed year.
    ed(2001, { author_1: 'Wier, Johann', title: 'De praestigiis daemonum', imprint: 'Basel, Oporinus, 1563 [=1568]', place: 'Basel', printer_1: 'Oporinus, Johannes', year: 1563 }),
    // Our catalogue title is no use ("Opera"); the page's title words find it.
    ed(3001, { author_1: 'Cicero, Marcus Tullius', title: 'Epistolae ad familiares cum Manutii scholiis', imprint: 'Venetiis, apud Aldum, 1579', place: 'Venezia', printer_1: 'Manuzio, Aldo', year: 1579 }),
  ];
  const U = buildWideIndex(E);

  it('finds an author whose name is in another form (stem, either order)', () => {
    const r = proposeWide(U, { title: 'The institutes of oratory', author: 'Quintilian', year: 1641 });
    expect(sns(r)).toContain(851768);
  });

  it('an author match alone is let through at an equal year only', () => {
    expect(sns(proposeWide(U, { title: 'Opera', author: 'Quintilian', year: 1641 }))).toContain(851768);
    expect(sns(proposeWide(U, { title: 'Opera', author: 'Quintilian', year: 1642 }))).not.toContain(851768);
  });

  it('ranks the printing whose printer and place our page prints first', () => {
    const b = { title: 'De iure belli ac pacis', author: 'Grotius, Hugo', year: 1634 };
    const none = proposeWide(U, b);
    expect(sns(none)).toEqual(expect.arrayContaining([1001, 1002]));
    const r = proposeWide(U, b, { place: 'LUGDUNI BATAVORUM', printer: 'Ex officina Elzeviriana' });
    expect(r[0].sn).toBe(1002);
    expect(r[0].score).toBeGreaterThan(r[1].score);
  });

  it('a printer formula word ("ex officina") is not evidence', () => {
    const r = proposeWide(U, { title: 'De iure belli ac pacis', author: 'Grotius, Hugo', year: 1634 }, { printer: 'ex officina typographica' });
    expect(r.find((c) => c.sn === 1001)!.score).toBe(r.find((c) => c.sn === 1002)!.score);
  });

  it('finds an edition under the year its imprint brackets, and under the year our page prints', () => {
    expect(sns(proposeWide(U, { title: 'De praestigiis daemonum', author: 'Wier, Johann', year: 1568 }))).toContain(2001);
    expect(sns(proposeWide(U, { title: 'De praestigiis daemonum', author: 'Wier, Johann', year: 1590 }, { year: 1563 }))).toContain(2001);
  });

  it("uses the page's title words when our catalogue title is no use", () => {
    const b = { title: 'Opera', author: null, year: 1579 };
    expect(sns(proposeWide(U, b))).not.toContain(3001);
    expect(sns(proposeWide(U, b, { title: 'EPISTOLAE AD FAMILIARES cum Pauli Manutii scholiis' }))).toContain(3001);
  });

  it('no year, no search', () => {
    expect(proposeWide(U, { title: 'De praestigiis daemonum', author: 'Wier', year: null })).toEqual([]);
  });

  it('returns at most five, sorted by score', () => {
    const r = proposeWide(U, { title: 'Varia commentarius generalis', author: 'Filler1', year: 1600 });
    expect(r.length).toBeLessThanOrEqual(5);
    for (let i = 1; i < r.length; i++) expect(r[i - 1].score).toBeGreaterThanOrEqual(r[i].score);
  });
});

describe('factsFromCheck: an earlier judge quote is reused, an unconfirmed one is not', () => {
  const leaves = [{ n: 3, text: '<page-type>title_page</page-type>\nDE IVRE BELLI AC PACIS LIBRI TRES\nLVGDVNI BATAVORVM Ex officina Elzeviriana M.DC.XXXIV' }];
  const j = { sn: 1002, candidates: [{ sn: 1002, place: 'Leiden' }], imprint_check: { place: 'agrees', printer: 'unconfirmed', place_on_page: 'LVGDVNI BATAVORVM', printer_on_page: 'Elzevir', year_on_page: 'M.DC.XXXIV', leaf: 3 } };
  it('keeps the confirmed place, the modern place of the chosen record and the year; drops the unconfirmed printer', () => {
    const f = factsFromCheck(j, leaves)!;
    expect(f).toMatchObject({ source: 'judge-check', place: 'LVGDVNI BATAVORVM', printer: null, place_modern: 'Leiden', year: 1634 });
    expect(f.title).toMatch(/BELLI AC PACIS/);
  });
  it('a place that differs gives no modern place', () => {
    expect(factsFromCheck({ ...j, imprint_check: { ...j.imprint_check, place: 'differs' } }, leaves)!.place_modern).toBeNull();
  });
  it('no check, no facts', () => {
    expect(factsFromCheck({ sn: 1 }, leaves)).toBeNull();
  });
});

describe('parseFacts', () => {
  it('reads one line of JSON, converts the year, nulls the empty', () => {
    const f = parseFacts('{"kind":"title_page","title_leaf":3,"author":"","title":"De iure","place":"Lugduni","place_modern":"Leiden","printer":"Elzevir","year_printed":"M.DC.XXXIV","year":"1634"}')!;
    expect(f).toMatchObject({ source: 'model-ocr', title_leaf: 3, author: null, place_modern: 'Leiden', year: 1634 });
  });
  it('a year outside 1440–1710 is dropped; prose is not facts', () => {
    expect(parseFacts('{"year": 1820}')!.year).toBeNull();
    expect(parseFacts('no imprint here')).toBeNull();
  });
});

describe('the title leaf and its first words', () => {
  it('prefers a leaf OCR tagged as the title page', () => {
    const leaves = [
      { n: 1, text: 'Ex libris bibliothecae publicae, with a long owner note of more than forty letters here.' },
      { n: 2, text: '<page-type>title_page</page-type>\nTRACTATUS DE MAGIA NATURALI' },
    ];
    expect(titleLeaf(leaves)?.n).toBe(2);
    expect(leafWords('<margin>note</margin>\nONE TWO THREE', 2)).toBe('ONE TWO');
  });
});
