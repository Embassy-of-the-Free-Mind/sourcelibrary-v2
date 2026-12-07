// PRIOR ART: scripts/lib/iiif-utils.mjs rateLimitedFetch/claimSlot — per-host pacing, but its state lives in ONE
//   process (two lanes on a box each get the full rate), and it retries a 429 four times; it now sends e-rara through
//   here. src/lib/outbound-fetch.ts — the app's identifying user agent, which carries a personal email address the
//   e-rara letter does not want. scripts/lib/host-breaker.mjs — per-process, half-opens after 10 minutes: scheduling,
//   not a promise to a library. scripts/lib/model-limits.mjs / lane-stop.mjs — stop files for lanes and quotas, not
//   for a host. The trial's preload (erara-guard.mjs, kept in job recut-trial-466-gex45's scratch folder) did these
//   things for one run; this is it, in the repo, for every caller.
/**
 * The one door to e-rara (v3#466).
 *
 * e-rara's robots.txt disallows automated access, one of our boxes has been answered 403 since late October, and the
 * letter asking e-rara's permission for a re-fetch promises four things. Every request this repo sends e-rara goes
 * through `eraraFetch`, which keeps them:
 *
 *   1. a user agent that names Source Library and a page on sourcelibrary.org (ERARA_USER_AGENT; no personal address);
 *   2. at most two request STARTS a second in total, across every process on the box: the last start is kept in a
 *      state file under the state directory, and a request is let through under a lock, at the moment it is sent, only
 *      550 ms or more after it, so two lanes and a re-cut running together share the budget, and a process that wakes
 *      late cannot send next to someone else's start (v3#515). 550 ms, not 500, so jitter on the way cannot put a third
 *      inside one of e-rara's seconds;
 *   3. no retry: a 403 or 429 is handed back to the caller as it came, and nothing in here asks again;
 *   4. a stop that LATCHES: two 403/429 answers in a row (counted across processes) write STOP.json with the time and
 *      the answers. From then on every caller is refused before any network call (EraraStoppedError) until the file is
 *      24 hours old or removed by hand. The process that writes it sends one ntfy page; nobody else does.
 *
 * And it counts: days/YYYY-MM-DD.json (UTC) holds the requests started that day, by caller and by status, so "how many
 * requests did we send e-rara today" has an answer: `node scripts/lib/erara-fetch.mjs status`.
 *
 * State directory: ERARA_FETCH_DIR, else /var/lib/sourcelibrary/erara-fetch when it can be created, else
 * ~/.sourcelibrary/erara-fetch. One directory a box: every process on it must resolve the same one.
 * Rate: ERARA_MAX_PER_SECOND may LOWER the two a second, never raise it.
 *
 * Clear a latched stop by hand: `node scripts/lib/erara-fetch.mjs clear --why="..."` (or rm STOP.json). Do it only once
 * the cause is known: the letter promises we stop, not that we pause.
 *
 * `fetchMindingErara(url, init)` is plain fetch for every other host; generic fetchers (archivers, the image-set gate,
 * fetch-stall-timeout.mjs) call it so an e-rara URL among other providers' URLs still goes through the door.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ntfyPost } from './ntfy-send.mjs';

/** The repo's one identity to other institutions (#7771, tests/unit/scripts-outbound-identity.test.ts), tagged with this door. */
export const ERARA_USER_AGENT = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org) erara-fetch';
export const ERARA_MAX_PER_SECOND = 2;
/** 403/429 answers in a row that latch the stop. */
export const ERARA_STOP_AFTER = 2;
export const ERARA_STOP_HOURS = 24;
const STOP_STATUSES = new Set([403, 429]);
const LOCK_STALE_MS = 10_000;
// Starts are spaced 10% wider than the rate: a start is when we send, not when e-rara sees it, and connection jitter of
// tens of ms (measured 80 ms here) would otherwise put three arrivals inside one of e-rara's seconds now and then.
const SPACING_MARGIN = 1.1;
/** How far short of its turn a waiter may wake and keep its place (see claimStart); well under one spacing, so no two tie. */
const WAKE_SLACK_MS = 100;
/** How often a waiter whose turn has come asks again while another start is between admission and send. */
const PENDING_POLL_MS = 5;
const DAYS_KEPT = 60;

/** Pure: is this URL on e-rara (www.e-rara.ch, e-rara.ch, any subdomain)? */
export function isEraraUrl(u) {
  let h;
  try { h = new URL(String(u)).hostname.toLowerCase(); } catch { return false; }
  return h === 'e-rara.ch' || h.endsWith('.e-rara.ch');
}

