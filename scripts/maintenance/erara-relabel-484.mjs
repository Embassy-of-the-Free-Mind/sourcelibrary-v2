#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/erara-recut-466.mjs — the same driver shape (one book at a time, a jsonl row a book,
//   --verify without the marker) for the UNREAD e-rara books, whose images it re-cuts. On a book with text a re-cut
//   puts every page's text beside the next leaf; this driver keeps text and images together and corrects the labels.
// scripts/maintenance/repair-bulk-jp2-offset.mjs — re-cuts images where the text was read from the source; refuses
//   (rightly) the books whose text was read from the stored images, which are the books this driver is for.
/**
 * Relabel the e-rara books whose text was read from their shifted images (v3#484). Plan: scripts/lib/erara-relabel-plan.mjs.
 *
 * What a reader gets: the same page, same picture, same text and English at the same URL and shortlink; the book no
 * longer opens on e-rara's cover sheet; its last leaf is there (unread until the first-read lane reaches it); each page's
 * link to its source names the leaf it shows. Nothing a reader or a citation points at moves.
 *
 * Per book:
 *   1. plan (no write): relabelRefusal over the book, every page and its events; with the network, the IIIF manifest
 *      must list exactly the rows' canvases, and the image-set gate must find every sampled page shifted.
 *   2. --apply: only with the fingerprint a dry run recorded (--plans <dry-run jsonl> or --expect <fp>), re-planned from
 *      fresh documents. A book read, moved or re-archived since the dry run is refused.
 *        a. one book_events row (erara_relabel, status started) holding every row's before and after: the undo record.
 *        b. the last leaf archived from its own canvas (book-scoped keys, old object versioned if any).
 *        c. each row's source link set, compare-and-set on its old value; a row that moved meanwhile rolls the book back.
 *        d. the new row inserted; the book's pages_count, the image-set stamp and (if it was the sheet) the cover set.
 *        e. the event marked applied; the book's pages re-rendered; --verify run on it.
 *   --verify: read-only. The gate WITHOUT the stamp (dHash, stored image vs the canvas the row now names, cache-busted)
 *      must say aligned (a sample that matches both leaves abstains; a check that fetched nothing is tried once more);
 *      row 1, the digitizer's sheet, hidden; the lane's imageSetLaneStep must say read.
 *   --undo: restore each row's source link and type, delete the added row (refused if it has been read since), restore
 *      the book's count, stamp and cover; one erara_relabel_undo event.
 *
 * No text moves, so nothing is written to page_revisions: the before/after of every field this writes is the event.
 *
 * Usage:
 *   node --env-file=<repo>/.env.production.local scripts/maintenance/erara-relabel-484.mjs --out <jsonl> \
 *     (--book <id> … | --from-file <ids.txt>) [--offline] [--limit N]
 *   … --apply --plans <dry-run jsonl> | --expect <fingerprint>      (one book, or a list planned in one dry run)
 *       [--fail-window 3/50] [--fail-rate 3%@100] [--control-url <a canvas that answers 200>]
 *   … --verify (--book <id> … | --from-file <ids.txt>)
 *   … --undo --book <id>
 * --offline: Mongo only (no manifest, no gate); for counting what a full run would touch. Never with --apply.
 * e-rara: every request through the door (scripts/lib/erara-fetch.mjs, v3#466): box-wide pacing, the named user agent,
 * no retry. A latched stop or a 429 ends the run between books: the book in hand is not started. A 403 is followed at
 * once by ONE control request to a canvas known to answer (--control-url, default ERARA_CONTROL_URL): 200 means the
 * book is restricted, it is skipped as restricted_403 and the run goes on; 403/429 or no answer ends the run.
 * A book that fails its check after the write is undone in the same run (readers see what they saw before), its row
 * says NOT_VERIFIED_UNDONE with the reason, and the run goes on. A book that errs before any row is written is reported
 * and the run goes on. Both count against the ceiling, which ends the run between books: --fail-window K/N (default 3/50:
 * K such books among the last N books it tried to write) or --fail-rate P%@M (default 3%@100: P% of the books it tried
 * to write, once M are done). An undo that is refused, an error after rows were written, or rows that moved during the
 * write still end the run at once (v3#484: the first run stopped at book 304 of 1,977 on one false NOT_VERIFIED).
 * Exit 0: done. Exit 3: the run stopped (a stop, the ceiling, or a book left in a state it could not settle), or in
 * --verify a book did not verify.
 */
