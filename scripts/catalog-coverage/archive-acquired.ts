#!/usr/bin/env node
/**
 * Archive newly-acquired gap books to R2 (companion to acquire-gap-batch.mjs).
 * Acquisitions import HIDDEN and the standard archiver doesn't reach them, so
 * this sweeps acquisition_queue status:'acquired' books not yet on R2.
 *   IA books    -> archive-ia-bulk (datacenter-safe).
 *   e-rara IIIF -> per-page fetch + R2 (e-rara is datacenter-tolerant).
 * Run with tsx. Bounded per run; marks queue.archived so runs advance.
 *   npx tsx scripts/catalog-coverage/archive-acquired.ts --batch 60
 *
 * `--provider <name>` sweeps HIDDEN imports by `image_source.provider` instead
 * of the acquisition queue — the generalization #4225 Phase 2 asks for, so
 * imports that never went through `acquisition_queue` (e.g. the #4311 Wellcome
 * Sanskrit wave) still get their masters onto R2:
 *   npx tsx scripts/catalog-coverage/archive-acquired.ts --provider wellcome --batch 20
 * Provider mode records completion on the BOOK (there is no queue row) and is
 * idempotent: archiveIiif only fetches pages that lack `archived_photo`.
 * `--campaign <tag>` does the same keyed on `acquisition_campaign` (#5457).
 * `--book <id[,id]>` does the same for named books, e.g. one a reader is waiting
 * on whose provider tag no other lane selects (#6968). A named book is retried
 * even when archive_complete, and every missing page is fetched, not just
 * until the 99% completion bar:
 *   npx tsx scripts/catalog-coverage/archive-acquired.ts --book 6ac4fce44ba7223afef75aa9
 *
 * Host lanes (#4397) — one process per host, each at its own polite rate, so a
 * throttled host stalls its own lane and nobody else's:
 *   npx tsx scripts/catalog-coverage/archive-acquired.ts --campaign acquisition-wave-2026-10 \
 *     --hosts digi.ub.uni-heidelberg.de --concurrency 2 --page-concurrency 1
 *   ... --exclude-hosts api.digitale-sammlungen.de      # everything but MDZ
 *   ... --host-rate www.e-rara.ch=1                     # lower-only per-process cap
 * The lane wrapper is archive-lane.sh. With no host flag the selection is
 * exactly what it was (the hourly cron is unchanged).
 */
import { MongoClient } from 'mongodb';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';
import { storagePut } from '../../src/lib/storage';
import { uploadPageVariants, displayKeyFor } from '../workers/lib/display-image.mjs';
import {
  upgradeToFullRes, rateLimitedFetch, capDomainLimit,
  fetchIiifInfo, fetchIiifNativeRes, shouldTileStitch, SILENT_CAP_HOSTS, gallicaOpenApiUrl,
} from '../lib/iiif-utils.mjs';
import { createHostBreaker, classifyFetchError } from '../lib/host-breaker.mjs';
import { assertNotQuotaPlaceholder } from '../lib/archive-failure-class.mjs';
import { recountBook } from '../../src/lib/page-counts';
import { ensurePages, isLazyPagesBook, LAZY_PAGES_FILTER } from '../lib/lazy-pages.mjs';
import { archiveFromManifest } from '../lib/manifest-archive.mjs';
import { LEDGER_FIELD } from '../lib/manifest-ledger.mjs';
import { laneSelectionTiers } from './archive-lanes.mjs';
import { openIaZip } from '../lib/ia-zip-ledger.mjs';
import { isPaused } from '../lib/pause.mjs';
import { checkR2Ceiling, CEILING_EXIT } from '../lib/r2-storage-ceiling.mjs';
import {
  isMissFor, isBookScopedFailure, isPermanentMiss, missUpdate, bookVerdict, createBookMissGuard, ROTATION_SORT, MISS_LIMIT, MISS_PROJECTION,
  notCoolingDown, cooldownUntil,
} from '../lib/archive-miss.mjs';
const execFileP = promisify(execFile);
/**
 * Read `--name <int>`, falling back to `dflt` when it is absent or unusable.
 *
 * The idiom this replaces — `parseInt(argv[argv.indexOf('--x') + 1] || 'N')` —
 * is wrong when the flag is ABSENT: `indexOf` returns -1, so it reads
 * `argv[0]`, which is the node binary path, and `parseInt('/usr/bin/node')` is
 * NaN. The `|| 'N'` default never fires because `argv[0]` is a non-empty
 * string.
 *
 * Measured 2026-09-04, and the reason this helper exists: run without
 * `--page-concurrency`, PAGE_CONCURRENCY was NaN, `Array.from({length: NaN})`
 * produced ZERO page workers, and the archiver processed 24 books in one second
 * fetching nothing — while reporting `complete 2, partial 22`. It failed
 * silently in the direction that looks like success, which is this file's
 * signature failure mode.
 */
const intArg = (name: string, dflt: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = parseInt(process.argv[i + 1] ?? '', 10);
  return Number.isInteger(v) && v > 0 ? v : dflt;
};

