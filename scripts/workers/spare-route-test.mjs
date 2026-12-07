#!/usr/bin/env node
// PRIOR ART: scripts/eval/error-zoo/repair-queue.mjs (status `no-route` per page, `by_cell` per cell: the count used
// here, unchanged; this never recounts) and scripts/eval/error-zoo/loop-week.mjs (prints the five largest no-route cells
// in the weekly digest, prose only). scripts/eval/estimator/router-table/rules.json `test_next` ranks cells for the
// router's own planner by variance, not by flagged pages, and starts nothing. scripts/lib/book-claims.mjs claims books,
// not cells. scripts/workers/claude-limits-share.mjs is the publish-on-main / read-on-guest pattern copied here. Nothing
// picked a cell to route-test from the flagged pages that wait on it, or kept two boxes off the same cell (v3#1409).
/**
 * spare-route-test (v3#1409): which router cell the spare lane route-tests next, and the claim that keeps it to one test
 * at a time across every box.
 *
 * The count is the repair queue's own. scripts/eval/error-zoo/repair-queue.mjs gives every flagged page a status, and
 * `no-route` means the cell binds no route, so no wave can repair the page (the 2026-11-23 digest on v2#8632: 8,441 of
 * 12,370). The queue file is written on main by the Monday loop (convergent-audit-weekly.sh). The other boxes cannot
 * read main's disk, so on main `pick` first publishes the newest queue's no-route counts per cell, with up to
 * PAGES_PER_CELL of each cell's no-route pages (one a book first), to ops_reports `repair-queue:no-route`; every box then
 * picks from that document.
 *
 * A cell is picked when, in order of most no-route pages:
 *   - no route test is in flight anywhere (ops_reports `spare-route-test:current`, a lease of LEASE_H hours);
 *   - its row in the CURRENT router table is still undecided (no row binds a route) and not `held` or `planned` (build.py:
 *     "a person owns it", e.g. Greek on lane A, #6694), and lists at least two candidate routes on the menu (rules.json menu.off_menu_stages
 *     are never candidates);
 *   - the lane has not started a test of it in the last RETEST_DAYS days (`spare-route-test:history`);
 *   - when a candidate route needs agy, an agy pool is open above every lane's reserve (agy-pools.mjs weeklyReserve, as a
 *     quality lane that yields to the finishing lanes) and its 5-hour bucket holds a quarter. Otherwise the next cell
 *     whose candidates need no agy is taken, or none (the lane then starts a repair wave).
 *
 *   node --env-file=.env.production.local scripts/workers/spare-route-test.mjs pick [--no-publish] [--queue=FILE]
 *        → one JSON line (--queue: choose from that file in memory, publish nothing; for a dry run off main.
 *          --no-publish on main reads main's newest queue file in memory the same way)
 *   … claim --cell=C --job=NAME --box=B      → {"ok": true|false, ...}: atomic, refuses while another test holds the lease
 *   … release --job=NAME [--outcome=TEXT]    → ends the lease (the job's last step); the history keeps the start date
 *   … release --job=NAME --not-started       → ends the lease and forgets the start (the job never ran: no 14-day wait)
 *   … pages --cell=C [--n=60]                → the cell's published no-route pages, one a book first (JSON lines)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const QUEUE_REPORT_ID = 'repair-queue:no-route';
export const CURRENT_ID = 'spare-route-test:current';
export const HISTORY_ID = 'spare-route-test:history';
export const LEASE_H = 24;           // a test is ~30 pages x arms + judge calls, 2-4 h; a crashed job frees the cell next day
export const RETEST_DAYS = 14;       // Derek 2026-11-30 (v3#1409): a cell tested in the last 14 days is skipped
export const QUEUE_MAX_AGE_DAYS = 14; // two Mondays missed: the counts are too old to choose by
export const PAGES_PER_CELL = 120;   // enough to draw ~30 pages one a book, with room for pages rewritten since
export const POOL_LANE = 'spare-route-test';

// ── pure (tests/unit/spare-route-test-1409.test.ts) ──

/** [[cell, no-route pages]] from a repair-queue file's by_cell, largest first. */
export function noRouteCells(byCell = {}) {
  return Object.entries(byCell).map(([c, v]) => [c, v?.statuses?.['no-route'] ?? v?.no_route ?? 0]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Up to `max` of a cell's no-route queue rows as {page_id, book_id}: one a book first, in queue order (most-read first). */
export function cellPages(rows, cell, max = PAGES_PER_CELL) {
  const mine = rows.filter((r) => r.cell === cell && r.status === 'no-route');
  const seen = new Set(), first = [], rest = [];
  for (const r of mine) (seen.has(r.book_id) ? rest : (seen.add(r.book_id), first)).push({ page_id: r.page_id, book_id: r.book_id });
  return [...first, ...rest].slice(0, max);
}

/** The document `pick` publishes from one queue file. */
export function queueReport(queue, { file = null, host = os.hostname(), now = new Date() } = {}) {
  const cells = {};
  for (const [c, n] of noRouteCells(queue.by_cell)) cells[c] = { no_route: n, pages: cellPages(queue.rows || [], c) };
  return { _id: QUEUE_REPORT_ID, built_at: queue.built_at, router_table: queue.router_table, file, host, published_at: now, cells };
}

/** A route id holds an off-menu stage (rules.json menu.off_menu_stages): never a candidate. */
export const offMenu = (route, stages = []) => String(route).split('>').some((s) => stages.includes(s) || stages.includes(s.split(/[@+]/)[0]));

/** Does a route read with agy (an agy pool pays for it)? */
export const needsAgy = (route) => /(^|>)agy/.test(String(route));

/**
 * Can the lane route-test this row? { ok, why, candidates }. Undecided = the row binds no route (boundRoute null);
 * `held` and `planned` are a person's decision, not missing evidence; a row with fewer than two candidate routes on the menu has nothing to compare.
 */
export function testable(row, { offMenuStages = [], bound = null } = {}) {
  if (!row) return { ok: false, why: 'no row in the router table: no candidate routes listed', candidates: [] };
  if (bound) return { ok: false, why: `decided: binds ${bound}`, candidates: [] };
  const decision = String(row.decision || '');
  // build.py: "held or planned: a person owns it" (#6694, #1359). A test would only argue with a person's decision.
  if (/^(held|planned)\b/i.test(decision)) return { ok: false, why: `${decision.split(' ')[0]}: a person owns it (${row.caveat || decision})`.slice(0, 160), candidates: [] };
  const candidates = [...new Set((row.routes || []).map((r) => r.id).filter((id) => id && !offMenu(id, offMenuStages)))];
  if (candidates.length < 2) return { ok: false, why: `fewer than two candidate routes on the menu (${candidates.join(', ') || 'none'})`, candidates };
  return { ok: true, why: decision.split(' (')[0] || 'undecided', candidates };
}

/**
 * The choice. cells: [[cell, n]]; rowOf(cell) → { row, bound }; history: { cell: { started_at } }; current: the claim
 * doc or null; agyOpen(): bool, asked at most once and only when a candidate needs agy.
 * → { cell, no_route, candidates, needs_agy, decision, skipped } or { cell: null, why, skipped }.
 */
export function chooseCell({ cells, rowOf, offMenuStages = [], history = {}, current = null, agyOpen = () => false, now = new Date() }) {
  if (current?.cell && current.lease_until && new Date(current.lease_until) > now) {
    return { cell: null, why: `a route test is in flight: ${current.cell} (${current.job} on ${current.box}, lease to ${new Date(current.lease_until).toISOString().slice(0, 16)}Z)`, skipped: [] };
  }
  const skipped = [];
  let agy = null;
  for (const [cell, n] of cells) {
    const { row, bound } = rowOf(cell) || {};
    const t = testable(row, { offMenuStages, bound });
    if (!t.ok) { skipped.push({ cell, no_route: n, why: t.why }); continue; }
    const last = history[cell]?.started_at;
    if (last && now - new Date(last) < RETEST_DAYS * 864e5) { skipped.push({ cell, no_route: n, why: `tested ${String(last).slice(0, 10)}, inside ${RETEST_DAYS} days` }); continue; }
    const needs = t.candidates.some(needsAgy);
    if (needs) {
      if (agy === null) agy = !!agyOpen();
      if (!agy) { skipped.push({ cell, no_route: n, why: 'a candidate needs agy and no agy pool is above its reserve' }); continue; }
    }
    return { cell, no_route: n, candidates: t.candidates, needs_agy: needs, decision: String(row.decision || ''), skipped };
  }
  return { cell: null, why: cells.length ? 'no no-route cell the lane can test now' : 'the repair queue lists no no-route pages', skipped };
}

/** Is the published queue fresh enough to choose by? */
export const queueFresh = (doc, now = new Date()) => !!doc?.built_at && now - new Date(doc.built_at) <= QUEUE_MAX_AGE_DAYS * 864e5;

// ── runner ──

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const has = (n) => process.argv.includes(`--${n}`);

async function publishLocal(db) {
  const { latestQueue } = await import('../batch/wrong-leaf-repair.mjs');
  const file = latestQueue();
  if (!file) return null;   // not main: nothing to publish
  const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
  const have = await db.collection('ops_reports').findOne({ _id: QUEUE_REPORT_ID }, { projection: { built_at: 1 } });
  if (have?.built_at && new Date(have.built_at) >= new Date(queue.built_at)) return have.built_at;
  const { _id, ...doc } = queueReport(queue, { file });
  await db.collection('ops_reports').updateOne({ _id }, { $set: doc }, { upsert: true });
  return queue.built_at;
}

/**
 * Pools agy-guard has fenced for a Google ToS suspension on this box (v3#182): `<TOS_DIR>/<account>.suspended`, the
 * account named as agy-guard names it (the default login is `main`, a pool its AGY_HOME basename). A suspended account
 * still answers /quota with a full week, so the quota reading alone calls it open (2026-12-06: the lane started the
 * korean-lite/print test on l7a with all three pools fenced, and its first agy calls came back 403). Only the pick skips
 * them: lanes keep calling through agy-guard, whose probe is what lifts the fence.
 */
export const TOS_DIR = process.env.AGY_TOS_DIR || '/root/agy-quota/tos';
export const tosAccount = (home) => (home ? path.basename(home) : 'main');
export const withoutSuspended = (pools, isSuspended) => pools.filter((p) => !isSuspended(tosAccount(p.home)));

function agyOpenNow() {
  return async (db) => {
    const { readPools, choosePool, weeklyReserve, pullFinishQueue } = await import('../lib/agy-pools.mjs');
    await pullFinishQueue(db, { log: () => {} });
    const pools = withoutSuspended(readPools(), (acct) => fs.existsSync(path.join(TOS_DIR, `${acct}.suspended`)));
    const p = choosePool(pools, (r) => ({ open: (r.weekly ?? 0) >= weeklyReserve({ resetTime: r.weeklyReset, lane: POOL_LANE, yieldToFinish: true }) && (r.fiveHour ?? 0) >= 0.25 }));
    return p ? { open: true, pool: p.home ? path.basename(p.home) : 'default', weekly: p.reading.weekly } : { open: false, ...(pools.length === 0 && { why: 'every agy pool is fenced for a ToS suspension (v3#182)' }) };
  };
}

async function pick(db) {
  // --queue=FILE: choose from that queue file in memory (a dry run off main), publishing nothing. --no-publish on main
  // (the lane's dry run) reads main's newest queue file the same way, so a dry run there shows the real choice.
  let qfile = arg('queue') ?? null;
  if (!qfile && has('no-publish')) qfile = (await import('../batch/wrong-leaf-repair.mjs')).latestQueue();
  const local = qfile ? queueReport(JSON.parse(fs.readFileSync(qfile, 'utf8')), { file: qfile }) : null;
  const published = local || has('no-publish') ? null : await publishLocal(db).catch((e) => { console.error(`publish failed: ${e.message}`); return null; });
  const doc = local ?? await db.collection('ops_reports').findOne({ _id: QUEUE_REPORT_ID });
  if (!queueFresh(doc)) return { cell: null, why: doc ? `the published repair queue is from ${String(doc.built_at).slice(0, 10)}, older than ${QUEUE_MAX_AGE_DAYS} days` : 'no repair queue published yet (main publishes it on its next lane run)', skipped: [] };
  const { loadCurrentTable, boundRoute } = await import('../lib/router-binding.mjs');
  const table = loadCurrentTable();
  const rules = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'eval', 'estimator', 'router-table', 'rules.json'), 'utf8'));
  const [current, history] = await Promise.all([db.collection('ops_reports').findOne({ _id: CURRENT_ID }), db.collection('ops_reports').findOne({ _id: HISTORY_ID })]);
  // agy is read (a quota call per login) only when a candidate needs it; the answer is computed before chooseCell runs
  // synchronously, but only if some testable cell needs agy.
  const cells = Object.entries(doc.cells || {}).map(([c, v]) => [c, v.no_route]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const rowOf = (c) => { const row = table.rows.get(c) ?? null; return { row, bound: row ? boundRoute(row) : null }; };
  const offMenuStages = rules.menu?.off_menu_stages || [];
  const anyAgy = cells.some(([c]) => { const { row, bound } = rowOf(c); const t = testable(row, { offMenuStages, bound }); return t.ok && t.candidates.some(needsAgy); });
  const agy = anyAgy && !(current?.lease_until && new Date(current.lease_until) > new Date()) ? await agyOpenNow()(db).catch(() => ({ open: false })) : { open: false };
  const out = chooseCell({ cells, rowOf, offMenuStages, history: history?.cells || {}, current, agyOpen: () => agy.open });
  return { ...out, queue_built_at: doc.built_at, router_table: table.name, ...(published && { published }), ...(anyAgy && { agy }) };
}

