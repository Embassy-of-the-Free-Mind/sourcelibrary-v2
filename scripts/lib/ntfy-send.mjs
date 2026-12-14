// PRIOR ART: scripts/lib/quality-gate.mjs (exports NTFY_TOPIC only), scripts/maintenance/ntfy-morning-digest.mjs (own fetch) — no shared sender existed; 40+ scripts each called fetch() on the topic directly.
//
// ntfyPost(url, init): drop-in for `fetch(topic, { method:'POST', headers, body })` that makes the
// alarm self-locating. Why: on 2026-10-27 two pages ("vector-service-down", "pipeline-stalled")
// could not be traced to a script, and ntfy keeps only ~12 h.
//   1. appends "— src: <script>@<host>" to the message body;
//   2. appends one JSONL line to the alarm log (ALARM_LOG, else /var/log/sourcelibrary/alarms.jsonl,
//      else ~/.sourcelibrary/alarms.jsonl). Logging failure is swallowed: an alarm never fails
//      because logging did.
// Returns the fetch Response, so callers that check `res.ok` keep working. Thresholds and wording
// are untouched. Shell equivalent: scripts/workers/ntfy-send.sh.
//
// Where the topic is and how to authenticate (#444) — the one place node code learns it:
//   NTFY_URL    server + topic;   NTFY_TOKEN  access token, sent as "Authorization: Bearer"
// from process.env, else from the box env file (NTFY_ENV_FILE, else /root/sourcelibrary/.env.production.local,
// else /data/scratch/sl/sourcelibrary/.env.production.local), so scripts run without --env-file work too.
// The token is only ever sent to the NTFY_URL server (a caller's own override url on another host gets none).
// There is no built-in topic (#1793): the address lives only in the settings, so the public mirror never carries it.
// Without NTFY_URL every send through these helpers fails at the call (stderr, and a throw or a non-zero status);
// it never goes somewhere else in silence.
//   ntfyUrl()                         the topic URL; '' (and one line on stderr) when NTFY_URL is not set (#1793)
//   ntfyAuthHeaders(url?)             {} or { Authorization } for a request to url (default: the topic)
//   ntfyPost(url|null, init, opts)    tagged + logged alarm (below); null url = the topic
//   ntfyFetch(url|null, init)         plain fetch with the token: readers, and senders whose text stays as is
//   headerSafe(value)                 a header value fetch() accepts: non-ASCII text as an RFC 2047 word (#1048).
//                                     ntfyFetch and ntfyPost apply it to every header they are given.
//   ntfyCurlSync({ headers, body, timeoutSec, path })   synchronous curl, token via stdin, for exit paths
//                                     (timeoutSec defaults to 20; null = no -m, as some callers had)
// Shell twin of all this: scripts/lib/ntfy.sh. Browser/Vercel twin: src/lib/ntfy.ts.
//
// WAKE OR QUIET (#1431, Derek 2026-12-11): only three kinds of alarm may wake the phone. A send names its kind with
// opts.wake (node), NTFY_WAKE=<class> (shell, per call) or { wake } (src/lib/ntfy.ts):
//   reader-down      the reader site is down (uptime probes, web-origin failing readers, web-box 5xx)
//   database-down    a production database is down (Mongo rs0 members, sl-pg-1/2 and their front, the pair watch)
//   security-canary  a security canary fired
//   summary          the morning messages: on the alarm topic, but never louder than low (no sound)
// A POST to the alarm topic (NTFY_URL) with no class, or a class not in the list, goes to the QUIET topic instead:
// NTFY_QUIET_URL, else NTFY_URL + '-quiet'. Nothing is dropped: the morning digest, situation and every other
// reader poll both topics (ntfyPollText). opts.cleared marks the all-clear of a wake alarm: it stays on the
// alarm topic, at low at most. A send to any other url (the database page channel, a control topic, a test
// topic) is untouched, as are reads.
//   ntfyQuietUrl()                    the quiet topic url ('' without NTFY_URL)
//   ntfyRoute(target, method, opts)   { url, wake, capLow }: where a send goes. Pure apart from the env.
//   ntfyPollText(suffix, init)        GET <topic><suffix> on BOTH topics, the JSON lines joined (throws if either fails)
//
// AN ALARM PAGES ONCE (#1654, Derek 2026-12-11): a sender that knows its alarm already sounded and has not cleared
// passes opts.repeatSince (ntfyPost/ntfyFetch) or repeatSince (ntfyCurlSync): when the send stays on the alarm topic
// as a wake class, not an all-clear, at high (4), it goes out at min with a marker line instead. Nothing else is
// touched: no repeatSince, the quiet topic, all-clears, summaries, priority 5, any other url. The helper never decides
// what a repeat is; the sender does (rule and reasons: alarm-streak.mjs). Kill switch: NTFY_PAGE_ONCE=0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isHighPriority, pageOnceEnabled, repeatMarker, repeatSinceMs } from './alarm-streak.mjs';

