#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/copy-r2-to-storage-box.mjs (#1614) copies folders to the Storage Boxes and
 *   re-checks them (--verify); it never writes a marker or deletes, and its box helpers live inside a CLI with side
 *   effects at import, so their shape is repeated here, not imported. scripts/lib/moved-masters.mjs defines the
 *   record and its contract (this file is the "R2 delete tool" its header names). scripts/lib/master-read.mjs reads a
 *   moved master back. scripts/maintenance/r2-delete-batches/README.md is the batch format. Looked in
 *   scripts/maintenance, scripts/audit, scripts/lib and `git grep -n "DeleteObjects" scripts`.
 *
 * r2-delete-moved-masters — delete page-image master folders from R2 that a Storage Box holds, by the moved-masters
 * contract (#1976, parent #1613). A DRY RUN unless --apply.
 *
 * INPUT. A batch from scripts/maintenance/r2-delete-batches/: `--batch <x>.folders.jsonl` (one line per folder: unit,
 * box, objects, bytes, fingerprint, book_id, provider) and `--objects <x>.objects.tsv.gz` (key, size, the MD5 the box
 * computed over its own copy, box). The objects file is the ONLY source of keys to delete: nothing is deleted
 * because a prefix LIST found it.
 *
 * REFUSED (the folder is skipped, never touched; the dry run lists each one):
 *   - a unit that is not `archived/<id>/`, or a key in the objects file outside its folder `archived/<id>/`;
 *   - a folder whose objects-file lines disagree with its batch line (count, bytes, box), or name another box;
 *   - a box that is not in moved-masters STORES;
 *   - a book that is tier-0 (`image_source.provider` bph, cmc_kloss, allard_pierson), in the batch line OR in Mongo;
 *   - a book that is `visible: true` (readers would zoom into a 404: the Storage Box relay is not hosted, #1966);
 *   - a folder id that answers to no `books` record or to more than one (by `id` OR `_id`), or that is in
 *     `deleted_books`;
 *   - a folder named with --units that is not in the batch file.
 *
 * PER FOLDER (--apply), each stage one ledger line, in this order and never another:
 *   1. checked   R2 is listed again; its fingerprint (sha256 of sorted "key size etag") must equal the batch line's,
 *                and its keys must be exactly the objects file's. The box holding the folder is asked for `stat` and
 *                `md5sum` of every listed key; each must equal the objects file's size and MD5.
 *   2. marked    `moved-masters/archived/<id>.json` is written with writeMovedRecord (If-None-Match: *), naming the
 *                box, the batch and --batch-approved-by, and read back from R2.
 *   3. (wait)    until MOVE_SETTLE_MS (15 min) after the marker, longer than any reader's "not moved" cache. The
 *                waits are batched: every folder is checked and marked first, then each is deleted once its own
 *                15 minutes have passed, so 298 folders wait about 15 minutes in all, not 298 x 15.
 *   4. deleting  the marker is read from R2 again (no cache), Mongo is asked again (the REFUSED rules above: a
 *                book made visible during the run keeps its master) and R2 is listed again (fingerprint again). Then:
 *   5. deleted   DeleteObjects with EXACTLY the objects file's keys for the folder, 1,000 per call; R2 is listed
 *                again and must hold 0 objects under the folder.
 *   6. done      one object is read back through master-read (R2 miss → marker → that box) and its MD5 must equal
 *                the objects file's.
 * A failure writes `failed` with the stage and stops that folder only. A rerun resumes from the last line per
 * folder: `done` is skipped, `marked` waits out its settle then deletes, `deleting` accepts an R2 listing that is a
 * subset of the folder's keys (a delete cut short), `deleted` goes to the read-back; anything else starts at 1. A
 * marker found already in R2 (a run cut short after the write) is adopted only if it names this folder's
 * fingerprint and box.
 *
 * RESTORE (fixture-tested; run on main, which has both box accounts):
 *   … r2-delete-moved-masters.mjs restore --objects <x>.objects.tsv.gz --units archived/<id>/[,…] [--apply]
 * copies the folder's keys (from the objects file) from its box back to R2 with `rclone copy --immutable
 * --files-from` (an object R2 still holds is never overwritten), checks each on R2 by size and MD5, and only then
 * deletes the folder's marker and confirms it is gone. Afterwards purge images.sourcelibrary.org/archived/<id>/* from
 * the CDN if a 404 was cached. Without --apply it says what it would copy.
 *   `restore … --keep "<why>" --apply` also writes a `withdrawn` line: the folder is on R2 to stay. A plain `restored`
 * line starts a folder over, so the next run of the batch deletes it again (the restore proof relies on that); a
 * unit restart would have done that to two masters that public pages draw (#2230). Once a ledger holds `withdrawn` for a
 * folder, no run on that ledger checks, marks or deletes it, whatever lines follow. Safe on a folder already restored.
 *
 * THE BOX LOCK (#1694 M2). Every ssh and rclone call to a Storage Box runs under `flock -w 600` on one lock file per
 * box account (BOX_LOCK_DIR/sl-storage-box-<name>.lock), host-wide, so two processes on this host never hold two
 * connections to one box account through this tool. The #1614 copy job (up to 9 connections) must not be running.
 *
 * USAGE (on main):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/r2-delete-moved-masters.mjs \
 *     --batch scripts/maintenance/r2-delete-batches/batch-1-1613.folders.jsonl \
 *     --objects scripts/maintenance/r2-delete-batches/batch-1-1613.objects.tsv.gz \
 *     [--units archived/<id>/,…] [--limit N] [--check-box] [--concurrency 3] [--ledger <jsonl>] [--json <file>]
 *   (dry run: refusals from Mongo, R2 listed and held to the fingerprint; --check-box also hashes on the boxes)
 *   … --apply --batch-approved-by "Derek, #1613 comment 2026-12-09"
 * Exit: 0 clean · 1 a folder refused or failed · 2 usage · 3 env.
 *
 * Cost: R2 one LIST per folder per stage (Class A), DeleteObjects per 1,000 keys (free), one marker PUT and a few
 * GETs per folder. $0 in practice.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { DeleteObjectsCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import {
  STORES, MOVE_SETTLE_MS, markerKeyFor, unitOfKey, readMovedRecord, writeMovedRecord,
} from '../lib/moved-masters.mjs';
import { fingerprintOf, readEnvFile } from '../lib/object-copy-helpers.mjs';
import { boxPathFor, dirsOf, boxCheckTargets, parseHashOutput, parseStatOutput } from '../lib/storage-box-copy-plan.mjs';

export const TOOL = 'r2-delete-moved-masters';
export const TIER0_PROVIDERS = ['bph', 'cmc_kloss', 'allard_pierson'];
export const BOX_ENV_FILES = { 'sl-masters-1': '/root/.storage-box-masters.env', 'sl-masters-2': '/root/.storage-box-masters-2.env' };
export const BOX_LOCK_DIR = '/var/lock';
export const BOX_LOCK_WAIT_S = 600;
const DELETE_CHUNK = 1000;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

// ── input ────────────────────────────────────────────────────────────────────
/** `archived/<id>/` → id, or null. Only archived/ folders may be deleted by this tool. */
export function idOfUnit(unit) {
  if (typeof unit !== 'string') return null;
  const m = unit.match(/^archived\/([^/]+)\/$/);
  if (!m || !ID_RE.test(m[1]) || unitOfKey(`${unit}x`) !== unit) return null;
  return m[1];
}

export function parseBatch(text) {
  const out = [];
  const seen = new Set();
  for (const [i, line] of String(text).split('\n').entries()) {
    if (!line.trim()) continue;
    let f;
    try { f = JSON.parse(line); } catch { throw new Error(`batch line ${i + 1} is not JSON`); }
    if (seen.has(f.unit)) throw new Error(`batch names ${f.unit} twice`);
    seen.add(f.unit);
    out.push(f);
  }
  return out;
}

/** objects.tsv text → Map(unit → [{ key, size, md5, box }]); keys with no archived/<id>/ folder go under ''. */
export function parseObjects(text) {
  const by = new Map();
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    const [key, size, md5, box] = line.split('\t');
    const unit = unitOfKey(key) ?? '';
    if (!by.has(unit)) by.set(unit, []);
    by.get(unit).push({ key, size: Number(size), md5: String(md5 ?? '').toLowerCase(), box });
  }
  for (const xs of by.values()) xs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return by;
}

export const readMaybeGz = (file) => {
  const buf = fs.readFileSync(file);
  return (file.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8');
};

/**
 * Why this folder must not be deleted, from the batch line, its objects-file lines and its books records
 * ([] = may proceed). Pure.
 */
export function refusals(folder, objs, { books = [], deleted = false } = {}) {
  const why = [];
  const id = idOfUnit(folder?.unit);
  if (!id) return [`not an archived/<id>/ folder: ${JSON.stringify(folder?.unit)}`];
  if (folder.book_id && folder.book_id !== id) why.push(`batch book_id ${folder.book_id} is not the folder id ${id}`);
  if (!STORES.includes(folder.box)) why.push(`box ${folder.box} is not a moved-masters store (${STORES.join(', ')})`);
  if (!/^[0-9a-f]{64}$/.test(folder.fingerprint ?? '')) why.push('batch line has no fingerprint');
  if (TIER0_PROVIDERS.includes(folder.provider)) why.push(`tier-0 provider ${folder.provider} (batch line)`);
  if (!objs?.length) why.push('no keys in the objects file');
  else {
    const outside = objs.filter((o) => unitOfKey(o.key) !== folder.unit || !o.key.startsWith(folder.unit));
    if (outside.length) why.push(`${outside.length} key(s) outside ${folder.unit}, e.g. ${outside[0].key}`);
    const otherBox = objs.filter((o) => o.box !== folder.box);
    if (otherBox.length) why.push(`${otherBox.length} key(s) held on ${otherBox[0].box}, batch says ${folder.box}`);
    const bad = objs.filter((o) => !(Number.isInteger(o.size) && o.size > 0) || !/^[0-9a-f]{32}$/.test(o.md5));
    if (bad.length) why.push(`${bad.length} key(s) without a size and MD5, e.g. ${bad[0].key}`);
    if (objs.length !== folder.objects) why.push(`objects file has ${objs.length} key(s), batch says ${folder.objects}`);
    const bytes = objs.reduce((a, o) => a + o.size, 0);
    if (bytes !== folder.bytes) why.push(`objects file has ${bytes} bytes, batch says ${folder.bytes}`);
  }
  if (!books.length) why.push('no books record answers to this id (by id or _id)');
  if (books.length > 1) why.push(`${books.length} books records answer to this id`);
  for (const b of books) {
    if (b.visible === true) why.push('book is visible: true (the Storage Box relay is not hosted, #1966)');
    const p = b.image_source?.provider;
    if (TIER0_PROVIDERS.includes(p)) why.push(`tier-0 provider ${p} (books record)`);
  }
  if (deleted) why.push('id is in deleted_books');
  return why;
}

/** R2's listing against the objects file: null when they are the same keys and sizes, else why not. */
export function listingMismatch(listing, objs, { subsetOk = false } = {}) {
  const want = new Map(objs.map((o) => [o.key, o]));
  for (const o of listing) {
    const w = want.get(o.key);
    if (!w) return `R2 holds ${o.key}, which the objects file does not list`;
    if (Number(o.size) !== w.size) return `R2 size of ${o.key} is ${o.size}, objects file says ${w.size}`;
  }
  if (!subsetOk && listing.length !== objs.length) return `R2 lists ${listing.length} object(s), objects file ${objs.length}`;
  // The objects file's MD5 is the one the box computed; where R2's ETag is a plain MD5 it must be the same bytes.
  for (const o of listing) {
    const etag = String(o.etag ?? '').replace(/"/g, '').toLowerCase();
    if (/^[0-9a-f]{32}$/.test(etag) && etag !== want.get(o.key).md5) return `R2 ETag of ${o.key} is ${etag}, objects file MD5 ${want.get(o.key).md5}`;
  }
  return null;
}

// ── ledger ───────────────────────────────────────────────────────────────────
export const STAGES = ['refused', 'failed', 'checked', 'marked', 'deleting', 'deleted', 'done', 'restored', 'withdrawn'];

/** Ledger text → Map(unit → last line). */
export function lastByUnit(text) {
  const m = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e?.unit) m.set(e.unit, e); } catch { /* a torn last line is ignored */ }
  }
  return m;
}

/** Units with a `withdrawn` line anywhere in the ledger: kept on R2 for cause, never deleted again (#2230). */
export function withdrawnUnits(text) {
  const s = new Set();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"withdrawn"')) continue;
    try { const e = JSON.parse(line); if (e?.unit && e.stage === 'withdrawn') s.add(e.unit); } catch { /* a torn last line is ignored */ }
  }
  return s;
}

/**
 * Where a rerun picks a folder up: null (start at stage 1), or { stage, movedAt } for a folder whose marker was
 * written (`marked`), whose delete began (`deleting`, even if a `failed` line followed) or ended (`deleted`).
 * A `restored` line starts the folder over.
 */
export function resumePoint(text, unit) {
  let at = null;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes(unit)) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.unit !== unit) continue;
    if (e.stage === 'marked') at = { stage: 'marked', movedAt: Date.parse(e.moved_at) };
    else if (e.stage === 'deleting' && at) at.stage = 'deleting';
    else if (e.stage === 'deleted' && at) at.stage = 'deleted';
    else if (e.stage === 'restored') at = null;
  }
  return at && Number.isFinite(at.movedAt) ? at : null;
}

// ── the run ──────────────────────────────────────────────────────────────────
const md5hex = (b) => createHash('md5').update(b).digest('hex');
const sortKeys = (xs) => [...xs].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

/**
 * deps (all injectable; the CLI builds the real ones):
 *   r2:      { send(cmd), bucket, list(unit) → [{ key, size, etag }] }
 *   boxFacts(boxName, keys) → { sizes: Map(boxPath → n), md5s: Map(boxPath → hex) }
 *   lookupBooks(id) → [book]   isDeleted(id) → bool
 *   readBack(key) → { store, bytes }       (master-read: R2 miss → marker → box)
 *   ledger: { text() → string, append(obj) }   log(line)   now() → ms   sleep(ms)
 */
export async function runBatch({ folders, objectsByUnit, deps, apply = false, approvedBy = null, batchName = null,
  batchSha256 = null, checkBox = apply, concurrency = 3, settleMs = MOVE_SETTLE_MS }) {
  if (apply && !approvedBy) throw new Error('--apply needs --batch-approved-by "<who, where>"');
  if (apply && !checkBox) throw new Error('--apply always checks the box copy (checkBox cannot be off)');
  concurrency = Math.max(1, Number.isInteger(concurrency) ? concurrency : 3);
  if (settleMs < MOVE_SETTLE_MS) throw new Error(`settle must be at least MOVE_SETTLE_MS (${MOVE_SETTLE_MS} ms)`);
  const { r2, log = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = deps;
  const ledger = deps.ledger;
  const write = (unit, stage, extra = {}) => { if (apply) ledger.append({ ts: new Date(now()).toISOString(), tool: TOOL, unit, stage, ...extra }); };
  const results = new Map();
  const set = (f, status, extra = {}) => results.set(f.unit, { unit: f.unit, box: f.box, objects: f.objects, bytes: f.bytes, status, ...extra });

  const last = apply ? lastByUnit(ledger.text()) : new Map();
  const withdrawn = withdrawnUnits(ledger.text()); // a dry run reads this too, so its counts are what --apply would do
  const skipWithdrawn = (f) => { set(f, 'withdrawn'); log(`  ${f.unit}: withdrawn (kept on R2), not touched`); };

  // Stage 0: refusals (Mongo, the files). Nothing is listed for a refused folder.
  const go = [];
  for (const f of folders) {
    if (withdrawn.has(f.unit)) { skipWithdrawn(f); continue; }
    const objs = objectsByUnit.get(f.unit) ?? [];
    const id = idOfUnit(f.unit);
    const books = id ? await deps.lookupBooks(id) : [];
    const deleted = id ? await deps.isDeleted(id) : false;
    const why = refusals(f, objs, { books, deleted });
    if (why.length) { set(f, 'refused', { why }); write(f.unit, 'refused', { why }); log(`  REFUSED ${f.unit}: ${why.join('; ')}`); continue; }
    if (last.get(f.unit)?.stage === 'done') { set(f, 'done-before'); continue; }
    go.push({ f, objs: sortKeys(objs) });
  }

  /** null when the box holds every key with the objects file's size and MD5, else why not. */
  const boxProblem = async (f, objs) => {
    let facts;
    try { facts = await deps.boxFacts(f.box, objs.map((o) => o.key)); } catch (e) { return `${f.box}: ${e.message}`; }
    for (const o of objs) {
      const p = boxPathFor(o.key);
      const size = facts.sizes.get(p), md5 = facts.md5s.get(p);
      if (size === undefined) return `${o.key} is not on ${f.box}`;
      if (size !== o.size) return `${o.key} is ${size} bytes on ${f.box}, objects file says ${o.size}`;
      if (md5 !== o.md5) return `${o.key} MD5 on ${f.box} is ${md5}, objects file says ${o.md5}`;
    }
    return null;
  };
  const fail = (f, stage, why) => { set(f, 'failed', { stage, why }); write(f.unit, 'failed', { failed_at: stage, why }); log(`  FAIL ${f.unit} at ${stage}: ${why}`); };

  // Stage 1 + 2: check, then mark. Folders already marked or deleting/deleted (a rerun) skip ahead.
  const pending = []; // { f, objs, movedAt, resume }
  const checkAndMark = async ({ f, objs }) => {
    const rp = apply ? resumePoint(ledger.text(), f.unit) : null;
    if (rp) {
      log(`  ${f.unit}: resuming after ${rp.stage}`);
      pending.push({ f, objs, movedAt: rp.movedAt, resume: rp.stage });
      return;
    }
    let listing;
    try { listing = sortKeys(await r2.list(f.unit)); } catch (e) { return fail(f, 'checked', `R2 list: ${e.message}`); }
    const fp = fingerprintOf(listing);
    if (fp !== f.fingerprint) return fail(f, 'checked', `R2 fingerprint ${fp.slice(0, 12)}… is not the batch's ${f.fingerprint.slice(0, 12)}… (${listing.length} objects listed)`);
    const lm = listingMismatch(listing, objs);
    if (lm) return fail(f, 'checked', lm);
    if (checkBox) {
      const bp = await boxProblem(f, objs);
      if (bp) return fail(f, 'checked', bp);
    }
    const verifiedAt = new Date(now()).toISOString();
    if (!apply) { set(f, 'would-delete', { fingerprint_ok: true, box_checked: !!checkBox }); return; }
    write(f.unit, 'checked', { fingerprint: fp, box: f.box, box_checked: true });

    const rec = {
      unit: f.unit, fingerprint: fp, objects: objs.length, bytes: objs.reduce((a, o) => a + o.size, 0),
      moved_at: new Date(now()).toISOString(), tool: TOOL,
      stores: { [f.box]: { fingerprint: fp, verified_at: verifiedAt } },
      batch: batchName, batch_sha256: batchSha256, approved_by: approvedBy, keys_from: 'objects file',
    };
    try {
      await writeMovedRecord(r2.send, r2.bucket, rec, { r2Fingerprint: fp });
    } catch (e) {
      if (e?.$metadata?.httpStatusCode !== 412 && e?.name !== 'PreconditionFailed') return fail(f, 'marked', `marker write: ${e.message}`);
      // A marker is already there: a run cut short between the write and its ledger line. Adopt it only if it
      // names exactly this folder's bytes and box; otherwise stop (it is someone else's record).
      let have;
      try { have = await readMovedRecord(r2.send, r2.bucket, f.unit, { cache: null }); } catch (e2) { return fail(f, 'marked', `existing marker unreadable: ${e2.message}`); }
      if (!have || have.fingerprint !== fp || !have.stores?.[f.box]) return fail(f, 'marked', `a marker already exists and does not name fingerprint ${fp.slice(0, 12)}… on ${f.box}`);
      rec.moved_at = have.moved_at;
      log(`  ${f.unit}: adopted the marker already in R2 (moved_at ${have.moved_at})`);
    }
    let back;
    try { back = await readMovedRecord(r2.send, r2.bucket, f.unit, { cache: null }); } catch (e) { return fail(f, 'marked', `marker read-back: ${e.message}`); }
    if (!back || back.fingerprint !== fp || !back.stores?.[f.box]) return fail(f, 'marked', 'marker read-back does not name this folder\'s fingerprint and box');
    write(f.unit, 'marked', { marker: markerKeyFor(f.unit), moved_at: rec.moved_at, box: f.box, fingerprint: fp, approved_by: approvedBy });
    pending.push({ f, objs, movedAt: Date.parse(rec.moved_at), resume: null });
  };
  await pool(go, concurrency, checkAndMark);
  if (!apply) return summarize(folders, results);

  // Stage 3–6, each folder once its own marker has settled. One wait covers every folder marked by then.
  pending.sort((a, b) => a.movedAt - b.movedAt);
  while (pending.length) {
    const ready = pending.filter((p) => now() >= p.movedAt + settleMs);
    if (!ready.length) {
      const wait = pending[0].movedAt + settleMs - now();
      log(`  waiting ${Math.ceil(wait / 1000)} s for ${pending.length} marker(s) to settle (MOVE_SETTLE_MS)`);
      await sleep(wait);
      continue;
    }
    for (const p of ready) pending.splice(pending.indexOf(p), 1);
    await pool(ready, concurrency, (p) => deleteAndReadBack(p));
  }
  return summarize(folders, results);

  async function deleteAndReadBack({ f, objs, resume }) {
    if (resume !== 'deleted') {
      // Withdrawn while this run was waiting: the ledger is read again, as Mongo is.
      if (withdrawnUnits(ledger.text()).has(f.unit)) return skipWithdrawn(f);
      // Never delete without the marker in R2 now.
      let rec;
      try { rec = await readMovedRecord(r2.send, r2.bucket, f.unit, { cache: null }); } catch (e) { return fail(f, 'deleting', `marker: ${e.message}`); }
      if (!rec || rec.fingerprint !== f.fingerprint || !rec.stores?.[f.box]) return fail(f, 'deleting', 'no marker naming this folder\'s fingerprint and box: nothing deleted');
      // Mongo is asked again here, not only at stage 0: a large batch hashes on the boxes for hours before its
      // first delete, and a book made visible (or deleted, or re-provided) in that time must keep its master.
      // The marker stays; `restore` removes it once R2 is checked (#1613 batch 2, should-fix 1 of the #1979 read).
      try {
        const id = idOfUnit(f.unit);
        const nowWhy = refusals(f, objs, { books: await deps.lookupBooks(id), deleted: await deps.isDeleted(id) });
        if (nowWhy.length) return fail(f, 'deleting', `refused at delete time: ${nowWhy.join('; ')}: nothing deleted`);
      } catch (e) { return fail(f, 'deleting', `Mongo re-check: ${e.message}: nothing deleted`); }
      let listing;
      try { listing = sortKeys(await r2.list(f.unit)); } catch (e) { return fail(f, 'deleting', `R2 list: ${e.message}`); }
      const partial = resume === 'deleting';
      if (!partial && fingerprintOf(listing) !== f.fingerprint) return fail(f, 'deleting', 'R2 listing changed after the marker was written: nothing deleted');
      const lm = listingMismatch(listing, objs, { subsetOk: partial });
      if (lm) return fail(f, 'deleting', `${lm}: nothing deleted`);
      if (resume) {
        // A rerun may come days after the check: the box is asked again before anything is deleted.
        const bp = await boxProblem(f, objs);
        if (bp) return fail(f, 'deleting', `${bp}: nothing deleted`);
      }
      write(f.unit, 'deleting', { keys: objs.length });
      for (let i = 0; i < objs.length; i += DELETE_CHUNK) {
        const Objects = objs.slice(i, i + DELETE_CHUNK).map((o) => ({ Key: o.key }));
        let r;
        try { r = await r2.send(new DeleteObjectsCommand({ Bucket: r2.bucket, Delete: { Objects, Quiet: true } })); } catch (e) { return fail(f, 'deleting', `DeleteObjects: ${e.message}`); }
        if (r?.Errors?.length) return fail(f, 'deleting', `DeleteObjects: ${r.Errors.length} error(s), e.g. ${r.Errors[0].Key} ${r.Errors[0].Code}`);
      }
      let after;
      try { after = await r2.list(f.unit); } catch (e) { return fail(f, 'deleted', `R2 list after delete: ${e.message}`); }
      if (after.length) return fail(f, 'deleted', `R2 still holds ${after.length} object(s) under ${f.unit}, e.g. ${after[0].key}`);
      write(f.unit, 'deleted', { keys: objs.length, r2_left: 0 });
    }
    const probe = objs[Math.floor(objs.length / 2)];
    let got;
    try { got = await deps.readBack(probe.key); } catch (e) { return fail(f, 'done', `read-back ${probe.key}: ${e.message}`); }
    const md5 = md5hex(got.bytes);
    if (got.store !== f.box || md5 !== probe.md5) return fail(f, 'done', `read-back ${probe.key} from ${got.store}: md5 ${md5}, objects file says ${probe.md5} on ${f.box}`);
    write(f.unit, 'done', { readback: { key: probe.key, store: got.store, md5 } });
    set(f, 'done', { readback: probe.key });
    log(`  done ${f.unit}: ${objs.length} objects left R2; ${probe.key} read back from ${got.store}, md5 ${md5}`);
  }
}

