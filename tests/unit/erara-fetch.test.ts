/**
 * The one door to e-rara (scripts/lib/erara-fetch.mjs, v3#466). The letter drafted on v3#466 promises e-rara at most two
 * requests a second, a user agent that names us, and an immediate stop on 403 or 429. These tests hold the helper to
 * each promise against a real local server: pacing is measured across two separate PROCESSES sharing one state
 * directory, because a per-process limiter (iiif-utils.mjs claimSlot) is exactly what let two lanes double the rate.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
// @ts-ignore -- plain .mjs
import { eraraFetch, fetchMindingErara, isEraraUrl, eraraStop, eraraDay, clearEraraStop, eraraRate, assertEraraOpen, isEraraStopped, ERARA_USER_AGENT, ERARA_STOP_HOURS } from '../../scripts/lib/erara-fetch.mjs';
// @ts-ignore -- plain .mjs
import { rateLimitedFetch } from '../../scripts/lib/iiif-utils.mjs';

const MODULE = path.resolve('scripts/lib/erara-fetch.mjs');
let server: http.Server;
let base: string;
let arrivals: { path: string; at: number; ua: string }[] = [];
let answer: (p: string) => number = () => 200;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    arrivals.push({ path: req.url || '/', at: Date.now(), ua: String(req.headers['user-agent']) });
    // One connection a request. On the CI runners a child died on `SocketError: other side closed` (v3#515): a send on
    // a kept-alive socket the server was closing. That is the pool's race, not the door's, and a dead child's sibling
    // then sent into the next test. No reuse, no stale socket.
    res.setHeader('Connection', 'close');
    res.statusCode = answer(req.url || '/');
    res.end('x');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erara-fetch-test-'));
  arrivals = [];
  answer = () => 200;
});

describe('who we are and where we are going', () => {
  it('knows e-rara by host, not by a substring', () => {
    expect(isEraraUrl('https://www.e-rara.ch/i3f/v21/123/full/400,/0/default.jpg')).toBe(true);
    expect(isEraraUrl('https://e-rara.ch/oai')).toBe(true);
    expect(isEraraUrl('https://images.sourcelibrary.org/archived/x/https://www.e-rara.ch/1.jpg')).toBe(false);
    expect(isEraraUrl('not a url')).toBe(false);
  });
  it('sends the repo\'s one Source Library identity (#7771), replacing the caller\'s', async () => {
    await eraraFetch(`${base}/ua`, { headers: { 'User-Agent': 'something-else' } }, { dir, caller: 't' });
    expect(arrivals[0].ua).toBe(ERARA_USER_AGENT);
    expect(ERARA_USER_AGENT).toMatch(/SourceLibrary/);
    expect(ERARA_USER_AGENT.startsWith('SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org)')).toBe(true);
  });
  it('a rate from the environment can lower the two a second, never raise it', () => {
    expect(eraraRate({})).toBe(2);
    expect(eraraRate({ ERARA_MAX_PER_SECOND: '1' })).toBe(1);
    expect(eraraRate({ ERARA_MAX_PER_SECOND: '10' })).toBe(2);
    expect(eraraRate({ ERARA_MAX_PER_SECOND: 'x' })).toBe(2);
  });
  it('sends every other host straight through, unpaced and uncounted', async () => {
    await fetchMindingErara(`${base}/other`, {}, {});
    expect(arrivals).toHaveLength(1);
    expect(arrivals[0].ua).not.toBe(ERARA_USER_AGENT);
  });
});

/**
 * The pacing promise is about STARTS: when each request is handed to fetch. These tests record that moment in the sending
 * process (a fetchImpl that notes Date.now() and passes the call on), so they measure what the door let through, not when
 * a loaded runner's test server got round to reading a socket (v3#515: arrival gaps of 122-766 ms on CI were the server's
 * and the children's scheduling, AND a real leak, below). The rule checked is the promise itself: no three starts inside
 * one second, so every start is 1,000 ms or more after the one two before it. The door spaces them 1,100 ms; the 100 ms
 * between is what an OS could take between admission and the fetch call in the same tick.
 */
