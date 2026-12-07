#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/token-usage-push.mjs (/admin/tokens) and readClaude in
//   scripts/analytics/spend-vs-output.mjs each re-read 15 days of raw transcripts on every run and keep nothing; the
//   ops repo's ~/tools/claude-limits/per_session.py is laptop-only. None writes a count that outlives the transcript.
//   This is the count both of them now read first; it reuses their pricing (priceUsage), lane (claudeLane) and
//   deduplication rules rather than restating them.
/**
 * Claude usage ledger (#367). Counts Claude Code transcripts AT THE SOURCE, so a transcript can leave the box within
 * a day or two instead of being kept 16 days only so that /admin/tokens and spend-vs-output could re-read it (Derek
 * 2026-12-02: "move even more off disk. Can't the count happen when each job is done?").
 *
 *   node scripts/workers/claude-usage-ledger.mjs                 # update: count what was written since the last run
 *   node scripts/workers/claude-usage-ledger.mjs --check <dir>…  # exit 0 only if every transcript in them is counted
 *   node scripts/workers/claude-usage-ledger.mjs --sum --since=YYYY-MM-DD --until=YYYY-MM-DD [--raw]
 *                                                                # totals by day from the ledger (or from raw files)
 *
 * WHAT IT READS: every *.jsonl under every Claude home's projects/ (/root/.claude, /root/.claude-NAME), following the
 * links step 1g leaves when it moves a folder to a second disk (token-usage-push did not follow them, so main and
 * cloudlayer were nearly absent from /admin/tokens). Each file is read from the byte where the last run stopped, up to
 * its last complete line; a file that shrank is read again from 0 (the seen-id set below keeps that from counting
 * twice).
 *
 * WHAT IT COUNTS, exactly as the two readers did: an assistant line with message.id and usage, model not
 * <synthetic>, counted once per message id across the whole box (one message spans several lines that repeat its
 * usage; a resumed session can repeat old messages). The ids counted are kept by message day in seen/<day>.ids, and
 * an id is looked up on its day and the days either side (a message's lines can straddle midnight).
 *
 * WHAT IT WRITES ($LEDGER_DIR, default /var/log/sourcelibrary/claude-usage; append-only):
 *   <write day>.jsonl  one row per (message day, home, account, model, project dir, session, subagent?) per run:
 *                      requests, input/output/cache_read/cache_write tokens (cw1/cw5 split as priced), $-eq at list
 *                      price, and the /admin/tokens signals (context sums, big/huge-context cost, polls, per-hour cost,
 *                      the session's boot context). Rows are DELTAS: a reader sums them.
 *   seen/<day>.ids     "<run> <message id>" per counted message.
 *   state.json         per file: bytes counted, lane, the sleep/poll flag; covers_from; runs voided by a crash.
 * A run writes state.pending first, then its rows and ids, then the new offsets. A run that died in between is voided
 * by the next one (its rows and ids are ignored by every reader, and its bytes are read again), so a crash never
 * counts twice and never loses a count.
 *
 * covers_from: the first run counts every file written in the WINDOW_DAYS before it. Days before covers_from are not
 * the ledger's: a reader takes those from raw transcripts (there are none left by then, in practice).
 *
 * Nothing acts on these rows except the two readers; $0, no network, no model call.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { priceUsage, accountOf, readLoginTimeline, loginAt, claudeHomes } from '../maintenance/token-usage-push.mjs';
import { claudeLane, normUsage } from '../analytics/spend-vs-output.mjs';

export const WINDOW_DAYS = 16; // the first run counts files written this far back: /admin/tokens reads 15 days
const BIG_CONTEXT = 200_000;
const HUGE_CONTEXT = 400_000;
const VOIDED_KEEP = 200;
const CHUNK_BYTES = Number(process.env.CLAUDE_USAGE_LEDGER_CHUNK_BYTES) || 2e9;

export function defaultLedgerDir() {
  if (process.env.CLAUDE_USAGE_LEDGER_DIR) return process.env.CLAUDE_USAGE_LEDGER_DIR;
  return '/var/log/sourcelibrary/claude-usage';
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const startOf = (day) => Date.parse(`${day}T00:00:00Z`);

/** Every *.jsonl under a projects root, as readClaude walks it: links followed, at most 4 folders deep. */
export function* walkTranscripts(dir, depth = 0) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
    else if ((e.isDirectory() || e.isSymbolicLink()) && depth < 4) yield* walkTranscripts(p, depth + 1);
  }
}

