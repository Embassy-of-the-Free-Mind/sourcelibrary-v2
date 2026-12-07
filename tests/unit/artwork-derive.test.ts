/**
 * The artwork lane's stages A and B (#1362): where a book's provider record is, and what the versioned rules read
 * from it. Pure — fixtures are trimmed copies of real provider responses (2026-11-29), no network, no DB.
 */
import { describe, it, expect } from 'vitest';

import {
  deriveArtwork, commonsTitle, commonsArtist, templateParams, parseInstitution, wikidataHolder, RULE_VERSION,
} from '../../scripts/lib/artwork-derive.mjs';
import { sourceKeyFor, recordId, makeSourceRecord, recordHash, parseCsv } from '../../scripts/lib/artwork-source-record.mjs';
import { artworkBirth } from '../../scripts/lib/artwork-import.mjs';
import { changeKind, stampable } from '../../scripts/maintenance/artwork-derive.mjs';
import { makeBookDoc } from '../../scripts/lib/book-docs.mjs';

const commonsPage = (over: Record<string, unknown> = {}) => ({
  title: 'File:Table clock Louvre OA10143.jpg',
  pageid: 1,
  revisions: [{ slots: { main: { content: '{{Artwork\n |artist = {{Creator:Pierre Noytolon}}\n |institution = {{Institution:Louvre}}\n |accession number = OA 10143\n |wikidata = Q19280198\n}}' } } }],
  imageinfo: [{
    extmetadata: {
      ObjectName: { value: '<div class="fn">\n<div style="font-weight:bold;display:inline-block;"><div style="display:inline-block" dir="ltr" lang="en"><i>Table clock with an armillary sphere</i></div></div><div style="display: none;">label QS:Len,"Table clock with an armillary sphere"</div><div style="display: none;">label QS:Lfr,"Horloge de table"</div></div>' },
      Artist: { value: '<bdi><a href="https://www.wikidata.org/wiki/Q19280197">Pierre Noytolon</a></bdi>' },
      DateTimeOriginal: { value: 'early 17<sup>th</sup> century<div style="display: none;">date QS:P571,+1650-00-00T00:00:00Z/7,P1319,+1601-00-00T00:00:00Z/9</div>' },
      DateTime: { value: '2013-03-02 18:01:12' },
      LicenseShortName: { value: 'CC BY 3.0' },
    },
  }],
  ...over,
});

