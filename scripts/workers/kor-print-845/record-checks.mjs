#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/cjk-gpu-opus-845/record-checks.mjs (the route test's Opus-judge verdicts in
// book_checks). This records the release's own by-eye gates instead, from a plain verdict file, under method kor-release-845.
/**
 * Record the kor-release-845 by-eye verdicts in book_checks (recordPageVerdicts; method kor-release-845, reader_warning false).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/workers/kor-print-845/record-checks.mjs \
 *        --verdicts FILE.jsonl --run gate1|spot [--apply]
 * FILE.jsonl: one row a page { page_id, show|caveat|fix in `page_verdict`, note, text? }. With no `text`, the stored
 * ocr.data is the text judged (spot check after the write). Without --apply nothing is written.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts, readMethod } from '../../lib/book-checks.mjs';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const file = arg('--verdicts'), run = arg('--run'), apply = argv.includes('--apply');
if (!file || !['gate1', 'spot'].includes(run)) { console.error('usage: record-checks.mjs --verdicts FILE --run gate1|spot [--apply]'); process.exit(2); }
const METHOD = 'kor-release-845';
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
try {
  const db = c.db('bookstore');
  const verdicts = [];
  for (const r of rows) {
    if (!['show', 'caveat', 'fix'].includes(r.page_verdict)) throw new Error(`${r.page_id}: page_verdict ${r.page_verdict}`);
    let text = r.text;
    if (text == null) text = (await db.collection('pages').findOne({ id: r.page_id }, { projection: { 'ocr.data': 1 } }))?.ocr?.data;
    if (!text) throw new Error(`${r.page_id}: no text to record as judged`);
    verdicts.push({ page_id: r.page_id, note: r.note || '', page_verdict: r.page_verdict,
      outcome: r.page_verdict === 'show' ? (r.minor ? 'minor' : 'clean') : 'serious',
      verdict: r.page_verdict === 'fix' ? 'not accepted' : 'accepted',
      errors: (r.errors || []).map((e) => ({ stage: 'ocr', ...e })), judged: { ocr: text, translation: '' } });
  }
  const res = await recordPageVerdicts(db, {
    method_id: METHOD, method_version: readMethod(METHOD).version, run_id: `kor-release-845-${run}`, checked_at: new Date(),
    selection: 'picked', stages: ['ocr'], reader: { kind: 'model', model: 'claude-opus-5-5 (session)', image_opened: true },
    evidence_path: 'scripts/eval/experiments/2026-11-25-kor-release-845.md', reader_warning: false,
    exposure: run === 'spot' ? 'live' : 'unrecorded',
    note: run === 'gate1'
      ? '#845 release gate 1: the release lane\'s candidate read of a Korean test leaf with no typed edition, by eye against the leaf image, before any write.'
      : '#845 release spot check: a written page, by eye against the page image, after the write.',
    frame: { test: 'kor-release-845', run, pages_drawn: verdicts.length }, verdicts }, { apply });
  const out = { apply, run, verdicts: verdicts.length, rows: res.rows.length, inserted: res.inserted, already: res.already, failed: res.failed };
  console.log(JSON.stringify(out));
  if (res.failed.length) process.exitCode = 1;
} finally { await c.close(); }
