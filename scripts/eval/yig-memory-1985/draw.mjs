// draw.mjs — seeded page draw for the Yigdzin memorisation test (v3 #1985). Read-only on Mongo.
// PRIOR ART: scripts/eval/nalanda-readiness/sample_tib_redraw.mjs (drew the 2026-10-01 redraw this reuses; it draws
// fresh pages, this re-draws FROM its already-scored pages so the unmasked control has a known Derge score).
// Usage: node --env-file=<prod env> draw.mjs <outdir>
import { MongoClient } from 'mongodb';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
const OUT = process.argv[2]; fs.mkdirSync(`${OUT}/img`, { recursive: true });
const R = 'scripts/eval/results/tibetan-ocr-redraw-2026-10-01';
const rd = f => fs.readFileSync(`${R}/${f}`, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const meta = Object.fromEntries(rd('tib-sample-meta.jsonl').map(r => [r.id, r]));
const scores = Object.fromEntries(rd('scores.jsonl').map(r => [r.id, r]));
const h = id => createHash('sha256').update('1985:' + id).digest('hex');
const CANON = /kanjur|rgyud 'bum|rnying rgyud|^bum |rgyud bcu bdun/i;
const kang = Object.values(meta).filter(m => m.stratum === 'bl-kanjur' && (scores[m.id]?.identity ?? 0) >= 0.85)
  .sort((a, b) => h(a.id).localeCompare(h(b.id))).slice(0, 30);
const nonc = Object.values(meta).filter(m => m.stratum === 'bl-other' && m.arm === 'bdrc-yigdzin-v1' && !CANON.test(m.title))
  .sort((a, b) => h(a.id).localeCompare(h(b.id)));
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db(process.env.MONGODB_DB || 'bookstore');
const out = fs.createWriteStream(`${OUT}/sample.jsonl`);
for (const [stratum, list] of [['kangyur', kang], ['noncanon', nonc]]) {
  for (const m of list) {
    const p = await db.collection('pages').findOne({ book_id: m.book_id, page_number: m.page_number });
    const pid = p.id || String(p._id);
    const wood = await db.collection('page_revisions').find({ page_id: pid, field: 'ocr', model: /woodblock/ })
      .sort({ created_at: -1 }).limit(1).toArray();
    const url = p.photo || `https://images.sourcelibrary.org/archived/${m.book_id}/${m.page_number}.jpg`;
    const res = await fetch(url, { headers: { 'User-Agent': 'sourcelibrary-eval' } });
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(`${OUT}/img/${m.id}.jpg`, buf);
    out.write(JSON.stringify({ id: m.id, stratum, title: m.title, book_id: m.book_id, page_number: m.page_number,
      page_id: pid, photo: url, img_bytes: buf.length, http: res.status,
      redraw: scores[m.id] ?? null, served_model: p.ocr?.model, served_text: p.ocr?.data ?? '',
      wood_model: wood[0]?.model ?? null, wood_text: wood[0]?.data ?? null }) + '\n');
  }
}
out.end(); await c.close();
console.log(`kangyur ${kang.length} noncanon ${nonc.length}`);
