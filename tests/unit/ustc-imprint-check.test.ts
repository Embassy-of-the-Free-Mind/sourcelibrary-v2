/**
 * The imprint half of the USTC edition rule (#1796).
 *
 * The three books below are from the 60-book check of stored numbers (#1685,
 * rows B23, B30 and B39): each has the catalogue record's YEAR and is another
 * printing. The year-only rule gave all three `edition` scope. Under the rule
 * here none of them may get it.
 */
import { describe, it, expect } from 'vitest';
import { ustcEditionLink, pageYear as pageYearTs } from '@/lib/edition-key';
import {
  foldLetters, quoteInText, quoteLeaf, imprintCheck, imprintAllowsEdition, expectedScope, headAndFoot, pickLeaves, isCoverSheet, twinOf, pageYear, storedOutcome,
} from '../../scripts/catalog-coverage/ustc-imprint-check.mjs';

const link = (year: number, ustcYear: number, imprint_check?: { place?: string; printer?: string; year_on_page?: string | null }) =>
  ustcEditionLink({ title: 'X', author: 'Y', year, ustc_id: 1, ustc_match: { ustc_year: ustcYear, confidence: 'high', imprint_check } });

describe('the three same-year, other-printing books of #1685', () => {
  it('B23 Idrisi, Geographia Nubiensis, Paris 1619: same place and year, another printer', () => {
    const page = 'GEOGRAPHIA NVBIENSIS ... PARISIIS, Ex Typographia Hieronymi Blageart, propè Collegium Rhemense. M. DC. XIX.';
    // USTC 6005372: Paris, Pépingué, Théodore, 1619.
    const check = imprintCheck({ place: 'agrees', page_place: 'PARISIIS', printer: 'differs', page_printer: 'Ex Typographia Hieronymi Blageart' }, page);
    expect(check).toMatchObject({ place: 'agrees', printer: 'differs' });
    expect(imprintAllowsEdition(check)).toBe(false);
    const r = link(1619, 1619, check);
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/printer on our page differs/);
  });

  it('B30 Anhaltische Cantzley, 1621: the title page names no place or printer', () => {
    const page = 'Fürstl: Anhaltische gehaimbe Cantzley / Das ist: Begründte anzaig ... Gedruckt im Jar M.DC.XXI.';
    // USTC 1943490: München, s.n., 1621.
    const check = imprintCheck({ place: 'not_on_page', page_place: null, printer: 'not_on_page', page_printer: null }, page);
    expect(imprintAllowsEdition(check)).toBe(false);
    expect(link(1621, 1621, check)?.scope).toBe('unverified');
  });

  it('B39 Erasmus, Explanatio symboli, 1533: Basel and Froben on our page, Paris and Blaubloom in the record', () => {
    const page = 'DILVCIDA ET PIA EXPLANATIO SYMBOLI ... BASILEAE EX OFFICINA FROBENIANA ANNO M.D.XXXIII';
    // USTC 181414: Paris, Blaubloom, Louis, 1533.
    const check = imprintCheck({ place: 'differs', page_place: 'BASILEAE', printer: 'differs', page_printer: 'EX OFFICINA FROBENIANA' }, page);
    expect(imprintAllowsEdition(check)).toBe(false);
    const r = link(1533, 1533, check);
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/place and printer on our page differ/);
  });

  it('a judge that calls B30 a match anyway cannot quote a place the page does not print', () => {
    const page = 'Fürstl: Anhaltische gehaimbe Cantzley ... Gedruckt im Jar M.DC.XXI.';
    const check = imprintCheck({ place: 'agrees', page_place: 'München', printer: 'not_on_page' }, page);
    expect(check.place).toBe('unconfirmed');
    expect(link(1621, 1621, check)?.scope).toBe('unverified');
  });
});

