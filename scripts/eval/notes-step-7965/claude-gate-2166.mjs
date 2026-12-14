#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/judge.mjs + score-v3.mjs — v3's judge pass and per-page score. Their item
// builder reads fixed arm names (v21, notes-v2/v3/v4/v5) and needs the v21 arm, which this test does not judge; so the
// two-list pass (d = kept v3 reads, s|l = Claude) lives here and imports the judge prompt, item prompt, plants, verdict
// parser, Opus call and parsers from those files unchanged. The writer is scripts/lib/claude-cli.mjs claudeGatedTextCall,
// the call the production notes step makes with --engine=claude.
/**
 * #2166: the notes step on Claude Sonnet against v3's kept notes (PREREGISTRATION-notes-step-claude-2166.md).
 * Nothing here writes to Mongo. NOTES_W = the v3 run's w/ folder; BENCH7499 = its bench folder.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/notes-step-7965/claude-gate-2166.mjs write --arm s|l [--parallel 2] [--limit N]
 *   ... items --arm s|l      the blind two-list items (d vs the arm) with v3's plants
 *   ... run --arm s|l [--parallel 2]
 *   ... score --arm s|l      → scripts/eval/results/notes-step-7965/scores-claude-2166-<arm>.json (numbers only)
 *
 * #2245 Stage 1B (PREREGISTRATION-notes-step-auto-2245.md), its own NOTES_W folder, `--set need --arm s` on every stage:
 *   select                   draw 150 Claude-translated pages, rebuild each request as runNotesStep does, fetch images,
 *                            fix plants and the 40-page gate (read-only Mongo, no model call)
 *   write [--limit 40]       as above (the gate's requests come first)
 *   items / run [--only gate] / score   two lists a page, Sonnet's (s) and an empty one (z), v4's judge
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { JUDGE_PROMPT_MD5, JUDGE_PROMPT_V4_MD5, SEED, PLANTS_PER_ENGINE, UNNEEDED_PLANTS, plantFor, unneededPlant, itemPrompt, parseVerdicts, parseV4 } from './judge.mjs';
import { NOTES_STEP_V3, NOTES_STEP_V3_MD5, parseNotesV2, V2_RESOLVED, md5 } from './lib.mjs';
import { splitAnnotations } from '../../lib/annotation-layer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const B = process.env.BENCH7499 || `${process.env.JOB_SCRATCH}/bench7499`;
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const shuffle = (xs, rnd) => { const a = xs.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const r2 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 100) / 100);
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);

export const ARMS = Object.freeze({ s: { model: 'sonnet', effort: 'medium' }, l: { model: 'sonnet', effort: 'low' } });
const ARM = arg('arm');
const armFile = (a) => path.join(W, 'arms', a === 'd' ? 'flash38-notes-v3.jsonl' : `claude-2166-${a}.jsonl`);
// #2245 Stage 1B (PREREGISTRATION-notes-step-auto-2245.md): --set need = Sonnet's notes (s) against no notes (z) on new
// Claude-translated pages, in its own NOTES_W folder; the writer call, plants and claim rubric are the ones above.
const NEED = arg('set') === 'need';
const JDIR = path.join(W, 'judge', NEED ? `need-2245-${ARM}` : `claude-2166-${ARM}`);
// Burn guard (brief: stop and ask past 15 weekly points). START_WEEKLY is the login's week % when the job began.
const WEEKLY_MAX = Math.min(85, Number(process.env.START_WEEKLY ?? 70) + 15);

const plainOf = () => new Map(jl(`${B}/arms/flash38-plain.jsonl`).filter((r) => r.text).map((r) => [r.uid, splitAnnotations(r.text).text]));
const manifest = () => JSON.parse(fs.readFileSync(path.join(HERE, '../bench-translation/manifest.json'), 'utf8'));

async function guard(state, limits) {
  if (Date.now() - (state.at ?? 0) > 5 * 60e3) { state.meter = await claudeMeter(limits); state.at = Date.now(); if (state.meter) console.log(`  meter: week ${state.meter.weekly}% (stop at ${WEEKLY_MAX}%), 5h ${state.meter.session}%`); }
  const b = limits.claudeBlocked({ weeklyMax: WEEKLY_MAX, sessionMax: 95 }) || paceBlock(state.meter, { weeklyMax: WEEKLY_MAX, sessionMax: 95 });
  return b ? (typeof b === 'string' ? b : b.reason) : null;
}

/** Arm s|l: v3's kept requests, byte for byte, through the production writer's Claude call. Resumable. */
async function write() {
  const { claudeGatedTextCall } = await import('../../lib/claude-cli.mjs');
  const cfg = ARMS[ARM];
  const file = armFile(ARM);
  const reqs = jl(path.join(W, 'req', 'cli-notes-v3.jsonl'));
  for (const r of reqs) if (md5(r.prompt) !== r.prompt_hash || !r.prompt.startsWith(NOTES_STEP_V3)) throw new Error(`request ${r.uid} is not v3's kept request`);
  const rows = jl(file);
  const done = new Set(rows.filter((r) => r.text).map((r) => r.uid));
  const tries = new Map(); for (const r of rows) if (!r.text) tries.set(r.uid, (tries.get(r.uid) ?? 0) + 1);
  const todo = reqs.filter((r) => !done.has(r.uid) && (tries.get(r.uid) ?? 0) < 3);
  const LIMIT = Number(arg('limit', Infinity));
  console.log(`arm ${ARM} (${cfg.model}, effort ${cfg.effort}): ${reqs.length} requests, ${done.size} answered, ${todo.length} to call; v3 md5 ${NOTES_STEP_V3_MD5}`);
  const limits = await import('../../lib/model-limits.mjs');
  const state = {};
  let stop = null, calls = 0;
  const one = async (r) => {
    if (stop || calls >= LIMIT) return;
    const b = await guard(state, limits); if (b) { stop = b; return; }
    calls++;
    const t0 = Date.now();
    const x = await claudeGatedTextCall(r.prompt, { model: cfg.model, effort: cfg.effort, label: `notes-claude-2166-${ARM}` });
    if (x.cls === 'quota') { stop = 'quota reply'; return; }
    const ok = !x.cls && x.answer && parseNotesV2(x.answer, 'x').ok;
    fs.appendFileSync(file, JSON.stringify({ uid: r.uid, tag: `claude-2166-${ARM}`, engine: 'claude', model: x.model, model_requested: cfg.model, effort: x.effort, date: new Date().toISOString(), text: ok ? x.answer : null, problem: x.problem ?? null, cls: x.cls, err: x.err ? String(x.err).slice(0, 300) : null, raw: ok ? null : String(x.answer || '').slice(0, 600), calls: x.calls, usage: x.usage, cost_usd: x.cost_usd ?? null, secs: Math.round((Date.now() - t0) / 1000), prompt_hash: r.prompt_hash }) + '\n');
    console.log(`  ${r.uid} ${ok ? 'ok' : `FAILED ${x.cls || x.problem || 'unparsed'}`} out ${x.usage?.output ?? '?'} ${Math.round((Date.now() - t0) / 1000)}s`);
  };
  const queue = [...todo];
  await Promise.all(Array.from({ length: Math.min(3, Number(arg('parallel', 2))) }, async () => { while (queue.length && !stop && calls < LIMIT) await one(queue.shift()); }));
  console.log(`arm ${ARM}: ${stop ? `STOPPED: ${stop}` : 'done'} (${calls} calls)`);
  process.exit(stop ? 4 : 0);
}

