// #504: place, publisher and year read from the source library's own record. Each provider's parser runs on a record
// saved from the provider (tests/fixtures/source-record-imprint/, trimmed to the metadata it reads).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseMdzManifest,
  parseEraraManifest,
  parseGoettingenManifest,
  parseIaMetadata,
  parseHeidelbergManifest,
  parseVaticanManifest,
  cleanImprintValue,
  finishImprint,
  splitImprintStatement,
  planFill,
  recordSource,
  // @ts-expect-error — .mjs script lib, no types
} from '../../scripts/lib/source-record-imprint.mjs';

const fx = (name: string) => JSON.parse(readFileSync(join(__dirname, '../fixtures/source-record-imprint', name), 'utf8'));

describe('MDZ / BSB manifests', () => {
  it('reads Published + Date and keeps the first of two Published entries (Papin 1695, bsb10843010)', () => {
    const r = parseMdzManifest(fx('mdz-bsb10843010.json'));
    expect(r).toMatchObject({ place: 'Cassellae', publisher: 'Jacob Estienne', year: 1695, published: '1695' });
    expect(r.notes.join(' ')).toMatch(/2 Published entries.*Marbvrgi Cattorvm/);
  });

  it('treats a bare Published as a place and unwraps brackets ([Antwerpen], [1579])', () => {
    const r = parseMdzManifest(fx('mdz-bsb00084770.json'));
    expect(r).toMatchObject({ place: 'Antwerpen', publisher: null, year: 1579, published: '1579' });
  });

  it('reads a bracketed incunable imprint with a ca. date', () => {
    const r = parseMdzManifest(fx('bsb-bsb00101239.json'));
    expect(r).toMatchObject({ place: 'Rom', publisher: 'Adam Rot', year: 1471, published: 'ca. 1471/74' });
    expect(r.raw).toMatchObject({ place: '[Rom]', publisher: '[Adam Rot]', date: '[ca. 1471/74]' });
  });

  it('reads the older stored Creation shape ("imprint<br/>date")', () => {
    expect(parseMdzManifest(fx('mdz-creation-stored-1.json'))).toMatchObject({ place: 'Antwerpen', year: 1579 });
    // "Antverpiae//Antwerpen//" gives alternate forms; the first is as printed.
    expect(parseMdzManifest(fx('mdz-creation-stored-2.json'))).toMatchObject({ place: 'Antverpiae', publisher: 'Aegidius Radaeus', year: 1575 });
  });
});

describe('e-rara manifests (Impressum)', () => {
  it('splits "[Genève] : [Louis Cruse], 1507" and takes the date from the tail', () => {
    expect(parseEraraManifest(fx('e-rara-stored-2.json'))).toMatchObject({ place: 'Genève', publisher: 'Louis Cruse', year: 1507 });
  });

  it('refuses a misfiled name in the place slot ("[Cruse, Louis] : [Genève]")', () => {
    const r = parseEraraManifest(fx('e-rara-stored-1.json'));
    expect(r.place).toBeNull();
    expect(r.notes.join(' ')).toMatch(/place-has-comma/);
    expect(r.year).toBe(1513);
  });
});

describe('Göttingen manifests (Ort / Verlag / Jahr)', () => {
  it('reads the three pairs and strips the search link around the publisher', () => {
    expect(parseGoettingenManifest(fx('goettingen-stored-1.json'))).toMatchObject({ place: 'Weissenfelsae', publisher: 'Brühlius', year: 1679 });
  });

  it('treats [S.l.] as no place', () => {
    const r = parseGoettingenManifest(fx('goettingen-PPN664356419.json'));
    expect(r.place).toBeNull();
    expect(r.year).toBe(1661);
    expect(r.notes.join(' ')).toMatch(/stated-absent/);
  });
});

