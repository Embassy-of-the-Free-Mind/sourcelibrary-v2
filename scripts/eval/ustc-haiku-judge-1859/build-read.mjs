#!/usr/bin/env node
/**
 * v3 #1859: the blind by-eye packet. The reader sees our page images and USTC records, never a verdict, a model
 * name, or which arm chose what.
 *
 *   node --env-file=<checkout>/.env.production.local build-read.mjs --scope <scope.json> --gate <gate dir> --out <read dir> [--cap 60]
 *
 * Cases, in this order (book-level; rows whose OCR changed since the gate are left out):
 *   disagree  every row where Haiku and stored Sonnet show readers a different thing at edition scope
 *             (Haiku only, Sonnet only, different numbers);
 *   agree     rows where both show the same number, in sha256('haiku-gate-1859:'+book_id) order, until 40 Haiku
 *             edition rows have a by-eye result;
 *   known     3 positive controls: books the gate's reader already tied to one record, read again;
 *   decoy     3 controls as the gate built them: one book's images beside another sampled book's records.
 * A row whose book the gate's reader already judged WITH Haiku's record in front of it (`byeye-final.json`, and the
 * read3/read4 manifests for the records shown) is not read again: that result counts. A prior read that never
 * showed Haiku's record cannot judge it, so that book is read again.
 * Records shown: every candidate within ±1 year of any arm's pick, in a hash order. Images: the first 12 leaves,
 * the last 3, and every leaf any arm cited, as 1300-px JPEGs.
 *
 * PRIOR ART: build-read-gen.mjs (#1804 vis2 packet, R2 haiku-gate tgz) — one arm only; this one shows the union of
 * the arms' records so the reader cannot tell which was chosen, and reuses the gate's prior reads.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const argv = process.argv.slice(2);
const arg = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const GATE = arg('gate'), OUT = arg('out'), CAP = +arg('cap', 60), SEED = 'haiku-gate-1859';
const KEY = fs.existsSync('/root/.sl-internal-key') ? fs.readFileSync('/root/.sl-internal-key', 'utf8').trim() : null;
fs.mkdirSync(OUT, { recursive: true });
const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const scope = JSON.parse(fs.readFileSync(arg('scope'), 'utf8'));
const J = new Map(rl(`${GATE}/jfinal.jsonl`).map((r) => [r.book_id, r]));
const H = new Map(rl(arg('haiku')).map((r) => [r.book_id, r]));
const S2 = arg('sonnet2') ? new Map(rl(arg('sonnet2')).map((r) => [r.book_id, r])) : new Map();

// Prior by-eye results, with the records each prior reader was shown.
const eye = JSON.parse(fs.readFileSync(`${GATE}/byeye-final.json`, 'utf8'));
const shownTo = new Map();
for (const m of JSON.parse(fs.readFileSync(`${GATE}/read-manifest.json`, 'utf8'))) shownTo.set(m.cid, [String(m.sn)]);
for (const f of ['read3-manifest.json', 'read4-manifest.json']) for (const m of JSON.parse(fs.readFileSync(`${GATE}/${f}`, 'utf8'))) shownTo.set(m.cid, (m.recs ?? []).map(String));
const priorFor = (book, sn) => eye.filter((e) => e.book_id === book && (shownTo.get(e.cid) ?? []).includes(String(sn)));

const ok = scope.filter((x) => !x.haiku?.ocr_changed && x.haiku && x.haiku.scope !== 'absent');
const disagree = ok.filter((x) => (x.haiku.shown || x.stored.shown) && x.haiku.shown !== x.stored.shown);
const agree = ok.filter((x) => x.haiku.shown && x.haiku.shown === x.stored.shown).sort((a, b) => (h(`${SEED}:${a.book_id}`) < h(`${SEED}:${b.book_id}`) ? -1 : 1));
const cases = [], reuse = [];
for (const x of disagree) {
  const prior = x.haiku.shown ? priorFor(x.book_id, x.haiku.shown) : [];
  // A Sonnet-only row asks whether Sonnet's number was right (and so whether Haiku lost a right one): read it fresh
  // unless a prior read showed Sonnet's record.
  const priorS = x.stored.shown ? priorFor(x.book_id, x.stored.shown) : [];
  if (x.haiku.shown ? prior.length : priorS.length) reuse.push({ set: 'disagree', book_id: x.book_id, prior: x.haiku.shown ? prior : priorS });
  else cases.push({ set: 'disagree', x });
}
let haikuEd = disagree.filter((x) => x.haiku.shown).length;
for (const x of agree) {
  if (haikuEd >= 40) break;
  const prior = priorFor(x.book_id, x.haiku.shown);
  if (prior.length) reuse.push({ set: 'agree', book_id: x.book_id, prior }); else cases.push({ set: 'agree', x });
  haikuEd++;
}
const inSel = new Set([...cases.map((c) => c.x.book_id), ...reuse.map((r) => r.book_id)]);
// Positive controls: books a prior read tied to one record (single fit), at edition for both arms, not already selected.
const known = agree.filter((x) => !inSel.has(x.book_id)).filter((x) => eye.some((e) => e.book_id === x.book_id && e.eye === 'same_edition' && e.eye_unique && String(e.eye_sn) === x.haiku.shown)).slice(0, 3);
for (const x of known) { cases.push({ set: 'known', x }); inSel.add(x.book_id); }
// Decoys: images of the next 3 unselected agree books, records of the 3 after them.
const pool = agree.filter((x) => !inSel.has(x.book_id));
for (let i = 0; i < 3; i++) cases.push({ set: 'decoy', x: pool[i], recsFrom: pool[3 + i] });
const real = cases.filter((c) => c.set === 'disagree' || c.set === 'agree').length;
console.log({ disagree: disagree.length, agree_pool: agree.length, read: real, reused: reuse.length, known: known.length, decoys: 3, haiku_edition_with_eye: haikuEd });
if (real > CAP) { console.error(`over the cap: ${real} > ${CAP}`); process.exit(2); }

const picksOf = (id) => [J.get(id), H.get(id), S2.get(id)].filter((r) => r?.verdict === 'same_edition').map((r) => r.candidates.find((c) => String(c.sn) === String(r.sn))).filter(Boolean);
const leavesOf = (id) => [J.get(id), H.get(id), S2.get(id)].map((r) => r?.imprint_check?.leaf).filter((n) => n != null);
const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect(); const db = mc.db('bookstore');
const man = []; let n = 0;
for (const c of cases.sort((a, b) => (h(`o-${SEED}:${a.x.book_id}`) < h(`o-${SEED}:${b.x.book_id}`) ? -1 : 1))) {
  const id = c.x.book_id; const cid = `K${String(++n).padStart(2, '0')}`;
  const all = await db.collection('pages').find({ book_id: id }, { projection: { page_number: 1, cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1, photo: 1 } }).sort({ page_number: 1 }).toArray();
  const named = new Set(leavesOf(id));
  const pick = [...all.slice(0, 12), ...all.slice(-3), ...all.filter((p) => named.has(p.page_number))];
  const uniq = [...new Map(pick.map((p) => [p.page_number, p])).values()].sort((a, b) => a.page_number - b.page_number);
  const imgs = [];
  for (const p of uniq) {
    // The page itself, not the whole spread a split page was cut from. (The 2026-12-04 packet used a hand pick; 2 of its
    // 36 books, K12 and K29, have split or cropped pages, so their reader may have seen the spread: both are agree rows read right.)
    const url = getPageSource(p); if (!url) continue;
    try {
      let res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      // Some providers (e-rara) refuse a direct fetch from a box; the site's own image proxy serves the same file.
      if (!res.ok && KEY) res = await fetch(`https://sourcelibrary.org/api/image?url=${encodeURIComponent(url)}&w=1300&q=85`, { headers: { Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(90000) });
      if (!res.ok) continue;
      const f = `${OUT}/${cid}-leaf${String(p.page_number).padStart(3, '0')}.jpg`;
      await sharp(Buffer.from(await res.arrayBuffer())).resize({ width: 1300, height: 1300, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toFile(f); imgs.push(f); } catch { /* skip leaf */ }
  }
  const srcId = c.set === 'decoy' ? c.recsFrom.book_id : id;
  const picks = picksOf(srcId); const cands = J.get(srcId).candidates;
  const recs = cands.filter((o) => picks.some((p) => Math.abs(o.year - p.year) <= 1)).sort((a, b) => (h(`r1859:${a.sn}`) < h(`r1859:${b.sn}`) ? -1 : 1));
  man.push({ cid, set: c.set, book_id: id, records_from: srcId, recs: recs.map((o) => String(o.sn)), imgs, stored: c.x.stored.shown, haiku: c.x.haiku.shown });
  fs.appendFileSync(`${OUT}/q${n % 4}.txt`, `=== CASE ${cid}\nUSTC records (one of them, several, or none, is this printing):\n${recs.map((o) => `- sn ${o.sn} | ${o.author_1 ?? ''} | ${o.title} | imprint: ${o.imprint ?? ''} | place: ${o.place ?? ''} | printer: ${o.printer_1 ?? ''} | year: ${o.year} | ${o.format ?? ''} | ${o.pagination ?? ''}`).join('\n')}\nImages of our scan (the file name gives the scan leaf):\n${imgs.join('\n')}\n\n`);
}
fs.writeFileSync(`${OUT}/manifest.json`, JSON.stringify({ cases: man, reuse }, null, 1));
console.log(man.length, 'cases ·', man.map((m) => `${m.cid}:${m.imgs.length}`).join(' '));
await mc.close();
