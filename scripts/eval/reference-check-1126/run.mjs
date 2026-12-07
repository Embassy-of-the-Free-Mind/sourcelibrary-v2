#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-misses-by-kind-623/run.mjs (one Opus call a page over a list of differences, controls
// planted among them, resumable answers file): its loop shape; the places, the controls and the crops are this check's
// (lib.mjs). scripts/eval/route-judge-6740/judge.mjs `opusCall`: the call, imported.
/**
 * #1126 reference check: plan and adjudicate.
 *
 *   node scripts/eval/reference-check-1126/run.mjs plan --dir=$JOB_SCRATCH          plan-<source>.json for every pages-<source>.json
 *   node scripts/eval/reference-check-1126/run.mjs run  --dir=$JOB_SCRATCH [--source=X] [--limit=N] [--par=3]
 *
 * plan: the frame places of each page, the seeded draw (<= 15 a page), 20 controls a source (10 on the reference's side,
 * 10 on the arms', on calls drawn by seed, at most two a call), each item's crop. Deterministic: re-running gives the
 * same plan. run: one Opus call a page (claude -p, Read only; page.jpg and band1..5.jpg in its workspace); a reply that
 * does not parse is retried at most twice; every attempt counts toward the 300-call cap (calls.jsonl); stops at 90% of
 * this box's Claude weekly meter or on a quota reply. Answers: answers.jsonl (resumable: a page with a parsed answer is
 * not called again).
 */
import fs from 'node:fs';
import path from 'node:path';
import { adjudicationPrompt, parseAdjudication } from '../judge-misses-by-kind-623/lib.mjs';
import { SEED, N_CONTROLS, placesOf, readingsOf, drawPlaces, controlOn, bandOf, writeCrops, bandsText, withCrops, rngOf } from './lib.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(arg('dir', process.env.JOB_SCRATCH || '.'));
const SOURCES = ['typed-gt-845', 'kanripo-1028', 'derge-1028', 'tcp-1043', 'greek-cer-1026'];
const CAP = 300;
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const IMAGE = 'the file ./page.jpg in your working directory (open it with Read before you answer)';

function plan(source) {
  const P = JSON.parse(fs.readFileSync(path.join(DIR, `pages-${source}.json`), 'utf8'));
  const pages = [];
  let frameN = 0, unanimousN = 0, sampled = 0;
  const PL = new Map();
  for (const pg of P) {
    const pl = placesOf(pg); PL.set(pg.page_id, pl);
    const frame = pl.places.filter((p) => p.frame);
    frameN += frame.length; unanimousN += pl.places.filter((p) => p.unanimous).length;
    const drawn = drawPlaces(frame, source, pg.page_id);
    sampled += drawn.length;
    const items = drawn.map((p) => {
      const xy = readingsOf(p, `${source}:${pg.page_id}:${p.idx}`);
      return { kind: 'place', idx: p.idx, at: p.at, before: p.before, after: p.after, X: xy.X, Y: xy.Y, refIs: xy.refIsX ? 'X' : 'Y',
        ref_n: p.ref.n, alt_n: xy.alt.n, reads: Object.fromEntries(Object.entries(p.reads).map(([k, v]) => [k, v.n === p.ref.n ? 'ref' : v.n === xy.alt.n ? 'alt' : 'third'])) };
    });
    pages.push({ page_id: pg.page_id, book_id: pg.book_id, score_cell: pg.score_cell, routes: pl.routes, frame: frame.length, unanimous: pl.places.filter((p) => p.unanimous).length,
      covered: [pl.S, pl.E], items, image_url: pg.image_url, leaf: pg.leaf, script: pg.script, lang: pg.lang });
  }
  // controls: on calls (pages with a drawn place) drawn by seed, one a call first, a second where 20 needs it
  const callable = pages.filter((p) => p.items.length).map((p) => p.page_id);
  const order = callable.slice(); const rng = rngOf(`controls:${source}`);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  // the k-th control goes to the next call in the drawn order (cycling) that has fewer than two and an eligible token
  const slots = [...order, ...order];
  let made = 0, at = 0;
  const per = new Map();
  for (let k = 0; k < N_CONTROLS && at < slots.length; k++) {
    const side = k % 2 ? 'arm' : 'ref';
    while (at < slots.length) {
      const pid = slots[at++];
      if ((per.get(pid) || 0) >= 2) continue;
      const pg = P.find((x) => x.page_id === pid);
      const c = controlOn(pg, PL.get(pid), side, `${source}:${pid}:${k}`);
      if (!c) continue;
      pages.find((x) => x.page_id === pid).items.push({ kind: 'control', k, side, at: c.at, before: c.before, after: c.after, X: c.X, Y: c.Y, origIs: c.origIs, orig: c.orig, planted: c.planted });
      per.set(pid, (per.get(pid) || 0) + 1); made++;
      break;
    }
  }
  for (const p of pages) {
    p.items.sort((a, b) => a.at - b.at || (a.kind === 'control') - (b.kind === 'control'));
    p.items.forEach((it, i) => { it.n = i + 1; it.band = bandOf(it.at); });
  }
  const out = { source, seed: SEED, pages, frame: frameN, unanimous: unanimousN, sampled, controls: made, calls: callable.length };
  fs.writeFileSync(path.join(DIR, `plan-${source}.json`), JSON.stringify(out));
  console.log(`${source}: ${P.length} pages, frame ${frameN}, unanimous ${unanimousN}, sampled ${sampled}, controls ${made}, calls ${callable.length}`);
}