const ENV_FILES = ['/root/sourcelibrary/.env.production.local', '/data/scratch/sl/sourcelibrary/.env.production.local'];

function fromEnvFile(name) {
  for (const f of [process.env.NTFY_ENV_FILE, ...ENV_FILES].filter(Boolean)) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    let val = '';
    for (const line of text.split('\n')) {
      const m = line.match(new RegExp(`^\\s*(?:export\\s+)?${name}=(.*)$`));
      if (m) val = m[1].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    return val; // first readable file wins, as in scripts/lib/ntfy.sh
  }
  return '';
}

/** NTFY_URL / NTFY_TOKEN from the environment, else the box env file. Exported for tests. */
export function ntfyEnv(env = process.env) {
  return {
    url: env.NTFY_URL || fromEnvFile('NTFY_URL'),
    token: env.NTFY_TOKEN || fromEnvFile('NTFY_TOKEN'),
  };
}

export const NOT_CONFIGURED = 'ntfy: NTFY_URL is not set (environment, NTFY_ENV_FILE or the box env file); this alarm was NOT sent (#1793)';

let warnedMissing = false;
/** The topic URL from the settings, or '' when NTFY_URL is not set (said once on stderr). Never a built-in topic. */
export function ntfyUrl() {
  const { url } = ntfyEnv();
  if (url) return url;
  if (!warnedMissing) {
    warnedMissing = true;
    process.stderr.write(`${NOT_CONFIGURED}\n`);
  }
  return '';
}

/** The url a send goes to; throws (after a line on stderr) when there is none, so a missing setting is never silent. */
function targetOf(url) {
  const target = url == null || url === '' ? ntfyUrl() : url;
  if (!target) {
    process.stderr.write(`${NOT_CONFIGURED}\n`);
    throw new Error(NOT_CONFIGURED);
  }
  return target;
}

const originOf = (u) => { try { return new URL(String(u)).origin; } catch { return null; } };

export function ntfyAuthHeaders(url) {
  const { url: base, token } = ntfyEnv();
  if (!token || !base) return {};
  if (url != null && originOf(url) !== originOf(base)) return {};
  return { Authorization: `Bearer ${token}` };
}

/**
 * A header value fetch() will accept and ntfy will read back unchanged (v3 #1048).
 * An HTTP header carries bytes, not text: fetch() throws on any character above 255
 * ("Cannot convert argument to a ByteString"), so a title with a long dash, a curly
 * quote or a Greek book title never left the box; a character from 128 to 255 is sent
 * as one byte and arrives broken. Anything that is not plain ASCII is therefore sent as
 * an RFC 2047 encoded word, which ntfy decodes. Plain ASCII is returned untouched.
 */
export function headerSafe(value) {
  const text = String(value);
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

/** Every value of a headers object through headerSafe. */
export function safeHeaders(headers = {}) {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, headerSafe(v)]));
}

/** The classes allowed to wake the phone (#1431). Twins: WAKE_CLASSES in scripts/lib/ntfy.sh and src/lib/ntfy.ts. */
export const WAKE_CLASSES = Object.freeze(['reader-down', 'database-down', 'security-canary']);
/** On the alarm topic, but capped at low: they make no sound. */
export const SILENT_MAIN_CLASSES = Object.freeze(['summary']);

/**
 * The quiet topic: NTFY_QUIET_URL, else NTFY_URL + '-quiet'; '' without NTFY_URL. When NTFY_URL is set in the
 * environment (a test, a dry run, a stand-in topic), the env file's NTFY_QUIET_URL is not read, so a quiet post
 * follows the stand-in instead of reaching the real quiet topic.
 */
