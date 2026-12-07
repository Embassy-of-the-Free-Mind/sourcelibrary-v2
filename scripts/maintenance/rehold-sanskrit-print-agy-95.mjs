#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/hold-pipeline-books.mjs — holds and releases, but moving a book from one hold to
// another means a release then a hold, and between the two the book is unheld and a paid lane can enrol it. This moves
// the hold in one conditional update. scripts/lib/pipeline-hold.mjs holdBook() leaves a book held for another reason alone.
/**
 * Queue the printed Sanskrit books of v3 #95 for agy first reads (Derek, Decision Deck 2026-11-21: no to publishing
 * Surya 2 text; the printed Sanskrit books queue for agy reading when quota allows, .claude/docs/routing.md: an
 * untested cell gets agy).
 *
 * Moves every book held `sanskrit-print-surya-lane` whose `language` is Sanskrit to the CLI OCR hold
 * (`ocr-flash-cli-7075`, CLI_FLASH_OCR_HOLD). Main's cli-ocr-lane.mjs drains that hold every 2 h with Gemini 3.8 Flash
 * low through agy on the subscription, stops on the first quota reply, and releases a book once nothing is unread.
 * Books stay hidden: a release restores the pipeline status, never `visible`.
 *
 * Books whose `language` is not Sanskrit (English, Persian, German, Tamil, Arabic … catalogued beside Sanskrit) stay on
 * the Surya hold for a by-language decision; that hold is never released to Surya (the route is OFF).
 *
 * Each move: one conditional updateOne (filter on the old reason, so a book re-held by someone else is skipped), one
 * book_events row (pipeline_hold, with the old hold), and one sweep_log row per book. --revert puts the old hold back on
 * books this script moved that are still on the CLI hold and still have no OCR.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/rehold-sanskrit-print-agy-95.mjs          # dry run
 *   ... --apply
 *   ... --revert [--apply]
 */
import { MongoClient } from 'mongodb';
import { makeHoldMarker, HOLD_EVENT, HOLD_STATUS } from '../lib/pipeline-hold.mjs';
import { CLI_FLASH_OCR_HOLD, ocrLaneForBook } from '../lib/ocr-routing.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

export const SWEEP = 'rehold-sanskrit-print-agy-95';
export const FROM_REASON = 'sanskrit-print-surya-lane';
const APPLY = process.argv.includes('--apply');
const REVERT = process.argv.includes('--revert');

const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
const db = client.db('bookstore');
const B = db.collection('books');
const now = new Date();
let moved = 0, skipped = 0;
const sweepRows = [];

if (!REVERT) {
  const books = await B.find({ 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': FROM_REASON, language: 'Sanskrit' },
    { projection: { id: 1, title: 1, language: 1, visible: 1, pages_count: 1, pages_ocr: 1, needs_splitting: 1, 'pipeline_auto.hold': 1 } }).toArray();
  const lanes = {};
  for (const b of books) { const l = ocrLaneForBook(b); const k = `${l.channel}:${l.model}`; lanes[k] = (lanes[k] || 0) + 1; }
  const pages = books.reduce((s, b) => s + (b.pages_count || 0), 0);
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'}: ${books.length} Sanskrit books held ${FROM_REASON} (${books.filter((b) => b.visible).length} visible, ${pages.toLocaleString()} pages, ${books.filter((b) => b.pages_ocr > 0).length} with any OCR, ${books.filter((b) => b.needs_splitting).length} spreads)`);
  console.log(`  route each would get: ${JSON.stringify(lanes)}`);
  if (Object.keys(lanes).some((k) => !k.startsWith('cli:'))) { console.error('a book would route to the API channel: refusing (the CLI lane would release it into the paid pipeline)'); process.exit(2); }
  if (APPLY) {
    for (const b of books) {
      const marker = makeHoldMarker(CLI_FLASH_OCR_HOLD, { from: b.pipeline_auto.hold.held_from_status ?? null, now });
      marker.detail = { moved_from: b.pipeline_auto.hold, by: SWEEP, issue: 95 };
      const r = await B.updateOne({ id: b.id, 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': FROM_REASON },
        { $set: { 'pipeline_auto.hold': marker, updated_at: now } });
      if (!r.modifiedCount) { skipped++; continue; }
      moved++;
      await db.collection('book_events').insertOne({ book_id: b.id, type: HOLD_EVENT, at: now, source: SWEEP,
        details: { reason: CLI_FLASH_OCR_HOLD.reason, issue: CLI_FLASH_OCR_HOLD.issue, moved_from_reason: FROM_REASON, release: marker.release, release_when: marker.release_when } });
      sweepRows.push({ sweep: SWEEP, book_id: b.id, action: 'hold-moved', detail: { from: FROM_REASON, to: CLI_FLASH_OCR_HOLD.reason } });
    }
  }
} else {
  const books = await B.find({ 'pipeline_auto.status': HOLD_STATUS, 'pipeline_auto.hold.reason': CLI_FLASH_OCR_HOLD.reason, 'pipeline_auto.hold.detail.by': SWEEP },
    { projection: { id: 1, pages_ocr: 1, 'pipeline_auto.hold': 1 } }).toArray();
  const ok = books.filter((b) => !(b.pages_ocr > 0));
  console.log(`${APPLY ? 'REVERT' : 'REVERT DRY RUN'}: ${books.length} books this sweep moved are still on ${CLI_FLASH_OCR_HOLD.reason}; ${ok.length} still have no OCR and would go back`);
  if (APPLY) {
    for (const b of ok) {
      const r = await B.updateOne({ id: b.id, 'pipeline_auto.hold.reason': CLI_FLASH_OCR_HOLD.reason, 'pipeline_auto.hold.detail.by': SWEEP },
        { $set: { 'pipeline_auto.hold': b.pipeline_auto.hold.detail.moved_from, updated_at: now } });
      if (!r.modifiedCount) { skipped++; continue; }
      moved++;
      await db.collection('book_events').insertOne({ book_id: b.id, type: HOLD_EVENT, at: now, source: `${SWEEP}-revert`, details: { reason: FROM_REASON, issue: 95 } });
      sweepRows.push({ sweep: SWEEP, book_id: b.id, action: 'hold-move-reverted', detail: { to: FROM_REASON } });
    }
  }
}
if (sweepRows.length) await recordSweepActions(db, sweepRows);
if (APPLY) console.log(`moved ${moved}, skipped ${skipped} (re-held by someone else since the read)`);
await client.close();