export class EraraStoppedError extends Error {
  constructor(stop) {
    super(`e-rara stop latched at ${stop?.at ?? '?'} (${(stop?.answers ?? []).map((a) => a.status).join(', ')}): no request is sent until ${stop?.until ?? '24 h later'} or the stop is cleared by hand (${stop?.file ?? 'STOP.json'}; v3#466)`);
    this.name = 'EraraStoppedError';
    this.code = 'ERARA_STOPPED';
    this.stop = stop;
  }
}
export const isEraraStopped = (e) => e?.code === 'ERARA_STOPPED';

let _dirMemo = null;
/** The box's state directory (see the header). */
export function eraraStateDir(env = process.env) {
  if (env.ERARA_FETCH_DIR) { fs.mkdirSync(env.ERARA_FETCH_DIR, { recursive: true }); return env.ERARA_FETCH_DIR; }
  if (_dirMemo) return _dirMemo;
  for (const d of ['/var/lib/sourcelibrary/erara-fetch', path.join(os.homedir(), '.sourcelibrary', 'erara-fetch'), path.join(os.tmpdir(), 'sourcelibrary-erara-fetch')]) {
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return (_dirMemo = d); } catch { /* next */ }
  }
  throw new Error('erara-fetch: no writable state directory (set ERARA_FETCH_DIR)');
}

/** The rate in force: ERARA_MAX_PER_SECOND lowers it, never raises it. */
export function eraraRate(env = process.env) {
  const r = Number(env.ERARA_MAX_PER_SECOND);
  return Number.isFinite(r) && r > 0 ? Math.min(ERARA_MAX_PER_SECOND, r) : ERARA_MAX_PER_SECOND;
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 1)); fs.renameSync(t, f); };