describe('commons rules', () => {
  it('reads the English title, the Artwork-template artist, date, holder and accession', () => {
    const { fields, rule_version } = deriveArtwork({ provider: 'commons', record: { page: commonsPage(), wikidata: {}, labels: {} } });
    expect(rule_version).toBe(RULE_VERSION);
    expect(fields.title).toEqual({ value: 'Table clock with an armillary sphere', from: 'extmetadata.ObjectName[label QS:Len]' });
    expect(fields.author?.value).toBe('Pierre Noytolon');
    expect(fields.published).toMatchObject({ value: 'early 17th century', from: 'extmetadata.DateTimeOriginal' });
    expect(fields.holder).toEqual({ value: 'Louvre', from: 'wikitext:institution{{Institution:…}}' });
    expect(fields.accession_number).toEqual({ value: 'OA 10143', from: 'wikitext:accession number' });
    expect(fields.license?.value).toBe('CC BY 3.0');
  });

  it('never takes the file name as a title, nor the DateTime file stamp or a camera date as the date', () => {
    const page = commonsPage({
      title: 'File:Klinger - Singer, 182.jpg',
      revisions: [{ slots: { main: { content: '{{Information\n |description = x\n}}' } } }],
      imageinfo: [{ extmetadata: {
        ObjectName: { value: 'Klinger - Singer, 182' },
        Artist: { value: 'Sailko' },
        DateTimeOriginal: { value: '2014-01-25 13:00:16' },
        DateTime: { value: '2014-01-25 13:00:16' },
        LicenseShortName: { value: 'CC BY-SA 3.0' },
      } }],
    });
    const { fields } = deriveArtwork({ provider: 'commons', record: { page } });
    expect(fields.title).toBeNull();
    expect(fields.published).toBeNull();
    // Information template: Artist is whoever made the FILE (here a photographer), not the artist.
    expect(fields.author).toBeNull();
    expect(fields.holder).toBeNull();
  });

  it('rejects a camera-era date written as a plain date', () => {
    const page = commonsPage();
    (page.imageinfo[0].extmetadata as any).DateTimeOriginal = { value: 'Photo taken 3 Nov 2006.' };
    expect(deriveArtwork({ provider: 'commons', record: { page } }).fields.published).toBeNull();
  });

  it('falls back to the depicted Wikidata item for title, creator, inception and collection', () => {
    const page = commonsPage({ revisions: [{ slots: { main: { content: '{{Art Photo\n |wikidata = Q5\n}}' } } }] });
    (page.imageinfo[0].extmetadata as any) = { ObjectName: { value: 'Gentile da fabriano, madonna 02' }, Artist: { value: 'Sailko' }, LicenseShortName: { value: 'CC BY 3.0' } };
    const entity = {
      claims: {
        P1476: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { text: 'Mary Enthroned', language: 'en' } } } }],
        P170: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: 'Q1' } } } }],
        P571: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { time: '+1400-00-00T00:00:00Z', precision: 7 } } } }],
        P195: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: 'Q2' } } } }],
        P217: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: '1130' } }, qualifiers: { P195: [{ datavalue: { value: { id: 'Q2' } } }] } }],
      },
    };
    const { fields } = deriveArtwork({ provider: 'commons', record: { page, wikidata_qid: 'Q5', wikidata: { Q5: entity }, labels: { Q1: 'Gentile da Fabriano', Q2: 'Gemäldegalerie Berlin' } } });
    expect(fields.title).toEqual({ value: 'Mary Enthroned', from: 'wikidata:P1476@en' });
    expect(fields.author).toEqual({ value: 'Gentile da Fabriano', from: 'wikidata:P170' });
    expect(fields.published).toMatchObject({ value: '14th century', from: 'wikidata:P571' });
    expect(fields.holder).toEqual({ value: 'Gemäldegalerie Berlin', from: 'wikidata:P195' });
    expect(fields.accession_number).toEqual({ value: '1130', from: 'wikidata:P217' });
  });

  it('parses institution forms and leaves unknown templates alone', () => {
    expect(parseInstitution('{{Institution:Museo del Prado}}')?.name).toBe('Museo del Prado');
    expect(parseInstitution('{{Institution|wikidata=Q160236}}')?.qid).toBe('Q160236');
    expect(parseInstitution('[[w:Uffizi|Uffizi Gallery]]')?.name).toBe('Uffizi Gallery');
    expect(parseInstitution('{{Kupferstichkabinett Berlin}}')).toBeNull();
    expect(templateParams('{{Artwork |institution = {{Institution:Louvre}} |id = {{Louvre number|OA=1}} }}')).toMatchObject({ institution: '{{Institution:Louvre}}' });
  });

  it('cleans titles and artists', () => {
    expect(commonsTitle('Raphael-Prophets', 'File:Raphael-Prophets.jpg')).toBeNull();
    expect(commonsTitle('<div class="fn">\nThe Fall of Babylon</div>', 'File:x.jpg')?.value).toBe('The Fall of Babylon');
    expect(commonsTitle('<div class="fn"><div lang="nl">Landschap</div><div lang="de">Landschaft</div></div>', 'File:x.jpg')).toBeNull();
    expect(commonsTitle('<div class="fn">French: <div style="display:inline-block" lang="fr">L\'Annonciation</div></div>', 'File:x.jpg')?.value).toBe("L'Annonciation");
    expect(commonsArtist('UnknownUnknown / Pracownia Fotograficzna')).toBeNull();
    expect(commonsArtist('\nHendrik Goltzius (Holland, Mülbracht, 1558-1617)')).toBe('Hendrik Goltzius');
    expect(commonsArtist('Sculptor: unknown. Photographer: Simon Garbutt.')).toBeNull();
    expect(commonsArtist('Anonyme, graveur')).toBeNull();
  });

  it('prefers the P217 qualified by the holding collection', () => {
    const e = { claims: {
      P195: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: 'Q2' } } } }],
      P217: [
        { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: 'OLD-1' } }, qualifiers: { P195: [{ datavalue: { value: { id: 'Q9' } } }] } },
        { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: 'NEW-2' } }, qualifiers: { P195: [{ datavalue: { value: { id: 'Q2' } } }] } },
      ],
    } };
    expect(wikidataHolder(e, { Q2: 'Rijksmuseum' })).toEqual({ qid: 'Q2', name: 'Rijksmuseum', accession: 'NEW-2' });
  });
});

