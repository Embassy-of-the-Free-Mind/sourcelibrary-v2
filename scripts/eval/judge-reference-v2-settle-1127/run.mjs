#!/usr/bin/env node
// PRIOR ART: see lib.mjs. The call is route-judge-6740/judge.mjs `opusCall` (Read only, this box's subscription); the
// meter guard is lane-judge-sampler.mjs `claudeMeter` + `paceBlock`, as #1052 used them. #1052's build.mjs `v2` and
// score.mjs `score` are called UNCHANGED on the v2.1 rows.
/**
 * #1127: settle #1052's unsettled places with a third reading on a close crop, build v2.1, re-score.
 * Preregistration and results: scripts/eval/experiments/2026-11-26-judge-reference-v2-settle-1127.md.
 *
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs setup       copy #1052's run files (read only) and check the mapping
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs pending     the calls, in priority order, with 20 planted controls
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs adjudicate [--concurrency=3]
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs settle      controls, the settled places, the v2.1 rows
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs v2          #1052 build.mjs v2, unchanged, on the v2.1 rows
 *   node scripts/eval/judge-reference-v2-settle-1127/run.mjs score       #1052 score.mjs, unchanged, then the comparison
 *
 * Inputs (READ ONLY): #1052's scratch ($R1052, default /mnt/HC_Volume_105839809/jobs/clean-refs-1052). No CHURRO words
 * are committed. Nothing is written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as S from './lib.mjs';
import { pageRule } from '../judge-blind-read-765/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const L = S.R, M = L.M;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const RESULTS = path.join(HERE, 'results');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const SCR = process.env.JOB_SCRATCH || os.tmpdir();
const R1052 = process.env.R1052 || '/mnt/HC_Volume_105839809/jobs/clean-refs-1052';
const IN = path.join(R1052, 'inputs'), RUN0 = path.join(R1052, 'run');
const M623 = path.join(IN, 'm623run'), B765 = path.join(IN, 'b765run');
const OUT = path.resolve(arg('out') || path.join(SCR, 'run'));
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const Wgz = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(x))); };
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
const r4 = (x) => (x == null ? null : +(+x).toFixed(4));
fs.mkdirSync(OUT, { recursive: true });
const IMG = 'the file ./page.jpg in your working directory';

// #1052 run.mjs diffsAt / diffs765, restated (that file runs its CLI on import)
function diffsAt(p, T, refOverride = null) {
  if (p.script === 'han') {
    const pbs = refOverride ? T.pbs.map((x, i) => (refOverride[i] != null ? { ...x, text: refOverride[i] } : x)) : T.pbs;
    return L.hanDiffsAt(T.read, pbs, T.k);
  }
  if (p.study === 'churro') return L.latinDiffsAt(refOverride ?? T.ref, T.read, p.script);
  const ref = refOverride ?? T.ref;
  return L.latinDiffsAt(ref, T.read, 'latin', { additions: true, window: [T.win[0], T.win[2], ...(T.notes || [])].join('\n') });
}
function diffs765(p) {
  const b = J(path.join(B765, 'blind', `${safe(p.pid)}.json`));
  const cleanText = Jgz(path.join(B765, 'texts.json.gz'))[p.clean_id];
  if (p.script === 'han') return { ...L.hanDiffsAt(cleanText, [{ text: L.foldHan(L.bodyText(b.text)) }], 0), cleanText };
  return { ...L.latinDiffsAt(L.pageText(b.text), L.pageText(cleanText), p.script, { additions: true }), cleanText };
}

/** build.mjs `corrections`' mapping, restated: every adjudicated place with its asked copy and both answers. */
function placesOf() {
  const pages = J(path.join(RUN0, 'pages.json'));
  const ans623 = {}; for (const w of ['opus', 'flash']) { ans623[w] = new Map(); for (const r of jsonl(path.join(M623, `answers-${w}.jsonl`))) if (r.answers) ans623[w].set(r.key, r.answers); }
  const ans1052 = {}; for (const w of ['opus', 'flash']) { ans1052[w] = new Map(); for (const r of jsonl(path.join(RUN0, `answers-${w}.jsonl`))) if (r.answers) ans1052[w].set(r.cid, r.answers); }
  const pend = J(path.join(RUN0, 'pending.json'));
  const looks = new Map(jsonl(path.join(B765, 'looks-s1.jsonl')).filter((r) => r.answers).map((r) => [r.id, r.answers]));
  const conf = new Map(jsonl(path.join(B765, 'confirm-flash.jsonl')).filter((r) => r.answers).map((r) => [r.id, r.answers]));
  const out = new Map();   // `${key}|${from}|${i}` -> place
  for (const p of pages) {
    if (p.in623) {
      const it = J(path.join(M623, 'items', `${p.key}.json`));
      const placeOf = new Map();
      it.asked_items.forEach((d, j) => { if (d.control) return; placeOf.set(d.i, { from: '623', d, aO: ans623.opus.get(p.key)?.[j] ?? null, aF: ans623.flash.get(p.key)?.[j] ?? null }); });
      for (const call of pend.filter((c) => c.key === p.key)) {
        const aO = ans1052.opus.get(call.cid), aF = ans1052.flash.get(call.cid);
        call.places.forEach((d, j) => { if (!d.control) placeOf.set(d.i, { from: '1052', d, aO: aO?.[j] ?? null, aF: aF?.[j] ?? null }); });
      }
      for (const [i, x] of placeOf) {
        const d = { ...x.d, refText: x.d.ref_raw, otherText: x.d.read_raw };
        out.set(`${p.key}|${x.from}|${i}`, { key: p.key, from: x.from, i, d, aO: x.aO, aF: x.aF, refIs: d.read_is === 'X' ? 'Y' : 'X' });
      }
    }
    if (p.clean_id) {
      const c = J(path.join(B765, 'compare', 's1', `${p.clean_id}.json`));
      const a = looks.get(p.clean_id) || [];
      pageRule(c.diffs, a, c.ref_letters);
      const fa = conf.get(p.clean_id) || null;
      c.diffs.filter((d) => d.flag).forEach((d0, j) => {
        const d = { ...d0, refText: d0.read_raw, otherText: d0.ref_raw };
        out.set(`${p.key}|765|${d0.i}`, { key: p.key, from: '765', i: d0.i, d, aO: a.find((x) => x.n === d0.n) ?? null, aF: fa ? (fa.find((x) => x.n === j + 1) ?? null) : null, refIs: d0.read_is });
      });
    }
  }
  return { pages, out };
}

