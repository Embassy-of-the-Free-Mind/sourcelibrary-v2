#!/usr/bin/env node
// PRIOR ART: scripts/eval/confidence-7866/regrade.mjs re-grades stored route-judge verdicts by rule (no model, no
// rubric); scripts/eval/error-zoo/second-read.mjs re-reads PAGES with the other family (an image read, page level);
// scripts/eval/error-zoo/classify-unclassed.py gives a class to unclassed findings, not a severity. The 80-row blind
// re-grade of 2026-11-20 (ops quality/fix-exposure-2026-11-20/regrade80.jsonl) was a one-off by hand. Nothing grades
// every stored book_checks defect on the adopted rubric (scripts/lib/severity-rubric.mjs), text only, and writes it
// beside the old label. This does (#656).
/**
 * severity-v2-backscore — re-grade stored paired-fifths-check defects on the critical / major / minor rubric (#656).
 *
 * Text only: the grader sees each defect's pane, class, quote and the judge's `what`, and the book's language; never the
 * old severity, never the page. agy Gemini 3.8 Flash medium (subscription; never the paid API), ~40 defects a call.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/error-zoo/severity-v2-backscore.mjs <step> --dir=DIR
 *     extract                 every defect of every paired-fifths-check row → DIR/defects.jsonl (one line a defect)
 *     grade [--only=FILE] [--cosmetic-sample=300] [--batch=40] [--concurrency=3] [--max-calls=N]
 *                             grades wrong_text and misleads defects (and a seeded random sample of cosmetic ones)
 *                             → DIR/grades.jsonl, resumable: a defect already in it is not sent again
 *     report                  counts by old severity × new grade, and the cosmetic sample's critical share
 *     apply [--apply] [--cosmetic-rule]
 *                             writes severity_v2 / severity_v2_sure / severity_v2_by onto book_checks (write-once,
 *                             attachSeverityV2); --cosmetic-rule also marks every ungraded cosmetic defect minor by rule
 *                             (only when the sample came back under 2% critical; it says so in severity_v2_by.method)
 *
 * A defect is addressed by row _id, page_notes index and defects index; the write also requires the stored quote and
 * what to be unchanged, so an index can never land on another defect. Rows are write-once (book-checks.mjs), so the
 * indexes are stable.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../../lib/mongo.mjs';
import { SEVERITY_V2, SEVERITY_RUBRIC_TEXT } from '../../lib/severity-rubric.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
export const METHOD = 'text-regrade-656';
export const RULE_METHOD = 'rule-cosmetic-656';
export const MODEL = process.env.BACKSCORE_MODEL || 'gemini-3.8-flash-medium';
export const PROMPT_VERSION = 'regrade-656-v1';

/** "O6 meaning-changing misread" for each class code, from the route judge's own taxonomy line. */
export function classNames(taxonomy) {
  const out = {};
  for (const part of String(taxonomy).split(/;\s*/)) { const m = part.trim().match(/^([A-Z]\d+)\s+(.*)$/); if (m) out[m[1]] = m[2].trim(); }
  return out;
}

export const keyOf = (d) => `${d.row}:${d.pi}:${d.di}`;
/** A fingerprint of what the grade was given, so a write can check the stored defect is still that one. */
export const fp = (quote, what) => crypto.createHash('sha256').update(`${quote ?? ''}\u0000${what ?? ''}`).digest('hex').slice(0, 16);