import fs from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { imageSetVerdict, imageSetLaneStep, IMAGE_SET_PAGE_PROJECTION } from '../lib/image-set-gate.mjs';
import { hashBuffer } from '../lib/page-alignment.mjs';
import { buildCoverUpdate } from '../lib/cover-write.mjs';
import { preserveObjectVersion } from '../lib/r2-version.mjs';
import { uploadPageVariants } from '../workers/lib/display-image.mjs';
import { dimensionFields } from '../lib/iiif-utils.mjs';
import { recountBook } from '../lib/page-counts.mjs';
import { withdrawPageVectors } from '../lib/withdraw-page-vectors.mjs';
import {
  relabelRefusal, relabelPlan, manifestRefusal, manifestCanvasIds, undoRefusal, canvasId,
  relabelEraraFetch, undoBookUpdate, ERARA_CONTROL_URL, row1Problem, checkDecidedNothing, parseFailCeiling, failCeilingReached, afterFailedCheck,
  BLOCKING_EVENTS, LABEL_FIELDS, RELABEL_EVENT, RELABEL_UNDO_EVENT, RELABEL_ISSUE, RELABEL_METHOD, RELABEL_NEW_ROW_SOURCE,
} from '../lib/erara-relabel-plan.mjs';
import { eraraFetch, isEraraStopped, eraraStop } from '../lib/erara-fetch.mjs';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i === -1 ? d : args[i + 1]; };
const has = (n) => args.includes(`--${n}`);
const OUT = flag('out');
const APPLY = has('apply'), VERIFY = has('verify'), UNDO = has('undo'), OFFLINE = has('offline');
const LIMIT = Number(flag('limit', 'Infinity'));
let ids = args.reduce((a, x, i) => (x === '--book' ? [...a, args[i + 1]] : a), []);
if (flag('from-file')) ids = ids.concat(fs.readFileSync(flag('from-file'), 'utf8').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
const die = (m) => { console.error(m); process.exit(1); };
if (!ids.length) die('usage: --out <jsonl> (--book <id> … | --from-file <ids.txt>) [--offline] | --apply --plans <jsonl>|--expect <fp> | --verify | --undo');
if (!VERIFY && !OUT) die('--out <jsonl> is required');
if (APPLY && OFFLINE) die('[REFUSE] --apply needs the manifest and the gate: not --offline');
if ([APPLY, VERIFY, UNDO].filter(Boolean).length > 1) die('one of --apply, --verify, --undo');
if (UNDO && ids.length !== 1) die('--undo takes one --book');
let ceiling;
try { ceiling = parseFailCeiling({ window: flag('fail-window'), rate: flag('fail-rate') }); } catch (e) { die(`[REFUSE] ${e.message}`); }

// The fingerprints a dry run recorded: --apply writes only a book whose state is the one planned.
const expected = new Map();
if (APPLY) {
  if (flag('expect')) { if (ids.length !== 1) die('--expect is for one --book; use --plans for a list'); expected.set(ids[0], flag('expect')); }
  if (flag('plans')) for (const l of fs.readFileSync(flag('plans'), 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.outcome === 'planned' && !r.offline) expected.set(r.book_id, r.fingerprint); }
  if (!expected.size) die('[REFUSE] --apply needs --plans <dry-run jsonl> or --expect <fingerprint>');
}

const row = (r) => {
  if (OUT) fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), mode: APPLY ? 'apply' : UNDO ? 'undo' : VERIFY ? 'verify' : 'plan', offline: OFFLINE || undefined, ...r }) + '\n');
  console.log(`  ${r.book_id} ${r.outcome}${r.why ? `: ${r.why}` : ''}`);
};

