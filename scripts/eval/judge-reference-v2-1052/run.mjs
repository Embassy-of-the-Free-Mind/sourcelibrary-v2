#!/usr/bin/env node
// PRIOR ART: see lib.mjs. The calls are reused, not rebuilt: route-judge-6740/judge.mjs `opusCall` and the gated agy
// call of judge-compare-7611 as #623 restated it (agy-cli.mjs installToolGate + agyCall + gateCalls; a reply counts
// only if the image was opened). #623's run.mjs `writeImages` (the bands) and `makeControl` (the planted control) are
// restated, because that file runs its CLI on import. The meter guard is lane-judge-sampler.mjs `claudeMeter` +
// `paceBlock`, as #670 and #765 used it.
/**
 * #1052: a corrected reference set (v2), then both judges re-scored on it. Preregistration and results:
 * scripts/eval/experiments/2026-11-26-judge-reference-v2-1052.md.
 *
 *   node scripts/eval/judge-reference-v2-1052/run.mjs setup         the 240 references, their texts and reads (no call)
 *   node scripts/eval/judge-reference-v2-1052/run.mjs check         the restated alignment gives #623's and #765's differences
 *   node scripts/eval/judge-reference-v2-1052/run.mjs pending       #623's unasked places on its 55 sampled pages, in calls of 15, 10 controls
 *   node scripts/eval/judge-reference-v2-1052/run.mjs adjudicate --who=opus|flash [--concurrency=3]
 *   node scripts/eval/judge-reference-v2-1052/run.mjs corrections   one row per adjudicated place, status, patches
 *   node scripts/eval/judge-reference-v2-1052/run.mjs v2            v2 texts, per-page summary
 *   node scripts/eval/judge-reference-v2-1052/run.mjs score         step 2: both judges against v2 (no call)
 *
 * Inputs (READ ONLY, copied to $JOB_SCRATCH/inputs): #623's run (m623run), #765's run (b765run), #670's scratch
 * (ladder670), the two studies' job data (judge-data-571). CHURRO-DS is research use only: no CHURRO words are
 * committed. Nothing is written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as L from './lib.mjs';
import { pageRule } from '../judge-blind-read-765/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const M = L.M;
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
const M623 = path.join(IN, 'm623run'), B765 = path.join(IN, 'b765run');
const CAP = 400;
const WEEKLY_MAX = 90, POOL_MIN = 0.15;
const IMG = {
  opus: 'the file ./page.jpg in your working directory (open it with Read before you answer)',
  flash: 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled',
};
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const Wgz = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(x))); };
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
fs.mkdirSync(OUT, { recursive: true });

// ── setup: the 240 references (one read each), their texts, reads, images, sources ──
function setup() {
  const items765 = J(path.join(B765, 'items.json'));
  const rows765 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-blind-read-765/results/rows.jsonl')).map((r) => [`${r.set}:${r.id}`, r]));
  const frame623 = new Map(J(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/frame.json')).pages.map((p) => [p.key, p]));
  const pk = new Map(J(path.join(CH, 'packet.json')).items.map((x) => [x.id, x]));
  const draw = new Map(J(path.join(TY, 'draw.json')).drawn.map((d) => [d.uid, d]));
  const clean = new Map(items765.filter((x) => x.set === 's1' && x.kind === 'clean').map((x) => [x.key, x]));
  const texts = {}, pages = [];
  for (const it of items765.filter((x) => x.set === 's2c' || x.set === 's2t')) {
    const r = rows765.get(`${it.set}:${it.id}`);
    const study = it.set === 's2c' ? 'churro' : 'typed';
    const p = { key: it.key, pid: it.pid, study, stratum: it.stratum, sub: it.sub ?? null, lang: it.lang, script: it.script, writer: it.writer,
      in623: frame623.has(it.key), clean_id: clean.get(it.key)?.id ?? null,
      good_v1: it.good, still_bad_623: it.still_bad, still_bad_623_flash: it.still_bad_flash,
      A_accepted: r.A_accepted, B_reject: r.B_reject, B_done: r.B_done, read_id: it.id };
    if (study === 'churro') {
      const id = it.key.slice(3), x = pk.get(id);
      const page = x.page ?? frame623.get(it.key)?.page ?? it.pid.slice(3);
      p.page = page; p.source = 'churro-ds'; p.licence = 'CHURRO-DS research use only';
      p.img = path.join(CH, 'img', `${safe(page)}.jpg`);
      texts[it.key] = { ref: fs.readFileSync(path.join(CH, 'gold', `${safe(page)}.txt`), 'utf8'), read: x.text };
    } else {
      const uid = it.key.slice(3), ti = J(path.join(TY, 'items', `${uid}.json`)), d = draw.get(uid);
      p.uid = uid; p.book_id = d.book_id; p.page_id = d.page_id; p.source = d.ref.source; p.source_id = d.ref.source_id ?? null;
      p.img = path.join(TY, 'img', `${uid}.jpg`);
      if (ti.pbs) texts[it.key] = { read: ti.read, pbs: ti.pbs, k: ti.k };
      else {
        const read = L.bodyText(ti.read).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
        texts[it.key] = { ref: ti.ref.text, notes: ti.ref.notes || [], win: ti.win, read, read_raw: ti.read };
      }
    }
    if (!fs.existsSync(p.img)) throw new Error(`no image ${p.img}`);
    pages.push(p);
  }
  W(path.join(OUT, 'pages.json'), pages); Wgz(path.join(OUT, 'texts.json.gz'), texts);
  const t = {}; for (const p of pages) { const k = `${p.stratum}${p.in623 ? ':623' : ''}${p.clean_id ? ':765' : ''}`; t[k] = (t[k] ?? 0) + 1; }
  console.log(pages.length, t);
}

// ── the differences of a read against a reference text (the same calls #623's run.mjs makes), with positions ──
function diffsAt(p, T, refOverride = null) {
  if (p.script === 'han') {
    const pbs = refOverride ? T.pbs.map((x, i) => (refOverride[i] != null ? { ...x, text: refOverride[i] } : x)) : T.pbs;
    return L.hanDiffsAt(T.read, pbs, T.k);
  }
  if (p.study === 'churro') return L.latinDiffsAt(refOverride ?? T.ref, T.read, p.script);
  const ref = refOverride ?? T.ref;
  return L.latinDiffsAt(ref, T.read, 'latin', { additions: true, window: [T.win[0], T.win[2], ...(T.notes || [])].join('\n') });
}
/** #765's differences of a clean reference (the read side) against Opus's blind read (the reference side), with positions. */
function diffs765(p) {
  const b = J(path.join(B765, 'blind', `${safe(p.pid)}.json`));
  const cleanText = Jgz(path.join(B765, 'texts.json.gz'))[p.clean_id];
  if (p.script === 'han') {
    const blind = L.foldHan(L.bodyText(b.text));
    return { ...L.hanDiffsAt(cleanText, [{ text: blind }], 0), cleanText };
  }
  return { ...L.latinDiffsAt(L.pageText(b.text), L.pageText(cleanText), p.script, { additions: true }), cleanText };
}

