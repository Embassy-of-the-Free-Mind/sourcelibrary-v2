#!/usr/bin/env node
// PRIOR ART: scripts/eval/test-set-264/inventory.mjs — maps the benchmark reference records and the judged pages to
// router cells (run beside this for the reference counts; it does not count stored reads by the engine that wrote
// them). scripts/audit/holdings-count.mjs — page_revisions by label and an engine SAMPLE of live pages, no
// language x script x engine cut of the recent reads. scripts/eval/greek-ms-lora-5730/census.mjs — the 2026-10-22
// per-script census of aligned text, Greek-manuscript centred. None counts, per language and script type, the reads
// the current route wrote (training text) beside the page texts a judge accepted with the image open (checked text).
/**
 * ocr-train-scope-1734 (v3 #1734): what could train an OCR student today, counted from the stores. Read-only,
 * secondary reads, every query on an index or a small collection, each under maxTimeMS.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/ocr-train-scope-1734/count.mjs \
 *     --out=$JOB_SCRATCH/count.json [--since=2026-10-01] [--revisions]
 *
 * 1. READS: pages whose ocr.updated_at >= --since (index ocr.updated_at), grouped on the server by book, ocr.model,
 *    pages.script_type, the draft the read corrected (ocr.engine.input.draft.source) and ocr.pipeline; joined here to
 *    books.language / year. The engine family is the WRITER of the stored text (familyOf). A read is a teacher's
 *    output, not a label.
 * 2. CHECKED: lane_judge_verdicts, task ocr, kind item (live and test rows: this is a census, not router evidence),
 *    one row per page x judged text. `accepted` = the route judge's own accept with the image open; `clean` =
 *    accepted and no defect of severity misleads or wrong_text. Opus is the checker, not a person.
 * 3. --revisions: page_revisions by field x source (a full walk of the store, minutes; off by default).
 * 4. Small stores of human work: page_corrections, correction_events (by field and status).
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const has = (n) => process.argv.includes(`--${n}`);
const OUT = arg('out', null);
const SINCE = new Date(arg('since', '2026-10-01'));
if (!OUT) { console.error('--out=<file> is required (write under $JOB_SCRATCH, not the repo)'); process.exit(1); }
if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set: run with --env-file'); process.exit(2); }

/** Who wrote the stored text. An earlier branch wins. */
export function familyOf(model) {
  const m = String(model || '').toLowerCase();
  if (!m) return 'none';
  if (/hydrogen/.test(m)) return 'agy-hydrogen';
  if (/gemini-4/.test(m)) return 'agy-gemini4-other';
  if (/flash-lite/.test(m)) return 'flash-lite';
  if (/gemini-3\.[678]|antigravity/.test(m)) return 'agy-3.8-flash';
  if (/^gemini-3-flash/.test(m)) return 'flash3';
  if (/fable/.test(m)) return 'claude-fable';
  if (/opus/.test(m)) return 'claude-opus';
  if (/^claude/.test(m)) return 'claude-other';
  if (/paddle/.test(m)) return 'paddle';
  if (/yigdzin|yig-dzin/.test(m)) return 'yigdzin';
  if (/lighton/.test(m)) return 'lighton';
  if (/pero/.test(m)) return 'pero';
  if (/glm/.test(m)) return 'glm';
  if (/surya/.test(m)) return 'surya';
  if (/kraken/.test(m)) return 'kraken';
  if (/ndl/.test(m)) return 'ndl';
  if (/^ia-ocr|abbyy|tesseract/.test(m)) return 'archive-ocr';
  return 'other';
}
/** The current teachers: what a student trained today would be distilled from. */
export const TEACHER = new Set(['agy-hydrogen', 'agy-gemini4-other', 'agy-3.8-flash', 'claude-opus', 'claude-fable']);
const scriptOf = (s) => (s === 'printed' || s === 'print' || s === 'mixed' ? 'print' : s === 'handwritten' || s === 'manuscript' ? 'manuscript' : 'unknown');
/** Route name of a judged text -> the family that wrote the text judged (the last stage of the route). */
export function routeFamily(route) {
  const r = String(route || '').toLowerCase();
  const last = r.split('>').pop();
  if (/opus|two-read/.test(last)) return 'claude-opus';
  if (/fable/.test(last)) return 'claude-fable';
  if (/sonnet|haiku/.test(last)) return 'claude-other';
  if (/h4|hydrogen/.test(last)) return 'agy-hydrogen';
  if (/agy|flash-low|argon|gemini-4|3\.8/.test(last)) return 'agy-3.8-flash';
  if (/lite/.test(last)) return 'flash-lite';
  if (/3flash|flash3|gemini-stored|served/.test(last)) return 'stored-other';
  if (/paddle/.test(last)) return 'paddle';
  if (/yigdzin/.test(last)) return 'yigdzin';
  if (/gpu|lighton|pero|glm|surya|kraken|ndl|makhzan/.test(last)) return 'gpu-bare';
  return 'other';
}

