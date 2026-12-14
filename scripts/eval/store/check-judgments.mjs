#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/store/build-judgments.mjs (same dir) — writes the store; this recounts every source on its
 * own and asserts the store's shape, so a build that silently dropped a source or mangled a field fails here.
 * none other — looked in scripts/audit/ (no check of a derived evaluation table) and scripts/eval/lib/.
 *
 * check-judgments.mjs (#2151): the store `eval_judgments` against its sources.
 *   COUNTS  per source, counted from the source itself (not from the builder's report): lane_judge_verdicts rows;
 *           book_checks pages_read of checks with page_findings (and how many of them lane_judge mirrors); applied
 *           page_corrections; spare-audit review files (only with --spare-audit; the runs are archived, so without it
 *           the store's rows are reported as frozen); score-file cell x route entries not held per page.
 *           FAIL when the store holds fewer rows than the source. More rows than the source = rows whose source row
 *           vanished (the store never deletes): reported, not failed.
 *   SHAPE   per source, the share of rows with book_id, page id or number, a task in the enum, a judge model, a
 *           boolean serious, a language; each has a floor and the check fails under it. Then 50 random lane_judge and 50
 *           book_checks rows are re-derived from their source row and compared field by field (book_id, page, task,
 *           route, accept / serious, judge model): any difference fails.
 *
 * Usage: node --env-file=.env.production.local scripts/eval/store/check-judgments.mjs [--spare-audit <dir>] [--json] [--record]
 *   --record  append the result to `eval_judgments_checks` (the daily cron does): readers of the store (lookup.py) print the
 *             last check's pass/fail and age beside what they read, so a failed refresh is seen where the numbers are.
 * Exit 0 = pass, 1 = a count or shape check failed.
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORE_COLLECTION, fromLaneJudge, fromBookCheck, fromScoreFile } from './build-judgments.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const EVIDENCE_DIR = 'scripts/eval/estimator/router-table/evidence';
const args = process.argv.slice(2);
const saIdx = args.indexOf('--spare-audit');
const saDir = saIdx >= 0 ? args[saIdx + 1] : null;
const asJson = args.includes('--json');

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db('bookstore');
const S = db.collection(STORE_COLLECTION);
// all origins: the store holds every judged row, live and test, with `origin` kept so its readers can filter.
const L = db.collection('lane_judge_verdicts');
const fails = [];
const out = { at: new Date().toISOString(), counts: {}, shape: {}, rederive: {} };

// ---- counts ------------------------------------------------------------------------------------------------------
const storeCount = async (source, extra = {}) => S.countDocuments({ source, ...extra });
const cmp = (name, expected, got, note) => {
  const status = got < expected ? 'FAIL' : got > expected ? 'vanished-source-rows' : 'ok';
  out.counts[name] = { source: expected, store: got, status, ...(note ? { note } : {}) };
  if (status === 'FAIL') fails.push(`count ${name}: store ${got} < source ${expected}`);
};
cmp('lane_judge', await L.countDocuments({}), await storeCount('lane_judge'));
{
  const [agg] = await db.collection('book_checks').aggregate([{ $match: { page_findings: { $type: 'array' } } }, { $group: { _id: null, n: { $sum: { $size: { $ifNull: ['$pages_read', []] } } } } }]).toArray();
  cmp('book_checks', agg?.n ?? 0, await storeCount('book_checks'));
  out.counts.book_checks.dup_of_lane_judge = await storeCount('book_checks', { dup_of: { $ne: null } });
}
cmp('correction', await db.collection('page_corrections').countDocuments({ status: { $in: ['applied', 'partially_applied'] } }), await storeCount('correction'));
if (saDir && fs.existsSync(saDir)) {
  let n = 0;
  const walk = (d, depth) => { if (depth > 5) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, depth + 1); else if (/\/readers\/(opus|gemini37)\/reviews\/[^/]+\.json$/.test(p)) n++; } };
  walk(saDir, 0);
  cmp('spare_audit', n, await S.countDocuments({ source: { $in: ['spare_audit', 'spare_audit_gemini'] } }), 'review files on disk (a file whose packet is not in draw.json or has no page is not a row)');
} else {
  out.counts.spare_audit = { store: await S.countDocuments({ source: { $in: ['spare_audit', 'spare_audit_gemini'] } }), status: 'frozen', note: 'runs archived 2026-11-27; pass --spare-audit <restored dir> to recount' };
}
{
  const ev = await L.aggregate([{ $group: { _id: '$test.evidence', n: { $sum: 1 } } }]).toArray();
  const ljvByEvidence = new Map(ev.map((x) => [x._id, x.n]));
  let n = 0;
  for (const f of fs.readdirSync(path.join(REPO, EVIDENCE_DIR)).filter((x) => x.endsWith('.score.json'))) {
    const rel = `${EVIDENCE_DIR}/${f}`;
    n += fromScoreFile(rel, JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8')), { ljvByEvidence }).rows.length;
  }
  cmp('score_file', n, await storeCount('score_file'));
}

// ---- shape -------------------------------------------------------------------------------------------------------
const TASKS = ['ocr', 'translation', 'both', 'correction'];
const FLOORS = { book_id: 1, page: 1, task: 1, judge_model: 0.99, serious_bool: 0.9, language: 0.95 };
for (const source of ['lane_judge', 'book_checks', 'spare_audit', 'correction']) {
  const n = await S.countDocuments({ source, grain: 'page' });
  if (!n) { out.shape[source] = { n: 0 }; continue; }
  const share = async (q) => (await S.countDocuments({ source, grain: 'page', ...q })) / n;
  const r = {
    n,
    book_id: await share({ book_id: { $type: 'string', $ne: '' } }),
    page: await share({ $or: [{ page_id: { $type: 'string' } }, { page_number: { $type: 'number' } }] }),
    task: await share({ task: { $in: TASKS } }),
    judge_model: await share({ 'judge.model': { $type: 'string' } }),
    serious_bool: await share({ 'verdict.serious': { $type: 'bool' } }),
    language: await share({ language: { $type: 'string' } }),
    model: await share({ model: { $type: 'string' } }),
    route: await share({ route: { $type: 'string' } }),
    period: await share({ period: { $type: 'string' } }),
  };
  for (const [k, floor] of Object.entries(FLOORS)) if (r[k] < floor) fails.push(`shape ${source}.${k}: ${(r[k] * 100).toFixed(2)}% < ${floor * 100}%`);
  out.shape[source] = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'n' ? v : Math.round(v * 10000) / 100]));
}
{
  const n = await S.countDocuments({ source: 'score_file' });
  const bad = await S.countDocuments({ source: 'score_file', $or: [{ grain: { $ne: 'cell' } }, { n: { $not: { $gt: 0 } } }, { route: { $type: 'null' } }] });
  out.shape.score_file = { n, bad };
  if (bad) fails.push(`shape score_file: ${bad} rows without grain cell, n > 0 and a route`);
}

