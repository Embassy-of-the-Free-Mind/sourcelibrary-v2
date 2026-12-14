/**
 * The hedged first try (#1554): a GET/HEAD page or API call whose first box has sent no headers after
 * HEDGE_MS goes to the other box too; the first good answer wins and the other is aborted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handle,
  hedgeable,
  hedgeMsOf,
  resetBreaker,
  breakerOpen,
  type AnalyticsEngine,
  type Env,
} from '../../workers/web-origin/src/index';

const BOX1 = 'https://box1.sourcelibrary.org';
const BOX2 = 'https://box2.sourcelibrary.org';
const TWO = `BOX_BOX1=${BOX1},BOX_BOX2=${BOX2}`;
const HTML = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' };
const doc = (s: string) => `<!DOCTYPE html><html><body>${s}</body></html>`;

type Handler = (r: Request, init?: RequestInit) => Promise<Response>;
/** A box answer as Caddy passes it on: X-SL-Origin: box. */
const page = (body: string, status = 200): Handler => async () =>
  new Response(body, { status, headers: { ...HTML, 'x-sl-origin': 'box' } });
const later = (ms: number, h: Handler): Handler => (r, i) => new Promise((ok) => setTimeout(() => ok(h(r, i)), ms));
const hang: Handler = () => new Promise<Response>(() => {});
const down: Handler = async () => { throw new TypeError('connect ECONNREFUSED'); };

/** Two boxes and Vercel; records who was asked and each box request's abort signal. */
function setup(h1: Handler, h2: Handler, over: Partial<Env> = {}) {
  const points: { blobs: string[]; doubles: number[] }[] = [];
  const METRICS: AnalyticsEngine = { writeDataPoint: (p) => void points.push(p as { blobs: string[]; doubles: number[] }) };
  const asked: string[] = [];
  const signals: Record<string, AbortSignal | undefined> = {};
  const binding = (name: string, h: Handler) => ({
    fetch: async (input: Request | string | URL, init?: RequestInit) => {
      const r = input instanceof Request ? input : new Request(String(input));
      asked.push(name);
      signals[name] = init?.signal ?? undefined;
      return h(r, init);
    },
  });
  const vercel = vi.fn(async () => {
    asked.push('vercel');
    return new Response('vercel page', { status: 200, headers: HTML });
  });
  const e = {
    PERCENT: '100', API_PERCENT: '100', BOX_BINDINGS: TWO, BOX_SECRET: 's3cret', STAFF_TOKEN: 'staff-token-123',
    HEDGE_MS: '800', BOX_SHARED: '0', METRICS,
    BOX_BOX1: binding('box1', h1), BOX_BOX2: binding('box2', h2), ...over,
  } as unknown as Env;
  return { e, points, asked, signals, vercel };
}

function req(path = '/book/x', method = 'GET') {
  return new Request(`https://sourcelibrary.org${path}`, {
    method,
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130.0.0.0 Safari/537.36', 'cf-connecting-ip': '198.51.100.7' },
  });
}

/** Run one request with bucket 0 (box1 first) and fake timers; returns the answer and when it came. */
async function run(s: ReturnType<typeof setup>, r = req(), advance = 6_000) {
  const t0 = Date.now();
  const pending = handle(r, s.e, s.vercel, null, null, async () => 0, () => 0).then(async (res) => ({ res, text: await res.text(), at: Date.now() - t0 }));
  await vi.advanceTimersByTimeAsync(advance);
  return pending;
}

