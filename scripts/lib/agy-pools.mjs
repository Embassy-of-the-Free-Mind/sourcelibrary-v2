// PRIOR ART: scripts/batch/siku-translate-lane.mjs — the pool reader and picker this is moved out of, unchanged in
// behaviour (#5600), so cli-ocr-lane.mjs correct (#7263) can choose a pool the same way instead of writing a second
// picker. scripts/workers/agy-guard.sh — AGY_HOME itself (second login, per-account stop files, allowed-model).
// scripts/lib/lane-quota.mjs — the CLAUDE account's weekly gate (climits percent); it does not read agy pools, so the
// agy weekly reserve (#7911) lives here, beside the pool reader.
/**
 * agy-pools — which agy login (pool) a lane spends, read from the pool itself (#5600, #7263).
 *
 * A box can carry more than one agy login: the default HOME and each AGY_HOME in POOL_HOMES. Every Gemini model of a
 * login draws one weekly pool and one 5-hour bucket. `agy -p /quota --output-format json` reads both (0 tokens).
 *
 * BUSY. A non-default pool that another process is using (AGY_HOME in its environment) is "busy": a measurement job
 * may own it. A lane that only SHARES a pool marks its own process and children AGY_POOL_SHARED=1 (agyEnv), and is
 * not counted, so two lanes on one pool do not push each other off it. SIKU_LANE_CHILD=1 is the Siku lane's older mark.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dropAgyStopsFromBeforeThisWeek } from './model-limits.mjs';
import { engineUnavailable } from './engines.mjs';

/**
 * Other agy logins this box may carry (scripts/workers/agy-guard.sh AGY_HOME, #7517). The default login is
 * dereklomasme@ since 2026-12-02; /root/.agy-derek is dereklomas@ (Derek's personal account), capped by its
 * weekly-floor file to the top half of its week (see weeklyFloor).
 */
export const POOL_HOMES = Object.freeze(['/root/.agy-james', '/root/.agy-milo', '/root/.agy-derek']);
/** Env marks of lanes that share a pool rather than own it (see BUSY). */
export const SHARED_MARKS = Object.freeze(['AGY_POOL_SHARED=1', 'SIKU_LANE_CHILD=1']);

/** Gemini buckets of `agy -p /quota --output-format json` stdout: [{ id, window, remaining_fraction, reset_time }], or null. */
export function quotaBuckets(stdout) {
  let j;
  try { j = JSON.parse(String(stdout).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return null; }
  const groups = j?.command?.data?.groups;
  if (j?.status !== 'SUCCESS' || !Array.isArray(groups)) return null;
  return groups.filter((x) => /gemini/i.test(x.name || '')).flatMap((g) => g.buckets || []);
}

/** `agy -p /quota --output-format json` stdout → { weekly, weeklyReset, fiveHour, fiveHourReset } (fractions), or null. */
export function parseQuota(stdout) {
  const buckets = quotaBuckets(stdout);
  const b = (w) => buckets?.find((x) => x.window === w);
  const wk = b('weekly');
  if (!wk || typeof wk.remaining_fraction !== 'number') return null;
  return { weekly: wk.remaining_fraction, weeklyReset: wk.reset_time ?? null, fiveHour: b('5h')?.remaining_fraction ?? null, fiveHourReset: b('5h')?.reset_time ?? null, claude: claudeQuota(stdout) };
}

/**
 * The same reply's "Claude and GPT models" group, a separate pool per login: { weekly, weeklyReset, fiveHour,
 * fiveHourReset } or null. Read for display (/admin/pipeline/now, climits); lanes spend it only through agyClaudeGate
 * (scripts/lib/agy-cli.mjs, #7545).
 */
export function claudeQuota(stdout) {
  let j;
  try { j = JSON.parse(String(stdout).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return null; }
  const g = j?.status === 'SUCCESS' ? j?.command?.data?.groups?.find?.((x) => /claude/i.test(x.name || '')) : null;
  const b = (w) => g?.buckets?.find((x) => x.window === w);
  if (typeof b('weekly')?.remaining_fraction !== 'number') return null;
  const f = (x) => (typeof x?.remaining_fraction === 'number' ? x.remaining_fraction : null);
  return { weekly: f(b('weekly')), weeklyReset: b('weekly')?.reset_time ?? null, fiveHour: f(b('5h')), fiveHourReset: b('5h')?.reset_time ?? null };
}

/** The env a child runs agy in: AGY_HOME set for a second login, removed for the default one; marked as sharing. */
export function agyEnv(home, base = process.env, extra = {}) {
  const env = { ...base, AGY_POOL_SHARED: '1', ...extra };
  if (home) env.AGY_HOME = home; else delete env.AGY_HOME;
  return env;
}

/** Is another process using this AGY_HOME without a shared mark (e.g. a measurement job)? Returns its pid or null. */
export function homeBusy(home) {
  for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
    if (Number(pid) === process.pid) continue;
    let env;
    try { env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); } catch { continue; }
    if (!env.includes(`AGY_HOME=${home}`)) continue;
    if (SHARED_MARKS.some((m) => env.includes(m))) continue;
    return Number(pid);
  }
  return null;
}

