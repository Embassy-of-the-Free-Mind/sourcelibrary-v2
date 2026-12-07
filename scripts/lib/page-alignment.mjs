/**
 * Page image/text alignment check (perceptual hash).
 *
 * Answers one question about a book: does the archived page image at index N
 * actually show the same leaf as the page's own source URL, or is the archived
 * sequence offset by a page?
 *
 * Two independent defects have produced that offset:
 *   - #3186/#3357 — e-rara imports whose PDF source has a cover sheet prepended,
 *     making photo_original a one-page-offset parallel sequence. The full-res
 *     re-archive sweep overwrote archived_photo from photo_original and slid
 *     every image one page against its OCR.
 *   - #3368 — scripts/workers/archive-bulk.mjs indexes the IA *_jp2.zip with the
 *     IIIF leaf number from /page/nN, assuming zip ordinal == leaf number. For
 *     items where those differ, every page was archived its neighbour's scan.
 *
 * Verdicts (from the sampled majority):
 *   aligned   — source[N] ≈ archived[N]                → sequences agree
 *   shift+1   — source[N] ≈ archived[N+1]              → archived runs one leaf behind
 *   ambiguous — neither holds consistently             → needs manual review
 *   unknown   — too few usable pages / all fetches failed
 *
 * Measured Hamming separation on real data: same image ≤12, different ≥16.
 *
 * NOTE: a shift+1 verdict does NOT by itself mean readers see a misaligned page.
 * That depends on which image the OCR was transcribed from — see
 * readerVisibleShift() below.
 */

import { computeDHash } from './dhash.mjs';

export const HASH_MATCH = 12; // ≤ this Hamming distance = same image
export const HASH_DIFF = 16;  // ≥ this = clearly different image

/** dHash a raw image buffer, returned as the 16-char hex of scripts/lib/dhash.mjs. */
export async function hashBuffer(buffer) {
  return computeDHash(buffer);
}