// ── e-rara: through the one door (v3#466); a latched stop or one 403/429 ends the run ─────────────────────────────────
// The door counts requests by caller (erara-fetch.mjs status); a second run of this tool names itself, e.g. ERARA_CALLER=erara-relabel-unread-466.
const ERARA_CALLER = process.env.ERARA_CALLER || 'erara-relabel-484';
let eraraRequests = 0;
class EraraStop extends Error {}
class EraraRestricted extends Error {}
const fetchErara = relabelEraraFetch({
  doorFetch: (url, init) => eraraFetch(url, init, { caller: ERARA_CALLER }),
  isStopped: isEraraStopped, StopError: EraraStop, RestrictedError: EraraRestricted,
  controlUrl: flag('control-url', ERARA_CONTROL_URL), onRequest: () => { eraraRequests++; },
});
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL || 'https://images.sourcelibrary.org';
const bust = (u) => (u.startsWith(R2_PUBLIC_URL) ? `${u}${u.includes('?') ? '&' : '?'}_v=${Date.now()}` : u);
async function hashUrl(u) {
  const r = /e-rara\.ch/.test(u) ? await fetchErara(u, { timeout: 30_000 }) : await fetch(bust(u), { signal: AbortSignal.timeout(45_000) });  // non-e-rara: our own R2
  if (!r.ok) throw new Error(`http ${r.status}`);
  return hashBuffer(Buffer.from(await r.arrayBuffer()));
}
// checkAlignment drops a sample whose fetch throws; a stop must not be swallowed as a dropped sample.
let stopReason = null;
const gateHash = async (u) => { try { return await hashUrl(u); } catch (e) { if (e instanceof EraraStop) stopReason = e.message; throw e; } };
// A stop latched by another process on this box ends the run before its first request (not --offline, not --undo).
if (!OFFLINE && !UNDO) {
  const s0 = eraraStop();
  if (s0) { console.log(`STOPPED before any request: e-rara stop latched at ${s0.at} until ${s0.until} (${s0.file})`); process.exit(3); }
}

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db('bookstore');
const BOOK_PROJECTION = { id: 1, title: 1, visible: 1, pages_count: 1, thumbnail: 1, thumbnail_blob: 1, thumbnail_source: 1, image_display: 1, image_thumb: 1, image_card: 1, cover_page: 1, cover_selected_at: 1, field_provenance: 1, archive_metadata: 1, image_source: 1, 'pipeline_auto.status': 1, 'pipeline_auto.hold': 1 };
const PAGE_PROJECTION = { page_number: 1, id: 1, photo: 1, photo_original: 1, thumbnail: 1, hidden: 1, page_type: 1, split_side: 1, archived_photo: 1, display_photo: 1, thumbnail_blob: 1, image_thumb: 1, archive_metadata: 1, text_shift_repaired_at: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'ocr.created_at': 1, 'ocr.engine.input.image_url': 1, 'translation.data': 1, 'translation.updated_at': 1 };
const load = async (id) => {
  const book = await db.collection('books').findOne({ id }, { projection: BOOK_PROJECTION });
  const pages = book ? await db.collection('pages').find({ book_id: id }, { projection: PAGE_PROJECTION }).sort({ page_number: 1 }).toArray() : [];
  const events = book ? await db.collection('book_events').find({ book_id: id, type: { $in: BLOCKING_EVENTS } }).toArray() : [];
  return { book, pages, events };
};
async function rerender(id) {
  const secret = process.env.REVALIDATE_SECRET || process.env.CRON_SECRET;
  if (!secret) return 'no secret';
  const rr = await fetch(`https://sourcelibrary.org/api/admin/revalidate-book/${id}`, { method: 'POST', headers: { 'x-revalidate-secret': secret } }).catch((e) => ({ ok: false, status: e.message }));
  return rr.ok ? 'ok' : `failed (${rr.status})`;
}
const COVER_FIELDS = ['thumbnail', 'thumbnail_blob', 'thumbnail_source', 'image_display', 'image_thumb', 'image_card', 'cover_page', 'cover_selected_at'];

