import { describe, it, expect } from 'vitest';
import { boxToBbox, parseImageDescBoxes, picturesFromRead, galleryDocsFor, writeReadPictures, BOX_ATTR_SPEC } from '../../scripts/lib/ocr-picture-boxes.mjs';

const SENT_BOX = `... <image-desc ...> add ${BOX_ATTR_SPEC} ...`;
const SENT_LIVE = '... <image-desc size="large|medium|small"> ...';

describe('boxToBbox — 0-1000 ymin,xmin,ymax,xmax to fractions', () => {
  it('converts the order the prompt names', () => {
    expect(boxToBbox('100,200,600,900')).toEqual({ x: 0.2, y: 0.1, width: 0.7, height: 0.5 });
  });
  it('refuses what is not a box', () => {
    for (const b of [null, '', '1,2,3', '0,0,1200,500', '500,500,100,900', '10,10,12,900', 'a,b,c,d']) expect(boxToBbox(b)).toBeNull();
  });
});

describe('parseImageDescBoxes', () => {
  const text = [
    'Body text.',
    '<image-desc size="large" type="woodcut" significance="high" box="100,50,700,950">A <b>dragon</b> eating its tail</image-desc>',
    '<image-desc size="small" type="decorative" significance="low" box="0,0,80,80">Initial A</image-desc>',
    '<image-desc size="medium" type="diagram" significance="high">No box here</image-desc>',
  ].join('\n');
  it('reads each tag, keeps the boxed ones and counts the rest', () => {
    const r = parseImageDescBoxes(text, { model: 'm' });
    expect(r.tags).toBe(3);
    expect(r.unboxed).toBe(1);
    expect(r.boxed).toHaveLength(2);
    expect(r.boxed[0]).toMatchObject({ description: 'A dragon eating its tail', type: 'woodcut', gallery_quality: 0.7, detection_source: 'ocr_tag', model: 'm', bbox: { x: 0.05, y: 0.1, width: 0.9, height: 0.6 } });
    expect(r.boxed[1].gallery_quality).toBe(0.3);
  });
  it('coerces a type outside the enum to unknown', () => {
    const r = parseImageDescBoxes('<image-desc type="photograph" significance="high" box="0,0,500,500">x</image-desc>');
    expect(r.boxed[0].type).toBe('unknown');
  });
});

describe('picturesFromRead — when a read may write pictures', () => {
  const boxed = '<image-desc type="map" significance="high" box="0,0,500,500">map</image-desc>';
  it('writes nothing for a prompt that did not ask for boxes', () => {
    expect(picturesFromRead({ text: boxed, sent: SENT_LIVE }).write).toBe(false);
  });
  it('writes when every tag has a box, and a page with no tag at all is extracted too', () => {
    expect(picturesFromRead({ text: boxed, sent: SENT_BOX, imageUrl: 'u', pageSource: 'u' }).write).toBe(true);
    const none = picturesFromRead({ text: 'just text', sent: SENT_BOX });
    expect(none).toMatchObject({ write: true, tags: 0, boxed: [] });
  });
  it('leaves the page to the extractor when one tag has no box', () => {
    const r = picturesFromRead({ text: boxed + '<image-desc type="map">x</image-desc>', sent: SENT_BOX });
    expect(r).toMatchObject({ write: false, reason: 'tag_without_box' });
  });
  it('leaves a picture page with no tag, and an unclosed tag, to the extractor', () => {
    expect(picturesFromRead({ text: '<page-type>frontispiece</page-type> words', sent: SENT_BOX })).toMatchObject({ write: false, reason: 'picture_page_without_tag' });
    expect(picturesFromRead({ text: '<page-type>text</page-type> words', sent: SENT_BOX }).write).toBe(true);
    expect(picturesFromRead({ text: boxed + '<image-desc type="map" box="0,0,500,500"/>', sent: SENT_BOX })).toMatchObject({ write: false, reason: 'tag_without_box' });
  });
  it('refuses a read of another image than the page source the crops are cut from', () => {
    expect(picturesFromRead({ text: boxed, sent: SENT_BOX, imageUrl: 'a', pageSource: 'b' })).toMatchObject({ write: false, reason: 'read_another_image' });
  });
});

