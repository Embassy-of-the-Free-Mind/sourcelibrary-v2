#!/usr/bin/env node
/**
 * Uptime monitor for Source Library.
 * Checks key endpoints, logs to MongoDB, alerts via ntfy.sh on new failures.
 *
 * Usage:
 *   node scripts/uptime-monitor.mjs             # Run checks, write to DB, alert on failure
 *   node scripts/uptime-monitor.mjs --check      # Print status only, no DB writes (legacy flag)
 *   node scripts/uptime-monitor.mjs --probe-only # Same as --check: probe all, print table, no DB/ntfy side-effects
 *
 * Cron (every 5 min on Hetzner):
 *   See below for crontab line — run with env sourced.
 *
 * Deploy after merge:
 *   cd /root/sourcelibrary && git pull
 *   (No service restart needed — cron runs the script directly)
 */

import { MongoClient } from 'mongodb';
import { realpathSync } from 'node:fs';
import { operatorPass } from './audit/web-origin-fallbacks.mjs';
import { fileURLToPath } from 'node:url';
import { ntfyPost, ntfyUrl } from './lib/ntfy-send.mjs';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export const ENDPOINTS = [
  // Use .vercel.app to bypass Cloudflare JS challenge (Hetzner IP gets 403 on sourcelibrary.org)
  { name: 'health', url: 'https://sourcelibrary-v2.vercel.app/api/health' },
  { name: 'api', url: 'https://sourcelibrary-v2.vercel.app/api/books?limit=1' },

  // Tenant embed routes — two-shot probe: cold_ms logged, warm_ms used for SLO
  {
    name: 'embed_bph',
    url: 'https://sourcelibrary-v2.vercel.app/embed/bph?host_path=%2Fdigital-collection-search',
    twoShot: true,
    latencySloMs: 1000,
    checkBody: true,
  },
  // embed_ficino was dropped (#5075): there is no `ficino` tenant, so /embed/ficino has always
  // rendered notFound() behind a 200 (`data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"`) — the probe
  // reported 2,010/2,015 OK for a page that does not exist. Re-add it when the tenant does.
  {
    name: 'embed_bhutan',
    url: 'https://sourcelibrary-v2.vercel.app/embed/bhutan',
    twoShot: true,
    // Bhutan embed SSR sits ~900ms warm and trips a 1000ms SLO on cold-adjacent
    // hits (the warm shot can land on a different cold lambda instance under
    // load-balancing), producing flapping "DOWN" alerts that aren't outages.
    // 2500ms gives headroom while still catching a genuine stall.
    latencySloMs: 2500,
    checkBody: true,
  },

  // thenaturelibrary.org (#1815): served by small-web-1 behind Cloudflare since 2026-12-03 (#774).
  // Its zone is on Cloudflare's free plan, whose Bot Fight Mode challenges this box (403 `cf-mitigated:
  // challenge`) and cannot be skipped by any custom rule; only an IP Access allow rule would exempt us.
  // So the two pages are read through the staging name in our own zone, which Caddy sends to the SAME
  // Next process (reverse_proxy localhost:3000), the way the probes above use *.vercel.app. The public
  // name is probed on robots.txt, which the challenge spares: that leg covers DNS, the zone, the edge
  // and Caddy on thenaturelibrary.org itself. A marker, not a 200: a challenge or an error page that
  // answers 200 still counts as down. If the zone moves back to Vercel (the #774 undo), nature_public
  // fails on its x-origin check by design; change or drop it with the move.
  {
    name: 'nature_home',
    site: 'Nature Library',
    url: 'https://nature-staging.sourcelibrary.org/',
    bodyMarker: '<title>The Nature Library',
    checkBody: true,
  },
  {
    name: 'nature_taxon',
    site: 'Nature Library',
    url: 'https://nature-staging.sourcelibrary.org/taxon/6930',
    bodyMarker: 'Anas platyrhynchos',
    checkBody: true,
  },
  {
    name: 'nature_public',
    site: 'Nature Library',
    // robots.txt is edge-cacheable for 4 h; a fresh query string each run makes the edge ask the box.
    url: 'https://thenaturelibrary.org/robots.txt',
    cacheBust: true,
    bodyMarker: 'Sitemap: https://thenaturelibrary.org/sitemap.xml',
    expectHeader: ['x-origin', 'small-web'],
  },

  // The master relay on cloudlayer (#1977, #1613 step 3): Caddy → scripts/workers/master-relay.mjs, which serves the
  // archived-fallback Worker the masters that have left R2. /healthz needs no key and answers "ok" from node itself,
  // so a 200 here means DNS, TLS, Caddy and the relay process are all up (not that the Storage Boxes answer).
  // armOnFirstOk: the name had no DNS record when the probe was added, so its failures are neither recorded nor paged
  // until it has answered OK once; from then on it pages like any other. (uptime_checks keeps 30 days, so an outage
  // longer than that disarms it again; it will have paged every hour before then.) Undo: infrastructure/master-relay.
  {
    name: 'master_relay',
    site: 'Master relay',
    url: 'https://relay-masters.sourcelibrary.org/healthz',
    bodyMarker: 'ok',
    armOnFirstOk: true,
  },

  // The app box (#1987): sign-in, admin and keyed calls, behind the web-origin Worker. /_app/healthz is Caddy's
  // rewrite to /api/health (a Mongo ping) on the box, reached through the Worker and the box's tunnel, so a 200 with
  // `x-sl-origin: app` means the Worker's binding, the tunnel, Caddy, Next and the database login all work. The
  // Worker sends /_app/* to the box whenever it has an app binding, whatever APP_PERCENT is, so this probes the box
  // while it is dark too. Main's address is challenged on sourcelibrary.org, so the probe carries the operator pass
  // (operatorPass(): our host only, never logged). armOnFirstOk: the box does not exist yet (DECISION on #1987).
  // Until the Worker has an app binding, /_app/* is Vercel's 404 and the probe stays unarmed.
  {
    name: 'app_box',
    site: 'App box',
    url: 'https://sourcelibrary.org/_app/healthz',
    cacheBust: true,
    bodyMarker: '"status":"ok"',
    expectHeader: ['x-sl-origin', 'app'],
    operatorPass: true,
    armOnFirstOk: true,
  },
];

