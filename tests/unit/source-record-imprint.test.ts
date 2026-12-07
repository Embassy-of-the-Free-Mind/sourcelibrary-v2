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
