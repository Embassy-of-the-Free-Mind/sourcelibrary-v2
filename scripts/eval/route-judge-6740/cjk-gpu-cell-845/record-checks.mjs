#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/persian-cell-851/record-checks.mjs — the same mapping from route-judge
// verdicts to recordPageVerdicts. This one reads the judged text from packet.json (the reads live in $JOB_SCRATCH)
// and records the #845 GPU arms, one run id per arm.
/**
 * Record the #845 GPU cell test's Opus-judge verdicts in book_checks (method cjk-gpu-cell-845 v1, reader_warning false).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/route-judge-6740/cjk-gpu-cell-845/record-checks.mjs \
 *        [--results=scripts/eval/route-judge-6740/results/cjk-gpu-cell-845] [--apply]
 * Without --apply it builds every row and writes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts, readMethod } from '../../../lib/book-checks.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const RES = path.resolve(arg('results') || 'scripts/eval/route-judge-6740/results/cjk-gpu-cell-845'), apply = process.argv.includes('--apply');
const METHOD = 'cjk-gpu-cell-845';
const ARMS = { 'arm-n': 'NDL Koten OCR v3 (Japanese manuscript)', 'arm-p': 'PaddleOCR-VL-1.6 draft > agy gemini-3.8-flash-low correction (Korean print, Japanese print)' };
const vf = path.join(RES, 'verdicts-opus.jsonl.gz');
const vs = new Map(zlib.gunzipSync(fs.readFileSync(vf)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
const items = new Map(JSON.parse(fs.readFileSync(path.join(RES, 'packet.json'), 'utf8')).items.map((it) => [it.id, it]));
const key = JSON.parse(fs.readFileSync(path.join(RES, 'key.json'), 'utf8')).filter((k) => k.kind === 'item');

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const out = {};
try {
  for (const [route, label] of Object.entries(ARMS)) {
    const verdicts = [];
    for (const k of key.filter((x) => x.route === route)) {
      const v = vs.get(k.judged_as);
      const text = items.get(k.judged_as)?.text;
      if (!v || !text) throw new Error(`${route} ${k.page_id}: no verdict or no judged text`);
      const bad = (v.defects || []).filter((d) => d.severity === 'wrong_text' || d.severity === 'misleads');
      const wrongPage = (v.defects || []).some((d) => d.class === 'I1');
      verdicts.push({ page_id: k.page_id, note: `[${k.cell}, leaf ${k.unit.slice(-1)}] ${String(v.reader_note || '')}`.trim(),
        outcome: bad.length || wrongPage ? 'serious' : (v.defects || []).length ? 'minor' : 'clean',
        page_verdict: bad.some((d) => d.severity === 'wrong_text') ? 'fix' : bad.length || wrongPage ? 'caveat' : 'show',
        verdict: v.accept ? 'accepted' : 'not accepted', ...(wrongPage ? { wrong_page: true } : {}),
        errors: bad.map((d) => ({ stage: 'ocr', ...(d.class ? { class: d.class } : {}), problem: `${d.severity}: ${d.what ?? ''} «${String(d.quote ?? '').slice(0, 200)}»`.slice(0, 600) })),
        defects: v.defects || [], judged: { ocr: text, translation: '' } });
    }
    const r = await recordPageVerdicts(c.db('bookstore'), {
      method_id: METHOD, method_version: readMethod(METHOD).version, run_id: `cjk-gpu-cell-845-${route}`, checked_at: new Date(),
      selection: 'picked', stages: ['ocr'], reader: { kind: 'model', model: 'claude -p --model opus', image_opened: true },
      evidence_path: 'scripts/eval/route-judge-6740/results/cjk-gpu-cell-845/', reader_warning: false, exposure: 'live',
      note: `#845 GPU cell test, ${label}: a first read of one leaf judged blind against the leaf image, one page per book; the read was not written.`,
      frame: { test: 'cjk-gpu-cell-845', arm: route, cells: [...new Set(key.filter((x) => x.route === route).map((x) => x.cell))], pages_drawn: verdicts.length },
      verdicts }, { apply });
    out[route] = { verdicts: verdicts.length, rows: r.rows.length, inserted: r.inserted, already: r.already, n_failed: r.failed.length, failed: r.failed.slice(0, 5),
      verdict_counts: r.rows.reduce((m, x) => ({ ...m, [x.verdict]: (m[x.verdict] || 0) + 1 }), {}) };
  }
  fs.writeFileSync(path.join(RES, `record-checks${apply ? '' : '-dry'}.json`), JSON.stringify({ apply, ...out }, null, 1));
  console.log(JSON.stringify({ apply, ...out }));
} finally { await c.close(); }