const TIMEOUT_MS = 30_000;
const NTFY_TOPIC = ntfyUrl();
// How long to suppress repeat alerts for the same endpoint (1 hour)
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
// Warm response threshold below which we send a recovery notification (headroom under 1000ms SLO)
const RECOVERY_WARM_THRESHOLD_MS = 800;
// Delay between the two shots in a two-shot probe
const TWO_SHOT_DELAY_MS = 250;
// The embed catalogue routes STREAM (src/app/embed/[tenant]/(library)/loading.tsx): the 200 shell goes out first and
// the page renders inside a Suspense boundary. A render that throws after the shell (a Mongo
// maxTimeMS expiry, #5075) never changes the status code and never puts "Something went wrong"
// in the HTML — the error boundary is rendered client-side. What React (Fizz) DOES emit is
// `$RX("B:0","<digest>",…)` for a boundary whose server render errored (or the attribute form
// `<template data-rxi data-bid=… data-dgst=…>`), and the RSC payload carries `"digest":"…"`.
// The old patterns ('Something went wrong', 'digest:') matched none of these: 174 render
// timeouts in one week against 2,016/2,016 OK checks.
const ERROR_BODY_PATTERNS = [
  { re: /\$RX\("B:/, label: 'streamed render error ($RX)' },
  { re: /data-dgst=/, label: 'streamed render error (data-dgst)' },
  { re: /\\?"digest\\?":/, label: 'RSC error digest' },
];

const PROBE_ONLY = process.argv.includes('--probe-only') || process.argv.includes('--check');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Inspect a streamed HTML body for a render that failed behind a 200 shell.
 * Returns a reason string, or null when the page completed.
 *
 * Two assertions: (1) no boundary reports a server render error; (2) every Suspense
 * boundary the shell opened (`<template id="B:n">`) was later completed (`$RC("B:n"`) —
 * a boundary left pending means the stream ended before the page arrived.
 */
export function detectStreamedRenderError(body) {
  for (const { re, label } of ERROR_BODY_PATTERNS) {
    if (re.test(body)) return `error body detected: ${label}`;
  }
  const opened = new Set([...body.matchAll(/<template id="(B:\d+)"/g)].map(m => m[1]));
  const done = new Set([
    ...[...body.matchAll(/\$RC\("(B:\d+)"/g)].map(m => m[1]),
    ...[...body.matchAll(/data-bid="(B:\d+)"/g)].map(m => m[1]),
  ]);
  const pending = [...opened].filter(id => !done.has(id));
  if (pending.length > 0) return `unresolved suspense boundary (${pending.join(', ')})`;
  return null;
}

/**
 * Judge a single-shot answer for endpoints that declare what a working page looks like
 * (bodyMarker / expectHeader / checkBody). Returns a reason string, or null when the page is right.
 * `headers` is a Headers-like object with get(). A Cloudflare challenge is named as such, so a page
 * reads "challenged", not a vague "marker missing", and nobody fixes the site for an edge rule.
 */
export function judgeSingleShot(endpoint, status, headers, body) {
  if (headers.get('cf-mitigated')) return `challenged by Cloudflare (cf-mitigated: ${headers.get('cf-mitigated')}, HTTP ${status})`;
  if (status < 200 || status >= 300) return `HTTP ${status}`;
  if (endpoint.expectHeader) {
    const [name, want] = endpoint.expectHeader;
    const got = headers.get(name);
    if (got !== want) return `header ${name} is ${got == null ? 'absent' : JSON.stringify(got)}, expected ${JSON.stringify(want)}`;
  }
  if (endpoint.bodyMarker && !body.includes(endpoint.bodyMarker)) {
    return `body marker missing: ${JSON.stringify(endpoint.bodyMarker)}`;
  }
  if (endpoint.checkBody) return detectStreamedRenderError(body);
  return null;
}

/** The probe's request headers: the operator pass only for an endpoint that asks for it, and only to our host. */
export function probeHeaders(endpoint, url, env = process.env) {
  const headers = { 'User-Agent': 'SourceLibrary-UptimeMonitor/1.0' };
  if (endpoint?.operatorPass) {
    const { pass } = operatorPass(env.SL_EDGE_OPERATOR_PASS || '', url);
    if (pass) headers['X-SL-Operator-Pass'] = pass;
  }
  return headers;
}

async function fetchWithTimeout(url, endpoint = null) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: probeHeaders(endpoint, url),
      // A redirect would carry the operator pass to wherever it points: an endpoint that sends it follows none.
      redirect: endpoint?.operatorPass ? 'manual' : 'follow',
    });
    clearTimeout(timer);
    return { res, latency_ms: Date.now() - start };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

async function checkEndpoint(endpoint) {
  // ---- Two-shot probe (embed endpoints only) ----
  if (endpoint.twoShot) {
    return checkTwoShot(endpoint);
  }

  // ---- Standard single-shot probe ----
  const start = Date.now();
  try {
    const url = endpoint.cacheBust
      ? `${endpoint.url}${endpoint.url.includes('?') ? '&' : '?'}uptime=${Date.now()}`
      : endpoint.url;
    const { res, latency_ms } = await fetchWithTimeout(url, endpoint);
    let reason;
    if (endpoint.bodyMarker || endpoint.expectHeader || endpoint.checkBody) {
      const body = await res.text().catch(() => '');
      reason = judgeSingleShot(endpoint, res.status, res.headers, body);
    } else {
      await res.text().catch(() => {});
      reason = res.status >= 200 && res.status < 300 ? null : `HTTP ${res.status}`;
    }
    const ok = reason === null;
    return {
      endpoint: endpoint.name,
      url: endpoint.url,
      status: res.status,
      ok,
      latency_ms,
      error: reason,
      reason,
      checked_at: new Date(),
    };
  } catch (err) {
    return {
      endpoint: endpoint.name,
      url: endpoint.url,
      status: 0,
      ok: false,
      latency_ms: Date.now() - start,
      error: err.name === 'AbortError' ? `Timeout after ${TIMEOUT_MS}ms` : err.message,
      reason: err.name === 'AbortError' ? `Timeout after ${TIMEOUT_MS}ms` : err.message,
      checked_at: new Date(),
    };
  }
}

async function checkTwoShot(endpoint) {
  const checked_at = new Date();

  // --- First shot (warm-up; latency logged but not used for SLO) ---
  // The cold shot is where a slow loader actually times out, so its body is checked too:
  // a reader landing on a cold lambda sees that error page (#5075).
  let cold_ms = null;
  let cold_status = null;
  let coldBodyError = null;
  try {
    const { res, latency_ms } = await fetchWithTimeout(endpoint.url);
    const body = await res.text().catch(() => '');
    if (endpoint.checkBody && res.status >= 200 && res.status < 300) {
      coldBodyError = detectStreamedRenderError(body);
    }
    cold_ms = latency_ms;
    cold_status = res.status;
  } catch (err) {
    cold_ms = TIMEOUT_MS;
    cold_status = 0;
  }

  // Small pause between shots
  await new Promise(r => setTimeout(r, TWO_SHOT_DELAY_MS));

  // --- Second shot (SLO measurement) ---
  const warmStart = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const res = await fetch(endpoint.url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'SourceLibrary-UptimeMonitor/1.0' },
      redirect: 'follow',
    });
    clearTimeout(timer);
    const warm_ms = Date.now() - warmStart;

    const httpOk = res.status >= 200 && res.status < 300;

    // Body check for RSC error boundaries
    let bodyError = null;
    if (endpoint.checkBody && httpOk) {
      bodyError = detectStreamedRenderError(await res.text());
      if (!bodyError && coldBodyError) bodyError = `cold shot: ${coldBodyError}`;
    } else {
      await res.text().catch(() => {});
    }

    // Latency SLO check (warm_ms only)
    let sloError = null;
    if (httpOk && !bodyError && endpoint.latencySloMs && warm_ms > endpoint.latencySloMs) {
      sloError = `slow: ${warm_ms}ms > ${endpoint.latencySloMs}ms`;
    }

    const reason = !httpOk
      ? `HTTP ${res.status}`
      : bodyError || sloError || null;

    const ok = httpOk && !bodyError && !sloError;

    return {
      endpoint: endpoint.name,
      url: endpoint.url,
      status: res.status,
      ok,
      latency_ms: warm_ms,  // primary latency = warm shot
      warm_ms,
      cold_ms,
      latency_slo_ms: endpoint.latencySloMs ?? null,
      error: reason,
      reason,
      checked_at,
    };
  } catch (err) {
    const warm_ms = Date.now() - warmStart;
    const msg = err.name === 'AbortError' ? `Timeout after ${TIMEOUT_MS}ms` : err.message;
    return {
      endpoint: endpoint.name,
      url: endpoint.url,
      status: 0,
      ok: false,
      latency_ms: warm_ms,
      warm_ms,
      cold_ms,
      error: msg,
      reason: msg,
      checked_at,
    };
  }
}

