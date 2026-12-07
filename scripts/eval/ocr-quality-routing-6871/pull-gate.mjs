#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/results/euro-route-gate-6871/{es19,fr19}/ (key + Opus verdicts of the 60
// route-gate pages; never ingested into lane_judge_verdicts, so pull-euro.mjs does not see them). This reads those
// files and the pages' stamped change share, in pull-euro.mjs's row shape. Read-only.
import { createRequire } from 'module';
import fs from 'fs';
import zlib from 'zlib';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient, ObjectId } = require('mongodb');
const base = 'scripts/eval/route-judge-6740/results/euro-route-gate-6871';
const rows = [];
for (const cell of ['es19', 'fr19']) {
  const key = JSON.parse(fs.readFileSync(`${base}/${cell}/key.json`, 'utf8')).filter((k) => k.kind === 'item');
  const ver = new Map(zlib.gunzipSync(fs.readFileSync(`${base}/${cell}/verdicts-opus.jsonl.gz`)).toString().trim().split('\n').map((l) => JSON.parse(l)).map((v) => [v.id, v]));
  for (const k of key) {
    const v = ver.get(k.judged_as)?.verdict; if (!v) continue;
    const d = v.defects ?? [];
    rows.push({ id: k.judged_as, lane: 'gate:euro-route-gate-6871', origin: 'gate', cell, route: k.route, page_id: k.page_id, book_id: k.book_id, stratum: 'random', mode: null,
      accept: v.accept, fidelity: v.fidelity, wrong_text: d.some((x) => x.severity === 'wrong_text'), misleads: d.some((x) => x.severity === 'misleads'), classes: d.filter((x) => x.severity !== 'cosmetic').map((x) => x.class) });
  }
}
const c = await MongoClient.connect(process.env.MONGODB_URI);
const ids = rows.map((r) => r.page_id);
const P = new Map();
for await (const p of c.db('bookstore').collection('pages').find({ $or: [{ id: { $in: ids } }, { _id: { $in: ids.map((x) => new ObjectId(x)) } }] }, { projection: { id: 1, 'ocr.pipeline': 1, 'ocr.engine.input.draft.change_share': 1 } }).batchSize(1000)) { P.set(String(p.id), p); P.set(String(p._id), p); }
for (const r of rows) { const p = P.get(r.page_id); r.page_pipeline = p?.ocr?.pipeline ?? null; r.change_share = p?.ocr?.engine?.input?.draft?.change_share ?? null; }
fs.writeFileSync(process.argv[2], JSON.stringify(rows).replace(/\},\{/g, '},\n{'));
console.log(rows.length, 'gate rows', rows.filter((r) => r.change_share != null).length, 'with a change share');
await c.close();
