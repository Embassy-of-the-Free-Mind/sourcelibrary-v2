#!/usr/bin/env node
// PRIOR ART: see lib.mjs. The two calls are reused, not rebuilt: route-judge-6740/judge.mjs `opusCall` (claude -p
// --model opus, Read only, lean flags; the call every judge study here makes) and the gated agy call of
// judge-compare-7611/run.mjs `geminiCall` (agy-cli.mjs installToolGate + agyCall + gateCalls; restated, that file runs
// its CLI on import). The box-meter read is leaf-shift-screen-5021.mjs `boxWeekly` (restated for the same reason).
/**
 * Judge misses by kind (#623): sort the differences between the read and the reference on the bad pages the Opus route
 * judge accepted (and, as contrast, on the bad pages it caught), by adjudicating each against the page image.
 *
 *   node scripts/eval/judge-misses-by-kind-623/run.mjs <stage> [--out=$JOB_SCRATCH/run]
 *     frame        the pages, from the committed rows of the two studies (stops if the counts differ from the brief)
 *     diffs        every difference per page, the seeded sample, the 20 planted controls -> OUT/items/<key>.json
 *     adjudicate   --who=opus|flash [--limit=N] [--concurrency=3]: one call per page -> OUT/answers-<who>.jsonl
 *     score        classes, re-scored catch rates, seen / not seen, edit distances -> results/
 * Reads Mongo nowhere; writes nothing to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import * as L from './lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, 'results');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const OUT = arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'run');
const DATA = '/root/jobs/judge-data-571';
const CH = path.join(DATA, 'judge-cal-churro-7263/judge-cal-7263');
const TY = path.join(DATA, 'router-defaults-calib-7263/judge-cal-7866bar');
const REPO = path.resolve(HERE, '../../..');
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');   // judge-calibration-7263/run.mjs `safe`
fs.mkdirSync(OUT, { recursive: true });

// ── frame ──
function frame() {
  const rows = jsonl(path.join(REPO, 'scripts/eval/judge-calibration-7263/results/rows.jsonl'));
  const reads = rows.filter((r) => r.kind === 'read' && !r.repeat_of && r.cer_lines > L.TAU);
  const pages = reads.map((r) => ({ key: `ch-${r.id}`, study: 'churro', stratum: r.type === 'print' ? 'churro-print' : 'churro-ms', sub: r.stratum, id: r.id, page: r.page,
    script: r.stratum === 'el-ms' ? 'greek' : 'latin', lang: { la: 'Latin', de: 'German', fr: 'French', en: 'English', it: 'Italian', el: 'Greek' }[r.stratum.slice(0, 2)],
    reader: r.reader, judge_caught: !r.j, group: r.j ? 'miss' : 'caught', cer: r.cer_lines }));
  const R = path.join(REPO, 'scripts/eval/judge-cal-7866bar-7263/results');
  const v = new Map(jsonl(path.join(R, 'verdicts.jsonl')).filter((x) => x.set === 'item').map((x) => [x.uid, x]));
  for (const t of jsonl(path.join(R, 'truth.jsonl'))) {
    if (!t['bad@0.01']) continue;
    const jb = v.get(t.uid).judge_bad;
    pages.push({ key: `ty-${t.uid}`, study: 'typed', stratum: t.stratum === 'print' ? 'typed-print' : 'typed-ms', sub: t.lang, id: t.uid, uid: t.uid, book_id: t.book_id, page_id: t.page_id,
      script: t.stratum === 'print' ? 'latin' : 'han', lang: t.lang, engine: t.engine, judge_caught: jb, group: jb ? 'caught' : 'miss', cer: t.kind === 'han' ? t.cer : Math.max(t.miss, t.extra), spans: t.spans.length });
  }
  const n = (s, g) => pages.filter((p) => p.stratum.startsWith(s) && p.group === g).length;
  const got = { churro_miss: n('churro', 'miss'), churro_caught: n('churro', 'caught'), print_miss: n('typed-print', 'miss'), print_caught: n('typed-print', 'caught'), ms_miss: n('typed-ms', 'miss'), ms_caught: n('typed-ms', 'caught') };
  const want = { churro_miss: 43, churro_caught: 30, print_miss: 11, print_caught: 8, ms_miss: 17, ms_caught: 14 };
  console.log(JSON.stringify(got));
  if (JSON.stringify(got) !== JSON.stringify(want)) { console.error(`counts differ from the brief: ${JSON.stringify(want)}`); process.exit(2); }
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'frame.json'), JSON.stringify({ counts: got, pages }, null, 1));
}

// ── diffs ──
function loadPage(p) {
  if (p.study === 'churro') {
    const pk = new Map(J(path.join(CH, 'packet.json')).items.map((x) => [x.id, x]));
    return { ref: fs.readFileSync(path.join(CH, 'gold', `${safe(p.page)}.txt`), 'utf8'), read: pk.get(p.id).text, img: path.join(CH, 'img', `${safe(p.page)}.jpg`) };
  }
  const it = J(path.join(TY, 'items', `${p.uid}.json`));
  return { it, img: path.join(TY, 'img', `${p.uid}.jpg`) };
}
function diffsOf(p) {
  const s = loadPage(p);
  if (p.study === 'churro') {
    const r = L.latinDiffs(s.ref, s.read, p.script);
    return { ...r, check: L.cerLines(s.ref, s.read, p.script) };
  }
  if (p.script === 'han') { const r = L.hanDiffs(s.it.read, s.it.pbs, s.it.k); return { ...r, check: r.cer }; }
  const read = L.bodyText(s.it.read).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  const r = L.latinDiffs(s.it.ref.text, read, 'latin', { additions: true, window: [s.it.win[0], s.it.win[2], ...(s.it.ref.notes || [])].join('\n') });
  return { ...r, read_text: read, check: p.cer };
}

function diffs() {
  const { pages } = J(path.join(RESULTS, 'frame.json'));
  fs.mkdirSync(path.join(OUT, 'items'), { recursive: true });
  // controls: 20 pages, seeded, 10 with the reference altered and 10 with the read altered; strata in proportion
  const rng = makeRng(L.seedOf('controls'));
  const order = pages.map((p) => p.key).sort((a, b) => L.seedOf(`c:${a}`) - L.seedOf(`c:${b}`));
  const want = { churro: 10, 'typed-print': 4, 'typed-ms': 6 };
  // pages in seeded order; a page joins when a control can be planted on it; sides alternate as pages join
  const ctlSide = new Map(); const took = { churro: 0, 'typed-print': 0, 'typed-ms': 0 }; const plants = new Map();
  for (const k of order) {
    const p = pages.find((x) => x.key === k); const s = p.study === 'churro' ? 'churro' : p.stratum;
    if (took[s] >= want[s]) continue;
    const side = ctlSide.size % 2 === 0 ? 'ref' : 'read';
    const pl = makeControl(p, diffsOf(p), side, rng);
    if (!pl) continue;
    took[s]++; ctlSide.set(k, side); plants.set(k, pl);
  }
  const ctl = [...ctlSide.keys()];
  const summary = [];
  for (const p of pages) {
    const d = diffsOf(p);
    const all = d.diffs.map((x, i) => ({ ...x, i, script: p.script }));
    const edSum = all.reduce((a, x) => a + x.ed, 0);
    const plant = plants.get(p.key) ?? null;
    const cap = L.MAX_DIFFS - (plant ? 1 : 0);
    const { top, drawn } = L.sampleDiffs(all, p.key, cap);
    for (const x of all) x.stratum = top.has(x.i) ? 'top' : drawn.has(x.i) ? 'drawn' : 'rest';
    const asked = all.filter((x) => x.stratum !== 'rest');
    if (plant) asked.splice(Math.floor(L.seedOf(`pos:${p.key}`) % (asked.length + 1)), 0, plant);
    // blind labels: the read is X or Y, seeded per difference
    asked.forEach((x, j) => { x.n = j + 1; x.read_is = L.seedOf(`lab:${p.key}:${j}`) % 2 ? 'X' : 'Y'; x.X = x.read_is === 'X' ? x.read_raw : x.ref_raw; x.Y = x.read_is === 'X' ? x.ref_raw : x.read_raw; });
    const item = { ...p, ref_letters: d.ref_letters, ed_sum: edSum, rate_check: +(edSum / d.ref_letters).toFixed(4), cer_truth: p.cer, n_diffs: all.length, n_asked: asked.length, control: plant ? plant.control : null, diffs: all, asked: asked.map((x) => x.n) };
    item.asked_items = asked;
    if (d.read_tokens) item.read_tokens = d.read_tokens.map((t) => t.norm);
    fs.writeFileSync(path.join(OUT, 'items', `${p.key}.json`), JSON.stringify(item));
    summary.push({ key: p.key, stratum: p.stratum, group: p.group, n_diffs: all.length, n_asked: asked.length, rate_check: item.rate_check, cer_truth: +p.cer.toFixed(4), control: item.control });
  }
  fs.writeFileSync(path.join(OUT, 'diffs-summary.json'), JSON.stringify(summary, null, 1));
  const big = summary.filter((s) => s.n_diffs > L.MAX_DIFFS - (s.control ? 1 : 0)).length;
  console.log(`${summary.length} pages; ${summary.reduce((a, s) => a + s.n_diffs, 0)} differences; ${summary.reduce((a, s) => a + s.n_asked, 0)} asked; ${big} pages sampled; controls ${ctl.length}`);
  for (const s of summary) if (Math.abs(s.rate_check - s.cer_truth) > Math.max(0.005, s.cer_truth * 0.25)) console.log(`  check: ${s.key} diffs ${s.rate_check} vs truth ${s.cer_truth}`);
}

/** A planted difference at a word (character, for Han) both texts agree on, interior to its line, 5+ letters. */
function makeControl(p, d, side, rng) {
  if (p.script === 'han') {
    const s = loadPage(p); const Q = L.foldHan(L.bodyText(s.it.read)); const chars = [...Q];
    const W = new Set(s.it.pbs[s.it.k].text);
    for (let t = 0; t < 200; t++) {
      const i = 6 + Math.floor(rng() * Math.max(1, chars.length - 12));
      const near = d.diffs.some((x) => Math.abs(x.at - i / chars.length) < 0.02);
      if (near || !W.has(chars[i])) continue;
      const pool = [...W].filter((c) => c !== chars[i]); const c = pool[Math.floor(rng() * pool.length)];
      const orig = chars[i];
      return { control: { side, expect: side === 'ref' ? 'G' : 'R' }, at: +(i / chars.length).toFixed(3), before: chars.slice(i - 6, i).join(''), after: chars.slice(i + 1, i + 7).join(''),
        ref_raw: side === 'ref' ? c : orig, read_raw: side === 'read' ? c : orig, ref_norm: side === 'ref' ? c : orig, read_norm: side === 'read' ? c : orig, ed: 1, side: 'control', script: 'han', true_print: orig };
    }
    return null;
  }
  const s = loadPage(p); const ref = p.study === 'churro' ? s.ref : s.it.ref.text;
  const R = L.tokenLines(ref, p.script);
  // a word both texts agree on: one the line's fit paired with an equal read word, not part of any difference
  const inDiff = new Set(d.diffs.filter((x) => x.line != null).flatMap((x) => x.ref_norm.split(' ').map((w) => `${x.line}:${w}`)));
  const cands = [];
  R.forEach((line, li) => line.forEach((t, ti) => { if (ti > 0 && ti < line.length - 1 && t.norm.length >= 5 && !inDiff.has(`${li}:${t.norm}`) && /^\p{L}+$/u.test(t.raw) && t.raw === t.raw.toLowerCase() && d.read_tokens?.some((q) => q.norm === t.norm)) cands.push([li, ti]); }));
  for (let tries = 0; tries < 50 && cands.length; tries++) {
    const [li, ti] = cands[Math.floor(rng() * cands.length)];
    const t = R[li][ti]; const alt = L.plantLatin(t.raw, rng);
    if (!alt) continue;
    const line = R[li];
    return { control: { side, expect: side === 'ref' ? 'G' : 'R' }, line: li, at: +(li / R.length).toFixed(3), before: line.slice(Math.max(0, ti - 4), ti).map((x) => x.raw).join(' '), after: line.slice(ti + 1, ti + 5).map((x) => x.raw).join(' '),
      ref_raw: side === 'ref' ? alt : t.raw, read_raw: side === 'read' ? alt : t.raw, ref_norm: side === 'ref' ? alt : t.norm, read_norm: side === 'read' ? alt : t.norm, ed: 1, side: 'control', script: p.script, true_print: t.raw };
  }
  return null;
}

