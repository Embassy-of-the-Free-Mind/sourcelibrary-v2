/**
 * Red team round 3 (v3 #1470 finding 5, policy #1464): an old backfill wrote
 * unmarked `…-hires.jpg` files (up to ~5000 px) and GET /api/gallery/image/<id>
 * returned the stored hires_url, advertising them. Only a `…-hires-marked.jpg`
 * may be handed to a client; anything else falls back to the next value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const OLD = 'https://images.sourcelibrary.org/gallery/b1/p1-0-hires.jpg';
const MARKED = 'https://images.sourcelibrary.org/gallery/b1/p1-0-hires-marked.jpg';
const EXTRACTED = 'https://images.sourcelibrary.org/gallery/b1/p1-0.jpg';
const BBOX = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
let detection: Record<string, unknown> = {};
let galleryDoc: Record<string, unknown> | null = null;

vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => null) }));
vi.mock('@/lib/auth-helpers', () => ({ withAuth: (fn: unknown) => fn }));
vi.mock('@/lib/gallery-image-gen', () => ({ generateGalleryImages: vi.fn() }));
vi.mock('@/lib/tenant-context', () => ({
  getTenantContextFromRequest: () => ({ id: null, slug: null }),
  resolveTenantId: async () => null,
}));
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      aggregate: () => ({
        toArray: async () => [{
          id: 'p1', book_id: 'b1', page_number: 5, photo: 'https://images.sourcelibrary.org/b1/p1.jpg',
          book: { title: 'T' }, detected_images: [detection],
        }],
      }),
      findOne: async () => galleryDoc,
    }),
  }),
}));

import { GET } from '@/app/api/gallery/image/[id]/route';
import { publicHiresUrl } from '@/lib/image-gate';

async function get(id = 'p1-0') {
  const res = await GET(new NextRequest(`https://sourcelibrary.org/api/gallery/image/${id}`), {
    params: Promise.resolve({ id }),
  });
  return res.json();
}

describe('publicHiresUrl', () => {
  it('passes only marked files; absent stays absent', () => {
    expect(publicHiresUrl(OLD)).toBeNull();
    expect(publicHiresUrl(MARKED)).toBe(MARKED);
    expect(publicHiresUrl(undefined)).toBeNull();
    expect(publicHiresUrl(null)).toBeNull();
  });
});

describe('GET /api/gallery/image/[id] hires_url', () => {
  beforeEach(() => { galleryDoc = null; });

  it('does not return an old unmarked -hires.jpg anywhere', async () => {
    detection = { description: 'd', gallery_quality: 1, extracted_url: EXTRACTED, hires_url: OLD, bbox: BBOX };
    const body = await get();
    expect(body.hiresUrl).toBeNull();
    expect(JSON.stringify(body)).not.toContain(OLD);
  });

  it('falls back from an old hires_url when there is no extracted_url', async () => {
    detection = { description: 'd', gallery_quality: 1, hires_url: OLD, bbox: BBOX };
    const body = await get();
    expect(JSON.stringify(body)).not.toContain(OLD);
    expect(body.imageUrl).toContain('/api/crop-image');
  });

  it('returns a marked -hires-marked.jpg', async () => {
    detection = { description: 'd', gallery_quality: 1, extracted_url: EXTRACTED, hires_url: MARKED, bbox: BBOX };
    const body = await get();
    expect(body.hiresUrl).toBe(MARKED);
    expect(body.highResUrl).toBe(MARKED);
  });

  it('absent stays null', async () => {
    detection = { description: 'd', gallery_quality: 1, extracted_url: EXTRACTED };
    expect((await get()).hiresUrl).toBeNull();
  });

  it('gallery_images fallback (stale index) does not return an old file', async () => {
    detection = {};
    galleryDoc = { hires_url: OLD, extracted_url: EXTRACTED, image_url: 'https://x/full.jpg', book_id: 'b1' };
    const body = await get('p1-3');
    expect(JSON.stringify(body)).not.toContain(OLD);
    expect(body.imageUrl).toBe(EXTRACTED);
  });
});