beforeEach(() => {
  resetBreaker();
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hedged first try', () => {
  it('fires when the first box has sent no headers after HEDGE_MS: the second box answers, the first is aborted', async () => {
    const s = setup(hang, page(doc('two')));
    const { text, at } = await run(s);
    expect(text).toBe(doc('two'));
    expect(at).toBeLessThan(1_500); // not the 1.5 s first-box timeout
    expect(s.asked).toEqual(['box1', 'box2']);
    expect(s.signals.box1?.aborted).toBe(true);
    expect(s.signals.box2?.aborted).toBe(false);
    const [p] = s.points;
    // blob2 is the reader's reason, not `failover`: no box failed; blob6 lists no error.
    expect(p.blobs.slice(0, 6)).toEqual(['box', 'bucket', 'page', 'box2', 'bypass', '']);
    expect(p.blobs.slice(10)).toEqual(['', 'second', 'box1']);
  });

  it('the loser is aborted the other way too: the first box answers after the hedge fired and box2 is dropped', async () => {
    const s = setup(later(1_000, page(doc('one'))), later(2_000, page(doc('two'))));
    const { text, at } = await run(s);
    expect(text).toBe(doc('one'));
    expect(at).toBe(1_000);
    expect(s.asked).toEqual(['box1', 'box2']);
    expect(s.signals.box2?.aborted).toBe(true);
    expect(s.signals.box1?.aborted).toBe(false);
    expect(s.points[0].blobs.slice(10)).toEqual(['', 'first', 'box1']);
    // The box that lost only by being later is not marked failing.
    expect(breakerOpen('BOX_BOX2')).toBe(false);
  });

  it('does not fire when the first box sends headers before HEDGE_MS', async () => {
    const s = setup(later(500, page(doc('one'))), page(doc('two')));
    const { text } = await run(s);
    expect(text).toBe(doc('one'));
    expect(s.asked).toEqual(['box1']);
    expect(s.points[0].blobs).toHaveLength(10); // no hedge blobs on an unhedged point
  });

  it('does not fire when the first box fails fast: the other box is tried after it, as before', async () => {
    const s = setup(down, page(doc('two')));
    const { text } = await run(s);
    expect(text).toBe(doc('two'));
    expect(s.asked).toEqual(['box1', 'box2']);
    expect(s.points[0].blobs.slice(0, 6)).toEqual(['box', 'failover', 'page', 'box2', 'bypass', 'box1:network']);
    expect(s.points[0].blobs).toHaveLength(10);
  });

  it('HEDGE_MS 0 or unset: no hedge, the 1.5 s first-box timeout as before', async () => {
    for (const HEDGE_MS of ['0', undefined]) {
      resetBreaker();
      const s = setup(hang, page(doc('two')), { HEDGE_MS });
      const { text, at } = await run(s);
      expect(text).toBe(doc('two'));
      expect(at).toBe(1_500);
      expect(s.points[0].blobs[5]).toBe('box1:timeout');
    }
  });

  it('a first box that times out while the hedge is in flight is still counted as a timeout', async () => {
    // box1 hangs; box2 is slower than box1's 1.5 s header time: box1's own timeout lands first.
    const s = setup(hang, later(1_000, page(doc('two'))));
    const { text, at } = await run(s);
    expect(text).toBe(doc('two'));
    expect(at).toBe(1_800);
    expect(s.points[0].blobs.slice(0, 6)).toEqual(['box', 'failover', 'page', 'box2', 'bypass', 'box1:timeout']);
    expect(s.points[0].blobs.slice(10)).toEqual(['', 'second', 'box1']);
  });

  it('both boxes fail inside the hedge: Vercel answers, both errors listed, hedge `none`', async () => {
    const s = setup(hang, later(100, page('err', 503)));
    const { text } = await run(s);
    expect(text).toBe('vercel page');
    expect(s.asked).toEqual(['box1', 'box2', 'vercel']);
    const [p] = s.points;
    expect(p.blobs[0]).toBe('fallback');
    expect(p.blobs[5]).toBe('box1:timeout box2:status_503'); // the first box's error first, as before
    expect(p.blobs.slice(10)).toEqual(['', 'none', 'box1']);
  });

  it('one hedge per request: a third box is never asked in parallel', async () => {
    const BOX3 = 'https://box3.sourcelibrary.org';
    const s = setup(hang, hang, { BOX_BINDINGS: `${TWO},BOX_BOX3=${BOX3}` });
    const third = { fetch: vi.fn(async () => { s.asked.push('box3'); return page(doc('three'))(req()); }) };
    (s.e as unknown as Record<string, unknown>).BOX_BOX3 = third;
    const pending3 = run(s);
    const { text } = await pending3;
    // box1 times out at 1.5 s, box2 (asked at 0.8 s, BOX_TIMEOUT_MS 3 s) at 3.8 s; only then is box3 asked, alone.
    const { at } = await pending3;
    expect(s.asked).toEqual(['box1', 'box2', 'box3']);
    expect(third.fetch).toHaveBeenCalledTimes(1);
    expect(at).toBe(3_800);
    expect(text).toBe(doc('three'));
    expect(s.points[0].blobs[5]).toBe('box1:timeout box2:timeout');
  });

  it('a first box that keeps losing the hedge opens its breaker (a hung box is still seen as one)', async () => {
    for (let i = 0; i < 3; i++) await run(setup(hang, page(doc('two'))));
    expect(breakerOpen('BOX_BOX1')).toBe(true);
    const s = setup(hang, page(doc('two')));
    const { text, at } = await run(s);
    expect(text).toBe(doc('two'));
    expect(at).toBe(0); // box1 skipped: no wait at all
    expect(s.points[0].blobs[5]).toBe('box1:breaker_open');
  });

  it('API GET calls are hedged as pages are', async () => {
    const s = setup(hang, async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'x-sl-origin': 'box' } }));
    const { text } = await run(s, req('/api/likes'));
    expect(text).toBe('{"ok":true}');
    expect(s.asked).toEqual(['box1', 'box2']);
    expect(s.points[0].blobs[2]).toBe('api');
    expect(s.points[0].blobs.slice(10)).toEqual(['', 'second', 'box1']);
  });

  it('POST is never hedged (and never sent to a box)', async () => {
    expect(hedgeable(req('/book/x', 'POST'))).toBe(false);
    expect(hedgeable(req('/book/x', 'PUT'))).toBe(false);
    expect(hedgeable(req('/book/x', 'GET'))).toBe(true);
    expect(hedgeable(req('/book/x', 'HEAD'))).toBe(true);
    for (const path of ['/book/x', '/api/likes']) {
      const s = setup(hang, page(doc('two')));
      await run(s, req(path, 'POST'));
      expect(s.asked.filter((a) => a !== 'vercel')).toEqual([]);
    }
  });

  it('/_box files are never hedged', async () => {
    const s = setup(hang, async () => new Response('css', { status: 200, headers: { 'content-type': 'text/css', 'x-sl-origin': 'box' } }));
    const { text, at } = await run(s, req('/_box/_next/static/chunks/a.css'));
    expect(text).toBe('css');
    expect(at).toBe(1_500); // the first box's timeout, then the other box: no hedge
    expect(s.points[0].blobs).toHaveLength(10);
  });

  it('HEDGE_MS at or above the first box header time is no hedge', async () => {
    const s = setup(hang, page(doc('two')), { HEDGE_MS: '1500' });
    const { at } = await run(s);
    expect(at).toBe(1_500);
    expect(s.points[0].blobs[5]).toBe('box1:timeout');
    expect(s.points[0].blobs).toHaveLength(10);
  });

  it('production shape (BOX_SHARED on): the shared copy fails, then the bindings are hedged on BOX_TIMEOUT_MS', async () => {
    const s = setup(hang, later(200, page(doc('two'))), { BOX_SHARED: '1', BOX_SHARED_ORIGIN: 'https://box-edge.sourcelibrary.org' });
    const shared = vi.fn(async (input: Request | string | URL) => {
      const r = input instanceof Request ? input : new Request(String(input));
      if (r.url.startsWith('https://box-edge.sourcelibrary.org')) {
        s.asked.push('shared');
        throw new Error('ProxyError: destination_unavailable');
      }
      s.asked.push('vercel');
      return new Response('vercel page', { status: 200, headers: HTML });
    });
    const t0 = Date.now();
    const pending = handle(req('/book/x'), s.e, shared, null, null, async () => 0, () => 0).then(async (res) => ({ text: await res.text(), at: Date.now() - t0 }));
    await vi.advanceTimersByTimeAsync(6_000);
    const { text, at } = await pending;
    expect(text).toBe(doc('two'));
    expect(at).toBe(1_000); // hedge at 800 ms + box2's 200 ms; without it box1 would hold the reader 3 s
    expect(s.asked).toEqual(['shared', 'box1', 'box2']);
    expect(s.signals.box1?.aborted).toBe(true);
    const [p] = s.points;
    expect(p.blobs[1]).toBe('failover'); // the shared copy's failure, as before
    expect(p.blobs[5]).toBe('shared:proxy_destination_unavailable');
    expect(p.blobs.slice(10)).toEqual(['', 'second', 'box1']);
  });

  it('hedgeMsOf reads the var', () => {
    expect(hedgeMsOf({ HEDGE_MS: '800' } as Env)).toBe(800);
    expect(hedgeMsOf({ HEDGE_MS: '0' } as Env)).toBe(0);
    expect(hedgeMsOf({ HEDGE_MS: 'x' } as Env)).toBe(0);
    expect(hedgeMsOf({} as Env)).toBe(0);
  });
});

