#!/usr/bin/env node
// PRIOR ART: scripts/eval/lane-judge-sampler.mjs (the store this reads: lane_judge_verdicts, read-only) and
// scripts/lib/draft-change-share.mjs (T3 #7263, the edit-size measure the lanes already stamp on each page as
// ocr.engine.input.draft.change_share). Neither joins the two: this is that join, for #6871's question "does the
// corrector's edit size flag wrong pages". No write of any kind.
/**
 * pull-euro.mjs OUT.json — every Opus verdict on a page written by a "GPU draft, then agy Flash-low with the image"
 * route, with the page's stamped change share. Run from the main checkout's env:
 *   node --env-file=<env> scripts/eval/ocr-quality-routing-6871/pull-euro.mjs scripts/eval/results/ocr-quality-routing-6871/euro-verdicts.json
 */
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(process.env.SL_ROOT ? `${process.env.SL_ROOT}/package.json` : `${process.cwd()}/package.json`);
const { MongoClient } = require('mongodb');
const out = process.argv[2];
const c = await MongoClient.connect(process.env.MONGODB_URI);
const db = c.db('bookstore');
// all origins: the cell tests' rows (origin test) are scored beside the live draws, each row keeps its origin and score-euro.py groups by it
const V = await db.collection('lane_judge_verdicts').find(
  { kind: 'item', route: /(pero|lighton|gpu)[^>]*>agy-flash-low|euro-gpu-agy-cell|gpu-print/ },
  { projection: { raw: 0, usage: 0 } }).toArray();
const ids = [...new Set(V.map((v) => v.page_id))];
const pages = new Map();
for (let i = 0; i < ids.length; i += 500) {
  const { ObjectId } = require('mongodb');
  const chunk = ids.slice(i, i + 500);
  const q = { $or: [{ id: { $in: chunk } }, { _id: { $in: chunk.filter((x) => /^[0-9a-f]{24}$/.test(x)).map((x) => new ObjectId(x)) } }] };
  for await (const p of db.collection('pages').find(q, { projection: { id: 1, book_id: 1, page_number: 1, 'ocr.pipeline': 1, 'ocr.model': 1, 'ocr.engine.input.draft': 1, 'ocr.updated_at': 1, 'ocr.text_hash': 1, 'ocr.content_hash': 1, script_type: 1 } }).batchSize(1000)) {
    pages.set(String(p.id ?? p._id), p); pages.set(String(p._id), p);
  }
}
const rows = V.map((v) => {
  const p = pages.get(v.page_id);
  const d = p?.ocr?.engine?.input?.draft ?? null;
  const defects = v.verdict?.defects ?? [];
  return {
    id: v._id, lane: v.lane, origin: v.origin ?? 'live', cell: v.cell, route: v.route, lang: v.lang, page_id: v.page_id, book_id: v.book_id,
    stratum: v.draw?.stratum ?? v.stratum ?? null, mode: v.draw?.mode ?? null, script_type: v.script_type ?? p?.script_type ?? null,
    judged_at: v.judged_at, accept: v.verdict?.accept ?? null, fidelity: v.verdict?.fidelity ?? null,
    wrong_text: defects.some((x) => x.severity === 'wrong_text'), misleads: defects.some((x) => x.severity === 'misleads'),
    classes: defects.filter((x) => x.severity !== 'cosmetic').map((x) => x.class),
    judged_text_hash: v.text_hash ?? v.write?.text_hash ?? null,
    page_pipeline: p?.ocr?.pipeline ?? null, change_share: d?.change_share ?? null, check_flag: d?.check_flag ?? null, draft_engine: d?.engine?.name ?? d?.model ?? null,
  };
});
fs.writeFileSync(out, JSON.stringify(rows, null, 0).replace(/\},\{/g, '},\n{'));
const t = {};
for (const r of rows) { const k = `${r.lane} | ${r.route} | ${r.stratum}`; t[k] ??= { n: 0, share: 0 }; t[k].n++; if (r.change_share != null) t[k].share++; }
console.log(rows.length, 'verdicts'); for (const [k, v] of Object.entries(t).sort((a, b) => b[1].n - a[1].n)) console.log(v.n, v.share, k);
const one = V.find((v) => v.draw); console.log(JSON.stringify(one?.draw));
await c.close();
