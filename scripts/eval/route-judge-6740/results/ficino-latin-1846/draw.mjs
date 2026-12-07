#!/usr/bin/env node
// PRIOR ART: scripts/workers/spare-route-test.mjs `pages` (draws a router cell's flagged no-route pages; these pages are
// unread, not flagged) and scripts/eval/route-judge-6740/jcb-1600-8049/run.mjs (draws unread pages one a book, but from
// one library's hidden scans). Matching uses priority-score.mjs shelvesOf's own rule over PR #1843's two shelves, kept
// here as shelves-pr1843.json because #1843 is not merged yet.
/**
 * Draw for #1846: Latin books on the hermeticism / florentine-neoplatonism shelves, one interior page each, 15 printed
 * before 1500 and 15 in 1500–1699. Visible, pages_count > 0, not under a blocking hold (priority-queue.mjs blockingHold:
 * first-read "scans" holds pass), one scan per work_id, no work with a visible edition readable in English
 * (queueScoreContext's isReadable rule), most-read first. The page is unread (no ocr.data) or holds only Flash-Lite text,
 * from the middle half of the book.
 *
 *   node --env-file=… draw.mjs --out=DIR [--n=15] [--spare=6]
 */
import fs from 'node:fs';
import path from 'node:path';
import { getScriptClient } from '../../../../lib/mongo.mjs';
import { bookCounts, blockingHold } from '../../../../lib/priority-queue.mjs';
import { workFromCounts, isReadable } from '../../../../lib/priority-score.mjs';
import { catalogYear } from '../../../../lib/catalogue-year.mjs';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] ?? d;
const OUT = arg('out'); const N = Number(arg('n', 15)); const SPARE = Number(arg('spare', 6));
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SH = JSON.parse(fs.readFileSync(path.join(HERE, 'shelves-pr1843.json'), 'utf8')).shelves.filter((s) => ['hermeticism', 'florentine-neoplatonism'].includes(s.id));
const matchers = SH.map((s) => ({ id: s.id, ids: new Set(s.author_ids || []), re: s.author_pattern ? new RegExp(s.author_pattern, 'i') : null, cats: new Set(s.categories || []), cols: new Set(s.collections || []) }));
const shelvesOf = (b) => {
  const cats = (b.categories || []).map((c) => String(c).toLowerCase());
  return matchers.filter((m) => m.ids.has(b.author_id) || (m.re && m.re.test(String(b.author || ''))) || cats.some((c) => m.cats.has(c)) || (b.collections || []).some((c) => m.cols.has(c))).map((m) => m.id);
};

const { client, db } = await getScriptClient({ timeoutMs: 1_200_000 });
const proj = { _id: 0, 'book_class.class': 1, id: 1, title: 1, author: 1, author_id: 1, language: 1, year: 1, published: 1, visible: 1, pages_count: 1, categories: 1, collections: 1, work_id: 1, human_read_count: 1, read_count: 1, translation_state: 1, pipeline_auto: 1, 'scan_quality.score': 1 };
const latin = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, language: /^latin/i }, { projection: proj }).toArray();
const onShelf = latin.filter((b) => shelvesOf(b).length);
const works = [...new Set(onShelf.map((b) => b.work_id).filter(Boolean))];
const eds = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, work_id: { $in: works } }, { projection: proj }).toArray();
const readableWork = new Set(eds.filter((e) => isReadable(workFromCounts(bookCounts(e)))).map((e) => e.work_id));
const why = {};
const tally = (r) => (why[r] = (why[r] || 0) + 1);
const cands = [];
for (const b of onShelf) {
  const y = catalogYear(b);
  if (!y || y >= 1700) { tally('year missing or >=1700'); continue; }
  if (b.book_class?.class === 'handwritten' || /\bMS\b|manuscri|codex/i.test(String(b.title || '')) || y < 1450) { tally('manuscript (book_class handwritten, MS in title, or before 1450)'); continue; }
  if (blockingHold(b)) { tally(`held:${blockingHold(b)}`); continue; }
  if (b.work_id && readableWork.has(b.work_id)) { tally('work readable in English'); continue; }
  const c = bookCounts(b);
  if (c.unread <= 0 && c.owed <= 0) { tally('nothing owed'); continue; }
  cands.push({ ...b, y, shelves: shelvesOf(b), reads: b.human_read_count || 0 });
}
cands.sort((a, b) => b.reads - a.reads || (b.read_count || 0) - (a.read_count || 0));
const seenWork = new Set(); const uniq = [];
for (const b of cands) { const k = b.work_id || `book:${b.id}`; if (seenWork.has(k)) { tally('another scan of the work'); continue; } seenWork.add(k); uniq.push(b); }