export function ntfyQuietUrl(env = process.env) {
  const q = env.NTFY_QUIET_URL || (env.NTFY_URL ? '' : fromEnvFile('NTFY_QUIET_URL'));
  if (q) return q;
  const { url } = ntfyEnv(env);
  return url ? `${url}-quiet` : '';
}

const PRIORITY_NUM = { min: 1, '1': 1, low: 2, '2': 2, default: 3, '3': 3, high: 4, '4': 4, max: 5, urgent: 5, '5': 5 };

/** Where a send goes (#1431). Only a non-GET to the alarm topic itself is ever moved. */
export function ntfyRoute(target, method = 'GET', opts = {}, env = process.env) {
  const base = ntfyEnv(env).url;
  const cls = opts.wake || null;
  if (!target || !base || target !== base || String(method).toUpperCase() === 'GET') {
    return { url: target, wake: cls, capLow: false, moved: false };
  }
  if (WAKE_CLASSES.includes(cls)) return { url: target, wake: cls, capLow: !!opts.cleared, moved: false };
  if (SILENT_MAIN_CLASSES.includes(cls)) return { url: target, wake: cls, capLow: true, moved: false };
  return { url: ntfyQuietUrl(env) || target, wake: null, capLow: false, moved: true };
}

/** headers with Priority no louder than low (case-insensitive key; a missing Priority is default, so low is set). */
function capPriorityLow(headers = {}) {
  const out = {};
  let seen = false;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'priority') { seen = true; out[k] = (PRIORITY_NUM[String(v).toLowerCase()] ?? 3) > 2 ? '2' : v; } else out[k] = v;
  }
  if (!seen) out.Priority = '2'; // 2 = low; a number, which every ntfy (and the test stand-ins) reads
  return out;
}

/**
 * The page-once rule (#1654) on one send, after its route: { headers, body, repeat }. Only a high wake-class post that
 * stays on the alarm topic, with a repeatSince that parses, is changed: Priority -> min, the marker line appended.
 */
export function pageOnceApply(route, headers = {}, body = '', repeatSince = null, env = process.env, now = Date.now()) {
  const keep = { headers, body, repeat: false };
  const since = repeatSinceMs(repeatSince);
  if (since == null || since > now + 60_000 || !pageOnceEnabled(env)) return keep;
  if (!route || route.moved || route.capLow || !WAKE_CLASSES.includes(route.wake) || !route.url || route.url !== ntfyEnv(env).url) return keep;
  if (body != null && typeof body !== 'string') return keep;
  const pk = Object.keys(headers || {}).find((k) => /^(x-)?(priority|prio|p)$/i.test(k));
  if (!pk || !isHighPriority(headers[pk])) return keep;
  return { headers: { ...headers, [pk]: 'min' }, body: `${body || ''}\n${repeatMarker(since, headers[pk], now)}`, repeat: true };
}

export async function ntfyFetch(url, init = {}, opts = {}) {
  const route = ntfyRoute(targetOf(url), init.method, opts);
  const target = route.url;
  let given = route.capLow ? capPriorityLow(init.headers) : init.headers;
  let body = init.body;
  if (opts.repeatSince != null && String(init.method || 'GET').toUpperCase() === 'POST') {
    ({ headers: given, body } = pageOnceApply(route, given, body, opts.repeatSince));
  }
  const headers = { ...safeHeaders(given), ...ntfyAuthHeaders(target) };
  return (opts.fetchImpl || fetch)(target, { ...init, headers, ...(body === undefined ? {} : { body }) });
}

/**
 * GET <topic><suffix> from the alarm topic AND the quiet topic, the JSON lines joined (alarm topic first). For every
 * reader of the topic's history (#1431): since the split, most alarms are on the quiet one. Throws when either read
 * fails, so a reader never mistakes half the history for all of it.
 */
export async function ntfyPollText(suffix, init = {}, opts = {}) {
  const each = await ntfyPollEach(suffix, init, opts);
  const bad = each.find((r) => r.error);
  if (bad) throw bad.error;
  return each.map((r) => r.text.trim()).filter(Boolean).join('\n');
}

/**
 * Each topic's poll on its own: [{ which: 'alarm'|'quiet', text } | { which, error }]. For a reader that should
 * keep the topic it could read when the other fails (the morning digest), instead of losing both.
 */
