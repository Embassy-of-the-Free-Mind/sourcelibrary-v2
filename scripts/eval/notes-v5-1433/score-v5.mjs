#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/score-v4.mjs scores the a/d/e/z need pass; its functions are not exported,
// so this is that file with arm e → f (notes-step/v5) and #1433's adoption rule in place of v4's, plus the reference
// recall that notes-v5-1433/match.mjs scores. Bootstrap, measures and preference block are v4's unchanged.
/**
 * #1433 notes-step/v5, score (PREREGISTRATION-notes-step-v5-1433.md). Numbers only out (no source or note text):
 * scripts/eval/results/notes-v5-1433/scores-v5.json.
 *
 *   NOTES_W=… BENCH7499=… [MATCH_SCORES=$W/match/score-v5.json] node scripts/eval/notes-v5-1433/score-v5.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitAnnotations } from '../../lib/annotation-layer.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { parseNotesV2, V2_RESOLVED, NOTES_STEP_V5_MD5, NOTES_STEP_V3_MD5 } from '../notes-step-7965/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const B = process.env.BENCH7499 || `${process.env.JOB_SCRATCH}/bench7499`;
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const E = 'flash38';
const JD = path.join(W, 'judge', `${E}-v5`);
const OUT = path.join(HERE, '../results/notes-v5-1433');
const MATCH = process.env.MATCH_SCORES || path.join(W, 'match', 'score-v5.json');
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const r2 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 100) / 100);
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const SERIOUS = new Set(['wrong', 'unsupported']);
const REJECTED = new Set(['wrong', 'partly_wrong', 'unsupported']);
const ARMS = ['a', 'd', 'f', 'z'];
const MEASURES = ['n', 'serious', 'rejected', 'needed', 'valuable', 'not_needed', 'misattached'];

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
  const D = new Map(jl(path.join(W, 'arms', `${E}-notes-v5.jsonl`)).filter((r) => r.text).map((r) => [r.uid, r]));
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
  m.anchor_resolution = m.notes ? r1((100 * resolved) / m.notes) : 100;
  m.notes_per_page = r2(m.notes / Math.max(1, m.pages));
  m.out_tokens_per_page = Math.round(m.out_tokens / Math.max(1, m.pages));
  return m;
}

/** Where each arm stands in a page ranking: its tier index (0 = best). */
function tiers(ranking, letterOf) {
  const t = {};
  ranking.forEach((tier, i) => tier.forEach((L) => { t[letterOf[L]] = i; }));
  return t;
}