describe('galleryDocsFor — the same gates as the extractor', () => {
  const page = { id: 'p1', book_id: 'b1', page_number: 3, archived_photo: 'https://img/p1.jpg' };
  const book = { id: 'b1', title: 'T', visible: true };
  it('keeps significance high, drops low and trivial', () => {
    const { boxed } = parseImageDescBoxes([
      '<image-desc type="woodcut" significance="high" box="100,100,800,900">Tree</image-desc>',
      '<image-desc type="decorative" significance="low" box="0,0,100,100">border</image-desc>',
      '<image-desc type="exlibris" significance="high" box="100,100,800,900">bookplate</image-desc>',
    ].join(''));
    const docs = galleryDocsFor({ page, book, images: boxed });
    expect(docs.map((d: { id: string }) => d.id)).toEqual(['p1-0']);
    expect(docs[0]).toMatchObject({ image_url: 'https://img/p1.jpg', detection_source: 'ocr_tag', book_visible: true, extracted_url: null });
  });
  it('keeps music notation out of the gallery but in the boxes (one row per staff, v3#601)', () => {
    const { boxed } = parseImageDescBoxes([
      '<image-desc type="symbol" significance="high" box="690,115,790,770">Printed musical notation on red four-line staves with Gregorian chant neumes.</image-desc>',
      '<image-desc type="diagram" significance="high" box="250,210,360,880">Musical notation on a four-line red staff with C-clef</image-desc>',
      '<image-desc type="musical_score" significance="high" box="100,100,900,900">score</image-desc>',
      '<image-desc type="woodcut" significance="high" box="100,100,800,900">A shepherd leaning on his staff</image-desc>',
    ].join(''));
    expect(boxed).toHaveLength(4);
    const docs = galleryDocsFor({ page, book, images: boxed });
    expect(docs.map((d: { id: string }) => d.id)).toEqual(['p1-3']);
  });
});

describe('writeReadPictures — never over another detector', () => {
  function fakeDb(matched: number) {
    const calls: { coll: string; op: string; args: unknown[] }[] = [];
    const coll = (name: string) => ({
      updateOne: async (...args: unknown[]) => { calls.push({ coll: name, op: 'updateOne', args }); return { matchedCount: matched }; },
      bulkWrite: async (...args: unknown[]) => { calls.push({ coll: name, op: 'bulkWrite', args }); return {}; },
      findOne: async () => ({ id: 'b1', title: 'T', visible: true }),
    });
    return { db: { collection: coll }, calls };
  }
  const page = { id: 'p1', book_id: 'b1', page_number: 3, archived_photo: 'https://img/p1.jpg' };
  const { boxed } = parseImageDescBoxes('<image-desc type="woodcut" significance="high" box="100,100,800,900">Tree</image-desc>');
  it('matches only an unboxed page still holding the text just written', async () => {
    const { db, calls } = fakeDb(1);
    const r = await writeReadPictures(db, { page, text: 'T', images: boxed });
    expect(r).toEqual({ status: 'written', images: 1, gallery_rows: 1 });
    const filter = calls[0].args[0] as Record<string, unknown>;
    expect(filter).toMatchObject({ id: 'p1', 'ocr.data': { $eq: 'T' }, 'detected_images.0': { $exists: false } });
    expect(calls.map((c) => c.coll + '.' + c.op)).toEqual(['pages.updateOne', 'gallery_images.bulkWrite']);
  });
  it('writes no gallery row when the page already has pictures', async () => {
    const { db, calls } = fakeDb(0);
    expect(await writeReadPictures(db, { page, text: 'T', images: boxed })).toEqual({ status: 'kept_existing', images: 0, gallery_rows: 0 });
    expect(calls).toHaveLength(1);
  });
});
