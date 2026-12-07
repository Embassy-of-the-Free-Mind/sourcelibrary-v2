#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/backfill-cover-selection.mjs — the same pick, but only for `status: complete` books,
// with its own copy of the write and no sweep_log row; scripts/lib/cover-after-read.mjs is the shared step this runs.
/**
 * One pass of the cover-after-read step (v3#601) over the backlog: live books with text and no cover stamp, whatever
 * read them and whenever. sync-worker runs the same step every two hours for books read since its last run; this is
 * for the books read before the step existed. No model call.
 *
 *   node --env-file=.env.production.local scripts/maintenance/cover-after-read-backlog.mjs [--limit N] [--apply]
 *
 * Without --apply it writes nothing and prints what it would do. A run is undone from its sweep_log rows
 * (sweep cover-after-read-601: prior_thumbnail, prior_source).
 */
import { MongoClient } from 'mongodb';
import { coverBacklogBooks, coverBooks, scannerCoverBooks } from '../lib/cover-after-read.mjs';

const args = process.argv.slice(2);
const argOf = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const apply = args.includes('--apply');
const limit = Number(argOf('limit', 0));

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  const books = await coverBacklogBooks(db, { limit });
  console.log(`[cover-after-read] ${books.length} live books with text and no cover stamp${apply ? '' : ' (dry run: nothing written)'}`);
  const tally = await coverBooks(db, books, { apply });
  console.log(JSON.stringify(tally, null, 1));
  // Covers on a scanner page (v3#1203) are no decision: re-picked whatever wrote them.
  const scanner = await scannerCoverBooks(db);
  console.log(`[cover-after-read] ${scanner.length} live books whose cover is a scanner page`);
  console.log(JSON.stringify(await coverBooks(db, scanner, { apply, onScannerPage: true }), null, 1));
} finally {
  await client.close();
}
