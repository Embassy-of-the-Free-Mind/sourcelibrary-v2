#!/usr/bin/env node
// v3#1395: the Opus judge's verdicts on the STORED (served) English of the drawn pages, in book_checks through
// recordPageVerdicts (method paired-arm-stored-english v1, reader_warning false). The three arms' reads were never
// served when judged, so they are not recorded as checks of the page.
// PRIOR ART: scripts/eval/english-repair-342/record-checks.mjs (the same recorder for #342's baseline arm; this reads
//   this test's key and set files and keeps the rubric grade on each defect).
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/pali-cell-1395/record-checks.mjs --out=RUN [--apply]
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts, readMethod } from '../../lib/book-checks.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = path.resolve(arg('out')), apply = process.argv.includes('--apply');
const METHOD = 'paired-arm-stored-english';
const jsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const vs = new Map(jsonl(path.join(OUT, 'judge', 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
const key = JSON.parse(fs.readFileSync(path.join(OUT, 'judge', 'key.json'), 'utf8')).filter((k) => k.route === 'stored' && k.kind === 'item');
const verdicts = [];
for (const k of key) {
  const v = vs.get(k.id);
  if (!v) continue;
  const st = JSON.parse(fs.readFileSync(path.join(OUT, 'stored', `${k.page_id}.json`), 'utf8'));
  const bad = (v.defects || []).filter((d) => d.severity === 'wrong_text' || d.severity === 'misleads');
  const wrongPage = (v.defects || []).some((d) => d.class === 'I1');
  verdicts.push({ page_id: k.page_id, note: String(v.reader_note || ''),
    outcome: bad.length || wrongPage ? 'serious' : (v.defects || []).length ? 'minor' : 'clean',
    page_verdict: bad.some((d) => d.severity === 'wrong_text') ? 'fix' : bad.length || wrongPage ? 'caveat' : 'show',
    verdict: v.accept ? 'accepted' : 'not accepted', ...(wrongPage ? { wrong_page: true } : {}),
    errors: bad.map((d) => ({ stage: 'translation', ...(d.class ? { class: d.class } : {}), problem: `${d.severity}: ${d.what ?? ''} «${String(d.quote ?? '').slice(0, 200)}»`.slice(0, 600) })),
    defects: (v.defects || []).map((d) => ({ ...d, ...(d.severity_v2 && { severity_v2: d.severity_v2, severity_v2_sure: d.sure === true }) })),
    judged: { ocr: st.ocr, translation: st.translation } });
}
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
try {
  const r = await recordPageVerdicts(c.db('bookstore'), {
    method_id: METHOD, method_version: readMethod(METHOD).version, run_id: 'pali-cell-1395-2026-11-30', checked_at: new Date(),
    selection: 'random', stages: ['translation'], reader: { kind: 'model', model: 'claude -p --model opus', image_opened: true },
    evidence_path: 'scripts/eval/route-judge-6740/results/pali-cell-1395/', reader_warning: false, exposure: 'live',
    note: 'Baseline of the #1395 Pali translation cell test: the served English judged blind against the page image beside three new reads (Opus, Sonnet, agy Flash low); seeded draw of printed Pali books, 1-2 interior pages per book.',
    frame: { test: 'pali-cell-1395', pages_drawn: key.length },
    verdicts }, { apply, contain: false });
  const res = { apply, verdicts: verdicts.length, rows: r.rows.length, inserted: r.inserted, already: r.already, failed: r.failed,
    verdict_counts: r.rows.reduce((m, x) => ({ ...m, [x.verdict]: (m[x.verdict] || 0) + 1 }), {}) };
  fs.writeFileSync(path.join(OUT, `record-checks${apply ? '' : '-dry'}.json`), JSON.stringify(res, null, 1));
  console.log(JSON.stringify({ ...res, failed: r.failed.slice(0, 5), n_failed: r.failed.length }));
} finally { await c.close(); }
