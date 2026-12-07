#!/usr/bin/env node
// PRIOR ART: scripts/workers/pipeline-orchestrator.mjs Phase 1.6 — the same step on the paid API, and it only takes
// books at `archive_complete` with preview OCR, so a book a lane carried past that status (shelf imports, the CLI
// OCR lanes) is never catalogued. scripts/workers/lib/enrich-agy-lane.mjs — the agy transport, pool choice and quota
// floor this lane borrows; it writes summaries and chapters, not catalogue fields, so it does not fit.
/**
 * catalogue-agy-lane — the "Catalogue details" step on the subscription (agy, Gemini 3.8 Flash low, $0 API), #494.
 *
 * Cheapest source first (Derek 2026-11-18, "most efficient way"):
 *   tier 1  the source libraries' own records (place, publisher, year) — no model; scripts of #504, not here.
 *   tier 2  BATCH: BATCH_SIZE books per call from what we already hold — stored title + the English summary →
 *           English title, description, subjects, keywords (catalogue-classify.mjs buildBatchPrompt). About 20× fewer
 *           calls than reading each book, and a fraction of the input.
 *   tier 3  FULL READ: one call per book on its first 25 OCR pages (Phase 1.6's prompt), only for books with no
 *           English summary, or that tier 2 deferred (low confidence, or no answer for that id).
 *
 * WHICH BOOKS. Live books (visible, pages, not artwork, not held) with OCR on at least 3 pages and no
 * `ai_metadata.enriched_at`, whatever their pipeline status. Non-English books still showing their original title
 * as the English one go first (needsEnglishTitle), then the rest; each group by read_count.
 *
 * WHAT IT WRITES. Phase 1.6's fields through the shared builder (buildCatalogueUpdates): fills only what is missing,
 * at medium+ confidence, with field_provenance naming the model (`agy:<model>`) and the method (`summary-batch` or
 * `text`). `ai_metadata` is written when a book is settled, so it is asked once; a tier-2 deferral writes no
 * ai_metadata, only a sweep_log row, so tier 3 picks the book up. Then `pipeline_next` is re-stamped.
 * Not done here: Phase 1.6's catalogue cross-reference (verifyMetadataInline) — that is tier 1, #504.
 *
 * PACE. --max-calls-day (agy job ledger, AGY_JOB=catalogue-agy), the pool floor (cli-ocr-lane.mjs quotaFloor, lane
 * 'enrich', read once at start), and the first quota reply. Paused by the `enrich` pause key.
 *
 *   node scripts/workers/catalogue-agy-lane.mjs [--tier 2|3|both] [--limit 400] [--full-limit 20] [--concurrency 3]
 *        [--agy-home auto|default|<dir>] [--book <id> | --books-file ids.txt] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { gatedTextCall, jobCallsToday } from '../lib/agy-cli.mjs';
import { readPools, choosePool, poolName } from '../lib/agy-pools.mjs';
import { quotaFloor } from '../batch/cli-ocr-lane.mjs';
import { isPaused } from '../lib/pause.mjs';
import { NOT_HELD } from '../lib/pipeline-hold.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { stampNextStep } from '../lib/pipeline-next-step.mjs';
import {
  buildClassifyPrompt, buildCatalogueUpdates, parseClassifyReply, ocrSamplesFrom, buildBatchPrompt, parseBatchReply,
  MAX_METADATA_OCR_PAGES, NEEDS_ENGLISH_TITLE_FILTER, CATALOGUE_BOOK_PROJECTION, HAS_SUMMARY_FILTER, BATCH_SIZE,
} from '../lib/catalogue-classify.mjs';
import { AGY_BULK_MODEL } from '../lib/agy-bulk-model.mjs';

const JOB = 'catalogue-agy';
const SWEEP = 'catalogue-agy';
const DEFERRED = 'batch-deferred';
const MIN_OCR_PAGES = 3;
const SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: everything you need is above. Write the one JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers.\n';
const PROJECTION = { ...CATALOGUE_BOOK_PROJECTION, 'reading_summary.overview': 1, summary: 1 };

/** Live, not held, not yet catalogued. Exported for the test and the coverage count. */
export const CATALOGUE_GAP_FILTER = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' },
  pages_ocr: { $gte: MIN_OCR_PAGES },
  'ai_metadata.enriched_at': { $exists: false },
  ...NOT_HELD,
});

const argOf = (args, name, dflt) => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : dflt;
};

