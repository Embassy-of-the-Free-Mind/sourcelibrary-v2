#!/usr/bin/env node
// PRIOR ART: scripts/workers/image-extract-worker.mjs `--engine agy` (#437) — the extraction itself; it takes only a
// hand-made --books-file, and its status-driven mode is the paid path (Batch API, Phase 8), shut with the dial. This
// wrapper is the missing selection: it feeds the agy engine from the images queue. scripts/workers/catalogue-agy-lane.mjs
// is the same shape for catalogue details.
/**
 * images-agy-queue — drain the pictures queue on the subscription (Derek 2026-11-18: "get the images done").
 *
 * WHICH BOOKS. Live books (visible, pages, not artwork, not held) whose `pipeline_next` is `images / not_extracted`,
 * in the priority queue's order (v3#461 `priority-queue:ranks`, when fresh) for the books it ranks, then reader
 * requests (processing_priority >= 90), then read_count, minus any book this lane attempted in the last --cooldown-days (default 3; a book whose pages keep
 * failing does not take every run). Written to a file and handed to image-extract-worker.mjs --engine agy, which
 * sends only pages not already extracted, writes detected_images + gallery rows, stamps images_done_at when the book
 * is finished, and records a sweep_log row per book (sweep `images-agy-queue`) with its agy call count.
 *
 * PACE. --max-calls-day: the agy calls in today's sweep_log rows (default 3000; Papin 1695 took 11 calls for 8
 * candidate pages). The pool: the first of POOL_HOMES above the enrich lane's floor (cli-ocr-lane.mjs quotaFloor), and
 * the worker's own --agy-floor and quota stop. Paused by the `images` pause key.
 *
 * RUN RECORD. One `cron_runs` row per run under `images-agy-queue` (v3#601), stops included (pause, daily cap, no
 * pool open, queue empty), so a lane that stops is visible on /admin/pipeline beside the worker's own rows.
 *
 *   node scripts/workers/images-agy-queue.mjs [--books 40] [--max-calls-day 3000] [--deadline-min 50] [--dry-run]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { readPools, choosePool, poolName } from '../lib/agy-pools.mjs';
import { quotaFloor } from '../batch/cli-ocr-lane.mjs';
import { isPaused } from '../lib/pause.mjs';
import { NOT_HELD } from '../lib/pipeline-hold.mjs';
import { readQueueRanks, queueRankOrder, REQUEST_PRIORITY } from '../lib/priority-queue.mjs';
import { writeCronRun } from '../lib/cron-run.mjs';
import { skipIfEngineUnavailable } from '../lib/engines.mjs';

export const SWEEP = 'images-agy-queue';
export const QUEUE_FILTER = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' },
  'pipeline_next.step': 'images', 'pipeline_next.reason': 'not_extracted',
  ...NOT_HELD,
});

export const CRON = 'images-agy-queue';

/** The lane's own order after the queue's ranks: reader requests, then the most-read book, then id. */
export function byRequestThenReads(a, b) {
  const ra = (a.processing_priority ?? 0) >= REQUEST_PRIORITY, rb = (b.processing_priority ?? 0) >= REQUEST_PRIORITY;
  if (ra !== rb) return ra ? -1 : 1;
  return ((b.read_count ?? 0) - (a.read_count ?? 0)) || String(a.id).localeCompare(String(b.id));
}

const args = process.argv.slice(2);
const argOf = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };

