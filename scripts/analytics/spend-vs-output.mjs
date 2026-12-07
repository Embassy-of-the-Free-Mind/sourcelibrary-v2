#!/usr/bin/env node
// PRIOR ART: ops repo reports/usage-audit-2026-11-29/ (parse.py, calls.py, lanes.py, usagewalk.py) is the one-off
// 11-29 audit (#1320, #1321) this turns into a daily job; it read the same files by hand and wrote no rows.
// scripts/eval/agy-per-call-7503/tokens.mjs prices one eval's arms from their metas, not the lanes by day.
// scripts/eval/estimator/ocr/meter_quota_share.py turns pool readings into a share per call, not tokens per lane.
// scripts/lib/qa-streams.mjs counts QA calls and flagged pages for the week (read here for QA units), no tokens.
// scripts/audit/model-usage-snapshot.mjs counts page writes by engine, no tokens. None joins tokens to output.
/**
 * Spend vs output per pipeline stage (v3 #1330). One row per UTC day x box x stage x lane x model: calls, input /
 * output / thinking / cache tokens, and whether each token figure is MEASURED (the CLI's own usage, logged by the lane)
 * or ESTIMATED (and on what basis). Output units come from the database, never from lane logs.
 *
 *   node --env-file=.env.production.local scripts/analytics/spend-vs-output.mjs [--days=8] [--box=main] [--units] [--apply] [--json]
 *
 * TOKENS (this box's files; run on each box):
 *   - the agy job ledger, /root/agy-quota/jobs/<day>.csv: one row per agy model request (`at,job,model`). It is the
 *     call count. It records a call BEFORE it is sent, so a call refused by a locked model is still a row (agy-cli.mjs
 *     ledgerGate runs before agyBlocked): the ledger is an upper bound on requests sent.
 *   - measured agy usage: every calls.jsonl under the job roots (one row per call, `usage` an object or a list), the
 *     per-page *.meta.json of a run dir that has no calls.jsonl (`call_usage` or `usage`), usage rows of
 *     /var/log/sourcelibrary/agy-calls.jsonl for jobs no run dir covers, and the per-book "in X out Y tok" lines of
 *     enrich-agy.log*. From agy-quota/usage/<day>.jsonl when agy-cli.mjs writes it (the usage-logging PR, #1330 item 7).
 *   - Claude: assistant turns of every transcript under every /root/.claude, .claude-NAME projects dir (deduplicated by message id),
 *     read from the claude-usage ledger (scripts/workers/claude-usage-ledger.mjs, counted once when written, v3 #367) and from raw
 *     transcripts only for days before the ledger began; and Claude usage in the same calls.jsonl files (sealed lanes).
 *   An agy stage's ESTIMATE: where the ledger has more requests than the logs measured, the missing requests are priced
 *   at the measured mean per request of the same stage and model (pooled over the window); a stage with no measured
 *   request at all is priced at the mean of every measured request of that model (`basis` says which, with n).
 *
 * UNITS (--units; run on main, covers every box): pages whose OCR or English was written in the day (pages.ocr /
 * translation .updated_at, by engine.run.host -> box name from infrastructure/machines.json), books whose summary was
 * generated (books.summary.generated_at), and model QA checks (book_checks pages judged and flagged by checked_at).
 *
 * WRITES (--apply only) ops_reports `spend-vs-output:<box>:<day>` and `spend-vs-output:units:<day>`. Nothing acts on
 * them: the weekly progress email (ops repo reports/progress-view) reads them. Read-only otherwise, $0, no model call.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

// ── stage of a lane or job name ──────────────────────────────────────────────────────────────────────────────────
// Order matters: the first match wins. A heuristic on names, said so wherever the table is shown.
export const STAGE_RULES = [
  [/enrich/, 'enrich'],
  [/seam/, 'seam'],
  [/translate|xunzi|reader-req|localize|tr-finish|tr-first/, 'translate'],
  [/split|pipeline-orchestrator/, 'ocr:split'],
  [/re-?read|loop-/, 'ocr:reread'],
  [/judge|adjudicate|gap-validation|paired|^pf-|spare-pf|quality|^qs-|blind|audit|spot-check|review/, 'qa'],
  [/repair|spare-fix|correct|by-eye|withhold/, 'repair'],
  [/cli-ocr-first|first-read|ocr-first|kor-print|paddle|lighton|gpu-print/, 'ocr:first'],
  [/cli-ocr-lane/, 'ocr:lane'],
  [/ocr/, 'ocr:other'],
  [/import|acquir|archiv|catalog|scanner|ingest|harvest/, 'acquire'],
  [/preflight/, 'claude:preflight'],
  [/image-extract|picture/, 'pictures'], // the picture lane (image-extract-worker), priced on its own by pipeline-runway (#1577)
];
export function stageOf(name) {
  const n = String(name || '').toLowerCase();
  for (const [re, s] of STAGE_RULES) if (re.test(n)) return s;
  return 'other';
}
export const STAGE_LABEL = {
  acquire: 'Acquire / import', 'ocr:first': 'OCR first read', 'ocr:lane': 'OCR lane (finish-first + re-read)', 'ocr:reread': 'OCR re-read',
  'ocr:split': 'Split detection', 'ocr:other': 'OCR, other', seam: 'Seam pass', translate: 'Translate', enrich: 'Enrich (summary, index)',
  qa: 'QA (judges, checks)', repair: 'Repair', 'claude:preflight': 'Claude job preflight', pictures: 'Picture extraction', other: 'Other Claude jobs',
};

/** A lane name from a dated job or run name: dates and run stamps dropped. */
export const laneOf = (s) => String(s || '').replace(/-20\d\d-?\d\d-?\d\d.*$/, '').replace(/-\d{8,}.*$/, '').replace(/[-_.]+$/, '') || '(unnamed)';

