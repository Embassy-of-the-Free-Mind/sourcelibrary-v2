#!/usr/bin/env node
// PRIOR ART: scripts/eval/lane-judge-sampler.mjs (lane_judge_verdicts, read-only) and the lane's own Kanripo screen
// (pages.ocr.qa_screen, written by paddle-zh-lane.mjs). This joins every Opus verdict on a Paddle-read Chinese page to
// that page's stored screen, for #6871: inside the dice < 0.90 queue, does any stored number split good from bad?
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient, ObjectId } = require('mongodb');
const c = await MongoClient.connect(process.env.MONGODB_URI);
const db = c.db('bookstore');
// all origins: test rows (the router tests of each fixer) are the point here; every row keeps its origin, and nothing is exported as live evidence
const V = await db.collection('lane_judge_verdicts').find({ kind: 'item', $or: [{ route: /^paddle/ }, { cell: /zh|chinese|siku/i }] }, { projection: { raw: 0, usage: 0 } }).toArray();
const ids = [...new Set(V.map((v) => v.page_id))];
const P = new Map();
for (let i = 0; i < ids.length; i += 500) {
  const ch = ids.slice(i, i + 500);
  for await (const p of db.collection('pages').find({ $or: [{ id: { $in: ch } }, { _id: { $in: ch.filter((x) => /^[0-9a-f]{24}$/.test(x)).map((x) => new ObjectId(x)) } }] },
    { projection: { id: 1, 'ocr.qa_screen': 1, 'ocr.pipeline': 1, 'ocr.source': 1, 'ocr.model': 1, 'ocr.text_hash': 1, 'ocr.content_hash': 1, 'ocr.updated_at': 1, 'ocr.data': 1 } }).batchSize(1000)) {
    const han = (p.ocr?.data || '').replace(/[^\p{Script=Han}]/gu, '').length;
    const q = { ...p, ocr: { ...p.ocr, data: undefined }, han };
    P.set(String(p.id), q); P.set(String(p._id), q);
  }
}
const rows = V.map((v) => {
  const p = P.get(v.page_id); const d = v.verdict?.defects ?? [];
  return { id: v._id, lane: v.lane, origin: v.origin ?? 'live', cell: v.cell, route: v.route, page_id: v.page_id, book_id: v.book_id, stratum: v.draw?.stratum ?? null, judged_at: v.judged_at,
    accept: v.verdict?.accept ?? null, fidelity: v.verdict?.fidelity ?? null, wrong_text: d.some((x) => x.severity === 'wrong_text'), classes: d.filter((x) => x.severity !== 'cosmetic').map((x) => x.class),
    judged_text_hash: v.text_hash ?? null, page_hash: p?.ocr?.text_hash ?? p?.ocr?.content_hash ?? null, pipeline: p?.ocr?.pipeline ?? null, source: p?.ocr?.source ?? null, model: p?.ocr?.model ?? null, han: p?.han ?? null, qa_screen: p?.ocr?.qa_screen ?? null, draw: v.draw ?? null };
});
fs.writeFileSync(process.argv[2], JSON.stringify(rows).replace(/\},\{"id"/g, '},\n{"id"'));
const t = {}; for (const r of rows) { const k = `${r.lane} | ${r.cell} | ${r.route}`; t[k] ??= [0, 0, 0]; t[k][0]++; t[k][1] += r.accept ? 1 : 0; t[k][2] += r.qa_screen ? 1 : 0; }
for (const [k, v] of Object.entries(t).sort((a, b) => b[1][0] - a[1][0])) console.log(v.join('\t'), k);
console.log(JSON.stringify(rows.find((r) => r.qa_screen && r.lane === 'confidence-7866'), null, 1));
await c.close();