export async function ntfyPollEach(suffix, init = {}, opts = {}) {
  const urls = [targetOf(null), ntfyQuietUrl()].filter(Boolean);
  return Promise.all(urls.map(async (u, i) => {
    const which = i === 0 ? 'alarm' : 'quiet';
    try {
      const res = await ntfyFetch(`${u}${suffix}`, { ...init, method: 'GET' }, opts);
      if (!res.ok) throw new Error(`ntfy poll ${which} topic: HTTP ${res.status}`);
      return { which, text: await res.text() };
    } catch (error) { return { which, error }; }
  }));
}

/**
 * Synchronous POST through curl, for exit paths and scripts that already used spawnSync('curl').
 * The token is handed to curl on stdin (-H @-), never in argv. Returns spawnSync's result; without NTFY_URL
 * (and no url given) it runs nothing and returns status 78 with the reason in .error, after a line on stderr:
 * an exit path should not die on a throw, but it must not look sent either.
 */
export function ntfyCurlSync({ headers = {}, body = '', timeoutSec = 20, path: suffix = '', url = null, stdio, wake = null, cleared = false, repeatSince = null } = {}) {
  let base;
  try { base = targetOf(url); } catch (error) {
    return { status: 78, signal: null, error, stdout: Buffer.alloc(0), stderr: Buffer.from(`${NOT_CONFIGURED}\n`), output: [] };
  }
  if (!suffix) { // a post to the topic itself: wake or quiet (#1431)
    const route = ntfyRoute(base, 'POST', { wake, cleared });
    base = route.url;
    if (route.capLow) headers = capPriorityLow(headers);
    ({ headers, body } = pageOnceApply(route, headers, String(body), repeatSince)); // an alarm pages once (#1654)
  }
  const target = base + suffix;
  const auth = ntfyAuthHeaders(target).Authorization;
  const args = timeoutSec == null ? ['-s'] : ['-s', '-m', String(timeoutSec)];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (auth) args.push('-H', '@-');
  args.push('-d', String(body), target);
  return spawnSync('curl', args, {
    input: auth ? `Authorization: ${auth}\n` : '',
    stdio: stdio === 'ignore' ? ['pipe', 'ignore', 'ignore'] : undefined,
  });
}

export const DEFAULT_ALARM_LOG = '/var/log/sourcelibrary/alarms.jsonl';

export function srcTag(src) {
  const script = src || (process.argv[1] ? path.basename(process.argv[1]) : 'unknown');
  return `${script}@${os.hostname()}`;
}

export function logAlarm(entry, logPath) {
  const candidates = logPath
    ? [logPath]
    : [process.env.ALARM_LOG, DEFAULT_ALARM_LOG, path.join(os.homedir(), '.sourcelibrary', 'alarms.jsonl')].filter(Boolean);
  for (const p of candidates) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.appendFileSync(p, JSON.stringify(entry) + '\n');
      return p;
    } catch { /* try next; never throw */ }
  }
  return null;
}

export async function ntfyPost(url, init = {}, opts = {}) {
  const target = url == null || url === '' ? ntfyUrl() : url;
  const tag = srcTag(opts.src);
  let headers = init.headers || {};
  let body = init.body == null ? '' : String(init.body);
  // an alarm pages once (#1654): applied here so the log line records the priority actually sent
  if (target && opts.repeatSince != null) {
    try { ({ headers, body } = pageOnceApply(ntfyRoute(target, 'POST', opts), headers, body, opts.repeatSince)); } catch { /* as given */ }
  }
  const { repeatSince: _applied, ...sendOpts } = opts;
  try {
    // logged even when it cannot be sent, so the alarm's text survives a missing setting (#1793)
    const route = target ? ntfyRoute(target, 'POST', opts) : { url: null, wake: null };
    logAlarm({
      at: new Date().toISOString(), src: tag, topic: route.url ? String(route.url).split('/').pop() : null,
      title: headers.Title ?? headers.title ?? null, priority: headers.Priority ?? headers.priority ?? null,
      wake: route.wake || null,
      body: body.slice(0, 500), ...(target ? {} : { unsent: 'NTFY_URL not set' }),
    }, opts.logPath);
  } catch { /* never block the alarm */ }
  return ntfyFetch(target, { ...init, headers, method: 'POST', body: `${body}\n— src: ${tag}` }, sendOpts);
}