function summarize(folders, results) {
  const byBox = {};
  const refused = [];
  for (const f of folders) {
    const r = results.get(f.unit) ?? { status: 'not-run' };
    const b = (byBox[f.box ?? '?'] ??= { folders: 0, objects: 0, bytes: 0 });
    const s = (b[r.status] ??= { folders: 0, objects: 0, bytes: 0 });
    b.folders++; b.objects += f.objects ?? 0; b.bytes += f.bytes ?? 0;
    s.folders++; s.objects += f.objects ?? 0; s.bytes += f.bytes ?? 0;
    if (r.status === 'refused' || r.status === 'failed' || r.status === 'not-run') refused.push({ unit: f.unit, box: f.box, status: r.status, stage: r.stage, why: r.why });
  }
  return { byBox, refused, results: [...results.values()] };
}

/**
 * Restore folders from their box to R2, then remove the marker. deps:
 *   copyBoxToR2(boxName, keys) → resolves when the copy ran (rclone copy --immutable --files-from)
 *   r2: { send, bucket, list(unit) }   md5OfR2(key) → hex (for a multipart ETag)   ledger, log, now
 */
export async function restoreFolders({ units, objectsByUnit, deps, apply = false, keep = null }) {
  const { r2, log = () => {}, now = () => Date.now() } = deps;
  const out = [];
  for (const unit of units) {
    const objs = sortKeys(objectsByUnit.get(unit) ?? []);
    if (!idOfUnit(unit) || !objs.length) { out.push({ unit, status: 'refused', why: 'not an archived/<id>/ folder in the objects file' }); continue; }
    const boxes = [...new Set(objs.map((o) => o.box))];
    if (boxes.length !== 1 || !STORES.includes(boxes[0])) { out.push({ unit, status: 'refused', why: `objects file names box(es) ${boxes.join(', ')}` }); continue; }
    const box = boxes[0];
    if (objs.some((o) => unitOfKey(o.key) !== unit)) { out.push({ unit, status: 'refused', why: 'a key outside the folder' }); continue; }
    if (!apply) { out.push({ unit, status: 'would-restore', box, objects: objs.length, bytes: objs.reduce((a, o) => a + o.size, 0) }); continue; }
    const w = (stage, extra = {}) => deps.ledger.append({ ts: new Date(now()).toISOString(), tool: TOOL, unit, stage, ...extra });
    try { await deps.copyBoxToR2(box, objs.map((o) => o.key)); } catch (e) { out.push({ unit, status: 'failed', why: `copy: ${e.message}` }); w('failed', { failed_at: 'restore-copy', why: e.message }); continue; }
    let listing, bad = null;
    try { listing = new Map((await r2.list(unit)).map((o) => [o.key, o])); } catch (e) { bad = `R2 list: ${e.message}`; listing = new Map(); }
    for (const o of bad ? [] : objs) {
      const got = listing.get(o.key);
      if (!got) { bad = `${o.key} is not on R2 after the copy`; break; }
      if (Number(got.size) !== o.size) { bad = `${o.key} is ${got.size} bytes on R2, objects file says ${o.size}`; break; }
      const etag = String(got.etag ?? '').replace(/"/g, '').toLowerCase();
      const md5 = /^[0-9a-f]{32}$/.test(etag) ? etag : await deps.md5OfR2(o.key);
      if (md5 !== o.md5) { bad = `${o.key} MD5 on R2 is ${md5}, objects file says ${o.md5}`; break; }
    }
    if (bad) { out.push({ unit, status: 'failed', why: bad }); w('failed', { failed_at: 'restore-check', why: bad }); log(`  RESTORE FAIL ${unit}: ${bad}`); continue; }
    // Only now, with every object back on R2 and checked, does the marker go.
    const Key = markerKeyFor(unit);
    try { await r2.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key })); } catch (e) {
      out.push({ unit, status: 'failed', why: `marker delete: ${e.message}` }); w('failed', { failed_at: 'restore-marker', why: e.message }); continue;
    }
    let gone = false;
    try { await r2.send(new HeadObjectCommand({ Bucket: r2.bucket, Key })); } catch (e) { gone = e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound'; }
    if (!gone) { out.push({ unit, status: 'failed', why: `marker ${Key} still answers after delete` }); w('failed', { failed_at: 'restore-marker', why: 'marker still present' }); continue; }
    w('restored', { box, objects: objs.length, marker_removed: Key });
    if (keep) w('withdrawn', { why: keep });
    out.push({ unit, status: keep ? 'withdrawn' : 'restored', box, objects: objs.length });
    log(`  restored ${unit}: ${objs.length} objects from ${box}, each checked on R2 by size and MD5; marker removed${keep ? `; withdrawn: ${keep}` : ''}`);
  }
  return out;
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k]); } }));
}

