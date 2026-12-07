#!/usr/bin/env node
// PRIOR ART: scripts/batch/cli-ocr.mjs `--image-cache=DIR` (the same DIR/<page_id>.jpg layout, so a read and a judge
// send the same served bytes); it fetches lazily, one page per read. The whole-book read of v3#743 needs the images
// before the reads, for the contact sheets that sort text leaves from blanks and bindings, and BSB (three of the four
// books) is a rate-limited host that should be fetched once. read-zoned.mjs and judge-zoned.mjs read this cache.
/**
 * Fetch every page image of the named books into DIR/<page_id>.jpg (getPageSource: cropped_photo first), with a
 * manifest DIR/manifest.jsonl {page_id, book_id, page_number, url, bytes, sha256, width, height}, and one contact
 * sheet per book (DIR/sheets/<book_id>-<n>.jpg, 30 numbered thumbnails each). Writes nothing to the database.
 *
 *   node --env-file=.env.production.local scripts/eval/talmud-print-736/cache-images.mjs --books=ID,ID --dir=DIR [--concurrency=2]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir'));
const BOOKS = arg('books').split(',');
const CONC = Number(arg('concurrency') || 2);
fs.mkdirSync(path.join(DIR, 'sheets'), { recursive: true });
const man = path.join(DIR, 'manifest.jsonl');
const have = new Map(fs.existsSync(man) ? fs.readFileSync(man, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.page_id, r]) : []);

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const pages = await c.db('bookstore').collection('pages').find({ book_id: { $in: BOOKS } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).sort({ book_id: 1, page_number: 1 }).toArray();
await c.close();
const queue = pages.filter((p) => !have.has(p.id) || !fs.existsSync(path.join(DIR, `${p.id}.jpg`)));
console.log(`${pages.length} pages, ${queue.length} to fetch`);
const one = async (p) => {
  const url = getPageSource(p);
  if (!url) { console.log(`  no image ${p.book_id} p.${p.page_number}`); return; }
  for (let t = 0; t < 4; t++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120e3) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const m = await sharp(buf).metadata();
      fs.writeFileSync(path.join(DIR, `${p.id}.jpg`), buf);
      const row = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, url, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), width: m.width, height: m.height };
      fs.appendFileSync(man, JSON.stringify(row) + '\n'); have.set(p.id, row);
      return;
    } catch (e) { console.log(`  retry ${p.book_id} p.${p.page_number}: ${e.message}`); await new Promise((r) => setTimeout(r, 5000 * (t + 1))); }
  }
  console.log(`  FAILED ${p.book_id} p.${p.page_number}`);
};
await Promise.all(Array.from({ length: CONC }, async () => { while (queue.length) await one(queue.shift()); }));

// contact sheets: 6 x 5 thumbnails, page number printed under each
for (const b of BOOKS) {
  const ps = pages.filter((p) => p.book_id === b && have.has(p.id));
  for (let s = 0; s * 30 < ps.length; s++) {
    const chunk = ps.slice(s * 30, s * 30 + 30), W = 260, H = 340;
    const comps = [];
    for (const [i, p] of chunk.entries()) {
      const th = await sharp(path.join(DIR, `${p.id}.jpg`)).resize(W, H - 30, { fit: 'contain', background: '#fff' }).toBuffer();
      const x = (i % 6) * W, y = Math.floor(i / 6) * H;
      comps.push({ input: th, left: x, top: y });
      comps.push({ input: Buffer.from(`<svg width="${W}" height="30"><text x="10" y="22" font-size="22" font-family="sans-serif" fill="red">p${p.page_number}</text></svg>`), left: x, top: y + H - 30 });
    }
    await sharp({ create: { width: 6 * W, height: 5 * H, channels: 3, background: '#ddd' } }).composite(comps).jpeg({ quality: 70 }).toFile(path.join(DIR, 'sheets', `${b}-${s}.jpg`));
  }
}
console.log('sheets done');
