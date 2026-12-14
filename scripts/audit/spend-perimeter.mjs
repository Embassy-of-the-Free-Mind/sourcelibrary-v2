#!/usr/bin/env node
/**
 * spend-perimeter — does every unattended Gemini spender ask the dial?
 *
 * WHY THIS EXISTS. The daily budget (`processing_control.daily_budget_usd`)
 * has failed twice, each time for a different reason, and the second reason is
 * the one nobody looks for:
 *
 *   1. INCOMPLETE METER (#3826). The guard summed Mongo `gemini_usage` while
 *      the logger wrote to Supabase. It read $9.00 on a day that billed ~$2.3K
 *      against a $15 dial. Fixed in #3835 — `spend-guard.mjs` now sums BOTH
 *      stores and fails closed on an unreadable one.
 *
 *   2. INCOMPLETE PERIMETER (this script). A meter can be perfect and the
 *      ceiling still leak, because a path that never calls the gate is never
 *      stopped by it. Measured 2026-08-31: four of the orchestrator's seven
 *      spending phases — 1.25 split confirm, 1.5 preview OCR, 1.6 metadata
 *      classification, 3.7 transliteration, 8 image extraction — called Gemini
 *      without ever asking. Phase 1.5 runs every two minutes on the Hetzner
 *      crontab, so the phase that ran most often was outside the ceiling.
 *      Separately, import-time preview OCR spent ~$392 in four days straight
 *      through a *pause* (#4432).
 *
 * A dial you cannot trust is worse than no dial: it converts "I set a limit"
 * into "I believe there is a limit."
 *
 * WHAT IT CHECKS.
 *   A. Every `shouldRun(N)` phase in the orchestrator that reaches a Gemini
 *      call is guarded by `budgetAllowsDispatch`.
 *   B. Every unattended entry point (Hetzner crontab + vercel.json crons) is
 *      CLASSIFIED below. An unclassified one fails the audit — that is the
 *      drift check, and it is the point. A new cron that spends must be an
 *      explicit decision, not a silent addition.
 *   D. THE PAUSE (#5492). Every unattended spender names the pause key it
 *      obeys (`pauseKey`, a word from scripts/lib/pause.mjs), and the functions
 *      on its spending PATH (`pausePath`) call `isPaused(…, '<key>')` — directly,
 *      or through a named brake (BRAKES) that is itself verified to. Every
 *      orchestrator phase that spends is governed by a key through `shouldRun`,
 *      and an OR-condition that would carry a block past its key's pause must
 *      ask for the key itself. Until #5492 the pause had two vocabularies that
 *      did not overlap: `'ocr'` paused nothing, `2` paused one orchestrator
 *      phase and no worker, and the chained batch lane read no pause at all.
 *   E. THE VOCABULARY. Every pause key has at least one reader, and no doc
 *      (pipeline-phases.md, the system map) or the emergency-stop route names a
 *      `paused_phases` entry that no lane reads — a brake keyed by a word no
 *      worker reads is not a brake (spend-controls.md, failure mode 5).
 *   F. THE R2 STORAGE CEILING (v3#62, v3#178). Storage is a standing cost the dial does
 *      not meter: R2 grew about 6 TB in ten days in November 2026. Every bulk writer of
 *      page images in R2_CEILING_WRITERS calls `checkR2Ceiling` on its write path, and
 *      every script that imports the helper is on that list.
 *
 * WHAT IT DOES NOT CHECK. Traffic-driven Vercel routes (chat, ask, explain,
 * identify, ai-expand, transliterate…) are outside the dial by construction:
 * the guard is a Node ESM module reading Mongo on a long-lived worker, and no
 * live route in src/ consults `processing_control` at all. Their spend scales
 * with visitors and bots, not with the pipeline. That is a real hole and it is
 * named in NOT_GATED_BY_DESIGN below rather than left implicit.
 *
 * Usage:
 *   node scripts/audit/spend-perimeter.mjs          # human report
 *   node scripts/audit/spend-perimeter.mjs --ci     # exit 1 on any finding
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PAUSE_KEYS, PHASE_PAUSE_KEY, classifyPauseEntry } from '../lib/pause.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CI = process.argv.includes('--ci');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * Unattended entry points, and why each is or is not inside the dial.
 * `spends` = makes Gemini calls (directly or through a lib that does).
 */
