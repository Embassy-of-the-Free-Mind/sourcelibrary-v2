/**
 * Pins the cover-after-read step (v3#601, scripts/lib/cover-after-read.mjs):
 *  - a read title page becomes the cover, with provenance, and the grid card is cleared for regeneration;
 *  - a pick whose image is on a host the site cannot render writes nothing;
 *  - nothing is decided until the first five shown leaves are read (the decision is final);
 *  - nothing scoring 30 records the skip Phase 8.9's status check reads;
 *  - unread front pages write nothing (a later run takes the book);
 *  - covers set by a non-automatic writer, e-rara books (leaf offset, v3#466) and books under a containment hold are left out,
 *    while a "published as scans" hold is not;
 *  - a scanner page (`digitizer-insert`, v3#1203) is never picked, hidden or not, and a cover on one is no decision:
 *    its source does not protect it, though holds and e-rara still do.
 */
import { describe, it, expect } from 'vitest';
import { planCover, coverStepExclusion, coverAfterRead, NO_COVER_STAMP, SCANNER_PAGE_TYPE } from '../../scripts/lib/cover-after-read.mjs';

const R2 = 'https://images.sourcelibrary.org/archived/b1';
const page = (n: number, ocr: string | null, extra: Record<string, unknown> = {}) => ({
  id: `p${n}`, page_number: n, archived_photo: `${R2}/${n}.jpg`, ...(ocr != null ? { ocr: { data: ocr } } : {}), ...extra,
});
const book = { id: 'b1', title: 'Opus Mago-Cabbalisticum et Theosophicum', author: 'Georg von Welling' };

