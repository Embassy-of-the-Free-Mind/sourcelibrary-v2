// The /library figures read the whole catalogue in 1,000-row pieces (#1104).
//
// Measured 2026-11-26: the read was by offset, six pieces at a time, each with an exact count;
// one timed-out piece discarded the run, a discarded run stores nothing, and so the next page
// view started again: 1,124 runs in 23.6 hours where 24 were intended, 5,010 timeouts. These
// tests pin what stops that: pieces are read by key with nothing counted, a failed piece is
// asked again, callers share a run, and a failed run waits.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Next's data cache, as far as this needs: one stored value per key; a throw stores nothing.
const store = new Map<string, unknown>();
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, keyParts: string[]) => async () => {
    const key = keyParts.join('|');
    if (store.has(key)) return store.get(key);
    const value = await fn();
    store.set(key, value);
    return value;
  },
}));

// A catalogue of 3,500 rows with ids in order. Every request is recorded; chosen pieces can be
// made to fail, and the response cap can be lowered below what the sweep asks for.
const CATALOGUE = 3500;
const idOf = (i: number) => `b${String(i).padStart(6, '0')}`;
type Asked = { after: string | null; limit: number | null; count: string | undefined; range: boolean; inFlight: number };
const requests: Asked[] = [];
let failures: Record<string, number> = {}; // "start" or the id a piece comes after -> how many more times it fails
let cap = 1000;
let inFlight = 0;
function builder(count: string | undefined) {
  const asked: Asked = { after: null, limit: null, count, range: false, inFlight: 0 };
  const b: Record<string, unknown> = new Proxy({}, {
    get(_t, prop: string) {
      if (prop === 'then') return (resolve: (v: unknown) => void) => {
        asked.inFlight = ++inFlight;
        requests.push(asked);
        setTimeout(() => {
          inFlight--;
          const piece = asked.after ?? 'start';
          if (failures[piece] > 0) { failures[piece]--; return resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }); }
          const first = asked.after ? Number(asked.after.slice(1)) + 1 : 0;
          const n = Math.max(0, Math.min(first + Math.min(asked.limit ?? cap, cap), CATALOGUE) - first);
          const data = Array.from({ length: n }, (_x, i) => ({ id: idOf(first + i), language: (first + i) % 2 ? 'Latin' : 'German', year: 1500 + ((first + i) % 300), translation_rung: null, english_original: null }));
          resolve({ data, error: null });
        }, 20);
      };
      if (prop === 'gt') return (col: string, val: string) => { if (col === 'id') asked.after = val; return b; };
      if (prop === 'limit') return (n: number) => { asked.limit = n; return b; };
      if (prop === 'range') return () => { asked.range = true; return b; };
      return () => b;
    },
  });
  return b;
}
vi.mock('@/lib/supabase', () => ({
  supabase: { from: () => ({ select: (_cols: string, o?: { count?: string }) => builder(o?.count) }) },
  supabaseAdmin: null,
  sanitizeFilterValue: (s: string) => s,
}));

const { catalogStats, FAILED_RUN_HOLD_MS } = await import('@/lib/catalog/query');

beforeEach(() => { store.clear(); requests.length = 0; failures = {}; cap = 1000; inFlight = 0; vi.useFakeTimers({ now: new Date('2026-11-26T10:00:00Z') }); });
afterEach(async () => { await vi.advanceTimersByTimeAsync(FAILED_RUN_HOLD_MS + 1); vi.useRealTimers(); });

// Each test uses its own filter set, so one test's run under way or failed never answers another's.
const settle = async <T,>(p: Promise<T>) => { const guarded = p.then((v) => ({ v }), (e) => ({ e: e as Error })); await vi.advanceTimersByTimeAsync(5000); return guarded; };

describe('catalogStats', () => {
  it('reads every row by key, one piece at a time, and counts nothing', async () => {
    const r = await settle(catalogStats({ language: ['t1'] } as never));
    expect('v' in r && r.v.total).toBe(CATALOGUE);
    expect(requests.map((q) => q.after)).toEqual([null, idOf(999), idOf(1999), idOf(2999), idOf(3499)]);
    expect(requests.every((q) => q.count === undefined && !q.range && q.limit === 1000)).toBe(true);
    expect(Math.max(...requests.map((q) => q.inFlight))).toBe(1);
  });

  it('reads every row when the response cap is below the piece size', async () => {
    cap = 400;
    const r = await settle(catalogStats({ language: ['t1b'] } as never));
    expect('v' in r && r.v.total).toBe(CATALOGUE);
  });

  it('asks a failed piece again and keeps the run', async () => {
    failures = { [idOf(1999)]: 1 };
    const r = await settle(catalogStats({ language: ['t2'] } as never));
    expect('v' in r && r.v.total).toBe(CATALOGUE);
    expect(requests.filter((q) => q.after === idOf(1999))).toHaveLength(2);
    expect(store.size).toBe(1);
  });

  it('gives up on a piece that fails twice, and stores nothing', async () => {
    failures = { [idOf(999)]: 2 };
    const r = await settle(catalogStats({ language: ['t3'] } as never));
    expect('e' in r && r.e.message).toMatch(/catalogue stats failed: .*statement timeout/);
    expect(store.size).toBe(0);
  });

  it('gives two callers at once the same run', async () => {
    const a = catalogStats({ language: ['t4'] } as never);
    const b = catalogStats({ language: ['t4'] } as never);
    const [ra, rb] = [await settle(a), await settle(b)];
    expect('v' in ra && 'v' in rb && ra.v === rb.v).toBe(true);
    expect(requests).toHaveLength(5);
  });

  it('does not start a failed run again for a minute, then does', async () => {
    failures = { start: 2 };
    const first = await settle(catalogStats({ language: ['t5'] } as never));
    expect('e' in first).toBe(true);
    const asked = requests.length;

    const held = await settle(catalogStats({ language: ['t5'] } as never));
    expect('e' in held && held.e.message).toMatch(/statement timeout/);
    expect(requests).toHaveLength(asked);

    await vi.advanceTimersByTimeAsync(FAILED_RUN_HOLD_MS);
    const later = await settle(catalogStats({ language: ['t5'] } as never));
    expect('v' in later && later.v.total).toBe(CATALOGUE);
  });

  it('a failed run of one filter set does not hold another', async () => {
    failures = { start: 2 };
    await settle(catalogStats({ language: ['t6'] } as never));
    const other = await settle(catalogStats({ language: ['t7'] } as never));
    expect('v' in other && other.v.total).toBe(CATALOGUE);
  });
});
