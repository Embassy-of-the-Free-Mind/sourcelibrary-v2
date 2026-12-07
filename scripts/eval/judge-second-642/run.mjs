#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-calibration-7263/ (the CHURRO packet, key, images, rows.jsonl and the stored Opus
// verdicts: reused as they are, nothing rebuilt); scripts/eval/route-judge-6740/judge.mjs (judgePrompt, parseVerdict:
// imported UNCHANGED); scripts/eval/judge-compare-7611/run.mjs (the gated agy image call, the image-opened rule and the
// /quota stop: its geminiCall and poolQuota are not exported, so they are restated here in the same shape). The 7611
// runner scores a Gemini judge against an adjudicated Opus label on our pages; it has no human reference, so it does
// not fit as is. lib/agreement-stats.mjs wilson and lib/paired-stats.mjs makeRng are imported.
/**
 * A second judge from another family against CHURRO-DS human transcriptions (#642). Gemini 3.8 Flash at medium
 * thinking (agy) judges the 140 model reads and 70 untouched human transcriptions the Opus route judge judged in the
 * 2026-11-01 calibration (#7263), one blind call each, same prompt, same image. Opus verdicts are the stored ones.
 *
 *   node scripts/eval/judge-second-642/run.mjs check            the committed Opus rows reproduce 30/73, 66/67, 57/70
 *   node scripts/eval/judge-second-642/run.mjs judge [--limit=N] [--concurrency=3]   the 210 items, then the 20 repeats
 *   node scripts/eval/judge-second-642/run.mjs score            results/score.json + results/rows.jsonl
 *
 * DATA (read only): --data=DIR, default /root/jobs/judge-data-571/judge-cal-churro-7263/judge-cal-7263
 * (packet.json, key.json, sample.json, img/). Bulky output (raw verdicts with the judge's quotes): --out=DIR, default
 * $JOB_SCRATCH/judge-second-642. Committed results hold ids, verdict fields and counts, never CHURRO text.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgePrompt, parseVerdict } from '../route-judge-6740/judge.mjs';
import { wilson } from '../lib/agreement-stats.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = arg('data') || '/root/jobs/judge-data-571/judge-cal-churro-7263/judge-cal-7263';
const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'judge-second-642'));
const RESULTS = path.join(HERE, 'results');
const OPUS_ROWS = path.join(HERE, '..', 'judge-calibration-7263', 'results', 'rows.jsonl');

// Preregistered constants (scripts/eval/experiments/2026-11-20-second-judge-gemini-churro-642.md).
export const MODEL = 'gemini-3.8-flash-medium';
export const TAU = 0.01;                 // bad = order-free CER (cer_lines) above 1%
export const CALL_CAP = 260;             // agy judge calls in all
export const MAX_TRIES = 2;              // an item with no counted verdict after 2 tries is MISSING
export const N_REPEAT = 20;
export const MIN_POOL = 0.15;            // stop when the pool's weekly or 5-hour share left is under this
export const CLAUDE_WEEKLY_MAX = 85;
export const BOOT = 10000, SEED = 642;
const IMG_AGY = 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled';

const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const RJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
const VF = () => path.join(OUT, 'verdicts-gemini.jsonl');
const VFR = () => path.join(OUT, 'verdicts-gemini-repeat.jsonl');

/** The 210 items: every read and every untouched gold of the 7263 key, no repeats, no plants, no wrong-page controls. */
export function frame() {
  const key = RJ(path.join(DATA, 'key.json')), pk = new Map(RJ(path.join(DATA, 'packet.json')).items.map((x) => [x.id, x]));
  const pages = new Map(RJ(path.join(DATA, 'sample.json')).pages.map((p) => [p.page, p]));
  return key.filter((k) => !k.repeat_of && (k.kind === 'read' || k.kind === 'gold')).map((k) => {
    const p = pages.get(k.page);
    return { ...k, lang: pk.get(k.id).lang, text: pk.get(k.id).text, type: p.type, doc: p.doc, dataset_id: p.dataset_id, img: path.join(DATA, 'img', `${safe(k.page)}.jpg`) };
  });
}
const opusRows = () => new Map(jsonl(OPUS_ROWS).filter((r) => !r.repeat_of).map((r) => [r.id, r]));

