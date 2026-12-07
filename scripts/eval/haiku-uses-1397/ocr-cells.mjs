#!/usr/bin/env node
// v3#1397 parts B2 and C1: Latin print, one page per book, two arms on the same pages, judged blind by Opus against the
// page image. B2: a fresh read from the image (Haiku through claude-ocr.mjs, agy Flash low through cli-ocr.mjs).
// C1: the stored read corrected against the image (correct.mjs, the same prompt for both arms: --model=haiku, and
// --cli=agy --model=gemini-3.8-flash-low). The readers are the production read stages, run read-only
// (CANDIDATE_READS=off, no apply). This file only draws, builds the packet in judge.mjs's file format and plants the
// controls; judging is route-judge-6740/judge.mjs `judge` and scoring is paired-arm.mjs `score`, both unchanged.
// PRIOR ART: route-judge-6740/judge.mjs draw/packet (wired to its named cells; its latin-lite cell has no Claude arm and
//   draws from Flash-Lite drafts only), capacity-1380/draw.mjs (one draw over nine languages, not a Latin cell).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-uses-1397/ocr-cells.mjs draw --out=DIR --n=15 --salt=b2 [--exclude=DIR2]
//   node … ocr-cells.mjs packet --out=DIR --arms=haiku:DIR/reads-haiku,agy:DIR/reads-agy [--stored-fallback]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const cmd = process.argv[2];
const OUT = arg('out');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const W = (f, v) => fs.writeFileSync(path.join(OUT, f), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));

// The frame, stated before the draw: visible, live (pages > 0), not held, not artwork, Latin, 20-2,000 pages, not a
// manuscript by title; one interior page per book (15-85% of the book, the seeded first that qualifies) whose stored
// OCR has >= 400 characters, no <handwritten> or blank page-type tag, and is not a stub. Books ranked by seeded hash.
const LATIN = /^(latin|lat|la)$/i;
async function draw() {
  fs.mkdirSync(OUT, { recursive: true });
  const n = Number(arg('n', 15)), salt = arg('salt', 'b2');
  const exclude = new Set();
  for (const d of (arg('exclude') || '').split(',').filter(Boolean)) for (const l of fs.readFileSync(path.join(d, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean)) exclude.add(JSON.parse(l).book_id);
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db('bookstore');
  const books = await db.collection('books').find({ visible: true, pages_count: { $gte: 20, $lte: 2000 }, language: { $regex: LATIN }, content_type: { $ne: 'artwork' }, held: { $ne: true }, 'pipeline_auto.hold': { $exists: false } },
    { projection: { _id: 0, id: 1, title: 1, pages_count: 1, year: 1 } }).toArray();
  const pool = books.filter((b) => b.id && !exclude.has(b.id) && !/manuscript|handschrift|codex ms|\bms\.? /i.test(b.title || '')).sort((a, b) => h(`${salt}:${a.id}`).localeCompare(h(`${salt}:${b.id}`)));
  const manifest = [];
  for (const b of pool) {
    if (manifest.length >= n) break;
    const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.85);
    const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: lo, $lte: hi } }, { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, archived_photo: 1, cropped_photo: 1, photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
    const ok = pages.filter((p) => {
      const t = p.ocr?.data || '';
      return t.length >= 400 && !/<page-type>\s*(blank|handwritten|plate|image)/i.test(t) && !/handwritten/i.test(t.slice(0, 300));
    }).sort((x, y) => h(`${salt}:${x.id}`).localeCompare(h(`${salt}:${y.id}`)));
    const p = ok[0];
    if (!p) continue;
    const src = getPageSource(p);
    if (!src) continue;
    manifest.push({ page_id: p.id, book_id: b.id, page_number: p.page_number, language: 'Latin', title: b.title, year: b.year ?? null, stored_model: p.ocr?.model ?? null, stored_chars: p.ocr.data.length, image_url: src });
  }
  await c.close();
  W('manifest.jsonl', manifest.map((m) => JSON.stringify(m)).join('\n') + '\n');
  W('pages.json', manifest.map((m) => m.page_id));
  W('draw.json', { salt, n, frame: 'visible Latin books 20-2000 pages, not held/artwork/manuscript-by-title; one interior page per book (15-85%), stored OCR >= 400 chars', pool_books: pool.length, drawn: manifest.length, excluded_books: exclude.size, at: new Date().toISOString() });
  console.log(`drew ${manifest.length} pages from ${pool.length} books (${exclude.size} excluded)`);
}