// Priority tiers (#6181): a hard outage (non-2xx, timeout) buzzes the phone; a latency-only SLO
// breach and a recovery arrive silently (low) — embed_bph flapping on 1.1 s vs a 1.0 s SLO paged
// six times a day without being an outage.
// The site an endpoint belongs to, for the alert title: a Nature Library page must not read "Source Library DOWN".
function siteOf(endpointName) {
  return ENDPOINTS.find(e => e.name === endpointName)?.site || 'Source Library';
}

// Wake or quiet (#1431): only "Source Library DOWN" (a hard outage of the reader site) and its recovery are class
// reader-down; a slow page and the other sites (Nature Library staging, the master relay, the app box) go to the
// quiet topic, which the morning digest reads.
export function wakeFor(site, { latency = false, recovery = false } = {}) {
  if (site !== 'Source Library' || latency) return {};
  return recovery ? { wake: 'reader-down', cleared: true } : { wake: 'reader-down' };
}

/**
 * An alarm pages once (#1654, Derek 2026-12-11): when did this endpoint's current failure streak first SOUND? The
 * streak starts after its last OK (or merely slow) check; the first failure in it marked `paged` (a high alert ntfy accepted, not a
 * quiet repeat) is the answer. null = nothing in this streak has sounded yet, so this alert is a first and sounds.
 * Per endpoint, so a second endpoint failing under the same "Source Library DOWN" title is a first. Any error: null.
 */
