/**
 * The outside watcher (v3 #2326 step 8): pages once when no box, or main, has beaten for 30 minutes; one all-clear
 * when it comes back; quiet before the first beat; refuses beats without the token; the drill pages through the
 * same evaluate() and send() and stores nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  authorized,
  check,
  config,
  drill,
  emptyState,
  evaluate,
  handle,
  recordBeat,
  type Env,
  type FetchLike,
  type StorageLike,
  type WatchState,
} from '../../workers/outside-watch/src/index';

const MIN = 60_000;
const T0 = Date.parse('2026-12-13T12:00:00Z');
const TOKEN = 'x'.repeat(32);
const cfg = config({});

function mem(state?: WatchState): StorageLike & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(state ? [['state', state]] : []);
  return {
    data,
    async get<T>(k: string) { return data.get(k) as T | undefined; },
    async put<T>(k: string, v: T) { data.set(k, v); },
  };
}

function ntfy() {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const f: FetchLike = async (url, init) => {
    sent.push({ url, headers: init?.headers as Record<string, string>, body: String(init?.body) });
    return new Response(JSON.stringify({ id: `m${sent.length}` }), { status: 200 });
  };
  return { sent, f };
}

const env = (over: Partial<Env> = {}): Env => ({
  WATCH: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('{}') }) },
  BEAT_TOKEN: TOKEN, NTFY_URL: 'https://ntfy.example.test/topic', NTFY_TOKEN: 'tk', ...over,
});

describe('config', () => {
  it('defaults to 30 min and main', () => {
    expect(cfg).toEqual({ silentMs: 30 * MIN, mustBeat: ['main'] });
  });
  it('refuses a threshold under 5 min and bad names', () => {
    expect(config({ SILENT_MIN: '1', MUST_BEAT: 'main, Bad Name ,gex45' })).toEqual({ silentMs: 30 * MIN, mustBeat: ['main', 'gex45'] });
  });
});

describe('recordBeat', () => {
  it('keeps valid names and drops the rest', () => {
    const { state, accepted } = recordBeat(emptyState(), ['main', 'sl-pg-1', '../x', 7, 'A'], T0);
    expect(accepted).toEqual(['main', 'sl-pg-1']);
    expect(state.beats).toEqual({ main: T0, 'sl-pg-1': T0 });
  });
  it('ignores a body that is not a list', () => {
    expect(recordBeat(emptyState(), 'main', T0).accepted).toEqual([]);
  });
});

describe('evaluate', () => {
  const beaten = (t: number, boxes = ['main', 'gex45']): WatchState => recordBeat(emptyState(), boxes, t).state;

  it('is quiet before the first beat (not armed)', () => {
    expect(evaluate(emptyState(), T0 + 999 * MIN, cfg).silent).toEqual([]);
  });
  it('is quiet at exactly the threshold and fires just past it', () => {
    expect(evaluate(beaten(T0), T0 + 30 * MIN, cfg).fire).toEqual([]);
    expect(evaluate(beaten(T0), T0 + 30 * MIN + 1, cfg).fire.map((a) => a.key)).toEqual(['all', 'main']);
  });
  it('main silent while another box beats: fires main only', () => {
    const s = recordBeat(beaten(T0), ['gex45'], T0 + 25 * MIN).state;
    expect(evaluate(s, T0 + 40 * MIN, cfg).fire.map((a) => a.key)).toEqual(['main']);
  });
  it('does not fire again once paged, and clears when beats return', () => {
    const s: WatchState = { ...beaten(T0), paged: { all: T0 + 31 * MIN, main: T0 + 31 * MIN } };
    expect(evaluate(s, T0 + 60 * MIN, cfg).fire).toEqual([]);
    const back = recordBeat(s, ['main'], T0 + 61 * MIN).state;
    expect(evaluate(back, T0 + 62 * MIN, cfg).clear.map((a) => a.key).sort()).toEqual(['all', 'main']);
  });
});

describe('check (the cron path)', () => {
  it('sends one high page for all + main, then nothing, then one low all-clear', async () => {
    const st = mem(recordBeat(emptyState(), ['main', 'sl-pg-1'], T0).state);
    const { sent, f } = ntfy();
    await check(st, env(), T0 + 31 * MIN, f);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://ntfy.example.test/topic');
    expect(sent[0].headers.Priority).toBe('high');
    expect(sent[0].headers.Authorization).toBe('Bearer tk');
    expect(sent[0].headers.Title).toBe('Outside watch: NO BOX has reported for 31 min');
    expect(sent[0].body).toContain('infrastructure/hetzner-down.md');

    await check(st, env(), T0 + 36 * MIN, f);
    expect(sent).toHaveLength(1);

    const s = st.data.get('state') as WatchState;
    st.data.set('state', recordBeat(s, ['main'], T0 + 40 * MIN).state);
    await check(st, env(), T0 + 41 * MIN, f);
    expect(sent).toHaveLength(2);
    expect(sent[1].headers.Priority).toBe('low');
    expect((st.data.get('state') as WatchState).paged).toEqual({});
  });

  it('a beat that lands while the page is being sent is kept', async () => {
    const st = mem(recordBeat(emptyState(), ['main'], T0).state);
    const f: FetchLike = async () => {
      st.data.set('state', recordBeat(st.data.get('state') as WatchState, ['gex45'], T0 + 31 * MIN).state);
      return new Response('{"id":"x"}');
    };
    await check(st, env(), T0 + 31 * MIN, f);
    const s = st.data.get('state') as WatchState;
    expect(s.beats.gex45).toBe(T0 + 31 * MIN);
    expect(Object.keys(s.paged).sort()).toEqual(['all', 'main']);
  });

  it('a failed send leaves the alarm unpaged, so the next run tries again', async () => {
    const st = mem(recordBeat(emptyState(), ['main'], T0).state);
    const bad: FetchLike = async () => new Response('limit', { status: 429 });
    await expect(check(st, env(), T0 + 31 * MIN, bad)).rejects.toThrow('ntfy 429');
    expect((st.data.get('state') as WatchState).paged).toEqual({});
  });

  it('refuses to run without the topic', async () => {
    const st = mem(recordBeat(emptyState(), ['main'], T0).state);
    await expect(check(st, env({ NTFY_URL: undefined }), T0 + 31 * MIN, ntfy().f)).rejects.toThrow('NTFY_URL');
  });
});

describe('drill', () => {
  it('sends one TEST page through the same path and stores nothing', async () => {
    const before = recordBeat(emptyState(), ['main'], T0).state;
    const st = mem(before);
    const { sent, f } = ntfy();
    const r = await drill(st, env(), T0 + MIN, f);
    expect(r).toMatchObject({ ok: true, fired: ['all', 'main'], ntfy: { status: 200, id: 'm1' } });
    expect(sent[0].headers.Title).toMatch(/^TEST \(on purpose\): Outside watch: NO BOX/);
    expect(st.data.get('state')).toBe(before);
    expect(await drill(st, env(), T0 + 30 * MIN, f)).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
    expect(await drill(st, env(), T0 + 62 * MIN, f)).toMatchObject({ ok: true });
  });
  it('says so when there is nothing to drill against', async () => {
    expect(await drill(mem(), env(), T0, ntfy().f)).toMatchObject({ ok: false });
  });
});

describe('handle', () => {
  const req = (method: string, path: string, auth?: string) =>
    new Request(`https://w.example.test${path}`, { method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: method === 'POST' ? '{"boxes":["main"]}' : undefined });

  it('refuses a beat without the token, or with a wrong one', async () => {
    expect((await handle(req('POST', '/beat'), env())).status).toBe(401);
    expect((await handle(req('POST', '/beat', 'y'.repeat(32)), env())).status).toBe(401);
  });
  it('refuses everything when the token is unset or short', () => {
    expect(authorized(req('POST', '/beat', ''), env({ BEAT_TOKEN: undefined }))).toBe(false);
    expect(authorized(req('POST', '/beat', 'short'), env({ BEAT_TOKEN: 'short' }))).toBe(false);
  });
  it('404s anything else, before auth', async () => {
    expect((await handle(req('GET', '/beat', TOKEN), env())).status).toBe(404);
    expect((await handle(req('POST', '/check', TOKEN), env())).status).toBe(404);
  });
  it('passes an authorised beat to the object', async () => {
    let got = '';
    const e = env({ WATCH: { idFromName: () => 'id', get: () => ({ fetch: async (u: string, i?: RequestInit) => { got = `${u} ${i?.body}`; return new Response('{"ok":true}'); } }) } });
    expect((await handle(req('POST', '/beat', TOKEN), e)).status).toBe(200);
    expect(got).toBe('https://watch/beat {"boxes":["main"]}');
  });
});
