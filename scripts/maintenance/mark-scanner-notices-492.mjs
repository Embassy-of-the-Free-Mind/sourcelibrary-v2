#!/usr/bin/env node
/**
 * Hide the scanner notice pages already in live books, and undo that per book or per run (v3#492).
 *
 * PRIOR ART: scripts/maintenance/backfill-digitizer-pages.mjs — trusts the model's page-type tag and one English phrase, and
 * keeps no record to undo from. scripts/lib/scanner-notice.mjs holds the signature and the writer; this is only its bulk driver.
 *
 *   node --env-file=.env.production.local scripts/maintenance/mark-scanner-notices-492.mjs --out=/path/plan.jsonl     dry run
 *   ... --apply [--by-eye=/path/list.json] [--book=ID] [--limit=N]
 *   ... --undo --book=ID (its pages and cover)   |   --undo --run=RUN_ID (pages)   |   --undo --covers (every replaced cover)
 *
 * Nothing is deleted: text and English stay stored, and the page's earlier values are kept in sweep_log.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { SCANNER_SWEEP, markScannerNotices, undoScannerMarks } from '../lib/scanner-notice.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? null;
const has = (name) => process.argv.includes(`--${name}`);
const APPLY = has('apply');
const UNDO = has('undo');
const BOOK = arg('book');
const RUN = arg('run');
const LIMIT = Number(arg('limit') || 0);
const OUT = arg('out');
const BY_EYE = arg('by-eye');
const CONCURRENCY = 6;
/** The sweep that replaced covers which were scanner notices (run once from the job's scratch script, v3#492). */
const COVER_SWEEP = 'scanner-notice-covers-492';

const client = new MongoClient(process.env.MONGODB_URI, { compressors: ['zlib'], serverSelectionTimeoutMS: 30000, socketTimeoutMS: 120000 });
await client.connect();
const db = client.db('bookstore');

try {
  if (UNDO) {
    if (!BOOK && !RUN && !has('covers')) throw new Error('--undo needs --book=ID, --run=RUN_ID or --covers');
    const rows = BOOK || RUN ? await db.collection('sweep_log').find({ sweep: SCANNER_SWEEP, action: 'marked', ...(BOOK ? { book_id: BOOK } : {}), ...(RUN ? { 'detail.run': RUN } : {}) }).toArray() : [];
    let restored = 0;
    for (const row of rows) restored += await undoScannerMarks(db, row);
    // Covers this job replaced: the earlier cover fields are on the row. A cover changed since then is left as it is.
    const coverRows = await db.collection('sweep_log').find({ sweep: COVER_SWEEP, action: 'cover-replaced', ...(BOOK ? { book_id: BOOK } : {}) }).toArray();
    let covers = 0;
    for (const row of BOOK || has('covers') ? coverRows : []) {
      const prior = row.detail?.prior ?? {};
      const $set = { updated_at: new Date() };
      const $unset = { 'field_provenance.thumbnail': '' };
      for (const [field, value] of Object.entries(prior)) { if (value === null) $unset[field] = ''; else $set[field] = value; }
      const res = await db.collection('books').updateOne(
        { id: row.book_id, 'field_provenance.thumbnail.method': COVER_SWEEP },
        { $set, $unset },
      );
      covers += res.modifiedCount;
    }
    console.log(JSON.stringify({ undo: true, rows: rows.length, restored, covers_restored: covers }));
  } else {
    const runId = `sweep-${new Date().toISOString()}`;
    const byEyePageIds = BY_EYE ? new Set(JSON.parse(fs.readFileSync(BY_EYE, 'utf8')).map((r) => r.page)) : null;
    const filter = BOOK ? { id: BOOK } : { visible: true, pages_count: { $gt: 0 } };
    let books = await db.collection('books').find(filter, { projection: { _id: 0, id: 1, pipeline_auto: 1 } }).toArray();
    if (LIMIT) books = books.slice(0, LIMIT);
    const out = OUT ? fs.createWriteStream(OUT) : null;
    const totals = { run: runId, apply: APPLY, books: books.length, books_with_notice: 0, pages_found: 0, pages_marked: 0, already_hidden: 0, manual_skipped: 0, held_books: 0, held_pages_left: 0, lost_to_a_writer: 0, errors: 0 };
    let next = 0;
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (next < books.length) {
        const book = books[next++];
        try {
          const r = await markScannerNotices(db, book, { apply: APPLY, runId, byEyePageIds });
          totals.held_books += r.held ? 1 : 0;
          totals.already_hidden += r.alreadyHidden;
          totals.manual_skipped += r.manual;
          totals.pages_found += r.found.length;
          totals.pages_marked += r.marked;
          totals.lost_to_a_writer += r.lost;
          totals.held_pages_left += r.heldFound?.length ?? 0;
          if (r.found.length || r.heldFound?.length) out?.write(`${JSON.stringify(r)}\n`);
          if (r.found.length) totals.books_with_notice++;
        } catch (err) { totals.errors++; console.error(book.id, err.message); }
      }
    }));
    out?.end();
    console.log(JSON.stringify(totals));
  }
} finally {
  await client.close();
}