describe('what does reach edition scope', () => {
  it('year equal, place and printer read on the page and agreeing', () => {
    const page = 'ISIDORI ... Impressus Venetiis per Bonetum Locatellum ... MCCCCXCIII';
    const check = imprintCheck({ place: 'agrees', page_place: 'Venetiis', printer: 'agrees', page_printer: 'per Bonetum Locatellum', page_year: 'MCCCCXCIII', leaf: 203 }, page);
    expect(check).toMatchObject({ place: 'agrees', printer: 'agrees', leaf: 203, year_on_page: 'MCCCCXCIII' });
    const r = link(1493, 1493, check);
    expect(r?.scope).toBe('edition');
    expect(r?.reason).toMatch(/place and printer agree/);
  });

  it('the printer is enough when the place is not on the page, if the year is printed beside it', () => {
    expect(link(1607, 1607, { place: 'not_on_page', printer: 'agrees', year_on_page: 'CIƆ. IƆCVII' })?.scope).toBe('edition');
    expect(link(1600, 1600, { place: 'unconfirmed', printer: 'agrees', year_on_page: '1600' })?.scope).toBe('edition');
  });

  it('a printer read with neither place nor year is not an imprint (#1804: a publisher\'s advertisement leaf)', () => {
    // Glanvill, Philosophia pia, 1671: leaf 251 is "Books Printed for James Collins", a list of other titles.
    const check = { place: 'not_on_page', printer: 'agrees', year_on_page: null };
    const r = link(1671, 1671, check);
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/neither the place nor the year/);
    expect(imprintAllowsEdition(check, 1671)).toBe(false);
  });

  it('a year the page prints must be the USTC year (#1804: M.DC.VIII on the page, 1603 in the record)', () => {
    // Damascenus, Barlaam und Josaphat, Konstanz, Kalt: our record and USTC 2013651 say 1603; the title page prints 1608.
    const check = { place: 'agrees', printer: 'agrees', year_on_page: 'M. D. CVIII' };
    const r = link(1603, 1603, check);
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/prints 1608/);
    expect(imprintAllowsEdition(check, 1603)).toBe(false);
    expect(expectedScope({ bookYear: 1603, ustcYear: 1603, check })).toBe('unverified');
    // An unread year (a chronogram, a Hebrew date) withholds nothing when place and printer agree.
    expect(link(1651, 1651, { place: 'agrees', printer: 'agrees', year_on_page: 'בשנת הושיע יהודא לפ\'ק' })?.scope).toBe('edition');
  });

  it('a place alone is not enough (#1804: 4 of 17 such "places" were a dedication, a dating clause or a cover sheet)', () => {
    const r = link(1600, 1600, { place: 'agrees', printer: 'not_on_page' });
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/place alone does not verify/);
    expect(link(1600, 1600, { place: 'agrees', printer: 'unconfirmed' })?.scope).toBe('unverified');
    expect(imprintAllowsEdition({ place: 'agrees', printer: 'not_on_page' })).toBe(false);
  });

  it('a year that differs by one is stored, never trusted, whatever the imprint says', () => {
    expect(link(1600, 1601, { place: 'agrees', printer: 'agrees' })?.scope).toBe('unverified');
    expect(expectedScope({ bookYear: 1600, ustcYear: 1601, check: { place: 'agrees', printer: 'agrees' } })).toBe('unverified');
  });

  it('no imprint check at all (every match stored before #1796) is unverified', () => {
    expect(link(1600, 1600)?.scope).toBe('unverified');
    expect(expectedScope({ bookYear: 1600, ustcYear: 1600, check: null })).toBe('unverified');
  });
});

describe('the script rule and the stamping rule are one rule', () => {
  const states = ['agrees', 'differs', 'not_on_page', 'unconfirmed', undefined] as const;
  it('imprintAllowsEdition agrees with ustcEditionLink on every combination', () => {
    for (const place of states) for (const printer of states) for (const twin_sn of [undefined, 42]) for (const year_on_page of [undefined, 'M. DC.', 'M. DC. VIII', 'Anno 1600']) {
      const check = { place, printer, twin_sn, year_on_page } as { place?: string; printer?: string; twin_sn?: number; year_on_page?: string };
      expect(link(1600, 1600, check)?.scope === 'edition', `place ${place}, printer ${printer}, year ${year_on_page}`).toBe(imprintAllowsEdition(check, 1600));
      expect(expectedScope({ bookYear: 1600, ustcYear: 1600, check })).toBe(link(1600, 1600, check)?.scope);
    }
  });
  it('an empty check, a null one and a hand-typed state never promote, on either side', () => {
    for (const check of [{}, null, { place: 'Agrees' }, { place: 'yes', printer: 'ok' }] as const) {
      expect(imprintAllowsEdition(check)).toBe(false);
      expect(link(1600, 1600, check as { place?: string })?.scope).toBe('unverified');
    }
  });
  it('a low-confidence match is unverified whatever the imprint says', () => {
    const r = ustcEditionLink({ title: 'X', author: 'Y', year: 1600, ustc_id: 1, ustc_match: { ustc_year: 1600, confidence: 'low', imprint_check: { place: 'agrees', printer: 'agrees' } } });
    expect(r?.scope).toBe('unverified');
  });
});

