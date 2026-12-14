// PRIOR ART: the lane table in .claude/docs/pipeline-next-step.md ("The lane table", a hand survey of
// 2026-10-01) — prose, so nothing could test it; scripts/workers/scheduler.mjs WORKERS (what the scheduler
// launches, not what each lane selects or respects); scripts/audit/spend-perimeter.mjs (which call sites
// spend, not which books they may touch). None says, per lane, which step it serves and whether it
// respects a hold, a pause and a budget.
//
// lanes — the registry of every code path that does pipeline work on `books` / `pages` (#5480, step 4 of
// #5469). One descriptor per lane; /admin/pipeline renders it beside the daily step counts, and
// tests/unit/lanes-registry.test.ts fails when:
//   - a script named in any box's crontab snapshot (CRONTAB_SNAPSHOTS: main, gex45, l7a), the scheduler's
//     WORKERS, or vercel.json's crons writes `books` or `pages` (directly or through a local import) and is
//     neither a lane here nor listed in EXEMPT with a reason;
//   - a snapshot runs a program from OUTSIDE the repo that is neither a lane's `cron` line nor OFF_REPO_CRON;
//   - a `quota-share` lane has no meter gate in its files, or can reach a paid model client;
//   - a routing hold or cli engine the routers hand books to has no lane (#7301);
//   - a lane declares a pause key or a marker hold check its files do not contain;
//   - a lane declares `respectsHold: false`, `pause: null` or `budget: 'none'` without a `reason`.
//
// WHY ONE FILE, not `export const LANE` in each worker: the design asked for the latter, but most workers
// run main() on import (so a registry that imports them would start them), and Next.js refuses unknown
// exports from a route.ts. The descriptor lives here; each lane names its files, and the test reads them.
//
// SUBSCRIPTION AND GPU LANES (#7301, R9 of #5469): the agy and `claude -p` lanes, Paddle, the GEX45 queue's
// lanes, Kraken and NDL are registered with a budget, and their page writes are stamped `ocr.lane` /
// `translation.lane` from `stamps` (laneForWrite, called by write-provenance.mjs). The quota gate is
// lane-quota.mjs; each job's book list is lane-book-list.mjs until R6.
//
// OBSERVE ONLY. Nothing here changes which books any lane selects (#5480). A `reason` records why a lane
// skips a check TODAY; `gap: true` marks a reason that is a known gap rather than a justification, so
// the page shows it as one. Pure data and pure functions, no imports: /admin/pipeline imports this file.

import { AGY_TRANSLATE_ENGINE } from './translation-routing.mjs';   // the agy bulk engine (v3 #1472, moved by the #1599 swap)
import { engineOffLine } from './engines.mjs';
/** Steps a lane can serve (pipeline-next-step.mjs STEPS, minus `done`/`blocked`), plus `any` for collectors. */
export const LANE_STEPS = ['archive', 'ocr', 'translate', 'enrich', 'images', 'any'];

/**
 * Pause keys that actually stop something, and the source test that proves it. `paused` is the global
 * switch (processing_control.paused; the scheduler also refuses to launch anything while it is set, and
 * selective-unpause scopes it). The step keys are the vocabulary of scripts/lib/pause.mjs (#5492): one
 * word per step, which every lane of that step asks through `isPaused(control, '<key>')`, a named brake
 * that does (verified by scripts/audit/spend-perimeter.mjs), or — in the orchestrator — `shouldRun(N)`
 * for a phase that pause.mjs PHASE_PAUSE_KEY maps to the key. Legacy `paused_phases` entries
 * ('translation', 'enrichment', 1.5, 2, 4, 6, 7, 8) are aliases of these keys in pause.mjs, so an old
 * entry still stops what it stopped. Pure data here: the admin page imports this file.
 */
export const PAUSE_KEYS = {
  paused: { test: /shouldBypassPause\(|control\?*\.paused\b/, doc: 'processing_control.paused (global)' },
  archive: { test: /isPaused\([^)]*'archive'\)|shouldRun\(1\)/, doc: "paused_phases: ['archive'] — archivers + orchestrator Phase 1" },
  ocr: { test: /isPaused\([^)]*'ocr'\)|shouldRun\((?:1\.25|1\.45|1\.5|1\.6|2|3\.7)\)/, doc: "paused_phases: ['ocr'] — every OCR submit (orchestrator 1.25/1.45/1.5/1.6/2/3.7)" },
  translate: { test: /isPaused\([^)]*'translate'\)|translateSubmitBrake\(|translatePausedMidRun\(|shouldRun\(4\)/, doc: "paused_phases: ['translate'] — realtime worker, chained + seam batch lanes, orchestrator Phase 4" },
  enrich: { test: /isPaused\([^)]*'enrich'\)|enrichPauseMode\(|shouldRun\((?:6|7)\)/, doc: "paused_phases: ['enrich'] — enrich-worker (realtime skips; --batch collects, submits nothing), orchestrator 6/7" },
  images: { test: /isPaused\([^)]*'images'\)|shouldRun\(8\)/, doc: "paused_phases: ['images'] — image-extract-worker + orchestrator Phase 8 dispatch" },
};

/**
 * Pause NAMES the docs once told an operator to set and that no live lane reads — only the archived
 * Vercel routes did. Setting one pauses nothing (pause.mjs reports it as an unknown entry). The registry
 * test fails if a lane ever claims one. ('ocr' and 'images' were on this list until #5492 made them keys.)
 */
export const DEAD_PAUSE_NAMES = ['chapters', 'classification', 'transliteration'];

