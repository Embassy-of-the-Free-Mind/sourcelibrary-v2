// Picture boxes from the OCR read (v3#433, adopted 2026-11-20; built by v3#601).
//
// PRIOR ART: scripts/lib/ocr-result-parse.mjs parseDetectedImages reads a `<detected-images>` JSON block that the live
//   prompt no longer asks for, and image-extract-worker.mjs buildPageWrites writes the agy/vision extractor's answer
//   (it runs on import, so it cannot be imported). Neither reads a box on `<image-desc>`. This file reads that box and
//   writes it with the same shapes those writers use (fractional bbox, buildGalleryDoc rows, `ocr_tag` source, which
//   every crop and gallery allowlist already takes: THUMBNAILER_SOURCES in stage-coverage.mjs).
//
// The prompt (Standard OCR 19.3) asks for box="ymin,xmin,ymax,xmax" on 0-1000 of the image the model was shown. That
// image is the page source scaled (fitLongEdge keeps proportions), so the box as fractions is a box on getPageSource().
// A page read with the box prompt whose every <image-desc> carries a usable box (none at all counts) is extracted: it
// gets image_extraction_updated_at (unless the read typed it a picture page and tagged nothing), so the agy extractor (image-extract-worker.mjs --engine agy) never sends it, and a
// book whose pages are all extracted is stamped finished by that worker's no-candidates path without a model call.
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { buildGalleryDoc } from './gallery-doc.mjs';
import { coerceImageType, isTrivialGalleryDetection } from './gallery-image-types.mjs';
import { IMAGE_CANDIDATE_PAGE_TYPES } from './image-extraction-filter.mjs';

/** The words of the instruction; a prompt that contains them asked for boxes. */
export const BOX_ATTR_SPEC = 'box="ymin,xmin,ymax,xmax"';
export const promptAsksForBoxes = (sent) => typeof sent === 'string' && sent.includes(BOX_ATTR_SPEC);

/** The page fields writeReadPictures needs: getPageSource() and galleryImageUrl() read these. */
export const PICTURE_PAGE_FIELDS = Object.freeze({ id: 1, book_id: 1, page_number: 1, enhanced_photo: 1, cropped_photo: 1, archived_photo: 1, photo_original: 1, photo: 1, crop: 1, split_from_spread: 1, split_from_pecha: 1 });

/** Same floor as every other writer: a row reaches the gallery at gallery_quality >= 0.5. */
export const GALLERY_FLOOR = 0.5;
/** The tag's significance stands in for the extractor's gallery_quality. */
const QUALITY_BY_SIGNIFICANCE = { high: 0.7, low: 0.3 };
/** A box covering less than this share of either side is a speck, not a picture. */
const MIN_SIDE = 0.02;

const TAG_RE = /<image-desc\b([^>]*)>([\s\S]*?)<\/image-desc>/gi;
const attr = (attrs, name) => {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'));
  return m ? m[1].trim() : null;
};

/** box="ymin,xmin,ymax,xmax" (0-1000) -> {x,y,width,height} fractions, or null when it is not a usable box. */
export function boxToBbox(box) {
  if (typeof box !== 'string') return null;
  const parts = box.split(/[\s,]+/).filter(Boolean).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 1000)) return null;
  const [ymin, xmin, ymax, xmax] = parts;
  const width = (xmax - xmin) / 1000, height = (ymax - ymin) / 1000;
  if (width < MIN_SIDE || height < MIN_SIDE) return null;
  const r = (n) => Math.round(n * 10000) / 10000;
  return { x: r(xmin / 1000), y: r(ymin / 1000), width: r(width), height: r(height) };
}

/**
 * Every <image-desc> in a read, with its box.
 * @returns {{ tags: number, boxed: Array<Record<string, unknown>>, unboxed: number }}
 */
export function parseImageDescBoxes(text, { model = null, now = new Date() } = {}) {
  const boxed = [];
  let tags = 0, unboxed = 0;
  for (const m of String(text ?? '').matchAll(TAG_RE)) {
    tags++;
    const attrs = m[1] || '';
    const bbox = boxToBbox(attr(attrs, 'box'));
    if (!bbox) { unboxed++; continue; }
    const significance = (attr(attrs, 'significance') || '').toLowerCase();
    const size = (attr(attrs, 'size') || '').toLowerCase();
    const description = stripMarkupTags(m[2]).replace(/\s+/g, ' ').trim();
    boxed.push({
      description,
      type: coerceImageType(attr(attrs, 'type')) ?? 'unknown',
      bbox,
      gallery_quality: QUALITY_BY_SIGNIFICANCE[significance] ?? 0.3,
      gallery_rationale: `OCR read <image-desc>: significance ${significance || 'not given'}, size ${size || 'not given'}`,
      detected_at: now,
      detection_source: 'ocr_tag',
      model,
    });
  }
  // A tag the pattern did not match (self-closing, unclosed) is a picture without a usable box.
  const opened = (String(text ?? '').match(/<image-desc\b/gi) || []).length;
  if (opened > tags) unboxed += opened - tags;
  return { tags, boxed, unboxed };
}