describe('the quote must stand on the leaf the judge named', () => {
  // A Lyon book that prints a Venetian privilege: "Venetiis" is in the text, but not in the imprint.
  const leaves = [
    { n: 3, text: 'OPERA OMNIA ... LVGDVNI, apud Seb. Gryphium, M.D.XLII.' },
    { n: 4, text: 'Privilegium ... datum Venetiis die XII Maii' },
  ];
  it('found on the named leaf: agrees', () => {
    expect(imprintCheck({ place: 'agrees', page_place: 'LVGDVNI', printer: 'agrees', page_printer: 'apud Seb. Gryphium', leaf: 3 }, leaves))
      .toMatchObject({ place: 'agrees', printer: 'agrees', leaf: 3 });
  });
  it('found only on another leaf than the one named: unconfirmed', () => {
    const check = imprintCheck({ place: 'agrees', page_place: 'Venetiis', printer: 'not_on_page', leaf: 3 }, leaves);
    expect(check.place).toBe('unconfirmed');
    expect(imprintAllowsEdition(check)).toBe(false);
  });
  it('a quote stitched from two leaves is not a quote', () => {
    expect(quoteLeaf('M.D.XLII. Privilegium', leaves)).toBeNull();
  });
  it('no leaf named, or a leaf that was not shown: any one shown leaf will do', () => {
    expect(quoteLeaf('Lugduni', leaves)).toBe(3);
    expect(quoteLeaf('Lugduni', leaves, 99)).toBe(3);
  });
});

describe('pickLeaves: the title page is shown even behind a binding and endpapers', () => {
  const leaf = (page_number: number, data: string) => ({ page_number, ocr: { data } });
  const prose = 'Sacrosancto ecclesiae Iesu Christi senatui Guilielmus Postellus salutem dicit, et pacem in Domino sempiternam. ';
  // The shape of Postel, Sacrarum apodixeon, Paris 1543 (book 69b51e38…): the old picker showed leaves 1 to 5.
  const front = [
    leaf(1, '<language>Latin</language>\n<page-type>text</page-type>\n<meta>Library shelfmark label on book cover</meta>\n\n<insert>Mor. 46</insert>'),
    leaf(2, '<language>None</language>\n<page-type>blank</page-type>\n\n<image-desc>A full-page decorative marbled endpaper from the binding, with a combed pattern in red, blue and ochre.</image-desc>'),
    leaf(3, '<language>None</language>\n<page-type>blank</page-type>\n\n<image-desc>A sheet of hand-marbled paper, common in historical bookbinding, with swirls of colour.</image-desc>'),
    leaf(4, '<language>Latin</language>\n<page-type>text</page-type>\n\n->C.B.<-\n\n->moral<-\n->46<-'),
    leaf(5, `<language>Latin</language>\n<page-type>text</page-type>\n\nEx Legato Fr. Jos. Desbillons transii ad Bibliothecam Electoralem Palatinam anno 1789, ${prose}`),
    leaf(6, '<language>French</language>\n<page-type>text</page-type>\n<meta>Handwritten shelfmark or inventory number on a flyleaf</meta>\n\nD. 2201\navoir'),
    leaf(7, '<language>Latin</language>\n<page-type>title-page</page-type>\n\n<image-desc>The text is framed by an architectural woodcut border.</image-desc>\n\nSACRArum apodixeon, seu Euclidis christiani Lib. II.\n\nPARISIIS\nExcudebat ipsi authori Petrus Gromorsus sub Phoenicis signo, iuxta scholas Remenses\n1543.'),
    leaf(8, `<language>Latin</language>\n<page-type>text</page-type>\n\n${prose}`),
    leaf(9, `<language>Latin</language>\n<page-type>dedication</page-type>\n\n${prose.repeat(3)}`),
    leaf(10, `<language>Latin</language>\n<page-type>preface</page-type>\n\n${prose.repeat(3)}`),
    leaf(11, `<language>Latin</language>\n<page-type>text</page-type>\n\n${prose.repeat(3)}`),
  ];
  it('shows the tagged title page and skips the cover, the endpapers and the shelfmark leaves', () => {
    const got = pickLeaves(front).map((l) => l.n);
    expect(got).toEqual([5, 7, 8, 9, 10]);
    const check = imprintCheck(
      { place: 'agrees', page_place: 'PARISIIS', printer: 'agrees', page_printer: 'Excudebat ipsi authori Petrus Gromorsus', leaf: 7 },
      pickLeaves(front),
    );
    expect(check).toMatchObject({ place: 'agrees', printer: 'agrees', leaf: 7 });
  });
  it('a title page with only a few words is still shown, and the text shown is the OCR as stored', () => {
    const short = [leaf(1, '<page-type>title-page</page-type>\n\nDE ANIMA\nBasileae 1538'), leaf(2, prose.repeat(2))];
    expect(pickLeaves(short)).toEqual([{ n: 1, text: short[0].ocr.data }, { n: 2, text: short[1].ocr.data }]);
  });
  it('without any tag it falls back to the first leaves with printed words', () => {
    const plain = [leaf(1, '<image-desc>Brown calf binding with a paper label on the spine, worn at the corners.</image-desc>'), leaf(2, prose), leaf(3, prose)];
    expect(pickLeaves(plain).map((l) => l.n)).toEqual([2, 3]);
  });
  it('at the back: the tagged colophon and the last leaves with words; a leaf is never shown twice', () => {
    const back = [
      leaf(120, prose), leaf(121, '<page-type>colophon</page-type>\n\nImpressum Venetiis per Bonetum Locatellum'), leaf(122, prose), leaf(123, prose), leaf(124, prose),
      leaf(125, '<page-type>blank</page-type>\n<image-desc>Rear pastedown with a bookplate and some later pencil notes.</image-desc>'),
    ];
    expect(pickLeaves(front, back).map((l) => l.n)).toEqual([5, 7, 8, 9, 10, 121, 123, 124]);
    const tiny = [leaf(1, prose), leaf(2, prose)];
    expect(pickLeaves(tiny, tiny).map((l) => l.n)).toEqual([1, 2]);
  });
  it('leaves numbered from below zero are taken in page order', () => {
    const odd = [leaf(-3, prose), leaf(-2, '<page-type>title-page</page-type>\n\nTITVLVS Lugduni 1550'), leaf(-1, prose)];
    expect(pickLeaves(odd).map((l) => l.n)).toEqual([-3, -2, -1]);
  });
});

