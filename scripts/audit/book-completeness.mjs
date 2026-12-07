#!/usr/bin/env node
// PRIOR ART: scripts/lib/book-completeness.mjs — the rule; this is its command line. scripts/audit/pipeline-next-step-audit.mjs
// reports ONE next step per book (held books read only "held"); scripts/audit/record-completeness.mjs is per provider.
/**
 * book-completeness — which live books are only partly done, and what each one lacks (every part, not the first).
 *
 *   node --env-file=.env.production.local scripts/audit/book-completeness.mjs              # print the report, write ops_reports
 *   ... --dry-run                       # print only
 *   ... --list=cover [--only] [--free]  # every book missing a part (tsv: id, held, reads, pages, title);
 *                                       #   --only = it is the book's ONLY core gap; --free = not held
 *   ... --out=FILE.jsonl.gz             # every book with its parts
 *
 * WRITES ops_reports `book-completeness:latest` (counts and capped samples; /admin/pipeline/completeness reads it).
 * Nothing selects work from it: it is a report, not a queue.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { buildCompletenessReport, PARTS } from '../lib/book-completeness.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const has = (k) => process.argv.includes(`--${k}`);
const LIST = arg('list');
const OUT = arg('out');
const DRY = has('dry-run') || !!LIST;
if (LIST && !PARTS.includes(LIST)) { console.error(`--list must be one of ${PARTS.join(', ')}`); process.exit(1); }

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60_000, socketTimeoutMS: 30 * 60_000, heartbeatFrequencyMS: 30_000 });
await client.connect();
try {
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const gz = OUT ? zlib.createGzip() : null;
  const done = OUT ? new Promise((r) => gz.pipe(fs.createWriteStream(OUT)).on('finish', r)) : null;
  const listed = [];
  const onBook = (b, r) => {
    if (gz) gz.write(`${JSON.stringify({ id: b.id, held: !!b.pipeline_auto?.hold, ...r })}\n`);
    if (!LIST || !r.missing.includes(LIST)) return;
    if (has('only') && !(r.core_missing.length === 1 && r.core_missing[0] === LIST)) return;
    if (has('free') && b.pipeline_auto?.hold) return;
    listed.push([b.id, b.pipeline_auto?.hold ? 'held' : 'free', b.read_count ?? 0, b.pages_count, (b.display_title || b.title || '').slice(0, 90)]);
  };
  const doc = await buildCompletenessReport(db, { onBook, log: (m) => console.error(m) });
  if (gz) { gz.end(); await done; }

  if (LIST) {
    listed.sort((a, b) => b[2] - a[2]);
    for (const row of listed) console.log(row.join('\t'));
    console.error(`[book-completeness] ${listed.length} books missing ${LIST}${has('only') ? ' (only gap)' : ''}${has('free') ? ' (not held)' : ''}`);
  } else {
    const { books, held } = doc.denominator;
    const pct = (n) => `${((100 * n) / books).toFixed(1)}%`;
    console.log(`status ${doc.status}  live text books ${books} (held ${held})  every core part present: ${doc.complete_core} (${pct(doc.complete_core)})`);
    console.log('\nmissing, by part             books     %    held    free   only gap');
    for (const p of doc.parts) {
      const only = doc.only_missing.find((o) => o.part === p.part)?.books ?? '-';
      console.log(`  ${p.label.padEnd(24)} ${String(p.missing.books).padStart(7)} ${pct(p.missing.books).padStart(6)} ${String(p.missing.held).padStart(7)} ${String(p.missing.free).padStart(7)} ${String(only).padStart(8)}`);
    }
    console.log(`\ncovers on an external host (not R2): ${doc.cover_external}`);
    console.log('\nbooks by number of core gaps:', JSON.stringify(doc.gap_count));
    console.log('\ncommonest gap combinations:');
    for (const c of doc.combos.slice(0, 15)) console.log(`  ${String(c.books).padStart(7)}  (held ${c.held})  ${c.key}`);
    console.log('\nhold reasons:');
    for (const h of doc.hold_reasons.slice(0, 12)) console.log(`  ${String(h.books).padStart(7)}  ${h.reason}`);
  }
  if (doc.status !== 'ok') { console.error('[book-completeness] probe_broken: positive control failed, not writing'); process.exitCode = 2; }
  else if (!DRY) {
    await db.collection('ops_reports').replaceOne({ _id: doc._id }, doc, { upsert: true });
    console.error(`[book-completeness] wrote ops_reports ${doc._id} in ${Math.round(doc.duration_ms / 1000)} s`);
  }
} finally {
  await client.close();
}