function check() {
  const pages = J(path.join(OUT, 'pages.json')), T = Jgz(path.join(OUT, 'texts.json.gz'));
  let ok = 0, bad = 0, ok7 = 0, bad7 = 0, hanQ = 0;
  for (const p of pages.filter((x) => x.in623)) {
    const it = J(path.join(M623, 'items', `${p.key}.json`));
    const mine = diffsAt(p, T[p.key]).diffs;
    const why = L.checkSame(mine, it.diffs);
    if (why) { bad++; console.log(`  623 ${p.key}: ${why}`); } else ok++;
  }
  const blob = Jgz(path.join(B765, 'texts.json.gz'));
  for (const p of pages.filter((x) => x.clean_id)) {
    const c = J(path.join(B765, 'compare', 's1', `${p.clean_id}.json`));
    const mine = diffs765(p).diffs;
    const why = L.checkSame(mine, c.diffs);
    if (why) { bad7++; console.log(`  765 ${p.key}: ${why}`); } else ok7++;
    if (p.script === 'han' && L.foldHan(L.bodyText(blob[p.clean_id])) === T[p.key].pbs[T[p.key].k].text) hanQ++;
  }
  console.log(`623 differences identical on ${ok}/${ok + bad} pages; 765 on ${ok7}/${ok7 + bad7}; Han clean text == leaf k on ${hanQ}`);
  if (bad || bad7) process.exit(2);
}

