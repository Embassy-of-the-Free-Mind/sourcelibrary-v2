#!/usr/bin/env node
// PRIOR ART: scripts/workers/spare-route-test.mjs `pages` (the repair queue's no-route pages of a cell, one a book
// first: the frame used here unchanged) and judge.mjs `draw --from` (which takes the sample.json this writes). The
// v3#1409 jobs built the same file by hand in their briefs; nothing kept that step as a script.
/**
 * v3#1752: candidates for the five manuscript cells, from the repair queue's no-route pages, minus every page an
 * earlier route test judged (those now hold an Opus read), one page a book, stored draft still by the cell's engine.
 *   node --env-file=/root/sourcelibrary/.env.production.local build-sample.mjs candidates --out=DIR [--n=38]
 *        → DIR/candidates.json and DIR/cand-img/<cell>/<nn>-<page_id>.jpg (for the by-eye hand check)
 *   node build-sample.mjs sample --out=DIR --hands=hands.json [--n=30]
 *        → DIR/from-sample.json: per cell the first n candidates hands.json marks as handwritten (with the hand type)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../../../../..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out'), cmd = process.argv[2];
const LITE = ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'], FLASH3 = ['gemini-3-flash-preview'];
const CELLS = { 'latin-flash3-ms-1752': ['latin-flash3/manuscript', FLASH3], 'latin-lite-ms-1752': ['latin-lite/manuscript', LITE], 'arabic-flash3-ms-1752': ['arabic-flash3/manuscript', FLASH3], 'hebrew-flash3-ms-1752': ['hebrew-flash3/manuscript', FLASH3], 'greek-flash3-ms-1752': ['greek-flash3/manuscript', FLASH3] };

if (cmd === 'candidates') {
  const { MongoClient } = await import('mongodb');
  const { contentHash } = await import(path.join(ROOT, 'scripts/lib/write-provenance.mjs'));
  const { getPageSource } = await import(path.join(ROOT, 'scripts/lib/page-image-url.mjs'));
  const N = Number(arg('n', 38));
  // every page an earlier route test drew
  const used = new Set();
  const resDir = path.resolve(HERE, '..');
  for (const d of fs.readdirSync(resDir)) { const f = path.join(resDir, d, 'sample.json'); if (!fs.existsSync(f)) continue; try { for (const c of Object.values(JSON.parse(fs.readFileSync(f, 'utf8')).cells || {})) for (const p of c.pages || []) used.add(p.page_id); } catch {} }
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db(process.env.MONGODB_DB || 'bookstore');
  const out = {};
  for (const [name, [qcell, models]] of Object.entries(CELLS)) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/workers/spare-route-test.mjs'), 'pages', `--cell=${qcell}`, '--n=120'], { encoding: 'utf8', env: process.env, cwd: ROOT });
    const rows = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const tally = { queue: rows.length, used_before: 0, second_page_of_book: 0, book_hidden_or_held: 0, draft_replaced: 0, short: 0, withheld: 0, no_image: 0 };
    const cands = [], books = new Set();
    for (const q of rows) {
      if (cands.length >= N) break;
      if (used.has(q.page_id)) { tally.used_before++; continue; }
      if (books.has(q.book_id)) { tally.second_page_of_book++; continue; }
      const b = await db.collection('books').findOne({ id: q.book_id, visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1, title: 1, author: 1, language: 1, published: 1, pipeline_auto: 1 } });
      if (!b || b.pipeline_auto?.hold || b.pipeline_auto?.status === 'held') { tally.book_hidden_or_held++; continue; }
      const p = await db.collection('pages').findOne({ id: q.page_id });
      if (!p || !models.includes(p.ocr?.model) || typeof p.ocr.data !== 'string') { tally.draft_replaced++; continue; }
      if (p.ocr.data.length < 300) { tally.short++; continue; }
      if (p.translation_withheld) { tally.withheld++; continue; }
      const url = getPageSource(p);
      if (!url) { tally.no_image++; continue; }
      books.add(q.book_id);
      cands.push({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, draft_model: p.ocr.model, draft_sha: contentHash(p.ocr.data), script: 'manuscript', title: String(b.title || '').slice(0, 90), language: b.language, published: b.published ?? null, image: url, draft_chars: p.ocr.data.length });
    }
    const dir = path.join(OUT, 'cand-img', name); fs.mkdirSync(dir, { recursive: true });
    await Promise.all(cands.map(async (k, i) => {
      const f = path.join(dir, `${String(i + 1).padStart(2, '0')}-${k.page_id}.jpg`);
      if (fs.existsSync(f)) return;
      try { const res = await fetch(k.image); if (res.ok) fs.writeFileSync(f, Buffer.from(await res.arrayBuffer())); else k.image_error = res.status; } catch (e) { k.image_error = String(e.message).slice(0, 80); }
    }));
    out[name] = { queue_cell: qcell, tally, candidates: cands };
    console.log(name, JSON.stringify(tally), cands.length, 'candidates', cands.filter((k) => k.image_error).length, 'image errors');
  }
  await c.close();
  fs.writeFileSync(path.join(OUT, 'candidates.json'), JSON.stringify(out, null, 1));
} else if (cmd === 'sample') {
  const cand = JSON.parse(fs.readFileSync(path.join(OUT, 'candidates.json'), 'utf8')), hands = JSON.parse(fs.readFileSync(arg('hands'), 'utf8'));
  const N = Number(arg('n', 30)), cells = {};
  for (const [name, v] of Object.entries(cand)) {
    const pages = [];
    v.candidates.forEach((k, i) => { const h = hands[name]?.[String(i + 1)]; if (pages.length < N && h && h !== 'print' && h !== 'drop' && !String(h).startsWith('drop')) pages.push({ page_id: k.page_id, book_id: k.book_id, page_number: k.page_number, draft_model: k.draft_model, draft_sha: k.draft_sha, script: 'manuscript', hand: h, title: k.title }); });
    cells[name] = { pages, frame: { ...v.tally, queue_cell: v.queue_cell, candidates: v.candidates.length, kept_by_eye: pages.length, rule: "the repair queue's no-route pages of the cell (flagged by the QA streams), one a book, most-read first; not drawn by an earlier route test; stored draft still by the cell's engine, >= 300 chars; book visible and not held; the page image opened and the hand named (hands.json)" } };
    console.log(name, pages.length);
  }
  fs.writeFileSync(path.join(OUT, 'from-sample.json'), JSON.stringify({ drawn_at: new Date().toISOString(), cells }, null, 1));
}
