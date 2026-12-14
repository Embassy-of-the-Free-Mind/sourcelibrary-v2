#!/usr/bin/env node
/**
 * Pipeline Health Alert — and, since v3#460, the daily pipeline mail by facet.
 *
 * Runs daily via cron (main, 07:00 UTC). Sends ONE mail a UTC day: per facet of the pipeline (import, archive, OCR first
 * reads / GPU drafts / re-reads, translation, seam repairs, enrichment, FT search, pictures, QA, books finished) what
 * moved yesterday against the week, who moved it and one state word (scripts/lib/facet-day.mjs); then where live books
 * wait, the stale routes (scripts/lib/stale-routes.mjs, stored on router-board:latest) and the checks below. Writes the
 * checks to system_config.pipeline_health as before.
 *
 * Retired (v3#460), because they measured lanes that no longer run and were red every day:
 *   ocr_throughput    counted saved batch_jobs; OCR runs on the subscription CLIs (agy, paddle) and writes no batch_jobs,
 *                     so it read "0 OCR jobs, pipeline may be broken" on days agy read 134K pages. The OCR facets replace it.
 *   gemini_key_drift  compared paid Gemini keys with Vercel's; the agy lanes use no key, and the one paid lane
 *                     (flash-lite) is metered by the spend dial, not by this.
 *
 * Checks:
 *   2. Gemini File API storage usage (should be <15GB of 20GB)
 *   3. Batch jobs stuck in pending >6h
 *   4. Books stuck in ocr_submitted >48h
 *   5. Translation throughput stall (books waiting but 0 pages translated in 2h)
 *   5b. Orphan submitted books (in *_submitted state with no job reference)
 *   11. Worker code drift — a live worker running code older than main (#5442)
 *   12. Root disk usage — critical at ≥ 90%, warning at ≥ 80% (#5534)
 *
 * Usage:
 *   set -a; source .env.production.local; set +a; node scripts/workers/pipeline-health-alert.mjs
 *     --dry-run   print the mail's text, send nothing, write nothing
 *     --html      with --dry-run, print the HTML instead
 *     --force     send even if today's mail has gone (one a UTC day, system_config.pipeline_alert_state.last_daily_day)
 *     --corpus-json=FILE / --board-json=FILE   with --dry-run: preview from `pipeline-now-push.mjs --corpus --dry-run` /
 *                 `router-board-push.mjs --dry-run` output instead of the stored documents
 */

// usage-ok: queries the Gemini API for batch job STATE to decide whether to
// alert. It never generates, so it spends nothing to record.

