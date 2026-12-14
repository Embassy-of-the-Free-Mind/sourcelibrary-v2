/**
 * Which display copy stands in for a page-image master (#1464, the master fence).
 *
 * PRIOR ART: scripts/audit/master-fence-coverage.ts `displayCandidates` (the same rule, TypeScript-only and
 * inside an audit that runs on import, so a script cannot import it); src/lib/fenced-image-url.ts
 * (`fenceSafeImageUrl`: the RUNTIME answer, a master becomes an /api/image proxy URL; this file is the
 * STORED-DATA answer, a master URL becomes the display file R2 already holds). The audit now imports this.
 *
 * The rule, checked by pixel comparison (diff <= 0.2 of 255 on an 8x8 grey thumbnail, 160+ pairs):
 *   archived/<id>/<n>.jpg          -> pages/<id>/<NNNN>.jpg        (same 1-based page number)
 *   archived/<id>-<NNNN>.jpg       -> pages/<id>/<NNNN>.jpg        (a flat-named master)
 *   books/<id>/pages/<NNNN>.jpg    -> pages/<id>/<NNNN + 1>.jpg    (PDF/Kloss import files are 0-based)
 * A `-marked` sibling (the watermarked copy, made where the plain display is unmarked) is preferred when it
 * exists. uploads/ (cover and collection uploads) and archive/ have no display copy: they go through /api/image.
 */
export const HOST = 'https://images.sourcelibrary.org/';

/** Every fenced master URL in a string, with its key. */
export const MASTER_URL = /https:\/\/images\.sourcelibrary\.org\/((?:archived|books)\/[^\s"'<>)\\?]+)/g;

/** Candidate display keys for a master key, best first. Empty when no rule applies. */
export function displayCandidates(key, { thumb = false } = {}) {
  let m = key.match(/^archived\/([^/]+)\/(\d+)\.jpe?g$/);
  let base = null;
  if (m) base = `pages/${m[1]}/${m[2].padStart(4, '0')}`;
  else if ((m = key.match(/^archived\/([0-9a-f]{24})-(\d+)\.jpe?g$/))) base = `pages/${m[1]}/${m[2].padStart(4, '0')}`; // a flat-named master (7 stored refs)
  else if ((m = key.match(/^books\/([^/]+)\/pages\/(\d+)\.jpe?g$/))) base = `pages/${m[1]}/${String(parseInt(m[2], 10) + 1).padStart(4, '0')}`;
  else if ((m = key.match(/^(pages\/.+)-full\.jpe?g$/))) base = m[1];
  if (!base) return [];
  return [...(thumb ? [`${base}-thumb.jpg`] : []), `${base}-marked.jpg`, `${base}.jpg`];
}

/** HEAD a key on the image host: 200 with an image content-type. */
export async function headOk(key, cache = new Map()) {
  if (cache.has(key)) return cache.get(key);
  let ok = false;
  for (let i = 0; i < 3 && !ok; i++) {
    try {
      const r = await fetch(HOST + key.split('/').map(encodeURIComponent).join('/'), { method: 'HEAD' });
      ok = r.status === 200 && (r.headers.get('content-type') || '').startsWith('image/');
      if (r.status === 404) break;
    } catch { /* retry */ }
  }
  cache.set(key, ok);
  return ok;
}

/** The first candidate that exists, as a full URL, or null. */
export async function resolveDisplayUrl(masterUrl, opts = {}, cache) {
  const key = decodeURIComponent(masterUrl.slice(HOST.length).split('?')[0]);
  for (const c of displayCandidates(key, opts)) if (await headOk(c, cache)) return HOST + c;
  return null;
}

/** Run `fn` over items with n in flight. */
export async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}