async function verifyBook(id) {
  const book = await db.collection('books').findOne({ id }, { projection: BOOK_PROJECTION });
  const pages = await db.collection('pages').find({ book_id: id }, { projection: { ...IMAGE_SET_PAGE_PROJECTION, hidden: 1, page_type: 1, thumbnail: 1 } }).sort({ page_number: 1 }).toArray();
  // A sample that matches both its own leaf and the next casts no vote (tiesAbstain); a check that could fetch no
  // sample at all is tried once more, 30 s later, before it counts against the book.
  let v = await imageSetVerdict(pages, null, { hashUrl: gateHash, tiesAbstain: true });
  if (!stopReason && checkDecidedNothing(v)) {
    await new Promise((r) => setTimeout(r, 30_000));
    v = await imageSetVerdict(pages, null, { hashUrl: gateHash, tiesAbstain: true });
  }
  if (!stopReason && v.verdict === 'stopped') stopReason = 'e-rara stop latched during the check';
  const problems = [];
  if (v.verdict !== 'aligned') problems.push(`gate without the stamp says ${v.verdict} ${JSON.stringify(v.writers.erara_pdf?.votes ?? null)}`);
  if (fetchErara.restricted()) problems.push(fetchErara.restricted());
  const r1p = row1Problem(pages[0]);
  if (r1p) problems.push(r1p);
  // The rows must name what the relabel set (read from its event, not from the stamp).
  const [ev] = await db.collection('book_events').find({ book_id: id, type: { $in: [RELABEL_EVENT, RELABEL_UNDO_EVENT] } }).sort({ at: -1 }).limit(1).toArray();
  if (ev?.type !== RELABEL_EVENT || ev.status !== 'applied') problems.push('no applied relabel on record');
  else {
    const byId = new Map(pages.map((p) => [String(p._id), p]));
    const off = ev.details.rows.filter((r) => LABEL_FIELDS.some((k) => (byId.get(String(r._id))?.[k] ?? null) !== r.after[k]));
    if (off.length) problems.push(`${off.length} row(s) do not carry the relabelled source link (first: row ${off[0].page_number})`);
    const added = byId.get(String(ev.details.new_row._id));
    if (!added || added.page_number !== ev.details.new_row.page_number || canvasId(added.photo_original) !== ev.details.new_row.canvas) problems.push('the last leaf\'s row is missing or names another canvas');
  }
  if ((book?.pages_count ?? 0) !== pages.length) problems.push(`pages_count ${book?.pages_count} vs ${pages.length} rows`);
  const lane = imageSetLaneStep({ shiftProne: true, book });
  if (lane !== 'read') problems.push(`the first-read lane would ${lane}`);
  return { ok: problems.length === 0, verdict: v.verdict, votes: v.writers.erara_pdf?.votes ?? null, lane, problems };
}

// ── --verify ────────────────────────────────────────────────────────────────────────────────────────────────────────
if (VERIFY) {
  let bad = 0;
  for (const id of ids) {
    fetchErara.resetBook();
    const r = await verifyBook(id);
    if (stopReason) { row({ book_id: id, outcome: 'verify_stopped', why: stopReason }); break; }
    if (!r.ok) bad++;
    row({ book_id: id, outcome: r.ok ? 'verified' : 'NOT_VERIFIED', why: r.problems.join('; ') || undefined, verdict: r.verdict, votes: r.votes, lane: r.lane });
    if (stopReason) break;
  }
  await client.close();
  console.log(stopReason ? `STOPPED: ${stopReason}` : bad ? `${bad} of ${ids.length} NOT verified` : `all ${ids.length} verified`);
  process.exit(bad || stopReason ? 3 : 0);
}

