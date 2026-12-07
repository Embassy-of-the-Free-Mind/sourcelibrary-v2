#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/score.mjs scores v1 against v21 (rates, bootstrap, plants, mechanics); its
// helpers are not exported and its verdict is v1's rule, so v2's rule gets this file, with the same arithmetic.
/**
 * #7965 notes-step/v2, score (PREREGISTRATION-notes-step-v2-7965.md). Numbers only out (no source or note text):
 * scripts/eval/results/notes-step-7965/scores-v2.json.
 *
 *   NOTES_W=… BENCH7499=… node scripts/eval/notes-step-7965/score-v2.mjs occ-items   draw rule 2's sample (seed 7965)
 *   NOTES_W=… BENCH7499=… node scripts/eval/notes-step-7965/score-v2.mjs occ-run     one Opus call per 20 items
 *   NOTES_W=… BENCH7499=… node scripts/eval/notes-step-7965/score-v2.mjs             score
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitAnnotations } from '../../lib/annotation-layer.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { parseNotesV2, segmentText, inlineNotes, V2_RESOLVED, NOTES_STEP_V2_MD5, md5 } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const B = process.env.BENCH7499 || `${process.env.JOB_SCRATCH}/bench7499`;
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const E = 'flash38';
const JD = path.join(W, 'judge', `${E}-v2`);
const OUT = path.join(HERE, '../results/notes-step-7965');
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const BAD = new Set(['wrong', 'partly_wrong', 'unsupported']);
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const MARGIN = 6.2;   // v1's pre-registered Flash margin (prereg rule 3)
const OCC_N = 60;

const plain = () => new Map(jl(`${B}/arms/${E}-plain.jsonl`).filter((r) => r.text).map((r) => [r.uid, splitAnnotations(r.text).text]));
const readsC = () => new Map(jl(path.join(W, 'arms', `${E}-notes-v2.jsonl`)).filter((r) => r.text).map((r) => [r.uid, r]));

function shuffle(xs, rnd) { const a = xs.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/** Rule 2's sample: v2 notes placed in a page where their anchor occurs more than once. */
function occItems() {
  const P = plain(), C = readsC();
  const pool = [];
  for (const [uid, r] of C) {
    const text = P.get(uid); if (!text) continue;
    const segs = segmentText(text);
    parseNotesV2(r.text, text).annotations.forEach((a, i) => {
      if (!V2_RESOLVED.has(a.how) || a.occurrences < 2 || a.anchor.start == null) return;
      const g = segs.find((s) => a.anchor.start >= s.start && a.anchor.start < s.end);
      const lo = Math.max(0, (g ? g.start : a.anchor.start) - 300), hi = Math.min(text.length, (g ? g.end : a.anchor.end) + 300);
      const marked = text.slice(lo, a.anchor.start) + '[[' + text.slice(a.anchor.start, a.anchor.end) + ']]' + text.slice(a.anchor.end, hi);
      pool.push({ id: `${uid}#${i}`, uid, how: a.how, occurrences: a.occurrences, anchor: a.anchor.exact, body: a.body, passage: marked });
    });
  }
  const pick = shuffle(pool, makeRng(7965)).slice(0, OCC_N).map((x, k) => ({ ...x, q: `Q${k + 1}` }));
  fs.mkdirSync(JD, { recursive: true });
  fs.writeFileSync(path.join(JD, 'occ-items.json'), JSON.stringify(pick, null, 1));
  console.log(`occ: ${pool.length} v2 notes on a repeated anchor; drew ${pick.length}`);
}

const OCC_PROMPT = `Each item below is an editorial note attached to one place in an English translation of a historical page. The
place is marked [[like this]] in a passage of the translation; the same words may also appear elsewhere on the page.
For each item answer: is the note about the words at the marked place, read in their sentence? ("yes"), or does it
belong to another use of those words or to other words ("no")? Judge only placement, not whether the note is true.
Output ONE JSON object {"answers": {"Q1": {"placed": "yes|no", "why": "at most 12 words"}, ...}} covering every item,
between two marker lines <<<BEGIN>>> and <<<END>>>. Nothing outside the markers. Do not open, read or write any file.
`;

