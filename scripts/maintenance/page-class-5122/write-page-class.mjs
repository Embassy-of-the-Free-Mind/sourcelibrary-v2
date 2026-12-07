#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/apply-tib-gutter-vllm-6871.mjs (applies a gex45 GPU run's per-page output to Mongo;
// a different field and no agreement rule), scripts/eval/page-classifier-5122/score.py (the agree(probe, VLM) arm,
// scored but never written). This writes `pages.page_class` from a classify-chunk.py predictions file (#5122), with
// the rule of the Proposal in scripts/eval/experiments/2026-10-26-pre-read-page-classifier-5122.md.
//
// THE RULE (per page; a field that does not pass is ABSENT, and the reader falls back to the catalogue):
//   script  — only where the probe and the VLM name the same script (ISO 15924; 'other'/'none' are never written)
//   leaves  — only where they agree: 1 | 2 | 3 (3 = three or more)
//   kind    — 'music' where the VLM says music (VLM-only: the probe had 3 books to learn from, 5/78);
//             otherwise table | plate | prose only where both agree. NEVER 'date-dense' (not readable before the read;
//             two arms agreeing on date-dense still write nothing), never 'blank' (the probe has no blank class)
//   medium  — print | manuscript, probe only (basis.medium = 'probe-only'). Its labels are Chinese and Greek pages
//             only, so by default it is written only where the agreed script is Hani or Grek; --medium-all writes it
//             on every page
//   p       — the probe's probability for each written field (for thresholds); basis — how each field was decided
//   engine  — { probe, vlm, vlm_said }; image_sha256 (the bytes classified), run, at
// A page whose VLM answer is missing (transport error) is skipped, not written as an abstention, so a re-run fills it.
// A page whose current image (getPageSource) is no longer the classified URL is skipped (split/re-archived since).
//
// Writes only where page_class is ABSENT, or was written by the same run (re-runs). One sweep_log row per book
// (sweep 'page-class-5122'). Dry run by default. Sequential bulkWrite batches of 500.
//
// Usage:
//   node --env-file=.env.production.local scripts/maintenance/page-class-5122/write-page-class.mjs <predictions.jsonl> [--apply] [--medium-all]
//   node --env-file=.env.production.local scripts/maintenance/page-class-5122/write-page-class.mjs <predictions.jsonl> --revert [--apply]
//        (--revert unsets page_class on the file's pages where page_class.run is the file's run — exactly what it wrote)
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { recordSweepActions } from '../../lib/sweep-log.mjs';

const SWEEP = 'page-class-5122';
const SCRIPTS_MAIN = new Set(['Latn', 'Grek', 'Hani', 'Jpan', 'Arab', 'Hebr', 'Syrc', 'Tibt', 'Armn', 'Deva', 'Cyrl', 'Mong']);
const KIND_AGREE = new Set(['table', 'plate', 'prose']);
const MEDIUM_TRAINED = new Set(['Hani', 'Grek']);
const foldScript = (v) => (SCRIPTS_MAIN.has(v) ? v : v === 'none' ? 'none' : 'other');
const foldLeaves = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? (n <= 1 ? '1' : n === 2 ? '2' : '3+') : null; };

