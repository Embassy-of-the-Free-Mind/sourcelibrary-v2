#!/usr/bin/env node
// PRIOR ART: scripts/audit/r2-masters-inventory.ts (#1613) — R2 by prefix and book state, plus e2/Glacier coverage
//   from the copy ledgers; it never reads the moved-masters record and never asks the Storage Box.
//   scripts/maintenance/copy-r2-to-storage-box.mjs --verify re-hashes copied folders against R2, which is exactly
//   what cannot be done once R2 no longer holds them. scripts/lib/moved-masters.mjs defines the record.
/**
 * moved-masters-agree — does the record of what left R2 agree with the three stores? (#1637)
 *
 * For every marker under `moved-masters/` in R2 (scripts/lib/moved-masters.mjs):
 *   - the marker parses and validates (a damaged marker is a finding: it stops master-freeze writers);
 *   - a marker that names no movable folder (`moved-masters/pages/…`: `pages/` is not movable, #1665; or any other
 *     key under the prefix) is a finding, `unmapped-marker`: nothing reads it, so whatever it meant is unguarded;
 *   - R2: the folder holds NO object (objects still there = the delete tool has not finished, or a writer
 *     re-created a master; both are findings, named `r2-still-holds`);
 *   - the Storage Box (`sl-masters-1`) and e2: each holds exactly the record's object count and bytes
 *     (e2 also by the record's fingerprint when its ETags are plain).
 * Read only: LISTs in R2 and e2, one `stat` per folder on the box. Nothing is written anywhere.
 *
 * EXIT (.claude/docs/invariants/detectors-that-file-issues.md)
 *   0  ran; every recorded folder agrees (including "0 folders recorded")
 *   1  ran; at least one folder disagrees (listed)
 *   2  could not run: R2, the box or e2 is not reachable from this box. No measurement. Never read as clean.
 *
 * USAGE (on main, where both store env files are):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/moved-masters-agree.mjs [--json] [--alert]
 * --alert: on exit 1, one ntfy page at high priority (a moved folder that disagrees is a master at risk).
 */
import { pathToFileURL } from 'node:url';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { listMovedMarkers, loadStores } from '../lib/master-read.mjs';
import { markerKeyFor, validateMovedRecord } from '../lib/moved-masters.mjs';
import { fingerprintOf } from '../lib/object-copy-helpers.mjs';
import { ntfyPost } from '../lib/ntfy-send.mjs';

/**
 * Pure verdict for one folder. `r2`, `box`, `e2` are [{ key, size, etag? }] listings of the folder in each store.
 * Returns a list of problems (empty = agrees).
 */
export function folderProblems(rec, { r2, box, e2 }) {
  const out = [];
  const sum = (xs) => xs.reduce((a, o) => a + o.size, 0);
  if (r2.length) out.push(`r2-still-holds: ${r2.length} object(s) under ${rec.unit}`);
  for (const [name, xs] of [['sl-masters-1', box], ['e2', e2]]) {
    if (xs.length !== rec.objects) out.push(`${name}: ${xs.length} object(s), record says ${rec.objects}`);
    else if (sum(xs) !== rec.bytes) out.push(`${name}: ${sum(xs)} bytes, record says ${rec.bytes}`);
  }
  const plain = e2.length && e2.every((o) => /^"?[0-9a-f]{32}"?$/.test(String(o.etag ?? '')));
  if (plain && e2.length === rec.objects) {
    const fp = fingerprintOf([...e2].sort((a, b) => (a.key < b.key ? -1 : 1)));
    if (fp !== rec.fingerprint && fp !== rec.stores?.e2?.fingerprint) out.push(`e2: fingerprint ${fp.slice(0, 12)}… is not the record's ${rec.fingerprint.slice(0, 12)}…`);
  }
  return out;
}

/** The finding for a marker key that maps to no movable folder. */
export function unmappedProblem(key) {
  return `unmapped-marker: ${key} names no movable folder (movable: archived/, archive/; pages/ is not, #1665). Nothing reads it: if its folder left R2, no reader or writer knows`;
}

async function main() {
  const argv = process.argv.slice(2);
  const stores = loadStores();
  const missing = ['r2', 'box', 'e2'].filter((s) => stores[s].skip).map((s) => `${stores[s].name}: ${stores[s].skip}`);
  if (missing.length) { console.error(`could not run: ${missing.join('; ')} — no measurement taken`); process.exit(2); }

  const listed = await listMovedMarkers({ stores });
  const units = [...listed.units].sort();
  console.log(`${units.length} folder(s) recorded as moved off R2`);
  const findings = listed.unmapped.map((key) => ({ unit: key, problems: [unmappedProblem(key)] }));
  for (const unit of units) {
    let rec;
    try {
      const got = await stores.r2.send(new GetObjectCommand({ Bucket: stores.r2.bucket, Key: markerKeyFor(unit) }));
      rec = validateMovedRecord(JSON.parse(await got.Body.transformToString()));
      if (rec.unit !== unit) throw new Error(`names unit ${rec.unit}`);
    } catch (e) { findings.push({ unit, problems: [`marker: ${e.message}`] }); continue; }
    const [r2, box, e2] = [await stores.r2.list(unit), await stores.box.list(unit), await stores.e2.list(unit)];
    const problems = folderProblems(rec, { r2, box, e2 });
    if (problems.length) findings.push({ unit, problems });
  }
  for (const f of findings) console.log(`  ${f.unit}\n    ${f.problems.join('\n    ')}`);
  if (listed.unmapped.length) console.log(`${listed.unmapped.length} marker(s) that name no movable folder`);
  console.log(findings.length ? `DISAGREE: ${findings.length} finding(s) over ${units.length} folder(s) and ${listed.unmapped.length} unmapped marker(s)` : `agree: ${units.length} of ${units.length}`);
  if (argv.includes('--json')) console.log(JSON.stringify({ at: new Date(), folders: units.length, findings }));
  if (findings.length && argv.includes('--alert')) {
    await ntfyPost(null, {
      method: 'POST',
      headers: { Title: `moved masters disagree: ${findings.length} folder(s)`, Priority: 'high', Tags: 'rotating_light' },
      body: `${findings.slice(0, 5).map((f) => `${f.unit}: ${f.problems[0]}`).join('\n')}\nStop any R2 delete (#1637).`,
      signal: AbortSignal.timeout(15_000),
    }).catch((e) => console.error(`ntfy failed: ${e.message}`));
  }
  process.exitCode = findings.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`could not run: ${e.message} — no measurement taken`); process.exit(2); });
}
