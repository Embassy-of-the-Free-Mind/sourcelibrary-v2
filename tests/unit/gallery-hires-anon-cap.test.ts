/**
 * Red team round 3, finding 4 (v3 #1470): /api/gallery/image/<page>-<idx>/hires
 * served an anonymous caller a near-whole-page crop at up to 4000 px when the
 * detection's bbox covered the page. Policy #1464: anonymous readers get reading
 * size (READING_MAX_PX) at most; larger is for signed-in readers.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { READING_MAX_PX } from '@/lib/image-gate';

let detection: Record<string, unknown> = {};
let master: Buffer;
const puts: { key: string; buf: Buffer }[] = [];
const dbWrites: unknown[] = [];
const stored = new Set<string>();
const realFetch = globalThis.fetch;

vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => null) }));
vi.mock('@/lib/storage', () => ({
  r2Url: (key: string) => `https://images.sourcelibrary.org/${key}`,
  storagePut: vi.fn(async (key: string, buf: Buffer) => {
    puts.push({ key, buf });
    stored.add(`https://images.sourcelibrary.org/${key}`);
    return { url: `https://images.sourcelibrary.org/${key}` };
  }),
}));
const fetchBuffer = vi.fn(async () => master);
vi.mock('@/lib/api-client/images', () => ({ images: { fetchBuffer: (...a: unknown[]) => (fetchBuffer as (...x: unknown[]) => unknown)(...a) } }));
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      findOne: async () => ({ id: 'p1', book_id: 'b1', page_number: 5, photo: 'https://img.example/p1.jpg', detected_images: [detection] }),
      updateOne: async (...a: unknown[]) => { dbWrites.push(a); return {}; },
    }),
  }),
}));

import { auth } from '@/lib/auth';
import { GET } from '@/app/api/gallery/image/[id]/hires/route';

const call = () => GET(new NextRequest('https://sourcelibrary.org/api/gallery/image/p1-0/hires'), { params: Promise.resolve({ id: 'p1-0' }) });
const dims = async () => {
  const m = await sharp(puts[puts.length - 1].buf).metadata();
  return Math.max(m.width ?? 0, m.height ?? 0);
};

afterAll(() => { globalThis.fetch = realFetch; });

describe('gallery hires: anonymous output is capped at reading size', () => {
  beforeEach(async () => {
    puts.length = 0;
    dbWrites.length = 0;
    stored.clear();
    fetchBuffer.mockClear();
    // HEAD on a public URL answers 200 only for objects this test has stored.
    globalThis.fetch = vi.fn(async (u: unknown) => new Response(null, { status: stored.has(String(u)) ? 200 : 404 })) as typeof fetch;
    vi.mocked(auth).mockResolvedValue(null as never);
    // A 3600x2800 "master": big enough that an uncapped crop is far over 1600.
    master = await sharp({ create: { width: 3600, height: 2800, channels: 3, background: '#bbb' } }).jpeg().toBuffer();
  });

  it('anonymous + near-full-page bbox: at most reading size', async () => {
    detection = { bbox: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 } };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await dims()).toBeLessThanOrEqual(READING_MAX_PX);
    expect(puts[0].key).toContain('-reading-marked.jpg');
  });

  it('anonymous + small bbox: still served, still within the cap, and not recorded as the signed-in cache', async () => {
    detection = { bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.2 } };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await dims()).toBeLessThanOrEqual(READING_MAX_PX);
    expect(dbWrites).toHaveLength(0);
  });

  it('anonymous does not receive a cached high-res file', async () => {
    detection = { bbox: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 }, hires_url: 'https://images.sourcelibrary.org/gallery/b1/p1-0-hires-marked.jpg' };
    const res = await call();
    expect((await res.json()).url).not.toContain('-hires-marked.jpg');
  });

  it('two anonymous requests for the same detection: one generation, one storage write', async () => {
    detection = { bbox: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 } };
    const a = await call();
    const b = await call();
    expect((await a.json()).url).toBe((await b.json()).url);
    expect(fetchBuffer).toHaveBeenCalledTimes(1);
    expect(puts).toHaveLength(1);
    expect(puts[0].key).toMatch(/^gallery\/b1\/p1-0-reading-marked\.jpg$/);
  });

  it('signed-in + near-full-page bbox: unchanged, above reading size, cached as before', async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: 'u1' } } as never);
    detection = { bbox: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 } };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await dims()).toBeGreaterThan(READING_MAX_PX);
    expect(puts[0].key).toContain('-hires-marked.jpg');
    expect(dbWrites.length).toBeGreaterThan(0);
  });
});