// ---- re-derive a sample from the source rows ----------------------------------------------------------------------
const KEYS = (r) => ({ book_id: r.book_id, page_id: r.page_id, page_number: r.page_number, task: r.task, route: r.route, accept: r.verdict?.accept ?? null, serious: r.verdict?.serious ?? null, judge: r.judge?.model ?? null, dup_of: r.dup_of ?? null });
{
  const sample = await S.aggregate([{ $match: { source: 'lane_judge' } }, { $sample: { size: 50 } }]).toArray();
  let diff = 0;
  for (const s of sample) {
    const v = await L.findOne({ _id: s.source_ref.id });
    if (!v) { diff++; fails.push(`rederive lane_judge ${s._id}: source row missing`); continue; }
    const a = KEYS(fromLaneJudge(v)), b = KEYS(s);
    delete a.dup_of; delete b.dup_of;
    if (JSON.stringify(a) !== JSON.stringify(b)) { diff++; fails.push(`rederive ${s._id}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
  }
  out.rederive.lane_judge = { sampled: sample.length, differ: diff };
}
{
  const sample = await S.aggregate([{ $match: { source: 'book_checks' } }, { $sample: { size: 50 } }]).toArray();
  let diff = 0;
  for (const s of sample) {
    const { ObjectId } = await import('mongodb');
    const id = s.source_ref.id;
    const c = await db.collection('book_checks').findOne({ _id: /^[0-9a-f]{24}$/.test(id) ? new ObjectId(id) : id }) ?? await db.collection('book_checks').findOne({ _id: id });
    if (!c) { diff++; fails.push(`rederive book_checks ${s._id}: source row missing`); continue; }
    const r = fromBookCheck(c).find((x) => x._id === s._id);
    const a = r ? KEYS(r) : null, b = KEYS(s);
    if (a) { delete a.dup_of; delete b.dup_of; }
    if (!a || JSON.stringify(a) !== JSON.stringify(b)) { diff++; fails.push(`rederive ${s._id}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); }
  }
  out.rederive.book_checks = { sampled: sample.length, differ: diff };
}

out.fails = fails;
out.pass = fails.length === 0;
if (args.includes('--record')) {
  const [last] = await S.aggregate([{ $group: { _id: null, built_at: { $max: '$built_at' }, n: { $sum: 1 } } }]).toArray();
  await db.collection(`${STORE_COLLECTION}_checks`).insertOne({ ...out, at: new Date(), store_built_at: last?.built_at ?? null, store_rows: last?.n ?? 0 });
}
await client.close();
if (asJson) console.log(JSON.stringify(out, null, 1));
else {
  console.log('COUNTS (source vs store)');
  for (const [k, v] of Object.entries(out.counts)) console.log(`  ${k.padEnd(12)} source ${String(v.source ?? '-').padStart(7)}  store ${String(v.store).padStart(7)}  ${v.status}${v.dup_of_lane_judge != null ? `  (dup_of lane_judge: ${v.dup_of_lane_judge})` : ''}`);
  console.log('SHAPE (% of page rows with the field)');
  for (const [k, v] of Object.entries(out.shape)) console.log(`  ${k.padEnd(12)} ${JSON.stringify(v)}`);
  console.log('RE-DERIVED', JSON.stringify(out.rederive));
  console.log(out.pass ? 'PASS' : `FAIL\n  ${fails.slice(0, 20).join('\n  ')}`);
}
process.exit(out.pass ? 0 : 1);