// ── --undo (and the apply's undo of a book that fails its check) ─────────────────────────────────────────────────────
/** Undo the book's latest applied relabel. Returns { refused } or { rows_restored, new_row_deleted, rerender }. */
async function undoBook(id, reason) {
  const [ev] = await db.collection('book_events').find({ book_id: id, type: { $in: [RELABEL_EVENT, RELABEL_UNDO_EVENT] } }).sort({ at: -1 }).limit(1).toArray();
  const pages = await db.collection('pages').find({ book_id: id }, { projection: PAGE_PROJECTION }).toArray();
  const why = undoRefusal(ev, pages);
  if (why) return { refused: why };
  const ops = ev.details.rows.map((r) => ({ updateOne: { filter: { _id: r._id, ...Object.fromEntries(LABEL_FIELDS.map((k) => [k, r.after[k]])) }, update: restoreUpdate(r.before) } }));
  const w = await db.collection('pages').bulkWrite(ops, { ordered: true });
  const added = pages.find((p) => String(p._id) === String(ev.details.new_row._id));
  // The one page this repair created, unread (undoRefusal checked): its images stay in R2 under book-scoped keys.
  // Unread, so it should hold no vector; withdraw anyway, in case an embed ran on an empty page.
  if (added) {
    await db.collection('pages').deleteOne({ _id: added._id, 'ocr.data': { $in: [null, ''] } });
    await withdrawPageVectors([added.id], { reason: 'removed', writer: RELABEL_METHOD });
  }
  const bu = undoBookUpdate(ev.details, { coverFields: COVER_FIELDS });
  await db.collection('books').updateOne({ id }, bu.update);
  await db.collection('books').updateOne({ id, ...bu.cleanup.filter }, bu.cleanup.update);   // no empty archive_metadata left behind
  await recountBook(db, id, { reason: `${RELABEL_METHOD} undo` });
  await db.collection('book_events').insertOne({ book_id: id, type: RELABEL_UNDO_EVENT, at: new Date(), source: RELABEL_METHOD, details: { issue: RELABEL_ISSUE, undoes: ev._id, rows_restored: w.modifiedCount, new_row_deleted: !!added, ...(reason ? { reason } : {}) } });
  const rr = await rerender(id);   // the book page shows the restored count and first leaf (trial gap 1)
  return { rows_restored: w.modifiedCount, new_row_deleted: !!added, rerender: rr };
}
if (UNDO) {
  const id = ids[0];
  const u = await undoBook(id);
  row(u.refused ? { book_id: id, outcome: 'undo_refused', why: u.refused } : { book_id: id, outcome: 'undone', ...u });
  await client.close();
  process.exit(u.refused ? 3 : 0);
}
function restoreUpdate(before) {
  const set = {}, unset = {};
  for (const k of [...LABEL_FIELDS, 'page_type', 'hidden']) (before[k] == null ? (unset[k] = '') : (set[k] = before[k]));
  return { $set: { ...set, updated_at: new Date() }, ...(Object.keys(unset).length ? { $unset: unset } : {}) };
}

// ── plan / apply ────────────────────────────────────────────────────────────────────────────────────────────────────
let s3 = null;
const uploadToR2 = async (key, body, contentType = 'image/jpeg') => {
  await s3.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key, Body: body, ContentType: contentType }));
  return `${R2_PUBLIC_URL}/${key}`;
};
if (APPLY) {
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']) if (!process.env[k]) die(`[REFUSE] ${k} is not set`);
  s3 = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
}

