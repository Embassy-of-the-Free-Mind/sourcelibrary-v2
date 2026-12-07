/**
 * Manifests for libraries with an image list and no IIIF manifest (#1873), and the USTC link
 * classes that route to them. Fixtures are trimmed copies of what the libraries served on 2026-12-05.
 */
import { describe, it, expect } from 'vitest';
import {
  derivedManifestKind, habFacsimileUrl, habFacsimileImages, parseManifestBody,
} from '../../scripts/lib/derived-manifest.mjs';
import { foldLink } from '../../scripts/catalog-coverage/ustc-link-sort.mjs';
import { getCanvases, extractCanvasImage } from '../../scripts/iiif-discovery/lib/manifest-store.mjs';

const HAB_XML = `<?xml version="1.0" encoding="utf-8"?>
<facsimile xmlns="http://www.tei-c.org/ns/1.0" xml:id="ptr2images_inkunabeln_171-14-quod-4" n="mmt">
  <graphic xml:id="inkunabeln_171-14-quod-4_00001" url="http://diglib.hab.de/inkunabeln/171-14-quod-4/00001.jpg" n="1"/>
  <graphic xml:id="inkunabeln_171-14-quod-4_00002" url="http://diglib.hab.de/inkunabeln/171-14-quod-4/00002.jpg" n="2"/>
  <graphic xml:id="inkunabeln_171-14-quod-4_00003" url="http://diglib.hab.de/inkunabeln/171-14-quod-4/00003.jpg" n="3"/>
</facsimile>`;
const HAB_URL = 'https://diglib.hab.de/inkunabeln/171-14-quod-4/facsimile.xml';

describe('HAB facsimile.xml', () => {
  it('maps a WDB viewer link to its facsimile.xml, and leaves manuscripts to iiif.hab.de', () => {
    expect(habFacsimileUrl('http://diglib.hab.de/inkunabeln/82-4-theol-3/start.htm')?.url)
      .toBe('https://diglib.hab.de/inkunabeln/82-4-theol-3/facsimile.xml');
    expect(habFacsimileUrl('http://diglib.hab.de/drucke/yx-31-8f-helmst-35s/start.htm')).toMatchObject({ collection: 'drucke', object: 'yx-31-8f-helmst-35s' });
    expect(habFacsimileUrl('http://diglib.hab.de/mss/42-7-aug-2f/start.htm')).toBeNull();
    expect(habFacsimileUrl('https://diglib.hab.de/ebooks/ed000171/id/perger/start.htm')).toBeNull();
  });

  it('only the facsimile.xml URL is a derived kind', () => {
    expect(derivedManifestKind(HAB_URL)).toBe('hab-facsimile');
    expect(derivedManifestKind('https://iiif.hab.de/object/mss_116-gud-lat/manifest')).toBeNull();
    expect(derivedManifestKind('https://api.digitale-sammlungen.de/iiif/presentation/v2/bsb00001234/manifest')).toBeNull();
  });

  it('lists the max-size pages, https, in file order', () => {
    expect(habFacsimileImages(HAB_XML)).toEqual([1, 2, 3].map(n => `https://diglib.hab.de/inkunabeln/171-14-quod-4/max/0000${n}.jpg`));
  });

  it('becomes a manifest whose canvases give photo = the page JPEG', () => {
    const m = parseManifestBody(HAB_URL, HAB_XML);
    const cs = getCanvases(m);
    expect(cs).toHaveLength(3);
    expect(extractCanvasImage(cs[1]).photo).toBe('https://diglib.hab.de/inkunabeln/171-14-quod-4/max/00002.jpg');
    expect(m['@id']).toBe(HAB_URL);
  });

  it('refuses an empty list rather than making a book with no pages', () => {
    expect(() => parseManifestBody(HAB_URL, '<facsimile/>')).toThrow(/no <graphic url>/);
  });

  it('passes an ordinary manifest through as JSON', () => {
    expect(parseManifestBody('https://x.org/manifest', '{"a":1}')).toEqual({ a: 1 });
  });
});

describe('USTC links to HAB', () => {
  it('a printed book is importable through its facsimile.xml', () => {
    expect(foldLink('http://diglib.hab.de/inkunabeln/82-4-theol-3/start.htm')).toMatchObject({
      provider: 'hab', class: 'importable', source: 'hab', source_id: 'inkunabeln/82-4-theol-3',
      manifest_url: 'https://diglib.hab.de/inkunabeln/82-4-theol-3/facsimile.xml',
    });
  });
  it('a manuscript goes to its IIIF manifest', () => {
    expect(foldLink('http://diglib.hab.de/mss/42-7-aug-2f/start.htm')).toMatchObject({
      class: 'importable', manifest_url: 'https://iiif.hab.de/object/mss_42-7-aug-2f/manifest',
    });
  });
  it('a HAB URN waits for its redirect; an edition page with no object stays an adapter link', () => {
    expect(foldLink('http://nbn-resolving.de/urn:nbn:de:gbv:23-drucke/xb-4f-123s')).toMatchObject({ provider: 'hab', class: 'importable', needs_redirect: true });
    expect(foldLink('https://diglib.hab.de/ebooks/ed000171/id/perger/start.htm')).toMatchObject({ provider: 'hab', class: 'adapter' });
  });
});
