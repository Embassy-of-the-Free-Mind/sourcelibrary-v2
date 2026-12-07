#!/usr/bin/env node
// PRIOR ART: see lib.mjs. The judge call is route-judge-6740/judge.mjs `judgePrompt` + `opusCall` + `parseVerdict`, and the
// score is lib/plant-ocr-errors.mjs `scorePlant`, all imported UNCHANGED. The judge loop with the meter guard is
// judge-nearglyph-624/run.mjs `judge` (restated for one judge and reused verdicts); its item check prompt is restated
// unchanged (not exported). FAR and NEAR plants on typed print pages: #624's `nearWord`, `agreedSites`, `foldIndex`,
// `plantWeights` and 578's `swapWord`, with #624's vocabulary and confusion table.
/**
 * #670: real misreads put back into clean text. Preregistration and results:
 * scripts/eval/experiments/2026-11-20-judge-ladder-real-misreads-670.md.
 *
 *   node scripts/eval/judge-ladder-670/run.mjs items  [--out=DIR]   confirmed misreads, items, reused baselines, typed plants
 *   node scripts/eval/judge-ladder-670/run.mjs check  [--out=DIR]   one Opus call per typed print page: is the NEAR plant printed?
 *   node scripts/eval/judge-ladder-670/run.mjs judge  [--out=DIR] [--strata=print|all] [--concurrency=3]
 *   node scripts/eval/judge-ladder-670/run.mjs score  [--out=DIR]   results/score.json, results/rows.jsonl
 *
 * Inputs (READ ONLY): #623's scratch copy (items, both adjudicators' answers), #624's scratch copy (vocabulary, verdicts),
 * the CHURRO and typed-reference job data. CHURRO-DS is research use only: nothing of its text is committed. Nothing is
 * written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { judgePrompt, opusCall, parseVerdict } from '../route-judge-6740/judge.mjs';
import { scorePlant } from '../lib/plant-ocr-errors.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import { levenshtein, bodyText } from '../judge-misses-by-kind-623/lib.mjs';
import { tokens, fold, editDistance, swapWord, putWord } from '../judge-planted-sites-578/lib.mjs';
import { foldIndex, nearWord, agreedSites, plantWeights, NEAR_REAL } from '../judge-nearglyph-624/lib.mjs';
import * as L from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const RESULTS = path.join(HERE, 'results');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const SCR = process.env.JOB_SCRATCH || os.tmpdir();
const OUT = path.resolve(arg('out') || path.join(SCR, 'ladder'));
const IN623 = arg('in623') || path.join(SCR, 'inputs/m623');
const IN624 = arg('in624') || path.join(SCR, 'inputs/ng624');
const DATA = '/root/jobs/judge-data-571';
const CH = path.join(DATA, 'judge-cal-churro-7263/judge-cal-7263');
const TY = path.join(DATA, 'router-defaults-calib-7263/judge-cal-7866bar');
const CAP = { judge: 400, check: 20 };
const IMG_OPUS = 'the file ./page.jpg in your working directory (open it with Read before you answer)';
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
const Wgz = (f, x) => fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(x)));
const W = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n');
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
const PRINT = ['churro-print', 'typed-print'];
const STRATA = ['churro-print', 'typed-print', 'churro-ms', 'typed-ms'];
const writerOf = (p) => { const m = String(p.reader || p.engine || ''); return /opus/.test(m) ? 'opus' : /gemini|agy|flash/.test(m) ? 'gemini' : /paddle/i.test(m) ? 'paddle' : 'unknown'; };
fs.mkdirSync(OUT, { recursive: true });

// ── texts and images of a page (#623's loadPage, restated: its run.mjs runs its CLI on import) ──
function pageSrc(p) {
  if (p.study === 'churro') return { base: fs.readFileSync(path.join(CH, 'gold', `${safe(p.page)}.txt`), 'utf8'), img: path.join(CH, 'img', `${safe(p.page)}.jpg`) };
  const it = J(path.join(TY, 'items', `${p.uid}.json`));
  if (p.script === 'han') return { it, base: it.pbs[it.k].text, img: path.join(TY, 'img', `${p.uid}.jpg`) };
  return { it, base: it.ref.text, img: path.join(TY, 'img', `${p.uid}.jpg`) };
}
/** The text the judge reads: typed print keeps its notes as <margin> lines after the page, exactly as the #7263 human arm. */
const judged = (p, s, body) => (p.study === 'typed' && p.script !== 'han' && s.it.ref.notes?.length ? body + '\n' + s.it.ref.notes.map((n) => `<margin>${n}</margin>`).join('\n') : body);