async function main() {
  skipIfEngineUnavailable('agy', 'images-agy-queue');
  const books = Number(argOf('books', 40));
  const capDay = Number(argOf('max-calls-day', 3000));
  const cooldownDays = Number(argOf('cooldown-days', 3));
  const deadlineMin = Number(argOf('deadline-min', 50));
  const dryRun = args.includes('--dry-run');
  const start = Date.now();

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  // Every stop writes its row (a dry run writes none): a lane that stops is a row, not silence.
  const record = (status, summary, actions = {}) => (dryRun ? null : writeCronRun(db, { cron: CRON, start, status, summary, actions }));
  try {
    const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
    if (isPaused(control, 'images')) { console.log('[IMAGES-AGY] images step paused: nothing sent'); await record('skipped', 'skipped: images step paused'); return 0; }

    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    const [used] = await db.collection('sweep_log').aggregate([
      { $match: { sweep: SWEEP, timestamp: { $gte: today } } },
      { $group: { _id: null, calls: { $sum: { $ifNull: ['$detail.agy_calls', 0] } } } },
    ]).toArray();
    const usedToday = used?.calls ?? 0;
    if (usedToday >= capDay) { console.log(`[IMAGES-AGY] daily cap: ${usedToday}/${capDay} agy calls today`); await record('skipped', `skipped: daily cap ${usedToday}/${capDay} agy calls`, { calls_today: usedToday }); return 0; }

    const since = new Date(Date.now() - cooldownDays * 86400e3);
    const recent = await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, timestamp: { $gte: since } });
    const waiting = await db.collection('books').find({ ...QUEUE_FILTER, id: { $nin: recent } })
      .project({ _id: 0, id: 1, processing_priority: 1, read_count: 1 }).toArray();
    const q = queueRankOrder(await readQueueRanks(db), byRequestThenReads);
    console.log(`[IMAGES-AGY] ${q.note}`);
    waiting.sort(q.order ?? byRequestThenReads);
    const ranked = q.rank ? waiting.filter((b) => q.rank.has(b.id)).length : 0;
    const ids = waiting.slice(0, books).map((b) => b.id);
    if (!ids.length) { console.log('[IMAGES-AGY] queue empty'); await record('success', 'queue empty (or every book in its cooldown)', { waiting: 0 }); return 0; }

    const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
    const pick = choosePool(readPools(), (r) => { const q = quotaFloor(toBuckets(r), { floor5h: 0.25, lane: 'enrich' }); return { open: q.ok, why: q.why }; });
    if (!pick) { console.log('[IMAGES-AGY] no pool above its quota floor: nothing sent'); await record('skipped', 'skipped: no agy pool above its quota floor', { waiting: waiting.length }); return 0; }

    const file = path.join(os.tmpdir(), `${SWEEP}-${process.pid}.txt`);
    fs.writeFileSync(file, ids.join('\n') + '\n');
    console.log(`[IMAGES-AGY] ${ids.length} books of ${waiting.length} waiting (${ranked} ranked by the priority queue), pool ${poolName(pick)}, ${usedToday}/${capDay} calls today${dryRun ? ' (dry run)' : ''}`);
    if (dryRun) { console.log(ids.join('\n')); return 0; }

    const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), 'image-extract-worker.mjs');
    const env = { ...process.env, IMAGE_EXTRACT_BOOKS_PER_RUN: String(ids.length), IMAGE_EXTRACT_DEADLINE_MIN: String(deadlineMin), AGY_POOL_SHARED: '1' };
    if (pick.home) env.AGY_HOME = pick.home; else delete env.AGY_HOME;
    const r = spawnSync(process.execPath, [worker, '--books-file', file, '--engine', 'agy', '--sweep-tag', SWEEP], { stdio: 'inherit', env });
    fs.rmSync(file, { force: true });
    const code = r.status ?? 1;
    // The worker writes its own row (image-extract-worker, engine agy) with the counts; this one says the lane ran.
    await record(code === 0 ? 'success' : code === 3 ? 'partial' : 'failed',
      `${ids.length} books sent to the worker (${ranked} ranked waiting), pool ${poolName(pick)}, worker exit ${code}${code === 3 ? ' (quota stop)' : ''}`,
      { books: ids.length, waiting: waiting.length, ranked_waiting: ranked, worker_exit: code, calls_before: usedToday });
    return code;
  } finally {
    await client.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code)).catch((e) => { console.error(e); process.exit(1); });
}
