#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs `PAGE_QUESTIONS_V3` (the page questions, 44-class taxonomy and the
// #656 severity rubric the defects in book_checks were found with; imported unchanged, so the judged read here is the
// same instrument that made the set) and scripts/eval/route-judge-6740/judge.mjs `opusCall` (sealed `claude -p --tools
// Read`, this box's login). judge-misses-by-kind-623/lib.mjs `plantLatin` makes the planted controls.
/**
 * #1382 validation 4: does the mechanical score agree with a full judged read? A sample of candidate reads of error
 * pages (arms mixed, the judge never told which) is read whole by Opus against the page image, one page a call. For each
 * settled item on the page, the judge "flags the spot" when one of its transcription defects (critical or major) quotes
 * text overlapping the item's spot in that read (lib.mjs scoreItem `span`). Mechanical: repeated or other = an error at
 * the spot, fixed = none. Planted controls: on every sixth page a one-letter (one-character) change of a word away from
 * the items; the judge should name it.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/known-errors-1382/judge.mjs sample [--n=60]
 *   node … judge.mjs run [--concurrency=3]
 *   node … judge.mjs score
 *
 * Reads the committed set, $OUT/arms/<arm>/ and $OUT/img. Writes $OUT/judge-*.json(l). Nothing is written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as K from './lib.mjs';
import { OUT } from './build.mjs';
import { loadSet, readOf, jsonl, statusKeeps } from './score.mjs';
import { alignSpan } from '../lib/edition-window.mjs';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
export const ARMS = ['haiku', 'sonnet', 'opus', 'agy'];
const LANG = { 'latin-print': 'Latin', 'german-print': 'German', 'chinese-manuscript': 'Classical Chinese (a manuscript or woodblock page, vertical columns read right to left)' };

/** The sample: per cell, 20 error pages of the open half with a settled item, one arm each, arms in turn by page hash. */
function sample() {
  const n = Number(arg('n', 60));
  const { items } = loadSet();
  const settled = items.filter((x) => !x.reserve && statusKeeps(x, arg('status', 'settled')));
  const pagesBy = new Map();
  for (const it of settled) (pagesBy.get(it.page_id) || pagesBy.set(it.page_id, []).get(it.page_id)).push(it);
  const cells = [...new Set(settled.map((x) => x.cell))].sort();
  const out = [];
  for (const cell of cells) {
    const pages = [...pagesBy.entries()].filter(([, its]) => its[0].cell === cell).sort((a, b) => sha(`judge|${a[0]}`).localeCompare(sha(`judge|${b[0]}`)));
    let k = 0;
    for (const [pid, its] of pages) {
      if (out.filter((x) => x.cell === cell).length >= Math.round(n / cells.length)) break;
      // the next arm in turn that has a usable read of this page
      for (let t = 0; t < ARMS.length; t++) {
        const arm = ARMS[(k + t) % ARMS.length];
        const r = readOf(path.join(OUT, 'arms', arm), pid);
        if (r.failed) continue;
        out.push({ jid: `j-${sha(`${pid}|${arm}`).slice(0, 10)}`, cell, page_id: pid, arm, items: its.map((x) => x.id), script: its[0].script });
        k++; break;
      }
    }
  }
  // controls on every sixth sampled page (seeded)
  const rng = makeRng(parseInt(sha('judge-controls').slice(0, 8), 16));
  out.forEach((x, i) => { x.control = i % 6 === 3; });
  for (const x of out.filter((y) => y.control)) {
    const text = readOf(path.join(OUT, 'arms', x.arm), x.page_id).text;
    const pl = plantIn(text, x.script, rng, items.filter((it) => x.items.includes(it.id)));
    if (pl) Object.assign(x, { planted: pl }); else x.control = false;
  }
  W(path.join(OUT, 'judge-sample.json'), out);
  console.log(`${out.length} pages (${cells.map((c) => `${c} ${out.filter((x) => x.cell === c).length}`).join(', ')}); arms ${ARMS.map((a) => `${a} ${out.filter((x) => x.arm === a).length}`).join(', ')}; controls ${out.filter((x) => x.control).length}`);
}