// ── real stores (CLI only) ───────────────────────────────────────────────────
export const boxLockFile = (boxName, dir = BOX_LOCK_DIR) => path.join(dir, `sl-storage-box-${boxName}.lock`);

function spawnCapture(cmd, args, { env, maxBytes = 256 * 1024 * 1024, scrub }) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = []; let n = 0, over = false;
    p.stdout.on('data', (c) => { n += c.length; if (n > maxBytes) { over = true; p.kill('SIGKILL'); } else out.push(c); });
    p.stderr.on('data', (c) => err.push(c));
    p.on('error', (e) => resolve({ code: -2, stdout: Buffer.alloc(0), stderr: scrub(e.message) }));
    p.on('close', (code) => resolve({ code: over ? -1 : code, stdout: Buffer.concat(out), stderr: scrub(Buffer.concat(err).toString()).trim() }));
  });
}

/**
 * The ssh wrapper for one box account, under the host-wide box lock (#1694 M2). Exported for the rolling re-hash
 * (scripts/audit/storage-box-rehash.mjs, #2282), which must share this lock and this connection rule, not a second one.
 */
export function realBox(boxName) {
  const file = BOX_ENV_FILES[boxName];
  if (!file || !fs.existsSync(file)) throw new Error(`${boxName}: no ${file ?? 'env file'} on this host (run on main)`);
  const e = readEnvFile(file);
  const user = e.STORAGE_BOX_MASTERS_USER, host = e.STORAGE_BOX_MASTERS_HOST;
  if (!user || !host) throw new Error(`${file} lacks STORAGE_BOX_MASTERS_USER/_HOST`);
  const scrub = (s) => String(s ?? '').split(host).join(boxName).split(user).join('<box-user>');
  const lock = boxLockFile(boxName);
  // flock -E 75: a lock not got in BOX_LOCK_WAIT_S exits 75, told apart from ssh's own codes.
  const ssh = async (remote, opts = {}) => {
    for (let attempt = 1; ; attempt++) {
      const r = await spawnCapture('flock', ['-w', String(BOX_LOCK_WAIT_S), '-E', '75', lock, 'ssh', '-p', '23', '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', `${user}@${host}`, remote], { scrub, ...opts });
      if (r.code === 75) throw new Error(`${boxName}: box lock ${lock} not free after ${BOX_LOCK_WAIT_S} s (#1694)`);
      if (r.code !== 255 || attempt >= 4) return r;
      await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
    }
  };
  return { user, host, scrub, lock, ssh };
}

