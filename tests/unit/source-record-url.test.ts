import { describe, expect, it } from 'vitest';
import { bookRecordUrl, isManifestUrl, sourceRecordUrl } from '@/lib/source-record-url';
import { holdingLibraryUrl } from '@/lib/library-partners';

// Real stored manifest addresses, one per library, with the page that opens for a reader.
const PAIRS: Array<[string, string]> = [
  ['https://cdm21059.contentdm.oclc.org/iiif/plutei:1001905/manifest.json', 'https://cdm21059.contentdm.oclc.org/digital/collection/plutei/id/1001905'],
  ['https://www.e-rara.ch/i3f/v21/29518669/manifest', 'https://www.e-rara.ch/29518669'],
  ['https://api.digitale-sammlungen.de/iiif/presentation/v2/bsb11274841/manifest', 'https://www.digitale-sammlungen.de/en/details/bsb11274841'],
  ['https://digi.ub.uni-heidelberg.de/diglit/iiif/sturm1748/manifest.json', 'https://digi.ub.uni-heidelberg.de/diglit/sturm1748'],
  ['https://gallica.bnf.fr/iiif/ark:/12148/bpt6k313491c/manifest.json', 'https://gallica.bnf.fr/ark:/12148/bpt6k313491c'],
  ['https://content.staatsbibliothek-berlin.de/dc/1670752143/manifest', 'https://digital.staatsbibliothek-berlin.de/werkansicht?PPN=PPN1670752143'],
  ['https://content.staatsbibliothek-berlin.de/dc/PPN1670752143/manifest', 'https://digital.staatsbibliothek-berlin.de/werkansicht?PPN=PPN1670752143'],
  ['https://nrs.lib.harvard.edu/URN-3:FHCL.HOUGH:10379796:MANIFEST:2', 'https://nrs.lib.harvard.edu/URN-3:FHCL.HOUGH:10379796'],
  ['https://eap.bl.uk/archive-file/EAP105-2-3-38/manifest', 'https://eap.bl.uk/archive-file/EAP105-2-3-38'],
  ['https://digi.vatlib.it/iiif/MSS_Vat.ebr.700/manifest.json', 'https://digi.vatlib.it/view/MSS_Vat.ebr.700'],
  ['https://manifests.sub.uni-goettingen.de/id/PPN664356419', 'https://gdz.sub.uni-goettingen.de/id/PPN664356419'],
  ['https://www.digitalcollections.manchester.ac.uk/iiif/MS-HEBREW-00045', 'https://www.digitalcollections.manchester.ac.uk/view/MS-HEBREW-00045'],
  ['https://dl.ndl.go.jp/api/iiif/2537587/manifest.json', 'https://dl.ndl.go.jp/pid/2537587'],
  ['https://www.e-codices.unifr.ch/metadata/iiif/ubb-AN-IV-0001/manifest.json', 'https://www.e-codices.unifr.ch/en/list/one/ubb/AN-IV-0001'],
  ['https://digitalcollections.universiteitleiden.nl/iiif_manifest/item:4133659/manifest', 'https://hdl.handle.net/1887.1/item:4133659'],
  ['https://uvaerfgoed.nl/viewer/api/v1/records/11245_3_39766/manifest/', 'https://uvaerfgoed.nl/viewer/image/11245_3_39766/1/'],
  ['https://iiif.archive.org/iiif/3/worksofjacobbehm04beohuoft/manifest.json', 'https://archive.org/details/worksofjacobbehm04beohuoft'],
];

describe('sourceRecordUrl', () => {
  it.each(PAIRS)('%s opens the library page', (manifest, page) => {
    expect(isManifestUrl(manifest)).toBe(true);
    expect(sourceRecordUrl({ source_url: manifest })).toBe(page);
    expect(isManifestUrl(page)).toBe(false);
  });

  it('keeps a stored page that is already for readers', () => {
    for (const u of ['https://archive.org/details/b30331821', 'https://www.digitale-sammlungen.de/de/view/bsb00089937', 'http://hdl.handle.net/1887.1/item:2675734', 'https://b-nice.nl/pustaka/']) {
      expect(sourceRecordUrl({ source_url: u, iiif_manifest: PAIRS[0][0] })).toBe(u);
    }
  });

  it('never hands a reader a manifest it has no rule for', () => {
    for (const u of ['https://bl.digirati.io/iiif/ark:/81055/vdc_100056054471.0x000001', 'https://example.org/iiif/x/manifest.json', '/T-I-6.json', 'javascript:alert(1)']) {
      expect(sourceRecordUrl({ source_url: u })).toBeUndefined();
    }
  });

  it('uses the manifest when no page was stored', () => {
    expect(sourceRecordUrl({ iiif_manifest: PAIRS[0][0] })).toBe(PAIRS[0][1]);
    expect(sourceRecordUrl(null)).toBeUndefined();
  });

  it("links the Embassy's own scans to its catalogue record", () => {
    const image_source = { provider: 'bph' };
    expect(bookRecordUrl({ image_source, dublin_core: { dc_source: 'BPH Catalogue (UBN: 23105)' } })).toBe('https://bph.sourcelibrary.org/catalog/23105');
    expect(bookRecordUrl({ image_source, dublin_core: { dc_source: 'Amsterdam' } })).toBeUndefined();
  });
});

describe('holdingLibraryUrl', () => {
  it('links the holder, and never the platform the scans came through', () => {
    expect(holdingLibraryUrl({ provider: 'laurenziana', contributing_library: 'IIIF Source' })).toBe('https://www.bmlonline.it');
    expect(holdingLibraryUrl({ provider: 'e-rara', contributing_library: 'Universitätsbibliothek Basel' })).toBe('https://ub.unibas.ch');
    expect(holdingLibraryUrl({ provider: 'internet_archive', contributing_library: 'A library we have no address for' })).toBeUndefined();
    expect(holdingLibraryUrl({ provider: 'internet_archive' })).toBeUndefined();
  });
});