async function image(url) {
  const f = path.join(DIR, 'images', url.replace(/[^a-z0-9]+/gi, '_').slice(-180));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) return fs.readFileSync(f);
  for (let k = 0; k < 3; k++) {
    try { const r = await fetch(url, { headers: { 'user-agent': 'SourceLibrary-eval/1.0 (#1126 reference check)' } }); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(f, b); return b; } } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 3000 * (k + 1)));
  }
  throw new Error(`image ${url}`);
}

async function run() {
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const sharp = (await import('sharp')).default;
  const only = arg('source'), limit = Number(arg('limit', Infinity)), par = Number(arg('par', 3));
  const callsF = path.join(DIR, 'calls.jsonl'), ansF = path.join(DIR, 'answers.jsonl');
  const done = new Set(readJsonl(ansF).filter((a) => a.answers).map((a) => `${a.source}|${a.page_id}`));
  const tries = new Map(); for (const c of readJsonl(callsF)) tries.set(`${c.source}|${c.page_id}`, (tries.get(`${c.source}|${c.page_id}`) || 0) + 1);
  let calls = readJsonl(callsF).length, stop = null;
  const queue = [];
  for (const s of SOURCES) {
    if (only && s !== only) continue;
    const pl = JSON.parse(fs.readFileSync(path.join(DIR, `plan-${s}.json`), 'utf8'));
    for (const p of pl.pages) if (p.items.length && !done.has(`${s}|${p.page_id}`) && (tries.get(`${s}|${p.page_id}`) || 0) < 3) queue.push({ s, p });
  }
  console.log(`queue ${queue.length}, calls so far ${calls}`);
  let taken = 0;
  async function worker() {
    while (queue.length && !stop && taken < limit) {
      const { s, p } = queue.shift(); taken++;
      const ws = path.join(DIR, 'ws', s, p.page_id); fs.mkdirSync(ws, { recursive: true });
      if (!fs.existsSync(path.join(ws, 'band5.jpg'))) await writeCrops(sharp, await image(p.image_url), ws, p.script, p.leaf);
      const items = p.items.map((it) => ({ n: it.n, at: it.at, before: it.before, after: it.after, X: it.X, Y: it.Y, band: it.band }));
      const prompt = withCrops(adjudicationPrompt({ lang: p.lang, script: p.script, bands: bandsText(p.script) }, items, IMAGE), items);
      fs.writeFileSync(path.join(ws, 'prompt.txt'), prompt);
      for (let a = (tries.get(`${s}|${p.page_id}`) || 0); a < 3; a++) {
        if (calls >= CAP) { stop = `cap ${CAP} calls`; break; }
        const b = limits.claudeBlocked({ weeklyMax: 90 }); if (b) { stop = `meter: ${b.reason}`; break; }
        calls++;
        const t0 = Date.now(), r = await opusCall(prompt, ws);
        const parsed = r.cls ? null : parseAdjudication(r.text, items.length);
        fs.appendFileSync(callsF, JSON.stringify({ source: s, page_id: p.page_id, attempt: a, at: new Date().toISOString(), ms: Date.now() - t0, cls: r.cls, model: r.model, usage: r.usage, parsed: !!parsed }) + '\n');
        if (r.cls === 'quota') { stop = 'quota reply'; break; }
        if (parsed) { fs.appendFileSync(ansF, JSON.stringify({ source: s, page_id: p.page_id, model: r.model, answers: parsed, raw: r.text.slice(0, 20000) }) + '\n'); console.log(`${s} ${p.page_id}: ${items.length} items, ${Math.round((Date.now() - t0) / 1000)}s`); break; }
        console.log(`${s} ${p.page_id}: attempt ${a} ${r.cls || 'no parse'}`);
      }
    }
  }
  await Promise.all(Array.from({ length: par }, worker));
  console.log(`calls ${calls}${stop ? `; STOPPED: ${stop}` : ''}; queue left ${queue.length}`);
}

const stage = process.argv[2];
if (stage === 'plan') for (const s of SOURCES) { if (!arg('source') || arg('source') === s) plan(s); }
else if (stage === 'run') await run();
else { console.error('stages: plan | run'); process.exit(2); }
