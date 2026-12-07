#!/usr/bin/env node
// PRIOR ART: scripts/lib/severity-rubric.mjs SEVERITY_RUBRIC_TEXT (the adopted #656 rubric, quoted unchanged) and
// scripts/eval/error-zoo/severity-v2-calibration.mjs `calibPrompt` (the image grader of #656, one finding a page; this
// grades all of a page's real differences in one call, so its prompt is restated, not imported);
// scripts/eval/route-judge-6740/judge.mjs TAXONOMY (the 44 classes of .claude/docs/page-error-taxonomy.md, as the judge
// is given them) and `opusCall`. The page bands are run.mjs `writeImages`, restated (run.mjs runs its CLI on import).
/**
 * #765, added after arm B ran (NOT PREREGISTERED; asked 2026-11-22 by inbox notes 17:04Z and 17:21Z): grade the 599
 * real differences of #623 (Opus classes R1 to R4) by the adopted severity rubric and one taxonomy class, one Opus call
 * a page with the image open. Nothing is written to Mongo.
 *
 *   node scripts/eval/judge-blind-read-765/grade.mjs run   [--concurrency=4]   $JOB_SCRATCH/run/grades.jsonl
 *   node scripts/eval/judge-blind-read-765/grade.mjs score                     results/severity.json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { opusCall, TAXONOMY } from '../route-judge-6740/judge.mjs';
import { SEVERITY_RUBRIC_TEXT } from '../../lib/severity-rubric.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import { isR } from '../judge-misses-by-kind-623/lib.mjs';
import * as L from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const RESULTS = path.join(HERE, 'results');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const SCR = process.env.JOB_SCRATCH || os.tmpdir();
const OUT = path.join(SCR, 'run');
const ITEMS623 = path.join(SCR, 'inputs/m623/items');
const GRADES = path.join(OUT, 'grades.jsonl');
const CALLS = path.join(OUT, 'opus-calls.jsonl');
const CAP = 1500;
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
export const PROMPT_VERSION = 'grade-765-v1';
const SEV = ['critical', 'major', 'minor', 'not_an_error'];
const CODES = new Set(TAXONOMY.match(/\b[IOTDE]\d{1,2}\b/g));

/** The real differences of #623 (Opus class R1 to R4), by page, with their texts from the job's item files. */
export function realDiffs() {
  const rows = jsonl(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/differences.jsonl')).filter((d) => isR(d.cls_opus));
  const byKey = new Map();
  for (const r of rows) {
    if (!byKey.has(r.key)) byKey.set(r.key, { item: J(path.join(ITEMS623, `${r.key}.json`)), diffs: [] });
    const p = byKey.get(r.key), d = p.item.asked_items.find((x) => x.i === r.i && x.side !== 'control');
    if (!d) throw new Error(`${r.key} #${r.i}: not in asked_items`);
    p.diffs.push({ ...r, d });
  }
  return byKey;
}

export function gradePrompt(item, diffs, bands) {
  const list = diffs.map((x, j) => `${j + 1}. a reference text has: "${x.d.ref_raw || '(nothing: the transcription adds this)'}"; the transcription has: "${x.d.read_raw || '(nothing: dropped)'}"; context in the transcription: "...${x.d.before ?? ''} [HERE] ${x.d.after ?? ''}..."`).join('\n');
  return `You are grading errors in a transcription of one page of a historical ${item.lang} book, for a library that publishes the transcription beside the page image. The image is the only authority.

The page image is the file ./page.jpg in your working directory (open it with Read before you answer). ${bands ?? ''}

An earlier look at the image found that at each place below the page does not print what the transcription has (the reference text is given for orientation; it can be wrong too). Read each place on the image yourself. If the transcription is in fact right there, grade it "not_an_error". Otherwise grade the error by the scale below, and give it the ONE class from the list that best names it.

${SEVERITY_RUBRIC_TEXT}
  "not_an_error": the transcription is right at this place, or the difference is only in the library's tags.

Classes:
${TAXONOMY}

Places (${diffs.length}):
${list}

Answer with one JSON object only:
{"opened": true, "grades": [{"n": 1, "severity": "critical|major|minor|not_an_error", "sure": true, "class": "O6", "why": "one line"}, ...]}`;
}

export function parseGrades(text, n) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  try {
    const v = JSON.parse(m[0]);
    if (!Array.isArray(v.grades) || v.grades.length !== n) return null;
    const by = new Map(v.grades.map((g) => [Number(g.n), g]));
    const out = [];
    for (let j = 1; j <= n; j++) {
      const g = by.get(j);
      if (!g || !SEV.includes(g.severity) || typeof g.sure !== 'boolean') return null;
      const cls = String(g.class || '').trim().toUpperCase();
      out.push({ n: j, severity: g.severity, sure: g.sure, class: CODES.has(cls) ? cls : (g.severity === 'not_an_error' ? null : 'E2'), class_raw: g.class ?? null });
    }
    return out;
  } catch { return null; }
}

