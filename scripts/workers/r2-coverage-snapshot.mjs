#!/usr/bin/env node
/**
 * R2 Coverage Snapshot Worker
 *
 * Aggregates per-book R2 archive state across the pages collection and writes
 * the result to system_config._id: 'r2_coverage_snapshot'. The /admin/r2-coverage
 * page reads this doc instead of running 5M-row regex aggregations on every load.
 *
 * Two measurements are produced:
 *   1. Record-level coverage — does pages.archived_photo point at R2? Cheap
 *      ($regexMatch in Mongo aggregation), but only checks what we wrote, not
 *      what's on R2.
 *   2. Variant-level coverage — sampled HEAD probes against the three R2
 *      variants per page (display .jpg, -thumb.jpg, -full.jpg). Catches the
 *      blind spot where archived_photo IS R2 but the file or one of its
 *      variants isn't actually there. Skipped with --no-variant-probe.
 *
 * Incremental probing (v3#1041). Until 2026-11 every nightly run re-probed every
 * book: ~1.4M uncached HEADs to R2 a night, 91% of the images host's anonymous-
 * looking traffic, to re-measure books that had not changed. Each book's last
 * probe result now lives in `r2_variant_probes` (one doc per book), and a run
 * probes only:
 *   - books never probed,
 *   - books whose page count or R2 page count changed since their last probe
 *     (the aggregation below computes both every night anyway), and
 *   - the 1/ROTATION_DAYS of books probed longest ago, so every book is re-checked
 *     about once a month even when nothing about it changed.
 * The library-wide percentages are computed over every book's latest result, so
 * they mean what they meant before; an unchanged book's result can be up to
 * ROTATION_DAYS old. `--full-probe` probes every book (the old behaviour).
 *
 * Alarm: when record-level R2 coverage, or sampled display/thumb presence, falls
 * against the previous snapshot by more than the thresholds below, it pages ntfy.
 * Before this the snapshot fed one admin page and nothing read it for a drop.
 *
 * Run via Hetzner cron (30 4 * * * on main).
 *
 * Usage:
 *   set -a; source .env.production.local; set +a; node scripts/workers/r2-coverage-snapshot.mjs
 *   node scripts/workers/r2-coverage-snapshot.mjs --no-variant-probe   # skip the HEAD phase
 *   node scripts/workers/r2-coverage-snapshot.mjs --variant-samples=5  # probe N pages per book (default 3)
 *   node scripts/workers/r2-coverage-snapshot.mjs --full-probe         # probe every book, not just changed + rotation
 *   node scripts/workers/r2-coverage-snapshot.mjs --rotation-days=30   # re-check unchanged books every N days
 *   node scripts/workers/r2-coverage-snapshot.mjs --no-alarm           # never page (manual runs)
 */

import { MongoClient } from 'mongodb';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { listMovedUnits, movedMissLabel, masterKeyOfUrl } from '../lib/master-read.mjs';

const MONGODB_URI = process.env.MONGODB_URI;

const R2_HOST_REGEX = /^https:\/\/images\.sourcelibrary\.org/;
const ARCHIVE_FAILED_REGEX = /^failed:/;

const RUN_VARIANT_PROBE = !process.argv.includes('--no-variant-probe');
const VARIANT_SAMPLES = parseInt(process.argv.find(a => a.startsWith('--variant-samples='))?.split('=')[1] || '3', 10);
// Node's undici default agent has ~10 connections per origin. Each book probes
// VARIANT_SAMPLES × 3 URLs in parallel, so book-level concurrency × that needs
// to stay within the connection pool budget plus retry-headroom — 20 books ×
// 9 probes = 180 concurrent requests, which fits comfortably.
const VARIANT_CONCURRENCY = parseInt(process.argv.find(a => a.startsWith('--variant-concurrency='))?.split('=')[1] || '20', 10);
const FULL_PROBE = process.argv.includes('--full-probe');
const ROTATION_DAYS = Math.max(1, parseInt(process.argv.find(a => a.startsWith('--rotation-days='))?.split('=')[1] || '30', 10));
const ALARM = !process.argv.includes('--no-alarm');
const PROBES_COLLECTION = 'r2_variant_probes';

