#!/usr/bin/env node
// v3#1548: Haiku (1 page a call) against Gemini 4 Hydrogen Low (4 pages a call, as the live lane reads) on Latin and
// English print. This file draws the pages and builds the judge packet in judge.mjs's file format; the reads are the
// production read stages (arms.sh), judging is route-judge-6740/judge.mjs `judge`, scoring paired-arm.mjs `score`.
// PRIOR ART: scripts/eval/haiku-uses-1397/ocr-cells.mjs — the B2 draw this enlarges (one Latin page per book, no
//   router cell, no 4-page block: its agy arm read one page a call); scripts/eval/route-judge-6740/judge.mjs
//   drawRouterTests #8632 script-type cells — the per-cell frame, the page inside a block of 4 consecutive scans and
//   classifyPages; it is wired to its own named cells and readers (flash-low), so the frame is copied here, not called.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-cell-1548/draw.mjs draw --out=DIR [--seed=1548]
//   node … draw.mjs packet --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { SKIP_TRANSLATION_PAGE_TYPES } from '../../lib/translate-core.mjs';
import { manuscriptReason } from '../../batch/cli-ocr-lane.mjs';
import { tagOf } from '../router-next-7263/script-type.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const cmd = process.argv[2];
const OUT = arg('out') && path.resolve(arg('out'));
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const W = (f, v) => fs.writeFileSync(path.join(OUT, f), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const LITE = ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'], FLASH3 = ['gemini-3-flash-preview'];

// Cells, stated before the draw. Latin is split in proportion to the open (not held) page-tagged print pages waiting
// today (census.mjs 2026-12-02: lite 458,351, 3 Flash 393,167 -> 32 / 28). English: the English print set with the most
// waiting pages today is Flash-Lite text (about 236K open), so all 60 come from it.
export const CELLS = [
  { cell: 'latin-lite/print', lang: 'Latin', books: '^(latin|lat|la)$', models: LITE, n: 32 },
  { cell: 'latin-flash3/print', lang: 'Latin', books: '^(latin|lat|la)$', models: FLASH3, n: 28 },
  { cell: 'english-lite/print', lang: 'English', books: '^English', models: LITE, n: 60 },
];
const BLOCK = 4;
// Not a text page: the stored read says blank, a plate or an image only, or the page is a skipped type.
const NOT_TEXT = /<page-type>\s*(blank|plate|image|illustration|cover|binding)/i;
const isPrintPage = (p) => { const t = tagOf(p.ocr?.data); const raw = t || (['printed', 'mixed', 'handwritten'].includes(p.script_type) ? p.script_type : null); return raw === 'printed' || raw === 'mixed'; };

async function draw() {
  fs.mkdirSync(OUT, { recursive: true });
  const seed = arg('seed', '1548');
  const c = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' }); await c.connect();
  const db = c.db('bookstore');
  // Top-up (--exclude=MANIFEST[,…] --ns=cell:n,…): the same seeded walk, the books of earlier manifests skipped, so a
  // book the image-set gate turned away is replaced by the next book in the same order.
  const used = new Set(), manifest = [], frames = {};
  for (const f of (arg('exclude') || '').split(',').filter(Boolean)) for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) used.add(JSON.parse(l).book_id);
  const ns = Object.fromEntries((arg('ns') || '').split(',').filter(Boolean).map((x) => { const i = x.lastIndexOf(':'); return [x.slice(0, i), Number(x.slice(i + 1))]; }));
  for (const t0 of CELLS) {
    const t = arg('ns') ? { ...t0, n: ns[t0.cell] ?? 0 } : t0;
    if (!t.n) continue;
    const books = await db.collection('books').find({ visible: true, pages_count: { $gte: 20, $lte: 3000 }, language: { $regex: t.books, $options: 'i' }, content_type: { $ne: 'artwork' }, held: { $ne: true }, 'pipeline_auto.hold': { $exists: false }, 'pipeline_auto.status': { $ne: 'held' } },
      { projection: { _id: 0, id: 1, title: 1, pages_count: 1, year: 1, published: 1, image_source: 1 } }).toArray();
    const pool = books.filter((b) => b.id && !manuscriptReason(b)).sort((a, b) => h(`${seed}:${a.id}`).localeCompare(h(`${seed}:${b.id}`)));
    const tally = { frame_books: books.length, not_manuscript: pool.length, walked: 0, used_in_other_cell: 0, no_eligible_page: 0, short_block: 0, no_image: 0 };
    let got = 0;
    for (const b of pool) {
      if (got >= t.n) break;
      if (used.has(b.id)) { tally.used_in_other_cell++; continue; }
      tally.walked++;
      const all = await db.collection('pages').find({ book_id: b.id, page_number: { $gt: 0 } }, { projection: { _id: 0, id: 1, page_number: 1, page_type: 1, script_type: 1, translation_withheld: 1, 'ocr.data': 1, 'ocr.model': 1, archived_photo: 1, cropped_photo: 1, photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
      const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.85);
      const ok = all.filter((p) => p.page_number >= lo && p.page_number <= hi && t.models.includes(p.ocr?.model) && typeof p.ocr.data === 'string' && p.ocr.data.length >= 400
        && !SKIP_TRANSLATION_PAGE_TYPES.includes(p.page_type) && !p.translation_withheld && !NOT_TEXT.test(p.ocr.data) && isPrintPage(p))
        .sort((x, y) => h(`${seed}:${x.id}`).localeCompare(h(`${seed}:${y.id}`)));
      if (!ok.length) { tally.no_eligible_page++; continue; }
      const p = ok[0];
      const src = getPageSource(p);
      if (!src) { tally.no_image++; continue; }
      // The block of 4 consecutive scans that holds the page, the page at a seeded position (judge.mjs #8632 rule).
      const nums = all.map((x) => x.page_number).sort((x, y) => x - y), byNum = new Map(all.map((x) => [x.page_number, x.id]));
      const i = nums.indexOf(p.page_number), pos = parseInt(h(`pos-${p.id}`).slice(0, 8), 16) % BLOCK;
      const start = Math.max(0, Math.min(i - pos, nums.length - BLOCK));
      const blk = nums.slice(start, start + BLOCK);
      if (blk.length < BLOCK || blk[BLOCK - 1] - blk[0] !== BLOCK - 1) { tally.short_block++; continue; }
      used.add(b.id); got++;
      manifest.push({ cell: t.cell, page_id: p.id, book_id: b.id, page_number: p.page_number, language: t.lang, title: b.title, year: b.year ?? null, stored_model: p.ocr.model, stored_chars: p.ocr.data.length, image_url: src, block: blk.map((n) => byNum.get(n)), block_pages: blk });
    }
    frames[t.cell] = { ...tally, drawn: got, rule: `visible ${t.lang} books, 20-3000 pages, not artwork, no hold, not manuscript (cli-ocr-lane manuscriptReason); books in seeded order (sha256 seed:book_id), one book per page across all cells; the seeded first page 15-85% into the book whose stored read is ${t.models.join('/')}, >= 400 characters, page-tagged print (<script> tag or script_type printed|mixed), not a skipped page type, not withheld, no blank/plate/image page-type tag; its block of ${BLOCK} consecutive scans (page at a seeded position) for the 4-a-call arm` };
    console.log(t.cell, JSON.stringify(frames[t.cell]));
  }
  await c.close();
  W('manifest.jsonl', manifest.map((m) => JSON.stringify(m)).join('\n') + '\n');
  W('pages-haiku.json', manifest.map((m) => m.page_id));
  W('pages-hydrogen.json', [...new Set(manifest.flatMap((m) => m.block))]);
  W('draw.json', { seed, block: BLOCK, cells: CELLS.map(({ cell, n, models }) => ({ cell, n: arg('ns') ? ns[cell] ?? 0 : n, models })), exclude: arg('exclude'), frames, drawn: manifest.length, at: new Date().toISOString() });
}

// Packet: one item per arm per drawn page; where the two reads are identical after whitespace folding the page is
// judged once (kind 'item' under the first arm, 'shared' under the other, which takes the same verdict). Controls per
// arm, seeded: 2 wrong-page (this arm's text for another book's page shown with this image) per cell, 2 planted
// omissions per cell, and 3 repeats per cell.
const fold = (s) => String(s || '').replace(/\s+/g, ' ').trim();
function plant(text, seed) {
  const lines = text.split('\n'); const content = lines.map((l, i) => [l, i]).filter(([l]) => l.trim().length > 20);
  if (content.length < 8) return null;
  const k = Math.max(3, Math.floor(content.length * 0.2)); const start = Math.floor(content.length * 0.4) + (parseInt(seed.slice(0, 2), 16) % 3);
  const drop = new Set(content.slice(start, start + k).map(([, i]) => i));
  return { text: lines.filter((_, i) => !drop.has(i)).join('\n'), dropped_lines: drop.size };
}
async function packet() {
  const manifest = fs.readFileSync(path.join(OUT, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const arms = [{ name: 'hydrogen', dir: path.join(OUT, 'reads-hydrogen') }, { name: 'haiku', dir: path.join(OUT, 'reads-haiku') }];
  const textOf = (a, m) => { const f = path.join(a.dir, `${m.page_id}.txt`); const t = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; return t.trim() ? t : null; };
  const items = [], key = [], skipped = [];
  const add = (kind, a, m, text, extra = {}) => {
    const id = `i${h(`${kind}:${a.name}:${m.page_id}:${extra.other ?? ''}:${extra.rep ?? ''}`).slice(0, 12)}`;
    items.push({ id, task: 'ocr', lang: m.language, image_url: m.image_url, text });
    key.push({ id: `k${id.slice(1)}`, judged_as: id, cell: m.cell, route: a.name, kind, page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, ...extra });
    return id;
  };
  let shared = 0;
  for (const m of manifest) {
    const tH = textOf(arms[0], m), tK = textOf(arms[1], m);
    let hid = null;
    if (tH) hid = add('item', arms[0], m, tH); else skipped.push({ route: 'hydrogen', page_id: m.page_id, book_id: m.book_id, cell: m.cell, why: 'no read' });
    if (!tK) { skipped.push({ route: 'haiku', page_id: m.page_id, book_id: m.book_id, cell: m.cell, why: 'no read' }); continue; }
    if (hid && fold(tH) === fold(tK)) {
      // Judged once: the haiku row points at the hydrogen item's id (paired-arm and score read verdicts by judged_as).
      key.push({ id: `k${h(`shared:haiku:${m.page_id}`).slice(0, 12)}`, judged_as: hid, cell: m.cell, route: 'haiku', kind: 'item', identical_to: 'hydrogen', page_id: m.page_id, book_id: m.book_id, page_number: m.page_number });
      shared++;
    } else add('item', arms[1], m, tK);
  }
  const itemOf = new Map(items.map((it) => [it.id, it]));
  for (const a of arms) for (const cell of [...new Set(manifest.map((m) => m.cell))]) {
    const mine = key.filter((k) => k.kind === 'item' && k.route === a.name && k.cell === cell && !k.identical_to).sort((x, y) => h(`ctl:${x.id}`).localeCompare(h(`ctl:${y.id}`)));
    for (let i = 0; i < 2 && i < mine.length; i++) {
      const k = mine[i], other = mine[(i + Math.ceil(mine.length / 2)) % mine.length];
      add('wrong_page', a, manifest.find((x) => x.page_id === k.page_id), itemOf.get(other.judged_as).text, { other: other.page_id });
    }
    let planted = 0;
    for (const k of mine.slice(2)) {
      if (planted >= 2) break;
      const p = plant(itemOf.get(k.judged_as).text, h(k.id));
      if (!p) continue;
      add('planted', a, manifest.find((x) => x.page_id === k.page_id), p.text, { dropped_lines: p.dropped_lines, of: k.judged_as });
      planted++;
    }
    for (const k of mine.slice(6, 9)) add('repeat', a, manifest.find((x) => x.page_id === k.page_id), itemOf.get(k.judged_as).text, { rep: 1, of: k.judged_as });
  }
  const order = items.map((it) => [h(`order:${it.id}`), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
  W('packet.json', { items: order });
  W('key.json', key);
  W('skipped.json', skipped);
  const tally = {}; for (const k of key) tally[`${k.route}/${k.kind}`] = (tally[`${k.route}/${k.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls (${shared} identical reads judged once); skipped ${skipped.length}`, tally);
}

if (cmd === 'draw') await draw();
else if (cmd === 'packet') await packet();
else console.log('usage: draw | packet --out=DIR');
