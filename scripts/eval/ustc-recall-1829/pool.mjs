/**
 * v3 #1829, step 1 input. Builds the withheld pool from the gate files (seed gate-1804) and, for each
 * book, fetches the leaves a reader needs to find the title page: the leaves OCR tagged as a title page
 * (at most two) and a tagged colophon; where nothing is tagged, the first three leaves with printed
 * words (pickLeaves); where there is no OCR at all, the first six leaves. Images at 1600 px long side.
 * Each book gets an opaque uid (sha256 of seed:book_id), because the reader's folder is named after it.
 *
 *   node --env-file=<env> scripts/eval/ustc-recall-1829/pool.mjs <gate-dir> <work-dir>
 *   → <work-dir>/pool.jsonl (book, stratum, uid, leaves, images) and <work-dir>/img/<uid>-<n>.jpg
 *
 * Reads Mongo (books, pages) only. The five #1829 books are always in, as the positive control.
 *
 * PRIOR ART: /root/sourcelibrary/_tmp-imgcheck-fetch.mjs (scratch fetcher, its sizing and sharp step
 * copied); scripts/eval/lib/page-descriptor.mjs loadPageImage (one URL, no leaf choice);
 * scripts/catalog-coverage/ustc-imprint-check.mjs pickLeaves (imported, not copied).
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { MongoClient } from 'mongodb';
import { pickLeaves, FRONT_LEAVES, BACK_LEAVES } from '../../catalog-coverage/ustc-imprint-check.mjs';
import { proseOf } from '../../lib/leaf-alignment.mjs';
import { stratum, POOL } from './pool-def.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';

export const CONTROLS = { '6a084fc215c643eb1af45b1d': 851768, '69b2ff7be5d6d64d8e1968f0': 679547, '6a4dcc78b076ce3e1164b6b2': 2035426, '6a908ff10f0bff48dccbaa2d': 3103343, '6a517a3b7b27c8e8d57f2167': 669128 };
const [, , GATE, WORK] = process.argv;
if (!GATE || !WORK) { console.error('usage: pool.mjs <gate-dir> <work-dir>'); process.exit(1); }
const rj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const P = rj(`${GATE}/p500.jsonl`), J = new Map(rj(`${GATE}/jfinal.jsonl`).map((r) => [r.book_id, r]));
const uidOf = (id) => crypto.createHash('sha256').update(`ustc-recall-1829:${id}`).digest('hex').slice(0, 12);
fs.mkdirSync(`${WORK}/img`, { recursive: true });

const rows = [];
for (const p of P) {
  const s = stratum(p, J.get(p.book_id));
  if (POOL.has(s) || s === 'unparsed' || CONTROLS[p.book_id]) rows.push({ ...p, gate_candidates: p.candidates, candidates: undefined, stratum: s, control: CONTROLS[p.book_id] ?? null, gate_verdict: J.get(p.book_id)?.verdict ?? null, gate_sn: J.get(p.book_id)?.sn ?? null, uid: uidOf(p.book_id) });
}
console.log(`pool rows ${rows.length}`);

const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
const pages = client.db('bookstore').collection('pages');
const proj = { projection: { page_number: 1, 'ocr.data': 1, cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1, photo: 1 } };
// Split-aware pick. The 2026-12-04 run used a hand-rolled field order instead:
// 2 of 198 images were split pages, both manuscripts with no gain, so the result is unchanged (#1829).
const urlOf = (p) => getPageSource(p);
const sized = (u) => (/\/full\/(full|max)\/0\/default\.jpg$/.test(u) ? u.replace(/\/full\/(full|max)\/0\//, '/full/!1600,1600/0/') : u);
async function fetchImg(u, f) {
  if (fs.existsSync(f)) return true;
  for (const url of [...new Set([sized(u), u])]) {
    for (let a = 0; a < 3; a++) {
      try {
        const res = await fetch(url, { headers: { 'user-agent': 'sourcelibrary-eval/ustc-recall-1829' }, signal: AbortSignal.timeout(90000) });
        if (res.status === 429) { await new Promise((r) => setTimeout(r, 5000 * (a + 1))); continue; }
        if (!res.ok) break;
        await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toFile(f);
        return true;
      } catch { /* next attempt */ }
    }
  }
  return false;
}
const out = [];
let k = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (k < rows.length) {
    const r = rows[k++];
    const front = await pages.find({ book_id: r.book_id }, proj).sort({ page_number: 1 }).limit(FRONT_LEAVES).toArray();
    const back = (await pages.find({ book_id: r.book_id }, proj).sort({ page_number: -1 }).limit(BACK_LEAVES).toArray()).reverse();
    const byN = new Map([...front, ...back].map((p) => [p.page_number, p]));
    const tag = (p) => proseOf(p.ocr?.data).tag;
    const titles = front.filter((p) => /^title/.test(tag(p) ?? '')).slice(0, 2).map((p) => p.page_number);
    const colo = back.filter((p) => tag(p) === 'colophon').slice(-1).map((p) => p.page_number);
    let ns, how;
    if (titles.length) { ns = [...titles, ...colo]; how = 'tagged'; }
    else {
      const picked = pickLeaves(front, back).map((l) => l.n).filter((n) => front.some((p) => p.page_number === n)).slice(0, 3);
      if (picked.length) { ns = [...picked, ...colo]; how = 'first-with-words'; } else { ns = front.slice(0, 6).map((p) => p.page_number); how = 'no-ocr'; }
    }
    ns = [...new Set(ns)].slice(0, 6);
    const images = [], leaves = [];
    for (const n of ns) {
      const p = byN.get(n); const u = p && urlOf(p); if (!u) continue;
      const f = `${WORK}/img/${r.uid}-${n}.jpg`;
      if (await fetchImg(u, f)) { images.push(f); leaves.push(n); }
    }
    out.push({ ...r, leaves, images, leaf_choice: how });
    console.log(r.uid, r.stratum, how, `${images.length}/${ns.length} images`);
  }
}));
await client.close();
fs.writeFileSync(`${WORK}/pool.jsonl`, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
const t = {}; for (const r of out) t[r.leaf_choice] = (t[r.leaf_choice] || 0) + 1;
console.log(JSON.stringify({ books: out.length, no_images: out.filter((r) => !r.images.length).length, leaf_choice: t }));