async function claim(db) {
  const cell = arg('cell'), job = arg('job'), box = arg('box', os.hostname());
  if (!cell || !job) throw new Error('claim needs --cell and --job');
  const now = new Date(), lease_until = new Date(now.getTime() + LEASE_H * 3600e3);
  try {
    // Matches only a free or expired lease; with an active one the upsert collides on _id and is refused.
    await db.collection('ops_reports').updateOne({ _id: CURRENT_ID, $or: [{ lease_until: { $lte: now } }, { lease_until: null }] },
      { $set: { cell, job, box, started_at: now, lease_until } }, { upsert: true });
  } catch (e) {
    if (e?.code === 11000) { const c = await db.collection('ops_reports').findOne({ _id: CURRENT_ID }); return { ok: false, why: `held by ${c?.job} on ${c?.box} (${c?.cell})` }; }
    throw e;
  }
  await db.collection('ops_reports').updateOne({ _id: HISTORY_ID }, { $set: { [`cells.${cell.replace(/\./g, '_')}`]: { started_at: now, job, box } } }, { upsert: true });
  return { ok: true, cell, job, box, lease_until };
}

async function release(db) {
  const job = arg('job');
  if (!job) throw new Error('release needs --job');
  const cur = await db.collection('ops_reports').findOne({ _id: CURRENT_ID });
  if (!cur || cur.job !== job) return { ok: false, why: `the lease is not ${job}'s (${cur?.job ?? 'none'})` };
  await db.collection('ops_reports').updateOne({ _id: CURRENT_ID, job }, { $set: { lease_until: new Date(), ended_at: new Date(), outcome: arg('outcome', null) } });
  const key = `cells.${cur.cell.replace(/\./g, '_')}`;
  // --not-started: the job never ran, so the cell was not tested and must not wait RETEST_DAYS.
  if (has('not-started')) await db.collection('ops_reports').updateOne({ _id: HISTORY_ID, [`${key}.job`]: job }, { $unset: { [key]: '' } });
  else if (arg('outcome')) await db.collection('ops_reports').updateOne({ _id: HISTORY_ID }, { $set: { [`${key}.outcome`]: arg('outcome') } });
  return { ok: true, cell: cur.cell };
}

async function pages(db) {
  const doc = await db.collection('ops_reports').findOne({ _id: QUEUE_REPORT_ID });
  const list = (doc?.cells?.[arg('cell')]?.pages || []).slice(0, Number(arg('n', PAGES_PER_CELL)));
  return list.map((p) => JSON.stringify(p)).join('\n');
}

async function main() {
  const cmd = process.argv[2];
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  try {
    if (cmd === 'pick') console.log(JSON.stringify(await pick(db)));
    else if (cmd === 'claim') console.log(JSON.stringify(await claim(db)));
    else if (cmd === 'release') console.log(JSON.stringify(await release(db)));
    else if (cmd === 'pages') console.log(await pages(db));
    else { console.error('usage: spare-route-test.mjs pick|claim|release|pages (see the header)'); process.exitCode = 2; }
  } finally { await client.close(); }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