/** run.mjs `writeImages`, restated: big images also as three overlapping bands at full resolution. */
async function writeImages(ws, img, script) {
  fs.copyFileSync(img, path.join(ws, 'page.jpg'));
  const m = await sharp(img).metadata();
  const long = script === 'han' ? m.width : m.height;
  if (Math.max(m.width, m.height) <= 1600) return null;
  const names = script === 'han' ? ['band-right.jpg', 'band-middle.jpg', 'band-left.jpg'] : ['band-top.jpg', 'band-middle.jpg', 'band-bottom.jpg'];
  const cuts = [[0, 0.4], [0.3, 0.7], [0.6, 1]];
  for (let i = 0; i < 3; i++) {
    const [a, b] = script === 'han' ? [1 - cuts[i][1], 1 - cuts[i][0]] : cuts[i];
    const o = Math.round(a * long), len = Math.round((b - a) * long);
    const ex = script === 'han' ? { left: o, top: 0, width: Math.min(len, m.width - o), height: m.height } : { left: 0, top: o, width: m.width, height: Math.min(len, m.height - o) };
    await sharp(img).extract(ex).jpeg({ quality: 90 }).toFile(path.join(ws, names[i]));
  }
  return script === 'han'
    ? `The same page is also cut into three overlapping vertical strips at full resolution: ./band-right.jpg (the right 40%), ./band-middle.jpg and ./band-left.jpg (the left 40%); open whichever you need to read a place closely.`
    : `The same page is also cut into three overlapping horizontal bands at full resolution: ./band-top.jpg (top 40%), ./band-middle.jpg (30% to 70%) and ./band-bottom.jpg (bottom 40%); open whichever you need to read a place closely.`;
}

async function run() {
  const pages = J(path.join(OUT, 'pages.json')), items = J(path.join(OUT, 'items.json'));
  const k2p = new Map(); for (const x of items) if (x.key) k2p.set(x.key, x.pid);
  const byKey = realDiffs();
  const prior = jsonl(GRADES), done = new Set(prior.filter((r) => r.grades).map((r) => r.key));
  const tries = new Map(); for (const r of prior) if (!r.grades) tries.set(r.key, (tries.get(r.key) ?? 0) + 1);
  const todo = [...byKey.keys()].filter((k) => !done.has(k) && (tries.get(k) ?? 0) < 3).sort((a, b) => L.seedOf(`g:${a}`) - L.seedOf(`g:${b}`));
  const limits = await import('../../lib/model-limits.mjs'); const st = {};
  let calls = jsonl(CALLS).length, stop = null, next = 0;
  console.log(`grade: ${todo.length} pages (${[...byKey.values()].reduce((a, p) => a + p.diffs.length, 0)} differences in all); opus calls so far ${calls}`);
  const one = async (key) => {
    const { item, diffs } = byKey.get(key), pg = pages[k2p.get(key)];
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'b765-grade-'));
    try {
      const bands = await writeImages(ws, pg.img, pg.script);
      const prompt = gradePrompt(item, diffs, bands);
      const t0 = Date.now();
      const r = await opusCall(prompt, ws);
      calls++; fs.appendFileSync(CALLS, JSON.stringify({ at: new Date().toISOString(), step: 'grade', set: 'grade', id: key, cls: r.cls, model: r.model, usage: r.usage }) + '\n');
      if (r.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(r.text).slice(0, 200) }); return; }
      const g = parseGrades(r.text, diffs.length);
      fs.appendFileSync(GRADES, JSON.stringify({ key, i: diffs.map((x) => x.i), grades: g, cls: g ? null : (r.cls || 'unparsed'), raw: g ? undefined : String(r.text).slice(0, 400), model: r.model, usage: r.usage, prompt_version: PROMPT_VERSION, prompt_sha: L.h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${key}: ${g ? g.map((x) => x.severity[0]).join('') : r.cls || 'unparsed'} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${key}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 4))) }, async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP) { stop = `opus cap ${CAP}`; break; }
      if (!st.meter || Date.now() - (st.at ?? 0) > 3 * 60e3) { st.meter = await claudeMeter(limits); st.at = Date.now(); }
      const why = paceBlock(st.meter, { weeklyMax: 85, sessionMax: 95 }); if (why) { stop = why; break; }
      await one(todo[next++]);
    }
  }));
  console.log(`grade: done; ${stop ?? 'complete'}; opus calls ${calls}`);
}

const STAGES = { run, score: async () => { const o = (await import('./grade-score.mjs')).scoreGrades({ OUT, RESULTS, REPO, SCR, realDiffs, J, jsonl }); W(path.join(RESULTS, 'severity.json'), o); console.log(JSON.stringify({ grader: o.grader, differences: o.differences, still_bad: { band: Object.fromEntries(Object.entries(o.still_bad.by_band).map(([k, v]) => [k, `A ${v.A.k}/${v.n} B ${v.B.k}/${v.n}`])), worst: Object.fromEntries(Object.entries(o.still_bad.by_worst).map(([k, v]) => [k, `A ${v.A.k}/${v.n} B ${v.B.k}/${v.n}`])) }, criticals_missed: o.criticals_missed, word: o.word_level_B_latin, s1: o.stage1_by_severity, cites: o.A_cites_when_rejecting }, null, 1)); } };
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stage = STAGES[process.argv[2]];
  if (!stage) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
  await stage();
}