const CONCURRENCY = intArg('concurrency', 6);
// Pages in flight per book. Unchanged from the chunk width it replaces —
// CONCURRENCY × PAGE_CONCURRENCY is the memory budget, and PR #4527 measured
// that budget against `opj_decompress` (~1.0 GB per JP2 decode, 687 OOM events,
// one of which killed cron.service itself). This PR is about scheduling, not
// about buying throughput with memory, so the width stays where it was.
const PAGE_CONCURRENCY = intArg('page-concurrency', 6);
const BATCH = intArg('batch', 60);
// A second archiver on a second egress address. The hourly Hetzner lane drains
// the queue oldest-first and is rate-limited per IP by the source (MDZ answered
// 429 to a lone curl from the box on 2026-09-11 while the archiver ran, and it
// converged on ~0.2 pages/s, ~21K pages/day, against a 3.8M-page MDZ backlog).
// A laptop on a different address is a separate budget — ten concurrent MDZ
// fetches came back 200 in 3–4s from the Mac at the same moment. Two flags let
// that lane share the queue without colliding with the first:
//   --newest-first   take rows from the NEW end, so the two lanes meet in the
//                    middle instead of fetching the same books; fresh
//                    acquisitions no longer wait behind a three-month backlog.
//   --hosts a,b      only archive books whose page images live on these hosts
//                    (matched on the first un-archived page). The queue's
//                    `source` label is not the host — "iiif" rows point at
//                    MDZ, IA, Gallica and e-rara alike — and each host has its
//                    own lane and its own blocks (e-rara 403s the Mac, IA times
//                    out through its tunnel), so the filter is by host.
// Both lanes are idempotent per page (archiveIiif fetches only pages lacking
// archived_photo), so an overlap costs a duplicate fetch, never a bad write.
const NEWEST_FIRST = process.argv.includes('--newest-first');
const listArg = (name: string): Set<string> | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? new Set(process.argv[i + 1].split(',').map(h => h.trim()).filter(Boolean)) : null;
};
const HOSTS = listArg('hosts');
// Host lanes (#4397). `--exclude-hosts` is the complement of `--hosts`: a lane
// that takes "everything except MDZ" without having to name every other host.
const EXCLUDE_HOSTS = listArg('exclude-hosts');
const HOST_FILTER = !!(HOSTS || EXCLUDE_HOSTS);
// `--host-rate host=r[,host=r]` caps a host's request rate for THIS process.
// Lower-only (capDomainLimit takes the min with DOMAIN_LIMITS), because the
// limiter is per process: a lane on a host the hourly cron also reaches must
// take a share of the budget, and a host whose robots.txt asks for less than the
// table says is honoured here. Raising a rate is a DOMAIN_LIMITS change.
// `--gallica-openapi` fetches Gallica page images from BnF's unwalled API host (#5448; the
// gallica.bnf.fr wall 403s datacenter addresses). A lane flag, so exactly one process does it.
const GALLICA_OPENAPI = process.argv.includes('--gallica-openapi');
const fetchUrlOf = (u: string) => (GALLICA_OPENAPI ? gallicaOpenApiUrl(u) : u);
// `--ia-zip`: a manifest-only IA book is archived from its item `_jp2.zip` (one request, the JP2
// master) when its canvas → member mapping is proven; otherwise page by page (ia-zip-ledger.mjs).
// Needs opj_decompress + unzip on the box; without them every book falls back, and says so.
const IA_ZIP = process.argv.includes('--ia-zip');
for (const spec of listArg('host-rate') ?? []) {
  const [h, r] = spec.split('=');
  capDomainLimit(h, Number(r));
}

