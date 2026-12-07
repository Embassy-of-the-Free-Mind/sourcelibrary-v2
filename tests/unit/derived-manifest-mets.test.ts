/**
 * METS → IIIF manifest for WLB Stuttgart and SLUB Dresden, and their USTC links (#1873).
 * Fixtures are cut down from the live METS files, 2026-12-05: WLB's is Goobi output on one line
 * (ID before TYPE, groups MAX/DEFAULT/THUMBS); SLUB's is Kitodo output (TYPE before ID, uuid file
 * ids, groups ORIGINAL/DEFAULT/THUMBS/FULLTEXT).
 */
import { describe, it, expect } from 'vitest';
import { metsImages, parseManifestBody, derivedManifestKind, wlbMetsUrl, slubMetsUrl } from '../../scripts/lib/derived-manifest.mjs';
import { foldLink, slubId, wlbPpn } from '../../scripts/catalog-coverage/ustc-link-sort.mjs';

const W = 'https://digital.wlb-stuttgart.de/content/urn:nbn:de:bsz:24-digibib-bsz3485804284/jpg';
const wlbFile = (n: number, use: string) =>
  `<mets:file ID="FILE_000${n}_${use}" MIMETYPE="image/jpeg"><mets:FLocat xmlns:xlink="http://www.w3.org/1999/xlink" LOCTYPE="URL" xlink:href="${W}/${use.toLowerCase()}/0000000${n}.jpg"/></mets:file>`;
const WLB = `<mets:mets><mets:fileSec>`
  + `<mets:fileGrp USE="MAX">${wlbFile(1, 'MAX')}${wlbFile(2, 'MAX')}${wlbFile(3, 'MAX')}</mets:fileGrp>`
  + `<mets:fileGrp USE="DEFAULT">${wlbFile(1, 'DEFAULT')}${wlbFile(2, 'DEFAULT')}${wlbFile(3, 'DEFAULT')}</mets:fileGrp>`
  + `<mets:fileGrp USE="DOWNLOAD"><mets:file ID="FILE_0000_DOWNLOAD" MIMETYPE="application/pdf"><mets:FLocat xlink:href="https://digital.wlb-stuttgart.de/pdf/x"/></mets:file></mets:fileGrp>`
  + `</mets:fileSec><mets:structMap TYPE="LOGICAL"><mets:div ID="LOG_0000" TYPE="monograph"/></mets:structMap>`
  + `<mets:structMap TYPE="PHYSICAL"><mets:div ID="PHYS_0000" TYPE="physSequence"><mets:fptr FILEID="FILE_0000_DOWNLOAD"/>`
  // listed out of order on purpose: ORDER decides
  + `<mets:div ID="PHYS_0002" ORDER="2" ORDERLABEL=" - " TYPE="page"><mets:fptr FILEID="FILE_0002_MAX"/><mets:fptr FILEID="FILE_0002_DEFAULT"/></mets:div>`
  + `<mets:div ID="PHYS_0001" ORDER="1" ORDERLABEL=" - " TYPE="page"><mets:fptr FILEID="FILE_0001_MAX"/><mets:fptr FILEID="FILE_0001_DEFAULT"/></mets:div>`
  + `<mets:div ID="PHYS_0003" ORDER="3" ORDERLABEL="1r" TYPE="page"><mets:fptr FILEID="FILE_0003_MAX"/><mets:fptr FILEID="FILE_0003_DEFAULT"/></mets:div>`
  + `</mets:div></mets:structMap></mets:mets>`;

const S = 'https://digital.slub-dresden.de/data/kitodo/SchwOda_510583849/SchwOda_510583849_tif/jpegs';
const SLUB = `<?xml version="1.0"?>
<OAI-PMH><GetRecord><record><metadata><mets:mets>
  <mets:fileSec>
    <mets:fileGrp USE="DEFAULT">
      <mets:file ID="uuid-d1" MIMETYPE="image/jpeg"><mets:FLocat xlink:href="${S}/00000001.tif.medium.jpg" LOCTYPE="URL"/></mets:file>
      <mets:file ID="uuid-d2" MIMETYPE="image/jpeg"><mets:FLocat xlink:href="${S}/00000002.tif.medium.jpg" LOCTYPE="URL"/></mets:file>
    </mets:fileGrp>
    <mets:fileGrp USE="ORIGINAL">
      <mets:file ID="uuid-o1" MIMETYPE="image/jpeg"><mets:FLocat xlink:href="${S}/00000001.tif.original.jpg" LOCTYPE="URL"/></mets:file>
      <mets:file ID="uuid-o2" MIMETYPE="image/jpeg"><mets:FLocat xlink:href="${S}/00000002.tif.original.jpg" LOCTYPE="URL"/></mets:file>
    </mets:fileGrp>
    <mets:fileGrp USE="FULLTEXT">
      <mets:file ID="uuid-t1" MIMETYPE="text/xml"><mets:FLocat xlink:href="${S}/00000001.xml" LOCTYPE="URL"/></mets:file>
    </mets:fileGrp>
  </mets:fileSec>
  <mets:structMap TYPE="PHYSICAL">
    <mets:div TYPE="physSequence" ID="PHYS_0000">
      <mets:fptr FILEID="FULLDOWNLOAD"/>
      <mets:div ID="PHYS_0001" TYPE="page" ORDER="1" ORDERLABEL=" - ">
        <mets:fptr FILEID="uuid-d1"/>
        <mets:fptr FILEID="uuid-t1"/>
        <mets:fptr FILEID="uuid-o1"/>
      </mets:div>
      <mets:div ID="PHYS_0002" TYPE="page" ORDER="2" ORDERLABEL=" - ">
        <mets:fptr FILEID="uuid-o2"/>
        <mets:fptr FILEID="uuid-d2"/>
      </mets:div>
    </mets:div>
  </mets:structMap>
</mets:mets></metadata></record></GetRecord></OAI-PMH>`;

