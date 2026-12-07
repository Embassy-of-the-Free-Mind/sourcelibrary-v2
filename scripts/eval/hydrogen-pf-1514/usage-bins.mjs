#!/usr/bin/env node
// PRIOR ART: scripts/analytics/spend-vs-output.mjs reads the same agy-quota/usage logs but rolls them up per UTC DAY x
// box x stage; a burn fit needs sub-hour bins set against /quota reads. meter.mjs (this dir) samples /quota and the
// CLI's own per-home logs on ONE box. The laptop session's fit.py/slope.py (#1514 comment 12-01 14:31Z) are not in
// the repo. None of them collects every box's usage rows into one place for a cross-pool fit.
/**
 * usage-bins (v3 #1514 spec v2, cost). Two steps:
 *
 *   node --env-file=… scripts/eval/hydrogen-pf-1514/usage-bins.mjs collect --box=NAME --from=ISO --to=ISO [--apply]
 *       Run on EACH box. Bins /root/agy-quota/usage/<day>.jsonl into 10-minute bins x job x account x model x purpose:
 *       calls, failed calls, and the four token kinds (non-cached input, cache read, visible output, thinking; on
 *       agy 1.5.x thinking is INSIDE output_tokens and cache_read is OUTSIDE input_tokens). On main it also copies
 *       /root/.claude-limits/agy-history.jsonl rows in the window. --apply writes ops_reports
 *       `hydrogen-pf-1514:usage-bins:<box>` (overwritten each run; nothing reads it but `fit`).
 *
 *   node --env-file=… scripts/eval/hydrogen-pf-1514/usage-bins.mjs fit --from=ISO --to=ISO --quota=meter/quota.jsonl
 *       [--bin-min=60] [--boot=2000] [--json=OUT]
 *       Per-pool burn (linear slope of Gemini weekly-remaining on time through every read, bootstrap CI over reads),
 *       pooled price per 1M tokens, a four-rate NNLS fit of pooled hourly burn on pooled hourly token sums (bootstrap
 *       over bins), per-task cost (tokens x rate), per page written (Mongo, engine gemini-4-hydrogen-low).
 *
 *   … usage-bins.mjs lanes --from=ISO --to=ISO [--fit=FIT.json] [--json=OUT]
 *       One row per lane (first read, correction, ARMC, finish, translate, translate finish, retranslate, enrich,
 *       pictures), every source side by side: usage calls and tokens, agy-calls rows joined on the call-end time,
 *       lane-log runs (calls planned, pages written by model), Mongo page_revisions by run id. See lanes() below.
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const has = (n) => process.argv.includes(`--${n}`);
const MODEL = 'gemini-4-hydrogen-low';
const BIN_MS = 10 * 60_000;
export const KINDS = Object.freeze(['input', 'cache', 'visible', 'thinking']);

/** agy usage → the four token kinds, or null when the call carried none. */
export function tokenKinds(u) {
  if (!u || typeof u !== 'object') return null;
  const out = Number(u.output_tokens) || 0, th = Number(u.thinking_tokens) || 0;
  return { input: Number(u.input_tokens) || 0, cache: Number(u.cache_read_tokens) || 0, visible: Math.max(0, out - th), thinking: th };
}

/**
 * Task of a usage row (spec v2). `evalBare`: on the box where this job's own reads ran without AGY_JOB (gex45 from
 * 2026-12-01T11:40Z), the bare script names are this job's eval reads, not production.
 */
export function taskOf(row, { box = '', evalBareFrom = null } = {}) {
  const j = String(row.job || '');
  if (row.purpose === 'judge' || /^g4-|^spare-route-test|^eval-|hydrogen-pf-1514/.test(j)) return 'eval';
  if (evalBareFrom && box === 'gex45' && row.at >= evalBareFrom && (j === 'claude-translate' || j === 'cli-ocr')) return 'eval';
  if (/^cli-ocr/.test(j)) return 'ocr';
  if (/^cli-translate|^cli-retranslate|^claude-translate/.test(j)) return 'translation';
  if (j === 'enrich-agy') return 'enrichment';
  if (j === 'image-extract-worker') return 'pictures';
  return 'other';
}

function readUsage(dir, from, to) {
  const rows = [];
  for (let d = new Date(from.slice(0, 10)); d.toISOString() <= to; d = new Date(d.getTime() + 86_400_000)) {
    const f = path.join(dir, `${d.toISOString().slice(0, 10)}.jsonl`);
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!l) continue;
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (r.at >= from && r.at < to) rows.push(r);
    }
  }
  return rows;
}

/** Rows → 10-minute bins keyed by t|job|lane_job|account|model|purpose. */
export function binRows(rows) {
  const m = new Map();
  for (const r of rows) {
    const t = new Date(Math.floor(Date.parse(r.at) / BIN_MS) * BIN_MS).toISOString();
    const k = [t, r.job || '', r.lane_job || '', r.account || '', r.model || '', r.purpose || ''].join('|');
    let b = m.get(k);
    if (!b) m.set(k, (b = { t, job: r.job || '', lane_job: r.lane_job || null, account: r.account || null, model: r.model || '', purpose: r.purpose || null, calls: 0, failed: 0, matched: 0, pages: 0, input: 0, cache: 0, visible: 0, thinking: 0 }));
    b.calls++;
    if (r.cls) b.failed++;
    if (r.lane_job) { b.matched++; b.pages += r.pages || 0; }
    const k4 = tokenKinds(r.usage);
    if (k4) for (const x of KINDS) b[x] += k4[x];
  }
  return [...m.values()].sort((a, b) => a.t.localeCompare(b.t));
}

// ---------- lanes (inbox note 2026-12-01T16:06Z): three sources per lane, reconciled ----------
// (1) usage rows (tokens, usage-log job name); (2) agy-calls.jsonl (the lane's own job name, pages per call; OCR lanes
// only) joined to (1) on the exact call-end timestamp + model, which both write from the same call; (3) the lane logs'
// per-book runs: calls planned, `WRITE p.N (… -> model)` per page written, and `written: N … run <id>` (time from the id).
const LOG_DIRS = ['/var/log/sourcelibrary', '/data/scratch/sl/logs'];
const AGY_CALLS = LOG_DIRS.map((d) => path.join(d, 'agy-calls.jsonl'));