// ── state, lock, seen ids ────────────────────────────────────────────────────────────────────────────────────────
export function readState(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')); } catch { return null; }
}
function writeState(dir, st) {
  const f = path.join(dir, 'state.json');
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(st));
  fs.renameSync(`${f}.tmp`, f);
}

/** A lock folder holding the owner's pid. A dead owner's lock is taken over. Waits up to waitMs. */
async function lock(dir, waitMs) {
  const d = path.join(dir, '.lock');
  const until = Date.now() + waitMs;
  for (;;) {
    try { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'pid'), String(process.pid)); return () => fs.rmSync(d, { recursive: true, force: true }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(d, 'pid'), 'utf8')); } catch { /* being written */ }
    let alive = false;
    if (pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
    let age = 0;
    try { age = Date.now() - fs.statSync(d).mtimeMs; } catch { continue; }
    if ((pid && !alive) || (!pid && age > 60_000)) { fs.rmSync(d, { recursive: true, force: true }); continue; }
    if (Date.now() > until) return null;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function makeSeen(dir, voided) {
  const days = new Map();
  const fresh = new Map(); // day -> [ids] added this run
  const load = (day) => {
    let s = days.get(day);
    if (s) return s;
    s = new Set();
    let text = '';
    try { text = fs.readFileSync(path.join(dir, 'seen', `${day}.ids`), 'utf8'); } catch { /* none yet */ }
    for (const l of text.split('\n')) {
      const i = l.indexOf(' ');
      if (i > 0 && !voided.has(l.slice(0, i))) s.add(l.slice(i + 1));
    }
    days.set(day, s);
    return s;
  };
  const near = (day, k) => new Date(startOf(day) + k * 864e5).toISOString().slice(0, 10);
  return {
    // One message's lines can straddle midnight (seen on gex45: msg_011ChY8… at 11-29 23:59 and 11-30 00:00), so the
    // day before and after are checked too; the raw readers' seen set is global.
    has: (day, id) => load(day).has(id) || load(near(day, -1)).has(id) || load(near(day, 1)).has(id),
    add: (day, id) => { load(day).add(id); const f = fresh.get(day) ?? []; f.push(id); fresh.set(day, f); },
    flush: (run) => {
      fs.mkdirSync(path.join(dir, 'seen'), { recursive: true });
      for (const [day, ids] of fresh) fs.appendFileSync(path.join(dir, 'seen', `${day}.ids`), ids.map((id) => `${run} ${id}\n`).join(''));
    },
  };
}

// ── counting ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Rows of one run, keyed by message day x home x account x model x project x session x sub. */
export function newRun(run) {
  return { run, rows: new Map() };
}

/**
 * One transcript line. `ctx` = { home, account, accountAt, project, session, sub }; `fst` = the file's state
 * ({ lane, pre, sleep }), carried between runs. Mirrors token-usage-push countRequest/feedLine and readClaude.
 */
export function countLine(R, seen, line, ctx, fst) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (fst.pre == null && d.type === 'user') {
    const c = d.message?.content;
    const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => b?.type === 'text')?.text ?? '') : '';
    fst.pre = /^Reply with exactly: OK/.test(t) ? 1 : 0;
  }
  const m = d.message;
  if (!m) return;
  const ms = Date.parse(d.timestamp);
  const u = m.usage;
  if (u && m.id && m.model !== '<synthetic>' && Number.isFinite(ms)) {
    const day = dayOf(ms);
    if (!seen.has(day, m.id)) {
      seen.add(day, m.id);
      fst.lane ??= claudeLane(ctx.project, fst.pre ? 'Reply with exactly: OK' : '');
      const account = ctx.accountAt ? ctx.accountAt(ms) : ctx.account;
      const k = [day, ctx.home, account, m.model, ctx.project, ctx.session, ctx.sub ? 1 : 0].join('\u0001');
      let r = R.rows.get(k);
      if (!r) {
        R.rows.set(k, r = {
          run: R.run, day, home: ctx.home, account, model: m.model, project: ctx.project, lane: fst.lane, session: ctx.session, sub: ctx.sub ? 1 : 0,
          req: 0, req_tok: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cw1: 0, cw5: 0, cost: 0,
          ctx_sum: 0, max_ctx: 0, big: 0, huge: 0, polls: 0, poll_cost: 0, first: null, last: null, boot: null, hours: {},
        });
      }
      const { parts, cost, context } = priceUsage(u, m.model);
      const iso = new Date(ms).toISOString();
      r.req += 1; r.cost += cost;
      const nu = normUsage(u);
      if (nu) { r.req_tok += 1; r.input += nu.input; r.output += nu.output; r.cache_read += nu.cache_read; r.cache_write += nu.cache_write; }
      const cc = u.cache_creation || null;
      r.cw1 += cc ? cc.ephemeral_1h_input_tokens || 0 : 0;
      r.cw5 += cc ? cc.ephemeral_5m_input_tokens || 0 : u.cache_creation_input_tokens || 0;
      r.ctx_sum += context; r.max_ctx = Math.max(r.max_ctx, context);
      if (context > BIG_CONTEXT) r.big += cost;
      if (context > HUGE_CONTEXT) r.huge += cost;
      if (!r.first || iso < r.first) { r.first = iso; r.boot = context; }
      if (!r.last || iso > r.last) r.last = iso;
      const h = iso.slice(11, 13);
      r.hours[h] = (r.hours[h] || 0) + cost;
      if (fst.sleep) { r.polls += 1; r.poll_cost += parts.read; fst.sleep = 0; }
    }
  }
  // After counting: the message that asks to sleep was sent before the wait, so the poll is the next one.
  if (d.type === 'assistant' && Array.isArray(m.content)) {
    for (const b of m.content) if (b?.type === 'tool_use' && b.name === 'Bash' && /\bsleep\s+\d/.test(b.input?.command || '')) fst.sleep = 1;
  }
}

