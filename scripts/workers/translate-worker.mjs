#!/usr/bin/env node
/**
 * Hetzner Inline Translation Worker
 *
 * Translates books directly via Gemini API — no SQS, no Lambda.
 * Runs on Hetzner cron every 2 minutes alongside the pipeline orchestrator.
 *
 * Architecture:
 * - Picks up books in 'translate_submitted' status that have a job
 * - Translates pages in batches of BATCH_SIZE (default 8) for throughput
 * - Falls back to single-page on batch parse failures or errors
 * - Runs multiple books concurrently (up to CONCURRENCY cap)
 * - Writes translations + progress directly to MongoDB
 * - Rotates Gemini API keys on rate limit errors
 *
 * CLI flags:
 *   --batch-size=N   Pages per API call (default 8, set to 1 for single-page)
 *   --single-page    Force single-page mode (equivalent to --batch-size=1)
 *
 * The orchestrator (Phase 4) creates jobs and sets status to translate_submitted.
 * This worker picks them up and does the actual translation.
 */

import { VISIBLE_PAGE_MATCH } from '../lib/page-counts.mjs';
import { MongoClient } from 'mongodb';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { createHash, randomBytes } from 'crypto';
import { nanoid } from 'nanoid';
import { logUsage, outputTokensFrom } from './lib/supabase-usage-logger.mjs';
import { ocrTrustGate } from '../lib/ocr-trust-gate.mjs';
import { translateModelRefusal } from '../lib/ocr-lite-gate.mjs';
import {
  getTranslateModelForBook as getModelForBook,
  sanitizeTranslationTags,
  guardTranslationText,
  contentHash,
  SKIP_TRANSLATION_PAGE_TYPES,
  isBlankFromOcr,
  isDegenerateSource,
  SOURCE_LOOP_REASON,
  assessTranslationHealth,
  persistRefusedTranslation,
  neighbourGate,
  recordTruncatedTranslation,
  isEmptyTranslation,
  recordEmptyTranslation,
  EMPTY_RESPONSE_REASON,
  buildTranslationPrompt,
  buildBlockTranslationPrompt,
  parseBlockTranslations,
  PAGE_BREAK_SCOPED,
  pageBreakVariant,
  dropLeafSeamBreaches,
  isEnglishBook,
  facingEditionLeaf,
  seamGuardOn,
} from '../lib/translate-core.mjs';
import { hasPublishedFacingTranslation } from '../lib/facing-translation.mjs';
import { leafSeamsPreserved } from '../lib/leaf-break.mjs';
import { checkWrittenText } from '../lib/write-text-guard.mjs';
import { isTruncatedCandidate } from '../lib/truncated-response.mjs';
import { unwrapHiddenTranslation } from '../lib/hidden-translation.mjs';
import { strayScriptVerdict } from '../lib/stray-script.mjs';
import { saveRevisionBeforeOverwrite as saveRevisionShared } from '../lib/page-revisions.mjs';
import { syncPageUpdate, syncPageBatch } from './lib/supabase-page-writer.mjs';
import { englishSource, sameLanguageTranslation } from '../lib/same-language.mjs';
import { shouldBypassPause, hasScope, resolveScopeBookIds } from './lib/selective-unpause.mjs';
import { isPaused } from '../lib/pause.mjs';
import { enrolBrake } from '../lib/quality-gate.mjs';
import { budgetAllowsDispatchScoped } from '../lib/spend-guard.mjs';
import { NOT_HELD } from '../lib/pipeline-hold.mjs';
import { phase4Lane, REALTIME_PRIORITY_FLOOR } from '../lib/translate-batch-chained.mjs';
import { openRunBookIds, notInOpenRun } from './lib/self-dispatch-lane.mjs';
import { CLEAR_STALE_UNSET } from '../lib/stale-translation.mjs';
import { illegibleGateEnabled, illegibleSourceVerdict, ILLEGIBLE_SOURCE_REASON } from '../lib/illegible-source-gate.mjs';
import { applyPreTranslationGate } from '../lib/pre-translation-gate.mjs';
import { geminiEngine, translationInput, translationProvenance, promptLabel, codeVersion, host } from '../lib/write-provenance.mjs';
import { translationLayers, writePageAnnotations } from '../lib/translation-text.mjs'; // #5942
import { dropDriftedPages } from '../lib/block-drift.mjs';
import { structuredBlockRule, structuredReplyToTags, BLOCK_RESPONSE_SCHEMA } from '../lib/block-page-guard.mjs';
import { healthBlockedResidue, nameBlockedPages, BLOCKED_JOB_STATUS, translateJobOutcome, blockedJobFields } from '../lib/translate-job-outcome.mjs';
import { startWorkerBeacon } from './lib/worker-heartbeat.mjs';

// Announce the code version this process loaded (#5442) — read by scripts/audit/worker-code-drift.mjs.
startWorkerBeacon(import.meta.url);

// Selective-unpause scope confinement, set in main() after the pause check and
// read by the candidate queries (incl. selfDispatch). In normal operation
// SCOPE_IDS is null and SCOPE_FILTER is {} so nothing is confined.
let SCOPE_IDS = null;          // string[] of allowlisted book ids, or null
let SCOPE_SET = null;          // Set form for cheap membership tests
let SCOPE_FILTER = {};         // { id: { $in: SCOPE_IDS } } for collision-free queries

// A run lasts up to 45 minutes, so the pause read at start is not enough: a pause set mid-run
// must stop the drain at the next batch, not after the deadline (#5492 — the drill measures a
// frozen CALL COUNT within ten minutes). Re-read at most once a minute; a read error keeps the
// last answer rather than inventing one.
const PAUSE_RECHECK_MS = 60 * 1000;
let _pauseCheckedAt = 0;
let _pauseReason = null;
async function translatePausedMidRun(db) {
  if (Date.now() - _pauseCheckedAt < PAUSE_RECHECK_MS) return _pauseReason;
  _pauseCheckedAt = Date.now();
  try {
    const c = await db.collection('system_config').findOne({ _id: 'processing_control' });
    _pauseReason = isPaused(c, 'translate') ? 'translate step paused' : (!shouldBypassPause(c) ? 'pipeline paused' : null);
  } catch (e) {
    console.log(`[TRANSLATE] pause re-check failed (${e.message}) — keeping the last answer`);
  }
  return _pauseReason;
}

// ── Config ──
const CONCURRENCY = 40;          // Max books translating simultaneously
const PAGES_PER_RUN = 8000;      // Global page cap per run (prevent runaway costs)
const MAX_CONSECUTIVE_ERRORS = 5; // Per-book error threshold before giving up
const RATE_LIMIT_BACKOFF_MS = 15000;
const BATCH_SIZE = parseInt(process.argv.find(a => a.startsWith('--batch-size='))?.split('=')[1] || '8', 10);
const SINGLE_PAGE = process.argv.includes('--single-page');
const MAX_BATCH_OCR_CHARS = 20000; // If total OCR text exceeds this, reduce batch size
// Model routing lives in translate-core (the one door, issue #3725) — this
// worker's local copy had drifted to include Malay, routing Jawi manuscripts
// to the lite model that garbles them. Parity with src/lib/types/ai-models.ts
// is pinned by tests/unit/translate-core-parity.test.ts.
// Provenance identity of this writer (#4613).
const CALL_SITE = 'scripts/workers/translate-worker.mjs';
const CODE_VERSION = await codeVersion();
const HOST = host();

// ── Gemini API keys ──
// Exclude GEMINI_API_KEY_4 (free tier, 15 RPM) — too slow for sustained translation throughput.
// It stays available for enrichment workers that make fewer calls.
const API_KEYS = [
  process.env.GEMINI_API_KEY,
  ...Array.from({ length: 9 }, (_, i) => {
    if (i + 2 === 4) return null; // Skip KEY_4 (free tier)
    return process.env[`GEMINI_API_KEY_${i + 2}`];
  }),
  process.env.GEMINI_API_KEY_TIER3,
].filter(Boolean);

if (API_KEYS.length === 0) {
  console.error('[TRANSLATE] No Gemini API keys configured');
  process.exit(1);
}

/** Trigger on-demand revalidation for a book page after translation completes. */
async function revalidateBookPage(bookId) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.REVALIDATE_SECRET) headers['x-revalidate-secret'] = process.env.REVALIDATE_SECRET;
    await fetch(`https://sourcelibrary.org/api/admin/revalidate-book/${bookId}`, { method: 'POST', headers });
  } catch { /* best-effort */ }
}

let currentKeyIndex = 0;
function getClient() {
  return new GoogleGenerativeAI(API_KEYS[currentKeyIndex % API_KEYS.length]);
}
function rotateKey() {
  currentKeyIndex++;
  console.log(`[TRANSLATE] Rotated to API key ${(currentKeyIndex % API_KEYS.length) + 1}/${API_KEYS.length}`);
}

// ── Translation prompt — loaded from DB prompts collection (single source of truth) ──
// Returns the full prompt reference so each page write can stamp prompt_id /
// prompt_hash / prompt_name alongside prompt_version. The cached object is
// shared across all page writes from this worker invocation.
let _cachedTranslationPrompt = null;
async function getTranslationPromptFromDb(db) {
  if (_cachedTranslationPrompt) return _cachedTranslationPrompt;
  const prompt = await db.collection('prompts').findOne(
    { type: 'translation', is_default: true },
    { sort: { version: -1 } }
  );
  if (!prompt?.content) throw new Error('No default translation prompt found in DB');
  console.log(`[TRANSLATE] Loaded translation prompt v${prompt.version} from DB`);
  _cachedTranslationPrompt = {
    text: prompt.content,
    id: prompt._id?.toString(),
    name: prompt.name,
    version: String(prompt.version ?? 1),
    content_hash: prompt.content_hash,
  };
  return _cachedTranslationPrompt;
}

// English modernization prompt loaded from DB (single source of truth)
let _cachedEnglishPrompt = null;
async function getEnglishModernizationPromptFromDb(db) {
  if (_cachedEnglishPrompt) return _cachedEnglishPrompt;
  const prompt = await db.collection('prompts').findOne(
    { type: 'english_modernization', is_default: true },
    { sort: { version: -1 } }
  );
  if (!prompt?.content) throw new Error('No default english_modernization prompt found in DB');
  console.log(`[TRANSLATE] Loaded english modernization prompt v${prompt.version} from DB`);
  _cachedEnglishPrompt = {
    text: prompt.content,
    id: prompt._id?.toString(),
    name: prompt.name,
    version: String(prompt.version ?? 1),
    content_hash: prompt.content_hash,
  };
  return _cachedEnglishPrompt;
}

// ── Skip these page types (no translatable content) ──
const SKIP_PAGE_TYPES = SKIP_TRANSLATION_PAGE_TYPES; // canonical (#3734) — the local fork missed exlibris/bookplate
// Pages with very short OCR get excluded from batches (translated single-page instead).
// Short pages in batches cause the model to produce minimal responses without XML tags.
const MIN_OCR_CHARS_FOR_BATCH = 200;

// ── Graceful shutdown tracking ──
// Track in-flight books so signal handlers can clean up zombie locks
const activeBooks = new Map(); // bookId → jobId

async function cleanupAndExit(reason) {
  if (activeBooks.size === 0) {
    console.log(`[TRANSLATE] ${reason} — no active books, exiting cleanly`);
    process.exit(0);
  }
  console.log(`[TRANSLATE] ${reason} — cleaning up ${activeBooks.size} active book(s)`);
  try {
    const cleanupClient = new MongoClient(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 1,
    });
    await cleanupClient.connect();
    const db = cleanupClient.db('bookstore');
    for (const [bookId, jobId] of activeBooks) {
      await db.collection('books').updateOne(
        { id: bookId },
        { $unset: { job: '' }, $set: { updated_at: new Date() } },
      );
      if (jobId) {
        await db.collection('jobs').updateOne(
          { id: jobId, status: 'processing' },
          { $set: { status: 'cancelled', cancelled_at: new Date(), cancel_reason: 'worker_shutdown' } },
        );
      }
      console.log(`[TRANSLATE] Cleaned up book ${bookId} (job ${jobId})`);
    }
    await cleanupClient.close();
  } catch (err) {
    console.error(`[TRANSLATE] Cleanup failed: ${err.message}`);
  }
  process.exit(0);
}

process.on('SIGTERM', () => cleanupAndExit('SIGTERM received'));
process.on('SIGINT', () => cleanupAndExit('SIGINT received'));

// ── MongoDB ──
const client = new MongoClient(process.env.MONGODB_URI, {
  serverSelectionTimeoutMS: 10000,
  maxPoolSize: 20,
});

// sanitizeTranslationTags + contentHash come from translate-core (one door).

// ── Cost calculation ──
const MODEL_PRICING = {
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.50 },
  'gemini-3-flash-preview': { input: 0.50, output: 3.00 },
};
function calculateCost(inputTokens, outputTokens, model) {
  const pricing = MODEL_PRICING[model] || MODEL_PRICING['gemini-3-flash-preview'];
  return (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
}

// ── Safety settings (BLOCK_NONE prevents RECITATION on public domain texts) ──
const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'BLOCK_NONE' },
];

// ── Build prompt header (shared between single and batch) ──
// Returns the assembled prompt text plus the prompt reference of the BASE
// prompt that produced it, so callers can stamp prompt_id/hash/name/version
// on each page write.
/** The prompts translate-core's builders take, from the DB-managed prompt records. */
async function loadPrompts(db) {
  const translationPrompt = await getTranslationPromptFromDb(db);
  const englishPrompt = await getEnglishModernizationPromptFromDb(db);
  return { translation: { text: translationPrompt.text, ref: translationPrompt }, english: { text: englishPrompt.text, ref: englishPrompt } };
}