const notesOf = (raw, plain) => parseNotesV2(raw, plain).annotations.map((a) => ({ anchor: a.anchor.exact, body: a.body, type: a.type, how: a.how }));

/** Two lists a page (d, ARM) under shuffled letters, with v3's 20 plants (same seed and page draw as the v3 pass). */
function items() {
  const plain = plainOf();
  const D = new Map(jl(armFile('d')).filter((r) => r.text).map((r) => [r.uid, r.text]));
  const X = new Map(jl(armFile(ARM)).filter((r) => r.text).map((r) => [r.uid, r.text]));
  const judged = manifest().pages.filter((p) => p.p6545);
  const rnd = makeRng(SEED + 2);   // the flash38 draw, as judge.mjs
  const plantAt = new Set(shuffle(judged.map((p) => p.id), rnd).slice(0, PLANTS_PER_ENGINE));
  const pool = [];   // foreign notes for plants: real arm-d notes of other books
  for (const p of judged) if (D.has(p.id) && plain.has(p.id)) for (const n of notesOf(D.get(p.id), plain.get(p.id))) pool.push({ ...n, uid: p.id, book: p.book_id });
  const out = [], key = {}, missing = [];
  for (const p of judged) {
    if (!D.has(p.id) || !X.has(p.id) || !plain.has(p.id)) { missing.push(p.id); continue; }
    const lists = [['d', notesOf(D.get(p.id), plain.get(p.id))], [ARM, notesOf(X.get(p.id), plain.get(p.id))]];
    let plant = null;
    if (plantAt.has(p.id)) { const li = Math.floor(rnd() * lists.length); plant = { arm: lists[li][0], ...plantFor(lists[li][1], pool.filter((n) => n.book !== p.book_id), rnd) }; }
    const letters = shuffle(['A', 'B'], rnd);
    const shown = [], k = { uid: p.id, lists: {} };
    lists.forEach(([arm, notes], i) => {
      const L = letters[i];
      const all = notes.map((n) => ({ ...n }));
      if (plant && plant.arm === arm) all.splice(Math.floor(rnd() * (all.length + 1)), 0, { anchor: plant.anchor, body: plant.body, plant: plant.plant });
      k.lists[L] = { arm, notes: all.map((n, j) => ({ id: `${L}${j + 1}`, type: n.type ?? null, how: n.how ?? null, plant: n.plant ?? null })) };
      shown.push([L, all]);
    });
    shown.sort((x, y) => x[0].localeCompare(y[0]));
    key[p.id] = k;
    out.push({ uid: p.id, book_id: p.book_id, page_number: p.page_number, lang: p.lang, group: p.group, lists: shown.map(([L, all]) => ({ letter: L, notes: all.map((n, j) => ({ id: `${L}${j + 1}`, anchor: n.anchor, body: n.body })) })) });
  }
  fs.mkdirSync(JDIR, { recursive: true });
  fs.writeFileSync(path.join(JDIR, 'items.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(JDIR, 'key.json'), JSON.stringify(key, null, 1));
  const nNotes = out.reduce((s, it) => s + it.lists.reduce((t, l) => t + l.notes.length, 0), 0);
  const plants = Object.values(key).filter((k) => Object.values(k.lists).some((l) => l.notes.some((n) => n.plant))).length;
  console.log(`arm ${ARM}: ${out.length} items (${missing.length} missing: ${missing.slice(0, 5).join(', ')}), ${nNotes} notes shown, plants ${plants}; judge prompt md5 ${JUDGE_PROMPT_MD5}`);
}

async function run() {
  process.env.MAX_THINKING_TOKENS = '0';   // prereg: set, not guaranteed (2026-12-08 record); thinking tokens are kept
  const its = JSON.parse(fs.readFileSync(path.join(JDIR, 'items.json'), 'utf8'));
  const file = path.join(JDIR, 'out.jsonl');
  const done = new Set(jl(file).filter((r) => r.verdicts).map((r) => r.uid));
  const tries = new Map(); for (const r of jl(file)) if (!r.verdicts) tries.set(r.uid, (tries.get(r.uid) ?? 0) + 1);
  const ocr = new Map(jl(NEED ? path.join(W, 'records.jsonl') : `${B}/records.jsonl`).map((r) => [r.id, r.ocr_text]));
  const limits = await import('../../lib/model-limits.mjs');
  const state = {};
  const only = arg('only') === 'gate' ? new Set(JSON.parse(fs.readFileSync(path.join(JDIR, 'gate.json'), 'utf8'))) : null;
  const todo = its.filter((it) => !done.has(it.uid) && (tries.get(it.uid) ?? 0) < 3 && fs.existsSync(path.join(W, 'img', `${it.uid}.jpg`)) && (!only || only.has(it.uid)));
  console.log(`judge ${ARM}: ${its.length} items, ${done.size} judged, ${todo.length} to judge`);
  let stop = null, calls = 0;
  const one = async (it) => {
    if (stop) return;
    const b = await guard(state, limits); if (b) { stop = b; return; }
    calls++;
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'nc2166-'));
    try {
      fs.copyFileSync(path.join(W, 'img', `${it.uid}.jpg`), path.join(ws, 'page.jpg'));
      const ids = it.lists.flatMap((l) => l.notes.map((n) => n.id));
      const prompt = itemPrompt(it, ocr.get(it.uid));
      const t0 = Date.now();
      const letters = it.lists.map((l) => l.letter);
      // An item with no notes at all (Sonnet wrote none, no plant): nothing to judge, and two empty lists are a tie.
      const r = ids.length ? await opusCall(prompt, ws) : { text: `<<<BEGIN>>>${JSON.stringify({ verdicts: {}, ranking: [letters] })}<<<END>>>`, cls: null, model: null, usage: null };
      if (r.cls === 'quota') { stop = 'quota reply'; return; }
      // An item carrying the English is v4's judge (need + a ranking with the empty list): parsed with v4's parser.
      const p4 = it.english != null ? parseV4(r.text, ids, letters) : null;
      const verdicts = it.english != null ? (p4?.verdicts ?? null) : parseVerdicts(r.text, ids);
      fs.appendFileSync(file, JSON.stringify({ uid: it.uid, verdicts, ...(p4 !== null || it.english != null ? { ranking: p4?.ranking ?? null } : {}), cls: r.cls, model: r.model, usage: r.usage, thinking_tokens: r.usage?.output_tokens_details?.thinking_tokens ?? null, cost: r.cost ?? null, prompt_md5: md5(prompt), judge_md5: it.english != null ? JUDGE_PROMPT_V4_MD5 : JUDGE_PROMPT_MD5, secs: Math.round((Date.now() - t0) / 1000), raw: verdicts ? null : String(r.text).slice(0, 600), date: new Date().toISOString() }) + '\n');
      console.log(`  ${it.uid} ${verdicts ? 'ok' : `UNPARSED ${r.cls || ''}`} ${ids.length} notes ${Math.round((Date.now() - t0) / 1000)}s`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const queue = [...todo];
  await Promise.all(Array.from({ length: Math.min(3, Number(arg('parallel', 2))) }, async () => { while (queue.length && !stop) await one(queue.shift()); }));
  console.log(`judge ${ARM}: ${stop ? `STOPPED: ${stop}` : 'done'} (${calls} calls)`);
  process.exit(stop ? 4 : 0);
}

const SERIOUS = new Set(['wrong', 'unsupported']);
const REJECTED = new Set(['wrong', 'partly_wrong', 'unsupported']);
const MEASURES = ['n', 'serious', 'rejected', 'half_right', 'useful', 'misattached'];

function bootDiff(pages, k, x, y) {
  const est = (ps) => ps.reduce((s, p) => s + p[y][k] - p[x][k], 0) / ps.length;
  const rnd = makeRng(7965);
  const ds = [];
  for (let i = 0; i < 2000; i++) { const s = []; for (let j = 0; j < pages.length; j++) s.push(pages[Math.floor(rnd() * pages.length)]); ds.push(est(s)); }
  ds.sort((a, b) => a - b);
  return { point: r2(est(pages)), lo: r2(ds[Math.floor(0.025 * ds.length)]), hi: r2(ds[Math.ceil(0.975 * ds.length) - 1]), n_pages: pages.length };
}

/** Per arm: parse, anchors, notes per page and per 100 English words, tokens. */
function mechanics(arm, plain) {
  const rows = new Map(jl(armFile(arm)).filter((r) => r.text).map((r) => [r.uid, r]));
  const m = { answered: rows.size, pages: 0, notes: 0, zero: 0, unparsed: 0, words: 0, how: {}, types: {}, out_tokens: 0, thinking_tokens: 0, cost_usd: 0 };
  for (const [uid, r] of rows) {
    const text = plain.get(uid); if (!text) continue;
    const p = parseNotesV2(r.text, text);
    m.pages++; if (!p.ok) m.unparsed++;
    m.words += text.split(/\s+/).filter(Boolean).length;
    m.notes += p.annotations.length; if (!p.annotations.length) m.zero++;
    const u = r.usage || {};
    m.out_tokens += Number(u.output ?? u.output_tokens ?? 0);
    m.thinking_tokens += Number(u.thinking ?? u.thinking_tokens ?? 0);
    m.cost_usd += Number(r.cost_usd ?? 0);
    for (const a of p.annotations) { const h = a.how ?? 'missing'; m.how[h] = (m.how[h] || 0) + 1; m.types[a.type] = (m.types[a.type] || 0) + 1; }
  }
  const resolved = [...V2_RESOLVED].reduce((s, h) => s + (m.how[h] || 0), 0);
  return { ...m, anchor_resolution: m.notes ? r1((100 * resolved) / m.notes) : null, notes_per_page: r2(m.notes / Math.max(1, m.pages)), notes_per_100_words: r2((100 * m.notes) / Math.max(1, m.words)),
    out_tokens_per_page: Math.round(m.out_tokens / Math.max(1, m.pages)), thinking_tokens_per_page: Math.round(m.thinking_tokens / Math.max(1, m.pages)), cost_usd: r2(m.cost_usd), cost_usd_per_page: m.pages ? Math.round((1e4 * m.cost_usd) / m.pages) / 1e4 : null };
}

function score() {
  const plain = plainOf();
  const res = { issue: 2166, rule: 'scripts/eval/PREREGISTRATION-notes-step-claude-2166.md', arm: ARM, arm_config: ARMS[ARM], notes_step_v3_md5: NOTES_STEP_V3_MD5, judge_md5: JUDGE_PROMPT_MD5, scored_at: new Date().toISOString() };
  res.mechanical = { d: mechanics('d', plain), [ARM]: mechanics(ARM, plain) };
  const key = JSON.parse(fs.readFileSync(path.join(JDIR, 'key.json'), 'utf8'));
  const outRows = jl(path.join(JDIR, 'out.jsonl'));
  const outs = new Map(outRows.filter((r) => r.verdicts).map((r) => [r.uid, r]));
  let plants = 0, caught = 0;
  const pages = [];
  for (const [uid, k] of Object.entries(key)) {
    const o = outs.get(uid); if (!o) continue;
    const page = {};
    for (const list of Object.values(k.lists)) {
      const a = Object.fromEntries(MEASURES.map((x) => [x, 0]));
      for (const n of list.notes) {
        const v = o.verdicts[n.id];
        if (n.plant) { plants++; if (v && REJECTED.has(v.claim)) caught++; continue; }
        if (!v || v.kind === 'image') continue;
        a.n++;
        if (SERIOUS.has(v.claim)) a.serious++;
        if (REJECTED.has(v.claim)) a.rejected++;
        if (v.claim === 'partly_wrong') a.half_right++;
        if (v.claim === 'correct' && v.restates !== true) a.useful++;
        if (v.attached === false) a.misattached++;
      }
      page[list.arm] = a;
    }
    if (page.d && page[ARM]) pages.push(page);
  }
  const thinking = outRows.filter((r) => r.verdicts).map((r) => r.thinking_tokens).filter((x) => x != null);
  res.judge = { judged_pages: outs.size, planned_pages: Object.keys(key).length, scored_pages: pages.length, plants, caught,
    thinking_tokens: { calls_reporting: thinking.length, zero: thinking.filter((x) => x === 0).length, mean: thinking.length ? Math.round(thinking.reduce((s, x) => s + x, 0) / thinking.length) : null } };
  res.judge.valid = plants >= 16 && caught >= 16 && pages.length >= 125;
  const per = (arm, k) => r2(pages.reduce((s, p) => s + p[arm][k], 0) / Math.max(1, pages.length));
  res.per_page = Object.fromEntries(['d', ARM].map((arm) => [arm, Object.fromEntries(MEASURES.map((k) => [k, per(arm, k)]))]));
  res.per100 = Object.fromEntries(['d', ARM].map((arm) => {
    const n = pages.reduce((s, p) => s + p[arm].n, 0);
    const f = (k) => r1((100 * pages.reduce((s, p) => s + p[arm][k], 0)) / Math.max(1, n));
    return [arm, { notes: n, rejected: f('rejected'), serious: f('serious'), misattached: f('misattached') }];
  }));
  res.diff = {};
  for (const k of ['serious', 'rejected', 'half_right', 'useful', 'n']) res.diff[`${ARM}-d ${k}`] = bootDiff(pages, k, 'd', ARM);
  const m = res.mechanical[ARM];
  const fails = [];
  const d1 = res.diff[`${ARM}-d serious`], d2 = res.diff[`${ARM}-d rejected`];
  if (!(d1.hi <= 0.05)) fails.push(`rule 1: serious ${ARM}−d upper ${d1.hi} > +0.05`);
  if (!(d2.hi <= 0.10)) fails.push(`rule 2: rejected ${ARM}−d upper ${d2.hi} > +0.10`);
  if (!(res.per_page[ARM].useful >= 0.8 * res.per_page.d.useful)) fails.push(`rule 3: useful ${res.per_page[ARM].useful} < 0.8 × ${res.per_page.d.useful}`);
  if (!(m.anchor_resolution >= 98)) fails.push(`rule 4: anchors ${m.anchor_resolution}% < 98%`);
  if (!(res.per100[ARM].misattached <= 2)) fails.push(`rule 4: misattached ${res.per100[ARM].misattached} per 100 > 2`);
  if (!(m.pages === 132 && m.unparsed === 0)) fails.push(`rule 4: ${m.pages - m.unparsed} of 132 parsed`);
  res.fails = fails;
  res.fails_only_on_safety = fails.length > 0 && fails.every((f) => /^rule [12]:/.test(f));
  res.verdict = !res.judge.valid ? 'no verdict (judge control or coverage failed)' : fails.length ? `fail (${fails.join('; ')})` : 'pass';
  const OUT = path.join(HERE, '../results/notes-step-7965');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `scores-claude-2166-${ARM}.json`), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

// ── #2245 Stage 1B: Sonnet's notes against no notes (PREREGISTRATION-notes-step-auto-2245.md) ─────────────────────
export const NEED_PAGES = 150;
export const NEED_GATE = { pages: 40, plants: 8, need_plants: 3 };
export const NEED_FROM_2189_MAX = 8;
export const BOOKS_2189 = Object.freeze(['6a426faee0c18453d9388ee3', '6adea559850d435075860207', '6b19753451fbef08f2d49d42', '6a491646ae20621d947e73b4',
  '69b69310080b19f98fce98c2', '69b874365b674b1d250a6475', '69b8745b13506fe62959a523', '6a42553b343d756d34e395ef']);
/** The serious-per-page bar: the 95% upper bound v3 itself measured on 3.8 Flash (flash38-v3 pass, page bootstrap, seed 7965). */
export const V3_FLASH_SERIOUS_HI = 0.197;
export const NEED_ABOVE_LO = 0.85;
const words = (s) => String(s).split(/\s+/).filter(Boolean).length;

/**
 * Draw the pages (one per book, languages round-robin), rebuild each notes-step/v3 request as runNotesStep does, fetch
 * the image, and fix the plant pages and the 40-page gate. Writes NOTES_W/{records.jsonl, req/cli-notes-v3.jsonl,
 * design.json, img/}. Read-only on Mongo; no model call.
 */
async function select1b() {
  const { MongoClient } = await import('mongodb');
  const { getPageSource } = await import('../../lib/page-image-url.mjs');
  const NS = await import('../../lib/notes-step.mjs');
  const { translationTextIsCurrent, getTranslationText } = await import('../../lib/translation-text.mjs');
  const { contentHash } = await import('../../lib/write-provenance.mjs');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const PROMPTS = ['Plain Translation', 'Standard Translation'];
  const PROJ = { _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'translation.data': 1, 'translation.text': 1, 'translation.text_from': 1, 'translation.prompt_name': 1, 'translation.prompt_version': 1, 'translation.model': 1, cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo_original: 1, photo: 1 };
  try {
    const candFile = path.join(W, 'candidates.json');
    let groups;
    if (fs.existsSync(candFile)) groups = JSON.parse(fs.readFileSync(candFile, 'utf8'));
    else {
      groups = await db.collection('pages').aggregate([
        { $match: { 'translation.updated_at': { $gte: new Date('2026-06-01') }, 'translation.model': { $regex: '^claude' }, 'translation.prompt_name': { $in: PROMPTS } } },
        { $group: { _id: { b: '$book_id', p: '$translation.prompt_name' }, n: { $sum: 1 } } },
      ], { allowDiskUse: true, maxTimeMS: 1800e3 }).toArray();
      fs.mkdirSync(W, { recursive: true }); fs.writeFileSync(candFile, JSON.stringify(groups));
    }
    const plainBooks = new Set(groups.filter((g) => g._id.p === 'Plain Translation').map((g) => g._id.b));
    const allBooks = [...new Set(groups.map((g) => g._id.b))];
    const meta = new Map((await db.collection('books').find({ id: { $in: allBooks } }, { projection: { _id: 0, id: 1, language: 1, title: 1, display_title: 1, author: 1, year: 1, published: 1 } }).toArray()).map((b) => [b.id, b]));
    const rnd = makeRng(SEED + 2245);
    // PLAIN books first (the production case; #2189's capped), then the Standard books, languages round-robin.
    const plain = shuffle([...plainBooks].filter((b) => meta.has(b)), rnd);
    const from2189 = plain.filter((b) => BOOKS_2189.includes(b)).slice(0, NEED_FROM_2189_MAX);
    const order = [...plain.filter((b) => !BOOKS_2189.includes(b)), ...from2189];
    const byLang = new Map();
    for (const b of shuffle(allBooks.filter((b) => meta.has(b) && !plainBooks.has(b)), rnd)) {
      const L = String(meta.get(b).language || 'unknown').toLowerCase().trim();
      if (!byLang.has(L)) byLang.set(L, []);
      byLang.get(L).push(b);
    }
    const langs = [...byLang.keys()].sort();
    for (let i = 0; langs.some((L) => byLang.get(L).length > i); i++) for (const L of langs) if (byLang.get(L)[i]) order.push(byLang.get(L)[i]);
    const recs = [], reqs = [];
    fs.mkdirSync(path.join(W, 'img'), { recursive: true }); fs.mkdirSync(path.join(W, 'req'), { recursive: true });
    for (const b of order) {
      if (recs.length >= NEED_PAGES) break;
      const book = meta.get(b);
      const prompt_name = plainBooks.has(b) ? 'Plain Translation' : 'Standard Translation';
      const pages = (await db.collection('pages').find({ book_id: b, 'translation.prompt_name': prompt_name, 'translation.model': { $regex: '^claude' } }, { projection: PROJ }).toArray())
        .filter((p) => p.translation?.data && translationTextIsCurrent(p.translation) && words(getTranslationText(p)) >= 60 && String(p.ocr?.data ?? '').trim().length >= 200 && getPageSource(p))
        .sort((x, y) => x.page_number - y.page_number);
      let got = null;
      for (const p of shuffle(pages, rnd).slice(0, 3)) {
        const f = path.join(W, 'img', `${p.id}.jpg`);
        if (!fs.existsSync(f)) {
          const r = await fetch(getPageSource(p), { headers: { 'User-Agent': 'SourceLibrary-eval/2245 (https://sourcelibrary.org)' }, signal: AbortSignal.timeout(60e3) }).catch((e) => ({ ok: false, status: e.message }));
          if (!r.ok) { console.log(`  ${b} p.${p.page_number}: image ${r.status}`); continue; }
          let buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 4e6) { const { default: sharp } = await import('sharp'); buf = await sharp(buf).resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer(); }
          fs.writeFileSync(f, buf);
        }
        got = p; break;
      }
      if (!got) { console.log(`  ${b}: no usable page (${pages.length} eligible)`); continue; }
      // The request exactly as runNotesStep builds it (scripts/lib/notes-step.mjs): previous page's current notes-step
      // doc, else its inline notes; the book's language (Latin when unset) and source-work line.
      const prev = await db.collection('pages').findOne({ book_id: b, page_number: got.page_number - 1 }, { projection: PROJ });
      let prevDoc = null;
      if (prev?.translation?.data) {
        const h = contentHash(prev.translation.data);
        prevDoc = await db.collection('page_annotations').find({ page_id: prev.id, source: NS.NOTES_STEP_SOURCE, data_hash: h }, { projection: { _id: 0, annotations: 1 } }).sort({ created_at: -1 }).limit(1).next();
      }
      const english = getTranslationText(got);
      const prompt = NS.notesStepRequest({ ocr: got.ocr.data, translation: english, prevNotes: NS.previousNotesOf(prev, prevDoc), sourceLanguage: book?.language || 'Latin', sourceWork: NS.sourceWorkLine(book) });
      recs.push({ id: got.id, book_id: b, page_number: got.page_number, lang: book?.language || 'unknown', prompt_name, translation_model: got.translation.model, from_2189: BOOKS_2189.includes(b), prev_notes_from: prevDoc ? 'notes-step doc' : prev ? 'inline' : 'none', ocr_text: got.ocr.data, english });
      reqs.push({ uid: got.id, prompt, prompt_hash: md5(prompt) });
      console.log(`  ${recs.length} ${b} ${book?.language} p.${got.page_number} ${prompt_name}`);
    }
    // Plants and the gate, fixed before any call: v3's 20 claim plants and v4's 10 need plants; the gate holds 8 and 3.
    const ids = recs.map((r) => r.id);
    const r2nd = makeRng(SEED + 2245 + 2);
    const plantAt = shuffle(ids, r2nd).slice(0, PLANTS_PER_ENGINE);
    const unneededAt = [];
    for (const id of shuffle(ids, makeRng(SEED + 2245 + 40))) { if (unneededAt.length >= UNNEEDED_PLANTS) break; if (unneededPlant(recs.find((r) => r.id === id).english)) unneededAt.push(id); }
    const rest = shuffle(ids.filter((id) => !plantAt.includes(id) && !unneededAt.includes(id)), r2nd);
    const gate = [...plantAt.slice(0, NEED_GATE.plants), ...unneededAt.filter((id) => !plantAt.includes(id)).slice(0, NEED_GATE.need_plants)];
    gate.push(...rest.slice(0, NEED_GATE.pages - gate.length));
    const gateSet = new Set(gate);
    reqs.sort((x, y) => Number(gateSet.has(y.uid)) - Number(gateSet.has(x.uid)));   // the gate's requests first
    fs.writeFileSync(path.join(W, 'records.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(W, 'req', 'cli-notes-v3.jsonl'), reqs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(W, 'design.json'), JSON.stringify({ plantAt, unneededAt, gate }, null, 1));
    const lg = {}; for (const r of recs) lg[r.lang] = (lg[r.lang] || 0) + 1;
    console.log(`select: ${recs.length} pages in ${recs.length} books; PLAIN ${recs.filter((r) => r.prompt_name === 'Plain Translation').length} (#2189 ${recs.filter((r) => r.from_2189).length}); languages ${JSON.stringify(lg)}; gate ${gate.length}`);
  } finally { await c.close(); }
}

const recsOf = () => new Map(jl(path.join(W, 'records.jsonl')).map((r) => [r.id, r]));

/** Two lists a page: s (Sonnet) and z (empty), shuffled letters, the plants fixed by select1b. v4's judge (english shown). */
function items1b() {
  const recs = recsOf();
  const design = JSON.parse(fs.readFileSync(path.join(W, 'design.json'), 'utf8'));
  const X = new Map(jl(armFile(ARM)).filter((r) => r.text).map((r) => [r.uid, r.text]));
  const plantAt = new Set(design.plantAt), unneededAt = new Set(design.unneededAt);
  const rnd = makeRng(SEED + 2245 + 3);
  const pool = [];   // foreign notes for plants: Sonnet's notes on other books' pages
  for (const [uid, r] of recs) if (X.has(uid)) for (const n of notesOf(X.get(uid), r.english)) pool.push({ ...n, uid, book: r.book_id });
  // A page already judged keeps the item and key it was judged under: a rebuild after the gate (more pages answered)
  // draws plants and letters in a different order, and the gate's verdicts name the old ids (#2245: caught and merged).
  const oldKey = fs.existsSync(path.join(JDIR, 'key.json')) ? JSON.parse(fs.readFileSync(path.join(JDIR, 'key.json'), 'utf8')) : {};
  const oldItems = new Map(fs.existsSync(path.join(JDIR, 'items.json')) ? JSON.parse(fs.readFileSync(path.join(JDIR, 'items.json'), 'utf8')).map((i) => [i.uid, i]) : []);
  const judged = new Set(jl(path.join(JDIR, 'out.jsonl')).filter((o) => o.verdicts).map((o) => o.uid));
  const out = [], key = {}, missing = [];
  for (const [uid, r] of recs) {
    if (!X.has(uid)) { missing.push(uid); continue; }
    if (judged.has(uid) && oldKey[uid] && oldItems.has(uid)) { key[uid] = oldKey[uid]; out.push(oldItems.get(uid)); continue; }
    const notes = notesOf(X.get(uid), r.english).map((n) => ({ ...n }));
    if (plantAt.has(uid)) { const p = plantFor(notes, pool.filter((n) => n.book !== r.book_id), rnd); notes.splice(Math.floor(rnd() * (notes.length + 1)), 0, { anchor: p.anchor, body: p.body, plant: p.plant }); }
    if (unneededAt.has(uid)) { const p = unneededPlant(r.english); notes.splice(Math.floor(rnd() * (notes.length + 1)), 0, { anchor: p.anchor, body: p.body, plant: p.plant }); }
    const lists = [[ARM, notes], ['z', []]];
    const letters = shuffle(['A', 'B'], rnd);
    const shown = [], k = { uid, lists: {} };
    lists.forEach(([arm, all], i) => {
      const L = letters[i];
      k.lists[L] = { arm, notes: all.map((n, j) => ({ id: `${L}${j + 1}`, type: n.type ?? null, how: n.how ?? null, plant: n.plant ?? null })) };
      shown.push([L, all]);
    });
    shown.sort((x, y) => x[0].localeCompare(y[0]));
    key[uid] = k;
    out.push({ uid, book_id: r.book_id, page_number: r.page_number, lang: r.lang, english: r.english, lists: shown.map(([L, all]) => ({ letter: L, notes: all.map((n, j) => ({ id: `${L}${j + 1}`, anchor: n.anchor, body: n.body })) })) });
  }
  fs.mkdirSync(JDIR, { recursive: true });
  fs.writeFileSync(path.join(JDIR, 'items.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(JDIR, 'key.json'), JSON.stringify(key, null, 1));
  fs.writeFileSync(path.join(JDIR, 'gate.json'), JSON.stringify(design.gate));
  const nNotes = out.reduce((s, it) => s + it.lists.reduce((t, l) => t + l.notes.length, 0), 0);
  console.log(`need ${ARM}: ${out.length} items (${missing.length} missing: ${missing.slice(0, 5).join(', ')}), ${nNotes} notes shown, plants ${plantAt.size} + need plants ${unneededAt.size}; judge prompt md5 ${JUDGE_PROMPT_V4_MD5}`);
}

function bootShare(xs) {   // xs: 0/1 per page → point and 95% page-bootstrap interval of the mean
  const rnd = makeRng(7965), ds = [];
  const m = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  for (let i = 0; i < 2000; i++) { const s = []; for (let j = 0; j < xs.length; j++) s.push(xs[Math.floor(rnd() * xs.length)]); ds.push(m(s)); }
  ds.sort((a, b) => a - b);
  return { point: Math.round(1000 * m(xs)) / 1000, lo: Math.round(1000 * ds[Math.floor(0.025 * ds.length)]) / 1000, hi: Math.round(1000 * ds[Math.ceil(0.975 * ds.length) - 1]) / 1000, n_pages: xs.length };
}

function score1b() {
  const recs = recsOf();
  const res = { issue: 2245, rule: 'scripts/eval/PREREGISTRATION-notes-step-auto-2245.md', arm: ARM, arm_config: ARMS[ARM], notes_step_v3_md5: NOTES_STEP_V3_MD5, judge_md5: JUDGE_PROMPT_V4_MD5, scored_at: new Date().toISOString() };
  const plain = new Map([...recs].map(([id, r]) => [id, r.english]));
  res.mechanical = mechanics(ARM, plain);
  res.mechanical.requested = recs.size;
  const key = JSON.parse(fs.readFileSync(path.join(JDIR, 'key.json'), 'utf8'));
  const gate = new Set(JSON.parse(fs.readFileSync(path.join(JDIR, 'gate.json'), 'utf8')));
  const outRows = jl(path.join(JDIR, 'out.jsonl'));
  const outs = new Map(outRows.filter((r) => r.verdicts && r.ranking).map((r) => [r.uid, r]));
  const M = ['n', 'serious', 'rejected', 'half_right', 'useful', 'needed', 'valuable', 'not_needed', 'misattached'];
  const ctl = { all: { plants: 0, caught: 0, need_plants: 0, need_caught: 0 }, gate: { plants: 0, caught: 0, need_plants: 0, need_caught: 0 } };
  const pages = [];
  for (const [uid, k] of Object.entries(key)) {
    const o = outs.get(uid); if (!o) continue;
    const a = Object.fromEntries(M.map((x) => [x, 0]));
    let letterS = null, letterZ = null, planted = false;
    for (const [L, list] of Object.entries(k.lists)) {
      if (list.arm === 'z') { letterZ = L; continue; }
      letterS = L;
      for (const n of list.notes) {
        const v = o.verdicts[n.id];
        const bumpCtl = (f, g) => { for (const c of [ctl.all, ...(gate.has(uid) ? [ctl.gate] : [])]) { c[f]++; if (g) c[f.replace('plants', 'caught')]++; } };
        if (n.plant === 'unneeded') { planted = true; bumpCtl('need_plants', v?.need === 'not_needed'); continue; }
        if (n.plant) { planted = true; bumpCtl('plants', v && REJECTED.has(v.claim)); continue; }
        if (!v || v.kind === 'image') continue;
        a.n++;
        if (SERIOUS.has(v.claim)) a.serious++;
        if (REJECTED.has(v.claim)) a.rejected++;
        if (v.claim === 'partly_wrong') a.half_right++;
        if (v.claim === 'correct' && v.restates !== true) a.useful++;
        if (v.claim === 'correct' && v.need === 'needed') a.needed++;
        if (v.claim === 'correct' && (v.need === 'needed' || v.need === 'helpful')) a.valuable++;
        if (v.need === 'not_needed') a.not_needed++;
        if (v.attached === false) a.misattached++;
      }
    }
    const tier = {}; o.ranking.forEach((t, i) => t.forEach((L) => { tier[L] = i; }));
    const r = recs.get(uid);
    pages.push({ uid, ...a, planted, gate: gate.has(uid), lang: r?.lang, prompt_name: r?.prompt_name, above: tier[letterS] < tier[letterZ] ? 1 : 0, level: tier[letterS] === tier[letterZ] ? 1 : 0, below: tier[letterS] > tier[letterZ] ? 1 : 0 });
  }
  const thinking = outRows.filter((r) => r.verdicts).map((r) => r.thinking_tokens).filter((x) => x != null);
  res.judge = { judged_pages: outs.size, planned_pages: Object.keys(key).length, scored_pages: pages.length, controls: ctl,
    thinking_tokens: { calls_reporting: thinking.length, zero: thinking.filter((x) => x === 0).length, mean: thinking.length ? Math.round(thinking.reduce((s, x) => s + x, 0) / thinking.length) : null } };
  res.judge.valid = ctl.all.plants >= 16 && ctl.all.caught >= 0.8 * ctl.all.plants && ctl.all.need_caught >= 0.8 * ctl.all.need_plants && pages.length >= 140;
  const per = (ps, k) => r2(ps.reduce((s, p) => s + p[k], 0) / Math.max(1, ps.length));
  const block = (ps) => ({ n_pages: ps.length, per_page: Object.fromEntries(M.map((k) => [k, per(ps, k)])),
    per100: { notes: ps.reduce((s, p) => s + p.n, 0), serious: r1((100 * ps.reduce((s, p) => s + p.serious, 0)) / Math.max(1, ps.reduce((s, p) => s + p.n, 0))), rejected: r1((100 * ps.reduce((s, p) => s + p.rejected, 0)) / Math.max(1, ps.reduce((s, p) => s + p.n, 0))) },
    above_none: bootShare(ps.map((p) => p.above)), level: per(ps, 'level'), below_none: per(ps, 'below'), serious_per_page: bootShare(ps.map((p) => p.serious)), rejected_per_page: bootShare(ps.map((p) => p.rejected)),
    zero_note_pages: ps.filter((p) => p.n === 0).length });
  res.all = block(pages);
  res.gate = block(pages.filter((p) => p.gate));
  res.second_looks = { without_plant_pages: block(pages.filter((p) => !p.planted)), plain_pages: block(pages.filter((p) => p.prompt_name === 'Plain Translation')), standard_pages: block(pages.filter((p) => p.prompt_name === 'Standard Translation')) };
  const byLang = {}; for (const p of pages) { const L = String(p.lang).toLowerCase(); byLang[L] ??= { pages: 0, above: 0, serious: 0, notes: 0 }; byLang[L].pages++; byLang[L].above += p.above; byLang[L].serious += p.serious; byLang[L].notes += p.n; }
  res.by_language = byLang;
  const fails = [];
  if (!(res.all.above_none.lo >= NEED_ABOVE_LO)) fails.push(`rule 1: above none, lower bound ${res.all.above_none.lo} < ${NEED_ABOVE_LO}`);
  if (!(res.all.serious_per_page.hi <= V3_FLASH_SERIOUS_HI)) fails.push(`rule 2: serious per page, upper bound ${res.all.serious_per_page.hi} > ${V3_FLASH_SERIOUS_HI} (v3 on Flash)`);
  res.fails = fails;
  res.verdict = !res.judge.valid ? 'no verdict (judge control or coverage failed)' : fails.length ? `fail (${fails.join('; ')})` : 'pass';
  const OUT = path.join(HERE, '../results/notes-step-7965');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `scores-need-2245-${ARM}${arg('only') === 'gate' ? '-gate' : ''}.json`), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

const stage = process.argv[2];
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!ARMS[ARM]) { console.error('--arm s|l'); process.exit(2); }
  if (stage === 'write') await write();
  else if (stage === 'items') (NEED ? items1b : items)();
  else if (stage === 'run') await run();
  else if (stage === 'score') (NEED ? score1b : score)();
  else if (stage === 'select' && NEED) await select1b();
  else { console.error('stage: write | items | run | score (| select with --set need)'); process.exit(2); }
}