describe('the stop (web-origin-fallbacks.mjs) and hedged rows', () => {
  const row = (o: Record<string, unknown>) => ({
    outcome: 'box', reason: 'bucket', kind: 'page', box: 'web2', cache: 'bypass', errors: '', who: 'bot', asked: '', family: '', hedge: '', hedge_from: '',
    status: 200, percent: 100, bot_percent: 100, ...o, n: String(o.n),
  });
  it('a first box that only lost the hedge is not a failure; one that timed out during it still is', async () => {
    const { assess } = await import('../../scripts/audit/web-origin-fallbacks.mjs');
    const { badPairs } = await import('../../scripts/maintenance/web-origin-raise.mjs');
    const base = [row({ box: 'web2', n: 200 }), row({ box: 'web3', n: 200 })];
    const covered = assess([...base, row({ box: 'web3', hedge: 'second', hedge_from: 'web2', n: 20 }), row({ box: 'web2', hedge: 'first', hedge_from: 'web2', n: 5 })]);
    expect(covered.level).toBe('ok');
    expect(covered.boxes.web2.failed).toBe(0);
    expect(covered.hedges).toEqual({ first: 5, second: 20, none: 0 });
    expect(covered.summary).toContain('hedges: 25 fired, the second box won 20, the first 5, neither 0 (first box web2 ×25)');
    // The hedge line holds no failed/sent pair the raise would judge.
    expect(badPairs(covered.summary)).toEqual([]);
    const timedOut = assess([...base, row({ box: 'web3', reason: 'failover', errors: 'web2:timeout', hedge: 'second', n: 20 })]);
    expect(timedOut.boxes.web2.failed).toBe(20);
    expect(timedOut.level).toBe('fail');
  });
});
