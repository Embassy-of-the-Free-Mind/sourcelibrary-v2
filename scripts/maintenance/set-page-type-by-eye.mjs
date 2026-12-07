#!/usr/bin/env node
/**
 * Set a page's type and whether readers see it, for pages someone has looked at, and undo it (v3#1203).
 *
 * For the leaves an older tagger hid as scanner pages that are the book's own pages (title pages, broadsides, bindings),
 * and for the odd scanner sheet a signature cannot read (a colour target, an unread notice). The page's text and English
 * are not touched. Each write is conditional on the page still having the type and hidden flag it was read with, its
 * earlier values go to sweep_log, and the book's counters are recounted.
 *
 * PRIOR ART: scripts/lib/scanner-notice.mjs markScannerNotices / undoScannerMarks — the same conditional write and undo,
 * but it only hides, and only on a text signature or an unread page. scripts/maintenance/set-blank-leaves-by-eye.mjs —
 * rewrites the OCR and translation of a blank leaf; here no text changes. scripts/maintenance/backfill-digitizer-pages.mjs —
 * hides by model tag with no record to undo from.
 *
 *   node --env-file=.env.production.local scripts/maintenance/set-page-type-by-eye.mjs --list=/path/list.jsonl --issue=1203 [--apply]
 *   ... --undo --issue=1203 [--book=ID]
 *
 * list.jsonl, one row per page: {"book":"<id>","page":5,"type":"title-page","hidden":false,"note":"what the image shows"}
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { recountBook } from '../lib/page-counts.mjs';
import { VALID_PAGE_TYPES } from '../lib/ocr-result-parse.mjs';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? null;
const has = (name) => process.argv.includes(`--${name}`);
const APPLY = has('apply');
const ISSUE = arg('issue');
const BOOK = arg('book');
if (!ISSUE) { console.error('--issue=N is required'); process.exit(2); }
const SWEEP = `set-page-type-by-eye-${ISSUE}`;
const METHOD = SWEEP;

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 30000 });
await client.connect();
const db = client.db('bookstore');
const pages = db.collection('pages');

try {
  if (has('undo')) {
    const rows = await db.collection('sweep_log').find({ sweep: SWEEP, action: 'page-set', ...(BOOK ? { book_id: BOOK } : {}) })
      .sort({ _id: -1 }).toArray(); // newest first, so a page written twice ends at its first prior
    const touched = new Set();
    let restored = 0;
    for (const row of rows) {
      const { page_id: id, prior = {}, set = {} } = row.detail ?? {};
      const $set = { updated_at: new Date() };
      const $unset = {};
      const put = (field, value) => { if (value === null || value === undefined) $unset[field] = ''; else $set[field] = value; };
      put('page_type', prior.page_type);
      put('hidden', prior.hidden);
      put('field_provenance.page_type', prior.provenance);
      // Only a page that still carries this script's write is put back; a later writer wins.
      const res = await pages.updateOne(
        { id, book_id: row.book_id, page_type: set.page_type, 'field_provenance.page_type.method': METHOD },
        { $set, ...(Object.keys($unset).length ? { $unset } : {}) },
      );
      if (res.modifiedCount) { restored++; touched.add(row.book_id); }
    }
    for (const id of touched) await recountBook(db, id, { reason: `${SWEEP}-undo` });
    console.log(JSON.stringify({ undo: true, rows: rows.length, restored, books: touched.size }));
  } else {
    const LIST = arg('list');
    if (!LIST) { console.error('--list=path.jsonl is required'); process.exit(2); }
    const list = fs.readFileSync(LIST, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    for (const r of list) {
      if (!r.book || !Number.isInteger(r.page) || typeof r.hidden !== 'boolean' || !r.note) throw new Error(`bad row: ${JSON.stringify(r)}`);
      if (!VALID_PAGE_TYPES.has(r.type)) throw new Error(`not a page type: ${r.type}`);
    }
    const now = new Date();
    const out = [];
    const touched = new Set();
    for (const r of list) {
      const p = await pages.findOne({ book_id: r.book, page_number: r.page },
        { projection: { _id: 0, id: 1, page_type: 1, hidden: 1, 'field_provenance.page_type': 1 } });
      const rec = { book: r.book, page: r.page, from: p ? { page_type: p.page_type ?? null, hidden: p.hidden ?? null } : null, to: { page_type: r.type, hidden: r.hidden } };
      if (!p) { out.push({ ...rec, action: 'missing' }); continue; }
      if ((p.page_type ?? null) === r.type && (p.hidden === true) === r.hidden) { out.push({ ...rec, action: 'already' }); continue; }
      if (!APPLY) { out.push({ ...rec, action: 'dry' }); continue; }
      const prior = { page_type: p.page_type ?? null, hidden: p.hidden ?? null, provenance: p.field_provenance?.page_type ?? null };
      const res = await pages.updateOne(
        { id: p.id, book_id: r.book, page_type: p.page_type ?? null, hidden: p.hidden ?? null },
        { $set: {
          page_type: r.type, hidden: r.hidden, updated_at: now,
          'field_provenance.page_type': { source: 'pipeline', method: METHOD, confidence: 1, date: now, detail: `by eye: ${r.note}` },
        } },
      );
      if (res.modifiedCount !== 1) { out.push({ ...rec, action: 'lost' }); continue; }
      await recordSweepAction(db, { sweep: SWEEP, book_id: r.book, action: 'page-set', detail: {
        page_id: p.id, page: r.page, prior, set: { page_type: r.type, hidden: r.hidden }, by_eye: true, note: r.note, issue: `v3#${ISSUE}`,
      } });
      touched.add(r.book);
      out.push({ ...rec, action: 'written' });
    }
    for (const id of touched) await recountBook(db, id, { reason: SWEEP });
    for (const o of out) console.log(JSON.stringify(o));
    const tally = out.reduce((t, o) => ({ ...t, [o.action]: (t[o.action] ?? 0) + 1 }), {});
    console.log(JSON.stringify({ apply: APPLY, rows: list.length, ...tally, books: touched.size }));
  }
} finally {
  await client.close();
}