// ── usage in any of the shapes our lanes log ────────────────────────────────────────────────────────────────────
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** {input, output, thinking, cache_read, cache_write} from an agy, claude -p or Anthropic usage object; null if none. */
export function normUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const t = {
    input: num(u.input ?? u.input_tokens ?? u.in),
    output: num(u.output ?? u.output_tokens ?? u.out),
    thinking: num(u.thinking ?? u.thinking_tokens),
    cache_read: num(u.cache_read ?? u.cache_read_tokens ?? u.cache_read_input_tokens ?? u.cache),
    // Claude's usage has cache_creation as an OBJECT (the 5 min / 1 h split) beside cache_creation_input_tokens, so
    // a number there is agy's; an object is summed only when the flat total is absent. Until v3 #367 the object won
    // the ?? and every Claude transcript counted 0 cache-write tokens.
    cache_write: typeof u.cache_creation === 'number' ? u.cache_creation
      : u.cache_creation_input_tokens != null ? num(u.cache_creation_input_tokens)
        : u.cache_creation && typeof u.cache_creation === 'object' ? num(u.cache_creation.ephemeral_5m_input_tokens) + num(u.cache_creation.ephemeral_1h_input_tokens)
          : num(u.cache_write),
  };
  return t.input + t.output + t.cache_read + t.cache_write > 0 ? t : null;
}
const TOK = ['input', 'output', 'thinking', 'cache_read', 'cache_write'];
/** Tokens a request carried: input + cache read + cache write + output. Thinking is shown on its own (agy counts it
 *  apart from output, and whether it is inside agy's total is not documented). */
export const tokensOf = (t) => t.input + t.cache_read + t.cache_write + t.output;

// ── the accumulator: key = day|stage|lane|model|source ─────────────────────────────────────────────────────────
function makeAcc() {
  const m = new Map();
  const add = (day, stage, lane, model, source, { calls = 0, requests = 0, usage = null } = {}) => {
    const k = [day, stage, lane, model, source].join('|');
    let r = m.get(k);
    if (!r) { r = { day, stage, lane, model, source, calls: 0, requests: 0, measured_requests: 0, input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0 }; m.set(k, r); }
    r.calls += calls; r.requests += requests;
    if (usage) { r.measured_requests += requests || 1; for (const f of TOK) r[f] += usage[f]; }
  };
  return { m, add };
}

// ── the per-book accumulator (v3 #1585): key = day|book|stage|model ──────────────────────────────────────────────
/**
 * Calls a lane's own log ties to a book (a meta's or calls.jsonl row's `book_id`, an enrich log line). One row per
 * day x book x stage x model: calls, pages, tokens, first and last call time. These are ATTRIBUTIONS of calls the
 * table already counts, never added to it; the remainder (table minus books) is unattributed overhead, and
 * book-cost-ledger.mjs shows its share.
 */
export function makeBookAcc() {
  const m = new Map();
  const add = (day, book, stage, model, { calls = 1, pages = 1, usage = null, at = null } = {}) => {
    if (!book || !usage) return;
    const k = [day, book, stage, model].join('|');
    let r = m.get(k);
    if (!r) { r = { day, book_id: String(book), stage, model, calls: 0, pages: 0, input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0, first_at: null, last_at: null }; m.set(k, r); }
    r.calls += calls; r.pages += pages;
    for (const f of TOK) r[f] += usage[f];
    if (at) { if (!r.first_at || at < r.first_at) r.first_at = at; if (!r.last_at || at > r.last_at) r.last_at = at; }
  };
  return { m, add };
}

/**
 * The key of the CALL a per-page meta belongs to (v3 #1585). A multi-page call writes its usage on every page's meta
 * (cli-ocr: `call_id`, `call_page_ids`; cli-translate: `folio_block`), so a meta is one call only the first time its
 * key is seen. Metas with no call field fall back to book + start time + the usage itself: two calls sharing all
 * three are the same call.
 */