import { statfsSync, readFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { computeIndexDrift } from '../maintenance/ensure-indexes.mjs';
import { checkWorkerDrift } from '../audit/worker-code-drift.mjs';
import { facetsOf, queueOf, subjectOf, formatText, formatHtml, enrichStepsOf } from '../lib/facet-day.mjs';
import { readerStatesToday, READER_STATES_DAILY } from '../lib/reader-state.mjs';
import { RULE_LABEL } from '../lib/stale-routes.mjs';
import { loadEngines, engineDisagreements, formatEngines } from '../lib/engines.mjs';
import { engineCensus } from '../lib/engines-census.mjs';

const DRY = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');
const AS_HTML = process.argv.includes('--html');
const RETIRED = ['ocr_throughput', 'gemini_key_drift'];
// --corpus-json=FILE (with --dry-run): read the corpus report from a `pipeline-now-push.mjs --corpus --dry-run` file, to preview a mail before the nightly push.
const CORPUS_JSON = process.argv.find((x) => x.startsWith('--corpus-json='))?.split('=').slice(1).join('=') || null;
// --board-json=FILE (with --dry-run): the same for the router board (`router-board-push.mjs --dry-run`).
const BOARD_JSON = process.argv.find((x) => x.startsWith('--board-json='))?.split('=').slice(1).join('=') || null;

const MONGODB_URI = process.env.MONGODB_URI;
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const ALL_KEYS = [
  process.env.GEMINI_API_KEY_TIER3,
  process.env.GEMINI_API_KEY_2,
  process.env.GEMINI_API_KEY_3,
  process.env.GEMINI_API_KEY,
].filter(Boolean);

if (!MONGODB_URI) { console.error('MONGODB_URI not set'); process.exit(1); }

async function run() {
  const client = await MongoClient.connect(MONGODB_URI);
  const db = client.db('bookstore');

  const alerts = [];
  const now = new Date();
  const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);
  const sixHoursAgo = new Date(now - 6 * 60 * 60 * 1000);
  const twoDaysAgo = new Date(now - 48 * 60 * 60 * 1000);

  // 1. OCR throughput: retired (v3#460), see the header. The OCR facets in the mail measure it.

  // 2. Check Gemini File API storage
  for (let ki = 0; ki < ALL_KEYS.length; ki++) {
    try {
      let totalFiles = 0;
      let totalBytes = 0;
      let pageToken = null;

      do {
        const url = new URL(`${GEMINI_API_BASE}/files`);
        url.searchParams.set('key', ALL_KEYS[ki]);
        url.searchParams.set('pageSize', '100');
        if (pageToken) url.searchParams.set('pageToken', pageToken);

        const res = await fetch(url);
        if (!res.ok) break;
        const data = await res.json();
        const files = data.files || [];
        totalFiles += files.length;
        for (const f of files) totalBytes += parseInt(f.sizeBytes || 0);
        pageToken = data.nextPageToken;
      } while (pageToken);

      const gbUsed = totalBytes / 1024 / 1024 / 1024;
      if (gbUsed > 15) {
        alerts.push({
          level: 'warning',
          check: 'file_storage',
          message: `Key ${ki}: ${gbUsed.toFixed(1)} GB / 20 GB file storage used (${totalFiles} files). Risk of quota exhaustion.`,
        });
      } else if (totalFiles > 0) {
        console.log(`[health] Key ${ki}: ${totalFiles} files, ${gbUsed.toFixed(2)} GB`);
      }
    } catch (err) {
      console.log(`[health] Key ${ki} file check failed: ${err.message}`);
    }
  }

  // 3. Check for stale batch jobs (>24h is the actual stale threshold now)
  const twentyFourHoursAgo = new Date(now - 24 * 60 * 60 * 1000);
  const staleBatchJobs = await db.collection('batch_jobs').countDocuments({
    status: { $in: ['pending', 'processing'] },
    created_at: { $lt: twentyFourHoursAgo },
  });

  if (staleBatchJobs > 0) {
    alerts.push({
      level: 'warning',
      check: 'stale_batch_jobs',
      message: `${staleBatchJobs} batch jobs stuck for >24h.`,
    });
  }

  // 3b. Batch failure rate — alert if >50% failing in last 24h
  const recentFailed = await db.collection('batch_jobs').countDocuments({
    status: 'failed',
    job_name: { $exists: true },
    created_at: { $gte: oneDayAgo },
  });
  const recentTotal = await db.collection('batch_jobs').countDocuments({
    job_name: { $exists: true },
    created_at: { $gte: oneDayAgo },
  });
  if (recentTotal >= 10) {
    const failRate = recentFailed / recentTotal;
    if (failRate > 0.5) {
      alerts.push({
        level: 'critical',
        check: 'batch_failure_rate',
        message: `Batch failure rate ${(failRate * 100).toFixed(0)}% (${recentFailed}/${recentTotal} in 24h). Possible API quota exhaustion or outage.`,
      });
    } else {
      console.log(`[health] Batch failure rate: ${(failRate * 100).toFixed(0)}% (${recentFailed}/${recentTotal} in 24h)`);
    }
  }

  // 4. Check for books stuck in ocr_submitted
  const stuckBooks = await db.collection('books').countDocuments({
    'pipeline_auto.status': 'ocr_submitted',
    'pipeline_auto.updated_at': { $lt: twoDaysAgo },
  });

  if (stuckBooks > 0) {
    alerts.push({
      level: 'warning',
      check: 'stuck_books',
      message: `${stuckBooks} books stuck in ocr_submitted for >48h.`,
    });
  }

  // 5. Translation throughput stall detection
  // If books are in translate_submitted but 0 pages translated in 2h, translation is broken.
  const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
  const translateSubmitted = await db.collection('books').countDocuments({
    'pipeline_auto.status': 'translate_submitted',
  });
  if (translateSubmitted > 0) {
    const recentTranslations = await db.collection('pages').countDocuments({
      'translation.updated_at': { $gte: twoHoursAgo },
    });
    if (recentTranslations === 0) {
      alerts.push({
        level: 'critical',
        check: 'translation_stall',
        message: `${translateSubmitted} books in translate_submitted but 0 pages translated in 2h. Translate worker may be stuck.`,
      });
    }
  }

  // 5b. Orphan submitted books — in *_submitted state with no book.job
  for (const state of ['translate_submitted', 'ocr_submitted', 'images_submitted']) {
    const orphans = await db.collection('books').countDocuments({
      'pipeline_auto.status': state,
      $or: [{ job: { $exists: false } }, { job: null }],
    });
    if (orphans > 0) {
      alerts.push({
        level: 'warning',
        check: 'orphan_submitted',
        message: `${orphans} books in ${state} with no job reference. Pipeline orchestrator should auto-fix.`,
      });
    }
  }

  // 6. Sync-worker phase completion check
  // Verify that the last sync-worker run completed ALL phases (not just ran)
  const lastSync = await db.collection('cron_runs')
    .findOne({ cron: 'sync-worker' }, { sort: { timestamp: -1 } });
  if (lastSync) {
    const syncAge = now - lastSync.timestamp;
    const syncAgeHours = syncAge / (60 * 60 * 1000);
    if (syncAgeHours > 14) {
      alerts.push({
        level: 'warning',
        check: 'sync_worker_stale',
        message: `Last sync-worker run was ${syncAgeHours.toFixed(1)}h ago. Should run every 6h.`,
      });
    }
    if (lastSync.failed || lastSync.status === 'partial_failure') {
      const failedPhases = lastSync.phases_failed || lastSync.errors?.map(e => e.phase) || ['unknown'];
      alerts.push({
        level: 'critical',
        check: 'sync_worker_partial_failure',
        message: `Last sync-worker run had failed phases: ${failedPhases.join(', ')}. ${lastSync.errors?.map(e => `${e.phase}: ${e.error}`).join('; ') || ''}`,
      });
    }
    console.log(`[health] Sync-worker: last run ${syncAgeHours.toFixed(1)}h ago, status=${lastSync.status || 'success'}, phases=${lastSync.phases_completed?.join(',') || 'unknown'}`);
  } else {
    // "May never have run" is what this said for the seven weeks the worker was
    // exiting early on the pipeline pause (#3408) — true, unhelpful, and read as
    // a config nit rather than "six derived collections are frozen". A run that
    // bails before its first phase writes no cron_runs record at all, so absence
    // means "started and gave up" at least as often as "never scheduled".
    alerts.push({
      level: 'warning',
      check: 'sync_worker_missing',
      message: 'No sync-worker cron_runs record found — it is not completing runs. A record is only written after the phases execute, so an early exit looks identical to "never scheduled". Check /var/log/sourcelibrary/sync.log on the Hetzner box for the reason before assuming cron is at fault; everything it maintains (page counts, collection counts, gallery images, author slugs, analytics_usage, gemini_usage_daily) is frozen meanwhile.',
    });
  }

  // 7b. Stage-coverage snapshot freshness (#4708): the nightly 04:15 snapshot
  // wrote one row ever (2026-08-08) and then timed out every night for two
  // months, so the line page, its STALLED detector and its alerts were all
  // blind while nothing said so. The job that watches other stages for going
  // quiet must itself be watched.
  try {
    const snap = await db.collection('stage_coverage_snapshots')
      .find({}, { projection: { timestamp: 1 } }).sort({ timestamp: -1 }).limit(1).next();
    const snapAgeHours = snap ? (now - new Date(snap.timestamp)) / 3600000 : Infinity;
    if (snapAgeHours > 36) {
      alerts.push({
        level: 'warning',
        check: 'stage_coverage_stale',
        message: `Newest stage_coverage_snapshots row is ${snap ? `${snapAgeHours.toFixed(0)}h old (${new Date(snap.timestamp).toISOString()})` : 'MISSING'} — the 04:15 nightly snapshot is not completing, so /platform/admin/line and its STALLED/collector alerts are blind. Check /var/log/sourcelibrary/stage-coverage.log on Hetzner.`,
      });
    } else {
      console.log(`[health] Stage-coverage snapshot: newest ${snapAgeHours.toFixed(1)}h old`);
    }
  } catch (e) {
    alerts.push({ level: 'warning', check: 'stage_coverage_stale', message: `could not check (${e.message}) — UNKNOWN is not clear` });
  }

  // 8. Pause-age check (#2455): paused_phases sat for 6 days behind a "healthy"
  // status while 1,759 books piled up at archive_complete. Warn after 48h.
  try {
    const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
    const paused = control?.paused_phases || [];
    if (paused.length > 0) {
      const setAt = control.paused_phases_set_at ? new Date(control.paused_phases_set_at) : null;
      const ageHours = setAt ? (now - setAt) / 3600000 : Infinity;
      if (ageHours >= 48) {
        const backlog = await db.collection('books').countDocuments({
          'pipeline_auto.status': { $in: ['archive_complete', 'ocr_complete'] },
        });
        alerts.push({
          level: 'critical',
          check: 'paused_phases_stale',
          message: `paused_phases=[${paused.join(', ')}] set ${setAt ? ageHours.toFixed(0) + 'h ago' : 'at unknown time'} (reason: ${control.paused_phases_reason || 'none recorded'}). ${backlog} books queued behind the pause. Clear system_config.processing_control.paused_phases if no longer needed.`,
        });
      } else {
        console.log(`[health] paused_phases=[${paused.join(', ')}] active for ${ageHours.toFixed(0)}h (alerts at 48h)`);
      }
    }
  } catch (e) {
    console.error(`[health] pause-age check failed: ${e.message}`);
  }

  // 9. Gemini key parity: retired (v3#460), see the header.

  // 10. Index drift check (#2978): compare the checked-in index manifest
  // (scripts/maintenance/ensure-indexes.mjs) against what's actually live.
  // A missing manifest index is a warning (a query this platform relies on
  // may be about to collision-scan, as happened in the #2973 timeline outage).
  // An unknown-live index is informational only — NEVER auto-dropped; it just
  // means someone should figure out where it came from and add it to the
  // manifest (or drop it deliberately, by hand, after verifying it's unused).
  try {
    const drift = await computeIndexDrift(db);
    if (drift.missingFromLive.length > 0) {
      const names = drift.missingFromLive.map((i) => `${i.collection}.${i.options.name}`);
      alerts.push({
        level: 'warning',
        check: 'index_drift_missing',
        message: `${names.length} manifest index(es) not found live: ${names.slice(0, 10).join(', ')}${names.length > 10 ? ', ...' : ''}. Run scripts/maintenance/ensure-indexes.mjs --apply to create them (verify first — see #2978).`,
      });
    }
    if (drift.mismatched.length > 0) {
      const names = drift.mismatched.map((m) => `${m.collection}.${m.name}`);
      alerts.push({
        level: 'warning',
        check: 'index_drift_mismatched',
        message: `${names.length} index(es) share a name with the manifest but differ in key/options: ${names.join(', ')}. Manifest and live have diverged — reconcile in scripts/maintenance/ensure-indexes.mjs.`,
      });
    }
    if (drift.unknownLive.length > 0) {
      const names = drift.unknownLive.map((i) => `${i.collection}.${i.name}`);
      alerts.push({
        level: 'info',
        check: 'index_drift_unknown_live',
        message: `${names.length} live index(es) not in the manifest (informational only, never auto-dropped): ${names.slice(0, 10).join(', ')}${names.length > 10 ? ', ...' : ''}. Add them to scripts/maintenance/ensure-indexes.mjs once their purpose is confirmed.`,
      });
    }
    if (drift.missingFromLive.length === 0 && drift.mismatched.length === 0 && drift.unknownLive.length === 0) {
      console.log('[health] Index manifest matches live state exactly');
    }
  } catch (e) {
    console.error(`[health] index drift check failed: ${e.message}`);
  }

  // 11. Derived-rollup staleness (#3408). These collections are written by
  // sync-worker and read by dashboards; when the writer dies they don't error,
  // they just keep serving the last good value. gemini_usage_daily is the
  // dangerous one — a dead rollup and a genuinely idle pipeline both read
  // $0.00, so cost monitoring fails in the "everything is fine" direction.
  try {
    const newestDaily = await db.collection('gemini_usage_daily')
      .find({}).sort({ date: -1 }).limit(1).next();
    const dailyAgeDays = newestDaily?.date
      ? (now - new Date(newestDaily.date + 'T00:00:00Z')) / 86400000
      : Infinity;
    if (dailyAgeDays > 2) {
      alerts.push({
        level: 'warning',
        check: 'usage_rollup_stale',
        message: `gemini_usage_daily newest row is ${newestDaily?.date || 'MISSING'} (${Number.isFinite(dailyAgeDays) ? dailyAgeDays.toFixed(0) + 'd' : 'never'} old). Cost dashboards read $0.00 whether spend is zero or the rollup is dead. Fix the sync-worker usage_daily phase, then backfill: node scripts/maintenance/backfill-usage-daily.mjs --from <date>`,
      });
    } else {
      console.log(`[health] gemini_usage_daily current through ${newestDaily.date}`);
    }

    const snapshot = await db.collection('system_config').findOne({ _id: 'analytics_usage' });
    const snapAgeH = snapshot?.updated_at ? (now - new Date(snapshot.updated_at)) / 3600000 : Infinity;
    if (snapAgeH > 48) {
      alerts.push({
        level: 'warning',
        check: 'analytics_snapshot_stale',
        message: `system_config.analytics_usage last written ${Number.isFinite(snapAgeH) ? (snapAgeH / 24).toFixed(1) + 'd' : 'never'} ago. The /analytics dashboard is serving that snapshot as if it were current.`,
      });
    }
  } catch (e) {
    console.error(`[health] rollup staleness check failed: ${e.message}`);
  }

  // 11. Worker code drift (#5442): merged is not in effect for a long-lived loop. A
  // `--loop` worker kept code 8h older than main on 2026-10-01 while the checkout read
  // current. auto-pull.sh pushes this hourly via ntfy; this puts it in the daily email.
  try {
    const drift = await checkWorkerDrift(db, { repo: process.cwd() });
    if (drift.exit === 3) {
      alerts.push({
        // warning, not critical (v3#460): a loop worker behind main is a fact to act on, not an outage; auto-pull.sh
        // pages it hourly on ntfy, and a critical here made the daily subject red for weeks on one long-lived mirror.
        level: 'warning',
        check: 'worker_code_drift',
        message: `${drift.lines.filter(l => !l.startsWith('UNVERIFIED')).join(' | ')}. Restart is a human decision: check open batch runs and the lock it holds first. Re-check: node scripts/audit/worker-code-drift.mjs`,
      });
    } else {
      console.log(`[health] Worker code: ${drift.workers.length} live, none older than main`);
    }
  } catch (e) {
    alerts.push({ level: 'warning', check: 'worker_code_drift', message: `could not check (${e.message.split('\n')[0]}) — UNKNOWN is not clear` });
  }

  // 12. Root disk (#5534): on 2026-10-01 the Hetzner disk reached 100% and headless jobs
  // died without a log line. At the fill rate seen that day (~10 GB / 12 h), 90% leaves
  // about a day. Measured on the filesystem this script runs on.
  try {
    const fsStat = statfsSync('/');
    const usedPct = 100 * (1 - fsStat.bavail / fsStat.blocks);
    const freeGb = (fsStat.bavail * fsStat.bsize) / 1e9;
    const diskMsg = `root disk ${usedPct.toFixed(0)}% used, ${freeGb.toFixed(1)} GB free. Biggest dirs: du -xh --max-depth=1 /root | sort -rh | head`;
    if (usedPct >= 90) alerts.push({ level: 'critical', check: 'disk_full', message: diskMsg });
    else if (usedPct >= 80) alerts.push({ level: 'warning', check: 'disk_full', message: diskMsg });
    else console.log(`[health] Disk: ${diskMsg.split('.')[0]}`);
  } catch (e) {
    alerts.push({ level: 'warning', check: 'disk_full', message: `could not check (${e.message}) — UNKNOWN is not clear` });
  }

  // 7. Quick stats
  const ocrSubmitted = await db.collection('books').countDocuments({
    'pipeline_auto.status': 'ocr_submitted',
  });
  const pendingJobs = await db.collection('batch_jobs').countDocuments({
    status: { $in: ['pending', 'processing'] },
  });
  console.log(`[health] Pipeline: ${ocrSubmitted} books in ocr_submitted, ${pendingJobs} active batch jobs`);

  // Write the checks to system_config for the dashboards, as before.
  const status = alerts.some(a => a.level === 'critical') ? 'critical' : alerts.some(a => a.level === 'warning') ? 'warning' : 'healthy';
  for (const alert of alerts) console.log(`[${alert.level.toUpperCase()}] ${alert.check}: ${alert.message}`);
  if (!DRY) {
    await db.collection('system_config').updateOne(
      { _id: 'pipeline_health' },
      { $set: { alerts, last_check: now, status } },
      { upsert: true },
    );
  }

  // The daily mail (v3#460): one a UTC day, every day, whatever the checks say.
  const day = new Date(now.getTime() - 864e5).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  // The day's reader-state count (v3#461): counted here when the mail is the first job of the day to ask, and stored
  // for the 08:00 snapshot, /admin/pipeline and the brief. A dry run counts and stores nothing.
  let states = null;
  try {
    states = await readerStatesToday(db, { now, write: !DRY });
  } catch (err) {
    console.error(`[health] reader states not counted: ${err.message}`);
  }
  const inputs = await readFacetInputs(db, day);
  if (states) inputs.readerStates = [states, ...(inputs.readerStates ?? []).filter((d) => d.day !== states.day)];
  const facets = facetsOf(inputs, day);
  const board = inputs.board;
  const stale = Array.isArray(board?.stale) ? board.stale : null;
  const boardAge = board?.generated_at ? Math.round((now - new Date(board.generated_at)) / 60000) : null;
  // Engines that cannot run today (#2182 step 2), from the checkout's infrastructure/engines.json. No box pool reports
  // here, so the disagreement check is only "unavailable, yet yesterday shows its reads"; situation runs the flag half.
  let engines = null;
  try {
    const table = loadEngines();
    const wr = inputs.snapshots?.[0]?.what_ran ?? null;
    const check = engineDisagreements(table, { whatRan: wr?.day === day ? wr : null });
    engines = formatEngines(table, engineCensus(table), { rows: check.rows, unknown: ['login flags: situation compares them (box reports); the mail does not'] });
  } catch (err) {
    engines = [`Engines that cannot run today: infrastructure/engines.json could not be read (${String(err.message).slice(0, 100)})`];
  }
  const view = { day, facets, states, enrich: enrichStepsOf(inputs.snapshots), whatRan: inputs.snapshots?.[0]?.what_ran ?? null, engines, queue: queueOf(inputs.nextDaily), stale, staleLabel: RULE_LABEL, boardAge, alerts, retired: RETIRED };
  const subject = subjectOf({ day, facets, stale, critical: alerts.filter(a => a.level === 'critical') });
  if (DRY) {
    console.log(`\nSubject: ${subject}\n`);
    console.log(AS_HTML ? formatHtml(view) : formatText(view));
    await client.close();
    return;
  }
  const state = await db.collection('system_config').findOne({ _id: 'pipeline_alert_state' });
  if (state?.last_daily_day === today && !FORCE) {
    console.log(`[health] daily mail for ${day} already sent at ${state.last_sent_at?.toISOString?.() ?? state.last_sent_at}`);
  } else if (!process.env.RESEND_API_KEY) {
    console.error('[health] RESEND_API_KEY not set: daily mail not sent');
  } else {
    try {
      const { Resend } = await import('resend');
      const resend = new Resend(process.env.RESEND_API_KEY);
      const res = await resend.emails.send({
        from: 'Source Library <noreply@sourcelibrary.org>',
        to: process.env.ALERT_EMAIL || 'derek@sourcelibrary.org',
        subject,
        html: formatHtml(view),
        text: formatText(view),
      });
      if (res?.error) throw new Error(res.error.message || JSON.stringify(res.error));
      await db.collection('system_config').updateOne(
        { _id: 'pipeline_alert_state' },
        { $set: { last_sent_at: new Date(), last_daily_day: today, last_subject: subject, last_alerts: alerts.filter(a => a.level === 'critical') } },
        { upsert: true },
      );
      console.log(`[health] daily mail sent: ${subject}`);
    } catch (emailErr) {
      console.error('[health] daily mail failed:', emailErr.message);
    }
  }

  await client.close();
}