let n = 0, failed = false;
const tried = [];   // one entry a book this run tried to write: true when it failed (undone, or erred before a write)
let ceilingWhy = null;
const countTried = (bad) => { tried.push(bad); ceilingWhy = failCeilingReached(tried, ceiling); };
for (const id of ids) {
  if (n >= LIMIT || stopReason || ceilingWhy) break;
  n++;
  let wrote = false;   // set once a page row of this book has been written
  fetchErara.resetBook();
  try {
    const { book, pages, events } = await load(id);
    const refusal = relabelRefusal({ book, pages, events });
    if (refusal) { row({ book_id: id, outcome: 'skipped', why: refusal }); continue; }
    const plan = relabelPlan({ book, pages });
    const summary = { title: (book.title || '').slice(0, 70), visible: book.visible === true, hold: book.pipeline_auto?.hold?.reason ?? null, fingerprint: plan.fingerprint, ...plan.counts, cover: plan.cover, new_row_canvas: plan.newRow.canvas };
    if (!OFFLINE) {
      const manifestUrl = book.image_source?.iiif_manifest || book.image_source?.source_url;
      const manifest = await (await fetchErara(manifestUrl)).json();
      const m = manifestRefusal(plan, manifestCanvasIds(manifest));
      if (m) { row({ book_id: id, outcome: 'skipped', why: `manifest: ${m}` }); continue; }
      const gate = await imageSetVerdict(pages, null, { hashUrl: gateHash });
      if (!stopReason && gate.verdict === 'stopped') stopReason = 'e-rara stop latched during the image-set check';
      if (stopReason) break;
      if (fetchErara.restricted()) { row({ book_id: id, outcome: 'restricted_403', why: fetchErara.restricted() }); continue; }
      const votes = gate.writers.erara_pdf?.votes;
      if (gate.verdict !== 'shifted' || !votes || votes.shift !== votes.checked || votes.checked < 3) { row({ book_id: id, outcome: 'skipped', why: `image set is ${gate.verdict} (${JSON.stringify(votes ?? null)}), not shifted on every sampled page` }); continue; }
      summary.votes = votes;
    }
    if (!APPLY) { row({ book_id: id, outcome: 'planned', ...summary }); continue; }

    if (expected.get(id) !== plan.fingerprint) { row({ book_id: id, outcome: 'skipped', why: expected.has(id) ? `state changed since the dry run (${expected.get(id)} → ${plan.fingerprint})` : 'not in the dry run' }); continue; }
    const now = new Date();
    const r1 = pages[0], r2 = pages[1];
    const newId = new ObjectId();
    const coverSet = plan.cover ? buildCoverUpdate({ ...r2 }, { source: book.thumbnail_source ?? RELABEL_METHOD, method: RELABEL_METHOD, actor: 'script', detail: `the cover was e-rara's PDF cover sheet (row 1); the book's first leaf is row 2 (v3#${RELABEL_ISSUE})` }) : null;
    // The last leaf is fetched into memory before anything is recorded: a timeout or a refusal here leaves no trace.
    const buf = Buffer.from(await (await fetchErara(plan.newRow.source_full, { timeout: 120_000 })).arrayBuffer());
    // a. the undo record, before anything moves
    const { insertedId: eventId } = await db.collection('book_events').insertOne({
      book_id: id, type: RELABEL_EVENT, at: now, source: RELABEL_METHOD, status: 'started',
      details: {
        issue: RELABEL_ISSUE, fingerprint: plan.fingerprint, votes: summary.votes, counts: plan.counts,
        rows: plan.rows, new_row: { _id: newId, page_number: plan.newRow.page_number, canvas: plan.newRow.canvas },
        book_before: plan.book.before, cover: plan.cover,
        cover_before: plan.cover ? { ...Object.fromEntries(COVER_FIELDS.map((k) => [k, book[k] ?? null])), field_provenance_thumbnail: book.field_provenance?.thumbnail ?? null } : null,
      },
    });
    // b. the last leaf, from its own canvas. No row has been written yet: a failed upload abandons the relabel, and an
    //    abandoned relabel does not block a later plan (RELABEL_INERT_STATUSES).
    let urls;
    try {
      await preserveObjectVersion(s3, process.env.R2_BUCKET_NAME, `archived/${id}/${plan.newRow.page_number}.jpg`);
      urls = await uploadPageVariants(buf, id, plan.newRow.page_number, uploadToR2);
    } catch (e) {
      await db.collection('book_events').updateOne({ _id: eventId }, { $set: { status: 'abandoned', abandoned_at: new Date(), abandoned_why: String(e.message).slice(0, 200) } });
      throw e;
    }
    // c. the labels, compare-and-set
    const ops = plan.rows.map((r) => ({ updateOne: {
      filter: { _id: r._id, page_number: r.page_number, ...Object.fromEntries(LABEL_FIELDS.map((k) => [k, r.before[k]])) },
      update: { $set: { ...r.after, updated_at: now } },
    } }));
    wrote = true;
    const w = await db.collection('pages').bulkWrite(ops, { ordered: true });
    if (w.matchedCount !== plan.rows.length) {
      // A row changed between the read and the write: put back every row this run set, and stop.
      await db.collection('pages').bulkWrite(plan.rows.map((r) => ({ updateOne: { filter: { _id: r._id, ...Object.fromEntries(LABEL_FIELDS.map((k) => [k, r.after[k]])) }, update: restoreUpdate(r.before) } })));
      await db.collection('book_events').updateOne({ _id: eventId }, { $set: { status: 'rolled_back', rolled_back_at: new Date() } });
      row({ book_id: id, outcome: 'STOPPED', why: `${plan.rows.length - w.matchedCount} row(s) changed during the write; rolled back` });
      failed = true; break;
    }
    // d. the new row, the book
    await db.collection('pages').insertOne({
      _id: newId, id: newId.toHexString(), book_id: id, page_number: plan.newRow.page_number, created_at: now, updated_at: now,
      photo: plan.newRow.photo, photo_original: plan.newRow.photo_original, thumbnail: plan.newRow.thumbnail,
      archived_photo: urls.archived, display_photo: urls.display, thumbnail_blob: urls.thumb,
      // Fetched at /full/full/, so the stored master IS e-rara's native size.
      ...dimensionFields({ width: urls.width, height: urls.height }, { nativeWidth: urls.width, nativeHeight: urls.height }),
      archive_metadata: { archived_at: now, source: RELABEL_NEW_ROW_SOURCE, source_url: plan.newRow.source_full, bytes: buf.length, full_res: true },
    });
    await db.collection('books').updateOne({ id }, { $set: {
      'archive_metadata.jp2_offset_repaired': true, 'archive_metadata.jp2_offset_post_verdict': 'aligned', 'archive_metadata.jp2_offset_method': RELABEL_METHOD,
      ...(coverSet ?? {}), updated_at: now,
    } });
    const rc = await recountBook(db, id, { reason: RELABEL_METHOD });
    if (rc.after?.pages_count !== plan.book.after.pages_count) row({ book_id: id, outcome: 'warning', why: `recount says ${rc.after?.pages_count} pages, the plan ${plan.book.after.pages_count}` });
    await db.collection('book_events').updateOne({ _id: eventId }, { $set: { status: 'applied', applied_at: new Date() } });
    // e. re-render, verify
    const rerendered = await rerender(id);
    await new Promise((r) => setTimeout(r, 5_000));
    const v = await verifyBook(id);
    // A stop during this book's own check: the book IS applied (event `applied`), only its check was cut short.
    if (stopReason) { row({ book_id: id, outcome: 'relabelled_unverified', why: `applied; the check stopped: ${stopReason}`, ...summary, event_id: String(eventId), sheet_row_id: String(r1._id), rerender: rerendered }); break; }
    const done = { ...summary, event_id: String(eventId), sheet_row_id: String(r1._id), rerender: rerendered, verdict: v.verdict, votes_after: v.votes };
    if (v.ok) { row({ book_id: id, outcome: 'relabelled', ...done }); countTried(false); continue; }
    // The check failed: put the book back as readers had it, say why, and go on (the ceiling decides when to stop).
    const u = await undoBook(id, `the check after the write failed: ${v.problems.join('; ')}`);
    const step = afterFailedCheck(v.problems, u);
    row({ book_id: id, outcome: step.outcome, why: step.why, ...done, ...(u.refused ? {} : { undo: u }) });
    if (step.stop) { failed = true; break; }
    countTried(true);
  } catch (e) {
    if (e instanceof EraraStop) { stopReason = e.message; break; }
    if (e instanceof EraraRestricted && !wrote) { row({ book_id: id, outcome: 'restricted_403', why: e.message }); continue; }
    row({ book_id: id, outcome: 'error', why: `${wrote ? 'after rows were written: ' : ''}${String(e.message).slice(0, 200)}` });
    if (APPLY && wrote) { failed = true; break; }   // a half-written book: stop and look
    if (APPLY) countTried(true);
  }
}
if (ceilingWhy) row({ book_id: null, outcome: 'CEILING', why: ceilingWhy });
await client.close();
const nBad = tried.filter(Boolean).length;
console.log(`${stopReason ? `STOPPED: ${stopReason}. ` : ''}${ceilingWhy ? `STOPPED at the ceiling: ${ceilingWhy}. ` : ''}${n} book(s); ${APPLY ? `tried to write ${tried.length}, failed ${nBad}; ` : ''}e-rara requests: ${eraraRequests}`);
process.exit(failed || stopReason || ceilingWhy ? 3 : 0);