// ── setup: copy #1052's run files this job reads (the originals stay untouched), check the restated mapping ──
function setup() {
  for (const f of ['pages.json', 'texts.json.gz', 'pending.json', 'answers-opus.jsonl', 'answers-flash.jsonl', 'controls.json', 'corrections.json', 'score-pages.jsonl', 'v2-texts.json.gz']) fs.copyFileSync(path.join(RUN0, f), path.join(OUT, `v2-${f}`));
  const rows = J(path.join(RUN0, 'corrections.json'));
  const { pages, out } = placesOf();
  const P = new Map(pages.map((p) => [p.key, p]));
  let same = 0; const differ = [];
  for (const r of rows) {
    const x = out.get(`${r.key}|${r.from}|${r.i}`);
    if (!x) { differ.push(`${r.key}|${r.from}|${r.i}: no place`); continue; }
    const st = L.statusOf(x.d, x.aO, x.aF, x.refIs, P.get(r.key).script);
    // build.mjs demotes conflicts and in-notes corrections after statusOf
    const want = /conflict|in the notes/.test(r.why || '') ? 'corrected' : r.status;
    if (st.status === want) same++; else differ.push(`${r.key}|${r.from}|${r.i}: ${st.status} vs ${r.status}`);
  }
  console.log(`restated mapping gives #1052's status on ${same}/${rows.length}${differ.length ? `; differ: ${differ.slice(0, 5).join('; ')}` : ''}`);
  W(path.join(OUT, 'setup-check.json'), { same, n: rows.length, differ });
  if (differ.length) process.exit(2);
}