describe('a modern cover sheet is not an imprint (#1804)', () => {
  // Gate case C62: an e-rara cover sheet on leaf 1 repeats the catalogue; the real title page is leaf 6.
  const leaves = [
    { n: 1, text: 'www.e-rara.ch Gründliche ... Beschreibung des ... Cometen Trew, Abdias Nürnberg, Im Jahr 1665 ETH-Bibliothek Zürich Persistent Link: https://doi.org/10.3931/e-rara-103189' },
    { n: 6, text: 'Gründliche ... Beschreibung ... Nürnberg / In Verlegung Michael und Johann Friderich Endtern. Im Jahr 1665.' },
  ];
  it('a place or printer quoted off the cover sheet is unconfirmed', () => {
    const check = imprintCheck({ place: 'agrees', page_place: 'Nürnberg, Im Jahr 1665', printer: 'not_on_page', leaf: 1 }, leaves);
    expect(check.place).toBe('unconfirmed');
    // A BSB/MDZ slip: Bopp, Trifons Adlholzianus, gate case C16.
    expect(isCoverSheet('Bayerische StaatsBibliothek MDZ Münchener DigitalisierungsZentrum Digitale Bibliothek Bopp, Georg, ... Saltzburg 1620 [i.e. 1629] urn:nbn:de:bvb:12-bsb10331988-2')).toBe(true);
  });
  it('the same words on the real title page count', () => {
    const check = imprintCheck({ place: 'agrees', page_place: 'Nürnberg', printer: 'agrees', page_printer: 'Johann Friderich Endtern', leaf: 6 }, leaves);
    expect(check).toMatchObject({ place: 'agrees', printer: 'agrees' });
  });
  it('an early printed leaf is not a cover sheet', () => {
    expect(isCoverSheet('VENETIIS, apud Aldi filios, M.D.XLVI. Cum privilegio')).toBe(false);
    expect(isCoverSheet('Gedruckt zu Basel durch Sebastianum Henricpetri')).toBe(false);
    // Watermarks and ownership stamps the OCR describes on REAL title pages (five false alarms in the gate).
    expect(isCoverSheet('<meta>Digitized by Google watermark in the bottom right margin.</meta> # GASPARIS ... AMSTELODAMI')).toBe(false);
    expect(isCoverSheet('ANNO M. DC. VII. <image-desc>Modern rectangular library stamp from the "Bayerische Staatsbibliothek"</image-desc>')).toBe(false);
    expect(isCoverSheet('Early European Books, Copyright © 2011 ProQuest LLC. Images reproduced by courtesy of the Biblioteca Nazionale Centrale, Firenze.')).toBe(false);
  });
});