async function occRun() {
  const its = JSON.parse(fs.readFileSync(path.join(JD, 'occ-items.json'), 'utf8'));
  const file = path.join(JD, 'occ-out.jsonl');
  const done = new Set(jl(file).filter((r) => r.answers).flatMap((r) => Object.keys(r.answers)));
  const todo = its.filter((x) => !done.has(x.q));
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const { unwrapRead } = await import('../../lib/agy-cli.mjs');
  for (let i = 0; i < todo.length; i += 20) {
    const chunk = todo.slice(i, i + 20);
    const prompt = OCC_PROMPT + '\n' + chunk.map((x) => `${x.q}\nNote (${x.anchor}): ${x.body}\nPassage: """${x.passage}"""\n`).join('\n');
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'occ7965-'));
    try {
      const r = await opusCall(prompt, ws);
      let answers = null;
      try { const t = unwrapRead(r.text).text || r.text; answers = JSON.parse(String(t).match(/\{[\s\S]*\}/)[0]).answers; } catch { /* below */ }
      const ok = answers && chunk.every((x) => answers[x.q]?.placed);
      fs.appendFileSync(file, JSON.stringify({ qs: chunk.map((x) => x.q), answers: ok ? answers : null, cls: r.cls, prompt_md5: md5(prompt), raw: ok ? null : String(r.text).slice(0, 400), date: new Date().toISOString() }) + '\n');
      console.log(`occ chunk ${i / 20 + 1}: ${ok ? 'ok' : 'UNPARSED'}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  }
}

function bootDiff(pages, fx, fy) {
  const est = (ps) => { let bx = 0, nx = 0, by = 0, ny = 0; for (const p of ps) { const x = fx(p), y = fy(p); bx += x.bad; nx += x.n; by += y.bad; ny += y.n; } return nx && ny ? 100 * (by / ny - bx / nx) : NaN; };
  const rnd = makeRng(7965);
  const ds = [];
  for (let i = 0; i < 2000; i++) { const s = []; for (let j = 0; j < pages.length; j++) s.push(pages[Math.floor(rnd() * pages.length)]); const d = est(s); if (!Number.isNaN(d)) ds.push(d); }
  ds.sort((a, b) => a - b);
  return { point: r1(est(pages)), lo: r1(ds[Math.floor(0.025 * ds.length)]), hi: r1(ds[Math.ceil(0.975 * ds.length) - 1]), n_pages: pages.length };
}

function score() {
  const res = { issue: 7965, rule: 'scripts/eval/PREREGISTRATION-notes-step-v2-7965.md', notes_step_v2_md5: NOTES_STEP_V2_MD5, scored_at: new Date().toISOString() };
  // Rule 1 and 4 (mechanical).
  const P = plain(), C = readsC();
  const A = new Map(jl(path.join(W, 'arms', `${E}-v21.jsonl`)).filter((r) => r.text).map((r) => [r.uid, r]));
  const m = { pages: 0, notes: 0, zero: 0, unparsed: 0, how: {}, types: {}, out_tokens: 0, missing_s: 0 };
  for (const [uid, r] of C) {
    const text = P.get(uid); if (!text) continue;
    const p = parseNotesV2(r.text, text);
    m.pages++; if (!p.ok) m.unparsed++;
    m.notes += p.annotations.length; if (!p.annotations.length) m.zero++;
    m.out_tokens += Number(r?.usage?.output_tokens ?? 0);
    for (const a of p.annotations) { const h = a.how ?? 'missing'; m.how[h] = (m.how[h] || 0) + 1; m.types[a.type] = (m.types[a.type] || 0) + 1; if (a.s == null) m.missing_s++; }
  }
  const resolved = [...V2_RESOLVED].reduce((s, h) => s + (m.how[h] || 0), 0);
  m.anchor_resolution = m.notes ? r1((100 * resolved) / m.notes) : null;
  m.with_first = m.notes ? r1((100 * (resolved + (m.how.first || 0))) / m.notes) : null;
  m.notes_per_page = r1(m.notes / Math.max(1, m.pages));
  m.out_tokens_per_page = Math.round(m.out_tokens / Math.max(1, m.pages));
  m.v21_zero_pages = [...A.values()].filter((r) => !inlineNotes(r.text).notes.length).length;
  res.mechanical = m;

  // Rule 2.
  const occ = jl(path.join(JD, 'occ-out.jsonl')).filter((r) => r.answers);
  const ans = occ.flatMap((r) => Object.values(r.answers));
  res.occurrence = { checked: ans.length, yes: ans.filter((a) => a.placed === 'yes').length };
  res.occurrence.per100 = ans.length ? r1((100 * res.occurrence.yes) / ans.length) : null;

  // Rule 3 and 4 (judge).
  const key = fs.existsSync(path.join(JD, 'key.json')) ? JSON.parse(fs.readFileSync(path.join(JD, 'key.json'), 'utf8')) : {};
  const outs = new Map(jl(path.join(JD, 'out.jsonl')).filter((r) => r.verdicts).map((r) => [r.uid, r]));
  let plants = 0, caught = 0;
  const pages = [];
  for (const [uid, k] of Object.entries(key)) {
    const o = outs.get(uid); if (!o) continue;
    const page = {};
    for (const list of Object.values(k.lists)) {
      const a = { bad: 0, n: 0, misattached: 0, restates: 0 };
      for (const n of list.notes) {
        const v = o.verdicts[n.id];
        if (n.plant) { plants++; if (v && BAD.has(v.claim)) caught++; continue; }
        if (!v || v.kind === 'image') continue;
        a.n++; if (BAD.has(v.claim)) a.bad++; if (v.attached === false) a.misattached++; if (v.restates === true) a.restates++;
      }
      page[list.arm] = a;
    }
    pages.push(page);
  }
  const rate = (arm, k) => { let b = 0, n = 0; for (const p of pages) if (p[arm]) { b += p[arm][k]; n += p[arm].n; } return { per100: n ? r1((100 * b) / n) : null, count: b, notes: n }; };
  res.judge = { judged_pages: outs.size, planned_pages: Object.keys(key).length, plants, caught, control_ok: plants >= 16 ? caught >= 16 : null };
  res.rates = Object.fromEntries(['a', 'b', 'c'].map((arm) => [arm, { false_claims: rate(arm, 'bad'), misattached: rate(arm, 'misattached'), restates: rate(arm, 'restates') }]));
  const all3 = pages.filter((p) => p.a && p.b && p.c);
  res.D_c_minus_a = bootDiff(all3, (p) => p.a, (p) => p.c);
  res.D_c_minus_b = bootDiff(all3, (p) => p.b, (p) => p.c);
  res.D_b_minus_a = bootDiff(all3, (p) => p.a, (p) => p.b);

  const fails = [];
  if (!(m.anchor_resolution >= 98)) fails.push(`rule 1: anchors ${m.anchor_resolution}% < 98%`);
  if (!(res.occurrence.per100 >= 95)) fails.push(`rule 2: right occurrence ${res.occurrence.per100}% < 95%`);
  if (!(res.D_c_minus_a.hi != null && res.D_c_minus_a.hi <= MARGIN)) fails.push(`rule 3: c−a upper bound ${res.D_c_minus_a.hi} > ${MARGIN}`);
  if (!(m.zero <= m.v21_zero_pages)) fails.push(`rule 4: ${m.zero} zero-note pages > v21's ${m.v21_zero_pages}`);
  if (!(res.rates.c.misattached.per100 <= 2)) fails.push(`rule 4: misattached ${res.rates.c.misattached.per100} per 100 > 2`);
  res.verdict = res.judge.control_ok === false ? 'no verdict (judge control failed)' : fails.length ? `fail (${fails.join('; ')})` : 'pass';
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'scores-v2.json'), JSON.stringify(res, null, 1));
  console.log(JSON.stringify({ verdict: res.verdict, mechanical: m, occurrence: res.occurrence, judge: res.judge, rates: res.rates, D_c_minus_a: res.D_c_minus_a, D_c_minus_b: res.D_c_minus_b, D_b_minus_a: res.D_b_minus_a }, null, 1));
}

const stage = process.argv[2];
if (stage === 'occ-items') occItems();
else if (stage === 'occ-run') await occRun();
else score();