/** the Proposal's rule: one predictions row → the page_class object (or null when the VLM gave no answer). Pure. */
export function pageClassOf(row, { mediumAll = false } = {}) {
  const v = row.vlm; if (!v || typeof v !== 'object') return null;
  const pr = row.probe; const out = {}; const p = {}; const basis = {};
  const vs = v.script != null ? foldScript(String(v.script)) : null;
  if (vs && vs === pr.script[0] && SCRIPTS_MAIN.has(vs)) { out.script = vs; p.script = pr.script[1]; basis.script = 'agree'; }
  const vl = v.leaves != null ? foldLeaves(v.leaves) : null;
  if (vl && vl === pr.leaves[0]) { out.leaves = vl === '3+' ? 3 : Number(vl); p.leaves = pr.leaves[1]; basis.leaves = 'agree'; }
  const vk = v.kind != null ? String(v.kind) : null;
  if (vk === 'music') { out.kind = 'music'; basis.kind = 'vlm-only'; if (pr.kind[0] === 'music') p.kind = pr.kind[1]; }
  else if (vk && vk === pr.kind[0] && KIND_AGREE.has(vk)) { out.kind = vk; p.kind = pr.kind[1]; basis.kind = 'agree'; }
  if (mediumAll || MEDIUM_TRAINED.has(out.script)) { out.medium = pr.medium[0]; p.medium = pr.medium[1]; basis.medium = 'probe-only'; }
  const said = {}; for (const k of ['script', 'kind', 'leaves']) if (v[k] !== undefined) said[k] = v[k];
  return { ...out, p, basis,
    engine: { probe: `siglip2-so400m-tiles+lr/${row.probe_version}`, vlm: row.vlm_model, vlm_said: said },
    image_sha256: row.image_sha256, run: row.run, at: new Date() };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const APPLY = args.includes('--apply'), REVERT = args.includes('--revert'), MEDIUM_ALL = args.includes('--medium-all');
  if (!file) { console.error('usage: write-page-class.mjs <predictions.jsonl> [--apply] [--revert] [--medium-all]'); process.exit(2); }
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const runs = [...new Set(rows.map((r) => r.run))];
  if (runs.length !== 1) { console.error(`expected one run in the file, found ${JSON.stringify(runs)}`); process.exit(2); }
  const RUN = runs[0];
  console.log(`${file}: ${rows.length} predictions, run ${RUN}, ${REVERT ? 'REVERT' : 'write'} ${APPLY ? '(APPLY)' : '(dry run)'}`);
  const client = await MongoClient.connect(process.env.MONGODB_URI);
  const db = client.db('bookstore'); const pages = db.collection('pages');
  const tally = {}; const bump = (k, n = 1) => { tally[k] = (tally[k] || 0) + n; };
  const perBook = new Map(); const book = (id) => { if (!perBook.has(id)) perBook.set(id, { written: 0, skipped: {}, fields: {} }); return perBook.get(id); };
  const B = 500;
  for (let i = 0; i < rows.length; i += B) {
    const batch = rows.slice(i, i + B);
    const ids = batch.map((r) => r.page_id);
    const cur = new Map((await pages.find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, page_class: 1, crop: 1, cropped_photo: 1,
      split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1, photo: 1 } }).toArray()).map((p) => [p.id, p]));
    const ops = [];
    for (const r of batch) {
      const bk = book(r.book_id); const p = cur.get(r.page_id);
      const skip = (why) => { bump(`skip:${why}`); bk.skipped[why] = (bk.skipped[why] || 0) + 1; };
      if (!p) { skip('page-gone'); continue; }
      if (REVERT) {
        if (p.page_class?.run !== RUN) { skip(p.page_class ? 'other-run' : 'absent'); continue; }
        ops.push({ updateOne: { filter: { id: r.page_id, 'page_class.run': RUN }, update: { $unset: { page_class: '' } } } });
        bk.written++; continue;
      }
      if (p.page_class && p.page_class.run !== RUN) { skip('has-other-run'); continue; }
      if (getPageSource(p) !== r.image_url) { skip('image-changed'); continue; }
      const pc = pageClassOf(r, { mediumAll: MEDIUM_ALL });
      if (!pc) { skip('vlm-missing'); continue; }
      for (const f of ['script', 'leaves', 'kind', 'medium']) {
        bump(`${f}:${pc[f] !== undefined ? 'written' : 'abstain'}`);
        if (pc[f] !== undefined) { const k = `${f}=${pc[f]}`; bk.fields[k] = (bk.fields[k] || 0) + 1; }
      }
      ops.push({ updateOne: { filter: { id: r.page_id, $or: [{ page_class: { $exists: false } }, { 'page_class.run': RUN }] },
        update: { $set: { page_class: pc } } } });
      bk.written++;
    }
    bump(REVERT ? 'to-unset' : 'to-write', ops.length);
    if (APPLY && ops.length) {
      const res = await pages.bulkWrite(ops, { ordered: false });
      bump('matched', res.matchedCount); bump('modified', res.modifiedCount);
    }
  }
  if (APPLY) {
    const entries = [...perBook].filter(([, b]) => b.written > 0).map(([book_id, b]) => ({ sweep: SWEEP, book_id,
      action: REVERT ? 'page-class-reverted' : 'page-class-written',
      detail: { run: RUN, issue: 5122, pages: b.written, skipped: b.skipped, ...(REVERT ? {} : { fields: b.fields }), file: file.split('/').slice(-2).join('/') } }));
    bump('sweep_log_rows', await recordSweepActions(db, entries));
  }
  console.log(JSON.stringify(tally, null, 1));
  console.log(`books: ${perBook.size}, with a page ${REVERT ? 'unset' : 'written'}: ${[...perBook.values()].filter((b) => b.written).length}`);
  await client.close();
}