/** Raw `agy -p /quota` stdout for a pool (null home = default login), or '' when the call failed. */
export function readQuotaStdout(home, { model = null, env = {} } = {}) {
  // #2182: no /quota read into an engine infrastructure/engines.json marks unavailable; the pool reads as unread
  if (engineUnavailable('meter:agy')) return '';
  const r = spawnSync('agy', ['-p', '/quota', '--output-format', 'json', ...(model ? ['--model', model] : [])],
    { encoding: 'utf8', env: agyEnv(home, process.env, env), timeout: 120e3, cwd: os.tmpdir() });
  if (quotaError(`${r.stdout || ''}\n${r.stderr || ''}`) === 'auth') noteAuthLoss(home);
  else if (quotaBuckets(r.stdout)) noteAuthOk(home);
  return r.stdout || '';
}

// ── a lost login is not an empty pool (2026-11-08) ──
/**
 * Why a /quota reply has no buckets: 'auth' when the login is gone ("authentication required", "authentication failed
 * or timed out"), 'error' for any other ERROR reply, null for a good reply or one this cannot read. Every lane reads a
 * missing bucket as "no quota" and skips quietly (cli-ocr-lane: "no Gemini weekly bucket in /quota"), so on
 * 2026-11-08 the milo login on gex45 had expired and its lanes made 11 calls in an hour, with 77% of its week left and
 * no page. noteAuthLoss() turns that case into a page.
 */
export function quotaError(text) {
  const s = String(text || '');
  if (/authentication (required|failed)/i.test(s)) return 'auth';
  try {
    const j = JSON.parse(s.trim().split('\n').filter((l) => l.startsWith('{')).pop());
    if (j?.status === 'ERROR') return /auth/i.test(j.error || '') ? 'auth' : 'error';
  } catch { /* not JSON */ }
  return null;
}

export const AUTH_PAGE_EVERY_MS = 6 * 3600e3;
/**
 * How long a login must keep failing, with no good /quota read in between, before it pages (v3 #69). agy-guard
 * restores a lost token file at most once per 10 minutes (AGY_TOKEN_RESTORE_MIN), and a /quota read that lands while
 * the CLI is rewriting the file fails once and works on the next call. Paging on the first failure sent a high page
 * in the same minute as the restore: on 2026-11-25 and 11-26 gex45 logged 21 restores and paged the milo login twice
 * (13:20Z and 09:55Z, each beside a restore line in token-keeper.log). 15 minutes is one full restore window plus a
 * read after it.
 */
export const AUTH_CONFIRM_MS = 15 * 60e3;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const NTFY_SH = path.join(HERE, '../workers/ntfy-send.sh');
const defaultStampDir = () => (fs.existsSync('/root/agy-quota') ? '/root/agy-quota/auth-lost' : path.join(os.tmpdir(), 'agy-auth-lost'));
const poolOf = (home) => (home ? path.basename(home) : 'default');

/**
 * Record a failed login and page it once it has lasted AUTH_CONFIRM_MS, at most once per AUTH_PAGE_EVERY_MS per pool
 * on this box. Two files per pool in stampDir: `<pool>.first` is when the current run of failures began (noteAuthOk
 * removes it on the next good read), `<pool>.stamp` is the last page.
 * Synchronous on purpose: readQuotaStdout is, and a lane may exit right after. AGY_AUTH_PAGE=0 records without paging.
 * Returns { paged, stamp, failingMs }.
 */
