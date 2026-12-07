/**
 * #625: the page share card (`/book/<id>/page/<pageId>/opengraph-image`)
 * returned HTTP 500 on every request from 2026-10-07 to 2026-11-20. The card
 * passed style keys whose value was `undefined` on one of its two layouts, and
 * next/og throws on those ("Cannot read properties of undefined (reading
 * 'trim')"). Nothing rendered the card in a test, so nothing went red.
 *
 * These tests render the real card to a PNG, through the same next/og renderer
 * production uses, on both layouts (a standing page and a wide leaf), with and
 * without an excerpt, and with no scan at all. The assertion is the image
 * itself: a PNG of the card's size comes back, or the test fails.
 *
 * #1254: the stubbed fetch behaves like the web box's write guard once it
 * allows our image host: a GET to images.sourcelibrary.org is answered, any
 * other request throws the guard's refusal. Every card must render under it,
 * and must never ask for anything else.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { ImageResponse } from 'next/og';

type FakePage = Record<string, unknown> | null;
const state: { page: FakePage; scan: Buffer | null } = { page: null, scan: null };

vi.mock('@/lib/mongodb', () => ({
  getReadDb: async () => ({
    collection: () => ({ findOne: async () => state.page }),
  }),
}));
vi.mock('@/lib/tenant-context', () => ({ getTenantContext: async () => null }));
vi.mock('@/lib/tenant-catalog-books', () => ({
  findBookForTenant: async () => ({
    book: { id: 'b1', title: 'Les Essais', author: 'Michel de Montaigne', published: '1588', language: 'French' },
  }),
}));

import { renderPageOgImage, PAGE_OG_SIZE } from '@/lib/og-page-card';

const SCAN_URL = 'https://images.sourcelibrary.org/archived/b1/12.png';
const OUTSIDE_URL = 'https://api.digitale-sammlungen.de/iiif/image/v2/bsb1/full/full/0/default.jpg';
const fetched: string[] = [];
/** false: the guard as installed on 2026-11-30, refusing our image host too. */
let ownHostAllowed = true;

/** A real PNG of the given shape, made with the renderer under test. */
async function pngOf(width: number, height: number): Promise<Buffer> {
  const res = new ImageResponse(
    <div style={{ display: 'flex', width: '100%', height: '100%', background: '#e8dcc0' }} />,
    { width, height },
  );
  return Buffer.from(await res.arrayBuffer());
}

/** Render the card and read the size out of the PNG header. */
async function renderCard(lang: 'en' | 'es' = 'en') {
  const res = await renderPageOgImage('b1', 'p1', lang);
  const png = Buffer.from(await res.arrayBuffer());
  expect(png.readUInt32BE(0)).toBe(0x89504e47); // PNG signature
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length };
}

const page = (extra: Record<string, unknown> = {}) => ({ id: 'p1', book_id: 'b1', page_number: 12, photo: OUTSIDE_URL, archived_photo: SCAN_URL, ...extra });
const EXCERPT = { translation: { data: 'Reader, this is a book of good faith. It warns you from the start that I have set myself no goal but a domestic and private one.' } };

let portrait: Buffer;
let wideLeaf: Buffer;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  portrait = await pngOf(300, 420); // ratio 0.71: stands in the left slot
  wideLeaf = await pngOf(600, 150); // ratio 4.0: lies across the top (WIDE_LEAF_RATIO is 1.7)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // The renderer loads its own wasm from a data: URL; the guard allows inline URLs too.
    if (url.startsWith('data:')) return realFetch(input, init);
    fetched.push(url);
    const method = (init?.method || 'GET').toUpperCase();
    if (!ownHostAllowed || new URL(url).hostname !== 'images.sourcelibrary.org' || method !== 'GET') {
      throw new Error(`SL-WEB-GUARD refused: ${method} ${url}`);
    }
    if (url !== SCAN_URL) return realFetch(input, init);
    if (!state.scan) return new Response('gone', { status: 404 });
    return new Response(new Uint8Array(state.scan), { status: 200, headers: { 'content-type': 'image/png' } });
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => { fetched.length = 0; ownHostAllowed = true; });

describe('page share card renders to an image', () => {
  it('a standing page with an excerpt', async () => {
    state.page = page(EXCERPT);
    state.scan = portrait;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });

  it('a standing page with no translation yet', async () => {
    state.page = page();
    state.scan = portrait;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });

  it('a wide leaf with an excerpt', async () => {
    state.page = page(EXCERPT);
    state.scan = wideLeaf;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });

  it('a wide leaf with no translation yet', async () => {
    state.page = page();
    state.scan = wideLeaf;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });

  it('a page whose scan cannot be fetched, in Spanish', async () => {
    state.page = page({ archived_photo: undefined, ...EXCERPT });
    state.scan = null;
    expect(await renderCard('es')).toMatchObject(PAGE_OG_SIZE);
  });

  it('a page id that matches nothing', async () => {
    state.page = null;
    state.scan = null;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });

  it('draws our copy of the scan and fetches nothing else', async () => {
    state.page = page(EXCERPT);
    state.scan = portrait;
    const card = await renderCard();
    expect(card).toMatchObject(PAGE_OG_SIZE);
    expect(fetched).toEqual([SCAN_URL]);
  });

  it('a page whose only scan is on another library\'s server: placeholder, no outside fetch', async () => {
    state.page = page({ archived_photo: undefined, display_photo: undefined });
    state.scan = portrait;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
    expect(fetched).toEqual([]);
  });

  it('the guard as installed today refuses our image host too: the card still renders', async () => {
    ownHostAllowed = false;
    state.page = page(EXCERPT);
    state.scan = portrait;
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
    expect(fetched).toEqual([SCAN_URL]);
  });

  it('bytes whose size cannot be read (not JPEG or PNG): placeholder, not a failed render', async () => {
    state.page = page();
    state.scan = Buffer.from('RIFF\0\0\0\0WEBPVP8 not really an image');
    expect(await renderCard()).toMatchObject(PAGE_OG_SIZE);
  });
});