/** The grader prompt for one batch: items [{ id, pane, class, quote, what }]. */
export function gradePrompt(lang, items, names = {}) {
  const lines = items.map((d) => JSON.stringify({ id: d.id, pane: d.pane, class: d.class ? `${d.class}${names[d.class] ? ` ${names[d.class]}` : ''}` : 'none', quote: String(d.quote ?? '').slice(0, 300), what: String(d.what ?? '').slice(0, 400) }));
  return `You are grading findings that a careful reader made about pages of historical books in a digital library. Each page is served as a transcription of the scan and an English translation. For each finding you have the pane it is in ("transcription" or "english"), the class the reader gave it, the exact words served ("quote"), and the reader's own account of what is wrong ("what"). The reader compared the page against its scan; trust the account of what the scan shows, and grade how much the error matters.

${SEVERITY_RUBRIC_TEXT}

Grade each finding by its consequence alone, as described in "what". If "what" says the served text is in fact right, or the finding is only about the library's markup, grade it "minor".

The books are mostly in ${lang || 'several languages'}.

FINDINGS (one JSON object a line):
${lines.join('\n')}

Do not open, read or write any file and do not use any tool: everything is above.
Answer with one JSON array only, one entry per finding, in the same order, every id once:
[{"id": "${items[0]?.id ?? 'd01'}", "severity": "critical|major|minor", "sure": true, "why": "at most twelve words"}, ...]`;
}

/** The grader's JSON for the ids sent, or null when it is not one valid entry per id. */
export function parseGrades(text, ids) {
  const m = String(text || '').match(/\[[\s\S]*\]/);
  if (!m) return null;
  let v; try { v = JSON.parse(m[0]); } catch { return null; }
  if (!Array.isArray(v)) return null;
  const by = new Map();
  for (const g of v) {
    if (!g || !ids.includes(g.id) || by.has(g.id) || !SEVERITY_V2.includes(g.severity) || typeof g.sure !== 'boolean') return null;
    by.set(g.id, { severity: g.severity, sure: g.sure, why: String(g.why ?? '').slice(0, 200) });
  }
  return by.size === ids.length ? by : null;
}

/** A seeded shuffle (mulberry32), so the cosmetic sample is the same on every resume. */
export function seededSample(arr, n, seed = 656) {
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...arr].sort((x, y) => (x.key < y.key ? -1 : 1));
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);

async function extract(dir) {
  const out = fs.createWriteStream(path.join(dir, 'defects.jsonl'));
  let n = 0;
  await withMongo(async (db) => {
    const langs = new Map();
    const cur = db.collection('book_checks').find({ method_id: 'paired-fifths-check' }, { projection: { _id: 1, book_id: 1, run_id: 1, method_version: 1, frame: 1, page_notes: 1 } }).batchSize(500);
    for await (const r of cur) {
      if (!langs.has(r.book_id)) {
        const b = await db.collection('books').findOne({ $or: [{ id: r.book_id }, { _id: r.book_id }] }, { projection: { language: 1 } });
        langs.set(r.book_id, b?.language ?? null);
      }
      (r.page_notes ?? []).forEach((p, pi) => (p.defects ?? []).forEach((d, di) => {
        const rec = { row: String(r._id), pi, di, book_id: r.book_id, run_id: r.run_id, method_version: r.method_version, stratum: r.frame?.stratum ?? null, cell: r.frame?.cell ?? null,
          page_number: p.page_number, lang: langs.get(r.book_id), layer: d.layer ?? null, class: d.class ?? null, quote: d.quote ?? null, what: d.what ?? null, severity: d.severity,
          fp: fp(d.quote, d.what), ...(d.severity_v2 ? { severity_v2: d.severity_v2 } : {}) };
        rec.key = keyOf(rec);
        out.write(JSON.stringify(rec) + '\n'); n++;
      }));
    }
  }, { noTimeout: true });
  await new Promise((r) => out.end(r));
  console.log(`extract: ${n} defects → ${path.join(dir, 'defects.jsonl')}`);
}