async function realBoxFacts(boxName, keys) {
  const b = realBox(boxName);
  const sizes = new Map(), md5s = new Map();
  const byDir = new Map();
  for (const k of keys) { const d = k.slice(0, k.lastIndexOf('/') + 1); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(k); }
  for (const d of dirsOf(keys)) {
    const dirPath = boxPathFor(`${d}x`).slice(0, -1);
    for (const t of boxCheckTargets(dirPath, byDir.get(d).map((k) => k.slice(d.length)))) {
      const st = await b.ssh(`stat -c '%s|%n' ${t.join(' ')}`);
      if (st.code === 255 || st.code < 0) throw new Error(`ssh stat: exit ${st.code} ${st.stderr.slice(0, 160)}`);
      for (const [p, s] of parseStatOutput(st.stdout.toString())) sizes.set(p, s);
      const h = await b.ssh(`md5sum ${t.join(' ')}`);
      if (h.code === 255 || h.code < 0) throw new Error(`ssh md5sum: exit ${h.code} ${h.stderr.slice(0, 160)}`);
      for (const [p, m] of parseHashOutput(h.stdout.toString())) md5s.set(p, m);
    }
  }
  return { sizes, md5s };
}

async function realCopyBoxToR2(boxName, keys, { env, bucket, tmp }) {
  const b = realBox(boxName);
  const list = path.join(tmp, `restore-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(list, `${keys.join('\n')}\n`);
  const rcEnv = {
    ...process.env,
    RCLONE_CONFIG_R2_TYPE: 's3', RCLONE_CONFIG_R2_PROVIDER: 'Cloudflare',
    RCLONE_CONFIG_R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID, RCLONE_CONFIG_R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
    RCLONE_CONFIG_R2_ENDPOINT: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, RCLONE_CONFIG_R2_NO_CHECK_BUCKET: 'true',
    RCLONE_CONFIG_SBOX_TYPE: 'sftp', RCLONE_CONFIG_SBOX_HOST: b.host, RCLONE_CONFIG_SBOX_USER: b.user, RCLONE_CONFIG_SBOX_PORT: '23',
    RCLONE_CONFIG_SBOX_KEY_FILE: '/root/.ssh/id_ed25519', RCLONE_CONFIG_SBOX_KNOWN_HOSTS_FILE: '/root/.ssh/known_hosts',
    RCLONE_CONFIG_SBOX_HOST_KEY_ALGORITHMS: 'ssh-ed25519', RCLONE_CONFIG_SBOX_MD5SUM_COMMAND: 'md5sum', RCLONE_CONFIG_SBOX_SHELL_TYPE: 'unix',
    RCLONE_CONFIG: '/dev/null',
  };
  try {
    // copy, never sync/move; --immutable: an object R2 still holds is never overwritten. One sftp connection, under the box lock.
    // --no-traverse: without it rclone LISTS R2's whole `archived/` (millions of flat keys) to find a few hundred files;
    // a 2-folder restore ran 590 s without copying one object (2026-12-08, #1976). With it, one HEAD per key.
    const r = await spawnCapture('flock', ['-w', String(BOX_LOCK_WAIT_S), '-E', '75', b.lock, '/usr/local/bin/rclone', 'copy', 'sbox:r2', `r2:${bucket}`,
      '--files-from', list, '--no-traverse', '--immutable', '--sftp-connections', '1', '--transfers', '4', '--retries', '3',
      '--stats', '0', '--log-level', 'ERROR'], { env: rcEnv, maxBytes: 1e6, scrub: b.scrub });
    if (r.code !== 0) throw new Error(`rclone exit ${r.code}: ${r.stderr.slice(0, 300)}`);
  } finally { fs.rmSync(list, { force: true }); }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
async function main() {
  const argv = process.argv.slice(2);
  const sub = argv[0] === 'restore' ? 'restore' : 'delete';
  const arg = (k) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : undefined; };
  const has = (k) => argv.includes(k);
  const usage = (why) => { console.error(`${why}\nsee the header of ${process.argv[1]}`); process.exit(2); };
  const apply = has('--apply');
  const approvedBy = arg('--batch-approved-by');
  if (!arg('--objects')) usage('--objects <x>.objects.tsv.gz is required');
  if (sub === 'delete' && !arg('--batch')) usage('--batch <x>.folders.jsonl is required');
  if (sub === 'delete' && apply && !(approvedBy && approvedBy.trim().length >= 3)) usage('--apply needs --batch-approved-by "<who, where>"');
  // Files and the folder list first: a usage error never needs a connection.
  const objectsByUnit = parseObjects(readMaybeGz(arg('--objects')));
  const batchFile = arg('--batch');
  const unitsArg = arg('--units')?.split(',').filter(Boolean).map((u) => (u.endsWith('/') ? u : `${u}/`));
  if (sub === 'restore' && !unitsArg?.length) usage('restore needs --units archived/<id>/[,…]');
  const keep = has('--keep') ? arg('--keep') : null;
  if (has('--keep') && (sub !== 'restore' || !keep || keep.startsWith('--') || keep.trim().length < 3)) usage('--keep goes with restore and needs a reason: --keep "<why>"');
  const batchText = sub === 'delete' ? fs.readFileSync(batchFile, 'utf8') : '';
  const allFolders = sub === 'delete' ? parseBatch(batchText) : [];
  let folders = allFolders;
  if (sub === 'delete' && unitsArg) {
    const inBatch = new Set(allFolders.map((f) => f.unit));
    const missing = unitsArg.filter((u) => !inBatch.has(u));
    if (missing.length) usage(`not in the batch file (refused): ${missing.join(', ')}`);
    folders = allFolders.filter((f) => unitsArg.includes(f.unit));
  }
  const env = process.env;
  if (!env.R2_BUCKET_NAME || !env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID) { console.error('R2_* missing: run with --env-file=/root/sourcelibrary/.env.production.local'); process.exit(3); }

  const { S3Client } = await import('@aws-sdk/client-s3');
  const client = new S3Client({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } });
  const READ_ONLY = new Set(['ListObjectsV2Command', 'GetObjectCommand', 'HeadObjectCommand']);
  // A dry run cannot write: any command but a read throws before it is sent.
  const send = (cmd) => {
    if (!apply && !READ_ONLY.has(cmd.constructor.name)) throw new Error(`dry run: refusing to send ${cmd.constructor.name}`);
    return client.send(cmd);
  };
  const list = async (prefix) => {
    const out = []; let ContinuationToken;
    do {
      const r = await send(new ListObjectsV2Command({ Bucket: env.R2_BUCKET_NAME, Prefix: prefix, ContinuationToken }));
      for (const o of r.Contents ?? []) out.push({ key: o.Key, size: Number(o.Size), etag: o.ETag });
      ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (ContinuationToken);
    return out;
  };
  const r2 = { send, bucket: env.R2_BUCKET_NAME, list };
  const ledgerFile = arg('--ledger') ?? `/mnt/HC_Volume_105839809/jobs/r2-delete/${path.basename(batchFile ?? arg('--objects')).replace(/\.(folders\.jsonl|objects\.tsv\.gz)$/, '')}.ledger.jsonl`;
  const ledger = {
    text: () => (fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, 'utf8') : ''),
    append: (o) => { fs.mkdirSync(path.dirname(ledgerFile), { recursive: true }); fs.appendFileSync(ledgerFile, `${JSON.stringify(o)}\n`); },
  };
  const log = (s) => console.log(s);

  if (sub === 'restore') {
    const md5OfR2 = async (key) => {
      const { GetObjectCommand } = await import('@aws-sdk/client-s3');
      const r = await send(new GetObjectCommand({ Bucket: r2.bucket, Key: key }));
      const h = createHash('md5'); for await (const c of r.Body) h.update(c); return h.digest('hex');
    };
    const out = await restoreFolders({ units: unitsArg, objectsByUnit, apply, keep, deps: {
      r2, ledger, log, md5OfR2, copyBoxToR2: (box, keys) => realCopyBoxToR2(box, keys, { env, bucket: r2.bucket, tmp: env.TMPDIR || os.tmpdir() }),
    } });
    console.log(JSON.stringify(out, null, 1));
    process.exit(out.some((o) => o.status === 'failed' || o.status === 'refused') ? 1 : 0);
  }

  const limit = parseInt(arg('--limit') ?? '0', 10);
  if (limit > 0) folders = folders.slice(0, limit);
  const batchUnits = new Set(allFolders.map((f) => f.unit));
  const notInBatch = [...objectsByUnit.keys()].filter((u) => !batchUnits.has(u));

  const { MongoClient, ObjectId } = await import('mongodb');
  const mc = new MongoClient(env.MONGODB_URI);
  await mc.connect();
  const db = mc.db(env.MONGODB_DB || 'bookstore');
  const proj = { projection: { _id: 1, id: 1, visible: 1, 'image_source.provider': 1 } };
  const lookupBooks = async (id) => {
    const or = [{ id }];
    if (/^[0-9a-f]{24}$/.test(id)) or.push({ _id: new ObjectId(id) });
    or.push({ _id: id });
    const got = await db.collection('books').find({ $or: or }, proj).toArray();
    return [...new Map(got.map((b) => [String(b._id), b])).values()];
  };
  const isDeleted = async (id) => {
    const or = [{ id }, { original_id: id }, { book_id: id }, { _id: id }];
    if (/^[0-9a-f]{24}$/.test(id)) or.push({ _id: new ObjectId(id) });
    return !!(await db.collection('deleted_books').findOne({ $or: or }, { projection: { _id: 1 } }));
  };
  let readBack = async () => { throw new Error('read-back only with --apply'); };
  if (apply) {
    const { readMaster, loadStores, boxStore } = await import('../lib/master-read.mjs');
    // master-read's own order (R2 miss → marker → box), with each box call under this tool's box lock (#1694).
    const stores = loadStores();
    for (const [slot, name] of [['box', 'sl-masters-1'], ['box2', 'sl-masters-2']]) {
      const b = realBox(name);
      stores[slot] = boxStore({ name, user: b.user, host: b.host, exec: (remote) => b.ssh(remote, { maxBytes: 512 * 1024 * 1024 }) });
    }
    readBack = async (key) => readMaster(key, { stores, deadlineMs: 300_000 });
  }

  log(`${TOOL}: ${apply ? 'APPLY' : 'DRY RUN (no write, no delete)'}; ${folders.length} folder(s) from ${path.basename(batchFile)}; ledger ${ledgerFile}`);
  if (notInBatch.length) log(`  objects file names ${notInBatch.length} folder(s) not in the batch: never touched (${notInBatch.slice(0, 3).join(', ')})`);
  const res = await runBatch({
    folders, objectsByUnit, apply, approvedBy, batchName: path.basename(batchFile),
    batchSha256: createHash('sha256').update(batchText).digest('hex'),
    checkBox: apply || has('--check-box'), concurrency: parseInt(arg('--concurrency') ?? '3', 10) || 3,
    deps: { r2, ledger, log, lookupBooks, isDeleted, readBack, boxFacts: realBoxFacts },
  });
  await mc.close();
  const tb = (b) => (b / 1e12).toFixed(4);
  for (const [box, s] of Object.entries(res.byBox)) {
    const parts = Object.entries(s).filter(([, v]) => typeof v === 'object').map(([k, v]) => `${k} ${v.folders} folders / ${v.objects} objects / ${tb(v.bytes)} TB`);
    log(`${box}: ${s.folders} folders, ${s.objects} objects, ${s.bytes} bytes (${tb(s.bytes)} TB) — ${parts.join('; ')}`);
  }
  log(res.refused.length ? `REFUSED or FAILED: ${res.refused.length}\n${res.refused.map((r) => `  ${r.unit} (${r.box}) ${r.status}${r.stage ? ` at ${r.stage}` : ''}: ${[].concat(r.why).join('; ')}`).join('\n')}` : 'refused: none');
  if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify({ at: new Date().toISOString(), apply, notInBatch, ...res }, null, 1));
  process.exit(res.refused.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`${TOOL}: ${e.stack || e.message}`); process.exit(1); });
}