const noThreeInASecond = (at: number[]) => {
  const s = [...at].sort((a, b) => a - b);
  return s.slice(2).map((t, i) => t - s[i]).filter((gap) => gap < 1000);
};

describe('two request starts a second across processes', () => {
  // Each child prints the times it handed requests to fetch.
  const child = (caller: string, n: number) => new Promise<number[]>((resolve, reject) => {
    const code = `const { eraraFetch } = await import(${JSON.stringify(MODULE)}); const sent = []; const fetchImpl = (u, i) => { sent.push(Date.now()); return fetch(u, i); }; for (let i = 0; i < ${n}; i++) await eraraFetch(${JSON.stringify(base)} + '/p/${caller}/' + i, {}, { caller: '${caller}', fetchImpl }); process.stdout.write(JSON.stringify(sent));`;
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ERARA_FETCH_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => (c === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child ${caller} exited ${c}: ${err}`))));
  });

  it('two processes sending together share one budget of two a second, and the day count has both', async () => {
    // allSettled: a child that dies must not leave its sibling sending into the next test.
    const done = await Promise.allSettled([child('lane-a', 5), child('recut-b', 5)]);
    for (const d of done) if (d.status === 'rejected') throw d.reason;
    const sent = done.flatMap((d) => (d.status === 'fulfilled' ? d.value : []));
    expect(sent).toHaveLength(10);
    expect(noThreeInASecond(sent)).toEqual([]);
    expect(arrivals).toHaveLength(10);
    // Both processes did send: neither starved the other.
    expect(new Set(arrivals.map((a) => a.path.split('/')[2]))).toEqual(new Set(['lane-a', 'recut-b']));
    const day = eraraDay(undefined, { dir });
    expect(day.started).toBe(10);
    expect(day.by_caller).toEqual({ 'lane-a': 5, 'recut-b': 5 });
    expect(day.by_status).toEqual({ 200: 10 });
  }, 30_000);

  it('a request that wakes late for its slot is not sent next to the following one', async () => {
    // Four requests at once: a goes now, b, c and d wait for slots 550 ms apart. Then the event loop stalls for 1.6 s, as
    // a busy worker or a starved runner stalls it, so b and c both wake late, in the same tick. Until v3#515 the door
    // had granted their slots ahead and sent both on waking: a, then b, c and d inside 50 ms.
    // The stall is simulated, not waited for (v3#893): the test owns the clock and the timer queue, so which timers are
    // due together is decided here, not by how loaded the runner is. A real 1.6 s busy loop with real timers let a slow
    // runner's own jitter reorder b and c (CI saw a, c instead of a, b).
    let clock = Date.now();
    const timers: { at: number; fn: () => void }[] = [];
    const realNow = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => { timers.push({ at: clock + ms, fn }); return 0; });
    const flush = () => new Promise<void>((r) => setImmediate(r));   // setImmediate is not stubbed
    try {
      const sent: { u: string; at: number }[] = [];
      const fetchImpl = async (u: string) => { sent.push({ u: String(u), at: Date.now() }); return new Response('x'); };
      const t0 = clock;
      let finished = false;
      const all = Promise.all(['a', 'b', 'c', 'd'].map((p) => eraraFetch(`https://www.e-rara.ch/${p}`, {}, { dir, caller: 't', fetchImpl }))).then(() => { finished = true; });
      await flush();
      expect(sent.map((s) => s.u.slice(-1))).toEqual(['a']);   // only a was let in; b, c and d hold slots
      clock += 1600;                                           // the stall: every timer so far is overdue at once
      while (!finished) {
        timers.sort((x, y) => x.at - y.at);
        const next = timers.shift();
        if (!next) throw new Error('requests are waiting but no timer is set');
        clock = Math.max(clock, next.at);                      // an overdue timer fires at the stalled "now"
        next.fn();
        await flush();
      }
      await all;
      expect(sent.map((s) => s.u.slice(-1)).slice(0, 2)).toEqual(['a', 'b']);
      expect(sent.map((s) => s.u.slice(-1)).sort()).toEqual(['a', 'b', 'c', 'd']);
      expect(sent[1].at - t0).toBeGreaterThanOrEqual(1600);   // b really did wake late (else this test shows nothing)
      expect(noThreeInASecond(sent.map((s) => s.at))).toEqual([]);
      for (let i = 1; i < sent.length; i++) expect(sent[i].at - sent[i - 1].at).toBeGreaterThanOrEqual(500);
      expect(eraraDay(undefined, { dir }).started).toBe(4);
    } finally {
      vi.unstubAllGlobals();
      realNow.mockRestore();
    }
  }, 30_000);

  it('a start held up between being let in and being sent is timed from when it went', async () => {
    // a is let in at once, then its process stalls 700 ms before the request goes (on CI a child stalled ~280 ms in the
    // door's own file writes, v3#515). Timed from its admission, a would leave b free to go beside it.
    const sent: { u: string; at: number }[] = [];
    const fetchImpl = async (u: string) => {
      if (u.endsWith('/a')) { const t = Date.now(); while (Date.now() - t < 700) { /* stalled */ } }
      sent.push({ u: String(u), at: Date.now() });
      return new Response('x');
    };
    await Promise.all(['a', 'b', 'c'].map((p) => eraraFetch(`https://www.e-rara.ch/${p}`, {}, { dir, caller: 't', fetchImpl })));
    expect(sent.map((s) => s.u.slice(-1)).sort()).toEqual(['a', 'b', 'c']);
    const at = sent.map((s) => s.at).sort((x, y) => x - y);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(500);
  }, 30_000);
});