describe('museum rules', () => {
  it('Met: the record\'s own fields, named', () => {
    const { fields } = deriveArtwork({ provider: 'met', record: { json: { title: 'A Goldsmith in his Shop', artistDisplayName: 'Petrus Christus', objectDate: '1449', isPublicDomain: true, repository: 'Metropolitan Museum of Art, New York, NY', accessionNumber: '1975.1.110' } } });
    expect(fields.title?.from).toBe('title');
    expect(fields.author).toEqual({ value: 'Petrus Christus', from: 'artistDisplayName' });
    expect(fields.published).toMatchObject({ value: '1449', year: 1449, from: 'objectDate' });
    expect(fields.holder?.value).toBe('Metropolitan Museum of Art, New York, NY');
  });

  it('Met from MetObjects.csv: the same fields, named by their CSV headers', () => {
    const row = { 'Object ID': '436535', Title: 'Wheat Field with Cypresses', 'Artist Display Name': 'Vincent van Gogh', 'Object Date': '1889', 'Is Public Domain': 'True', Repository: 'Metropolitan Museum of Art, New York, NY', 'Object Number': '1993.132' };
    const { fields } = deriveArtwork({ provider: 'met', record: { row, csv: 'MetObjects.csv' } });
    expect(fields.title).toEqual({ value: 'Wheat Field with Cypresses', from: 'MetObjects.csv:Title' });
    expect(fields.author?.value).toBe('Vincent van Gogh');
    expect(fields.published).toMatchObject({ value: '1889', year: 1889 });
    expect(fields.accession_number?.value).toBe('1993.132');
    expect(fields.license?.value).toBe('CC0 1.0');
  });

  it('a date names a year, century or period, and never the photograph or binding', () => {
    const d = (objectDate: string) => deriveArtwork({ provider: 'met', record: { json: { title: 'x', objectDate } } }).fields.published?.value ?? null;
    expect(d('WW2')).toBeNull();
    expect(d('{Unknown}')).toBeNull();
    expect(d('TBD, will be updated')).toBeNull();
    expect(d('photographed 1932–33')).toBeNull();
    expect(d('Binding: 18c')).toBeNull();
    expect(d('Unknown date')).toBeNull();
    expect(d('1636-01-01')).toBe('1636');
    expect(d('16th century')).toBe('16th century');
    expect(d('Edo period ?')).toBe('Edo period ?');
    expect(d('ca. 1736–44')).toBe('ca. 1736–44');
  });

  it('parseCsv keeps only the rows asked for, and strips a BOM from the header', () => {
    const rows = parseCsv('\uFEFFObject ID,Title\n1,"A, quoted\nline"\n2,B\n', { keep: (o) => o['Object ID'] === '1' });
    expect(rows).toEqual([{ 'Object ID': '1', Title: 'A, quoted\nline' }]);
  });

  it('Rijksmuseum Linked Art: a single notation object (not an array) names the maker', () => {
    const json = { produced_by: { carried_out_by: [{ notation: { '@value': 'Jan Luyken', '@language': 'en' } }] } };
    expect(deriveArtwork({ provider: 'rijksmuseum', record: { json } }).fields.author?.value).toBe('Jan Luyken');
  });

  it('Rijksmuseum Linked Art: the maker is the part that carried it out, not an influence', () => {
    const json = {
      identified_by: [
        { type: 'Name', content: 'Portret van Henry Howard', classified_as: [{ id: 'http://vocab.getty.edu/aat/300404670' }] },
        { type: 'Identifier', content: 'RP-P-1939-374', classified_as: [{ id: 'http://vocab.getty.edu/aat/300312355' }] },
      ],
      produced_by: {
        timespan: { identified_by: [{ content: '1644 - 1652' }] },
        part: [
          { assigned_by: [{ assigned: [{ id: 'x' }], assigned_property: 'influenced_by' }] },
          { carried_out_by: [{ id: 'y', notation: [{ '@language': 'en', '@value': 'Wenceslaus Hollar' }] }] },
        ],
      },
    };
    const { fields } = deriveArtwork({ provider: 'rijksmuseum', record: { json } });
    expect(fields.author?.value).toBe('Wenceslaus Hollar');
    expect(fields.title?.value).toBe('Portret van Henry Howard');
    expect(fields.accession_number?.value).toBe('RP-P-1939-374');
    expect(fields.published?.value).toBe('1644 - 1652');
  });

  it('an unknown provider derives nothing', () => {
    expect(deriveArtwork({ provider: 'leiden', record: { json: {} } }).fields).toEqual({});
  });
});