function readAgyCalls(from, to) {
  const m = new Map(), rows = [];
  for (const f of AGY_CALLS) {
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!l || l.slice(7, 17) < from.slice(0, 10)) continue; // {"ts":"YYYY-MM-DD…
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (!(r.ts >= from && r.ts < to)) continue;
      rows.push(r);
      const k = `${r.ts}|${r.model}`; (m.get(k) || m.set(k, []).get(k)).push(r);
    }
  }
  return { byKey: m, rows };
}

/** Lane of a call: the lane's own job name when the agy-calls row is known, else the usage-log job. */
export function laneOf({ job = '', lane_job = '' } = {}) {
  const j = lane_job || job;
  if (/^cli-ocr-first-read/.test(j)) return 'ocr first read';
  if (/^cli-ocr-reread/.test(j)) return 'ocr correction';
  if (/^cli-ocr-armc/.test(j)) return 'ocr ARMC correction';
  if (/^cli-ocr-finish/.test(j)) return 'ocr finish';
  if (/^cli-ocr-lane/.test(lane_job)) return 'ocr routed lane (#7089)'; // main's cli-ocr-lane.mjs, its own agy-calls job
  if (/^cli-ocr-lane/.test(j)) return 'ocr lane, unsplit (no agy-calls row)';
  if (/^cli-ocr/.test(j)) return `ocr other (${j})`;
  // cli-translate-lane.mjs runs both its finish lane and `finish --frame=first-read` under FINISH_JOB, so the usage
  // log cannot tell them apart; the job dirs (jobMetas) can.
  if (j === 'cli-translate-finish-8482') return 'translate finish + first-read books (one usage job)';
  if (/^cli-translate-finish|^cli-tr-finish/.test(j)) return 'translate finish';
  if (j === 'cli-retranslate-7263') return 'retranslate + translate (one usage job)'; // runAsync's default job name
  if (/^cli-retranslate/.test(j)) return 'retranslate';
  if (/^cli-translate|^cli-tr-|^claude-translate/.test(j)) return 'translate';
  if (j === 'enrich-agy') return 'enrich';
  if (j === 'image-extract-worker') return 'pictures';
  return `other (${j || '?'})`;
}

const LANE_DIRS = [ // /root/jobs/<dir>/<date>/… → lane (cli-ocr-lane.mjs, cli-translate-lane.mjs out dirs)
  [/^cli-ocr-first/, 'ocr first read'], [/^cli-ocr-reread|^cli-ocr-correct/, 'ocr correction'], [/^cli-ocr-armc/, 'ocr ARMC correction'],
  [/^cli-ocr-finish/, 'ocr finish'], [/^cli-retranslate/, 'retranslate'], [/^cli-translate-finish/, 'translate finish'],
  [/^cli-translate-first-read/, 'translate first-read books'], [/^cli-translate/, 'translate'],
];
export function laneOfLog(file) {
  const b = path.basename(file);
  if (/^cli-translate-lane-agy/.test(b)) return 'translate';
  if (/^cli-ocr-lane/.test(b)) return 'ocr routed lane (#7089)';
  return LANE_DIRS.find(([re]) => re.test(b))?.[1] ?? b.replace(/\.log$/, '');
}

/**
 * Source 4: the lanes' own job dirs. Every read leaves <page_id>.meta.json with its model, exit and the call's usage
 * (translation: call_id + call_usage; OCR: usage[], one entry per call, pages of one call sharing started/finished).
 * One call = one call_id, or one (dir, started_at, finished_at). Binned by finished_at.
 */
function readJobMetas(from, to, root = arg('jobs-dir', '/root/jobs')) {
  const bins = new Map();
  if (!fs.existsSync(root)) return [];
  const days = new Set(); for (let t = Date.parse(from.slice(0, 10)); t <= Date.parse(to); t += 86_400_000) days.add(new Date(t).toISOString().slice(0, 10));
  for (const top of fs.readdirSync(root)) {
    const lane = LANE_DIRS.find(([re]) => re.test(top))?.[1];
    if (!lane) continue;
    for (const day of days) {
      const base = path.join(root, top, day);
      if (!fs.existsSync(base)) continue;
      const seen = new Map();
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) { walk(p); continue; }
          if (!e.name.endsWith('.meta.json')) continue;
          let m; try { m = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { continue; }
          const fin = m.finished_at;
          if (!fin || fin < from || fin >= to) continue;
          const key = m.call_id || `${dir}|${m.started_at}|${fin}`;
          // A later page of a call already counted: only its page (OCR metas carry no call_pages).
          if (seen.has(key)) { if (!m.call_pages) bins.get(seen.get(key)).pages++; continue; }
          const t = new Date(Math.floor(Date.parse(fin) / BIN_MS) * BIN_MS).toISOString(), k = `${t}|${lane}|${m.model}`;
          seen.set(key, k);
          const b = bins.get(k) || bins.set(k, { t, lane, model: m.model || '', calls: 0, failed: 0, pages: 0, input: 0, cache: 0, visible: 0, thinking: 0 }).get(k);
          const us = Array.isArray(m.usage) ? m.usage.filter(Boolean) : m.call_usage ? [m.call_usage] : [];
          b.calls += Math.max(1, us.length);
          if (m.exit !== 0) b.failed++;
          b.pages += m.call_pages || 1;
          for (const u of us) { if (!u) continue; const out = +u.output || 0, th = +u.thinking || 0; b.input += +u.input || 0; b.cache += +u.cache_read || 0; b.visible += Math.max(0, out - th); b.thinking += th; }
        }
      };
      walk(base);
    }
  }
  return [...bins.values()];
}

const runTime = (id) => { const m = /-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(id || ''); return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null; };

