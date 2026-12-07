#!/usr/bin/env node
// PRIOR ART: see lib.mjs. The two calls are reused, not rebuilt: route-judge-6740/judge.mjs `opusCall` (claude -p
// --model opus, Read only, lean flags) and the gated agy call of judge-compare-7611 as #623 restated it
// (agy-cli.mjs installToolGate + agyCall + gateCalls; a reply counts only if the image was opened). The blind read is
// the call that made #7263's CHURRO Opus reads (judge-calibration-7263/run.mjs `reads --by=opus`: the live OCR prompt
// v19.1 "Standard OCR", prompt sha 34f12611ca3d77e9, then unwrapRead), restated with that prompt pinned from Mongo.
// The bands for big images are #623's run.mjs `writeImages`, restated (that file runs its CLI on import). The meter
// guard is lane-judge-sampler.mjs `claudeMeter` + `paceBlock`, as #670 used it.
/**
 * #765: blind read, then compare. Preregistration and results:
 * scripts/eval/experiments/2026-11-22-judge-blind-read-765.md.
 *
 *   node scripts/eval/judge-blind-read-765/run.mjs setup                      items, pages, texts (no call)
 *   node scripts/eval/judge-blind-read-765/run.mjs simulate                   what the primary test can tell (no call)
 *   node scripts/eval/judge-blind-read-765/run.mjs read    --set=s1|rep|s2c|s2t [--concurrency=4]   step 1, Opus
 *   node scripts/eval/judge-blind-read-765/run.mjs compare --set=...          step 2, script only
 *   node scripts/eval/judge-blind-read-765/run.mjs look    --set=...          step 3, Opus
 *   node scripts/eval/judge-blind-read-765/run.mjs confirm                    Gemini 3.8 Flash on B's flags on clean text
 *   node scripts/eval/judge-blind-read-765/run.mjs score                      results/score.json, results/rows.jsonl
 *
 * Inputs (READ ONLY, copied to $JOB_SCRATCH/inputs): #670's and #623's and #624's scratch, the CHURRO and typed
 * reference job data, the OCR prompt v19.1. CHURRO-DS is research use only: no CHURRO words are committed. Nothing is
 * written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { adjudicationPrompt, parseAdjudication, classOf, isR } from '../judge-misses-by-kind-623/lib.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import * as L from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const RESULTS = path.join(HERE, 'results');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const SCR = process.env.JOB_SCRATCH || os.tmpdir();
const IN = path.join(SCR, 'inputs');
const OUT = path.resolve(arg('out') || path.join(SCR, 'run'));
const DATA = path.join(IN, 'judge-data-571');
const CH = path.join(DATA, 'judge-cal-churro-7263/judge-cal-7263');
const TY = path.join(DATA, 'router-defaults-calib-7263/judge-cal-7866bar');
const CAP = { opus: 1500, flash: 600 };
const PROMPT_SHA = '34f12611ca3d77e9';
const IMG = {
  opus: 'the file ./page.jpg in your working directory (open it with Read before you answer)',
  flash: 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled',
};
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const Wgz = (f, x) => fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(x)));
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
const PRINT = ['churro-print', 'typed-print'];
const SETS = ['s1', 'rep', 's2c', 's2t'];
fs.mkdirSync(OUT, { recursive: true });

// ── setup: items, pages, texts ──
function setup() {
  const { pages: frame } = J(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/frame.json'));
  const fOf = new Map(frame.map((p) => [p.key, p]));
  const pid = (p) => (p.study === 'churro' ? `ch:${p.page}` : `ty:${p.uid}`);
  const pages = {};
  const addPage = (id, o) => { if (!pages[id]) pages[id] = o; return id; };
  const pageRec = (p) => addPage(pid(p), { pid: pid(p), study: p.study, lang: p.lang, script: p.script === 'han' ? 'han' : p.script, img: p.study === 'churro' ? path.join(CH, 'img', `${safe(p.page)}.jpg`) : path.join(TY, 'img', `${p.uid}.jpg`) });
  const items = [], texts = {};
  // stage 1: #670's items, its texts and its committed verdicts (arm A)
  const lad = J(path.join(IN, 'ladder670/items.json'));
  const ladT = Jgz(path.join(IN, 'ladder670/item-texts.json.gz'));
  const A = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-ladder-670/results/rows.jsonl')).map((r) => [r.id, r]));
  const cleanOf = new Map(lad.filter((x) => x.kind === 'clean').map((x) => [x.key, x.id]));
  for (const x of lad) {
    const p = fOf.get(x.key), id = pageRec(p), a = A.get(x.id);
    texts[x.id] = ladT[x.id].text;
    items.push({ id: x.id, set: 's1', key: x.key, pid: id, stratum: x.stratum, kind: x.kind, lang: p.lang, script: pages[id].script, writer: x.writer, cls: x.cls ?? null, ed: x.ed ?? null,
      g_page: x.g_page, own_group: x.own_group, seen_own: x.seen_own ?? null, base: cleanOf.get(x.key), A: a ? { accepted: a.accepted, caught: a.caught, named: a.named } : null });
  }
  // CHURRO print FAR and NEAR: #624's texts and committed Opus rows on the same pages
  const ngT = Jgz(path.join(IN, 'ng624/item-texts.json.gz'));
  const ngR = jsonl(path.join(REPO, 'scripts/eval/judge-nearglyph-624/results/rows.jsonl')).filter((r) => r.judge === 'opus');
  for (const key of [...new Set(lad.filter((x) => x.stratum === 'churro-print').map((x) => x.key))]) {
    const p = fOf.get(key), t = ngT[p.page];
    if (!t) continue;
    if (t.clean !== texts[cleanOf.get(key)]) throw new Error(`624 clean differs from the base on ${key}`);
    for (const k of ['far', 'near']) {
      if (!t[k]) continue;
      const id = `bf${L.h(`${key}:${k}`).slice(0, 12)}`, a = ngR.find((r) => r.page === p.page && r.kind === k);
      texts[id] = t[k];
      items.push({ id, set: 's1', key, pid: pid(p), stratum: 'churro-print', kind: k, lang: p.lang, script: p.script, writer: null, base: cleanOf.get(key), from: '624', A: a ? { accepted: a.accepted, caught: a.caught, named: a.named } : null });
    }
  }
  // wrong page: 6 items, this page's image and another stage-1 page's untouched text of the same language and study
  const s1keys = [...new Set(lad.map((x) => x.key))].sort((a, b) => L.seedOf(`wp:${a}`) - L.seedOf(`wp:${b}`));
  const slots = [['churro-print', 1], ['typed-print', 1], ['churro-ms', 2], ['typed-ms', 2]];
  const used = new Set();
  for (const [st, n] of slots) {
    let got = 0;
    for (const k of s1keys) {
      if (got >= n) break;
      const p = fOf.get(k); if (p.stratum !== st || used.has(k)) continue;
      const o = s1keys.find((k2) => k2 !== k && !used.has(k2) && fOf.get(k2).lang === p.lang && fOf.get(k2).study === p.study);
      if (!o) continue;
      used.add(k); used.add(o); got++;
      const id = `bw${L.h(`${k}:${o}`).slice(0, 12)}`;
      texts[id] = texts[cleanOf.get(o)];
      items.push({ id, set: 's1', key: k, pid: pid(p), stratum: st, kind: 'wrong_page', other: o, lang: p.lang, script: pages[pid(p)].script, A: null });
    }
  }
  // repeats: a second blind read on 10 seeded stage-1 pages; every stage-1 item of those pages is compared and looked at again
  const repPages = [...new Set(items.filter((x) => x.set === 's1').map((x) => x.pid))].sort((a, b) => L.seedOf(`rep:${a}`) - L.seedOf(`rep:${b}`)).slice(0, 10);
  for (const x of items.filter((y) => y.set === 's1' && repPages.includes(y.pid) && y.kind !== 'wrong_page')) items.push({ ...x, set: 'rep', of: x.id });
  // stage 2: the model reads of Tests 3 and 4, with #623's cleaned truth
  const pk = new Map(J(path.join(CH, 'packet.json')).items.map((x) => [x.id, x]));
  const p623 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/pages.jsonl')).map((r) => [r.key, r]));
  for (const r of jsonl(path.join(REPO, 'scripts/eval/judge-calibration-7263/results/rows.jsonl')).filter((r) => r.kind === 'read' && !r.repeat_of)) {
    const p = { study: 'churro', page: r.page, lang: { la: 'Latin', de: 'German', fr: 'French', en: 'English', it: 'Italian', el: 'Greek' }[r.stratum.slice(0, 2)], script: r.stratum === 'el-ms' ? 'greek' : 'latin', uid: null };
    const id = `b2${r.id}`, c = p623.get(`ch-${r.id}`);
    texts[id] = pk.get(r.id).text;
    items.push({ id, set: 's2c', key: `ch-${r.id}`, pid: pageRec(p), stratum: r.type === 'print' ? 'churro-print' : 'churro-ms', sub: r.stratum, kind: 'read', lang: p.lang, script: p.script,
      writer: r.reader === 'opus' ? 'opus' : 'gemini', cer: r.cer_lines, good: r.cer_lines <= L.TAU, still_bad: c ? c.opus.still_bad : false, still_bad_flash: c ? c.flash.still_bad : false, A: { accepted: !!r.j } });
  }
  const R7 = path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results');
  const v7 = new Map(jsonl(path.join(R7, 'verdicts.jsonl')).filter((x) => x.set === 'item').map((x) => [x.uid, x]));
  for (const t of jsonl(path.join(R7, 'truth.jsonl'))) {
    const it = J(path.join(TY, 'items', `${t.uid}.json`));
    const p = { study: 'typed', uid: t.uid, lang: t.lang, script: t.stratum === 'print' ? 'latin' : 'han' };
    const id = `b2${t.uid}`, c = p623.get(`ty-${t.uid}`);
    texts[id] = it.read;
    items.push({ id, set: 's2t', key: `ty-${t.uid}`, pid: pageRec(p), stratum: t.stratum === 'print' ? 'typed-print' : 'typed-ms', kind: 'read', lang: t.lang, script: p.script,
      writer: /paddle/i.test(t.engine || '') ? 'paddle' : 'gemini', good: !t['bad@0.01'], still_bad: c ? c.opus.still_bad : false, still_bad_flash: c ? c.flash.still_bad : false, A: { accepted: !v7.get(t.uid).judge_bad } });
  }
  // the image of every page must be on disk
  for (const p of Object.values(pages)) if (!fs.existsSync(p.img)) throw new Error(`no image ${p.img}`);
  W(path.join(OUT, 'items.json'), items); W(path.join(OUT, 'pages.json'), pages); Wgz(path.join(OUT, 'texts.json.gz'), texts);
  const tally = {}; for (const x of items) { const k = `${x.set}:${x.stratum}:${x.kind}`; tally[k] = (tally[k] ?? 0) + 1; }
  console.log(tally);
  const blindPages = (s) => new Set(items.filter((x) => x.set === s).map((x) => x.pid));
  const s1 = blindPages('s1'), s2c = [...blindPages('s2c')].filter((p) => !s1.has(p)), s2t = [...blindPages('s2t')].filter((p) => !s1.has(p));
  console.log(`blind reads: s1 ${s1.size}, rep ${repPages.length}, s2c new ${s2c.length}, s2t new ${s2t.length}`);
  console.log(`look-again calls at most: ${SETS.map((s) => `${s} ${items.filter((x) => x.set === s).length}`).join(', ')}`);
}

// ── Opus call bookkeeping: every call is logged; the cap and the meter cover all of them ──
const CALLS = path.join(OUT, 'opus-calls.jsonl');
let opusCalls = jsonl(CALLS).length;
async function guard(limits, st) {
  if (opusCalls >= CAP.opus) return `opus cap ${CAP.opus}`;
  if (!st.meter || Date.now() - st.at > 3 * 60e3) { st.meter = await claudeMeter(limits); st.at = Date.now(); }
  return paceBlock(st.meter, { weeklyMax: 85, sessionMax: 95 });
}
function logCall(o) { opusCalls++; fs.appendFileSync(CALLS, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n'); }

/** #623's bands: big images also go in as three overlapping strips at full resolution (restated). */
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

