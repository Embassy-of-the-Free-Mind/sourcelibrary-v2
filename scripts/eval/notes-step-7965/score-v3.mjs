#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/score-v2.mjs scores v2 per 100 notes; v3's rule is per PAGE (what a reader
// meets) with serious / rejected / useful counts, so it gets this file. The mechanics block is v2's, for arm d.
/**
 * #7965 notes-step/v3, score (PREREGISTRATION-notes-step-v3-7965.md). Numbers only out (no source or note text):
 * scripts/eval/results/notes-step-7965/scores-v3.json.
 *
 *   NOTES_W=… BENCH7499=… node scripts/eval/notes-step-7965/score-v3.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitAnnotations } from '../../lib/annotation-layer.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { parseNotesV2, inlineNotes, V2_RESOLVED, NOTES_STEP_V3_MD5 } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const B = process.env.BENCH7499 || `${process.env.JOB_SCRATCH}/bench7499`;
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const E = 'flash38';
const JD = path.join(W, 'judge', `${E}-v3`);
const OUT = path.join(HERE, '../results/notes-step-7965');
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const r2 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 100) / 100);
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const SERIOUS = new Set(['wrong', 'unsupported']);
const REJECTED = new Set(['wrong', 'partly_wrong', 'unsupported']);
const ARMS = ['a', 'c', 'd'];
const MEASURES = ['n', 'serious', 'rejected', 'half_right', 'useful', 'misattached'];

/** Per-page difference of means (y − x) for one measure, page bootstrap. */
function bootDiff(pages, k, x, y) {
  const est = (ps) => ps.reduce((s, p) => s + p[y][k] - p[x][k], 0) / ps.length;
  const rnd = makeRng(7965);
  const ds = [];
  for (let i = 0; i < 2000; i++) { const s = []; for (let j = 0; j < pages.length; j++) s.push(pages[Math.floor(rnd() * pages.length)]); ds.push(est(s)); }
  ds.sort((a, b) => a - b);
  return { point: r2(est(pages)), lo: r2(ds[Math.floor(0.025 * ds.length)]), hi: r2(ds[Math.ceil(0.975 * ds.length) - 1]), n_pages: pages.length };
}

function mechanics() {
  const P = new Map(jl(`${B}/arms/${E}-plain.jsonl`).filter((r) => r.text).map((r) => [r.uid, splitAnnotations(r.text).text]));
  const rows = jl(path.join(W, 'arms', `${E}-notes-v3.jsonl`));
  const D = new Map(rows.filter((r) => r.text).map((r) => [r.uid, r]));
  const m = { requests_answered: D.size, pages: 0, notes: 0, zero: 0, unparsed: 0, how: {}, types: {}, out_tokens: 0 };
  for (const [uid, r] of D) {
    const text = P.get(uid); if (!text) continue;
    const p = parseNotesV2(r.text, text);
    m.pages++; if (!p.ok) m.unparsed++;
    m.notes += p.annotations.length; if (!p.annotations.length) m.zero++;
    m.out_tokens += Number(r?.usage?.output_tokens ?? 0);
    for (const a of p.annotations) { const h = a.how ?? 'missing'; m.how[h] = (m.how[h] || 0) + 1; m.types[a.type] = (m.types[a.type] || 0) + 1; }
  }
  const resolved = [...V2_RESOLVED].reduce((s, h) => s + (m.how[h] || 0), 0);
  m.anchor_resolution = m.notes ? r1((100 * resolved) / m.notes) : null;
  m.notes_per_page = r2(m.notes / Math.max(1, m.pages));
  m.out_tokens_per_page = Math.round(m.out_tokens / Math.max(1, m.pages));
  const A = jl(path.join(W, 'arms', `${E}-v21.jsonl`)).filter((r) => r.text);
  m.v21_zero_pages = A.filter((r) => !inlineNotes(r.text).notes.length).length;
  return m;
}

function score() {
  const res = { issue: 7965, rule: 'scripts/eval/PREREGISTRATION-notes-step-v3-7965.md', notes_step_v3_md5: NOTES_STEP_V3_MD5, scored_at: new Date().toISOString() };
  const m = mechanics();
  res.mechanical = m;

  const key = JSON.parse(fs.readFileSync(path.join(JD, 'key.json'), 'utf8'));
  const outs = new Map(jl(path.join(JD, 'out.jsonl')).filter((r) => r.verdicts).map((r) => [r.uid, r]));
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
    if (ARMS.every((x) => page[x])) pages.push(page);
  }
  res.judge = { judged_pages: outs.size, planned_pages: Object.keys(key).length, scored_pages: pages.length, plants, caught };
  res.judge.valid = plants >= 16 && caught >= 16 && pages.length >= 125;

  const per = (arm, k) => r2(pages.reduce((s, p) => s + p[arm][k], 0) / Math.max(1, pages.length));
  res.per_page = Object.fromEntries(ARMS.map((arm) => [arm, Object.fromEntries(MEASURES.map((k) => [k, per(arm, k)]))]));
  res.per100 = Object.fromEntries(ARMS.map((arm) => {
    const n = pages.reduce((s, p) => s + p[arm].n, 0);
    const f = (k) => r1((100 * pages.reduce((s, p) => s + p[arm][k], 0)) / Math.max(1, n));
    return [arm, { notes: n, rejected: f('rejected'), serious: f('serious'), misattached: f('misattached') }];
  }));
  res.diff = {};
  for (const [x, y] of [['a', 'd'], ['a', 'c'], ['c', 'd']]) for (const k of ['serious', 'rejected', 'half_right', 'useful', 'n']) res.diff[`${y}-${x} ${k}`] = bootDiff(pages, k, x, y);

  const fails = [];
  const d1 = res.diff['d-a serious'], d2 = res.diff['d-a rejected'];
  if (!(d1.hi <= 0.05)) fails.push(`rule 1: serious d−a upper ${d1.hi} > +0.05`);
  if (!(d2.hi <= 0.10)) fails.push(`rule 2: rejected d−a upper ${d2.hi} > +0.10`);
  if (!(res.per_page.d.useful >= 0.8 * res.per_page.a.useful)) fails.push(`rule 3: useful ${res.per_page.d.useful} < 0.8 × ${res.per_page.a.useful}`);
  if (!(m.anchor_resolution >= 98)) fails.push(`rule 4: anchors ${m.anchor_resolution}% < 98%`);
  if (!(res.per100.d.misattached <= 2)) fails.push(`rule 4: misattached ${res.per100.d.misattached} per 100 > 2`);
  if (!(m.pages === 132 && m.unparsed === 0)) fails.push(`rule 4: ${m.pages - m.unparsed} of 132 parsed`);
  res.verdict = !res.judge.valid ? 'no verdict (judge control or coverage failed)' : fails.length ? `fail (${fails.join('; ')})` : 'pass';

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'scores-v3.json'), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

score();
