#!/usr/bin/env node
/**
 * Copy cold page images from Cloudflare R2 to an IDrive e2 bucket, one book
 * folder at a time, object for object under the SAME key, verifying every
 * object and writing a ledger (v2#5989; Derek approved the direction 2026-11-12).
 *
 * THIS SCRIPT NEVER DELETES FROM R2 — or from e2. It imports no Delete command
 * (tests/unit/copy-r2-to-e2.test.ts fails if one appears). Removing the R2
 * originals is a separate step that Derek decides after the copies are verified
 * and the read path (workers/archived-fallback) has passed its positive control.
 * Until then every object exists in both stores and readers see no change.
 *
 * PRIOR ART: scripts/maintenance/cold-copy-r2.mjs — the Scaleway Glacier copy
 * (#7708). It packs one TAR per book into an archive class that needs a restore
 * request before a read, so nothing can be served from it. e2 has to answer a
 * GET for `archived/<id>/12.jpg` directly, so this copies object for object.
 * Its helpers (file-based credentials, full listing, listing fingerprint, pool)
 * are shared through scripts/lib/object-copy-helpers.mjs; its per-object checks
 * (If-Match on the listed ETag, MD5 against a non-multipart ETag, SHA-256
 * recorded) are the same checks here.
 *
 * WHY: R2 Standard is $15/TB-month and is the cost line that grows on its own;
 * e2 is quoted at $4. About 18.6 TB is cold (measured 2026-11-12, n=100 books a
 * side, roughly ±15%): hidden books' images and visible books' masters.
 *
 * GROUPS, in this order (`--group all`, the default, runs all three): masters first.
 *   bph              archive/<id>/ (BPH JP2 masters), archived/<id>/ of BPH books,
 *                    pages/<id>/ of hidden BPH books (deleted BPH books included)
 *   visible-masters  archived/<id>/ of visible books
 *   hidden           archived/<id>/ and pages/<id>/ of books with visible != true
 * Folders are enumerated from R2 itself and classified against Mongo (by `id`
 * OR `_id`), so every folder is either selected or counted under a reason.
 *
 * STAYS ON R2: pages/<id>/ of visible books (what readers load), bph-backups/ and
 * bph-editor-help/. Until 2026-11-22 BPH was excluded on the belief that an
 * agreement kept EFM masters in the EU; no written source was found and Derek does not
 * recall agreeing to it (v3 #163).
 * The group rule is applied twice: when folders are selected, and again per
 * object immediately before its PUT (assertE2Eligible).
 * NOT COPIED, and reported by count: folders with no book record, visible books'
 * pages/ (what readers load), and keys directly under archived/ or pages/.
 *
 * PER OBJECT (--apply)
 *   1. If e2 already lists the key with the same size and the same plain-MD5
 *      ETag, it is accepted without reading bytes (ledger `how: found`).
 *   2. Otherwise GET from R2 with If-Match on the listed ETag; the byte count
 *      must equal the listed size and, for a non-multipart ETag, the MD5 must
 *      equal it. SHA-256 is computed.
 *   3. PUT to e2 with Content-MD5 (the server rejects damaged bytes), carrying
 *      R2's Content-Type and Cache-Control so the Worker can serve it unchanged.
 *   4. HEAD on e2: the size must match and the ETag must equal the MD5.
 *      NOT YET VERIFIED against a real e2 bucket (no account exists): if e2
 *      returns a non-MD5 ETag (some server-side encryption modes do), step 4
 *      fails every object loudly. Run `--apply --limit 1` first.
 *
 * LEDGER (resumable, and the input to any later delete gate)
 *   <ledger>            one JSONL line per book folder: done / failed, with the
 *                       fingerprint (sha256 of the sorted "key size etag" list).
 *                       A folder whose fingerprint is already `done` for this
 *                       bucket is skipped; a changed folder is walked again.
 *   <ledger>.objects    one JSONL line per verified object:
 *                       { ts, bucket, key, size, md5, sha256, r2_etag, e2_etag, how }
 *
 * USAGE (bulk runs belong on Hetzner, not the laptop: import-cost-and-egress.md)
 *   node --env-file=.env.production.local scripts/maintenance/copy-r2-to-e2.mjs --estimate
 *   … --group hidden --limit 20            dry run: lists, compares with e2, writes nothing
 *   … --group hidden --apply --limit 1     first real object(s); read the output
 *   … --apply [--concurrency 4] [--units archived/<id>/,pages/<id>/]
 * Modes:  (default) dry run   --estimate objects, bytes, $/month; needs no e2 account
 *         --apply   copy and write the ledger
 *         --verify  read every object of the walked folders back from e2; check size + MD5
 *                   against R2's listing; writes nothing
 *         --stop-at-tb N (default 23: the 20 TB plan plus ~3 TB at the $6/TB-month overage, Derek 2026-11-22): --apply starts no new folder once
 *                   the ledger's done folders plus this run's copies reach N TB; exit code 4
 * Flags:  --group bph|visible-masters|hidden|all   --limit N (book folders per group, any mode)
 *         --units a/,b/   --concurrency N (folders in parallel; default 4, estimate 24)
 *         --object-concurrency N (objects in parallel per folder, default 8)
 *         --ledger <jsonl> (default /root/jobs/e2-copy/ledger.jsonl)
 *         --e2-env <file>  (default /root/.config/idrive-e2.env)
 *
 * CREDENTIALS for e2 come from the FILE /root/.config/idrive-e2.env, never the
 * process env (restic-hetzner.env exports AWS_* for a different store):
 *   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, E2_ENDPOINT, E2_BUCKET
 *   optional E2_REGION (default us-east-1; only the signature uses it)
 * A dry run or --apply without that file stops with a clear message.
 *
 * Read-only on R2 and Mongo. Writes only to the e2 bucket and the two ledger
 * files. Nothing reads e2 until the fallback Worker is deployed.
 */
