#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/error-zoo/labels.mjs (#6420) — joins the same four stores, but into a jsonl of SERVED-text
 * labels for a predictor: it keeps only lane_judge rows on the served arm, collapses a page to serious / clean, and
 * writes a file nobody else reads. This keeps every arm of every judged page, with route, model, effort and judge, in a
 * standing Mongo collection that lookup and /admin/router can query. scripts/eval/lib/judge-rows.mjs — the row shape
 * and origin rule of lane_judge_verdicts, which this reads as one source and does not replace. eval-design.md §5 — the
 * file store of OUTPUTS and SCORES (scripts/eval/store/{outputs,scores}); judgments were never in it.
 *
 * build-judgments.mjs (#2151): every judged page in one table, `eval_judgments` (Mongo bookstore, beside
 * lane_judge_verdicts). One row per (source row, page, arm, task). Idempotent: each row's _id is derived from its
 * source row, so a rerun upserts the same rows; nothing is ever deleted (a row whose source vanished keeps its last
 * values and an old `seen_at`).
 *
 * SOURCES (`source` field)
 *   lane_judge   every lane_judge_verdicts row, live and test (origin kept; filter origin:'live' for what readers saw).
 *                Router cell tests, production pairs, paired-fifths-check served-text reads, repeats (test.rep > 0).
 *   book_checks  one row per page in pages_read of a check that wrote page_findings. task 'both' (a check reads the
 *                page's OCR and English together). paired-fifths-check checks are mirrored in lane_judge (one row per
 *                stage, test.verdict_id = <check _id>:<page>:<stage>): those book_checks rows carry dup_of and are
 *                skipped by every count that says `dup_of: null`.
 *   spare_audit / spare_audit_gemini   the #6338 weekly audit's reviews on disk (Opus / Gemini reader), from --spare-audit
 *                <dir> (runs archived 2026-11-27; restore the slim archive's reviews, draw.json and packets).
 *   correction   page_corrections applied / partially_applied: a positive label only (positive_only: true).
 *   score_file   router-table evidence/*.score.json whose per-page rows are NOT in lane_judge_verdicts: one row per
 *                cell x route, grain 'cell', with n and k. Never mixed into a page count (filter grain:'page').
 *
 * ROW
 *   _id, source, grain (page|cell), source_ref {collection|file, id}, origin (live|test|null), test_id, evidence and
 *   stratum (lane_judge: test.evidence / test.stratum, e.g. 'production-pairs' and its cell), run_id, cell,
 *   book_id, page_id, page_number, language (lowercase), year, period ('1500s'), script_type, task (ocr|translation|
 *   both|correction), route, model, effort, judge {model, instrument, effort}, draw (random|risk|picked|unknown),
 *   draw_raw, exposure, verdict {accept, wrong_text, serious, fidelity, defects}, rep, dup_of, judged_at, text_hash,
 *   n / k_accept / k_wrong_text (grain cell only), built_at, seen_at.
 *   model: the arm's writer as recorded (settings.model, the check's text_provenance) else derived from the route id
 *   (ROUTE_MODEL below, the same table as lookup.py ENGINE_OF). effort: the route id's level (low|medium|high...), else
 *   settings.thinking, else null (= not recorded: a Claude CLI call before #2151 ran at the CLI's default).
 *
 * The store is evidence for a human and for lookup; NO production lane reads it (eval-design §5, §10).
 *
 * Usage: node --env-file=.env.production.local scripts/eval/store/build-judgments.mjs [--spare-audit <dir>]
 *          [--dry-run] [--only=lane_judge,book_checks,...] [--report <file.json>]
 *        Then: scripts/eval/store/check-judgments.mjs (row counts per source against the sources, and the shape).
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STORE_COLLECTION = 'eval_judgments';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const EVIDENCE_DIR = 'scripts/eval/estimator/router-table/evidence';

// The route id's writer (last stage of a chain), first match wins. Mirrors lookup.py ENGINE_OF; GPU engines added.
export const ROUTE_MODEL = [
  [/opus/, 'claude-opus-5-5'], [/sonnet/, 'claude-sonnet-5-5'], [/haiku/, 'claude-haiku-5-5'], [/fable/, 'claude-fable-5-2'],
  [/h4|hydrogen/, 'gemini-4-hydrogen'], [/agy-flash|agy/, 'gemini-3.8-flash'], [/^3flash|flash3/, 'gemini-3-flash-preview'],
  [/^lite$|^lite\b|flash-lite/, 'gemini-3.1-flash-lite'], [/paddle/, 'paddleocr-vl'], [/pero/, 'pero-ocr'], [/surya/, 'surya'],
  [/kraken/, 'kraken'], [/lighton/, 'lightonocr'], [/yigdzin/, 'bdrc-yigdzin'],
];
export function modelOfRoute(route) {
  if (!route || typeof route !== 'string') return null;
  const last = route.split('>').pop().toLowerCase();
  if (last.startsWith('model:')) return last.slice(6) === 'none' ? null : last.slice(6);
  for (const [re, m] of ROUTE_MODEL) if (re.test(last)) return m;
  return null;
}
const LEVEL_RE = /(?:^|[-_@.])(minimal|low|medium|high|xhigh|max)(?=$|[-_@.>])/i;
export function effortOfRoute(route) {
  if (!route || typeof route !== 'string') return null;
  const m = route.split('>').pop().match(LEVEL_RE);
  return m ? m[1].toLowerCase() : null;
}
export function judgeEffort(model) {
  const m = typeof model === 'string' && model.match(/-(low|medium|high|xhigh|max)$/);
  return m ? m[1] : null;
}
export const periodOf = (y) => (Number.isFinite(y) && y > 0 ? `${Math.floor(y / 100) * 100}s` : null);
export function drawOf(raw) {
  if (raw == null) return 'unknown';
  const s = String(raw).toLowerCase();
  if (s === 'random' || s === 'uniform' || /^random/.test(s)) return 'random';
  if (/risk|flagged|top-decile/.test(s)) return 'risk';
  if (/pick|hand|lane-b|hard|written/.test(s)) return 'picked';
  return 'unknown';
}
const iso = (d) => (d instanceof Date ? d.toISOString() : d ? String(d) : null);
const wrongTextOf = (defects) => (Array.isArray(defects) ? defects.some((d) => d?.severity === 'wrong_text') : null);
const yearOf = (b) => {
  const y = Number.isFinite(b?.year) ? b.year : parseInt(String(b?.published ?? '').match(/\d{3,4}/)?.[0] ?? '', 10);
  return Number.isFinite(y) ? y : null;
};

/** One lane_judge_verdicts row -> one store row. `prov` resolves a paired-fifths-check row's writer from its check. */
export function fromLaneJudge(v, { prov } = {}) {
  const vd = v.verdict || {};
  const accept = v.outcome?.accept ?? (typeof vd.accept === 'boolean' ? vd.accept : null);
  const wrong = v.outcome?.wrong_text ?? wrongTextOf(vd.defects);
  const fid = typeof vd.fidelity === 'number' ? vd.fidelity : null;
  const serious = accept === null && fid === null && wrong === null ? null : accept === false || (fid !== null && fid <= 3) || wrong === true || vd.wrong_text === true;
  // 225 sampler rows of 2026-10-28/29 have no task: the sampler judged OCR lanes only until translation was added.
  const taskInferred = v.task == null && /^lane-judge-/.test(v.run_id ?? '');
  const task = taskInferred ? 'ocr' : v.task === 'translation' ? 'translation' : v.task === 'ocr' ? 'ocr' : v.task ?? null;
  let model = v.settings?.model ?? null;
  let modelFrom = model ? 'settings.model' : null;
  if (!model && prov && v.test?.verdict_id) {
    const [cid, pn] = String(v.test.verdict_id).split(':');
    const t = prov.get(`${cid}:${pn}`);
    model = task === 'translation' ? t?.translation_model ?? null : t?.ocr_model ?? null;
    if (model) modelFrom = 'book_checks.text_provenance';
  }
  if (!model) { model = modelOfRoute(v.route); if (model) modelFrom = 'route id'; }
  const judgeModel = v.judge?.model_reported ?? v.judge?.model ?? v.judge?.by ?? null;
  return {
    _id: `lj:${v._id}`, source: 'lane_judge', grain: 'page', source_ref: { collection: 'lane_judge_verdicts', id: String(v._id) },
    origin: v.origin ?? 'live', test_id: v.test?.id ?? null, evidence: v.test?.evidence ?? null, stratum: v.test?.stratum ?? null, run_id: v.run_id ?? null, cell: v.cell ?? null, cell_real: v.cell_real ?? v.router?.cell ?? null,
    book_id: v.book_id ?? null, page_id: v.page_id ?? null, page_number: v.page_number ?? null,
    language: v.lang ? String(v.lang).toLowerCase() : null, script_type: v.script_type ?? null,
    task, ...(taskInferred ? { task_inferred: true } : {}), route: v.route ?? null, arm: v.test?.arm ?? (Array.isArray(v.arms) ? v.arms.join(',') : null), model, model_from: modelFrom,
    effort: effortOfRoute(v.route) ?? v.settings?.thinking ?? null,
    judge: { model: judgeModel, instrument: v.judge?.instrument ?? null, effort: judgeEffort(judgeModel) ?? v.judge?.effort ?? null },
    draw: drawOf(v.selection ?? v.draw?.stratum), draw_raw: v.selection ?? v.draw?.stratum ?? null, kind: v.kind ?? 'item',
    exposure: Array.isArray(v.arms) && v.arms.includes('served') ? 'served' : null,
    verdict: { accept, wrong_text: wrong, serious, fidelity: fid, defects: Array.isArray(vd.defects) ? vd.defects.length : null },
    rep: Number.isInteger(v.test?.rep) ? v.test.rep : 0, dup_of: null,
    judged_at: iso(v.judged_at ?? v.test?.judged_at), text_hash: v.text_hash ?? v.write?.text_sha ?? null,
  };
}

/** One book_checks doc -> one row per page read. `mirrored` = set of "<check>:<page>" whose verdict lane_judge holds. */
export function fromBookCheck(c, { mirrored } = {}) {
  const prov = new Map((c.text_provenance || []).map((t) => [t.page_number, t]));
  const expo = new Map((c.exposure || []).map((e) => [e.page_number, e.exposure]));
  const pf = new Map((c.page_findings || []).map((f) => [f.page_number, f]));
  const notes = new Map((c.page_notes || []).map((n) => [n.page_number, n]));
  const id = String(c._id);
  const judgeModel = c.reader?.model ?? c.reader?.role ?? null;
  return (c.pages_read || []).map((pn) => {
    const t = prov.get(pn) || {};
    const f = pf.get(pn);
    const n = notes.get(pn);
    const stages = new Set((f?.errors || []).map((e) => e.stage));
    return {
      _id: `bc:${id}:${pn}`, source: 'book_checks', grain: 'page', source_ref: { collection: 'book_checks', id },
      origin: null, test_id: c.method_id ?? null, run_id: c.run_id ?? null, cell: c.frame?.cell ?? null, cell_real: null,
      book_id: c.book_id ?? null, page_id: t.page_id ?? null, page_number: pn, language: null, script_type: null,
      task: 'both', route: t.ocr_source ?? null, arm: 'stored', model: t.ocr_model ?? null, model_from: t.ocr_model ? 'text_provenance.ocr_model' : null,
      tr_model: t.translation_model ?? null, effort: null,
      judge: { model: judgeModel, instrument: `book_checks:${c.method_id ?? '?'}`, effort: judgeEffort(judgeModel) },
      draw: drawOf(c.frame?.stratum ?? c.frame?.selection), draw_raw: c.frame?.stratum ?? c.frame?.selection ?? null, kind: 'item',
      exposure: expo.get(pn) ?? null,
      verdict: { accept: null, wrong_text: n ? (n.defects || []).some((d) => d.severity === 'wrong_text') : null, serious: !!f,
        serious_ocr: f ? stages.has('ocr') : false, serious_translation: f ? stages.has('translation') : false, fidelity: null, defects: n ? (n.defects || []).length : f ? (f.errors || []).length : 0 },
      rep: 0, dup_of: mirrored?.has(`${id}:${pn}`) ? `lane_judge:${id}:${pn}` : null,
      judged_at: iso(c.checked_at), text_hash: t.translation_content_hash ?? null,
    };
  });
}

function fromSpareAudit(dir) {
  const rows = [];
  if (!dir || !fs.existsSync(dir)) return { rows, files: 0 };
  let files = 0;
  const runDirs = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (fs.existsSync(path.join(p, 'draw.json'))) runDirs.push(p); else walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  for (const base of runDirs.sort()) {
    const run = path.basename(base);
    const draw = JSON.parse(fs.readFileSync(path.join(base, 'draw.json'), 'utf8'));
    const byPacket = new Map((draw.pages || []).map((p) => [p.packet, p]));
    for (const [readerDir, source, judgeModel] of [['opus', 'spare_audit', 'claude-opus'], ['gemini37', 'spare_audit_gemini', 'gemini-3.8-flash-low']]) {
      const revDir = path.join(base, 'readers', readerDir, 'reviews');
      if (!fs.existsSync(revDir)) continue;
      for (const f of fs.readdirSync(revDir).filter((x) => x.endsWith('.json'))) {
        const packet = f.replace(/\.json$/, '');
        const d = byPacket.get(packet); if (!d) continue;
        let rev; try { rev = JSON.parse(fs.readFileSync(path.join(revDir, f), 'utf8'))[0]; } catch { continue; }
        const p = rev?.pages?.[0]; if (!p) continue;
        files++;
        const errs = [...(p.ocr_errors || []).map((e) => ['ocr', e]), ...(p.tr_errors || []).map((e) => ['translation', e]), ...(p.other || []).map((e) => ['other', e])];
        const ser = (st) => errs.some(([s, e]) => (st ? s === st : true) && e.severity === 'serious');
        const serious = ser() || p.right_page === 'no';
        rows.push({
          _id: `sa:${run}:${readerDir}:${packet}`, source, grain: 'page', source_ref: { file: path.join(run, 'readers', readerDir, 'reviews', f), id: packet },
          origin: null, test_id: source === 'spare_audit' ? 'convergent-audit-weekly' : 'convergent-audit-weekly-gemini', run_id: run, cell: null, cell_real: null,
          book_id: d.book_id ?? null, page_id: null, page_number: d.page_number ?? null, language: d.language ? String(d.language).toLowerCase() : null, script_type: null,
          task: 'both', route: null, arm: 'stored', model: d.ocr_model ?? null, model_from: d.ocr_model ? 'draw.ocr_model' : null, effort: null,
          judge: { model: judgeModel, instrument: `spare-audit #6338 (${readerDir})`, effort: judgeEffort(judgeModel) },
          draw: drawOf(d.stratum), draw_raw: d.stratum ?? null, kind: 'item', exposure: d.exposure ?? null,
          verdict: { accept: null, wrong_text: null, serious, serious_ocr: ser('ocr'), serious_translation: ser('translation'), right_page: p.right_page ?? null,
            ocr_score: p.ocr_score ?? null, tr_score: p.tr_score ?? null, fidelity: null, defects: errs.length },
          rep: 0, dup_of: null, judged_at: iso(draw.drawn_at), text_hash: null,
        });
      }
    }
  }
  return { rows, files, runs: runDirs.length };
}

/** Score files whose per-page rows lane_judge_verdicts does not hold -> one cell row per cell x route. */
export function fromScoreFile(rel, d, { ljvByEvidence }) {
  let n = 0;
  for (const cl of Object.values(d.cells || {})) for (const r of Object.values(cl.routes || {})) n += r?.n || 0;
  const held = ljvByEvidence.get(rel) || 0;
  if (n > 0 && held >= 0.9 * n) return { rows: [], n, held, covered: true };
  const kOf = (s) => { const m = typeof s === 'string' && s.match(/^(\d+)\s*\/\s*(\d+)/); return m ? Number(m[1]) : Number.isFinite(s) ? s : null; };
  const rows = [];
  for (const [cellId, cl] of Object.entries(d.cells || {})) {
    for (const [route, r] of Object.entries(cl.routes || {})) {
      if (!r || typeof r !== 'object' || !r.n) continue;
      rows.push({
        _id: `sf:${path.basename(rel)}:${cellId}:${route}`, source: 'score_file', grain: 'cell', source_ref: { file: rel, id: `${cellId}|${route}` },
        origin: 'test', test_id: path.basename(rel).replace(/\.score\.json$/, ''), run_id: null, cell: cellId, cell_real: null,
        book_id: null, page_id: null, page_number: null, language: cl.lang ? String(cl.lang).toLowerCase() : null, script_type: null,
        task: cl.task ?? null, route, arm: route, model: modelOfRoute(route), model_from: modelOfRoute(route) ? 'route id' : null, effort: effortOfRoute(route),
        judge: { model: typeof d.judge === 'string' ? d.judge.slice(0, 120) : null, instrument: typeof d.judge === 'string' ? d.judge.slice(0, 200) : null, effort: null },
        draw: 'unknown', draw_raw: typeof d.frame === 'string' ? d.frame.slice(0, 200) : null, kind: 'item', exposure: null,
        verdict: null, n: r.n, books: r.books ?? null, k_accept: kOf(r.accept), k_wrong_text: kOf(r.wrong_text_pages),
        rep: 0, dup_of: null, judged_at: d.generated_at ?? null, text_hash: null,
      });
    }
  }
  return { rows, n, held, covered: false };
}

// ---- main ------------------------------------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.findIndex((a) => a === k || a.startsWith(`${k}=`)); if (i < 0) return null; return args[i].includes('=') ? args[i].split('=').slice(1).join('=') : args[i + 1]; };
  const dry = args.includes('--dry-run');
  const only = opt('--only') ? new Set(opt('--only').split(',')) : null;
  const want = (s) => !only || only.has(s);
  const report = { built_at: new Date().toISOString(), sources: {} };
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const out = db.collection(STORE_COLLECTION);
  const builtAt = new Date();

  const books = new Map();
  const buffer = [];
  let written = 0;
  const flush = async (force) => {
    if (!force && buffer.length < 2000) return;
    if (!buffer.length) return;
    const batch = buffer.splice(0);
    // fill language / year from the books collection (by id OR _id: 16K books have a re-minted _id)
    const ids = [...new Set(batch.map((r) => r.book_id).filter((b) => b && !books.has(b)))];
    if (ids.length) {
      const docs = await db.collection('books').find({ $or: [{ id: { $in: ids } }, { _id: { $in: ids } }] }, { projection: { id: 1, language: 1, year: 1, published: 1 } }).toArray();
      for (const b of docs) books.set(b.id ?? String(b._id), b), books.set(String(b._id), b);
      for (const i of ids) if (!books.has(i)) books.set(i, null);
    }
    for (const r of batch) {
      const b = r.book_id ? books.get(r.book_id) : null;
      r.book_language = b?.language ? String(b.language).toLowerCase() : null;
      if (!r.language) r.language = r.book_language;
      // a recorded model name may carry its level (text_provenance writes gemini-3.8-flash-low): split it into effort
      const lv = typeof r.model === 'string' && r.model.match(/^(.*?)-(minimal|low|medium|high|xhigh)$/);
      if (lv) { r.model = lv[1]; r.effort = r.effort ?? lv[2]; }
      r.year = yearOf(b); // imprint-write-ok: eval_judgments row field, read-only copy of the book's year, never a books write
      r.period = periodOf(r.year);
      r.built_at = builtAt;
    }
    if (dry) { written += batch.length; return; }
    const ops = batch.map(({ _id, ...rest }) => ({ updateOne: { filter: { _id }, update: { $set: { ...rest, seen_at: builtAt }, $setOnInsert: { first_seen: builtAt } }, upsert: true } }));
    const res = await out.bulkWrite(ops, { ordered: false });
    written += batch.length;
    return res;
  };
  const push = async (r) => { buffer.push(r); await flush(false); };

  // lane_judge verdict ids that mirror a book_checks paired-fifths-check page
  // all origins: the store holds every judged row, live and test, with `origin` kept so its readers can filter.
  const L = db.collection('lane_judge_verdicts');
  const mirrored = new Set();
  for await (const v of L.find({ 'test.verdict_id': { $type: 'string' } }, { projection: { 'test.verdict_id': 1 } }).batchSize(1000)) {
    const [cid, pn] = v.test.verdict_id.split(':');
    if (cid && pn) mirrored.add(`${cid}:${pn}`);
  }

  // INCREMENTAL by default: read only source rows the store does not hold yet (ids first, then those rows). A source row
  // edited after it was stored (a regrade adds severity_v2) is picked up by the weekly --full pass.
  const full = args.includes('--full');
  report.mode = full ? 'full' : 'incremental';
  const known = async (source) => {
    if (full) return null;
    const set = new Set();
    for await (const r of out.find({ source }, { projection: { _id: 0, 'source_ref.id': 1 } }).batchSize(1000)) set.add(r.source_ref?.id);
    return set;
  };
  const newIds = async (coll, filter, knownSet) => {
    const ids = [];
    for await (const d of db.collection(coll).find(filter, { projection: { _id: 1 } }).batchSize(1000)) if (!knownSet.has(String(d._id))) ids.push(d._id);
    return ids;
  };
  async function* rowsOf(coll, filter, projection, knownSet, batchSize) {
    if (!knownSet) { yield* db.collection(coll).find(filter, { projection }).batchSize(batchSize); return; }
    const ids = await newIds(coll, filter, knownSet);
    for (let i = 0; i < ids.length; i += batchSize) yield* await db.collection(coll).find({ _id: { $in: ids.slice(i, i + batchSize) } }, { projection }).toArray();
  }

  // 1. book_checks (first: it supplies the writer of mirrored lane_judge rows)
  const BC_FILTER = { page_findings: { $type: 'array' } };
  const prov = new Map();
  const addProv = (c) => { for (const t of c.text_provenance || []) prov.set(`${String(c._id)}:${t.page_number}`, { ocr_model: t.ocr_model ?? null, translation_model: t.translation_model ?? null }); };
  if (want('book_checks')) {
    let n = 0, dups = 0;
    for await (const c of rowsOf('book_checks', BC_FILTER, { book_id: 1, method_id: 1, run_id: 1, reader: 1, pages_read: 1, exposure: 1, frame: 1, checked_at: 1, page_findings: 1, page_notes: 1, text_provenance: 1 }, await known('book_checks'), 500)) {
      addProv(c);
      for (const r of fromBookCheck(c, { mirrored })) { n++; if (r.dup_of) dups++; await push(r); }
    }
    report.sources.book_checks = { rows: n, dup_of_lane_judge: dups };
  }
  // 2. lane_judge_verdicts, every row (live and test)
  if (want('lane_judge')) {
    const docs = [];
    for await (const v of rowsOf('lane_judge_verdicts', {}, { usage: 0 }, await known('lane_judge'), 1000)) docs.push(v);
    // the writer of a mirrored paired-fifths-check row is in its check's text_provenance
    const need = [...new Set(docs.map((v) => String(v.test?.verdict_id ?? '').split(':')[0]).filter((c) => /^[0-9a-f]{24}$/.test(c)))];
    const { ObjectId } = await import('mongodb');
    for (let i = 0; i < need.length; i += 1000) {
      const chunk = need.slice(i, i + 1000);
      for await (const c of db.collection('book_checks').find({ _id: { $in: [...chunk, ...chunk.map((x) => new ObjectId(x))] } }, { projection: { text_provenance: 1 } }).batchSize(1000)) addProv(c);
    }
    for (const v of docs) await push(fromLaneJudge(v, { prov }));
    report.sources.lane_judge = { rows: docs.length };
  }
  // 3. spare audit on disk
  if (want('spare_audit')) {
    const dir = opt('--spare-audit');
    const { rows, files, runs } = fromSpareAudit(dir);
    // page ids by (book_id, page_number)
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      const docs = await db.collection('pages').find({ $or: batch.map((r) => ({ book_id: r.book_id, page_number: r.page_number })) }, { projection: { id: 1, book_id: 1, page_number: 1 } }).toArray();
      const m = new Map(docs.map((p) => [`${p.book_id}|${p.page_number}`, p.id ?? String(p._id)]));
      for (const r of batch) r.page_id = m.get(`${r.book_id}|${r.page_number}`) ?? null;
    }
    for (const r of rows) await push(r);
    report.sources.spare_audit = { dir: dir ?? null, runs: runs ?? 0, review_files: files, rows: rows.length,
      opus: rows.filter((r) => r.source === 'spare_audit').length, gemini: rows.filter((r) => r.source === 'spare_audit_gemini').length };
  }
  // 4. applied corrections
  if (want('correction')) {
    let n = 0;
    for await (const pc of db.collection('page_corrections').find({ status: { $in: ['applied', 'partially_applied'] } }, { projection: { book_id: 1, page_id: 1, page_number: 1, field: 1, via: 1, created_at: 1, reviewed_by: 1 } }).batchSize(1000)) {
      n++;
      await push({ _id: `pc:${pc._id}`, source: 'correction', grain: 'page', source_ref: { collection: 'page_corrections', id: String(pc._id) }, origin: null, test_id: null, run_id: null, cell: null, cell_real: null,
        book_id: pc.book_id ?? null, page_id: pc.page_id ?? null, page_number: pc.page_number ?? null, language: null, script_type: null,
        task: 'correction', field: pc.field ?? null, route: null, arm: 'stored', model: null, model_from: null, effort: null,
        judge: { model: `human-or-job:${pc.reviewed_by ?? '?'}`, instrument: `page_corrections:${pc.via ?? '?'}`, effort: null },
        draw: 'picked', draw_raw: 'picked', kind: 'item', exposure: 'served', positive_only: true,
        verdict: { accept: false, wrong_text: null, serious: true, fidelity: null, defects: null }, rep: 0, dup_of: null, judged_at: iso(pc.created_at), text_hash: null });
    }
    report.sources.correction = { rows: n };
  }
  // 5. score files not held per page
  if (want('score_file')) {
    const ev = await L.aggregate([{ $group: { _id: '$test.evidence', n: { $sum: 1 } } }]).toArray();
    const ljvByEvidence = new Map(ev.map((x) => [x._id, x.n]));
    const files = {};
    let n = 0;
    for (const f of fs.readdirSync(path.join(REPO, EVIDENCE_DIR)).filter((x) => x.endsWith('.score.json')).sort()) {
      const rel = `${EVIDENCE_DIR}/${f}`;
      const d = JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));
      const res = fromScoreFile(rel, d, { ljvByEvidence });
      files[f] = { pages: res.n, in_lane_judge: res.held, covered: res.covered, cell_rows: res.rows.length };
      for (const r of res.rows) { n++; await push(r); }
    }
    report.sources.score_file = { rows: n, files };
  }
  await flush(true);
  report.written = written;
  report.dry_run = dry;
  if (!dry) {
    await out.createIndex({ source: 1, grain: 1 });
    await out.createIndex({ language: 1, task: 1, route: 1 });
    await out.createIndex({ book_id: 1, page_number: 1 });
    await out.createIndex({ test_id: 1 });
    await out.createIndex({ evidence: 1 });
    await out.createIndex({ cell: 1, route: 1 });
  }
  await client.close();
  const rp = opt('--report');
  if (rp) fs.writeFileSync(rp, JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, (k, v) => (k === 'files' ? `${Object.keys(v).length} files` : v), 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
