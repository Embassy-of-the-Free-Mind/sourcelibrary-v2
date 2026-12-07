#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/build.mjs builds notes-step requests for the #6545 132 from the #7499 bench's
// kept requests; the #1417 reference pages are not in that bench, so this builds the same request shape (lib.mjs
// notesRequestV2 + the v3/v5 header) from Mongo for those 37 pages. The English is pages.json's snapshot, so every
// anchor lands in the text the reference notes anchor in.
/**
 * #1433 step 2: requests and the inline arm for the 37 #1417 reference pages. Reads Mongo, writes scratch only.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/notes-v5-1433/build-ref.mjs [--force]
 *
 * Out ($W = $NOTES_W or $JOB_SCRATCH/w):
 *   ref/inputs.jsonl     per page: slug, uid, source language and work, ocr, english (pages.json), prev notes, md5s,
 *                        the stored translation's prompt version, and arm (a): the inline notes of the stored read
 *   req/ref-v3.jsonl     one CLI request per page, notes-step/v3 (run-arm.mjs input)
 * The inline notes come from the page_annotations doc the backfill parsed from the stored read whose data_hash is the
 * snapshot's translation_content_hash (so a later hand fix, kircher1671-50's Lincei note, does not leak in); if there
 * is no such doc, from translation.data when its content_hash is the snapshot's, or the page_revisions copy that has it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { previousNotes, notesRequestV2, inlineNotes, md5, NOTES_STEP_V2, NOTES_STEP_V3 } from '../notes-step-7965/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const ARM = arg('arm', 'v3');
const { pages } = JSON.parse(fs.readFileSync(path.join(HERE, '../reference-notes-1417/pages.json'), 'utf8'));
fs.mkdirSync(path.join(W, 'ref'), { recursive: true });
fs.mkdirSync(path.join(W, 'req'), { recursive: true });

const header = async (arm) => { if (arm !== 'v3') throw new Error('build-ref builds v3 only; later arms swap the header of req/ref-v3.jsonl'); return NOTES_STEP_V3; };

const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const db = c.db('bookstore');
const rows = [];
try {
  for (const p of pages) {
    const doc = await db.collection('pages').findOne({ id: p.page_id }, { projection: { id: 1, book_id: 1, page_number: 1, ocr: 1, translation: 1 } });
    const book = await db.collection('books').findOne({ id: p.book_id }, { projection: { title: 1, display_title: 1, author: 1, year: 1, published: 1, language: 1 } });
    const prev = await db.collection('pages').findOne({ book_id: p.book_id, page_number: p.page_number - 1 }, { projection: { translation: 1 } });
    const parts = [];
    if (book?.display_title || book?.title) parts.push(`Title: ${book.display_title || book.title}`);
    if (book?.author) parts.push(`Author: ${book.author}`);
    if (book?.year || book?.published) parts.push(`Date: ${book.year || book.published}`);
    // Inline arm (a): the backfill's layer doc (source inline-v<prompt version>) for the snapshot's read, else the stored read if it is that read.
    const layer = await db.collection('page_annotations').findOne({ page_id: p.page_id, source: /^inline-/, data_hash: p.translation_content_hash }, { sort: { created_at: -1 } });
    let inline = null, inlineFrom = null;
    if (layer?.annotations?.length) {
      inline = layer.annotations.filter((a) => a.kind === 'commentary' && ['note', 'definition', 'original'].includes(a.type) && !a.malformed && String(a.body ?? '').trim()).map((a) => ({ type: a.type, anchor: a.exact || a.anchor?.exact || '', body: String(a.body).trim() }));
      inlineFrom = 'page_annotations';
    } else {
      // the stored read, or (rewritten since the snapshot: #1435 applies the reference corrections) its page_revisions copy
      const rev = doc?.translation?.content_hash === p.translation_content_hash ? null
        : await db.collection('page_revisions').findOne({ page_id: p.page_id, field: 'translation', content_hash: p.translation_content_hash }, { sort: { created_at: -1 } });
      const data = doc?.translation?.content_hash === p.translation_content_hash ? doc.translation.data : rev?.data;
      if (data) {
        inline = inlineNotes(data).notes.map((a) => ({ type: a.type, anchor: a.anchor?.exact || '', body: String(a.body).trim() }));
        inlineFrom = rev ? 'page_revisions' : 'translation.data';
      }
    }
    if (!inline) console.log(`no inline notes for the snapshot read: ${p.slug}`);
    rows.push({
      slug: p.slug, uid: p.page_id, book_id: p.book_id, page_number: p.page_number, stratum: p.stratum,
      sourceLanguage: book?.language || p.language || '', sourceWork: parts.join(' | '),
      ocr: doc?.ocr?.data || '', english: p.english, prev: previousNotes(prev?.translation?.data || ''),
      stored_prompt_version: doc?.translation?.prompt_version ?? null, stored_hash_now: doc?.translation?.content_hash ?? null,
      inline, inline_from: inlineFrom,
    });
  }
} finally { await c.close(); }

// Frozen once built: the pages' OCR and English are being corrected in place (#1435), and every arm must see the same
// inputs. A later arm is built from req/ref-v3.jsonl by a header swap (build-v5.mjs), never from Mongo again.
for (const f of [path.join(W, 'ref', 'inputs.jsonl'), path.join(W, 'req', `ref-${ARM}.jsonl`)]) {
  if (fs.existsSync(f) && !process.argv.includes('--force')) { console.error(`refusing to overwrite ${f} (frozen inputs; --force to rebuild)`); process.exit(1); }
}
const H = await header(ARM);
const reqs = [];
for (const r of rows) {
  if (!r.ocr) { console.log(`NO OCR ${r.slug}`); continue; }
  const v2 = notesRequestV2({ ocr: r.ocr, translation: r.english, prevNotes: r.prev, sourceLanguage: r.sourceLanguage, sourceWork: r.sourceWork, cli: true });
  if (!v2.startsWith(NOTES_STEP_V2)) throw new Error('v2 request does not start with NOTES_STEP_V2');
  const prompt = H + v2.slice(NOTES_STEP_V2.length);
  reqs.push({ uid: r.uid, slug: r.slug, lang: r.sourceLanguage, group: r.stratum, prompt, prompt_hash: md5(prompt), translation_md5: md5(r.english), header_md5: md5(H) });
}
fs.writeFileSync(path.join(W, 'ref', 'inputs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(W, 'req', `ref-${ARM}.jsonl`), reqs.map((r) => JSON.stringify(r)).join('\n') + '\n');
const pv = {}; for (const r of rows) pv[r.stored_prompt_version] = (pv[r.stored_prompt_version] || 0) + 1;
console.log(`ref ${ARM}: ${reqs.length} requests; header md5 ${md5(H)}; stored prompt versions ${JSON.stringify(pv)}`);
console.log(`inline arm: ${rows.filter((r) => r.inline_from === 'page_annotations').length} from layer, ${rows.filter((r) => r.inline_from === 'translation.data').length} from data, ${rows.filter((r) => !r.inline).length} none (${rows.filter((r) => !r.inline).map((r) => r.slug).join(', ')}); ${rows.reduce((s, r) => s + (r.inline?.length || 0), 0)} notes`);
console.log(`prev notes: ${rows.filter((r) => r.prev.length).length} of ${rows.length} pages carry some; hash moved since snapshot: ${rows.filter((r) => r.stored_hash_now !== pages.find((p) => p.slug === r.slug).translation_content_hash).map((r) => r.slug).join(', ') || 'none'}`);