// Page when a number falls by more than this many percentage points since the
// previous snapshot. Record-level coverage moves slowly (imports add pages that
// are archived within days), so half a point is a real loss; the sampled variant
// figures carry sampling noise, hence the wider margin.
const ALARM_DROP_R2_PCT = 0.5;
const ALARM_DROP_VARIANT_PCT = 1.0;

// Providers that intentionally don't host images on R2 (plain text imports etc.)
const TEXT_ONLY_PROVIDERS = new Set(['etcsl', 'tu_darmstadt']);

const VARIANTS = ['display', 'thumb', 'full'];

// A named agent, so the edge log counts these probes as our own (v3#1041): with
// bare fetch they arrive as `node`, which is also what any scraper on Hetzner sends.
const USER_AGENT = 'SourceLibrary-r2-coverage-snapshot/1.0 (+https://sourcelibrary.org)';

// Full-res storage migrated convention partway through the library's history.
// New imports use /pages/<id>/<NNNN>-full.jpg; older imports kept the source
// at /archived/<id>/<N>.jpg (unpadded, no -full suffix). Both paths are still
// in production. A page that hits EITHER is considered to have full-res
// available. The URLs are tried in order and the first hit ends the probe, so
// the likelier one goes first: in a sample of 2026-11-25, 26 of 4,644 -full.jpg
// probes hit, while /archived/ answered for most pages (v3#1041).
export function variantUrls(bookId, pageNumber, variant) {
  const padded = String(pageNumber).padStart(4, '0');
  const base = `https://images.sourcelibrary.org/pages/${bookId}/${padded}`;
  if (variant === 'thumb') return [`${base}-thumb.jpg`];
  if (variant === 'full') return [
    `https://images.sourcelibrary.org/archived/${bookId}/${pageNumber}.jpg`,
    `${base}-full.jpg`,
  ];
  return [`${base}.jpg`];
}

/**
 * Which books to probe this run. `ledger` maps book id → its last probe doc
 * ({ probed_at, total, r2 }). Pure, so the selection rule is testable.
 */
export function selectBooksToProbe(eligible, statsByBook, ledger, { full = false, rotationDays = 30 } = {}) {
  if (full) return { selected: eligible, reasons: { full: eligible.length, new: 0, changed: 0, rotation: 0 } };
  const reasons = { full: 0, new: 0, changed: 0, rotation: 0 };
  const selected = [];
  const unchanged = [];
  for (const b of eligible) {
    const prev = ledger.get(b.id);
    const s = statsByBook.get(b.id);
    if (!prev) { selected.push(b); reasons.new += 1; continue; }
    if (prev.total !== s.total || prev.r2 !== s.r2) { selected.push(b); reasons.changed += 1; continue; }
    unchanged.push(b);
  }
  unchanged.sort((a, b) => new Date(ledger.get(a.id).probed_at) - new Date(ledger.get(b.id).probed_at));
  const quota = Math.ceil(eligible.length / rotationDays);
  for (const b of unchanged.slice(0, quota)) { selected.push(b); reasons.rotation += 1; }
  return { selected, reasons };
}

/**
 * Alarm lines for sampled masters whose folder is recorded as moved off R2 (#1637) and that no other store holds.
 * Unlike a fall, this pages on EVERY run while it is non-zero: it is data loss, not drift. Pure.
 */
export function movedMasterAlarm(next) {
  const lib = next?.variant_coverage?.library;
  // Only a SURE loss pages: every store answered absent. Unsure (a store errored or is not configured on this box)
  // is counted in full_moved_unsure and printed, never paged (#1665 finding 1).
  const n = (lib?.full_moved_absent ?? 0) - (lib?.full_moved_unsure ?? 0);
  if (n <= 0) return [];
  const keys = (next.variant_coverage.moved_absent_sure_keys ?? next.variant_coverage.moved_absent_keys ?? []).slice(0, 10);
  return [`${n} sampled master(s) recorded as MOVED off R2 are on no Storage Box (each answered absent, and the box its marker names does not hold the folder whole): ${keys.join(', ')}`];
}

/**
 * The result for a sampled full master whose public URLs all missed (a definite 404 and no 200), when its folder is
 * recorded as moved; null for an ordinary miss. Never ok: a reader got no image (#1665 finding 4). Held on a
 * Storage Box counts under `moved_held_not_served`; in no store under `moved_absent` (+ `unsure`); a name the whole
 * folder never held under `moved_never_held` (#2371).
 */