/** Titles-first, then the rest, each by read_count, up to `limit` distinct books. */
async function select(db, filter, limit) {
  const seen = new Set();
  const out = [];
  for (const f of [{ $and: [filter, NEEDS_ENGLISH_TITLE_FILTER] }, filter]) {
    if (out.length >= limit) break;
    const rows = await db.collection('books').find(f).sort({ read_count: -1, _id: 1 }).project(PROJECTION).limit(limit + seen.size).toArray();
    for (const b of rows) if (!seen.has(b.id) && out.length < limit) { seen.add(b.id); out.push(b); }
  }
  return out;
}

async function main(args) {
  const tier = argOf(args, 'tier', 'both');
  const limit = Number(argOf(args, 'limit', 400));
  const fullLimit = Number(argOf(args, 'full-limit', 20));
  const capDay = Number(argOf(args, 'max-calls-day', 600));
  const concurrency = Math.max(1, Math.min(6, Number(argOf(args, 'concurrency', 3))));
  const model = argOf(args, 'model', AGY_BULK_MODEL);
  const floor5h = Number(argOf(args, 'floor-5h', 0.25));
  const deadline = Date.now() + Number(argOf(args, 'deadline-min', 50)) * 60_000;
  const dryRun = args.includes('--dry-run');
  const one = argOf(args, 'book', null);
  const file = argOf(args, 'books-file', null);
  const ids = one ? [one] : file ? fs.readFileSync(file, 'utf8').split(/\s+/).filter(Boolean) : null;
  const engine = `agy:${model}`;

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const report = { batched: 0, read: 0, deferred: 0, low: 0, failed: 0, skipped: 0, titles: 0, calls: 0, stop: null };
  try {
    const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
    if (isPaused(control, 'enrich')) { console.log('[CATALOGUE-AGY] enrich step paused: nothing called'); return report; }

    process.env.AGY_JOB = JOB;
    const usedToday = jobCallsToday(JOB, { heavyOnly: false });
    if (usedToday >= capDay) { console.log(`[CATALOGUE-AGY] daily cap: ${usedToday}/${capDay}`); return report; }

    const want = argOf(args, 'agy-home', 'auto');
    let home = null;
    if (want === 'auto') {
      const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
      const pick = choosePool(readPools(), (r) => { const q = quotaFloor(toBuckets(r), { floor5h, lane: 'enrich' }); return { open: q.ok, why: q.why }; });
      if (!pick) { console.log('[CATALOGUE-AGY] no pool above its quota floor: nothing called'); return report; }
      home = pick.home;
    } else if (want !== 'default') home = path.resolve(want);
    if (home) process.env.AGY_HOME = home; else delete process.env.AGY_HOME;
    process.env.AGY_POOL_SHARED = '1';

    const capped = () => {
      if (report.stop) return true;
      if (Date.now() > deadline) { report.stop = 'deadline'; return true; }
      if (jobCallsToday(JOB, { heavyOnly: false }) >= capDay) { report.stop = `daily cap of ${capDay} calls`; return true; }
      return false;
    };
    const settle = async (book, parsed, method, pagesChecked) => {
      const { updates, changes, confidence } = buildCatalogueUpdates(book, parsed, { model: engine, pagesChecked, method });
      await db.collection('books').updateOne({ id: book.id, 'ai_metadata.enriched_at': { $exists: false } }, { $set: updates });
      if (changes.length) {
        await db.collection('audit_log').insertOne({ action: 'book_metadata_updated', book_id: book.id, book_title: book.title, metadata: { source: 'ai_enrichment', model: engine, method, confidence, changes }, created_at: updates.ai_metadata.enriched_at });
      }
      await stampNextStep(db, { id: book.id });
      const title = changes.find((c) => c.field === 'display_title');
      if (title) report.titles++;
      await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: confidence === 'low' ? 'low-confidence' : 'catalogued', detail: { model: engine, method, confidence, fields: changes.map((c) => c.field), english_title: title?.new_value ?? null } });
      console.log(`  ${book.id} ${method} ${confidence} ${changes.map((c) => c.field).join(',') || '-'}${title ? ` → "${title.new_value}"` : ''}`);
      return confidence;
    };
    const runPool = async (items, fn) => {
      let next = 0;
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (next < items.length && !capped()) {
          const it = items[next++];
          try { await fn(it); } catch (e) { report.failed++; console.log(`  error: ${e.message}`); }
        }
      }));
    };

    // ── Tier 2: batches from title + summary ──
    if (tier === '2' || tier === 'both') {
      const deferredIds = await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, action: DEFERRED });
      const filter = ids ? { id: { $in: ids }, ...HAS_SUMMARY_FILTER } : { $and: [CATALOGUE_GAP_FILTER, HAS_SUMMARY_FILTER, { id: { $nin: deferredIds } }] };
      const books = await select(db, filter, limit);
      const chunks = [];
      for (let i = 0; i < books.length; i += BATCH_SIZE) chunks.push(books.slice(i, i + BATCH_SIZE));
      console.log(`[CATALOGUE-AGY] tier 2: ${books.length} books in ${chunks.length} calls, pool ${poolName({ home })}, ${usedToday}/${capDay} calls today${dryRun ? ' (dry run)' : ''}`);
      if (dryRun) for (const b of books.slice(0, 10)) console.log(`  would batch ${b.id} ${String(b.title).slice(0, 60)}`);
      else await runPool(chunks, async (chunk) => {
        const r = await gatedTextCall(buildBatchPrompt(chunk) + SUFFIX, { model, task: 'translate', attempts: 2, stdin: true, printTimeoutS: 240 });
        report.calls += r.requests || 0;
        if (r.cls === 'quota') { report.stop ??= `quota: ${String(r.err || '').slice(0, 120)}`; return; }
        let answers;
        try { answers = parseBatchReply(r.answer || r.text, chunk.map((b) => b.id)); } catch (e) {
          report.failed += chunk.length; // transient: the books stay in the tier-2 queue for the next run
          console.log(`  batch of ${chunk.length}: no JSON (${r.cls || r.problem || e.message})`);
          return;
        }
        for (const book of chunk) {
          const a = answers.get(book.id);
          if (!a || (a.confidence || 'low') === 'low') {
            report.deferred++;
            await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: DEFERRED, detail: { model: engine, why: a ? 'low confidence from the summary' : 'no answer for this id' } });
            continue;
          }
          await settle(book, a, 'summary-batch', 0);
          report.batched++;
        }
      });
    }

    // ── Tier 3: full read for books with no summary, or deferred by tier 2 ──
    if ((tier === '3' || tier === 'both') && !capped()) {
      const deferredIds = await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, action: DEFERRED });
      const filter = ids ? { id: { $in: ids } } : { $and: [CATALOGUE_GAP_FILTER, { $or: [{ $nor: [HAS_SUMMARY_FILTER] }, { id: { $in: deferredIds } }] }] };
      const books = await select(db, filter, ids ? ids.length : fullLimit);
      console.log(`[CATALOGUE-AGY] tier 3: ${books.length} books, one call each${dryRun ? ' (dry run)' : ''}`);
      await runPool(books, async (book) => {
        const pages = await db.collection('pages')
          .find({ book_id: book.id, 'ocr.data': { $exists: true, $ne: '' } }, { projection: { page_number: 1, 'ocr.data': 1 } })
          .sort({ page_number: 1 }).limit(MAX_METADATA_OCR_PAGES).toArray();
        if (pages.length < MIN_OCR_PAGES) { report.skipped++; return; }
        const samples = ocrSamplesFrom(pages);
        if (dryRun) { console.log(`  would read ${book.id} ${String(book.title).slice(0, 60)} (${samples.length} pages)`); return; }
        const r = await gatedTextCall(buildClassifyPrompt(book, samples) + SUFFIX, { model, task: 'translate', attempts: 2, stdin: true, printTimeoutS: 180 });
        report.calls += r.requests || 0;
        if (r.cls === 'quota') { report.stop ??= `quota: ${String(r.err || '').slice(0, 120)}`; return; }
        let parsed;
        try { parsed = parseClassifyReply(r.answer || r.text); } catch (e) {
          report.failed++;
          await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: 'failed', detail: { cls: r.cls || null, problem: r.problem || null, error: e.message, head: String(r.text || '').slice(0, 200) } });
          return;
        }
        if (await settle(book, parsed, 'text', samples.length) === 'low') report.low++; else report.read++;
      });
    }
  } finally {
    console.log(`[CATALOGUE-AGY] done: ${report.batched} from summaries, ${report.read} from OCR (${report.titles} English titles), ${report.deferred} deferred to a full read, ${report.low} low confidence, ${report.failed} failed, ${report.skipped} skipped, ${report.calls} calls${report.stop ? `; stopped: ${report.stop}` : ''}`);
    await client.close();
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((r) => process.exit(r.stop?.startsWith('quota') ? 3 : 0)).catch((e) => { console.error(e); process.exit(1); });
}