/** One graded batch through agy, text only, in an empty gated workspace. */
async function gradeBatch(batch, names, { home } = {}) {
  const { agyCall, installToolGate, installNarrowAgent, stdinArgs, stdinMessage, gateCalls } = await import('../../lib/agy-cli.mjs');
  const items = batch.map((d, i) => ({ id: `d${String(i + 1).padStart(2, '0')}`, pane: d.layer === 'english' ? 'english' : d.layer === 'transcription' ? 'transcription' : 'transcription or english (unrecorded)', class: d.class, quote: d.quote, what: d.what }));
  const langs = [...new Set(batch.map((d) => d.lang).filter(Boolean))];
  const prompt = gradePrompt(langs.length === 1 ? langs[0] : langs.slice(0, 4).join(', '), items, names);
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sev2-'));
  try {
    const log = installToolGate(ws, { task: 'translate' });
    const agent = installNarrowAgent(ws, 'translate');
    const r = await agyCall([...stdinArgs(300), '--model', MODEL, ...agent], ws, { input: stdinMessage(prompt), turns: 1, killAfterMs: 360_000, ...(home !== undefined && { agyHome: home }) });
    const grades = r.cls ? null : parseGrades(r.text, items.map((x) => x.id));
    return { cls: r.cls ?? (grades ? null : 'unparseable'), grades: grades ? batch.map((d, i) => ({ key: d.key, ...grades.get(items[i].id) })) : null, usage: r.usage, secs: r.secs, tools: gateCalls(log), prompt_sha: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16), raw: grades ? undefined : String(r.text || '').slice(0, 400) };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

async function grade(dir) {
  const { TAXONOMY } = await import('../route-judge-6740/judge.mjs');
  const names = classNames(TAXONOMY);
  const all = readJsonl(arg('only') ? path.resolve(arg('only')) : path.join(dir, 'defects.jsonl'));
  const gradesFile = path.join(dir, arg('grades', 'grades.jsonl'));
  const done = new Set(readJsonl(gradesFile).map((g) => g.key));
  const cosN = Number(arg('cosmetic-sample', 300));
  const severe = all.filter((d) => d.severity === 'wrong_text' || d.severity === 'misleads');
  const cos = seededSample(all.filter((d) => d.severity === 'cosmetic'), cosN);
  // Group by language so a batch has one language where possible; within it, keep a book's defects together.
  const todo = [...severe, ...cos].filter((d) => !done.has(d.key)).sort((a, b) => String(a.lang).localeCompare(String(b.lang)) || String(a.book_id).localeCompare(String(b.book_id)) || a.key.localeCompare(b.key));
  const size = Number(arg('batch', 40)), conc = Number(arg('concurrency', 3)), maxCalls = Number(arg('max-calls', Infinity));
  const batches = []; for (let i = 0; i < todo.length; i += size) batches.push(todo.slice(i, i + size));
  console.log(`grade: ${severe.length} severe + ${cos.length} cosmetic sample; ${done.size} already graded; ${todo.length} to grade in ${batches.length} calls (${MODEL}, ${size} a call, ${conc} at once)`);
  const homes = (arg('homes', '') || '').split(',').map((h) => (h === 'default' ? '' : h));
  const out = fs.createWriteStream(gradesFile, { flags: 'a' });
  const log = fs.createWriteStream(path.join(dir, 'calls.jsonl'), { flags: 'a' });
  let calls = 0, ok = 0, failed = 0, stop = null;
  await Promise.all(Array.from({ length: conc }, async (_, w) => {
    const home = homes[w % homes.length] || undefined;
    while (!stop && batches.length) {
      if (calls >= maxCalls) { stop = `call cap ${maxCalls}`; break; }
      const b = batches.shift(); calls++;
      let r = await gradeBatch(b, names, { home });
      if (r.cls && r.cls !== 'quota') r = await gradeBatch(b, names, { home }); // one retry on a bad reply
      log.write(JSON.stringify({ at: new Date().toISOString(), n: b.length, cls: r.cls, secs: r.secs, usage: r.usage, tools: r.tools, prompt_sha: r.prompt_sha, home: home ?? 'default', ...(r.raw ? { raw: r.raw } : {}) }) + '\n');
      if (r.cls === 'quota') { stop = 'quota'; batches.unshift(b); break; }
      if (!r.grades) { failed++; continue; }
      const at = new Date().toISOString();
      for (const g of r.grades) out.write(JSON.stringify({ ...g, model: MODEL, prompt_version: PROMPT_VERSION, at }) + '\n');
      ok++;
      if (ok % 10 === 0) console.log(`  ${ok} calls graded, ${failed} failed, ${batches.length} left`);
    }
  }));
  await new Promise((r) => out.end(r)); await new Promise((r) => log.end(r));
  console.log(`grade: ${ok} calls graded, ${failed} failed${stop ? `; stopped: ${stop}` : ''}`);
}

function report(dir) {
  const all = new Map(readJsonl(path.join(dir, 'defects.jsonl')).map((d) => [d.key, d]));
  const t = {};
  for (const g of readJsonl(path.join(dir, arg('grades', 'grades.jsonl')))) {
    const d = all.get(g.key); if (!d) continue;
    const k = `${d.severity} ${d.layer ?? '-'}`; t[k] ??= { n: 0, critical: 0, sure_critical: 0, major: 0, minor: 0 };
    t[k].n++; t[k][g.severity]++; if (g.severity === 'critical' && g.sure) t[k].sure_critical++;
  }
  console.table(t);
  return t;
}

async function apply(dir) {
  const { attachSeverityV2 } = await import('../../lib/book-checks.mjs');
  const APPLY = process.argv.includes('--apply');
  const all = readJsonl(path.join(dir, 'defects.jsonl'));
  const by = new Map(all.map((d) => [d.key, d]));
  const grades = new Map(readJsonl(path.join(dir, arg('grades', 'grades.jsonl'))).map((g) => [g.key, g])); // the last grade of a key wins
  const items = [];
  for (const [key, g] of grades) {
    const d = by.get(key); if (!d) continue;
    items.push({ row: d.row, pi: d.pi, di: d.di, quote: d.quote, what: d.what, severity_v2: g.severity, severity_v2_sure: g.sure, severity_v2_by: { model: g.model, method: METHOD, prompt_version: g.prompt_version, at: new Date(g.at) } });
  }
  if (process.argv.includes('--cosmetic-rule')) {
    const sample = [...grades.keys()].map((k) => by.get(k)).filter((d) => d?.severity === 'cosmetic');
    const crit = sample.filter((d) => grades.get(d.key).severity === 'critical').length;
    const share = sample.length ? crit / sample.length : 1;
    if (sample.length < 200 || share >= 0.02) { console.error(`cosmetic rule refused: ${crit}/${sample.length} of the graded cosmetic sample came back critical (needs >= 200 graded and < 2%)`); process.exit(2); }
    const at = new Date();
    for (const d of all) if (d.severity === 'cosmetic' && !grades.has(d.key)) items.push({ row: d.row, pi: d.pi, di: d.di, quote: d.quote, what: d.what, severity_v2: 'minor', severity_v2_sure: false, severity_v2_by: { model: null, method: RULE_METHOD, rule: `cosmetic → minor: ${crit}/${sample.length} of a seeded random sample graded critical by ${METHOD}`, at } });
  }
  console.log(`apply: ${items.length} grades${APPLY ? '' : ' (dry run; --apply writes)'}`);
  if (!APPLY) return;
  const res = { attached: 0, not_written: 0 };
  await withMongo(async (db) => {
    for (let i = 0; i < items.length; i += 1000) {
      const r = await attachSeverityV2(db, items.slice(i, i + 1000));
      for (const k of Object.keys(res)) res[k] += r[k];
      if ((i / 1000) % 10 === 0) console.log(`  ${i + 1000}/${items.length}: ${JSON.stringify(res)}`);
    }
  }, { noTimeout: true });
  console.log(`apply: ${JSON.stringify(res)}`);
}

async function main() {
  const step = process.argv[2], dir = path.resolve(arg('dir', process.env.JOB_SCRATCH ? path.join(process.env.JOB_SCRATCH, 'backscore') : ''));
  if (!step || !dir) { console.error('usage: severity-v2-backscore.mjs extract|grade|report|apply --dir=DIR'); process.exit(2); }
  fs.mkdirSync(dir, { recursive: true });
  if (step === 'extract') await extract(dir);
  else if (step === 'grade') await grade(dir);
  else if (step === 'report') report(dir);
  else if (step === 'apply') await apply(dir);
  else { console.error(`unknown step ${step}`); process.exit(2); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