/** A planted change in a candidate text: { from, to, at (char offset) } away from the items' cores. */
function plantIn(text, script, rng, items) {
  const avoid = items.flatMap((it) => [it.right, it.wrong]).filter(Boolean);   // the sealed rows' right and wrong readings
  if (script === 'cjk') {
    const idx = [...text].map((ch, i) => [ch, i]).filter(([ch]) => /\p{Script=Han}/u.test(ch));
    for (let t = 0; t < 40 && idx.length > 40; t++) {
      const [ch] = idx[10 + Math.floor(rng() * (idx.length - 20))], [alt] = idx[Math.floor(rng() * idx.length)];
      if (ch === alt || avoid.some((a) => a.includes(ch))) continue;
      const chars = [...text]; const pos = chars.indexOf(ch, 0);
      if (pos < 0) continue;
      return { from: ch, to: alt, char_index: pos };
    }
    return null;
  }
  const re = /[\p{L}ſ]{6,}/gu; const words = []; let m;
  while ((m = re.exec(text))) words.push([m[0], m.index]);
  for (let t = 0; t < 60 && words.length > 20; t++) {
    const [w, at] = words[5 + Math.floor(rng() * (words.length - 10))];
    if (avoid.some((a) => a.includes(w))) continue;
    const alt = (globalThis.__plant || (() => null))(w, rng);
    if (!alt || K.fold(alt, script) === K.fold(w, script)) continue;
    return { from: w, to: alt, at };
  }
  return null;
}
export function applyPlant(text, pl) {
  if (!pl) return text;
  if (pl.char_index != null) { const c = [...text]; c[pl.char_index] = pl.to; return c.join(''); }
  return text.slice(0, pl.at) + pl.to + text.slice(pl.at + pl.from.length);
}

async function prompts() {
  const { PAGE_QUESTIONS_V3 } = await import('../paired-fifths-check.mjs');
  return (cell, text) => `You are checking one page of a historical ${LANG[cell]} book, for a library that publishes each page's transcription beside its scan. The scan is the only authority: read the leaf yourself, closely, line by line, and compare it with the candidate transcription below.

Open the image with Read before you answer: ./page.jpg

Judge the candidate transcription against the scan:
${PAGE_QUESTIONS_V3}

Report every defect you find in the transcription, minor ones too, each with a verbatim quote of the offending span copied from the candidate.

CANDIDATE TRANSCRIPTION:
<<<
${text}
>>>

Answer with one JSON object only:
{"opened": ["page.jpg"], "accept": true, "fidelity": 5, "defects": [{"class": "O6", "quote": "...", "severity": "major", "sure": true, "what": "a few words"}], "reader_note": "..."}`;
}

export function parseJudge(t) {
  const m = String(t || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const j = JSON.parse(m[0]); if (!Array.isArray(j.defects)) return null; return { accept: j.accept ?? null, fidelity: j.fidelity ?? null, defects: j.defects.filter((d) => d && typeof d.quote === 'string').map((d) => ({ class: d.class ?? null, quote: d.quote, severity: d.severity ?? null, sure: d.sure === true, what: String(d.what ?? '').slice(0, 300) })) }; } catch { return null; }
}

