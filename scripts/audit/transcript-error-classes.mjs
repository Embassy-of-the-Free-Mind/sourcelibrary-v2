#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/ocr-garble-corpus.mjs (a whole-page garble score, not these three named errors);
 * scripts/audit/dropped-line-candidates.mjs (a dropped LINE between two reads, not a lost initial); the one-off count
 * of 2026-11-26 (#1188 comment) that this script makes standing. Rules: scripts/lib/transcript-error-classes.mjs.
 *
 * transcript-error-classes.mjs — check English books for the three transcription errors of #1188, read-only:
 *   long s read as f ("reafon"), a lost drop-cap initial ("HE use"), a column clipped by the scan edge.
 *
 *   node --env-file=.env.production.local scripts/audit/transcript-error-classes.mjs --book=<id>[,<id>…]
 *        a new import, or a book just OCR'd: per-class pages, with the first tokens found. Exit 1 if any page of a
 *        long-s-era book has a deterministic long-s token or a lost initial (--fail-on=longs,dropcap,clipped sets the
 *        classes), so an import script can gate on it. The clipped column is reported but does not fail by default: on
 *        the 2026-11-26 sample 7 of 9 flagged pages were verse, Latin, errata or manuscripts, not a clipped scan
 *        (scripts/eval/experiments/2026-11-26-english-longs-1188.md).
 *   node --env-file=.env.production.local scripts/audit/transcript-error-classes.mjs --all [--limit=N] [--out=FILE.json]
 *        every live English book (visible, pages_count > 0): counts per class by OCR model. Slow (one find per book).
 *
 * Files nothing and writes nothing to Mongo: it reports. The long-s repair is scripts/maintenance/english-longs-
 * repair.mjs; a lost initial or a clipped column goes to an image re-read (cli-ocr.mjs).
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { transcriptErrorClasses } from '../lib/transcript-error-classes.mjs';
import { inLongsEra, isEnglishBook } from '../lib/english-longs.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const ALL = process.argv.includes('--all');
const IDS = (arg('book') || '').split(',').filter(Boolean);
const FAIL_ON = new Set((arg('fail-on') || 'longs,dropcap').split(','));
if (!ALL && !IDS.length) { console.error('usage: --book=<id>[,…] | --all [--limit=N] [--out=FILE]'); process.exit(2); }

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await client.connect();
const db = client.db('bookstore');
const proj = { id: 1, title: 1, language: 1, published: 1, year: 1 };
const books = ALL
  ? (await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, language: { $regex: /^(en|eng|english)$/i } }, { projection: proj }).maxTimeMS(60000).toArray()).slice(0, Number(arg('limit')) || Infinity)
  : await db.collection('books').find({ $or: [{ id: { $in: IDS } }, { _id: { $in: IDS } }] }, { projection: proj }).maxTimeMS(60000).toArray();

const total = { books: 0, pages: 0, longs: { pages: 0, books: 0, tokens: 0, amb_tokens: 0 }, dropcap: { pages: 0, books: 0 }, clipped: { pages: 0, books: 0 }, by_model: {} };
const perBook = [];
let failed = false;
for (const b of books) {
  const id = String(b.id ?? b._id);
  const era = inLongsEra(b);
  const pages = await db.collection('pages').find({ book_id: id }, { projection: { id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1 } }).maxTimeMS(60000).toArray();
  const rec = { id, title: b.title, english: isEnglishBook(b), longs_era: era, pages: 0, longs: [], dropcap: [], clipped: [] };
  for (const p of pages) {
    const d = p.ocr?.data; if (typeof d !== 'string' || d.length < 40) continue;
    rec.pages++;
    const c = transcriptErrorClasses(d);
    const model = p.ocr.model || 'unknown';
    const bm = (total.by_model[model] ??= { pages: 0, longs: 0, dropcap: 0, clipped: 0 }); bm.pages++;
    if (era && c.longs.det.length) { rec.longs.push({ page: p.page_number, det: c.longs.det.length, amb: c.longs.amb.length, e: c.longs.det.slice(0, 4).map((h) => `${h.word}→${h.to}`) }); total.longs.tokens += c.longs.det.length; total.longs.amb_tokens += c.longs.amb.length; bm.longs++; }
    if (c.dropcap.length) { rec.dropcap.push({ page: p.page_number, e: c.dropcap.map((x) => `${x.opener} ${x.next} → ${x.letter}${x.opener}`) }); bm.dropcap++; }
    if (c.clipped) { rec.clipped.push(p.page_number); bm.clipped++; }
  }
  total.books++; total.pages += rec.pages;
  for (const k of ['longs', 'dropcap', 'clipped']) if (rec[k].length) { total[k].pages += rec[k].length; total[k].books++; if (FAIL_ON.has(k)) failed = true; }
  perBook.push(rec);
  if (!ALL) {
    console.log(`${id} ${JSON.stringify(b.title || '').slice(0, 70)} — ${rec.pages} pages${era ? ', long-s era' : ''}`);
    console.log(`  long s as f: ${rec.longs.length} pages${rec.longs.length ? ' e.g. ' + rec.longs.slice(0, 3).map((x) => `p.${x.page} ${x.e.join(' ')}`).join('; ') : ''}`);
    console.log(`  lost initial: ${rec.dropcap.length} pages${rec.dropcap.length ? ' e.g. ' + rec.dropcap.slice(0, 3).map((x) => `p.${x.page} ${x.e.join(', ')}`).join('; ') : ''}`);
    console.log(`  clipped column: ${rec.clipped.length} pages${rec.clipped.length ? ' e.g. p.' + rec.clipped.slice(0, 8).join(', ') : ''}`);
  } else if (total.books % 100 === 0) console.error(`${total.books}/${books.length} books`);
}
await client.close();
if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ at: new Date().toISOString(), total, books: perBook }, null, 1));
if (ALL) console.log(JSON.stringify(total, null, 1));
process.exit(!ALL && failed ? 1 : 0);