const UNATTENDED = [
  // ── Hetzner crontab ──
  { match: 'ia-ocr-nightly.mjs', spends: false, gated: false,
    note: 'copies the Internet Archive\'s own OCR text into empty pages through ia-ocr-ingest gates; archive.org only, no model call (#4763)' },
  { match: 'public-mirror.sh', spends: false, gated: false,
    note: 'clones v3, rsyncs, pushes the code to the public v2 repo; no model call, no paid API (v3#1)' },
  { match: 'climits check', spends: false, gated: false,
    note: 'reads the four Claude accounts\' usage meters (subscription quota, no paid API) (#6360)' },
  { match: 'subscription-meter-log.mjs', spends: false, gated: false,
    note: 'reads the Claude meter file and each agy pool\'s /quota (subscription quota reads, no generation, no paid API) into a history file (#1488)' },
  { match: 'subscription-waste-report.mjs', spends: false, gated: false,
    note: 'reads the meter history file, writes one ops_reports doc; no model call (#1488)' },
  { match: 'embed-frame-height.mjs', spends: false, gated: false,
    note: 'loads a few partner book pages in a local headless browser, pushes ntfy on a failure; no model call (#8054)' },
  { match: 'edge-crawl-alert.mjs', spends: false, gated: false,
    note: 'reads Cloudflare GraphQL analytics (free) and pushes ntfy; no model call (#6398)' },
  { match: 'edge-stops-daily.mjs', spends: false, gated: false,
    note: 'reads Cloudflare GraphQL firewall events (free) into analytics_edge_daily; no model call (#7585)' },
  { match: 'edge-traffic-log.mjs', spends: false, gated: false,
    note: 'reads Cloudflare GraphQL request analytics (free) into analytics_edge_log; no model call (v3 #763)' },
  { match: 'edge-cache-daily.mjs', spends: false, gated: false,
    note: 'reads Cloudflare GraphQL request analytics and the Worker Analytics Engine (free) into ops_reports edge-cache-<day>, pushes ntfy on a drop; no model call (v3 #1051)' },
  { match: 'attack-canary.mjs', spends: false, gated: false,
    note: '~24 plain HTTP requests a week to our own hosts, pushes ntfy on change; no model call (#4476)' },
  { match: 'bot-scorecard.mjs', spends: false, gated: false,
    note: 'weekly; reads Cloudflare GraphQL request analytics (free), Mongo and one GitHub comment, posts one GitHub comment; no model call, no writes to Mongo (v3 #1700)' },
  { match: 'watch-stage.sh', spends: false, gated: false,
    note: 'daily until 2026-12-16; ~40 plain HTTP requests to images.sourcelibrary.org (probe.sh), one GitHub comment on v3 #1977; no model call, no keys (#1977)' },
  { match: 'social-desk.ts', spends: false, gated: false,
    note: 'daily snapshot for /analytics/social: reads analytics_pageviews, analytics_events, users, volunteers; writes one ops_reports row; no model call (#1225)' },
  { match: 'agy-wal-checkpoint.py', spends: false, gated: false,
    note: 'SQLite WAL checkpoint on the Gemini CLI\'s local db; no model call (#6223)' },
  { match: 'atlas-egress-meter.sh', spends: false, gated: false,
    note: 'nftables byte counter on traffic from Atlas, read daily, ntfy over 40 GB/box/day; no model call, no Mongo query (#5189)' },
  { match: 'disk-steward.sh', spends: false, gated: false,
    note: 'reaps merged worktrees, trims the HF cache, archives idle job folders to R2 (private bucket, $0.015/GB-month, approved ~$3-5/month) while a disk is above 75%, removes agy .tmp leftovers; no model call (#6223)' },
  { match: 'cli-translate-lane.mjs', spends: false, gated: false,
    note: 'drains books held for the CLI translation lane: Opus through claude -p and 3.8 Flash through agy -p, both on the box\'s subscriptions; no paid API; skips at >= 70% of the Claude account\'s week, 95% in its last 24 h (#7075)' },
  { match: 'siku-translate-lane.mjs', spends: false, gated: false,
    note: 'translates the held Siku cohort (books stay held): 3.8 Flash low through agy -p, Opus spot checks through claude -p, both on the box\'s subscriptions; no paid API; runs only above a per-pool weekly floor from agy /quota (#5600)' },
  { match: 'cli-ocr-lane.mjs', spends: true, gated: true,
    note: 'its agy modes read on the box\'s subscription (no paid API; #7089); `armc --corrector=flash-lite-batch|api` (the euro GPU-draft lanes, v3 #1962) corrects drafts with paid gemini-3.1-flash-lite, asking the ocr pause and budgetAllowsDispatchScoped (lane-wide envelope, label cli-ocr-lane:armc-flash-lite) before every chunk it submits or applies; batches priced at submit',
    pauseKey: 'ocr', pausePath: [{ file: 'scripts/batch/cli-ocr-lane.mjs', fn: 'armcRun' }] },
  { match: 'box.sh push-limits', spends: false, gated: false,
    note: 'copies the climits meter file to the other job boxes over the mesh; no model call (#6360)' },
  { match: 'pipeline-orchestrator.mjs', spends: true, gated: true,
    note: 'per-phase budgetAllowsDispatch; verified structurally by check A' },
  { match: 'translate-worker.mjs', spends: true, gated: true,
    note: 'whole run gated in main(), not just selfDispatch — see check C',
    mainGate: 'scripts/workers/translate-worker.mjs',
    // Drain (main, and processBook mid-run — a run lasts 45 min) and self-dispatch.
    pauseKey: 'translate',
    pausePath: [
      { file: 'scripts/workers/translate-worker.mjs', fn: 'main' },
      { file: 'scripts/workers/translate-worker.mjs', fn: 'selfDispatch' },
      { file: 'scripts/workers/translate-worker.mjs', fn: 'processBook' },
    ] },
  { match: 'translate-batch-worker.mjs', spends: true, gated: true,
    note: 'chained Batch lane (#4681): every round, queued runs included, asks budgetAllowsDispatchScoped at submit (prepareRound)',
    mainGate: 'scripts/workers/translate-batch-worker.mjs',
    // Every submit: the chained lane's shared jobs, the seam lane's translate and repair jobs,
    // and enrolment (stored spend).
    pauseKey: 'translate',
    pausePath: [
      { file: 'scripts/lib/translate-batch-chained.mjs', fn: 'submitRounds' },
      { file: 'scripts/lib/translate-batch-seam.mjs', fn: 'startRun' },
      { file: 'scripts/lib/translate-batch-seam.mjs', fn: 'advanceRun' },
      { file: 'scripts/workers/translate-batch-worker.mjs', fn: 'chained' },
    ] },
  { match: 'enrich-worker.mjs', spends: true, gated: true, note: 'gated (#3855)',
    pauseKey: 'enrich', pausePath: [{ file: 'scripts/workers/enrich-worker.mjs', fn: 'main' }] },
  { match: 'embed-gemini.mjs', spends: true, gated: true, note: 'pause + dial (#3855)',
    // No main(): the gate is a top-level block, and the work follows it.
    pauseKey: 'embeddings', pausePath: [{ file: 'scripts/workers/embed-gemini.mjs', block: '// Pause + dial gate' }] },
  // Spawned by scheduler.mjs, and on crontab.production: not on infrastructure/hetzner-crontab,
  // so check B never matches them, but they spend and the pause must reach them.
  { match: 'image-extract-worker.mjs', spends: true, gated: true, note: 'scheduler-spawned; scoped dial in main()',
    pauseKey: 'images', pausePath: [{ file: 'scripts/workers/image-extract-worker.mjs', fn: 'main' }] },
  { match: 'image-embeddings-cron.mjs', spends: true, gated: true, note: 'crontab.production; pause + scoped dial (#3826)',
    pauseKey: 'embeddings', pausePath: [{ file: 'scripts/workers/image-embeddings-cron.mjs', fn: 'main' }] },
  { match: 'embed-site-pages.mjs', spends: true, gated: true, note: 'dial via budgetAllowsDispatchScoped; daily, hash-diffed, fractions of a cent (#1180, #5945)',
    pauseKey: 'embeddings', pausePath: [{ file: 'scripts/workers/embed-site-pages.mjs', fn: 'main' }] },
  { match: 'batch-collector.mjs', spends: false, gated: false,
    note: 'collects finished batches; writes results, submits nothing' },
  // Free, so outside the dial — but `archive` is a pause key, and a key nothing reads is the
  // failure this audit's check E exists for.
  { match: 'archive-bulk.mjs', spends: false, gated: false, note: 'free archiver (#2616)',
    pauseKey: 'archive', pausePath: [{ file: 'scripts/workers/archive-bulk.mjs', fn: 'main' }] },
  { match: 'archive-ocr.mjs', spends: false, gated: false,
    note: 'free archiver — deliberately not gated (#2616)',
    pauseKey: 'archive', pausePath: [{ file: 'scripts/workers/archive-ocr.mjs', fn: 'main' }] },
  // The nine host lanes (archive-lane.sh) and the hourly cron: the largest R2 writer. Not on
  // infrastructure/hetzner-crontab, so check B never matches it. Until v3#62 it read no pause, so
  // pausing `archive` stopped archive-bulk and none of the lanes, and this list did not show it (v3#178).
  { match: 'archive-acquired.ts', spends: false, gated: false,
    note: 'copies library page images to R2; no model call; R2 storage is its cost (check F)',
    pauseKey: 'archive', pausePath: [{ file: 'scripts/catalog-coverage/archive-acquired.ts', fn: 'main' }] },
  { match: 'sync-worker.mjs', spends: false, gated: false, note: 'Mongo→Supabase sync' },
  { match: 'enrichment-snapshot.mjs', spends: false, gated: false, note: 'reads only' },
  { match: 'suggest-vocabulary-snapshot.mjs', spends: false, gated: false, note: 'reads only' },
  { match: 'allmaps-sync.mjs', spends: false, gated: false,
    note: 'reads annotations.allmaps.org, writes gallery_images.allmaps — no Gemini (#5076)' },
  { match: 'stage-coverage-snapshot.mjs', spends: false, gated: false, note: 'reads only' },
  { match: 'pipeline-health-alert.mjs', spends: false, gated: false, note: 'reads control, alerts' },
  { match: 'status-output-drift.mjs', spends: false, gated: false,
    note: 'read-only counts over books; no model call, no write (#4890)' },
  { match: 'new-translation-leaks.mjs', spends: false, gated: false,
    note: 'read-only neighbour-text check on pages translated in the last 25 h; no model call, no Mongo write (#5026)' },
  { match: 'backfill-printed-page-4291.mjs', spends: false, gated: false,
    note: 'daily refit of pages.printed_page from stored OCR text; Mongo only, no model call (#4291)' },
  { match: 'clip-index-integrity.mjs', spends: false, gated: false,
    note: 'read-only join of clip_embeddings to gallery_images; no model call, no write (#5195)' },
  { match: 'quality-dashboard/build.mjs', spends: false, gated: false,
    note: '/admin/quality daily rebuild + trend history: reads pages/books/ops_reports, writes ops_reports only; no model call (#6429)' },
  { match: 'paid-vs-got.mjs', spends: false, gated: false,
    note: 'daily paid-vs-got ledger: reads usage stores, batch_jobs, pages and the billing export; writes one ops_reports row; no model call (#5499)' },
  { match: 'spend-daily.mjs', spends: false, gated: false,
    note: 'daily spend check: reads ops_reports, usage stores, pages, envelopes, the billing export and RunPod/Scaleway/Vercel billing APIs; writes one ops_reports row, emails on FAIL; no model call (#5743)' },
  { match: 'spend-weekly-brief.md', spends: false, gated: false,
    note: 'weekly cut list: a headless claude job (Claude subscription, no Gemini/API spend) that runs spend-daily.mjs --week and posts one issue comment; changes nothing (#5743)' },
  { match: 'vercel-prod-watch.mjs', spends: false, gated: false,
    note: 'production-deploy watch: reads the Vercel REST API + origin/main; files/closes one GitHub issue, pages ntfy; no model call, no Vercel function invocation (#5708)' },
  { match: 'ntfy-morning-digest.mjs', spends: false, gated: false,
    note: 'morning ntfy digest: reads the ntfy topic history, usage stores, the spend-daily row, decisions.txt, claude-job status and gh; sends one ntfy message; no model call (#6181)' },
  { match: 'model-usage-snapshot.mjs', spends: false, gated: false,
    note: '/about/models counts: checkpointed walk over pages + gallery_images, Supabase count estimates; writes one ops_reports row; no model call (#5601)' },
  { match: 'daily-digest.mjs', spends: false, gated: false,
    note: 'reads both usage stores, logs and gh; sends one Telegram/GitHub message; no model call (#5441)' },
  { match: 'decision-answers-drain.mjs', spends: false, gated: false,
    note: 'decision queue drainer: reads decision_answers, runs safe-merge.sh / gh pr comment for answers Derek gave on /platform/admin/decisions; no model call (#6258)' },
  { match: 'warm-author-pages.mjs', spends: false, gated: false, note: 'HTTP warm' },
  { match: 'prewarm-browse.mjs', spends: false, gated: false, note: 'HTTP warm' },
  { match: 'backfill-cover-cards.mjs', spends: false, gated: false, note: 'sharp resize of R2 cover scans to 500px AVIF + Mongo pointer (#4342), no model calls' },
  { match: 'rebuild-human-read-count-5048.mjs', spends: false, gated: false, note: 'Mongo/Postgres recompute of books.human_read_count (#5048), no model calls' },
  { match: 'catalog-csv-snapshot.mjs', spends: false, gated: false, note: 'reads only' },
  { match: 'build-gallery-subject-index.mjs', spends: false, gated: false,
    note: 'counts over gallery_images, writes one system_config doc; no model call (#4856)' },
  { match: 'cron-caller.mjs', spends: true, gated: false,
    note: 'CALLS VERCEL CRONS — social-post reaches tweet-generator (Gemini). Small and fixed-rate (8/day), but outside the dial.',
    pauseKey: null, pauseWhy: 'outside the pause as it is outside the dial: a Vercel route, and no live src/ route reads processing_control' },
  { match: 'search-probe.mjs', spends: true, gated: false,
    note: 'synthetic search probe (#2049): 10 FIXED queries through /api/search, semantic page and MCP every 15 min; no model call of its own, but a cold Vercel instance embeds each query once (Gemini, ~10 tokens; ≲ $0.01/day). Fixed-rate, outside the dial.',
    pauseKey: null, pauseWhy: 'outside the pause as it is outside the dial: it calls public routes, which read no processing_control' },
  { match: 'speed-probe.mjs', spends: true, gated: false,
    note: 'fixed speed probe (#896): the same book page, reader page, search and MCP get_book every 15 min (crontab.production); no model call of its own, but the fixed search query is embedded once by a cold Vercel instance (~10 tokens). Fixed-rate, outside the dial.',
    pauseKey: null, pauseWhy: 'outside the pause as it is outside the dial: it calls public routes, which read no processing_control' },
  // Non-sourcelibrary lines on the same box.
  { match: 'moltbook', spends: false, gated: false, note: 'not this project' },
  { match: 'oura', spends: false, gated: false, note: 'not this project' },
  { match: 'sl-gitpull', spends: false, gated: false, note: 'git pull' },

  // ── vercel.json crons ──
  { match: '/api/cron/warm', spends: false, gated: false, note: 'cache warm' },
  { match: '/api/cron/collection-health', spends: false, gated: false, note: 'reads only' },
  { match: '/api/cron/sync-bph-sl-book-ids', spends: false, gated: false, note: 'id sync' },
  { match: '/api/cron/sync-catalog-sl-book-ids', spends: false, gated: false, note: 'id sync' },
  { match: '/api/cron/enrich-entities', spends: false, gated: false,
    note: 'Wikidata, not Gemini — verified 2026-08-31' },
  { match: '/api/cron/storage-stats', spends: false, gated: false, note: 'reads only' },
  { match: '/api/cron/dashboard-snapshot', spends: false, gated: false, note: 'reads only' },
  { match: '/api/cron/scheduler-liveness', spends: false, gated: false, note: 'reads cron_runs; pages ntfy/email (v2#4528)' },
];

