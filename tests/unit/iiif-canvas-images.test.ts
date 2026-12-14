import { describe, it, expect } from 'vitest';
import { resolveCanvasImages, safeBookThumbnail } from '@/lib/iiif-canvas-images';
import { isFencedMasterUrl } from '@/lib/master-fence';
import { optimisable, optimisedSrc, masterViaProxy } from '@/components/articles/image-hosts';

const BASE = 'https://sourcelibrary.org';
const H = 'https://images.sourcelibrary.org';

describe('isFencedMasterUrl', () => {
  it('flags the three master prefixes on the image host only', () => {
    expect(isFencedMasterUrl(`${H}/archived/abc/1.jpg`)).toBe(true);
    expect(isFencedMasterUrl(`${H}/books/abc/1.jpg`)).toBe(true);
    expect(isFencedMasterUrl(`${H}/uploads/x.jpg`)).toBe(true);
    expect(isFencedMasterUrl(`${H}/pages/abc/0001.jpg`)).toBe(false);
    expect(isFencedMasterUrl(`${H}/cropped/a/b.jpg`)).toBe(false);
    expect(isFencedMasterUrl('https://archive.org/archived/x.jpg')).toBe(false);
    expect(isFencedMasterUrl(null)).toBe(false);
  });
});

describe('resolveCanvasImages', () => {
  const master = `${H}/archived/b1/1.jpg`;

  it('marked page: paints display_photo, offers the master as a proxy rendering', () => {
    const r = resolveCanvasImages(BASE, { display_photo: `${H}/pages/b1/0001.jpg`, archived_photo: master, thumbnail: `${H}/pages/b1/0001-thumb.jpg` }, master)!;
    expect(r.paintedUrl).toBe(`${H}/pages/b1/0001.jpg`);
    expect(r.renderingUrl).toBe(`${BASE}/api/image?url=${encodeURIComponent(master)}&w=4000&q=85`);
    expect(r.thumbUrl).toBe(`${H}/pages/b1/0001-thumb.jpg`);
  });

  it('unmarked page: the master is never the body; the display tier is', () => {
    const r = resolveCanvasImages(BASE, { archived_photo: master, photo: `${H}/pages/b1/0001.jpg` }, master)!;
    expect(isFencedMasterUrl(r.paintedUrl)).toBe(false);
    expect(r.bodyIsDisplayTier).toBe(true);
    expect(r.renderingUrl).toContain('/api/image?url=');
    expect(r.renderingUrl).toContain('w=4000');
  });

  it('a master thumbnail becomes the thumb tier, never the master', () => {
    const r = resolveCanvasImages(BASE, { archived_photo: master, thumbnail: master }, master)!;
    expect(isFencedMasterUrl(r.thumbUrl)).toBe(false);
  });

  it('partner IIIF originals are left alone', () => {
    const u = 'https://gallica.bnf.fr/iiif/ark:/12148/x/f1/full/full/0/default.jpg';
    const r = resolveCanvasImages(BASE, { photo: u }, u)!;
    expect(r.paintedUrl).toBe(u);
    expect(r.bodyIsDisplayTier).toBe(false);
    expect(r.renderingUrl).toBeNull();
  });

  it('book thumbnail master goes through the proxy', () => {
    expect(safeBookThumbnail(BASE, master)).toBe(`${BASE}/api/image?url=${encodeURIComponent(master)}&w=400&q=75`);
    expect(safeBookThumbnail(BASE, `${H}/pages/b1/0001.jpg`)).toBe(`${H}/pages/b1/0001.jpg`);
  });
});

describe('optimiser and masters', () => {
  const master = `${H}/archived/b1/1.jpg`;
  it('a master is not optimisable and routes through /api/image', () => {
    expect(optimisable(master)).toBe(false);
    expect(optimisedSrc(master, 640)).toBe(`/api/image?url=${encodeURIComponent(master)}&w=640&q=75`);
    expect(masterViaProxy(master)).toContain('/api/image?url=');
  });
  it('non-masters keep the optimiser', () => {
    const p = `${H}/pages/b1/0001.jpg`;
    expect(optimisable(p)).toBe(true);
    expect(optimisedSrc(p)).toContain('/_next/image?url=');
    expect(masterViaProxy(p)).toBe(p);
  });
});

describe('isFencedMasterUrl edge cases (the one canonical definition)', () => {
  it('covers archive/, query strings, http, numeric and non-numeric archived/ keys', () => {
    expect(isFencedMasterUrl(`${H}/archive/x/1.jp2`)).toBe(true);
    expect(isFencedMasterUrl(`${H}/archived/b/5.jpg?v=2`)).toBe(true);
    expect(isFencedMasterUrl(`${H}/archived/b/title.jpg`)).toBe(true);
    expect(isFencedMasterUrl('http://images.sourcelibrary.org/books/b/p.jpg')).toBe(true);
    expect(isFencedMasterUrl(`  ${H}/uploads/x.jpg `)).toBe(true);
  });
  it('is false for deepzoom/, pages/ masters, proxied URLs, lookalike hosts, junk', () => {
    expect(isFencedMasterUrl(`${H}/deepzoom/b/p.dzi`)).toBe(false);
    expect(isFencedMasterUrl(`${H}/pages/b/0001-full.jpg`)).toBe(false);
    expect(isFencedMasterUrl(`/api/image?url=${encodeURIComponent(`${H}/archived/b/1.jpg`)}&w=800`)).toBe(false);
    expect(isFencedMasterUrl('https://images.sourcelibrary.org.evil.com/archived/x.jpg')).toBe(false);
    expect(isFencedMasterUrl(`${H}/x?next=/archived/a.jpg`)).toBe(false);
    expect(isFencedMasterUrl('')).toBe(false);
    expect(isFencedMasterUrl(undefined)).toBe(false);
  });
});