/** One lane log → its per-book runs that ended (by run id) inside [from, to). */
export function parseLaneLog(text, file, from, to) {
  const st = new Map(), runs = [];
  const get = (tag) => st.get(tag) || st.set(tag, { planned: 0, ok: 0, failed: 0, not_reached: 0, reused: 0, writes: {} }).get(tag);
  for (const line of text.split('\n')) {
    const m = /^\[([0-9a-f]{6})\] (.*)$/.exec(line);
    if (!m) continue;
    const s = get(m[1]), rest = m[2];
    let x;
    if ((x = /(\d+) calls planned/.exec(rest)) || (x = /to translate in (\d+) calls/.exec(rest))) s.planned += Number(x[1]);
    else if ((x = /^read (\d+) ok, (\d+) failed, (\d+) not reached; reused (\d+)/.exec(rest))) { s.ok += +x[1]; s.failed += +x[2]; s.not_reached += +x[3]; s.reused += +x[4]; }
    else if ((x = /^\s+WRITE p\.\S+ \(.*-> (\S+?),/.exec(rest))) s.writes[x[1]] = (s.writes[x[1]] || 0) + 1;
    else if ((x = /^written: (\d+) .*\brun (\S+)/.exec(rest))) {
      const t = runTime(x[2]);
      if (t && t >= from && t < to) runs.push({ lane: laneOfLog(file), file: path.basename(file), run: x[2], t, written: +x[1], ...s, writes: { ...s.writes } });
      st.delete(m[1]);
    }
  }
  return runs;
}

function readLaneLogs(from, to) {
  const runs = [];
  for (const d of LOG_DIRS) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!/^(cli-|enrich|image-extract)/.test(f) || !f.endsWith('.log')) continue;
      const p = path.join(d, f);
      if (fs.statSync(p).mtime.toISOString() < from) continue;
      runs.push(...parseLaneLog(fs.readFileSync(p, 'utf8'), p, from, to));
    }
  }
  return runs;
}

async function db() {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  return { client, db: client.db(process.env.MONGODB_DB || 'bookstore') };
}

async function collect() {
  const box = arg('box'), from = arg('from'), to = arg('to', new Date().toISOString());
  if (!box || !from) { console.error('collect needs --box --from'); process.exit(2); }
  const usage = readUsage(arg('usage-dir', '/root/agy-quota/usage'), from, to);
  const ac = readAgyCalls(from, to), used = new Set();
  for (const r of usage) {
    const c = (ac.byKey.get(`${r.at}|${r.model}`) || []).find((x) => !used.has(x));
    if (c) { used.add(c); r.lane_job = c.job; r.pages = c.pages ?? 1; }
  }
  // agy-calls rows no usage row matched (reconciliation): 10-min bins x job x ok.
  const orphan = new Map();
  for (const c of ac.rows) if (!used.has(c)) {
    const t = new Date(Math.floor(Date.parse(c.ts) / BIN_MS) * BIN_MS).toISOString(), k = `${t}|${c.job}|${c.model}|${c.ok}`;
    const o = orphan.get(k) || orphan.set(k, { t, lane_job: c.job, model: c.model, ok: c.ok, calls: 0, pages: 0 }).get(k);
    o.calls++; o.pages += c.pages ?? 1;
  }
  const agyCallsOnly = [...orphan.values()];
  const laneRuns = readLaneLogs(from, to);
  const jobMetas = readJobMetas(from, to);
  const bins = binRows(usage);
  const hist = '/root/.claude-limits/agy-history.jsonl';
  const history = fs.existsSync(hist) ? fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })
    .filter((r) => { const t = r.at || r.ts || r.time; return t && t >= from && t < to; }) : [];
  const doc = { _id: `hydrogen-pf-1514:usage-bins:${box}`, box, from, to, written_at: new Date(), bins, history, agy_calls_rows: ac.rows.length, agy_calls_only: agyCallsOnly, lane_runs: laneRuns, job_metas: jobMetas, issue: 'v3#1514' };
  const calls = bins.reduce((s, b) => s + b.calls, 0), withAcct = bins.filter((b) => b.account).reduce((s, b) => s + b.calls, 0);
  console.log(`${box}: ${bins.length} bins, ${calls} calls (${withAcct} with account), ${history.length} history rows, ${from} → ${to}`);
  console.log(`  agy-calls: ${ac.rows.length} rows, ${used.size} joined to a usage row, ${ac.rows.length - used.size} not; lane-log runs ${laneRuns.length} (${laneRuns.reduce((s, r) => s + r.written, 0)} pages written); job-dir calls ${jobMetas.reduce((s, b) => s + b.calls, 0)}`);
  if (JSON.stringify(doc).length > 14e6) { console.error('doc over 14 MB: collect a shorter window'); process.exit(1); }
  if (!has('apply')) { console.log('dry run: --apply writes ops_reports'); return; }
  const { client, db: d } = await db();
  await d.collection('ops_reports').replaceOne({ _id: doc._id }, doc, { upsert: true });
  await client.close();
  console.log(`wrote ops_reports ${doc._id}`);
}

// ---------- fit ----------
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
/** Least-squares slope of y on x. */
export function slope(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0;
  for (let i = 0; i < xs.length; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  return sxx ? sxy / sxx : NaN;
}
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))]; };
const rng = (seed = 1514) => makeRng(seed);   // the shared seeded PRNG (a hand LCG in double arithmetic is lossy)

/** Solve a small dense system (Gaussian elimination), null if singular. */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
/** Non-negative least squares by exhaustive active sets (k <= 5 columns), no intercept. */
export function nnls(X, y) {
  const k = X[0].length;
  let best = { beta: Array(k).fill(0), sse: y.reduce((s, v) => s + v * v, 0) };
  for (let mask = 1; mask < 1 << k; mask++) {
    const cols = [...Array(k).keys()].filter((j) => mask & (1 << j));
    const A = cols.map((a) => cols.map((b) => X.reduce((s, r) => s + r[a] * r[b], 0)));
    const v = cols.map((a) => X.reduce((s, r, i) => s + r[a] * y[i], 0));
    const sol = solve(A, v);
    if (!sol || sol.some((x) => x < 0)) continue;
    const beta = Array(k).fill(0); cols.forEach((c, i) => { beta[c] = sol[i]; });
    const sse = X.reduce((s, r, i) => s + (y[i] - r.reduce((t, x, j) => t + x * beta[j], 0)) ** 2, 0);
    if (sse < best.sse) best = { beta, sse };
  }
  return best;
}

/** Interpolated Gemini weekly-remaining of one pool at time t (ms), from its reads; null outside the reads or across a reset. */
function interp(reads, t) {
  for (let i = 1; i < reads.length; i++) {
    const a = reads[i - 1], b = reads[i];
    if (a.t <= t && t <= b.t) return a.reset !== b.reset ? null : a.w + ((b.w - a.w) * (t - a.t)) / (b.t - a.t || 1);
  }
  return null;
}