export function noteAuthLoss(home, { now = Date.now(), stampDir = defaultStampDir(), send = sendPage, host = os.hostname() } = {}) {
  const pool = poolOf(home);
  const stamp = path.join(stampDir, `${pool}.stamp`);
  const first = path.join(stampDir, `${pool}.first`);
  console.error(`agy-pools: pool ${pool} on ${host} is NOT LOGGED IN (agy /quota: authentication); its lanes skip until it is restored`);
  let failingMs = 0;
  try {
    fs.mkdirSync(stampDir, { recursive: true });
    // The file's content is the start of the run. One that cannot be read as a date is written again, so the
    // wait starts now instead of never ending.
    let began = fs.existsSync(first) ? Date.parse(fs.readFileSync(first, 'utf8').trim()) : NaN;
    if (!Number.isFinite(began)) { began = now; fs.writeFileSync(first, new Date(now).toISOString() + '\n'); }
    failingMs = Math.max(0, now - began);
    if (failingMs < AUTH_CONFIRM_MS) return { paged: false, stamp, failingMs };
    const last = fs.existsSync(stamp) ? fs.statSync(stamp).mtimeMs : 0;
    if (now - last < AUTH_PAGE_EVERY_MS) return { paged: false, stamp, failingMs };
    fs.writeFileSync(stamp, new Date(now).toISOString() + '\n');
  } catch { return { paged: false, stamp, failingMs }; }
  if (process.env.AGY_AUTH_PAGE === '0') return { paged: false, stamp, failingMs };
  send(`agy NOT LOGGED IN: ${pool} on ${host}`,
    `The ${pool} agy login on ${host} has failed /quota with an authentication error for ${Math.round(failingMs / 60e3)} min with no good read in between, so every lane on that pool skips. `
    + `agy-guard's last-good copy did not bring it back (/root/agy-quota/token-keeper.log, v3 #69). Fix (scripts/workers/JOB-HOSTS.md): copy antigravity-oauth-token from main's ${home ? `${home}/` : '/root/'}.gemini/antigravity-cli/ to this box; do not log in again here.`);
  return { paged: true, stamp, failingMs };
}

/** A good /quota read ends the run of failures: the next failure starts a new AUTH_CONFIRM_MS wait. Never throws. */
export function noteAuthOk(home, { stampDir = defaultStampDir() } = {}) {
  try { fs.rmSync(path.join(stampDir, `${poolOf(home)}.first`), { force: true }); } catch { /* nothing to clear */ }
}

function sendPage(title, msg) {
  try { spawnSync('bash', [NTFY_SH, '', title, 'high', 'key', msg], { env: { ...process.env, NTFY_SRC: 'agy-pools.mjs' }, timeout: 20e3 }); } catch { /* a page never fails the lane */ }
}

/**
 * The share of a login's week its lanes must leave unspent: AGY_HOME/weekly-floor (a fraction), else 0. agy-guard.sh
 * refuses calls under it; readPool subtracts it, so the pickers and reserves see only the spendable part and do not
 * keep choosing a pool the guard will refuse (dereklomas@: 0.5, Derek 2026-12-02).
 */
export function weeklyFloor(home) {
  if (!home) return 0;
  try {
    const f = Number(fs.readFileSync(path.join(home, 'weekly-floor'), 'utf8').trim());
    return Number.isFinite(f) && f > 0 && f < 1 ? f : 0;
  } catch { return 0; }
}

/** One pool's reading (parseQuota) with its weekly floor taken off (weeklyRaw keeps the bucket), tried twice, or null. */
export function readPool(home, opts) {
  const floor = weeklyFloor(home);
  for (let i = 0; i < 2; i++) {
    const q = parseQuota(readQuotaStdout(home, opts));
    if (q) return floor ? { ...q, weeklyRaw: q.weekly, weekly: Math.max(0, q.weekly - floor) } : q;
  }
  return null;
}

/**
 * Every pool on the box: [{ home, busy, reading }], the default login first. A pool whose week restarted since a
 * limit stop was stored for it has that stop set aside here, where its fresh reading is in hand (v3#343): the pickers
 * rank pools by the reading, so a stop the reading contradicts would be picked first and refused every run.
 */
export function readPools({ homes = POOL_HOMES, ...opts } = {}) {
  return [null, ...homes.filter((h) => fs.existsSync(h))].map((home) => {
    const reading = readPool(home, opts);
    if (reading) dropAgyStopsFromBeforeThisWeek(home ? path.basename(home) : null, reading);
    return { home, busy: home ? homeBusy(home) : null, reading };
  });
}

