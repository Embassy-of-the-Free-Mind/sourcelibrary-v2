/**
 * #1254: the book share card (`/book/<id>/opengraph-image`) failed on every
 * web box. It handed next/og the cover URL, a third of them on another
 * library's server; the box's write guard refused the renderer's fetch, the
 * renderer could not measure the image ("Image size cannot be determined") and
 * the card answered 502, so every card had to come from Vercel.
 *
 * The card now draws only images on our own image host, fetched by itself
 * (src/lib/og-own-image.ts), and a plain card otherwise. These tests render
 * the real card to a PNG through next/og under a fetch that behaves like the
 * box guard once it allows our image host: GET images.sourcelibrary.org is
 * answered, anything else throws the guard's refusal. They assert the card
 * renders AND what it asked for.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import sharp from 'sharp';

const state: { book: Record<string, unknown> | null } = { book: null };

vi.mock('@/lib/mongodb', () => ({ getReadDb: async () => ({}) }));
vi.mock('@/lib/tenant-context', () => ({ getTenantContext: async () => null }));
vi.mock('@/lib/book-lookup', () => ({
  findBookByIdOrSlug: async () => (state.book ? { book: state.book } : null),
}));

import { renderBookOgImage, BOOK_OG_SIZE } from '@/lib/og-book-card';

const HOST = 'https://images.sourcelibrary.org';
const HERO = `${HOST}/hero-mosaic/b1-v23.avif`;
const COVER = `${HOST}/pages/b1/0005.jpg`;
const CARD_AVIF = `${HOST}/cards/b1-card.avif`;
const OUTSIDE = 'https://www.e-rara.ch/i3f/v20/12345/full/full/0/default.jpg';

const files = new Map<string, { bytes: Buffer; type: string }>();
const fetched: string[] = [];
/** false: the guard as installed on 2026-11-30, refusing our image host too. */
let ownHostAllowed = true;
const realFetch = globalThis.fetch;

const book = (extra: Record<string, unknown> = {}) => ({
  id: 'b1', title: 'Grimorium Verum', author: 'Alibeck the Egyptian', published: '1817',
  language: 'Latin', pages_count: 120, ...extra,
});

async function renderCard() {
  const res = await renderBookOgImage('b1', 'en');
  const png = Buffer.from(await res.arrayBuffer());
  expect(png.readUInt32BE(0)).toBe(0x89504e47); // PNG signature
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length };
}

beforeAll(async () => {
  const solid = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#b89a6a' } });
  files.set(HERO, { bytes: await solid(1600, 900).avif().toBuffer(), type: 'image/avif' });
  files.set(COVER, { bytes: await solid(900, 1300).jpeg().toBuffer(), type: 'image/jpeg' });
  files.set(CARD_AVIF, { bytes: await solid(500, 720).avif().toBuffer(), type: 'image/avif' });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // The renderer loads its own wasm from a data: URL; the guard allows inline URLs too.
    if (url.startsWith('data:')) return realFetch(input, init);
    fetched.push(url);
    const method = (init?.method || 'GET').toUpperCase();
    if (!ownHostAllowed || new URL(url).hostname !== 'images.sourcelibrary.org' || method !== 'GET') {
      throw new Error(`SL-WEB-GUARD refused: ${method} ${url}`);
    }
    const f = files.get(url);
    if (!f) return new Response('gone', { status: 404 });
    return new Response(new Uint8Array(f.bytes), { status: 200, headers: { 'content-type': f.type } });
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => { fetched.length = 0; ownHostAllowed = true; });

describe('book share card draws only images we hold', () => {
  it('hero mosaic and cover on our host: both drawn, nothing else asked for', async () => {
    state.book = book({ hero_mosaic_url: HERO, thumbnail: COVER });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched.sort()).toEqual([HERO, COVER].sort());
  });

  it('cover on another library\'s server: never fetched, plain card renders', async () => {
    state.book = book({ hero_mosaic_url: HERO, thumbnail: OUTSIDE, image_display: OUTSIDE });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched).toEqual([HERO]);
  });

  it('outside thumbnail but our own display copy: draws ours', async () => {
    state.book = book({ thumbnail: OUTSIDE, image_display: COVER });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched).toEqual([COVER]);
  });

  it('only the AVIF card variant on our host: converted and drawn', async () => {
    state.book = book({ thumbnail: OUTSIDE, image_card: CARD_AVIF });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched).toEqual([CARD_AVIF]);
  });

  it('no images at all: plain card', async () => {
    state.book = book();
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched).toEqual([]);
  });

  it('the guard as installed today refuses our host too: plain card, not a failed render', async () => {
    ownHostAllowed = false;
    state.book = book({ hero_mosaic_url: HERO, thumbnail: COVER });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched.sort()).toEqual([HERO, COVER].sort());
  });

  it('a cover that is not an image: plain card', async () => {
    files.set(`${HOST}/pages/b1/broken.jpg`, { bytes: Buffer.from('<html>not an image</html>'), type: 'image/jpeg' });
    state.book = book({ thumbnail: `${HOST}/pages/b1/broken.jpg` });
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
  });

  it('an unknown book: plain card', async () => {
    state.book = null;
    expect(await renderCard()).toMatchObject(BOOK_OG_SIZE);
    expect(fetched).toEqual([]);
  });
});