/** Run `fn` (synchronous) holding the directory's lock: mkdir is atomic, and a lock older than 10 s is a dead holder's. */
function withLock(dir, fn) {
  const lock = path.join(dir, 'lock');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      sleepSync(i < 50 ? 1 : 5);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayFile = (dir, ms) => path.join(dir, 'days', `${dayKey(ms)}.json`);
const emptyDay = (ms) => ({ date: dayKey(ms), started: 0, refused_by_stop: 0, by_caller: {}, by_status: {} });
function bumpDay(dir, ms, edit) {
  fs.mkdirSync(path.join(dir, 'days'), { recursive: true });
  const f = dayFile(dir, ms);
  const d = readJson(f, null) ?? emptyDay(ms);
  edit(d);
  writeJson(f, d);
}

/**
 * The latched stop, or null when there is none in force. A STOP.json that cannot be parsed counts as latched from its
 * mtime: an unreadable stop is still a stop.
 */
export function eraraStop({ dir = eraraStateDir(), now = Date.now() } = {}) {
  const file = path.join(dir, 'STOP.json');
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const s = readJson(file, null) ?? { at: new Date(st.mtimeMs).toISOString(), answers: [], unreadable: true };
  const at = Date.parse(s.at);
  const since = Number.isFinite(at) ? at : st.mtimeMs;
  if (now - since >= ERARA_STOP_HOURS * 3_600_000) return null;
  return { ...s, file, until: new Date(since + ERARA_STOP_HOURS * 3_600_000).toISOString() };
}

/** Throws EraraStoppedError while the stop is latched. For a caller about to start a run of e-rara work. */
export function assertEraraOpen(opts) {
  const s = eraraStop(opts);
  if (s) throw new EraraStoppedError(s);
}

const callerOf = () => (process.argv[1] ? path.basename(process.argv[1]) : 'node');

/**
 * Ask to start a request now. Returns { wait: 0, token } when the start is ADMITTED (send at once, then call
 * `startSent(dir, token)`), else { wait } — the ms to wait before asking again with `held` set. Throws EraraStoppedError
 * (before any start) when latched.
 *
 * state.json holds, under the lock: `last_start_ms`, the last start on the box; `pending`, a start admitted whose fetch
 * call has not been made yet; and `next_slot_ms`, the queue of reserved slots, which only keeps waiters in order. The
 * rule that keeps the promise: a start is admitted only when no other start is pending and at least one spacing (550 ms
 * at two a second) has passed since the last one, and that last one is timed AFTER its fetch call was made
 * (`startSent`), so the time recorded is never earlier than the request really left.
 *
 * Until v3#515 a slot was granted ahead of time and the request sent whenever its process got round to it. A process
 * that woke late (a busy event loop, a starved CPU), or stalled in this function's own file writes, sent next to the
 * following slot's request, so three starts fell inside one second although no two slots did.
 */
function claimStart(dir, caller, rate, held) {
  return withLock(dir, () => {
    const now = Date.now();
    const stop = eraraStop({ dir, now });
    if (stop) { bumpDay(dir, now, (d) => { d.refused_by_stop++; }); throw new EraraStoppedError(stop); }
    const sf = path.join(dir, 'state.json');
    const state = readJson(sf, {});
    const spacing = SPACING_MARGIN * 1000 / rate;
    const queue = Number(state.next_slot_ms) || 0;
    const earliest = (Number(state.last_start_ms) || 0) + spacing;
    // A start admitted but not yet sent holds everyone: its time is not known until it is sent. A dead process's
    // pending start lapses after LOCK_STALE_MS; last_start_ms already holds its admission time.
    const pending = state.pending && now - Number(state.pending.at) < LOCK_STALE_MS;
    // A waiter whose slot has come goes if the spacing holds; a newcomer goes only if nobody is queued ahead of it.
    if (!pending && now >= earliest && (held || now >= queue)) {
      const token = `${process.pid}-${now}-${Math.random().toString(36).slice(2, 8)}`;
      state.last_start_ms = now;
      state.pending = { token, at: now };
      state.next_slot_ms = Math.max(queue, now + spacing);
      writeJson(sf, state);
      bumpDay(dir, now, (d) => { d.started++; d.by_caller[caller] = (d.by_caller[caller] ?? 0) + 1; });
      return { wait: 0, token };
    }
    // A waiter that is a few ms early by this clock (Node's timers run off a cached loop time; the start before it is
    // timed after its send) keeps its place and waits out the difference. One displaced by a late start joins the back.
    if (held && pending) return { wait: PENDING_POLL_MS };
    if (held && earliest - now <= WAKE_SLACK_MS) return { wait: Math.max(1, earliest - now) };
    const slot = Math.max(now, queue, earliest);
    state.next_slot_ms = slot + spacing;
    writeJson(sf, state);
    return { wait: Math.max(1, slot - now) };
  });
}

/** The second half of a start: its fetch call has been made. Times the start from now, and lets the next one in. */
function startSent(dir, token) {
  withLock(dir, () => {
    const sf = path.join(dir, 'state.json');
    const state = readJson(sf, {});
    state.last_start_ms = Math.max(Number(state.last_start_ms) || 0, Date.now());
    if (state.pending?.token === token) delete state.pending;
    writeJson(sf, state);
  });
}

/** Record an answer; returns the stop it latched (this process wrote it), else null. */
function recordAnswer(dir, { status, url, caller }) {
  return withLock(dir, () => {
    const now = Date.now();
    bumpDay(dir, now, (d) => { d.by_status[status] = (d.by_status[status] ?? 0) + 1; });
    if (status === 'error') return null;       // no answer is not an answer: the streak stands
    const sf = path.join(dir, 'state.json');
    const state = readJson(sf, {});
    if (!STOP_STATUSES.has(status)) { if (state.streak?.length) { state.streak = []; writeJson(sf, state); } return null; }
    state.streak = [...(state.streak ?? []), { status, url: String(url), caller, at: new Date(now).toISOString(), host: os.hostname() }].slice(-ERARA_STOP_AFTER);
    let latched = null;
    if (state.streak.length >= ERARA_STOP_AFTER && !eraraStop({ dir, now })) {
      latched = { at: new Date(now).toISOString(), host: os.hostname(), caller, pid: process.pid, answers: state.streak, issue: 'v3#466', clear: `node scripts/lib/erara-fetch.mjs clear --why="..."  (or rm ${path.join(dir, 'STOP.json')})` };
      writeJson(path.join(dir, 'STOP.json'), latched);
      state.streak = [];
    }
    writeJson(sf, state);
    return latched;
  });
}

async function pageLatched(stop, notify) {
  const body = `e-rara answered ${stop.answers.map((a) => a.status).join(' then ')} (${stop.answers.at(-1)?.url ?? ''}). Every e-rara request from ${stop.host} is stopped for ${ERARA_STOP_HOURS} h or until cleared by hand: ${stop.clear}. The letter on v3#466 promises this stop.`;
  try {
    await (notify ?? ((b) => ntfyPost(null, { method: 'POST', headers: { Title: `e-rara stop latched on ${stop.host}`, Priority: 'high', Tags: 'no_entry' }, body: b, signal: AbortSignal.timeout(15_000) })))(body, stop);
  } catch { /* the stop file is the stop; a failed page must not turn into a failed request */ }
}

/**
 * fetch() for an e-rara URL, with the four promises kept (header). Returns the Response for every answer, including
 * 403/429 (no retry, ever); throws EraraStoppedError, before any network call, while the stop is latched.
 * @param {string|URL} url
 * @param {RequestInit} [init]
 * @param {{ caller?: string, fetchImpl?: typeof fetch, dir?: string, notify?: (body: string, stop: object) => Promise<void> }} [opts]
 */
export async function eraraFetch(url, init = {}, opts = {}) {
  const dir = opts.dir ?? eraraStateDir();
  const caller = opts.caller ?? callerOf();
  // Built before the start is admitted, so nothing slow (the first Headers loads undici) sits between admission and send.
  const headers = new Headers(init.headers);
  headers.set('User-Agent', ERARA_USER_AGENT);
  const rate = eraraRate();
  // Each ask re-reads the stop: a stop latched while this request waited holds it too, and it is not sent.
  let start = claimStart(dir, caller, rate, false);
  while (start.wait > 0) {
    await new Promise((r) => setTimeout(r, start.wait));
    start = claimStart(dir, caller, rate, true);
  }
  let res;
  try {
    // Sent in the same tick as the admission; the start is timed once the call is made, whatever it throws.
    let sending;
    try { sending = (opts.fetchImpl ?? fetch)(url, { ...init, headers }); } finally { startSent(dir, start.token); }
    res = await sending;
  } catch (e) {
    recordAnswer(dir, { status: 'error', url, caller });
    throw e;
  }
  const latched = recordAnswer(dir, { status: res.status, url, caller });
  if (latched) await pageLatched(latched, opts.notify);
  return res;
}

/** fetch() that sends an e-rara URL through `eraraFetch` and every other URL straight to fetch. */
export function fetchMindingErara(url, init = {}, opts = {}) {
  return isEraraUrl(url) ? eraraFetch(url, init, opts) : (opts.fetchImpl ?? fetch)(url, init);
}

/** Today's (or `date`'s) count, as kept in days/YYYY-MM-DD.json. */
export function eraraDay(date = dayKey(Date.now()), { dir = eraraStateDir() } = {}) {
  return readJson(path.join(dir, 'days', `${date}.json`), { date, started: 0, refused_by_stop: 0, by_caller: {}, by_status: {} });
}

/** Remove a latched stop by hand, leaving a line in cleared.jsonl. Returns the stop removed, or null. */
export function clearEraraStop({ why, dir = eraraStateDir() } = {}) {
  if (!why) throw new Error('clearEraraStop: say why (--why="...")');
  return withLock(dir, () => {
    const file = path.join(dir, 'STOP.json');
    if (!fs.existsSync(file)) return null;
    const s = readJson(file, { unreadable: true });
    fs.appendFileSync(path.join(dir, 'cleared.jsonl'), JSON.stringify({ cleared_at: new Date().toISOString(), why, stop: s }) + '\n');
    fs.rmSync(file);
    return s;
  });
}

/** Drop day files older than DAYS_KEPT. */
function pruneDays(dir) {
  const keep = dayKey(Date.now() - DAYS_KEPT * 86_400_000);
  for (const f of fs.readdirSync(path.join(dir, 'days'), { withFileTypes: true })) if (f.isFile() && f.name.slice(0, 10) < keep) fs.rmSync(path.join(dir, 'days', f.name), { force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2] ?? 'status';
  const dir = eraraStateDir();
  if (cmd === 'status') {
    const days = Number(process.argv.find((a) => a.startsWith('--days='))?.slice(7) ?? 7);
    console.log(`state: ${dir}   rate: ${eraraRate()} starts a second (box-wide)   user agent: ${ERARA_USER_AGENT}`);
    const stop = eraraStop({ dir });
    console.log(stop ? `STOP LATCHED at ${stop.at} until ${stop.until}: ${stop.answers.map((a) => `${a.status} ${a.url}`).join('; ')}\n  clear: ${stop.clear ?? `rm ${stop.file}`}` : 'stop: none in force');
    for (let i = days - 1; i >= 0; i--) {
      const d = eraraDay(dayKey(Date.now() - i * 86_400_000), { dir });
      console.log(`${d.date}  ${String(d.started).padStart(7)} started  ${d.refused_by_stop ? `${d.refused_by_stop} refused by the stop  ` : ''}${JSON.stringify(d.by_status)}  ${JSON.stringify(d.by_caller)}`);
    }
  } else if (cmd === 'clear') {
    const why = process.argv.find((a) => a.startsWith('--why='))?.slice(6);
    const s = clearEraraStop({ why, dir });
    console.log(s ? `cleared the stop of ${s.at} (logged in ${path.join(dir, 'cleared.jsonl')})` : 'no stop file');
  } else if (cmd === 'prune') {
    pruneDays(dir);
  } else {
    console.error('usage: node scripts/lib/erara-fetch.mjs status [--days=N] | clear --why="..." | prune');
    process.exit(2);
  }
}