/** The pool to use: of the pools not busy and read, the one with most weekly remaining, if `gate(reading).open`. */
export function choosePool(pools, gate) {
  // Every open pool is a candidate, not just the fullest: a fuller pool under its own floor must not shut a
  // smaller one that is above its line (2026-10-29: enrich-agy called nothing for days while the main pool was open).
  const ok = pools.filter((p) => !p.busy && p.reading).map((p) => ({ ...p, gate: gate(p.reading) })).filter((p) => p.gate.open);
  ok.sort((a, b) => b.reading.weekly - a.reading.weekly);
  return ok[0] ?? null;
}

export const poolName = (p) => (p?.home ? path.basename(p.home) : 'default');

// ── weekly reserve (#7911) ──
/**
 * DRAIN BY RESET. A lane spends a pool freely down to the weekly RESERVE; the 5-hour bucket (each lane's --floor-5h)
 * does the pacing. The reserve is the declared weekly need of the lanes that must not starve, as a fraction of a pool,
 * held on every pool (a lane may land on either). It replaced the even-burn pace line (remaining time / 7 days), which
 * left every agy lane idle from 2026-11-01 ~18:00Z with 4,042 first-read books queued, each pool a few points under
 * its line, and which reached 0 only by a hand-set --pace-off-until.
 *
 * A reserved lane does not keep its own reserve from itself: it spends down to the OTHER lanes' reserves. In the last
 * RESERVE_DROP_HOURS before the pool's weekly reset the reserve is 0: what is left then is lost at the reset.
 * These are declarations, not measurements; change a number here, never on a cron line.
 */
export const LANE_RESERVES = Object.freeze({
  siku: 0.10, // scripts/batch/siku-translate-lane.mjs (#5600)
  'cli-translate': 0.03, // scripts/batch/cli-translate-lane.mjs, agy engine
  enrich: 0.03, // scripts/workers/lib/enrich-agy-lane.mjs (#7628)
  'reader-requests': 0.02, // books readers asked for (#7090)
  // The standing repair of flagged and withheld pages: its blind second reads, wave audit and re-translations
  // (scripts/batch/wrong-leaf-repair.mjs, lane REPAIR_LANE in scripts/audit/repair-recheck.mjs). Derek 2026-11-27,
  // v3#930: "set aside part" after the pools ran dry and no repair could run for a week. Resize from the agy call
  // counts in each run's usage.json once a week of runs is in.
  'wrong-leaf-repair-627': 0.05,
});
export const RESERVE_DROP_HOURS = 36;

// ── finish books first (#8482, Derek 2026-11-10) ──
/**
 * FINISH FIRST. The order the agy pools are spent in: (0) the pages a reader asked for (scripts/batch/reader-request-lane.mjs,
 * every 2 h on main: OCR and translation of the requested pages, ahead of everything below; v3#406, Derek 2026-11-26),
 * (1) the pages that finish a book already 80% or more translated
 * (their first reads, then their translations), (2) untranslated pages of other visible books, (3) quality re-reads and
 * re-translations of pages that already have text (the Latin re-read, the German/French correction, the stale Latin
 * re-translation). Measured 3-9 Nov 2026 on gex45: ~96K re-reads and ~63K re-translations against 0 pages from the
 * book-finishing translation lane.
 *
 * A QUALITY lane (one that passes `yieldToFinish`) keeps FINISH_RESERVE in every pool on top of LANE_RESERVES while a
 * finishing lane reports work waiting (finishQueueOpen: a stamp written by cli-translate-lane.mjs finish each run,
 * younger than FINISH_QUEUE_MAX_AGE_H, with pages > 0). The finishing lanes do not keep it. No fresh stamp (an empty
 * queue, or no finishing lane running anywhere) means no extra reserve, so a quality lane never idles a pool the
 * finishing lanes cannot use. The 36-hour drop still takes every reserve to 0.
 *
 * THE STAMP IS IN TWO PLACES (v3#70). The writer puts it in a file on its own box (FINISH_QUEUE_DIR/<lane>.json) and
 * in Mongo (ops_reports, _id `finish-queue:<lane>`), each saying which box wrote it and when. A reader takes, per
 * finishing lane, whichever of the two was written later, then applies the same test (pages > 0, younger than
 * FINISH_QUEUE_MAX_AGE_H). Why: the boxes cannot reach each other's disks, and the pools are the same Google logins on
 * every box, so a quality lane on one box must yield to a finishing lane on another. With only the file, a quality
 * lane moved off the finishing lane's box would never see a stamp and would spend the pools first, with no error.
 * The Mongo copy is read into this process by pullFinishQueue (the lanes call it at start and before each chunk; it
 * asks Mongo at most once per FINISH_QUEUE_PULL_EVERY_MS). A process that has not pulled, or whose pull failed, uses
 * the file alone, which is the behaviour before v3#70, and says so once.
 */
