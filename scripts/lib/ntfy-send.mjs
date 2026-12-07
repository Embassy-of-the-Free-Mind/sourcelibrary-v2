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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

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

export async function ntfyFetch(url, init = {}, opts = {}) {
  const target = targetOf(url);
  const headers = { ...safeHeaders(init.headers), ...ntfyAuthHeaders(target) };
  return (opts.fetchImpl || fetch)(target, { ...init, headers });
}

/**
 * Synchronous POST through curl, for exit paths and scripts that already used spawnSync('curl').
 * The token is handed to curl on stdin (-H @-), never in argv. Returns spawnSync's result; without NTFY_URL
 * (and no url given) it runs nothing and returns status 78 with the reason in .error, after a line on stderr:
 * an exit path should not die on a throw, but it must not look sent either.
 */
export function ntfyCurlSync({ headers = {}, body = '', timeoutSec = 20, path: suffix = '', url = null, stdio } = {}) {
  let base;
  try { base = targetOf(url); } catch (error) {
    return { status: 78, signal: null, error, stdout: Buffer.alloc(0), stderr: Buffer.from(`${NOT_CONFIGURED}\n`), output: [] };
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
  const headers = init.headers || {};
  const body = init.body == null ? '' : String(init.body);
  try {
    // logged even when it cannot be sent, so the alarm's text survives a missing setting (#1793)
    logAlarm({
      at: new Date().toISOString(), src: tag, topic: target ? String(target).split('/').pop() : null,
      title: headers.Title ?? headers.title ?? null, priority: headers.Priority ?? headers.priority ?? null,
      body: body.slice(0, 500), ...(target ? {} : { unsent: 'NTFY_URL not set' }),
    }, opts.logPath);
  } catch { /* never block the alarm */ }
  return ntfyFetch(target, { ...init, method: 'POST', body: `${body}\n— src: ${tag}` }, opts);
}