describe('Internet Archive metadata', () => {
  it('splits a fully bracketed "Place : Printer" statement', () => {
    expect(parseIaMetadata(fx('ia-libriinofficinar2015esti.json'))).toMatchObject({ place: 'Lutetiae', publisher: 'in officina Roberti Stephani', year: 1546 });
  });

  it('drops a colophon date clause from the publisher', () => {
    expect(parseIaMetadata(fx('ia-aristotelousmcha00aris.json'))).toMatchObject({ place: 'Exscriptum Venetiis', publisher: 'in domo Aldi Manutii', year: 1497 });
  });

  it('keeps the publisher as printed, trailing ellipsis trimmed', () => {
    const r = parseIaMetadata(fx('ia-logiaiesousaying00gren.json'));
    expect(r.place).toBe('London');
    expect(r.publisher).toBe('Published for the Egypt Exploration Fund by Henry Frowde, Amen Corner');
  });

  it('a record with a date and no publisher gives only the year', () => {
    expect(parseIaMetadata(fx('ia-dli.pahar.0755.json'))).toMatchObject({ place: null, publisher: null, year: 1873 });
  });

  it('a publisher with no colon stays a publisher, and a scanner is never an imprint', () => {
    expect(parseIaMetadata({ metadata: { publisher: 'Oxford University Press', date: '1912' } })).toMatchObject({ place: null, publisher: 'Oxford University Press' });
    expect(parseIaMetadata({ metadata: { publisher: 'Digital Library of India', date: '1912' } }).publisher).toBeNull();
    expect(parseIaMetadata({ metadata: { publisher: 'University Microfilms', date: '1904' } }).publisher).toBeNull();
    // the uploader's own year is not the edition's (carlyle-signs-of-the-times-1829: date 2023, added 2023)
    expect(parseIaMetadata({ metadata: { date: '2023', addeddate: '2023-12-29 20:18:16', publisher: 'X' } }).year).toBeNull();
    expect(parseIaMetadata({ metadata: { date: '2006', addeddate: '2019-01-01', publisher: 'New York : Penguin Books' } }).year).toBe(2006);
  });
});

describe('cleaning', () => {
  it('handles stated-absent, conjecture, glosses and in-word expansions', () => {
    expect(cleanImprintValue('[s.l.]').value).toBeNull();
    expect(cleanImprintValue('s.n.').value).toBeNull();
    expect(cleanImprintValue('[Halle?]').reason).toBe('conjectural');
    expect(cleanImprintValue('Argentorati [Strassburg]', { role: 'place' }).value).toBe('Argentorati');
    expect(cleanImprintValue('Nur[e]mberga', { role: 'place' }).value).toBe('Nuremberga');
    expect(cleanImprintValue('Lugduni Batavorum.', { role: 'place' }).value).toBe('Lugduni Batavorum');
    // e-rara / GDZ wording seen in the dry run
    expect(cleanImprintValue('[Erscheinungsort nicht ermittelbar]').reason).toBe('stated-absent');
    expect(cleanImprintValue('[Verlag nicht ermittelbar]').reason).toBe('stated-absent');
    expect(cleanImprintValue('Franckfurt am Mäyn; Franckfurt am Mäyn', { role: 'place' }).value).toBe('Franckfurt am Mäyn');
    expect(cleanImprintValue('Franckfurt; [Ulm]; Leipzig', { role: 'place' }).value).toBe('Franckfurt; Leipzig');
  });

  it('refuses a colophon or a place-plus-printer in the place slot (dry run, 2026-11-18)', () => {
    const place = (s: string) => cleanImprintValue(s, { role: 'place' });
    expect(place('Impressum ... per Johannem Gregorium de gregorijs fratres').reason).toBe('place-not-a-place-name');
    expect(place('Venedig Andreas Torresanus und Bartholomaeus de Blavis').reason).toBe('place-not-a-place-name');
    expect(place('In vrbe moguntina inclite nacionis germanice').reason).toBe('place-not-a-place-name');
    expect(place('Imprinted at London').reason).toBe('place-not-a-place-name');
    expect(place('Imprynted at London').reason).toBe('place-not-a-place-name');
    expect(place('Con privilegio. En Madrid').reason).toBe('place-not-a-place-name');
    expect(place('Getruckt zü Strassburg').reason).toBe('place-not-a-place-name');
    expect(place('Drukowano w Krolewcu').reason).toBe('place-not-a-place-name');
    expect(place('Excussum opus Mexici').reason).toBe('place-not-a-place-name');
    expect(place('In Cesena MDCCLXXX-MDCCLXXXI').reason).toBe('place-not-a-place-name');
    expect(place('England').reason).toBe('place-is-a-country');
    expect(place('Korea').reason).toBe('place-is-a-country');
    expect(place('En Mexico').value).toBe('Mexico');
    expect(place('(Paris)').value).toBe('Paris');
    expect(place('London u.a').value).toBe('London');
    expect(place('Halle an der Saale').value).toBe('Halle an der Saale');
    expect(place('London; New York').value).toBe('London; New York');
  });

  it('keeps only the first of two imprints in one statement', () => {
    const r = splitImprintStatement('Francofurti : Wechel ; Lipsiae : Gross');
    expect(r).toMatchObject({ place: 'Francofurti', publisher: 'Wechel' });
    expect(r.notes[0]).toMatch(/Lipsiae : Gross/);
  });

  it('names the provenance source after the provider', () => {
    expect(recordSource('internet_archive')).toBe('internet-archive-record');
    expect(recordSource('mdz')).toBe('mdz-record');
  });
});