describe('403 and 429: never retried, and two in a row latch the stop', () => {
  it('hands a 429 back as it came, after one request', async () => {
    answer = () => 429;
    const res = await eraraFetch(`${base}/one`, {}, { dir, caller: 't', notify: async () => {} });
    expect(res.status).toBe(429);
    expect(arrivals).toHaveLength(1);
    expect(eraraStop({ dir })).toBeNull();     // one is not two
  });

  it('latches on the second, pages once, and refuses every later call without a request', async () => {
    answer = () => 403;
    const pages: string[] = [];
    const notify = async (body: string) => { pages.push(body); };
    await eraraFetch(`${base}/a`, {}, { dir, caller: 't', notify });
    await eraraFetch(`${base}/b`, {}, { dir, caller: 't', notify });
    const stop = eraraStop({ dir });
    expect(stop).not.toBeNull();
    expect(stop.answers.map((a: any) => a.status)).toEqual([403, 403]);
    expect(stop.answers[1].url).toBe(`${base}/b`);
    expect(Date.parse(stop.until) - Date.parse(stop.at)).toBe(ERARA_STOP_HOURS * 3_600_000);
    expect(pages).toHaveLength(1);

    let thrown: any = null;
    try { await eraraFetch(`${base}/c`, {}, { dir, caller: 't', notify }); } catch (e) { thrown = e; }
    expect(isEraraStopped(thrown)).toBe(true);
    expect(() => assertEraraOpen({ dir })).toThrow(/stop latched/);
    expect(arrivals).toHaveLength(2);          // the third call never left the box
    expect(pages).toHaveLength(1);             // and paged nobody
    expect(eraraDay(undefined, { dir }).refused_by_stop).toBe(1);
  });

  it('a request waiting for its slot when the stop latches is not sent', async () => {
    // The 403s come from a fetchImpl, not the local server: whether b's answer is back before c's slot must not hang on
    // how fast a loaded runner's server answers (v3#515 saw ['/a', '/c'] on CI).
    const sent: string[] = [];
    const fetchImpl = async (u: string) => { sent.push(new URL(u).pathname); return new Response('no', { status: 403 }); };
    const notify = async () => {};
    const calls = ['a', 'b', 'c'].map((p) => eraraFetch(`${base}/${p}`, {}, { dir, caller: 't', notify, fetchImpl }).then(() => null, (e) => e));
    const out = await Promise.all(calls);
    expect(sent).toEqual(['/a', '/b']);
    expect(isEraraStopped(out[2])).toBe(true);
    expect(eraraDay(undefined, { dir }).refused_by_stop).toBe(1);
  });

  it('a 403 then a 429 is two in a row', async () => {
    let n = 0;
    answer = () => (n++ === 0 ? 403 : 429);
    await eraraFetch(`${base}/a`, {}, { dir, notify: async () => {} });
    await eraraFetch(`${base}/b`, {}, { dir, notify: async () => {} });
    expect(eraraStop({ dir })?.answers.map((a: any) => a.status)).toEqual([403, 429]);
  });

  it('an answer in between breaks the streak; a dropped connection does not', async () => {
    const seq = [403, 200, 403];
    answer = () => seq.shift() ?? 200;
    for (const p of ['a', 'b', 'c']) await eraraFetch(`${base}/${p}`, {}, { dir, notify: async () => {} });
    expect(eraraStop({ dir })).toBeNull();
    // c's 403 stands; a network failure is no answer, so the next 403 is the second in a row.
    await expect(eraraFetch('http://127.0.0.1:1/refused', {}, { dir, notify: async () => {} })).rejects.toThrow();
    answer = () => 403;
    await eraraFetch(`${base}/d`, {}, { dir, notify: async () => {} });
    expect(eraraStop({ dir })).not.toBeNull();
  });

  it('rateLimitedFetch does not retry an e-rara 429 (it retries other hosts\' 429s)', async () => {
    process.env.ERARA_FETCH_DIR = dir;
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => { calls.push(String(u)); return new Response('slow down', { status: 429 }); });
    try {
      await expect(rateLimitedFetch('https://www.e-rara.ch/i3f/v21/1/full/full/0/default.jpg', { retries: 3 })).rejects.toThrow(/HTTP 429/);
      expect(calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.ERARA_FETCH_DIR;
    }
  }, 30_000);

  it('rateLimitedFetch gives up at once on a latched stop instead of retrying into it', async () => {
    fs.writeFileSync(path.join(dir, 'STOP.json'), JSON.stringify({ at: new Date().toISOString(), answers: [{ status: 403 }, { status: 403 }] }));
    process.env.ERARA_FETCH_DIR = dir;
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => { calls.push(String(u)); return new Response('ok'); });
    // Fake time, so "at once" is not a wall-clock bound a loaded runner can overrun (v3#893: CI measured 1,473 ms
    // against a 1,200 ms limit). The one wait allowed is the per-process slot, at most 500 ms at two a second. Past it
    // the call must have ended: a retry would still be sitting in its 500 ms backoff, and this clock would show it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let settled = false;
      const outcome = rateLimitedFetch('https://www.e-rara.ch/i3f/v21/2/info.json', { retries: 3 })
        .then(() => null, (e: Error) => e)
        .then((e: Error | null) => { settled = true; return e; });
      await vi.advanceTimersByTimeAsync(500);
      expect(settled).toBe(true);
      expect((await outcome)?.message).toMatch(/stop latched/);
      expect(calls).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);   // no backoff left waiting
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      delete process.env.ERARA_FETCH_DIR;
    }
  });
});