export const FINISH_RESERVE = 0.25;
export const FINISH_QUEUE_MAX_AGE_H = 6;
export const FINISH_QUEUE_DIR = () => (fs.existsSync('/root/agy-quota') ? '/root/agy-quota/finish-queue' : path.join(os.tmpdir(), 'agy-finish-queue'));
/** Where the shared copy lives: the box-to-box collection claude-limits-share.mjs uses (`claude-limits:latest`). */
export const FINISH_QUEUE_COLLECTION = 'ops_reports';
export const FINISH_QUEUE_ID_PREFIX = 'finish-queue:';
export const FINISH_QUEUE_TYPE = 'finish-queue';
/** A lane run asks Mongo for the shared stamps at most this often; the stamp itself is fresh for 6 hours. */
export const FINISH_QUEUE_PULL_EVERY_MS = 10 * 60e3;
const FINISH_QUEUE_MONGO_MS = 15e3;

// The shared stamps this process last read from Mongo. `stamps: null` = never read: the file alone decides.
const sharedFinish = { stamps: null, triedAt: -Infinity, pulling: null, warned: false };
const sharedFinishWarn = (log, what, e) => {
  if (sharedFinish.warned) return;
  sharedFinish.warned = true;
  log(`agy-pools: ${what} (${e?.message ?? e}); the finish-first stamp is read from this box's file only (${FINISH_QUEUE_DIR()}), as before v3#70. Said once per run.`);
};
/** Tests only: forget what this process read from Mongo, so the next reader starts as a fresh process would. */
export function forgetSharedFinishQueue() { Object.assign(sharedFinish, { stamps: null, triedAt: -Infinity, pulling: null, warned: false }); }

/**
 * Record a finishing lane's waiting work on this box: { books, pages } (pages it could still write). Never throws.
 * Returns the stamp ({ lane, books, pages, at, host }) for shareFinishQueue.
 */