/** Known-ungated, traffic-driven. Listed so the hole is named, not hidden. */
const NOT_GATED_BY_DESIGN = [
  'src/app/api/books/[id]/chat/route.ts',
  'src/app/api/pages/[id]/ask/route.ts',
  'src/app/api/explain/route.ts',
  'src/app/api/identify/route.ts',
  'src/app/api/search/ai-expand/route.ts',
  'src/app/api/pages/[id]/transliterate/route.ts',
  'src/app/api/pages/[id]/detect-split/route.ts',
  'src/app/api/contribute/process/route.ts',
];

/**
 * Check F: writers that add page-image bytes to R2 in bulk, and where each asks the storage
 * ceiling (`checkR2Ceiling`, scripts/lib/r2-storage-ceiling.mjs, v3#62). `path` names the
 * function (or the top-level block after an anchor comment) on the write path that must call it.
 * A script that imports the helper and is not listed here fails too, so this list stays the
 * register: a writer that later stops asking is caught, not just the ones known today.
 */
const R2_CEILING_LIB = 'scripts/lib/r2-storage-ceiling.mjs';
const R2_CEILING_WRITERS = [
  { file: 'scripts/catalog-coverage/archive-acquired.ts', path: [{ fn: 'main' }],
    note: 'library page images, nine host lanes + hourly cron' },
  { file: 'scripts/workers/archive-bulk.mjs', path: [{ fn: 'main' }],
    note: 'Internet Archive page images from the JP2 zip, every 10 min' },
  { file: 'scripts/maintenance/rearchive-iiif-fullres.mjs', path: [{ fn: 'main' }],
    note: 'full-resolution re-archive sweep' },
  // Asks before the first write (main) and again every few minutes inside the sweep (run).
  { file: 'scripts/maintenance/backfill-display-marks.mjs', path: [{ fn: 'main' }, { fn: 'run' }],
    note: 'display copies with the provenance mark (v3#94)' },
  { file: 'scripts/workers/deepzoom-tile-pages.mjs', path: [{ block: '// The standing R2 storage budget' }],
    note: 'deep-zoom tiles: every tile is a new object (v3#94)' },
];

