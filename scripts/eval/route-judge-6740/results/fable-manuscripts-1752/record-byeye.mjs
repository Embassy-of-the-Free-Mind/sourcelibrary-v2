#!/usr/bin/env node
// PRIOR ART: scripts/batch/reader-request-check.mjs recordRouteChecks — records a route's Opus checks through
// recordPageVerdicts, but for the reader-request lane's own check output (checks.json); here the rows come from this
// test's write-selection.json and byeye-written.jsonl, one run id per cell (method fable-manuscript-cell-1752).
// usage: node --env-file=.env.production.local record-byeye.mjs [--apply]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts } from '../../../../lib/book-checks.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), APPLY = process.argv.includes('--apply');
const sel = JSON.parse(fs.readFileSync(path.join(here, 'write-selection.json'), 'utf8'));
const eye = new Map(fs.readFileSync(path.join(here, 'byeye-written.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.page_id, r]));
const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db(process.env.MONGODB_DB || 'bookstore');
// Only pages whose stored text is now a #1752 run's write (the image-set gate refused one selected page).
const written = new Set((await db.collection('page_revisions').find({ run_id: /^fable-ms-1752-.*-ocr$/ }, { projection: { page_id: 1 } }).toArray()).map((r) => r.page_id));
const pages = new Map((await db.collection('pages').find({ id: { $in: sel.map((r) => r.page_id) } }, { projection: { id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p]));
for (const cell of [...new Set(sel.map((r) => r.cell))]) {
  const rows = sel.filter((r) => r.cell === cell && written.has(r.page_id) && eye.has(r.page_id));
  const verdicts = rows.map((r) => {
    const fid = r.chosen_opus_judge[1];
    return { page_id: r.page_id, outcome: fid >= 5 ? 'clean' : 'minor', page_verdict: fid >= 5 ? 'show' : 'caveat', verdict: 'pass',
      note: `written (${r.route}): ${eye.get(r.page_id).note}`.slice(0, 900), errors: [], defects: [], judged: { ocr: pages.get(r.page_id)?.ocr?.data } };
  });
  const out = await recordPageVerdicts(db, {
    method_id: 'fable-manuscript-cell-1752', method_version: 1, run_id: `fable-ms-1752-${cell.replace(/-ms-1752$/, '')}`, checked_at: new Date(),
    selection: 'picked', stages: ['ocr'], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true },
    evidence_path: 'scripts/eval/route-judge-6740/results/fable-manuscripts-1752/byeye-written.jsonl', reader_warning: false,
    frame: { cell, issue: 1752 }, note: `#1752 Fable manuscript cell test (${cell}): five places of the written read checked against the image`, verdicts,
  }, { apply: APPLY });
  console.log(cell, { pages: verdicts.length, rows: out.rows.length, inserted: out.inserted, already: out.already, failed: out.failed.slice(0, 3) });
}
await c.close();
