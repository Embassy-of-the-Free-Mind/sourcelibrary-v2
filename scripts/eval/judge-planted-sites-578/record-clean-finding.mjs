// PRIOR ART: scripts/maintenance/judge-verdicts-to-book-checks.mjs — records judged-pages rows from
// lane_judge_verdicts only; this test's verdicts are not in that collection, so this writes the one clean (A) item
// the judge rejected on served text through the shared recordPageVerdicts (scripts/lib/book-checks.mjs), with the
// same field mapping (fidelity <= 3 is serious; else a note with the judge's defects).
//
// Why (#578 inbox note, 2026-11-20): a clean item rejected for a real defect in SERVED text is recorded; no other
// item of this test is a page verdict (planted and rival items are not served text).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/judge-planted-sites-578/record-clean-finding.mjs --out=$JOB_SCRATCH/run [--apply]
import { MongoClient } from 'mongodb';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { gunzipSync } from 'zlib';
import { join, dirname, relative } from 'path';
import { fileURLToPath } from 'url';
import { recordPageVerdicts } from '../../lib/book-checks.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const OUT = arg('out');
const APPLY = process.argv.includes('--apply');
const RUN_ID = 'judge-planted-sites-578-clean';
const SERIOUS = 3;

const verdicts = readFileSync(join(OUT, 'verdicts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const frame = JSON.parse(readFileSync(join(OUT, 'frame.json'), 'utf8'));
const framePages = Array.isArray(frame) ? frame : frame.pages;
const texts = JSON.parse(gunzipSync(readFileSync(join(OUT, 'texts.json.gz'))));
const rejected = verdicts.filter((v) => v.kind === 'A' && v.verdict && !v.verdict.accept);

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  const input = [];
  const evidence = { method: 'judged-pages v1', source: 'judge-planted-sites-578 clean items (#578)', run_id: RUN_ID, written_at: new Date().toISOString(), pages: [] };
  for (const v of rejected) {
    const f = framePages.find((p) => p.page_id === v.page_id);
    const accepted = texts[f.verdict_id]?.accepted;
    const page = await db.collection('pages').findOne({ id: v.page_id }, { projection: { 'ocr.data': 1, 'translation.data': 1, book_id: 1, page_number: 1 } });
    const served = typeof page?.ocr?.data === 'string' && typeof accepted === 'string' && page.ocr.data.trim() === accepted.trim();
    console.log(`${v.page_id} (${f.book_id} p${f.page_number}): fidelity ${v.verdict.fidelity}, served text judged: ${served}`);
    if (!served) continue;
    const ds = (v.verdict.defects || []).filter((d) => ['cosmetic', 'misleads', 'wrong_text'].includes(d.severity) && d.what?.trim());
    const serious = v.verdict.fidelity <= SERIOUS;
    const errors = serious ? ds.filter((d) => d.severity !== 'cosmetic').map((d) => ({ stage: 'ocr', ...(d.class ? { class: String(d.class) } : {}), problem: d.what.trim() })) : [];
    input.push({
      page_id: v.page_id,
      outcome: serious ? 'serious' : 'minor',
      page_verdict: v.verdict.fidelity <= 2 ? 'fix' : serious ? 'caveat' : 'show',
      note: v.verdict.reader_note,
      errors,
      defects: ds.map((d) => ({ severity: d.severity, what: d.what.trim(), ...(d.class ? { class: String(d.class) } : {}), ...(d.quote ? { quote: d.quote.trim() } : {}) })),
      judged: { ocr: page.ocr.data, translation: page.translation?.data ?? '' },
      checked_at: v.at,
    });
    evidence.pages.push({ book_id: f.book_id, page_number: f.page_number, page_id: v.page_id, judged_at: v.at, text: contentHash(page.ocr.data), verdict: v.verdict });
  }
  if (!input.length) { console.log('no clean item rejected on served text; nothing to record'); process.exit(0); }
  const file = join(REPO, 'scripts/eval/results/judged-pages', `${RUN_ID}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(evidence, null, 1) + '\n');
  const out = await recordPageVerdicts(db, {
    method_id: 'judged-pages', method_version: 1, run_id: RUN_ID,
    checked_at: new Date(Math.max(...input.map((x) => new Date(x.checked_at).getTime()))),
    selection: 'random', stages: ['ocr'],
    reader: { kind: 'model', model: rejected[0].model, image_opened: true },
    evidence_path: relative(REPO, file), reader_warning: true,
    frame: { source: 'judge-planted-sites-578 clean (A) items', issue: 578, prompt_sha: rejected[0].prompt_sha },
    note: 'Clean item of the #578 judge test: the stored text was judged against the page image and rejected.',
    verdicts: input.map(({ checked_at, judged, ...x }) => ({ ...x, judged })),
  }, { apply: APPLY });
  console.log(JSON.stringify({ apply: APPLY, inserted: out.inserted, already: out.already, failed: out.failed, rows: out.rows.map((r) => ({ book_id: r.book_id, verdict: r.verdict, pages_read: r.pages_read, page_findings: r.page_findings?.length })) }));
} finally {
  await client.close();
}