describe('planFill — only where empty, and only for the same edition', () => {
  const parsed = { place: 'Cassellae', publisher: 'Jacob Estienne', year: 1695, published: '1695', raw: {}, notes: [] };

  it('reads the edition from a dated published when year is empty (IA "1747" vs record 1741)', () => {
    const { fields, skipped } = planFill({ year: null, published: '1747' }, { ...parsed, year: 1741, published: '1741' }, { provider: 'internet_archive' });
    expect(fields).toEqual({});
    expect(skipped[0]).toMatch(/edition guard: book year 1747/);
  });

  it('takes the corrected year from "1519 [i.e. 1619]"', () => {
    expect(finishImprint({ place: 'Coloniae', publisher: null, date: '1519 [i.e. 1619]' }).year).toBe(1619);
  });

  it('fills every empty field, and published when it reads Unknown', () => {
    expect(planFill({ published: 'Unknown' }, parsed, { provider: 'mdz' }).fields).toEqual({
      place_of_publication: 'Cassellae', publisher: 'Jacob Estienne', year: 1695, published: '1695',
    });
  });

  it('leaves the place alone when any field of the place family holds one', () => {
    const { fields, skipped } = planFill({ year: 1695, published: '1695', place_published: 'Kassel' }, parsed, { provider: 'mdz' });
    expect(fields).toEqual({ publisher: 'Jacob Estienne' });
    expect(skipped).toContain('place already present');
  });

  it('does not write publisher over a printer', () => {
    expect(planFill({ year: 1695, published: '1695', printer: 'Estienne' }, parsed, { provider: 'mdz' }).fields).toEqual({ place_of_publication: 'Cassellae' });
  });

  it('writes nothing when the record is another edition', () => {
    const r = planFill({ year: 1720 }, parsed, { provider: 'mdz' });
    expect(r.fields).toEqual({});
    expect(r.skipped[0]).toMatch(/edition guard/);
  });

  it('never fills a manuscript\'s place of origin as a place of publication (BSB Cod.graec. 157)', () => {
    const ms = parseMdzManifest(fx('mdz-manuscript-bsb00034261.json'));
    expect(ms).toMatchObject({ place: 'Konstantinopel', manuscript: true });
    const r = planFill({ year: 1420, published: '1420' }, ms, { provider: 'mdz' });
    expect(r.fields).toEqual({});
    expect(r.skipped.join(' ')).toMatch(/manuscript/);
    // The book's own class says so too, whatever the record says.
    expect(planFill({ book_class: { class: 'handwritten' } }, parsed, { provider: 'mdz' }).fields).toEqual({ year: 1695, published: '1695' });
  });

  it('a date range that names the book\'s year is the same edition', () => {
    const range = { place: 'London', publisher: 'M. Richardson', year: 1764, published: '1764-1781', raw: { date: '1764-1781' }, notes: [] };
    expect(planFill({ year: 1781, published: '1781' }, range, { provider: 'internet_archive' }).fields).toEqual({ place_of_publication: 'London', publisher: 'M. Richardson' });
  });

  it('an undated IA record cannot fill a dated book', () => {
    const undated = { ...parsed, year: null, published: null };
    expect(planFill({ year: 1695 }, undated, { provider: 'internet_archive' }).fields).toEqual({});
    expect(planFill({ year: 1695 }, undated, { provider: 'mdz' }).fields).toEqual({ place_of_publication: 'Cassellae', publisher: 'Jacob Estienne' });
  });
});

describe('Heidelberg manifests (Location / Date)', () => {
  it('reads a printed book: bracketed Location is the place, no publisher (ernesti1691)', () => {
    const r = parseHeidelbergManifest(fx('heidelberg-ernesti1691.json'));
    expect(r).toMatchObject({ place: 'Leipzig', publisher: null, year: 1691 });
    expect(r.manuscript).toBeUndefined();
  });

  it('splits "Place: Printer" packed into Location', () => {
    const r = parseHeidelbergManifest({ '@id': 'https://digi.ub.uni-heidelberg.de/diglit/iiif/x/manifest', metadata: [
      { label: 'Location', value: ['Eylenburgk: Widemar'] }, { label: 'Date', value: ['1524'] },
      { label: 'Shelfmark', value: ['Heidelberg, Universitätsbibliothek Heidelberg, Salem 89,18 RES'] }] });
    expect(r).toMatchObject({ place: 'Eylenburgk', publisher: 'Widemar', year: 1524 });
    expect(r.manuscript).toBeUndefined();
  });

  it('marks a Cod. Pal. germ. codex and a Universitätsarchiv charter as manuscripts, so no place is filled', () => {
    for (const f of ['heidelberg-cpg128.json', 'heidelberg-uah_XII-2_96.json']) {
      const r = parseHeidelbergManifest(fx(f));
      expect(r.manuscript).toBe(true);
      expect(planFill({ year: null }, r, { provider: 'heidelberg' }).fields.place_of_publication).toBeUndefined();
    }
  });
});