/**
 * Everything the facet mail reads, each read on its own: one that fails leaves its facets "not measured" and the
 * mail still goes. All small: one document each, ~9 snapshot rows, book_checks (~3K rows), books created in 8 days on
 * the {visible, created_at} index.
 */
async function readFacetInputs(db, day) {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 864e5);
  const ops = db.collection('ops_reports');
  const got = await Promise.allSettled([
    CORPUS_JSON ? JSON.parse(readFileSync(CORPUS_JSON, 'utf8')) : ops.findOne({ _id: 'pipeline-now:corpus' }, { projection: { since: 1, generated_at: 1, ocr_per_day: 1, translated_per_day: 1, ocr_work_per_day: 1, translated_work_per_day: 1, handoffs_per_day: 1 } }),
    db.collection('stage_coverage_snapshots').find({}, { projection: { timestamp: 1, 'stages.stage': 1, 'stages.delta': 1, 'stages.status': 1, 'stages.covered': 1, 'stages.total': 1, 'stages.per_day.n': 1, 'stages.per_day.day': 1, 'stages.stale.n': 1, 'stages.stale.why': 1, what_ran: 1 } }).sort({ timestamp: -1 }).limit(9).maxTimeMS(20_000).toArray(),
    ops.find({ type: 'pipeline_next_daily' }, { projection: { day: 1, steps: 1 } }).sort({ day: -1 }).limit(1).maxTimeMS(20_000).toArray(),
    db.collection('book_checks').aggregate([
      { $project: { book_id: 1, method_id: 1, d: { $substrBytes: [{ $toString: '$checked_at' }, 0, 10] } } },
      { $match: { d: { $gte: from.toISOString().slice(0, 10) } } },
      { $group: { _id: { d: '$d', m: '$method_id' }, rows: { $sum: 1 }, books: { $addToSet: '$book_id' } } },
    ], { maxTimeMS: 30_000 }).toArray(),
    db.collection('books').aggregate([
      { $match: { visible: { $in: [true, false] }, created_at: { $gte: from } } },
      { $group: { _id: { d: { $dateToString: { format: '%Y-%m-%d', date: '$created_at' } }, p: { $ifNull: ['$image_source.provider', 'unknown'] } }, books: { $sum: 1 }, pages: { $sum: { $ifNull: ['$pages_count', 0] } } } },
    ], { maxTimeMS: 60_000 }).toArray(),
    BOARD_JSON ? JSON.parse(readFileSync(BOARD_JSON, 'utf8')) : ops.findOne({ _id: 'router-board:latest' }, { projection: { stale: 1, generated_at: 1 } }),
    ops.find({ type: READER_STATES_DAILY }, { projection: { day: 1, change: 1 } }).sort({ day: -1 }).limit(9).maxTimeMS(20_000).toArray(),
  ]);
  const [corpus, snapshots, nextDaily, checkRows, importRows, board, readerStates] = got.map((r, i) => {
    if (r.status === 'fulfilled') return r.value;
    console.error(`[health] facet read ${i} failed: ${r.reason?.message}`);
    return null;
  });
  const fold = (rows, key, nameOf, count) => {
    if (!rows) return null;
    const by = {};
    for (const r of rows) {
      const d = (by[r._id.d] ??= { day: r._id.d, books: 0, pages: 0, rows: 0, [key]: {} });
      const n = count(r);
      d.books += n; d.pages += r.pages || 0; d.rows += r.rows || 0;
      d[key][nameOf(r)] = (d[key][nameOf(r)] ?? 0) + n;
    }
    return Object.values(by);
  };
  // Books checked: distinct per day across methods (a book read by two methods counts once in the total).
  let checks = null;
  if (checkRows) {
    checks = fold(checkRows, 'methods', (r) => r._id.m || 'unknown', (r) => r.books.length);
    for (const c of checks) c.books = new Set(checkRows.filter((r) => r._id.d === c.day).flatMap((r) => r.books.map(String))).size;
    for (const c of checks) c.pages = null;
  }
  const imports = fold(importRows, 'providers', (r) => r._id.p, (r) => r.books);
  return { corpus, snapshots, nextDaily, readerStates, checks, imports, board };
}

run().catch(err => { console.error(err); process.exit(1); });