describe('metsImages', () => {
  it('WLB: the MAX group, in ORDER, not in listing order', () => {
    expect(metsImages(WLB)).toEqual([`${W}/max/00000001.jpg`, `${W}/max/00000002.jpg`, `${W}/max/00000003.jpg`]);
  });
  it('SLUB: the ORIGINAL group, whatever position its fptr has in the page div', () => {
    expect(metsImages(SLUB)).toEqual([`${S}/00000001.tif.original.jpg`, `${S}/00000002.tif.original.jpg`]);
  });
  it('a METS with no image group gives no pages', () => {
    expect(metsImages('<mets:mets><mets:fileSec></mets:fileSec></mets:mets>')).toEqual([]);
  });
});

describe('parseManifestBody for METS urls', () => {
  it('WLB and SLUB METS urls become IIIF v2 manifests whose canvases point at the JPEGs', () => {
    const w = wlbMetsUrl('urn:nbn:de:bsz:24-digibib-bsz3485804284')!;
    expect(w).toBe('https://digital.wlb-stuttgart.de/mets/urn:nbn:de:bsz:24-digibib-bsz3485804284.xml');
    expect(derivedManifestKind(w)).toBe('mets');
    const m = parseManifestBody(w, WLB);
    expect(m.sequences[0].canvases).toHaveLength(3);
    expect(m.sequences[0].canvases[0].images[0].resource['@id']).toBe(`${W}/max/00000001.jpg`);
    const s = parseManifestBody(slubMetsUrl('510583849'), SLUB);
    expect(s.sequences[0].canvases.map((c: { images: { resource: { '@id': string } }[] }) => c.images[0].resource['@id']))
      .toEqual([`${S}/00000001.tif.original.jpg`, `${S}/00000002.tif.original.jpg`]);
  });
  it('the old digital.slub-dresden.de OAI address is the same kind; an empty METS throws', () => {
    const old = 'https://digital.slub-dresden.de/oai/?verb=GetRecord&metadataPrefix=mets&identifier=oai:de:slub-dresden:db:id-510583849';
    expect(derivedManifestKind(old)).toBe('mets');
    expect(() => parseManifestBody(old, '<mets:mets/>')).toThrow(/no page images/);
  });
});

describe('USTC links to WLB Stuttgart and SLUB Dresden', () => {
  it('a WLB purl waits for its viewer page (the METS name has a check digit); a digibib URN goes straight to the METS', () => {
    expect(foldLink('http://digital.wlb-stuttgart.de/purl/bsz348580428')).toMatchObject({
      provider: 'wlb-stuttgart', class: 'importable', source: 'wlb-stuttgart', source_id: 'bsz348580428', needs_redirect: true,
    });
    expect(foldLink('http://nbn-resolving.de/urn:nbn:de:bsz:24-digibib-bsz3485804284')).toMatchObject({
      provider: 'wlb-stuttgart', class: 'importable', source_id: 'bsz348580428',
      manifest_url: 'https://digital.wlb-stuttgart.de/mets/urn:nbn:de:bsz:24-digibib-bsz3485804284.xml',
    });
    expect(wlbPpn('<a href="https://digital.wlb-stuttgart.de/mets/urn:nbn:de:bsz:24-digibib-bsz3485804284.xml">')).toBe('bsz348580428');
  });
  it('SLUB /id and /ppn links go to the METS; a werkansicht link waits for its page; other pages stay adapter', () => {
    expect(foldLink('http://digital.slub-dresden.de/id33285017X')).toMatchObject({
      provider: 'slub', class: 'importable', source: 'slub', source_id: '33285017X',
      manifest_url: 'https://sachsen.digital/oai?verb=GetRecord&metadataPrefix=mets&identifier=oai:de:slub-dresden:db:id-33285017X',
    });
    expect(foldLink('http://digital.slub-dresden.de/ppn274740125')).toMatchObject({ source_id: '274740125' });
    expect(foldLink('https://digital.slub-dresden.de/werkansicht/dlf/2967/1')).toMatchObject({ provider: 'slub', class: 'importable', needs_redirect: true });
    expect(foldLink('http://digital.slub-dresden.de/kollektionen/')).toMatchObject({ provider: 'slub', class: 'adapter' });
    expect(slubId('identifier=oai:de:slub-dresden:db:id-510583849&amp;')).toBe('510583849');
  });
});