function score() {
  const res = { issue: 1433, rule: 'scripts/eval/PREREGISTRATION-notes-step-v5-1433.md', notes_step_v5_md5: NOTES_STEP_V5_MD5, notes_step_v3_md5: NOTES_STEP_V3_MD5, scored_at: new Date().toISOString() };
  const m = mechanics();
  res.mechanical = m;

  const key = JSON.parse(fs.readFileSync(path.join(JD, 'key.json'), 'utf8'));
  const outs = new Map(jl(path.join(JD, 'out.jsonl')).filter((r) => r.verdicts && r.ranking).map((r) => [r.uid, r]));
  let plants = 0, caught = 0, needPlants = 0, needCaught = 0;
  const pages = [];
  for (const [uid, k] of Object.entries(key)) {
    const o = outs.get(uid); if (!o) continue;
    const page = {}, letterOf = {};
    for (const [L, list] of Object.entries(k.lists)) {
      letterOf[L] = list.arm;
      const a = Object.fromEntries(MEASURES.map((x) => [x, 0]));
      for (const n of list.notes) {
        const v = o.verdicts[n.id];
        if (n.plant === 'unneeded') { needPlants++; if (v?.need === 'not_needed') needCaught++; continue; }
        if (n.plant) { plants++; if (v && REJECTED.has(v.claim)) caught++; continue; }
        if (!v || v.kind === 'image') continue;
        a.n++;
        if (SERIOUS.has(v.claim)) a.serious++;
        if (REJECTED.has(v.claim)) a.rejected++;
        if (v.claim === 'correct' && v.need === 'needed') a.needed++;
        if (v.claim === 'correct' && (v.need === 'needed' || v.need === 'helpful')) a.valuable++;
        if (v.need === 'not_needed') a.not_needed++;
        if (v.attached === false) a.misattached++;
      }
      page[list.arm] = a;
    }
    page.tier = tiers(o.ranking, letterOf);
    if (ARMS.every((x) => page[x])) pages.push(page);
  }
  res.judge = { judged_pages: outs.size, planned_pages: Object.keys(key).length, scored_pages: pages.length, plants, caught, need_plants: needPlants, need_caught: needCaught };
  res.judge.valid = plants >= 16 && caught >= 16 && needPlants >= 8 && needCaught >= 8 && pages.length >= 125;

  const per = (arm, k) => r2(pages.reduce((s, p) => s + p[arm][k], 0) / Math.max(1, pages.length));
  res.per_page = Object.fromEntries(ARMS.map((arm) => [arm, Object.fromEntries(MEASURES.map((k) => [k, per(arm, k)]))]));
  res.share_of_pages = Object.fromEntries(['a', 'd', 'f'].map((arm) => [arm, {
    no_notes: r2(pages.filter((p) => p[arm].n === 0).length / pages.length),
    no_needed_note: r2(pages.filter((p) => p[arm].needed === 0).length / pages.length),
  }]));
  res.diff = {};
  for (const [x, y] of [['d', 'f'], ['a', 'f'], ['a', 'd']]) for (const k of ['serious', 'rejected', 'needed', 'valuable', 'not_needed', 'n']) res.diff[`${y}-${x} ${k}`] = bootDiff(pages, k, x, y);
  // The page ranking: for each pair, the share of pages where y is ranked above, level with, or below x.
  res.preference = {};
  for (const [y, x] of [['a', 'z'], ['d', 'z'], ['f', 'z'], ['f', 'd'], ['f', 'a']]) {
    const c = { above: 0, level: 0, below: 0 };
    for (const p of pages) { const ty = p.tier[y], tx = p.tier[x]; c[ty < tx ? 'above' : ty === tx ? 'level' : 'below']++; }
    res.preference[`${y} vs ${x}`] = { above: r2(c.above / pages.length), level: r2(c.level / pages.length), below: r2(c.below / pages.length), n_pages: pages.length };
  }

  // #1433's adoption rule, fixed before any v5 call (prereg "Rule"). f = v5, d = v3, both from THIS judge pass.
  const match = fs.existsSync(MATCH) ? JSON.parse(fs.readFileSync(MATCH, 'utf8')) : null;
  const ess = (arm) => match?.arms?.[arm]?.by_priority?.essential;
  res.reference = match ? {
    file: path.basename(MATCH), controls: match.controls,
    v3: { essential: ess('v3'), overall: match.arms.v3.overall, by_job: match.arms.v3.by_job, notes_per_page: match.arms.v3.notes_per_page, extra_per_page: match.arms.v3.extra_per_page },
    v5: { essential: ess('v5'), overall: match.arms.v5.overall, by_job: match.arms.v5.by_job, notes_per_page: match.arms.v5.notes_per_page, extra_per_page: match.arms.v5.extra_per_page },
  } : null;
  const fails = [];
  if (!match || !ess('v3') || !ess('v5')) fails.push('rule 1: no reference recall for v3 and v5');
  else if (!(ess('v5').yes / ess('v5').n >= ess('v3').yes / ess('v3').n)) fails.push(`rule 1: reference recall (essential) v5 ${ess('v5').yes}/${ess('v5').n} < v3 ${ess('v3').yes}/${ess('v3').n}`);
  const dv = res.diff['f-d valuable'];
  if (!(dv.lo >= -0.15)) fails.push(`rule 2: valuable f−d lower bound ${dv.lo} < −0.15`);
  if (!(res.per_page.f.serious <= res.per_page.d.serious + 0.05)) fails.push(`rule 3: serious ${res.per_page.f.serious} > v3 ${res.per_page.d.serious} + 0.05`);
  if (!(res.per_page.f.not_needed <= res.per_page.d.not_needed)) fails.push(`rule 4: not_needed ${res.per_page.f.not_needed} > v3 ${res.per_page.d.not_needed}`);
  const mis100 = (100 * pages.reduce((s, p) => s + p.f.misattached, 0)) / Math.max(1, pages.reduce((s, p) => s + p.f.n, 0));
  res.mechanical.misattached_per_100 = r1(mis100);
  const valid = res.judge.valid && !!match?.controls?.valid;
  res.verdict = !valid ? 'no verdict (a judge control or coverage failed)' : fails.length ? `fail (${fails.join('; ')})` : 'pass';
  res.mechanics_note = m.anchor_resolution >= 98 && mis100 <= 2 && m.pages === 132 && m.unparsed === 0 ? 'mechanics hold (anchors >= 98%, misattached <= 2/100, 132 parsed)' : `mechanics short: anchors ${m.anchor_resolution}%, misattached ${r1(mis100)}/100, parsed ${m.pages - m.unparsed}/132`;

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'scores-v5.json'), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

score();