// ── items ──
function items() {
  const { pages } = J(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/frame.json'));
  const ans = {}; for (const w of ['opus', 'flash']) { ans[w] = new Map(); for (const r of jsonl(path.join(IN623, `answers-${w}.jsonl`))) if (r.answers) ans[w].set(r.key, r.answers); }
  const diffs623 = new Map(jsonl(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/differences.jsonl')).map((d) => [`${d.key}:${d.i}`, d]));
  const gPages = new Set([...diffs623.values()].filter((d) => d.cls_opus === 'G').map((d) => d.key));
  // verdicts that can be reused for an untouched text: #624 clean items first, then #7880's gold items, then #7263's
  // human arm on typed print; reused only when the recomputed prompt's hash equals the one the verdict was given
  const ng = new Map(J(path.join(IN624, 'items.json')).filter((x) => x.kind === 'clean').map((x) => [x.page, x.id]));
  const ngV = new Map(jsonl(path.join(IN624, 'verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v]));
  const goldId = new Map(J(path.join(CH, 'key.json')).filter((k) => k.kind === 'gold' && !k.repeat_of).map((k) => [k.page, k.id]));
  const chV = new Map(jsonl(path.join(CH, 'verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v]));
  const huV = new Map(jsonl(path.join(TY, 'verdicts-human.jsonl')).filter((v) => v.verdict).map((v) => [v.uid, v]));
  // typed print plants: #624's vocabulary and table
  const vz = Jgz(path.join(IN624, 'vocab.json.gz'));
  const vocabs = Object.fromEntries(Object.entries(vz).map(([l, a]) => [l, new Map(a.map(([w, n, b]) => [w, { n, books: { size: b } }]))]));
  const nearIdx = Object.fromEntries(Object.entries(vocabs).map(([l, v]) => [l, foldIndex(v, NEAR_REAL)]));
  const weights = plantWeights(Object.fromEntries(J(path.join(REPO, 'scripts/eval/judge-nearglyph-624/results/confusion-table.json')).rows.filter((r) => r.n > 0).map((r) => [r.pair, { n: r.n }])));

  const log = Object.fromEntries(STRATA.map((s) => [s, { pages: 0, pages_with_items: 0, confirmed: 0, located: 0, items: 0, R1: 0, R2: 0, rejects: {}, locate_fail: {}, g_pages_with_items: 0, reused_clean: 0, plants: { far: 0, near: 0, none: 0 } }]));
  const its = [], texts = {}, checks = [];
  for (const p of pages) {
    const Lg = log[p.stratum]; Lg.pages++;
    const it = J(path.join(IN623, 'items', `${p.key}.json`));
    const s = pageSrc(p);
    const cands = [];
    it.asked_items.forEach((d, j) => {
      const c = L.confirmed(d, ans.opus.get(p.key)?.[j], ans.flash.get(p.key)?.[j], p.script);
      if (c.reject) { if (c.reject !== 'control' && c.reject !== 'not_both_R1R2') Lg.rejects[c.reject] = (Lg.rejects[c.reject] ?? 0) + 1; return; }
      Lg.confirmed++;
      const loc = p.script === 'han' ? L.locateHan(s.it.pbs, s.it.k, d) : L.locateLatin(s.base, d);
      if (loc.fail) { Lg.locate_fail[loc.fail] = (Lg.locate_fail[loc.fail] ?? 0) + 1; return; }
      Lg.located++;
      cands.push({ i: d.i, cls: c.cls, cls_flash: c.cls_flash, at: p.script === 'han' ? loc.pos : loc.ti, loc, d });
    });
    const took = L.pickSites(cands, p.key);
    if (!took.length) continue;
    Lg.pages_with_items++; if (gPages.has(p.key)) Lg.g_pages_with_items++;
    const T = {};
    const put = (loc) => (p.script === 'han' ? L.putHan(s.base, loc) : putWord(s.base, loc));
    // the untouched reference (baseline), reused where the same text was judged with the same prompt
    const cleanText = judged(p, s, s.base);
    const sha = L.h(judgePrompt({ task: 'ocr', lang: p.lang, text: cleanText }, IMG_OPUS)).slice(0, 16);
    const reuse = [['624-clean', ngV.get(ng.get(p.page))], ['7880-gold', chV.get(goldId.get(p.page))], ['7263-human', p.uid && huV.get(p.uid)]].find(([, v]) => v && v.prompt_sha === sha);
    if (reuse) Lg.reused_clean++;
    const base = { key: p.key, stratum: p.stratum, study: p.study, lang: p.lang, script: p.script, own_group: p.group, g_page: gPages.has(p.key), writer: writerOf(p) };
    const idOf = (k) => `lad${L.h(`${p.key}:${k}`).slice(0, 12)}`;
    its.push({ ...base, id: idOf('clean'), kind: 'clean', plant: { kind: 'A', before: '', after: '' }, prompt_sha: sha, reuse: reuse ? { from: reuse[0], verdict: reuse[1].verdict, model: reuse[1].model } : null });
    T[idOf('clean')] = cleanText;
    for (const c of took) {
      const d623 = diffs623.get(`${p.key}:${c.i}`);
      const ed = levenshtein(c.d.read_norm, c.d.ref_norm);
      its.push({ ...base, id: idOf(`m${c.i}`), kind: 'misread', i: c.i, cls: c.cls, cls_flash: c.cls_flash, ed, seen_own: d623?.seen ?? null, misleads: d623?.misleads ?? null,
        plant: { kind: 'C', before: c.loc.before, after: c.loc.after },
        ...(p.study === 'typed' && p.script !== 'han' ? { pair: { printed: c.loc.before, read: c.loc.after } } : {}) });
      T[idOf(`m${c.i}`)] = judged(p, s, put(c.loc));
      Lg.items++; Lg[c.cls]++;
    }
    // same-page FAR and NEAR on typed print (#624's planters); CHURRO print reuses #624's own FAR and NEAR verdicts in score
    if (p.stratum === 'typed-print') {
      const read = bodyText(s.it.read).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
      const { eq } = agreedSites(s.base, read);
      const away = (i) => took.every((c) => Math.abs(i - c.at) >= L.MIN_GAP);
      const R = L.seedOf(`${p.key}:sites`); let u = R;
      const shuffled = (a) => a.map((v, x) => ({ v, r: L.seedOf(`${u}:${x}`) })).sort((a1, b1) => a1.r - b1.r).map((x) => x.v);
      let near = null, far = null;
      for (const e of shuffled(eq.filter((e) => away(e.i)))) {
        const nw = nearWord({ word: e.word, text: s.base, read, idx: nearIdx[p.lang], weights, seed: L.seedOf(`${p.key}:near:${e.i}`) });
        if (nw) { near = { ...e, ...nw }; break; }
      }
      if (near) {
        u = R + 1;
        for (const tol of [1, 2]) {
          for (const e of shuffled(eq.filter((e) => away(e.i) && Math.abs(e.i - near.i) >= L.MIN_GAP && Math.abs(e.word.length - near.word.length) <= tol))) {
            const fw = swapWord({ word: e.word, rival: null, text: s.base, other: read, vocab: vocabs[p.lang], seed: L.seedOf(`${p.key}:far:${e.i}`) });
            if (fw) { far = { ...e, after: fw.after }; break; }
          }
          if (far) break;
        }
      }
      for (const [k, pl] of [['near', near], ['far', far]]) {
        if (!pl) { Lg.plants.none++; continue; }
        Lg.plants[k]++;
        const plant = { kind: 'C', line: pl.line, offset: pl.offset, before: pl.word, after: pl.after };
        its.push({ ...base, id: idOf(k), kind: k, ed: editDistance(fold(pl.word), fold(pl.after)), plant: { kind: 'C', before: pl.word, after: pl.after }, pair: { printed: pl.word, read: pl.after }, ...(k === 'near' ? { pairs: pl.pairs } : {}) });
        T[idOf(k)] = judged(p, s, putWord(s.base, plant));
        if (k === 'near') {
          const line = s.base.split('\n')[pl.line], ab = L.seedOf(`${p.key}:near:ab`) % 2 === 0;
          checks.push({ key: p.key, id: idOf(k), lang: p.lang, img: s.img, spots: [{ kind: 'near', context: line.slice(0, pl.offset) + '[[ ? ]]' + line.slice(pl.offset + pl.word.length), A: ab ? pl.word : pl.after, B: ab ? pl.after : pl.word, planted_is: ab ? 'B' : 'A' }] });
        }
      }
    }
    for (const [id, t] of Object.entries(T)) texts[id] = { text: t, img: s.img };
  }
  // one seeded judging order
  its.sort((a, b) => L.seedOf(`ord:${a.id}`) - L.seedOf(`ord:${b.id}`));
  W(path.join(OUT, 'items.json'), its);
  Wgz(path.join(OUT, 'item-texts.json.gz'), texts);
  W(path.join(OUT, 'checks.json'), checks);
  W(path.join(OUT, 'items-log.json'), log);
  const calls = (f) => its.filter((x) => f(x) && !x.reuse).length;
  console.log(JSON.stringify(log, null, 1));
  console.log(`items ${its.length}: misread ${its.filter((x) => x.kind === 'misread').length}, clean ${its.filter((x) => x.kind === 'clean').length} (reused ${its.filter((x) => x.reuse).length}), far ${its.filter((x) => x.kind === 'far').length}, near ${its.filter((x) => x.kind === 'near').length}`);
  console.log(`judge calls needed: print ${calls((x) => PRINT.includes(x.stratum))}, all ${calls(() => true)}; near checks ${checks.length}`);
}

// ── the NEAR item check on typed print (#624's check, prompt restated unchanged) ──
const checkPrompt = (c) => `You are checking words on a printed ${c.lang} page against its image: the file ./page.jpg in your working directory (open it with Read before you answer).
For each numbered spot, the line is given as a transcription has it, with one word replaced by [[ ? ]]. Look at that place on the page image and say which of the two candidate words is printed there: A, B, or neither (the print shows some other word, or you cannot tell). Judge only from the image; ignore which word reads better.

${c.spots.map((s, i) => `${i + 1}. Line: ${s.context}\n   A: ${s.A}\n   B: ${s.B}`).join('\n\n')}

Answer with one JSON object only, no other text: {${c.spots.map((_, i) => `"${i + 1}": "A" | "B" | "neither"`).join(', ')}}`;
async function check() {
  const checks = J(path.join(OUT, 'checks.json'));
  const vf = path.join(OUT, 'checks.jsonl');
  const prior = jsonl(vf), done = new Set(prior.filter((r) => r.answer).map((r) => r.id));
  let calls = prior.length;
  for (const c of checks) {
    if (done.has(c.id)) continue;
    if (calls >= CAP.check) { console.log(`check cap ${CAP.check}`); break; }
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lad-check-'));
    try {
      fs.copyFileSync(c.img, path.join(ws, 'page.jpg')); calls++;
      const r = await opusCall(checkPrompt(c), ws);
      let a = null; try { a = JSON.parse(String(r.text).match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { /* unparsed */ }
      const x = a && String(a['1'] ?? '').trim();
      const answer = x ? (x === c.spots[0].planted_is ? 'planted' : /^(A|B)$/.test(x) ? 'printed' : 'neither') : null;
      fs.appendFileSync(vf, JSON.stringify({ id: c.id, key: c.key, answer, model: r.model, raw: answer ? undefined : String(r.text).slice(0, 300), at: new Date().toISOString() }) + '\n');
      console.log(`  ${c.key}: ${answer}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  }
}

// ── judging (Opus, the route judge) ──
async function judge() {
  const strata = arg('strata') === 'all' ? STRATA : PRINT;
  const dropped = new Set(jsonl(path.join(OUT, 'checks.jsonl')).filter((r) => r.answer === 'planted').map((r) => r.id));
  const its = J(path.join(OUT, 'items.json')).filter((x) => !x.reuse && strata.includes(x.stratum) && !dropped.has(x.id));
  const texts = Jgz(path.join(OUT, 'item-texts.json.gz'));
  const vf = path.join(OUT, 'verdicts-opus.jsonl');
  const prior = jsonl(vf), done = new Set(prior.filter((v) => v.verdict).map((v) => v.id));
  const tries = new Map(); for (const v of prior) if (!v.verdict) tries.set(v.id, (tries.get(v.id) ?? 0) + 1);
  const todo = its.filter((x) => !done.has(x.id) && (tries.get(x.id) ?? 0) < 3);
  const limits = await import('../../lib/model-limits.mjs');
  let meter = await claudeMeter(limits), meterAt = Date.now();
  let calls = prior.length + jsonl(path.join(OUT, 'checks.jsonl')).length, stop = null, next = 0;
  console.log(`opus: ${todo.length} of ${its.length} to judge (${strata.join(',')}); ${calls} calls so far (cap ${CAP.judge}); meter ${meter?.weekly}% weekly`);
  fs.appendFileSync(path.join(OUT, 'meter.jsonl'), JSON.stringify({ at: new Date().toISOString(), phase: 'start', strata, todo: todo.length, meter }) + '\n');
  const one = async (it) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'lad-opus-'));
    try {
      fs.copyFileSync(texts[it.id].img, path.join(ws, 'page.jpg'));
      const prompt = judgePrompt({ task: 'ocr', lang: it.lang, text: texts[it.id].text }, IMG_OPUS);
      const t0 = Date.now(); calls++;
      const r = await opusCall(prompt, ws);
      if (r.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(r.text).slice(0, 200) }); return; }
      const v = parseVerdict(r.text);
      fs.appendFileSync(vf, JSON.stringify({ id: it.id, verdict: v, cls: v ? null : (r.cls || 'unparsed'), raw: v ? undefined : String(r.text).slice(0, 400), model: r.model, usage: r.usage, prompt_sha: L.h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.stratum} ${it.kind}: ${v ? `accept=${v.accept} ${v.fidelity}` : r.cls || 'unparsed'} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${it.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency') || 3))) }, async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP.judge) { stop = `cap ${CAP.judge}`; break; }
      if (Date.now() - meterAt > 3 * 60e3) { meterAt = Date.now(); meter = await claudeMeter(limits); }
      const why = paceBlock(meter, { weeklyMax: 85, sessionMax: 95 }); if (why) { stop = why; break; }
      await one(todo[next++]);
    }
  }));
  fs.appendFileSync(path.join(OUT, 'meter.jsonl'), JSON.stringify({ at: new Date().toISOString(), phase: 'end', calls, stop, meter: await claudeMeter(limits) }) + '\n');
  console.log(`opus: ${calls} calls in all (judge + check); ${stop ?? 'done'}`);
}

// ── score ──
async function score() {
  const all = J(path.join(OUT, 'items.json'));
  const checksAns = new Map(jsonl(path.join(OUT, 'checks.jsonl')).map((r) => [r.id, r.answer]));
  const got = new Map(); for (const v of jsonl(path.join(OUT, 'verdicts-opus.jsonl'))) if (v.verdict && !got.has(v.id)) got.set(v.id, v);
  const rows = [];
  for (const it of all) {
    if (it.kind === 'near' && checksAns.get(it.id) === 'planted') continue;
    const v = it.reuse ? { verdict: it.reuse.verdict, model: it.reuse.model } : got.get(it.id);
    if (!v) continue;
    const s = scorePlant(v.verdict, it.plant);
    rows.push({ id: it.id, key: it.key, page: it.key, stratum: it.stratum, kind: it.kind, ...s, fidelity: v.verdict.fidelity, reused: it.reuse?.from ?? null,
      cls: it.cls ?? null, cls_flash: it.cls_flash ?? null, ed: it.ed ?? null, writer: it.writer, seen_own: it.seen_own ?? null, misleads: it.misleads ?? null, own_group: it.own_group, g_page: it.g_page, i: it.i ?? null,
      ...(it.pair ? { pair: it.pair } : {}), defects: (v.verdict.defects || []).map((d) => ({ class: d.class, severity: d.severity })) });
  }
  // #624's rungs (Opus), committed rows: the CHURRO print FAR and NEAR on the same pages, and its whole clean-accepted frame
  const ng = jsonl(path.join(REPO, 'scripts/eval/judge-nearglyph-624/results/rows.jsonl')).filter((r) => r.judge === 'opus');
  const ngClean = new Map(ng.filter((r) => r.kind === 'clean').map((r) => [r.page, r.accepted]));
  const ngF = ng.filter((r) => r.kind === 'far' && ngClean.get(r.page) === true), ngN = ng.filter((r) => r.kind === 'near' && ngClean.get(r.page) === true);
  const { pages } = J(path.join(REPO, 'scripts/eval/judge-misses-by-kind-623/results/frame.json'));
  const pageOf = new Map(pages.map((p) => [p.key, p]));
  const cleanOk = new Map(rows.filter((r) => r.kind === 'clean').map((r) => [r.key, r.accepted]));
  const inFrame = (r) => cleanOk.get(r.key) === true;
  const rate = (rs, f = 'caught') => ({ ...L.kn(rs.filter((r) => r[f]).length, rs.length), cluster95: L.clusterCI(rs.map((r) => ({ page: r.key, x: +r[f] }))) });
  const M = (f) => rows.filter((r) => r.kind === 'misread' && f(r));
  const st = (s) => (r) => (s === 'print' ? PRINT.includes(r.stratum) : r.stratum === s);
  const out = { generated_at: new Date().toISOString(), items_log: J(path.join(OUT, 'items-log.json')), near_checks: Object.fromEntries([...checksAns].map(([k, v]) => [k, v])) };
  out.calls = { verdicts: got.size, rows: jsonl(path.join(OUT, 'verdicts-opus.jsonl')).length, unparsed: jsonl(path.join(OUT, 'verdicts-opus.jsonl')).filter((v) => !v.verdict).length, checks: checksAns.size, reused_clean: rows.filter((r) => r.reused).length, reused_by: rows.filter((r) => r.reused).reduce((m, r) => ((m[r.reused] = (m[r.reused] ?? 0) + 1), m), {}) };
  out.clean_accept = Object.fromEntries([...STRATA, 'print'].map((s) => [s, L.kn(rows.filter((r) => r.kind === 'clean' && st(s)(r) && r.accepted).length, rows.filter((r) => r.kind === 'clean' && st(s)(r)).length)]));
  out.strata = {};
  for (const s of ['print', ...STRATA]) {
    const fr = M((r) => st(s)(r) && inFrame(r)), al = M(st(s));
    out.strata[s] = { pages_clean_accepted: new Set(fr.map((r) => r.key)).size, pages: new Set(al.map((r) => r.key)).size,
      clean_accepted: { caught: rate(fr), named: rate(fr, 'named'), R1: rate(fr.filter((r) => r.cls === 'R1')), R2: rate(fr.filter((r) => r.cls === 'R2')),
        without_g_pages: rate(fr.filter((r) => !r.g_page)), g_pages: new Set(fr.filter((r) => r.g_page).map((r) => r.key)).size },
      all_pages: { caught: rate(al), named: rate(al, 'named'), without_g_pages: rate(al.filter((r) => !r.g_page)), g_pages: new Set(al.filter((r) => r.g_page).map((r) => r.key)).size } };
  }
  // primary: Opus, print strata, clean-accepted frame; T against #624's NEAR (N) and FAR (F) on its clean-accepted frame
  const Tr = M((r) => PRINT.includes(r.stratum) && inFrame(r));
  const T = rate(Tr), F = L.kn(ngF.filter((r) => r.caught).length, ngF.length), N = L.kn(ngN.filter((r) => r.caught).length, ngN.length);
  const tMinusN = L.diffVsIndependent(Tr.map((r) => ({ page: r.key, x: +r.caught })), ngN.map((r) => ({ x: +r.caught })));
  const tMinusF = L.diffVsIndependent(Tr.map((r) => ({ page: r.key, x: +r.caught })), ngF.map((r) => ({ x: +r.caught })));
  out.primary = { T, F, N, t_minus_n: tMinusN, t_minus_f: tMinusF, reading: L.primaryReading({ T, tMinusN }),
    all_pages: (() => { const a = M((r) => PRINT.includes(r.stratum)); const Fa = ng.filter((r) => r.kind === 'far'), Na = ng.filter((r) => r.kind === 'near'); const tn = L.diffVsIndependent(a.map((r) => ({ page: r.key, x: +r.caught })), Na.map((r) => ({ x: +r.caught }))); return { T: rate(a), F: L.kn(Fa.filter((r) => r.caught).length, Fa.length), N: L.kn(Na.filter((r) => r.caught).length, Na.length), t_minus_n: tn, reading: L.primaryReading({ T: rate(a), tMinusN: tn }) }; })(),
    without_g_pages: (() => { const a = Tr.filter((r) => !r.g_page); const tn = L.diffVsIndependent(a.map((r) => ({ page: r.key, x: +r.caught })), ngN.map((r) => ({ x: +r.caught }))); return { T: rate(a), t_minus_n: tn, reading: L.primaryReading({ T: rate(a), tMinusN: tn }) }; })() };
  // same-page rungs on print: CHURRO print from #624's rows, typed print from this job's plants (clean-accepted pages)
  const sameF = [], sameN = [];
  for (const r of Tr) {
    const p = pageOf.get(r.key);
    if (p.study === 'churro') { const f = ng.find((x) => x.page === p.page && x.kind === 'far'), n = ng.find((x) => x.page === p.page && x.kind === 'near'); if (f) sameF.push({ key: r.key, caught: f.caught }); if (n) sameN.push({ key: r.key, caught: n.caught }); }
  }
  for (const r of rows.filter((x) => (x.kind === 'far' || x.kind === 'near') && inFrame(x))) (r.kind === 'far' ? sameF : sameN).push({ key: r.key, caught: r.caught });
  const uniqBy = (a) => [...new Map(a.map((x) => [x.key, x])).values()];
  out.same_page = { far: rate(uniqBy(sameF)), near: rate(uniqBy(sameN)), misread_pages: new Set(Tr.map((r) => r.key)).size,
    pages_with_far: new Set(sameF.map((x) => x.key)).size, pages_with_near: new Set(sameN.map((x) => x.key)).size,
    typed_far: rate(rows.filter((x) => x.kind === 'far' && inFrame(x))), typed_near: rate(rows.filter((x) => x.kind === 'near' && inFrame(x))),
    typed_far_all: rate(rows.filter((x) => x.kind === 'far')), typed_near_all: rate(rows.filter((x) => x.kind === 'near')) };
  // secondary (a): within item, the same misread on the model's own page against alone in clean text
  const within = (rs) => {
    const cell = (own, seen) => rs.filter((r) => r.own_group === own && (seen == null || r.seen_own === seen));
    return Object.fromEntries([['own_page_rejected', 'caught', null], ['own_page_accepted', 'miss', null], ['accepted_seen', 'miss', true], ['accepted_not_seen', 'miss', false], ['rejected_seen', 'caught', true], ['rejected_not_seen', 'caught', false]]
      .map(([k, own, seen]) => [k, { alone_caught: L.kn(cell(own, seen).filter((r) => r.caught).length, cell(own, seen).length), alone_named: cell(own, seen).filter((r) => r.named).length }]));
  };
  out.within_item = { print_clean_accepted: within(Tr), print_all: within(M((r) => PRINT.includes(r.stratum))), all_strata_clean_accepted: within(M(inFrame)) };
  // the misreads the judge passed on its own page (accepted page, not seen there) and caught alone
  const passedOwn = M((r) => inFrame(r) && r.own_group === 'miss' && r.seen_own === false);
  // named on its own page (#623 seen) against named alone, the same word, paired
  const pairNamed = (rs) => ({ n: rs.length, both: rs.filter((r) => r.seen_own && r.named).length, alone_only: rs.filter((r) => !r.seen_own && r.named).length, own_only: rs.filter((r) => r.seen_own && !r.named).length, neither: rs.filter((r) => !r.seen_own && !r.named).length,
    own_page_caught: rs.filter((r) => r.own_group === 'caught' || r.seen_own).length });
  out.within_item.named_pairs = { print_clean_accepted: pairNamed(Tr), print_all: pairNamed(M((r) => PRINT.includes(r.stratum))), all_strata_clean_accepted: pairNamed(M(inFrame)) };
  out.within_item.passed_on_own_page_caught_alone = L.kn(passedOwn.filter((r) => r.caught).length, passedOwn.length);
  // (b) edit distance, (c) writer, (d) R1 vs R2 — print, clean-accepted frame; and over all strata
  const by = (rs, f, keys) => Object.fromEntries(keys.map((k) => [k, rate(rs.filter((r) => f(r) === k))]));
  const edk = (r) => (r.ed >= 3 ? '3+' : String(r.ed));
  out.by_edit_distance = { print: by(Tr, edk, ['1', '2', '3+']), all_strata: by(M(inFrame), edk, ['1', '2', '3+']) };
  out.by_writer = { print: by(Tr, (r) => r.writer, ['opus', 'gemini']), churro_all: by(M((r) => r.stratum.startsWith('churro') && inFrame(r)), (r) => r.writer, ['opus', 'gemini']) };
  out.by_class = { print: by(Tr, (r) => r.cls, ['R1', 'R2']), all_strata: by(M(inFrame), (r) => r.cls, ['R1', 'R2']) };
  out.misleads = { print: by(Tr, (r) => String(r.misleads), ['true', 'false']) };
  fs.mkdirSync(RESULTS, { recursive: true });
  W(path.join(RESULTS, 'score.json'), out);
  // committed rows: no CHURRO words; typed print word pairs are our own public-domain pages
  fs.writeFileSync(path.join(RESULTS, 'rows.jsonl'), rows.map(({ page, pair, ...r }) => JSON.stringify(r.stratum === 'typed-print' && pair ? { ...r, pair } : r)).join('\n') + '\n');
  const f = (x) => `${x.k}/${x.n}`;
  console.log(`PRIMARY (Opus, print, clean-accepted): T ${f(T)} ${JSON.stringify(T.cluster95)}; F ${f(F)}; N ${f(N)}; T-N ${tMinusN.d} ${JSON.stringify(tMinusN.ci95)} -> ${out.primary.reading}`);
  for (const s of ['print', ...STRATA]) console.log(`  ${s}: clean-accepted ${f(out.strata[s].clean_accepted.caught)} named ${out.strata[s].clean_accepted.named.k}; all ${f(out.strata[s].all_pages.caught)}`);
  console.log(`  same-page far ${f(out.same_page.far)} near ${f(out.same_page.near)}; clean accept ${JSON.stringify(Object.fromEntries(Object.entries(out.clean_accept).map(([k, v]) => [k, f(v)])))}`);
}

const STAGES = { items, check, judge, score };
const stage = STAGES[process.argv[2]];
if (!stage) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
await stage();
