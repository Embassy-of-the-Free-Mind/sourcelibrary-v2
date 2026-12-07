import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs module
import { coverImageKey, coverIsOnPage, coverPageNumberFromUrl, findScannerCovers, isGoogleIaThumbCover } from '../../scripts/lib/scanner-covers.mjs';

const B = '6a08a3b68fae3d3f19b79053';
const page = (over: object) => ({ id: 'p'.padEnd(24, '0'), book_id: B, page_number: 1, hidden: true, ...over });

describe('coverIsOnPage', () => {
  it('matches an Archive page URL in any size against the page photo', () => {
    const p = page({ photo: 'https://archive.org/download/foo00goog/page/n0/full/full/0/default.jpg' });
    expect(coverIsOnPage({ thumbnail: 'https://archive.org/download/foo00goog/page/n0/full/pct:15/0/default.jpg' }, p)).toBe(true);
    expect(coverIsOnPage({ thumbnail: 'https://archive.org/download/foo00goog/page/n3/full/pct:15/0/default.jpg' }, p)).toBe(false);
  });

  it('reads the page number from archived and R2 page keys', () => {
    expect(coverPageNumberFromUrl(`https://images.sourcelibrary.org/archived/${B}/12.jpg`)).toBe(12);
    expect(coverPageNumberFromUrl(`https://images.sourcelibrary.org/pages/${B}/0001.jpg`)).toBe(1);
    expect(coverIsOnPage({ thumbnail: `https://images.sourcelibrary.org/pages/${B}/0001.jpg` }, page({}))).toBe(true);
    expect(coverIsOnPage({ thumbnail: `https://images.sourcelibrary.org/archived/${B}/2.jpg` }, page({}))).toBe(false);
  });

  it('leaves an uploaded cover that names no page alone', () => {
    expect(coverIsOnPage({ thumbnail: `https://images.sourcelibrary.org/covers/${B}.jpg`, cover_page: 1 }, page({}))).toBe(false);
  });

  it('keys IIIF and download forms of the same leaf alike', () => {
    expect(coverImageKey('https://iiif.archive.org/image/iiif/3/foo%2Ffoo_jp2.zip%2Ffoo_jp2%2Ffoo_0004.jp2/full/max/0/default.jpg')).toBe('ia:foo:4');
    expect(coverImageKey(null)).toBeNull();
  });
});

describe('isGoogleIaThumbCover', () => {
  it('flags an Archive page cover on a Google scan, and only there', () => {
    expect(isGoogleIaThumbCover({ thumbnail: 'https://archive.org/download/tractatus00stamgoog/page/n7/full/pct:15/0/default.jpg' })).toBe(true);
    expect(isGoogleIaThumbCover({ thumbnail: 'https://archive.org/download/bub_gb_abcd/page/n2/full/pct:15/0/default.jpg' })).toBe(true);
    expect(isGoogleIaThumbCover({ thumbnail: 'https://archive.org/download/jstor-1767782/page/n1/full/pct:15/0/default.jpg' })).toBe(false);
    expect(isGoogleIaThumbCover({ thumbnail: `https://images.sourcelibrary.org/archived/${B}/1.jpg` })).toBe(false);
  });
});

describe('findScannerCovers', () => {
  /** A db answering find() from fixed arrays, filtering books by the $in list. */
  const fakeDb = (pages: object[], books: Array<{ id: string }>) => ({
    collection: (name: string) => ({
      find: (q: { id?: { $in: string[] } }) => {
        const rows = name === 'pages' ? pages : books.filter((b) => (q.id ? q.id.$in.includes(b.id) : /archive\.org\/download\/[^/]+\/page\//.test((b as { thumbnail?: string }).thumbnail ?? '')));
        return { maxTimeMS: () => ({ toArray: async () => rows }) };
      },
    }),
  });

  it('counts a cover on a scanner page once, and an Archive thumbnail of a Google scan', async () => {
    const r = await findScannerCovers(fakeDb(
      [page({ archived_photo: `https://images.sourcelibrary.org/archived/${B}/1.jpg` }), page({ id: 'q'.padEnd(24, '0'), page_number: 2 })],
      [
        { id: B, thumbnail: `https://images.sourcelibrary.org/pages/${B}/0001.jpg` } as { id: string },
        { id: 'g', thumbnail: 'https://archive.org/download/x00goog/page/n4/full/pct:15/0/default.jpg' } as { id: string },
        { id: 'ok', thumbnail: 'https://archive.org/download/jstor-1/page/n1/full/pct:15/0/default.jpg' } as { id: string },
      ],
    ));
    expect(r.counts).toEqual({ 'scanner-page': 1, 'ia-google-thumb': 1, total: 2 });
    expect(r.findings[0]).toMatchObject({ book_id: B, why: 'scanner-page', page: 1, hidden: true });
  });
});
