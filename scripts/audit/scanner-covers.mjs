#!/usr/bin/env node
/**
 * Standing audit: live books whose cover is a scanner's page (v3#1203). Read-only.
 *
 * PRIOR ART: scripts/lib/scanner-covers.mjs holds the check (and its PRIOR ART); this is its command line. The same count
 * rides on the cover row of /platform/admin/line and the nightly stage_coverage_snapshots (scripts/lib/stage-coverage.mjs).
 *
 *   node --env-file=.env.production.local scripts/audit/scanner-covers.mjs [--json] [--fail-over=N]
 *
 * Exit 1 when the total is over --fail-over (default: never), so a cron can alarm on it.
 */
import { MongoClient } from 'mongodb';
import { findScannerCovers } from '../lib/scanner-covers.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? null;
const JSON_OUT = process.argv.includes('--json');
const FAIL_OVER = arg('fail-over') === null ? Infinity : Number(arg('fail-over'));

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 30000 });
await client.connect();
try {
  const r = await findScannerCovers(client.db('bookstore'));
  if (JSON_OUT) console.log(JSON.stringify(r));
  else {
    console.log(`covers on a scanner page: ${r.counts.total} (on a digitizer-insert page: ${r.counts['scanner-page']}; Archive item thumbnail of a Google scan: ${r.counts['ia-google-thumb']}; scanner pages read: ${r.scanner_pages})`);
    for (const f of r.findings) console.log(`  ${f.book_id} ${f.why}${f.page !== null ? ` p${f.page}${f.hidden ? ' hidden' : ''}` : ''} [${f.thumbnail_source ?? 'no source'}] ${(f.title ?? '').slice(0, 70)}`);
  }
  process.exitCode = r.counts.total > FAIL_OVER ? 1 : 0;
} finally {
  await client.close();
}
