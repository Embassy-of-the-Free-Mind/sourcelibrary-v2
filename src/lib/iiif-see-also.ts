// PRIOR ART: src/lib/iiif-refs.ts (canvas/annotation ids only); the manifest route built its
// seeAlso inline. This extracts it so the shape is testable without a database.
const BASE = 'https://sourcelibrary.org';

/**
 * The manifest's `seeAlso` (IIIF Presentation 3.0): machine-readable descriptions of the book.
 *
 * Both entries sit under /api/, which harvesters reach (the edge 403s them on HTML paths, #794), so
 * the book's schema.org JSON-LD that lives inside /book/<id> is not a usable target. The DTS
 * collection record is this site's standalone JSON-LD description of a book, so that is what is linked;
 * its `id` is the same books.id that `bookNodeId()` (src/lib/jsonld.ts) keys `/book/<id>#original` on.
 */
export function buildManifestSeeAlso(bookId: string, originalManifestUrl?: string): Array<Record<string, unknown>> {
  const id = encodeURIComponent(bookId);
  const seeAlso: Array<Record<string, unknown>> = [
    {
      id: `${BASE}/api/books/${id}`,
      type: 'Dataset',
      label: { en: ['Book metadata (JSON)'] },
      format: 'application/json',
    },
    {
      id: `${BASE}/api/dts/collection?id=${id}`,
      type: 'Dataset',
      label: { en: ['Book description (JSON-LD, Distributed Text Services)'] },
      format: 'application/ld+json',
      profile: 'https://distributed-text-services.github.io/specifications/',
    },
  ];
  if (originalManifestUrl) {
    seeAlso.push({
      id: originalManifestUrl,
      type: 'Manifest',
      label: { en: ['Original IIIF manifest'] },
      format: 'application/ld+json',
    });
  }
  return seeAlso;
}
