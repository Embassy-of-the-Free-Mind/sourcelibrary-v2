/**
 * Live books whose cover is a scanner's page, not a page of the book (v3#1203).
 *
 * PRIOR ART: scripts/lib/scanner-notice.mjs — finds and hides the scanner pages themselves; a book's cover is a stored URL
 * and is not moved when its page is hidden, so a hidden notice stays on the card. scripts/audit/bph-cover-quality.mjs and
 * scripts/audit/cover-frame-provenance.mjs — judge a cover's image quality and where its frame came from, not whether it is
 * a scanner sheet. The one-off scan of 2026-11-26 (walked the edge rows of every live book, about 2 h of Atlas reads)
 * — this check reads only pages already typed `digitizer-insert` (indexed), so it can run every night.
 *
 * Two findings:
 *  - `scanner-page`: the cover image is one of the book's pages typed `digitizer-insert` (hidden or not);
 *  - `ia-google-thumb`: the cover is an `archive.org/download/<id>/page/nN` URL on a Google scan. The card never loads that
 *    URL; getBookCoverUrl (src/lib/utils.ts) swaps it for the Archive's item thumbnail, which on a Google scan is the
 *    notice whatever N is.
 */

/** One identity for a page image, whatever size, IIIF form or host it is written in. */
export function coverImageKey(url) {
  if (typeof url !== 'string' || !url) return null;
  let m = url.match(/archive\.org\/download\/([^/]+)\/page\/n(\d+)/);
  if (m) return `ia:${m[1]}:${Number(m[2])}`;
  let decoded = url;
  try { decoded = decodeURIComponent(url); } catch { /* keep as written */ }
  m = decoded.match(/iiif\.archive\.org\/image\/iiif\/\d\/([^/]+)\/.*_(\d{4})\.jp2/);
  if (m) return `ia:${m[1]}:${Number(m[2])}`;
  return url.replace(/[?#].*$/, '').replace(/\/full\/[^/]+\/\d+\/default\.\w+$/, '').replace(/^https?:\/\//, '');
}

/** The page number an R2 cover URL names (`/archived/<book>/<n>.jpg`, `/pages/<book>/0001.jpg`), or null. */
export function coverPageNumberFromUrl(url) {
  const m = typeof url === 'string' ? url.match(/\/(?:archived|cropped|pages)\/[^/]+\/(\d+)\.(?:jpe?g|webp|avif)/) : null;
  return m ? Number(m[1]) : null;
}

/** Pure: is this page the image the book shows as its cover? */
export function coverIsOnPage(book, page) {
  const key = coverImageKey(book?.thumbnail);
  if (key && [page.photo, page.archived_photo, page.cropped_photo].some((u) => coverImageKey(u) === key)) return true;
  const n = coverPageNumberFromUrl(book?.thumbnail);
  if (n !== null) return n === page.page_number;
  // A URL that names no page (a cover upload, an R2 key by id): fall back to the stored cover page only when the
  // thumbnail is the page's own crop by id.
  const byId = typeof book?.thumbnail === 'string' ? book.thumbnail.match(/\/cropped\/[^/]+\/([0-9a-f]{24})\./) : null;
  return byId ? byId[1] === page.id : false;
}

/** Google scans on the Archive: `…goog` items and `bub_gb_` items. */
export const GOOGLE_IA_ID = /^bub_gb_|goog$/;
const IA_PAGE_COVER = /archive\.org\/download\/([^/]+)\/page\//;
/** Pure: a cover the card turns into the Archive's item thumbnail of a Google scan. */
export function isGoogleIaThumbCover(book) {
  const m = typeof book?.thumbnail === 'string' ? book.thumbnail.match(IA_PAGE_COVER) : null;
  return !!m && GOOGLE_IA_ID.test(m[1]);
}

const LIVE = { visible: true, pages_count: { $gt: 0 } };
const BOOK_PROJECTION = { _id: 0, id: 1, title: 1, thumbnail: 1, thumbnail_source: 1, cover_page: 1, ia_identifier: 1 };

/**
 * Every live book whose cover is a scanner page.
 * @returns {Promise<{ findings: Array<{ book_id: string, title: string|null, why: 'scanner-page'|'ia-google-thumb', page: number|null, hidden: boolean|null, thumbnail_source: string|null }>, counts: { 'scanner-page': number, 'ia-google-thumb': number, total: number }, scanner_pages: number }>}
 */
export async function findScannerCovers(db, { maxTimeMS = 120000 } = {}) {
  const pages = await db.collection('pages')
    .find({ page_type: 'digitizer-insert' }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, hidden: 1, photo: 1, archived_photo: 1, cropped_photo: 1 } })
    .maxTimeMS(maxTimeMS).toArray();
  const byBook = new Map();
  for (const p of pages) {
    if (!byBook.has(p.book_id)) byBook.set(p.book_id, []);
    byBook.get(p.book_id).push(p);
  }
  const findings = [];
  const ids = [...byBook.keys()];
  for (let i = 0; i < ids.length; i += 1000) {
    const books = await db.collection('books').find({ id: { $in: ids.slice(i, i + 1000) }, ...LIVE }, { projection: BOOK_PROJECTION }).maxTimeMS(maxTimeMS).toArray();
    for (const b of books) {
      const page = byBook.get(b.id).find((p) => coverIsOnPage(b, p));
      if (page) findings.push({ book_id: b.id, title: b.title ?? null, why: 'scanner-page', page: page.page_number, hidden: page.hidden ?? null, thumbnail_source: b.thumbnail_source ?? null });
    }
  }
  const seen = new Set(findings.map((f) => f.book_id));
  const iaBooks = await db.collection('books').find({ ...LIVE, thumbnail: /archive\.org\/download\/[^/]+\/page\// }, { projection: BOOK_PROJECTION }).maxTimeMS(maxTimeMS).toArray();
  for (const b of iaBooks) {
    if (!seen.has(b.id) && isGoogleIaThumbCover(b)) findings.push({ book_id: b.id, title: b.title ?? null, why: 'ia-google-thumb', page: null, hidden: null, thumbnail_source: b.thumbnail_source ?? null });
  }
  const counts = { 'scanner-page': 0, 'ia-google-thumb': 0, total: findings.length };
  for (const f of findings) counts[f.why]++;
  return { findings, counts, scanner_pages: pages.length };
}