describe('stage A identity', () => {
  it('finds the record a row came from', () => {
    expect(sourceKeyFor({ image_source: { provider: 'wikimedia_commons', source_url: 'https://commons.wikimedia.org/wiki/File%3AMinchiate%20card%20deck.jpg' } }))
      .toEqual({ provider: 'commons', identifier: 'File:Minchiate card deck.jpg' });
    expect(sourceKeyFor({ image_source: { provider: 'met_openaccess', source_url: 'https://www.metmuseum.org/art/collection/search/459079' } }))
      .toEqual({ provider: 'met', identifier: '459079' });
    expect(sourceKeyFor({ image_source: { provider: 'rijksmuseum', source_url: 'https://www.rijksmuseum.nl/nl/collectie/object/RP-P-OB-21.888--4dd37e0a2e33d860a1303c3d52515fa2' } }))
      .toEqual({ provider: 'rijksmuseum', identifier: 'RP-P-OB-21.888' });
    expect(sourceKeyFor({ image_source: { provider: 'nga', identifier: 'nga-3554' } })).toEqual({ provider: 'nga', identifier: '3554' });
    expect(sourceKeyFor({ image_source: { provider: 'leiden' } })).toBeNull();
    expect(recordId('met', '1')).toBe('met:1');
  });

  it('hashes a record independent of key order, and refuses an ok record with nothing in it', () => {
    expect(recordHash({ a: 1, b: { c: 2, d: 3 } })).toBe(recordHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(() => makeSourceRecord({ provider: 'met', identifier: '1', record: null, fetched_by: 's' })).toThrow(/needs the provider record/);
    const doc = makeSourceRecord({ provider: 'met', identifier: '1', record: { json: { title: 'x' } }, fetched_by: 's' });
    expect(doc).toMatchObject({ _id: 'met:1', record_url: 'https://www.metmuseum.org/art/collection/search/1', status: 'ok' });
  });
});

describe('stage B diff kinds', () => {
  it('classifies a change', () => {
    expect(changeKind('1607', '1607')).toBeNull();
    expect(changeKind('Wikimedia Commons', 'Louvre', { field: 'holder' })).toBe('fill');
    expect(changeKind('Web Gallery of Art', 'Wallraf-Richartz-Museum', { field: 'holder' })).toBe('fill');
    expect(changeKind('Musée du Louvre, Paris', 'Louvre', { field: 'holder' })).toBe('replace');
    expect(changeKind('Unknown artist', 'Hans Holbein', { field: 'author' })).toBe('fill');
    expect(changeKind('Raphael', 'Marcantonio Raimondi', { field: 'author' })).toBe('replace');
    expect(changeKind('The seven works of mercy', 'The Seven Works of Mercy', { field: 'title' })).toBe('cosmetic');
    expect(changeKind('Procession of Pope Sylvester Ilabel QS:Len,"Procession of Pope Sylvester I"', 'Procession of Pope Sylvester I', { field: 'title' })).toBe('repair');
    expect(changeKind('Sanzio 01 Plato Aristotle-2010-16-09', 'Crop of The School of Athens', { field: 'title', fileStem: 'Sanzio 01 Plato Aristotle-2010-16-09' })).toBe('repair');
    expect(changeKind('Vault decoration', 'Vault of the Hall of the Liberal Arts', { field: 'title' })).toBe('replace');
    expect(changeKind('1504', 'between 1504 and 1506', { field: 'published', year: 1504 })).toBe('refine');
    expect(changeKind('1504', '1510', { field: 'published', year: 1510 })).toBe('replace');
  });

  it('never lets a change that drops doubt, or overwrites a person, through as a safe kind', () => {
    expect(changeKind('Rembrandt (?)', 'Rembrandt', { field: 'author' })).toBe('replace');
    expect(changeKind('1504?', '1504', { field: 'published', year: 1504 })).toBe('replace');
    expect(changeKind('c. 1500', '1500', { field: 'published', year: 1500 })).toBe('replace');
    expect(changeKind('1500', 'c. 1500', { field: 'published', year: 1500 })).toBe('refine');
    expect(changeKind('1480–85', '1480', { field: 'published', year: 1480 })).toBe('replace');
    expect(changeKind('ca. 1500', 'circa 1500', { field: 'published', year: 1500 })).toBe('refine');
    expect(changeKind('attributed to Titian', 'Titian', { field: 'author' })).toBe('replace');
    const human = { source: 'manual_curation', method: 'human' };
    expect(changeKind('the seven works of mercy', 'The Seven Works of Mercy', { field: 'title', stamp: human })).toBe('replace');
    expect(changeKind('Unknown artist', 'Hans Holbein', { field: 'author', stamp: { source: 'maintenance', method: 'manual-verification' } })).toBe('replace');
    expect(changeKind(null, '1607', { field: 'published', year: 1607, stamp: { source: 'date_repair', method: 'cleared: …' } })).toBe('refill');
    expect(changeKind(null, '1607', { field: 'published', year: 1607, stamp: { source: 'ai_enrichment' } })).toBe('fill');
  });

  it('never trades a value for a placeholder, a trailing full stop, or an ISO day of the same year', () => {
    expect(changeKind('', 'Unknown date', { field: 'published' })).toBeNull();
    expect(changeKind('Rembrandt', 'Unknown', { field: 'author' })).toBeNull();
    expect(changeKind('Muscles of leg, by Vesalius', 'Muscles of leg, by Vesalius.', { field: 'title' })).toBeNull();
    expect(changeKind('1597', '1597-12-04', { field: 'published', year: 1597 })).toBeNull();
    expect(changeKind('', '1597-12-04', { field: 'published', year: 1597 })).toBe('fill');
    expect(changeKind('Rijksmuseum (Amsterdam)', 'Rijksmuseum', { field: 'holder' })).toBeNull();
    expect(changeKind('Metropolitan Museum of Art (New York)', 'Metropolitan Museum of Art, New York, NY', { field: 'holder' })).toBeNull();
    expect(changeKind('The Metropolitan Museum of Art', 'Metropolitan Museum of Art', { field: 'holder' })).toBeNull();
    expect(changeKind('National Gallery of Art, Washington', 'Washington NGA', { field: 'holder' })).toBe('replace');
    expect(changeKind('National Gallery, London', 'National Gallery of Art', { field: 'holder' })).toBe('replace');
    expect(changeKind('National Gallery', 'National Gallery of Art', { field: 'holder' })).toBe('replace');
    expect(changeKind('Museo Egizio, Turin', 'Museo Egizio', { field: 'holder' })).toBeNull();
    expect(changeKind('Gift of Theodore M. Davis, 1909', 'Metropolitan Museum of Art, New York, NY', { field: 'holder' })).toBe('fill');
    expect(changeKind('Rogers Fund and Edward S. Harkness Gift, 1922', 'Metropolitan Museum of Art, New York, NY', { field: 'holder' })).toBe('fill');
    expect(changeKind('Caterina Piotti-Pirola', 'Caterina Piotti Pirola', { field: 'author' })).toBe('replace');
    expect(changeKind('Rops, Félicien\n\nGouzien, Armand', 'Rops, Félicien Gouzien, Armand', { field: 'author' })).toBe('cosmetic');
  });
});

describe('--stamp-unchanged', () => {
  it('stamps only a value the record states verbatim, never over a person, a date repair, or its own stamp', () => {
    expect(stampable('Table clock', 'Table clock')).toBe(true);
    expect(stampable(' Table clock ', 'Table clock', { source: 'commons', method: 'importer' })).toBe(true);
    // changeKind returns null for these, but the stored value is not the derived one.
    expect(stampable('Rijksmuseum (Amsterdam)', 'Rijksmuseum')).toBe(false);
    expect(stampable('1597', '1597-12-04')).toBe(false);
    expect(stampable('', '')).toBe(false);
    expect(stampable(null, 'x')).toBe(false);
    expect(stampable('Louvre', 'Louvre', { source: 'manual', method: 'admin' })).toBe(false);
    expect(stampable('Louvre', 'Louvre', { source: 'x', method: 'curated-edit' })).toBe(false);
    expect(stampable('1504', '1504', { source: 'date_repair' })).toBe(false);
    expect(stampable('1504', '1504', { method: 'artwork-derive', rule_version: RULE_VERSION })).toBe(false);
    expect(stampable('1504', '1504', { method: 'artwork-derive', rule_version: 'old' })).toBe(true);
  });
});

describe('importer birth', () => {
  it('builds a row makeBookDoc accepts, every field stamped from the record, categories dropped', async () => {
    const birth = await artworkBirth({
      provider: 'met', identifier: '459052', fetched_by: 'scripts/import-met-artworks.mjs',
      record: { json: { title: 'A Goldsmith in his Shop', artistDisplayName: 'Petrus Christus', objectDate: '1449', isPublicDomain: true, repository: 'Metropolitan Museum of Art, New York, NY', accessionNumber: '1975.1.110' } },
      fields: { id: 'x', slug: 'art-x', title: 'Met: A Goldsmith', display_title: 'Met: A Goldsmith', author: 'Christus', published: '', medium: 'Oil', resource_type: 'painting', content_type: 'artwork', categories: ['Visual Art'], image_source: { provider: 'met', source_url: 'u' } },
    });
    const doc = makeBookDoc(birth.doc);
    expect(doc.title).toBe('A Goldsmith in his Shop');
    expect(doc.display_title).toBe('A Goldsmith in his Shop');
    expect(doc.author).toBe('Petrus Christus');
    expect(doc.year).toBe(1449);
    expect(doc.image_source.contributing_library).toBe('Metropolitan Museum of Art, New York, NY');
    expect(doc.source_ids).toEqual({ met: '459052' });
    expect('categories' in doc).toBe(false);
    expect(doc.field_provenance.title).toMatchObject({ source: 'met', source_field: 'title', record_id: 'met:459052', rule_version: RULE_VERSION, previous_value: null });
    expect(doc.field_provenance_history.author).toHaveLength(1);
    expect(birth.sourceDoc.holder).toMatchObject({ institution: 'Metropolitan Museum of Art, New York, NY', accession_number: '1975.1.110' });
  });

  it('keeps an importer value the record does not state, stamped as a fallback with no source field', async () => {
    const birth = await artworkBirth({
      provider: 'met', identifier: '1', fetched_by: 's', record: { json: { title: 'T' } },
      fields: { title: 'x', author: 'Workshop of Y', resource_type: 'print' },
    });
    expect(birth.doc.author).toBe('Workshop of Y');
    expect(birth.doc.field_provenance.author).toMatchObject({ method: 'importer-fallback', source_field: null });
    expect(() => makeBookDoc(birth.doc)).not.toThrow();
  });
});
