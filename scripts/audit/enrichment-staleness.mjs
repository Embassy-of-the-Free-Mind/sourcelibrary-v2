#!/usr/bin/env node
// PRIOR ART: scripts/lib/enrichment-staleness.mjs — the rule and the refresh; this is its command line. scripts/workers/
// priority-queue.mjs — the same index-driven window over `translation.updated_at`, for the translation queue, not for
// enrichment. scripts/lib/stage-coverage.mjs measureSummaries — counted books that HAVE a summary, never whether it
// is out of date.
/**
 * enrichment-staleness — which visible books' summary, index and chapter list were written before a material share
 * of the English they serve now (v3#600). The rule and what reads the result: scripts/lib/enrichment-staleness.mjs.
 *
 *   node --env-file=.env.production.local scripts/audit/enrichment-staleness.mjs [--full] [--dry-run] [--limit=N]
 *        [--concurrency=8] [--out=FILE.jsonl.gz]
 *
 * --full   reads every visible book with pages and English that carries one of the three stamps (25,524 on
 *          2026-11-20). Without it: incremental (see refreshStalenessReport). --out writes every classified book.
 * WRITES ops_reports `enrichment-staleness:latest` unless --dry-run or --limit. ACTUATION: the agy enrichment lane
 * enriches the books it calls material again.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { refreshStalenessReport, STALENESS_REPORT_ID, ENRICH_STEPS } from '../lib/enrichment-staleness.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const DRY = process.argv.includes('--dry-run');
const LIMIT = Number(arg('limit') || 0);
const OUT = arg('out');

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60_000 });
await client.connect();
try {
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const gz = OUT ? zlib.createGzip() : null;
  const done = OUT ? new Promise((r) => gz.pipe(fs.createWriteStream(OUT)).on('finish', r)) : null;
  const doc = await refreshStalenessReport(db, {
    full: process.argv.includes('--full'), limit: LIMIT, write: !DRY,
    concurrency: Math.max(1, Math.min(16, Number(arg('concurrency') || 8))),
    onClassified: gz ? (c) => gz.write(`${JSON.stringify(c)}\n`) : null,
    log: (m) => console.log(m),
  });
  if (gz) { gz.end(); await done; }
  for (const s of ENRICH_STEPS) {
    const c = doc.counts[s];
    console.log(`  ${s}: ${c.any_after} with English written after the stamp, ${c.seam_only} seam edits only, ${c.material} material`);
  }
  console.log(DRY || LIMIT ? '[enrichment-staleness] not written (--dry-run or --limit)' : `[enrichment-staleness] wrote ${STALENESS_REPORT_ID}: ${doc.books.length} books listed, ${Math.round(doc.duration_ms / 1000)} s`);
} finally {
  await client.close();
}