describe('Heidelberg-hosted codices of other libraries', () => {
  it('a British Library or Mainz codex, or a century date, is a manuscript', () => {
    const m = (id: string, date: string) => ({ '@id': `https://digi.ub.uni-heidelberg.de/diglit/iiif/${id}/manifest`, metadata: [
      { label: 'Location', value: ['Deutschland'] }, { label: 'Date', value: [date] }] });
    expect(parseHeidelbergManifest(m('bl_add21160', '1480')).manuscript).toBe(true);
    expect(parseHeidelbergManifest(m('mzstb_hs_i_36', '1480')).manuscript).toBe(true);
    expect(parseHeidelbergManifest(m('x1480', '3. Viertel 15. Jh.')).manuscript).toBe(true);
    expect(parseHeidelbergManifest(m('alberti1540', 'Anno M.D.XL.')).manuscript).toBeUndefined();
  });
  it('drops a leading preposition from a place ("A Paris", "In Venetia")', () => {
    expect(cleanImprintValue('A Paris', { role: 'place' }).value).toBe('Paris');
    expect(cleanImprintValue('In Venetia', { role: 'place' }).value).toBe('Venetia');
    expect(cleanImprintValue('Amstelodami', { role: 'place' }).value).toBe('Amstelodami');
  });
  it('refuses "Erscheinungsort nicht ermittlbar" (sic)', () => {
    expect(cleanImprintValue('Erscheinungsort nicht ermittlbar', { role: 'place' }).value).toBeNull();
  });
});

describe('Vatican manifests', () => {
  it('a manuscript (MSS_) gives a year and no place', () => {
    const r = parseVaticanManifest(fx('vatican-MSS_Vat.ebr.166.json'));
    expect(r).toMatchObject({ place: null, year: 1487, manuscript: true });
  });

  it('an incunable (Inc.) is not a manuscript; the edition guard still holds a mismatched year', () => {
    const r = parseVaticanManifest(fx('vatican-Inc.IV.369_7.json'));
    expect(r.manuscript).toBeUndefined();
    expect(r.year).toBe(1485);
    expect(planFill({ year: 1240 }, r, { provider: 'vatican' }).fields).toEqual({});
  });

  it('a "14th century" date gives no year', () => {
    expect(parseVaticanManifest({ '@id': 'https://digi.vatlib.it/iiif/MSS_Vat.ebr.33/manifest.json', metadata: [{ label: 'Date', value: ['14th century'] }] }).year).toBeNull();
  });
});

describe('e-rara stored dublin_core.dc_publisher', () => {
  const asManifest = (v: string) => ({ metadata: [{ label: 'Impressum', value: v }] });
  it('parses the Impressum the importer copied', () => {
    expect(parseEraraManifest(asManifest('Basileae Rauracorum : Typis Ioannis Schroeteri, Anno 1606')))
      .toMatchObject({ place: 'Basileae Rauracorum', publisher: 'Typis Ioannis Schroeteri', year: 1606 });
  });
  it('refuses the provider name an importer wrote when it had no Impressum', () => {
    expect(parseEraraManifest(asManifest('e-rara (Swiss rare books)'))).toMatchObject({ place: null, publisher: null, year: null });
  });
  it('strips an "anno …, mense …" date tail and refuses a bare "nicht ermittelbar"', () => {
    expect(parseEraraManifest(asManifest('Tiguri : in aedibus Christophori Froschouer, anno 1524, mense Augusto')))
      .toMatchObject({ place: 'Tiguri', publisher: 'in aedibus Christophori Froschouer' });
    expect(parseEraraManifest(asManifest('Tiguri : excudebat Froschouerus, anno47')).publisher).toBe('excudebat Froschouerus');
    expect(cleanImprintValue('nicht ermittelbar').value).toBeNull();
  });
  it('refuses a year, an i.e. gloss or a quoted false imprint as a place', () => {
    for (const v of ['1619', 'Bassani i.e.Bassano del Grappa', 'Genève; « Lyon »', 'Quae omnia venundantur Parrhisiis']) {
      expect(cleanImprintValue(v, { role: 'place' }).value).toBeNull();
    }
  });
  it('refuses a cataloguer\'s either/or place', () => {
    expect(parseEraraManifest(asManifest('[Bern oder Genf] : excudebat Ioannes le Preux, 1600')))
      .toMatchObject({ place: null, publisher: 'excudebat Ioannes le Preux', year: 1600 });
  });
});