export async function judgeMovedFullMiss(urls, { movedUnits, label = movedMissLabel, keyOf = masterKeyOfUrl } = {}) {
  for (const u of urls) {
    const key = keyOf(u);
    const v = key && await label(key, { movedUnits });
    if (!v) continue;
    if (v.store) return { variant: 'full', ok: false, moved: 'held_not_served', key };
    // The folder is whole on its box and never held this name (a page number is not a scan number, #2371): the
    // ordinary "no full-size copy" it was before the move. Counted, never paged.
    if (v.neverHeld) return { variant: 'full', ok: false, moved: 'never_held', key };
    return { variant: 'full', ok: false, moved: 'absent', unsure: !v.sure, key };
  }
  return null;
}

/** Alarm lines for falls against the previous snapshot; empty when nothing fell. Pure. */
export function coverageDrops(prev, next) {
  const out = [];
  if (!prev) return out;
  const drop = (a, b) => (typeof a === 'number' && typeof b === 'number') ? a - b : 0;
  const r2 = drop(prev.library?.r2_pct, next.library?.r2_pct);
  if (r2 > ALARM_DROP_R2_PCT) out.push(`pages archived on R2: ${prev.library.r2_pct}% → ${next.library.r2_pct}%`);
  for (const v of ['display', 'thumb']) {
    const a = prev.variant_coverage?.library?.[`${v}_pct`];
    const b = next.variant_coverage?.library?.[`${v}_pct`];
    if (drop(a, b) > ALARM_DROP_VARIANT_PCT) out.push(`sampled ${v} images present: ${a}% → ${b}%`);
  }
  return out;
}

