/**
 * Manifests for libraries that publish an image list but no IIIF manifest (#1873).
 *
 * PRIOR ART: scripts/import/slub-mets-import.mjs `buildManifest` — builds a IIIF v2 manifest
 * from SLUB's METS, but in memory at import, and posts it to /api/import/iiif, which writes every
 * page doc at once. A manifest-only book (#7343, scripts/lib/lazy-pages.mjs) keeps only the URL in
 * `image_source.iiif_manifest` and fetches it again whenever pages are made or archived, so the
 * conversion has to happen at every fetch, not once. src/app/api/import/hab/route.ts points at
 * `diglib.hab.de/mss/<id>/manifest.json`, which does not exist for printed books (iiif.hab.de
 * answers 500 for `drucke_*` / `inkunabeln_*`; it serves manuscripts only). None fits.
 *
 * WHAT. A book whose library has no manifest stores the library's OWN image list as its manifest
 * URL (true provenance: that file is what the pages come from). Every manifest fetcher passes the
 * body through `parseManifestBody(url, text)`, which returns the JSON unchanged for a real manifest
 * and a minimal IIIF Presentation v2 manifest for a recognised image list. The canvases point
 * straight at the library's JPEGs (no image service), so extractCanvasImage() takes `photo` and
 * `thumbnail` from the resource `@id`, in list order.
 *
 * KINDS
 *   hab-facsimile  Herzog August Bibliothek Wolfenbüttel, Wolfenbütteler Digitale Bibliothek:
 *                  https://diglib.hab.de/<collection>/<object>/facsimile.xml (TEI <graphic url>).
 *                  Each page is served at two sizes: <object>/NNNNN.jpg (~1000 px) and
 *                  <object>/max/NNNNN.jpg (~2000 px); the canvas takes the max one.
 *
 *   mets           A Goobi / Kitodo METS file (#1873). The page images are the best JPEG file group
 *                  (MAX, else ORIGINAL, else DEFAULT) in the physical structMap's page order.
 *                  - WLB Stuttgart: https://digital.wlb-stuttgart.de/mets/<urn>.xml (no IIIF at all).
 *                  - SLUB Dresden: its OAI GetRecord (metadataPrefix=mets). SLUB does serve IIIF
 *                    manifests, but they point at 1000 px `.medium.jpg` images; the METS ORIGINAL group
 *                    is the ~2000 px `.original.jpg`, which the 569 SLUB books we already hold use.
 *
 * Fetchers that use it: scripts/lib/lazy-pages.mjs and scripts/lib/manifest-archive.mjs (their
 * default fetchers) and scripts/catalog-coverage/ustc-link-import.mjs.
 */