const client = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' });
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'bookstore');
const out = { issue: 1734, generated_by: 'scripts/eval/ocr-train-scope-1734/count.mjs', at: new Date().toISOString(), since: SINCE.toISOString() };
const t0 = Date.now();
const log = (...a) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

async function booksFor(ids) {
  const map = new Map();
  const list = [...ids];
  for (let i = 0; i < list.length; i += 2000) {
    const chunk = list.slice(i, i + 2000);
    const rows = await db.collection('books').find({ id: { $in: chunk } }, { projection: { id: 1, language: 1, year: 1, visible: 1, pages_count: 1 }, maxTimeMS: 120000 }).toArray();
    for (const b of rows) map.set(b.id, b);
  }
  return map;
}
const add = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

// ── 1. reads written since SINCE ─────────────────────────────────────────────
log('reads: grouping pages with ocr.updated_at >=', SINCE.toISOString());
const groups = await db.collection('pages').aggregate([
  { $match: { 'ocr.updated_at': { $gte: SINCE } } },
  { $group: { _id: { b: '$book_id', m: '$ocr.model', s: '$script_type', d: '$ocr.engine.input.draft.source', p: '$ocr.pipeline' }, n: { $sum: 1 } } },
], { hint: { 'ocr.updated_at': -1 }, allowDiskUse: true, maxTimeMS: 45 * 60 * 1000 }).toArray();
log('reads: groups', groups.length);
const bookMap = await booksFor(new Set(groups.map((g) => g._id.b)));
const reads = {};        // language | script | family -> { pages, books:Set, corrected, pipelines }
let readTotal = 0;
for (const g of groups) {
  const b = bookMap.get(g._id.b);
  const lang = b?.language || '(no book record by id)';
  const key = [lang, scriptOf(g._id.s), familyOf(g._id.m)].join('|');
  const r = (reads[key] ||= { pages: 0, books: new Set(), over_draft: 0, pipelines: {} });
  r.pages += g.n; r.books.add(g._id.b); readTotal += g.n;
  if (g._id.d) r.over_draft += g.n;
  add(r.pipelines, g._id.p || '(none)', g.n);
}
out.reads = { total_pages: readTotal, rows: Object.entries(reads).map(([k, r]) => { const [language, script, family] = k.split('|'); return { language, script, family, teacher: TEACHER.has(family), pages: r.pages, books: r.books.size, over_draft: r.over_draft, pipelines: Object.fromEntries(Object.entries(r.pipelines).sort((a, b) => b[1] - a[1]).slice(0, 6)) }; }).sort((a, b) => b.pages - a.pages) };

