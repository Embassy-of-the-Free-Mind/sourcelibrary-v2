// PRIOR ART: scripts/lib/catalogue-authority.mjs recordUrlFor — returns machine records (METS, manifests) for metadata reads;
// scripts/lib/artwork-source-record.mjs recordUrl — museum artworks only. Neither gives the page a person opens.
/**
 * The page a READER can open at the library that published a book's scans.
 *
 * `image_source.source_url` is meant to be that page, but the IIIF importers stored the
 * manifest there instead: about 31,000 live books (2026-12-13). A manifest is a JSON file,
 * so "Scans from: Biblioteca Medicea Laurenziana" opened a screen of code.
 *
 * Resolved when shown, not rewritten in the database: the stored manifest is still the
 * right identifier for jobs that read it, and the next IIIF import is covered too.
 *
 * Rules:
 *   - a stored page that is not a manifest is returned as it is;
 *   - a manifest is turned into its library's item page only by a rule below, each opened
 *     and checked against a real book on 2026-12-13 (exceptions are noted at the rule);
 *   - a manifest with no rule returns undefined, and the caller shows the library's name
 *     without a link. Never hand a reader the JSON. The "IIIF: View manifest" row keeps it.
 */

export interface SourceRecordInput {
  source_url?: string | null;
  iiif_manifest?: string | null;
  provider?: string | null;
}

/** Manifest URL → item page. Matched against the URL without its scheme, query or trailing slash. */
const RULES: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^(?:www\.)?e-(rara|manuscripta)\.ch\/i3f\/v\d+\/(\d+)\/manifest$/, m => `https://www.e-${m[1]}.ch/${m[2]}`],
  [/^api\.digitale-sammlungen\.de\/iiif\/presentation\/v\d\/([^/]+)\/manifest$/, m => `https://www.digitale-sammlungen.de/en/details/${m[1]}`],
  [/^digi\.ub\.uni-heidelberg\.de\/diglit\/iiif3?\/([^/]+)\/manifest(?:\.json)?$/, m => `https://digi.ub.uni-heidelberg.de/diglit/${m[1]}`],
  // CONTENTdm, any library's server: the Laurenziana's Plutei (cdm21059) and others.
  [/^([^/]*contentdm\.oclc\.org)\/(?:digital\/)?iiif\/(?:\d\/|info\/)?([^/:]+)[:/](\d+)\/manifest\.json$/, m => `https://${m[1]}/digital/collection/${m[2]}/id/${m[3]}`],
  [/^gallica\.bnf\.fr\/iiif\/(ark:\/\d+\/[^/]+)\/manifest\.json$/, m => `https://gallica.bnf.fr/${m[1]}`],
  [/^content\.staatsbibliothek-berlin\.de\/dc\/(?:PPN)?([^/]+?)(?:-\d{4})?\/manifest$/, m => `https://digital.staatsbibliothek-berlin.de/werkansicht?PPN=PPN${m[1]}`],
  // Harvard's own persistent name for the object, with the ":MANIFEST:2" delivery suffix dropped.
  [/^(nrs\.(?:lib\.)?harvard\.edu\/urn-3:.+?):manifest(?::\d+)?$/i, m => `https://${m[1]}`],
  [/^eap\.bl\.uk\/archive-file\/([^/]+)\/manifest$/, m => `https://eap.bl.uk/archive-file/${m[1]}`],
  [/^digi\.vatlib\.it\/iiif\/([^/]+)\/manifest\.json$/, m => `https://digi.vatlib.it/view/${m[1]}`],
  [/^manifests\.sub\.uni-goettingen\.de\/(?:id|iiif\/presentation)\/([^/]+?)(?:\/manifest)?$/, m => `https://gdz.sub.uni-goettingen.de/id/${m[1]}`],
  [/^(?:www\.)?digitalcollections\.manchester\.ac\.uk\/iiif\/([^/]+)$/, m => `https://www.digitalcollections.manchester.ac.uk/view/${m[1]}`],
  [/^iiif\.archive\.org\/iiif\/(?:\d\/)?([^/]+)\/manifest\.json$/, m => `https://archive.org/details/${m[1]}`],
  [/^(?:www\.)?dl\.ndl\.go\.jp\/api\/iiif\/(\d+)\/manifest\.json$/, m => `https://dl.ndl.go.jp/pid/${m[1]}`],
  // e-codices: the first hyphen ends the library's code ("ubb-AN-IV-0001" → ubb / AN-IV-0001).
  [/^(?:www\.)?e-codices\.unifr\.ch\/metadata\/iiif\/([^/-]+)-([^/]+)\/manifest\.json$/, m => `https://www.e-codices.unifr.ch/en/list/one/${m[1]}/${m[2]}`],
  [/^digitalcollections\.universiteitleiden\.nl\/iiif_manifest\/item(?::|%3A)(\d+)\/manifest$/i, m => `https://hdl.handle.net/1887.1/item:${m[1]}`],
  [/^heritage\.tudelft\.nl\/iiif\/manifests\/([^/]+)\/manifest\.json$/, m => `https://heritage.tudelft.nl/en/objects/${m[1]}`],
  // Goobi viewers (Allard Pierson and the Embassy's books at Amsterdam; Chester Beatty). Both sites stop
  // scripts, so these two are the page named in the library's own manifest, not one we opened.
  [/^(uvaerfgoed\.nl|viewer\.cbl\.ie)\/viewer\/api\/v1\/records\/([^/]+)\/manifest$/, m => `https://${m[1]}/viewer/image/${m[2]}/1/`],
  // "Full record view" in the library's own manifest.
  [/^permalinkbnd\.bnportugal\.gov\.pt\/iiif\/(\d+)\/manifest$/, m => `https://permalinkbnd.bnportugal.gov.pt/idurl/1/${m[1]}`],
  [/^(archivum-laureshamense-digital\.de|digi\.hadw-bw\.de)\/view\/iiif\/([^/]+)\/manifest\.json$/, m => `https://${m[1]}/view/${m[2]}`],
  [/^purl\.stanford\.edu\/([a-z0-9]+)\/iiif\/manifest$/, m => `https://purl.stanford.edu/${m[1]}`],
  [/^dms-data\.stanford\.edu\/data\/manifests\/[^/]+\/([a-z0-9]+)\/manifest\.json$/, m => `https://purl.stanford.edu/${m[1]}`],
];