/** Hamming distance between two 16-char hex dHashes. */
export function hammingHex(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

/** An archived_photo we can actually fetch (not a failure sentinel). */
export function isUsableArchive(url) {
  return typeof url === 'string' && /^https?:\/\//.test(url) && !/archive[_-]?fail|unavailable/i.test(url);
}

/**
 * Compare each sampled page's source image against the archived image at the
 * same index and at the next index.
 *
 * @param {Array} pages           ALL page docs, ascending by page_number. Used to
 *                                resolve the N+1 neighbour, which may not itself
 *                                be a candidate.
 * @param {object} opts
 * @param {(url:string)=>Promise<string>} opts.hashUrl        fetch + dHash a URL -> hex
 * @param {(page:object)=>string}         opts.sourceUrlFor   URL to hash for the source side
 * @param {(page:object)=>boolean}        opts.isUsableSource can this page's source be mapped to a leaf?
 * @param {Array}                         [opts.candidates]   pages to SAMPLE from; defaults to all.
 *   Pass the subset written by the writer under test. A book can have its pages
 *   archived by several paths — e.g. 30 of 640 pages via bulk_jp2 and the rest
 *   via per-page IIIF — and sampling the whole book then tests the wrong pages
 *   and returns a false "aligned". This produced false negatives until fixed.
 * @param {number}                        [opts.samples=3]    interior pages to sample
 * @param {boolean}                       [opts.tiesAbstain=false] a sample whose source matches BOTH its own archived
 *   image and the next one (both within HASH_MATCH) casts no vote, and is counted in `votes.tie`. Two pages of the same
 *   layout (facing versos of a two-column book) can sit 3 or 4 bits apart, and the default rule then lets the smaller
 *   distance decide: one such sample turned a correctly relabelled book `mixed` (v3#484, 69b635a01c1c21a373828b01).
 *   Off by default: callers that plan a repair on unanimous votes keep the rule they were measured with.
 * @returns {Promise<{verdict:string, offset?:number, detail:string}>}
 */
export async function checkAlignment(pages, { hashUrl, sourceUrlFor, isUsableSource, candidates, samples = 3, tiesAbstain = false }) {
  // Sample interior pages carrying both a usable source and a usable archive.
  // Skip page 1 — cover/title special-casing lives there and is legitimately
  // inserted or dropped by some providers.
  const usable = (candidates ?? pages).filter(p =>
    isUsableSource(p) && isUsableArchive(p.archived_photo) && p.page_number >= 2);
  if (usable.length < 2) return { verdict: 'unknown', detail: 'too-few-usable-pages', votes: { aligned: 0, shift: 0, checked: 0 } };

  const byNum = new Map(pages.map(p => [p.page_number, p]));
  const picks = [];
  for (let i = 1; i <= samples; i++) {
    const p = usable[Math.floor(usable.length * (i / (samples + 1)))];
    if (p && !picks.includes(p)) picks.push(p);
  }

  let alignedVotes = 0, shiftVotes = 0, checked = 0, ties = 0;
  for (const p of picks) {
    try {
      const oh = await hashUrl(sourceUrlFor(p));
      const same = byNum.get(p.page_number)?.archived_photo;
      const next = byNum.get(p.page_number + 1)?.archived_photo;
      const dSame = isUsableArchive(same) ? hammingHex(oh, await hashUrl(same)) : 99;
      const dNext = isUsableArchive(next) ? hammingHex(oh, await hashUrl(next)) : 99;
      checked++;
      if (tiesAbstain && dSame <= HASH_MATCH && dNext <= HASH_MATCH) ties++;
      else if (dSame <= HASH_MATCH && dSame < dNext) alignedVotes++;
      else if (dNext <= HASH_MATCH && dNext < dSame) shiftVotes++;
    } catch { /* count as no-vote */ }
  }

  // Callers get the raw votes, not just the verdict. The verdict demands
  // unanimity, which is right for reporting but too brittle to gate a repair on:
  // one flaky fetch turns a genuine shift+1 into `ambiguous` and the book is
  // skipped. A repair caller can safely act on "some samples say shifted and
  // NONE say aligned" — see repair-bulk-jp2-offset.mjs.
  const votes = { aligned: alignedVotes, shift: shiftVotes, checked, ...(tiesAbstain ? { tie: ties } : {}) };
  if (checked === 0) return { verdict: 'unknown', detail: 'all-hash-fetches-failed', votes };
  if (alignedVotes === checked) return { verdict: 'aligned', detail: `${alignedVotes}/${checked}`, votes };
  if (shiftVotes === checked) return { verdict: 'shift+1', offset: 1, detail: `${shiftVotes}/${checked}`, votes };
  return { verdict: 'ambiguous', detail: `aligned=${alignedVotes} shift=${shiftVotes} of ${checked}`, votes };
}

/**
 * Given a shift+1 book, decide whether READERS actually see a misaligned page.
 *
 * A shifted archive is necessary but not sufficient. What matters is which image
 * the OCR was transcribed from:
 *
 *   OCR ran BEFORE archival → OCR read the source URL (correct leaf) while the
 *                             reader is shown the archived image (shifted leaf)
 *                             → text and image disagree. VISIBLE DEFECT.
 *   OCR ran AFTER archival  → OCR read the archived image too, so text and image
 *                             agree with each other. Not reader-visible (the
 *                             stored source pointer is still wrong, which matters
 *                             for citation/IIIF URLs but not for reading).
 *
 * Verified on real data: Pseudodoxia (#3368) and The Federalist OCR'd before
 * archival and are visibly broken; Historia de Yucatán hashes as shift+1 but its
 * image and OCR both read printed 333 — no reader-visible defect.
 *
 * @returns {{visible:number, consistent:number, unknown:number}} page counts
 */
export function readerVisibleShift(pages) {
  let visible = 0, consistent = 0, unknown = 0;
  for (const p of pages) {
    const ocrAt = p.ocr?.updated_at || p.ocr?.created_at;
    const archAt = p.archive_metadata?.archived_at;
    if (!ocrAt || !archAt) { unknown++; continue; }
    if (new Date(ocrAt) < new Date(archAt)) visible++;
    else consistent++;
  }
  return { visible, consistent, unknown };
}

/**
 * May an image repair finish a book whose text was already moved (#8266)?
 *
 * repair-bulkjp2-text-shift.mjs moved text on 8 books and left the images for later, under
 * `archive_metadata.jp2_text_shift_awaiting_image_rearchive`. The timing test above cannot judge
 * such a book: its OCR timestamps predate the move, and on Lingua Aegyptiaca they said the text
 * had read the shifted image when it had not. So the witness is a person: slots whose source
 * leaf was opened and showed the stored text, one near each end of the repaired range.
 *
 * @param {{archive_metadata?: object}} book
 * @param {number[]} byEye slots opened against the source leaf
 * @param {number[]} slots page numbers the repair would rewrite
 * @returns {{ok: boolean, reason?: string}}
 */
export function halfRepairWitness(book, byEye, slots) {
  if (book?.archive_metadata?.jp2_text_shift_awaiting_image_rearchive !== true) {
    return { ok: false, reason: 'book is not awaiting an image re-archive' };
  }
  if (!slots.length) return { ok: false, reason: 'no pages to repair' };
  const from = Math.min(...slots), to = Math.max(...slots), third = (to - from) / 3;
  const inRange = (byEye || []).filter(n => Number.isInteger(n) && n >= from && n <= to);
  const nearStart = inRange.some(n => n <= from + third);
  const nearEnd = inRange.some(n => n >= to - third);
  if (!nearStart || !nearEnd) {
    return { ok: false, reason: `needs an opened slot in the first and last third of ${from}-${to}` };
  }
  return { ok: true };
}

/**
 * Was this page's text stranded by an IMAGE repair (#5309)?
 *
 * repair-bulk-jp2-offset.mjs (#3368) re-archived shifted bulk-JP2 images from
 * IIIF. Pages OCR'd AFTER the shifted archive was written had transcribed the
 * shifted image; once the image was corrected, their text showed the
 * neighbouring leaf beside the right scan. The repair flagged them
 * `needs_reocr`, but no worker reads that flag, so the re-OCR never happened
 * and the 2026-07-29 image repair turned self-consistent pages into
 * reader-visible ones.
 *
 * Decided from timestamps, not the flag: the flag is only a hint (it was
 * written only when both timestamps existed and the post-check passed).
 *
 * @param {object} page        page doc with ocr.{data,updated_at,created_at}
 *                             and archive_metadata.{source,archived_at}
 * @param {Date|string} repairedAt  books.archive_metadata.jp2_offset_repaired_at
 * @returns {'stranded'|'resolved'|'pre_archival'|'no_text'|'not_bulk'|'unknown'}
 *   stranded     — text read the shifted image and predates the image repair
 *   resolved     — OCR rewritten after the image repair
 *   pre_archival — OCR read the IIIF source before archival; always correct
 */
export function strandedByImageRepair(page, repairedAt) {
  if (page?.archive_metadata?.source !== 'bulk_jp2') return 'not_bulk';
  if (!String(page?.ocr?.data || '').trim()) return 'no_text';
  const ocrAt = page.ocr.updated_at || page.ocr.created_at;
  const archAt = page.archive_metadata.archived_at;
  if (!ocrAt || !archAt || !repairedAt) return 'unknown';
  const o = new Date(ocrAt).getTime(), a = new Date(archAt).getTime(), r = new Date(repairedAt).getTime();
  if ([o, a, r].some(Number.isNaN)) return 'unknown';
  if (o >= r) return 'resolved';
  // Text moved onto its own leaf after the image repair (repair-text-offset-segments.mjs, #5803): the ocr
  // keeps its original date, so without this the page would still read as stranded.
  const moved = new Date(page.text_shift_repaired_at || 0).getTime();
  if (moved >= r) return 'resolved';
  if (o < a) return 'pre_archival';
  return 'stranded';
}

// ── Per-page leaf check (#3186, Siku Quanshu re-fetch) ──
//
// The sampled verdict above uses an 8×8 dHash, and so does its 12/16 cut. That cannot separate two
// leaves of one ruled layout: on 55 Siku pages (10 books, 2026-11-07) a 16×16 dHash put one page's
// own leaf at 40 and the leaf two over at 39, and the sampled guard had already blocked an aligned
// Siku book as `ambiguous`. A grayscale signature correlates the CONTENT instead: same leaf (stored
// 3-channel ~770 px vs the Archive's 1-bit ~2300 px master) r 0.920–0.993; leaves ±1/±2 at most 0.848.
export const LEAF_SIG_W = 48;
export const LEAF_SIG_H = 64;
export const LEAF_MIN_CORR = 0.9;

/** 48×64 grayscale signature of an image buffer. */
export async function leafSignature(buffer) {
  const { default: sharp } = await import('sharp');
  const px = await sharp(buffer, { limitInputPixels: false }).greyscale()
    .resize(LEAF_SIG_W, LEAF_SIG_H, { fit: 'fill' }).raw().toBuffer();
  return Float64Array.from(px);
}

/** Pearson r of two signatures; 0 when either is flat (a blank page carries no evidence). */
export function signatureCorrelation(a, b) {
  const n = Math.min(a.length, b.length);
  let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Is `fetched` the same leaf as `held`? { same, r }. */
export async function sameLeaf(held, fetched, { minCorr = LEAF_MIN_CORR } = {}) {
  const r = signatureCorrelation(await leafSignature(held), await leafSignature(fetched));
  return { same: r >= minCorr, r: Math.round(r * 1000) / 1000 };
}