describe('a handwritten note is not an imprint (#1804)', () => {
  // Gate case N03: a BSB bookplate leaf; the librarian's pencil attribution is OCR'd as an <insert>.
  const leaves = [{ n: 2, text: '<page-type>title-page</page-type>\n->BIBLIOTHECA<-\n->REGIA<-\n->MONACENSIS<-\n\n<note>The following text is handwritten in ink at the bottom of the page:</note>\n<insert>Hain *555 GW 735</insert>\n<insert>[Augsburg: Johann Froschauer, um 1500.]</insert>\n\n<vocab>Johann Froschauer</vocab>' }];
  it('a place or printer that stands only in an insert, note or vocab block is unconfirmed', () => {
    const check = imprintCheck({ place: 'agrees', page_place: 'Augsburg', printer: 'agrees', page_printer: 'Johann Froschauer', leaf: 2 }, leaves);
    expect(check).toMatchObject({ place: 'unconfirmed', printer: 'unconfirmed' });
  });
  it('the printed words of the same leaf still count', () => {
    expect(imprintCheck({ place: 'agrees', page_place: 'MONACENSIS', printer: 'not_on_page', leaf: 2 }, leaves).place).toBe('agrees');
  });
});

describe('two USTC records our page cannot tell apart (#1804)', () => {
  // Gate: Wittenberg, Schrödter, 1693 — the judge itself called 2574022 "an identical duplicate record".
  const chosen = { sn: 2686262, year: 1693, place: 'Wittenberg', printer_1: 'Schrödter, Christian', title: 'Disputatio Theologica De Aeterna Dei Praedestinatione' };
  const twin = { ...chosen, sn: 2574022 };
  const otherRespondent = { ...chosen, sn: 1, title: 'Disputatio Physica De Magnete Et Eius Viribus' };
  const otherPrinter = { ...chosen, sn: 2, printer_1: 'Fincel, Christian' };
  it('finds a twin: same year, place, printer and title', () => {
    expect(twinOf(chosen, [chosen, otherRespondent, twin])).toBe(2574022);
  });
  it('a different title, printer or year is not a twin: the page can choose', () => {
    expect(twinOf(chosen, [chosen, otherRespondent, otherPrinter, { ...twin, year: 1694 }])).toBeNull();
  });
  it('a twin keeps the number unverified, on both sides of the rule', () => {
    const check = { place: 'agrees', printer: 'agrees', twin_sn: 2574022 };
    expect(imprintAllowsEdition(check)).toBe(false);
    const r = link(1693, 1693, check);
    expect(r?.scope).toBe('unverified');
    expect(r?.reason).toMatch(/cannot tell the two records apart/);
  });
});

describe('quoteInText', () => {
  it('ignores case, accents, u/v, i/j, long s, spaces and line breaks', () => {
    expect(quoteInText('Venetiis', 'IMPRESSVM VENE-\nTIIS apud Aldum')).toBe(true);
    expect(quoteInText('apud Iuntas', 'Florentiæ apud Jvntas')).toBe(true);
    expect(quoteInText('Basileæ', 'BASILEAE per Ioannem Oporinum')).toBe(true);
    expect(quoteInText('Gedruckt zu Straſsburg', 'Gedruckt zu Strassburg bey Lazarus Zetzner')).toBe(true);
  });
  it('works on scripts other than Latin', () => {
    expect(quoteInText('באמשטרדם', 'נדפס באמשטרדם בבית מנשה בן ישראל')).toBe(true);
    expect(foldLetters('Ἐν Βενετίᾳ')).toBe('ενβενετια');
  });
  it('refuses a quote that is not there, and one too short to be a quote', () => {
    expect(quoteInText('Lugduni', 'Parisiis, apud Simonem Colinaeum')).toBe(false);
    expect(quoteInText('s.n.', 's.n.')).toBe(false);
    expect(quoteInText(null, 'anything')).toBe(false);
  });
});