export function metaCallKey(d) {
  if (d.call_id) return `id:${d.call_id}`;
  if (Array.isArray(d.call_page_ids) && d.call_page_ids.length > 1) return `pages:${d.call_page_ids.join(',')}`;
  if (Array.isArray(d.folio_block?.page_ids) && d.folio_block.page_ids.length > 1) return `pages:${d.folio_block.page_ids.join(',')}|${d.started_at || ''}`;
  return `sig:${d.book_id || ''}|${d.started_at || d.finished_at || ''}|${JSON.stringify(d.call_usage ?? d.usage ?? null)}|${d.page_id || ''}`;
}
/** Pages one call read, from a meta or a calls.jsonl row. */
export const callPages = (d) => Number(d.call_pages) || (Array.isArray(d.call_page_ids) && d.call_page_ids.length) || (Array.isArray(d.folio_block?.page_ids) && d.folio_block.page_ids.length)
  || (Array.isArray(d.page_ids) && d.page_ids.length) || (Array.isArray(d.pages) && d.pages.length) || 1;

const inWindow = (day, since, until) => day && day >= since && day <= until;
function* lines(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return; }
  if (file.endsWith('.gz')) { try { buf = zlib.gunzipSync(buf); } catch { return; } }
  for (const l of buf.toString('utf8').split('\n')) if (l) yield l;
}
const json = (l) => { try { return JSON.parse(l); } catch { return null; } };

// ── sources ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function readLedger(acc, dir, since, until) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.csv$/.test(f) && inWindow(f.slice(0, 10), since, until)); } catch { return 0; }
  let n = 0;
  for (const f of files) for (const l of lines(path.join(dir, f))) {
    const [at, job, model] = l.split(',');
    if (!at || !model) continue;
    const lane = laneOf(job);
    acc.add(at.slice(0, 10), stageOf(lane), lane, model.trim(), 'agy-ledger', { calls: 1 }); n++;
  }
  return n;
}

// `sourcelibrary`: on l7a and cloudlayer the checkout lives inside /data/scratch/sl, and its committed eval
// calls.jsonl files get a fresh mtime on every pull.
const PRUNE = new Set(['worktrees', 'node_modules', 'claude-projects', 'public-mirror', '.git', 'results', 'sourcelibrary', 'sourcelibrary-v2']);
/** Run dirs under a job root, as {lane, files}: a calls.jsonl, or else the dir's *.meta.json. */
function* usageFiles(root, sinceMs, skip, depth = 0, lane = null) {
  let ents;
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  const calls = ents.find((e) => e.isFile() && e.name === 'calls.jsonl');
  if (calls) {
    const p = path.join(root, calls.name);
    try { if (fs.statSync(p).mtimeMs >= sinceMs) yield { lane, file: p, kind: 'calls' }; } catch { /* gone */ }
  } else {
    for (const e of ents) {
      if (!e.isFile() || !e.name.endsWith('.meta.json')) continue;
      const p = path.join(root, e.name);
      try { if (fs.statSync(p).mtimeMs >= sinceMs) yield { lane, file: p, kind: 'meta' }; } catch { /* gone */ }
    }
  }
  if (depth >= 6) return;
  for (const e of ents) {
    const sub = path.join(root, e.name);
    if (!e.isDirectory() || PRUNE.has(e.name) || skip.has(sub)) continue; // another root is walked on its own
    // The lane is the first directory under the root (the second under a `jobs` root of the volume).
    yield* usageFiles(sub, sinceMs, skip, depth + 1, lane ?? e.name);
  }
}

/**
 * `books` (v3 #1585, optional): a makeBookAcc(); every call whose log names its book is attributed there too.
 * A multi-page call's metas are counted once (metaCallKey); before #1585 each page's meta added the whole call again.
 */
