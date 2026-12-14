/**
 * The outside watcher (v3 #2326, plan step 8): a Cloudflare Worker cron that pages ntfy when our boxes stop
 * reporting. Every alarm we have runs on `main` in Nuremberg; if Hetzner Germany goes away, or main's crons stop,
 * the alarm topic goes QUIET, not red, and nobody is told. This runs outside Hetzner and notices the silence.
 *
 * PRIOR ART: infrastructure/postgres-selfhost/alarms/pair-watch.sh pages when BOTH database boxes stop beating, but
 * it runs on main, so it dies with it; scripts/maintenance/machines-heartbeat.mjs writes each box's heartbeat to
 * MongoDB `ops_reports` (Falkenstein), which a Germany outage takes too. workers/web-origin and
 * workers/archived-fallback are the pattern for a Worker written against small local interfaces so vitest runs it.
 *
 * How it hears the boxes: machines-heartbeat.mjs (main every 5 min with --ssh, every job box every 10 min through
 * work-board-push.mjs) POSTs `/beat` with the names of the boxes it saw alive, carrying BEAT_TOKEN. A beat is
 * accepted only with that token. It opens nothing outside this Worker: a leak can hide a silence, read the beat
 * times, or send at most one drill page an hour.
 *
 * What pages (each once, then one low all-clear when it reports again; "an alarm pages once", #1654):
 *   - ALL: no box at all has reported for SILENT_MIN minutes (default 30);
 *   - each box in MUST_BEAT (default "main", where every alarm lives) silent for SILENT_MIN minutes.
 * Nothing pages before the first beat (not armed), so a fresh deploy is quiet until the boxes speak.
 *
 * The page goes to the alarm topic (NTFY_URL, with NTFY_TOKEN) at high priority: with every box silent this is the
 * database-down class of #1431 (the database boxes cannot be seen either). Topic address and both tokens are Worker
 * secrets, never in this repo.
 *
 * Endpoints (workers.dev only, all need `Authorization: Bearer <BEAT_TOKEN>`):
 *   POST /beat    {"boxes": ["main", "sl-pg-1", …]}  records now for each name
 *   GET  /status  the stored state and what a check would do now (read only)
 *   POST /drill   sends ONE page through the same evaluate() and send() as the cron, as if SILENT_MIN + 1 minutes had
 *                 passed since the newest beat, titled "TEST (on purpose)". At most one an hour; changes nothing else.
 *                 The positive control.
 * So the token also reads /status (box names, beat times) and can drill (one HIGH page an hour at most).
 */

export interface Env {
  WATCH: DurableObjectNamespaceLike;
  BEAT_TOKEN?: string;
  NTFY_URL?: string;
  NTFY_TOKEN?: string;
  SILENT_MIN?: string;
  MUST_BEAT?: string;
}