// ── pending: #623's unasked places on its sampled pages, in calls of at most 15, with 10 planted controls ──
function makeControl(p, T, d, side, rng) {
  if (p.script === 'han') {
    const Q = L.foldHan(L.bodyText(T.read)), chars = [...Q];
    const Wk = new Set(T.pbs[T.k].text);
    for (let t = 0; t < 200; t++) {
      const i = 6 + Math.floor(rng() * Math.max(1, chars.length - 12));
      const near = d.some((x) => Math.abs(x.at - i / chars.length) < 0.02);
      if (near || !Wk.has(chars[i])) continue;
      const pool = [...Wk].filter((c) => c !== chars[i]); const c = pool[Math.floor(rng() * pool.length)];
      const orig = chars[i];
      return { control: { side, expect: side === 'ref' ? 'G' : 'R' }, at: +(i / chars.length).toFixed(3), before: chars.slice(i - 6, i).join(''), after: chars.slice(i + 1, i + 7).join(''),
        ref_raw: side === 'ref' ? c : orig, read_raw: side === 'read' ? c : orig, ref_norm: side === 'ref' ? c : orig, read_norm: side === 'read' ? c : orig, ed: 1, side: 'control', script: 'han', true_print: orig };
    }
    return null;
  }
  const R = M.tokenLines(T.ref, p.script === 'han' ? 'latin' : p.script);
  const readNorms = new Set(M.tokenLines(T.read, p.script).flat().map((x) => x.norm));
  const inDiff = new Set(d.filter((x) => x.line != null).flatMap((x) => x.ref_norm.split(' ').map((w) => `${x.line}:${w}`)));
  const cands = [];
  R.forEach((line, li) => line.forEach((t, ti) => { if (ti > 0 && ti < line.length - 1 && t.norm.length >= 5 && !inDiff.has(`${li}:${t.norm}`) && /^\p{L}+$/u.test(t.raw) && t.raw === t.raw.toLowerCase() && readNorms.has(t.norm)) cands.push([li, ti]); }));
  for (let tries = 0; tries < 50 && cands.length; tries++) {
    const [li, ti] = cands[Math.floor(rng() * cands.length)];
    const t = R[li][ti]; const alt = M.plantLatin(t.raw, rng);
    if (!alt) continue;
    const line = R[li];
    return { control: { side, expect: side === 'ref' ? 'G' : 'R' }, line: li, at: +(li / R.length).toFixed(3), before: line.slice(Math.max(0, ti - 4), ti).map((x) => x.raw).join(' '), after: line.slice(ti + 1, ti + 5).map((x) => x.raw).join(' '),
      ref_raw: side === 'ref' ? alt : t.raw, read_raw: side === 'read' ? alt : t.raw, ref_norm: side === 'ref' ? alt : t.norm, read_norm: side === 'read' ? alt : t.norm, ed: 1, side: 'control', script: p.script, true_print: t.raw };
  }
  return null;
}
function pending() {
  const pages = J(path.join(OUT, 'pages.json')), T = Jgz(path.join(OUT, 'texts.json.gz'));
  const calls = [];
  for (const p of pages.filter((x) => x.in623)) {
    const it = J(path.join(M623, 'items', `${p.key}.json`));
    const rest = it.diffs.filter((d) => d.stratum === 'rest');
    if (!rest.length) continue;
    const n = Math.ceil(rest.length / L.PER_CALL), size = Math.ceil(rest.length / n);
    for (let c = 0; c < n; c++) calls.push({ cid: `${p.key}~${c}`, key: p.key, stratum: p.stratum, c, places: rest.slice(c * size, (c + 1) * size).map((d) => ({ ...d })) });
  }
  // controls: 10 calls with room for one more place, seeded order; CHURRO 6, typed print 2, Chinese 2; sides alternate
  const want = { churro: 6, 'typed-print': 2, 'typed-ms': 2 }, took = { churro: 0, 'typed-print': 0, 'typed-ms': 0 };
  const rng = makeRng(L.seedOf('controls'));
  const order = calls.filter((x) => x.places.length < L.PER_CALL).sort((a, b) => L.seedOf(`c:${a.cid}`) - L.seedOf(`c:${b.cid}`));
  let nCtl = 0;
  const usedPages = new Set();
  for (const call of order) {
    const p = pages.find((x) => x.key === call.key), s = p.study === 'churro' ? 'churro' : p.stratum;
    if (took[s] >= want[s] || usedPages.has(p.key)) continue;
    const it = J(path.join(M623, 'items', `${p.key}.json`));
    const pl = makeControl(p, T[p.key], it.diffs, nCtl % 2 === 0 ? 'ref' : 'read', rng);
    if (!pl) continue;
    call.places.splice(Math.floor(L.seedOf(`pos:${call.cid}`) % (call.places.length + 1)), 0, pl);
    took[s]++; nCtl++; usedPages.add(p.key);
  }
  for (const call of calls) call.places.forEach((x, j) => { x.n = j + 1; x.read_is = L.seedOf(`lab:${call.cid}:${j}`) % 2 ? 'X' : 'Y'; x.X = x.read_is === 'X' ? x.read_raw : x.ref_raw; x.Y = x.read_is === 'X' ? x.ref_raw : x.read_raw; });
  W(path.join(OUT, 'pending.json'), calls);
  const by = {}; for (const c of calls) { by[c.stratum] = by[c.stratum] || { calls: 0, places: 0 }; by[c.stratum].calls++; by[c.stratum].places += c.places.filter((x) => !x.control).length; }
  console.log(`${calls.length} calls, ${calls.reduce((a, c) => a + c.places.filter((x) => !x.control).length, 0)} places on ${new Set(calls.map((c) => c.key)).size} pages; controls ${nCtl} ${JSON.stringify(took)}`, by);
}

