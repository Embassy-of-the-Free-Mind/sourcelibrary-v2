#!/usr/bin/env node
// PRIOR ART: scripts/eval/paddle-self-agree-6871/draw.mjs (draws NEW Siku pages with a Kanripo leaf as truth). This
// takes the pages #7866 already judged (zh-verdicts.json from pull-zh.mjs) so the truth is an Opus verdict from the
// image; it writes the manifest the same runner reads. Reads Mongo, writes files in DIR only.
/** node --env-file=<env> siku-prep.mjs <zh-verdicts.json> <DIR> */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient, ObjectId } = require('mongodb');
const [, , IN, DIR] = process.argv;
fs.mkdirSync(DIR, { recursive: true });
const rows = JSON.parse(fs.readFileSync(IN, 'utf8')).filter((r) => r.lane === 'confidence-7866' && r.route === 'paddle' && r.qa_screen?.status === 'screened' && r.qa_screen.dice != null);
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
// the verdict's write.text_sha is the content hash of the text the judge read
// all origins: a lookup by _id of rows pull-zh.mjs already chose (the #7866 study's own rows)
const sha = new Map((await db.collection('lane_judge_verdicts').find({ _id: { $in: rows.map((r) => r.id) } }, { projection: { 'write.text_sha': 1 } }).toArray()).map((v) => [v._id, v.write?.text_sha ?? null]));
const ids = rows.map((r) => r.page_id); const P = new Map();
for await (const p of db.collection('pages').find({ $or: [{ id: { $in: ids } }, { _id: { $in: ids.filter((x) => /^[0-9a-f]{24}$/.test(x)).map((x) => new ObjectId(x)) } }] }, { projection: { id: 1, 'ocr.data': 1, 'ocr.content_hash': 1, 'ocr.source': 1, 'ocr.engine.input.image_url': 1, 'ocr.engine.serving.layout': 1 } }).batchSize(1000)) { P.set(String(p.id), p); P.set(String(p._id), p); }
const out = []; let dropped = 0;
for (const r of rows) {
  const p = P.get(r.page_id); const src = p?.ocr?.engine?.input?.image_url;
  if (!p?.ocr?.data || !src || p.ocr.source !== 'paddle' || !sha.get(r.id) || sha.get(r.id) !== p.ocr.content_hash) { dropped++; continue; }
  out.push({ uid: `S${String(out.length + 1).padStart(3, '0')}`, pid: r.page_id, bid: r.book_id, dice: r.qa_screen.dice, stratum: r.stratum, accept: r.accept, wrong_text: r.wrong_text, classes: r.classes, judged_at: r.judged_at, src, stored_layout: p.ocr.engine?.serving?.layout ?? null, stored: p.ocr.data });
}
fs.writeFileSync(path.join(DIR, 'pages.json'), JSON.stringify(out, null, 1));
fs.writeFileSync(path.join(DIR, 'manifest.tsv'), out.map((x) => `${x.bid}\t${x.uid}\t${x.src}`).join('\n') + '\n');
console.log(`${out.length} pages (${dropped} dropped: the stored text is no longer the text judged, or no image URL) → ${DIR}`);
await c.close();
