#!/usr/bin/env node
// PRIOR ART: climits.py record_window_ends / window-ends.jsonl (no confidence, blind windows never close, no weekly
// sum); the 2026-12-01 one-off read of the laptop history quoted in #1488's Why (not kept as code). The analysis is
// scripts/lib/subscription-waste.mjs; this is its CLI and its ops_reports push (pattern: pipeline-now-push.mjs).
/**
 * subscription-waste-report — end-of-window records and the weekly line for unused subscription capacity (v3 #1488).
 *
 *   node scripts/maintenance/subscription-waste-report.mjs                 # print the week to now
 *   node scripts/maintenance/subscription-waste-report.mjs --push          # + ops_reports subscription-waste:latest
 *   node scripts/maintenance/subscription-waste-report.mjs --windows       # every end-of-window record since --since
 *   node scripts/maintenance/subscription-waste-report.mjs --backfill      # one-off: build backfill.jsonl (below)
 *   options: --to=ISO (end of the week, default now)  --since=2026-11-01  --dir=/root/subscription-meters
 *            --fees=<private plan-fee file, default <dir>/plan-fees.json (copy of ops costs/subscription/plan-fees.json)>
 *
 * Reads <dir>/history.jsonl (the recorder's rows) and <dir>/backfill.jsonl. --backfill writes backfill.jsonl from the
 * laptop copy (/root/claude-limits-backfill, source: laptop) and main's own climits files (/root/.claude-limits,
 * source: box-climits), rows since --since. Neither old Claude history kept the reset time, so their Claude windows
 * close on the bar (reset_basis bar-rise); agy rows carry the pool's reported reset.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyse, weekly, rowsFromClimitsHistory, rowsFromAgyHistory } from '../lib/subscription-waste.mjs';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const has = (k) => process.argv.includes(`--${k}`);
const DIR = arg('dir', process.env.SUBSCRIPTION_METERS_DIR || '/root/subscription-meters');
const SINCE = Date.parse(arg('since', '2026-11-01T00:00:00Z'));
const DAY = 24 * 3600e3;

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn last line */ }
  }
  return out;
}

/** Old climits files → rows, since `since`. Exact duplicates (same series, same read time) are dropped. */
export function backfillRows({ laptopDir = '/root/claude-limits-backfill', boxDir = '/root/.claude-limits', since = SINCE } = {}) {
  const rows = [];
  const add = (file, fn, source) => { for (const h of readJsonl(file)) if (Date.parse(h.t) >= since) rows.push(...fn(h, { source })); };
  add(path.join(laptopDir, 'history.jsonl'), rowsFromClimitsHistory, 'laptop');
  add(path.join(laptopDir, 'agy-history.jsonl'), rowsFromAgyHistory, 'laptop');
  add(path.join(boxDir, 'history.jsonl'), rowsFromClimitsHistory, 'box-climits');
  add(path.join(boxDir, 'agy-history.jsonl'), rowsFromAgyHistory, 'box-climits');
  const seen = new Set();
  return rows.filter((r) => { const k = `${r.meter}|${r.account}|${r.bucket}|${r.t}|${r.status}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

export function loadRows(dir = DIR) {
  return [...readJsonl(path.join(dir, 'backfill.jsonl')), ...readJsonl(path.join(dir, 'history.jsonl'))];
}

function loadFees() {
  const f = arg('fees', path.join(DIR, 'plan-fees.json'));
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}

async function main() {
  if (has('backfill')) {
    const out = path.join(DIR, 'backfill.jsonl');
    if (fs.existsSync(out) && !has('force')) { console.error(`${out} exists; --force to rebuild`); process.exit(1); }
    const rows = backfillRows();
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`wrote ${rows.length} rows to ${out}`);
    return;
  }
  const to = Date.parse(arg('to', new Date().toISOString()));
  const from = to - 7 * DAY;
  const fees = loadFees();
  const an = analyse(loadRows(), { now: to });
  an.ends = an.ends.filter((e) => Date.parse(e.window_end) >= SINCE && Date.parse(e.window_end) < to);
  const wk = weekly(an, { from, to, fees });
  if (has('windows')) {
    for (const e of an.ends) {
      console.log([e.window_end.slice(0, 16), e.meter, e.account, e.bucket, `unused=${e.unused_pct}%`, e.confidence, `age=${e.read_age_min}m`,
        e.reset_kind, `days=${e.window_days}`, `src=${e.sources.join('+')}`].join('  '));
    }
    console.log('');
  }
  console.log(wk.line);
  if (has('json')) console.log(JSON.stringify({ ...wk, open: an.open }, null, 1));
  if (!has('push')) return;
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const recent = an.ends.filter((e) => Date.parse(e.window_end) >= to - 35 * DAY);
    const doc = {
      _id: 'subscription-waste:latest', type: 'subscription-waste', generated_at: new Date().toISOString(), issue: 'v3 #1488',
      week: { from: wk.from, to: wk.to }, line: wk.line, totals: wk.totals, rows: wk.rows,
      windows_35d: recent, open: an.open, fees_known: !!fees, flaps_skipped: an.flaps,
    };
    await db.collection('ops_reports').replaceOne({ _id: doc._id }, doc, { upsert: true });
    // One frozen copy per week (the Sunday the weekly email reads), so a later week does not overwrite it.
    if (new Date(to).getUTCDay() === 0) await db.collection('ops_reports').replaceOne({ _id: `subscription-waste:week:${wk.to.slice(0, 10)}` }, { ...doc, _id: `subscription-waste:week:${wk.to.slice(0, 10)}` }, { upsert: true });
    console.log('pushed ops_reports subscription-waste:latest');
  } finally { await client.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