// ── adjudicate ──
const IMG = {
  opus: 'the file ./page.jpg in your working directory (open it with Read before you answer)',
  flash: 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled',
};
/** Big images also go in as three overlapping bands at full resolution, so small print stays legible. */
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
function claudeWeekly() {
  try {
    const d = J('/root/.claude-limits/latest.json');
    const me = J(path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json')).oauthAccount?.emailAddress;
    const w = d.accounts.find((x) => x.email === me)?.limits?.find((l) => l.key === 'weekly_all:all');
    return w ? { pct: w.percent, checked_at: d.checked_at } : null;
  } catch { return null; }
}
async function poolQuota() {
  const { parseQuota } = await import('../../lib/agy-pools.mjs');
  for (let i = 0; i < 4; i++) { const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 90e3 }).stdout || ''); if (q) return q; }
  return null;
}
async function adjudicate() {
  const who = arg('who'); if (!IMG[who]) { console.error('--who=opus|flash'); process.exit(2); }
  const CAP = 260;
  const file = path.join(OUT, `answers-${who}.jsonl`);
  const prior = jsonl(file);
  const done = new Set(prior.filter((r) => r.answers).map((r) => r.key));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.key, (tries.get(r.key) ?? 0) + 1);
  let calls = prior.length;
  const keys = fs.readdirSync(path.join(OUT, 'items')).map((f) => f.replace(/\.json$/, '')).sort((a, b) => L.seedOf(`q:${a}`) - L.seedOf(`q:${b}`));
  const todo = keys.filter((k) => !done.has(k) && (tries.get(k) ?? 0) < 3).slice(0, Number(arg('limit') || Infinity));
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const agy = await import('../../lib/agy-cli.mjs');
  const q0 = who === 'flash' ? await poolQuota() : null;
  if (who === 'flash' && !q0) { console.error('no agy quota reading: not starting'); process.exit(3); }
  const meter = path.join(OUT, 'meter.jsonl');
  fs.appendFileSync(meter, JSON.stringify({ at: new Date().toISOString(), who, phase: 'start', todo: todo.length, claude: claudeWeekly(), agy: q0 && { weekly: q0.weekly, fiveHour: q0.fiveHour } }) + '\n');
  console.log(`${who}: ${todo.length} pages to adjudicate; calls so far ${calls}; claude ${JSON.stringify(claudeWeekly())} agy ${JSON.stringify(q0 && { weekly: q0.weekly, fiveHour: q0.fiveHour })}`);
  let stop = null, next = 0, sinceCheck = 0;
  const one = async (key) => {
    if (jsonl(file).some((r) => r.key === key && r.answers)) return;   // another runner of this stage answered it
    const it = J(path.join(OUT, 'items', `${key}.json`));
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `jm623-${who}-`));
    try {
      const bands = await writeImages(ws, loadPage(it).img, it.script);
      const prompt = L.adjudicationPrompt({ ...it, bands }, it.asked_items, IMG[who]);
      const t0 = Date.now(); calls++;
      let r, row;
      if (who === 'opus') {
        r = await opusCall(prompt, ws);
        if (r.cls === 'quota') { stop = `claude quota: ${r.text.slice(0, 120)}`; return; }
        const a = L.parseAdjudication(r.text, it.asked_items.length);
        row = { key, who, model: r.model, answers: a, cls: a ? null : (r.cls || 'unparsed'), raw: a ? undefined : String(r.text).slice(0, 600), usage: r.usage, list_usd: r.cost };
      } else {
        const log = agy.installToolGate(ws, { task: 'ocr' });
        // CLI_SAFE_ARGS with a longer print timeout: medium thinking over a manuscript page and its bands ran past 300 s
        r = await agy.agyCall(['-p', prompt, '--model', 'gemini-3.8-flash-medium', '--mode', 'plan', '--print-timeout', '540s', '--output-format', 'json'], ws, { killAfterMs: 600_000 });
        if (r.cls === 'quota') { stop = `agy quota: ${String(r.err || r.text).slice(0, 120)}`; return; }
        const tools = agy.gateCalls(log);
        const opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
        const a = opened ? L.parseAdjudication(r.text, it.asked_items.length) : null;
        row = { key, who, model: 'gemini-3.8-flash-medium', answers: a, cls: !opened ? 'image_not_opened' : a ? null : (r.cls || 'unparsed'), tools, raw: a ? undefined : String(r.text).slice(0, 600), usage: r.usage };
      }
      row.prompt_sha = L.h(prompt).slice(0, 16); row.secs = Math.round((Date.now() - t0) / 1000); row.at = new Date().toISOString();
      fs.appendFileSync(file, JSON.stringify(row) + '\n');
      console.log(`  ${key} ${it.group}: ${row.answers ? row.answers.map((x) => x.prints[0]).join('') : row.cls} ${row.secs}s`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const worker = async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP) { stop = `call cap ${CAP}`; break; }
      if (who === 'opus') { const w = claudeWeekly(); if (w && w.pct >= 85) { stop = `claude weekly ${w.pct}%`; break; } }
      if (who === 'flash' && ++sinceCheck >= 25) { sinceCheck = 0; const q = await poolQuota(); if (q && (q.weekly < 0.15 || (q.fiveHour ?? 1) < 0.30)) { stop = `agy pool weekly ${q.weekly} 5h ${q.fiveHour}`; break; } }
      await one(todo[next++]);
    }
  };
  const conc = Math.max(1, Math.min(4, Number(arg('concurrency') || 3)));
  await Promise.all(Array.from({ length: conc }, worker));
  const q1 = who === 'flash' ? await poolQuota() : null;
  fs.appendFileSync(meter, JSON.stringify({ at: new Date().toISOString(), who, phase: 'end', calls, stop, claude: claudeWeekly(), agy: q1 && { weekly: q1.weekly, fiveHour: q1.fiveHour } }) + '\n');
  console.log(`done: ${calls} calls${stop ? `; STOP ${stop}` : ''}`);
}

const STAGES = { frame, diffs, adjudicate };
const stage = process.argv[2];
if (stage === 'score') await (await import('./score.mjs')).score({ OUT, RESULTS, loadPage });
else if (STAGES[stage]) await STAGES[stage]();
else { console.error(`stage: ${[...Object.keys(STAGES), 'score'].join(' | ')}`); process.exit(2); }