export function writeFinishQueue(lane, { books, pages }, { dir = FINISH_QUEUE_DIR(), now = Date.now(), host = os.hostname() } = {}) {
  const stamp = { lane, books, pages, at: new Date(now).toISOString(), host };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${lane}.json`), JSON.stringify(stamp) + '\n');
  } catch { /* a stamp never fails the lane */ }
  return stamp;
}

/**
 * Publish a stamp writeFinishQueue returned, so quality lanes on every box read it (header: THE STAMP IS IN TWO
 * PLACES). ACTUATION: a fresh stamp with pages > 0 makes every `--yield-to-finish` run and every
 * `cli-translate-lane.mjs stale` run, on any box, keep FINISH_RESERVE more of each pool for up to
 * FINISH_QUEUE_MAX_AGE_H. `db`: the lane's own Mongo handle (bookstore). Never throws; false when Mongo refused it.
 */
export async function shareFinishQueue(db, stamp, { log = console.error } = {}) {
  const _id = `${FINISH_QUEUE_ID_PREFIX}${stamp.lane}`;
  try {
    await db.collection(FINISH_QUEUE_COLLECTION).replaceOne({ _id },
      { _id, type: FINISH_QUEUE_TYPE, ...stamp, pushed_at: new Date().toISOString() }, { upsert: true, maxTimeMS: FINISH_QUEUE_MONGO_MS });
    return true;
  } catch (e) {
    sharedFinishWarn(log, 'could not publish the finish-first stamp to Mongo; other boxes will not see this run', e);
    return false;
  }
}

/**
 * Read the shared stamps from Mongo into this process, at most once per `every` ms (a failed read waits as long, so
 * an unreachable Mongo costs one timeout, not one per chunk). Never throws. A failed read drops whatever was read
 * before: until the next read succeeds the file alone decides, exactly as before v3#70.
 */
export async function pullFinishQueue(db, { now = Date.now(), every = FINISH_QUEUE_PULL_EVERY_MS, log = console.error } = {}) {
  if (now - sharedFinish.triedAt < every) return sharedFinish.stamps;
  if (sharedFinish.pulling) return sharedFinish.pulling;
  sharedFinish.triedAt = now;
  sharedFinish.pulling = (async () => {
    try {
      // An _id range, not `type`: ops_reports has no index on type and holds an hourly row for other reports.
      const docs = await db.collection(FINISH_QUEUE_COLLECTION)
        .find({ _id: { $gte: FINISH_QUEUE_ID_PREFIX, $lt: `${FINISH_QUEUE_ID_PREFIX}￿` } }, { maxTimeMS: FINISH_QUEUE_MONGO_MS }).toArray();
      sharedFinish.stamps = docs.filter((d) => typeof d.lane === 'string' && Number.isFinite(Date.parse(d.at)))
        .map(({ lane, books, pages, at, host }) => ({ lane, books, pages, at, host: host ?? null }));
    } catch (e) {
      sharedFinish.stamps = null;
      sharedFinishWarn(log, 'could not read the finish-first stamp from Mongo', e);
    } finally { sharedFinish.pulling = null; }
    return sharedFinish.stamps;
  })();
  return sharedFinish.pulling;
}

const stampTime = (s) => { const t = Date.parse(s?.at); return Number.isFinite(t) ? t : -Infinity; };

/**
 * Is any finishing lane's stamp fresh with pages waiting? Per lane, the later-written of this box's file and the
 * shared copy (`shared`: what pullFinishQueue last read; null = the file alone). Returns { open, lanes, seen }:
 * `seen` is every lane's deciding stamp ({ lane, books, pages, at, host, source: 'file' | 'mongo' }), `lanes` those of
 * them that are fresh with pages > 0.
 */
export function finishQueueOpen({ dir = FINISH_QUEUE_DIR(), now = Date.now(), maxAgeH = FINISH_QUEUE_MAX_AGE_H, shared = sharedFinish.stamps } = {}) {
  const byLane = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { /* no stamp on this box */ }
  for (const f of files) {
    try {
      byLane.set(f.slice(0, -'.json'.length), { ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), source: 'file' });
    } catch { /* unreadable stamp: not open */ }
  }
  for (const s of shared ?? []) {
    if (!byLane.has(s.lane) || stampTime(s) > stampTime(byLane.get(s.lane))) byLane.set(s.lane, { ...s, source: 'mongo' });
  }
  const seen = [...byLane.values()];
  const lanes = seen.filter((j) => j.pages > 0 && now - Date.parse(j.at) <= maxAgeH * 3600e3);
  return { open: lanes.length > 0, lanes, seen };
}

/** One log line saying what finishQueueOpen decided and on whose stamp, so a stale or foreign stamp can be traced. */
export function finishQueueNote(q = finishQueueOpen(), { now = Date.now(), shared = sharedFinish.stamps } = {}) {
  const one = (j) => `${j.lane}: ${j.pages} page(s) waiting, written ${j.at} (${((now - Date.parse(j.at)) / 3600e3).toFixed(1)} h ago) on ${j.host ?? 'a box that did not name itself'}, read from ${j.source === 'mongo' ? 'Mongo' : "this box's file"}`;
  const from = shared == null ? "this box's file only; Mongo not read" : "this box's file and Mongo";
  if (q.open) return `finish queue OPEN (${from}): ${q.lanes.map(one).join('; ')}. Quality lanes keep ${100 * FINISH_RESERVE}% more of each pool.`;
  return `finish queue closed (${from}): ${q.seen?.length ? q.seen.map(one).join('; ') : 'no stamp'}. No extra reserve.`;
}

/**
 * The weekly fraction a lane must leave in a pool now: the sum of LANE_RESERVES other than `lane`'s own, plus
 * FINISH_RESERVE for a quality lane (`yieldToFinish`) while the finish queue is open (`finishOpen`, read from the stamps
 * when not given), or 0 within RESERVE_DROP_HOURS of `resetTime`. An unreadable reset keeps the reserve (the drop needs
 * a known reset).
 */
export function weeklyReserve({ resetTime, now = Date.now(), lane = null, reserves = LANE_RESERVES, yieldToFinish = false, finishOpen = null } = {}) {
  const reset = Date.parse(resetTime ?? '');
  if (Number.isFinite(reset) && reset - now <= RESERVE_DROP_HOURS * 3600e3) return 0;
  const base = Object.entries(reserves).reduce((s, [k, v]) => (k === lane ? s : s + v), 0);
  if (!yieldToFinish) return base;
  return base + ((finishOpen ?? finishQueueOpen({ now }).open) ? FINISH_RESERVE : 0);
}
