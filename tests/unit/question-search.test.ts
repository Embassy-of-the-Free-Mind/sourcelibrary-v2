import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Three translated pages from two books, one untranslated page, and lanes that
// return them. The Jev call is the global fetch, swapped per test.
const BOOKS = [
  { id: 'b1', slug: 'book-one', title: 'Book One', author: 'A', year: 1600, language: 'Latin' },
  { id: 'b2', slug: 'book-two', title: 'Book Two', author: 'B', year: 1700, language: 'German' },
];
const long = (s: string) => `${s} `.repeat(60);
const PAGES = [
  { book_id: 'b1', page_number: 1, translation: { data: long('page one') } },
  { book_id: 'b1', page_number: 2, translation: { data: long('page two') } },
  { book_id: 'b2', page_number: 3, translation: { data: long('page three') } },
  { book_id: 'b2', page_number: 4, ocr: { data: long('pagina quattuor') } },
];

// The month's Jev meter (`ai_usage`): rows to return, or an error to throw.
const meter: { rows: unknown[]; fail: boolean } = { rows: [], fail: false };
const rateLimit = vi.fn(async () => ({ allowed: true }));

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (name: string) => ({
      aggregate: () => ({
        toArray: async () => {
          if (name === 'ai_usage') {
            if (meter.fail) throw new Error('meter down');
            return meter.rows;
          }
          return [{ book_id: 'b1', page_number: 2 }, { book_id: 'b2', page_number: 4 }];
        },
      }),
      find: () => ({ toArray: async () => (name === 'books' ? BOOKS : PAGES) }),
    }),
  }),
}));
vi.mock('@/lib/semantic-search', () => ({
  semanticPageSearchGlobal: async () => [{ book_id: 'b1', page_number: 1 }, { book_id: 'b2', page_number: 3 }],
  semanticPageSearchUntranslated: async () => ({ rows: [], state: 'ok' }),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimitShared: (...a: unknown[]) => rateLimit(...(a as [])) }));
vi.mock('@/lib/log-ai-usage', () => ({ logAiUsage: () => {} }));

import { questionSearch, gatewayToken, keywordQuery, monthAllowsRerank, monthStartUtc, MONTHLY_CAP_USD } from '@/lib/search/question-search';

const jevReply = (w1: number, w2: number) => new Response(JSON.stringify({ answers: { w1: { noul: w1 }, w2: { noul: w2 } }, provider_metadata: { gateway: { marketCost: '0.00004' } } }), { status: 200 });

describe('questionSearch', () => {
  beforeEach(() => { process.env.VERCEL_OIDC_TOKEN = 'test-token'; meter.rows = [{ _id: null, usd: 6.24 }]; meter.fail = false; rateLimit.mockClear(); });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.VERCEL_OIDC_TOKEN; });

  it('ranks translated pages by the Jev score and keeps untranslated pages apart', async () => {
    // Page three scores highest, page one lowest.
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      const state = JSON.parse(String(init.body)).state as string;
      return state.includes('page three') ? jevReply(0.9, 0.1) : state.includes('page two') ? jevReply(0.6, 0.4) : jevReply(0.2, 0.8);
    }));
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(r.reranked).toBe(true);
    expect(r.note).toBeUndefined();
    expect(r.passages.map(p => p.page_number)).toEqual([3, 2, 1]);
    expect(r.passages[0].score).toBeCloseTo(0.9);
    expect(r.untranslated.map(p => p.page_number)).toEqual([4]);
    expect(r.costUsd).toBeCloseTo(0.00012);
  });

  it('returns the un-reranked list with a note when Jev refuses the token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 401 })));
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(r.reranked).toBe(false);
    expect(r.note).toMatch(/refused its credentials/);
    expect(r.passages.length).toBe(3);
    expect(r.passages.every(p => p.score === undefined)).toBe(true);
  });

  it('returns the un-reranked list with a note when there is no token', async () => {
    delete process.env.VERCEL_OIDC_TOKEN;
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(fetch).not.toHaveBeenCalled();
    expect(r.reranked).toBe(false);
    expect(r.note).toMatch(/not configured/);
    expect(r.passages.length).toBe(3);
  });
});