// ── adjudicate ──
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
async function poolQuota() {
  const { parseQuota } = await import('../../lib/agy-pools.mjs');
  for (let i = 0; i < 4; i++) { const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 90e3 }).stdout || ''); if (q) return q; }
  return null;
}
async function adjudicate() {
  const who = arg('who'); if (!IMG[who]) { console.error('--who=opus|flash'); process.exit(2); }
  const pages = new Map(J(path.join(OUT, 'pages.json')).map((p) => [p.key, p]));
  const calls = J(path.join(OUT, 'pending.json'));
  const file = path.join(OUT, `answers-${who}.jsonl`);
  const prior = jsonl(file);
  const done = new Set(prior.filter((r) => r.answers).map((r) => r.cid));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.cid, (tries.get(r.cid) ?? 0) + 1);
  let n = prior.length;
  const todo = calls.filter((c) => !done.has(c.cid) && (tries.get(c.cid) ?? 0) < 3).sort((a, b) => L.seedOf(`q:${a.cid}`) - L.seedOf(`q:${b.cid}`)).slice(0, Number(arg('limit') || Infinity));
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const agy = await import('../../lib/agy-cli.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const { claudeMeter, paceBlock } = await import('../lane-judge-sampler.mjs');
  const meterFile = path.join(OUT, 'meter.jsonl');
  const st = { meter: null, at: 0 };
  const readMeter = async () => { if (!st.meter || Date.now() - st.at > 3 * 60e3) { st.meter = await claudeMeter(limits); st.at = Date.now(); } return st.meter; };
  const q0 = who === 'flash' ? await poolQuota() : null;
  if (who === 'flash' && !q0) { console.error('no agy quota reading: not starting'); process.exit(3); }
  fs.appendFileSync(meterFile, JSON.stringify({ at: new Date().toISOString(), who, phase: 'start', todo: todo.length, calls_so_far: n, claude: who === 'opus' ? await readMeter() : null, agy: q0 && { weekly: q0.weekly, fiveHour: q0.fiveHour } }) + '\n');
  console.log(`${who}: ${todo.length} calls to make; ${n} so far`);
  let stop = null, next = 0, since = 0;
  const one = async (call) => {
    if (jsonl(file).some((r) => r.cid === call.cid && r.answers)) return;
    const p = pages.get(call.key);
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `rv2-${who}-`));
    try {
      const bands = await writeImages(ws, p.img, p.script);
      const prompt = M.adjudicationPrompt({ lang: p.lang, script: p.script, bands }, call.places, IMG[who]);
      const t0 = Date.now(); n++;
      let r, row;
      if (who === 'opus') {
        r = await opusCall(prompt, ws);
        if (r.cls === 'quota') { stop = `claude quota: ${String(r.text).slice(0, 120)}`; limits.noteLimitHit?.('claude', { reason: String(r.text).slice(0, 200) }); return; }
        const a = M.parseAdjudication(r.text, call.places.length);
        row = { cid: call.cid, key: call.key, who, model: r.model, answers: a, cls: a ? null : (r.cls || 'unparsed'), raw: a ? undefined : String(r.text).slice(0, 600), usage: r.usage };
      } else {
        const log = agy.installToolGate(ws, { task: 'ocr' });
        r = await agy.agyCall(['-p', prompt, '--model', 'gemini-3.8-flash-medium', '--mode', 'plan', '--print-timeout', '540s', '--output-format', 'json'], ws, { killAfterMs: 600_000 });
        if (r.cls === 'quota') { stop = `agy quota: ${String(r.err || r.text).slice(0, 120)}`; return; }
        const tools = agy.gateCalls(log), opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
        const a = opened ? M.parseAdjudication(r.text, call.places.length) : null;
        row = { cid: call.cid, key: call.key, who, model: 'gemini-3.8-flash-medium', answers: a, cls: !opened ? 'image_not_opened' : a ? null : (r.cls || 'unparsed'), tools, raw: a ? undefined : String(r.text).slice(0, 600), usage: r.usage };
      }
      row.prompt_sha = L.h(prompt).slice(0, 16); row.secs = Math.round((Date.now() - t0) / 1000); row.at = new Date().toISOString();
      fs.appendFileSync(file, JSON.stringify(row) + '\n');
      console.log(`  ${call.cid}: ${row.answers ? row.answers.map((x) => x.prints[0]).join('') : row.cls} ${row.secs}s`);
    } catch (e) { console.log(`  error ${call.cid}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const worker = async () => {
    while (!stop && next < todo.length) {
      if (n >= CAP) { stop = `call cap ${CAP}`; break; }
      if (who === 'opus') { const why = paceBlock(await readMeter(), { weeklyMax: WEEKLY_MAX, sessionMax: 95 }); if (why) { stop = why; break; } }
      if (who === 'flash' && ++since >= 20) { since = 0; const q = await poolQuota(); if (q && q.weekly < POOL_MIN) { stop = `agy pool weekly ${q.weekly}`; break; } }
      await one(todo[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 3))) }, worker));
  const q1 = who === 'flash' ? await poolQuota() : null;
  st.at = 0;
  fs.appendFileSync(meterFile, JSON.stringify({ at: new Date().toISOString(), who, phase: 'end', calls: n, stop, claude: who === 'opus' ? await readMeter() : null, agy: q1 && { weekly: q1.weekly, fiveHour: q1.fiveHour } }) + '\n');
  console.log(`done: ${n} calls${stop ? `; STOP ${stop}` : ''}`);
}

const STAGES = {
  setup, check, pending, adjudicate,
  corrections: async () => (await import('./build.mjs')).corrections({ OUT, RESULTS, IN, M623, B765, REPO, diffsAt, diffs765, J, jsonl, Jgz, Wgz, W }),
  v2: async () => (await import('./build.mjs')).v2({ OUT, RESULTS, IN, M623, B765, REPO, diffsAt, diffs765, J, jsonl, Jgz, Wgz, W }),
  score: async () => (await import('./score.mjs')).score({ OUT, RESULTS, IN, M623, B765, REPO, diffsAt, diffs765, J, jsonl, Jgz, Wgz, W }),
};
const stage = STAGES[process.argv[2]];
if (!stage) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
await stage();
