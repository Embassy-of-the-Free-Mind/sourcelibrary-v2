import { describe, it, expect } from 'vitest';
import { isFencedMasterUrl as isMasterImageUrl } from '@/lib/master-fence';
import { fenceSafeImageUrl, absoluteSiteUrl } from '@/lib/fenced-image-url';

const H = 'https://images.sourcelibrary.org';

describe('fenced-image-url', () => {
  it('recognises the three master prefixes on the image host only', () => {
    expect(isMasterImageUrl(`${H}/archived/abc/1.jpg`)).toBe(true);
    expect(isMasterImageUrl(`${H}/books/abc/1.jpg`)).toBe(true);
    expect(isMasterImageUrl(`${H}/uploads/x.jpg`)).toBe(true);
    expect(isMasterImageUrl(`${H}/gallery/b/p-0.jpg?v=1`)).toBe(false);
    expect(isMasterImageUrl(`${H}/pages/b/1-display.jpg`)).toBe(false);
    expect(isMasterImageUrl('https://archive.org/archived/x.jpg')).toBe(false);
    expect(isMasterImageUrl('https://images.sourcelibrary.org.evil.com/archived/x.jpg')).toBe(false);
    expect(isMasterImageUrl(null)).toBe(false);
    expect(isMasterImageUrl('not a url')).toBe(false);
  });

  it('routes a master through /api/image at the asked width and leaves the rest alone', () => {
    const m = `${H}/archived/abc/1.jpg`;
    expect(fenceSafeImageUrl(m, 800)).toBe(`/api/image?url=${encodeURIComponent(m)}&w=800&q=85`);
    expect(fenceSafeImageUrl(m)).toContain('&w=1200');
    const crop = `${H}/gallery/b/p-0.jpg?v=1`;
    expect(fenceSafeImageUrl(crop)).toBe(crop);
    expect(fenceSafeImageUrl(undefined)).toBeUndefined();
    expect(fenceSafeImageUrl('')).toBeUndefined();
    const proxied = `/api/image?url=${encodeURIComponent(m)}&w=800&q=85`;
    expect(fenceSafeImageUrl(proxied)).toBe(proxied);
    expect(fenceSafeImageUrl(`${H}/deepzoom/b/p.dzi`)).toBe(`${H}/deepzoom/b/p.dzi`);
  });

  it('absolutizes only site-relative URLs', () => {
    expect(absoluteSiteUrl('/api/image?x=1')).toBe('https://sourcelibrary.org/api/image?x=1');
    expect(absoluteSiteUrl(`${H}/gallery/a.jpg`)).toBe(`${H}/gallery/a.jpg`);
    expect(absoluteSiteUrl(null)).toBeUndefined();
  });
});