// Planted control: drop a run of lines from the middle of a real output (an O5 silent omission the judge must catch).
function plant(text, seed) {
  const lines = text.split('\n'); const content = lines.map((l, i) => [l, i]).filter(([l]) => l.trim().length > 20);
  if (content.length < 8) return null;
  const k = Math.max(3, Math.floor(content.length * 0.2)); const start = Math.floor(content.length * 0.4) + (parseInt(seed.slice(0, 2), 16) % 3);
  const drop = new Set(content.slice(start, start + k).map(([, i]) => i));
  return { text: lines.filter((_, i) => !drop.has(i)).join('\n'), dropped_lines: drop.size };
}

async function packet() {
  const manifest = fs.readFileSync(path.join(OUT, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const arms = arg('arms').split(',').map((s) => { const [name, dir] = s.split(':'); return { name, dir }; });
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db('bookstore');
  const stored = new Map((await db.collection('pages').find({ id: { $in: manifest.map((m) => m.page_id) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p.ocr?.data || '']));
  await c.close();
  // An arm's text for a page: its read; for a correction that answered UNCHANGED, the stored draft it kept (the reader
  // sees what would be served). CONTAIN and no answer are not judged; they are counted as not usable in the score.
  const textOf = (a, m) => {
    const f = path.join(a.dir, `${m.page_id}.txt`), meta = path.join(a.dir, `${m.page_id}.meta.json`);
    const mt = fs.existsSync(meta) ? JSON.parse(fs.readFileSync(meta, 'utf8')) : {};
    if (mt.outcome === 'unchanged') return { text: stored.get(m.page_id), outcome: 'unchanged' };
    if (mt.outcome && mt.outcome !== 'corrected') return { text: null, outcome: mt.outcome };
    const t = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    return { text: t.trim() ? t : null, outcome: mt.outcome || (t.trim() ? 'read' : 'empty') };
  };
  const items = [], key = [], skipped = [];
  const add = (kind, a, m, text, extra = {}) => {
    const id = `i${h(`${kind}:${a.name}:${m.page_id}:${extra.other ?? ''}:${extra.rep ?? ''}`).slice(0, 12)}`;
    items.push({ id, task: 'ocr', lang: 'Latin', image_url: m.image_url, text });
    key.push({ id: `k${id.slice(1)}`, judged_as: id, cell: arg('cell', 'latin-print'), route: a.name, kind, page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, ...extra });
  };
  for (const a of arms) for (const m of manifest) {
    const r = textOf(a, m);
    if (!r.text) { skipped.push({ route: a.name, page_id: m.page_id, book_id: m.book_id, why: r.outcome }); continue; }
    add('item', a, m, r.text, { outcome: r.outcome });
  }
  // Controls, per arm, seeded: 2 wrong-page (this arm's text for another book's page, shown with this image), 2 planted
  // omissions, and 3 repeats (the same output judged twice) - 6 repeats over two arms.
  for (const a of arms) {
    const mine = key.filter((k) => k.kind === 'item' && k.route === a.name).sort((x, y) => h(`ctl:${x.id}`).localeCompare(h(`ctl:${y.id}`)));
    const itemOf = new Map(items.map((it) => [it.id, it]));
    for (let i = 0; i < 2 && i < mine.length; i++) {
      const k = mine[i], other = mine[(i + Math.ceil(mine.length / 2)) % mine.length];
      const m = manifest.find((x) => x.page_id === k.page_id);
      add('wrong_page', a, m, itemOf.get(other.judged_as).text, { other: other.page_id });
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
  console.log(`packet: ${items.length} judge calls; skipped ${skipped.length}`, tally);
}

if (cmd === 'draw') await draw();
else if (cmd === 'packet') await packet();
else console.log('usage: draw | packet --out=DIR');