export function readRunDirs(acc, roots, since, until, books = null) {
  const sinceMs = Date.parse(`${since}T00:00:00Z`);
  const lanes = new Set();
  let n = 0, repeats = 0;
  const skip = new Set(roots.map((r) => path.resolve(r)));
  const seen = new Set();
  for (const r of roots) for (const { lane: l0, file, kind } of usageFiles(r, sinceMs, skip)) {
    const lane = laneOf(l0 || path.basename(r));
    if (kind === 'calls') {
      for (const l of lines(file)) {
        const d = json(l);
        // A row with neither model nor usage is an annotation of a call (a `guard` refusal), not a call.
        if (!d || (!d.model && !d.engine && !d.usage)) continue;
        const day = String(d.ts || d.at || d.time || d.started_at || '').slice(0, 10);
        if (!inWindow(day, since, until)) continue;
        if (d.call_id) { if (seen.has(`id:${d.call_id}`)) { repeats++; continue; } seen.add(`id:${d.call_id}`); }
        const model = String(d.model || d.engine || '?');
        const list = Array.isArray(d.usage) ? d.usage : [d.usage];
        const us = list.map(normUsage).filter(Boolean);
        const stage = stageOf(lane) === 'other' && d.stage ? stageOf(d.stage) : stageOf(lane);
        const req = Math.max(Number(d.calls) || 0, list.length, 1);
        if (!us.length) { acc.add(day, stage, lane, model, 'run-log', { requests: req }); continue; }
        const sum = Object.fromEntries(TOK.map((f) => [f, us.reduce((a, u) => a + u[f], 0)]));
        acc.add(day, stage, lane, model, 'run-log', { requests: req, usage: sum }); n++;
        books?.add(day, d.book_id || d.book, stage, model, { calls: req, pages: callPages(d), usage: sum, at: String(d.ts || d.at || d.started_at || '') || null });
        lanes.add(`${day}|${stage}`);
      }
    } else {
      let d = null;
      try { d = json(fs.readFileSync(file, 'utf8')); } catch { /* removed by its run since the walk */ }
      if (!d) continue;
      const day = String(d.started_at || d.finished_at || d.read_at || '').slice(0, 10);
      if (!inWindow(day, since, until)) continue;
      const list = Array.isArray(d.usage) ? d.usage : [d.call_usage ?? d.usage];
      const us = list.map(normUsage).filter(Boolean);
      if (!us.length) continue;
      const key = metaCallKey(d);
      if (seen.has(key)) { repeats++; continue; }
      seen.add(key);
      const sum = Object.fromEntries(TOK.map((f) => [f, us.reduce((a, u) => a + u[f], 0)]));
      const req = Math.max(Number(d.calls) || 0, us.length);
      acc.add(day, stageOf(lane), lane, String(d.model || '?'), 'run-log', { requests: req, usage: sum }); n++;
      books?.add(day, d.book_id, stageOf(lane), String(d.model || '?'), { calls: req, pages: callPages(d), usage: sum, at: d.started_at || d.finished_at || null });
      lanes.add(`${day}|${stageOf(lane)}`);
    }
  }
  return { n, covered: lanes, repeats };
}

/** agy-calls.jsonl rows that carry usage, for a day x stage no run dir measured (so nothing is counted twice). */
export function readCallLog(acc, file, since, until, covered) {
  let n = 0;
  for (const l of lines(file)) {
    const d = json(l);
    if (!d?.usage) continue;
    const day = String(d.ts || '').slice(0, 10);
    if (!inWindow(day, since, until)) continue;
    const lane = laneOf(d.job);
    const stage = stageOf(lane);
    if (covered.has(`${day}|${stage}`)) continue;
    const u = normUsage(d.usage);
    if (u) { acc.add(day, stage, lane, String(d.model || '?'), 'agy-call-log', { requests: 1, usage: u }); n++; }
  }
  return n;
}

/**
 * The per-call usage log agy-cli.mjs writes (one row per agy call; #1330 item 7). A day it covers whole (the file of
 * the day before exists too, so the day did not start before the logging did) takes its calls AND tokens from it:
 * that day's ledger rows and lane logs are dropped by the caller. A call a locked model refused (`not_called`) is no
 * request. The first, partial day is left to the ledger and the lane logs.
 */
export function readUsageLog(acc, dir, since, until) {
  let all = [];
  try { all = fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).map((f) => f.slice(0, 10)); } catch { return { n: 0, days: new Set() }; }
  const have = new Set(all);
  const prev = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
  const days = new Set(all.filter((day) => inWindow(day, since, until) && have.has(prev(day))));
  let n = 0;
  for (const day of days) for (const l of lines(path.join(dir, `${day}.jsonl`))) {
    const d = json(l);
    if (!d || d.not_called) continue;
    const lane = laneOf(d.job);
    const turns = Number(d.turns) || 1;
    acc.add(day, stageOf(lane), lane, String(d.model || '?'), 'agy-usage-log', { calls: turns, requests: turns, usage: normUsage(d.usage) }); n++;
  }
  return { n, days };
}

/** enrich-agy.log*: "[ENRICH] <iso> ..." opens a run; "  <book>: N call(s), ... in X out Y tok" is one book. */
export function readEnrichLogs(acc, dir, since, until, books = null) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^enrich-agy\.log(\.\d+)?(\.gz)?$/.test(f)); } catch { return 0; }
  let n = 0;
  for (const f of files) {
    let day = null, at = null;
    for (const l of lines(path.join(dir, f))) {
      const h = l.match(/^\[ENRICH\] ((\d{4}-\d\d-\d\d)T\S*)/);
      if (h) { day = h[2]; at = h[1]; continue; }
      const m = l.match(/^\s+([0-9a-f]{24}): (\d+) call\(s\),.* in (\d+) out (\d+) tok/);
      if (!m || !inWindow(day, since, until)) continue;
      const model = day < '2026-12-01' ? 'gemini-3.8-flash-low' : 'gemini-4-hydrogen-low'; // the enrich log names no model; v3 #1472 moved it
      const usage = { input: Number(m[3]), output: Number(m[4]), thinking: 0, cache_read: 0, cache_write: 0 };
      acc.add(day, 'enrich', 'enrich-agy', model, 'enrich-log', { requests: Number(m[2]), usage }); n++;
      books?.add(day, m[1], 'enrich', model, { calls: Number(m[2]), pages: 0, usage, at });
    }
  }
  return n;
}