import { S3Client, GetObjectCommand, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { MongoClient } from 'mongodb';
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'fs';
import { dirname } from 'path';
import { readEnvFile, listAll, fingerprintOf, pool } from '../lib/object-copy-helpers.mjs';
import { validateR2Key } from '../lib/r2-key.mjs';
import {
  GROUPS, PREFIXES_BY_GROUP, buildBookIndex, groupForKey, assertE2Eligible, e2UsdPerMonth,
  parseUnitLedger, unitAlreadyCopied, objectNeedsCopy, E2_USD_PER_TB_MONTH,
} from '../lib/e2-copy-plan.mjs';

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);
const GROUP = arg('--group', 'all');
const MODE = has('--apply') ? 'apply' : has('--estimate') ? 'estimate' : has('--verify') ? 'verify' : 'dry-run';
const LIMIT = parseInt(arg('--limit', '0')) || 0;
const CONC = parseInt(arg('--concurrency', MODE === 'estimate' ? '24' : '4')) || 4;
const OBJ_CONC = parseInt(arg('--object-concurrency', '8')) || 8;
const ONLY_UNITS = arg('--units') ? new Set(arg('--units').split(',')) : null;
const LEDGER = arg('--ledger', '/root/jobs/e2-copy/ledger.jsonl');
const OBJECT_LEDGER = `${LEDGER}.objects`;
const E2_ENV = arg('--e2-env', '/root/.config/idrive-e2.env');
const MAX_OBJECT_BYTES = 1024 ** 3; // objects are buffered for hashing; page images are a few MB
// The e2 plan is 20 TB (Derek, 2026-11-21, v3 #163). Stop starting new folders at this many TB held.
const STOP_AT_BYTES = parseFloat(arg('--stop-at-tb', '23')) * 1e12;

if ([has('--apply'), has('--estimate'), has('--verify')].filter(Boolean).length > 1 || !(GROUP === 'all' || GROUPS.includes(GROUP))) {
  console.error(`usage: copy-r2-to-e2.mjs [--group ${GROUPS.join('|')}|all] [--estimate | --apply] [--limit N] [--units a/,b/] [--concurrency N]`);
  process.exit(2);
}

// ── clients ──────────────────────────────────────────────────────────────────
if (!process.env.R2_BUCKET_NAME || !process.env.R2_ACCOUNT_ID || !process.env.MONGODB_URI) {
  console.error('R2_* or MONGODB_URI missing — run with --env-file=.env.production.local');
  process.exit(2);
}
const R2 = {
  bucket: process.env.R2_BUCKET_NAME,
  client: new S3Client({
    region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
  }),
};

function e2Dest() {
  if (!existsSync(E2_ENV)) {
    console.error(
      `${E2_ENV} not found — there is no IDrive e2 account or bucket yet (v2#5989), so nothing can be compared or copied.\n` +
      'It must hold AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, E2_ENDPOINT and E2_BUCKET.\n' +
      'To size the move without an account, run with --estimate.');
    process.exit(3);
  }
  const e = readEnvFile(E2_ENV);
  const missing = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'E2_ENDPOINT', 'E2_BUCKET'].filter((k) => !e[k]);
  if (missing.length) { console.error(`${E2_ENV} lacks ${missing.join(', ')}`); process.exit(3); }
  return {
    bucket: e.E2_BUCKET,
    client: new S3Client({
      region: e.E2_REGION || 'us-east-1', endpoint: e.E2_ENDPOINT, forcePathStyle: true,
      // Content-MD5 is the integrity check here; do not let the SDK add CRC trailers
      // that S3-compatible stores may not accept.
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: e.AWS_ACCESS_KEY_ID, secretAccessKey: e.AWS_SECRET_ACCESS_KEY },
    }),
  };
}
const E2 = MODE === 'estimate' ? null : e2Dest();