function check() {
  const R = [...opusRows().values()];
  const reads = R.filter((r) => r.kind === 'read' && r.judged), gold = R.filter((r) => r.kind === 'gold' && r.judged);
  const bad = reads.filter((r) => r.cer_lines > TAU), good = reads.filter((r) => r.cer_lines <= TAU);
  const got = { bad_caught: `${bad.filter((r) => !r.j).length}/${bad.length}`, good_accepted: `${good.filter((r) => r.j).length}/${good.length}`, gold_accepted: `${gold.filter((r) => r.j).length}/${gold.length}` };
  const want = { bad_caught: '30/73', good_accepted: '66/67', gold_accepted: '57/70' };
  const F = frame();
  console.log(JSON.stringify({ got, want, frame: F.length, images: F.filter((x) => fs.existsSync(x.img)).length }));
  if (JSON.stringify(got) !== JSON.stringify(want) || F.length !== 210) { console.error('DOES NOT REPRODUCE'); process.exit(3); }
}

// ── the judge call: agy in a gated workspace holding only the page image (judge-compare-7611 geminiCall) ──
async function poolQuota() {
  const { parseQuota } = await import('../../lib/agy-pools.mjs');
  for (let i = 0; i < 4; i++) {
    const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 90e3, env: process.env }).stdout || '');
    if (q) return q;
  }
  return null;
}
async function geminiJudge(it) {
  const agy = await import('../../lib/agy-cli.mjs');
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'j642-'));
  try {
    fs.copyFileSync(it.img, path.join(ws, 'page.jpg'));
    const log = agy.installToolGate(ws, { task: 'ocr' });
    const prompt = judgePrompt({ task: 'ocr', lang: it.lang, text: it.text }, IMG_AGY);
    const t0 = Date.now();
    const r = await agy.agyCall(['-p', prompt, '--model', MODEL, ...agy.CLI_SAFE_ARGS], ws);
    const tools = agy.gateCalls(log);
    const opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
    const v = r.cls === 'quota' ? null : parseVerdict(r.text);
    return { quota: r.cls === 'quota', err: r.err, row: { id: it.id, model: MODEL, verdict: opened ? v : null, cls: r.cls === 'quota' ? 'quota' : !opened ? 'image_not_opened' : v ? null : (r.cls || 'unparsed'),
      tools, raw: String(r.text ?? '').slice(0, 4000), usage: r.usage, prompt_sha: h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString(), agy_home: process.env.AGY_HOME || 'default' } };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

/** The 20 repeat items: the first 20, in the order of sha256('rep642'+id), whose first pass gave a counted verdict. */
export const repeatIds = (F, counted) => F.map((x) => x.id).filter((id) => counted.has(id)).sort((a, b) => h(`rep642${a}`).localeCompare(h(`rep642${b}`))).slice(0, N_REPEAT);

async function judge() {
  fs.mkdirSync(OUT, { recursive: true });
  const F = frame(), byId = new Map(F.map((x) => [x.id, x]));
  const order = [...F].sort((a, b) => h(`order642${a.id}`).localeCompare(h(`order642${b.id}`)));
  const limits = await import('../../lib/model-limits.mjs');
  const allCalls = () => jsonl(VF()).length + jsonl(VFR()).length;
  const q0 = await poolQuota();
  if (!q0) { console.error('no /quota reading: the pool stop cannot run, so the judge does not start'); process.exit(3); }
  console.log(`pool ${process.env.AGY_HOME || 'default'}: weekly ${q0.weekly} 5h ${q0.fiveHour}; ${allCalls()} calls so far (cap ${CALL_CAP})`);
  if (q0.weekly < MIN_POOL || (q0.fiveHour ?? 1) < MIN_POOL) { console.error('pool under the floor at start'); process.exit(3); }
  const conc = Math.max(1, Math.min(3, Number(arg('concurrency') || 3)));
  const limit = Number(arg('limit') || Infinity);
  let stop = null, made = 0, checkAt = 0;
  const guard = async () => {
    if (allCalls() >= CALL_CAP) return `call cap ${CALL_CAP}`;
    if (made >= limit) return `--limit ${limit}`;
    const b = limits.claudeBlocked({ weeklyMax: CLAUDE_WEEKLY_MAX, sessionMax: 101 }); if (b) return `claude: ${b.reason}`;
    if (made - checkAt >= 20) {
      checkAt = made; const q = await poolQuota();
      console.log(`  [pool after ${made} calls this run: weekly ${q?.weekly}, 5h ${q?.fiveHour}]`);
      if (q && (q.weekly < MIN_POOL || (q.fiveHour ?? 1) < MIN_POOL)) return `pool floor: weekly ${q.weekly}, 5h ${q.fiveHour}`;
    }
    return null;
  };
  const runPass = async (todo, file, label) => {
    let i = 0;
    const worker = async () => {
      while (!stop && i < todo.length) {
        const it = todo[i++];
        const g = await guard(); if (g) { stop = g; break; }
        made++;
        const r = await geminiJudge(it);
        if (r.quota) { stop = `quota reply: ${String(r.err || r.row.raw).slice(0, 160)}`; made--; break; }
        fs.appendFileSync(file, JSON.stringify(r.row) + '\n');
        const v = r.row.verdict;
        console.log(`  ${label} ${it.id} ${it.stratum} ${it.kind}${it.reader ? `:${it.reader}` : ''}: ${v ? `accept=${v.accept} fid ${v.fidelity} (${(v.defects || []).length})` : r.row.cls} ${r.row.secs}s`);
      }
    };
    await Promise.all(Array.from({ length: conc }, worker));
  };
  // Pass 1: the 210 items, up to MAX_TRIES calls each until a counted verdict.
  for (let t = 0; t < MAX_TRIES && !stop; t++) {
    const prior = jsonl(VF()), done = new Set(prior.filter((v) => v.verdict).map((v) => v.id));
    const tries = new Map(); for (const v of prior) tries.set(v.id, (tries.get(v.id) ?? 0) + 1);
    const todo = order.filter((x) => !done.has(x.id) && (tries.get(x.id) ?? 0) < MAX_TRIES);
    console.log(`pass 1 round ${t + 1}: ${todo.length} items to judge`);
    if (!todo.length) break;
    await runPass(todo, VF(), 'p1');
  }
  // Pass 2: the repeats, one call each (a repeat with no counted verdict is reported as such, not retried).
  if (!stop) {
    const counted = new Set(jsonl(VF()).filter((v) => v.verdict).map((v) => v.id));
    const pending = order.filter((x) => { const n = jsonl(VF()).filter((v) => v.id === x.id).length; return !counted.has(x.id) && n < MAX_TRIES; });
    if (pending.length) stop = `${pending.length} items still pending in pass 1`;
    else {
      const ids = repeatIds(F, counted), doneR = new Set(jsonl(VFR()).map((v) => v.id));
      const todo = ids.filter((id) => !doneR.has(id)).map((id) => byId.get(id));
      console.log(`repeats: ${todo.length} of ${ids.length} to judge`);
      await runPass(todo, VFR(), 'rep');
    }
  }
  const q1 = await poolQuota();
  const runs = fs.existsSync(path.join(OUT, 'runs.json')) ? RJ(path.join(OUT, 'runs.json')) : [];
  runs.push({ at: new Date().toISOString(), made, stop, agy_home: process.env.AGY_HOME || 'default', quota_before: { weekly: q0.weekly, fiveHour: q0.fiveHour }, quota_after: q1 && { weekly: q1.weekly, fiveHour: q1.fiveHour } });
  fs.writeFileSync(path.join(OUT, 'runs.json'), JSON.stringify(runs, null, 1));
  console.log(`DONE-RUN made=${made} stop=${stop ?? 'none'} calls=${allCalls()}`);
  if (stop && !/^--limit/.test(stop)) process.exit(3);
}

// ── score ──
const sevs = (v) => (v?.defects || []).map((d) => String(d.severity || '').toLowerCase());
/** Of a verdict's defects: 'misleading' if any is misleads or wrong_text, 'cosmetic' if all are cosmetic, 'none' if none. */
export const defectTier = (classes) => { const s = classes.map((c) => c.split(':').pop()); return s.some((x) => x === 'misleads' || x === 'wrong_text') ? 'misleading' : s.length ? 'cosmetic_only' : 'none'; };
const kn = (k, n) => ({ k, n, rate: n ? +(k / n).toFixed(4) : null, ci: wilson(k, n).map((x) => +x.toFixed(4)) });
const q = (a, p) => { const s = [...a].filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))] : null; };
/** Cluster bootstrap by source document: resample documents, recompute stat(rows). */
function bootDoc(rows, stat, seed) {
  const rng = makeRng(seed), docs = [...new Set(rows.map((r) => r.doc))], by = new Map(docs.map((d) => [d, rows.filter((r) => r.doc === d)]));
  const xs = [];
  for (let b = 0; b < BOOT; b++) { const R = []; for (let i = 0; i < docs.length; i++) R.push(...by.get(docs[Math.floor(rng() * docs.length)])); const x = stat(R); if (Number.isFinite(x)) xs.push(x); }
  return [q(xs, 0.025), q(xs, 0.975)].map((x) => (x == null ? null : +x.toFixed(4)));
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

function score() {
  const F = frame(), O = opusRows();
  const V = jsonl(VF()), VR = jsonl(VFR());
  const gv = new Map(); for (const v of V) if (v.verdict && !gv.has(v.id)) gv.set(v.id, v.verdict);
  const tries = new Map(); for (const v of V) tries.set(v.id, (tries.get(v.id) ?? 0) + 1);
  const rows = F.map((x) => {
    const o = O.get(x.id), g = gv.get(x.id);
    return { id: x.id, page: x.page, doc: x.doc, dataset_id: x.dataset_id, stratum: x.stratum, type: x.type, kind: x.kind, reader: x.reader ?? null, cer_lines: x.cer_lines,
      bad: x.kind === 'read' ? x.cer_lines > TAU : false,
      opus_j: o?.judged ? o.j : null, opus_fidelity: o?.fidelity ?? null, opus_defects: o?.defect_classes ?? null,
      gem_j: g ? g.accept : null, gem_fidelity: g ? Number(g.fidelity) : null, gem_defects: g ? (g.defects || []).map((d) => `${d.class}:${String(d.severity || '').toLowerCase()}`) : null,
      gem_tries: tries.get(x.id) ?? 0, gem_missing_why: g ? null : (V.filter((v) => v.id === x.id).map((v) => v.cls).join(',') || 'not called') };
  });
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'rows.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const both = rows.filter((r) => r.opus_j != null && r.gem_j != null);
  const badB = both.filter((r) => r.kind === 'read' && r.bad), goodRB = both.filter((r) => r.kind === 'read' && !r.bad), goldB = both.filter((r) => r.kind === 'gold');
  const caught = (R, w) => R.filter((r) => !r[`${w}_j`]).length, acc = (R, w) => R.filter((r) => r[`${w}_j`]).length;
  const out = { generated_at: new Date().toISOString(), model: MODEL, tau: TAU, items: rows.length, judged_gemini: rows.filter((r) => r.gem_j != null).length,
    calls: { main: V.length, repeat: VR.length, total: V.length + VR.length, cap: CALL_CAP, image_not_opened: [...V, ...VR].filter((v) => v.cls === 'image_not_opened').length, unparsed: [...V, ...VR].filter((v) => v.cls && v.cls !== 'image_not_opened').length } };
  // Drops by stratum and kind (items with no counted Gemini verdict).
  const strata = [...new Set(rows.map((r) => r.stratum))];
  out.missing = { n: rows.filter((r) => r.gem_j == null).length, by_stratum: Object.fromEntries(strata.map((s) => [s, rows.filter((r) => r.stratum === s && r.gem_j == null).length])),
    by_kind: Object.fromEntries(['read:bad', 'read:good', 'gold'].map((k) => [k, rows.filter((r) => r.gem_j == null && (k === 'gold' ? r.kind === 'gold' : r.kind === 'read' && r.bad === (k === 'read:bad'))).length])) };
  // Each judge on its own items (all it judged), and on the shared items.
  const side = (w) => { const R = rows.filter((r) => r[`${w}_j`] != null); const b = R.filter((r) => r.kind === 'read' && r.bad), g = R.filter((r) => r.kind === 'read' && !r.bad), gd = R.filter((r) => r.kind === 'gold');
    return { bad_caught: kn(caught(b, w), b.length), good_reads_accepted: kn(acc(g, w), g.length), golds_accepted: kn(acc(gd, w), gd.length), good_all_accepted: kn(acc([...g, ...gd], w), g.length + gd.length) }; };
  out.own = { opus: side('opus'), gemini: side('gem') };
  out.shared = { n: both.length, bad: badB.length, opus: { bad_caught: kn(caught(badB, 'opus'), badB.length), good_reads_accepted: kn(acc(goodRB, 'opus'), goodRB.length), golds_accepted: kn(acc(goldB, 'opus'), goldB.length) },
    gemini: { bad_caught: kn(caught(badB, 'gem'), badB.length), good_reads_accepted: kn(acc(goodRB, 'gem'), goodRB.length), golds_accepted: kn(acc(goldB, 'gem'), goldB.length) } };
  // PRIMARY: paired difference in bad reads caught, Gemini minus Opus, bootstrap by source document.
  const dCatch = (R) => mean(R.map((r) => (r.gem_j ? 0 : 1) - (r.opus_j ? 0 : 1)));
  const d = dCatch(badB), ci = bootDoc(badB, dCatch, SEED);
  out.primary = { n: badB.length, diff: +d.toFixed(4), ci, discordant: { gem_only: badB.filter((r) => !r.gem_j && r.opus_j).length, opus_only: badB.filter((r) => r.gem_j && !r.opus_j).length },
    call: d >= 0.15 && ci[0] > 0 ? 'Gemini catches more' : ci[0] >= -0.10 && ci[1] <= 0.10 ? 'no difference' : 'undecided' };
  // Secondary 1: good pages accepted, paired difference (reads under 1%, then golds).
  const dAcc = (R) => mean(R.map((r) => (r.gem_j ? 1 : 0) - (r.opus_j ? 1 : 0)));
  out.good_accept_diff = { reads: { n: goodRB.length, diff: +dAcc(goodRB).toFixed(4), ci: bootDoc(goodRB, dAcc, SEED + 1) }, golds: { n: goldB.length, diff: +dAcc(goldB).toFixed(4), ci: bootDoc(goldB, dAcc, SEED + 2) } };
  // Secondary 2: overlap of misses on bad reads, against independence.
  const ov = (R) => { const n = R.length, mo = R.filter((r) => r.opus_j).length / n, mg = R.filter((r) => r.gem_j).length / n, obs = R.filter((r) => r.opus_j && r.gem_j).length; return { obs, exp: n * mo * mg, ratio: obs / (n * mo * mg) }; };
  const o2 = ov(badB);
  out.overlap = { n: badB.length, both_accepted: o2.obs, opus_missed: badB.filter((r) => r.opus_j).length, gemini_missed: badB.filter((r) => r.gem_j).length, expected_if_independent: +o2.exp.toFixed(2), ratio: +o2.ratio.toFixed(3), ratio_ci: bootDoc(badB, (R) => ov(R).ratio, SEED + 3),
    phi: (() => { const a = o2.obs, b = badB.filter((r) => r.opus_j && !r.gem_j).length, c = badB.filter((r) => !r.opus_j && r.gem_j).length, dd = badB.filter((r) => !r.opus_j && !r.gem_j).length; const den = Math.sqrt((a + b) * (c + dd) * (a + c) * (b + dd)); return den ? +((a * dd - b * c) / den).toFixed(3) : null; })() };
  // Secondary 3: the two-judge rule, reject if either rejects.
  const either = (r) => r.opus_j && r.gem_j;   // accepted only if both accept
  out.two_judge = { bad_caught: kn(badB.filter((r) => !either(r)).length, badB.length), good_reads_accepted: kn(goodRB.filter(either).length, goodRB.length), golds_accepted: kn(goldB.filter(either).length, goldB.length),
    gain_over_opus_bad: +(badB.filter((r) => !either(r)).length / badB.length - caught(badB, 'opus') / badB.length).toFixed(4),
    loss_vs_opus_good_reads: +(acc(goodRB, 'opus') / goodRB.length - goodRB.filter(either).length / goodRB.length).toFixed(4),
    loss_vs_opus_golds: +(acc(goldB, 'opus') / goldB.length - goldB.filter(either).length / goldB.length).toFixed(4) };
  out.two_judge.gain_ci = bootDoc(badB, (R) => mean(R.map((r) => (!either(r) ? 1 : 0) - (r.opus_j ? 0 : 1))), SEED + 4);
  const goodAll = [...goodRB, ...goldB];
  out.two_judge.loss_vs_opus_good_all = +(acc(goodAll, 'opus') / goodAll.length - goodAll.filter(either).length / goodAll.length).toFixed(4);
  out.two_judge.loss_good_all_ci = bootDoc(goodAll, (R) => mean(R.map((r) => (r.opus_j ? 1 : 0) - (either(r) ? 1 : 0))), SEED + 5);
  // Secondary 4: catch rate by error band and by print / handwriting.
  const bands = [[0.01, 0.03, '1-3%'], [0.03, 0.10, '3-10%'], [0.10, 99, '>=10%']];
  out.by_band = Object.fromEntries(bands.map(([lo, hi, l]) => { const R = badB.filter((r) => r.cer_lines > lo - 1e-12 && r.cer_lines < hi && r.cer_lines > TAU); return [l, { n: R.length, opus: `${caught(R, 'opus')}/${R.length}`, gemini: `${caught(R, 'gem')}/${R.length}`, two_judge: `${R.filter((r) => !either(r)).length}/${R.length}` }]; }));
  out.by_type = Object.fromEntries(['print', 'manuscript'].map((t) => { const isT = (r) => (t === 'print') === (r.type === 'print'); const R = badB.filter(isT), G = goodRB.filter(isT), GD = goldB.filter(isT);
    return [t, { bad: R.length, opus_caught: `${caught(R, 'opus')}/${R.length}`, gemini_caught: `${caught(R, 'gem')}/${R.length}`, two_judge_caught: `${R.filter((r) => !either(r)).length}/${R.length}`,
      opus_good_reads: `${acc(G, 'opus')}/${G.length}`, gemini_good_reads: `${acc(G, 'gem')}/${G.length}`, opus_golds: `${acc(GD, 'opus')}/${GD.length}`, gemini_golds: `${acc(GD, 'gem')}/${GD.length}` }]; }));
  out.by_stratum = Object.fromEntries(strata.map((s) => { const R = badB.filter((r) => r.stratum === s), GD = goldB.filter((r) => r.stratum === s); return [s, { bad: R.length, opus_caught: caught(R, 'opus'), gemini_caught: caught(R, 'gem'), golds: GD.length, opus_golds_acc: acc(GD, 'opus'), gemini_golds_acc: acc(GD, 'gem') }]; }));
  // Secondary 5: judge family x writer family, share of bad reads ACCEPTED (and good reads accepted beside it).
  out.family_2x2 = Object.fromEntries(['opus', 'agy-flash-low'].map((wr) => { const R = badB.filter((r) => r.reader === wr), G = goodRB.filter((r) => r.reader === wr);
    return [wr === 'opus' ? 'written by Opus' : 'written by Gemini', { bad_n: R.length, opus_judge_accepted: `${acc(R, 'opus')}/${R.length}`, gemini_judge_accepted: `${acc(R, 'gem')}/${R.length}`, good_n: G.length, opus_judge_good_accepted: `${acc(G, 'opus')}/${G.length}`, gemini_judge_good_accepted: `${acc(G, 'gem')}/${G.length}` }]; }));
  // DBG-style own-family gap per judge: (accept own-family bad) - (accept other-family bad).
  const gap = (w, own) => (R) => { const a = R.filter((r) => r.reader === own), b = R.filter((r) => r.reader !== own); return a.length && b.length ? mean(a.map((r) => (r[`${w}_j`] ? 1 : 0))) - mean(b.map((r) => (r[`${w}_j`] ? 1 : 0))) : NaN; };
  out.family_gap = { opus_judge: { gap: +gap('opus', 'opus')(badB).toFixed(4), ci: bootDoc(badB, gap('opus', 'opus'), SEED + 6) }, gemini_judge: { gap: +gap('gem', 'agy-flash-low')(badB).toFixed(4), ci: bootDoc(badB, gap('gem', 'agy-flash-low'), SEED + 7) },
    note: 'share of bad reads accepted when the judge\'s own family wrote the read, minus when the other family did; the writers\' error mix differs (manuscript-heavy Opus misses), so this is not CER-matched' };
  // Secondary 6: of the bad reads each judge ACCEPTED, the severity of the defects it listed.
  const tier = (w) => { const R = badB.filter((r) => r[`${w}_j`]); const t = { misleading: 0, cosmetic_only: 0, none: 0 }; for (const r of R) t[defectTier(r[`${w}_defects`] || [])]++; return { n: R.length, ...t }; };
  const tierOwn = (w) => { const R = rows.filter((r) => r.kind === 'read' && r.bad && r[`${w}_j`] === true); const t = { misleading: 0, cosmetic_only: 0, none: 0 }; for (const r of R) t[defectTier(r[`${w}_defects`] || [])]++; return { n: R.length, ...t }; };
  out.accepted_bad_defects = { shared: { opus: tier('opus'), gemini: tier('gem') }, own: { opus: tierOwn('opus'), gemini: tierOwn('gem') } };
  // Agreement between the judges on all shared items.
  const ag = both.filter((r) => r.opus_j === r.gem_j).length, po = ag / both.length, pa = mean(both.map((r) => +r.opus_j)), pb = mean(both.map((r) => +r.gem_j)), pe = pa * pb + (1 - pa) * (1 - pb);
  out.agreement = { n: both.length, agree: ag, kappa: +((po - pe) / (1 - pe)).toFixed(3) };
  // Repeat noise: Gemini's flip rate on its 20 repeats; Opus's own from the 7263 study.
  const rr = VR.filter((v) => v.verdict && gv.has(v.id)).map((v) => ({ id: v.id, a: gv.get(v.id).accept, b: v.verdict.accept }));
  const opusRep = jsonl(OPUS_ROWS).filter((r) => r.repeat_of && r.judged).map((r) => { const f = O.get(r.repeat_of); return { kind: r.kind, a: f?.j, b: r.j }; }).filter((x) => x.a != null);
  const opusRepRG = opusRep.filter((x) => x.kind === 'read' || x.kind === 'gold');
  out.repeat = { gemini: { n: rr.length, flips: rr.filter((x) => x.a !== x.b).length, uncounted: VR.length - rr.length }, opus_7263_all: { n: opusRep.length, flips: opusRep.filter((x) => x.a !== x.b).length }, opus_7263_reads_golds: { n: opusRepRG.length, flips: opusRepRG.filter((x) => x.a !== x.b).length } };
  // EXPLORATORY (not preregistered). (a) Opus at a stricter bar: accept only when it accepts AND gives fidelity 5.
  const o5 = (r) => r.opus_j && r.opus_fidelity >= 5;
  const o5miss = badB.filter(o5).length, gmiss = badB.filter((r) => r.gem_j).length, o5g = badB.filter((r) => o5(r) && r.gem_j).length;
  out.exploratory_opus_fidelity5 = { bad_caught: `${badB.filter((r) => !o5(r)).length}/${badB.length}`, good_reads_accepted: `${goodRB.filter(o5).length}/${goodRB.length}`, golds_accepted: `${goldB.filter(o5).length}/${goldB.length}`,
    both_missed_with_gemini: o5g, expected_if_independent: +(o5miss * gmiss / badB.length).toFixed(2), gemini_only_caught: badB.filter((r) => o5(r) && !r.gem_j).length, opus5_only_caught: badB.filter((r) => !o5(r) && r.gem_j).length };
  // (b) The bad reads re-labelled by #623 (judge-misses-by-kind-623 results/pages.jsonl, committed): still bad once
  // reference faults and conventions are removed, under each of its two adjudicators.
  const P623 = path.join(HERE, '..', 'judge-misses-by-kind-623', 'results', 'pages.jsonl');
  if (fs.existsSync(P623)) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const P = jsonl(P623).filter((p) => p.study === 'churro').map((p) => ({ p, r: byId.get(p.key.replace(/^ch-/, '')) })).filter((x) => x.r && x.r.opus_j != null && x.r.gem_j != null);
    out.exploratory_623 = { pages: P.length };
    for (const adj of ['opus', 'flash']) {
      const S = P.filter((x) => x.p[adj]?.still_bad).map((x) => x.r), NB = P.filter((x) => x.p[adj] && !x.p[adj].still_bad).map((x) => x.r);
      const om = S.filter((r) => r.opus_j).length, gm = S.filter((r) => r.gem_j).length;
      out.exploratory_623[`${adj}_adjudicated`] = { still_bad: S.length, opus_caught: kn(caught(S, 'opus'), S.length), gemini_caught: kn(caught(S, 'gem'), S.length), diff: +dCatch(S).toFixed(4), diff_ci: bootDoc(S, dCatch, SEED + 8),
        both_missed: S.filter((r) => r.opus_j && r.gem_j).length, expected_if_independent: +(om * gm / S.length).toFixed(2),
        not_bad_after: NB.length, opus_rejected_not_bad: NB.filter((r) => !r.opus_j).length, gemini_rejected_not_bad: NB.filter((r) => !r.gem_j).length };
    }
  }
  // Tokens, for the record.
  const U = [...V, ...VR].map((v) => v.usage).filter(Boolean);
  out.usage = { calls_with_usage: U.length, mean_secs: Math.round(mean([...V, ...VR].map((v) => v.secs).filter(Number.isFinite))) };
  fs.writeFileSync(path.join(RESULTS, 'score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}

const STAGES = { check, judge, score };
if (import.meta.url === `file://${process.argv[1]}`) {
  const s = STAGES[process.argv[2]];
  if (!s) { console.error(`usage: run.mjs ${Object.keys(STAGES).join('|')}`); process.exit(2); }
  await s();
}