const blindDir = (set) => path.join(OUT, set === 'rep' ? 'blind-rep' : 'blind');
const blindOf = (set, pid) => { const f = path.join(blindDir(set), `${safe(pid)}.json`); return fs.existsSync(f) ? J(f) : null; };

// ── step 1: the blind read ──
async function read() {
  const set = arg('set'); if (!SETS.includes(set)) throw new Error('--set=s1|rep|s2c|s2t');
  const items = J(path.join(OUT, 'items.json')).filter((x) => x.set === set), pages = J(path.join(OUT, 'pages.json'));
  const promptText = fs.readFileSync(path.join(IN, 'prompt/ocr-v19.1.txt'), 'utf8');
  if (L.h(promptText).slice(0, 16) !== PROMPT_SHA) throw new Error('prompt sha differs from #7263');
  const { OCR_SENTINEL_INSTRUCTION } = await import('../../lib/cli-chatter.mjs');
  const { unwrapRead } = await import('../../lib/agy-cli.mjs');
  const sent = `${promptText}\n\nThe page image to transcribe is the file ./page.jpg in your working directory: open it with Read, then transcribe it in the format above. ${OCR_SENTINEL_INSTRUCTION}\n`;
  const dir = blindDir(set); fs.mkdirSync(dir, { recursive: true });
  const tryLog = path.join(dir, 'tries.jsonl'), tries = new Map(); for (const r of jsonl(tryLog)) tries.set(r.pid, (tries.get(r.pid) ?? 0) + 1);
  const todo = [...new Set(items.map((x) => x.pid))].filter((p) => !blindOf(set, p) && (tries.get(p) ?? 0) < 3).sort((a, b) => L.seedOf(`r:${a}`) - L.seedOf(`r:${b}`));
  const limits = await import('../../lib/model-limits.mjs'); const st = {};
  console.log(`read ${set}: ${todo.length} pages; opus calls so far ${opusCalls}`);
  let stop = null, next = 0;
  const one = async (p) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'b765-read-'));
    try {
      fs.copyFileSync(pages[p].img, path.join(ws, 'page.jpg'));
      const t0 = Date.now();
      const r = await opusCall(sent, ws);
      logCall({ step: 'read', set, pid: p, cls: r.cls, model: r.model, usage: r.usage });
      if (r.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(r.text).slice(0, 200) }); return; }
      const u = unwrapRead(r.text);
      if (r.cls || !u.text.trim()) { fs.appendFileSync(tryLog, JSON.stringify({ pid: p, cls: r.cls || 'empty', at: new Date().toISOString() }) + '\n'); console.log(`  ${p}: ${r.cls || 'empty'}`); return; }
      W(path.join(dir, `${safe(p)}.json`), { pid: p, set, prompt_version: '19.1', prompt_sha: PROMPT_SHA, model: r.model, text: u.text, problem: u.problem ?? null, usage: r.usage, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() });
      console.log(`  ${p}: ${u.text.length} chars ${u.problem ?? ''} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${p}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 4))) }, async () => {
    while (!stop && next < todo.length) { const why = await guard(limits, st); if (why) { stop = why; break; } await one(todo[next++]); }
  }));
  console.log(`read ${set}: done; ${stop ?? 'complete'}; opus calls ${opusCalls}`);
}

// ── step 2: the differences, by script (no call) ──
function compareOne(it, texts, set) {
  const b = blindOf(set, it.pid); if (!b) return null;
  const { diffs, ref_letters } = L.diffsOf(it.script, b.text, texts[it.id]);
  const single = ['misread', 'far', 'near'].includes(it.kind);
  const spot = single ? L.spotOf(it.script, texts[it.base], texts[it.id]) : null;
  if (single && !spot) throw new Error(`item ${it.id}: no change against its base`);
  const sd = single ? L.spotDiff(diffs, spot) : null;
  const asked = L.askList(diffs, it.id, sd);
  return { id: it.id, set, pid: it.pid, ref_letters, n_diffs: diffs.length, spot, spot_i: sd ? sd.i : null, step2: single ? !!sd : null, diffs, asked: asked.map((d) => d.n) };
}
function compare() {
  const set = arg('set'); if (!SETS.includes(set)) throw new Error('--set');
  const items = J(path.join(OUT, 'items.json')).filter((x) => x.set === set), texts = Jgz(path.join(OUT, 'texts.json.gz'));
  const dir = path.join(OUT, 'compare', set); fs.mkdirSync(dir, { recursive: true });
  let n = 0, s2 = 0, single = 0, asked = 0, noBlind = 0;
  for (const it of items) {
    const c = compareOne(it, texts, set); if (!c) { noBlind++; continue; }
    fs.writeFileSync(path.join(dir, `${it.id}.json`), JSON.stringify(c)); n++; asked += c.asked.length;
    if (c.step2 != null) { single++; if (c.step2) s2++; }
  }
  console.log(`compare ${set}: ${n} items (${noBlind} without a blind read); single-word items differing at the spot ${s2}/${single}; places asked ${asked}`);
}

// ── step 3: look again (Opus, #623's adjudication call unchanged) ──
async function look() {
  const set = arg('set'); if (!SETS.includes(set)) throw new Error('--set');
  const items = J(path.join(OUT, 'items.json')).filter((x) => x.set === set), pages = J(path.join(OUT, 'pages.json'));
  const file = path.join(OUT, `looks-${set}.jsonl`);
  const prior = jsonl(file), done = new Set(prior.filter((r) => r.answers).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const cmp = (id) => { const f = path.join(OUT, 'compare', set, `${id}.json`); return fs.existsSync(f) ? J(f) : null; };
  const todo = items.filter((x) => !done.has(x.id) && (tries.get(x.id) ?? 0) < 3 && cmp(x.id)?.asked.length).sort((a, b) => L.seedOf(`l:${a.id}`) - L.seedOf(`l:${b.id}`));
  const limits = await import('../../lib/model-limits.mjs'); const st = {};
  console.log(`look ${set}: ${todo.length} items; opus calls so far ${opusCalls}`);
  let stop = null, next = 0;
  const one = async (it) => {
    const c = cmp(it.id), pg = pages[it.pid];
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'b765-look-'));
    try {
      const bands = await writeImages(ws, pg.img, pg.script);
      const asked = c.diffs.filter((d) => d.stratum !== 'rest');
      const prompt = adjudicationPrompt({ lang: pg.lang, script: pg.script, bands }, asked, IMG.opus);
      const t0 = Date.now();
      const r = await opusCall(prompt, ws);
      logCall({ step: 'look', set, id: it.id, cls: r.cls, model: r.model, usage: r.usage });
      if (r.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(r.text).slice(0, 200) }); return; }
      const a = parseAdjudication(r.text, asked.length);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, set, answers: a, cls: a ? null : (r.cls || 'unparsed'), raw: a ? undefined : String(r.text).slice(0, 400), model: r.model, usage: r.usage, prompt_sha: L.h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.stratum} ${it.kind} ${it.id}: ${a ? a.map((x) => x.prints[0]).join('') : r.cls || 'unparsed'} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${it.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 4))) }, async () => {
    while (!stop && next < todo.length) { const why = await guard(limits, st); if (why) { stop = why; break; } await one(todo[next++]); }
  }));
  console.log(`look ${set}: done; ${stop ?? 'complete'}; opus calls ${opusCalls}`);
}

/** An item's B verdict from its comparison and its look. */
function verdictOf(it, set) {
  const f = path.join(OUT, 'compare', set, `${it.id}.json`); if (!fs.existsSync(f)) return null;
  const c = J(f);
  const lk = jsonl(path.join(OUT, `looks-${set}.jsonl`)).find((r) => r.id === it.id && r.answers);
  if (c.asked.length && !lk) return null;
  const pr = L.pageRule(c.diffs, lk?.answers || [], c.ref_letters);
  const sd = c.spot_i != null ? c.diffs.find((d) => d.i === c.spot_i) : null;
  return { ...pr, n_diffs: c.n_diffs, asked: c.asked.length, step2: c.step2, caught: c.step2 == null ? null : !!sd?.flag, c, answers: lk?.answers || [] };
}

// ── the cost check: Gemini 3.8 Flash on each place B flagged on the untouched references ──
async function poolQuota() {
  const { parseQuota } = await import('../../lib/agy-pools.mjs');
  for (let i = 0; i < 4; i++) { const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 90e3 }).stdout || ''); if (q) return q; }
  return null;
}
async function confirm() {
  const items = J(path.join(OUT, 'items.json')).filter((x) => x.set === 's1' && x.kind === 'clean'), pages = J(path.join(OUT, 'pages.json'));
  const file = path.join(OUT, 'confirm-flash.jsonl');
  const prior = jsonl(file), done = new Set(prior.filter((r) => r.answers).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const todo = [];
  for (const it of items) { const v = verdictOf(it, 's1'); if (v && v.flags && !done.has(it.id) && (tries.get(it.id) ?? 0) < 3) todo.push({ it, v }); }
  const agy = await import('../../lib/agy-cli.mjs');
  let q = await poolQuota(); if (!q) { console.error('no agy quota reading: not starting'); process.exit(3); }
  console.log(`confirm: ${todo.length} pages with flags; pool weekly ${q.weekly} 5h ${q.fiveHour}`);
  let calls = prior.length, stop = null, next = 0, since = 0;
  const one = async ({ it, v }) => {
    const pg = pages[it.pid];
    const flagged = v.c.diffs.filter((d) => d.flag).map((d, j) => ({ ...d, n0: d.n, n: j + 1 }));
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'b765-fl-'));
    try {
      const bands = await writeImages(ws, pg.img, pg.script);
      const prompt = adjudicationPrompt({ lang: pg.lang, script: pg.script, bands }, flagged, IMG.flash);
      const log = agy.installToolGate(ws, { task: 'ocr' });
      const t0 = Date.now(); calls++;
      const r = await agy.agyCall(['-p', prompt, '--model', 'gemini-3.8-flash-medium', '--mode', 'plan', '--print-timeout', '540s', '--output-format', 'json'], ws, { killAfterMs: 600_000 });
      if (r.cls === 'quota') { stop = `agy quota: ${String(r.err || r.text).slice(0, 120)}`; return; }
      const tools = agy.gateCalls(log), opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
      const a = opened ? parseAdjudication(r.text, flagged.length) : null;
      fs.appendFileSync(file, JSON.stringify({ id: it.id, model: 'gemini-3.8-flash-medium', places: flagged.map((d) => d.n0), answers: a, cls: !opened ? 'image_not_opened' : a ? null : (r.cls || 'unparsed'), tools, raw: a ? undefined : String(r.text).slice(0, 400), usage: r.usage, prompt_sha: L.h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.id}: ${a ? a.map((x) => x.prints[0]).join('') : (!opened ? 'image_not_opened' : r.cls || 'unparsed')} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${it.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 3))) }, async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP.flash) { stop = `flash cap ${CAP.flash}`; break; }
      if (++since >= 10) { since = 0; q = await poolQuota(); if (q && (q.weekly < 0.15 || (q.fiveHour ?? 1) < 0.30)) { stop = `agy pool weekly ${q.weekly} 5h ${q.fiveHour}`; break; } }
      await one(todo[next++]);
    }
  }));
  console.log(`confirm: ${calls} flash calls in all; ${stop ?? 'complete'}`);
}

// ── simulate: what the primary test can tell at this n (before any call) ──
function primaryARows() {
  const items = J(path.join(OUT, 'items.json')).filter((x) => x.set === 's1');
  const cleanOk = new Map(items.filter((x) => x.kind === 'clean').map((x) => [x.key, x.A?.accepted === true]));
  return items.filter((x) => x.kind === 'misread' && cleanOk.get(x.key)).map((x) => ({ ...x, page: x.key, a: +x.A.caught }));
}
function simulateStage() {
  const rows = primaryARows();
  const nA = rows.filter((r) => r.a).length;
  const pBs = [0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.9];
  const out = { n: rows.length, pages: new Set(rows.map((r) => r.page)).size, a_caught: nA, by_stratum: Object.fromEntries(['churro-print', 'typed-print', 'churro-ms', 'typed-ms'].map((s) => [s, `${rows.filter((r) => r.stratum === s && r.a).length}/${rows.filter((r) => r.stratum === s).length}`])),
    independent: L.simulate(rows, { pBs, mode: 'independent' }), nested: L.simulate(rows, { pBs, mode: 'nested' }) };
  W(path.join(RESULTS, 'simulation.json'), out);
  console.log(`primary frame: ${out.n} items on ${out.pages} pages; A caught ${nA}; ${JSON.stringify(out.by_stratum)}`);
  for (const m of ['independent', 'nested']) for (const r of out[m]) console.log(`  ${m} pB ${r.pB}${r.possible === false ? ' (impossible)' : `: diff ${r.diff} more ${r['catches more']} no-gain ${r['no gain']} fewer ${r['catches fewer']} undecided ${r.undecided}`}`);
}

const STAGES = { setup, simulate: simulateStage, read, compare, look, confirm, score: async () => (await import('./score.mjs')).score({ OUT, RESULTS, verdictOf, J, jsonl, W }) };
const stage = STAGES[process.argv[2]];
if (!stage) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
await stage();