// ── 2. page texts a judge read against the image ─────────────────────────────
log('checked: reading lane_judge_verdicts (ocr items)');
// all origins: a census of page texts a judge read against the image, not router evidence; a cell test's arm text
// (origin 'test') was checked the same way as a live lane's.
const rows = await db.collection('lane_judge_verdicts').find(
  { kind: 'item', task: { $ne: 'translation' } },
  { projection: { page_id: 1, book_id: 1, page_number: 1, route: 1, lang: 1, script_type: 1, origin: 1, selection: 1, 'verdict.accept': 1, 'verdict.defects.severity': 1, 'write.text_sha': 1, text_hash: 1, 'judge.model_reported': 1, 'judge.by': 1, 'judge.instrument': 1, task: 1 }, maxTimeMS: 300000 },
).toArray();
log('checked: rows', rows.length);
const vBooks = await booksFor(new Set(rows.map((r) => r.book_id).filter(Boolean)));
const texts = new Map();   // page x text -> one record (a text judged twice counts once; accepted only if every judging accepted)
let noVerdict = 0, notOpus = 0;
for (const r of rows) {
  if (typeof r.verdict?.accept !== 'boolean') { noVerdict++; continue; }
  const judge = `${r.judge?.model_reported || ''} ${r.judge?.by || ''}`.toLowerCase();
  if (!/opus/.test(judge)) { notOpus++; continue; }
  const pid = r.page_id || `${r.book_id}:${r.page_number}`;
  const sha = r.write?.text_sha || r.text_hash || `route:${r.route}`;
  const key = `${pid}|${sha}`;
  const sev = (r.verdict.defects || []).map((d) => d?.severity);
  const clean = r.verdict.accept && !sev.some((s) => s === 'misleads' || s === 'wrong_text');
  const t = texts.get(key);
  if (!t) texts.set(key, { book_id: r.book_id, lang: vBooks.get(r.book_id)?.language || r.lang || '(unknown)', script: scriptOf(r.script_type), family: routeFamily(r.route), accept: r.verdict.accept, clean, has_sha: Boolean(r.write?.text_sha || r.text_hash) });
  else { t.accept = t.accept && r.verdict.accept; t.clean = t.clean && clean; }
}
const checked = {};
for (const t of texts.values()) {
  const key = [t.lang, t.script, t.family].join('|');
  const c = (checked[key] ||= { texts: 0, accepted: 0, clean: 0, accepted_with_hash: 0, books: new Set(), books_accepted: new Set() });
  c.texts++; c.books.add(t.book_id);
  if (t.accept) { c.accepted++; c.books_accepted.add(t.book_id); if (t.has_sha) c.accepted_with_hash++; }
  if (t.clean) c.clean++;
}
out.checked = { rows: rows.length, rows_without_parsed_verdict: noVerdict, rows_not_judged_by_opus: notOpus, distinct_page_texts: texts.size, by: Object.entries(checked).map(([k, c]) => { const [language, script, family] = k.split('|'); return { language, script, family, teacher: TEACHER.has(family), texts: c.texts, accepted: c.accepted, clean: c.clean, accepted_with_hash: c.accepted_with_hash, books: c.books.size, books_accepted: c.books_accepted.size }; }).sort((a, b) => b.accepted - a.accepted) };

// ── 3. page_revisions by field x source (optional: a full walk) ──────────────
if (has('revisions')) {
  log('revisions: grouping page_revisions by field x source (full walk)');
  out.revisions = (await db.collection('page_revisions').aggregate([{ $group: { _id: { f: '$field', s: '$source' }, n: { $sum: 1 } } }], { allowDiskUse: true, maxTimeMS: 40 * 60 * 1000 }).toArray())
    .map((g) => ({ field: g._id.f ?? null, source: g._id.s ?? null, rows: g.n })).sort((a, b) => b.rows - a.rows);
}

// ── 4. human work ────────────────────────────────────────────────────────────
out.human = {};
for (const name of ['page_corrections', 'correction_events']) {
  out.human[name] = (await db.collection(name).aggregate([{ $group: { _id: { f: '$field', s: '$status' }, n: { $sum: 1 } } }], { maxTimeMS: 60000 }).toArray()).map((g) => ({ field: g._id.f ?? null, status: g._id.s ?? null, rows: g.n }));
}

fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
log('wrote', OUT);
await client.close();