// #1446: off Vercel (the web boxes) there is no OIDC token; a gateway API key from env stands in for it.
describe('gatewayToken', () => {
  afterEach(() => { delete process.env.VERCEL_OIDC_TOKEN; delete process.env.AI_GATEWAY_API_KEY; vi.unstubAllGlobals(); });

  it('prefers the OIDC token, so nothing changes on Vercel', () => {
    process.env.VERCEL_OIDC_TOKEN = 'oidc';
    process.env.AI_GATEWAY_API_KEY = 'key';
    expect(gatewayToken()).toBe('oidc');
  });

  it('falls back to AI_GATEWAY_API_KEY, and is undefined with neither', () => {
    process.env.AI_GATEWAY_API_KEY = 'key';
    expect(gatewayToken()).toBe('key');
    delete process.env.AI_GATEWAY_API_KEY;
    expect(gatewayToken()).toBeUndefined();
  });

  it('re-ranks with the key as the bearer when there is no OIDC token', async () => {
    process.env.AI_GATEWAY_API_KEY = 'box-key';
    meter.rows = [{ _id: null, usd: 6.24 }]; meter.fail = false;
    const fetch = vi.fn(async () => jevReply(0.6, 0.4));
    vi.stubGlobal('fetch', fetch);
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(r.reranked).toBe(true);
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer box-key');
  });
});

describe('questionSearch monthly cap (#77: $20 a month, fails closed)', () => {
  beforeEach(() => { process.env.VERCEL_OIDC_TOKEN = 'test-token'; meter.fail = false; rateLimit.mockClear(); });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.VERCEL_OIDC_TOKEN; });

  it('does not call Jev, or take a daily slot, once the month is spent', async () => {
    meter.rows = [{ _id: null, usd: 19.99 }];
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(fetch).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
    expect(r.reranked).toBe(false);
    expect(r.note).toMatch(/this month's re-rank budget \(\$20\) is used up/);
    expect(r.passages.length).toBe(3);
  });

  it('does not call Jev when the meter cannot be read', async () => {
    meter.fail = true;
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(fetch).not.toHaveBeenCalled();
    expect(r.reranked).toBe(false);
    expect(r.note).toMatch(/meter could not be read/);
    expect(r.passages.length).toBe(3);
  });

  it('does not call Jev when the meter reads as something other than a number', async () => {
    meter.rows = [{ _id: null, usd: 'lots' }];
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(fetch).not.toHaveBeenCalled();
    expect(r.note).toMatch(/meter could not be read/);
  });

  it('re-ranks in a month with no Jev rows yet', async () => {
    meter.rows = [];
    vi.stubGlobal('fetch', vi.fn(async () => jevReply(0.5, 0.5)));
    const r = await questionSearch('a passage where someone describes leaving their body');
    expect(r.reranked).toBe(true);
    expect(rateLimit).toHaveBeenCalledTimes(1);
  });

  it('defaults to $20 and keeps one search of headroom', () => {
    expect(MONTHLY_CAP_USD).toBe(20);
    expect(monthAllowsRerank(0)).toBe(true);
    expect(monthAllowsRerank(19.97)).toBe(true);
    expect(monthAllowsRerank(19.99)).toBe(false);
    expect(monthAllowsRerank(25)).toBe(false);
    expect(monthAllowsRerank(null)).toBe(false);
  });

  it('counts the month from the first instant of the UTC month', () => {
    expect(monthStartUtc(new Date('2026-11-21T18:00:00Z')).toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(monthStartUtc(new Date('2026-12-01T00:30:00+02:00')).toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });
});

describe('keywordQuery', () => {
  it('drops function words but keeps a quoted phrase whole', () => {
    expect(keywordQuery('instructions for preparing a talisman at a particular hour of the planets'))
      .toBe('instructions preparing talisman particular hour planets');
    expect(keywordQuery('"the philosophers stone"')).toBe('"the philosophers stone"');
    expect(keywordQuery('the of')).toBe('the of');
  });
});
