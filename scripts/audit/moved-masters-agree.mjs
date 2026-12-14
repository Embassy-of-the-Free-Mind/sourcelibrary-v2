#!/usr/bin/env node
// PRIOR ART: scripts/audit/r2-masters-inventory.ts (#1613) — R2 by prefix and book state, plus e2/Glacier coverage
//   from the copy ledgers; it never reads the moved-masters record and never asks the Storage Box.
//   scripts/maintenance/copy-r2-to-storage-box.mjs --verify re-hashes copied folders against R2, which is exactly
//   what cannot be done once R2 no longer holds them. scripts/lib/moved-masters.mjs defines the record.
/**
 * moved-masters-agree — does the record of what left R2 agree with R2 and the Storage Boxes? (#1637; daily, #2282)
 *
 * For every marker under `moved-masters/` in R2 (scripts/lib/moved-masters.mjs):
 *   - the marker parses and validates (a damaged marker is a finding: it stops master-freeze writers);
 *   - a marker that names no movable folder (`moved-masters/pages/…`: `pages/` is not movable, #1665; or any other
 *     key under the prefix) is a finding, `unmapped-marker`: nothing reads it, so whatever it meant is unguarded;
 *   - R2: the folder holds NO object. Objects still there are `r2-still-holds`, a finding, EXCEPT while the marker
 *     is younger than IN_FLIGHT_MS (24 h): the delete tool writes the marker, waits MOVE_SETTLE_MS (15 min) and then
 *     deletes, and a unit checks and marks a whole wave before its first delete, so a marked folder can keep its R2
 *     objects for hours (2026-12-11: 136 wave-2 folders, marked 16:35–16:47Z, read as findings at 16:59Z). Those are
 *     counted and listed as `in flight`, never paged. A marker older than a day with R2 objects is a finding;
 *   - every Storage Box the record names (`sl-masters-1`, `sl-masters-2`; moved-masters.mjs STORES) holds exactly
 *     the record's object count and bytes. A folder leaves R2 with one checked box copy (#1832; e2 is cancelled).
 *     This holds for an in-flight folder too: its box copy was hashed before its marker was written;
 *   - no file in that box copy was modified after the record's `verified_at` for that box (the moment the delete
 *     tool hashed it). The box keeps R2's upload time as a file's modification time (measured 2026-12-11: July
 *     2026 for a batch 1 folder), so a later one means the file was rewritten after its hash was taken. Read from
 *     the same `stat` that counts the files: no extra call.
 * Read only: LISTs and GETs in R2; `stat` on each named box, about 40 folders per call, one connection per box.
 * Nothing is written to R2 or a box. It writes only its own state files (--state-dir).
 * R2 cost: one bulk LIST of the markers (1,000 per call), then a marker GET only for a new or rewritten marker and a
 * folder LIST only until the folder is once seen empty (plannedCalls). Every Storage Box folder is listed every run.
 *
 * EXIT (.claude/docs/invariants/detectors-that-file-issues.md)
 *   0  ran; every recorded folder agrees (including "0 folders recorded"); in-flight folders are not findings
 *   1  ran; at least one folder disagrees (listed)
 *   2  could not run: R2 or a Storage Box is not reachable from this box, or a call failed. No measurement. Never
 *      read as clean. Three could-not-run runs in a row (the cron is daily: three days) page at high priority.
 *
 * STATE (--state-dir, default /var/lib/sourcelibrary/moved-masters-agree; read only by this script)
 *   latest.json  written after every run that MEASURED (exit 0 or 1): its mtime is the product
 *                infrastructure/critical-activity.json watches, so a run that did not happen, or could not measure,
 *                reads stale after 26 h and pages.
 *   state.json   the could-not-run streak.
 *   markers.json per folder: the marker's ETag, its record, and when R2 was first seen empty (plannedCalls).
 *
 * USAGE (on main, where both store env files are):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/moved-masters-agree.mjs [--json] [--alert]
 *     [--state-dir <dir>] [--concurrency 16] [--full]
 * --alert: on exit 1, one ntfy page at high priority (a moved folder that disagrees is a master at risk); on the
 *   third could-not-run in a row, one page saying the audit is blind.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { listMovedMarkers, loadStores } from '../lib/master-read.mjs';
import { markerKeyFor, validateMovedRecord } from '../lib/moved-masters.mjs';
import { pool } from '../lib/object-copy-helpers.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';

/** How long a marked folder may still hold its R2 objects before that is a finding (#2282). */
export const IN_FLIGHT_MS = 24 * 3600 * 1000;
/** Clock slack between main (verified_at) and the box (mtime). */
export const MTIME_SLACK_S = 120;
export const DEFAULT_STATE_DIR = '/var/lib/sourcelibrary/moved-masters-agree';
export const BLIND_RUNS_PAGE = 3;