async function pagesWritten(from, to) {
  const { client, db: d } = await db();
  const range = { $gte: new Date(from), $lt: new Date(to) };
  const out = {};
  const count = async (field, filter) => d.collection('pages').countDocuments({ [`${field}.updated_at`]: range, ...filter }, { maxTimeMS: 300_000 });
  const H = { $regex: 'gemini-4-hydrogen' }; // pictures store 'agy:gemini-4-hydrogen-low'
  const tryIt = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[`${k}_error`] = String(e.message).slice(0, 200); } };
  await tryIt('ocr', () => count('ocr', { 'ocr.model': H }));
  await tryIt('translation', () => count('translation', { 'translation.model': H }));
  // Pictures: a page the extractor finished (its marker) with a Hydrogen scan-quality read. No index on the marker
  // alone, so this can be slow; it is bounded by maxTimeMS.
  await tryIt('pictures', () => d.collection('pages').countDocuments({ image_extraction_updated_at: range, 'scan_quality.model': H }, { maxTimeMS: 600_000 }));
  // Enrichment is per BOOK (summary, index): books enriched, and their pages as the per-page denominator.
  await tryIt('enrichment_books', async () => {
    const [r] = await d.collection('books').aggregate([
      { $match: { $or: [{ 'summary.generated_at': range }, { 'summary.generated_at': { $gte: from, $lt: to } }], 'summary.model': H } },
      { $group: { _id: null, n: { $sum: 1 }, pages: { $sum: { $ifNull: ['$pages_count', 0] } } } },
    ], { maxTimeMS: 300_000 }).toArray();
    out.enrichment = r?.pages ?? 0;
    return r?.n ?? 0;
  });
  await client.close();
  return out;
}

