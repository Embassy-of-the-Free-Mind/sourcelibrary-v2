#!/usr/bin/env node
// PRIOR ART: scripts/audit/vercel-prod-watch.mjs and scripts/audit/spend-gate-refusal-watch.mjs (a state file
// plus one page per transition, the shape copied here); none of them probes ntfy itself. Searched
// scripts/audit/, scripts/maintenance/, scripts/workers/ for "ntfy" + "403" / "locked" / "anonymous": nothing.
//
// Is the ntfy alarm topic locked? (#444, daily on main.) An anonymous post and an anonymous read must
// both be refused (401/403). Neither probe sends the token, and neither can put a message on the topic:
//   post  POST <topic> with an invalid Priority. ntfy checks access before it parses the message, so a
//         locked topic answers 403, and an open one answers 400 "invalid priority" and publishes nothing.
//   read  GET <topic>/json?poll=1&since=1m (a read that returns at once).
//
// Verdicts (one line on stdout per run):
//   LOCKED      both refused. Exit 0. The first time, the state file records it (and a low page says so).
//   NOT LOCKED  either accepted, and the topic has never been seen locked: the lock is not in place yet
//               (Derek reserves the topic after the token is on every box). Exit 0, no page.
//   OPEN AGAIN  either accepted after the topic was seen locked: anyone can post or read again. Exit 1 and a
//               HIGH page (sent with the token, so it reaches the locked topic too), again each day it lasts.
//   UNKNOWN     a probe failed (network, 5xx, 429). Exit 2, no page, nothing recorded.
//
//   node --env-file=.env.production.local scripts/audit/ntfy-topic-locked.mjs [--dry-run] [--state=PATH] [--json]
// --dry-run: probe and print, write no state, send no page.
// State: NTFY_LOCK_STATE, else /var/lib/sourcelibrary/ntfy-topic-locked.json, else ~/.sourcelibrary/ntfy-topic-locked.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const REFUSED = new Set([401, 403]);
const DAY_MS = 24 * 3600 * 1000;

/** One probe's outcome: 'refused' | 'accepted' | 'unknown'. Pure. */
export function classify(status) {
  if (REFUSED.has(status)) return 'refused';
  if (status === 200 || status === 400) return 'accepted'; // 400 = past the access check, rejected only for the bad priority
  return 'unknown';
}

/** The verdict for this run, from the two probe outcomes and the stored state. Pure. */
export function verdict({ post, read }, state = {}, now = new Date()) {
  if (post === 'unknown' || read === 'unknown') return { verdict: 'UNKNOWN', exit: 2, page: null, state };
  if (post === 'refused' && read === 'refused') {
    const first = !state.locked_since;
    const next = { ...state, locked_since: state.locked_since || now.toISOString(), last_locked_at: now.toISOString(), open_paged_at: null };
    return {
      verdict: 'LOCKED', exit: 0, state: next,
      page: first || state.open_paged_at
        ? { Title: 'ntfy alarm topic: locked', Priority: 'low', Tags: 'lock', body: 'Anonymous post and read are both refused (403). The token check passes (#444).' }
        : null,
    };
  }
  const what = [post === 'accepted' ? 'post' : null, read === 'accepted' ? 'read' : null].filter(Boolean).join(' and ');
  if (!state.locked_since) return { verdict: 'NOT LOCKED', exit: 0, page: null, state, what };
  const due = !state.open_paged_at || now.getTime() - Date.parse(state.open_paged_at) >= DAY_MS;
  return {
    verdict: 'OPEN AGAIN', exit: 1, what,
    state: { ...state, open_paged_at: due ? now.toISOString() : state.open_paged_at },
    page: due
      ? { Title: 'ntfy alarm topic is OPEN again', Priority: 'high', Tags: 'unlock,warning', body: `An anonymous ${what} was accepted. The topic was locked since ${state.locked_since}. Anyone can post fake alarms to every Claude session and the phone until it is reserved again (ntfy.sh account settings, deny-all). #444` }
      : null,
  };
}

async function probe(url, init) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000), redirect: 'manual' });
    await res.body?.cancel?.();
    return { status: res.status };
  } catch (e) {
    return { status: 0, error: String(e?.message || e) };
  }
}

function statePath(arg) {
  if (arg) return [arg];
  return [process.env.NTFY_LOCK_STATE, '/var/lib/sourcelibrary/ntfy-topic-locked.json', path.join(os.homedir(), '.sourcelibrary', 'ntfy-topic-locked.json')].filter(Boolean);
}
function readState(paths) {
  for (const p of paths) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { /* next */ } }
  return {};
}
function writeState(paths, state) {
  for (const p of paths) {
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(state, null, 2) + '\n'); return p; } catch { /* next */ }
  }
  return null;
}

async function main(argv) {
  const has = (f) => argv.includes(`--${f}`);
  const stateArg = argv.find((a) => a.startsWith('--state='))?.slice(8);
  const topic = ntfyUrl();
  // Anonymous on purpose: plain fetch, never ntfyFetch, so no Authorization header.
  const [p, r] = await Promise.all([
    probe(topic, { method: 'POST', headers: { Priority: 'not-a-priority', Title: 'ntfy-topic-locked probe' }, body: 'probe' }),
    probe(`${topic}/json?poll=1&since=1m`, { method: 'GET' }),
  ]);
  const paths = statePath(stateArg);
  const before = readState(paths);
  const v = verdict({ post: classify(p.status), read: classify(r.status) }, before);
  const line = `${new Date().toISOString()} ntfy-topic-locked: ${v.verdict} (anonymous post ${p.status || p.error}, read ${r.status || r.error})${v.what ? `; accepted: ${v.what}` : ''}`;
  if (has('json')) console.log(JSON.stringify({ ...v, post_status: p.status, read_status: r.status }));
  else console.log(line);
  if (has('dry-run')) return v.exit;
  if (v.verdict !== 'UNKNOWN') writeState(paths, v.state);
  if (v.page) {
    const { body, ...headers } = v.page;
    await ntfyPost(null, { headers, body }, { src: 'ntfy-topic-locked.mjs' }).catch((e) => console.error(`ntfy page failed: ${e.message}`));
  }
  return v.exit;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