const findings = [];

// ── Check A: orchestrator phases that spend must be gated ──────────────────
const orch = read('scripts/workers/pipeline-orchestrator.mjs');
const lines = orch.split('\n');

/** Line indices where a phase block opens, with its condition text. */
const phaseOpens = [];
lines.forEach((l, i) => {
  const m = l.match(/^\s*if \((.*shouldRun\([\d.]+\).*)\) \{/);
  if (!m) return;
  // A condition may name several phases (`shouldRun(3.7) || shouldRun(3)`).
  // Label with all of them — taking the first read as "Phase 3" for a block
  // that is really 3.7, which sends a reader to the wrong place.
  const phases = [...m[1].matchAll(/shouldRun\(([\d.]+)\)/g)].map((x) => x[1]);
  phaseOpens.push({ idx: i, cond: m[1], phase: phases.join('/') });
});

// Gemini spend markers inside the orchestrator.
const SPEND_RE = /GEMINI_API_BASE\}\/models\/|submitCrossBookOcrBatches\(|submitOcrDirectly\(|submitImageExtractionBatch\(|submitCrossBookImageBatches\(|transliteratePage\(|dispatchTranslation/;
/**
 * `submitOcrDirectly(db, book, { cliOnly: true })` is the closed-dial Phase 2 pass (#1078): it places the CLI-lane hold
 * or advances a finished book, and returns before every paid path (tests/unit/closed-dial-flow-1078.test.ts asserts the
 * return sits above the first paid call). Such a call is not spend, so it does not make its block a spending phase.
 * Any OTHER spend marker in the same block still does.
 */
const FREE_CALL_RE = /submitOcrDirectly\(\s*db,\s*book,\s*\{\s*cliOnly:\s*true\s*\}\s*\)/g;
const spends = (body) => SPEND_RE.test(body.replace(FREE_CALL_RE, ''));

for (let n = 0; n < phaseOpens.length; n++) {
  const { idx, cond, phase } = phaseOpens[n];
  const end = n + 1 < phaseOpens.length ? phaseOpens[n + 1].idx : lines.length;
  const body = lines.slice(idx, end).join('\n');
  if (!spends(body)) continue;
  // Gated either in the condition, or by a guard variable computed in-body
  // (Phase 1.25 keeps its free screen running and gates only the paid call).
  const gatedInCond = /budgetAllowsDispatch/.test(cond);
  const gatedInBody = /budgetAllowsDispatch/.test(body);
  if (!gatedInCond && !gatedInBody) {
    findings.push({
      kind: 'UNGATED_PHASE',
      what: `orchestrator Phase ${phase} (line ${idx + 1})`,
      why: 'reaches a Gemini call but never calls budgetAllowsDispatch',
    });
  }
}

// ── Check C: a worker's MAIN flow must gate, not merely a helper ───────────
// This check exists because the first version of this audit passed
// translate-worker on the strength of the file mentioning budgetAllowsDispatch
// at all. It did — inside selfDispatch(). Its main() separately picked up
// already-queued work and asked nothing, and on the 2026-08-30 relight that
// drained 5,011 orphaned jobs through a $5 ceiling. Presence of a guard is not
// coverage by it; the absence of a marker is not the absence of a path.
for (const u of UNATTENDED.filter((x) => x.mainGate)) {
  const src = read(u.mainGate);
  const mainIdx = src.search(/async function main\s*\(/);
  if (mainIdx < 0) {
    findings.push({ kind: 'NO_MAIN', what: u.mainGate, why: 'expected an async main() to check' });
    continue;
  }
  if (!/budgetAllowsDispatch/.test(src.slice(mainIdx))) {
    findings.push({
      kind: 'MAIN_UNGATED',
      what: u.mainGate,
      why: 'main() reaches paid work without calling budgetAllowsDispatch — a helper-only gate leaves queued work ungoverned',
    });
  }
}

// ── Check D: the pause reaches every spender's spending path (#5492) ───────
/**
 * Named brakes: helpers a spending path may call instead of `isPaused` itself. Each is
 * verified here to call `isPaused(…, '<key>')`, so a brake that stops asking fails too.
 */
const BRAKES = [
  { file: 'scripts/lib/translate-batch-seam.mjs', fn: 'translateSubmitBrake', key: 'translate' },
  { file: 'scripts/workers/translate-worker.mjs', fn: 'translatePausedMidRun', key: 'translate' },
  // Under a pause the --batch run still collects (already paid) and submits nothing (#5496 B2).
  { file: 'scripts/workers/lib/enrich-batch-lane.mjs', fn: 'enrichPauseMode', key: 'enrich' },
];

/** The body of `function NAME(...) { … }` in a source text, or null. Brace-counted. */
function functionBody(src, name) {
  const m = new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  let i = m.index + m[0].length;
  for (let depth = 1; i < src.length && depth > 0; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') depth--;
  }
  const open = src.indexOf('{', i);
  if (open < 0) return null;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(open, j + 1);
  }
  // The count never closed: a brace inside a string or regex in the body (rearchive-iiif-fullres.mjs
  // main() tests `l.startsWith('{')`). A top-level function still ends at the first `}` in column 0.
  if (m.index === 0 || src[m.index - 1] === '\n') {
    const end = src.indexOf('\n}', open);
    if (end >= 0) return src.slice(open, end + 2);
  }
  return null;
}
/** A top-level `{ … }` block that opens right after an anchor comment (embed-gemini has no main). */
function anchoredBlock(src, anchor) {
  const at = src.indexOf(anchor);
  if (at < 0) return null;
  const end = src.indexOf('\n}\n', at);
  return end < 0 ? null : src.slice(at, end + 2);
}
const asksKey = (body, key) => new RegExp(`isPaused\\([^)]*['"\`]${key}['"\`]\\s*\\)`).test(body);

const verifiedBrakes = new Map(); // fn name → key
for (const b of BRAKES) {
  const body = functionBody(read(b.file), b.fn);
  if (!body) {
    findings.push({ kind: 'BRAKE_MISSING', what: `${b.file} ${b.fn}()`, why: 'listed in BRAKES but not found' });
  } else if (!asksKey(body, b.key)) {
    findings.push({ kind: 'BRAKE_UNKEYED', what: `${b.file} ${b.fn}()`, why: `never calls isPaused(…, '${b.key}')` });
  } else {
    verifiedBrakes.set(b.fn, b.key);
  }
}
const pathAsks = (body, key) =>
  asksKey(body, key) || [...verifiedBrakes].some(([fn, k]) => k === key && new RegExp(`\\b${fn}\\(`).test(body));

for (const u of UNATTENDED.filter((x) => x.spends || x.pauseKey)) {
  if (u.match === 'pipeline-orchestrator.mjs') continue; // per phase, below
  if (u.pauseKey === undefined || (u.pauseKey === null && !u.pauseWhy)) {
    findings.push({ kind: 'NO_PAUSE_KEY', what: u.match, why: 'spends but names no pauseKey (or pauseKey: null with a pauseWhy)' });
    continue;
  }
  if (u.pauseKey === null) continue;
  if (!PAUSE_KEYS.includes(u.pauseKey)) {
    findings.push({ kind: 'UNKNOWN_PAUSE_KEY', what: `${u.match} pauseKey '${u.pauseKey}'`, why: `not in scripts/lib/pause.mjs PAUSE_KEYS (${PAUSE_KEYS.join(', ')})` });
    continue;
  }
  if (!u.pausePath?.length) {
    findings.push({ kind: 'NO_PAUSE_PATH', what: u.match, why: 'names a pauseKey but no pausePath to check it on' });
    continue;
  }
  for (const p of u.pausePath) {
    const src = read(p.file);
    const body = p.fn ? functionBody(src, p.fn) : anchoredBlock(src, p.block);
    const where = `${p.file} ${p.fn ? `${p.fn}()` : `block "${p.block}"`}`;
    if (!body) {
      findings.push({ kind: 'PAUSE_PATH_MISSING', what: where, why: 'the spending path named in pausePath was not found' });
    } else if (!pathAsks(body, u.pauseKey)) {
      findings.push({
        kind: 'PAUSE_UNCHECKED',
        what: where,
        why: `on the spending path of ${u.match}, but never asks isPaused(…, '${u.pauseKey}') — a pause would return success while this keeps spending`,
      });
    }
  }
}

// Orchestrator: shouldRun must consult the key, and every spending phase must have one.
const shouldRunBody = functionBody(orch, 'shouldRun') || '';
if (!/isPaused\(/.test(shouldRunBody) || !/PHASE_PAUSE_KEY/.test(shouldRunBody)) {
  findings.push({ kind: 'SHOULDRUN_UNKEYED', what: 'pipeline-orchestrator.mjs shouldRun()', why: 'does not ask isPaused for the PHASE_PAUSE_KEY of the phase' });
}
for (let n = 0; n < phaseOpens.length; n++) {
  const { idx, cond, phase } = phaseOpens[n];
  const end = n + 1 < phaseOpens.length ? phaseOpens[n + 1].idx : lines.length;
  if (!spends(lines.slice(idx, end).join('\n'))) continue;
  const phases = phase.split('/').map(Number);
  const key = PHASE_PAUSE_KEY[phases[0]];
  if (!key) {
    findings.push({ kind: 'UNKEYED_PHASE', what: `orchestrator Phase ${phase} (line ${idx + 1})`, why: 'spends, but PHASE_PAUSE_KEY in scripts/lib/pause.mjs names no pause key for it' });
    continue;
  }
  // `shouldRun(3.7) || shouldRun(3)`: shouldRun(3) is true under an ocr pause (3 is bookkeeping,
  // no key), so the OR carries the block through. Such a block must ask for its key itself.
  const allKeyed = phases.every((ph) => PHASE_PAUSE_KEY[ph] === key);
  if (!allKeyed && !asksKey(cond, key)) {
    findings.push({
      kind: 'PAUSE_BYPASSED_BY_OR',
      what: `orchestrator Phase ${phase} (line ${idx + 1})`,
      why: `its condition ORs in a phase not governed by '${key}', so a '${key}' pause does not stop it — add isPaused(PAUSE_CONTROL, '${key}') to the condition`,
    });
  }
}

// ── Check E: every key has a reader; no doc or route names a word nobody reads ──
const readers = new Set([
  ...UNATTENDED.map((u) => u.pauseKey).filter(Boolean),
  ...Object.values(PHASE_PAUSE_KEY),
]);
for (const k of PAUSE_KEYS) {
  if (!readers.has(k)) findings.push({ kind: 'KEY_WITH_NO_READER', what: `pause key '${k}'`, why: 'no unattended lane or orchestrator phase reads it — a brake keyed by a word no worker reads' });
}
const VOCAB_SITES = [
  '.claude/docs/pipeline-phases.md',
  '.claude/docs/pipeline.md',
  '.claude/docs/system-map.md',
  'src/app/admin/system-map/SystemMapFlow.tsx',
  'src/app/api/admin/emergency-stop/route.ts',
];
for (const file of VOCAB_SITES) {
  const text = read(file);
  text.split('\n').forEach((line, i) => {
    const at = line.indexOf('paused_phases');
    if (at < 0) return;
    const rest = line.slice(at);
    // Every [...] or (...) list after the field name on its line; quoted words always, bare
    // numbers inside [...] (a JS/JSON array literal).
    for (const m of rest.matchAll(/\[([^\]]*)\]|\(([^)]*)\)/g)) {
      const inside = m[1] ?? m[2];
      const tokens = [...inside.matchAll(/(['"`])([^'"`]*)\1/g)].map((x) => x[2]);
      if (m[1] !== undefined) tokens.push(...[...inside.replace(/(['"`])[^'"`]*\1/g, '').matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?![\w.])/g)].map((x) => Number(x[1])));
      for (const t of tokens) {
        if (classifyPauseEntry(t).kind === 'unknown') {
          findings.push({ kind: 'UNKNOWN_KEY_IN_DOC', what: `${file}:${i + 1} names ${JSON.stringify(t)}`, why: `no lane reads it (valid: ${PAUSE_KEYS.join(', ')}, plus the legacy aliases in scripts/lib/pause.mjs)` });
        }
      }
    }
  });
}
if (!/validatePauseKeys\(/.test(read('src/app/api/admin/emergency-stop/route.ts'))) {
  findings.push({ kind: 'ROUTE_UNVALIDATED', what: 'src/app/api/admin/emergency-stop/route.ts', why: 'writes paused_phases without validatePauseKeys — it would accept a key no worker reads' });
}

// ── Check F: every bulk R2 image writer asks the storage ceiling on its write path (v3#178) ──
for (const w of R2_CEILING_WRITERS) {
  if (!fs.existsSync(path.join(ROOT, w.file))) {
    findings.push({ kind: 'CEILING_WRITER_MISSING', what: w.file, why: 'listed in R2_CEILING_WRITERS but the file does not exist' });
    continue;
  }
  const src = read(w.file);
  for (const p of w.path) {
    const body = p.fn ? functionBody(src, p.fn) : anchoredBlock(src, p.block);
    const where = `${w.file} ${p.fn ? `${p.fn}()` : `block "${p.block}"`}`;
    if (!body) {
      findings.push({ kind: 'CEILING_PATH_MISSING', what: where, why: 'the write path named in R2_CEILING_WRITERS was not found' });
    } else if (!/\bcheckR2Ceiling\(/.test(body)) {
      findings.push({ kind: 'CEILING_UNCHECKED', what: where, why: `on the write path of an R2 image writer (${w.note}), but never calls checkR2Ceiling — it would keep writing past the approved storage total` });
    }
  }
}
// The reverse: a script that imports the helper is a ceiling reader, so it belongs on the list.
const listedWriters = new Set(R2_CEILING_WRITERS.map((w) => w.file));
for (const rel of fs.readdirSync(path.join(ROOT, 'scripts'), { recursive: true })) {
  if (!/\.(mjs|ts|js|cjs)$/.test(rel) || /(^|\/)(node_modules|output)\//.test(rel)) continue;
  const file = path.posix.join('scripts', rel.split(path.sep).join('/'));
  if (file === R2_CEILING_LIB || listedWriters.has(file)) continue;
  // A directory or a dangling symlink can carry a script's name; only a readable file is a script.
  let src;
  try { src = read(file); } catch { continue; }
  if (/from\s+['"][^'"]*r2-storage-ceiling\.mjs['"]/.test(src) && /\bcheckR2Ceiling\b/.test(src)) {
    findings.push({ kind: 'CEILING_READER_UNLISTED', what: file, why: 'imports checkR2Ceiling but is not in R2_CEILING_WRITERS — add it with its write path, so a later edit that drops the call fails here' });
  }
}

// ── Check B: every unattended entry point is classified ────────────────────
const cronLines = read('infrastructure/hetzner-crontab')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

const vercelCrons = (JSON.parse(read('vercel.json')).crons || []).map((c) => c.path);

for (const entry of [...cronLines, ...vercelCrons]) {
  if (!UNATTENDED.some((u) => entry.includes(u.match))) {
    findings.push({
      kind: 'UNCLASSIFIED_SCHEDULE',
      what: entry.slice(0, 110),
      why: 'scheduled but not classified in UNATTENDED — decide if it spends, then add it',
    });
  }
}

// ── Report ─────────────────────────────────────────────────────────────────
const spenders = UNATTENDED.filter((u) => u.spends);
console.log('SPEND PERIMETER\n');
console.log(`Unattended entry points classified : ${UNATTENDED.length}`);
console.log(`  of which spend Gemini            : ${spenders.length}`);
console.log(`  of those, inside the dial        : ${spenders.filter((s) => s.gated).length}`);
console.log('');
const pauseCol = (s) => (s.match === 'pipeline-orchestrator.mjs' ? '[pause:per-phase]' : s.pauseKey ? `[pause:${s.pauseKey}]` : '[pause:NONE]');
for (const s of spenders) {
  console.log(`  ${s.gated ? '[dial]' : '[OPEN]'} ${pauseCol(s).padEnd(18)} ${s.match} — ${s.note}`);
}
console.log('\nPause keys and their readers (scripts/lib/pause.mjs):');
for (const k of PAUSE_KEYS) {
  const lanes = UNATTENDED.filter((u) => u.pauseKey === k).map((u) => u.match);
  const phases = Object.entries(PHASE_PAUSE_KEY).filter(([, v]) => v === k).map(([ph]) => ph);
  console.log(`  ${k.padEnd(11)} ${[...lanes, ...(phases.length ? [`orchestrator phases ${phases.join(', ')}`] : [])].join('; ') || 'NO READER'}`);
}
console.log(`\nR2 image writers that ask the storage ceiling (${R2_CEILING_LIB}):`);
for (const w of R2_CEILING_WRITERS) {
  console.log(`  ${w.file} — ${w.path.map((p) => (p.fn ? `${p.fn}()` : 'top-level block')).join(', ')} — ${w.note}`);
}
console.log(`\nTraffic-driven routes outside the dial by construction: ${NOT_GATED_BY_DESIGN.length}`);
console.log('  (spend scales with visitors and bots; the dial cannot see them)');
for (const r of NOT_GATED_BY_DESIGN) console.log(`  [OPEN] ${r}`);

console.log('');
if (findings.length === 0) {
  console.log('PASS — every spending orchestrator phase asks the dial, every spender asks its pause key on its spending path, every listed R2 image writer asks the storage ceiling, and every schedule is classified.');
} else {
  console.log(`FAIL — ${findings.length} finding(s):\n`);
  for (const f of findings) console.log(`  ${f.kind}: ${f.what}\n    ${f.why}`);
}

process.exit(CI && findings.length ? 1 : 0);
