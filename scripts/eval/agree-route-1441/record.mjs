#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/judge-verdicts-to-book-checks.mjs (judged-pages: same judge, reads lane_judge_verdicts,
// not a result folder; its checkFields mapping is reused) and scripts/batch/reader-request-check.mjs recordRouteChecks
// (another method). This one carries #1441's stored-read verdicts from the result folder into book_checks.
/**
 * Record the Opus verdicts on the stored 3 Flash read (arm 3flash, kind item) under method agree-route-1441
 * (scripts/eval/methods/agree-route-1441.md) through recordPageVerdicts(). The judged text is the text frozen at the
 * draw (sample.json), so a page rewritten since is recorded as changed_since_check by the recorder itself.
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/agree-route-1441/record.mjs --run=DIR [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts } from '../../lib/book-checks.mjs';
import { checkFields } from '../../maintenance/judge-verdicts-to-book-checks.mjs';

const arg = (n) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3);
const RUN = arg('run'); const APPLY = process.argv.includes('--apply');
const key = JSON.parse(fs.readFileSync(path.join(RUN, 'key.json'), 'utf8'));
const sample = new Map(JSON.parse(fs.readFileSync(path.join(RUN, 'sample.json'), 'utf8')).pages.map((p) => [p.page_id, p]));
const V = new Map(fs.readFileSync(path.join(RUN, 'verdicts-opus.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => [r.id, r]));

const verdicts = [];
let at = 0;
for (const k of key.filter((x) => x.kind === 'item' && x.route === '3flash')) {
  const r = V.get(k.judged_as); const s = sample.get(k.page_id);
  if (!r || !s) continue;
  at = Math.max(at, Date.parse(r.at) || 0);
  const f = checkFields([{ page_number: k.page_number, verdict: r.verdict }]);
  const fid = r.verdict.fidelity;
  const finding = f.page_findings[0];
  verdicts.push({
    page_id: k.page_id,
    outcome: fid <= 3 ? 'serious' : fid === 4 ? 'minor' : 'clean',
    page_verdict: f.verdict,
    verdict: r.verdict.accept ? 'pass' : 'fail',
    note: `fidelity ${fid}, ${r.verdict.accept ? 'accepted' : 'not accepted'}${r.verdict.reader_note ? `: ${r.verdict.reader_note}` : ''}`,
    ...(finding?.wrong_page ? { wrong_page: true } : {}),
    errors: finding?.errors ?? [],
    defects: f.page_notes[0].defects,
    judged: { ocr: s.text },
  });
}
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  // Stage ocr only: the English was not judged, but judgedProvenance() compares both fields, so the page's current
  // English is passed through and only the OCR (frozen at the draw) decides whether the page changed since the check.
  const live = new Map((await db.collection('pages').find({ id: { $in: verdicts.map((v) => v.page_id) } }, { projection: { id: 1, 'translation.data': 1 } }).toArray()).map((p) => [p.id, p.translation?.data ?? '']));
  for (const v of verdicts) v.judged.translation = live.get(v.page_id) ?? '';
  const out = await recordPageVerdicts(db, {
    method_id: 'agree-route-1441', method_version: 1, run_id: 'agree-route-1441-2026-11-30', checked_at: new Date(at || Date.now()),
    selection: 'random', stages: ['ocr'], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true },
    evidence_path: 'scripts/eval/route-judge-6740/results/agree-route-1441/verdicts-opus.jsonl', reader_warning: false,
    frame: { cell: 'latin-flash3/print', route: '3flash', issue: 1441 }, exposure: 'live',
    note: '#1441 agreement-routing draw: the route judge on the stored 3 Flash read, one page per book', verdicts,
  }, { apply: APPLY });
  const changed = out.rows.filter((r) => (r.text_provenance || []).some((t) => t.changed_since_check)).length;
  console.log(JSON.stringify({ apply: APPLY, verdicts: verdicts.length, rows: out.rows.length, inserted: out.inserted, already: out.already, changed_since_check: changed, failed: out.failed }, null, 1));
} finally { await client.close(); }