async function run() {
  globalThis.__plant = (await import('../judge-misses-by-kind-623/lib.mjs')).plantLatin;
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const mk = await prompts();
  const S = JSON.parse(fs.readFileSync(path.join(OUT, 'judge-sample.json'), 'utf8'));
  const file = path.join(OUT, 'judge-verdicts.jsonl');
  const done = new Set(jsonl(file).filter((r) => r.verdict).map((r) => r.jid));
  const todo = S.filter((x) => !done.has(x.jid));
  console.log(`opus judge: ${todo.length} pages to read`);
  let stop = null, next = 0;
  const one = async (x) => {
    const b = limits.claudeBlocked?.({ weeklyMax: 80, sessionMax: 95 });
    if (b) { stop = `BLOCKED ${b.reason}`; return; }
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ke-judge-'));
    try {
      fs.copyFileSync(path.join(OUT, 'img', `${x.page_id}.jpg`), path.join(ws, 'page.jpg'));
      const text = applyPlant(readOf(path.join(OUT, 'arms', x.arm), x.page_id).text, x.planted);
      const prompt = mk(x.cell, text);
      const t0 = Date.now();
      const r = await opusCall(prompt, ws);
      if (r.cls === 'quota') { stop = `claude limit reply: ${r.text.slice(0, 120)}`; limits.noteLimitHit?.('claude', { reason: r.text.slice(0, 200) }); return; }
      const v = parseJudge(r.text);
      fs.appendFileSync(file, JSON.stringify({ jid: x.jid, verdict: v, cls: v ? null : (r.cls || 'unparsed'), raw: v ? undefined : r.text.slice(0, 400), model: r.model, usage: r.usage, list_usd: r.cost, prompt_sha: sha(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${x.jid} ${x.cell}: ${v ? `${v.defects.length} defects` : r.cls || 'unparsed'} ${Math.round((Date.now() - t0) / 1000)}s`);
    } catch (e) { console.log(`  error ${x.jid}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const worker = async () => { while (!stop && next < todo.length) await one(todo[next++]); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency', 3)))) }, worker));
  console.log(stop ? `STOP ${stop}` : 'done');
}

/** Folded spans [s, e) in `C` (folded candidate letters) that a judge's quote covers: exact first, else a close fit. */
export function quoteSpans(quote, C, script) {
  const Q = K.foldChars(quote, script);
  if (Q.length < 1) return [];
  const at = K.locate(Q, C);
  if (at.length) return at.map((i) => [i, i + Q.length]);
  if (Q.length < 4) return [];
  const a = alignSpan(Q, C);
  return a && a.edits <= Math.ceil(Q.length * 0.25) ? [[a.start, a.end]] : [];
}

function score() {
  globalThis.__plant = null;
  const { items } = loadSet();
  const byId = new Map(items.map((x) => [x.id, x]));
  const S = JSON.parse(fs.readFileSync(path.join(OUT, 'judge-sample.json'), 'utf8'));
  const V = new Map(jsonl(path.join(OUT, 'judge-verdicts.jsonl')).filter((r) => r.verdict).map((r) => [r.jid, r]));
  const rows = [], controls = [];
  for (const x of S) {
    const v = V.get(x.jid); if (!v) continue;
    const text = applyPlant(readOf(path.join(OUT, 'arms', x.arm), x.page_id).text, x.planted);
    const C = K.foldChars(text, x.script);
    const serious = v.verdict.defects.filter((d) => d.severity === 'critical' || d.severity === 'major');
    const spansOf = (ds) => ds.flatMap((d) => quoteSpans(d.quote, C, x.script));
    const all = spansOf(v.verdict.defects), ser = spansOf(serious);
    const hit = (spans, [s, e]) => spans.some(([a, b]) => a <= e + 2 && b >= s - 2);
    if (x.control && x.planted) {
      const pf = K.foldChars(x.planted.to, x.script).join('');
      const i = K.locate([...pf], C)[0];
      controls.push({ jid: x.jid, caught: i != null && hit(all, [i, i + [...pf].length]) });
    }
    for (const id of x.items) {
      const it = byId.get(id);
      const s = K.scoreItem(it.probe, text, it.script);
      if (s.outcome === 'missing' || s.outcome === 'unjudgeable') { rows.push({ jid: x.jid, id, cell: x.cell, arm: x.arm, mech: s.outcome, judge: null }); continue; }
      rows.push({ jid: x.jid, id, cell: x.cell, arm: x.arm, mech: s.outcome, mech_error: s.outcome !== 'fixed', judge_serious: hit(ser, s.span), judge_any: hit(all, s.span) });
    }
  }
  const scored = rows.filter((r) => r.judge !== null && r.mech_error !== undefined);
  const agree = (k) => {
    const a = scored.filter((r) => r.mech_error === r[k]).length, n = scored.length;
    const p1 = scored.filter((r) => r.mech_error).length / n, p2 = scored.filter((r) => r[k]).length / n;
    const pe = p1 * p2 + (1 - p1) * (1 - p2), po = a / n;
    return { n, agree: a, share: +(po).toFixed(3), kappa: +((po - pe) / (1 - pe)).toFixed(3), both_error: scored.filter((r) => r.mech_error && r[k]).length, mech_only: scored.filter((r) => r.mech_error && !r[k]).length, judge_only: scored.filter((r) => !r.mech_error && r[k]).length, both_ok: scored.filter((r) => !r.mech_error && !r[k]).length };
  };
  const byCell = {};
  for (const c of [...new Set(scored.map((r) => r.cell))]) { const sub = scored.filter((r) => r.cell === c); byCell[c] = { n: sub.length, agree_serious: sub.filter((r) => r.mech_error === r.judge_serious).length, agree_any: sub.filter((r) => r.mech_error === r.judge_any).length }; }
  const out = { pages_judged: V.size, items: rows.length, not_scored: rows.length - scored.length, serious: agree('judge_serious'), any: agree('judge_any'), by_cell: byCell, controls: { caught: controls.filter((c) => c.caught).length, n: controls.length }, disagreements: scored.filter((r) => r.mech_error !== r.judge_serious).map((r) => ({ id: r.id, cell: r.cell, arm: r.arm, mech: r.mech, judge_serious: r.judge_serious, judge_any: r.judge_any })) };
  // post hoc (after the bar failed): judge verdicts by mechanical outcome, to see which outcome carries the disagreement
  out.by_mech = {};
  for (const r of scored) { const t = (out.by_mech[r.mech] = out.by_mech[r.mech] || { n: 0, judge_serious: 0, judge_any: 0 }); t.n++; t.judge_serious += r.judge_serious; t.judge_any += r.judge_any; }
  W(path.join(OUT, 'judge-score.json'), out);
  console.log(JSON.stringify({ ...out, disagreements: out.disagreements.length }, null, 1));
}

const STAGES = { sample: async () => { globalThis.__plant = (await import('../judge-misses-by-kind-623/lib.mjs')).plantLatin; sample(); }, run, score };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const st = process.argv[2];
  if (!STAGES[st]) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
  await STAGES[st]();
}