// ── Page-break devices (#5103) — ON since 2026-09-25 (round 4) ──
// A page that ends on a split word ("Augspur-" | "gischen") or a catchword is resolved against its
// NEIGHBOURS before the model sees it (translate-core PAGE_BREAK_SCOPED: the join, the catchword
// mark, one rule line; byte-identical prompt on every page with no device). Measured twice in this
// block shape on the 24 device breaks: 11–3–10 and 10–5–9 over the plain prompt, duplication 6 → 1–2
// (EXPERIMENTS.md 2026-09-26 and "2026-09-25 (round 4)"). The neighbours are looked up by page
// number: the pages list here holds only the pages still to translate, so the page before a block
// is usually already translated and not in it.
async function adjacentOcr(db, book, firstPageNumber, lastPageNumber) {
  const wanted = [firstPageNumber - 1, lastPageNumber + 1].filter((n) => n > 0);
  if (!wanted.length) return {};
  const rows = await db.collection('pages')
    .find({ book_id: book.id, page_number: { $in: wanted } }, { projection: { page_number: 1, 'ocr.data': 1 } })
    .toArray();
  const byNum = new Map(rows.map((p) => [p.page_number, p.ocr?.data || null]));
  return { prevOcrText: byNum.get(firstPageNumber - 1) || undefined, nextOcrText: byNum.get(lastPageNumber + 1) || undefined };
}

// ── Translate a single page ──
// ── Output-token cap (#3826) ──
// A runaway loop bills every token it generates: the incident's worst pages
// produced 65K output tokens against ~300-token pages, at 10-40× normal cost,
// and the health gate could only refuse AFTER the bill. Cap generation at the
// source: an English translation of a page runs ~0.3 output tokens per OCR
// char; grant ~3× that headroom plus a fixed allowance for the editorial
// wrappers (<note>/<summary>/<keywords>). A legitimate translation never
// approaches the cap; a loop hits it and stops billing 6-30× sooner. Truncated
// loops still fail the health gate downstream (repetition, not length).
function maxOutputTokensFor(pages) {
  const ocrChars = pages.reduce((n, p) => n + (p.ocr?.data || '').length, 0);
  const perPageOverhead = 1200 * pages.length;
  return Math.min(32768, Math.max(4096, Math.ceil(ocrChars * 1.0) + perPageOverhead));
}

async function translatePage(db, page, book, prevTranslation) {
  // translate-core's single-page prompt (the one the evals ran), with the page-break option. The one
  // difference from the inline assembly this replaced: the header fills `{target_language}`, as the
  // block path has since 2026-09-25.
  const { prevOcrText, nextOcrText } = await adjacentOcr(db, book, page.page_number, page.page_number);
  const { prompt, promptRef } = buildTranslationPrompt({
    prompts: await loadPrompts(db), book, ocrText: page.ocr.data, previousTranslation: prevTranslation,
    prevOcrText, nextOcrText, pageBreak: PAGE_BREAK_SCOPED,
  });

  const ai = getClient();
  const selectedModel = getModelForBook(book);
  // One object, sent AND recorded (#4613). No temperature is set here, so the page's record
  // will say it came from the model default (1.0) — the fact, not a tidier fiction.
  const generationConfig = { maxOutputTokens: maxOutputTokensFor([page]), thinkingConfig: { thinkingBudget: 0 } };
  // thinking-ok: `generationConfig` just above carries thinkingConfig: { thinkingBudget: 0 } — one object, sent and recorded (#4613)
  const model = ai.getGenerativeModel({
    model: selectedModel,
    safetySettings: SAFETY_SETTINGS,
    generationConfig,
  });
  const start = Date.now();
  const result = await model.generateContent(prompt);
  const durationMs = Date.now() - start;

  const raw = result.response.text();
  const text = sanitizeTranslationTags(raw);
  const usage = result.response.usageMetadata || {};
  // #5055: the write guard on the reply as returned — sanitizeTranslationTags closes a cut tail tag — and on the
  // provider's word that it stopped at the output cap (truncated-response.mjs).
  const cand = result.response?.candidates?.[0];
  const cut = checkWrittenText(raw, { kind: 'translation', finishReason: isTruncatedCandidate(cand) ? cand.finishReason : null });

  return {
    text,
    cut,
    inputTokens: usage.promptTokenCount || 0,
    outputTokens: outputTokensFrom(usage),
    durationMs,
    promptRef,
    call: {
      model: selectedModel, promptText: prompt, generationConfig, modelVersion: result.response?.modelVersion || null,
      context: { previous_translation: !!prevTranslation, prev_ocr: !!prevOcrText, next_ocr: !!nextOcrText, page_break: pageBreakVariant(PAGE_BREAK_SCOPED) },
    },
  };
}

