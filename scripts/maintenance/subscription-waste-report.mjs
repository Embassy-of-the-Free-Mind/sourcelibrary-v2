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
 *   node scripts/maintenance/subscription-waste-report.mjs --forward [--push] [--alert]
 *        # looking ahead (v3 #1488, 2026-12-12): one line per Claude account (left, reset, pace, forecast unused past
 *        # Derek's reserve, translation lined up). --push writes ops_reports subscription-forward:latest (situation and
 *        # the morning brief read it) and files the laptop's shared reading (claude-limits:laptop) into the history for
 *        # accounts main's poll lacks. --alert sends the 72 h / 24 h phone alert (state: <dir>/forward-alerts.json).
 *   node scripts/maintenance/subscription-waste-report.mjs --replay [--since=2026-11-01]   # the alert rule over the history
 *   node scripts/maintenance/subscription-waste-report.mjs --test-alert    # one alert marked TEST through ntfy, read back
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
import { analyse, weekly, rowsFromClimitsHistory, rowsFromAgyHistory, rowsFromClimitsLatest, forwardLines, forwardBlock, alertsDue, alertMessage, replayAlerts, causeOf, doingOf, ALERT_LOSS_PTS } from '../lib/subscription-waste.mjs';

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

/** The forward line's context from Mongo: accounts climits knows, the laptop's share, translation lined up. */
export async function readForwardCtx(db) {
  const ops = db.collection('ops_reports');
  const [lim, laptop, wl] = await Promise.all([
    ops.findOne({ _id: 'claude-limits:latest' }),
    ops.findOne({ _id: LAPTOP_ID }),
    ops.findOne({ _id: 'last-hour-worklist:latest' }, { projection: { 'translate.pages': 1, 'translate.built_at': 1, built_at: 1 } }),
  ]);
  const tr = wl?.translate;
  const builtAt = tr?.built_at || wl?.built_at;
  return {
    limits: lim, laptop,
    known: [...(lim?.accounts || []), ...(laptop?.accounts || [])].map((a) => String(a.email).toLowerCase()),
    ctx: { translate_pages: typeof tr?.pages === 'number' ? tr.pages : null, worklist_age_h: builtAt ? Math.round((Date.now() - Date.parse(builtAt)) / 360e3) / 10 : null },
  };
}

/** The laptop's climits reading (claude-limits-share.mjs push-laptop), for accounts main's poll does not read. */
export const LAPTOP_ID = 'claude-limits:laptop';

/** Rows from the laptop's share for accounts main's poll lacks, not filed before (state: { [account|bucket]: t }). */
export function laptopRows(laptop, limits, state = {}) {
  if (!laptop?.accounts?.length) return { rows: [], state };
  const mainHas = new Set((limits?.accounts || []).filter((a) => a.ok).map((a) => String(a.email).toLowerCase()));
  const doc = { ...laptop, accounts: laptop.accounts.filter((a) => !mainHas.has(String(a.email).toLowerCase())) };
  const next = { ...state };
  // Each account keeps its own read time, so an old reading is filed at its own time, never as fresh.
  const rows = rowsFromClimitsLatest(doc, { source: 'laptop-share', now: Date.now(), staleMin: Infinity })
    .filter((r) => r.status === 'ok' && next[`${r.account}|${r.bucket}`] !== r.t);
  for (const r of rows) next[`${r.account}|${r.bucket}`] = r.t;
  return { rows, state: next };
}

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.writeFileSync(`${f}.tmp`, JSON.stringify(v)); fs.renameSync(`${f}.tmp`, f); };

async function withDb(fn) {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
  try { await client.connect(); return await fn(client.db(process.env.MONGODB_DB || 'bookstore')); } finally { await client.close(); }
}

async function sendAlert(a, { test = false } = {}) {
  const { ntfyPost } = await import('../lib/ntfy-send.mjs');
  const { title, body } = alertMessage(a, { test });
  // No wake class: by #1431 this goes to the quiet topic, which the phone shows without a sound.
  const res = await ntfyPost(null, { headers: { Title: title, Priority: '3', Tags: 'hourglass' }, body }, { src: 'subscription-waste-report.mjs' });
  if (!res.ok) throw new Error(`ntfy ${res.status}`);
  return { title, body };
}

