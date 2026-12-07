// PRIOR ART: none — scripts/eval/glossed-layout-1005/ and scripts/eval/route-judge-6740/ searched; job-specific prompt builder / book_checks writer for #1032
// #1032 stage 2: the judged pages that were written, as one lane-spot-check row (scripts/lib/book-checks.mjs).
import fs from 'node:fs'; import { createRequire } from 'node:module';
const W = '/data/scratch/sl/sourcelibrary/.claude/worktrees/job-agy-example-1032';
const req = createRequire(W + '/package.json'); const { MongoClient } = req('mongodb');
const { recordPageVerdicts, readMethod } = await import(W + '/scripts/lib/book-checks.mjs');
const S = process.env.JOB_SCRATCH + '/s2'; const APPLY = process.argv.includes('--apply');
const key = JSON.parse(fs.readFileSync(S + '/judge/key.json', 'utf8'));
const vs = Object.fromEntries(fs.readFileSync(S + '/judge/verdicts.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.page_id, r]));
const written = [...JSON.parse(fs.readFileSync(S + '/write-opus.json', 'utf8')).map((id) => [id, 'O', 'arm-opus']), ...JSON.parse(fs.readFileSync(S + '/write-agy.json', 'utf8')).map((id) => [id, 'A', 'arm-agy'])];
// p.797 was judged in the examples run (judge-ex): the Opus read there is arm O.
const kx = JSON.parse(fs.readFileSync(S + '/judge-ex/key.json', 'utf8'));
const vx = Object.fromEntries(fs.readFileSync(S + '/judge-ex/verdicts.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.page_id, r]));
const verdicts = written.map(([id, arm, dir]) => {
  const k = vs[id] ? key[id] : kx[id]; const r = vs[id] || vx[id]; const L = Object.keys(k).find((x) => k[x] === arm); const v = r.verdict[L];
  const items = [...(v.invented || []).map((i) => ({ ...i, what: 'word or name' })), ...(v.wrong_numbers || []).map((i) => ({ ...i, what: 'number' }))];
  const errors = items.map((i) => ({ stage: 'ocr', kind: 'misread', problem: `prints "${i.printed}", read as "${i.written}"${Number(i.count) > 1 ? ` (${i.count}×)` : ''} (${i.what})`.slice(0, 600) }));
  if (v.main_text !== 'present' || v.commentary !== 'present') errors.push({ stage: 'ocr', kind: 'omission', problem: `main text ${v.main_text}, commentary ${v.commentary}: ${v.omissions || ''}`.slice(0, 600) });
  if (v.looped) errors.push({ stage: 'ocr', kind: 'other', problem: 'a passage repeated (loop)' });
  const judged = { ocr: fs.readFileSync(`${S}/${dir}/${id}.txt`, 'utf8').trim(), translation: null };
  return { page_id: id, note: `${items.length ? items.length + ' place(s) misread: ' + items.slice(0, 4).map((i) => `"${i.printed}" as "${i.written}"`).join('; ') : 'no invented word or wrong number found'}; main text ${v.main_text}, commentary ${v.commentary}. Judge: ${r.verdict.notes || ''}`.slice(0, 1200),
    outcome: errors.length ? 'serious' : 'clean', page_verdict: errors.length ? 'caveat' : 'show', errors, judged,
    defects: items.map((i) => ({ severity: 'misleads', what: `${i.what}: prints "${i.printed}", read as "${i.written}"`.slice(0, 300) })) };
});
const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db('bookstore');
// judged.translation: the page's English is not judged here; give the live English so the row does not call the page rewritten.
for (const v of verdicts) { const p = await db.collection('pages').findOne({ id: v.page_id }, { projection: { 'translation.data': 1, 'ocr.data': 1 } }); v.judged.translation = p.translation?.data ?? ''; if ((p.ocr?.data || '').trim() !== v.judged.ocr) console.log('WARN live OCR differs from judged read', v.page_id); }
const out = await recordPageVerdicts(db, {
  method_id: 'lane-spot-check', method_version: readMethod('lane-spot-check').version, run_id: 'agy-example-1032-stage2', checked_at: new Date('2026-11-25T22:30:00Z'),
  selection: 'random', stages: ['ocr'], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true },
  evidence_path: `box:earthai-live:${S}/judge/verdicts.jsonl (and PR for #1032: scripts/eval/route-judge-6740/results/agy-example-1032/)`,
  reader_warning: false, exposure: 'live',
  note: 'Pages of a reader test (#1032) whose judged-best read was written: 10 pages drawn at random (seed 10322) plus one example page, each read by Opus with the glossed prompt or agy, judged blind by one Opus call per page against the leaf and six enlarged crops (the #1004 judge). Kept for measurement; no reader warning from one test.',
  frame: { lane: 'agy-example-1032 (a test, not a lane)', draw: 'seed 10322 over pages with stored OCR >= 3000 chars', pages_drawn: 12, verdicts_kept: verdicts.length, runs: ['cli-ocr-20261125223651-1219177', 'cli-ocr-20261125223653-1219476'] },
  verdicts,
}, { apply: APPLY });
console.log(JSON.stringify({ inserted: out.inserted, already: out.already, failed: out.failed, verdict: out.rows[0]?.verdict, pages: out.rows[0]?.pages_read, findings: out.rows[0]?.page_findings?.length }, null, 1));
await c.close();