/** A IIIF manifest by the shape of its address, whichever library serves it. */
export function isManifestUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const path = u.pathname.toLowerCase();
  return /^(manifests|iiif)\./.test(u.hostname)
    || /\/manifest(\.json)?\/?$/.test(path)
    || /:manifest(:\d+)?$/.test(path)
    || /\/iiif(_manifest|\/|$)/.test(path);
}

function pageForManifest(url: string): string | undefined {
  const bare = url.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  for (const [pattern, page] of RULES) {
    const m = bare.match(pattern);
    if (m) return page(m);
  }
  return undefined;
}

/** The reader's page for these scans, or undefined when we do not know one. */
export function sourceRecordUrl(src: SourceRecordInput | null | undefined): string | undefined {
  const stored = src?.source_url?.trim();
  if (stored && /^https?:\/\//i.test(stored) && !isManifestUrl(stored)) return stored;
  for (const candidate of [stored, src?.iiif_manifest?.trim()]) {
    const page = candidate ? pageForManifest(candidate) : undefined;
    if (page) return page;
  }
  return undefined;
}

/**
 * The same, for a whole book: adds the Embassy of the Free Mind's books, which were scanned
 * in house and have no page on another site. Theirs is the record in the Embassy's own
 * catalogue, named by the number (UBN) the importer stored.
 */
export function bookRecordUrl(
  book: { image_source?: SourceRecordInput | null; dublin_core?: { dc_source?: unknown } | null } | null | undefined,
): string | undefined {
  const page = sourceRecordUrl(book?.image_source);
  if (page || book?.image_source?.provider !== 'bph') return page;
  const ubn = String(book.dublin_core?.dc_source ?? '').match(/\bUBN:\s*(\d+)/)?.[1];
  return ubn ? `https://bph.sourcelibrary.org/catalog/${ubn}` : undefined;
}