async function pickPage(b) {
  const lo = Math.max(3, Math.floor(b.pages_count * 0.25)), hi = Math.max(lo + 1, Math.ceil(b.pages_count * 0.75));
  const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: lo, $lte: hi } }, { projection: { id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, page_type: 1, page_class: 1, archived_photo: 1, photo: 1 } }).sort({ page_number: 1 }).toArray();
  const ok = (p) => (p.archived_photo || p.photo) && !/blank|cover|plate|image/i.test(String(p.page_type || p.page_class?.class || ''));
  const unread = pages.filter((p) => ok(p) && !String(p.ocr?.data || '').trim());
  const lite = pages.filter((p) => ok(p) && /lite/i.test(String(p.ocr?.model || '')));
  const mid = (arr) => arr[Math.floor(arr.length / 2)];
  if (unread.length) return { p: mid(unread), state: 'unread' };
  if (lite.length) return { p: mid(lite), state: 'lite' };
  return null;
}
// Pass 1: 15 a stratum in read order (pre-1500 print; 1500–1699). Pass 2: a short pre-1500 stratum is filled from the
// 1500–1550 books pass 1 did not take (the brief), labelled stratum 'fill1500-1550'.
const strata = { pre1500: [], post1500: [], fill: [] };
const spare = { pre1500: [], post1500: [], fill: [] };
const taken = new Set();
let short = 0;
async function place(b, s) {
  const cap = s === 'fill' ? short : N;
  if (strata[s].length >= cap && spare[s].length >= SPARE) return;
  const pk = await pickPage(b);
  if (!pk) { tally('no unread or lite interior page'); return; }
  taken.add(b.id);
  const row = { book_id: b.id, page_id: pk.p.id || String(pk.p._id), page_number: pk.p.page_number, page_state: pk.state, stored_model: pk.p.ocr?.model ?? null, title: b.title, author: b.author, year: b.y, stratum: s === 'fill' ? 'fill1500-1550' : s, shelves: b.shelves, work_id: b.work_id ?? null, human_read_count: b.reads, pages_count: b.pages_count };
  if (strata[s].length < cap) strata[s].push(row); else spare[s].push(row);
}
for (const b of uniq) await place(b, b.y < 1500 ? 'pre1500' : 'post1500');
short = Math.max(0, N - strata.pre1500.length);
for (const b of uniq) {
  if (strata.fill.length >= short && spare.fill.length >= SPARE) break;
  if (!taken.has(b.id) && b.y >= 1500 && b.y <= 1550) await place(b, 'fill');
}
const all = [...strata.pre1500, ...strata.fill, ...strata.post1500];
const summary = { drawn_at: new Date().toISOString(), latin_visible: latin.length, on_shelf: onShelf.length, candidates: cands.length, one_per_work: uniq.length, excluded: why, pre1500_found: strata.pre1500.length, post1500_found: strata.post1500.length, fill1500_1550: strata.fill.length, page_state: all.reduce((a, r) => ((a[r.page_state] = (a[r.page_state] || 0) + 1), a), {}) };
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'sample.json'), JSON.stringify({ summary, pages: all, spare: [...spare.pre1500, ...spare.fill, ...spare.post1500] }, null, 1));
console.log(JSON.stringify(summary, null, 1));
await client.close();
