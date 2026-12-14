import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import type { ApiIdentity } from '@/lib/api-auth';

/**
 * #855: calls sent at the same moment must not each spend the remainder.
 *
 * The store below stands in for api_usage. Every operation yields to the event
 * loop for a random few ticks, so the calls interleave the way parallel
 * function instances do: one call's insert can land between another's insert
 * and its sum. What must hold is the total, whatever the order.
 */
type Row = { id: string; pages: number; route: string; reservation?: boolean; ts?: number; bookRef?: string | null };
const rows: Row[] = [];
let nextId = 0;
const jitter = () => new Promise<void>((r) => setTimeout(r, Math.floor(Math.random() * 4)));

vi.mock('@/lib/api-usage', () => ({
  SEPARATE_BUDGET_ROUTES: ['image', 'pages_api'],
  freeKeyHolder: () => null,
  // Insert-only, as on the web boxes (they may not update api_usage).
  writeReservationRow: async (input: { pagesServed: number; route: string; bookRef?: string | null }, holdTs: Date) => {
    await jitter();
    rows.push({ id: String(nextId++), pages: input.pagesServed, route: input.route, reservation: true, ts: holdTs.getTime(), bookRef: input.bookRef });
  },
  writeApiUsage: async (input: { pagesServed: number; route: string; bookRef?: string | null }) => {
    await jitter();
    rows.push({ id: String(nextId++), pages: input.pagesServed, route: input.route, ts: Date.now(), bookRef: input.bookRef });
  },
  getPagesServedLast24h: async (input: { route?: string; pendingOnly?: boolean }) => {
    await jitter();
    const pool = input.route;
    return rows
      .filter((r) => (pool ? r.route === pool : !['image', 'pages_api'].includes(r.route)))
      // Same rules as the real sum: a dead call's hold expires; pendingOnly reads holds alone.
      .filter((r) => !r.reservation || (r.ts ?? 0) >= Date.now() - 120_000)
      .filter((r) => !input.pendingOnly || r.reservation)
      .reduce((n, r) => n + r.pages, 0);
  },
}));

import { reservePageBudget, checkPageBudget } from '@/lib/api-budget';
import { pagesWantedByTool } from '@/lib/mcp-page-budget';

const anon = { kind: 'anon' } as ApiIdentity;
const request = {} as NextRequest;
const ANON_LIMIT = 500;

beforeEach(() => {
  rows.length = 0;
});

describe('page reservation (#855)', () => {
  it('every row of a reservation carries the book the call named (#2223)', async () => {
    const r = await reservePageBudget({ identity: anon, request, route: 'mcp:get_quotes', want: 5, bookRef: 'atalanta-fugiens' });
    await r.settle(3);
    expect(rows.length).toBeGreaterThanOrEqual(3); // the hold, the record, the hold given back
    expect(rows.every((row) => row.bookRef === 'atalanta-fugiens')).toBe(true);
    expect(rows.reduce((n, row) => n + row.pages, 0)).toBe(3);
  });

  it('20 calls at once, 100 pages each, against a 500-page allowance: 500 served in all', async () => {
    const grants = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const r = await reservePageBudget({ identity: anon, request, route: 'mcp:get_book_text', want: 100 });
        await r.settle(r.granted); // each serves everything it was granted
        return r.granted;
      }),
    );
    const total = grants.reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(ANON_LIMIT);
    expect(total).toBeGreaterThanOrEqual(100);
    expect(rows.reduce((n, r) => n + r.pages, 0)).toBe(total);
  });

  it('negative control: the old read-then-serve check lets the same burst take 2,000', async () => {
    const grants = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const b = await checkPageBudget({ identity: anon, request });
        const served = Math.min(100, b.remaining);
        await jitter();
        rows.push({ id: String(nextId++), pages: served, route: 'books.text' });
        return served;
      }),
    );
    expect(grants.reduce((a, b) => a + b, 0)).toBeGreaterThan(ANON_LIMIT);
  });

  it('one call at a time is unchanged: a reader gets every page up to the allowance', async () => {
    let served = 0;
    for (let i = 0; i < 6; i++) {
      const r = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 100 });
      await r.settle(r.granted);
      served += r.granted;
    }
    expect(served).toBe(ANON_LIMIT);
  });

  it('settling gives back what was not served', async () => {
    const r = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 300 });
    await r.settle(12);
    const next = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 1000 });
    expect(next.granted).toBe(ANON_LIMIT - 12);
  });

  it('the reader pool and the text pool do not drain each other', async () => {
    const reader = await reservePageBudget({ identity: anon, request, route: 'pages_api', want: 400 });
    await reader.settle(400);
    const text = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 500 });
    expect(text.granted).toBe(ANON_LIMIT);
  });

  it('a call for no pages writes nothing and is not a refusal', async () => {
    const r = await reservePageBudget({ identity: anon, request, route: 'mcp:get_quotes', want: 0 });
    expect(r.granted).toBe(0);
    expect(r.check.allowed).toBe(true);
    expect(rows).toHaveLength(0);
  });

  it('an uncapped key is granted what it asks and writes no row', async () => {
    const paid = { kind: 'apikey', apiKeyId: 'k', apiKeyTier: 'full' } as ApiIdentity;
    const r = await reservePageBudget({ identity: paid, request, route: 'books.text', want: 5000 });
    expect(r.granted).toBe(5000);
    expect(rows).toHaveLength(0);
  });
});

describe('review fixes (#2044)', () => {
  it('a hold left by a call that died stops counting after two minutes', async () => {
    rows.push({ id: 'dead', pages: 500, route: 'books.text', reservation: true, ts: Date.now() - 5 * 60_000 });
    const r = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 100 });
    expect(r.granted).toBe(100);
  });

  it('refused only because its own other call holds the pages: says busy, not spent', async () => {
    const first = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 500 });
    expect(first.granted).toBe(500);
    const second = await reservePageBudget({ identity: anon, request, route: 'mcp:get_quote', want: 1 });
    expect(second.granted).toBe(0);
    expect(second.check.busy).toBe(true);
    await first.settle(40);
    const third = await reservePageBudget({ identity: anon, request, route: 'mcp:get_quote', want: 1 });
    expect(third.granted).toBe(1);
  }, 10_000);

  it('a day really spent is not busy', async () => {
    const all = await reservePageBudget({ identity: anon, request, route: 'books.text', want: 500 });
    await all.settle(500);
    const next = await reservePageBudget({ identity: anon, request, route: 'mcp:get_quote', want: 1 });
    expect(next.granted).toBe(0);
    expect(next.check.busy).toBeUndefined();
  }, 10_000);
});

describe('pagesWantedByTool', () => {
  it('reads the batch size from the arguments, capped at 25', () => {
    expect(pagesWantedByTool('get_quotes', { pages: [1, 2, 2, 3] })).toBe(3);
    expect(pagesWantedByTool('get_quotes', { from: 1, to: 1_000_000 })).toBe(25);
    expect(pagesWantedByTool('get_quotes', {})).toBe(0);
    expect(pagesWantedByTool('get_quote', { page: 4 })).toBe(1);
    expect(pagesWantedByTool('continue_review_shift', {})).toBe(1);
  });
});