describe('planCover', () => {
  it('picks the read title page and writes the cover with provenance', () => {
    const pages = [
      page(1, '<page-type>blank</page-type>'),
      page(2, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM … von Welling'),
      page(3, 'Vorrede. Geneigter Leser, …'),
    ];
    const p = planCover(book, pages);
    expect(p.action).toBe('cover');
    expect(p.page).toBe(2);
    expect(p.set).toMatchObject({ cover_page: 2, thumbnail: `${R2}/2.jpg`, image_card: null, thumbnail_source: 'smart_ocr' });
    expect(p.set['field_provenance.thumbnail']).toMatchObject({ method: 'cover-after-read' });
  });

  it('writes nothing when the image is on a host the site cannot render', () => {
    const pages = [page(1, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM', { archived_photo: undefined, photo: 'https://archive.org/download/x/1.jpg' })];
    const p = planCover(book, pages);
    expect(p.action).toBe('not_archived');
    expect(p).not.toHaveProperty('set');
  });

  it('waits while a front leaf is unread, even when a later page scores', () => {
    const pages = [page(1, null), page(2, 'Vorrede'), page(12, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM')];
    expect(planCover(book, pages).action).toBe('unread');
  });

  it('records a skip when no page scores 30', () => {
    const p = planCover(book, [page(1, '<page-type>blank</page-type>'), page(2, '<page-type>blank</page-type>')]);
    expect(p).toMatchObject({ action: 'skip', reason: 'no_page_scored' });
  });

  it('writes nothing while the front pages are unread, and never picks a hidden page', () => {
    expect(planCover(book, [page(1, null), page(2, '')]).action).toBe('unread');
    const p = planCover(book, [page(1, '<page-type>title-page</page-type>\nOPUS MAGO', { hidden: true }), page(2, '<page-type>blank</page-type>')]);
    expect(p.action).toBe('skip');
  });
});

describe('planCover and scanner pages (v3#1203)', () => {
  const notice = '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM. This is a digital copy of a book that was preserved for generations on library shelves before it was carefully scanned by Google';
  it('never picks a visible page typed digitizer-insert, even when it scores best', () => {
    const pages = [
      page(1, notice, { page_type: SCANNER_PAGE_TYPE }),
      page(2, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM … von Welling'),
      page(3, 'Vorrede'), page(4, 'Vorrede'), page(5, 'Vorrede'), page(6, 'Vorrede'),
    ];
    const p = planCover(book, pages);
    expect(p).toMatchObject({ action: 'cover', page: 2 });
  });
  it('still picks a real title page that is not typed as a scanner page', () => {
    const pages = [page(1, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM … von Welling', { page_type: 'title-page' })];
    expect(planCover(book, pages)).toMatchObject({ action: 'cover', page: 1 });
  });
  it('an unread scanner page does not hold the decision back', () => {
    const pages = [page(1, null, { page_type: SCANNER_PAGE_TYPE }), page(2, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM')];
    expect(planCover(book, pages)).toMatchObject({ action: 'cover', page: 2 });
  });
});

describe('coverStepExclusion', () => {
  it('takes a cover on a scanner page whatever wrote it, but still leaves out holds and e-rara', () => {
    expect(coverStepExclusion({ thumbnail_source: 'manual' }, { onScannerPage: true })).toBeNull();
    expect(coverStepExclusion({ thumbnail_source: 'cover-thumb-repair' }, { onScannerPage: true })).toBeNull();
    expect(coverStepExclusion({ thumbnail_source: 'manual', image_source: { provider: 'e-rara' } }, { onScannerPage: true })).toBe('erara-leaf-offset-466');
    expect(coverStepExclusion({ pipeline_auto: { held: true, status: 'held', hold: { reason: 'ia-wrong-leaf-4790' } } }, { onScannerPage: true })).toBe('held');
  });
  it('leaves out non-automatic covers, e-rara books and containment holds', () => {
    expect(coverStepExclusion({ thumbnail_source: 'manual' })).toBe('cover-source-manual');
    expect(coverStepExclusion({ thumbnail_source: 'vision' })).toBe('cover-source-vision');
    expect(coverStepExclusion({ image_source: { provider: 'e-rara' } })).toBe('erara-leaf-offset-466');
    expect(coverStepExclusion({ image_source: { provider: 'erara' } })).toBe('erara-leaf-offset-466');
    expect(coverStepExclusion({ pipeline_auto: { held: true, status: 'held', hold: { reason: 'ia-wrong-leaf-4790' } } })).toBe('held');
  });
  it('takes unheld books with an automatic or no cover, and "published as scans" holds', () => {
    expect(coverStepExclusion({ image_source: { provider: 'bsb' } })).toBeNull();
    expect(coverStepExclusion({ thumbnail_source: 'auto' })).toBeNull();
    expect(coverStepExclusion({ pipeline_auto: { held: true, status: 'held', hold: { reason: 'scans-only-publish-7270' } } })).toBeNull();
  });
  it('never selects a book with a cover decision already', () => {
    expect(NO_COVER_STAMP).toMatchObject({ cover_page: { $exists: false } });
    expect(NO_COVER_STAMP.thumbnail_source.$in).not.toContain('manual');
  });
});

describe('coverAfterRead on a scanner-page cover (v3#1203)', () => {
  const fakeDb = (pages: unknown[]) => {
    const updates: Array<{ filter: Record<string, unknown>; update: Record<string, unknown> }> = [];
    const db = {
      collection: (name: string) => ({
        find: () => ({ sort: () => ({ toArray: async () => (name === 'pages' ? pages : []) }) }),
        updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => { updates.push({ filter, update }); return { modifiedCount: 1 }; },
        insertOne: async () => ({}),
      }),
    };
    return { db, updates };
  };
  const scannerBook = { ...book, thumbnail: `${R2}/1.jpg`, thumbnail_source: 'manual', cover_page: 1 };
  it('writes the real pick only while the notice is still the cover', async () => {
    const { db, updates } = fakeDb([
      page(1, 'scanned by Google', { page_type: SCANNER_PAGE_TYPE, hidden: true }),
      page(2, '<page-type>title-page</page-type>\nOPUS MAGO-CABBALISTICUM ET THEOSOPHICUM … von Welling'),
    ]);
    const r = await coverAfterRead(db, scannerBook, { apply: true, onScannerPage: true });
    expect(r).toMatchObject({ action: 'cover', page: 2, written: true });
    expect(updates[0].filter).toEqual({ id: 'b1', thumbnail: `${R2}/1.jpg` });
  });
  it('writes no skip stamp when nothing scores, so the audit keeps the book', async () => {
    const { db, updates } = fakeDb([page(1, 'scanned by Google', { page_type: SCANNER_PAGE_TYPE }), page(2, '<page-type>blank</page-type>')]);
    const r = await coverAfterRead(db, scannerBook, { apply: true, onScannerPage: true });
    expect(r.action).toBe('skip');
    expect(updates).toHaveLength(0);
  });
});