export async function pagedSince(checksCol, endpoint, before) {
  try {
    // The streak ends at an OK check, or at one that answered but only slowly (a 2xx "slow:" check is stored ok: false,
    // yet the site was up): a hard outage after it is a new outage and sounds.
    const lastOk = await checksCol.findOne(
      { endpoint, checked_at: { $lt: before }, $or: [{ ok: true }, { status: { $gte: 200, $lt: 300 }, reason: /^slow:/ }] },
      { sort: { checked_at: -1 }, projection: { checked_at: 1 } },
    );
    const first = await checksCol.findOne(
      { endpoint, ok: false, paged: true, checked_at: { $gt: lastOk?.checked_at ?? new Date(0), $lt: before } },
      { sort: { checked_at: 1 }, projection: { checked_at: 1 } },
    );
    return first?.checked_at ?? null;
  } catch (err) {
    console.error(`[uptime] page-once lookup failed, alerting at full priority: ${err.message}`);
    return null;
  }
}

/** true when ntfy accepted the post. Never throws. */
export async function sendAlert(message, title = 'Source Library DOWN', priority = 'high', route = {}) {
  try {
    const res = await ntfyPost(NTFY_TOPIC, {
      method: 'POST',
      headers: {
        'Title': title,
        'Priority': priority,
        'Tags': 'warning',
      },
      body: message,
    }, route);
    if (!res?.ok) console.error(`[uptime] ntfy did not accept the alert: HTTP ${res?.status}`);
    return Boolean(res?.ok);
  } catch (err) {
    console.error(`[uptime] Failed to send ntfy alert: ${err.message}`);
    return false;
  }
}