async function forward() {
  const now = Date.now();
  await withDb(async (db) => {
    const f = await readForwardCtx(db);
    if (has('push')) {
      const st = path.join(DIR, 'laptop-share-state.json');
      const { rows, state } = laptopRows(f.laptop, f.limits, readJson(st, {}));
      if (rows.length) fs.appendFileSync(path.join(DIR, 'history.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      writeJson(st, state);
      if (rows.length) console.log(`filed ${rows.length} laptop-share rows`);
    }
    const lines = forwardLines(loadRows(), { now, known: f.known, ctx: f.ctx });
    const block = forwardBlock(lines, f.ctx);
    console.log(block);
    let sent = [];
    if (has('alert')) {
      const sp = path.join(DIR, 'forward-alerts.json');
      const due = alertsDue(lines, readJson(sp, {}), { now });
      for (const a of due.send) {
        try { await sendAlert(a); sent.push({ key: a.key, stage: a.stage, at: new Date().toISOString() }); console.log(`alert sent: ${a.line.label} ${a.stage} h`); }
        catch (e) { console.error(`alert NOT sent (${a.line.label} ${a.stage} h): ${e.message}`); delete due.sent[a.key]; }
      }
      writeJson(sp, due.sent);
    }
    if (has('push')) {
      await db.collection('ops_reports').replaceOne({ _id: 'subscription-forward:latest' }, {
        _id: 'subscription-forward:latest', type: 'subscription-forward', issue: 'v3 #1488', generated_at: new Date(now).toISOString(),
        block, lines, ctx: f.ctx, alerts_sent: sent,
      }, { upsert: true });
      console.log('pushed ops_reports subscription-forward:latest');
    }
  });
}

/** One alert marked TEST through the real path, then read back from the topic. */
async function testAlert() {
  const f = await withDb(readForwardCtx);
  const lines = forwardLines(loadRows(), { now: Date.now(), known: f.known, ctx: f.ctx }).filter((l) => l.status === 'ok' && l.pace_pct_per_day != null);
  const l = lines.sort((a, b) => ((a.hours_left > 72) - (b.hours_left > 72)) || ((b.lost_20x_pts || 0) - (a.lost_20x_pts || 0)))[0];
  if (!l) throw new Error('no measured account to build a test alert from');
  l.cause = causeOf(l, f.ctx); l.doing = doingOf(l, f.ctx);
  const sentMsg = await sendAlert({ stage: l.hours_left <= 24 ? 24 : 72, line: l }, { test: true });
  console.log(`sent: ${sentMsg.title}\n${sentMsg.body}`);
  const { ntfyPollText } = await import('../lib/ntfy-send.mjs');
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const text = await ntfyPollText('/json?poll=1&since=10m');
    const hit = text.split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return null; } })
      .find((m) => m?.title === sentMsg.title);
    if (hit) { console.log(`READ BACK: id ${hit.id} at ${new Date(hit.time * 1000).toISOString()} title "${hit.title}"`); return; }
  }
  throw new Error('sent, but not read back from the topic within 30 s');
}

function replay() {
  const to = Date.parse(arg('to', new Date().toISOString()));
  const r = replayAlerts(loadRows(), { from: SINCE, to });
  console.log(`Replay of the expiry alert (>${ALERT_LOSS_PTS} pts past the reserve, at 72 h and 24 h) over ${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}: ${r.fired.length} alerts`);
  for (const f of r.fired) console.log(`  ALERT ${f.at.slice(0, 16)} ${f.label} ${f.stage}h: ${f.left_pct}% left, pace ${f.pace_pct_per_day}/day, forecast ${f.forecast_lost_pct} lost (reset ${f.resets_at.slice(0, 16)})`);
  console.log('Windows that reset in the span (unused at reset; past the reserve; alerts before it):');
  for (const w of r.windows) console.log(`  ${w.window_end.slice(0, 16)} ${w.label.padEnd(4)} unused ${w.unused_pct}% (${w.confidence}) lost ${w.lost_pct} → ${w.alerts.length ? w.alerts.join(', ') : 'no alert'}`);
  if (has('json')) console.log(JSON.stringify(r, null, 1));
}

async function main() {
  if (has('forward')) return forward();
  if (has('test-alert')) return testAlert();
  if (has('replay')) return replay();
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
    // The look-back line and the look-ahead line side by side (v3 #1488, 2026-12-12).
    // A failed look-ahead never costs the look-back record: it is said in the doc instead.
    let forwardText;
    try {
      const f = await readForwardCtx(db);
      forwardText = forwardBlock(forwardLines(loadRows(), { now: Date.now(), known: f.known, ctx: f.ctx }), f.ctx);
    } catch (e) { forwardText = `Claude weeks ahead: could not be computed (${String(e.message).slice(0, 120)})`; }
    console.log(`\n${forwardText}`);
    const doc = {
      _id: 'subscription-waste:latest', type: 'subscription-waste', generated_at: new Date().toISOString(), issue: 'v3 #1488',
      week: { from: wk.from, to: wk.to }, line: wk.line, totals: wk.totals, rows: wk.rows,
      windows_35d: recent, open: an.open, fees_known: !!fees, flaps_skipped: an.flaps, forward: forwardText,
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