/** The lane of a Claude transcript, from its project directory name. */
export function claudeLane(projectDir, firstUser = '') {
  if (/^Reply with exactly: OK/.test(firstUser)) return 'claude-preflight';
  let p = projectDir.replace(/^-mnt-HC-Volume-\d+-/, '').replace(/^-root-/, '').replace(/^-/, '');
  p = p.replace(/^sourcelibrary--claude-worktrees-/, '').replace(/^worktrees-/, '').replace(/^jobs-/, '').replace(/^(rc)?job-/, '');
  p = p.split(/-(tmp|claude-ws|ws)-/)[0];
  return laneOf(p.replace(/-(mv|cont|b)$/, ''));
}

/**
 * Claude requests, ledger first (v3 #367): `ledger` is claude-usage-ledger.mjs readLedger's { rows, covers_from }.
 * Its rows give every day from covers_from on; raw transcripts are read only for the window's days before that.
 * With no ledger (null), every day is read from raw transcripts, as before.
 */
export function readClaude(acc, homes, since, until, ledger = null) {
  let n = 0;
  if (ledger) {
    for (const r of ledger.rows) {
      if (!r.req_tok || !inWindow(r.day, since, until) || r.day < ledger.covers_from) continue;
      const usage = { input: r.input, output: r.output, thinking: 0, cache_read: r.cache_read, cache_write: r.cache_write };
      acc.add(r.day, stageOf(r.lane), r.lane, String(r.model || '?'), 'claude-transcript', { calls: r.req_tok, requests: r.req_tok, usage }); n++;
    }
    if (ledger.covers_from <= since) return n;
    until = new Date(Date.parse(`${ledger.covers_from}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
  }
  const sinceMs = Date.parse(`${since}T00:00:00Z`);
  const seen = new Set();
  const walk = function* (d, depth = 0) {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
      else if ((e.isDirectory() || e.isSymbolicLink()) && depth < 4) yield* walk(p, depth + 1);
    }
  };
  for (const home of homes) {
    const proj = path.join(home, 'projects');
    for (const file of walk(proj)) {
      try { if (fs.statSync(file).mtimeMs < sinceMs) continue; } catch { continue; }
      const projectDir = path.relative(proj, file).split(path.sep)[0];
      let first = null, lane = null;
      for (const l of lines(file)) {
        const d = json(l);
        if (!d) continue;
        if (first == null && d.type === 'user') {
          const c = d.message?.content;
          first = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => b?.type === 'text')?.text ?? '') : '';
        }
        if (d.type !== 'assistant') continue;
        const u = normUsage(d.message?.usage);
        const day = String(d.timestamp || '').slice(0, 10);
        if (!u || !inWindow(day, since, until)) continue;
        const id = d.message?.id || d.uuid;
        if (seen.has(id)) continue;
        seen.add(id);
        lane ??= claudeLane(projectDir, first || '');
        const st = stageOf(lane);
        acc.add(day, st, lane, String(d.message?.model || '?'), 'claude-transcript', { calls: 1, requests: 1, usage: u }); n++;
      }
    }
  }
  return n;
}

// ── fold sources into the table: one row per day x stage x lane x model, tokens marked ──────────────────────────
/**
 * rows: the accumulator's rows. Returns [{ day, stage, lane, model, calls, input, ..., tokens, tokens_basis, basis }].
 * agy (gemini) lanes: calls = the ledger's requests; tokens measured where logged; the rest estimated (see header).
 * Claude lanes and lanes with no ledger rows: calls = the measured requests, tokens measured.
 */
export function fold(rows) {
  const isAgy = (m) => /^gemini/i.test(m);
  // Pooled means: per stage x model and per model, over measured agy requests.
  const pool = new Map();
  const put = (k, r) => { const p = pool.get(k) ?? { n: 0, input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0 }; p.n += r.measured_requests; for (const f of TOK) p[f] += r[f]; pool.set(k, p); };
  for (const r of rows) if (r.measured_requests && isAgy(r.model)) { put(`${r.stage}|${r.model}`, r); put(`*|${r.model}`, r); }
  // Group by day x stage x model (the join between the ledger and the logs; lanes differ in naming across the two).
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.day}|${r.stage}|${r.model}`;
    const g = groups.get(k) ?? []; g.push(r); groups.set(k, g);
  }
  const out = [];
  const tot = (t) => t.input + t.cache_read + t.cache_write + t.output;
  for (const g of groups.values()) {
    const { day, stage, model } = g[0];
    const measured = g.filter((r) => r.measured_requests);
    const m = { n: 0, input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0 };
    for (const r of measured) { m.n += r.measured_requests; for (const f of TOK) m[f] += r[f]; }
    // The call count: the job ledger, or on a day it covers, the per-call usage log (which then measures every call).
    const ledger = g.filter((r) => r.source === 'agy-ledger' || r.source === 'agy-usage-log');
    const calls = ledger.reduce((a, r) => a + r.calls, 0);
    const lanes = [...new Set((ledger.length ? ledger : g).map((r) => r.lane))].sort();
    const lane = lanes.length > 3 ? `${lanes.slice(0, 3).join(', ')} +${lanes.length - 3}` : lanes.join(', ');
    const sources = [...new Set(measured.map((r) => r.source))].join('+');
    const row = { day, stage, lane, model, calls: calls || m.n || g.reduce((a, r) => a + r.requests, 0), measured_requests: m.n };
    if (!isAgy(model) || !calls || m.n >= calls) {
      Object.assign(row, Object.fromEntries(TOK.map((f) => [f, m[f]])));
      row.tokens_basis = m.n ? 'measured' : 'none';
      row.basis = m.n ? `measured: ${sources}, ${m.n} requests` : 'no usage logged';
      if (isAgy(model) && calls && m.n > calls) row.basis += ` (more than the ledger's ${calls}: a call logged as one ledger row ran several turns)`;
    } else {
      const missing = calls - m.n;
      const p = m.n ? m : (pool.get(`${stage}|${model}`) ?? pool.get(`*|${model}`));
      for (const f of TOK) row[f] = m[f] + (p && p.n ? Math.round(missing * p[f] / p.n) : 0);
      row.tokens_basis = !p || !p.n ? 'none' : m.n ? 'measured+estimated' : 'estimated';
      row.basis = !p || !p.n ? `no usage logged for ${calls} ledger requests, and none for ${model} to price them`
        : m.n ? `measured ${m.n} of ${calls} ledger requests (${sources}); the other ${missing} at their mean (${Math.round(tot(m) / m.n).toLocaleString('en-US')} tok/request)`
          : `estimated: ${calls} ledger requests at the window's measured mean for ${pool.has(`${stage}|${model}`) ? `${stage} on ${model}` : `all measured ${model} requests`} (${Math.round(tot(p) / p.n).toLocaleString('en-US')} tok/request, n=${p.n.toLocaleString('en-US')})`;
    }
    row.tokens = tot(row);
    out.push(row);
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || b.tokens - a.tokens);
}

/** The per-book accumulator as rows, tokens summed (input + cache + output, as `tokensOf`). */
export function bookRowsOf(books) {
  return [...books.m.values()].map((r) => ({ ...r, tokens: tokensOf(r) })).sort((a, b) => a.day.localeCompare(b.day) || a.book_id.localeCompare(b.book_id));
}

// ── units from the database ─────────────────────────────────────────────────────────────────────────────────────
/** Stages whose units the database records without a box (book summaries, book checks). */
export const BOXLESS_STAGES = new Set(['enrich', 'qa']);
export function boxOfHost(host, machines) {
  if (!host) return 'unattributed';
  for (const m of machines) if (m.name === host || (m.aliases || []).includes(host)) return m.name;
  return /macbook|\.local$/i.test(host) ? 'laptop' : 'other';
}
/** Stage of a page write, from its engine block. */
export function writeStage(field, { pipe, site, job, src }) {
  const s = `${pipe || ''} ${site || ''} ${job || ''}`.toLowerCase();
  if (/seam/.test(s)) return 'seam';
  if (field === 'translation') return /correct|by-eye|gloss|repair/.test(s) ? 'repair' : 'translate';
  if (/correct|by-eye|repair|withhold/.test(s)) return 'repair';
  if (/re-?read|reread/.test(s)) return 'ocr:reread';
  if (/split/.test(s)) return 'ocr:split';
  if (/first-read|kor-print|paddle|gpu-print/.test(s) || /paddle|lightonocr|batch_api|ia_djvu/.test(src || '')) return 'ocr:first';
  if (/cli-ocr/.test(s)) return 'ocr:lane';
  return 'ocr:other';
}

export async function readUnits(db, since, until, machines) {
  const lo = new Date(`${since}T00:00:00Z`), hi = new Date(Date.parse(`${until}T00:00:00Z`) + 864e5);
  const rows = [];
  for (const f of ['ocr', 'translation']) {
    const agg = await db.collection('pages').aggregate([
      { $match: { [`${f}.updated_at`]: { $gte: lo, $lt: hi } } },
      { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: `$${f}.updated_at` } }, host: `$${f}.engine.run.host`, pipe: `$${f}.pipeline`, site: `$${f}.engine.call_site`,
        job: { $arrayElemAt: [{ $split: [{ $ifNull: [`$${f}.engine.run.job_id`, ''] }, '-20'] }, 0] }, model: `$${f}.model`, src: `$${f}.source` }, n: { $sum: 1 } } },
    ], { maxTimeMS: 600000, hint: { [`${f}.updated_at`]: -1 } }).toArray();
    for (const r of agg) rows.push({ day: r._id.day, box: boxOfHost(r._id.host, machines), stage: writeStage(f, r._id), unit: f === 'ocr' ? 'pages transcribed' : 'pages translated', model: r._id.model || '?', lane: r._id.pipe || r._id.job || r._id.site || r._id.src || '?', n: r.n });
  }
  const sum = await db.collection('books').aggregate([
    { $match: { 'summary.generated_at': { $gte: lo, $lt: hi } } },
    { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: { $toDate: '$summary.generated_at' } } }, model: '$summary.model' }, n: { $sum: 1 } } },
  ], { maxTimeMS: 300000 }).toArray();
  for (const r of sum) rows.push({ day: r._id.day, box: 'unattributed', stage: 'enrich', unit: 'books enriched', model: r._id.model || '?', lane: 'summary', n: r.n });
  const qa = await db.collection('book_checks').aggregate([
    { $match: { 'reader.kind': 'model', checked_at: { $gte: lo, $lt: hi } } },
    { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: { $toDate: '$checked_at' } } }, method: '$method_id' }, judged: { $sum: { $size: { $ifNull: ['$pages_read', []] } } }, flagged: { $sum: { $size: { $ifNull: ['$page_findings', []] } } } } },
  ], { maxTimeMS: 300000 }).toArray();
  for (const r of qa) {
    rows.push({ day: r._id.day, box: 'unattributed', stage: 'qa', unit: 'pages judged', model: '?', lane: r._id.method, n: r.judged });
    rows.push({ day: r._id.day, box: 'unattributed', stage: 'qa', unit: 'pages flagged', model: '?', lane: r._id.method, n: r.flagged });
  }
  return rows.filter((r) => r.n > 0 && inWindow(r.day, since, until));
}

