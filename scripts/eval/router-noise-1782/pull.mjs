#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-evidence.mjs export — the same store read whole, but it keeps one row per (route, text),
// drops judge identity, run and repeat, and maps to rules.json cells only; a variance split needs exactly the rows it
// folds together. scripts/eval/estimator/pooled-quality/build-table.mjs (#6557) reads book_checks + this store for a
// serious/not outcome with no judge or repeat facet. Searched scripts/eval/INDEX.md lib table, git grep lane_judge_verdicts.
/**
 * router-noise (#1782) step 0: every row of lane_judge_verdicts, projected to the facets a variance split needs,
 * written to $JOB_SCRATCH/router-noise/rows.jsonl.gz. Read-only on Mongo.
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/router-noise-1782/pull.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { verdictQuery, COLLECTION, originOf } from '../lib/judge-rows.mjs';

const OUT = path.join(process.env.JOB_SCRATCH || '/tmp', 'router-noise');
fs.mkdirSync(OUT, { recursive: true });
const SEVW = { cosmetic: 1, misleads: 5, wrong_text: 25 }; // correction-pass-7818 SEVERITY_WEIGHTS.main (MQM 1/5/25)

const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
// all origins: the variance split needs live AND test rows; origin is kept on every row and reported apart (PREREG.md).
const col = c.db('bookstore').collection(COLLECTION);
const cur = col.find(verdictQuery({}, { tests: true }), {
  projection: {
    origin: 1, selection: 1, kind: 1, page_id: 1, book_id: 1, cell: 1, route: 1, lane: 1, lang: 1, task: 1, script_type: 1,
    'test.id': 1, 'test.arm': 1, 'test.rep': 1, 'test.stratum': 1, 'judge.model': 1, 'judge.model_reported': 1, 'judge.by': 1,
    'judge.instrument': 1, 'judge.prompt_sha': 1, 'verdict.accept': 1, 'verdict.fidelity': 1, 'verdict.defects.severity': 1,
    'outcome.accept': 1, text_hash: 1, 'write.text_hash': 1, 'write.model': 1, draft_model: 1, run_id: 1, judged_at: 1,
    'router.cell': 1, 'router.route': 1, served_router: 1, exposure: 1, draw: 1, stratum: 1, sampled_at: 1, created_at: 1, 'test.judged_at': 1,
  },
}).batchSize(1000);
const gz = zlib.createGzip();
gz.pipe(fs.createWriteStream(path.join(OUT, 'rows.jsonl.gz')));
let n = 0;
const seenPages = new Set(), seenBooks = new Set();
for await (const r of cur) {
  if (r.page_id) seenPages.add(r.page_id);
  if (r.book_id) seenBooks.add(r.book_id);
  const sev = (r.verdict?.defects || []).map((d) => d?.severity).filter(Boolean);
  const acc = r.outcome?.accept ?? r.verdict?.accept ?? null;
  gz.write(JSON.stringify({
    id: r._id, origin: originOf(r), selection: r.selection ?? null, kind: r.kind ?? null, page: r.page_id, book: r.book_id,
    cell: r.cell ?? null, route: r.route ?? null, rcell: r.router?.cell ?? null, rroute: r.router?.route ?? null,
    lane: r.lane ?? null, lang: r.lang ?? null, task: r.task ?? 'ocr', script: r.script_type ?? null,
    test: r.test?.id ?? null, arm: r.test?.arm ?? null, rep: r.test?.rep ?? null,
    judge: r.judge?.model_reported || r.judge?.model || r.judge?.by || null, instrument: r.judge?.instrument ?? null,
    prompt: r.judge?.prompt_sha ?? null, accept: typeof acc === 'boolean' ? acc : null, fidelity: r.verdict?.fidelity ?? null,
    nsev: sev.length, wsev: sev.reduce((s, x) => s + (SEVW[x] || 0), 0), wt: sev.includes('wrong_text'),
    hasDefects: Array.isArray(r.verdict?.defects), text: r.text_hash ?? r.write?.text_hash ?? null,
    srv: r.served_router ? (r.served_router.route ? { cell: r.served_router.cell, route: r.served_router.route } : { unmapped: r.served_router.unmapped }) : null,
    exposure: r.exposure ?? null, writer: r.write?.model ?? r.draft_model ?? null, run: r.run_id ?? null, draw: r.draw ?? null,
    at: r.judged_at ?? r.test?.judged_at ?? r.sampled_at ?? r.created_at ?? null,
  }) + '\n');
  n++;
}
gz.end();
console.log(`wrote ${n} rows to ${OUT}/rows.jsonl.gz`);
// Page facets, metadata only (no text is read): the stored hand and the models stamped on the current OCR and English,
// with their update times, so a verdict whose text was rewritten after it was judged can be told apart.
const ids = [...seenPages];
const pz = zlib.createGzip();
pz.pipe(fs.createWriteStream(path.join(OUT, 'pages.jsonl.gz')));
for (let i = 0; i < ids.length; i += 1000) {
  const ps = await c.db('bookstore').collection('pages').find({ id: { $in: ids.slice(i, i + 1000) } }, {
    projection: { _id: 0, id: 1, book_id: 1, page_number: 1, script_type: 1, 'ocr.model': 1, 'ocr.updated_at': 1, 'ocr.pipeline': 1,
      'translation.model': 1, 'translation.updated_at': 1, 'translation.pipeline': 1 },
  }).toArray();
  for (const p of ps) pz.write(JSON.stringify({ page: p.id, book: p.book_id, n: p.page_number ?? null, script: p.script_type ?? null,
    ocr_model: p.ocr?.model ?? null, ocr_at: p.ocr?.updated_at ?? null, ocr_pipe: p.ocr?.pipeline ?? null,
    tr_model: p.translation?.model ?? null, tr_at: p.translation?.updated_at ?? null, tr_pipe: p.translation?.pipeline ?? null }) + '\n');
}
pz.end();
const bids = [...seenBooks];
const bz = zlib.createGzip();
bz.pipe(fs.createWriteStream(path.join(OUT, 'books.jsonl.gz')));
for (let i = 0; i < bids.length; i += 1000) {
  const bs = await c.db('bookstore').collection('books').find({ id: { $in: bids.slice(i, i + 1000) } }, {
    projection: { _id: 0, id: 1, language: 1, published: 1, pages_count: 1 } }).toArray();
  for (const b of bs) bz.write(JSON.stringify({ book: b.id, language: b.language ?? null, published: b.published ?? null, pages: b.pages_count ?? null }) + '\n');
}
bz.end();
await c.close();
console.log(`pages ${ids.length}, books ${bids.length}`);
