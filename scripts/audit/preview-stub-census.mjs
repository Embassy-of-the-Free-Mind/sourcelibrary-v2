#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/preview-stub-terminal.mjs — counts the #4719 shape (pages_count > 60, 1–30 read) at a
 * post-OCR status, but fails only on books that ENTERED it in the last 24 h; the standing backlog is printed and never
 * tracked, which is how ~6,000 live stubs sat unnoticed until readers reported them (#1054). scripts/audit/
 * status-output-drift.mjs asks whether claimed output is absent, and a 25-page preview is present.
 * scripts/audit/pipeline-hold-drift.mjs reconciles holds, not coverage.
 *
 * preview-stub-census — the standing count of live books the pipeline left at a resting status with under half
 * their pages read (#1054). It should FALL as the first-read lanes read the held stubs; it exits 1 when it RISES.
 *
 * WHAT IS COUNTED. Live (visible, pages_count > 0), not an artwork record (resource_type), stored
 * pages_ocr < 50% of (pages_count − pages_blank) — the requeue bar of scripts/lib/finalize-decision.mjs — at:
 *   complete          any such book (the pipeline believes it is finished), and
 *   archive_complete  only with pages_ocr ≥ 1: a book that had its preview read and was left at the queue state only
 *                     the paid Phase 2 reads. With 0 read it is an ordinary book waiting for its first OCR.
 * Held books are not counted (status `held`): that excludes the scans-only holds, and also the stubs already in the
 * first-read queue, which are reported on their own line as the queue still to read.
 *
 * Stored counters, not a recount: the 2-hourly reconciler keeps them (page-counts.mjs), and a census over ~70K books
 * must stay a few aggregations.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/preview-stub-census.mjs [--state FILE] [--no-state]
 *     --state  JSON file holding the last run's total (default /var/log/sourcelibrary/preview-stub-census.json).
 *              The run compares with it, then overwrites it. Exit 1 when the total rose.
 * Read-only on Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { PREVIEW_STUB_FIRST_READ_HOLD } from '../lib/hold-reasons.mjs';

/** finalize-decision.mjs REQUEUE_BELOW. */
export const UNDER = 0.5;

const UNDER_HALF = { $expr: { $lt: [{ $ifNull: ['$pages_ocr', 0] }, { $multiply: [UNDER, { $subtract: ['$pages_count', { $ifNull: ['$pages_blank', 0] }] }] }] } };
const LIVE = { visible: true, pages_count: { $gt: 0 }, resource_type: { $exists: false } };

export const CENSUS = Object.freeze({
  ...LIVE, ...UNDER_HALF,
  $or: [
    { 'pipeline_auto.status': 'complete' },
    { 'pipeline_auto.status': 'archive_complete', pages_ocr: { $gte: 1 } },
  ],
});
export const QUEUED = Object.freeze({ ...LIVE, ...UNDER_HALF, 'pipeline_auto.status': 'held', 'pipeline_auto.hold.reason': PREVIEW_STUB_FIRST_READ_HOLD });

/** Exit code for this total against the last one: 1 when it rose. */
export const verdict = (total, last) => (Number.isFinite(last) && total > last ? 1 : 0);

async function main() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--state');
  const STATE = argv.includes('--no-state') ? null : (i >= 0 ? argv[i + 1] : '/var/log/sourcelibrary/preview-stub-census.json');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const B = client.db('bookstore').collection('books');
  const group = (match) => B.aggregate([
    { $match: match },
    { $group: { _id: '$pipeline_auto.status', books: { $sum: 1 }, unread: { $sum: { $max: [0, { $subtract: [{ $subtract: ['$pages_count', { $ifNull: ['$pages_blank', 0] }] }, { $ifNull: ['$pages_ocr', 0] }] }] } }, preview25: { $sum: { $cond: [{ $eq: ['$pages_ocr', 25] }, 1, 0] } } } },
    { $sort: { books: -1 } },
  ], { allowDiskUse: true }).toArray();
  const [rows, queued] = await Promise.all([group(CENSUS), group(QUEUED)]);
  await client.close();

  const at = new Date().toISOString();
  const total = rows.reduce((s, r) => s + r.books, 0);
  const pages = rows.reduce((s, r) => s + r.unread, 0);
  console.log(`PREVIEW-STUB CENSUS ${at} (#1054): live books at a resting status with under ${UNDER * 100}% of their pages read`);
  for (const r of rows) console.log(`  ${String(r._id).padEnd(18)} ${String(r.books).padStart(7)} books ${String(r.unread).padStart(9)} unread pp  (${r.preview25} at exactly 25 read)`);
  console.log(`  ${'TOTAL'.padEnd(18)} ${String(total).padStart(7)} books ${String(pages).padStart(9)} unread pp`);
  const q = queued[0] ?? { books: 0, unread: 0 };
  console.log(`  queued for the first-read lanes (held ${PREVIEW_STUB_FIRST_READ_HOLD}, still under ${UNDER * 100}%): ${q.books} books, ${q.unread} unread pp`);

  let last = null;
  if (STATE && fs.existsSync(STATE)) { try { last = JSON.parse(fs.readFileSync(STATE, 'utf8')).total; } catch { /* unreadable state = no comparison */ } }
  const code = verdict(total, last);
  if (STATE) {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ at, total, pages, queued: q.books, queued_pages: q.unread, by_status: Object.fromEntries(rows.map((r) => [r._id, r.books])) }) + '\n');
  }
  if (code) console.log(`\nFAIL: the census rose from ${last} to ${total}. A writer is leaving read-short books at a resting status (preview-stub-terminal.mjs --samples names recent ones).`);
  else console.log(`\nOK: ${last == null ? 'first run, no previous total' : `${last} → ${total}`}.`);
  process.exit(code);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