// ── main ────────────────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
  const flag = (n) => process.argv.includes(`--${n}`);
  const days = Number(arg('days', 8));
  const until = arg('until', new Date().toISOString().slice(0, 10));
  const since = new Date(Date.parse(`${until}T00:00:00Z`) - (days - 1) * 864e5).toISOString().slice(0, 10);
  const machines = JSON.parse(fs.readFileSync(path.join(ROOT, 'infrastructure/machines.json'), 'utf8')).machines;
  const box = arg('box', boxOfHost(os.hostname(), machines));
  const roots = (arg('roots', '/root/jobs,/data/scratch/sl,/mnt/HC_Volume_105839809/jobs,/mnt/HC_Volume_105839809') || '').split(',').filter((r) => fs.existsSync(r));
  const homes = (arg('claude-homes', '') || fs.readdirSync('/root').filter((d) => /^\.claude/.test(d)).map((d) => `/root/${d}`).join(',')).split(',').filter((h) => fs.existsSync(path.join(h, 'projects')));
  const logDir = arg('log-dir', '/var/log/sourcelibrary');
  const ledgerDir = arg('ledger', '/root/agy-quota/jobs');

  const acc = makeAcc();
  const t0 = Date.now();
  const counts = { ledger: readLedger(acc, ledgerDir, since, until) };
  const usageLog = readUsageLog(acc, path.join(path.dirname(ledgerDir), 'usage'), since, until);
  counts.usage_log = usageLog.n;
  // Until agy-cli.mjs logs every call, the ledger and the lanes' own logs are the measurement. A day the per-call log
  // covers whole drops both for agy (its ledger rows here, its lane-log rows after they are read).
  const skipDay = (r) => usageLog.days.has(r.day) && /^gemini/.test(r.model);
  for (const [k, r] of acc.m) if (r.source === 'agy-ledger' && usageLog.days.has(r.day)) acc.m.delete(k);
  const before = new Set(acc.m.keys());
  const books = makeBookAcc();
  const dirs = readRunDirs(acc, roots, since, until, books);
  counts.run_logs = dirs.n;
  counts.meta_repeats = dirs.repeats; // page metas of a call already counted (v3 #1585)
  counts.call_log = readCallLog(acc, path.join(logDir, 'agy-calls.jsonl'), since, until, dirs.covered);
  counts.enrich_log = readEnrichLogs(acc, logDir, since, until, books);
  // The claude-usage ledger (v3 #367), brought up to date first; --claude-homes or --raw-claude reads transcripts only.
  let ledger = null;
  if (!arg('claude-homes', '') && !flag('raw-claude')) {
    try {
      const L = await import('../workers/claude-usage-ledger.mjs');
      if (!(await L.updateLedger({ waitMs: 10 * 60e3 }))) console.error('[spend-vs-output] claude-usage ledger busy: reading it as it stands');
      ledger = L.readLedger({ since, until });
    } catch (e) {
      console.error(`[spend-vs-output] claude-usage ledger unusable here (${String(e?.message || e).slice(0, 160)}): reading raw transcripts`);
      ledger = null;
    }
    counts.claude_ledger_from = ledger?.covers_from ?? null;
  }
  counts.claude = readClaude(acc, homes, since, until, ledger);
  for (const [k, r] of acc.m) if (!before.has(k) && r.source !== 'claude-transcript' && skipDay(r)) acc.m.delete(k);
  const table = fold([...acc.m.values()]);
  const bookRows = bookRowsOf(books);
  counts.book_rows = bookRows.length;
  console.error(`[spend-vs-output] box ${box}, ${since}..${until}: ${JSON.stringify(counts)} source rows; ${table.length} table rows, ${new Set(bookRows.map((b) => b.book_id)).size} books (${Math.round((Date.now() - t0) / 1000)} s)`);

  let units = [];
  if (flag('units') || flag('apply')) {
    const { withMongo } = await import('../lib/mongo.mjs');
    await withMongo(async (db) => {
      if (flag('units')) units = await readUnits(db, since, until, machines);
      if (!flag('apply')) return;
      const now = new Date();
      // Every day of the window gets a row, an idle day an empty one: a reader (pipeline-runway.mjs) tells a box that
      // did no metered work from a box whose run never wrote (#1577).
      const byDay = new Map();
      for (let d = since; d <= until; d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)) byDay.set(d, []);
      for (const r of table) { const l = byDay.get(r.day) ?? []; l.push(r); byDay.set(r.day, l); }
      const booksByDay = new Map();
      for (const b of bookRows) { const l = booksByDay.get(b.day) ?? []; l.push(b); booksByDay.set(b.day, l); }
      for (const [day, rows] of byDay) {
        // `books` (v3 #1585): the day's calls a lane log ties to a book, a subset of `rows`; book-cost-ledger.mjs reads them.
        const bk = (booksByDay.get(day) ?? []).map(({ day: _d, ...b }) => b);
        await db.collection('ops_reports').replaceOne({ _id: `spend-vs-output:${box}:${day}` },
          { _id: `spend-vs-output:${box}:${day}`, kind: 'spend-vs-output', box, day, generated_at: now, generated_by: 'scripts/analytics/spend-vs-output.mjs', issue: 1330, rows, books: bk, books_version: 1 }, { upsert: true });
      }
      if (units.length) {
        const uDay = new Map();
        for (const r of units) { const l = uDay.get(r.day) ?? []; l.push(r); uDay.set(r.day, l); }
        for (const [day, rows] of uDay) {
          await db.collection('ops_reports').replaceOne({ _id: `spend-vs-output:units:${day}` },
            { _id: `spend-vs-output:units:${day}`, kind: 'spend-vs-output-units', day, generated_at: now, generated_by: 'scripts/analytics/spend-vs-output.mjs', issue: 1330, rows }, { upsert: true });
        }
      }
      console.error(`[spend-vs-output] wrote ops_reports spend-vs-output:${box}:<day> for ${byDay.size} day(s)${units.length ? ` and units for ${new Set(units.map((u) => u.day)).size}` : ''}`);
    });
  }

  if (flag('json')) { console.log(JSON.stringify({ box, since, until, counts, table, units, books: flag('books') ? bookRows : undefined }, null, 1)); return; }
  // Plain summary: the window by stage.
  const by = new Map();
  for (const r of table) {
    const s = by.get(r.stage) ?? { calls: 0, tokens: 0, measured: 0, bases: new Set() };
    s.calls += r.calls; s.tokens += r.tokens; if (r.tokens_basis === 'measured') s.measured += r.tokens; else if (r.tokens_basis === 'measured+estimated') s.measured += tokensOf(r) * (r.measured_requests / r.calls); s.bases.add(r.tokens_basis); by.set(r.stage, s);
  }
  const u = new Map();
  // Enrichment and QA units carry no box; an unattributed OCR write is a GPU or batch engine, not this box's tokens.
  for (const r of units.filter((x) => x.box === box || (x.box === 'unattributed' && BOXLESS_STAGES.has(x.stage)))) { const k = `${r.stage}|${r.unit}`; u.set(k, (u.get(k) ?? 0) + r.n); }
  const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n)));
  console.log(`stage                              calls     tokens  measured  output (${box}${units.length ? '' : '; run with --units for output'})`);
  for (const [s, v] of [...by].sort((a, b) => b[1].tokens - a[1].tokens)) {
    const outs = [...u].filter(([k]) => k.startsWith(`${s}|`)).map(([k, n]) => `${fmt(n)} ${k.split('|')[1]}`).join(', ');
    console.log(`${(STAGE_LABEL[s] || s).padEnd(34)} ${fmt(v.calls).padStart(6)} ${fmt(v.tokens).padStart(10)} ${`${Math.round(100 * v.measured / Math.max(v.tokens, 1))}%`.padStart(8)}  ${outs}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
