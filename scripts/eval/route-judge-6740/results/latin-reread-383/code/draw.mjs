// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs + judge.mjs (the instrument; this is a one-off driver over it, not a new judge) and scripts/eval/router-confirm/confirm.mjs (draws fresh books and runs new OCR; this run reuses page_revisions, so no new reads).
// Draw: 200 Latin books already re-read by agy-reread-lite-7853, 40 per century stratum, one interior re-read page each.
// Arm "lite" = the stored Flash-Lite text the re-read replaced (newest page_revisions ocr row with a lite model);
// arm "agy" = the current text (ocr.pipeline agy-reread-lite-7853, gemini-3.8-flash-low@4). Seeded; no writes.
import fs from 'node:fs'; import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
const R = process.env.REPO, OUT = process.env.JOB_SCRATCH + '/run';
const lane = await import(R + '/scripts/batch/cli-ocr-lane.mjs');
const { getPageSource } = await import(R + '/scripts/lib/page-image-url.mjs');
const SEED = '383-latin-compare-2026-11-15';
const h = (s) => crypto.createHash('sha256').update(SEED + ':' + s).digest('hex');
const LITE = ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview'];
const stratum = (y) => (y == null ? null : y <= 1500 ? 'c15' : y <= 1600 ? 'c16' : y <= 1700 ? 'c17' : y <= 1800 ? 'c18' : 'c19+');
const BLANKET = /^#7263 Latin re-read lane, route agy-flash-low@4-read/;
const PER = Number(process.env.PER || 40), PAIR_PER = 6;
const rb = JSON.parse(fs.readFileSync(OUT + '/reread-books.json', 'utf8')).filter((r) => /^Latin/.test(r.book?.language || ''));
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const full = new Map((await db.collection('books').find({ id: { $in: rb.map((r) => r._id) } }).project({ id: 1, title: 1, author: 1, year: 1, published: 1, human_read_count: 1, language: 1, provider: 1 }).toArray()).map((b) => [b.id, b]));
const byS = {};
for (const r of rb) { const b = full.get(r._id); const s = stratum(lane.bookYear(b)); if (s) (byS[s] ||= []).push(b); }
for (const s in byS) byS[s].sort((a, b) => h(a.id).localeCompare(h(b.id)));
console.log(Object.fromEntries(Object.entries(byS).map(([k, v]) => [k, v.length])));
const sample = [], skipped = [];
for (const [s, list] of Object.entries(byS).sort()) {
  let got = 0, pairs = 0;
  for (const b of list) {
    if (got >= PER) break;
    const ps = await db.collection('pages').find({ book_id: b.id, 'ocr.pipeline': lane.REREAD_LANE }, { projection: { id: 1, book_id: 1, page_number: 1, page_type: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1, 'ocr.data': 1, 'ocr.model': 1, 'ocr.updated_at': 1 } }).toArray();
    const last = await db.collection('pages').countDocuments({ book_id: b.id });
    const cand = ps.filter((p) => p.page_number > 2 && p.page_number < last - 1).sort((a, z) => h(a.id).localeCompare(h(z.id)));
    let pick = null, lite = null;
    for (const p of cand.slice(0, 12)) {
      const revs = await db.collection('page_revisions').find({ page_id: p.id, field: 'ocr' }).sort({ created_at: -1 }).limit(5).toArray();
      const rv = revs[0] && LITE.includes(revs[0].model) && typeof revs[0].data === 'string' && revs[0].data.trim().length > 20 && BLANKET.test(revs[0].reason || '') ? revs[0] : null;
      if (rv && getPageSource(p) && p.ocr?.data?.trim()) { pick = p; lite = rv; break; }
    }
    if (!pick) { skipped.push({ book_id: b.id, s, why: cand.length ? 'no lite revision / image' : 'no interior re-read page' }); continue; }
    // the facing neighbour for the break subset: next page, else previous, also re-read, with its own lite revision
    let nb = null;
    if (pairs < PAIR_PER) {
      for (const d of [1, -1]) {
        const q = ps.find((p) => p.page_number === pick.page_number + d);
        if (!q) continue;
        const rv = (await db.collection('page_revisions').find({ page_id: q.id, field: 'ocr' }).sort({ created_at: -1 }).limit(5).toArray()).find((r, i) => i === 0 && LITE.includes(r.model) && typeof r.data === 'string' && BLANKET.test(r.reason || ''));
        if (rv && getPageSource(q)) { nb = { page_id: q.id, page_number: q.page_number, image_url: getPageSource(q), agy: q.ocr.data, lite: rv.data, lite_rev: String(rv._id) }; break; }
      }
      if (nb) pairs++;
    }
    sample.push({ stratum: s, book_id: b.id, title: b.title, author: b.author, year: lane.bookYear(b), tier: lane.rereadTier(b), provider: b.provider,
      page_id: pick.id, page_number: pick.page_number, image_url: getPageSource(pick), agy: pick.ocr.data, agy_model: pick.ocr.model, agy_at: pick.ocr.updated_at,
      lite: lite.data, lite_model: lite.model, lite_rev: String(lite._id), lite_rev_at: lite.created_at, lite_reason: lite.reason, neighbour: nb });
    got++;
  }
  console.log(s, 'drawn', got, 'pairs', pairs);
}
fs.writeFileSync(OUT + '/sample.json', JSON.stringify({ seed: SEED, drawn_at: new Date().toISOString(), skipped, pages: sample }, null, 1));
console.log('total', sample.length, 'skipped', skipped.length); await c.close();