describe('the stop lifts after 24 hours, or by hand', () => {
  const write = (at: number) => fs.writeFileSync(path.join(dir, 'STOP.json'), JSON.stringify({ at: new Date(at).toISOString(), answers: [{ status: 429 }, { status: 429 }] }));
  it('holds at 23 hours and lifts at 24', async () => {
    write(Date.now() - 23 * 3_600_000);
    expect(eraraStop({ dir })).not.toBeNull();
    await expect(eraraFetch(`${base}/x`, {}, { dir })).rejects.toThrow(/stop latched/);
    write(Date.now() - 24 * 3_600_000 - 1000);
    expect(eraraStop({ dir })).toBeNull();
    const res = await eraraFetch(`${base}/x`, {}, { dir });
    expect(res.status).toBe(200);
  });
  it('an unreadable stop file still stops (counted from its mtime)', () => {
    fs.writeFileSync(path.join(dir, 'STOP.json'), '{ half written');
    expect(eraraStop({ dir })).not.toBeNull();
  });
  it('clearing by hand needs a reason and leaves a line', () => {
    write(Date.now());
    expect(() => clearEraraStop({ dir })).toThrow(/why/);
    clearEraraStop({ dir, why: 'test: e-rara answered the letter' });
    expect(eraraStop({ dir })).toBeNull();
    const log = fs.readFileSync(path.join(dir, 'cleared.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0].why).toMatch(/letter/);
  });
});
