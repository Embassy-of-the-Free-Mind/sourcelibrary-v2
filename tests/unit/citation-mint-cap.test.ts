/**
 * Red team round 1 (v3 #1470): shortlink codes are a stateless encoding of
 * (book id, page number), so /q/ must not hand a citation token for every
 * page of a book to one caller. Past the free sample, tokens are capped per
 * address per book, and per book across all addresses. Inside the sample, and
 * under the cap, every shortlink still carries its token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { encodeShortlink } from '@/lib/shortlinks';

const BOOK = '64b7f0c2a1b2c3d4e5f60718';
const counts = new Map<string, number>();

vi.mock('@/lib/rate-limit', () => ({
  getClientIp: (req: Request) => req.headers.get('x-test-ip') || 'unknown',
  checkRateLimitShared: async (config: { name: string; limit: number }, key: string) => {
    const k = `${config.name}:${key}`;
    const n = (counts.get(k) || 0) + 1;
    counts.set(k, n);
    return n > config.limit ? { allowed: false, retryAfter: 60 } : { allowed: true };
  },
}));

vi.mock('@/lib/shortlink-visit-log', () => ({ logShortlinkVisit: () => {} }));

vi.mock('@/lib/mongodb', () => ({
  getReadDb: async () => ({
    collection: (name: string) => ({
      findOne: async (q: { page_number?: number }) => {
        if (name === 'pages') return { id: `page-${q.page_number}` };
        if (name === 'books') return { id: BOOK, slug: 'test-book', pages_count: 300 };
        return null;
      },
    }),
  }),
}));

import { GET } from '@/app/q/[code]/route';

async function follow(page: number, ip: string): Promise<string | null> {
  const code = encodeShortlink(BOOK, page);
  const req = new NextRequest(`https://sourcelibrary.org/q/${code}`, { headers: { 'x-test-ip': ip } });
  const res = await GET(req, { params: Promise.resolve({ code }) });
  const loc = res.headers.get('location') || '';
  expect(loc).toContain(`/book/test-book/page/page-${page}`);
  return new URL(loc).searchParams.get('cite');
}

describe('/q/ citation token cap', () => {
  const prior = { m: process.env.METERED_READER, a: process.env.AUTH_SECRET };
  beforeEach(() => {
    counts.clear();
    process.env.METERED_READER = '1';
    process.env.AUTH_SECRET = 'test-secret';
  });
  afterEach(() => {
    process.env.METERED_READER = prior.m;
    process.env.AUTH_SECRET = prior.a;
  });

  it('one address walking a book gets tokens for 10 deep pages, then none', async () => {
    const got: (string | null)[] = [];
    for (let p = 11; p <= 40; p++) got.push(await follow(p, '1.1.1.1'));
    expect(got.filter(Boolean)).toHaveLength(10);
    expect(got.slice(10).every((c) => c === null)).toBe(true);
  });

  it('pages inside the free sample always carry their token', async () => {
    for (let p = 11; p <= 30; p++) await follow(p, '1.1.1.1');
    for (let p = 1; p <= 10; p++) expect(await follow(p, '1.1.1.1')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('another address is not refused for the first one walking', async () => {
    for (let p = 11; p <= 30; p++) await follow(p, '1.1.1.1');
    expect(await follow(200, '2.2.2.2')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('a fleet of addresses meets the per-book ceiling', async () => {
    let tokens = 0;
    for (let i = 0; i < 400; i++) if (await follow(11 + (i % 280), `10.0.${i >> 8}.${i & 255}`)) tokens++;
    expect(tokens).toBe(300);
  });

  it('with metering off, no token is minted and no cap is consulted', async () => {
    process.env.METERED_READER = '0';
    expect(await follow(100, '1.1.1.1')).toBeNull();
    expect(counts.size).toBe(0);
  });
});