// ── Collapse guard ──
// flash-lite occasionally COLLAPSES a substantial page: when a page begins
// mid-sentence and ends on a printer's catchword, the model mistakes the whole
// page for a continuation fragment and emits only its boundary <note> + the
// <summary>/<keywords> page-description wrapper, dropping the entire body. The
// batch path's 15%-of-raw-length check misses this (the wrapper padding clears
// 15%); the single-page path had no check at all. Detect a near-empty body on a
// substantial OCR page and retry once, keeping whichever attempt has more prose.
// Corpus detector + bulk fixer: scripts/maintenance/{detect-translation-collapse,
// retranslate-pages}.mjs.
const COLLAPSE_OCR_FLOOR = 800; // only guard substantial pages
const COLLAPSE_BODY_CAP = 300;  // body this short on a big page = collapse
function strippedBodyLen(text) {
  if (!text) return 0;
  return String(text)
    .replace(/<(meta|image-desc|vocab|summary|keywords|warning|note|scan-quality|language|page-type|page-num|header|sig|insert|columns|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ').trim().length;
}
function looksCollapsed(ocrData, text) {
  return (ocrData || '').length > COLLAPSE_OCR_FLOOR && strippedBodyLen(text) < COLLAPSE_BODY_CAP;
}
async function translatePageGuarded(db, page, book, prevTranslation) {
  let result = await translatePage(db, page, book, prevTranslation);
  // #5055: a truncated read is read once more; a second truncated read goes to the write, which records it.
  if (result.cut?.verdict === 'truncated') {
    console.log(`  [write-guard] ${book.id} p${page.page_number}: truncated (${result.cut.reasons.join(', ')}) — re-reading once`);
    const retry = await translatePage(db, page, book, prevTranslation);
    result = retry;
  }
  if (looksCollapsed(page.ocr?.data, result.text)) {
    const retry = await translatePage(db, page, book, prevTranslation);
    if (strippedBodyLen(retry.text) > strippedBodyLen(result.text)) result = retry;
    if (looksCollapsed(page.ocr?.data, result.text)) {
      console.log(`  [collapse-guard] ${book.id} p${page.page_number}: still thin after retry (${strippedBodyLen(result.text)} body chars)`);
    }
  }
  // Leaf seams (#5260): a page holding two leaves must come back with the marker between them. One
  // retry; a page that still bridges the seam is refused at the write gate (reason 'leaf-seam'),
  // which keeps the text as evidence and leaves the page untranslated rather than bridged.
  const seams = leafSeamsPreserved(page.ocr?.data, result.text);
  if (!seams.ok) {
    const retry = await translatePage(db, page, book, prevTranslation);
    if (leafSeamsPreserved(page.ocr?.data, retry.text).ok) result = retry;
    else console.log(`  [leaf-seam] ${book.id} p${page.page_number}: ${seams.ocr} seam(s) in the source, ${seams.tr} in the translation after retry — the write gate decides`);
  }
  return result;
}

// ── Translate a batch of pages in one API call ──
async function translateBatch(db, pages, book, prevTranslation) {
  // The block prompt is translate-core's (buildBlockTranslationPrompt, 2026-09-25): the worker and
  // the evals send the same bytes. With PAGE_BREAK_SCOPED (#5103, ON since round 4) every in-block
  // break is resolved page against page, and the block's ends against the pages adjacent to it.
  const { prevOcrText, nextOcrText } = await adjacentOcr(db, book, pages[0].page_number, pages[pages.length - 1].page_number);
  const built = buildBlockTranslationPrompt({
    prompts: await loadPrompts(db), book, pages, previousTranslation: prevTranslation,
    prevOcrText, nextOcrText, pageBreak: PAGE_BREAK_SCOPED,
  });
  const { promptRef } = built;
  // #5021: each page's section opens on an anchor copied from its own source (block-page-guard.mjs); the parser
  // takes it off, and a page whose anchor is a neighbour's, or no page's, is re-translated single-page below.
  // The reply is bound to a response schema (structured output, Derek 2026-11-03): one {page, anchor_first,
  // anchor_last, translation} per page in the order sent; a count or page mismatch sends every page single-page.
  const anchored = pages.length > 1;
  const prompt = built.prompt + (anchored ? structuredBlockRule(pages.map((p) => p.page_number)) : '');

  const ai = getClient();
  const selectedModel = getModelForBook(book);
  const generationConfig = { maxOutputTokens: maxOutputTokensFor(pages), thinkingConfig: { thinkingBudget: 0 }, ...(anchored && { responseMimeType: 'application/json', responseSchema: BLOCK_RESPONSE_SCHEMA }) };
  // thinking-ok: `generationConfig` just above carries thinkingConfig: { thinkingBudget: 0 } — one object, sent and recorded (#4613)
  const model = ai.getGenerativeModel({
    model: selectedModel,
    safetySettings: SAFETY_SETTINGS,
    generationConfig,
  });
  const start = Date.now();
  const result = await model.generateContent(prompt);
  const durationMs = Date.now() - start;
  const rawText = result.response.text();
  const usage = result.response.usageMetadata || {};
  // The schema-bound reply, as the tag text the block parser reads; a reply that is not one object per page, in order,
  // parses to nothing (every page single-page), never to a positional guess.
  const structured = anchored ? structuredReplyToTags(rawText, pages.map((p) => p.page_number)) : null;
  const responseText = anchored ? structured || '' : rawText;
  if (anchored && !structured) console.log(`  Block ${pages[0].page_number}-${pages[pages.length - 1].page_number}: structured reply is not one object per page in order — re-translating all ${pages.length} pages single-page`);

  // Parse (translate-core parseBlockTranslations: the 15% truncation check, the positional
  // fallback, and the BLOCK-SHIFT guard — a block that came back short is discarded whole, since
  // its page labels cannot be trusted; every page then takes the missing-from-batch path below).
  const parsed = anchored && !structured ? { translations: new Map(), returned: pages.length, discarded: 'structured-mismatch', truncated: [], anchors: new Map() } : parseBlockTranslations(responseText, pages, { lang: book?.language });
  const { translations } = parsed;
  if (parsed.truncated?.length) {
    console.log(`  Block ${pages[0].page_number}-${pages[pages.length - 1].page_number}: truncated ${parsed.truncated.map((t) => `p${t.page_number} (${t.reasons[0]})`).join(', ')} — re-translating single-page (#5055)`);
  }
  if (parsed.discarded) {
    console.log(`  Block ${pages[0].page_number}-${pages[pages.length - 1].page_number}: returned ${parsed.returned}/${pages.length} entries — ${parsed.discarded}, labels untrusted, re-translating all ${pages.length} pages single-page`);
  }

  // A clause moved across an in-block page break (#5021): the model finished page N's last
  // sentence with page N+1's opening words. Both pages drop out of the map, so the caller's
  // "missing from batch" path re-translates them single-page, in order, with continuity.
  // The same call also refuses, page by page, an anchor that is not the page's own, an English that holds two
  // leaves (or none), and an English that prints only a neighbour's numbers (#5021, block-page-guard.mjs).
  const { drifted } = dropDriftedPages(pages, translations, { anchors: anchored ? parsed.anchors : null, prevOcr: prevOcrText ?? null, nextOcr: nextOcrText ?? null });
  if (drifted.length) {
    console.log(`  Block ${pages[0].page_number}-${pages[pages.length - 1].page_number}: ${drifted.map(d => (d.prev === d.next ? `p${d.prev} ${d.kind}` : `${d.kind} ${d.prev}→${d.next}`)).join(', ')} — re-translating those pages single-page`);
  }
  // A leaf seam the block bridged (#5260): the page drops out of the map and takes the
  // single-page path, where translatePageGuarded retries and the write gate refuses.
  const { breached } = dropLeafSeamBreaches(pages, translations);
  if (breached.length) {
    console.log(`  Block ${pages[0].page_number}-${pages[pages.length - 1].page_number}: leaf seam not preserved on ${breached.map(b => `p${b.page} (${b.ocr}→${b.tr})`).join(', ')} — re-translating those pages single-page`);
  }

  return {
    translations, // Map<pageNumber, translatedText>
    returned: parsed.returned, // entries the model gave back — 0 is a parse failure, fewer than sent a discarded block
    discarded: parsed.discarded,
    inputTokens: usage.promptTokenCount || 0,
    outputTokens: outputTokensFrom(usage),
    durationMs,
    promptRef,
    call: {
      model: selectedModel, promptText: prompt, generationConfig, modelVersion: result.response?.modelVersion || null,
      context: { previous_translation: !!prevTranslation, prev_ocr: !!prevOcrText, next_ocr: !!nextOcrText, page_break: pageBreakVariant(PAGE_BREAK_SCOPED), block: { pages: pages.length, first_page: pages[0].page_number } },
    },
  };
}

// ── Determine effective batch size for a set of pages ──
function effectiveBatchSize(pages, maxBatchSize) {
  if (SINGLE_PAGE || maxBatchSize <= 1) return 1;
  // If the first page has very short OCR, force single-page (short pages in
  // batches cause the model to skip XML tags and produce garbage responses)
  if ((pages[0].ocr?.data || '').length < MIN_OCR_CHARS_FOR_BATCH) return 1;
  // Count how many consecutive pages have enough OCR for batching
  let size = 0;
  let totalChars = 0;
  for (let i = 0; i < Math.min(pages.length, maxBatchSize); i++) {
    const ocrLen = (pages[i].ocr?.data || '').length;
    if (ocrLen < MIN_OCR_CHARS_FOR_BATCH) break; // Stop batch at first short page
    totalChars += ocrLen;
    if (totalChars > MAX_BATCH_OCR_CHARS) break; // Too much text for one batch
    size++;
  }
  return Math.max(1, size);
}

// Revision snapshots use the shared helper (scripts/lib/page-revisions.mjs) —
// this worker's lightweight inline copy predated it and stamped every revision
// with job_id: undefined (3-arg calls against a 4-arg signature, issue #3725).
async function saveRevisionBeforeOverwrite(db, pageId, field, jobId) {
  return saveRevisionShared(db, pageId, field, { jobId });
}

// What produced this page's text (#4613): the call record from translatePage/translateBatch,
// plus THIS page's OCR text hash — a later re-OCR must be visible as orphaning the English.
function engineFor(page, book, promptRef, call) {
  return geminiEngine({
    call_site: CALL_SITE, api: 'realtime', model: call?.model || getModelForBook(book),
    prompt: { id: promptRef?.id, name: promptRef?.name, version: promptRef?.version, hash: promptRef?.content_hash, text: call?.promptText },
    generationConfig: call?.generationConfig,
    run: { job_id: book?.job?.job_id || null, code_version: CODE_VERSION, host: HOST },
    input: translationInput({ ocrText: page.ocr?.data ?? '', ocrUpdatedAt: page.ocr?.updated_at, context: call?.context }),
    response: { modelVersion: call?.modelVersion },
  });
}

// ── Write a single page translation to DB ──
// `promptRef` is the prompt reference returned by translatePage / translateBatch.
// No constant fallback (#7499): this file stamped 'v10' on 2.15M pages whatever it sent. A label
// the prompt reference does not give is not written (promptLabel).
async function writePageTranslation(db, page, text, book, promptRef, call, cut = null, neighbours = null) {
  // #5055: the write guard. `cut` is its verdict on the raw reply (translatePage: a tag left open at the tail, MAX_TOKENS).
  if (cut?.verdict === 'truncated') return refuseCut(db, page, text, book, cut);
  text = unwrapForWrite(page, text, book);
  // Empty-response guard (#4685): the health gate's collapse tier needs a long source, so an empty
  // answer on a short page used to be written as `translation.data: ''` — over the English when
  // the page was a retranslation. Never stored; recorded as a failure (recordEmptyTranslation).
  if (isEmptyTranslation(text)) {
    await recordEmptyTranslation(db, page);
    console.log(`  [empty-response] ${page.id} p${page.page_number}: empty model answer — not written, marked`);
    return { written: false, reason: EMPTY_RESPONSE_REASON };
  }
  // Health gate (2026-08-08 relight incident): on the first live cohort, flash
  // looped on 42% of the loop-prone manuscript pages (211k chars from a 20k
  // OCR) and the worker wrote every one. Never persist a collapsed/runaway
  // translation — stamp the page for the benchmark lane and move on. The
  // page stays untranslated, which is the honest state.
  const health = assessTranslationHealth(page.ocr?.data, text, { lang: book?.language });
  if (!health.healthy) {
    await db.collection('pages').updateOne(
      { id: page.id },
      { $set: { 'translation.health_blocked': health.reason, 'translation.health_blocked_at': new Date(), updated_at: new Date() } }
    );
    // Keep the refused text as evidence (#3826) — it was billed in full.
    await persistRefusedTranslation(db, page, text, health.reason, { jobId: book?.job?.job_id, model: getModelForBook(book) });
    console.log(`  [health-gate] ${page.id} p${page.page_number}: ${health.reason} (${(text || '').length} chars) — write refused, evidence kept`);
    return { written: false, reason: health.reason };
  }
  // #5055: the guard's length rule, after the health gate's named refusals.
  const short = checkWrittenText(text, { kind: 'translation', source: page.ocr?.data, lang: book?.language, type: page.page_type });
  if (short.verdict === 'truncated') return refuseCut(db, page, text, book, short);
  // #5026: the page's English is not its neighbour's (stored n-1 / n+1, or the block's own pages): stamped and kept.
  const nb = await neighbourGate(db, page, text, { neighbours, jobId: book?.job?.job_id, model: getModelForBook(book) });
  if (nb.refused) return { written: false, reason: nb.reason };
  const engine = engineFor(page, book, promptRef, call); // throws on a missing call record — no partial provenance
  await saveRevisionBeforeOverwrite(db, page.id, 'translation', book?.job?.job_id);
  const layers = translationLayers(text, { promptVersion: promptRef?.version }); // #5942: text + annotations beside data
  const setPayload = {
    translation: {
      data: text,
      text: layers.text,
      text_from: layers.text_from,
      language: 'English',
      model: getModelForBook(book),
      updated_at: new Date(),
      source: 'ai',
      ...promptLabel(promptRef),
      ...translationProvenance(text, engine),
    },
    updated_at: new Date(),
  };
  await db.collection('pages').updateOne({ id: page.id }, { $set: setPayload, $unset: CLEAR_STALE_UNSET });
  await writePageAnnotations(db, [{ page_id: page.id, book_id: page.book_id ?? book?.id, run_id: book?.job?.job_id, layers }]);
  // Dual-write to Supabase (fire-and-forget; it maps known columns only, so text/text_from stay in Mongo)
  syncPageUpdate(page.id, setPayload);
  await seamGuardPages(db, [page], book);
  return { written: true };
}

// #5055: a cut read is recorded (translate-core recordTruncatedTranslation: a failure marker, blocked on the second
// cut read, the text kept as evidence) and not written.
async function refuseCut(db, page, text, book, v) {
  const reason = await recordTruncatedTranslation(db, page, text, v, { jobId: book?.job?.job_id, model: getModelForBook(book) });
  console.log(`  [write-guard] ${page.id} p${page.page_number}: ${v.reasons.join(', ')} — not written, recorded`);
  return { written: false, reason };
}

// The write-time seam guard (#7118). This worker writes through its own door, not translate-core's, so it calls the
// guard itself, after the commit: off unless SEAM_GUARD or the box file (translate-core SEAM_GUARD_FILE) says dry|apply,
// bounded per page, and never the write's failure. Loaded only when on.
async function seamGuardPages(db, pages, book) {
  if (!seamGuardOn()) return;
  try {
    const { runSeamGuard } = await import('../maintenance/seam-repair-6742/guard.mjs');
    for (const page of pages) await runSeamGuard(db, { page, book, note: 'translate_worker' });
  } catch { /* never the translation write's failure */ }
}

// ── Bulk-write multiple page translations in one round trip ──
// Reduces write amplification: 1 bulkWrite triggers fewer index updates than N updateOne calls
// T3 (#5148): a translation the model wrapped whole in <meta>/<note> renders as an empty page
// and reads to the health gate as collapsed. Open the wrapper BEFORE judging or storing.
function unwrapForWrite(page, text, book) {
  // #5902: the model's definitions inside or bracketed after a <term> are stored as <note>s.
  const u = unwrapHiddenTranslation({ ocr: page.ocr?.data, tr: guardTranslationText(text), type: page.page_type });
  if (u.unwrapped) console.log(`  [unwrap] ${page.id} p${page.page_number}: translation was inside <${u.wrapper}> (${u.wrapperLen} chars, body ${u.body}) — unwrapped`);
  // #5734: the measured Korean 그-for-"that" is repaired here; any other stray script is refused
  // by assessTranslationHealth ('stray-script') in the health gate that follows.
  const s = strayScriptVerdict(u.text, { ocr: page.ocr?.data, language: book?.language });
  if (s.repaired) console.log(`  [stray-script] ${page.id} p${page.page_number}: ${s.repaired}× Korean 그 → "that"`);
  return s.text;
}

async function bulkWritePageTranslations(db, entries, book, promptRef, call) {
  entries = entries.map((e) => ({ ...e, text: unwrapForWrite(e.page, e.text, book) }));
  // Empty-response guard (#4685), as in writePageTranslation: a page the block answer left empty
  // is recorded as a failure, never written.
  const empty = entries.filter(({ text }) => isEmptyTranslation(text));
  entries = entries.filter(({ text }) => !isEmptyTranslation(text));
  for (const { page } of empty) {
    await recordEmptyTranslation(db, page);
    console.log(`  [empty-response] ${page.id} p${page.page_number}: empty model answer — not written, marked`);
  }
  // Health gate: filter unhealthy entries out and stamp them (see writePageTranslation).
  const unhealthy = [];
  entries = entries.filter(({ page, text }) => {
    const h = assessTranslationHealth(page.ocr?.data, text, { lang: book?.language });
    if (!h.healthy) { unhealthy.push({ page, text, reason: h.reason, len: (text || '').length }); return false; }
    return true;
  });
  if (unhealthy.length > 0) {
    await db.collection('pages').bulkWrite(unhealthy.map(({ page, reason }) => ({
      updateOne: { filter: { id: page.id }, update: { $set: { 'translation.health_blocked': reason, 'translation.health_blocked_at': new Date(), updated_at: new Date() } } },
    })), { ordered: false }).catch(() => {});
    // Keep each refusal as evidence (#3826) — the tokens were billed in full.
    for (const u of unhealthy) {
      await persistRefusedTranslation(db, u.page, u.text, u.reason, { jobId: book?.job?.job_id, model: getModelForBook(book) });
      console.log(`  [health-gate] ${u.page.id} p${u.page.page_number}: ${u.reason} (${u.len} chars) — write refused, evidence kept`);
    }
  }
  // #5055: the write guard's length rule, after the health gate (the block parse already sent pages it called cut
  // single-page).
  const cutEntries = [];
  entries = entries.filter((e) => {
    const g = checkWrittenText(e.text, { kind: 'translation', source: e.page.ocr?.data, lang: book?.language, type: e.page.page_type });
    if (g.verdict === 'truncated') { cutEntries.push({ ...e, g }); return false; }
    return true;
  });
  for (const { page, text, g } of cutEntries) await refuseCut(db, page, text, book, g);
  // #5026: no page of the block carries its neighbour's English, judged against the block's own pages where they are
  // neighbours (the stored English otherwise).
  const blockText = Object.fromEntries(entries.map(({ page, text }) => [page.page_number, text]));
  const leaked = [];
  for (const e of entries) {
    const nb = await neighbourGate(db, e.page, e.text, { neighbours: blockText, jobId: book?.job?.job_id, model: getModelForBook(book) });
    if (nb.refused) leaked.push(e);
  }
  if (leaked.length) entries = entries.filter((e) => !leaked.includes(e));
  // `refused` = pages the health gate kept out, so the caller does not count them translated (#5108).
  if (entries.length === 0) return { refused: unhealthy.length + empty.length + cutEntries.length + leaked.length };
  if (entries.length === 1) {
    const one = await writePageTranslation(db, entries[0].page, entries[0].text, book, promptRef, call, null, blockText);
    return { refused: unhealthy.length + empty.length + cutEntries.length + leaked.length + (one.written ? 0 : 1) };
  }
  // Build every page's record BEFORE any write: a missing call record fails the whole block here
  // rather than after some pages are stored.
  const engines = new Map(entries.map(({ page }) => [page.id, engineFor(page, book, promptRef, call)]));
  // Save revisions before overwriting (parallel, non-blocking)
  await Promise.all(entries.map(({ page }) =>
    saveRevisionBeforeOverwrite(db, page.id, 'translation', book?.job?.job_id)
  ));
  const now = new Date();
  const model = getModelForBook(book);
  const layersById = new Map(entries.map(({ page, text }) => [page.id, translationLayers(text, { promptVersion: promptRef?.version })])); // #5942
  const ops = entries.map(({ page, text }) => ({
    updateOne: {
      filter: { id: page.id },
      update: {
        $set: {
          translation: {
            data: text,
            text: layersById.get(page.id).text,
            text_from: layersById.get(page.id).text_from,
            language: 'English',
            model,
            updated_at: now,
            source: 'ai',
            ...promptLabel(promptRef),
            ...translationProvenance(text, engines.get(page.id)),
          },
          updated_at: now,
        },
        $unset: CLEAR_STALE_UNSET,
      },
    },
  }));
  // Throttle writes to avoid IOPS spikes on Atlas M30
  const CHUNK_SIZE = 25;
  const CHUNK_DELAY_MS = 50;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    await db.collection('pages').bulkWrite(chunk, { ordered: false });
    if (i + CHUNK_SIZE < ops.length) await new Promise(r => setTimeout(r, CHUNK_DELAY_MS));
  }
  await writePageAnnotations(db, entries.map(({ page }) => ({ page_id: page.id, book_id: page.book_id ?? book?.id, run_id: book?.job?.job_id, layers: layersById.get(page.id) })));
  // Dual-write to Supabase (fire-and-forget)
  syncPageBatch(entries.map(({ page, text }) => ({
    pageId: page.id,
    mongoSet: {
      translation: {
        data: text,
        language: 'English',
        model,
        updated_at: now,
        source: 'ai',
        ...promptLabel(promptRef),
      },
      updated_at: now,
    },
  })));
  await seamGuardPages(db, entries.map(({ page }) => page), book);
  return { refused: unhealthy.length + empty.length + cutEntries.length + leaked.length };
}

// Pages the pre-translation gate refused this run, by reason (#5915) — reported in cron_runs.
const preGateRefusals = {};

// ── Process one book (sequential batches for context) ──
async function processBook(db, book, job, globalCounter, deadline) {
  const label = (book.title || book.id).substring(0, 50);
  // A facing-page edition (#1256): the flag is read before the pages, because its leaves are dropped below and the
  // per-run cap must not fill with them (an empty list marks the book translate_complete). The book projections here
  // leave the flag out, so it is read once.
  if (!('facing_translation' in book)) {
    book.facing_translation = (await db.collection('books').findOne({ id: book.id }, { projection: { _id: 0, facing_translation: 1 } }))?.facing_translation;
  }
  const facingBook = hasPublishedFacingTranslation(book);
  const pages = await db.collection('pages')
    .find({
      book_id: book.id,
      ...VISIBLE_PAGE_MATCH, // Skip hidden pages (page_number ≤ 0) and repeat captures (#5056)
      'ocr.data': { $exists: true, $nin: [null, ''] },
      'ocr.unreadable': { $ne: true }, // no trusted transcription (#4523) — same rule as translate-core
      page_type: { $nin: SKIP_PAGE_TYPES },
      'translation.recitation_blocked': { $ne: true },
      'translation.safety_blocked': { $ne: true },
      'translation.health_blocked': { $exists: false },
      $or: [
        { 'translation.data': { $exists: false } },
        { 'translation.data': null },
        { 'translation.data': '' },
        { $expr: { $lt: ['$translation.updated_at', '$ocr.updated_at'] } },
        // Materialised staleness (#4927): the transcription this translation was
        // made from is gone. Stamped by OCR writers and the daily sweep.
        { 'translation_stale.reason': { $exists: true } },
      ],
    })
    .sort({ page_number: 1 })
    .project({ id: 1, page_number: 1, 'ocr.data': 1, 'ocr.updated_at': 1, page_type: 1 })
    .limit(facingBook ? 0 : 200) // Cap per book per run — large books don't monopolize a worker slot (none on a facing edition, #1256: most of its pages are dropped below)
    .toArray();

  // ── A facing-page edition's leaves (#1256) ──
  // A Loeb flagged books.facing_translation prints its English on the leaf beside the original, and an English leaf
  // serves its own transcription: no stored English is written for either (translate-core facingEditionLeaf, the rule
  // the split swap admits these books by).
  const facingLeaves = pages.filter(p => facingEditionLeaf(book, p));
  if (facingLeaves.length > 0) {
    const ids = new Set(facingLeaves.map(p => p.id));
    pages.splice(0, pages.length, ...pages.filter(p => !ids.has(p.id)));
    console.log(`  [${label}] FACING EDITION: ${facingLeaves.length} leaf/leaves left untranslated, the printed English faces the original (#1256)`);
  }

  // ── Detect blank pages missing page_type (pre-pipeline OCR) ──
  // Some older OCR outputs have <lang>None</lang> or "Blank page" in meta but never set page_type.
  // Filter them out and backfill page_type so they're skipped in future runs too.
  const blankFromOcr = pages.filter(p => !p.page_type && isBlankFromOcr(p.ocr?.data));
  if (blankFromOcr.length > 0) {
    const blankIds = blankFromOcr.map(p => p.id);
    // Snapshot prior translation content before overwriting with the blank marker.
    await Promise.all(blankIds.map(id => saveRevisionBeforeOverwrite(db, id, 'translation', job?.id)));
    await db.collection('pages').updateMany(
      { id: { $in: blankIds } },
      { $set: { page_type: 'blank', updated_at: new Date(), 'translation.data': '[Blank page]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET },
    );
    console.log(`  [${label}] Backfilled ${blankFromOcr.length} blank pages (missing page_type)`);
    // Remove from translation queue
    const blankIdSet = new Set(blankIds);
    pages.splice(0, pages.length, ...pages.filter(p => !blankIdSet.has(p.id)));
  }

  // ── Degeneration-loop sources (#4765/#4850) ──────────────────────────────
  // Handed a page of one syllable repeated 3,000 times, the model does not decline:
  // it writes fluent prose with no basis in the page, and downstream nothing can tell
  // that translation from a real one. Refuse BEFORE the call, so the tokens are never
  // billed, and stamp `translation.health_blocked` — the same field the post-hoc health
  // gate uses, and already excluded by this query, so the page is not re-selected every
  // run. The OCR text stays exactly where it is; this lane only declines to build on it.
  const loopSources = pages.filter(p => isDegenerateSource(p.ocr?.data));
  if (loopSources.length > 0) {
    await db.collection('pages').bulkWrite(loopSources.map(p => ({
      updateOne: {
        filter: { id: p.id },
        update: { $set: { 'translation.health_blocked': SOURCE_LOOP_REASON, 'translation.health_blocked_at': new Date(), updated_at: new Date() } },
      },
    })), { ordered: false }).catch(() => {});
    console.log(`  [${label}] LOOP SOURCE: refusing to translate ${loopSources.length} page(s) whose OCR is a repetition loop (#4850)`);
    const loopIds = new Set(loopSources.map(p => p.id));
    pages.splice(0, pages.length, ...pages.filter(p => !loopIds.has(p.id)));
  }

  // ── Pre-translation gate (#5915) — ON unless TRANSLATE_PRE_GATE=0 ─────────
  // Pages the pipeline could not have read are refused before the call: an image too small for
  // the text it is said to hold, a transcription that is word fragments, a page with no place in
  // the book (duplicate number, the previous page's image again). Each refusal is stamped with
  // its reason and measurement (`translation.refusal_reason`, `translation.refusal`) and with
  // `translation.health_blocked`, which this query already excludes; a refused page is judged
  // again whenever its book comes back, and released if its OCR or image has changed. A book
  // under half transcribed stamps nothing: its job is cancelled and the book is parked, because
  // "nothing left to translate" below would otherwise mark an unread book translate_complete.
  const preGate = await applyPreTranslationGate(db, book.id, pages, { lane: `translate-worker (${job?.initiated_by || 'job'})` });
  for (const [reason, n] of Object.entries(preGate.counts)) preGateRefusals[reason] = (preGateRefusals[reason] || 0) + n;
  if (preGate.book) {
    const { read, translatable, share } = preGate.book.detail;
    const why = `pre-translation gate: ${preGate.book.reason} (${read} of ${translatable} pages transcribed, ${(100 * share).toFixed(1)}%; #5915)`;
    console.log(`  [${label}] BOOK REFUSED: ${why}`);
    await db.collection('jobs').updateOne({ id: job.id }, { $set: { status: 'cancelled', cancelled_at: new Date(), cancel_reason: why, updated_at: new Date() } });
    await db.collection('books').updateOne(
      { id: book.id, ...NOT_HELD },
      { $set: { 'pipeline_auto.status': 'needs_attention', 'pipeline_auto.error': why, updated_at: new Date() }, $unset: { job: '' } },
    );
    return { translated: 0, failed: 0, completed: 0, inputTokens: 0, outputTokens: 0 };
  }
  if (preGate.refused.length > 0) {
    console.log(`  [${label}] PRE-TRANSLATION GATE: refusing ${preGate.refused.length} page(s) — ${Object.entries(preGate.counts).map(([r, n]) => `${r} ${n}`).join(', ')} (#5915)`);
    pages.splice(0, pages.length, ...preGate.pages);
  }

  // ── Illegible sources (#5305) — OFF unless TRANSLATE_ILLEGIBLE_GATE=1 ─────
  // The OCR read nothing, or says it could not read the page. Handed that, the model writes
  // fluent prose anyway (Herculanensium p.328: a paragraph of Epicurean theology over "[...]").
  // Refused before the call and stamped like a loop source. The contract's output, the single
  // `<warning>Illegible: …</warning>`, is NOT written to translation.data (every counter reads a
  // non-empty data as "translated") and gets no field of its own: illegibleWarning(verdict) derives
  // it from the OCR wherever a reader surface wants to say why there is no English.
  if (illegibleGateEnabled()) {
    const illegible = pages.filter(p => illegibleSourceVerdict(p.ocr?.data, { pageType: p.page_type }).illegible);
    if (illegible.length > 0) {
      await db.collection('pages').bulkWrite(illegible.map(p => ({
        updateOne: {
          filter: { id: p.id },
          update: { $set: { 'translation.health_blocked': ILLEGIBLE_SOURCE_REASON, 'translation.health_blocked_at': new Date(), updated_at: new Date() } },
        },
      })), { ordered: false }).catch(() => {});
      console.log(`  [${label}] ILLEGIBLE SOURCE: refusing to translate ${illegible.length} page(s) whose OCR has no legible text (#5305)`);
      const ids = new Set(illegible.map(p => p.id));
      pages.splice(0, pages.length, ...pages.filter(p => !ids.has(p.id)));
    }
  }

  // ── Same-language pages (#5154) ──────────────────────────────────────────
  // A page already written in English is COPIED, not sent to the model. Asked to "translate"
  // English into English, the model abridges, modernises and drifts (the page-error taxonomy's
  // T12: dropped footnotes, condensed commentary, "Brake Wind" → "Broke Wind"), and the reader
  // of the translation panel never reads the author. The copy is the transcription verbatim,
  // costs nothing, and carries its own provenance (source 'same-language').
  const sameLanguage = pages.filter(p => englishSource(p.ocr?.data).english);
  if (sameLanguage.length > 0) {
    for (const p of sameLanguage) {
      await saveRevisionBeforeOverwrite(db, p.id, 'translation', job?.id);
      const translation = await sameLanguageTranslation(p, { jobId: job?.id });
      const setPayload = { translation, updated_at: new Date() };
      await db.collection('pages').updateOne({ id: p.id }, { $set: setPayload, $unset: CLEAR_STALE_UNSET });
      syncPageUpdate(p.id, setPayload);
    }
    console.log(`  [${label}] SAME LANGUAGE: copied ${sameLanguage.length} English page(s) through — no model call (#5154)`);
    const copied = new Set(sameLanguage.map(p => p.id));
    pages.splice(0, pages.length, ...pages.filter(p => !copied.has(p.id)));
  }

  // An English BOOK is never sent to the model (#4958, #5154 — "no more English-English
  // translations, just OCR"): whatever the copy step did not take stays as OCR only. The job
  // ends; the book's pipeline status is left for Phase 4 to route, not advanced here.
  if (isEnglishBook(book) && pages.length > 0) {
    console.log(`  [${label}] ENGLISH BOOK: ${pages.length} page(s) left as OCR only — no model call (#5154)`);
    await db.collection('jobs').updateOne(
      { id: job.id },
      { $set: { status: 'completed', updated_at: new Date(), completed_at: new Date(), note: 'english-book: not translated (#5154)' } },
    );
    return { translated: 0, failed: 0, completed: 1, inputTokens: 0, outputTokens: 0 };
  }

  if (pages.length === 0) {
    // Nothing left this lane can translate — advance pipeline. If what is left is health-blocked,
    // the job says so: counted, named, and `blocked` when that is ALL it was for (#5108).
    const blocked = await healthBlockedResidue(db, { bookId: book.id, pageIds: job.config?.page_ids });
    const didNothing = blocked.length > 0 && !job.progress?.completed && !job.progress?.failed;
    await db.collection('jobs').updateOne(
      { id: job.id },
      { $set: { status: didNothing ? BLOCKED_JOB_STATUS : 'completed', ...blockedJobFields(blocked), updated_at: new Date(), completed_at: new Date() } },
    );
    if (blocked.length > 0) console.log(`  [${label}] HEALTH-BLOCKED, not translated: ${nameBlockedPages(blocked)} (#5108)`);
    await db.collection('books').updateOne(
      { id: book.id, ...NOT_HELD },
      { $set: { 'pipeline_auto.status': 'translate_complete', updated_at: new Date() }, $unset: { job: '' } },
    );
    console.log(`  [${label}] Already complete`);
    return { translated: 0, failed: 0, completed: 1, inputTokens: 0, outputTokens: 0 };
  }

  const batchMode = effectiveBatchSize(pages, BATCH_SIZE) > 1 ? `batch-${BATCH_SIZE}` : 'single';
  console.log(`  [${label}] ${pages.length} pages to translate (${batchMode})`);

  // Mark job as processing
  await db.collection('jobs').updateOne(
    { id: job.id, status: { $in: ['pending', 'processing'] } },
    { $set: { status: 'processing', updated_at: new Date() } },
  );

  let translated = 0;
  let failed = 0;
  let consecutiveErrors = 0;
  let prevTranslation = null;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  // Get previous page's translation for context continuity. Only the text is
  // read, so only the text is fetched (#5184) — unprojected this shipped the
  // whole page doc (OCR, transliteration, image fields) once per job.
  if (pages[0].page_number > 1) {
    const prev = await db.collection('pages').findOne({
      book_id: book.id,
      page_number: pages[0].page_number - 1,
      'translation.data': { $exists: true },
    }, { projection: { _id: 0, 'translation.data': 1 } });
    if (prev?.translation?.data) prevTranslation = prev.translation.data;
  }

  let pageIdx = 0;
  let consecutiveBatchFailures = 0; // Batches where 0 pages parsed — signals broken book
  const MAX_BATCH_FAILURES = 3; // Park book after 3 consecutive total-parse-failure batches

  while (pageIdx < pages.length) {
    // Check global page cap
    if (globalCounter.count >= PAGES_PER_RUN) {
      console.log(`  [${label}] Hit global page cap (${PAGES_PER_RUN}), pausing`);
      break;
    }

    // Check run deadline
    if (deadline && Date.now() > deadline) {
      console.log(`  [${label}] Hit run deadline, parking`);
      break;
    }

    // A pause set since the run started stops the drain here, before the next paid batch.
    const pausedNow = await translatePausedMidRun(db);
    if (pausedNow) {
      console.log(`  [${label}] ${pausedNow} mid-run, parking`);
      break;
    }

    // Check consecutive errors
    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      console.log(`  [${label}] ${MAX_CONSECUTIVE_ERRORS} consecutive errors, stopping`);
      break;
    }

    // Check consecutive batch parse failures — park early instead of grinding through single-page fallbacks
    if (consecutiveBatchFailures >= MAX_BATCH_FAILURES) {
      console.log(`  [${label}] ${consecutiveBatchFailures} consecutive batch parse failures, parking early`);
      break;
    }

    // Heartbeat — keeps zombie reaper from killing live work (every 10 pages)
    if (translated % 10 === 0 && translated > 0) {
      await db.collection('jobs').updateOne(
        { id: job.id },
        { $set: { updated_at: new Date(), pages_processed: translated } },
      );
    }

    // Check if job was cancelled externally (every 50 pages, includes a read)
    if (translated % 50 === 0 && translated > 0) {
      const freshJob = await db.collection('jobs').findOne({ id: job.id }, { projection: { status: 1 } });
      if (freshJob?.status === 'cancelled' || freshJob?.status === 'failed') {
        console.log(`  [${label}] Job ${freshJob.status} externally, stopping`);
        return { translated, failed };
      }
    }

    // Determine batch size for remaining pages
    const remaining = pages.slice(pageIdx);
    const batchSize = effectiveBatchSize(remaining, BATCH_SIZE);
    const batch = remaining.slice(0, batchSize);

    if (batchSize === 1) {
      // ── Single-page path ──
      const page = batch[0];
      try {
        const result = await translatePageGuarded(db, page, book, prevTranslation);
        prevTranslation = result.text;
        const write = await writePageTranslation(db, page, result.text, book, result.promptRef, result.call, result.cut);

        const cost = calculateCost(result.inputTokens, result.outputTokens, getModelForBook(book));
        await logUsage({
          type: 'translation', mode: 'realtime', model: getModelForBook(book),
          book_id: book.id, page_ids: [page.id],
          input_tokens: result.inputTokens, output_tokens: result.outputTokens,
          cost_usd: cost, status: 'success', duration_ms: result.durationMs,
          prompt_version: result.promptRef?.version ?? null, endpoint: 'worker/hetzner-translate',
          batch_size: 1,
        }, db);

        if (write.written) translated++; // a health-gate refusal is billed, not translated (#5108)
        globalCounter.count++;
        consecutiveErrors = 0;
        totalInputTokens += result.inputTokens;
        totalOutputTokens += result.outputTokens;
        pageIdx++;
      } catch (err) {
        const msg = err.message || String(err);
        failed++;
        consecutiveErrors++;
        pageIdx++;

        if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('quota')) {
          rotateKey();
          console.log(`  [${label}] Rate limited on page ${page.page_number}, backing off ${RATE_LIMIT_BACKOFF_MS / 1000}s`);
          await new Promise(r => setTimeout(r, RATE_LIMIT_BACKOFF_MS));
          consecutiveErrors = Math.max(0, consecutiveErrors - 1);
        } else {
          console.error(`  [${label}] Page ${page.page_number} failed: ${msg.substring(0, 100)}`);
          // Mark blocked pages so they're skipped on future runs
          if (msg.includes('PROHIBITED') || msg.includes('SAFETY') || msg.includes('safety') || msg.includes('RECITATION')) {
            try {
              // Snapshot prior translation before overwriting with the block marker.
              await saveRevisionBeforeOverwrite(db, page.id, 'translation', job?.id);
              // Replace null translation with {} so sub-fields can be set
              await db.collection('pages').updateOne(
                { _id: page._id },
                [{ $set: { translation: { $cond: { if: { $eq: ['$translation', null] }, then: {}, else: '$translation' } } } }]
              );
              if (msg.includes('RECITATION')) {
                await db.collection('pages').updateOne(
                  { _id: page._id },
                  { $set: { 'translation.recitation_blocked': true, 'translation.recitation_at': new Date(), 'translation.safety_reason': msg.substring(0, 200), 'translation.data': '[This page could not be translated due to content recitation restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                );
                console.log(`  [${label}] Page ${page.page_number} marked as RECITATION-blocked (will skip on future runs)`);
              } else {
                await db.collection('pages').updateOne(
                  { _id: page._id },
                  { $set: { 'translation.safety_blocked': true, 'translation.safety_blocked_at': new Date(), 'translation.safety_reason': msg.substring(0, 200), 'translation.data': '[This page could not be translated due to content safety restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                );
                console.log(`  [${label}] Page ${page.page_number} marked as SAFETY-blocked (will skip on future runs)`);
              }
            } catch (markErr) {
              console.error(`  [${label}] Failed to mark page ${page.page_number} as blocked: ${markErr.message}`);
            }
            consecutiveErrors = Math.max(0, consecutiveErrors - 1); // don't count toward circuit breaker
          }
          // Gemini bills the prompt even when the response is blocked or errors
          // (#3826: 630 failed rows logged $0 during the incident). Estimate
          // input from the OCR we sent (~4 chars/token + prompt header) so the
          // spend-guard's sum isn't blind to failure-heavy runs.
          const estInputTokens = Math.ceil(((page.ocr?.data || '').length / 4) + 1000);
          await logUsage({
            type: 'translation', mode: 'realtime', model: getModelForBook(book),
            book_id: book.id, page_ids: [page.id],
            input_tokens: estInputTokens, output_tokens: 0, status: 'failed',
            error_message: msg.substring(0, 500), endpoint: 'worker/hetzner-translate',
            batch_size: 1, error_category: 'tokens_estimated',
          }, db);
        }
      }
    } else {
      // ── Multi-page batch path ──
      try {
        const result = await translateBatch(db, batch, book, prevTranslation);
        const missing = batch.filter(p => !result.translations.has(p.page_number));

        if (missing.length > 0) {
          console.log(`  [${label}] Batch ${batch[0].page_number}-${batch[batch.length - 1].page_number}: parsed ${result.translations.size}/${batch.length}, falling back for ${missing.length}`);
        }

        // Track batch parse failure rate. A block DISCARDED for coming back short (#5103 block-shift
        // guard) is not a parse failure — its pages are translated single-page right below — so
        // only a response with no entries at all counts towards parking the book.
        if (result.returned === 0) {
          consecutiveBatchFailures++;
        } else {
          consecutiveBatchFailures = 0;
        }

        let batchTranslated = 0;
        // Collect successful translations for bulk write (reduces write amplification)
        const bulkEntries = [];
        for (const page of batch) {
          const translatedText = result.translations.get(page.page_number);
          if (translatedText) {
            bulkEntries.push({ page, text: translatedText });
            prevTranslation = translatedText;
            batchTranslated++;
            translated++;
            globalCounter.count++;
          } else {
            // Missing from batch — fall back to single page
            try {
              const singleResult = await translatePageGuarded(db, page, book, prevTranslation);
              prevTranslation = singleResult.text;
              const write = await writePageTranslation(db, page, singleResult.text, book, singleResult.promptRef, singleResult.call, singleResult.cut);
              batchTranslated++;
              if (write.written) translated++;
              globalCounter.count++;
              totalInputTokens += singleResult.inputTokens;
              totalOutputTokens += singleResult.outputTokens;
            } catch (fallbackErr) {
              const errMsg = fallbackErr.message || '';
              console.error(`  [${label}] Fallback page ${page.page_number} failed: ${errMsg.substring(0, 80)}`);
              try {
                // Snapshot prior translation before overwriting with the block marker.
                await saveRevisionBeforeOverwrite(db, page.id, 'translation', job?.id);
                // Replace null translation with {} so sub-fields can be set
                await db.collection('pages').updateOne(
                  { _id: page._id },
                  [{ $set: { translation: { $cond: { if: { $eq: ['$translation', null] }, then: {}, else: '$translation' } } } }]
                );
                if (errMsg.includes('RECITATION')) {
                  await db.collection('pages').updateOne(
                    { _id: page._id },
                    { $set: { 'translation.recitation_blocked': true, 'translation.recitation_at': new Date(), 'translation.safety_reason': errMsg.substring(0, 200), 'translation.data': '[This page could not be translated due to content recitation restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                  );
                  console.log(`  [${label}] Page ${page.page_number} marked as RECITATION-blocked (will skip on future runs)`);
                } else if (errMsg.includes('PROHIBITED') || errMsg.includes('SAFETY') || errMsg.includes('safety')) {
                  await db.collection('pages').updateOne(
                    { _id: page._id },
                    { $set: { 'translation.safety_blocked': true, 'translation.safety_blocked_at': new Date(), 'translation.safety_reason': errMsg.substring(0, 200), 'translation.data': '[This page could not be translated due to content safety restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                  );
                  console.log(`  [${label}] Page ${page.page_number} marked as SAFETY-blocked (will skip on future runs)`);
                }
              } catch (markErr) {
                console.error(`  [${label}] Failed to mark page ${page.page_number} as blocked: ${markErr.message}`);
              }
              failed++;
            }
          }
        }

        // Bulk-write all successfully parsed translations in one round trip
        if (bulkEntries.length > 0) {
          const { refused } = await bulkWritePageTranslations(db, bulkEntries, book, result.promptRef, result.call);
          translated -= refused; // counted above when parsed; the health gate kept them out (#5108)
        }

        // Log batch usage
        const cost = calculateCost(result.inputTokens, result.outputTokens, getModelForBook(book));
        await logUsage({
          type: 'translation', mode: 'realtime', model: getModelForBook(book),
          book_id: book.id, page_ids: batch.map(p => p.id),
          input_tokens: result.inputTokens, output_tokens: result.outputTokens,
          cost_usd: cost, status: missing.length > 0 ? 'partial' : 'success',
          duration_ms: result.durationMs, prompt_version: result.promptRef?.version ?? null,
          endpoint: 'worker/hetzner-translate-batch',
          batch_size: batch.length, pages_parsed: result.translations.size,
        }, db);

        consecutiveErrors = 0;
        totalInputTokens += result.inputTokens;
        totalOutputTokens += result.outputTokens;
        pageIdx += batch.length;
      } catch (err) {
        const msg = err.message || String(err);

        if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('quota')) {
          rotateKey();
          console.log(`  [${label}] Rate limited on batch ${batch[0].page_number}-${batch[batch.length - 1].page_number}, backing off`);
          await new Promise(r => setTimeout(r, RATE_LIMIT_BACKOFF_MS));
          // Don't advance pageIdx — retry this batch
        } else {
          // Non-rate-limit error — fall back to single-page for entire batch
          console.log(`  [${label}] Batch failed (${msg.substring(0, 80)}), retrying as single pages`);
          consecutiveErrors++;
          consecutiveBatchFailures++;
          for (const page of batch) {
            try {
              const singleResult = await translatePageGuarded(db, page, book, prevTranslation);
              prevTranslation = singleResult.text;
              const write = await writePageTranslation(db, page, singleResult.text, book, singleResult.promptRef, singleResult.call, singleResult.cut);
              if (write.written) translated++;
              globalCounter.count++;
              totalInputTokens += singleResult.inputTokens;
              totalOutputTokens += singleResult.outputTokens;
            } catch (fallbackErr) {
              const errMsg = fallbackErr.message || '';
              console.error(`  [${label}] Fallback page ${page.page_number} failed: ${errMsg.substring(0, 80)}`);
              try {
                // Snapshot prior translation before overwriting with the block marker.
                await saveRevisionBeforeOverwrite(db, page.id, 'translation', job?.id);
                // Replace null translation with {} so sub-fields can be set
                await db.collection('pages').updateOne(
                  { _id: page._id },
                  [{ $set: { translation: { $cond: { if: { $eq: ['$translation', null] }, then: {}, else: '$translation' } } } }]
                );
                if (errMsg.includes('RECITATION')) {
                  await db.collection('pages').updateOne(
                    { _id: page._id },
                    { $set: { 'translation.recitation_blocked': true, 'translation.recitation_at': new Date(), 'translation.safety_reason': errMsg.substring(0, 200), 'translation.data': '[This page could not be translated due to content recitation restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                  );
                  console.log(`  [${label}] Page ${page.page_number} marked as RECITATION-blocked (will skip on future runs)`);
                } else if (errMsg.includes('PROHIBITED') || errMsg.includes('SAFETY') || errMsg.includes('safety')) {
                  await db.collection('pages').updateOne(
                    { _id: page._id },
                    { $set: { 'translation.safety_blocked': true, 'translation.safety_blocked_at': new Date(), 'translation.safety_reason': errMsg.substring(0, 200), 'translation.data': '[This page could not be translated due to content safety restrictions.]', 'translation.language': 'English', 'translation.source': 'skip', 'translation.updated_at': new Date() }, $unset: CLEAR_STALE_UNSET }
                  );
                  console.log(`  [${label}] Page ${page.page_number} marked as SAFETY-blocked (will skip on future runs)`);
                }
              } catch (markErr) {
                console.error(`  [${label}] Failed to mark page ${page.page_number} as blocked: ${markErr.message}`);
              }
              failed++;
            }
          }
          pageIdx += batch.length;
        }
      }
    }

    // Update job progress every 10 pages
    if (translated % 10 === 0 && translated > 0) {
      await db.collection('jobs').updateOne(
        { id: job.id },
        { $set: { 'progress.completed': job.progress.completed + translated, updated_at: new Date() } },
      );
    }
  }

  // Final job progress update
  const newCompleted = job.progress.completed + translated;
  const newFailed = (job.progress.failed || 0) + failed;
  // Health-blocked pages in the job's scope (refused before the call or after it) are the third
  // counter: without it a job of refusals reads `completed 0/0, 0 failed` (#5108).
  const blocked = await healthBlockedResidue(db, { bookId: book.id, pageIds: job.config?.page_ids });
  const { isComplete, status } = translateJobOutcome({ total: job.progress.total, completed: newCompleted, failed: newFailed, skipped: blocked.length });
  if (blocked.length > 0) console.log(`  [${label}] HEALTH-BLOCKED, not translated: ${nameBlockedPages(blocked)} (#5108)`);

  await db.collection('jobs').updateOne(
    { id: job.id },
    {
      $set: {
        'progress.completed': newCompleted,
        'progress.failed': newFailed,
        ...blockedJobFields(blocked),
        status,
        updated_at: new Date(),
        ...(isComplete && { completed_at: new Date() }),
      },
    },
  );

  // If complete, advance pipeline and sync page counts
  if (isComplete) {
    // Count actual translated + blank pages from source of truth.
    // page_number > 0 excludes hidden/deduped trailing pages so this rollup
    // doesn't re-inflate pages_count after Phase 1.97 decremented it.
    const [countAgg] = await db.collection('pages').aggregate([
      { $match: { book_id: book.id, ...VISIBLE_PAGE_MATCH } },
      { $group: {
        _id: null,
        total: { $sum: 1 },
        with_translation: { $sum: { $cond: [{ $and: [{ $ne: ['$translation.data', null] }, { $ne: ['$translation.data', ''] }, { $ifNull: ['$translation.data', false] }] }, 1, 0] } },
        with_ocr: { $sum: { $cond: [{ $and: [{ $ne: ['$ocr.data', null] }, { $ne: ['$ocr.data', ''] }, { $ifNull: ['$ocr.data', false] }] }, 1, 0] } },
        blank: { $sum: { $cond: [{ $eq: ['$page_type', 'blank'] }, 1, 0] } },
      }}
    ]).toArray();

    const bookUpdate = {
      'pipeline_auto.status': 'translate_complete',
      updated_at: new Date(),
      last_translation_at: new Date(),
    };
    if (countAgg) {
      bookUpdate.pages_count = countAgg.total;
      bookUpdate.pages_translated = countAgg.with_translation;
      bookUpdate.pages_ocr = countAgg.with_ocr;
      bookUpdate.pages_blank = countAgg.blank;
    }

    await db.collection('books').updateOne(
      { id: book.id, ...NOT_HELD },
      { $set: bookUpdate, $unset: { job: '' } },
    );
    console.log(`  [${label}] Complete — ${newCompleted} translated, ${newFailed} failed (synced: ${countAgg?.with_translation}/${countAgg?.total} pages)`);

    // Inline milestone counter updates on the enrichment snapshot
    await updateMilestoneCounters(db, {
      oldTranslated: book.pages_translated || 0,
      newTranslated: countAgg?.with_translation || 0,
      pagesOcr: countAgg?.with_ocr || book.pages_ocr || 0,
      pagesBlank: countAgg?.blank || book.pages_blank || 0,
      label,
      bookId: book.id,
    });

    // Trigger on-demand revalidation so the book page reflects new translations
    revalidateBookPage(book.id).catch(() => {});
  } else {
    // Circuit breaker: park problematic books instead of grinding forever.
    // Triggers: (a) 0 pages on retry, or (b) >50% error rate on retry with many failures.
    const errorRate = (translated + failed) > 0 ? failed / (translated + failed) : 0;
    const isHighErrorRetry = book.last_translation_at && failed >= 10 && errorRate > 0.5;
    if ((translated === 0 && book.last_translation_at) || isHighErrorRetry) {
      const reason = translated === 0
        ? 'Translation made zero progress on consecutive attempts'
        : `High error rate: ${failed} failures / ${translated + failed} attempts (${(errorRate * 100).toFixed(0)}%) across multiple runs`;
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: {
          'pipeline_auto.status': 'needs_attention',
          'pipeline_auto.attention_reason': reason,
          pages_translated: newCompleted,
          updated_at: new Date(),
        }, $unset: { job: '' } },
      );
      await db.collection('jobs').updateOne({ id: job.id }, { $set: { status: 'failed', error: translated === 0 ? 'zero-progress-circuit-breaker' : 'high-error-rate-circuit-breaker', updated_at: new Date() } });
      console.log(`  [${label}] Circuit breaker: ${reason.slice(0, 80)}, marking needs_attention`);
    } else {
      // Park this book — it got its 200-page chunk, let other books go first.
      // Status moves to translate_partial so it's no longer picked up as translate_submitted.
      // NOT_HELD on every status write below: a book held mid-run (scripts/lib/pipeline-hold.mjs,
      // #4790) keeps its hold; the pages already translated this run stay, the status does not move.
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: {
          'pipeline_auto.status': 'translate_partial',
          pages_translated: newCompleted,
          updated_at: new Date(),
          last_translation_at: new Date(),
        }},
      );
      console.log(`  [${label}] Parked — ${translated} this run (${newCompleted}/${job.progress.total} total), moving to translate_partial`);
    }
  }

  return { translated, failed, completed: isComplete ? 1 : 0, inputTokens: totalInputTokens, outputTokens: totalOutputTokens };
}

// ── Milestone counter updates ──
// Inline-update the enrichment snapshot's milestone counters when a book
// crosses the 90% or 100% translation threshold.
// The 2-hourly snapshot recompute resets these to ground truth.
async function updateMilestoneCounters(db, { oldTranslated, newTranslated, pagesOcr, pagesBlank, label, bookId }) {
  const denominator = pagesOcr - pagesBlank;
  if (denominator <= 0) return;

  const threshold90 = Math.floor(denominator * 0.9);
  const threshold100 = denominator;
  const inc = {};

  if (oldTranslated < threshold90 && newTranslated >= threshold90) inc['milestones.over_90_pct'] = 1;
  if (oldTranslated < threshold100 && newTranslated >= threshold100) inc['milestones.fully_translated'] = 1;

  if (Object.keys(inc).length === 0) return;

  try {
    await db.collection('system_config').updateOne({ _id: 'enrichment_snapshot' }, { $inc: inc });
    const crossed = Object.keys(inc).map(k => k.split('.')[1]).join(', ');
    console.log(`  [${label}] Milestone crossed for ${bookId}: ${crossed}`);
  } catch (err) {
    console.error(`  [${label}] Failed to update milestone counters:`, err.message);
  }
}

// ── Language speed tiers ──
// Group languages by translation speed so each batch is homogeneous.
// CJK is ~3x slower per page than Latin-script languages.
// Sorting by tier ensures all 40 slots finish at roughly the same time.
function langSpeedTier(lang) {
  if (!lang) return 1; // unknown → treat as Latin-speed
  const l = lang.toLowerCase();
  // Tier 0: Latin-script (fastest) — Latin, German, French, Italian, Dutch, Spanish, etc.
  if (['latin', 'german', 'french', 'italian', 'dutch', 'spanish', 'portuguese', 'english', 'czech', 'polish', 'swedish', 'danish'].includes(l)) return 0;
  // Tier 1: Greek, Hebrew, Arabic, Syriac, Armenian (medium)
  if (['greek', 'hebrew', 'arabic', 'syriac', 'armenian', 'coptic', 'ethiopic', 'persian'].includes(l)) return 1;
  // Tier 2: CJK (slowest — dense content, more tokens)
  if (['chinese', 'japanese', 'korean', 'tibetan', 'sanskrit', 'tamil', 'thai'].includes(l)) return 2;
  return 1; // default to medium
}

// ── Self-dispatch: create jobs for books that need translation ──
// Eliminates the gap between translate-worker finishing and Phase 4 dispatching new books.
async function selfDispatch(db, limit) {
  // The dial gates SELF-dispatch too (#3826). This function creates new paid
  // work exactly like orchestrator Phase 4 does, and during the 2026-08-08
  // incident it was the only dispatcher actually running — ungated. Every
  // path that turns a book into Gemini calls must ask the budget first.
  // Envelope-lane dispatch (#4540) is honored only via the module-level
  // SCOPE_FILTER set by the main-run gate — if the envelope opened but this
  // call's confinement isn't in place, refuse rather than dispatch unconfined.
  // Self-dispatch creates paid work, so it re-reads the pause itself rather than trusting the
  // read at run start: it is also called mid-run, up to 45 minutes later (#5492).
  const _sdControl = await db.collection('system_config').findOne({ _id: 'processing_control' });
  if (isPaused(_sdControl, 'translate') || !shouldBypassPause(_sdControl)) {
    console.log('[TRANSLATE] self-dispatch: translate step or pipeline paused — dispatching nothing.');
    return [];
  }
  // The standing quality gate (#5826): a NO-GO pauses enrolment of new books; jobs already
  // dispatched keep draining in main().
  if ((await enrolBrake(db, 'translate', { control: _sdControl, log: (m) => console.log(`[TRANSLATE] self-dispatch: ${m}`) })).paused) return [];
  const _sdGate = await budgetAllowsDispatchScoped(db, 'translate-self-dispatch');
  if (!_sdGate.allowed) return [];
  if (_sdGate.envelopeIds && !SCOPE_IDS) {
    console.log('[TRANSLATE] self-dispatch: envelope lane open but no scope confinement active — deferring to the next confined run.');
    return [];
  }

  // TWO LANES (#4681): orchestrator Phase 4 enrols every book below REALTIME_PRIORITY_FLOOR in
  // the chained Batch lane. Self-dispatch takes reader requests only, or it claims the same
  // backlog for realtime at 4× the price (2 books at 22:36Z on 2026-09-30, the night Phase 4
  // flipped). PHASE4_TRANSLATE_LANE=realtime reverts both dispatchers together.
  const LANE_FILTER = phase4Lane({ processing_priority: 0 }) === 'chained'
    ? { processing_priority: { $gte: REALTIME_PRIORITY_FLOOR } }
    : {};
  // A book with an open translate_batch_runs run (either lane) is never taken:
  // its pages are already on their way (#5429).
  const OPEN_RUN_FILTER = notInOpenRun(await openRunBookIds(db));

  // Find fresh books (ocr_complete) — sorted by language speed tier
  // so each batch is homogeneous (all fast or all slow books together).
  const fresh = await db.collection('books').aggregate([
    // Spread guard (#2449): never translate a book that still needs splitting —
    // Phase 3.1 must crop the spreads first, or readers get two-page translations.
    { $match: {
      'pipeline_auto.status': { $in: ['ocr_complete'] },
      $or: [{ needs_splitting: { $ne: true } }, { split_completed: true }],
      ...SCOPE_FILTER,
      ...LANE_FILTER,
      ...OPEN_RUN_FILTER,
    } },
    { $addFields: { _speedTier: { $switch: {
      branches: [
        { case: { $in: ['$language', ['Latin', 'German', 'French', 'Italian', 'Dutch', 'Spanish', 'Portuguese', 'English', 'Czech', 'Polish', 'Swedish', 'Danish']] }, then: 0 },
        { case: { $in: ['$language', ['Chinese', 'Japanese', 'Korean', 'Tibetan', 'Sanskrit', 'Tamil', 'Thai']] }, then: 2 },
      ],
      default: 1,
    }}}},
    // Books with ≥200 pages fill the full 200-page cap and finish together.
    // Small books finish early, leaving idle slots. Dispatch big books first.
    { $addFields: { _bigBook: { $cond: [{ $gte: ['$pages_count', 200] }, 0, 1] } } },
    // processing_priority (#3756) leads: explicit queue weight, higher first
    // (reader requests / sponsorships / curated collections — see
    // memory/pipeline-ops.md "Priority Ordering"). Then first translations
    // above speed tier — clear untranslated backlog first.
    { $sort: { processing_priority: -1, is_first_translation: -1, _speedTier: 1, _bigBook: 1, hidden: 1 } },
    { $project: { id: 1, title: 1, pages_count: 1, language: 1, 'image_source.provider': 1 } },
    { $limit: limit },
  ]).toArray();

  // If no fresh books, only pull >90% translated partials (near-complete cleanup)
  let candidates = fresh;
  if (fresh.length === 0) {
    candidates = await db.collection('books').aggregate([
      { $match: {
        'pipeline_auto.status': 'translate_partial',
        // Spread guard (#2449)
        $or: [{ needs_splitting: { $ne: true } }, { split_completed: true }],
        ...SCOPE_FILTER,
        ...LANE_FILTER,
        ...OPEN_RUN_FILTER,
      } },
      { $addFields: { _denominator: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $ifNull: ['$pages_blank', 0] }] } } },
      { $match: { _denominator: { $gt: 0 }, $expr: { $gte: [{ $divide: ['$pages_translated', '$_denominator'] }, 0] } } },
      // processing_priority + pages_translated must survive the projection for
      // the sort below to see them (#3756).
      { $project: { id: 1, title: 1, pages_count: 1, pages_translated: 1, processing_priority: 1, language: 1, 'image_source.provider': 1 } },
      { $sort: { processing_priority: -1, pages_translated: -1 } }, // explicit priority first, then most-translated — finish fastest
      { $limit: limit },
    ]).toArray();
    if (candidates.length > 0) {
      console.log(`[TRANSLATE] Self-dispatch: no fresh books, re-queuing ${candidates.length} partials (any %)`);
    }
  }

  if (candidates.length === 0) return [];

  const dispatched = [];
  for (const book of candidates) {
    const pages = await db.collection('pages')
      .find({
        book_id: book.id,
        'ocr.data': { $exists: true, $nin: [null, ''] },
        'ocr.unreadable': { $ne: true },
        page_type: { $nin: SKIP_PAGE_TYPES },
      'translation.recitation_blocked': { $ne: true },
      'translation.safety_blocked': { $ne: true },
      'translation.health_blocked': { $exists: false },
        $or: [
          { 'translation.data': { $exists: false } },
          { 'translation.data': null },
          { 'translation.data': '' },
          { $expr: { $lt: ['$translation.updated_at', '$ocr.updated_at'] } },
          { 'translation_stale.reason': { $exists: true } }, // #4927
        ],
      })
      .sort({ page_number: 1 })
      .project({ id: 1 })
      .toArray();

    if (pages.length === 0) {
      // Already fully translated — advance
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: { 'pipeline_auto.status': 'translate_complete', updated_at: new Date() }, $unset: { job: '' } },
      );
      continue;
    }

    const jobId = nanoid(12);
    const label = (book.title || '').substring(0, 50);
    const pageIds = pages.map(p => p.id);

    // #5700: untrusted OCR is not translated until re-read (scripts/lib/ocr-trust-gate.mjs).
    // Checked before the claim, so the book's status is never moved for a refusal.
    const trust = await ocrTrustGate(db, book, { lane: 'translate-worker-self-dispatch' });
    if (!trust.ok) {
      console.log(`[TRANSLATE] Not dispatched (${trust.reason}): ${label}`);
      continue;
    }

    // Atomic claim (#3826): concurrent selfDispatch calls (each finishing book
    // triggers a backfill) all read the same candidates before any of them
    // flipped a status, so one book got 3-4 jobs within seconds — quadruple
    // paid translation of the same pages. Claim the book by compare-and-swap
    // on its status FIRST; only the winner creates a job. A claim that dies
    // before the job insert self-heals: processWithJob rolls a book with a
    // missing job back to ocr_complete.
    const claim = await db.collection('books').updateOne(
      { id: book.id, 'pipeline_auto.status': { $in: ['ocr_complete', 'translate_partial'] } },
      { $set: {
        'pipeline_auto.status': 'translate_submitted',
        'pipeline_auto.last_updated': new Date(),
        'pipeline_auto.translate_job_id': jobId,
        job: { type: 'hetzner-inline', job_id: jobId },
        updated_at: new Date(),
      }},
    );
    if (claim.modifiedCount === 0) {
      console.log(`[TRANSLATE] Skipped duplicate dispatch: ${label} (claimed by a concurrent dispatcher)`);
      continue;
    }

    await db.collection('jobs').insertOne({
      id: jobId,
      type: 'translation',
      book_id: book.id,
      book_title: book.title,
      status: 'pending',
      progress: { total: pageIds.length, completed: 0, failed: 0 },
      config: {
        page_ids: pageIds,
        model: getModelForBook(book),
        language: book.language || 'auto-detect',
      },
      initiated_by: 'translate-worker-self-dispatch',
      created_at: new Date(),
      updated_at: new Date(),
    });

    dispatched.push({ ...book, job: { job_id: jobId } });
    console.log(`[TRANSLATE] Self-dispatched: ${label} — ${pageIds.length} pages (job ${jobId})`);
  }

  return dispatched;
}

// ── Main ──
async function main() {
  const startTime = Date.now();
  const batchLabel = SINGLE_PAGE ? 'single-page' : `batch-${BATCH_SIZE}`;
  console.log(`\n[TRANSLATE] Worker starting (${batchLabel}) — ${new Date().toISOString()}`);

  await client.connect();
  const db = client.db('bookstore');

  // Check pause status — no auto-resume (scheduler owns resume decisions)
  const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
  // The step key, through the one vocabulary (#5492): 'translate', or a legacy alias
  // ('translation', 4, 5). Selective unpause: a configured scope (allow_book_ids/
  // allow_collections) lets scoped books translate while globally paused. The step pause
  // still hard-stops regardless of scope.
  const translationPhasePaused = isPaused(control, 'translate');
  if (translationPhasePaused || !shouldBypassPause(control)) {
    const reason = translationPhasePaused ? 'translate step paused' : 'pipeline paused';
    const pauseAgeMs = control.paused_at ? Date.now() - new Date(control.paused_at).getTime() : Infinity;
    console.log(`[TRANSLATE] ${reason} (${Math.round(pauseAgeMs / 60000)}min ago), exiting`);
    await db.collection('cron_runs').insertOne({
      cron: 'hetzner-translate-worker', timestamp: new Date(),
      duration_ms: Date.now() - startTime, status: 'skipped', failed: false,
      pages_saved: 0, actions: { books_processed: 0, skip_reason: reason },
      errors: [], error_count: 0, summary: `skipped: ${reason}`,
    }).catch(() => {});
    await client.close();
    return;
  }

  // The dial gates the whole RUN, not just selfDispatch (#4436 follow-up).
  // selfDispatch was gated because it creates new work; but main() also picks
  // up books already at translate_submitted/translate_partial and resumes
  // orphaned jobs, and neither asked. On the 2026-08-30 relight that gap was
  // live: 5,011 preview-translate jobs queued before the dial existed drained
  // straight through a $5 ceiling while the guard correctly logged "CEILING
  // REACHED — no new dispatch". Both were true; the ceiling only governed
  // dispatch, and the expensive path was consumption.
  //
  // A queue is stored spend. Anything that turns a queued job into Gemini
  // calls has to ask, or the dial only limits how fast we ENQUEUE money.
  const _gate = await budgetAllowsDispatchScoped(db, 'translate-worker run', { control });
  if (!_gate.allowed) {
    await db.collection('cron_runs').insertOne({
      cron: 'hetzner-translate-worker', timestamp: new Date(),
      duration_ms: Date.now() - startTime, status: 'skipped', failed: false,
      pages_saved: 0, actions: { books_processed: 0, skip_reason: 'daily budget ceiling reached' },
      errors: [], error_count: 0, summary: 'skipped: daily budget ceiling reached',
    }).catch(() => {});
    await client.close();
    return;
  }
  // When globally paused with a scope, confine candidate selection to it
  // (module-level SCOPE_FILTER read by selfDispatch).
  if (control?.paused && hasScope(control)) {
    SCOPE_IDS = [...await resolveScopeBookIds(db, control)];
    SCOPE_SET = new Set(SCOPE_IDS);
    SCOPE_FILTER = { id: { $in: SCOPE_IDS } };
    console.log(`[TRANSLATE] PAUSED globally, scope active — confining to ${SCOPE_IDS.length} allowlisted book(s).`);
  }
  // Scope envelope (#4540): global dial closed but an envelope has room — the
  // run proceeds confined to the envelope books. This governs CONSUMPTION too:
  // a queue is stored spend, so resuming translate_submitted/orphaned work for
  // non-envelope books would spend the global budget the dial just refused.
  if (_gate.envelopeIds) {
    SCOPE_IDS = [..._gate.envelopeIds];
    SCOPE_SET = new Set(SCOPE_IDS);
    SCOPE_FILTER = { id: { $in: SCOPE_IDS } };
    console.log(`[TRANSLATE] Global dial closed, scope envelope open — confining to ${SCOPE_IDS.length} envelope book(s).`);
  }

  // Find books — fresh (0 translated) first, then partials sorted by most remaining pages.
  // Grouping similar workloads per batch minimizes convoy tail waste.
  // Books with <10 pages remaining are auto-completed (overhead not worth it).
  const MIN_REMAINING = 1;
  // last_translation_at must survive the projection: the circuit breaker
  // branches on it, and a projected-away field made both breaker conditions
  // permanently false — zero-progress books re-billed forever, never parked.
  const proj = { id: 1, title: 1, display_title: 1, author: 1, year: 1, published: 1, language: 1, job: 1, image_source: 1, pages_translated: 1, pages_ocr: 1, pages_blank: 1, last_translation_at: 1 };

  // Auto-complete near-zero books — job setup overhead exceeds the work
  const nearZero = await db.collection('books').aggregate([
    { $match: { 'pipeline_auto.status': { $in: ['translate_submitted', 'translate_partial'] }, ...SCOPE_FILTER } },
    { $addFields: { _remaining: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $add: [{ $ifNull: ['$pages_translated', 0] }, { $ifNull: ['$pages_blank', 0] }] }] } } },
    { $match: { _remaining: { $lt: MIN_REMAINING } } },
    { $limit: 100 },
    { $project: { id: 1, _remaining: 1 } },
  ], { maxTimeMS: 10000 }).toArray();

  if (nearZero.length > 0) {
    const ids = nearZero.map(b => b.id);
    await db.collection('books').updateMany(
      { id: { $in: ids }, ...NOT_HELD },
      { $set: { 'pipeline_auto.status': 'translate_complete', updated_at: new Date() }, $unset: { job: '' } },
    );
    await db.collection('jobs').updateMany(
      { book_id: { $in: ids }, type: 'translation', status: { $in: ['pending', 'processing'] } },
      { $set: { status: 'completed', completed_at: new Date(), updated_at: new Date() } },
    );
    console.log(`[TRANSLATE] Auto-completed ${nearZero.length} near-zero books (<${MIN_REMAINING} pages remaining)`);
  }

  // Priority: fresh (untranslated) books first, then any % partials to finish them off.
  // All partials are eligible when no fresh books remain.
  let books = await db.collection('books')
    .find({ 'pipeline_auto.status': 'translate_submitted', $or: [{ pages_translated: 0 }, { pages_translated: { $exists: false } }], ...SCOPE_FILTER })
    .project(proj).limit(CONCURRENCY).toArray();

  // Only allow any % translated partials to fill remaining slots
  if (books.length < CONCURRENCY) {
    const needed = CONCURRENCY - books.length;
    const freshIds = new Set(books.map(b => b.id));
    const nearComplete = await db.collection('books').aggregate([
      { $match: { 'pipeline_auto.status': { $in: ['translate_submitted', 'translate_partial'] }, pages_translated: { $gt: 0 }, ...SCOPE_FILTER } },
      { $addFields: {
        _denominator: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $ifNull: ['$pages_blank', 0] }] },
        _remaining: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $add: [{ $ifNull: ['$pages_translated', 0] }, { $ifNull: ['$pages_blank', 0] }] }] },
      }},
      { $match: { _denominator: { $gt: 0 }, _remaining: { $gte: MIN_REMAINING } } },
      { $sort: { _remaining: 1 } }, // least remaining first — finish them fast
      { $limit: needed },
      { $project: proj },
    ]).toArray();
    books = [...books, ...nearComplete.filter(b => !freshIds.has(b.id))];
    if (nearComplete.length > 0) {
      console.log(`[TRANSLATE] Added ${nearComplete.length} partials (any %) to fill slots`);
    }
  }

  // Resume orphaned jobs: books with pending/processing translation jobs but not found by status queries above.
  // This catches jobs created by a previous selfDispatch that parked before finishing.
  if (books.length < CONCURRENCY) {
    const bookIds = new Set(books.map(b => b.id));
    const orphanJobs = await db.collection('jobs').find({
      type: 'translation', status: { $in: ['pending', 'processing'] },
      book_id: { $nin: [...bookIds] },
    }).sort({ created_at: 1 }).limit(CONCURRENCY - books.length).project({ book_id: 1 }).toArray();
    if (orphanJobs.length > 0) {
      // Exclude books that are already translated or past translation
      const DONE_STATUSES = ['needs_attention', 'complete', 'failed', 'translate_complete', 'summarizing', 'summary_indexed', 'chapters', 'chapters_complete'];
      const orphanBookIds = orphanJobs.map(j => j.book_id);
      const orphanBooks = await db.collection('books')
        .find({ id: { $in: SCOPE_SET ? orphanBookIds.filter(i => SCOPE_SET.has(i)) : orphanBookIds }, 'pipeline_auto.status': { $nin: DONE_STATUSES } })
        .project(proj).toArray();
      const resumedIds = new Set(orphanBooks.map(b => b.id));
      books = [...books, ...orphanBooks.filter(b => !bookIds.has(b.id))].slice(0, CONCURRENCY);
      if (orphanBooks.length > 0) {
        console.log(`[TRANSLATE] Resumed ${orphanBooks.length} books with orphaned jobs`);
      }
      // Cancel orphan jobs for books that are already done (prevents infinite re-link loop)
      const staleOrphanIds = orphanBookIds.filter(id => !resumedIds.has(id));
      if (staleOrphanIds.length > 0) {
        const cancelled = await db.collection('jobs').updateMany(
          { type: 'translation', status: { $in: ['pending', 'processing'] }, book_id: { $in: staleOrphanIds } },
          { $set: { status: 'cancelled', cancelled_at: new Date(), cancel_reason: 'orphan-book-already-done' } },
        );
        if (cancelled.modifiedCount > 0) {
          console.log(`[TRANSLATE] Cancelled ${cancelled.modifiedCount} orphan jobs for already-done books`);
        }
      }
    }
  }

  // Self-dispatch: fill remaining slots with fresh books (ocr_complete).
  if (books.length < CONCURRENCY) {
    const needed = CONCURRENCY - books.length;
    const dispatched = await selfDispatch(db, needed);
    if (dispatched.length > 0) {
      console.log(`[TRANSLATE] Self-dispatched ${dispatched.length} fresh books (had ${books.length} slots used)`);
      const newBooks = await db.collection('books')
        .find({ 'pipeline_auto.status': 'translate_submitted', id: { $in: dispatched.map(b => b.id) } })
        .project(proj).toArray();
      books = [...books, ...newBooks].slice(0, CONCURRENCY);
    }
  }

  if (books.length === 0) {
    console.log('[TRANSLATE] No books to translate');
    await db.collection('cron_runs').insertOne({
      cron: 'hetzner-translate-worker', timestamp: new Date(),
      duration_ms: Date.now() - startTime, status: 'idle', failed: false,
      pages_saved: 0, actions: { books_processed: 0 }, errors: [], error_count: 0,
      summary: 'idle',
    }).catch(() => {});
    await client.close();
    return;
  }

  // ── Time-boxed work queue with slot backfill ──
  // Instead of Promise.all(15 books) that waits for the slowest, run a pool
  // that refills slots as books finish. Deadline prevents runaway runs.
  const RUN_DEADLINE_MS = 45 * 60 * 1000; // 45 minutes — big books need time to finish
  const deadline = startTime + RUN_DEADLINE_MS;
  const globalCounter = { count: 0 };
  const results = [];
  const processedIds = new Set();
  let booksProcessed = 0;

  // Resolve a book's job, then process it. Returns result object.
  async function processWithJob(book) {
    const zero = { translated: 0, failed: 0, completed: 0, inputTokens: 0, outputTokens: 0 };
    let jobId = book.job?.job_id;
    // Track for graceful shutdown cleanup
    activeBooks.set(book.id, jobId || null);
    if (!jobId) {
      const orphanJob = await db.collection('jobs').findOne(
        { book_id: book.id, type: 'translation', status: { $in: ['pending', 'processing'] } },
        { sort: { created_at: -1 } },
      );
      if (orphanJob) {
        jobId = orphanJob.id || orphanJob._id.toString();
        await db.collection('books').updateOne(
          { id: book.id },
          { $set: { job: { job_id: jobId, type: 'translation' }, updated_at: new Date() } },
        );
        console.log(`  [${(book.title || '').substring(0, 40)}] Re-linked orphan job ${jobId}`);
      } else {
        console.log(`  [${(book.title || '').substring(0, 40)}] No job found, rolling back to ocr_complete`);
        // NOT_HELD: a rollback must never lift a pipeline hold (scripts/lib/pipeline-hold.mjs, #4790).
        await db.collection('books').updateOne(
          { id: book.id, ...NOT_HELD },
          { $set: { 'pipeline_auto.status': 'ocr_complete', updated_at: new Date() }, $unset: { job: '' } },
        );
        return zero;
      }
    }
    const job = await db.collection('jobs').findOne({ id: jobId });
    if (!job || job.status === 'cancelled' || job.status === 'failed') {
      console.log(`  [${(book.title || '').substring(0, 40)}] Job ${jobId} is ${job?.status || 'missing'}, resetting`);
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: { 'pipeline_auto.status': 'ocr_complete', updated_at: new Date() }, $unset: { job: '' } },
      );
      return zero;
    }
    // #7075: only Flash-Lite may run on the paid API. The job is cancelled with the reason recorded and the book goes
    // back to ocr_complete (still owed); it waits for the CLI lane, never falls back to another paid model.
    const notOnApi = translateModelRefusal(getModelForBook(book));
    if (notOnApi) {
      console.log(`  [${(book.title || '').substring(0, 40)}] Job ${jobId} cancelled: ${notOnApi.error}`);
      await db.collection('jobs').updateOne({ id: jobId }, { $set: { status: 'cancelled', cancelled_at: new Date(), cancel_reason: `${notOnApi.error}: ${notOnApi.message}`, updated_at: new Date() } });
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: { 'pipeline_auto.status': 'ocr_complete', updated_at: new Date() }, $unset: { job: '' } },
      );
      return zero;
    }
    // #5700: THE consumer-side check. Every job-creating script and route ends here, so a
    // creator this gate was never wired into still cannot get a gated book translated. The job
    // is cancelled with the reason and the book goes back to ocr_complete (still owed, never
    // "translated"); nothing already written is touched.
    const trust = await ocrTrustGate(db, book, { lane: `translate-worker (${job.initiated_by || 'job'})` });
    if (!trust.ok) {
      console.log(`  [${(book.title || '').substring(0, 40)}] Job ${jobId} cancelled: ${trust.reason}`);
      await db.collection('jobs').updateOne({ id: jobId }, { $set: { status: 'cancelled', cancelled_at: new Date(), cancel_reason: trust.reason, updated_at: new Date() } });
      await db.collection('books').updateOne(
        { id: book.id, ...NOT_HELD },
        { $set: { 'pipeline_auto.status': 'ocr_complete', updated_at: new Date() }, $unset: { job: '' } },
      );
      return zero;
    }
    return processBook(db, book, job, globalCounter, deadline);
  }

  // Fetch more books for the queue (excluding already processed)
  async function fetchMoreBooks(limit) {
    // Backfill is the drain: a pause set mid-run stops it taking more books (#5492).
    if (await translatePausedMidRun(db)) return [];
    const excludeIds = [...processedIds];
    const excludeSet = new Set(excludeIds);
    const fresh = await db.collection('books')
      .find({ 'pipeline_auto.status': 'translate_submitted', id: SCOPE_IDS ? { $in: SCOPE_IDS.filter(i => !excludeSet.has(i)) } : { $nin: excludeIds } })
      .project(proj).limit(limit).toArray();
    // Only backfill with any % translated partials
    if (fresh.length < limit) {
      const partial = await db.collection('books').aggregate([
        { $match: { 'pipeline_auto.status': { $in: ['translate_submitted', 'translate_partial'] }, pages_translated: { $gt: 0 }, ...(SCOPE_IDS ? { id: { $in: SCOPE_IDS.filter(i => !excludeSet.has(i) && !fresh.some(b => b.id === i)) } } : { id: { $nin: [...excludeIds, ...fresh.map(b => b.id)] } }) } },
        { $addFields: {
          _denominator: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $ifNull: ['$pages_blank', 0] }] },
          _remaining: { $subtract: [{ $ifNull: ['$pages_ocr', 0] }, { $add: [{ $ifNull: ['$pages_translated', 0] }, { $ifNull: ['$pages_blank', 0] }] }] },
        }},
        { $match: { _denominator: { $gt: 0 }, $expr: { $gte: [{ $divide: ['$pages_translated', '$_denominator'] }, 0] }, _remaining: { $gte: MIN_REMAINING } } },
        { $sort: { _remaining: 1 } },
        { $limit: limit - fresh.length },
        { $project: proj },
      ], { maxTimeMS: 10000 }).toArray();
      fresh.push(...partial);
    }
    // Also try self-dispatch if we still have room
    if (fresh.length < limit) {
      const dispatched = await selfDispatch(db, limit - fresh.length);
      if (dispatched.length > 0) {
        const newBooks = await db.collection('books')
          .find({ 'pipeline_auto.status': 'translate_submitted', id: { $in: dispatched.map(b => b.id) } })
          .project(proj).toArray();
        fresh.push(...newBooks);
        if (newBooks.length > 0) console.log(`[TRANSLATE] Self-dispatched ${newBooks.length} fresh books mid-run`);
      }
    }
    return fresh;
  }

  console.log(`[TRANSLATE] Starting pool (concurrency: ${CONCURRENCY}, deadline: ${Math.round(RUN_DEADLINE_MS/60000)}min, ${batchLabel})`);

  // Seed the queue with initial books, sorted by speed tier (fast/batch-able first)
  // This ensures Latin-script books (batch-5, ~5x faster) fill slots before manuscripts
  const queue = [...books].sort((a, b) => langSpeedTier(a.language) - langSpeedTier(b.language));
  books.forEach(b => processedIds.add(b.id));
  let activeSlots = 0;

  // Process books through a concurrency-limited pool with backfill
  await new Promise((resolvePool) => {
    function tryStartNext() {
      // Check deadline and page cap
      if (Date.now() > deadline || globalCounter.count >= PAGES_PER_RUN) {
        if (activeSlots === 0) resolvePool();
        return;
      }

      while (activeSlots < CONCURRENCY && queue.length > 0) {
        const book = queue.shift();
        activeSlots++;
        booksProcessed++;

        processWithJob(book).then(result => {
          activeSlots--;
          activeBooks.delete(book.id);
          results.push(result);

          // If queue is getting low, fetch more
          if (queue.length < 3 && Date.now() < deadline && globalCounter.count < PAGES_PER_RUN) {
            fetchMoreBooks(CONCURRENCY).then(more => {
              const newBooks = more.filter(b => !processedIds.has(b.id));
              // Sort fast books first so they fill freed slots before slow manuscripts
              newBooks.sort((a, b) => langSpeedTier(a.language) - langSpeedTier(b.language));
              newBooks.forEach(b => { processedIds.add(b.id); queue.push(b); });
              if (newBooks.length > 0) console.log(`[TRANSLATE] Backfilled ${newBooks.length} books (queue: ${queue.length})`);
              tryStartNext();
            }).catch(() => tryStartNext());
          } else {
            tryStartNext();
          }
        }).catch(err => {
          activeSlots--;
          activeBooks.delete(book.id);
          console.error(`[TRANSLATE] processWithJob error: ${err.message}`);
          results.push({ translated: 0, failed: 0, completed: 0, inputTokens: 0, outputTokens: 0 });
          tryStartNext();
        });
      }

      // No more books and nothing active — done
      if (activeSlots === 0 && queue.length === 0) {
        // Try one more fetch before giving up
        if (Date.now() < deadline && globalCounter.count < PAGES_PER_RUN) {
          fetchMoreBooks(CONCURRENCY).then(more => {
            const newBooks = more.filter(b => !processedIds.has(b.id));
            newBooks.forEach(b => { processedIds.add(b.id); queue.push(b); });
            if (newBooks.length > 0) {
              console.log(`[TRANSLATE] Refilled ${newBooks.length} books after queue empty`);
              tryStartNext();
            } else {
              resolvePool(); // truly done
            }
          }).catch(() => resolvePool());
        } else {
          resolvePool();
        }
      }
    }

    tryStartNext();
  });

  const totalTranslated = results.reduce((s, r) => s + r.translated, 0);
  const totalFailed = results.reduce((s, r) => s + r.failed, 0);
  const totalCompleted = results.reduce((s, r) => s + r.completed, 0);
  const totalInputTokens = results.reduce((s, r) => s + r.inputTokens, 0);
  const totalOutputTokens = results.reduce((s, r) => s + r.outputTokens, 0);
  const totalCost = calculateCost(totalInputTokens, totalOutputTokens);
  const durationMs = Date.now() - startTime;
  const elapsed = (durationMs / 1000).toFixed(1);
  const rate = durationMs > 0 ? Math.round(totalTranslated / (durationMs / 3600000)) : 0;

  const hitDeadline = Date.now() >= deadline;
  const pagesPerMin = durationMs > 0 ? (totalTranslated / (durationMs / 60000)).toFixed(1) : 0;
  console.log(`[TRANSLATE] Done (${batchLabel}) — ${totalTranslated}p ${booksProcessed}b ${totalCompleted} completed, ${elapsed}s, ${pagesPerMin}p/min ~${rate}/hr, $${totalCost.toFixed(3)}${hitDeadline ? ' [deadline]' : ''}`);

  // Log to cron_runs for analytics Pipeline tab
  try {
    await db.collection('cron_runs').insertOne({
      cron: 'hetzner-translate-worker',
      timestamp: new Date(),
      duration_ms: durationMs,
      status: totalFailed > 0 ? 'completed_with_errors' : 'success',
      failed: totalFailed > 0,
      pages_saved: totalTranslated,
      actions: {
        books_processed: booksProcessed,
        pages_translated: totalTranslated,
        pages_failed: totalFailed,
        books_completed: totalCompleted,
        input_tokens: totalInputTokens,
        output_tokens: totalOutputTokens,
        cost_usd: totalCost,
        rate_per_hour: rate,
        pages_refused_pre_gate: Object.values(preGateRefusals).reduce((a, n) => a + n, 0),
        pre_gate_refusals: preGateRefusals,
      },
      errors: [],
      error_count: totalFailed,
      batch_size: SINGLE_PAGE ? 1 : BATCH_SIZE,
      summary: `T:${totalTranslated}p ${booksProcessed}b(${totalCompleted}done) ${pagesPerMin}p/min $${totalCost.toFixed(2)} ~${rate}/hr${hitDeadline ? ' [deadline]' : ''}`,
    });
  } catch (logErr) {
    console.error('[TRANSLATE] Failed to log cron_run:', logErr.message);
  }

  await client.close();
}

main().catch(async (err) => {
  console.error('[TRANSLATE] Fatal:', err);
  await cleanupAndExit(`Fatal error: ${err.message}`);
});
