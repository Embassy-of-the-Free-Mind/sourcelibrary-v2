/* eslint-disable @typescript-eslint/no-explicit-any -- the plain-JS module under test is untyped */
/**
 * The e-rara relabel plan (scripts/lib/erara-relabel-plan.mjs, v3#484). The shapes are the ones met opening 20 books by
 * eye on 2026-11-18: a book read only from its stored images (passes), a book read partly before the images were stored
 * (Walch, Ceremonies), a book whose text was moved in July (Sibylles, Beroaldo), a book archived twice under two
 * mappings (Apodeixis), a book held by the containment job, a row 1 the OCR already marked as the digitizer's sheet.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore -- plain .mjs
import { relabelRefusal, relabelPlan, relabelFingerprint, manifestRefusal, manifestCanvasIds, undoRefusal, canvasId, RELABEL_METHOD } from '../../scripts/lib/erara-relabel-plan.mjs';

const ARCHIVED = new Date('2026-07-29T02:26:45Z');
const READ = new Date('2026-11-17T09:39:15Z');
const canvas = (n: number, size = '1000,') => `https://www.e-rara.ch/i3f/v21/${100 + n}/full/${size}/0/default.jpg`;
const page = (n: number, extra: any = {}) => ({
  _id: `o${n}`, id: `p${n}`, book_id: 'b', page_number: n,
  photo: canvas(n), photo_original: canvas(n), thumbnail: canvas(n, '200,'),
  archived_photo: `https://images.sourcelibrary.org/archived/b/${n}.jpg`, display_photo: `https://images.sourcelibrary.org/pages/b/${String(n).padStart(4, '0')}.jpg`,
  thumbnail_blob: `https://images.sourcelibrary.org/pages/b/${String(n).padStart(4, '0')}-thumb.jpg`,
  archive_metadata: { source: 'erara_pdf', source_url: 'https://www.e-rara.ch/download/pdf/100', archived_at: new Date(ARCHIVED.getTime() + n * 1000), bytes: 1 },
  ocr: { data: `text of the image on row ${n}`, updated_at: READ, engine: { input: { image_url: `https://images.sourcelibrary.org/archived/b/${n}.jpg` } } },
  ...extra,
});
const pages = (n: number, over: Record<number, any> = {}) => Array.from({ length: n }, (_, i) => page(i + 1, over[i + 1]));
const book = (extra: any = {}) => ({ id: 'b', pages_count: 6, thumbnail: 'https://images.sourcelibrary.org/archived/b/1.jpg', archive_metadata: {}, ...extra });

describe('relabelRefusal', () => {
  it('passes a book whose every page was read from its stored image (the 2,042 consistent books)', () => {
    expect(relabelRefusal({ book: book(), pages: pages(6) })).toBeNull();
    // unread pages and a held-for-money book are fine
    expect(relabelRefusal({ book: book({ pipeline_auto: { hold: { reason: 'scans-only-publish-7176' } } }), pages: pages(6, { 4: { ocr: undefined } }) })).toBeNull();
    // row 1 the OCR already called the digitizer's sheet and hid
    expect(relabelRefusal({ book: book(), pages: pages(6, { 1: { hidden: true, page_type: 'digitizer-insert' } }) })).toBeNull();
  });
  it('refuses a book with pages read before the images were stored (Walch, Ceremonies: the text is the next leaf)', () => {
    const early = new Date('2026-05-01T00:00:00Z');
    expect(relabelRefusal({ book: book(), pages: pages(6, { 2: { ocr: { data: 'x', updated_at: early } }, 3: { ocr: { data: 'x', updated_at: early } } }) })).toMatch(/2 page\(s\) read before their image was stored \(2, 3\).*mixed/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 5: { translation: { data: 'x', updated_at: early } } }) })).toMatch(/read before/);
  });
  it('refuses a page whose read names another image than the stored one', () => {
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { ocr: { data: 'x', updated_at: READ, engine: { input: { image_url: canvas(4) } } } } }) })).toMatch(/page 4's text was read from https:\/\/www\.e-rara/);
    // a cache-busting query on the stored URL is the same image
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { ocr: { data: 'x', updated_at: READ, engine: { input: { image_url: 'https://images.sourcelibrary.org/archived/b/4.jpg?v=2' } } } } }) })).toBeNull();
  });
  it('refuses a book whose text or images were moved before (Sibylles, Beroaldo: July text moves)', () => {
    expect(relabelRefusal({ book: book(), pages: pages(6), events: [{ type: 'text_shift_repair', source: 'repair-erara-text-shift' }] })).toMatch(/text_shift_repair by repair-erara-text-shift on record/);
    expect(relabelRefusal({ book: book(), pages: pages(6), events: [{ type: 'image_set_recut' }] })).toMatch(/image_set_recut/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 3: { text_shift_repaired_at: READ } }) })).toMatch(/text_shift_repaired_at/);
  });
  it('lets a relabel that rolled back or was abandoned (a failed last-leaf fetch or upload) be planned again', () => {
    for (const status of ['rolled_back', 'abandoned']) {
      expect(relabelRefusal({ book: book(), pages: pages(6), events: [{ type: 'erara_relabel', source: RELABEL_METHOD, status }] })).toBeNull();
    }
  });
  it('still refuses a relabel that started (state unknown), applied, or carries no status', () => {
    for (const status of ['started', 'applied', undefined]) {
      expect(relabelRefusal({ book: book(), pages: pages(6), events: [{ type: 'erara_relabel', source: RELABEL_METHOD, status }] })).toMatch(/erara_relabel by erara-relabel-484 on record/);
    }
    // an inert status on another event type is not a pass
    expect(relabelRefusal({ book: book(), pages: pages(6), events: [{ type: 'text_shift_repair', status: 'rolled_back' }] })).toMatch(/text_shift_repair/);
  });
  it('refuses two archive runs (Apodeixis: rows 3-4 stored again in May under the other mapping)', () => {
    expect(relabelRefusal({ book: book(), pages: pages(6, { 3: { archive_metadata: { ...page(3).archive_metadata, archived_at: new Date('2026-05-08T00:00:00Z') } } }) })).toMatch(/more than one archive run/);
  });
  it('refuses a wrong-leaf or containment hold, and an already repaired book', () => {
    expect(relabelRefusal({ book: book({ pipeline_auto: { hold: { reason: 'text-shift-erara-5803', issue: 483 } } }), pages: pages(6) })).toMatch(/held as text-shift-erara-5803/);
    expect(relabelRefusal({ book: book({ archive_metadata: { jp2_offset_repaired: true, jp2_offset_method: RELABEL_METHOD } }), pages: pages(6) })).toMatch(/already repaired \(erara-relabel-484\)/);
  });
  it('refuses rows that are not one PDF cut in canvas order', () => {
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { archive_metadata: { ...page(4).archive_metadata, pdf_leaf_offset: 1 } } }) })).toMatch(/pdf_leaf_offset/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { archive_metadata: { ...page(4).archive_metadata, source: 'bulk_jp2' } } }) })).toMatch(/page 4 was not archived from the e-rara PDF/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { photo_original: canvas(2) } }) })).toMatch(/pages 2 and 4 name the same canvas 102/);
    // ids out of numeric order are e-rara's normal (a leaf added later): the manifest decides the order
    expect(relabelRefusal({ book: book(), pages: pages(6, { 4: { photo_original: canvas(90) } }) })).toBeNull();
    expect(relabelRefusal({ book: book(), pages: pages(6).filter((p) => p.page_number !== 3) })).toMatch(/without gaps/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 5: { hidden: true, page_type: 'blank' } }) })).toMatch(/page 5 is hidden/);
    expect(relabelRefusal({ book: book(), pages: pages(6, { 5: { split_side: 'left' } }) })).toMatch(/split half/);
  });
});

describe('relabelPlan', () => {
  const plan = relabelPlan({ book: book(), pages: pages(6) });
  it('hides row 1 as the sheet and points every other row at the canvas it shows', () => {
    expect(plan.rows[0].after).toMatchObject({ page_type: 'digitizer-insert', hidden: true, photo_original: 'https://www.e-rara.ch/download/pdf/100' });
    expect(canvasId(plan.rows[0].after.photo_original)).toBeNull();
    for (const r of plan.rows.slice(1)) {
      expect(canvasId(r.after.photo_original)).toBe(String(100 + r.page_number - 1));
      expect(r.after.thumbnail).toBe(canvas(r.page_number - 1, '200,'));
      expect(r.after.page_type).toBe(r.before.page_type);
    }
  });
  it('adds the last leaf as a new unread row and moves nothing else', () => {
    expect(plan.newRow).toMatchObject({ page_number: 7, canvas: '106', source_full: 'https://www.e-rara.ch/i3f/v21/106/full/full/0/default.jpg' });
    expect(plan.counts).toMatchObject({ rows_relabelled: 6, text_pages: 6, text_moved: 0, images_rewritten: 0, images_added: 1, rows_to_read: 1, sheet_text_hidden: 1 });
    expect(plan.book.after).toEqual({ pages_count: 7, jp2_offset_repaired: true, jp2_offset_post_verdict: 'aligned', jp2_offset_method: RELABEL_METHOD });
  });
  it('moves a cover that was the sheet to the first leaf, and leaves any other cover', () => {
    expect(plan.cover).toEqual({ from: 1, to: 2 });
    expect(relabelPlan({ book: book({ thumbnail: 'https://images.sourcelibrary.org/pages/b/0004.jpg?v=1' }), pages: pages(6) }).cover).toBeNull();
  });
  it('fingerprints the state: a page read since the dry run changes it', () => {
    const later = pages(6, { 4: { ocr: { data: 'y', updated_at: new Date('2026-11-19T00:00:00Z') } } });
    expect(relabelFingerprint(book(), later)).not.toBe(plan.fingerprint);
    expect(relabelFingerprint(book(), pages(6))).toBe(plan.fingerprint);
  });
});

describe('manifestRefusal', () => {
  const plan = relabelPlan({ book: book(), pages: pages(6) });
  // e-rara's shape (manifest 22609614, 2026-11-18): the canvas @id starts with the RECORD id, the service id is the canvas's
  const v2 = (ids: number[]) => ({ sequences: [{ canvases: ids.map((i) => ({ '@id': `https://www.e-rara.ch/i3f/v21/100/canvas/${i}`, images: [{ on: `https://www.e-rara.ch/i3f/v21/100/canvas/${i}`, resource: { '@id': `https://www.e-rara.ch/download/webcache/1000/${i}`, service: { '@id': `https://www.e-rara.ch/i3f/v21/${i}` } } }] })) }] });
  it('passes when the manifest lists exactly the rows\' canvases', () => {
    expect(manifestCanvasIds(v2([101, 102, 103]))).toEqual(['101', '102', '103']);
    expect(manifestCanvasIds({ items: [{ items: [{ items: [{ body: { service: [{ id: 'https://www.e-rara.ch/i3f/v21/101' }] } }] }] }] })).toEqual(['101']);
    expect(manifestRefusal(plan, manifestCanvasIds(v2([101, 102, 103, 104, 105, 106])))).toBeNull();
  });
  it('refuses a manifest with another count or order', () => {
    expect(manifestRefusal(plan, manifestCanvasIds(v2([101, 102, 103, 104, 105, 106, 107])))).toMatch(/7 canvases, the book 6 rows/);
    expect(manifestRefusal(plan, manifestCanvasIds(v2([101, 102, 104, 103, 105, 106])))).toMatch(/row 3 names canvas 103/);
  });
});

describe('undoRefusal', () => {
  const plan = relabelPlan({ book: book(), pages: pages(6) });
  const event = { type: 'erara_relabel', status: 'applied', details: { rows: plan.rows, new_row: { _id: 'new', page_number: 7 } } };
  const now = () => [...plan.rows.map((r: any) => ({ _id: r._id, page_number: r.page_number, ...r.after })), { _id: 'new', page_number: 7 }];
  it('allows an undo of an applied relabel nobody has touched', () => {
    expect(undoRefusal(event, now())).toBeNull();
  });
  it('refuses when a row moved since, the new row was read, or the relabel never finished', () => {
    const moved = now(); moved[2] = { ...moved[2], photo_original: canvas(9) };
    expect(undoRefusal(event, moved)).toMatch(/row 3's photo_original changed/);
    const read = now(); read[6] = { ...read[6], ocr: { data: 'leaf' } } as any;
    expect(undoRefusal(event, read)).toMatch(/has been read since/);
    expect(undoRefusal({ ...event, status: 'started' }, now())).toMatch(/started, not applied/);
    expect(undoRefusal(null, now())).toMatch(/no relabel/);
  });
});
