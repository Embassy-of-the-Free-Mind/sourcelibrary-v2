/**
 * Red team round 2 (v3 #1470): /api/gallery/image/<page>-<idx>/hires gave
 * anyone a 4000 px whole page (marked) when the detection had no bbox. A
 * whole page in high resolution is a signed-in reader's (#1464). Crops of an
 * illustration stay open. The gate runs before the cache, so a file another
 * reader generated is not handed out either.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';

const CACHED = 'https://images.sourcelibrary.org/gallery/b1/p1-0-hires-marked.jpg';
let detection: Record<string, unknown> = {};
let stored: Buffer | null = null;

vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => null) }));
vi.mock('@/lib/storage', () => ({
  r2Url: (k: string) => `https://images.sourcelibrary.org/${k}`,
  storagePut: vi.fn(async (k: string, b: Buffer) => { stored = b; return { url: `https://images.sourcelibrary.org/${k}` }; }),
}));
vi.mock('@/lib/api-client/images', () => ({
  images: { fetchBuffer: async () => sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#999' } }).jpeg().toBuffer() },
}));
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      findOne: async () => ({ id: 'p1', book_id: 'b1', page_number: 5, photo: 'https://img.example/p1.jpg', detected_images: [detection] }),
      updateOne: async () => ({}),
    }),
  }),
}));

import { auth } from '@/lib/auth';
import { GET } from '@/app/api/gallery/image/[id]/hires/route';

const call = () => GET(new NextRequest('https://sourcelibrary.org/api/gallery/image/p1-0/hires'), { params: Promise.resolve({ id: 'p1-0' }) });

describe('gallery hires: whole page needs a session', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    vi.mocked(auth).mockResolvedValue(null as never);
    // The cached file "exists": the route answers from cache when it is allowed to.
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 200 })) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  it('refuses an anonymous whole-page request, even when a cached file exists', async () => {
    detection = { hires_url: CACHED };
    const res = await call();
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain(CACHED);
  });

  it('serves a signed-in reader the whole page', async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: 'u1' } } as never);
    detection = { hires_url: CACHED };
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await res.json()).url).toBe(CACHED);
  });

  it('keeps illustration crops open to anonymous readers', async () => {
    detection = { bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 }, hires_url: CACHED };
    // Nothing cached for the anonymous reading-size file: it is generated now.
    globalThis.fetch = vi.fn(async () => new Response(null, { status: 404 })) as typeof fetch;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    const m = await sharp(stored!).metadata();
    expect(Math.max(m.width!, m.height!)).toBeLessThanOrEqual(1600);
  });
});