/** A hold check the test can see in source: the marker filter, or a read of the marker. */
export const HOLD_MARKER_TEST = /NOT_HELD|isHeld\(|holdViolation\(|pipeline_auto\.hold/;

const ORCH = 'scripts/workers/pipeline-orchestrator.mjs';
// `/api/translate` was in the design's list but translates a title or a short text and writes no book or
// page, so it is not a lane.
const API_ROUTES = [
  'src/app/api/process/route.ts',
  'src/app/api/process/batch/route.ts',
  'src/app/api/scan/start-ocr/route.ts',
];

/**
 * Website doors retired outright (v2#8590, Derek 2026-11-12): each picked its own engine (most on the paid Gemini
 * Batch API), outside the router. A hand request now queues the book for the lane its router cell names (docs/routing.md).
 * tests/unit/retired-batch-routes.test.ts fails if one of these directories comes back.
 */
export const RETIRED_API_ROUTES = [
  'src/app/api/books/[id]/batch-ocr-async',
  'src/app/api/books/[id]/batch-translate-async',
  'src/app/api/books/[id]/batch-ocr-multi',
  'src/app/api/[tenant]/books/[id]/batch-ocr-async',
  'src/app/api/[tenant]/books/[id]/batch-translate-async',
  'src/app/api/[tenant]/books/[id]/batch-ocr-multi',
  'src/app/api/admin/bulk-reocr',
  'src/app/api/admin/bulk-ocr-new',
  // v3#212: three more doors that wrote model text on an engine of their own, with no caller in the site.
  'src/app/api/batch-save',
  'src/app/api/books/[id]/import-batch',
  'src/app/api/books/[id]/stitch-translations',
];

/**
 * Website doors into page TEXT (v2#8590 item 1): every live route under src/app/api that writes or clears
 * `pages.ocr` / `pages.translation` and is not a file of a lane in LANES. tests/unit/page-text-doors.test.ts finds
 * the routes and fails on one that is neither a lane's file nor listed here, and on an entry here that no longer
 * writes. A new door is a decision, not a list edit: text a model produces belongs to a lane the router feeds.
 *
 * kind:
 *   human-edit  a person typed or approved the text (source 'manual')
 *   restore     puts back text the page already held, from page_revisions
 *   clear       removes text and produces none (a split, a reimport, a reset)
 *   rewrite     transforms the page's own stored text without a model
 *   model       writes text a model produced, on an engine the route or the caller picks. The router does not see
 *               it. Each carries the issue that retires it or makes it a lane; the test refuses one without.
 *   reader      reads only; the writer probe over-matches it (kept so the list is the probe's whole answer)
 */
export const PAGE_TEXT_DOOR_KINDS = ['human-edit', 'restore', 'clear', 'rewrite', 'model', 'reader'];
export const PAGE_TEXT_DOORS = [
  { file: 'src/app/api/pages/[id]/route.ts', kind: 'human-edit', reason: 'the page editor saves what an editor typed; stamps edited_by and source manual' },
  { file: 'src/app/api/[tenant]/pages/[id]/route.ts', kind: 'human-edit', reason: 'the partner-site page editor; same write as /api/pages/[id]' },
  { file: 'src/app/api/pages/[id]/revisions/[revisionId]/restore/route.ts', kind: 'restore', reason: 'an editor puts back a stored revision of the same page (restoreRevision in src/lib/page-revisions.ts)' },
  { file: 'src/app/api/pages/batch-split/route.ts', kind: 'clear', reason: 'splitting a spread unsets the text read from the unsplit frame; the lanes read the new leaves' },
  { file: 'src/app/api/[tenant]/pages/batch-split/route.ts', kind: 'clear', reason: 'partner-site twin of /api/pages/batch-split' },
  { file: 'src/app/api/books/[id]/auto-split-ml/route.ts', kind: 'clear', reason: 'the ML splitter unsets the text of each frame it splits' },
  { file: 'src/app/api/admin/backfill-cropped-images/route.ts', kind: 'clear', reason: 'unsets OCR/translation stubs that hold no text, before it generates the missing crops' },
  { file: 'src/app/api/admin/check-split-ocr/route.ts', kind: 'clear', reason: 'admin check that unsets OCR read from the whole spread on a page that was later split' },
  { file: 'src/app/api/books/[id]/reimport/route.ts', kind: 'clear', reason: 'a reimport replaces the page images, so it unsets the text read from the old ones' },
  { file: 'src/app/api/books/[id]/clear-ocr/route.ts', kind: 'clear', reason: 'admin action: clears OCR and/or translation for a book' },
  { file: 'src/app/api/books/[id]/reset-ocr/route.ts', kind: 'clear', reason: 'editor action: clears OCR and translation text on a book\'s pages' },
  { file: 'src/app/api/admin/migrate-annotations/route.ts', kind: 'rewrite', reason: 'one-off syntax migration, [[tag:…]] to <tag>…</tag>, over stored text; no model' },
  { file: 'src/app/api/books/[id]/cleanup/route.ts', kind: 'rewrite', reason: 'editor action: rewrites stored text through a cleanup function; no model' },
  { file: 'src/app/api/contribute/process/route.ts', kind: 'model', issue: 'v2#8590', reason: 'a signed-in contributor reads and translates a book on their own Gemini key and model' },
  { file: 'src/app/api/books/[id]/text/route.ts', kind: 'reader', reason: 'serves a book as text; writes nothing' },
  { file: 'src/app/api/dataset/v1/pages/route.ts', kind: 'reader', reason: 'the dataset export; writes nothing' },
];

/**
 * Hand-run script doors into page TEXT (v2#8590 item 3, v3#241): every script under scripts/ that submits a Gemini
 * batch AND writes page text, and is not a file of a lane in LANES. "Writes" means the script does one of three
 * things: it writes or clears `pages.ocr` / `pages.translation` itself (the shared probe), it calls a library writer
 * by name, or it inserts a `batch_jobs` row of type `ocr` / `translation`, which batch-collector.mjs then writes into
 * pages. tests/unit/script-page-text-doors.test.ts fails on a script that does this and is not listed here or in a
 * lane, and on an entry that no longer does it. Scheduled scripts are checked in lanes-registry.test.ts as well.
 * Kinds are PAGE_TEXT_DOOR_KINDS. Every entry names the issue that makes it a lane or retires it.
 */
export const SCRIPT_PAGE_TEXT_DOORS = [
  { file: 'scripts/maintenance/reread-loop-pages.mjs', kind: 'model', issue: 'v2#3878',
    reason: 'two-pass Gemini Batch re-read of pages whose OCR loops (pass 1 flash-lite, pass 2 flash-preview, set in the script); `apply --apply` writes the kept read to pages.ocr. Run by hand for the loop-OCR books. The model is picked by the script, not the OCR router.' },
  { file: 'scripts/maintenance/tengyur-heading-judge-5497.mjs', kind: 'rewrite', issue: 'v2#5497',
    reason: 'flash-preview judges, in a batch, Tengyur translation headings that have no Tibetan source span; `--apply --write` deletes those lines from the stored translation through repairTranslationText. It deletes lines and adds no model text.' },
];

/**
 * The budget unit of a subscription lane (#7301 item 2): a share of the account's WEEKLY quota, read from the
 * meter the boxes already keep (climits for Claude, the agy meter for Gemini through the CLI), paced over the week
 * the way spare-lane.py paces (#6395). Not dollars: the subscription fee is sunk, and an hour of quota left at the
 * reset is lost. The gate is scripts/lib/lane-quota.mjs. A lane out of quota IDLES and its books wait; it never
 * falls through to the paid API (Derek, 2026-10-08). Idle quota near a reset is priced $0 (Derek, 2026-10-26).
 * The unit is Derek's decision D13 on #5469; this is its default, taken as the default by job lane-registry-7301.
 */
export const QUOTA_METERS = {
  climits: { doc: '/root/.claude-limits/latest.json — this box\'s Claude account, weekly + 5-hour percent (model-limits.mjs claudeUsage)' },
  agy: { doc: '/root/agy-quota/status.json — the agy meter: locked models and their reset; no weekly percent yet (#7263 "agy weekly cap from all boxes")' },
};

/**
 * respectsHold: 'marker' — the lane filters or refuses on `pipeline_auto.hold` (tested in source);
 *               'status' — the lane selects only statuses a held book cannot carry (a held book's status
 *                          is `held`; pipeline-hold.mjs "WHY A STATUS"), so it never sees one. A `reason`
 *                          names any path that bypasses the status selector;
 *               false    — no hold check; `reason` required.
 * pause:        the ONE key that stops this lane (PAUSE_KEYS), or null with a `reason`.
 * budget:       'dial' (spend-guard daily dial), 'dial (scoped)', 'envelope', 'committed' (spend already
 *               made: a collector), 'gpu-lease', 'owned-gpu' (a GPU box we rent by the month: $0 a page),
 *               'free-cpu', 'quota-share' (a subscription lane: `quota` below), 'unmetered' (no model
 *               spend), or 'none' (spends with no meter in front of it — `reason` required).
 * quota:        with budget 'quota-share': { meter: QUOTA_METERS key, share, paced? } — the share of the account's
 *               week this lane may bring the account to (0.7 = it idles at 70%); in the last 48 h before the reset
 *               the share is lifted to spare-lane.py's 90% (free quota). `paced: true` also holds it to an even
 *               burn of the week (off for every lane today; lane-quota.mjs says why).
 * stamps:       the page writes this lane makes, so the write helper can stamp `ocr.lane` / `translation.lane`
 *               (#7301 item 3): { field: 'ocr'|'translation', call_site, engine? } — `call_site` is the
 *               engine block's call_site (or, for a specialist writer, the file that builds the `$set`);
 *               `engine` ('gemini'|'anthropic') splits one writer between two lanes. laneForWrite() reads it.
 * routes:       which routing rows hand this lane its books: { hold } (the pipeline hold the router puts on a
 *               book for this lane: CLI_FLASH_OCR_HOLD, CLI_TRANSLATE_HOLD) and/or { engines } (the routing
 *               table engine ids it reads for). The registry test checks both against the routers.
 * cron:         lines of a committed crontab snapshot that run this lane from OUTSIDE the repo (a substring
 *               of the line). A lane that runs only from the box fails the coverage test without one.
 * runsFrom:     where the scheduled copy runs, when it is not the repo checkout, and why.
 */
export const LANES = [
  // ── archive ────────────────────────────────────────────────────────────────────────────────────
  { name: 'archive-bulk', serves: 'archive', files: ['scripts/workers/archive-bulk.mjs'],
    selects: 'IA books, not bulk_unsuitable, first translations first', trigger: 'scheduler, 10 min',
    budget: 'unmetered', respectsHold: false, pause: 'archive',
    reason: 'Fetches page images to R2 and spends no model money. A hold keeps a book out of the paid lanes; a held book still needs its images preserved (preservation-policy.md). Its selector admits a book blocked only BECAUSE it is held (ARCHIVE_NOT_BLOCKED, #5448).' },
  { name: 'archive-ocr', serves: 'archive', files: ['scripts/workers/archive-ocr.mjs'],
    selects: 'priority / IIIF / warehouse books', trigger: 'scheduler, 10 min',
    budget: 'unmetered', respectsHold: false, pause: 'archive',
    reason: 'Same as archive-bulk: image fetching only, no model spend; a held book still needs its images.' },
  { name: 'archive-hosts', serves: 'archive',
    files: ['scripts/workers/archive-iiif-local.mjs', 'scripts/workers/archive-erara.mjs', 'scripts/workers/archive-harvard.mjs', 'scripts/workers/archive-gallica.mjs'],
    selects: 'named hosts (`--any-status`)', trigger: 'manual / laptop launchd',
    budget: 'unmetered', respectsHold: false, pause: null,
    reason: 'Operator-run, per host, residential IP for hosts that 429 datacenters; image fetching only. No pause check because they run outside the scheduler by hand.' },
  { name: 'archive-acquired', serves: 'archive',
    files: ['scripts/catalog-coverage/archive-acquired-cron.sh', 'scripts/catalog-coverage/acquire-gap-batch.mjs'],
    selects: 'books just created by the acquisition queue', trigger: 'cron, hourly',
    budget: 'unmetered', respectsHold: false, pause: null,
    reason: 'Archives books the acquisition wave just created, which carry no hold yet; a wave that should not archive is stopped by its own queue (acquisition_queue), not the pipeline pause.', gap: true },
  { name: 'archiving-watchdog', serves: 'archive', files: ['scripts/maintenance/archiving-watchdog.mjs'],
    selects: 'status `archiving` past the stale bound', trigger: 'cron, 6 h',
    budget: 'unmetered', respectsHold: 'status', pause: null,
    reason: 'Bookkeeping: re-probes stalled archiving and writes verdicts; spends nothing, so a pause has nothing to stop. Step 3 (pipeline-recheck) absorbs it.' },

  // ── ocr ────────────────────────────────────────────────────────────────────────────────────────
  { name: 'orchestrator-preview-ocr', serves: 'ocr', files: [ORCH],
    selects: 'first 25 pages of newly archived books', trigger: 'none since 2026-11-20 (#403): scheduler line removed; the default orchestrator run still reaches Phase 1.5, refused at the dial',
    retired: '2026-11-20 (#403): 7 days, every start refused at the $0 dial, 0 pages written; removed from the scheduler, code kept',
    budget: 'dial', respectsHold: 'marker', pause: 'ocr' },
  { name: 'orchestrator-ocr', serves: 'ocr', files: [ORCH, 'scripts/workers/batch-collector.mjs'],
    selects: '`archive_complete`, priority then `_priority`', trigger: 'scheduler, 5 min (Phase 2) / collector 10 min',
    budget: 'dial', respectsHold: 'marker', pause: 'ocr' },
  { name: 'manual-ocr', serves: 'ocr',
    files: ['scripts/batch/bulk-reocr-local.mjs', 'scripts/batch/realtime-ocr.mjs', 'scripts/maintenance/reocr-launch-books.mjs', 'scripts/batch/bulk-reocr-opened-books.mjs'],
    selects: 'named book lists', trigger: 'manual',
    budget: 'dial', respectsHold: false, pause: null,
    reason: 'Operator-run re-OCR of named lists. Holds are ignored by design: a hold is often the very thing the re-OCR is waiting on (realtime-ocr does filter NOT_HELD; bulk-reocr-local reports [HELD] and runs). Priced at submit, so the dial sees it; no pause because the operator is the switch.' },
  { name: 'kraken-syriac', serves: 'ocr',
    files: ['scripts/workers/syriac-kraken-lane.mjs', 'scripts/lib/syriac-kraken-lane.mjs', 'scripts/workers/syriac-kraken-relaunch.sh'],
    selects: 'Syriac books (routing row `syriac`)', trigger: 'none since 2026-11-20 (#403): the relaunch cron line is removed; by hand only',
    retired: '2026-11-20 (#403): 0 pages written in 30 days; cron line removed, code kept',
    budget: 'free-cpu', respectsHold: 'marker', pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/lib/syriac-kraken-lane.mjs' }],
    reason: 'Kraken on free CPU on main; the lane is stopped by its relaunch line, not the model pause (it spends no model money).' },
  { name: 'ndl-koten', serves: 'ocr',
    files: ['scripts/workers/ndl-koten-lane.mjs', 'scripts/lib/ndl-koten-lane.mjs'],
    selects: 'cursive Japanese before 1868 (routing row `japanese-cursive`)', trigger: 'manual, on a leased GPU (gpu-lease-watchdog)',
    budget: 'gpu-lease', respectsHold: 'marker', pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/lib/ndl-koten-lane.mjs' }],
    reason: 'Operator-run on a leased GPU; the lease (gpu-lease-watchdog --lease) is the switch, not the model pause.' },
  { name: 'mineru-ocr', serves: 'ocr', files: ['scripts/workers/mineru-ocr-worker.mjs'],
    selects: 'named books', trigger: 'manual',
    budget: 'gpu-lease', respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/workers/mineru-ocr-worker.mjs' }],
    reason: 'Operator-run on a leased GPU for named books; no hold or pause check.', gap: true },
  { name: 'paddle-zh', serves: 'ocr',
    files: ['scripts/lib/paddle-zh-lane.mjs', 'scripts/workers/paddle-zh-lane.mjs', 'scripts/gpu/paddle-zh-fleet.mjs', 'scripts/gpu/paddle-zh-gpu.sh', 'scripts/gpu/paddle-zh-runpod.sh'],
    selects: 'books HELD for it (paddle-zh-5600-ocr-only, paddle-zh-6388-*): Siku Quanshu manuscript volumes (routing rows `chinese-siku-manuscript`, `chinese-tables`)',
    trigger: 'none scheduled (fleet run by hand; the main cron lines were retired 2026-11-26, v3#1131)',
    budget: 'gpu-lease', respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/lib/paddle-zh-lane.mjs' }],
    runsFrom: 'no cron since 2026-11-26 (v3#1131): the 5600 fleet finished 2026-10-05 and its pinned copy /root/paddle-zh-5600/code is gone. A new fleet run starts from scripts/gpu/paddle-zh-fleet.mjs and adds its own cron line here.',
    reason: 'It selects books BY its own hold (the hold is its queue: a held book is out of every other lane), so a hold check would select nothing. RunPod/Scaleway spend is metered by the fleet (running € on every cycle line) and stopped by `touch /root/paddle-zh-5600/STOP`, not the model pause.' },
  { name: 'paddle-zh-guarded', serves: 'ocr', files: ['scripts/workers/paddle-zh-guarded-lane.mjs'],
    selects: 'the held Chinese table + mixed residue of gpu-backlog-5660 (#6871 row 3), from the GEX45 task\'s per-book reads',
    trigger: 'GEX45 GPU queue (/root/bin/gpu-queue.sh on gex45, #6871) reads; apply by hand',
    budget: 'owned-gpu', respectsHold: 'marker', pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/workers/paddle-zh-guarded-lane.mjs' }],
    cron: ['/root/bin/gpu-queue.sh run'],
    reason: 'The read runs on the GEX45 (rented by the month, $0 a page); the apply is by hand over a finished task. Its agy Flash half is gated by the agy meter (agyBlocked) in the task. gpu-queue.sh itself lives only on gex45 (/root/bin) and is not in this repo yet.', gap: true },
  { name: 'paddle-print', serves: 'ocr',
    files: ['scripts/lib/paddle-print-lane.mjs', 'scripts/workers/paddle-print-lane.mjs', 'scripts/gpu/paddle-print-gpu.sh'],
    selects: 'Chinese and Japanese print outside the Siku cohort, split leaves (#6101), books HELD paddle-print-6101',
    trigger: 'GEX45 GPU queue (/root/bin/gpu-queue.sh on gex45, #6871) reads; apply by hand',
    budget: 'owned-gpu', respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/lib/paddle-print-lane.mjs' }],
    cron: ['/root/bin/gpu-queue.sh run'],
    reason: 'It holds every book itself (paddle-print-6101) before its first write, and selects them by that hold. The GEX45 is rented by the month ($0 a page); the queue runs one task at a time under /root/gpu.lock.' },
  { name: 'kor-print-845', serves: 'ocr',
    files: ['scripts/workers/kor-print-845/write.mjs', 'scripts/workers/kor-print-845/leaves.mjs', 'scripts/workers/kor-print-845/prep.mjs', 'scripts/workers/kor-print-845/gpu-task.sh'],
    selects: 'the Korean hanmun print books held cell-test-pending-845 (#845, #867), a named list (books.json of the job)',
    trigger: 'manual, one job (kor-release-845): GEX45 GPU queue for the Paddle drafts, cli-ocr read for the agy correction, write by hand',
    budget: 'owned-gpu', respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/workers/kor-print-845/write.mjs' }],
    reason: 'One-off first read of a named list of books that are HELD for this cell (the hold keeps every other lane off them while the text is written); the hold is lifted for the in-scope books after the write. GPU owned ($0 a page); the agy half ran through cli-ocr.mjs read, the agy-flash-ocr lane\'s meter.' },

  // ── subscription lanes (#7301): routed by the routing tables, budgeted in quota, never the paid API ──────────
  { name: 'agy-flash-ocr', serves: 'ocr', files: ['scripts/batch/cli-ocr.mjs', 'scripts/batch/cli-ocr-lane.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'books the OCR router holds for it (CLI_FLASH_OCR_HOLD: the flash families of ocr-routing-table.json); Flash-Lite drafts of visible German/French books for `cli-ocr-lane.mjs correct` (#7558); and page lists by hand',
    trigger: 'cron on gex45, one line a pool: cli-ocr-lane.mjs latin-first (#7263: Latin re-read, then the German/French correction, then the rest of Latin). cron on main every 2 h: cli-ocr-lane.mjs run (:10, #7089) and cli-ocr-lane.mjs correct (:50, stops at the agy quota floor, #7558); one-off claude-job runs with their own page lists (book list recorded per job until R6)',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.4 }, respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/batch/cli-ocr.mjs', engine: 'gemini' }],
    routes: { hold: 'ocr-flash-cli-7075' },
    reason: 'Runs named page lists, often of books held FOR it (the hold is the router\'s queue). A locked model is never called (agy-cli.mjs → model-limits.mjs agyBlocked): the run sleeps to the quoted reset, it never falls to the API. No pause check: a person or a job is the switch.', gap: true },
  { name: 'agy-flash-translate', serves: 'translate', files: ['scripts/batch/cli-translate.mjs', 'scripts/batch/cli-translate-lane.mjs', 'scripts/batch/siku-translate-lane.mjs', 'scripts/batch/reader-request-lane.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'books the translation router holds for it (CLI_TRANSLATE_HOLD, `channel: "cli"` rows naming gemini-3.8-flash+agy-cli), the held Siku Quanshu cohort (paddle-zh-5600-ocr-only / gpu-backlog-5660, kept held, siku-translate-lane.mjs, #5600; a book with an open reader request goes first, #7690), books a reader asked for (open translation-request feedback rows passing translation-request-eligibility.mjs; reader-request-lane.mjs OCRs their missing pages first and emails the reader, #7599), and page lists by hand',
    trigger: 'cron on gex45 hourly: cli-translate-lane.mjs finish (#8482: idle visible books closest to done first) and cli-translate-lane.mjs stale (#7263: re-translation after the Latin re-read, yields to finish). cron on main every 2 h: cli-translate-lane.mjs (#7075) and siku-translate-lane.mjs (#5600, its own per-pool weekly floor from agy /quota); reader-request-lane.mjs every 2 h on the second agy pool (#7599); one-off claude-job runs (book list recorded per job until R6)',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.4 }, respectsHold: false, pause: null,
    stamps: [{ field: 'translation', call_site: 'scripts/batch/cli-translate.mjs', engine: 'gemini' }],
    routes: { hold: 'translate-cli-7075', engines: [AGY_TRANSLATE_ENGINE] },
    reason: 'It drains the books held FOR it (the hold is its queue). A locked model is not called; a quota reply stops the run and the book waits. No pause check yet: the lane runs by hand.', gap: true },
  { name: 'claude-opus-translate', serves: 'translate', files: ['scripts/batch/claude-translate.mjs', 'scripts/batch/cli-translate.mjs', 'scripts/batch/cli-translate-lane.mjs', 'scripts/lib/lane-quota.mjs'],
    selects: 'books the translation router holds for it (CLI_TRANSLATE_HOLD, `channel: "cli"` rows naming claude-opus-5-5), refused pages\' English, and page lists by hand',
    trigger: 'one-off claude-job runs (book list recorded per job until R6); refused-pages.mjs on l7a every 3 h translates what it OCRs',
    budget: 'quota-share', quota: { meter: 'climits', share: 0.7, endOfWeek: { weekly: 95, hours: 24 } }, respectsHold: false, pause: null,
    stamps: [{ field: 'translation', call_site: 'scripts/batch/cli-translate.mjs', engine: 'anthropic' }],
    routes: { hold: 'translate-cli-7075', engines: ['claude-opus-5-5'] },
    reason: 'It drains the books held FOR it. claudeBlocked() refuses the call on a spent account; the runner\'s quota gate (lane-quota.mjs) idles it at its share, paced over the week. No pause check: the subscription spends no dial money.', gap: true },
  { name: 'flash-lite-gpu-correct', serves: 'ocr', files: ['scripts/batch/gpu-draft-api-correct.mjs', 'scripts/lib/gemini-batch-corrector.mjs', 'scripts/batch/cli-ocr-lane.mjs'],
    selects: 'GPU drafts (LightOnOCR / PERO) of pages with no OCR in the armc euro cells (es19, fr19) and the JCB campaign frame: `cli-ocr-lane.mjs armc --corrector=flash-lite-batch|flash-lite-api` (v3 #1962)',
    trigger: 'cron on gex45: the armc lines with --corrector=flash-lite-batch (v3 #1962); a hand pilot with flash-lite-api',
    budget: 'envelope', respectsHold: false, pause: 'ocr',
    reason: 'gemini-3.1-flash-lite only (assertCorrectorModel), on the paid Gemini API, Batch by default; funded by a lane-wide spend envelope (budgetAllowsDispatchScoped, label cli-ocr-lane:armc-flash-lite) and stopped by the ocr pause, both asked before every chunk. Writes go through cli-ocr.mjs apply with every guard (page_revisions, revert-run.mjs --run-id). No hold check: the frames it corrects are hidden books held for scans (the JCB campaign, euro cells); their holds stay and a write does not lift them.' },
  { name: 'claude-opus-ocr', serves: 'ocr', files: ['scripts/batch/claude-ocr.mjs', 'scripts/batch/claude-ocr-two-read.mjs', 'scripts/batch/cli-ocr.mjs', 'scripts/batch/refused-pages.mjs', 'scripts/lib/lane-quota.mjs'],
    selects: 'pages Gemini refused (routing row `refused-pages` fallback), manuscripts and Nahuatl/Mayan books (rows `manuscripts`, `nahuatl-mayan`), corrections of stored drafts, by list',
    trigger: 'cron on l7a every 3 h (refused-pages.mjs, #7170) + one-off claude-job runs (book list recorded per job until R6)',
    budget: 'quota-share', quota: { meter: 'climits', share: 0.7 }, respectsHold: false, pause: null,
    stamps: [{ field: 'ocr', call_site: 'scripts/batch/cli-ocr.mjs', engine: 'anthropic' }, { field: 'ocr', call_site: 'scripts/batch/claude-ocr-two-read.mjs' }],
    routes: { engines: ['claude-opus-5-5', 'claude-sonnet-5-5'] },
    reason: 'refused-pages reads held books on purpose (a page Gemini refused in a held book still needs text) and skips containment holds. claudeBlocked() refuses a call on a spent account; the quota gate idles the cron at its share. It calls no paid API.', gap: true },
  { name: 'last-hour-opus-correct', serves: 'ocr', files: ['scripts/workers/last-hour-lane.mjs', 'scripts/batch/ocr-convergence/correct.mjs', 'scripts/batch/cli-ocr.mjs'],
    selects: 'the daily worklist (ops_reports last-hour-worklist:latest): visible, unheld books whose OCR router cell binds an Opus or GPU>Opus route, stored drafts not yet read by this lane (last_hour_reads)',
    trigger: 'cron on main 05:35 (build, no model call); spare-lane.py starts `run --until <reset>` per login in the last hour before that login\'s week resets (one runner per account across boxes: ops_reports claim row); by hand `run --login <dir> --minutes N`',
    budget: 'quota-share', quota: { meter: 'climits', share: 0.99 }, respectsHold: 'marker', pause: null,
    reason: 'Spends only quota that expires within the hour: it starts in the final hour before a login\'s week resets and stops at 99% of the week, on the first usage-limit exit (correct.mjs exit 3), or at the reset. Its gate reads each login\'s own climits row, not this box\'s, so it does not call claudeBlocked(). Holds are re-checked at the read and the apply. Its OCR writes go through cli-ocr.mjs apply with engine anthropic and are stamped as claude-opus-ocr. No pause key: the subscription spends no dial money; its STOP file (/root/claude-jobs/last-hour-lane.STOP) stops it. It calls no paid API.', gap: true },
  { name: 'agy-english-repair', serves: 'translate', files: ['scripts/batch/english-repair-lane.mjs', 'scripts/lib/english-repair.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'served English a review pass corrects in place (#342): pages whose English predates their current transcription (`translation_stale` ocr_rewritten, then ocr_newer), then pages whose English a model check found a serious defect in (book_checks page_findings, stage translation, English unchanged since)',
    trigger: 'manual: by hand only, dry run by default; --apply waits on Derek\'s DECISION on #342 (it changes served English at scale)',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.4 }, respectsHold: false, pause: null,
    stamps: [{ field: 'translation', call_site: 'scripts/batch/english-repair-lane.mjs', engine: 'gemini' }],
    routes: { engines: [AGY_TRANSLATE_ENGINE] },
    reason: 'A quality lane: it yields to the finish-first reserve (agy-pools.mjs FINISH FIRST) and stops at the pool\'s quota floor. Every write goes through writePageTranslation (page_revisions snapshot, human-edit guard, the door\'s refusals) plus a page-text-writer row, so revert-run.mjs --run-id undoes a run.', gap: true },

  // ── translate ──────────────────────────────────────────────────────────────────────────────────
  { name: 'leftover-translate', serves: 'translate', files: ['scripts/workers/leftover-translate.mjs', 'scripts/workers/last-hour-lane.mjs', 'scripts/batch/claude-translate.mjs', 'scripts/batch/cli-translate.mjs'],
    selects: 'visible books held with CLI_TRANSLATE_HOLD whose routing row carries a tested `leftover` reader (Latin, Opus, v3 #633), one scan per work: their untranslated pages whose transcription is not an unchecked Flash-Lite draft (ops_reports last-hour-worklist:latest, `translate`)',
    trigger: 'spare-lane.py, every 30 min, starts `last-hour-lane.mjs translate` per login in the last 48 h of its week, once per 3 h per account across boxes; the list is built by the 05:35 cron on main',
    budget: 'quota-share', quota: { meter: 'climits', share: 0.88 }, respectsHold: false, pause: null,
    routes: { engines: ['claude-opus-5-5'] },
    reason: 'It translates books HELD for the suspended agy lane on purpose, and only that hold reason, re-checked before every read and write; it never places or lifts a hold. Its gate reads each login\'s own climits row and stops at 88% of the week, so the last 10% (#1952) is never drawn. It does not ask the translate brake, which stops the paid lanes (#7387): it has its own cell test and checks three pages a book before writing. Writes go through cli-translate.mjs apply with engine anthropic; revert-run.mjs --run-id undoes a run. The STOP file /root/claude-jobs/last-hour-lane.STOP stops it. It calls no paid API.', gap: true },
  { name: 'translate-worker', serves: 'translate', files: ['scripts/workers/translate-worker.mjs'],
    selects: '`processing_priority` ≥ 90 (realtime)', trigger: 'none since 2026-11-20 (#403): scheduler line removed',
    retired: '2026-11-20 (#403): 7 days, every start refused at the $0 dial, 0 pages written; removed from the scheduler, code kept',
    budget: 'dial (scoped)', respectsHold: 'marker', pause: 'translate' },
  { name: 'translate-chained', serves: 'translate',
    files: ['scripts/workers/translate-batch-worker.mjs', 'scripts/lib/translate-batch-chained.mjs'],
    selects: 'priority < 90, visible, not English (auto-enrolled or approved runs)', trigger: 'none since 2026-11-08: both cron lines retired (#8283; #8279 routes every translation to agy). By hand only',
    budget: 'envelope', respectsHold: 'marker', pause: 'translate',
    reason: 'Every submit (each round, queued runs included) asks translateSubmitBrake; a paused run waits READY and resumes on the next tick. Submitted rounds keep being collected under a pause — they are paid (#5492).' },
  { name: 'orchestrator-translate', serves: 'translate', files: [ORCH],
    selects: 'Phase 4 fresh dispatch (`ocr_complete`) and gap-fill (`partialBooks`, finished books under 90% of ocr − blank)', trigger: 'none since 2026-11-20 (#403): Phase 4 dispatch switched off (PAID_DISPATCH_RETIRED)',
    retired: '2026-11-20 (#403): 7 days, every start refused at the $0 dial, 0 pages written; removed from the scheduler, code kept',
    budget: 'dial', respectsHold: 'marker', pause: 'translate' },
  { name: 'manual-translate', serves: 'translate',
    files: ['scripts/batch/realtime-translate.mjs', 'scripts/batch/retranslate-stale.mjs', 'scripts/lib/translate-batch-seam.mjs'],
    selects: 'named books', trigger: 'manual',
    budget: 'dial', respectsHold: false, pause: null,
    reason: 'Operator-run for named books (realtime-translate filters NOT_HELD; retranslate-stale and the seam do not). The operator is the switch.', gap: true },
  { name: 'es-translate', serves: 'translate', files: ['scripts/workers/es-translate-worker.mjs'],
    selects: 'English translations → Spanish (pivot)', trigger: 'manual (not in crontab or the scheduler, 2026-10-02)',
    budget: 'none', respectsHold: false, pause: 'paused',
    reason: 'Spends Gemini (~$0.0007/page, its header) with no dial or envelope in front of it. Tolerable only while it is run by hand; it needs a budget before it is ever scheduled.', gap: true },

  // ── enrich ─────────────────────────────────────────────────────────────────────────────────────
  { name: 'enrich-worker', serves: 'enrich', files: ['scripts/workers/enrich-worker.mjs'],
    selects: '`translate_complete` → summary, chapters, quality, collections', trigger: 'none since 2026-11-20 (#403): scheduler line removed',
    retired: '2026-11-20 (#403): 7 days, every start refused at the $0 dial, 0 pages written; removed from the scheduler, code kept',
    budget: 'dial (scoped)', respectsHold: 'marker', pause: 'enrich' },
  { name: 'enrich-worker-batch', serves: 'enrich', files: ['scripts/workers/enrich-worker.mjs', 'scripts/workers/lib/enrich-batch-lane.mjs'],
    selects: 'live translated books past the realtime statuses with no summary / index / chapters (#2141), reads then translated pages', trigger: 'cron, 15 min collect + 6 h admit',
    budget: 'dial (scoped)', respectsHold: 'marker', pause: 'enrich' },
  { name: 'agy-flash-enrich', serves: 'enrich', files: ['scripts/workers/lib/enrich-agy-lane.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'the batch lane\'s gap (live translated books past the realtime statuses with no summary / index / chapters), reads then translated pages; each book claimed in enrich_batch_books before its call so the API batch lane skips it, and handed back to it on failure (#7628)',
    trigger: 'cron on main every 2 h: enrich-worker.mjs --agy (#7628), Gemini 3.8 Flash low, one conversation per book; stops at its daily request cap (about a quarter of one agy pool\'s week, Derek 2026-10-28), at the pool\'s quota floor (cli-ocr-lane.mjs quotaFloor) and at the first quota reply',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.4 }, respectsHold: 'marker', pause: 'enrich',
    reason: 'Its model calls are the subscription CLI only. The writes it shares with the API lanes (finishEnrichBook) still upsert the book and page embeddings through the embedding API, as every enrich lane does: that is the embedding step, not a fallback for the enrichment call.' },

  { name: 'agy-flash-catalogue', serves: 'enrich', files: ['scripts/workers/catalogue-agy-lane.mjs', 'scripts/lib/catalogue-classify.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'live books with OCR on 3+ pages and no ai_metadata.enriched_at, whatever their status (orchestrator Phase 1.6 takes only archive_complete); non-English books still showing their original title as the English one first',
    trigger: 'cron on gex45 hourly: catalogue-agy-lane.mjs, Gemini 3.8 Flash low; tier 2 batches 20 books a call from title + English summary, tier 3 reads the first 25 OCR pages of books with no summary; stops at its daily request cap, at the pool\'s quota floor (cli-ocr-lane.mjs quotaFloor) and at the first quota reply',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.05 }, respectsHold: 'marker', pause: 'enrich',
    reason: 'Catalogue details (English title, language, subjects, description, dates) for books the paid Phase 1.6 never selects; subscription CLI only, no API fallback.' },

  { name: 'claude-haiku-catalogue', serves: 'enrich', files: ['scripts/workers/catalogue-agy-lane.mjs', 'scripts/lib/catalogue-classify.mjs', 'scripts/lib/claude-cli.mjs'],
    selects: 'the agy-flash-catalogue selection; with --spend-holds also books held under SPEND_HOLD_REASONS (holds waiting on a priced OCR or translation decision), minus contained books (withheld pages, a fix/wrong_page check, named on a contained issue)',
    trigger: 'cron on gex45 hourly: catalogue-agy-lane.mjs --engine=claude, Claude Haiku on the dgmail subscription login through claude-pace-guard; same prompts and tiers; stops at its daily token cap (its own ledger; 12M tokens, about 6% of a week by #1380\'s list-price ratio), when the login is past its share (80%) of its week, and at the first limit or login reply',
    budget: 'quota-share', quota: { meter: 'climits', share: 0.8 }, respectsHold: 'marker', pause: 'enrich',
    reason: 'The agy accounts were suspended on 2026-12-07 and the catalogue lane made 0 calls (#1925). Subscription CLI only (claudeCall removes ANTHROPIC_API_KEY and passes an allowlisted env); writes catalogue fields and ai_metadata (with an out_of_scope flag for review), never collections or the hold.' },

  // ── images ─────────────────────────────────────────────────────────────────────────────────────
  { name: 'orchestrator-images', serves: 'images', files: [ORCH],
    selects: '`chapters_complete` (Batch API, Phase 8)', trigger: 'none since 2026-11-20 (#403): Phase 8 dispatch switched off (PAID_DISPATCH_RETIRED)',
    retired: '2026-11-20 (#403): 7 days, every start refused at the $0 dial, 0 pages written; removed from the scheduler, code kept',
    budget: 'dial (scoped)', respectsHold: 'marker', pause: 'images' },
  { name: 'agy-flash-images', serves: 'images', files: ['scripts/workers/images-agy-queue.mjs', 'scripts/lib/agy-cli.mjs'],
    selects: 'live, unheld books at pipeline_next images / not_extracted, in the priority queue\'s order for the books it ranks (v3#461), then reader requests, then read_count, minus books it tried in the last 3 days; image-extract-worker.mjs --engine agy sends only pages not yet extracted and stamps a book with nothing left to send (v3#601); run record: cron_runs images-agy-queue',
    trigger: 'cron on cloudlayer hourly: images-agy-queue.mjs, Gemini 3.8 Flash low, one call per candidate page; stops at its daily call cap (agy calls in its sweep_log rows), the pool floor and the first quota reply',
    budget: 'quota-share', quota: { meter: 'agy', share: 0.1 }, respectsHold: 'marker', pause: 'images',
    reason: 'The status-driven image lanes are the paid API (Batch, Phase 8), shut with the dial, so the queue (13.8K books on 2026-11-18) did not move; subscription CLI only, no API fallback. The wrapper always runs image-extract-worker.mjs with --engine agy (hard-coded), whose agy branch never reaches its API client; the worker file is the image-extract-worker lane\'s, so it is not listed here.' },
  { name: 'image-extract-worker', serves: 'images', files: ['scripts/workers/image-extract-worker.mjs'],
    selects: '`chapters_complete`, plus a catch-up over `complete` / statusless books; `--books-file` lists', trigger: 'scheduler',
    budget: 'dial (scoped)', respectsHold: 'status', pause: 'images',
    reason: 'Selects by status, so held books (status `held`) are never picked — except through `--books-file`, which runs whatever list it is given. That path has no NOT_HELD filter.', gap: true },

  // ── any (collectors, bookkeeping, admin clicks) ────────────────────────────────────────────────
  { name: 'batch-collector', serves: 'any', files: ['scripts/workers/batch-collector.mjs'],
    selects: 'open batch jobs (OCR, translation, images)', trigger: 'scheduler, 10 min',
    budget: 'committed', respectsHold: 'marker', pause: null,
    reason: 'Collects output already paid for and submits nothing, so no pause stops it (#5496 review N1): Gemini expires a batch at 48 h and Phase 8.5 would re-dispatch the book (#4839). Pauses stop submission, upstream.' },
  { name: 'collect-batch-results', serves: 'any', files: ['scripts/batch/collect-batch-results.mjs'],
    selects: 'open Gemini batch jobs', trigger: 'cron, 30 min',
    budget: 'committed', respectsHold: false, pause: null,
    reason: 'Collects output already paid for. Gemini expires a batch at 48 h, so a pause or a hold must never strand a paid batch (#5492); writing a held book\'s pre-hold result is the lesser harm.' },
  { name: 'orchestrator-bookkeeping', serves: 'any', files: [ORCH],
    selects: 'enrol (0), archive check (1), OCR collect (3), translate collect (5), finalize (9)', trigger: 'scheduler, 5 min',
    budget: 'unmetered', respectsHold: 'marker', pause: 'paused' },
  { name: 'admin-api', serves: 'any', files: [...API_ROUTES, 'src/lib/lane-guards.ts'],
    selects: 'the request (admin click)', trigger: 'admin click',
    budget: 'none', respectsHold: false, pause: null,
    reason: 'assertLaneGuards() records a held book or an active pause in audit_log (`lane_guard_observed`) on every call, in observe mode. Refusing would change which books an admin click acts on; that is a decision for Derek, not this registry.', gap: true },
];

/**
 * Scripts that a schedule runs and that write `books` or `pages`, but are not pipeline lanes: they write
 * metadata, display fields, counters or markers, and never advance a book's next step. Each says why.
 */
export const EXEMPT = [
  { file: 'scripts/workers/priority-queue.mjs', reason: 'report: reads books, pages and the open feedback translation requests, writes only the ops_reports priority-queue documents (v3#461); reader-request-lane.mjs is imported for judgeRequests, its read-only request selector (v3#406), and its main() runs only when that script is run itself' },
  { file: 'scripts/workers/daily-health-snapshot.mjs', reason: 'report: reads books and pages, pushes one ntfy message and writes only the ops_reports reader-states counts (v3#461); page-counts.mjs is imported through reader-state.mjs for the readable rule' },
  { file: 'scripts/workers/pipeline-health-alert.mjs', reason: 'report: reads books and ops_reports, sends the daily mail and writes system_config pipeline_health and the ops_reports reader-states counts (v3#461); page-counts.mjs is imported through reader-state.mjs for the readable rule' },
  { file: 'scripts/audit/hold-release-check.mjs', reason: 'audit: reads held books and their reasons, writes only its one GitHub issue (v2#7860); pipeline-hold.mjs is imported for its reason predicates' },
  { file: 'scripts/audit/page-count-audit.mjs', reason: 'audit: recounts a sample of books from pages and compares, writes only its one GitHub issue (v2#5331); page-counts.mjs is imported for the count pipeline' },
  { file: 'scripts/maintenance/book-cost-ledger.mjs', reason: 'report: reads ops_reports spend-vs-output rows, books and pages, writes only the ops_reports book-cost-ledger documents (v3 #1585); page-counts.mjs is imported for isReadableInEnglish, the readable rule' },
  { file: 'scripts/audit/translation-state-audit.mjs', reason: 'audit: recounts translation_state for a sample and compares, writes only its one GitHub issue (v2#5290); page-counts.mjs is imported for the rule' },
  { file: 'scripts/lib/translation-state-audit.mjs', reason: 'pure comparators for translation-state-audit.mjs, no database handle (v2#5290)' },
  { file: 'scripts/eval/quality-dashboard/build.mjs', reason: 'report: reads book and page counts, writes only its dashboard file and ops_reports' },
  { file: 'scripts/eval/quality-dashboard/trends.mjs', reason: 'report: reads book and page counts, writes only its own daily trend rows; no book or page writes' },
  { file: 'scripts/maintenance/rebuild-human-read-count-5048.mjs', reason: 'metadata: recomputes books.human_read_count from analytics_events, no step work (#5048); daily cron' },
  { file: 'scripts/maintenance/router-board-push.mjs', reason: 'report: reads the router table and repo crontabs, writes only ops_reports router-board:latest for /admin/router (#7913); the write libs come in through the lane constants router-binding.mjs imports from cli-ocr-lane.mjs' },
  { file: 'scripts/eval/lane-judge-sampler.mjs', reason: 'measurement: reads pages/books/page_revisions, writes only lane_judge_verdicts, lane_judge_runs and ops_reports (#7611); the write libs come in through the lane constants it imports from cli-ocr-lane.mjs' },
  { file: 'scripts/maintenance/backfill-printed-page-4291.mjs', reason: 'metadata: pages.printed_page fitted per book, no step work (#4291); daily cron --ocr-since=26h' },
  { file: 'scripts/workers/sync-worker.mjs', reason: 'the stamp writer: counters, translation_state and pipeline_next (#5477), and the label on scanner notice pages (v3#492); does no step work' },
  { file: 'scripts/workers/scheduler.mjs', reason: 'launcher; its stalled-image-job drain clears job bookkeeping, not steps' },
  { file: 'scripts/maintenance/public-domain-day.mjs', reason: 'publication: once a year (1 January) sets publication public on rights-withheld books whose listed public-domain date has arrived, through setPublicationMany; no step work, no model calls (v3#557)' },
  { file: 'scripts/analysis/assign-work-slugs.mjs', reason: 'metadata: books.work_slug' },
  { file: 'scripts/analysis/mint-local-work-ids.mjs', reason: 'metadata: books.work_id' },
  { file: 'scripts/enrichment/backfill-author-locations.mjs', reason: 'metadata: author geocodes' },
  { file: 'scripts/enrichment/backfill-thesaurus-author-locations.mjs', reason: 'metadata: author geocodes' },
  { file: 'scripts/enrichment/geocode-origin-by-tradition.mjs', reason: 'metadata: origin geocodes' },
  { file: 'scripts/enrichment/geocode-publication-places.mjs', reason: 'metadata: publication-place geocodes' },
  { file: 'scripts/maintenance/audit-language-mismatch.mjs', reason: 'metadata: language review flags' },
  { file: 'scripts/maintenance/backfill-author-canonical-links.mjs', reason: 'metadata: author canonical links' },
  { file: 'scripts/maintenance/classify-text-role.mjs', reason: 'metadata: books.text_role' },
  { file: 'scripts/maintenance/fix-broken-image-thumb.mjs', reason: 'display: thumbnail URLs' },
  { file: 'scripts/maintenance/rehost-walled-covers.mjs', reason: 'display: cover URLs moved from walled hosts to the R2 copy of the same page (#5448)' },
  { file: 'scripts/maintenance/seam-repair-6742/lean.mjs', reason: 'repair: minimal edge edits to served page translations at broken page joins, through writePageTranslation with a revision per page and an undo (#6742); no step work, skips held books; nightly cron, stops at the account\'s 60% weekly' },
  { file: 'scripts/maintenance/cover-frame-backfill.mjs', reason: 'display: books.thumbnail_frame (card crop), no step work (#6010); weekly cron' },
  { file: 'scripts/maintenance/backfill-cover-cards.mjs', reason: 'display: books.image_card, the 500px AVIF cover written to R2 beside the scan, no step work (#4342, #6920); daily cron' },
  { file: 'scripts/maintenance/mark-stale-translations.mjs', reason: 'marker: pages.translation_stale (#4927). Not a lane, but it is ACTUATION — the paid translate lanes read it' },
  { file: 'scripts/maintenance/withhold-stale-translations.mjs', reason: 'marker: withholds a stale page translation from readers' },
  { file: 'scripts/migration/backfill-display-images.mjs', reason: 'display: display image fields' },
  { file: 'scripts/workers/backfill-hires-gallery.mjs', reason: 'display: gallery hi-res fields' },
  { file: 'scripts/workers/generate-thumbnails.mjs', reason: 'display: page thumbnails' },
  { file: 'scripts/audit/pipeline-hold-drift.mjs', reason: 'read-only audit; imports hold/chained constants whose modules also export writers' },
  { file: 'scripts/workers/sync-books-catalog.mjs', reason: 'mirror: reads books, writes only the Supabase books_catalog mirror (#5288); imports catalogTranslationColumns() from page-counts.mjs, whose module also exports writers' },
  { file: 'scripts/maintenance/daily-digest.mjs', reason: 'read-only digest (#5441): reads usage stores, runs and logs, sends one message; imports RUNS_COLLECTION from translate-batch-seam.mjs, whose module also exports writers' },
  { file: 'scripts/audit/pipeline-next-step-audit.mjs', reason: 'read-only audit of books.pipeline_next (#5478); writes only its ops_reports row; imports nextStep() from pipeline-next-step.mjs, whose module also exports writers' },
  { file: 'scripts/audit/english-served-divergence.mjs', reason: 'read-only audit of the English served on English-original leaves (#7100); writes nothing; imports isEnglishOriginal() from page-counts.mjs, whose module also exports writers' },
  { file: 'scripts/maintenance/prewarm-browse.mjs', reason: 'read-only; imports read helpers from page-counts.mjs' },
  { file: 'scripts/workers/enrichment-snapshot.mjs', reason: 'read-only snapshot; imports read helpers from page-counts.mjs' },
  { file: 'scripts/audit/quality-sample-snapshot.mjs', reason: 'snapshot (v3#550): reads book_checks and served books, writes only ops_reports/quality-sample and ops_reports/qa-streams (v3#604: QA calls by stream for the week, read-only over book_checks, lane_judge_verdicts and pages); the writers are reached through imports of spare-paired-fifths.mjs and book-check-priority.mjs, whose draw code it does not run' },
  { file: 'scripts/workers/stage-coverage-snapshot.mjs', reason: 'read-only snapshot; imports read helpers from page-counts.mjs' },
  { file: 'src/app/api/cron/dashboard-snapshot/route.ts', reason: 'read-only snapshot; imports read helpers from src/lib/page-counts.ts' },
  { file: 'src/app/api/cron/social-post/route.ts', reason: 'posts a quote; imports src/lib/word-alignment.ts, whose writer it does not call' },
  { file: 'scripts/audit/librarian-citation-gauge.ts', reason: 'read-only gauge on l7a (#6946): judges Librarian page links, writes a JSONL line and a markdown row; imports page-text helpers whose modules also export writers' },
  { file: 'scripts/workers/librarian-citation-fixer.ts', reason: 'l7a, DRY-RUN (#6946): writes only librarian_citation_fixes proposals; imports page-text helpers whose modules also export writers' },
];

/**
 * The committed snapshots of every box's live crontab (#7301 item 4). The coverage test reads all of them, so a lane
 * that runs only from a box — a script outside the repo, or a repo script only one box schedules — fails CI.
 * Re-snapshot with `crontab -l` on the box and PR it (sync-crontab.sh reports main's drift daily).
 */
export const CRONTAB_SNAPSHOTS = [
  { box: 'main', file: 'scripts/workers/crontab.production' },
  { box: 'gex45', file: 'infrastructure/gex45-crontab' },
  { box: 'l7a', file: 'infrastructure/l7a-crontab' },
];

/**
 * Programs OUTSIDE this repo that a crontab snapshot runs and that are not lanes, each with why. A path here is
 * matched as a substring of the live line. Hand drivers of a lane go here until R6 (#5825) retires them; they
 * name the lane they drive. A new off-repo line that is neither here nor in a lane's `cron` fails the test.
 */
export const OFF_REPO_CRON = [
  { match: '/usr/local/bin/climits', reason: 'reads Claude subscription limits, no step work' },
  { match: '/root/agy-quota/meter.py', reason: 'meter for the agy quota (#6331, #6375): passive, makes no model calls' },
  { match: '/root/bin/box.sh', reason: 'job plumbing: pushes limits across the box mesh' },
  { match: '/root/bin/sync-concepts.sh', reason: 'not book or page work: syncs the concept knowledge bases' },
  { match: '/root/restic-transcripts.sh', reason: 'box backup of session transcripts, no step work' },
  { match: '/root/moltbook-', reason: 'not Source Library (moltbook)' },
  { match: '/root/restic-backup.sh', reason: 'box backup, no step work' },
  { match: '/root/bin/claude-job.sh', reason: 'job plumbing: starts or resumes headless jobs (a copy of scripts/workers/claude-job.sh); the work each job does is the lane it runs' },
  { match: '/root/bin/claude-rc.sh', reason: 'job plumbing: remote-control session at boot' },
  { match: '/root/bin/agy-wal-checkpoint.py', reason: 'disk: a copy of scripts/workers/agy-wal-checkpoint.py (#6223)' },
  { match: '/root/disk-alarm.sh', reason: 'disk: fallback copy of scripts/workers/disk-alarm.sh' },
  { match: '/root/bin/atlas-egress-meter.sh', reason: 'cost alarm: hand-placed copy of scripts/workers/atlas-egress-meter.sh, the cron fallback until the checkout has it; counts bytes from Atlas, no step work (#5189)' },
  { match: '/root/bin/disk-steward.sh', reason: 'disk: hand-placed copy of scripts/workers/disk-steward.sh, the cron fallback until the checkout has cold-r2.mjs (#6223)' },
  { match: '/data/vector-search/app/', reason: 'page-vector service on l7a (#6821): reads page_translations from Supabase, writes its own index; a deployed copy of scripts/workers/vector-search' },
  { match: '/root/jobs/cold-copy/chain-watchdog.sh', reason: 'gex45 watchdog for the v2#7708 cold copy chain: pages ntfy if the chain dies or stalls, exits at once when chain.pid is gone; no step work' },
  { match: '/root/work/sourcelibrary-ops/reports/progress-view/weekly-email.mjs', reason: 'report, no step work: the weekly progress email to Derek (ops repo, read-only against Mongo, one email; #1330, ops#19)' },
  { match: '/root/bin/ocr-filler.sh', reason: 'queues ONE chunk of the first gated OCR route in scripts/gpu/ocr-filler-routes.tsv on the gex45 GPU queue when it is empty (#6871; replaced the SigLIP2 requeue 2026-10-28); an installed copy of scripts/gpu/ocr-filler.sh. Writes no page text itself: each route\'s own lane applies its reads (first route: paddle-zh-lane.mjs, #7546)' },
];

/**
 * CRON ROWS (#8283): one row per page-work cron LINE on every box, so an old line cannot linger unseen. LANES says
 * what a code path may do; this says which scheduled line runs it, why (issue), on which route, who answers for it,
 * and when someone must look again. Seeded from the lane-audit-8283 inventory (2026-11-08,
 * https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/issues/8283#issuecomment-6726714864).
 *
 * pipeline-now-push.mjs judges every live line of each box against these rows hourly (judgeCronLine below) and
 * /admin/pipeline/now shows the red ones at the top; a weekly ntfy names them. Red is one of:
 *   UNREGISTERED   a live line of a page-work stage (JUDGED_STAGES) that no row matches;
 *   RETIRED BUT LIVE  a live line matching a `retired` row;
 *   PAST REVIEW    today is after the row's `review_by`;
 *   IDLE 7 DAYS    the row names the page stamp it writes (`writes`: pages.ocr.lane / translation.lane, else
 *                  .source) and the corpus wrote 0 pages under it in 7 days. Lane-level: rows sharing a stamp
 *                  are idle together. `paused` rows are not judged idle;
 *   MATCHES A RETIRED PATTERN  RETIRED_PATTERNS, unless the row lists the pattern id in `allow` with a reason;
 *   LOG SILENT     (#379) the line appends to a log (`>> file`) that has not been written for more than
 *                  LOG_SILENT_INTERVALS of the schedule's longest gap (cronMaxGapMin, over every live line that
 *                  appends to the same log): the two FT nightly lines (12 h apart, one log) are red 24 h after the
 *                  log's last write, a daily line after 48 h, a weekly line after 14 days. Judged on EVERY live line, registered or
 *                  not (the FT nightly that went 42 h silent on 2026-11-13..15, v3#376, has no stage in
 *                  JUDGED_STAGES). Not judged: a line with no log file yet whose row has no `since` (a new
 *                  line before its first run; with `since` it is judged from that day), a `paused` row, and the
 *                  lines in LOG_QUIET_OK, which write only when they act.
 *   FAILING        (v3#1153) the line's own log (not shared with another line) shows its last FAILING_RUNS runs, or
 *                  more, ending in the same crash (logFailing). Judged on every live line, `other` ones too: the
 *                  RunPod watchdog failed MODULE_NOT_FOUND 144 times a day for 14 days with a fresh log.
 *
 * match:     { script?: basename of the executed script, mode?: its subcommand, has?: substrings of the raw line }.
 *            Every key given must hold. First matching row wins, so the narrower row comes first.
 * status:    'current' | 'paused' (stopped for cause, stays stopped: a STOP file or a #PAUSED tag) | 'retired'.
 * route:     agy | GPU>agy | Opus | GPU>Opus (routing.md), or what else it is (none, Kraken, IA djvu, paid API).
 * owner:     who answers for the line. Derek, unless a named job does.
 * open:      an unanswered policy question (the audit's UNKNOWN rows); such rows get a short review_by.
 * since:     (optional, v3#604) the day the line was installed, yyyy-mm-dd. With it, a log that has NEVER been
 *            written is judged from that day (LOG SILENT once the line is overdue); without it such a line is
 *            not judged, because nothing tells a new line from a dead one.
 * Adding a cron line that does page work: add its row here in the same PR. Retiring one: set `retired`, keep the row.
 */
export const JUDGED_STAGES = ['ocr', 'translate', 'enrich', 'embed', 'orchestrator'];
export const BOX_ALIASES = { hetzner: 'main' };

const QUARTER = '2027-02-01';
const SOON = '2026-11-22';
export const CRON_ROWS = [
  // ── main ───────────────────────────────────────────────────────────────────────────────────────────
  { id: 'main-chained-tick', box: 'main', match: { script: 'translate-batch-worker.mjs', has: ['--tick'] }, issue: 8279, route: 'paid API (flash-lite Batch)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-08 (#8283, PR #8452): 46 runs dial-closed every tick, 0 written' },
  { id: 'main-chained-enrol', box: 'main', match: { script: 'translate-batch-worker.mjs', has: ['--enrol-auto'] }, issue: 8279, route: 'paid API (flash-lite Batch)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-08 (#8283, PR #8452): enrolment paused by NO-GO since 10-10' },
  { id: 'main-preview-stubs', box: 'main', match: { has: ['/root/preview-stubs-4719/driver.mjs'] }, issue: 4719, route: 'paid API (chained lane)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-08 (#8283, PR #8452)' },
  { id: 'main-routing-drift', box: 'main', match: { script: 'routing-drift.mjs' }, issue: 8331, route: 'none', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-08: script deleted by #8331' },
  { id: 'main-leaf-break-4523', box: 'main', match: { has: ['/root/leaf-break/fullrun-4523-watchdog.sh'] }, issue: 4523, route: 'Yigdzin (specialist)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-08: DONE-4523' },
  { id: 'main-cli-translate-opus', box: 'main', match: { script: 'cli-translate-lane.mjs', has: ['--engine=claude-opus-5-5'] }, lane: 'claude-opus-translate', writes: 'claude-opus-translate', issue: 7075, route: 'Opus', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'answered 2026-11-26 (v3#1131): it already keeps only the router cells bound to Opus. Run mode skips every book whose cell is not --engine (cli-translate-lane.mjs), and the one Opus cell is pali-cli-opus. Its log, 11-12..11-26: about 140 runs, 0 books touched. The 14,061 pages stamped claude-opus-translate in 30 days came from one-off cli-translate.mjs jobs, not this line' },
  { id: 'main-reader-request', box: 'main', match: { script: 'reader-request-lane.mjs' }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 7599, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-siku-translate', box: 'main', match: { script: 'siku-translate-lane.mjs' }, lane: 'agy-flash-translate', issue: 5600, route: 'agy', owner: 'Derek', review_by: '2026-12-08', status: 'paused', note: 'STOP file since the 2026-10-30 spot check (invented / wrong-leaf); stays stopped' },
  { id: 'main-first-reads', box: 'main', match: { script: 'cli-ocr-lane.mjs', mode: 'run', has: ['--cohort=visible-unread', '--languages=deu,fra', '--shard=2/3'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7701, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'German/French first reads, shard 2 of 3 (gex45 0, l7a 1); infrastructure/lanes.tsv first-read-deu-fra-main (#70)' },
  { id: 'main-first-read-translate', box: 'main', match: { script: 'cli-translate-lane.mjs', mode: 'finish', has: ['--frame=first-read'] }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 380, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'the gex45 first-read translation lane on main too; book_claims keep the two boxes off one book; lanes.tsv translate-first-read-main (#70)' },
  { id: 'main-cli-translate-finish', box: 'main', match: { script: 'cli-translate-lane.mjs', mode: 'finish' }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 8482, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'the gex45 finish lane on main too; book_claims keep the two boxes off one book; lanes.tsv translate-finish-main (#70)' },
  { id: 'main-cli-ocr-run', box: 'main', match: { script: 'cli-ocr-lane.mjs', mode: 'run' }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7089, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-cli-ocr-correct', box: 'main', match: { script: 'cli-ocr-lane.mjs', mode: 'correct' }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7558, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-10-28 (#7263, PR #7594): the correction lane runs on gex45' },
  { id: 'main-ia-ocr-nightly', box: 'main', match: { script: 'ia-ocr-nightly.mjs' }, writes: 'ia_djvu', issue: 8283, route: 'IA djvu (provisional text, agreement-gated; not a route)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'answered 2026-11-26 (v3#1131): kept, as provisional free text, not a fifth route, so routing.md (generated from the router table) does not name it. English Archive imports stay held at import (book-process.md, #5124). 30 days: 3,626 pages stamped ia_djvu, $0, no model call; 3 nights of the last 14 died on a Mongo timeout' },
  { id: 'main-pre-ocr-dupe', box: 'main', match: { script: 'pre-ocr-dupe-screen-nightly.sh' }, issue: 8283, route: 'none (holds duplicate printings)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-syriac-kraken', box: 'main', match: { script: 'syriac-kraken-relaunch.sh' }, lane: 'kraken-syriac', writes: 'kraken-syriac', issue: 4883, route: 'Kraken (named exception)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-20 (#403): 0 pages written in 30 days; cron line removed, lane code kept' },
  { id: 'main-paddle-fleet', box: 'main', match: { has: ['/root/paddle-zh-5600/fleet-cron.sh'] }, lane: 'paddle-zh', issue: 5600, route: 'GPU', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-26 (v3#1131): fleet-state done since 2026-10-05, line commented out on live 2026-11-11, /root/paddle-zh-5600 gone; 0 pages, $0 in 30 days. The paddle-zh lane `cron` entry went with it' },
  { id: 'main-runpod-watchdog', box: 'main', match: { has: ['runpod-pod-watchdog.mjs'] }, lane: 'paddle-zh', issue: 5600, route: 'GPU (watchdog)', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-26 (v3#1131): its script dir /root/paddle-zh-5600 is gone; every run since 2026-11-12 failed MODULE_NOT_FOUND (about 144 a day), 0 pods watched, $0' },
  { id: 'main-tengyur-6361', box: 'main', match: { has: ['/root/tengyur-cli-6361/watchdog.sh'] }, issue: 6361, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'retired', note: 'retired 2026-11-26 (v3#1131): finished, not abandoned. Both stages applied 2026-10-10/11 (17,135 + 6,492 pages; 2 pages, vol 96 p.24 and vol 112 p.269, keep the stored English), per v2#6361. The watchdog exited at its STOP every 20 min since; 0 pages, $0 in 30 days' },
  { id: 'main-enrich-batch', box: 'main', match: { script: 'enrich-worker.mjs', has: ['--batch'] }, lane: 'enrich-worker-batch', issue: 2141, route: 'paid API (flash-lite Batch, --max-usd)', owner: 'Derek', review_by: QUARTER, status: 'current', allow: { 'paid-flash-lite': 'paid flash-lite within a dial is allowed (Derek, #8279); scoped to an open envelope' } },
  { id: 'main-enrich-agy', box: 'main', match: { script: 'enrich-worker.mjs', has: ['--agy'] }, lane: 'agy-flash-enrich', issue: 7628, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-enrich-metadata', box: 'main', match: { has: ['backfill-printed-page-4291.mjs'] }, issue: 4291, route: 'none (printed page numbers)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-hires-gallery', box: 'main', match: { script: 'backfill-hires-gallery.mjs' }, issue: 8283, route: 'none (display fields)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-author-geo', box: 'main', match: { script: 'backfill-thesaurus-author-locations.mjs' }, issue: 8283, route: 'none (metadata)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-place-geo', box: 'main', match: { script: 'geocode-publication-places.mjs' }, issue: 8283, route: 'none (metadata)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-enrichment-snapshot', box: 'main', match: { script: 'enrichment-snapshot.mjs' }, issue: 8283, route: 'none (read-only snapshot)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-embed-gemini', box: 'main', match: { script: 'embed-gemini.mjs' }, issue: 8283, route: 'paid API (Gemini embeddings, envelope-funded)', owner: 'Derek', review_by: '2026-12-10', status: 'current', note: 'answered 2026-11-26 (v3#1131): inside the doctrine, named in spend-controls.md. Provisional review date: its envelope embed-sitewide-2026-10 ($121.17 of $120) has dispatched nothing since 2026-11-17 and expires 2026-11-26; about 440K chunks embedded 11-12..11-17; 1,123 books wait. Funding it again is Derek\'s (DECISION on v3#1131)' },
  { id: 'main-embed-site', box: 'main', match: { script: 'embed-site-pages.mjs' }, issue: 8283, route: 'embeddings (site pages)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-embed-images', box: 'main', match: { script: 'image-embeddings-cron.mjs' }, issue: 8283, route: 'embeddings (images)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-scheduler', box: 'main', match: { script: 'scheduler.mjs' }, issue: 8283, route: 'router (orchestrator, dial closed; translate-worker, enrich-worker, preview-ocr, ocr-submit removed 2026-11-20, #403)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'reviewed 2026-11-26 (v3#1131): about 720 runs a day, 0 error lines in 14 days of logs; spawns the orchestrator phases, collectors and enrich/image workers, no paid page dispatch' },
  { id: 'main-orchestrator-finalize', box: 'main', match: { script: 'pipeline-orchestrator.mjs' }, issue: 8283, route: 'none (Phase 9 finalize)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  // QA / flags on main (qc is judged only when a row or a pattern matches)
  { id: 'main-mark-stale', box: 'main', match: { script: 'mark-stale-translations.mjs' }, issue: 4927, route: 'none (staleness flags)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-leak-check', box: 'main', match: { script: 'new-translation-leaks.mjs' }, issue: 8414, route: 'none (neighbour-leak detector, sees page breaks)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'main-corpus-audit-draw', box: 'main', match: { script: 'monthly-draw.sh' }, issue: 5301, route: 'Opus (judge)', owner: 'Derek', review_by: SOON, status: 'retired', note: 'retired 2026-11-15 (v3#381): the daily paired-fifths lane reads the corpus; the script exits unless TCA_RUN_RETIRED=1' },
  { id: 'main-convergent-audit', box: 'main', match: { script: 'convergent-audit-weekly.sh' }, issue: 8632, route: 'Gemini (second read, agy)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'reviewed 2026-11-26 (v3#1131): 4 Monday runs in 30 days, digest posted on v2#8632 each, agy only ($0). On 11-23 the risk pool was not rebuilt (main has no scikit-learn); the draw refuses a pool older than 21 days. Since v3#381 the Monday weekly loop only (labels over book_checks, repair queue, second read, digest, risk pool); single-page reads need AUDIT_READ=1',
    allow: { 'single-page-qa': 'reads no single pages by default since v3#381 (AUDIT_READ=0): the scheduled run is the #8632 loop over the paired-fifths book_checks' } },
  // Not page work (stage research / none), registered so the brief and LOG SILENT name an owner (#379).
  { id: 'main-ft-nightly', box: 'main', match: { script: 'nightly.sh', has: ['ft-search'] }, issue: 7598, route: 'Sonnet claude -p (subscription, meter-guard FT_CAPW=70)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'two lines, 01:30Z team@ and 13:30Z derek@, one log; wrapped so a failure before nightly.sh logs and pages (v3#376)' },
  // Before main-morning-brief: the first matching row wins, and both lines carry --brief.
  { id: 'main-brief-push', box: 'main', match: { script: 'situation.mjs', has: ['--brief', '--push'] }, issue: 404, route: 'none (read-only; writes one ops_reports document)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'hourly at :17; ops_reports brief:latest for the block on /admin/work' },
  { id: 'main-machines-check', box: 'main', match: { script: 'machines-check.mjs' }, issue: 630, route: 'none (read-only provider lists; one ntfy alarm on a mismatch)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-20', note: 'daily 06:05Z; infrastructure/machines.json against Hetzner Cloud, Scaleway, RunPod; writes ops_reports machines:truth' },
  { id: 'main-data-registry-check', box: 'main', match: { script: 'data-registry-check.mjs' }, issue: 716, route: 'none (metadata reads only; one ntfy alarm on a mismatch)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-21', note: 'daily 06:35Z; infrastructure/data-registry.json against MongoDB bookstore and Supabase public; writes ops_reports data-registry:truth' },
  { id: 'main-machines-heartbeat', box: 'main', match: { script: 'machines-heartbeat.mjs', has: ['--ssh'] }, issue: 630, route: 'none (read-only ssh probe; writes ops_reports machine:<name>)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-20', note: 'every 5 min; the database and web boxes (heartbeat ssh-from-main in machines.json)' },
  { id: 'main-web-origin-stop', box: 'main', match: { script: 'web-origin-fallbacks.mjs' }, issue: 834, route: 'none (reads the Worker\'s counters; one staff request through the Worker per run)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-25', note: 'every 5 min; the stop for the web-origin Worker (#884, #933): pages on a change of level, never changes PERCENT' },
  { id: 'main-web-box-errors', box: 'main', match: { script: 'web-box-errors.mjs' }, issue: 1000, route: 'none (read-only ssh probe of the web boxes\' logs; counts only)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-25', note: 'every 5 min; 5xx and error lines per web box over 15 min, pages on a change, and on a nightly log copy over 50 h old' },
  { id: 'main-web-box-release', box: 'main', match: { script: 'web-box-release.mjs' }, issue: 903, route: 'none (read-only ssh probe of the web boxes\' deploy state; one git ls-remote)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-12-02', note: 'every 5 min; each web box\'s live release against the release branch; pages when a box is 20 min behind, held, or its deploy timer cannot run' },
  { id: 'main-web-box-logs', box: 'main', match: { script: 'ship-logs-from-main.sh' }, issue: 1000, route: 'none (copies log files box to bucket over ssh; no page text)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-25', note: 'daily 01:20Z; sl-web-2/3 logs to the private bucket through sl-web-4, which holds the key' },
  { id: 'main-morning-brief', box: 'main', match: { script: 'situation.mjs', has: ['--brief'] }, issue: 379, route: 'none (read-only report to ntfy)', owner: 'Derek', review_by: QUARTER, status: 'current', note: '07:23 Europe/Amsterdam, both 05:23Z and 06:23Z fire; the script sends only at 07 local' },

  // ── gex45 ──────────────────────────────────────────────────────────────────────────────────────────
  { id: 'gex45-catalogue-claude', box: 'gex45', match: { script: 'catalogue-agy-lane.mjs', has: ['--engine=claude'] }, lane: 'claude-haiku-catalogue', issue: 1925, route: 'claude-haiku (subscription)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'catalogue details on Haiku while agy is suspended (Derek 2026-12-07); --spend-holds admits held books whose hold waits on a priced decision' },
  { id: 'gex45-catalogue-agy', box: 'gex45', match: { script: 'catalogue-agy-lane.mjs' }, lane: 'agy-flash-catalogue', issue: 494, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'English titles and catalogue details for books past archive_complete (Derek 2026-11-18)' },
  { id: 'cloudlayer-images-agy', box: 'cloudlayer', match: { script: 'images-agy-queue.mjs' }, lane: 'agy-flash-images', issue: 437, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'pictures queue on agy (Derek 2026-11-18 "get the images done")' },
  { id: 'gex45-cli-translate', box: 'gex45', match: { script: 'cli-translate-lane.mjs', mode: 'run' }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 7075, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'gex45-cli-translate-stale', box: 'gex45', match: { script: 'cli-translate-lane.mjs', mode: 'stale' }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 7263, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'gex45-first-read-translate', box: 'gex45', match: { script: 'cli-translate-lane.mjs', mode: 'finish', has: ['--frame=first-read'] }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 380, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'new books first (Derek 2026-11-15): English for books held "published as scans" that the first-read lanes read; the hold stays' },
  { id: 'gex45-cli-translate-finish', box: 'gex45', match: { script: 'cli-translate-lane.mjs', mode: 'finish' }, lane: 'agy-flash-translate', writes: 'agy-flash-translate', issue: 8482, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'finish books first (Derek 2026-11-10): idle visible books, >= 80% translated first' },
  { id: 'gex45-latin-first', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'latin-first' }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7263, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'one line a pool (default, james, milo); --quality=flagged since 2026-11-15 (#380): finish steps, then re-reads only of flagged pages' },
  { id: 'gex45-first-reads', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'run', has: ['--cohort=visible-unread'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7701, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'l7a-first-reads', box: 'l7a', match: { script: 'cli-ocr-lane.mjs', mode: 'run', has: ['--cohort=visible-unread', '--languages=deu,fra', '--shard=1/3'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7701, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'German/French first reads, shard 1 of 3 (gex45 0, main 2); infrastructure/lanes.tsv first-read-deu-fra-l7a (#70)' },
  { id: 'l7a-first-reads-other', box: 'l7a', match: { script: 'cli-ocr-lane.mjs', mode: 'run', has: ['--cohort=visible-unread', '--languages=eng,spa,ita,rus'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 7701, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'first reads in the languages no other lane reads (English, Spanish, Italian, Russian), one page a call; no router cell, so the agy default; infrastructure/lanes.tsv first-read-other-l7a (#70)' },
  { id: 'gex45-finish-first-reads', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'run', has: ['--cohort=finish'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 8482, route: 'agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'unread pages of books >= 80% translated, German and French' },
  { id: 'gex45-armc-first-read', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'armc-plan', has: ['--frame=first-read'] }, lane: 'agy-flash-ocr', issue: 7701, route: 'GPU>agy', owner: 'Derek', review_by: '2026-12-08', status: 'paused', note: 'paused 2026-11-04 at 19% yield; stays paused' },
  { id: 'gex45-armc-campaign', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'armc-plan', has: ['--frame=campaign'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 8049, route: 'GPU>agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: '62% of taken pages written (2026-11-08); not the first-read cause' },
  { id: 'gex45-armc-euro', box: 'gex45', match: { script: 'cli-ocr-lane.mjs', mode: 'armc-plan', has: ['--frame=euro'] }, lane: 'agy-flash-ocr', writes: 'agy-flash-ocr', issue: 6871, route: 'GPU>agy', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'es19 / fr19: 82% written (2026-11-08)' },
  { id: 'gex45-gpu-queue', box: 'gex45', match: { has: ['/root/bin/gpu-queue.sh'] }, issue: 6871, route: 'GPU drafts (PERO / LightOn / Paddle)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'gex45-gpu-sample', box: 'gex45', match: { script: 'gpu-sample.sh' }, issue: 630, route: 'none (reads nvidia-smi; one line a minute)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-21', note: 'GPU use for the machines table; files in /var/log/sourcelibrary/gpu-use' },
  { id: 'gex45-ocr-filler', box: 'gex45', match: { has: ['/root/bin/ocr-filler.sh'] }, issue: 6871, route: 'GPU drafts', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'gex45-withhold-stale', box: 'gex45', match: { script: 'withhold-stale-translations.mjs' }, issue: 4927, route: 'none (withholding)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'gex45-page-integrity-draw', box: 'gex45', match: { script: 'page-integrity-draw.mjs' }, issue: 8040, route: 'Opus (judge)', owner: 'Derek', review_by: SOON, status: 'retired', note: 'retired 2026-11-15 (v3#381): the daily paired-fifths lane reads served books; the script exits unless --run-retired' },

  // ── l7a ────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'l7a-refused-pages', box: 'l7a', match: { script: 'refused-pages.mjs' }, lane: 'claude-opus-ocr', writes: 'claude-opus-ocr', issue: 7170, route: 'Opus', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'Opus only since v3#1131 (2026-11-26): READER_OVERRIDE in refused-pages.mjs runs the four Sonnet charts as Opus, the default taken on v2#8283 decision 4 (triage #8551). 30 days to 11-26: 742 Sonnet and 30,043 Opus pages stamped claude-opus-ocr (all writers); 2,645 refused pages wait in visible or held books' },
  { id: 'l7a-lane-judge-nightly', box: 'l7a', match: { script: 'lane-judge-sampler.mjs', mode: 'nightly' }, issue: 7611, route: 'Opus (judge)', owner: 'Derek', review_by: QUARTER, status: 'paused', note: 'stopped by Derek 2026-11-25 (v3#604, PR #946): 403 Opus calls a week, 0 router evidence in the week to 11-23. The pair shape was tested and not adopted (PR #676: more lenient, 9 accepts gained, 0 lost). The line is commented out on l7a; restart = uncomment. Reviewed v3#1131' },
  { id: 'l7a-lane-judge-weekly', box: 'l7a', match: { script: 'lane-judge-sampler.mjs', mode: 'weekly-pr' }, issue: 7611, route: 'none (weekly report)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'l7a-quality-sample-weekly', box: 'l7a', match: { script: 'paired-fifths-daily.sh', mode: 'day' }, issue: 550, route: 'Opus (judge)', owner: 'Derek', review_by: QUARTER, status: 'current', since: '2026-11-19', note: 'weekly quality-sample round (v3#550): 80 uniform books, <= 400 calls, 85% pace guard, 10 planted controls; writes book_checks and quality_sample_rounds only' },
  { id: 'l7a-quality-sample-snapshot', box: 'l7a', match: { script: 'quality-sample-snapshot.mjs' }, issue: 550, route: 'none (ops_reports snapshot)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  // ── cloudlayer ─────────────────────────────────────────────────────────────────────────────────────
  // No page-text lines (2026-11-08). The daily QA lane writes book_checks only (v3#381, Derek 2026-11-15).
  { id: 'cloudlayer-paired-fifths-daily', box: 'cloudlayer', match: { script: 'paired-fifths-daily.sh', mode: 'day' }, issue: 381, route: 'Opus (judge)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'paired-fifths book check, 40 books a day, <= 200 calls, 85% pace guard; writes book_checks only. Since v3#627 it also re-checks up to 20 wrong-leaf-repaired pages a day out of the risk stratum (repair-recheck.mjs), which puts a page scored worse back: transcription restored from its page_revisions snapshot, English withheld, book held' },
  { id: 'cloudlayer-paired-fifths-week', box: 'cloudlayer', match: { script: 'paired-fifths-daily.sh', mode: 'week' }, issue: 381, route: 'none (weekly pooled comment)', owner: 'Derek', review_by: QUARTER, status: 'current' },
  { id: 'cloudlayer-production-pairs-judge', box: 'cloudlayer', match: { script: 'paired-fifths-check.mjs', has: ['--pairs-only'] }, issue: 1570, route: 'Opus (judge)', owner: 'Derek', review_by: QUARTER, status: 'current', note: 'the production pairs judge round (#1381, #1549): waiting paired pages only, <= 50 calls a day, inside production-pairs.json judge.weekly_cap; writes lane_judge_verdicts test rows only (never served text); logs its claude-p meter before and after' },
];

/**
 * Shapes doctrine has retired (#8283). A live line matching one is red unless its row `allow`s the id with a reason.
 */
export const RETIRED_PATTERNS = [
  { id: 'paid-flash-lite', test: /translate-batch-worker\.mjs[^#]*--chained|batch-(?:ocr|translate)-async|enrich-worker\.mjs[^#]*--batch/,
    why: 'paid flash-lite lane: everything on agy; paid flash-lite only within a dial (Derek, PR #8279)' },
  { id: 'single-page-qa', test: /lane-judge-sampler\.mjs[^#]*\bnightly\b|translation-corpus-audit\/monthly-draw|page-integrity-draw\.mjs|convergent-audit-weekly/,
    why: 'QA that never sees a page break: every QA or book check reads paired fifths (#8405, PR #8411)' },
];

/**
 * What SESSIONS READ (docs, skills, commands), as opposed to what RUNS (#8283). RETIRED_PATTERNS are cron-line
 * shapes; a doc rarely quotes one verbatim, so DOC_RETIRED_EXTRA adds the phrases a doc uses to teach the same
 * retired approach. A doc matching either list must carry a SUPERSEDED/RETIRED banner near its top.
 */
export const DOC_RETIRED_EXTRA = [
  { id: 'gemini-batch-default', test: /Gemini Batch API|batch-(?:ocr|translate)-async|gemini-3\.1-flash-lite-preview/i,
    why: 'the paid Gemini Batch API / flash-lite-preview is no longer a route: agy, GPU>agy, Opus, GPU>Opus (docs/routing.md)' },
];

export const BANNER_WINDOW_LINES = 15;
const BANNER_RE = /\b(SUPERSEDED|RETIRED)\b/;

/** Ids of the retired patterns a doc's text matches. */
export function retiredPatternsIn(text) {
  const t = String(text);
  return [...RETIRED_PATTERNS, ...DOC_RETIRED_EXTRA].filter((p) => p.test.test(t)).map((p) => p.id);
}

/** True when a SUPERSEDED/RETIRED banner sits in the first BANNER_WINDOW_LINES lines. */
export function hasRetiredBanner(text) {
  return String(text).split('\n').slice(0, BANNER_WINDOW_LINES).some((l) => BANNER_RE.test(l));
}

const basename = (p) => (p ? String(p).split('/').pop() : null);

// ── schedule gaps (#379; moved from scripts/maintenance/situation.mjs, which re-exports them)

function cronField(spec, lo, hi) {
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const [range, stepS] = part.split('/');
    const step = stepS ? Number(stepS) : 1;
    let a = lo, b = hi;
    if (range !== '*') { const [x, y] = range.split('-').map(Number); a = x; b = y ?? (stepS ? hi : x); }
    if (![a, b, step].every(Number.isFinite) || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** Minutes-of-week a schedule fires at; 'month' when pinned to days of the month or months; null when unreadable. */
function cronFires(schedule) {
  const f = String(schedule || '').trim().split(/\s+/);
  if (f.length < 5) return null;
  const [m, h, dom, mon, dow] = f;
  if (dom !== '*' || mon !== '*') return 'month';
  const M = cronField(m, 0, 59), H = cronField(h, 0, 23), D = cronField(dow, 0, 7);
  if (!M || !H || !D || !M.size || !H.size || !D.size) return null;
  if (D.has(7)) D.add(0);
  const fires = [];
  for (let d = 0; d < 7; d++) if (D.has(d)) for (const hh of H) for (const mm of M) fires.push(d * 1440 + hh * 60 + mm);
  return fires.length ? fires : null;
}

/**
 * The longest gap, in minutes, between two runs of a cron schedule over a week; null when it cannot be read
 * (@reboot, names). A schedule pinned to days of the month or months is called a month. Given several schedules
 * (lines that append to ONE log), the longest gap between runs of any of them.
 */
export function cronMaxGapMin(schedule) {
  const all = (Array.isArray(schedule) ? schedule : [schedule]).map(cronFires);
  const fires = [...new Set(all.filter(Array.isArray).flat())].sort((a, b) => a - b);
  if (!fires.length) return all.includes('month') ? 31 * 1440 : null;
  let gap = fires[0] + 7 * 1440 - fires[fires.length - 1];
  for (let i = 1; i < fires.length; i++) gap = Math.max(gap, fires[i] - fires[i - 1]);
  return gap;
}

/** LOG SILENT (#379): red when the log is older than this many of the line's own longest gaps. */
export const LOG_SILENT_INTERVALS = 2;

/**
 * Lines whose log is written only when they ACT, so a quiet log is the healthy state. Each is a substring of the
 * live line, with why. A line here is never LOG SILENT; give it a heartbeat line and remove it to have it judged.
 */
export const LOG_QUIET_OK = [
  { match: 'archive-lanes-revive.sh', reason: 'logs only when it (re)starts a lane or reports a blocked one; a quiet log means every lane is up' },
  { match: '/root/bin/gpu-queue.sh run', reason: 'every 5 min; exits without a word while a task holds the runner lock (tasks run up to 6 h) or when nothing is pending' },
  { match: '/root/bin/ocr-filler.sh run', reason: 'every 10 min; adds nothing and logs nothing while the GPU queue has work pending or running' },
  { match: 'gpu-sample.sh', reason: 'writes its minute line to /var/log/sourcelibrary/gpu-use/<day>.tsv; its own log gets errors only (v3#630)' },
];

const fmtH = (min) => (min < 90 ? `${Math.round(min)} min` : min < 72 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} days`);

/** The LOG_QUIET_OK entry a line (its raw command, or its script path and mode) matches, or undefined. */
export const logQuietOk = (text) => LOG_QUIET_OK.find((q) => String(text).includes(q.match));

/**
 * The LOG SILENT verdict for one live line, or null. `logAt` is the log file's mtime (ISO or Date), null when the
 * file does not exist. A log never written is judged only when the row says when the line was installed (`since`,
 * v3#604): then it is silent once the line is overdue counted from that day; without `since` it is not judged
 * (nothing tells a new line from a dead one). `logSchedules` are the schedules of
 * every live line appending to the same log (the two FT nightly lines share nightly.log, so the log is due every
 * 12 h, not every 24 h); default: this line's own.
 */
export function logSilent(line, { now = new Date(), logAt = null, row = null, logSchedules = null } = {}) {
  if (line.disabled || line.one_shot || row?.status === 'paused') return null;
  if (!logAt && !(row?.since && />>\s*\S/.test(String(line.cmd)))) return null;   // no log file: judged only with an install date, and only a line that appends to a log
  if (logQuietOk(line.cmd)) return null;
  const gap = cronMaxGapMin(logSchedules?.length ? logSchedules : line.schedule);
  if (gap == null) return null;
  const age = (new Date(now).getTime() - new Date(logAt ?? `${row.since}T00:00:00Z`).getTime()) / 60000;
  if (!(age > LOG_SILENT_INTERVALS * gap)) return null;
  return logAt
    ? { flag: 'LOG SILENT', why: `log last written ${fmtH(age)} ago; it is due at least every ${fmtH(gap)}` }
    : { flag: 'LOG SILENT', why: `log never written; the line was installed ${row.since} and is due at least every ${fmtH(gap)}` };
}

/**
 * FAILING (v3#1153): how many runs in a row a line's log shows ending in the same crash. Cron records no exit status
 * on any box (measured 2026-11-26: 163 of main's 177 live lines append to a log, none writes `$?`), so the log is
 * what there is. A crash leaves its own last line: Node's `Node.js vNN` after an uncaught error, Python's exception
 * line after a traceback, the shell's `…: not found` / `No such file or directory` / `Permission denied`.
 * The log is cut into segments, each ending at one of those lines; counting back from the newest, segments that read
 * the same once digits are folded are runs that crashed alike with nothing else written between them. A run that
 * wrote anything else (a success line, a different error) ends the count, and output after the last crash means the
 * newest run did not crash. A segment that holds other lines and then the whole same crash is counted as the streak's
 * oldest run (it wrote first, then crashed), and the count stops there; one the tail cut through is not counted.
 */
export const FAILING_RUNS = 3;
/** Bytes of the log's end that FAILING reads (a Node MODULE_NOT_FOUND crash is about 700 bytes). */
export const FAILING_TAIL_BYTES = 64 * 1024;
const CRASH_END = [
  /^Node\.js v\d+/,
  /: (?:not found|command not found|No such file or directory|Permission denied)$|: can't cd to /,
];
const isIndented = (l) => /^\s/.test(l);

/** Pure. `tail` is the end of one log. Returns { runs, error } (runs = 0 when the newest run did not crash). */
export function crashStreak(tail) {
  const lines = String(tail ?? '').split('\n');
  const ends = [];
  let inTrace = false;
  lines.forEach((l, i) => {
    if (/^Traceback \(most recent call last\):/.test(l)) { inTrace = true; return; }
    if (inTrace && /^(?:During handling of|The above exception)/.test(l)) return;   // a chained traceback goes on
    if (inTrace && l.trim() && !isIndented(l)) { inTrace = false; ends.push(i); return; }   // Python's exception line
    if (CRASH_END.some((re) => re.test(l))) ends.push(i);
  });
  if (!ends.length) return { runs: 0, error: null };
  if (lines.slice(ends[ends.length - 1] + 1).some((l) => l.trim())) return { runs: 0, error: null };
  const fold = (seg) => seg.map((l) => l.trim()).filter(Boolean).join('\n').replace(/0x[0-9a-f]+/gi, '#').replace(/\d+/g, '#');
  const segs = ends.map((e, k) => fold(lines.slice(k ? ends[k - 1] + 1 : 0, e + 1)));
  const last = segs[segs.length - 1];
  let runs = 0;
  for (let k = segs.length - 1; k >= 0; k--) {
    if (segs[k] === last) { runs++; continue; }
    // Other output before the same crash: a run that wrote first and then crashed, the oldest of the streak.
    if (segs[k].endsWith(`\n${last}`)) runs++;
    break;
  }
  // The error a reader acts on: the first `…Error…: …` line of the newest crash, else its last line.
  const seg = lines.slice(ends.length > 1 ? ends[ends.length - 2] + 1 : 0, ends[ends.length - 1] + 1).map((l) => l.trim()).filter(Boolean);
  const errLine = seg.find((l) => /^(?:[\w.]*(?:Error|Exception)\b|Error\b)[^\n]*:/.test(l)) ?? seg[seg.length - 1];
  const code = seg.join(' ').match(/code: '([A-Z_]+)'/)?.[1];
  return { runs, error: `${errLine}${code && !errLine.includes(code) ? ` (${code})` : ''}` };
}

/**
 * The FAILING verdict for one live line, or null: its last FAILING_RUNS runs (or more) in the log ended in the same
 * crash. Judged only where the tail is this line's alone: a log shared by several lines (cron-caller.log) interleaves
 * their runs. A LOG_QUIET_OK line writes only when it acts, so crashes with nothing between them say nothing there.
 */
export function logFailing(line, { logTail = null, logSchedules = null } = {}) {
  if (line.disabled || line.one_shot || !logTail) return null;
  if (logSchedules && logSchedules.length > 1) return null;
  if (logQuietOk(line.cmd)) return null;
  const { runs, error } = crashStreak(logTail);
  if (runs < FAILING_RUNS) return null;
  return { flag: 'FAILING', why: `the last ${runs} runs in its log all ended in the same crash: ${String(error).slice(0, 160)}` };
}

/** The CRON_ROWS row a live line belongs to, or null. `line` carries { cmd, script, mode }; `box` may be an alias. */
export function cronRowFor(box, line) {
  const b = BOX_ALIASES[box] ?? box;
  return CRON_ROWS.find((r) => r.box === b
    && (!r.match.script || basename(line.script) === r.match.script)
    && (!r.match.mode || line.mode === r.match.mode)
    && (r.match.has ?? []).every((s) => String(line.cmd).includes(s))) ?? null;
}

/**
 * The red verdicts for one live cron line (#8283): [{ flag, why }], empty when the line is fine or switched off.
 * `laneTotals` is pages written per stamp over the last 7 days ({ 'agy-flash-ocr': 280474, … }), or null when
 * unknown (then IDLE is not judged). A disabled or one-shot line is never red.
 */
export function judgeCronLine(box, line, { now = new Date(), laneTotals = null, logAt = null, logSchedules = null, logTail = null } = {}) {
  if (line.disabled || line.one_shot) return [];
  const row = cronRowFor(box, line);
  const red = [];
  const silent = logSilent(line, { now, logAt, row, logSchedules });
  if (silent) red.push(silent);
  const failing = logFailing(line, { logTail, logSchedules });
  if (failing) red.push(failing);
  if (!row) {
    if (JUDGED_STAGES.includes(line.stage)) red.push({ flag: 'UNREGISTERED', why: 'no CRON_ROWS row in scripts/lib/lanes.mjs matches this line' });
  } else {
    if (row.status === 'retired') red.push({ flag: 'RETIRED BUT LIVE', why: row.note ?? `row ${row.id} is retired` });
    if (row.review_by && now.toISOString().slice(0, 10) > row.review_by) red.push({ flag: 'PAST REVIEW', why: `review_by ${row.review_by}${row.open ? `: ${row.open}` : ''}` });
    // #2182: a line whose own log ends on the engines.json skip line is off, not idle (pipeline-now-push marks it `off`)
    const off = !(logSchedules && logSchedules.length > 1) && engineOffLine(logTail);
    if (!off && row.status === 'current' && row.writes && laneTotals && !(laneTotals[row.writes] > 0)) red.push({ flag: 'IDLE 7 DAYS', why: `0 pages stamped ${row.writes} in 7 days` });
  }
  for (const p of RETIRED_PATTERNS) {
    if (p.test.test(String(line.cmd)) && !row?.allow?.[p.id]) red.push({ flag: 'MATCHES A RETIRED PATTERN', why: `${p.id}: ${p.why}` });
  }
  return red;
}

/**
 * The lane a page write belongs to, from the registry (#7301 item 3): the name of the lane whose `stamps` names
 * this field, this call_site and (when the stamp splits a writer) this engine family, else null. Called by
 * ocrProvenance / translationProvenance (write-provenance.mjs) for every writer that goes through them, and by the
 * specialist `$set` builders with their own call_site. null means the writer is not a registered stamped lane, and
 * no `lane` field is written.
 */
export function laneForWrite(field, engine) {
  if (!engine || typeof engine !== 'object' || !engine.call_site) return null;
  for (const l of LANES) {
    for (const s of l.stamps ?? []) {
      if (s.field === field && s.call_site === engine.call_site && (!s.engine || s.engine === (engine.name ?? 'gemini'))) return l.name;
    }
  }
  return null;
}

/** A lane by name, or undefined. */
export const laneByName = (name) => LANES.find((l) => l.name === name);

/** Every file a lane or an exemption names, for the coverage test. */
export function registeredFiles() {
  const s = new Set(EXEMPT.map((e) => e.file));
  for (const l of LANES) for (const f of l.files) s.add(f);
  return s;
}

/** Lanes that serve a step, for the page: step → lane names. */
export function lanesByStep() {
  const out = Object.fromEntries(LANE_STEPS.map((s) => [s, []]));
  for (const l of LANES) out[l.serves].push(l.name);
  return out;
}

/**
 * STOP ROWS (#8283, Phase 1 item 1 of #5302): every stop, hold and route-off gets an owner and a review date. A STOP
 * file written for a good reason (a spot check found invented text) is correct on the day it is written and, with no
 * owner, becomes a permanent stall beside idle capacity (the Siku STOP stood from 2026-10-30, the Latin GPU route was
 * off from 2026-11-04, the paid translate gate sat at NO-GO from 2026-10-10). This is the CRON_ROWS idea applied to stops.
 *
 * OBSERVE ONLY. pipeline-now-push.mjs DISCOVERS the stops that exist (read-only), judgeStops() below matches each to a
 * row, and /admin/pipeline/now shows the red ones. Nothing here sets or lifts a stop: lifting stays a human or
 * measured-test decision (containment-on-finding.md). To clear a flag: give the row an `issue` and move `review_by`
 * WITH a reason in `why`, or lift the stop and DELETE its row (a row whose stop is gone reads STALE ROW).
 *
 * kind:      stop-file    a STOP* file under a lane/job directory (match.path: absolute path or a glob with `*`);
 *            route-off    a route switched off in /root/bin/ocr-filler-routes.tsv on gex45 (match.route);
 *            hold-reason  a `pipeline_auto.hold` reason carried by books in the latest pipeline_next_daily report
 *                         (match.reason; the report's `issue` is the hold's own owner, copied here);
 *            quality-gate a quality_gates row with verdict NO-GO (match.gate).
 *            (envelopes are not discovered yet: nothing the pusher already reads names one.)
 * box:       where the stop lives: a CRON_ROWS box, or 'corpus' for hold-reason and quality-gate.
 * issue:     the owner issue, or null = NO OWNER (red). review_by: the day someone must look again.
 * Flags (judgeStops): UNREGISTERED (a stop with no row), NO OWNER, PAST REVIEW, STALE ROW (a row whose stop is gone).
 */
export const STOP_KINDS = ['stop-file', 'route-off', 'hold-reason', 'quality-gate'];

const STOP_REVIEW = '2026-11-22';
const HOLD_BASE = { kind: 'hold-reason', box: 'corpus', set_at: null, review_by: STOP_REVIEW };

/**
 * Hold reasons found in the 2026-11-11 pipeline_next_daily report, as [reason, owner issue, repo?, note?]. The issue is
 * the hold's own (`held[].issue` of the report; where a reason carried several, the one named in the reason). null = the
 * report named no owner. repo: 'v2' (default: every number before the 2026-11-12 move), 'v3', or 'conceptual-histories'
 * (JDerekLomas/conceptual-histories); a bare number is ambiguous across repos, so a v3 owner says so. note: why the owner
 * is not the hold record's own issue (re-owned 2026-11-15, v3#384: the record's issue had closed with books still held).
 * `review_by` is the default for all of them: nobody has yet read each hold's release-when.
 */
const HOLD_OWNERS = [
  ['manifest-only-lazy-pages', 7343], ['zh-shi-ji-8053', 8053], ['acquisition-wave-2026-10-images-only', 5457],
  ['scans-only-publish-7176', 7860, 'v2', 'was v2#7176 (closed 10-24); the priced-wave release queue owns it'], ['paddle-zh-5600-ocr-only', 5600], ['scans-only-publish-7270', 7270],
  ['acquisition-wave-2026-10b', 7343], ['gpu-backlog-5660', 5660], ['warehouse-promotion-5470', 5470],
  ['tibetan-translation-lane-6948', 6948], ['preview-stub-first-read-8181', 8181], ['paddle-zh-6388-ocr-only', 6388],
  ['specialist-ocr-lane-4523', 4523], ['jcb-1600-8049', 8049], ['paddle-print-6101', 7860, 'v2', 'was v2#6101 (closed 11-11); translation is an unfunded release'],
  ['title-leaf-recitation-6297', 6297], ['ia-free-text-first-4966', 4966], ['ia-wrong-leaf-4790', 4790],
  ['same-edition-copy-unread', 4285], ['zh-histories-7546', 7546], ['leaf-shift-5021', 5021],
  ['ocr-flash-cli-7075', 7075], ['zh-complete-sets-8053', 8053], ['ndl-koten-lane-4925', 4745, 'v2', 'was v2#4925 (closed 11-11); the NDLkotenOCR trial owns the by-eye read'],
  ['mongol-kanjur-import-5664', 5664], ['kangyur-import', 7860, 'v2', 'was v2#5665 (closed 10-08); the English draft is a priced release'], ['syriac-retranslation-awaits-derek', 4883],
  ['paddle-zh-6388-excluded', 6388], ['maya-mss-6559', 6559], ['translate-cli-7075', 7075],
  ['summary-placeholder-6117', 6117], ['wrong-leaf-clef-audit-5803', 5803], ['tengyur-import-5497', 5497],
  ['ocr-unsettled-6420', 6420], ['gemini-ocr-tibetan-4523', 4523], ['submarine-imports-7721', 7865, 'v2', 'import issue v2#7721 closed 10-29: release is a decision on v3#384'],
  ['ocr-wrong-leaf-6694', 6694], ['recitation-marker-english-7100', 7100], ['magic-kb-cli-reads', 1, 'conceptual-histories', 'concept-KB import; owned by the concept KBs merge'],
  ['by-eye-off-leaf-pages', 8518], ['jabir-ocr-gate-7341', 7341], ['aliveness-kb-cli-reads', 1, 'conceptual-histories', 'concept-KB import; owned by the concept KBs merge'],
  ['by-eye-wrong-leaf-6420', 6420], ['english-page-shift-5021', 5021], ['near-blank-invented-5274', 5274],
  ['leak-contained-5026', 5026], ['wrong-leaf-text-7949', 7949], ['served-audit-6691', 199, 'v3', 'was v2#6691 (closed 11-11); contained pages go to the repair loop'],
  ['tca-wave2-contained-5274', 5274], ['sky-sources-qa-7339', 7339], ['withdrawn-alternatives-4809', 4809],
  ['broken-text-6056', 6056], ['agy-route-8038', 8038],
  ['latin-strata-contained-7947', 7947], ['maya-sources-7038', 7038], ['invented-page-7991', 199, 'v3', 'was v2#7991 (closed 11-03); contained pages go to the repair loop'],
  ['blank-leaf-english-orphan-6420', 6420], ['tibetan-unverified-gemini-ocr-4523', 4523],
  ['english-misaligned-7100', 7100], ['split-wave-a-6114', 6114], ['zh-flash-agy-7037', 7037],
  ['wrong-leaf-found-route-panel-7263', 7263], ['markets-cli-reads', 2, 'conceptual-histories', 'markets conceptual history import'], ['contained-invented-7568', 199, 'v3', 'was v2#7568 (closed 10-28); contained pages go to the repair loop'],
  ['glm-english-5660-ocr-only', 5660], ['plethon-folios-only', 7865, 'v2', 'no issue on record; the weekly hold-release check owns it'],
  ['invented-table-by-eye-7274', 7274], ['hand-read-leaves-8440', 7865, 'v2', 'was v2#8440 (closed 11-08): release is a decision on v3#384'], ['qa-enrich-1007', 6109],
  ['image-shift-erara-pdf-5803', 5803], ['wrong-leaf-image-shift-7866', 7866], ['invented-spread-ocr-7605', 7605],
  ['blank-leaf-invented-6056', 6056], ['balinese-script-ocr-probe-6142', 6142, 'v2', 'named in the hold record release_when'],
  ['contained-7968', 199, 'v3', 'was v2#7968 (closed 11-03); contained pages go to the repair loop'], ['cbeta-chan-translate-5566', 5566], ['ocr-scrambled-lexicon-6056', 6056],
  ['invented-text-by-eye-8478', 8494], ['invented-pages-by-eye-6048', 6048],
  ['ocr-rashi-type-garble-6056', 6056],
  ['tattva-flash-reread-6142', 6142], ['harmony-byz-ranges', 7865, 'v2', 'no issue on record; the weekly hold-release check owns it'],
  ['peiresc-awaits-derek-5811', 5811],
  ['unreadable-strip-invented-5929', 6420], ['recited-quran-ocr-7605', 7605],
  ['blank-leaf-invented-5826', 5826], ['broken-text-6142', 6142], ['leaked-reasoning-6117-awaits-guard', 6117],
  ['token-run-loop-7945', 4850], ['cbeta-chan-5566', 5566], ['voynich-undeciphered-8157', 8157],
  ['loagaeth-letter-grids-no-ocr', 7865, 'v2', 'no issue on record; the weekly hold-release check owns it'], ['by-eye-invented-english-5274', 5274],
  ['invented-ocr-blank-verso-6025', 6025], ['russian-ocr-over-german-7522', 199, 'v3', 'was v2#7522 (closed 10-27); contained pages go to the repair loop'], ['invented-ocr-8003', 8003],
  ['landa-rah-7038', 7038], ['flash-lite-invented-7274', 7274], ['ocr-invention-newar-6056', 6056],
  ['block-drift-wrong-leaf-5021', 5021],
  ['wrong-work-and-invented-ocr-6056', 6056], ['steiner-free-ocr-6874', 6874, 'v2', 'named in the hold record release_when'], ['invented-translation-6056', 6056],
  ['drebbel-creative-5811', 5811, 'v2', 'named in the reason'], ['malayalam-palm-leaf-lane', 7865, 'v2', 'no issue on record; the weekly hold-release check owns it'], ['invented-read-4775', 4775],
  ['nalanda-sanskrit-ocr-only', 4523], ['ocr-loop-by-eye-7075', 7075], ['bw-reread-7274', 7274],
  ['ocr-letter-confusion-hebrew-6056', 6056], ['ocr-untrusted-5700', 199, 'v3', 'was v2#5700 (closed 11-11); contained pages go to the repair loop'], ['cursive-hebrew-invention-6048', 6048],
  ['ocr-invention-arabic-ms-6056', 6056], ['invented-ocr-6056', 6056],
  ['ocr-wrong-leaf-6420', 6420], ['contained-7263', 7263], ['samaritan-script-ocr-fabricated', 199, 'v3', 'was v2#5621 (closed 10-02); contained pages go to the repair loop'],
  ['barocci-reocr-7090', 7090],
  ['drebbel-witnesses-5811', 5811, 'v2', 'named in the hold record release_when'], ['tib-flash-invented-line-6948', 6948],
  // Registered 2026-11-15 (v3#384): reasons new since the 11-11 report, owner from the hold record.
  ['egangotri-mss-95', 95, 'v3'], ['indic-print-2026-11', 225, 'v3'], ['sanskrit-print-surya-lane', 95, 'v3'],
  ['sarada-unread-254', 254, 'v3'], ['hebrew-mss-invented-8632', 8632, 'v2'],
  ['bath-sb-cli-reads', 16, 'conceptual-histories'], ['harvard-strip-contained-7947', 7947, 'v2'],
  ['sarada-ocr-invented-95', 95, 'v3'], ['flash3-invented-8632', 8632, 'v2'],
  ['bulk-jp2-multi-offset-8570', 5803, 'v2'], ['rtl-pair-swap-165', 165, 'v3'],
  ['enlightenment-cli-reads', 13, 'conceptual-histories'], ['fix-latin-199-invented-page', 199, 'v3'],
  ['by-eye-invented-pages-199', 199, 'v3'], ['text-shift-erara-5803', 5803, 'v2'],
  ['wrong-leaf-text-270', 270, 'v3'], ['by-eye-invented-pages', 199, 'v3'],
];

export const STOP_ROWS = [
  { id: 'siku-translate-stop', kind: 'stop-file', box: 'main', match: { path: '/mnt/HC_Volume_105839809/siku-lane-5600/STOP' }, issue: 7914, why: 'Siku translate lane paused by the 2026-10-30 spot check (1 invented page; the next fix is in the translator), ticket #7914, lane #5600; ~1.3M pages wait. Still true 2026-11-26 (v3#1131): v2#7914 open, its 11-13 comment repaired the evidence page and kept the lane stopped because the release condition (the translator fix) is not met. Lifting it writes page text, so it is Derek\'s', set_at: '2026-10-30', review_by: '2026-12-08' },
  { id: 'tengyur-cli-stop', kind: 'stop-file', box: 'main', match: { path: '/mnt/HC_Volume_105839809/tengyur-cli-6361/STOP' }, issue: 6361, why: 'kept as a guard after the lane finished: both stages applied 2026-10-10/11 (v2#6361), the watchdog cron was retired 2026-11-26 (v3#1131); remove only on a decision to re-run stage 2', set_at: '2026-10-10', review_by: QUARTER },
  { id: 'acq-wave-import-stop', kind: 'stop-file', box: 'main', match: { path: '/root/acq-wave/STOP-IMPORT' }, issue: 5457, why: 'acquisition wave paused at its page cap. Derek\'s 10-10 raise was carried out 2026-11-27 (v3#1170): CAP=3675000 in /root/acq-wave/import-loop-capped.sh, one Heidelberg run alone, then the stop put back. Of the 267 cached open Heidelberg books left (the other 379 of the 646 went in 10-26 as acquisition-wave-2026-10-lazy, #7343), 52 created (15,235 pp; hidden, held, tagged) and 215 declined by the gate (210 edition_key, 5 fingerprint); wave 3,517,934 / 3,675,000 pages. Lift it only for a new cap decision', set_at: '2026-11-27', review_by: QUARTER },
  { id: 'ft-nightly-meter-cap-stop', kind: 'stop-file', box: 'main', match: { path: '/root/ft-batches/*-nightly-*/STOP' }, issue: 7598, why: 'first-translation nightly batch stopped by scripts/ft-search/meter-guard.sh (an empty STOP is a 5-hour or weekly cap stop, a blind meter writes its reason into the file; the reading is in the dir\'s meter.log). Resumable: remove STOP and run run-batch.sh on that dir again; nightly.sh skips an un-ingested dir. Reviewed 2026-11-26 (v3#1131): the guard working as built, 11 empty cap stops 11-16..11-25', set_at: '2026-11-11', review_by: QUARTER },
  { id: 'route-la-first-read-armc-7701', kind: 'route-off', box: 'gex45', match: { route: 'la-first-read-armc-7701' }, issue: 7701, why: 'Latin GPU first-read route switched off in ocr-filler-routes.tsv (2026-11-04); the GPU is mostly idle. Still off in the repo tsv 2026-11-26 (v3#1131); turning it on writes page text, so it is Derek\'s (v2#7701)', set_at: '2026-11-04', review_by: QUARTER },
  { id: 'route-euro-armc-7567', kind: 'route-off', box: 'gex45', match: { route: 'euro-armc-7567' }, issue: 7567, why: 'arm-c euro-draft GPU route switched off in ocr-filler-routes.tsv: off until the production pilot passes (#7567, the tsv row). Still off 2026-11-26 (v3#1131)', set_at: null, review_by: QUARTER },
  { id: 'route-la-translate-armc-7263', kind: 'route-off', box: 'gex45', match: { route: 'la-translate-armc-7263' }, issue: 7263, why: 'off since 2026-11-07 (v2#8319): never installed on gex45; its consumer cron line in infrastructure/gex45-crontab is PROPOSED, NOT INSTALLED until its pilot and judge pass (ocr-filler-routes.tsv). Still off 2026-11-26 (v3#1131)', set_at: '2026-11-07', review_by: QUARTER },
  { id: 'route-gpu-print-en19-6871', kind: 'route-off', box: 'gex45', match: { route: 'gpu-print-en19-6871' }, issue: 6871, why: 'off: its gate failed on 2026-11-07 (21/30 accepted, wrong text 3/30; scripts/eval/experiments/2026-11-07-en1800-gpu-agy-widen-6871.md). Turn on only after a new gate passes (ocr-filler-routes.tsv). Still off 2026-11-26, no new gate run (v3#1131)', set_at: '2026-11-07', review_by: QUARTER },
  { id: 'gate-translate-20261010', kind: 'quality-gate', box: 'corpus', match: { gate: 'qg_translate_202610101657_1rqt' }, issue: 8283, why: 'paid translate quality gate NO-GO since 2026-10-10; the paid chained lane stays closed (PR #8279 put routing on agy; the chained lines were retired 2026-11-08, PR #8452). Owner was #8279, a merged PR; the routing issue owns it now (v3#384)', set_at: '2026-10-10', review_by: STOP_REVIEW },
  ...HOLD_OWNERS.map(([reason, issue, repo = 'v2', note = null]) => ({
    ...HOLD_BASE, id: `hold-${reason}`, match: { reason }, issue, repo,
    why: !issue ? 'owner unknown: the report names no issue for this hold'
      : note ? `hold ${reason}: books kept out of every lane; owner ${repo}#${issue}: ${note}`
        : `hold ${reason}: books kept out of every lane; owner is the hold's issue, release-when is in the hold record`,
  })),
];

/** A path glob where `*` matches within one path segment; anything else is literal. */
const globRe = (g) => new RegExp(`^${g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);

/** The STOP_ROWS row for a discovered stop { kind, box, key } (key = path | route | reason | gate id), or null. */
export function stopRowFor(stop, rows = STOP_ROWS) {
  const b = BOX_ALIASES[stop.box] ?? stop.box;
  return rows.find((r) => r.kind === stop.kind && (BOX_ALIASES[r.box] ?? r.box) === b && (
    (r.match.path && globRe(r.match.path).test(stop.key))
    || (r.match.route && r.match.route === stop.key)
    || (r.match.reason && r.match.reason === stop.key)
    || (r.match.gate && r.match.gate === stop.key))) ?? null;
}

const stopKey = (r) => r.match.path ?? r.match.route ?? r.match.reason ?? r.match.gate;

/**
 * Judge the stops one report found (#8283). `found` is [{ kind, box, key, detail?, set_at?, scope? }]; `judged` names
 * the kinds this report actually READ, so an unread kind is never called STALE; `box` limits STALE ROW to rows of
 * this document's box. Returns [{ id, kind, box, key, issue, why, set_at, review_by, scope, detail, flags: [{flag, why}] }],
 * one per found stop plus one per STALE row. Pure.
 */
export function judgeStops(found, { box, judged = STOP_KINDS, now = new Date(), rows = STOP_ROWS } = {}) {
  const today = now.toISOString().slice(0, 10);
  const b = BOX_ALIASES[box] ?? box;
  const out = [];
  const seen = new Set();
  for (const s of found) {
    const row = stopRowFor(s, rows);
    const flags = [];
    if (!row) flags.push({ flag: 'UNREGISTERED', why: 'no STOP_ROWS row in scripts/lib/lanes.mjs matches this stop' });
    else {
      seen.add(row.id);
      if (!row.issue) flags.push({ flag: 'NO OWNER', why: row.why });
      if (row.review_by && today > row.review_by) flags.push({ flag: 'PAST REVIEW', why: `review_by ${row.review_by}` });
    }
    out.push({
      id: row?.id ?? `unregistered:${s.kind}:${s.key}`, kind: s.kind, box: s.box ?? box, key: s.key,
      issue: row?.issue ?? null, issue_repo: row ? (row.repo ?? 'v2') : null, why: row?.why ?? null, set_at: row?.set_at ?? s.set_at ?? null, review_by: row?.review_by ?? null,
      scope: s.scope ?? null, detail: s.detail ?? null, flags,
    });
  }
  for (const r of rows) {
    if (seen.has(r.id) || !judged.includes(r.kind) || (BOX_ALIASES[r.box] ?? r.box) !== b) continue;
    // A glob row names the owner of stops that come and go (the FT nightly cap stop): none standing is its normal
    // state, not a dead row (v3#384).
    if (r.match.path?.includes('*')) continue;
    out.push({
      id: r.id, kind: r.kind, box: r.box, key: stopKey(r), issue: r.issue, issue_repo: r.repo ?? 'v2', why: r.why, set_at: r.set_at, review_by: r.review_by,
      scope: null, detail: null, flags: [{ flag: 'STALE ROW', why: 'the stop no longer exists: delete this row from STOP_ROWS' }],
    });
  }
  return out;
}
