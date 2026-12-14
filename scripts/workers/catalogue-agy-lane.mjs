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
 * PACE (agy). --max-calls-day (agy job ledger, AGY_JOB=catalogue-agy), the pool floor (cli-ocr-lane.mjs quotaFloor,
 * lane 'enrich', read once at start), and the first quota reply. Paused by the `enrich` pause key.
 *
 * ENGINE claude (#1925, every agy account suspended 2026-12-07). `--engine claude` sends the same prompts through
 * claudeCall (scripts/lib/claude-cli.mjs: `claude -p` on the subscription, which on a job box is claude-pace-guard,
 * no tools, allowlisted env, never the API), model --claude-model (default Haiku), login --claude-home (sets
 * CLAUDE_CONFIG_DIR). Provenance is `claude-cli:<model that answered>`. Pace: --max-tokens-day (all tokens: input,
 * cache read and write, output), summed from the lane's own ledger (--usage-log, one JSONL row per call), and
 * --weekly-max (laneQuota on lane claude-haiku-catalogue: skip the run while the login's week, from the climits
 * meter, is at or above it; in the week's last stretch spare quota is used, as for every quota-share lane). Not dollars: the
 * CLI's list figure for Haiku 5.5 read $0.18 for the pilot's 802K tokens, too low to trust as a pace. The pilot
 * (#1925, 2026-12-07) measured ~1.1K tokens a book in tier 2 and ~16-21K in tier 3. At Haiku 4.5 list prices and
 * #1380's ~$20.80 list per weekly point, 12M tokens a day is about 6% of a week; that ratio is an assumption for
 * Haiku (#1380 could not see Haiku on the meter). Each run logs its tokens.
 *
 * DESCRIPTIONS (#1925 pilot). Both prompts carry DESCRIBE_BOOK_RULE: the description is public copy about the book,
 * never about the scan or the summary. Model subject tags off METADATA_CATEGORIES are dropped by the builder.
 *
 * OUT OF SCOPE (#1925). Both prompts also ask whether the book is a modern work of no historical-source interest;
 * the answer is stored as ai_metadata.out_of_scope { flag, reason } for review. It never hides anything.
 *
 * SPEND HOLDS (--spend-holds, #1925, after #1729). Off by default. Admits books held under SPEND_HOLD_REASONS: holds
 * that wait on a priced OCR or translation decision, not on a doubt about the book's text. Contained books are left
 * out exactly as #1729's id file left them out (catalogue-held-ids-1729.mjs: withheld pages, a fix/do_not_show/
 * wrong_page check, named on a `contained` issue), and recorded once as `contained-skip` so they are not re-drawn
 * (a book whose containment is lifted later needs that row removed to be drawn again).
 * The hold itself is never touched: this lane writes catalogue fields, ai_metadata and pipeline_next, never the
 * status. It never writes `collections` (curated shelves, #1917); settle() refuses an update that would.
 *
 *   node scripts/workers/catalogue-agy-lane.mjs [--engine agy|claude] [--tier 2|3|both] [--limit 400]
 *        [--full-limit 20] [--concurrency 3] [--agy-home auto|default|<dir>] [--claude-model claude-haiku-5-5]
 *        [--claude-home <dir>] [--max-tokens-day 12000000] [--weekly-max 80] [--usage-log <file>] [--spend-holds]
 *        [--book <id> | --books-file ids.txt] [--dry-run]
 */
import fs from 'node:fs';
import os from 'node:os';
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
import { claudeCall } from '../lib/claude-cli.mjs';
import { claudeSubscriptionEnv } from '../lib/claude-cli-env.mjs';
import { laneQuota } from '../lib/lane-quota.mjs';
import { containedIdsFromIssues, containmentSets } from '../maintenance/catalogue-held-ids-1729.mjs';
import { skipIfEngineUnavailable } from '../lib/engines.mjs';

const JOB = 'catalogue-agy';
const SWEEP = 'catalogue-agy';
const DEFERRED = 'batch-deferred';
const MIN_OCR_PAGES = 3;
const SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: everything you need is above. Write the one JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers.\n';
const PROJECTION = { ...CATALOGUE_BOOK_PROJECTION, 'reading_summary.overview': 1, summary: 1, 'pipeline_auto.hold.reason': 1, source_work_dates_meta: 1, ai_metadata: 1 };
const CONTAINED_SKIP = 'contained-skip';
// A Claude reply that means "stop this run" (limit or login), not "this book failed". Kept narrow: a loose match
// (e.g. /rate/) would end a whole run on an ordinary error text.
export const CLAUDE_STOP = /usage limit|rate.limit|limit reached|hit your limit|reached its time limit|failed to authenticate|not logged in|log in again|credit balance|overloaded/i;
const CLAUDE_SYSTEM = 'You are a rare books librarian. Answer exactly as asked, with the JSON only.';

/**
 * Holds the catalogue lane may read under --spend-holds: each waits on a priced OCR or translation decision (its
 * release names that decision), not on a doubt about the text. Containment holds (wrong leaf, invented, text shift,
 * by-eye) are deliberately absent, and so are holds whose OCR is itself in question (NDL re-transcription, Paddle
 * exclusions, specialist-OCR lanes, the Kangyur/Tengyur imports (Tibetan OCR not yet read against the image), and
 * tibetan-translation-lane-6948, every one of whose 1,369 books has pages
 * withheld as unverified_script_ocr). Measured 2026-12-07: ~20.3K live uncatalogued books with 3+ OCR pages sit
 * here, ~120 of them with withheld pages (left out at draw time).
 */
export const SPEND_HOLD_REASONS = Object.freeze([
  'scans-only-publish-7176', 'scans-only-publish-7270', 'acquisition-wave-2026-10-images-only',
  'paddle-zh-5600-ocr-only', 'paddle-zh-6388-ocr-only', 'gpu-backlog-5660', 'paddle-print-6101', 'zh-histories-7546',
  'glm-english-5660-ocr-only', 'preview-stub-first-read-8181', 'warehouse-promotion-5470', 'ia-free-text-first-4966', 'lovecraft-essay-shelf-1403',
]);

/** Live, not held, not yet catalogued. Exported for the test and the coverage count. */
export const CATALOGUE_GAP_FILTER = Object.freeze({
  visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' },
  pages_ocr: { $gte: MIN_OCR_PAGES },
  'ai_metadata.enriched_at': { $exists: false },
  ...NOT_HELD,
});

/** The gap filter, admitting the spend holds when asked. */
export function gapFilter({ spendHolds = false } = {}) {
  if (!spendHolds) return CATALOGUE_GAP_FILTER;
  const { 'pipeline_auto.hold': _notHeld, ...rest } = CATALOGUE_GAP_FILTER;
  return { ...rest, $or: [NOT_HELD, { 'pipeline_auto.hold.reason': { $in: [...SPEND_HOLD_REASONS] } }] };
}

/** The reply between the markers when they are there, else the whole reply. */
export const between = (t) => { const m = String(t ?? '').match(/<<<BEGIN>>>([\s\S]*?)<<<END>>>/); return m ? m[1] : String(t ?? ''); };

/** Today's (UTC) calls, list dollars and tokens in the lane's ledger. */
export function ledgerToday(file, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const t = { calls: 0, usd: 0, tokens: 0 };
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return t; }
  for (const line of text.split('\n')) {
    if (!line.startsWith(`{"ts":"${day}`)) continue;
    try { const r = JSON.parse(line); t.calls++; t.usd += r.cost_usd || 0; t.tokens += (r.input || 0) + (r.cache_read || 0) + (r.cache_create || 0) + (r.output || 0); } catch { /* torn line */ }
  }
  return t;
}

/** Contained ids from the `contained` issues, cached a day (gh is slow); a stale cache beats none; none throws. */
function containedIds(cacheFile) {
  let st = null;
  try { st = fs.statSync(cacheFile); } catch { /* none yet */ }
  if (!st || Date.now() - st.mtimeMs > 24 * 3600e3) {
    try {
      const ids = containedIdsFromIssues();
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, [...ids].join('\n') + '\n');
    } catch (e) {
      if (!st) throw new Error(`no contained-id list (${e.message.slice(0, 120)})`);
      console.log(`[CATALOGUE] contained-id refresh failed, using the cache from ${new Date(st.mtimeMs).toISOString()}`);
    }
  }
  return new Set(fs.readFileSync(cacheFile, 'utf8').split(/\s+/).filter(Boolean));
}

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
  const engineKind = argOf(args, 'engine', 'agy');
  if (!['agy', 'claude'].includes(engineKind)) throw new Error(`--engine ${engineKind}: agy or claude`);
  const isClaude = engineKind === 'claude';
  if (!isClaude) skipIfEngineUnavailable('agy', '[CATALOGUE-AGY] catalogue-agy-lane');
  const claudeModel = argOf(args, 'claude-model', 'claude-haiku-5-5');
  const claudeHome = argOf(args, 'claude-home', null);
  const maxTokensDay = Number(argOf(args, 'max-tokens-day', 12_000_000));
  const weeklyMax = Number(argOf(args, 'weekly-max', 80));
  const usageLog = argOf(args, 'usage-log', path.join(os.homedir(), '.model-limits', 'catalogue-claude-calls.jsonl'));
  const spendHolds = args.includes('--spend-holds');
  const engine = isClaude ? `claude-cli:${claudeModel}` : `agy:${model}`;
  const tag = isClaude ? '[CATALOGUE-CLAUDE]' : '[CATALOGUE-AGY]';
  const outOfScope = { outOfScope: true, describeBookOnly: true };

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const report = { batched: 0, read: 0, deferred: 0, low: 0, failed: 0, skipped: 0, contained: 0, contained_why: {}, titles: 0, out_of_scope: 0, calls: 0, stop: null,
    tokens: { input: 0, cache_read: 0, cache_create: 0, output: 0 }, list_usd: 0, engine };
  try {
    const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
    if (isPaused(control, 'enrich')) { console.log(`${tag} enrich step paused: nothing called`); return report; }

    let usedToday = 0, home = null, claudeEnv = null;
    const want = argOf(args, 'agy-home', 'auto');
    if (isClaude) {
      if (claudeHome) process.env.CLAUDE_CONFIG_DIR = path.resolve(claudeHome);
      claudeEnv = claudeSubscriptionEnv(process.env);
      const q = laneQuota('claude-haiku-catalogue', { maxWeeklyPct: weeklyMax });
      if (!q.open) { console.log(`${tag} ${process.env.CLAUDE_CONFIG_DIR || '~/.claude'}: ${q.why}: nothing called`); return report; }
      console.log(`${tag} quota: ${q.why}`);
      const l = ledgerToday(usageLog);
      usedToday = l.calls;
      if (l.tokens >= maxTokensDay) { console.log(`${tag} daily cap: ${l.tokens} of ${maxTokensDay} tokens (${l.calls} calls) today`); return report; }
    } else {
    process.env.AGY_JOB = JOB;
    usedToday = jobCallsToday(JOB, { heavyOnly: false });
    if (usedToday >= capDay) { console.log(`[CATALOGUE-AGY] daily cap: ${usedToday}/${capDay}`); return report; }
    }

    if (isClaude) { /* no agy pool */ } else if (want === 'auto') {
      const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
      const pick = choosePool(readPools(), (r) => { const q = quotaFloor(toBuckets(r), { floor5h, lane: 'enrich' }); return { open: q.ok, why: q.why }; });
      if (!pick) { console.log('[CATALOGUE-AGY] no pool above its quota floor: nothing called'); return report; }
      home = pick.home;
    } else if (want !== 'default') home = path.resolve(want);
    if (!isClaude) {
      if (home) process.env.AGY_HOME = home; else delete process.env.AGY_HOME;
      process.env.AGY_POOL_SHARED = '1';
    }

    /** One model call, either engine, in agy's result shape: { cls, answer, text, requests, err, problem }. */
    const callModel = async (prompt, timeoutS) => {
      if (!isClaude) return gatedTextCall(prompt + SUFFIX, { model, task: 'translate', attempts: 2, stdin: true, printTimeoutS: timeoutS });
      const r = await claudeCall(prompt + SUFFIX, { model: claudeModel, system: CLAUDE_SYSTEM, env: claudeEnv, usageLog, label: 'catalogue', timeoutMs: timeoutS * 1000 });
      if (r.usage) for (const k of Object.keys(report.tokens)) report.tokens[k] += r.usage[k] || 0;
      report.list_usd += r.costUsd || 0;
      if (r.model) report.answered_by = r.model;
      const quota = !r.ok && CLAUDE_STOP.test(String(r.error || ''));
      return { cls: quota ? 'quota' : r.ok ? null : 'error', answer: r.ok ? between(r.text) : '', text: r.text, requests: 1, err: r.error, problem: r.ok ? null : String(r.error || '').slice(0, 200), model: r.model };
    };

    const capped = () => {
      if (report.stop) return true;
      if (Date.now() > deadline) { report.stop = 'deadline'; return true; }
      if (isClaude) { if (ledgerToday(usageLog).tokens >= maxTokensDay) { report.stop = `daily cap of ${maxTokensDay} tokens`; return true; } }
      else if (jobCallsToday(JOB, { heavyOnly: false }) >= capDay) { report.stop = `daily cap of ${capDay} calls`; return true; }
      return false;
    };
    const settle = async (book, parsed, method, pagesChecked, answeredBy) => {
      const by = isClaude && answeredBy ? `claude-cli:${answeredBy}` : engine;
      const { updates, changes, confidence } = buildCatalogueUpdates(book, parsed, { model: by, pagesChecked, method });
      if (Object.keys(updates).some((k) => k === 'collections' || k.startsWith('collections.'))) throw new Error('refusing to write books.collections (#1917)');
      const oos = updates.ai_metadata.out_of_scope;
      if (oos?.flag) report.out_of_scope++;
      // Pre-fill snapshot (#1925 read): every field this write may set, as it stood, so a tier-3 fill (which
      // revert-catalogue-fill.mjs refuses) can still be undone book by book. One row per write, before the write.
      await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: 'pre-fill-snapshot', detail: { model: by, method,
        fields: Object.fromEntries(Object.keys(updates).filter((k) => k !== 'updated_at').map((k) => [k, k.split('.').reduce((o, x) => o?.[x], book) ?? null])) } });
      await db.collection('books').updateOne({ id: book.id, 'ai_metadata.enriched_at': { $exists: false } }, { $set: updates });
      if (changes.length) {
        await db.collection('audit_log').insertOne({ action: 'book_metadata_updated', book_id: book.id, book_title: book.title, metadata: { source: 'ai_enrichment', model: by, method, confidence, changes }, created_at: updates.ai_metadata.enriched_at });
      }
      await stampNextStep(db, { id: book.id });
      const title = changes.find((c) => c.field === 'display_title');
      if (title) report.titles++;
      await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: confidence === 'low' ? 'low-confidence' : 'catalogued', detail: { model: by, method, confidence, fields: changes.map((c) => c.field), english_title: title?.new_value ?? null, out_of_scope: oos ?? null, hold: book.pipeline_auto?.hold?.reason ?? null } });
      console.log(`  ${book.id} ${method} ${confidence} ${changes.map((c) => c.field).join(',') || '-'}${title ? ` → "${title.new_value}"` : ''}${oos?.flag ? ` [OUT OF SCOPE: ${oos.reason}]` : ''}`);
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

    // Spend holds: leave contained books out, as #1729's id file did, and record them once so they are not re-drawn.
    const skipIds = spendHolds ? await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, action: CONTAINED_SKIP }) : [];
    let contained = null;
    if (spendHolds && !ids) {
      try { contained = containedIds(path.join(os.homedir(), '.cache', 'catalogue-contained-ids.txt')); } catch (e) {
        console.log(`${tag} --spend-holds off for this run: ${e.message}`);
      }
    }
    const takeHeld = spendHolds && contained != null;
    const gap = gapFilter({ spendHolds: takeHeld });
    const dropContained = async (books) => {
      const held = books.filter((b) => b.pipeline_auto?.hold);
      if (!held.length) return books;
      const sets = await containmentSets(db, held.map((b) => b.id));
      const out = [];
      for (const b of books) {
        const why = !b.pipeline_auto?.hold ? null : sets.withheld.has(b.id) ? 'withheld pages' : sets.badChecks.has(b.id) ? 'book_checks fix/wrong_page' : contained.has(b.id) ? 'named on a contained issue' : null;
        if (!why) { out.push(b); continue; }
        report.contained++;
        report.contained_why[why] = (report.contained_why[why] || 0) + 1;
        if (!dryRun) await recordSweepAction(db, { sweep: SWEEP, book_id: b.id, action: CONTAINED_SKIP, detail: { why, hold: b.pipeline_auto.hold.reason } });
      }
      return out;
    };

    // ── Tier 2: batches from title + summary ──
    if (tier === '2' || tier === 'both') {
      const deferredIds = await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, action: DEFERRED });
      const filter = ids ? { id: { $in: ids }, ...HAS_SUMMARY_FILTER } : { $and: [gap, HAS_SUMMARY_FILTER, { id: { $nin: [...deferredIds, ...skipIds] } }] };
      const books = takeHeld ? await dropContained(await select(db, filter, limit)) : await select(db, filter, limit);
      const chunks = [];
      for (let i = 0; i < books.length; i += BATCH_SIZE) chunks.push(books.slice(i, i + BATCH_SIZE));
      console.log(`${tag} tier 2: ${books.length} books in ${chunks.length} calls, ${isClaude ? `${claudeModel} on ${process.env.CLAUDE_CONFIG_DIR || '~/.claude'}` : `pool ${poolName({ home })}`}, ${usedToday} calls today${takeHeld ? ', spend holds admitted' : ''}${dryRun ? ' (dry run)' : ''}`);
      if (dryRun) for (const b of books.slice(0, 10)) console.log(`  would batch ${b.id} ${String(b.title).slice(0, 60)}`);
      else await runPool(chunks, async (chunk) => {
        const r = await callModel(buildBatchPrompt(chunk, outOfScope), 240);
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
          await settle(book, a, 'summary-batch', 0, r.model);
          report.batched++;
        }
      });
    }

    // ── Tier 3: full read for books with no summary, or deferred by tier 2 ──
    if ((tier === '3' || tier === 'both') && !capped()) {
      const deferredIds = await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP, action: DEFERRED });
      const filter = ids ? { id: { $in: ids } } : { $and: [gap, { id: { $nin: skipIds } }, { $or: [{ $nor: [HAS_SUMMARY_FILTER] }, { id: { $in: deferredIds } }] }] };
      const sel = await select(db, filter, ids ? ids.length : fullLimit);
      const books = takeHeld ? await dropContained(sel) : sel;
      console.log(`${tag} tier 3: ${books.length} books, one call each${dryRun ? ' (dry run)' : ''}`);
      await runPool(books, async (book) => {
        const pages = await db.collection('pages')
          .find({ book_id: book.id, 'ocr.data': { $exists: true, $ne: '' } }, { projection: { page_number: 1, 'ocr.data': 1 } })
          .sort({ page_number: 1 }).limit(MAX_METADATA_OCR_PAGES).toArray();
        if (pages.length < MIN_OCR_PAGES) { report.skipped++; return; }
        const samples = ocrSamplesFrom(pages);
        if (dryRun) { console.log(`  would read ${book.id} ${String(book.title).slice(0, 60)} (${samples.length} pages)`); return; }
        const r = await callModel(buildClassifyPrompt(book, samples, outOfScope), 180);
        report.calls += r.requests || 0;
        if (r.cls === 'quota') { report.stop ??= `quota: ${String(r.err || '').slice(0, 120)}`; return; }
        let parsed;
        try { parsed = parseClassifyReply(r.answer || r.text); } catch (e) {
          report.failed++;
          await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: 'failed', detail: { cls: r.cls || null, problem: r.problem || null, error: e.message, head: String(r.text || '').slice(0, 200) } });
          return;
        }
        if (await settle(book, parsed, 'text', samples.length, r.model) === 'low') report.low++; else report.read++;
      });
    }
  } finally {
    const t = report.tokens, tot = t.input + t.cache_read + t.cache_create + t.output, books = report.batched + report.read + report.low;
    console.log(`${tag} done: ${report.batched} from summaries, ${report.read} from OCR (${report.titles} English titles), ${report.deferred} deferred to a full read, ${report.low} low confidence, ${report.failed} failed, ${report.skipped} skipped, ${report.contained} contained left out${report.contained ? ` ${JSON.stringify(report.contained_why)}` : ''}, ${report.out_of_scope} flagged out of scope, ${report.calls} calls${report.stop ? `; stopped: ${report.stop}` : ''}`);
    if (isClaude) console.log(`${tag} tokens: ${tot} (input ${t.input}, cache read ${t.cache_read}, cache write ${t.cache_create}, output ${t.output})${books ? `, ${Math.round(tot / books)} per settled book` : ''}; $${report.list_usd.toFixed(3)} list; model ${report.answered_by || claudeModel}`);
    await client.close();
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((r) => process.exit(r.stop?.startsWith('quota') ? 3 : 0)).catch((e) => { console.error(e); process.exit(1); });
}