/** The slice of Cloudflare's Durable Object API this uses (kept local so vitest needs no Workers runtime). */
export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
}
export interface StorageLike {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface WatchState {
  beats: Record<string, number>; // box -> last beat, epoch ms
  paged: Record<string, number>; // alarm key ("all" or a box) -> when it paged
  last_check_at?: number;
}

export interface Config {
  silentMs: number;
  mustBeat: string[];
}

export interface Alarm {
  key: string;
  since: number; // the beat it has been silent since
}

export interface Verdict {
  fire: Alarm[]; // newly silent: page now
  clear: Alarm[]; // paged before, reporting again: all-clear now
  silent: Alarm[]; // every silent alarm, paged or not
}

export const BOX_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_BOXES = 60;

export function config(env: Pick<Env, 'SILENT_MIN' | 'MUST_BEAT'>): Config {
  const min = Number(env.SILENT_MIN ?? '30');
  return {
    silentMs: (Number.isFinite(min) && min >= 5 ? min : 30) * 60_000,
    mustBeat: (env.MUST_BEAT ?? 'main').split(',').map((s) => s.trim()).filter((s) => BOX_NAME.test(s)),
  };
}

export function emptyState(): WatchState {
  return { beats: {}, paged: {} };
}

/** Record a beat. Bad names are dropped; a box never seen before is refused once MAX_BOXES are known. */
export function recordBeat(state: WatchState, boxes: unknown, now: number): { state: WatchState; accepted: string[] } {
  const accepted: string[] = [];
  if (!Array.isArray(boxes)) return { state, accepted };
  const beats = { ...state.beats };
  for (const b of boxes) {
    if (typeof b !== 'string' || !BOX_NAME.test(b)) continue;
    if (!(b in beats) && Object.keys(beats).length >= MAX_BOXES) continue;
    beats[b] = now;
    accepted.push(b);
  }
  return { state: { ...state, beats }, accepted };
}

/** What the watch would do at `now`. Pure. */
export function evaluate(state: WatchState, now: number, cfg: Config): Verdict {
  const silent: Alarm[] = [];
  const times = Object.values(state.beats);
  if (times.length) {
    const newest = Math.max(...times);
    if (now - newest > cfg.silentMs) silent.push({ key: 'all', since: newest });
  }
  for (const b of cfg.mustBeat) {
    const t = state.beats[b];
    if (t != null && now - t > cfg.silentMs) silent.push({ key: b, since: t });
  }
  const silentKeys = new Set(silent.map((a) => a.key));
  const fire = silent.filter((a) => state.paged[a.key] == null);
  const clear = Object.keys(state.paged)
    .filter((k) => !silentKeys.has(k))
    .map((k) => ({ key: k, since: k === 'all' ? Math.max(0, ...times) : state.beats[k] ?? 0 }));
  return { fire, clear, silent };
}

/** The state after the pages and all-clears in `v` went out. */
export function afterSend(state: WatchState, v: Verdict, now: number): WatchState {
  const paged = { ...state.paged };
  for (const a of v.fire) paged[a.key] = now;
  for (const a of v.clear) delete paged[a.key];
  return { ...state, paged, last_check_at: now };
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + 'Z';

export interface Message {
  title: string;
  body: string;
  priority: 'high' | 'low';
  tags: string;
}

/** One message for everything that fires in one check (so "all" and "main" together are one page, not two). */
export function pageMessage(fire: Alarm[], state: WatchState, now: number, cfg: Config, test = false): Message {
  const min = (a: Alarm) => Math.round((now - a.since) / 60_000);
  const all = fire.find((a) => a.key === 'all');
  const boxes = fire.filter((a) => a.key !== 'all');
  const title = (test ? 'TEST (on purpose): ' : '') + (all
    ? `Outside watch: NO BOX has reported for ${min(all)} min`
    : `Outside watch: ${boxes.map((a) => a.key).join(', ')} silent for ${Math.min(...boxes.map(min))} min`);
  const last = Object.entries(state.beats).sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([b, t]) => `${b} ${iso(t)}`).join(', ');
  const body = [
    test ? 'A drill of the outside watcher (v3 #2326): nothing is down. This page went through the same check and send as a real one.' : '',
    all
      ? `No Source Library box has sent a heartbeat since ${iso(all.since)}. Every alarm runs on main, so the alarm topic going quiet is the only other sign. Hetzner Germany may be down, or the account locked.`
      : `main is where every cron and alarm runs; while it is silent nothing else will page.`,
    `Last beats: ${last || 'none'}.`,
    'Runbook: infrastructure/hetzner-down.md. Threshold ' + Math.round(cfg.silentMs / 60_000) + ' min.',
    '— src: outside-watch@cloudflare (workers/outside-watch)',
  ].filter(Boolean).join('\n');
  return { title, body, priority: 'high', tags: test ? 'test_tube,satellite' : 'rotating_light,satellite' };
}

export function clearMessage(clear: Alarm[]): Message {
  return {
    title: `Outside watch cleared: ${clear.map((a) => (a.key === 'all' ? 'boxes' : a.key)).join(', ')} reporting again`,
    body: `Beats arrive again (${clear.map((a) => `${a.key} since ${iso(a.since)}`).join(', ')}).\n— src: outside-watch@cloudflare (workers/outside-watch)`,
    priority: 'low',
    tags: 'white_check_mark',
  };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** POST one message to the alarm topic. Throws on a non-2xx so the state is not marked paged. */
export async function send(env: Pick<Env, 'NTFY_URL' | 'NTFY_TOKEN'>, m: Message, f: FetchLike = fetch): Promise<{ status: number; id?: string }> {
  if (!env.NTFY_URL) throw new Error('NTFY_URL secret not set');
  const headers: Record<string, string> = { Title: m.title, Priority: m.priority, Tags: m.tags };
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
  const r = await f(env.NTFY_URL, { method: 'POST', headers, body: m.body });
  const text = await r.text();
  if (!r.ok) throw new Error(`ntfy ${r.status}: ${text.slice(0, 200)}`);
  let id: string | undefined;
  try { id = JSON.parse(text).id; } catch { /* not JSON */ }
  return { status: r.status, id };
}

/** One check: evaluate, send, store. Used by the cron (through the object) and the tests. */
export async function check(storage: StorageLike, env: Env, now: number, f: FetchLike = fetch): Promise<Verdict> {
  const cfg = config(env);
  const state = (await storage.get<WatchState>('state')) ?? emptyState();
  const v = evaluate(state, now, cfg);
  if (v.fire.length) await send(env, pageMessage(v.fire, state, now, cfg), f);
  if (v.clear.length) await send(env, clearMessage(v.clear), f);
  // re-read: a beat can land while the send above awaits ntfy, and afterSend only touches `paged` and the clock
  const fresh = (await storage.get<WatchState>('state')) ?? state;
  await storage.put('state', afterSend(fresh, v, now));
  return v;
}

/** The drill: the page a real silence would send, with the clock moved past the threshold. Stores nothing. */
export const DRILL_GAP_MS = 60 * 60_000;
export async function drill(storage: StorageLike, env: Env, now: number, f: FetchLike = fetch) {
  const cfg = config(env);
  // at most one drill an hour: the token that beats can also drill, and each drill is a HIGH page
  const lastDrill = (await storage.get<number>('last_drill_at')) ?? 0;
  if (now - lastDrill < DRILL_GAP_MS) return { ok: false, error: `last drill ${iso(lastDrill)}: one an hour` };
  const state = (await storage.get<WatchState>('state')) ?? emptyState();
  const times = Object.values(state.beats);
  if (!times.length) return { ok: false, error: 'no beat recorded yet: nothing to drill against' };
  const later = Math.max(now, Math.max(...times) + cfg.silentMs + 60_000);
  const v = evaluate({ ...state, paged: {} }, later, cfg);
  if (!v.fire.length) return { ok: false, error: 'evaluate() found nothing silent at the drill time' };
  await storage.put('last_drill_at', now);
  const sent = await send(env, pageMessage(v.fire, state, later, cfg, true), f);
  return { ok: true, fired: v.fire.map((a) => a.key), ntfy: sent };
}

const json = (x: unknown, status = 200) => new Response(JSON.stringify(x, null, 1), { status, headers: { 'content-type': 'application/json' } });

export function authorized(req: Request, env: Pick<Env, 'BEAT_TOKEN'>): boolean {
  const want = env.BEAT_TOKEN;
  if (!want || want.length < 24) return false; // unconfigured: refuse everything
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (got.length !== want.length) return false;
  let d = 0;
  for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return d === 0;
}

/** The single Durable Object that holds the state (one instance, "fleet"); it is what serialises beats and checks. */
export class Watch {
  constructor(private ctx: { storage: StorageLike }, private env: Env) {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();
    const storage = this.ctx.storage;
    if (url.pathname === '/beat') {
      const body = (await req.json().catch(() => ({}))) as { boxes?: unknown };
      const cur = (await storage.get<WatchState>('state')) ?? emptyState();
      const { state, accepted } = recordBeat(cur, body.boxes, now);
      await storage.put('state', state);
      return json({ ok: true, accepted });
    }
    if (url.pathname === '/check') return json(await check(storage, this.env, now));
    if (url.pathname === '/drill') return json(await drill(storage, this.env, now));
    if (url.pathname === '/status') {
      const state = (await storage.get<WatchState>('state')) ?? emptyState();
      return json({ now: iso(now), state, would: evaluate(state, now, config(this.env)), config: config(this.env) });
    }
    return json({ error: 'not found' }, 404);
  }
}

const stub = (env: Env) => env.WATCH.get(env.WATCH.idFromName('fleet'));

export async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const route = `${req.method} ${url.pathname}`;
  if (!['POST /beat', 'GET /status', 'POST /drill'].includes(route)) return json({ error: 'not found' }, 404);
  if (!authorized(req, env)) return json({ error: 'unauthorized' }, 401);
  return stub(env).fetch(`https://watch${url.pathname}`, { method: 'POST', body: req.method === 'POST' ? await req.text() : undefined });
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
  async scheduled(_event: unknown, env: Env) {
    const r = await stub(env).fetch('https://watch/check', { method: 'POST' });
    if (!r.ok) throw new Error(`check ${r.status}: ${await r.text()}`);
  },
};