function pickSampleNumbers(total, n) {
  if (total <= n) return Array.from({ length: total }, (_, i) => i + 1);
  if (n === 1) return [Math.ceil(total / 2)];
  if (n === 2) return [1, total];
  // n >= 3: first, last, and (n-2) evenly spaced
  const out = [1, total];
  for (let i = 1; i <= n - 2; i++) {
    out.push(Math.round((i * total) / (n - 1)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

async function headOnce(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'HEAD', signal: controller.signal, headers: { 'User-Agent': USER_AGENT } });
    // The archived-fallback Worker (v2#5989) answers an R2 miss from e2 and says so: a moved master, served.
    if (r.ok) return r.headers.get('x-sl-store') === 'e2' ? 'e2' : true;
    // 404 is a definitive answer — don't retry.
    if (r.status === 404) return false;
    // 429/5xx — caller should retry.
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function headOk(url, timeoutMs = 15000) {
  // First attempt + one retry on timeout/5xx with backoff. 404 short-circuits.
  let res = await headOnce(url, timeoutMs);
  if (res === null) {
    await new Promise(r => setTimeout(r, 250 + Math.random() * 500));
    res = await headOnce(url, timeoutMs);
  }
  return res;
}

async function runWithConcurrency(items, worker, concurrency) {
  const results = new Array(items.length);
  let idx = 0;
  async function pump() {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, pump));
  return results;
}

async function run() {
  if (!MONGODB_URI) { console.error("MONGODB_URI not set"); process.exit(1); }
  // socketTimeoutMS is per command, not per script: every command below is
  // short (a chunk of books), so a dead socket is noticed in minutes, not hours.
  const client = new MongoClient(MONGODB_URI, { socketTimeoutMS: 300_000 });
  await client.connect();
  const db = client.db('bookstore');
  const start = Date.now();

  console.log(`[r2-coverage-snapshot] Starting at ${new Date().toISOString()}`);

  // Pull book metadata in one pass — only what we need
  const books = await db.collection('books').find(
    { status: { $ne: 'deleted' }, pages_count: { $gt: 0 } },
    { projection: { id: 1, title: 1, language: 1, 'image_source.provider': 1, 'pipeline_auto.status': 1, 'pipeline_auto.error': 1 } }
  ).toArray();

  // Per-book R2 state, computed in chunks of books. The old single $group over
  // the whole pages collection ran 28-59 min as ONE blocking command (no bytes
  // come back until it finishes), outlived the socket timeout on busy nights
  // (backup-books and thumb-regen load Atlas at 04:00) and failed about every
  // other night with MongoNetworkTimeoutError (#8574). A chunk uses the
  // {book_id, page_number} index, takes seconds, and is retried on its own.
  // Books outside `books` (deleted, pages_count 0) were never read from the old
  // result, so the counts are unchanged.
  // $regexMatch is acceptable here because it's run once per book per snapshot,
  // not on every admin page load.
  console.log(`  aggregating pages for ${books.length} books in chunks...`);
  const CHUNK = 300;
  const AGG_CONCURRENCY = 3;
  const chunks = [];
  for (let i = 0; i < books.length; i += CHUNK) chunks.push(books.slice(i, i + CHUNK).map(b => b.id));
  const statsByBook = new Map();
  let chunksDone = 0;
  let lastChunkLog = Date.now();
  await runWithConcurrency(chunks, async (ids) => {
    let lastErr;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const rows = await db.collection('pages').aggregate([
          { $match: { book_id: { $in: ids } } },
          { $group: {
            _id: '$book_id',
            total: { $sum: 1 },
            r2: { $sum: { $cond: [{ $regexMatch: { input: { $ifNull: ['$archived_photo', ''] }, regex: R2_HOST_REGEX } }, 1, 0] } },
            failed: { $sum: { $cond: [{ $regexMatch: { input: { $ifNull: ['$archived_photo', ''] }, regex: ARCHIVE_FAILED_REGEX } }, 1, 0] } },
          }},
        ], { allowDiskUse: true, maxTimeMS: 240_000 }).toArray();
        for (const r of rows) statsByBook.set(r._id, r);
        break;
      } catch (err) {
        lastErr = err;
        if (attempt === 4) throw lastErr;
        console.log(`    chunk attempt ${attempt} failed (${err.name}); retrying`);
        await new Promise(r => setTimeout(r, 2000 * attempt));
      }
    }
    chunksDone += 1;
    if (Date.now() - lastChunkLog > 60_000) {
      console.log(`    aggregated ${chunksDone}/${chunks.length} chunks`);
      lastChunkLog = Date.now();
    }
  }, AGG_CONCURRENCY);

  console.log(`  per-book aggregation done: ${statsByBook.size} books with pages, ${((Date.now() - start)/60000).toFixed(1)} min`);

  // Bucket books by R2 coverage
  const buckets = { full: 0, partial_high: 0, partial_med: 0, partial_low: 0, none: 0 };
  let totalPages = 0;
  let totalR2 = 0;
  let totalFailed = 0;
  const byProvider = {};
  const byProviderUnarchived = {};
  const partialBooks = []; // books with some-but-not-all R2 coverage
  const noR2Books = [];    // books with zero R2 coverage but >0 pages

  for (const b of books) {
    const s = statsByBook.get(b.id) || { total: 0, r2: 0, failed: 0 };
    if (s.total === 0) continue; // no pages doc — skip
    const provider = b.image_source?.provider || 'unknown';
    const unarchived = Math.max(0, s.total - s.r2 - s.failed);
    const ratio = s.r2 / s.total;

    totalPages += s.total;
    totalR2 += s.r2;
    totalFailed += s.failed;

    if (!byProvider[provider]) byProvider[provider] = { books: 0, pages: 0, r2: 0, failed: 0 };
    byProvider[provider].books += 1;
    byProvider[provider].pages += s.total;
    byProvider[provider].r2 += s.r2;
    byProvider[provider].failed += s.failed;
    byProviderUnarchived[provider] = (byProviderUnarchived[provider] || 0) + unarchived;

    if (ratio >= 0.99) buckets.full += 1;
    else if (ratio >= 0.5) buckets.partial_high += 1;
    else if (ratio >= 0.1) buckets.partial_med += 1;
    else if (ratio > 0) buckets.partial_low += 1;
    else buckets.none += 1;

    if (ratio > 0 && ratio < 0.99) {
      partialBooks.push({
        id: b.id,
        title: b.title,
        language: b.language,
        provider,
        status: b.pipeline_auto?.status || null,
        error: b.pipeline_auto?.error?.slice(0, 80) || null,
        pages: s.total,
        r2: s.r2,
        failed: s.failed,
        unarchived,
        pct: Math.round(ratio * 1000) / 10,
      });
    } else if (ratio === 0 && s.total > 0) {
      noR2Books.push({
        id: b.id,
        title: b.title,
        language: b.language,
        provider,
        status: b.pipeline_auto?.status || null,
        pages: s.total,
      });
    }
  }

  partialBooks.sort((a, b) => b.unarchived - a.unarchived);
  noR2Books.sort((a, b) => b.pages - a.pages);

  // --- Variant-level coverage (HEAD probes against R2) ---
  // Record-level coverage above only proves we *wrote* an R2 URL into
  // archived_photo. The file behind that URL may not exist, and the -thumb /
  // -full variants are computed independently — they can be missing even when
  // display .jpg is present. Sample N pages per book and HEAD-probe all three
  // variants to catch this.
  let variantCoverage = null;
  if (RUN_VARIANT_PROBE) {
    const probeStart = Date.now();
    const eligible = books.filter(b => {
      const s = statsByBook.get(b.id);
      if (!s || s.total === 0) return false;
      const provider = b.image_source?.provider || 'unknown';
      return !TEXT_ONLY_PROVIDERS.has(provider);
    });
    const probesCol = db.collection(PROBES_COLLECTION);
    const ledger = new Map();
    for await (const d of probesCol.find({}, { projection: { probed_at: 1, total: 1, r2: 1, per_variant: 1, samples: 1, unresolved: 1 } }).batchSize(5000)) {
      ledger.set(d._id, d);
    }
    // Folders recorded as moved off R2 (#1637): a full-variant 404 there is judged against the Storage Boxes.
    let movedUnits = null;
    try { movedUnits = await listMovedUnits(); } catch (e) { console.error(`  moved-masters list failed: ${e.message} (moved masters will read as missing)`); }
    console.log(`  moved-masters: ${movedUnits ? `${movedUnits.size} folder(s) recorded as moved` : 'unknown (no R2 connection on this box)'}`);
    const movedAbsentKeys = [], movedAbsentSureKeys = [];
    const { selected, reasons } = selectBooksToProbe(eligible, statsByBook, ledger, { full: FULL_PROBE, rotationDays: ROTATION_DAYS });
    console.log(`  variant-probe phase: ${selected.length} of ${eligible.length} books (new ${reasons.new}, changed ${reasons.changed}, rotation ${reasons.rotation}${FULL_PROBE ? ', --full-probe' : ''}) × ${VARIANT_SAMPLES} samples × ${VARIANTS.length} variants, concurrency=${VARIANT_CONCURRENCY}`);

    // Probe the selected books; each result replaces that book's ledger doc.
    // A probe is "resolved" if headOk returned a definite boolean. Network
    // errors / timeouts (null) are excluded from BOTH numerator and denominator
    // so library-wide percentages reflect the real R2 hit rate, not the network
    // noise rate. A book whose every probe was unresolved keeps its old ledger
    // doc (and its old probed_at), so it is tried again next run.
    let probed = 0;
    let probeRequests = 0;
    let unresolvedThisRun = 0;
    let lastLog = Date.now();
    let pendingWrites = [];
    const flush = async () => {
      if (!pendingWrites.length) return;
      const ops = pendingWrites; pendingWrites = [];
      await probesCol.bulkWrite(ops, { ordered: false });
    };

    await runWithConcurrency(selected, async (b) => {
      const s = statsByBook.get(b.id);
      const samples = pickSampleNumbers(s.total, VARIANT_SAMPLES);

      // Per (page, variant): try the candidate URLs in order and stop at the
      // first hit. The variant is "present" if one returns 200, "missing" if
      // none does and at least one gave a definite 404, and "unresolved" if
      // every URL came back null (network/timeout).
      const probeTasks = [];
      for (const pageNum of samples) {
        for (const variant of VARIANTS) {
          const urls = variantUrls(b.id, pageNum, variant);
          probeTasks.push((async () => {
            let anyDefinite = false;
            for (const u of urls) {
              probeRequests += 1;
              const ok = await headOk(u);
              if (ok === 'e2') return { variant, ok: true, moved: 'present' };
              if (ok === true) return { variant, ok: true };
              if (ok === false) anyDefinite = true;
            }
            // A master that left R2 (#1637) and that no public URL served: never present (#1665 finding 4). Held
            // in another store counts as moved_held_not_served; absent from every store pages (movedMasterAlarm).
            if (variant === 'full' && anyDefinite && movedUnits?.size) {
              const m = await judgeMovedFullMiss(urls, { movedUnits });
              if (m) {
                if (m.moved === 'absent' && movedAbsentKeys.length < 200) movedAbsentKeys.push(m.key);
                if (m.moved === 'absent' && !m.unsure && movedAbsentSureKeys.length < 200) movedAbsentSureKeys.push(m.key);
                return { variant, ok: false, moved: m.moved, unsure: m.unsure };
              }
            }
            return { variant, ok: anyDefinite ? false : null };
          })());
        }
      }
      const results = await Promise.all(probeTasks);

      const perVariant = { display: { ok: 0, total: 0 }, thumb: { ok: 0, total: 0 }, full: { ok: 0, total: 0 } };
      let bookUnresolved = 0;
      for (const r of results) {
        if (r.ok === null) { bookUnresolved += 1; continue; }
        perVariant[r.variant].total += 1;
        if (r.ok) perVariant[r.variant].ok += 1;
        if (r.moved) perVariant[r.variant][`moved_${r.moved}`] = (perVariant[r.variant][`moved_${r.moved}`] ?? 0) + 1;
        if (r.unsure) perVariant[r.variant].moved_unsure = (perVariant[r.variant].moved_unsure ?? 0) + 1;
      }
      unresolvedThisRun += bookUnresolved;
      if (bookUnresolved < results.length) {
        const doc = { probed_at: new Date(), total: s.total, r2: s.r2, samples: samples.length, per_variant: perVariant, unresolved: bookUnresolved };
        ledger.set(b.id, { _id: b.id, ...doc });
        pendingWrites.push({ replaceOne: { filter: { _id: b.id }, replacement: doc, upsert: true } });
        if (pendingWrites.length >= 500) await flush();
      }

      probed += 1;
      if (Date.now() - lastLog > 30_000) {
        console.log(`    probed ${probed}/${selected.length} books (${((probed / selected.length) * 100).toFixed(0)}%)`);
        lastLog = Date.now();
      }
    }, VARIANT_CONCURRENCY);
    await flush();

    // Library figures over every eligible book's latest result (this run's or
    // an earlier one's). Books no longer eligible are simply not read.
    const lib = {
      resolved: { display: 0, thumb: 0, full: 0 },
      hits: { display: 0, thumb: 0, full: 0 },
      unresolved: 0,
      moved: { present: 0, absent: 0, unsure: 0, held_not_served: 0, never_held: 0 },
    };
    const byProvVariant = {};
    const variantGapBooks = [];
    let booksWithAnyUnresolved = 0;
    let booksCounted = 0;
    let oldestProbe = null;

    for (const b of eligible) {
      const entry = ledger.get(b.id);
      if (!entry?.per_variant) continue;
      const s = statsByBook.get(b.id);
      const provider = b.image_source?.provider || 'unknown';
      const perVariant = entry.per_variant;
      booksCounted += 1;
      if (!oldestProbe || new Date(entry.probed_at) < oldestProbe) oldestProbe = new Date(entry.probed_at);
      if (entry.unresolved > 0) booksWithAnyUnresolved += 1;
      lib.unresolved += entry.unresolved || 0;

      for (const v of VARIANTS) {
        lib.resolved[v] += perVariant[v].total;
        lib.hits[v] += perVariant[v].ok;
      }
      lib.moved.present += perVariant.full.moved_present ?? 0;
      lib.moved.absent += perVariant.full.moved_absent ?? 0;
      lib.moved.unsure += perVariant.full.moved_unsure ?? 0;
      lib.moved.held_not_served += perVariant.full.moved_held_not_served ?? 0;
      lib.moved.never_held += perVariant.full.moved_never_held ?? 0;
      if (!byProvVariant[provider]) byProvVariant[provider] = { books: 0, resolved: { display: 0, thumb: 0, full: 0 }, hits: { display: 0, thumb: 0, full: 0 } };
      byProvVariant[provider].books += 1;
      for (const v of VARIANTS) {
        byProvVariant[provider].resolved[v] += perVariant[v].total;
        byProvVariant[provider].hits[v] += perVariant[v].ok;
      }

      const missingVariants = VARIANTS.filter(v => perVariant[v].total > 0 && perVariant[v].ok < perVariant[v].total);
      if (missingVariants.length > 0) {
        variantGapBooks.push({
          id: b.id,
          title: b.title,
          language: b.language,
          provider,
          pages: s.total,
          samples: entry.samples,
          display_pct: perVariant.display.total ? Math.round((perVariant.display.ok / perVariant.display.total) * 100) : null,
          thumb_pct: perVariant.thumb.total ? Math.round((perVariant.thumb.ok / perVariant.thumb.total) * 100) : null,
          full_pct: perVariant.full.total ? Math.round((perVariant.full.ok / perVariant.full.total) * 100) : null,
          missing: missingVariants,
        });
      }
    }

    // Rank variant-gap books by user-visible loss. display and thumb gaps are
    // what readers see (broken icons, no reader image); the full-res variant
    // is consumed by OCR/zoom paths but doesn't surface in normal browsing. We
    // weight display and thumb heavily so books with visible gaps land at the
    // top, even when they're smaller than the "every book is missing full"
    // long tail.
    const lossScore = (b) => {
      const pages = b.pages || 0;
      const dGap = b.display_pct === null ? 0 : (100 - b.display_pct) / 100;
      const tGap = b.thumb_pct === null ? 0 : (100 - b.thumb_pct) / 100;
      const fGap = b.full_pct === null ? 0 : (100 - b.full_pct) / 100;
      return pages * (3 * dGap + 2 * tGap + 1 * fGap);
    };
    variantGapBooks.sort((a, b) => lossScore(b) - lossScore(a));

    const totalResolved = lib.resolved.display + lib.resolved.thumb + lib.resolved.full;
    const totalAttempted = totalResolved + lib.unresolved;
    variantCoverage = {
      // probed_books = books the figures below cover (latest result per book);
      // probed_this_run = books actually probed tonight.
      probed_books: booksCounted,
      probed_this_run: probed,
      probe_selection: reasons,
      probe_requests_this_run: probeRequests,
      unresolved_this_run: unresolvedThisRun,
      oldest_probe_at: oldestProbe,
      rotation_days: ROTATION_DAYS,
      samples_per_book: VARIANT_SAMPLES,
      probe_ms: Date.now() - probeStart,
      probes_attempted: totalAttempted,
      probes_resolved: totalResolved,
      probes_unresolved: lib.unresolved,
      books_with_any_unresolved: booksWithAnyUnresolved,
      library: {
        display_pct: lib.resolved.display ? Math.round((lib.hits.display / lib.resolved.display) * 1000) / 10 : null,
        thumb_pct: lib.resolved.thumb ? Math.round((lib.hits.thumb / lib.resolved.thumb) * 1000) / 10 : null,
        full_pct: lib.resolved.full ? Math.round((lib.hits.full / lib.resolved.full) * 1000) / 10 : null,
        // #1637: sampled masters recorded as moved off R2. Present = SERVED by the public URL from another store
        // (the Worker's x-sl-store: e2; counted in full_pct). Held-not-served = in the Storage Box or e2 but readers
        // got a 404 (NOT in full_pct, #1665 finding 4). Absent = in no store (NOT in full_pct; pages when sure).
        full_moved_present: lib.moved.present,
        full_moved_held_not_served: lib.moved.held_not_served,
        full_moved_absent: lib.moved.absent,
        full_moved_unsure: lib.moved.unsure,
        full_moved_never_held: lib.moved.never_held,
      },
      moved_folders_recorded: movedUnits ? movedUnits.size : null,
      moved_absent_keys: movedAbsentKeys,
      moved_absent_sure_keys: movedAbsentSureKeys,
      by_provider: Object.fromEntries(Object.entries(byProvVariant).map(([p, v]) => [p, {
        books: v.books,
        display_pct: v.resolved.display ? Math.round((v.hits.display / v.resolved.display) * 1000) / 10 : null,
        thumb_pct: v.resolved.thumb ? Math.round((v.hits.thumb / v.resolved.thumb) * 1000) / 10 : null,
        full_pct: v.resolved.full ? Math.round((v.hits.full / v.resolved.full) * 1000) / 10 : null,
      }])),
      gap_books_count: variantGapBooks.length,
      gap_books_top200: variantGapBooks.slice(0, 500), // field kept for back-compat; now stores up to 500
    };

    console.log(`  variant-probe done: probed ${probed} books with ${probeRequests} HEAD requests; figures cover ${booksCounted} books, ${totalResolved}/${totalAttempted} probes resolved (${lib.unresolved} unresolved, ${booksWithAnyUnresolved} books partially affected) in ${((Date.now() - probeStart) / 1000).toFixed(1)}s`);
    console.log(`    display: ${variantCoverage.library.display_pct}%  thumb: ${variantCoverage.library.thumb_pct}%  full: ${variantCoverage.library.full_pct}%`);
    console.log(`    books with at least one variant gap: ${variantGapBooks.length}`);
    console.log(`    full masters recorded as moved: ${lib.moved.present} served from another store, ${lib.moved.held_not_served} held elsewhere but NOT served, ${lib.moved.absent} in no store (${lib.moved.unsure} unsure), ${lib.moved.never_held} never in the folder (it is whole on its box)`);
  }

  const snapshot = {
    _id: 'r2_coverage_snapshot',
    computed_at: new Date(),
    computation_ms: Date.now() - start,
    library: {
      books_with_pages: buckets.full + buckets.partial_high + buckets.partial_med + buckets.partial_low + buckets.none,
      total_pages: totalPages,
      r2_pages: totalR2,
      failed_pages: totalFailed,
      unarchived_pages: totalPages - totalR2 - totalFailed,
      r2_pct: totalPages > 0 ? Math.round((totalR2 / totalPages) * 1000) / 10 : 0,
    },
    coverage_buckets: buckets,
    by_provider: byProvider,
    partial_books_top200: partialBooks.slice(0, 200),
    no_r2_books_top200: noR2Books.slice(0, 200),
    partial_books_count: partialBooks.length,
    no_r2_books_count: noR2Books.length,
    variant_coverage: variantCoverage,
  };

  const previous = await db.collection('system_config').findOne({ _id: 'r2_coverage_snapshot' });

  await db.collection('system_config').replaceOne(
    { _id: 'r2_coverage_snapshot' },
    snapshot,
    { upsert: true },
  );

  // Each run compares with the one before, so a drop pages once, on the night
  // it appears. A slow slide below the thresholds does not page.
  const drops = coverageDrops(previous, snapshot);
  if (drops.length) {
    console.log(`  COVERAGE FELL since ${previous.computed_at?.toISOString?.() ?? 'the previous snapshot'}:\n    ${drops.join('\n    ')}`);
    if (ALARM) {
      try {
        await ntfyPost(null, {
          headers: { Title: 'R2 image coverage fell', Priority: '4', Tags: 'warning' },
          body: `${drops.join('\n')}\nSince ${previous.computed_at?.toISOString?.() ?? 'the previous snapshot'}. https://sourcelibrary.org/admin/r2-coverage`,
        });
      } catch (err) {
        console.error(`  ntfy failed: ${err.message}`);
      }
    }
  }

  const lost = movedMasterAlarm(snapshot);
  if (lost.length) {
    console.log(`  MOVED MASTERS IN NO STORE:\n    ${lost.join('\n    ')}`);
    if (ALARM) {
      try {
        await ntfyPost(null, {
          headers: { Title: 'moved masters missing from every store', Priority: '5', Tags: 'rotating_light' },
          body: `${lost.join('\n')}\nRun scripts/audit/moved-masters-agree.mjs before any further R2 delete (#1637).`,
        });
      } catch (err) {
        console.error(`  ntfy failed: ${err.message}`);
      }
    }
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`[r2-coverage-snapshot] Done in ${elapsed}s`);
  console.log(`  Library: ${snapshot.library.r2_pct}% R2 (${totalR2.toLocaleString()}/${totalPages.toLocaleString()} pages)`);
  console.log(`  Buckets: full=${buckets.full}, partial_high=${buckets.partial_high}, partial_med=${buckets.partial_med}, partial_low=${buckets.partial_low}, none=${buckets.none}`);
  console.log(`  Partial books: ${partialBooks.length} | No-R2 books: ${noR2Books.length}`);

  await client.close();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().catch(err => { console.error(err); process.exit(1); });
}