describe('headAndFoot', () => {
  it('keeps the foot of a long title page, where the imprint stands', () => {
    const leaf = `TITLE ${'lorem ipsum '.repeat(400)} VENETIIS, apud Aldum, M.D.XV.`;
    const cut = headAndFoot(leaf);
    expect(cut.length).toBeLessThan(1700);
    expect(cut).toContain('VENETIIS, apud Aldum');
    expect(headAndFoot('short leaf')).toBe('short leaf');
  });
});

describe('pageYear (one parser on both sides)', () => {
  const cases: [string | null, number | null][] = [
    ['M. D. CVIII', 1608], ['MCCCCXCIII', 1493], ['1 6 0 7', 1607], ['1597', 1597], ['CIƆ. IƆCVII', 1607],
    ['A. M. DC. LXXXVII.', 1687], ['Cal. Augusti. Anno M. D. XIIII.', 1514], ['MENSE MARTIO. ANNO M. D. LI.', 1551],
    ['M D L X I I', 1562], ['M. DC. XXXI.', 1631], ['בשנת הושיע יהודא לפ\'ק', null], ['Anno', null], [null, null], ['MMXXVI', null],
    // Forms read off the #1804 gate's title pages.
    ['M DC LXXXIIX', 1688], ['MDCXCIIX', 1698], ['Anno CIƆ. IƆC. XXXC.', 1670], ['A. C. M. D. C. XCIII.', 1693],
    ['cIɔIɔCLXXXII', 1682], ['clɔ Iɔ C LXXXI', 1681], ['cIↃ IↃc LXXVIII', 1678], ['∞ D L X X', 1570],
    ['M.cccc.lxxxxiiii', 1494], ['M.ID.', 1499], ['M. D. XXvj.', 1526], ['CID IDC L', null], ['Anno 165[4]', null],
  ];
  it('reads Arabic and Roman dates and refuses the rest', () => {
    for (const [s, y] of cases) { expect(pageYear(s), String(s)).toBe(y); expect(pageYearTs(s), String(s)).toBe(y); }
  });
});

describe('storedOutcome (apply --stored, #1804 step 4)', () => {
  const A = { sn: 111, year: 1560, place: 'Basel', printer_1: 'Johann Oporinus', title: 'De re metallica libri XII' };
  const B = { sn: 222, year: 1560, place: 'Venezia', printer_1: 'Aldo Manuzio', title: 'De re metallica libri XII' };
  const both = { place: 'agrees', printer: 'agrees' };
  const row = (over: Record<string, unknown>) => ({ verdict: 'same_edition', year: 1560, stored_sn: 111, candidates: [B, A], imprint_check: both, ...over });

  it('confirms the stored number when the judge picks it unprompted, and the page verifies it', () => {
    const r = storedOutcome(row({ sn: 111 }));
    expect(r.outcome).toBe('confirm');
    expect(r.scope).toBe('edition');
  });

  it('confirms but leaves it unverified when the printer was not read', () => {
    const r = storedOutcome(row({ sn: 111, imprint_check: { place: 'agrees', printer: 'not_on_page' } }));
    expect(r.outcome).toBe('confirm');
    expect(r.scope).toBe('unverified');
  });

  it('replaces the stored number when the judge picks another record as the same edition', () => {
    const r = storedOutcome(row({ sn: 222 }));
    expect(r.outcome).toBe('replace');
    expect(r.c?.sn).toBe(222);
  });

  it('keeps the number on any other verdict, and never promotes it', () => {
    for (const verdict of ['other_edition', 'different_work', 'unsure', 'unparsed']) {
      expect(storedOutcome(row({ verdict, sn: 111 }))).toMatchObject({ outcome: 'keep', scope: 'unverified' });
    }
  });

  it('keeps the number when the picked record is more than a year off', () => {
    const r = storedOutcome(row({ sn: 111, year: 1575 }));
    expect(r).toMatchObject({ outcome: 'keep', scope: 'unverified' });
  });

  it('a stored number with a twin among the candidates is confirmed but not verified', () => {
    const twin = { ...A, sn: 333 };
    const r = storedOutcome(row({ sn: 111, candidates: [A, twin] }));
    expect(r.outcome).toBe('confirm');
    expect(r.check?.twin_sn).toBe(333);
    expect(r.scope).toBe('unverified');
  });

  it('compares numbers as numbers whether stored as string or int', () => {
    expect(storedOutcome(row({ sn: 111, stored_sn: '111' })).outcome).toBe('confirm');
  });
});