function printResults(results) {
  const ts = new Date().toISOString();
  const hasTwoShot = results.some(r => r.warm_ms !== undefined);

  if (hasTwoShot) {
    // Full table with cold/warm columns
    console.log(`\n[uptime] ${ts}`);
    console.log(`  ${'STATUS'.padEnd(6)}  ${'ENDPOINT'.padEnd(14)}  ${'LATENCY'.padEnd(10)}  ${'COLD'.padEnd(10)}  ${'WARM'.padEnd(10)}  DETAIL`);
    console.log(`  ${'------'.padEnd(6)}  ${'--------'.padEnd(14)}  ${'-------'.padEnd(10)}  ${'----'.padEnd(10)}  ${'----'.padEnd(10)}  ------`);
    for (const r of results) {
      const icon = r.ok ? 'OK   ' : 'FAIL ';
      const latency = `${r.latency_ms}ms`;
      const cold = r.cold_ms != null ? `${r.cold_ms}ms` : '-';
      const warm = r.warm_ms != null ? `${r.warm_ms}ms` : '-';
      const detail = r.ok ? '' : (r.reason || r.error || '');
      console.log(`  ${icon}  ${r.endpoint.padEnd(14)}  ${latency.padEnd(10)}  ${cold.padEnd(10)}  ${warm.padEnd(10)}  ${detail}`);
    }
  } else {
    // Simple table (legacy format)
    console.log(`\n[uptime] ${ts}`);
    for (const r of results) {
      const icon = r.ok ? 'OK' : 'FAIL';
      const detail = r.ok ? `${r.latency_ms}ms` : r.error;
      console.log(`  ${icon}  ${r.endpoint.padEnd(12)} ${detail}`);
    }
  }
  console.log('');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Run all checks in parallel
  let results = await Promise.all(ENDPOINTS.map(checkEndpoint));

  printResults(results);

  if (PROBE_ONLY) {
    process.exit(0);
  }

  // Connect to MongoDB
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('[uptime] MONGODB_URI not set, skipping DB write');
    process.exit(1);
  }

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db('bookstore');
    const checksCol = db.collection('uptime_checks');
    const errorsCol = db.collection('application_errors');

    // Not armed yet (armOnFirstOk): an endpoint added before it exists (a DNS record still to come) is neither
    // recorded nor paged while it has never answered OK, so it adds no failed rows to uptime_checks or
    // application_errors (the health digest reads both). Its first OK answer is recorded and arms it for good.
    const unarmed = new Set();
    for (const r of results) {
      if (r.ok || !ENDPOINTS.find(e => e.name === r.endpoint)?.armOnFirstOk) continue;
      const everOk = await checksCol.findOne({ endpoint: r.endpoint, ok: true }, { projection: { _id: 1 } });
      if (!everOk) {
        unarmed.add(r.endpoint);
        console.log(`[uptime] ${r.endpoint} ${r.reason || r.error} — not armed yet (never answered OK): not recorded, not alerting`);
      }
    }
    results = results.filter(r => !unarmed.has(r.endpoint));
    if (results.length === 0) return;

    // Write all results
    const insertResult = await checksCol.insertMany(results);
    // Attach inserted IDs for later updateOne calls
    results.forEach((r, i) => { r._id = insertResult.insertedIds[i]; });

    // Ensure TTL index exists (auto-delete after 30 days)
    // Deliberate heartbeat retention, kept per #2976 decision 2026-07-05.
    await checksCol.createIndex(
      { checked_at: 1 },
      { expireAfterSeconds: 30 * 24 * 3600, background: true }
    ).catch(() => {}); // ignore if already exists

    // Ensure query index for the API route
    await checksCol.createIndex(
      { endpoint: 1, checked_at: -1 },
      { background: true }
    ).catch(() => {});

    // Handle failures
    const failures = results.filter(r => !r.ok);
    if (failures.length > 0) {
      // Write to application_errors
      const errorDocs = failures.map(f => ({
        source: 'uptime_monitor',
        endpoint: f.endpoint,
        url: f.url,
        error: f.error,
        reason: f.reason,
        status: f.status,
        latency_ms: f.latency_ms,
        warm_ms: f.warm_ms,
        cold_ms: f.cold_ms,
        timestamp: f.checked_at,
      }));
      await errorsCol.insertMany(errorDocs);

      // Check cooldown + consecutive-fail gate for each failing endpoint
      for (const f of failures) {
        // 1-hour cooldown: skip if we already alerted recently
        const recentAlert = await checksCol.findOne({
          endpoint: f.endpoint,
          ok: false,
          alerted: true,
          checked_at: { $gte: new Date(Date.now() - ALERT_COOLDOWN_MS) },
        });

        if (recentAlert) {
          console.log(`[uptime] ${f.endpoint} still failing, alert suppressed (cooldown)`);
          continue;
        }

        // Two-consecutive-fails gate: a latency SLO violation or a streamed render error behind
        // a 200 (#5075 — intermittent under Atlas load) alerts only if the PREVIOUS check also
        // failed. Every failure is still recorded in uptime_checks. Network outages (non-200
        // status) skip this gate. The previous check is the one before this run's — this run's
        // row is already inserted, and matching it made the gate always pass.
        const is200 = f.status !== 0 && f.status >= 200 && f.status < 300;
        const isLatencyViolation = is200 && !!f.reason && f.reason.startsWith('slow:');
        if (is200) {
          const prevCheck = await checksCol.findOne(
            { endpoint: f.endpoint, checked_at: { $lt: f.checked_at } },
            { sort: { checked_at: -1 } }
          );
          if (!prevCheck || prevCheck.ok) {
            console.log(`[uptime] ${f.endpoint} ${f.reason} (first occurrence), waiting for second consecutive fail before alerting`);
            continue;
          }
          console.log(`[uptime] ${f.endpoint} failing on consecutive checks — alerting`);
        }

        const msg = `${f.endpoint} is down: ${f.reason || f.error} (${f.url})`;
        console.log(`[uptime] ALERTING: ${msg}`);
        const site = siteOf(f.endpoint);
        const route = wakeFor(site, { latency: isLatencyViolation });
        // A wake alarm that already sounded in this failure streak repeats at min (#1654); the first one sounds.
        const repeatSince = route.wake ? await pagedSince(checksCol, f.endpoint, f.checked_at) : null;
        if (repeatSince) console.log(`[uptime] ${f.endpoint} has paged since ${repeatSince.toISOString()}: repeat at min`);
        const sent = await sendAlert(msg, isLatencyViolation ? `${site} slow` : `${site} DOWN`, isLatencyViolation ? 'low' : 'high', repeatSince ? { ...route, repeatSince } : route);

        // Mark this check as alerted; `paged` only when a wake alarm actually sounded (not a repeat, not refused)
        await checksCol.updateOne(
          { _id: f._id },
          { $set: { alerted: true, ...(route.wake && sent && !repeatSince ? { paged: true } : {}) } }
        );
      }
    }

    // Send recovery notification if endpoint was down and is now back and fast
    for (const r of results.filter(r => r.ok)) {
      // For two-shot embed endpoints, recovery requires warm_ms to be comfortably
      // under the endpoint's own SLO (80% of it), falling back to the global
      // headroom threshold. A flat 800ms would never let a 2500ms-SLO endpoint recover.
      if (r.warm_ms !== undefined) {
        const recoveryCeiling = r.latency_slo_ms
          ? Math.max(RECOVERY_WARM_THRESHOLD_MS, r.latency_slo_ms * 0.8)
          : RECOVERY_WARM_THRESHOLD_MS;
        if (r.warm_ms >= recoveryCeiling) {
          continue; // still marginal — don't declare recovery yet
        }
      }

      const lastFail = await checksCol.findOne(
        {
          endpoint: r.endpoint,
          ok: false,
          alerted: true,
          checked_at: { $gte: new Date(Date.now() - ALERT_COOLDOWN_MS) },
        },
        { sort: { checked_at: -1 } }
      );

      if (lastFail) {
        // Check if we already sent a recovery notification since the last failure
        const recoveryAlreadySent = await checksCol.findOne({
          endpoint: r.endpoint,
          ok: true,
          recovery_sent: true,
          checked_at: { $gt: lastFail.checked_at },
        });

        if (!recoveryAlreadySent) {
          const latencyNote = r.warm_ms !== undefined ? `warm ${r.warm_ms}ms` : `${r.latency_ms}ms`;
          const msg = `${r.endpoint} recovered (${latencyNote})`;
          console.log(`[uptime] RECOVERY: ${msg}`);
          await sendAlert(msg, `${siteOf(r.endpoint)} Recovered`, 'low', wakeFor(siteOf(r.endpoint), { recovery: true }));
          await checksCol.updateOne(
            { _id: r._id },
            { $set: { recovery_sent: true } }
          );
        }
      }
    }

    console.log(`[uptime] Wrote ${results.length} checks to DB`);
  } finally {
    await client.close();
  }
}

// Run only as a script; importing (tests/unit/uptime-monitor-body.test.ts) must not probe.
// realpath: the cron runs it from /root/sourcelibrary, which may be a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error('[uptime] Fatal:', err);
    process.exit(1);
  });
}