/**
 * What R2 calls a folder needs this run (#2282 review: a daily run must not cost a LIST and a GET per folder, about
 * $2.6 a month at 19,300 folders). `etag` is the marker's ETag from the bulk marker LIST; `cached` is this folder's
 * entry in markers.json from an earlier measured run ({ etag, rec, r2_empty_at }).
 *   get:  the marker is fetched only when it is new or its ETag changed (a rewrite: a retry, a restore and re-move).
 *   list: R2 is listed until the folder has once been seen empty under this marker; after that a re-created R2
 *         object would cost money, not lose a master, and is left to the R2 inventory (#1613).
 * `full` (--full) asks for both, for every folder.
 */
export function plannedCalls(etag, cached, { full = false } = {}) {
  const same = !full && !!etag && !!cached?.rec && cached.etag === etag;
  return { get: !same, list: !(same && cached.r2_empty_at) };
}

/**
 * Pure verdict for one folder. `r2` is R2's [{ key, size }] listing of the folder; `held` maps each store name the
 * record names to that box's listing [{ key, size, mtime? }] (undefined = the box was not listed). `now` (ms) turns
 * on the in-flight rule; without it R2 objects are always a finding.
 * Returns { problems: [...] (empty = agrees), inflight: bool }.
 */
export function judgeFolder(rec, { r2, held = {}, now } = {}) {
  const problems = [];
  let inflight = false;
  const sum = (xs) => xs.reduce((a, o) => a + o.size, 0);
  if (r2.length) {
    const age = now === undefined ? NaN : now - Date.parse(rec.moved_at ?? '');
    if (Number.isFinite(age) && age >= 0 && age < IN_FLIGHT_MS) inflight = true;
    else {
      const since = Number.isFinite(age) ? `, marked ${(age / 3600e3).toFixed(1)} h ago (a delete unit finishes within ${IN_FLIGHT_MS / 3600e3} h)` : '';
      problems.push(`r2-still-holds: ${r2.length} object(s) under ${rec.unit}${since}`);
    }
  }
  for (const name of Object.keys(rec.stores ?? {})) {
    const xs = held[name];
    if (!xs) { problems.push(`${name}: not listed`); continue; }
    if (xs.length !== rec.objects) problems.push(`${name}: ${xs.length} object(s), record says ${rec.objects}`);
    else if (sum(xs) !== rec.bytes) problems.push(`${name}: ${sum(xs)} bytes, record says ${rec.bytes}`);
    const checkedAt = Date.parse(rec.stores[name]?.verified_at ?? '');
    if (Number.isFinite(checkedAt)) {
      const later = xs.filter((o) => Number.isFinite(o.mtime) && o.mtime * 1000 > checkedAt + MTIME_SLACK_S * 1000);
      if (later.length) {
        const e = later[0];
        problems.push(`${name}: modified-after-check: ${later.length} file(s) changed after the box copy was hashed at ${rec.stores[name].verified_at}, e.g. ${e.key} at ${new Date(e.mtime * 1000).toISOString()}`);
      }
    }
  }
  return { problems, inflight };
}

/** The problems alone, as before #2282 (no in-flight rule unless `now` is given). */
export function folderProblems(rec, opts) {
  return judgeFolder(rec, opts).problems;
}

