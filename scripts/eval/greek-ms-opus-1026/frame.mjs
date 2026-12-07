// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs onePerBook (seeded one-page-per-book draw) — its frames are
// visible print books with stored OCR; this frame is HELD Greek manuscripts with NO OCR, so only the draw rule is reused.
// Frame + seeded draw for the 30-page Opus test on held Greek manuscripts (#1026). Writes DIR/frame.json, DIR/sample.json.
import { MongoClient } from 'mongodb';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { manuscriptReason } from '../../batch/cli-ocr-lane.mjs';
const OUT = process.argv.find(a => a.startsWith('--out='))?.slice(6);
const SEED = 'greek-ms-opus-test-1026';
const N = 30;
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const q = { $or: [{ language: { $in: ['Greek', 'grc', 'el', 'greek', 'Ancient Greek'] } }, { original_language: { $in: ['Greek', 'grc'] } }], pages_count: { $gt: 0 } };
const books = (await db.collection('books').find(q, { projection: { id: 1, title: 1, published: 1, image_source: 1, visible: 1, pages_count: 1, pipeline_auto: 1 } }).toArray())
  .filter(b => manuscriptReason(b) && !/\bC[lg]m\s?\d/.test(b.title || ''));
const CONTAIN = /contain|wrong-leaf|invented|off-leaf|recitation|loop/;
const held = books.filter(b => b.pipeline_auto?.status === 'held' && b.pipeline_auto?.hold?.reason !== 'manifest-only-lazy-pages' && !CONTAIN.test(b.pipeline_auto?.hold?.reason || ''));
const frame = []; const byBook = {};
for (const b of held) {
  const pages = await db.collection('pages').find({ book_id: b.id }, { projection: { id: 1, page_number: 1, 'ocr.data': 1, archived_photo: 1, display_photo: 1, photo: 1, page_class: 1, image_width: 1, image_height: 1 } }).toArray();
  const n = pages.length;
  // image-pick-ok: presence filter only (does the page have an R2 image); the reads fetched images through claude-ocr.mjs
  const unread = pages.filter(p => !(p.ocr?.data || '').trim() && (p.archived_photo || p.display_photo));
  const cls = {}; for (const p of unread) { const k = `${p.page_class?.medium || '?'}/${p.page_class?.kind || '?'}/${p.page_class?.leaves || '?'}/${p.page_class?.script || '?'}`; cls[k] = (cls[k] || 0) + 1; }
  byBook[b.id] = { title: b.title, published: b.published, provider: b.image_source?.provider, visible: b.visible, hold: b.pipeline_auto?.hold?.reason, pages: n, unread: unread.length, classes: cls };
  // interior text pages: not first/last 10%, classifier says prose/verse-like Greek text
  const lo = Math.ceil(n * 0.1), hi = Math.floor(n * 0.9);
  // image-pick-ok: img is the whole stored image, used only for the by-eye contact sheet that found spreads; reads went through claude-ocr.mjs
  for (const p of unread) if (p.page_number > lo && p.page_number <= hi && !(p.page_class && (p.page_class.script && p.page_class.script !== 'Grek' || /blank|image|cover|plate|illustration/.test(p.page_class.kind || '')))) frame.push({ book_id: b.id, page_id: p.id, page_number: p.page_number, leaves: p.page_class?.leaves, kind: p.page_class?.kind, medium: p.page_class?.medium, img: p.archived_photo || p.display_photo, w: p.image_width, h: p.image_height });
}
const h = s => crypto.createHash('sha256').update(s).digest('hex');
// one page per book: each book's lowest-hash page, then the N books with lowest hash of book id
const pick = new Map();
for (const r of frame) { const k = h(SEED + r.page_id); if (!pick.has(r.book_id) || k < pick.get(r.book_id).k) pick.set(r.book_id, { ...r, k }); }
const sample = [...pick.values()].sort((a, b) => (h(SEED + a.book_id) < h(SEED + b.book_id) ? -1 : 1)); // every frame book in seeded order; the first N that screen as a Greek handwritten text page are read
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/frame.json`, JSON.stringify({ seed: SEED, rule: 'Greek (language/original_language) books, manuscriptReason, not Clm/Cgm, pipeline_auto.status held, hold not manifest-only-lazy-pages and not a containment hold; pages with empty ocr.data and an R2 image; interior (10%-90% of the book), page_class (where present) not a non-Greek script or blank/image; candidates screened by eye for a text page', books: held.length, books_with_unread: Object.values(byBook).filter(x => x.unread).length, pages: held.reduce((a, b) => a + b.pages_count, 0), unread_pages: Object.values(byBook).reduce((a, x) => a + x.unread, 0), frame_pages: frame.length, frame_books: pick.size, byBook }, null, 1));
fs.writeFileSync(`${OUT}/sample.json`, JSON.stringify(sample, null, 1));
console.log({ books: held.length, unread: Object.values(byBook).reduce((a, x) => a + x.unread, 0), frame_pages: frame.length, frame_books: pick.size });
const kinds = {}; for (const r of frame) { const k = `${r.medium}/${r.kind}/${r.leaves}`; kinds[k] = (kinds[k] || 0) + 1; } console.log(kinds);
await c.close();