const WLB_METS = /^https:\/\/digital\.wlb-stuttgart\.de\/mets\/(urn:nbn:de:bsz:24-digibib-[0-9a-z]+)\.xml$/i;
// digital.slub-dresden.de/oai/ answers with a redirect to sachsen.digital/oai; either is accepted.
const SLUB_METS = /^https:\/\/(?:sachsen\.digital\/oai|digital\.slub-dresden\.de\/oai\/?)\?verb=GetRecord&metadataPrefix=mets&identifier=oai:de:slub-dresden:db:id-([0-9X]+)$/i;
const HAB_FACSIMILE = /^https?:\/\/diglib\.hab\.de\/([a-z]+)\/([^/?#]+)\/facsimile\.xml$/i;

/** Which image-list kind a manifest URL is; null for an ordinary IIIF manifest. Pure. */
export function derivedManifestKind(url) {
  const u = String(url || '');
  if (HAB_FACSIMILE.test(u)) return 'hab-facsimile';
  if (WLB_METS.test(u) || SLUB_METS.test(u)) return 'mets';
  return null;
}

/** The facsimile.xml for a WDB viewer link (…/<collection>/<object>/start.htm or the bare object). Pure. */
export function habFacsimileUrl(link) {
  const m = /^https?:\/\/diglib\.hab\.de\/([a-z]+)\/([^/?#]+)(?:\/(?:start\.htm)?)?(?:[?#].*)?$/i.exec(String(link || '').trim());
  if (!m || m[1].toLowerCase() === 'mss') return null;   // manuscripts have real manifests at iiif.hab.de
  return { collection: m[1].toLowerCase(), object: m[2], url: `https://diglib.hab.de/${m[1].toLowerCase()}/${m[2]}/facsimile.xml` };
}

const xmlUnescape = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

/** IIIF v2 manifest from an ordered list of image URLs. Pure. */
export function manifestFromImages(id, label, images, extra = {}) {
  return {
    '@context': 'http://iiif.io/api/presentation/2/context.json',
    '@id': id, '@type': 'sc:Manifest', label,
    ...extra,
    sequences: [{
      '@type': 'sc:Sequence',
      canvases: images.map((u, i) => ({
        '@id': `${id}#canvas-${i + 1}`, '@type': 'sc:Canvas', label: String(i + 1),
        images: [{ '@type': 'oa:Annotation', motivation: 'sc:painting',
          resource: { '@id': u, '@type': 'dctypes:Image', format: 'image/jpeg' }, on: `${id}#canvas-${i + 1}` }],
      })),
    }],
  };
}

/** HAB facsimile.xml → the ordered max-size page URLs (https). Pure. */
export function habFacsimileImages(xml) {
  const out = [];
  const re = /<graphic\b[^>]*\burl="([^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(String(xml)))) {
    const u = xmlUnescape(m[1]).replace(/^http:\/\//i, 'https://');
    const p = /^(https:\/\/diglib\.hab\.de\/[a-z]+\/[^/]+)\/(\d+\.jpg)$/i.exec(u);
    out.push(p ? `${p[1]}/max/${p[2]}` : u);
  }
  return out;
}

/**
 * The manifest a fetcher should use for `url`, given the body it fetched. A recognised image list
 * becomes a IIIF v2 manifest; anything else is parsed as JSON (and throws as JSON.parse does).
 */
export function parseManifestBody(url, text) {
  const kind = derivedManifestKind(url);
  if (kind === 'hab-facsimile') {
    const images = habFacsimileImages(text);
    if (!images.length) throw new Error(`hab-facsimile: no <graphic url> in ${url}`);
    const [, coll, obj] = HAB_FACSIMILE.exec(url);
    return manifestFromImages(url, `HAB Wolfenbüttel ${coll}/${obj}`, images, {
      attribution: 'Herzog August Bibliothek Wolfenbüttel',
      related: `https://diglib.hab.de/${coll}/${obj}/start.htm`,
    });
  }
  if (kind === 'mets') {
    const images = metsImages(text);
    if (!images.length) throw new Error(`mets: no page images in ${url}`);
    const wlb = WLB_METS.exec(url);
    const slub = SLUB_METS.exec(url);
    return manifestFromImages(url, wlb ? `WLB Stuttgart ${wlb[1]}` : `SLUB Dresden ${slub[1]}`, images, wlb
      ? { attribution: 'Württembergische Landesbibliothek Stuttgart', related: `https://nbn-resolving.org/${wlb[1]}` }
      : { attribution: 'Sächsische Landesbibliothek – Staats- und Universitätsbibliothek Dresden', related: `https://digital.slub-dresden.de/id${slub[1]}` });
  }
  return JSON.parse(text);
}

// ── METS (Goobi / Kitodo) ───────────────────────────────────────────────────
/** File groups holding page images, best first: the largest JPEG each library serves. */
const METS_IMAGE_GROUPS = ['MAX', 'ORIGINAL', 'DEFAULT'];

const attr = (attrs, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m ? xmlUnescape(m[1]) : null;
};

/**
 * METS → the ordered page image URLs: the best JPEG file group (MAX, else ORIGINAL, else DEFAULT),
 * in the order of the PHYSICAL structMap's page divs (by ORDER). The mets: prefix is optional and
 * attributes may come in any order. Pure.
 */
export function metsImages(xml) {
  const s = String(xml);
  const groups = new Map();
  for (const g of s.matchAll(/<(?:mets:)?fileGrp\b([^>]*)>([\s\S]*?)<\/(?:mets:)?fileGrp>/g)) {
    const files = new Map();
    for (const f of g[2].matchAll(/<(?:mets:)?file\b([^>]*)>([\s\S]*?)<\/(?:mets:)?file>/g)) {
      const id = attr(f[1], 'ID');
      const href = /<(?:mets:)?FLocat\b[^>]*\bxlink:href="([^"]+)"/.exec(f[2]);
      if (id && href && /^image\/jpe?g$/i.test(attr(f[1], 'MIMETYPE') || '')) files.set(id, xmlUnescape(href[1]));
    }
    if (files.size) groups.set((attr(g[1], 'USE') || '').toUpperCase(), files);
  }
  const use = METS_IMAGE_GROUPS.find(u => groups.has(u));
  if (!use) return [];
  const files = groups.get(use);
  const phys = /<(?:mets:)?structMap\b[^>]*\bTYPE="PHYSICAL"[^>]*>([\s\S]*?)<\/(?:mets:)?structMap>/.exec(s);
  if (!phys) return [...files.values()];
  const pages = [];
  const stack = [];   // open divs; the innermost page div collects the fptrs
  for (const t of phys[1].matchAll(/<(\/?)(?:mets:)?(div|fptr)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, selfClose] = t;
    if (tag === 'fptr') {
      const page = [...stack].reverse().find(Boolean);
      const id = attr(attrs, 'FILEID');
      if (page && !page.file && id && files.has(id)) page.file = files.get(id);
      continue;
    }
    if (close) { stack.pop(); continue; }
    const page = attr(attrs, 'TYPE') === 'page'
      ? { order: Number(attr(attrs, 'ORDER')) || pages.length + 1, seq: pages.length, file: null } : null;
    if (page) pages.push(page);
    if (!selfClose) stack.push(page);
  }
  return pages.filter(p => p.file).sort((a, b) => a.order - b.order || a.seq - b.seq).map(p => p.file);
}

/** The METS URL for a WLB Stuttgart digibib URN (urn:nbn:de:bsz:24-digibib-…), or null. Pure. */
export function wlbMetsUrl(text) {
  const m = /urn:nbn:de:bsz:24-digibib-[0-9a-z]+/i.exec(String(text || ''));
  return m ? `https://digital.wlb-stuttgart.de/mets/${m[0]}.xml` : null;
}

/** The METS (OAI GetRecord) URL for a SLUB record id (the PPN in /id<PPN> or /ppn<PPN>). Pure. */
export const slubMetsUrl = id => `https://sachsen.digital/oai?verb=GetRecord&metadataPrefix=mets&identifier=oai:de:slub-dresden:db:id-${id}`;
