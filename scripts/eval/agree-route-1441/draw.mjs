#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs drawRouterTests — its frame (visible, not held, one interior page
// per book, stored 3 Flash read >= 300 chars, not handwritten, script type by script-type.mjs) is reused rule for rule.
// It does not fit as is: #1441 needs year strata, FIT/TEST halves, every eval book left out, and frozen text for
// three-arm agreement, as the pre-registration (experiments/2026-11-30-agree-route-prereg-1441.md §1) fixes.
/**
 * Draw for #1441 (agreement routing on latin-flash3 print). Read-only.
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/agree-route-1441/draw.mjs \
 *     --out=DIR --exclude-ids=<file of ids found in committed scripts/eval files> [--per-stratum=100]
 * Writes DIR/sample.json: pages {page_id, book_id, page_number, year, stratum, half, image_url, text, text_sha}.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { SKIP_TRANSLATION_PAGE_TYPES } from '../../lib/translate-core.mjs';
import { NOT_UNSPLIT_SPREAD } from '../../lib/pipeline-hold.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { isInterior } from '../ground-truth-5935/lib.mjs';
import { classifyPages } from '../router-next-7263/script-type.mjs';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const OUT = arg('out'); if (!OUT) throw new Error('--out=DIR');
const PER = Number(arg('per-stratum', 100));
const FLASH3 = ['gemini-3-flash-preview'];
const exclude = new Set(fs.readFileSync(arg('exclude-ids'), 'utf8').split('\n').filter(Boolean));
const yearOf = (b) => (typeof b.year === 'number' && b.year > 0 ? b.year : Number(String(b.published ?? '').match(/\b(\d{4})\b/)?.[1]) || null);

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const books = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, language: { $regex: '^Latin', $options: 'i' },
  'pipeline_auto.hold': { $exists: false }, 'pipeline_auto.status': { $ne: 'held' }, ...NOT_UNSPLIT_SPREAD },
{ projection: { _id: 0, id: 1, year: 1, published: 1, pages_count: 1 } }).toArray();
const tally = { frame_books: books.length, excluded_eval: 0, no_year: 0, no_eligible_page: 0, no_print_page: 0, walked: 0 };
const order = books.filter((b) => { if (exclude.has(b.id)) { tally.excluded_eval++; return false; } if (!yearOf(b)) { tally.no_year++; return false; } return true; })
  .sort((a, b) => h(`agree-1441${a.id}`).localeCompare(h(`agree-1441${b.id}`)));
const strata = { 'pre-1600': [], '1600+': [] };
const PROJ = { _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, translation_withheld: 1, 'ocr.data': 1, 'ocr.model': 1,
  photo: 1, photo_original: 1, archived_photo: 1, enhanced_photo: 1, cropped_photo: 1, split_from_spread: 1 };
for (const b of order) {
  const y = yearOf(b), s = y < 1600 ? 'pre-1600' : '1600+';
  if (strata[s].length >= PER) { if (strata['pre-1600'].length >= PER && strata['1600+'].length >= PER) break; continue; }
  tally.walked++;
  const ps = (await db.collection('pages').find({ book_id: b.id, page_number: { $gt: 0 }, 'ocr.model': { $in: FLASH3 } }, { projection: PROJ }).toArray())
    .filter((p) => !p.translation_withheld && !SKIP_TRANSLATION_PAGE_TYPES.includes(p.page_type) && isInterior(p.page_number, b.pages_count)
      && typeof p.ocr?.data === 'string' && p.ocr.data.length >= 300 && !/<script>\s*handwritten/i.test(p.ocr.data) && getPageSource(p));
  if (!ps.length) { tally.no_eligible_page++; continue; }
  ps.sort((x, z) => h(`agree-1441${x.id}`).localeCompare(h(`agree-1441${z.id}`)));
  const cls = await classifyPages(db, ps.map((x) => x.id));
  const p = ps.find((x) => cls.get(x.id)?.cls === 'print');
  if (!p) { tally.no_print_page++; continue; }
  strata[s].push({ page_id: p.id, book_id: b.id, page_number: p.page_number, year: y, stratum: s, script_basis: cls.get(p.id).basis,
    image_url: getPageSource(p), text: p.ocr.data, text_sha: h(p.ocr.data), ocr_model: p.ocr.model });
}
await c.close();
const pages = [];
for (const [s, arr] of Object.entries(strata)) {
  arr.sort((a, b) => h(`agree-1441-half${a.book_id}`).localeCompare(h(`agree-1441-half${b.book_id}`)));
  arr.forEach((p, i) => { p.half = i % 2 === 0 ? 'FIT' : 'TEST'; });
  // the 60-page draft subset (§4): the first 15 per stratum per half in the half's seeded order
  for (const half of ['FIT', 'TEST']) arr.filter((p) => p.half === half).forEach((p, i) => { p.drafts = i < 15; });
  pages.push(...arr);
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'sample.json'), JSON.stringify({ drawn_at: new Date().toISOString(), issue: 1441, frame: tally,
  counts: Object.fromEntries(Object.entries(strata).map(([k, v]) => [k, v.length])), pages }, null, 1));
console.log(JSON.stringify(tally), Object.fromEntries(Object.entries(strata).map(([k, v]) => [k, v.length])));