/** The finding for a marker key that maps to no movable folder. */
export function unmappedProblem(key) {
  return `unmapped-marker: ${key} names no movable folder (movable: archived/, archive/; pages/ is not, #1665). Nothing reads it: if its folder left R2, no reader or writer knows`;
}

/**
 * The could-not-run streak after this run. `outcome` is 'measured' or 'blind'. Returns { streak, page }: page is
 * true on the BLIND_RUNS_PAGE-th blind run in a row and every blind run after it.
 */
export function nextStreak(prev, outcome) {
  const streak = outcome === 'blind' ? (Number(prev?.streak) || 0) + 1 : 0;
  return { streak, page: streak >= BLIND_RUNS_PAGE };
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 1)}\n`);
  fs.renameSync(tmp, file);
}

const page = (title, body) => ntfyPost(null, {
  method: 'POST', headers: { Title: title, Priority: 'high', Tags: 'rotating_light' }, body, signal: AbortSignal.timeout(15_000),
}, { src: 'moved-masters-agree' }).catch((e) => console.error(`ntfy failed: ${e.message}`));

async function blind(why, { argv, stateDir }) {
  console.error(`could not run: ${why} — no measurement taken`);
  const st = nextStreak(readJson(path.join(stateDir, 'state.json')), 'blind');
  try { writeJson(path.join(stateDir, 'state.json'), { at: new Date().toISOString(), streak: st.streak, last_error: String(why).slice(0, 300) }); } catch (e) { console.error(`state: ${e.message}`); }
  if (st.page && argv.includes('--alert')) {
    await page(`moved masters audit blind: ${st.streak} runs in a row could not run`,
      `scripts/audit/moved-masters-agree.mjs could not measure on ${st.streak} runs in a row (daily on main). Nobody has checked that the Storage Boxes still hold the masters that left R2 since then. Last error: ${String(why).slice(0, 200)} (#2282)`);
  }
  process.exit(2);
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
  const stateDir = opt('--state-dir', DEFAULT_STATE_DIR);
  const concurrency = Math.max(1, parseInt(opt('--concurrency', '16'), 10) || 16);
  const t0 = Date.now();
  try {
    const stores = loadStores();
    // R2 and both Storage Boxes (a marker may name either, moved-masters.mjs STORES). Missing one is "could not run".
    const missing = ['r2', 'box', 'box2'].filter((s) => !stores[s] || stores[s].skip)
      .map((s) => `${stores[s]?.name ?? s}: ${stores[s]?.skip ?? 'not loaded'}`);
    if (missing.length) return blind(missing.join('; '), { argv, stateDir });

    const listed = await listMovedMarkers({ stores });
    const full = argv.includes('--full');
    const cache = readJson(path.join(stateDir, 'markers.json')) ?? {};
    const nextCache = {};
    let gets = 0, lists = 0;
    const units = [...listed.units].sort();
    console.log(`${units.length} folder(s) recorded as moved off R2`);
    const findings = listed.unmapped.map((key) => ({ unit: key, problems: [unmappedProblem(key)] }));

    // R2: marker and listing per folder, `concurrency` at a time. A throw here is "could not run", never a finding.
    const recs = new Map(), r2Of = new Map(), gone = [];
    await pool(units, concurrency, async (unit) => {
      const etag = listed.etags?.get(unit);
      const plan = plannedCalls(etag, cache[unit], { full });
      let rec;
      if (plan.get) {
        let text;
        try {
          gets++;
          const got = await stores.r2.send(new GetObjectCommand({ Bucket: stores.r2.bucket, Key: markerKeyFor(unit) }));
          text = await got.Body.transformToString();
        } catch (e) {
          // Removed between the LIST and this GET: a restore (the folder is back on R2). Not a finding, not a measurement.
          if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NoSuchKey') { gone.push(unit); return; }
          throw e; // R2 did not answer: could not run
        }
        try {
          rec = validateMovedRecord(JSON.parse(text));
          if (rec.unit !== unit) throw new Error(`names unit ${rec.unit}`);
        } catch (e) { findings.push({ unit, problems: [`marker: ${e.message}`] }); return; }
      } else rec = cache[unit].rec;
      recs.set(unit, rec);
      let r2 = [];
      if (plan.list) { lists++; r2 = await stores.r2.list(unit); }
      r2Of.set(unit, r2);
      const emptyAt = plan.list ? (r2.length ? null : new Date().toISOString()) : cache[unit].r2_empty_at;
      if (etag) nextCache[unit] = { etag, rec, r2_empty_at: emptyAt };
    });
    console.log(`R2 calls: ${gets} marker GET(s), ${lists} folder LIST(s) (the rest unchanged since a measured run${full ? '' : '; --full re-reads all'})`);

    // The boxes: each lists every folder that names it, grouped, both boxes at once (one connection each).
    const byName = new Map([stores.box, stores.box2].map((s) => [s.name, s]));
    const heldOf = new Map();
    await Promise.all([...byName.values()].map(async (box) => {
      const mine = [...recs.values()].filter((r) => r.stores[box.name]);
      const got = await box.listMany(mine.map((r) => r.unit), { expect: new Map(mine.map((r) => [r.unit, r.objects])) });
      for (const [unit, xs] of got) (heldOf.get(unit) ?? heldOf.set(unit, {}).get(unit))[box.name] = xs;
    }));

    const now = Date.now();
    const inflight = [];
    for (const [unit, rec] of recs) {
      const v = judgeFolder(rec, { r2: r2Of.get(unit), held: heldOf.get(unit) ?? {}, now });
      if (v.inflight) inflight.push({ unit, r2_objects: r2Of.get(unit).length, moved_at: rec.moved_at });
      if (v.problems.length) findings.push({ unit, problems: v.problems });
    }
    findings.sort((a, b) => (a.unit < b.unit ? -1 : 1));
    for (const f of findings) console.log(`  ${f.unit}\n    ${f.problems.join('\n    ')}`);
    if (listed.unmapped.length) console.log(`${listed.unmapped.length} marker(s) that name no movable folder`);
    if (inflight.length) {
      const oldest = inflight.reduce((a, b) => (a.moved_at < b.moved_at ? a : b));
      console.log(`in flight (marked < ${IN_FLIGHT_MS / 3600e3} h ago, R2 not yet emptied by its delete unit; not findings): ${inflight.length}, oldest marked ${oldest.moved_at} (${oldest.unit})`);
    }
    if (gone.length) console.log(`marker removed during the run (restored to R2): ${gone.length} (${gone.slice(0, 3).join(', ')})`);
    const secs = Math.round((Date.now() - t0) / 1000);
    const unitSet = new Set(units);
    const agreeN = units.length - gone.length - findings.filter((f) => unitSet.has(f.unit)).length;
    console.log(findings.length
      ? `DISAGREE: ${findings.length} finding(s) over ${units.length} folder(s) and ${listed.unmapped.length} unmapped marker(s); ${inflight.length} in flight; ${secs} s`
      : `agree: ${agreeN} of ${units.length} (${inflight.length} of them in flight); ${secs} s`);
    const summary = { at: new Date().toISOString(), folders: units.length, agree: agreeN, inflight: inflight.length, findings: findings.length, unmapped: listed.unmapped.length, seconds: secs, r2_gets: gets, r2_lists: lists };
    if (argv.includes('--json')) console.log(JSON.stringify({ ...summary, findings, inflight }));
    if (findings.length && argv.includes('--alert')) {
      await page(`moved masters disagree: ${findings.length} folder(s)`,
        `${findings.slice(0, 5).map((f) => `${f.unit}: ${f.problems[0]}`).join('\n')}\nStop any R2 delete (#1637). Daily audit, #2282.`);
    }
    writeJson(path.join(stateDir, 'markers.json'), nextCache);
    writeJson(path.join(stateDir, 'latest.json'), { ...summary, sample: findings.slice(0, 20) });
    writeJson(path.join(stateDir, 'state.json'), { at: summary.at, streak: 0 });
    process.exitCode = findings.length ? 1 : 0;
  } catch (e) {
    return blind(e?.message ?? String(e), { argv, stateDir });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`could not run: ${e.message} — no measurement taken`); process.exit(2); });
}