// ── pending ──
/** The page's crop height for a place: Opus's stored y, else Flash's, else the text share. */
const yOf = (x) => (Number.isFinite(x.aO?.y) ? { y: x.aO.y, from: 'opus' } : Number.isFinite(x.aF?.y) ? { y: x.aF.y, from: 'flash' } : { y: x.d.at ?? 0.5, from: 'at' });
function plantNear(p, T, pl, allDiffSpans, rng) {
  if (p.script === 'han') {
    const chars = [...L.foldHan(L.bodyText(T.read))], Wk = new Set(T.pbs[T.k].text);
    const i0 = Math.round((pl.at ?? 0.5) * chars.length);
    for (let t = 0; t < 80; t++) {
      const off = (5 + Math.floor(rng() * 16)) * (rng() < 0.5 ? -1 : 1), i = i0 + off;
      if (i < 6 || i > chars.length - 7 || !Wk.has(chars[i])) continue;
      if (allDiffSpans.han.some(([a, b]) => i >= a - 1 && i < b + 1)) continue;
      const pool = [...Wk].filter((c) => c !== chars[i]); const c = pool[Math.floor(rng() * pool.length)];
      return { control: true, true_reading: chars[i], planted: c, at: +(i / chars.length).toFixed(3), before: chars.slice(i - 6, i).join(''), after: chars.slice(i + 1, i + 7).join(''), y: pl.y, y_from: pl.y_from };
    }
    return null;
  }
  if (!pl.ref_pos || pl.ref_pos[0] == null) return null;
  const RF = L.tokenLinesI(T.ref, p.script).flatMap((l, li) => l.map((t, ti) => ({ ...t, li, ti, len: l.length })));
  const readNorms = new Set(L.tokenLinesI(T.read, p.script).flat().map((x) => x.norm));
  const lines = L.tokenLinesI(T.ref, p.script);
  const a0 = pl.ref_pos[0];
  const cands = [];
  for (let x = Math.max(0, a0 - 10); x < Math.min(RF.length, a0 + 10); x++) {
    const t = RF[x];
    if (allDiffSpans.latin.some(([a, b]) => x >= a - 1 && x < Math.max(b, a + 1) + 1)) continue;
    if (t.ti === 0 || t.ti === t.len - 1 || t.norm.length < 5 || !/^\p{L}+$/u.test(t.raw) || t.raw !== t.raw.toLowerCase() || !readNorms.has(t.norm)) continue;
    cands.push(x);
  }
  for (let tries = 0; tries < 30 && cands.length; tries++) {
    const t = RF[cands[Math.floor(rng() * cands.length)]];
    const alt = M.plantLatin(t.raw, rng); if (!alt) continue;
    const line = lines[t.li];
    return { control: true, true_reading: t.raw, planted: alt, at: pl.at, before: line.slice(Math.max(0, t.ti - 4), t.ti).map((x) => x.raw).join(' '), after: line.slice(t.ti + 1, t.ti + 5).map((x) => x.raw).join(' '), y: pl.y, y_from: pl.y_from };
  }
  return null;
}
function pending() {
  const rows = J(path.join(RUN0, 'corrections.json')).filter((r) => r.status === 'unsettled');
  const { pages, out } = placesOf();
  const P = new Map(pages.map((p) => [p.key, p])), T = Jgz(path.join(RUN0, 'texts.json.gz'));
  const sp = new Map(jsonl(path.join(RUN0, 'score-pages.jsonl')).map((r) => [r.key, r]));
  const byPage = new Map();
  for (const r of rows) {
    const x = out.get(`${r.key}|${r.from}|${r.i}`), p = P.get(r.key);
    const cands = S.disputed(x.d, x.aO, x.aF, x.refIs, p.script);
    if (cands.length < 2) throw new Error(`${r.key}|${r.from}|${r.i}: fewer than two readings`);
    const yy = yOf(x);
    const pl = { key: r.key, from: r.from, i: r.i, why: r.why, ref_text: x.d.refText, at: x.d.at ?? r.at, before: x.d.before, after: x.d.after, ref_pos: r.ref_pos, w_pos: r.w_pos, line: r.line, cands, y: yy.y, y_from: yy.from };
    if (!byPage.has(r.key)) byPage.set(r.key, []);
    byPage.get(r.key).push(pl);
  }
  // priority: tier 0 = pages bad only on v2 (Opus or Flash classes); tier 1 = the rest, nearest the 1% line first
  const tierOf = (k) => { const s = sp.get(k); return (s.opus.bad && !s.still_bad_623) || (s.flash.bad && !s.still_bad_623_flash) ? 0 : 1; };
  const dist = (k) => Math.abs((sp.get(k).opus.real_rate ?? 0) - L.TAU);
  const keys = [...byPage.keys()].sort((a, b) => tierOf(a) - tierOf(b) || (tierOf(a) === 0 ? S.seedOf(`p:${a}`) - S.seedOf(`p:${b}`) : dist(a) - dist(b) || S.seedOf(`p:${a}`) - S.seedOf(`p:${b}`)));
  const calls = [];
  for (const k of keys) {
    const ps = byPage.get(k).sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.i - b.i);
    const n = Math.ceil(ps.length / S.PER_CALL), size = Math.ceil(ps.length / n);
    for (let c = 0; c < n; c++) calls.push({ cid: `${k}~${c}`, key: k, stratum: P.get(k).stratum, tier: tierOf(k), places: ps.slice(c * size, (c + 1) * size) });
  }
  // controls: the first calls (in run order) with room, one a page, sides alternate (true reading on X, then on Y)
  const rng = makeRng(S.seedOf('controls'));
  const used = new Set(); let nC = 0;
  for (const call of calls) {
    if (nC >= S.N_CONTROLS) break;
    if (call.places.length >= S.PER_CALL || used.has(call.key)) continue;
    const p = P.get(call.key), t = T[call.key];
    const dd = diffsAt(p, t).diffs;
    const spans = { latin: dd.filter((d) => d.ref_pos).map((d) => d.ref_pos), han: dd.filter((d) => d.q_pos).map((d) => d.q_pos) };
    let ctl = null;
    for (const pl of [...call.places].sort((a, b) => S.seedOf(`n:${call.cid}:${a.i}`) - S.seedOf(`n:${call.cid}:${b.i}`))) { ctl = plantNear(p, t, pl, spans, rng); if (ctl) break; }
    if (!ctl) continue;
    ctl.true_on = nC % 2 === 0 ? 'X' : 'Y';
    ctl.cands = [{ raw: ctl.true_reading, who: ['true'] }, { raw: ctl.planted, who: ['planted'] }];
    call.places.splice(S.seedOf(`pos:${call.cid}`) % (call.places.length + 1), 0, ctl);
    used.add(call.key); nC++;
  }
  for (const call of calls) call.places.forEach((x, j) => {
    x.n = j + 1;
    x.x_is = x.control ? (x.true_on === 'X' ? 0 : 1) : S.seedOf(`lab:${call.cid}:${j}`) % 2;
    x.X = x.cands[x.x_is].raw; x.Y = x.cands[1 - x.x_is].raw;
  });
  W(path.join(OUT, 'pending.json'), calls);
  const t = {}; for (const c of calls) { const k = `tier${c.tier}`; t[k] = t[k] || { calls: 0, places: 0, pages: new Set() }; t[k].calls++; t[k].places += c.places.filter((x) => !x.control).length; t[k].pages.add(c.key); }
  for (const v of Object.values(t)) v.pages = v.pages.size;
  const lastCtl = calls.findLastIndex((c) => c.places.some((x) => x.control));
  console.log(`${calls.length} calls, ${calls.reduce((a, c) => a + c.places.filter((x) => !x.control).length, 0)} places, controls ${nC} (in the first ${lastCtl + 1} calls)`, t);
}

