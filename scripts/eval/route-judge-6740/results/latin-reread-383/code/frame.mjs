// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs + judge.mjs (the instrument; this is a one-off driver over it, not a new judge) and scripts/eval/router-confirm/confirm.mjs (draws fresh books and runs new OCR; this run reuses page_revisions, so no new reads).
// The remaining Latin re-read frame by century: Latin books the lane would take (latinRereadSkip null), pages still on
// stored Flash-Lite and never re-read (correctablePageMatch minus page_type/withheld detail), counted per book.
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
const R = process.env.REPO;
const lane = await import(R + '/scripts/batch/cli-ocr-lane.mjs');
const { SKIP_TRANSLATION_PAGE_TYPES } = await import(R + '/scripts/lib/translate-core.mjs');
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const byEye = lane.loadLatinByEye();
const books = await db.collection('books').find({ language: /^Latin/, visible: true, pages_count: { $gt: 0 } }, { projection: { id: 1, language: 1, year: 1, published: 1, human_read_count: 1, title: 1, author: 1, pages_count: 1, provider: 1, script: 1, is_manuscript: 1, format: 1, type: 1, collections: 1, tags: 1, pipeline_auto: 1, original_language: 1, languages: 1 } }).toArray();
const inFrame = books.filter((b) => !lane.latinRereadSkip(b, byEye));
console.log('latin books', books.length, 'in frame', inFrame.length);
const out = fs.createWriteStream(process.env.JOB_SCRATCH + '/run/frame-books.jsonl');
let i = 0, pages = 0;
for (const b of inFrame) {
  const n = await db.collection('pages').countDocuments(lane.correctablePageMatch(b.id, SKIP_TRANSLATION_PAGE_TYPES));
  pages += n; out.write(JSON.stringify({ id: b.id, year: lane.bookYear(b), tier: lane.rereadTier(b), n }) + '\n');
  if (++i % 500 === 0) console.log(i, pages, new Date().toISOString());
}
out.end(); console.log('DONE books', i, 'pages', pages); await c.close();