// A pool width is load-bearing: at 0 or NaN this script archives nothing and
// says it succeeded. Fail at startup instead — a constructor that throws beats
// a comment asking the next person to be careful.
for (const [flag, v] of [['concurrency', CONCURRENCY], ['page-concurrency', PAGE_CONCURRENCY], ['batch', BATCH]] as const) {
  if (!Number.isInteger(v) || v < 1) {
    throw new Error(`--${flag} resolved to ${v}. A width of ${v} archives nothing while reporting success; refusing to start.`);
  }
}
const log = (...a: any[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
// libvips keeps decoded images in a cache and spreads each operation over every core. On a 51 MP
// IA leaf that is ~150 MB per decode, and a lane on l7a reached 4.4 GB RSS and tipped the box into
// a global OOM (2026-10-26 00:13). An archiver touches each image once: no cache, two threads.
sharp.cache(false);
sharp.concurrency(2);

async function main() {
  const mc = new MongoClient(process.env.MONGODB_URI!); await mc.connect();
  const db = mc.db('bookstore');
  const queue = db.collection('acquisition_queue');
  const books = db.collection('books');
  const pages = db.collection('pages');

  // Two brakes before any byte is written. The `archive` step pause was read by
  // archive-bulk but not here, so pausing `archive` left all nine host lanes and the
  // hourly cron running. The R2 ceiling is the standing storage budget (#4404, #5457).
  // Both exit CEILING_EXIT, which archive-lane.sh sleeps on instead of re-scanning.
  const control = await db.collection('system_config').findOne({ _id: 'processing_control' } as object);
  if (isPaused(control, 'archive')) {
    console.log('archive-acquired: archive step paused (processing_control) — exiting');
    await mc.close(); process.exit(CEILING_EXIT);
  }
  const ceiling = await checkR2Ceiling(db);
  console.log(`archive-acquired: ${ceiling.reason}`);
  if (!ceiling.ok) { await mc.close(); process.exit(CEILING_EXIT); }

  // A blocked host must stop the run, not be retried page after page. On
  // 2026-08-29 Wellcome's CloudFront WAF began answering every image request
  // with 403 "Request blocked" while info.json still returned 200; the empty
  // catch below meant the loop kept firing thousands of doomed requests and
  // reported "partial" progress instead of a failure. Per
  // invariants/archive-fetch-failures.md a 403 is never auto-retried.
  //
  // 429 is deliberately NOT in that set. Lumping it in with 401/403 conflated
  // two different verdicts: "you may not have this" (stop, ask a human) versus
  // "you are going too fast" (slow down, keep going). MDZ 429'd every run from
  // 2026-08-29 and the conflation turned each hourly cron into abort-at-25 →
  // sleep an hour → retry at the identical rate → abort again, netting ~10
  // books/hour against a 3.2k backlog (#4395). A 429 now feeds the rate limiter
  // in iiif-utils, which halves the host's rate and honours Retry-After, so the
  // run converges on a rate the host will serve instead of stopping.
  const hostFailures = new Map<string, number>();
  const hostThrottles = new Map<string, number>();
  const FAIL_ABORT = 25;
  class HostBlocked extends Error {}

  // ── Per-host outcome ledger + circuit breaker ────────────────────────────
  //
  // Until now a page failure was recorded only if it carried 401, 403 or 429;
  // every other error was dropped on the floor. So the log could report "617
  // failed" and say nothing whatever about why, and #4588 spent three rounds of
  // diagnosis guessing at a cause that a status histogram would have handed
  // over in one line. Measured on the box 2026-09-04 the answer was three
  // different things at once — iiif.archive.org 400 "Invalid size", gallica 429
  // on every request, MDZ 100% healthy at 0.3s — and the run's own instrument
  // could not tell them apart.
  //
  // The breaker itself lives in scripts/lib/host-breaker.mjs, lifted from
  // archive-ocr.mjs rather than re-invented here; see that file's header for
  // the rules and why a fourth hand-rolled copy was the wrong move.
  const breaker = createHostBreaker({ log: (m: string) => log(m) });
  const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return 'unknown'; } };

  const noteFailure = (url: string, err: unknown) => {
    const host = hostOf(url);
    const msg = String((err as Error)?.message ?? err);
    breaker.failure(host, classifyFetchError(err));
    if (/\b429\b/.test(msg)) {
      // Throttling is not a block. Count it for visibility only — the backoff
      // itself already happened inside rateLimitedFetch.
      hostThrottles.set(host, (hostThrottles.get(host) ?? 0) + 1);
      return;
    }
    // Only auth/blocking statuses count toward the abort — a slow or oversized
    // page is a per-page problem, not a host verdict.
    if (!/\b(401|403)\b/.test(msg)) return;
    const n = (hostFailures.get(host) ?? 0) + 1;
    hostFailures.set(host, n);
    if (n >= FAIL_ABORT) {
      throw new HostBlocked(`${host}: ${n} consecutive auth/block responses (${msg.slice(0, 120)}). Stopping — do NOT auto-retry a 403.`);
    }
  };

  // ── Heartbeat ────────────────────────────────────────────────────────────
  // This run emits nothing between start and finish. At the post-#4395 rate a
  // batch of 40 books is over an hour of silence, during which a healthy run and
  // a hung one are indistinguishable — on 2026-08-30 a stalled run held the
  // flock for 1h24m and silently no-op'd every subsequent cron, and the only way
  // to tell progress from a hang was to query Mongo by hand.
  //
  // A silent long-running script reads as a hang; the fix is a heartbeat, not an
  // index (invariants/archive-fetch-failures.md). Counters are PAGE-grain
  // because book-grain moves too slowly to separate "working" from "stuck": a
  // 250-page book is minutes of apparent silence on its own.
  //
  // The rate shown is now the rate over the LAST MINUTE, not since the run
  // started. A cumulative average cannot report a stall: on 2026-09-04 the
  // archiver did 53 pages in minute 4 and 5 pages in every minute after, and
  // the heartbeat drifted smoothly from 0.86 to 0.15 pages/s — a shape that
  // reads as gradual decay when it was in fact a cliff. `since` is what the
  // archiver is doing now; the run summary still reports the whole-run figure.
  const runStart = Date.now();
  let pagesDone = 0;
  let pagesFailed = 0;
  let pagesSkipped = 0;
  let pagesMissed = 0;     // 404/410: the host answered, the page is not there (#5448)
  let booksAbandoned = 0;  // gave up on a book this run: its pages kept missing before any was served
  let localFailures = 0;   // failed AFTER the bytes arrived: sharp, R2 or Mongo, never the source
  let booksDone = 0;
  let workTotal = 0;
  let currentHost = '-';
  let lastTick = Date.now();
  let lastPages = 0;
  const hb = setInterval(() => {
    const mins = (Date.now() - runStart) / 60000;
    const now = Date.now();
    const since = (now - lastTick) / 1000;
    const recent = since > 0 ? (pagesDone - lastPages) / since : 0;
    lastTick = now; lastPages = pagesDone;
    const thr = [...hostThrottles.entries()].map(([h, n]) => `${h.split('.')[0]}:${n}`).join(' ');
    const paused = breaker.openHosts().map(h => h.split('.')[0]).join(' ');
    // rss is THIS node process (decoded images, sharp buffers); opj_decompress children are extra.
    const rss = Math.round(process.memoryUsage().rss / 1e6);
    log(`heartbeat ${mins.toFixed(1)}m | books ${booksDone}/${workTotal} | pages ${pagesDone} ok, ${pagesFailed} failed${pagesSkipped ? `, ${pagesSkipped} skipped` : ''} | ${recent.toFixed(2)} pages/s now | host ${currentHost} | rss ${rss} MB${thr ? ` | throttled ${thr}` : ''}${paused ? ` | PAUSED ${paused}` : ''}`);
  }, 60_000);
  // Never let the heartbeat hold the process open past the work.
  if (typeof hb.unref === 'function') hb.unref();

  // ── Page misses (#5448) ──────────────────────────────────────────────────
  // A 404/410 used to go to the HOST breaker like any other failure, and five of
  // them from one book of dead URLs paused the whole host. On lane-heidelberg
  // that was 108,133 consecutive runs of "0 ok, 6 failed [404], 34373 skipped":
  // the dead book was always first in line, so the 39 healthy books behind it
  // were never asked for. A miss is now a fact about the page (recorded in the
  // archive_metadata failure fields archive-ocr.mjs already keeps, keyed to the URL) and about this BOOK for this run (the guard below); the
  // host hears about it only when whole books keep missing with nothing served.
  const missGuard = createBookMissGuard();
  const urlOf = (p: any) => fetchUrlOf(upgradeToFullRes(p.photo_original || p.photo));
  /** Is a miss from this host evidence worth keeping? Only once the host has served a page this run. */
  const missesCount = (host: string) => (breaker.stateOf(host)?.ok ?? 0) > 0;

  /**
   * @returns how many pages were actually REQUESTED, how many were skipped for a paused host,
   * how many were eligible to ask at all, and whether the book was abandoned with nothing served.
   */
  async function archiveIiif(bookId: string, { retryMisses = false } = {}): Promise<{ requested: number; pausedSkips: number; eligible: number; abandoned: boolean }> {
    const all = await pages.find({ book_id: bookId, archived_photo: { $exists: false }, $or: [{ photo: /^https?:/ }, { photo_original: /^https?:/ }] }, { projection: { _id: 1, page_number: 1, photo: 1, photo_original: 1, ...MISS_PROJECTION } }).toArray();
    // A page that has missed this exact URL MISS_LIMIT times is not asked again.
    // A repaired URL is a different URL, so it is eligible again by construction.
    const ps = retryMisses ? all : all.filter((p: any) => !isPermanentMiss(p, urlOf(p)));
    let requested = 0;
    let pausedSkips = 0;
    let abandoned = false;
    // Pages ran in chunks of 6 behind `await Promise.all(chunk)`. That barrier
    // paces the whole chunk at its slowest member, and the slowest member of a
    // chunk is routinely a page burning 4 attempts × 30s of timeout — so five
    // healthy pages waited two minutes on one doomed one. A pool of the same
    // width keeps 6 requests genuinely in flight instead.
    let next = 0;
    let pageBlocked: Error | null = null;
    const worker = async (): Promise<void> => {
      while (true) {
        if (pageBlocked || abandoned) return;
        const p: any = ps[next++];
        if (!p) return;
        const url = urlOf(p);
        const host = hostOf(url);
        currentHost = host;
        // A paused host is skipped without a request, and cheaply: the point is
        // to hand this worker back to the pool, not to fail faster.
        // A page whose only copy sits at the display key is not a page to fetch: writing the variant
        // would overwrite that copy (#4406). display-backfill gives it a sibling key instead.
        if (displayKeyFor({ book_id: bookId, page_number: p.page_number, photo: p.photo, photo_original: p.photo_original }).canonicalHoldsMaster) { pagesSkipped++; continue; }
        if (!breaker.allow(host)) { breaker.skipped(host); pagesSkipped++; pausedSkips++; continue; }
        requested++;
        // Did the bytes arrive? Everything after that point is OUR machinery —
        // sharp, R2, Mongo — and a failure there says nothing about the source.
        // Charging an R2 outage to the institution's breaker would pause every
        // healthy host at once and stall the run for the same reason a bad
        // `archived_photo` write hides a readable page: an error we did not
        // attribute became a fact about someone else
        // (invariants/archive-fetch-failures.md).
        let fetched = false;
        try {
          // `/full/full/` is a REQUEST, not a guarantee. Seven hosts silently
          // cap the response below native — measured losses up to 8.69x (Kyoto),
          // 5.92x (TU Delft), 3.25x (Manchester) — and until #4406 the only
          // callers that defeated the cap were archive-eap.mjs and the repair
          // sweep. Everything else stored the capped derivative AS the master,
          // permanently, because nothing ever compared what we asked for against
          // what came back.
          //
          // info.json is fetched ONLY for hosts already known to cap. That keeps
          // request volume unchanged for the ~78% of pages from honest hosts —
          // three institutions blocked us inside 48 hours in August 2026, so an
          // extra probe per page is not free. New cappers are found by the
          // sampled audit (scripts/audit/archive-coverage.mjs) and added to
          // SILENT_CAP_HOSTS, which is what makes them take effect here.
          const capSuspect = SILENT_CAP_HOSTS.some((h: string) => url.includes(h));
          const info = capSuspect ? await fetchIiifInfo(url).catch(() => null) : null;

          let buf: Buffer;
          let stitchedTiles = 0;
          if (info && shouldTileStitch(info, url)) {
            const stitch = await fetchIiifNativeRes(url, { info });
            buf = stitch.buffer;
            stitchedTiles = stitch.tiles;
          } else {
            buf = await rateLimitedFetch(url);
          }
          // BSB/MDZ answer an over-quota request with a 1×1 JPEG at 200 OK. Stored, it becomes the
          // master and hides the page from every later run (archived_photo is the work queue), so it
          // must fail here as a throttle — before `fetched`, so it is charged to the host as a 429.
          await assertNotQuotaPlaceholder(buf, (b: Buffer) => sharp(b).metadata());
          fetched = true;
          // The host served us: that is the breaker's whole question, and
          // settling it here (rather than after the write) is also what releases
          // a half-open probe slot on every path out of this block.
          breaker.success(host);
          missGuard.ok(bookId);

          // Archive at source fidelity: no resolution cap (#3897, matches archive-ia-bulk).
          const jpg = await sharp(buf).rotate().jpeg({ quality: 90, mozjpeg: true }).toBuffer();
          // The master goes under archived/, the marked 1200px variant and the thumb under pages/,
          // through the path every other archiver uses. This lane wrote the master to the display
          // key until #4406, and display-backfill then pointed display_photo at it: readers were
          // served an unmarked master.
          const urls = await uploadPageVariants(jpg, bookId, p.page_number, async (key: string, body: Buffer, contentType: string) => (await storagePut(key, body, { contentType, access: 'public' })).url);
          const upd: any = { $set: { archived_photo: urls.archived, display_photo: urls.display, image_thumb: urls.thumb, thumbnail_blob: urls.thumb } };
          if (urls.displayWidth) upd.$set.display_width = urls.displayWidth;
          if (urls.displayHeight) upd.$set.display_height = urls.displayHeight;
          // Record what we actually stored, and (when we know it) what the source
          // says native is. Without this, "did we get the master?" can only be
          // answered by re-fetching from the institution — which is why the
          // MASTER tier is sampled rather than known, and why this debt went
          // uncounted for months. Stored dims are free: sharp already decoded it.
          if (urls.width) upd.$set.image_width = urls.width;
          if (urls.height) upd.$set.image_height = urls.height;
          if (info?.width) {
            upd.$set['iiif_info.width'] = info.width;
            upd.$set['iiif_info.height'] = info.height;
          }
          if (stitchedTiles) upd.$set.stitched_tiles = stitchedTiles;
          await pages.updateOne({ _id: p._id }, upd);
          pagesDone++;
          hostFailures.clear(); // a success clears the streak
        } catch (e) {
          if (e instanceof HostBlocked) { pageBlocked = e; return; }
          const code = classifyFetchError(e);
          if (!fetched && isMissFor(url, code)) {
            pagesMissed++;
            breaker.pageMiss(host, code);
            missGuard.miss(bookId);
            // Bookkeeping only: never let a failed Mongo write turn into a thrown
            // error that reads as the source's fault.
            // Recorded only once the host has served something THIS run. During an outage openapi.bnf.fr
            // answered 404 for pages that served 200 an hour later (2026-10-26 12:30–13:40: 1,268 Gallica
            // pages took 1–2 such misses), and a third would have made real pages permanent gaps. A miss
            // from a host that has served nothing is still counted for this run (the book guard), never kept.
            if (missesCount(host)) {
              try { await pages.updateOne({ _id: p._id }, { $set: missUpdate(p, url, code) }); } catch { /* next run re-records it */ }
            }
            if (!abandoned && missGuard.abandoned(bookId)) {
              abandoned = true;
              booksAbandoned++;
              log(`book ${bookId}: ${missGuard.stateOf(bookId)?.miss} page misses [${code}] and nothing served — leaving it for a later run`);
              // A host that has served NOTHING this run while whole books 404 is
              // the host-wide case (a URL scheme change): let the breaker's
              // cold-start rule see one failure per such book.
              if ((breaker.stateOf(host)?.ok ?? 0) === 0) breaker.failure(host, `dead-book-${code}`);
            }
            continue;
          }
          pagesFailed++;
          if (!fetched && isBookScopedFailure(code) && missGuard.fresh(bookId)) {
            // A 400/500 from a book that has served nothing yet is about the book (archive-miss.mjs).
            missGuard.fail(bookId);
            breaker.pageMiss(host, code); // reported per host, but neither trips nor closes it
            if (!abandoned && missGuard.abandoned(bookId)) {
              abandoned = true;
              booksAbandoned++;
              log(`book ${bookId}: ${missGuard.stateOf(bookId)?.fail} page failures [${code}] and nothing served — leaving it for a later run`);
              if ((breaker.stateOf(host)?.ok ?? 0) === 0) breaker.failure(host, `dead-book-${code}`);
            }
            continue;
          }
          if (!fetched) {
            try {
              noteFailure(url, e); // rethrows HostBlocked once the host looks blocked
            } catch (h) {
              if (h instanceof HostBlocked) { pageBlocked = h; return; }
              throw h;
            }
          } else {
            // The source did its part. Count it so the run still reports the
            // loss, but never against the host — pausing an institution because
            // our own bucket is down is precisely backwards.
            localFailures++;
            if (localFailures <= 5) log(`local failure after a good fetch (${classifyFetchError(e)}): ${String((e as Error)?.message ?? e).slice(0, 140)}`);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, ps.length) }, () => worker()));
    if (pageBlocked) throw pageBlocked;
    return { requested, pausedSkips, eligible: ps.length, abandoned };
  }

  /** Pages of a book that are permanent misses at their CURRENT url. */
  const countPermanentMisses = async (bookId: string): Promise<number> => {
    const cand = await pages.find(
      { book_id: bookId, archived_photo: { $exists: false }, 'archive_metadata.failure_count': { $gte: MISS_LIMIT } },
      { projection: { photo: 1, photo_original: 1, ...MISS_PROJECTION } },
    ).toArray();
    return cand.filter((p: any) => isPermanentMiss(p, urlOf(p))).length;
  };

  // Work list: acquisition_queue rows by default, or hidden imports of one
  // provider when --provider is passed. Provider rows are shaped like queue
  // rows ({ book_id, source }) with sn:null so the queue writes below no-op.
  const provIdx = process.argv.indexOf('--provider');
  const PROVIDER = provIdx > -1 ? process.argv[provIdx + 1] : null;
  // `--campaign <tag>` is provider mode keyed on `acquisition_campaign` — a wave
  // imported from several providers at once (#5457 tags its books
  // `acquisition-wave-2026-10`). The two may be combined.
  const campIdx = process.argv.indexOf('--campaign');
  const CAMPAIGN = campIdx > -1 ? process.argv[campIdx + 1] : null;
  const BOOK_IDS = listArg('book');
  // `--providers a,b` is provider mode over several providers at once: a host lane from the lane
  // table (archive-lanes.json, #5448) names every provider tag its host's books carry.
  const PROVIDERS = listArg('providers');
  // `--lazy-only`: only manifest-only books (#7343), archived from the manifest. For a lane on a host
  // whose materialized books another archiver already drains (IA: archive-bulk's item zips).
  const LAZY_ONLY = process.argv.includes('--lazy-only');
  // `--live-only` (#58): draw only books readers can open now (the `live` selection tier). Set on every
  // lane by archive-lanes.json `live_only`; held books wait until they are published or named with --book.
  const LIVE_ONLY = process.argv.includes('--live-only');
  const BOOK_MODE = !!(PROVIDER || PROVIDERS || CAMPAIGN || BOOK_IDS);
  // The tier-A campaign (#7343) that step 5 ranks second, after live books.
  const TIER_A_CAMPAIGN = (() => { const i = process.argv.indexOf('--tier-a-campaign'); return i > -1 ? process.argv[i + 1] : 'acquisition-wave-2026-10b'; })();
  // Lane mode (`--providers`, the lane table) draws live → tier A → the rest (laneSelectionTiers);
  // every other book mode keeps its single draw. A --campaign run already names its campaign.
  const selectionTiers = (): Array<{ name: string; filter: Record<string, unknown> }> => (PROVIDERS && !CAMPAIGN && !BOOK_IDS
    ? laneSelectionTiers({ tierACampaign: TIER_A_CAMPAIGN }).filter(t => !LIVE_ONLY || t.name === 'live')
    : [{ name: 'all', filter: LIVE_ONLY && !BOOK_IDS ? { visible: true } : {} }]);
  const bookModeFilter: Record<string, unknown> = {
    ...(PROVIDER ? { 'image_source.provider': PROVIDER } : {}),
    ...(PROVIDERS ? { 'image_source.provider': { $in: [...PROVIDERS] } } : {}),
    ...(LAZY_ONLY ? LAZY_PAGES_FILTER : {}),
    ...(CAMPAIGN ? { acquisition_campaign: CAMPAIGN } : {}),
    ...(BOOK_IDS ? { id: { $in: [...BOOK_IDS] } } : {}),
    pages_count: { $gt: 0 },
    ...(BOOK_IDS ? {} : { archive_status: { $nin: ['archive_complete', 'archive_complete_with_gaps'] } }),
    // A manifest-only book (#7343) IS selected: processBook archives it straight from its manifest
    // into the book's ledger, creating no page docs (#5448 step 2). One whose ledger says nothing is
    // left to fetch is not drawn again. A book named with --book is materialized in processBook.
    ...(BOOK_IDS ? {} : { [`${LEDGER_FIELD}.exhausted`]: { $ne: true } }),
    // A book the last run could not advance at all sits out for a day (archive-miss.mjs,
    // NO_PROGRESS_COOLDOWN_MS); a book named with --book is always drawn.
    ...(BOOK_IDS ? {} : notCoolingDown()),
  };

  // ── Host lanes (#4397): the host filter belongs to SELECTION ─────────────
  //
  // `--hosts` used to be applied after the batch was drawn: take BATCH rows,
  // then skip the ones on other hosts. A lane whose host is a minority of the
  // queue therefore drew a batch of mostly other-host rows and finished in
  // seconds having done almost nothing — sharding that cannot actually shard.
  // The filter now walks the ordered work list and keeps drawing until it has
  // BATCH rows ON THIS LANE (bounded by SCAN_CAP so a lane with no work left
  // costs a bounded scan, not a full one).
  //
  // A book's lane is the host of its first un-archived page (the queue's
  // `source` label is not the host — "iiif" rows point at MDZ, IA, Gallica and
  // e-rara alike). A book with NO un-archived page left belongs to every lane:
  // it fetches nothing and only needs its completion recorded.
  const laneOf = async (bookId: string, doc?: any): Promise<string | null> => {
    // A manifest-only book has no pages to ask: its lane is the image host its ledger recorded,
    // else the manifest's host (the same host on every IIIF provider measured but NB Norway, whose
    // lane names both). Never null: null means "every lane", and a lazy book is not done.
    if (doc && isLazyPagesBook(doc)) return doc.archive_metadata?.manifest_ledger?.host || hostOf(doc.image_source?.iiif_manifest || '');
    const p0 = await pages.findOne({ book_id: bookId, archived_photo: { $exists: false }, $or: [{ photo: /^https?:/ }, { photo_original: /^https?:/ }] }, { projection: { photo: 1, photo_original: 1 } });
    return p0 ? hostOf(p0.photo_original || p0.photo || '') : null;
  };
  const inLane = (h: string | null) => h == null || ((!HOSTS || HOSTS.has(h)) && !EXCLUDE_HOSTS?.has(h));
  const SCAN_CAP = intArg('scan-cap', BATCH * 25);
  let scanned = 0;
  const draw = async (cursor: AsyncIterable<any>, bookIdOf: (r: any) => string, want = BATCH): Promise<any[]> => {
    const out: any[] = [];
    for await (const r of cursor) {
      if (out.length >= want || scanned >= SCAN_CAP) break;
      scanned++;
      if (!HOST_FILTER || inLane(await laneOf(bookIdOf(r), r.pages_state ? r : undefined))) out.push(r);
    }
    return out;
  };

  let todo: any[];
  if (BOOK_MODE) {
    // Least-recently-ATTEMPTED first, so a book that could not be finished this
    // run goes to the back — the rotation the queue gets from `archive_attempts`.
    // This used to sort on `updated_at` alone, on the belief that every attempt
    // stamped it; only a COMPLETION did. So a failing head stayed the head, and
    // lane-heidelberg drew the same 40 books 108,133 times (#5448).
    // processBook now stamps `archive_metadata.last_attempt_at` (an existing
    // subdocument, not a new column) on every attempt that asked the source.
    // Selection ORDER inside a lane (#5448 step 5): books readers can open now, then tier A (the
    // #7343 wave ranked most interesting), then the rest. Each tier keeps the rotation, so a book that
    // could not be finished goes to the back of ITS tier. Small institutions before large hosts is the
    // lane table's job: each small host has its own lane, so it never waits behind IA or MDZ.
    const cand: any[] = [];
    const drawnPerTier: string[] = [];
    for (const tier of selectionTiers()) {
      const want = BATCH - cand.length;
      if (want <= 0 || scanned >= SCAN_CAP) break;
      const cur = books.find({ ...bookModeFilter, ...tier.filter }, { projection: { id: 1, pages_state: 1, 'image_source.iiif_manifest': 1, [`${LEDGER_FIELD}.host`]: 1 } }).sort(ROTATION_SORT);
      const got = await draw(HOST_FILTER ? cur : cur.limit(want), (b: any) => b.id, want);
      await cur.close();
      cand.push(...got);
      if (tier.name !== 'all') drawnPerTier.push(`${tier.name} ${got.length}`);
    }
    if (drawnPerTier.length) log(`selection order: ${drawnPerTier.join(', ')}`);
    todo = cand.map((b: any) => ({ sn: null, book_id: b.id, source: 'iiif' }));
    log(`book mode: ${[PROVIDER && `provider ${PROVIDER}`, PROVIDERS && `providers ${[...PROVIDERS].join(',')}`, LAZY_ONLY && 'manifest-only books', GALLICA_OPENAPI && 'gallica via openapi.bnf.fr', CAMPAIGN && `campaign ${CAMPAIGN}`, BOOK_IDS && `book ${[...BOOK_IDS].join(',')}`].filter(Boolean).join(', ')} — ${todo.length} book(s) not yet archive_complete${HOST_FILTER ? ` on this lane (${scanned} scanned)` : ''}`);
  } else {
    // Least-attempted first. The selection had no sort, so it returned the same
    // head of the queue every hour — and once that head was a set of books on a
    // host that was refusing us, every run for days re-attempted exactly those
    // books and never reached the healthy ones behind them. Ordering by attempt
    // count makes the queue rotate: a book that could not be archived this hour
    // goes to the back rather than to the front. Rows written before this field
    // existed sort first (missing < 0 in BSON), which is what we want — an
    // untried book outranks one we have already failed on.
    const cur = queue.find({ status: 'acquired', book_id: { $exists: true }, archived: { $ne: true } })
      .sort({ archive_attempts: 1, _id: NEWEST_FIRST ? -1 : 1 });
    todo = await draw(HOST_FILTER ? cur : cur.limit(BATCH), (w: any) => w.book_id);
    await cur.close();
    if (HOST_FILTER) log(`queue mode: ${todo.length} row(s) on this lane (${scanned} scanned)`);
  }
  let ok = 0, gapped = 0, partial = 0, stalled = 0, hostSkipped = 0, lazySkipped = 0, lazyArchived = 0, manifestPages = 0, zipBooks = 0, zipRefused = 0;
  // How many runs a book may make zero progress on before it is parked out of
  // the queue. Eight hours of hourly runs is long enough to ride out a source
  // outage and short enough that a permanently-dead book stops taking a slot.
  const MAX_ATTEMPTS = 8;
  // Provider-mode rows have no queue row. `{ sn: null }` would MATCH queue docs
  // whose sn is null/missing, so every queue write goes through this guard.
  const markQueue = async (w: any, set: Record<string, unknown>) => {
    if (w.sn == null) return;
    await queue.updateOne({ sn: w.sn }, { $set: set });
  };
  /** A manifest-only book in book mode: archive it from its manifest, no page docs (#5448 step 2). */
  async function processLazyBook(w: any, b: any) {
    if (HOST_FILTER && !inLane(await laneOf(w.book_id, b))) { hostSkipped++; return; }
    let block: Error | null = null;
    const r = await archiveFromManifest(db, w.book_id, {
      put: storagePut, breaker, missGuard, pageConcurrency: PAGE_CONCURRENCY, fetchUrl: fetchUrlOf,
      openZip: IA_ZIP ? openIaZip : null,
      shouldStop: () => !!(block || blocked),
      log: (m: string) => log(m),
      onPage: (ev: any) => {
        currentHost = ev.host;
        if (ev.outcome === 'ok') { pagesDone++; manifestPages++; hostFailures.clear(); }
        else if (ev.outcome === 'miss') pagesMissed++;
        else if (ev.outcome === 'skipped') pagesSkipped++;
        else if (ev.outcome === 'local') { pagesFailed++; localFailures++; if (localFailures <= 5) log(`local failure after a good fetch: ${ev.error}`); }
        else if (ev.outcome === 'failed') {
          pagesFailed++;
          // Same verdicts as noteFailure: 429 throttles, a 401/403 streak stops the run.
          if (ev.code === '429') { hostThrottles.set(ev.host, (hostThrottles.get(ev.host) ?? 0) + 1); return; }
          if (ev.code !== '401' && ev.code !== '403') return;
          const n = (hostFailures.get(ev.host) ?? 0) + 1;
          hostFailures.set(ev.host, n);
          if (n >= FAIL_ABORT) block = new HostBlocked(`${ev.host}: ${n} consecutive auth/block responses (HTTP ${ev.code}). Stopping — do NOT auto-retry a 403.`);
        }
      },
    });
    if (r.requested > 0 || r.status === 'manifest_failed') {
      try { await books.updateOne({ id: w.book_id }, { $set: { 'archive_metadata.last_attempt_at': new Date() } }); }
      catch (e) { log(`book ${w.book_id}: rotation stamp failed (${String((e as Error)?.message ?? e).slice(0, 80)})`); }
    }
    if (r.status === 'manifest_failed') log(`book ${w.book_id}: manifest fetch failed (${r.error})`);
    if (r.zip?.route) { zipBooks++; log(`book ${w.book_id}: ${r.zip.pages} pages from the IA item zip (${r.zip.route} mapping, ${(r.zip.bytes / 1e6).toFixed(0)} MB)`); }
    else if (r.zip?.refused) zipRefused++;
    if (r.status === 'complete') { if (r.verdict === 'complete') ok++; else gapped++; }
    else partial++;
    lazyArchived++;
    if (block) throw block;
  }

  async function processBook(w: any) {
    const b = await books.findOne({ id: w.book_id }, { projection: { id: 1, pages_count: 1, pages_state: 1, 'image_source.iiif_manifest': 1, [`${LEDGER_FIELD}.host`]: 1 } });
    if (!b) { await markQueue(w, { archived: true, archive_note: 'no-book' }); return; }
    if (isLazyPagesBook(b)) {
      // A manifest-only book (#7343). Named with --book, archiving it is the
      // decision to create its pages. In a provider/campaign sweep it is archived
      // from its manifest without creating any (#5448). A queue row is left
      // exactly as it is (no attempt counted): queue mode never meant lazy books.
      if (BOOK_IDS) await ensurePages(db, w.book_id, { trigger: 'archive' });
      else if (BOOK_MODE) return processLazyBook(w, b);
      else { lazySkipped++; return; }
    }
    if (HOST_FILTER && !inLane(await laneOf(w.book_id))) {
      // Selection already filtered by lane; this re-check catches a book whose
      // remaining pages moved host since it was drawn. Leave the row untouched
      // (no attempt counted, no note) so the other lane sees it exactly as before.
      hostSkipped++; return;
    }
    const have0 = await pages.countDocuments({ book_id: w.book_id, archived_photo: /^https?:/ });
    // A named book (--book) retries its permanent misses too: a human asked.
    const misses0 = BOOK_IDS ? 0 : await countPermanentMisses(w.book_id);
    let attempted = false;
    // Could this run not advance the book at all? Then it sits out the draw for a day.
    let noProgressReason: string | null = null;
    if (have0 + misses0 < (b.pages_count || 0) * (BOOK_IDS ? 1 : 0.99)) {
      if (w.source === 'erara' || w.source === 'iiif' || w.source === 'mdz' || w.source === 'gallica') {
        const r = await archiveIiif(w.book_id, { retryMisses: !!BOOK_IDS });
        // Skipped ONLY because the host is paused: not an attempt, keep its place.
        attempted = r.requested > 0 || r.pausedSkips === 0;
        if (r.abandoned) noProgressReason = 'abandoned: nothing served';
        else if (r.eligible === 0) noProgressReason = 'no page left to ask (failed: markers or permanent misses)';
      } else { attempted = true; try { await execFileP('node', ['scripts/maintenance/archive-ia-bulk.mjs', `--book-id=${w.book_id}`], { timeout: 300000 }); } catch {} }
    }
    const r2 = await pages.countDocuments({ book_id: w.book_id, archived_photo: /^https?:/ });
    const misses = BOOK_IDS ? 0 : await countPermanentMisses(w.book_id);
    // The counters go through recountBook() (#5327), complete or partial, so
    // provider-mode runs are resumable and a later run can see how far it got.
    // `r2` stays the queue's own measure: it excludes `failed:` markers.
    await recountBook(db, w.book_id, { reason: 'archive-acquired' });
    if (attempted) {
      // The rotation key (see the book-mode draw). Stamped on every attempt that
      // asked the source, success or not — that is the whole point of it.
      // Never fatal: a failed stamp must not skip the completion write below.
      // A run that got nothing new for a reason no rerun can change today also sets the
      // day's cooldown (archive-miss.mjs, NO_PROGRESS_COOLDOWN_MS).
      const cool = noProgressReason && r2 <= have0
        ? { 'archive_metadata.cooldown_until': cooldownUntil(), 'archive_metadata.cooldown_reason': noProgressReason }
        : {};
      try { await books.updateOne({ id: w.book_id }, { $set: { 'archive_metadata.last_attempt_at': new Date(), ...cool } }); }
      catch (e) { log(`book ${w.book_id}: rotation stamp failed (${String((e as Error)?.message ?? e).slice(0, 80)})`); }
    }
    const verdict = bookVerdict({ pagesCount: b.pages_count || 0, archived: r2, misses });
    if (verdict === 'complete') {
      await books.updateOne({ id: w.book_id }, { $set: { archive_status: 'archive_complete', updated_at: new Date() } });
      await markQueue(w, { archived: true });
      ok++;
    } else if (verdict === 'complete_with_gaps') {
      // Every page the source still has is on R2; the rest answered 404/410 to
      // the same URL MISS_LIMIT times. Not "complete" — the gap count says so —
      // and not "partial", which would keep drawing it forever (#5448).
      await books.updateOne({ id: w.book_id }, { $set: { archive_status: 'archive_complete_with_gaps', 'archive_metadata.gaps': misses, updated_at: new Date() } });
      await markQueue(w, { archived: true, archive_note: `gaps:${misses}/${b.pages_count}` });
      gapped++;
    } else {
      // A book that archived NOTHING was being marked `archived: true` and
      // dropped from the queue for good, with the truth demoted to a note
      // ("partial:0/424") that nothing reads. That is the shape CLAUDE.md's
      // Data Protection rule names: a write that erases its own repair path.
      // It was invisible only because the run was killed at the 50-minute
      // ceiling before it ever reached this line — fixing the throughput above
      // is precisely what makes it reachable, so it has to be fixed here too.
      //
      // A book stays in the queue while it is still making progress, or until
      // it has been tried MAX_ATTEMPTS times without any. Then it is parked
      // with a note that SAYS it was parked, so the archiving watchdog and a
      // human can both find it.
      const attempts = (w.archive_attempts ?? 0) + 1;
      const progressed = r2 > have0;
      if (!progressed && attempts >= MAX_ATTEMPTS) {
        await markQueue(w, { archived: true, archive_stalled: true, archive_attempts: attempts, archive_note: `stalled:${r2}/${b.pages_count} after ${attempts} attempts` });
        stalled++;
      } else {
        await markQueue(w, { archive_attempts: attempts, archive_note: `partial:${r2}/${b.pages_count}` });
      }
      partial++;
    }
  }
  let blocked: Error | null = null;
  workTotal = todo.length;
  log(`starting: ${workTotal} book(s), concurrency ${CONCURRENCY} × ${PAGE_CONCURRENCY} pages${NEWEST_FIRST ? ', newest first' : ''}${HOSTS ? `, hosts ${[...HOSTS].join(',')}` : ''}${EXCLUDE_HOSTS ? `, excluding ${[...EXCLUDE_HOSTS].join(',')}` : ''} — heartbeat every 60s`);
  // Books ran in fixed slices of CONCURRENCY behind `await Promise.all(slice)`.
  // A slice does not advance until its SLOWEST book finishes, and its finished
  // workers sit idle in the meantime — so a slice containing one book on a
  // blocked host runs at that book's speed with most of its capacity parked.
  // Measured 2026-09-04: a run completed its first book at minute 5 and then
  // held the remaining seven slots on gallica and Internet Archive books that
  // could not fetch a single page, for 45 more minutes, while 7,559 healthy
  // MDZ/BSB books waited in the same 240-row batch and were never reached.
  //
  // A pool keeps CONCURRENCY books genuinely in flight: a finished book is
  // replaced immediately by the next one in the queue.
  let nextBook = 0;
  const bookWorker = async (): Promise<void> => {
    while (!blocked) {
      const w = todo[nextBook++];
      if (!w) return;
      try {
        await processBook(w);
      } catch (e) {
        // Per-book failures stay swallowed (one bad book must not stop a sweep),
        // but a blocked HOST is a verdict about the source: stop the whole run
        // and say so, rather than grinding out thousands of doomed requests.
        if (e instanceof HostBlocked) blocked = e as Error;
      } finally {
        booksDone++;
      }
    }
  };
  // ── The summary must survive the kill ────────────────────────────────────
  //
  // The cron wrapper ALWAYS ends this run with SIGTERM at its 50-minute
  // ceiling — that is its designed behaviour, not an error path. So until now
  // the final summary and the per-host table were printed only on the rare run
  // that finished its whole batch, which in practice meant never: the very
  // instrument this PR adds would have been unreachable in production. Print it
  // on the way out instead.
  //
  // Deliberately does no I/O: a handler that awaits a Mongo count during
  // shutdown is a handler that races the 60s SIGKILL and prints nothing.
  const printSummary = (reason: string) => {
    const throttled = [...hostThrottles.entries()].map(([h, n]) => `${h}:${n}`).join(' ');
    const runMins = (Date.now() - runStart) / 60000;
    const runRate = runMins > 0 ? pagesDone / (runMins * 60) : 0;
    log(`archive-acquired (${reason}): complete ${ok}, with gaps ${gapped}, partial ${partial}, stalled ${stalled}${booksAbandoned ? `, abandoned this run ${booksAbandoned}` : ''} | books ${booksDone}/${workTotal} | pages ${pagesDone} ok, ${pagesFailed} failed, ${pagesMissed} missed [404/410], ${pagesSkipped} skipped${hostSkipped ? `, ${hostSkipped} books on other hosts skipped` : ''}${lazySkipped ? `, ${lazySkipped} manifest-only books skipped (#7343)` : ''}${lazyArchived ? `, ${lazyArchived} manifest-only books archived from the manifest (${manifestPages} pages, #5448)` : ''}${zipBooks || zipRefused ? `, IA zips ${zipBooks} used / ${zipRefused} refused` : ''}${localFailures ? `, ${localFailures} local (store/encode)` : ''} in ${runMins.toFixed(1)}m (${runRate.toFixed(2)} pages/s)${throttled ? ` | throttled ${throttled}` : ''}`);
    // Per-host triage. A failure count without the source's own answer beside
    // it is not a measurement — it is what made #4588 take three rounds of
    // diagnosis to reach a cause this table states outright.
    if (breaker.size()) log(`per-host outcomes this run:\n${breaker.report()}`);
  };
  let signalled = false;
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      if (signalled) return;   // a second signal must not interleave two reports
      signalled = true;
      clearInterval(hb);
      log(`${sig} received — stopping. In-flight pages are abandoned; the next run resumes from the pages that still lack archived_photo.`);
      printSummary(`stopped by ${sig}`);
      process.exit(143);
    });
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, () => bookWorker()));
  clearInterval(hb);
  const remaining = BOOK_MODE
    ? await books.countDocuments(bookModeFilter)
    : await queue.countDocuments({ status: 'acquired', archived: { $ne: true } });
  printSummary('finished');
  log(`un-archived acquired remaining ${remaining}`);
  if (blocked) {
    // Exit non-zero so a wrapper loop stops instead of re-running into the block.
    log(`ABORTED — SOURCE BLOCKED: ${(blocked as Error).message}`);
    log('Back off and check with the institution before retrying. Do not change user-agent to route around a block.');
    await mc.close();
    process.exit(3);
  }
  await mc.close();
}
main().catch(e => { console.error(e); process.exit(1); });