async function fit() {
  const from = arg('from'), to = arg('to'), binMin = Number(arg('bin-min', 60)), B = Number(arg('boot', 2000));
  const evalBareFrom = arg('eval-bare-from', '2026-12-01T11:40:00Z');
  const { client, db: d } = await db();
  const docs = await d.collection('ops_reports').find({ _id: { $regex: '^hydrogen-pf-1514:usage-bins:' } }).toArray();
  await client.close();
  // Quota reads: this job's sampler, plus main's agy-history rows when they carry a pool and weekly figure.
  const reads = fs.readFileSync(arg('quota'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => r.at >= from && r.at <= to && typeof r.weekly === 'number')
    .map((r) => ({ pool: r.home, t: Date.parse(r.at), w: r.weekly * 100, reset: r.weeklyReset, src: 'job' }));
  // main's agy-history rows: one line every 5 min, but each pool's figure is a cached read (its generated_at), so a
  // read counts once, at the time it was taken.
  const seen = new Set();
  for (const h of docs.flatMap((x) => x.history || [])) for (const p of h.pools || []) {
    if (typeof p.weekly !== 'number' || !p.generated_at || p.generated_at < from || p.generated_at > to) continue;
    const k = `${p.pool}|${p.generated_at}`; if (seen.has(k)) continue; seen.add(k);
    reads.push({ pool: p.pool, t: Date.parse(p.generated_at), w: p.weekly * 100, reset: p.weekly_reset, src: 'main' });
  }
  // A series is an ACCOUNT, not a home: its weekly reset time names it. On 2026-12-01 ~23:51Z the default login on every
  // box changed account (dereklomas@ -> dereklomasme@) and dereklomas@ moved to /root/.agy-derek (inbox 12-02 00:21Z), so
  // keying by home would fit one slope across two accounts. A read with no reset inherits its home's previous one.
  reads.sort((a, b) => a.t - b.t);
  const lastReset = {};
  for (const x of reads) { if (x.reset) lastReset[x.pool] = x.reset; else x.reset = lastReset[x.pool]; }
  const sKey = (x) => (x.reset ? x.reset.slice(0, 16) : `?${x.pool}`);
  const names = {};
  for (const x of reads) (names[sKey(x)] ||= new Set()).add(x.pool);
  const sName = Object.fromEntries(Object.entries(names).map(([k, hs]) => [k, `${[...hs].join('+')}@${k.slice(5)}`]));
  for (const x of reads) x.series = sName[sKey(x)];
  const pools = [...new Set(reads.map((x) => x.series))].sort();
  const byPool = Object.fromEntries(pools.map((p) => [p, reads.filter((x) => x.series === p)]));
  // usage-row account (home label; 'main' = default) at time t -> the series of that home's latest read at or before t
  const byHome = {};
  for (const x of reads) (byHome[x.pool] ||= []).push(x);
  const seriesAt = (acct, t) => {
    const rs = byHome[acct === 'main' ? 'default' : acct]; if (!rs) return null;
    let s = rs[0].series; for (const x of rs) { if (x.t > t) break; s = x.series; } return s;
  };
  const r = rng();
  const burn = {};
  const edge = 40 * 60_000, T0 = Date.parse(from), T1 = Date.parse(to);
  for (const p of pools) {
    const rs = byPool[p]; const xs = rs.map((x) => x.t / 3.6e6), ys = rs.map((x) => -x.w);
    const s = slope(xs, ys), boots = [];
    for (let i = 0; i < B; i++) { const idx = xs.map(() => Math.floor(r() * xs.length)); boots.push(slope(idx.map((j) => xs[j]), idx.map((j) => ys[j]))); }
    // the hours this account carried traffic inside the window: to the window edge when its reads reach it
    const a = rs[0].t - T0 < edge ? T0 : rs[0].t, b = T1 - rs.at(-1).t < edge ? T1 : rs.at(-1).t;
    burn[p] = { pct_per_hour: s, ci95: [q(boots, 0.025), q(boots, 0.975)], reads: rs.length, homes: [...names[sKey(rs[0])]],
      from: new Date(a).toISOString(), to: new Date(b).toISOString(), hours: (b - a) / 3.6e6, drop_pct: s * (b - a) / 3.6e6 };
  }
  // Token bins, all boxes, Hydrogen only.
  const all = docs.flatMap((doc) => doc.bins.map((b) => ({ ...b, box: doc.box })))
    .filter((b) => b.t >= from && b.t < to && b.model === MODEL);
  const hours = (Date.parse(to) - Date.parse(from)) / 3.6e6;
  const task = (b) => taskOf({ job: b.job, purpose: b.purpose, at: b.t }, { box: b.box, evalBareFrom });
  const tasks = {};
  for (const b of all) {
    const t = (tasks[task(b)] ||= { calls: 0, failed: 0, input: 0, cache: 0, visible: 0, thinking: 0 });
    t.calls += b.calls; t.failed += b.failed; for (const k of KINDS) t[k] += b[k];
  }
  const totTok = all.reduce((s, b) => s + KINDS.reduce((t, k) => t + b[k], 0), 0);
  const pooledBurn = pools.reduce((s, p) => s + burn[p].drop_pct, 0);
  const flat = pooledBurn / (totTok / 1e6); // % of an account-week per 1M tokens, all kinds alike
  // Four-rate NNLS: pooled burn in each bin (sum over pools of interpolated drop) on pooled token sums.
  const binMs = binMin * 60_000, t0 = Date.parse(from);
  const nb = Math.floor((Date.parse(to) - t0) / binMs);
  const X = [], y = [];
  for (let i = 0; i < nb; i++) {
    const a = t0 + i * binMs, b = a + binMs;
    let drop = 0, ok = true;
    for (const p of pools) {
      const wa = interp(byPool[p], a), wb = interp(byPool[p], b);
      if (wa == null && wb == null) continue;           // account not carrying traffic in this bin
      if (wa == null || wb == null) { ok = false; break; } // bin straddles an account's start or end
      drop += wa - wb;
    }
    if (!ok) continue;
    const inBin = all.filter((x) => { const t = Date.parse(x.t); return t >= a && t < b; });
    X.push(KINDS.map((k) => inBin.reduce((s, x) => s + x[k], 0) / 1e6)); y.push(drop);
  }
  let four = null;
  if (X.length >= 6) {
    const fitAll = nnls(X, y), boots = [];
    for (let i = 0; i < B; i++) { const idx = X.map(() => Math.floor(r() * X.length)); boots.push(nnls(idx.map((j) => X[j]), idx.map((j) => y[j])).beta); }
    const ssTot = y.reduce((s, v) => s + (v - mean(y)) ** 2, 0);
    // Mix variation: coefficient of variation of each kind's share of a bin's tokens (no variation = not identified).
    const shares = X.map((row) => { const s = row.reduce((t, v) => t + v, 0) || 1; return row.map((v) => v / s); });
    four = {
      bins: X.length, bin_min: binMin, r2: ssTot ? 1 - fitAll.sse / ssTot : null,
      rate_pct_per_1M: Object.fromEntries(KINDS.map((k, j) => [k, { est: fitAll.beta[j], ci95: [q(boots.map((x) => x[j]), 0.025), q(boots.map((x) => x[j]), 0.975)] }])),
      mix_share_sd: Object.fromEntries(KINDS.map((k, j) => [k, Math.sqrt(mean(shares.map((s) => (s[j] - mean(shares.map((z) => z[j]))) ** 2)))])),
    };
  }
  // Per-account four-rate fit (stacked): one row per (account, bin), that account's drop on that account's token sums.
  // The accounts carry different task mixes, which the pooled bins average away. A bin enters only when the calls with
  // no account (rows from an agy-guard older than #1523, or a job that picks its pool per chunk and does not say which)
  // are under --max-unacct of the bin's calls, so the drop of every account is explained by rows we can place.
  let perAcct = null;
  {
    const maxUn = Number(arg('max-unacct', 0.05));
    const Xa = [], ya = [], used = {};
    let skipped = 0;
    for (let i = 0; i < nb; i++) {
      const a = t0 + i * binMs, b = a + binMs;
      const inBin = all.filter((x) => { const t = Date.parse(x.t); return t >= a && t < b; });
      const calls = inBin.reduce((s, x) => s + x.calls, 0), un = inBin.filter((x) => !x.account).reduce((s, x) => s + x.calls, 0);
      if (!calls || un / calls > maxUn) { skipped++; continue; }
      for (const p of pools) {
        const wa = interp(byPool[p], a), wb = interp(byPool[p], b);
        if (wa == null || wb == null) continue;
        const mine = inBin.filter((x) => x.account && seriesAt(x.account, Date.parse(x.t)) === p);
        Xa.push(KINDS.map((k) => mine.reduce((s, x) => s + x[k], 0) / 1e6)); ya.push(wa - wb); used[p] = (used[p] ?? 0) + 1;
      }
    }
    if (Xa.length >= 8) {
      const f = nnls(Xa, ya), boots = [];
      for (let i = 0; i < B; i++) { const idx = Xa.map(() => Math.floor(r() * Xa.length)); boots.push(nnls(idx.map((j) => Xa[j]), idx.map((j) => ya[j])).beta); }
      const ssTot = ya.reduce((s, v) => s + (v - mean(ya)) ** 2, 0);
      const shares = Xa.map((row) => { const s = row.reduce((t, v) => t + v, 0) || 1; return row.map((v) => v / s); });
      perAcct = {
        rows: Xa.length, rows_per_pool: used, bins_skipped_unaccounted: skipped, max_unacct: maxUn, bin_min: binMin,
        r2: ssTot ? 1 - f.sse / ssTot : null,
        rate_pct_per_1M: Object.fromEntries(KINDS.map((k, j) => [k, { est: f.beta[j], ci95: [q(boots.map((x) => x[j]), 0.025), q(boots.map((x) => x[j]), 0.975)] }])),
        mix_share_sd: Object.fromEntries(KINDS.map((k, j) => [k, Math.sqrt(mean(shares.map((s) => (s[j] - mean(shares.map((z) => z[j]))) ** 2)))])),
      };
    } else perAcct = { rows: Xa.length, bins_skipped_unaccounted: skipped, note: 'fewer than 8 (account, bin) rows' };
    // Two-rate version (input side = input + cache, output side = visible + thinking): the four kinds move together in
    // production, so the four-rate fit loads everything on one of them; two columns may still be separable.
    if (Xa.length >= 6) {
      const X2 = Xa.map((row) => [row[0] + row[1], row[2] + row[3]]);
      const f = nnls(X2, ya), boots = [];
      for (let i = 0; i < B; i++) { const idx = X2.map(() => Math.floor(r() * X2.length)); boots.push(nnls(idx.map((j) => X2[j]), idx.map((j) => ya[j])).beta); }
      const ssTot = ya.reduce((s, v) => s + (v - mean(ya)) ** 2, 0);
      perAcct.two_rate = {
        r2: ssTot ? 1 - f.sse / ssTot : null,
        rate_pct_per_1M: Object.fromEntries(['in_side', 'out_side'].map((k, j) => [k, { est: f.beta[j], ci95: [q(boots.map((x) => x[j]), 0.025), q(boots.map((x) => x[j]), 0.975)] }])),
        out_share_sd: Math.sqrt(mean(X2.map((x) => x[1] / (x[0] + x[1] || 1)).map((v, _, a) => (v - mean(a)) ** 2))),
      };
    }
  }
  // The four-rate fit used for prices: the per-account one when it has rows, else the pooled one.
  if (perAcct?.rate_pct_per_1M && !arg('pooled-rates')) four = { ...perAcct, source: 'per-account', pooled: four };
  const pages = has('no-pages') ? {} : await pagesWritten(from, to);
  const perTask = Object.fromEntries(Object.entries(tasks).sort((a, b) => b[1].calls - a[1].calls).map(([k, t]) => {
    const tok = KINDS.reduce((s, x) => s + t[x], 0);
    const flatCost = (tok / 1e6) * flat;
    const fourCost = four ? KINDS.reduce((s, x) => s + (t[x] / 1e6) * four.rate_pct_per_1M[x].est, 0) : null;
    const pg = pages[k] ?? null;
    return [k, {
      calls: t.calls, calls_per_hour: t.calls / hours, failed: t.failed,
      k_tokens_per_call: Object.fromEntries(KINDS.map((x) => [x, t[x] / t.calls / 1e3])),
      pct_week_per_call_flat: flatCost / t.calls, pct_week_per_hour_flat: flatCost / hours,
      pct_week_per_call_4rate: fourCost == null ? null : fourCost / t.calls,
      pages_written: pg, pct_week_per_page_flat: pg ? flatCost / pg : null, pct_week_per_page_4rate: pg && fourCost != null ? fourCost / pg : null,
      pages_per_account_week_flat: pg ? pg / flatCost * 100 : null,
    }];
  }));
  const res = {
    from, to, hours, pools: burn, boxes: docs.map((x) => ({ box: x.box, to: x.to, bins: x.bins.length })),
    pooled: { pct_per_hour: pools.reduce((s, p) => s + burn[p].pct_per_hour, 0), tokens_M: totTok / 1e6, calls: all.reduce((s, b) => s + b.calls, 0), pct_week_per_1M_flat: flat },
    four_rate: four, per_account_fit: perAcct, tasks: perTask, pages_written: pages,
    calls_with_account: all.filter((b) => b.account).reduce((s, b) => s + b.calls, 0),
  };
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
}

/**
 * lanes --from --to [--fit=FIT.json] [--json=OUT]: one row per lane, all boxes, Hydrogen calls only. Sources side by
 * side so they can be checked against each other before any cost per page: usage-log calls / failed / tokens; agy-calls
 * rows (joined + unjoined) and the pages those calls carried; lane-log runs (calls planned, pages written, of which
 * written by Hydrogen); Mongo page_revisions by run id (pages written). With --fit, each lane is priced by the
 * four-rate fit when it was identified, else the flat rate.
 */
async function lanes() {
  const from = arg('from'), to = arg('to'), evalBareFrom = arg('eval-bare-from', '2026-12-01T11:40:00Z');
  const { client, db: d } = await db();
  const docs = await d.collection('ops_reports').find({ _id: { $regex: '^hydrogen-pf-1514:usage-bins:' } }).toArray();
  const L = new Map();
  const row = (k) => L.get(k) || L.set(k, { lane: k, calls: 0, failed: 0, other_model_calls: 0, input: 0, cache: 0, visible: 0, thinking: 0, ac_joined: 0, ac_only: 0, ac_only_failed: 0, ac_pages: 0, log_runs: 0, log_planned: 0, log_ok: 0, log_failed: 0, log_written: 0, log_written_hyd: 0, db_written: 0, m_calls: 0, m_failed: 0, m_pages: 0, m_input: 0, m_cache: 0, m_visible: 0, m_thinking: 0, boxes: new Set() }).get(k);
  for (const doc of docs) {
    for (const b of doc.bins) {
      if (b.t < from || b.t >= to) continue;
      let lane = taskOf({ job: b.job, purpose: b.purpose, at: b.t }, { box: doc.box, evalBareFrom }) === 'eval' ? 'eval' : laneOf(b);
      // An unjoined cli-ocr-lane-7089 call: on gex45 a correction/ARMC call whose agy-calls row did not join on time; elsewhere the routed lane.
      // (The OCR finish lane reads with --job=cli-ocr-first-read-<date>, so its calls sit under 'ocr first read'.)
      if (lane === 'ocr lane, unsplit (no agy-calls row)' && doc.box !== 'gex45') lane = 'ocr routed lane (#7089)';
      const r = row(lane); r.boxes.add(doc.box);
      if (b.model !== MODEL) { r.other_model_calls += b.calls; continue; }
      r.calls += b.calls; r.failed += b.failed; r.ac_joined += b.matched || 0; r.ac_pages += b.pages || 0;
      for (const k of KINDS) r[k] += b[k];
    }
    for (const o of doc.agy_calls_only || []) {
      if (o.t < from || o.t >= to || o.model !== MODEL) continue;
      const r = row(/hydrogen-pf-1514/.test(o.lane_job) ? 'eval' : laneOf({ lane_job: o.lane_job })); r.ac_only += o.calls; if (!o.ok) r.ac_only_failed += o.calls; r.ac_pages += o.pages;
    }
  }
  for (const doc of docs) for (const b of doc.job_metas || []) {
    if (b.t < from || b.t >= to || b.model !== MODEL) continue;
    const r = row(b.lane); r.boxes.add(doc.box);
    r.m_calls += b.calls; r.m_failed += b.failed; r.m_pages += b.pages; for (const k of KINDS) r[`m_${k}`] += b[k];
  }
  const runLane = new Map();
  for (const doc of docs) for (const x of doc.lane_runs || []) {
    if (x.t < from || x.t >= to) continue;
    x.lane = laneOfLog(x.file); // recomputed: the box named it with the code it ran
    const r = row(x.lane); r.boxes.add(doc.box);
    r.log_runs++; r.log_planned += x.planned; r.log_ok += x.ok; r.log_failed += x.failed; r.log_written += x.written; r.log_written_hyd += x.writes?.[MODEL] || 0;
    runLane.set(x.run, x.lane);
  }
  // Mongo: every page text written by Hydrogen in the window, by run id → lane (the lane logs name the run ids).
  const { ObjectId } = await import('mongodb');
  const idRange = { $gte: ObjectId.createFromTime(Date.parse(from) / 1000), $lt: ObjectId.createFromTime(Date.parse(to) / 1000) };
  const unmapped = {};
  let dbAll = 0;
  const cur = d.collection('page_revisions').find({ _id: idRange, $or: [{ by: { $regex: 'gemini-4-hydrogen' } }, { reason: { $regex: 'gemini-4-hydrogen' } }] }, { projection: { run_id: 1, field: 1, reason: 1 } }).batchSize(5000);
  for await (const p of cur) {
    dbAll++;
    const lane = runLane.get(p.run_id);
    if (lane) row(lane).db_written++;
    else { const k = `${p.field} · ${String(p.reason || p.run_id || '?').slice(0, 48)}`; unmapped[k] = (unmapped[k] || 0) + 1; }
  }
  await client.close();
  if (!has('no-slow')) {
    const pw = await pagesWritten(from, to);
    if (L.get('pictures')) L.get('pictures').db_written = pw.pictures ?? 0;
    if (L.get('enrich')) L.get('enrich').db_written = pw.enrichment ?? 0; // pages of the books enriched
    console.error('pages written (pagesWritten):', JSON.stringify(pw));
  }
  const fitRes = arg('fit') ? JSON.parse(fs.readFileSync(arg('fit'), 'utf8')) : null;
  const rate = (k) => (fitRes?.four_rate ? fitRes.four_rate.rate_pct_per_1M[k].est : fitRes?.pooled?.pct_week_per_1M_flat ?? null);
  // Price on the USAGE log (every call agy-guard saw, seam passes and retries included). A usage job that several lanes
  // share is split across them in proportion to their job-dir tokens (per kind) and calls; `cover` = job-dir tokens /
  // usage tokens for the group (below 1: calls the job dirs do not record, e.g. seam-pass repairs).
  const SHARED = { 'translate finish + first-read books (one usage job)': ['translate finish', 'translate first-read books'], 'ocr lane, unsplit (no agy-calls row)': ['ocr correction', 'ocr ARMC correction'], 'ocr first read': ['ocr first read', 'ocr finish'], 'retranslate + translate (one usage job)': ['retranslate', 'translate'] };
  for (const r of L.values()) { r.a_calls = 0; r.notes = []; for (const k of KINDS) r[`a_${k}`] = 0; }
  for (const u of [...L.values()]) {
    let group = (SHARED[u.lane] || [u.lane]).map((x) => L.get(x)).filter((x) => x && x.m_calls);
    if (SHARED[u.lane] && !group.length) group = SHARED[u.lane].map((x) => L.get(x)).filter((x) => x && x.ac_only);
    const byAc = group.length && !group.some((g) => g.m_calls);
    if (!group.length || (group.length === 1 && group[0] === u && !SHARED[u.lane])) { u.a_calls += u.calls; for (const k of KINDS) u[`a_${k}`] += u[k]; if (u.calls) u.notes.unshift('usage log'); continue; }
    const w = (g, k) => (byAc ? g.ac_only : k ? g[`m_${k}`] : g.m_calls);
    const mTot = (k) => group.reduce((s, g) => s + w(g, k), 0), mCalls = group.reduce((s, g) => s + w(g), 0);
    const uTok = KINDS.reduce((s, k) => s + u[k], 0), mTok = KINDS.reduce((s, k) => s + mTot(k), 0);
    for (const g of group) {
      g.a_calls += u.calls * w(g) / mCalls;
      for (const k of KINDS) g[`a_${k}`] += mTot(k) ? u[k] * w(g, k) / mTot(k) : u[k] * w(g) / mCalls;
      const note = byAc ? `share of "${u.lane}" by unjoined agy-calls rows` : `share of "${u.lane}" by job-dir tokens (cover ${(mTok / (uTok || 1)).toFixed(2)})`;
      g.notes.push(note);
    }
    if (!group.includes(u)) { u.notes.push(`allocated to ${group.map((g) => g.lane).join(', ')}`); u.allocated = true; }
  }
  const out = [...L.values()].sort((a, b) => b.calls - a.calls).map((r) => {
    const cost = rate('input') == null || r.allocated ? null : KINDS.reduce((s, k) => s + (r[`a_${k}`] / 1e6) * rate(k), 0);
    const pages = r.db_written || r.log_written_hyd || null;
    return { ...r, tokens_source: r.notes.join(' + ') || '—', boxes: [...r.boxes].sort(), pct_week: cost, pct_week_per_call: cost != null && r.a_calls ? cost / r.a_calls : null, pct_week_per_page: cost != null && pages ? cost / pages : null, pages_basis: r.db_written ? 'mongo' : r.log_written_hyd ? 'lane log' : null };
  });
  const f = (x, n = 0) => (x == null ? '—' : Number(x).toLocaleString('en-US', { maximumFractionDigits: n, minimumFractionDigits: n }));
  console.log(`Lanes, ${from} → ${to}, Hydrogen calls; boxes ${docs.map((x) => `${x.box} (to ${String(x.to).slice(11, 16)}Z)`).join(', ')}`);
  console.log('\n**Reconciliation: calls and pages in each source**\n');
  console.log('| lane | boxes | usage log: calls (failed) | agy-calls: joined + unjoined (failed) / pages | job dirs: calls (failed) / pages | lane logs: runs / calls planned / read ok, failed | pages written: lane log (by Hydrogen) / Mongo |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of out) console.log(`| ${r.lane} | ${r.boxes.join(' ')} | ${f(r.calls)} (${f(r.failed)}) | ${f(r.ac_joined)} + ${f(r.ac_only)} (${f(r.ac_only_failed)}) / ${f(r.ac_pages)} | ${f(r.m_calls)} (${f(r.m_failed)}) / ${f(r.m_pages)} | ${f(r.log_runs)} / ${f(r.log_planned)} / ${f(r.log_ok)}, ${f(r.log_failed)} | ${f(r.log_written)} (${f(r.log_written_hyd)}) / ${f(r.db_written)} |`);
  console.log('\n**Tokens and cost** (usage-log tokens; a usage job shared by lanes is split by their job-dir tokens)\n');
  console.log('| lane | tokens | M tokens in / cache / visible / thinking | calls | k tokens per call | pages written | % week per call | % week per page | pages per account-week |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const r of out) {
    if (r.allocated) { console.log(`| ${r.lane} | ${r.tokens_source} | | | | | | | |`); continue; }
    const pg = r.db_written || r.log_written_hyd || null, tot = KINDS.reduce((s, k) => s + r[`a_${k}`], 0);
    console.log(`| ${r.lane} | ${r.tokens_source} | ${KINDS.map((k) => f(r[`a_${k}`] / 1e6, 1)).join(' / ')} | ${f(r.a_calls)} | ${r.a_calls ? f(tot / r.a_calls / 1e3, 1) : '—'} | ${f(pg)} (${r.pages_basis ?? '—'}) | ${r.pct_week_per_call == null ? '—' : r.pct_week_per_call.toExponential(2)} | ${r.pct_week_per_page == null ? '—' : r.pct_week_per_page.toExponential(2)} | ${r.pct_week_per_page ? f(100 / r.pct_week_per_page) : '—'} |`);
  }
  console.log(`Mongo: ${dbAll} Hydrogen page writes in the window; ${dbAll - Object.values(unmapped).reduce((s, v) => s + v, 0)} mapped to a lane by run id. Unmapped, by field · reason:`);
  for (const [k, v] of Object.entries(unmapped).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${v}  ${k}`);
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ from, to, lanes: out, mongo: { all: dbAll, unmapped } }, null, 1));
}

/**
 * scores --fit=FIT.json --lanes=LANES.json [--apply]: the production Pareto points (results/scores.json, read by
 * scripts/eval/lib/usable-panels.mjs). Quality k/n: OCR from Part A's reference CER (the same 57 pages as the bench),
 * translation and pictures from the #1476 bench Hydrogen arm (labelled bench). Price: fee_week x share of an
 * account-week per page written in production / usable share x 1000; OCR uses the FIRST-READ lane (the bench and
 * Part A measured fresh reads, not corrections). Range: the pooled burn's bootstrap CI over the pools.
 */
function scores() {
  if (!arg('fit') || !arg('lanes')) { console.error('usage: usage-bins.mjs scores --fit=FIT.json --lanes=LANES.json [--apply]'); process.exit(2); }
  const fitJ = JSON.parse(fs.readFileSync(arg('fit'), 'utf8')), lanesJ = JSON.parse(fs.readFileSync(arg('lanes'), 'utf8'));
  const bench = JSON.parse(fs.readFileSync('scripts/eval/gemini4-1476/results/scores.json', 'utf8'));
  const ref = JSON.parse(fs.readFileSync('scripts/eval/hydrogen-pf-1514/results/ref-cer.json', 'utf8'));
  const pools = Object.values(fitJ.pools), mid = pools.reduce((s, p) => s + p.pct_per_hour, 0);
  const lo = pools.reduce((s, p) => s + p.ci95[0], 0) / mid, hi = pools.reduce((s, p) => s + p.ci95[1], 0) / mid;
  const firstRead = lanesJ.lanes.find((l) => l.lane === 'ocr first read');
  // The lanes table prices with the four-rate fit when the fit has one; every Pareto point uses the one pooled flat
  // rate, so the first-read lane is re-priced here from its tokens (it once mixed four-rate OCR with flat translation).
  const flat = fitJ.pooled?.pct_week_per_1M_flat;
  const frPages = firstRead && (firstRead.db_written || firstRead.log_written_hyd);
  const frFlat = flat != null && frPages ? ['input', 'cache', 'visible', 'thinking'].reduce((s, k) => s + (firstRead[`a_${k}`] || 0), 0) / 1e6 * flat / frPages : null;
  const per = {   // % of an account-week per page written
    ocr: frFlat, translation: fitJ.tasks.translation?.pct_week_per_page_flat, picture: fitJ.tasks.pictures?.pct_week_per_page_flat,
  };
  const all = ref.table.find((r) => r.cell === '**all**');
  const window = `${fitJ.from.slice(0, 16)}Z to ${fitJ.to.slice(0, 16)}Z, ${fitJ.boxes.length} boxes, ${Object.keys(fitJ.pools).length} pools`;
  const out = { from: fitJ.from, to: fitJ.to, fee_week: bench.fee_week, source: 'v3 #1514 Part B (usage-bins.mjs fit + lanes)', tasks: {} };
  for (const task of ['ocr', 'translation', 'picture']) {
    const B = bench.tasks[task], h = B?.arms?.['gemini-4-hydrogen-low'];
    if (!h || per[task] == null) continue;
    const k = task === 'ocr' ? all.hyd_usable : h.k, n = task === 'ocr' ? all.pages : h.n;
    const usd = bench.fee_week * (per[task] / 100) / (k / n) * 1000;
    out.tasks[task] = { n_items: B.n_items, arms: { 'gemini-4-hydrogen-low-production': {
      k, n, wilson: h.wilson, paired_vs_flash: task === 'ocr' ? { arm_only: ref.table.filter((r) => !r.cell.startsWith('**')).reduce((s, r) => s + r.hyd_only, 0), flash_only: ref.table.filter((r) => !r.cell.startsWith('**')).reduce((s, r) => s + r.flash_only, 0), p: h.paired_vs_flash?.p } : h.paired_vs_flash,
      median_cer: task === 'ocr' ? all.hyd_median : (h.median_cer ?? null),
      pct_week_per_page: per[task],
      usd_per_1000_usable: { lo: usd * lo, hi: usd * hi },
      how: `priced from live lanes (${window}): ${(per[task]).toExponential(2)}% of an account-week per ${task === 'ocr' ? 'first-read ' : ''}page written, at one pooled rate (pool burn / tokens); quality ${task === 'ocr' ? 'from typed-reference CER on the same pages (#1514 Part A)' : 'from the #1476 bench arm (bench, not production pages)'}`,
    } } };
  }
  const file = 'scripts/eval/hydrogen-pf-1514/results/scores.json';
  if (has('apply')) fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
  console.log(JSON.stringify(out, null, 1));
}

const cmd = process.argv[2];
if (cmd === 'collect') await collect();
else if (cmd === 'fit') await fit();
else if (cmd === 'lanes') await lanes();
else if (cmd === 'scores') scores();
else if (import.meta.url === `file://${process.argv[1]}`) { console.error('usage: usage-bins.mjs collect|fit …'); process.exit(2); }