// ── adjudicate ──
async function writeCrops(ws, img, script, places) {
  fs.copyFileSync(img, path.join(ws, 'page.jpg'));
  const { width: Wd, height: H } = await sharp(img).metadata();
  for (const pl of places) {
    let ex;
    if (script === 'han') {
      const cx = 1 - (pl.at ?? 0.5), w = Math.round(0.4 * Wd);
      const left = Math.max(0, Math.min(Wd - w, Math.round(cx * Wd - w / 2)));
      ex = { left, top: 0, width: w, height: H };
    } else {
      const y0 = Math.max(0, Math.round((pl.y - 0.05) * H)), y1 = Math.min(H, Math.max(y0 + 20, Math.round((pl.y + 0.05) * H)));
      ex = { left: 0, top: Math.min(y0, H - 20), width: Wd, height: Math.min(y1, H) - Math.min(y0, H - 20) };
    }
    let s = sharp(img).extract(ex);
    if (script === 'han') s = s.resize({ width: ex.width * 2 });
    else if (ex.width < 900) s = s.resize({ width: 900 });
    await s.jpeg({ quality: 92 }).toFile(path.join(ws, `crop-${String(pl.n).padStart(2, '0')}.jpg`));
    pl.crop_px = ex;
  }
  return script === 'han'
    ? `Each place below also has its own close crop at full resolution: ./crop-01.jpg for place 1, ./crop-02.jpg for place 2, and so on (a vertical strip of the page around that place's columns, enlarged two times). Read each place on its crop first; open ./page.jpg only when the place is not in its crop.`
    : `Each place below also has its own close crop at full resolution: ./crop-01.jpg for place 1, ./crop-02.jpg for place 2, and so on (a full-width band of the page around that place's height). Read each place on its crop first; open ./page.jpg only when the place is not in its crop.`;
}
async function adjudicate() {
  const pages = new Map(J(path.join(RUN0, 'pages.json')).map((p) => [p.key, p]));
  const calls = J(path.join(OUT, 'pending.json'));
  const file = path.join(OUT, 'answers-crop.jsonl');
  const prior = jsonl(file);
  const done = new Set(prior.filter((r) => r.answers).map((r) => r.cid));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.cid, (tries.get(r.cid) ?? 0) + 1);
  let n = prior.length;
  const todo = calls.filter((c) => !done.has(c.cid) && (tries.get(c.cid) ?? 0) < 3);
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const { claudeMeter, paceBlock } = await import('../lane-judge-sampler.mjs');
  const meterFile = path.join(OUT, 'meter.jsonl');
  const st = { meter: null, at: 0 };
  const readMeter = async () => { if (!st.meter || Date.now() - st.at > 60e3) { st.meter = await claudeMeter(limits); st.at = Date.now(); } return st.meter; };
  fs.appendFileSync(meterFile, JSON.stringify({ at: new Date().toISOString(), phase: 'start', todo: todo.length, calls_so_far: n, claude: await readMeter() }) + '\n');
  console.log(`opus crop: ${todo.length} calls to make; ${n} so far`);
  let stop = null, next = 0;
  const one = async (call) => {
    const p = pages.get(call.key);
    for (let attempt = 0; attempt < 3 && !stop; attempt++) {
      if (n >= S.CAP) { stop = `call cap ${S.CAP}`; return; }
      const why = paceBlock(await readMeter(), { weeklyMax: S.WEEKLY_MAX, sessionMax: 95 }); if (why) { stop = why; return; }
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'settle-'));
      try {
        const places = call.places.map((x) => ({ ...x }));
        const bands = await writeCrops(ws, p.img, p.script, places);
        const prompt = M.adjudicationPrompt({ lang: p.lang, script: p.script, bands }, places, IMG);
        const t0 = Date.now(); n++;
        const r = await opusCall(prompt, ws);
        if (r.cls === 'quota') { stop = `claude quota: ${String(r.text).slice(0, 120)}`; limits.noteLimitHit?.('claude', { reason: String(r.text).slice(0, 200) }); return; }
        const a = M.parseAdjudication(r.text, places.length);
        const row = { cid: call.cid, key: call.key, attempt, model: r.model, answers: a, cls: a ? null : (r.cls || 'unparsed'), raw: a ? undefined : String(r.text).slice(0, 600), usage: r.usage,
          crops: places.map((x) => x.crop_px), prompt_sha: L.h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() };
        fs.appendFileSync(file, JSON.stringify(row) + '\n');
        console.log(`  ${call.cid}: ${a ? a.map((x) => x.prints[0]).join('') : row.cls} ${row.secs}s (call ${n})`);
        if (a) return;
      } catch (e) { console.log(`  error ${call.cid}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
  };
  const worker = async () => { while (!stop && next < todo.length) await one(todo[next++]); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(3, Number(arg('concurrency') || 3))) }, worker));
  st.at = 0;
  fs.appendFileSync(meterFile, JSON.stringify({ at: new Date().toISOString(), phase: 'end', calls: n, stop, claude: await readMeter() }) + '\n');
  console.log(`done: ${n} calls${stop ? `; STOP ${stop}` : ''}`);
}

// ── settle: controls, then the v2.1 rows ──
function settle() {
  const calls = J(path.join(OUT, 'pending.json'));
  const ans = new Map(jsonl(path.join(OUT, 'answers-crop.jsonl')).filter((r) => r.answers).map((r) => [r.cid, r.answers]));
  const pages = new Map(J(path.join(RUN0, 'pages.json')).map((p) => [p.key, p]));
  const controls = [], third = new Map();
  for (const c of calls) {
    const a = ans.get(c.cid);
    c.places.forEach((pl, j) => {
      const x = a?.[j] ?? null;
      if (pl.control) { if (a) controls.push({ cid: c.cid, true_on: pl.true_on, got: x.prints, right: x.prints === pl.true_on }); return; }
      third.set(`${pl.key}|${pl.from}|${pl.i}`, { pl, a: x, cid: c.cid });
    });
  }
  const right = controls.filter((x) => x.right).length;
  const ctl = { right, n: controls.length, share: controls.length ? r4(right / controls.length) : null, bar: S.CONTROL_BAR, passes: controls.length === S.N_CONTROLS && right / controls.length >= S.CONTROL_BAR, wrong: controls.filter((x) => !x.right) };
  W(path.join(OUT, 'controls-crop.json'), ctl);
  console.log(`controls ${right}/${controls.length} (bar ${S.CONTROL_BAR}, all ${S.N_CONTROLS} needed): ${ctl.passes ? 'PASS' : 'FAIL'}`);
  const rows = J(path.join(RUN0, 'corrections.json'));
  const tally = { asked: 0, unasked: 0, settled_ref: 0, settled_other: 0, still_unsettled: {}, conflict: 0 };
  const fresh = [];
  for (const r of rows) {
    if (r.status !== 'unsettled') continue;
    const t = third.get(`${r.key}|${r.from}|${r.i}`);
    r.prints_crop = t?.a?.prints ?? null; r.printed_crop = t?.a?.printed ?? null; r.crop_cid = t?.cid ?? null;
    if (!t?.a) { tally.unasked++; r.settle = 'unasked'; continue; }
    tally.asked++;
    if (!ctl.passes) { r.settle = 'controls failed: answer not used'; continue; }
    const pick = S.cropReading(t.a, t.pl);
    r.crop_names = pick ? pick.who : null;
    if (!pick) { r.settle = 'still unsettled'; tally.still_unsettled[t.a.prints] = (tally.still_unsettled[t.a.prints] ?? 0) + 1; continue; }
    r.why_v2 = r.why; r.status_v2 = r.status;
    if (pick.is_ref) { r.status = 'stands'; r.why = null; r.settle = 'settled: the reference'; tally.settled_ref++; continue; }
    const script = pages.get(r.key).script;
    r.status = 'corrected'; r.why = null; r.settle = 'settled: the other reading';
    r.reading_raw = pick.raw; r.reading_fold = pick.fold; r.corrected_ed = L.levenshtein(L.foldFor(t.pl.ref_text, script), pick.fold);
    fresh.push(r); tally.settled_other++;
  }
  // #1052's overlap rule for the new corrections: identical or covered ones merge; a new correction that conflicts
  // with a v2 correction (or another new one) goes back to unsettled, and the v2 correction stays
  const span = (r) => r.ref_pos ?? r.w_pos;
  const corr = rows.filter((x) => x.status === 'corrected' && !x.dup_of);
  for (const y of fresh) {
    for (const x of corr) {
      if (x === y || y.status !== 'corrected' || y.dup_of || x.status !== 'corrected' || x.dup_of) continue;
      const sx = span(x), sy = span(y); if (!sx || !sy || x.key !== y.key) continue;
      const overlap = (sx[0] < sy[1] && sy[0] < sx[1]) || (sx[0] === sx[1] && sy[0] === sy[1] && sx[0] === sy[0]); if (!overlap) continue;
      if (sx[0] === sy[0] && sx[1] === sy[1] && x.reading_fold === y.reading_fold) { y.dup_of = `${x.from}:${x.i}`; continue; }
      const wx = sx[1] - sx[0], wy = sy[1] - sy[0]; const [wide, narrow] = wx >= wy ? [x, y] : [y, x];
      if (narrow.reading_fold === '' ? wide.reading_fold === '' : wide.reading_fold.includes(narrow.reading_fold)) { narrow.dup_of = `${wide.from}:${wide.i}`; narrow.covered = true; continue; }
      y.status = 'unsettled'; y.why = 'conflict: overlaps another correction'; y.settle = 'settled, but conflicts with a correction'; delete y.reading_raw; delete y.reading_fold; delete y.corrected_ed;
      tally.conflict++; tally.settled_other--;
    }
  }
  W(path.join(OUT, 'corrections.json'), rows);
  // the committed rows: #1052's public row, plus the third answer; words only where the licence allows
  const TEXT_OK = { 'eebo-tcp': 1, camena: 1, kanripo: 1 };
  const pub = rows.filter((r) => r.status_v2 || r.settle).map((r) => {
    const o = { key: r.key, stratum: r.stratum, source: r.source, from: r.from, i: r.i, why_v2: r.why_v2 ?? r.why, prints_opus: r.prints_opus, prints_flash: r.prints_flash, prints_crop: r.prints_crop, crop_names: r.crop_names ?? null, settle: r.settle, status_v21: r.status, dup_of: r.dup_of ?? null };
    if (r.study !== 'churro' && TEXT_OK[r.source]) Object.assign(o, { ref_reading: r.ref_reading, read_reading: r.read_reading, printed_opus: r.printed_opus, printed_flash: r.printed_flash, printed_crop: r.printed_crop, reading_raw: r.reading_raw ?? null });
    return o;
  });
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'settled.jsonl'), pub.map((r) => JSON.stringify(r)).join('\n') + '\n');
  W(path.join(RESULTS, 'settle.json'), { controls: ctl, tally, calls: (() => { const rs = jsonl(path.join(OUT, 'answers-crop.jsonl')); return { made: rs.length, parsed: rs.filter((r) => r.answers).length, planned: calls.length }; })() });
  console.log(JSON.stringify(tally));
}

// ── v2 and score: #1052's code, unchanged, on the v2.1 rows (OUT holds the copies under their #1052 names) ──
function stageDir() {
  const D = path.join(OUT, 'v21');
  fs.mkdirSync(D, { recursive: true });
  for (const f of ['pages.json', 'texts.json.gz', 'pending.json', 'answers-opus.jsonl', 'answers-flash.jsonl', 'controls.json']) fs.copyFileSync(path.join(OUT, `v2-${f}`), path.join(D, f));
  if (fs.existsSync(path.join(OUT, 'corrections.json'))) fs.copyFileSync(path.join(OUT, 'corrections.json'), path.join(D, 'corrections.json'));
  return D;
}
const ctxOf = (D) => ({ OUT: D, RESULTS: path.join(RESULTS, 'v2.1'), IN, M623, B765, REPO, diffsAt, diffs765, J, jsonl, Jgz, Wgz, W });
async function v2() { const D = stageDir(); fs.mkdirSync(path.join(RESULTS, 'v2.1'), { recursive: true }); await (await import('../judge-reference-v2-1052/build.mjs')).v2(ctxOf(D)); }
async function score() {
  const D = path.join(OUT, 'v21');
  await (await import('../judge-reference-v2-1052/score.mjs')).score(ctxOf(D));
  // the 11 (Opus) and 14 (Flash) pages bad only on v2: do they stay bad on v2.1?
  const old = new Map(jsonl(path.join(OUT, 'v2-score-pages.jsonl')).map((r) => [r.key, r]));
  const now = new Map(jsonl(path.join(D, 'score-pages.jsonl')).map((r) => [r.key, r]));
  const cmp = {};
  for (const w of ['opus', 'flash']) {
    const sb = w === 'opus' ? 'still_bad_623' : 'still_bad_623_flash';
    const newly = [...old.values()].filter((r) => r[w].bad && (r.in623 ? !r[sb] : r.good_v1));
    const stay = newly.filter((r) => now.get(r.key)[w].bad);
    const flips = { bad_to_good: 0, good_to_bad: 0 };
    for (const [k, r] of old) { const b = now.get(k)[w].bad; if (r[w].bad && !b) flips.bad_to_good++; if (!r[w].bad && b) flips.good_to_bad++; }
    cmp[w] = { newly_bad_on_v2: newly.length, stay_bad_on_v21: stay.length, stay: stay.map((r) => ({ key: r.key, A_rej: r.A_rej, B_rej: r.B_rej })), left: newly.filter((r) => !now.get(r.key)[w].bad).map((r) => ({ key: r.key, A_rej: r.A_rej, B_rej: r.B_rej })), flips_v2_to_v21: flips };
  }
  W(path.join(RESULTS, 'v2.1', 'newly-bad.json'), cmp);
  console.log(JSON.stringify(Object.fromEntries(Object.entries(cmp).map(([w, c]) => [w, { newly: c.newly_bad_on_v2, stay: c.stay_bad_on_v21, flips: c.flips_v2_to_v21 }]))));
}

const STAGES = { setup, pending, adjudicate, settle, v2, score };
const stage = STAGES[process.argv[2]];
if (!stage) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
await stage();