/** Reads bytes [from, to) of a file as lines; returns the offset just past the last complete line read. */
async function readLines(file, from, to, onLine, takeTail) {
  if (to <= from) return from;
  const stream = fs.createReadStream(file, { start: from, end: to - 1 });
  let off = from;
  let buf = Buffer.alloc(0);
  for await (const chunk of stream) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let i;
    let start = 0;
    while ((i = buf.indexOf(10, start)) !== -1) {
      onLine(buf.toString('utf8', start, i));
      off += i - start + 1;
      start = i + 1;
    }
    buf = buf.subarray(start);
  }
  // A last line with no newline is complete only once the file has gone quiet (takeTail).
  if (buf.length && takeTail) { onLine(buf.toString('utf8')); off += buf.length; }
  return off;
}

/**
 * Counts what was written since the last run. Returns { files, read_bytes, rows, run, covers_from } or null when
 * another run holds the lock past waitMs.
 */
export async function updateLedger({ dir = defaultLedgerDir(), homes = claudeHomes(), now = Date.now(), waitMs = 15 * 60_000, chunkBytes = CHUNK_BYTES, log = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const unlock = await lock(dir, waitMs);
  if (!unlock) return null;
  try {
    const st = readState(dir) ?? { v: 1, host: os.hostname(), created_at: new Date(now).toISOString(), covers_from: dayOf(now - (WINDOW_DAYS - 1) * 864e5), voided: [], files: {} };
    if (st.pending) { // the last run died after writing some rows or ids: they no longer count, and its bytes are read again
      st.voided = [...(st.voided || []), st.pending].slice(-VOIDED_KEEP);
      log(`voided run ${st.pending} (it died before saving its offsets)`);
      delete st.pending;
      writeState(dir, st);
    }
    const voided = new Set(st.voided || []);
    const runBase = `${new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15)}-${process.pid}-${Math.random().toString(16).slice(2, 6)}`;
    let part = 0;
    let R = newRun(runBase);
    const seen = makeSeen(dir, voided);
    const startMs = startOf(st.covers_from);
    const timeline = readLoginTimeline();
    const files0 = st.files;
    const next = { ...files0 }; // files not reached yet keep their offsets if a chunk is committed early
    const walked = new Set();
    let files = 0, readBytes = 0, sinceCommit = 0, nRows = 0, nReq = 0;
    // pending first, then rows and ids, then the offsets: a run that dies in between is voided by the next one.
    const commit = (final) => {
      const rows = [...R.rows.values()].map((r) => ({ ...r, cost: +r.cost.toFixed(6), big: +r.big.toFixed(6), huge: +r.huge.toFixed(6), poll_cost: +r.poll_cost.toFixed(6), hours: Object.fromEntries(Object.entries(r.hours).map(([h, c]) => [h, +c.toFixed(6)])) }));
      st.pending = R.run;
      writeState(dir, st);
      if (rows.length) fs.appendFileSync(path.join(dir, `${dayOf(now)}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      seen.flush(R.run);
      // Files gone from disk (archived, reaped) leave the state at the end; their counts stay in the rows.
      st.files = final ? Object.fromEntries(Object.entries(next).filter(([f]) => walked.has(f))) : { ...next };
      st.last_run = R.run;
      st.last_run_at = new Date(now).toISOString();
      delete st.pending;
      writeState(dir, st);
      nRows += rows.length; nReq += rows.reduce((a, r) => a + r.req, 0);
      R = newRun(`${runBase}-${++part}`);
      sinceCommit = 0;
    };
    for (const home of homes) {
      const account = accountOf(home);
      const accountAt = timeline.length && home === path.join(os.homedir(), '.claude') ? (ms) => loginAt(timeline, ms) : null;
      const root = path.join(home, 'projects');
      for (const f of walkTranscripts(root)) {
        let s;
        try { s = fs.statSync(f); } catch { continue; }
        const prev = files0[f];
        if (!prev && s.mtimeMs < startMs) continue; // before covers_from: not the ledger's
        walked.add(f);
        const fst = prev ? { ...prev } : { off: 0 };
        if (s.size < (fst.off || 0)) { fst.off = 0; fst.sleep = 0; } // replaced or truncated: read again, seen ids hold the count
        const rel = path.relative(root, f).split(path.sep);
        const ctx = { home: path.basename(home), account, accountAt, project: rel[0], session: (rel[1] || '').replace(/\.jsonl$/, ''), sub: rel.includes('subagents') };
        const quiet = now - s.mtimeMs > 864e5;
        if (s.size > (fst.off || 0)) {
          try {
            const off = await readLines(f, fst.off || 0, s.size, (l) => countLine(R, seen, l, ctx, fst), quiet);
            readBytes += off - (fst.off || 0); sinceCommit += off - (fst.off || 0);
            fst.off = off;
            files += 1;
          } catch { /* reaped mid-read: keep the old offset */ }
        }
        fst.size = s.size; fst.mtime = Math.round(s.mtimeMs);
        next[f] = fst;
        // A first run on a big box reads tens of GB: commit every CHUNK so a timeout loses one chunk, not the run.
        if (sinceCommit > chunkBytes) { commit(false); log(`committed ${(readBytes / 1e9).toFixed(1)} GB so far`); }
      }
    }
    commit(true);
    return { run: runBase, files, read_bytes: readBytes, rows: nRows, requests: nReq, covers_from: st.covers_from, tracked: Object.keys(st.files).length };
  } finally {
    unlock();
  }
}

/**
 * Ledger rows whose message day is in [since, until], minus voided and pending runs. { rows, covers_from } or null
 * when this box has no ledger. A row for day D is written on D or later, so only files named since or later are read.
 */
export function readLedger({ dir = defaultLedgerDir(), since, until }) {
  const st = readState(dir);
  if (!st) return null;
  const skip = new Set([...(st.voided || []), ...(st.pending ? [st.pending] : [])]);
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f) && f.slice(0, 10) >= since); } catch { return null; }
  const rows = [];
  for (const n of names.sort()) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, n), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l) continue;
      let r;
      try { r = JSON.parse(l); } catch { continue; }
      if (skip.has(r.run) || r.day < since || (until && r.day > until) || r.day < st.covers_from) continue;
      rows.push(r);
    }
  }
  return { rows, covers_from: st.covers_from, last_run_at: st.last_run_at || null };
}

/**
 * Whether every transcript under each folder is fully counted: its bytes all read, or written before covers_from
 * (never the ledger's, and no reader's window). Pass the folder as projects/<F> (the path the ledger walks, through
 * step 1g's link), not the link's target. { ok, why } per folder. transcripts-to-r2.py makes the same check itself.
 */
export function checkCounted(dir, folders) {
  const st = readState(dir);
  return folders.map((folder) => {
    if (!st) return { folder, ok: false, why: `no ledger state in ${dir}` };
    if (st.pending) return { folder, ok: false, why: 'a ledger run is in progress' };
    const startMs = startOf(st.covers_from);
    for (const f of walkTranscripts(folder)) {
      let s;
      try { s = fs.statSync(f); } catch { continue; }
      const rec = st.files[f];
      if (rec && rec.off >= s.size) continue;
      if (!rec && s.mtimeMs < startMs) continue;
      return { folder, ok: false, why: `${path.relative(folder, f)} not counted (${rec ? `${rec.off} of ${s.size} bytes` : 'never read'})` };
    }
    return { folder, ok: true, why: '' };
  });
}

// ── raw totals, for the ledger-vs-raw check ──────────────────────────────────────────────────────────────────────
/** Totals by day straight from the raw transcripts, with the same rules (a fresh seen set, nothing written). */
export async function rawTotals({ homes = claudeHomes(), since, until }) {
  const ids = new Set();
  const seen = { has: (day, id) => ids.has(id), add: (day, id) => ids.add(id) };
  const R = newRun('raw');
  const sinceMs = startOf(since);
  for (const home of homes) {
    const account = accountOf(home);
    const root = path.join(home, 'projects');
    for (const f of walkTranscripts(root)) {
      try { if (fs.statSync(f).mtimeMs < sinceMs) continue; } catch { continue; }
      const rel = path.relative(root, f).split(path.sep);
      const ctx = { home: path.basename(home), account, accountAt: null, project: rel[0], session: (rel[1] || '').replace(/\.jsonl$/, ''), sub: rel.includes('subagents') };
      const fst = {};
      const stream = fs.createReadStream(f, 'utf8');
      stream.on('error', () => {});
      try { for await (const l of readline.createInterface({ input: stream, crlfDelay: Infinity })) countLine(R, seen, l, ctx, fst); } catch { /* reaped */ }
    }
  }
  return [...R.rows.values()].filter((r) => r.day >= since && r.day <= until);
}

export function totalsByDay(rows) {
  const by = new Map();
  for (const r of rows) {
    const t = by.get(r.day) ?? { day: r.day, req: 0, req_tok: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0 };
    for (const k of ['req', 'req_tok', 'input', 'output', 'cache_read', 'cache_write', 'cost']) t[k] += r[k];
    by.set(r.day, t);
  }
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day)).map((t) => ({ ...t, cost: +t.cost.toFixed(2) }));
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
  const dir = arg('dir', defaultLedgerDir());
  if (args.includes('--check')) {
    const folders = args.filter((a) => !a.startsWith('--'));
    const res = checkCounted(dir, folders);
    for (const r of res) console.log(`${r.ok ? 'counted' : 'NOT counted'} ${r.folder}${r.why ? `: ${r.why}` : ''}`);
    process.exit(res.every((r) => r.ok) ? 0 : 1);
  }
  if (args.includes('--sum')) {
    const since = arg('since'), until = arg('until', dayOf(Date.now()));
    const rows = args.includes('--raw') ? await rawTotals({ since, until }) : readLedger({ dir, since, until })?.rows ?? [];
    const t = totalsByDay(rows);
    console.log(JSON.stringify({ source: args.includes('--raw') ? 'raw' : 'ledger', since, until, days: t, total: totalsByDay(t.map((x) => ({ ...x, day: 'all' })))[0] ?? null }, null, 1));
    return;
  }
  const t0 = Date.now();
  const r = await updateLedger({ dir, log: (m) => console.error(`[claude-usage-ledger] ${m}`) });
  if (!r) { console.error(`[claude-usage-ledger] ${new Date().toISOString()} another run holds ${dir}/.lock; nothing counted`); process.exit(75); }
  if (!args.includes('--quiet') || r.rows) console.log(`[claude-usage-ledger] ${new Date().toISOString()} ${r.files} file(s) read, ${(r.read_bytes / 1e6).toFixed(1)} MB, ${r.requests} request(s) in ${r.rows} row(s), ${r.tracked} tracked, covers from ${r.covers_from} (${Math.round((Date.now() - t0) / 1000)} s)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(String(e?.stack || e).slice(0, 800)); process.exit(1); });
}