/**
 * What a read can write as pictures. `write` is false when the prompt did not ask for boxes, when the read was of an
 * image other than the page source the crops are cut from, or when a tag came back without a usable box (the agy
 * extractor then still takes the page).
 */
export function picturesFromRead({ text, sent, imageUrl, pageSource, model, now = new Date() }) {
  if (!promptAsksForBoxes(sent)) return { write: false, reason: 'prompt_without_boxes', tags: 0, boxed: [], unboxed: 0 };
  const parsed = parseImageDescBoxes(text, { model, now });
  if (imageUrl && pageSource && imageUrl !== pageSource) return { write: false, reason: 'read_another_image', ...parsed };
  if (parsed.unboxed > 0) return { write: false, reason: 'tag_without_box', ...parsed };
  // A page the read typed as a picture page but tagged nothing stays with the extractor, which sends such pages
  // whatever their markup (image-extract-worker.mjs IMAGE_CANDIDATE_PAGE_TYPES).
  const pageType = String(text ?? '').match(/<page-type>\s*([a-z-]+)\s*<\/page-type>/i)?.[1]?.toLowerCase();
  if (parsed.tags === 0 && pageType && IMAGE_CANDIDATE_PAGE_TYPES.includes(pageType)) return { write: false, reason: 'picture_page_without_tag', ...parsed };
  return { write: true, reason: null, ...parsed };
}

/**
 * A box around music notation: the read tags every staff of a chant or score page, and each became a gallery row (the
 * first two hours live put 100 staff strips from one gradual in the gallery, v3#601). It stays in detected_images.
 */
const MUSIC_WORDS = /\b(?:musical (?:notation|score|staff|staves?)|square notation|music notation|neumes?|staves|four-line staff|five-line staff|chant notation)\b/i;
export function isMusicNotationBox(img) {
  if (!img) return false;
  const type = coerceImageType(img.type);
  return type === 'musical_score' || ((!type || ['symbol', 'diagram', 'decorative', 'unknown'].includes(type)) && MUSIC_WORDS.test(String(img.description ?? '')));
}

/** Gallery rows for the boxes that clear the same gates as the extractor's (floor, trivial), less music notation. */
export function galleryDocsFor({ page, book, images, now = new Date() }) {
  const docs = [];
  images.forEach((img, index) => {
    if (!img.bbox || typeof img.gallery_quality !== 'number' || img.gallery_quality < GALLERY_FLOOR) return;
    if (isTrivialGalleryDetection(img)) return;
    if (isMusicNotationBox(img)) return;
    docs.push(buildGalleryDoc({ page, book, detectedImage: img, index, now }));
  });
  return docs;
}

/**
 * Write a read's pictures. Never over another detector's pictures: the page update matches only while the page holds
 * the text just written and has no detected_images, so a page the vision/agy extractor or a person already boxed keeps
 * its rows (counted as `kept_existing`). `page` must carry the photo fields (PICTURE_PAGE_FIELDS): the gallery row's
 * image_url is the page's display image.
 * @returns {Promise<{ status: 'written'|'kept_existing', images: number, gallery_rows: number }>}
 */
export async function writeReadPictures(db, { page, text, images, now = new Date(), bookCache = new Map() }) {
  const set = { image_extraction_updated_at: now, ...(images.length > 0 && { detected_images: images }) };
  const r = await db.collection('pages').updateOne(
    // A FILTER, not a write: the page still holds the read just applied.
    { id: page.id, 'ocr.data': { $eq: text }, 'detected_images.0': { $exists: false } },
    { $set: set },
  );
  if (r.matchedCount === 0) return { status: 'kept_existing', images: 0, gallery_rows: 0 };
  if (!images.length) return { status: 'written', images: 0, gallery_rows: 0 };
  if (!bookCache.has(page.book_id)) {
    bookCache.set(page.book_id, await db.collection('books').findOne({ id: page.book_id },
      { projection: { id: 1, title: 1, display_title: 1, author: 1, year: 1, language: 1, visible: 1, hidden: 1, 'image_source.provider': 1 } }));
  }
  const docs = galleryDocsFor({ page, book: bookCache.get(page.book_id), images, now });
  if (docs.length) {
    await db.collection('gallery_images').bulkWrite(
      docs.map((doc) => ({ updateOne: { filter: { id: doc.id }, update: { $set: doc }, upsert: true } })),
      { ordered: false },
    );
  }
  return { status: 'written', images: images.length, gallery_rows: docs.length };
}