// ── which book owns which folder ─────────────────────────────────────────────
async function loadBookIndex() {
  const c = new MongoClient(process.env.MONGODB_URI);
  await c.connect();
  try {
    const db = c.db(process.env.MONGODB_DB || 'bookstore');
    const books = await db.collection('books')
      .find({}, { projection: { id: 1, visible: 1, 'image_source.provider': 1 } }).batchSize(5000).toArray();
    // A deleted BPH book's folders are still partner masters: copy them with the bph group.
    const deletedBph = [];
    for await (const b of db.collection('deleted_books').find({ 'image_source.provider': 'bph' }, { projection: { id: 1 } }).batchSize(1000)) {
      if (b.id) deletedBph.push(String(b.id));
      deletedBph.push(String(b._id));
    }
    return { index: buildBookIndex(books, deletedBph), books: books.length, deletedBph: deletedBph.length };
  } finally { await c.close(); }
}

// ── one object ───────────────────────────────────────────────────────────────
const bare = (etag) => String(etag ?? '').replace(/"/g, '');

async function readFromR2(o) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await R2.client.send(new GetObjectCommand({ Bucket: R2.bucket, Key: o.key, IfMatch: o.etag }));
      const parts = [];
      for await (const c of r.Body) parts.push(c);
      return { body: Buffer.concat(parts), contentType: r.ContentType, cacheControl: r.CacheControl };
    } catch (e) {
      // A changed object (412 on If-Match) is not transient: the folder fails and is re-listed next run.
      if (attempt >= 4 || e.$metadata?.httpStatusCode === 412) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

function recordObject(entry) {
  appendFileSync(OBJECT_LEDGER, JSON.stringify({ ts: new Date().toISOString(), bucket: E2.bucket, ...entry }) + '\n');
}

/** Copies one object unless e2 provably holds it. Returns 'found' | 'copied'; throws on any failed check. */
async function copyObject(o, group, index, inE2) {
  validateR2Key(o.key, 'copy-r2-to-e2');
  assertE2Eligible(o.key, group, index);
  const r2Etag = bare(o.etag);
  const need = objectNeedsCopy(o, inE2);
  if (!need.copy) {
    recordObject({ key: o.key, size: o.size, md5: r2Etag, sha256: null, r2_etag: r2Etag, e2_etag: bare(inE2.etag), how: 'found' });
    return 'found';
  }
  if (o.size > MAX_OBJECT_BYTES) throw new Error(`${o.key}: ${o.size} bytes is over the ${MAX_OBJECT_BYTES}-byte single-PUT path`);
  const { body, contentType, cacheControl } = await readFromR2(o);
  if (body.length !== o.size) throw new Error(`${o.key}: read ${body.length} bytes, listed ${o.size}`);
  const md5 = createHash('md5').update(body).digest();
  const md5hex = md5.toString('hex');
  if (r2Etag && !r2Etag.includes('-') && r2Etag !== md5hex) throw new Error(`${o.key}: MD5 ${md5hex} != R2 ETag ${r2Etag}`);
  const sha256 = createHash('sha256').update(body).digest('hex');
  await E2.client.send(new PutObjectCommand({
    Bucket: E2.bucket, Key: o.key, Body: body, ContentLength: body.length, ContentMD5: md5.toString('base64'),
    ...(contentType ? { ContentType: contentType } : {}), ...(cacheControl ? { CacheControl: cacheControl } : {}),
    Metadata: { 'r2-etag': r2Etag, sha256 },
  }));
  const h = await E2.client.send(new HeadObjectCommand({ Bucket: E2.bucket, Key: o.key }));
  if (h.ContentLength !== o.size) throw new Error(`${o.key}: e2 holds ${h.ContentLength} bytes, expected ${o.size}`);
  const e2Etag = bare(h.ETag);
  if (e2Etag !== md5hex) throw new Error(`${o.key}: e2 ETag ${e2Etag} != MD5 ${md5hex}`);
  recordObject({ key: o.key, size: o.size, md5: md5hex, sha256, r2_etag: r2Etag, e2_etag: e2Etag, how: 'copied' });
  return 'copied';
}

// ── ledger ───────────────────────────────────────────────────────────────────
const ledger = MODE !== 'estimate' && existsSync(LEDGER) ? parseUnitLedger(readFileSync(LEDGER, 'utf8')) : new Map();
// What e2 holds, as far as this tool knows: the bytes of every folder the ledger has `done` for this bucket,
// plus what this run copies or finds. Only this tool writes the bucket, so this is the plan meter
// (--stop-at-tb). A re-walked folder is counted twice: it errs high, toward stopping early.
let e2HeldBytes = 0;
if (E2) for (const e of ledger.values()) if (e.bucket === E2.bucket) e2HeldBytes += Number(e.bytes) || 0;
let stoppedAtCap = false;
function recordUnit(entry) {
  if (MODE !== 'apply') return;
  appendFileSync(LEDGER, JSON.stringify({ ts: new Date().toISOString(), bucket: E2.bucket, ...entry }) + '\n');
}
if (MODE === 'apply') mkdirSync(dirname(LEDGER), { recursive: true });

// ── run ──────────────────────────────────────────────────────────────────────
const tb = (b) => (b / 1e12).toFixed(3);
const topListings = new Map(); // archived/ and pages/ are walked by several groups; list each once
const topListing = async (prefix) => {
  if (!topListings.has(prefix)) topListings.set(prefix, await listAll(R2, prefix, '/'));
  return topListings.get(prefix);
};

async function runGroup(group, index) {
  const t0 = Date.now();
  const notSelected = {}; // reason → folders that stay on R2 (or belong to the other group)
  let units = [];
  // --units names the folders: classify just those, without the ~40-minute top-level listing.
  if (ONLY_UNITS) for (const p of ONLY_UNITS) {
    const g = groupForKey(p.endsWith('/') ? p : `${p}/`, index);
    if (g.group === group) units.push(p.endsWith('/') ? p : `${p}/`);
    else notSelected[g.reason] = (notSelected[g.reason] || 0) + 1;
  }
  else for (const prefix of PREFIXES_BY_GROUP[group]) {
    const { objects, prefixes } = await topListing(prefix);
    if (objects.length) notSelected['flat-key-no-book-folder'] = (notSelected['flat-key-no-book-folder'] || 0) + objects.length;
    for (const p of prefixes) {
      const g = groupForKey(p, index);
      if (g.group === group) units.push(p);
      else notSelected[g.reason] = (notSelected[g.reason] || 0) + 1;
    }
  }
  units.sort();
  const selected = units.length;
  if (LIMIT) units = units.slice(0, LIMIT);
  console.log(`[${group}] ${selected} book folders selected, walking ${units.length} (${MODE}); not selected: ${JSON.stringify(notSelected)}`);

  const st = { group, mode: MODE, folders_selected: selected, folders_walked: units.length, objects: 0, bytes: 0,
    folders_done_in_ledger: 0, objects_found_in_e2: 0, objects_to_copy: 0, bytes_to_copy: 0,
    objects_copied: 0, bytes_copied: 0, objects_failed: 0, folders_failed: 0,
    ...(MODE === 'verify' ? { objects_verified: 0, bytes_verified: 0 } : {}) };
  await pool(units, CONC, async (unit) => {
    if (MODE === 'apply' && e2HeldBytes >= STOP_AT_BYTES) {
      if (!stoppedAtCap) console.log(`STOP: e2 holds ${tb(e2HeldBytes)} TB, at the ${tb(STOP_AT_BYTES)} TB stop (--stop-at-tb); no new folders started`);
      stoppedAtCap = true;
      return;
    }
    let objs;
    try {
      objs = (await listAll(R2, unit)).objects.sort((a, b) => (a.key < b.key ? -1 : 1));
    } catch (e) {
      st.folders_failed++; console.log(`  FAIL list ${unit}: ${e.message}`);
      recordUnit({ group, unit, status: 'failed', error: `list: ${e.message}` });
      return;
    }
    const bytes = objs.reduce((a, o) => a + o.size, 0);
    st.objects += objs.length; st.bytes += bytes;
    if (MODE === 'estimate' || !objs.length) return;
    if (MODE === 'verify') {
      // Read every object back FROM e2 and check it against R2's listing: size, and the MD5 of the
      // bytes against R2's plain ETag. Nothing is written. This is the read-back a delete gate needs.
      let bad = 0;
      await pool(objs, OBJ_CONC, async (o) => {
        try {
          const r = await E2.client.send(new GetObjectCommand({ Bucket: E2.bucket, Key: o.key }));
          const parts = []; for await (const c of r.Body) parts.push(c);
          const body = Buffer.concat(parts);
          const md5 = createHash('md5').update(body).digest('hex');
          const r2Etag = bare(o.etag);
          if (body.length !== o.size) throw new Error(`e2 returned ${body.length} bytes, R2 lists ${o.size}`);
          if (!r2Etag.includes('-') && md5 !== r2Etag) throw new Error(`e2 bytes MD5 ${md5} != R2 ETag ${r2Etag}`);
          st.objects_verified++; st.bytes_verified += o.size;
        } catch (e) { bad++; st.objects_failed++; console.log(`  VERIFY FAIL ${o.key}: ${e.message}`); }
      });
      if (bad) st.folders_failed++; else console.log(`  verified ${unit} ${objs.length} objs ${(bytes / 1e9).toFixed(2)} GB, every byte read back from e2`);
      return;
    }

    const fingerprint = fingerprintOf(objs);
    if (unitAlreadyCopied(ledger, { bucket: E2.bucket, unit, fingerprint })) { st.folders_done_in_ledger++; return; }
    let inE2;
    try {
      inE2 = new Map((await listAll(E2, unit)).objects.map((o) => [o.key, o]));
    } catch (e) {
      st.folders_failed++; console.log(`  FAIL list e2 ${unit}: ${e.message}`);
      recordUnit({ group, unit, status: 'failed', objects: objs.length, bytes, fingerprint, error: `e2 list: ${e.message}` });
      return;
    }
    if (MODE === 'dry-run') {
      for (const o of objs) {
        if (objectNeedsCopy(o, inE2.get(o.key)).copy) { st.objects_to_copy++; st.bytes_to_copy += o.size; } else st.objects_found_in_e2++;
      }
      return;
    }
    const t = Date.now();
    let copied = 0, found = 0, failed = 0, firstError = null;
    await pool(objs, OBJ_CONC, async (o) => {
      try {
        const how = await copyObject(o, group, index, inE2.get(o.key));
        if (how === 'copied') { copied++; st.objects_copied++; st.bytes_copied += o.size; e2HeldBytes += o.size; } else { found++; st.objects_found_in_e2++; e2HeldBytes += o.size; }
      } catch (e) {
        failed++; st.objects_failed++; firstError ??= e.message;
        console.log(`  FAIL ${o.key}: ${e.message}`);
      }
    });
    if (failed) {
      st.folders_failed++;
      recordUnit({ group, unit, status: 'failed', objects: objs.length, bytes, copied, found, failed, fingerprint, error: firstError });
    } else {
      // `done` is written only after every object in the folder passed its checks.
      recordUnit({ group, unit, status: 'done', objects: objs.length, bytes, copied, found, fingerprint });
      console.log(`  ok ${unit} ${objs.length} objs (${copied} copied, ${found} found) ${(bytes / 1e9).toFixed(2)} GB ${((Date.now() - t) / 1000).toFixed(0)}s`);
    }
  });
  st.seconds = Math.round((Date.now() - t0) / 1000);
  st.tb = tb(st.bytes);
  st.e2_usd_per_month = e2UsdPerMonth(st.bytes);
  if (MODE === 'apply') { st.e2_held_tb = tb(e2HeldBytes); st.stopped_at_cap = stoppedAtCap; }
  if (LIMIT || ONLY_UNITS) st.note = `PARTIAL: ${units.length} of ${selected} selected folders walked; the totals are not the group's`;
  console.log(`[${group}] ${JSON.stringify(st)}`);
  return st;
}

const { index, books, deletedBph } = await loadBookIndex();
console.log(`book index: ${books} books (+${deletedBph} ids of deleted BPH books), ${index.size} folder names; mode ${MODE}${E2 ? `, e2 bucket ${E2.bucket}` : ''}`);
if (!books) { console.error('no books read from Mongo — refusing to classify folders against an empty index'); process.exit(2); }

const groups = GROUP === 'all' ? GROUPS : [GROUP];
const summary = {};
let failed = 0, bytes = 0, objects = 0;
for (const g of groups) {
  summary[g] = await runGroup(g, index);
  failed += summary[g].folders_failed; bytes += summary[g].bytes; objects += summary[g].objects;
}
console.log(JSON.stringify({ total: { objects, bytes, tb: tb(bytes), e2_usd_per_month: e2UsdPerMonth(bytes), usd_per_tb_month: E2_USD_PER_TB_MONTH } }));
if (MODE === 'dry-run') console.log('dry run: nothing was written. --apply copies; nothing is ever deleted from R2 by this script.');
// 4 = stopped at the plan cap: the wrapper must not just restart it.
process.exit(stoppedAtCap ? 4 : failed ? 1 : 0);
